"""Chat with a visitor's own API key: Gemini, Claude (Anthropic) or OpenAI.

The key arrives with each request (X-Provider-Key header) and is never stored
or logged. Only a short fingerprint of it is kept, to separate conversations
made with different keys.

Each provider gets the same tools as the demo model (runbook search and the
read-only MongoDB tool). Runbook search still embeds the question with the
server's Gemini key, which is cheap and uses a separate quota.
"""

import hashlib
import json
import re
import threading
from collections import OrderedDict
from dataclasses import dataclass
from typing import Callable

PROVIDERS = {"gemini": "Gemini", "anthropic": "Claude", "openai": "OpenAI"}
MODEL_ID = re.compile(r"^[A-Za-z0-9._:/-]{1,100}$")
MAX_TOOL_ROUNDS = 8
MAX_HISTORY_MESSAGES = 60   # a longer conversation starts over
MAX_CONVERSATIONS = 300     # oldest conversations are dropped first


class ProviderError(Exception):
    """An error safe to show to the visitor; status is the HTTP status to return."""

    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


@dataclass
class Tool:
    name: str
    description: str
    parameters: dict           # JSON Schema of the input
    run: Callable[[dict], str]  # takes the parsed input
    py: Callable = None        # the plain Python function, for Gemini's automatic calling


def fingerprint(key):
    return hashlib.sha256(key.encode()).hexdigest()[:12]


def check_request(provider, model=None):
    if provider not in PROVIDERS:
        raise ProviderError(f"Unknown provider '{provider}'. Use one of: {', '.join(PROVIDERS)}.")
    if model is not None and not MODEL_ID.match(model or ""):
        raise ProviderError("That model name is not valid.")


def _clean(text, key):
    """Never echo the key back, even partly, in an error message."""
    text = str(text)
    if key and len(key) >= 8:
        text = text.replace(key, "***")
    return re.sub(r"(sk-[A-Za-z0-9_-]{3})[A-Za-z0-9_*.-]{6,}", r"\1***", text)[:300]


def _translate_error(provider, err, key):
    """Turns an SDK error into a ProviderError with a plain message."""
    name = PROVIDERS[provider]
    status = getattr(err, "status_code", None) or getattr(err, "code", None)
    if not isinstance(status, int):
        status = None
    detail = _clean(getattr(err, "message", None) or err, key)
    if status in (401, 403):
        return ProviderError(f"{name} rejected this API key. Check that it is correct and active.", 401)
    if status == 404:
        return ProviderError(f"This {name} key cannot use that model.", 404)
    if status == 429:
        first = re.split(r"(?<=[.!])\s", detail, maxsplit=1)[0][:160]  # the rest is links and metric names
        return ProviderError(f"Your {name} key is rate limited or out of credit ({first})", 429)
    if status == 400:
        return ProviderError(f"{name} refused the request: {detail}", 400)
    if status and status >= 500:
        return ProviderError(f"{name} is having problems right now. Please try again in a minute.", 503)
    if "connect" in type(err).__name__.lower() or "timeout" in type(err).__name__.lower():
        return ProviderError(f"Could not reach {name}. Please try again.", 503)
    return ProviderError(f"{name} error: {detail}", 502)


# ------------------------------------------------------------------------------
# Listing the models a key can use
# ------------------------------------------------------------------------------
_GEMINI_SKIP = ("embedding", "image", "nano-banana", "tts", "live", "audio", "robotics",
                "computer-use", "aqa", "veo", "imagen")
_OPENAI_CHAT = re.compile(r"^(gpt-|o\d|chatgpt-)")
_OPENAI_SKIP = ("audio", "realtime", "transcribe", "tts", "image", "search", "embedding",
                "instruct", "codex", "moderation", "deep-research")


