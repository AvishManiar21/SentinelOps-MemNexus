"""Tests for chatting with a visitor's own key. The SDK clients are replaced by fakes."""
import sys
import types
from types import SimpleNamespace as NS

import pytest

import providers

KEY = "sk-test-0123456789abcdef"


@pytest.fixture(autouse=True)
def clean():
    providers.reset_conversations()
    yield
    providers.reset_conversations()


def search_tool(calls):
    def run(args):
        calls.append(args["query"])
        return "Runbook: restart nginx and raise the rate limit"
    return providers.Tool("search_knowledge_base", "search",
                          {"type": "object", "properties": {"query": {"type": "string"}}, "required": ["query"]},
                          run)


# ------------------------------------------------------------------ Claude
class FakeAnthropicMessages:
    def __init__(self, replies, seen):
        self.replies, self.seen = replies, seen

    def create(self, **kwargs):
        self.seen.append({k: (list(v) if k == "messages" else v) for k, v in kwargs.items()})
        return self.replies.pop(0)


def install_fake_anthropic(monkeypatch, replies):
    seen = []
    msgs = FakeAnthropicMessages(replies, seen)
    client = NS(messages=msgs, beta=NS(messages=msgs))
    mod = types.ModuleType("anthropic")
    mod.Anthropic = lambda **kw: client
    monkeypatch.setitem(sys.modules, "anthropic", mod)
    return seen


def text(t):
    return NS(type="text", text=t)


def test_claude_runs_the_tool_then_answers_and_keeps_history(monkeypatch):
    seen = install_fake_anthropic(monkeypatch, [
        NS(stop_reason="tool_use", content=[NS(type="tool_use", id="tu1", name="search_knowledge_base",
                                               input={"query": "nginx rate limit"})]),
        NS(stop_reason="end_turn", content=[text("Raise limit_req and restart nginx.")]),
        NS(stop_reason="end_turn", content=[text("You asked about nginx.")]),
    ])
    calls = []
    tools = [search_tool(calls)]
    answer = providers.chat("anthropic", KEY, "claude-opus-5-6", "u1", "sys", "nginx 503?", tools)
    assert answer == "Raise limit_req and restart nginx."
    assert calls == ["nginx rate limit"]
    first = seen[0]
    assert first["output_config"] == {"effort": "low"}
    assert first["fallbacks"] == "default" and first["betas"] == ["server-side-fallback-2026-07-01"]
    assert first["tools"][0]["input_schema"]["required"] == ["query"]
    result = seen[1]["messages"][-1]["content"][0]
    assert result["type"] == "tool_result" and result["tool_use_id"] == "tu1" and "is_error" not in result

    providers.chat("anthropic", KEY, "claude-opus-5-6", "u1", "sys", "what did I ask?", tools)
    history = seen[2]["messages"]
    assert [m["role"] for m in history] == ["user", "assistant", "user", "assistant", "user"]


def test_claude_older_model_gets_no_effort_or_fallback(monkeypatch):
    seen = install_fake_anthropic(monkeypatch, [NS(stop_reason="end_turn", content=[text("hi")])])
    providers.chat("anthropic", KEY, "claude-haiku-4-5", "u1", "sys", "hello", [])
    assert "output_config" not in seen[0] and "fallbacks" not in seen[0] and "tools" not in seen[0]


def test_claude_bad_tool_input_is_reported_as_an_error_result(monkeypatch):
    seen = install_fake_anthropic(monkeypatch, [
        NS(stop_reason="tool_use", content=[NS(type="tool_use", id="tu1", name="search_knowledge_base", input={})]),
        NS(stop_reason="end_turn", content=[text("ok")]),
    ])
    calls = []
    providers.chat("anthropic", KEY, "claude-sonnet-5-6", "u1", "sys", "q", [search_tool(calls)])
    result = seen[1]["messages"][-1]["content"][0]
    assert result["is_error"] is True and "query" in result["content"] and calls == []


def test_claude_turn_cut_off_is_not_stored(monkeypatch):
    seen = install_fake_anthropic(monkeypatch, [
        NS(stop_reason="max_tokens", content=[text("partial")]),
        NS(stop_reason="end_turn", content=[text("fresh")]),
    ])
    assert "cut off" in providers.chat("anthropic", KEY, "claude-opus-5-6", "u1", "s", "q1", [])
    providers.chat("anthropic", KEY, "claude-opus-5-6", "u1", "s", "q2", [])
    assert len(seen[1]["messages"]) == 1


# ------------------------------------------------------------------ OpenAI
def install_fake_openai(monkeypatch, replies, seen):
    def create(**kwargs):
        seen.append(list(kwargs["messages"]))
        return NS(choices=[NS(message=replies.pop(0))])
    mod = types.ModuleType("openai")
    mod.OpenAI = lambda **kw: NS(chat=NS(completions=NS(create=create)))
    monkeypatch.setitem(sys.modules, "openai", mod)


def test_openai_runs_the_tool_then_answers(monkeypatch):
    seen = []
    call = NS(id="c1", function=NS(name="search_knowledge_base", arguments='{"query": "disk full"}'))
    install_fake_openai(monkeypatch, [NS(content=None, tool_calls=[call]),
                                      NS(content="Clean /var/log.", tool_calls=None)], seen)
    calls = []
    answer = providers.chat("openai", KEY, "gpt-5.2", "u1", "sys", "disk?", [search_tool(calls)])
    assert answer == "Clean /var/log." and calls == ["disk full"]
    assert seen[0][0] == {"role": "system", "content": "sys"}
    assert seen[1][-1] == {"role": "tool", "tool_call_id": "c1",
                           "content": "Runbook: restart nginx and raise the rate limit"}


# ------------------------------------------------------------------ errors, keys, listing
class FakeStatusError(Exception):
    def __init__(self, status, message):
        super().__init__(message)
        self.status_code, self.message = status, message


def test_errors_are_translated_and_never_echo_the_key(monkeypatch):
    mod = types.ModuleType("anthropic")

    def boom(**kw):
        raise FakeStatusError(401, f"invalid x-api-key {KEY}")
    mod.Anthropic = lambda **kw: NS(messages=NS(create=boom), beta=NS(messages=NS(create=boom)))
    monkeypatch.setitem(sys.modules, "anthropic", mod)
    with pytest.raises(providers.ProviderError) as e:
        providers.chat("anthropic", KEY, "claude-opus-5-6", "u1", "s", "q", [])
    assert e.value.status == 401 and KEY not in str(e.value)

    err = providers._translate_error("openai", FakeStatusError(429, f"quota for {KEY}"), KEY)
    assert err.status == 429 and KEY not in str(err) and "OpenAI" in str(err)


def test_bad_provider_model_or_missing_key_is_refused():
    for args in (("cohere", KEY, "x"), ("anthropic", KEY, "bad model name!"), ("anthropic", "", "claude-opus-5-6")):
        with pytest.raises(providers.ProviderError):
            providers.chat(args[0], args[1], args[2], "u", "s", "q", [])


def test_conversations_are_separated_by_key():
    a = providers._conversation_key("u", "openai", "key-one", "gpt-5")
    b = providers._conversation_key("u", "openai", "key-two", "gpt-5")
    assert a != b and "key-one" not in a


def test_openai_model_list_keeps_only_chat_models(monkeypatch):
    ids = ["gpt-5.2", "gpt-4o-realtime-preview", "text-embedding-3-small", "o4-mini", "dall-e-3",
           "gpt-5-codex", "o1-pro", "whisper-1", "gpt-4o-mini-tts"]
    mod = types.ModuleType("openai")
    mod.OpenAI = lambda **kw: NS(models=NS(list=lambda: [NS(id=i, created=n) for n, i in enumerate(ids)]))
    monkeypatch.setitem(sys.modules, "openai", mod)
    assert [m["id"] for m in providers.list_models("openai", KEY)] == ["o4-mini", "gpt-5.2"]