def list_models(provider, key):
    """Returns [{"id", "name"}] for the chat models this key can use."""
    check_request(provider)
    try:
        if provider == "gemini":
            from google import genai
            client = genai.Client(api_key=key)  # keep a reference: a dropped client closes itself
            models = []
            for m in client.models.list():
                mid = (m.name or "").removeprefix("models/")
                actions = m.supported_actions or []
                if "gemini" in mid and "generateContent" in actions and not any(s in mid for s in _GEMINI_SKIP):
                    models.append({"id": mid, "name": m.display_name or mid})
            return models[::-1]  # the API lists oldest first

        if provider == "anthropic":
            import anthropic
            client = anthropic.Anthropic(api_key=key, max_retries=1, timeout=30)
            return [{"id": m.id, "name": m.display_name or m.id} for m in client.models.list(limit=100)]

        import openai
        client = openai.OpenAI(api_key=key, max_retries=1, timeout=30)
        found = [m for m in client.models.list()
                 if _OPENAI_CHAT.match(m.id) and not any(s in m.id for s in _OPENAI_SKIP)
                 and not re.search(r"-pro($|-)", m.id)]
        found.sort(key=lambda m: getattr(m, "created", 0) or 0, reverse=True)
        return [{"id": m.id, "name": m.id} for m in found]
    except ProviderError:
        raise
    except Exception as e:
        raise _translate_error(provider, e, key) from None


# ------------------------------------------------------------------------------
# Conversations, kept in memory per visitor + provider + key + model
# ------------------------------------------------------------------------------
_lock = threading.Lock()
_conversations = OrderedDict()


def _conversation_key(user_id, provider, key, model):
    return f"{user_id}|{provider}|{fingerprint(key)}|{model}"


def _load(conv_key):
    with _lock:
        state = _conversations.get(conv_key)
        if state is not None:
            _conversations.move_to_end(conv_key)
        return state


def _save(conv_key, state):
    with _lock:
        _conversations[conv_key] = state
        _conversations.move_to_end(conv_key)
        while len(_conversations) > MAX_CONVERSATIONS:
            _conversations.popitem(last=False)


def reset_conversations():
    with _lock:
        _conversations.clear()


def _run_tool(tools, name, raw_input):
    """Runs one tool call. Returns (result_text, is_error)."""
    tool = next((t for t in tools if t.name == name), None)
    if tool is None:
        return f"Unknown tool '{name}'.", True
    args = raw_input
    if isinstance(raw_input, str):
        try:
            args = json.loads(raw_input or "{}")
        except json.JSONDecodeError:
            return "The tool input was not valid JSON. Please try again.", True
    if not isinstance(args, dict):
        return "The tool input must be a JSON object.", True
    missing = [p for p in tool.parameters.get("required", []) if p not in args]
    if missing:
        return f"Missing required input: {', '.join(missing)}.", True
    try:
        return str(tool.run(args)), False
    except Exception as e:
        return f"Tool '{name}' failed: {str(e)[:200]}", True


# ------------------------------------------------------------------------------
# Claude
# ------------------------------------------------------------------------------
# Models that take output_config.effort (Opus 4.5 and later, Sonnet 4.6 and later, all 5.x)
_CLAUDE_EFFORT = re.compile(r"^claude-(opus-4-[5-9]|sonnet-4-6|(opus|sonnet|haiku|fable|mythos)-5)")
# Models that support server-side refusal fallbacks
_CLAUDE_FALLBACK = re.compile(r"^claude-(fable-5|opus-5|sonnet-5-[56])")


def _chat_anthropic(key, model, system, history, message, tools):
    import anthropic

    client = anthropic.Anthropic(api_key=key, max_retries=2, timeout=180)
    claude_tools = [{"name": t.name, "description": t.description, "input_schema": t.parameters} for t in tools]
    messages = list(history) + [{"role": "user", "content": message}]
    request = dict(model=model, max_tokens=16000, system=system, messages=messages)
    if claude_tools:
        request["tools"] = claude_tools
    if _CLAUDE_EFFORT.match(model):
        request["output_config"] = {"effort": "low"}  # chat answers do well at low effort

    for _ in range(MAX_TOOL_ROUNDS):
        if _CLAUDE_FALLBACK.match(model):
            # If a safety classifier declines, the API retries on a suitable fallback model
            response = client.beta.messages.create(
                betas=["server-side-fallback-2026-07-01"], fallbacks="default", **request)
        else:
            response = client.messages.create(**request)
        messages.append({"role": "assistant", "content": response.content})

        if response.stop_reason == "pause_turn":
            continue
        if response.stop_reason != "tool_use":
            break
        results = []
        for block in response.content:
            if block.type == "tool_use":
                text, is_error = _run_tool(tools, block.name, block.input)
                result = {"type": "tool_result", "tool_use_id": block.id, "content": text}
                if is_error:
                    result["is_error"] = True
                results.append(result)
        messages.append({"role": "user", "content": results})
    else:
        return "I could not finish within the tool-call limit. Please ask a narrower question.", None

    text = "".join(b.text for b in response.content if b.type == "text").strip()
    if response.stop_reason == "refusal":
        return text or "Claude declined to answer this request.", None
    if response.stop_reason == "max_tokens":
        return (text + "\n\n(The answer was cut off at the length limit.)").strip(), None
    # Keep the conversation only after a normal finish, so no unanswered tool call is stored
    return text or "(No answer text was returned.)", messages


# ------------------------------------------------------------------------------
# OpenAI
# ------------------------------------------------------------------------------
def _chat_openai(key, model, system, history, message, tools):
    import openai

    client = openai.OpenAI(api_key=key, max_retries=2, timeout=180)
    oa_tools = [{"type": "function", "function": {"name": t.name, "description": t.description,
                                                  "parameters": t.parameters}} for t in tools]
    messages = list(history) + [{"role": "user", "content": message}]

    for _ in range(MAX_TOOL_ROUNDS):
        request = dict(model=model, messages=[{"role": "system", "content": system}] + messages)
        if oa_tools:
            request["tools"] = oa_tools
        choice = client.chat.completions.create(**request).choices[0]
        reply = choice.message
        entry = {"role": "assistant", "content": reply.content or ""}
        if reply.tool_calls:
            entry["tool_calls"] = [{"id": c.id, "type": "function",
                                    "function": {"name": c.function.name, "arguments": c.function.arguments}}
                                   for c in reply.tool_calls]
        messages.append(entry)
        if not reply.tool_calls:
            break
        for call in reply.tool_calls:
            text, _ = _run_tool(tools, call.function.name, call.function.arguments)
            messages.append({"role": "tool", "tool_call_id": call.id, "content": text})
    else:
        return "I could not finish within the tool-call limit. Please ask a narrower question.", None

    text = (reply.content or "").strip()
    if not text and getattr(reply, "refusal", None):
        return reply.refusal, None
    return text or "(No answer text was returned.)", messages


# ------------------------------------------------------------------------------
# Gemini (the SDK keeps the conversation and runs the tools itself)
# ------------------------------------------------------------------------------
def _chat_gemini(key, model, system, state, message, tools):
    from google import genai
    from google.genai import types

    if state is None:
        # The chat needs its client kept alive: a dropped client closes its connection
        client = genai.Client(api_key=key)
        chat = client.chats.create(
            model=model,
            config=types.GenerateContentConfig(system_instruction=system,
                                               tools=[t.py for t in tools if t.py]))
        state = (client, chat)
    response = state[1].send_message(message)
    return (response.text or "(No answer text was returned.)").strip(), state


# ------------------------------------------------------------------------------
def chat(provider, key, model, user_id, system, message, tools):
    """Sends one message with the visitor's key. Returns the answer text."""
    check_request(provider, model)
    if not key or len(key) > 300:
        raise ProviderError(f"Add your {PROVIDERS[provider]} API key first.", 400)

    conv_key = _conversation_key(user_id, provider, key, model)
    state = _load(conv_key)
    if provider != "gemini" and state is not None and len(state) > MAX_HISTORY_MESSAGES:
        state = None  # start a fresh conversation instead of cutting the old one

    try:
        if provider == "anthropic":
            text, new_state = _chat_anthropic(key, model, system, state or [], message, tools)
        elif provider == "openai":
            text, new_state = _chat_openai(key, model, system, state or [], message, tools)
        else:
            text, new_state = _chat_gemini(key, model, system, state, message, tools)
    except ProviderError:
        raise
    except Exception as e:
        raise _translate_error(provider, e, key) from None

    if new_state is not None:
        _save(conv_key, new_state)
    return text
