import importlib
import logging

import pytest
from flask import Flask, jsonify


@pytest.fixture
def make_app(monkeypatch):
    def _make(access_code="letmein", webhook_secret="hook", per_minute=2, per_day=100):
        monkeypatch.setenv("ACCESS_CODE", access_code)
        monkeypatch.setenv("WEBHOOK_SECRET", webhook_secret)
        monkeypatch.setenv("AI_REQUESTS_PER_MINUTE", str(per_minute))
        monkeypatch.setenv("AI_REQUESTS_PER_DAY", str(per_day))
        import guard
        guard = importlib.reload(guard)
        app = Flask(__name__)
        guard.install(app, logging.getLogger("test"))

        @app.route("/api/health")
        def health():
            return jsonify(ok=True)

        @app.route("/api/chat", methods=["POST"])
        def chat():
            return jsonify(answer="hi")

        @app.route("/api/incidents")
        def incidents():
            return jsonify(incidents=[])

        @app.route("/api/webhook/alert", methods=["POST"])
        def webhook():
            return jsonify(status="accepted"), 202

        return app.test_client()
    return _make


def test_health_is_open(make_app):
    assert make_app().get("/api/health").status_code == 200


def test_api_needs_access_code(make_app):
    c = make_app()
    r = c.get("/api/incidents")
    assert r.status_code == 401
    assert r.get_json()["code"] == "access_code"
    assert c.get("/api/incidents", headers={"X-Access-Code": "wrong"}).status_code == 401
    assert c.get("/api/incidents", headers={"X-Access-Code": "letmein"}).status_code == 200


def test_access_check_endpoint(make_app):
    c = make_app()
    assert c.get("/api/access/check").status_code == 401
    assert c.get("/api/access/check", headers={"X-Access-Code": "letmein"}).get_json() == {"ok": True}


def test_webhook_uses_secret_not_access_code(make_app):
    c = make_app()
    assert c.post("/api/webhook/alert", json={}).status_code == 401
    assert c.post("/api/webhook/alert", json={}, headers={"X-Access-Code": "letmein"}).status_code == 401
    assert c.post("/api/webhook/alert", json={}, headers={"X-Webhook-Secret": "hook"}).status_code == 202
    assert c.post("/api/webhook/alert?secret=hook", json={}).status_code == 202


def test_webhook_rejected_when_no_secret_configured(make_app):
    c = make_app(webhook_secret="")
    assert c.post("/api/webhook/alert?secret=", json={}).status_code == 401


def test_rate_limit_per_visitor(make_app):
    c = make_app(per_minute=2)
    h = {"X-Access-Code": "letmein", "X-Forwarded-For": "1.2.3.4"}
    assert c.post("/api/chat", headers=h).status_code == 200
    assert c.post("/api/chat", headers=h).status_code == 200
    r = c.post("/api/chat", headers=h)
    assert r.status_code == 429 and r.get_json()["code"] == "rate_limited"
    # A different visitor is not affected
    h2 = dict(h, **{"X-Forwarded-For": "5.6.7.8"})
    assert c.post("/api/chat", headers=h2).status_code == 200


def test_daily_cap(make_app):
    c = make_app(per_minute=100, per_day=3)
    for ip in ("1.1.1.1", "2.2.2.2", "3.3.3.3"):
        assert c.post("/api/chat", headers={"X-Access-Code": "letmein", "X-Forwarded-For": ip}).status_code == 200
    r = c.post("/api/chat", headers={"X-Access-Code": "letmein", "X-Forwarded-For": "4.4.4.4"})
    assert r.status_code == 429 and "daily" in r.get_json()["error"]


def test_non_ai_routes_are_not_rate_limited(make_app):
    c = make_app(per_minute=1)
    h = {"X-Access-Code": "letmein"}
    for _ in range(5):
        assert c.get("/api/incidents", headers=h).status_code == 200


def test_mcp_read_tools_get_the_preconfigured_connection():
    import guard
    args, refusal = guard.prepare_mcp_call("find", {"database": "memnexus_db", "collection": "users"})
    assert refusal is None and args["connectionId"] == "preconfigured"
    args, _ = guard.prepare_mcp_call("count", {"connectionId": "other", "database": "d", "collection": "c"})
    assert args["connectionId"] == "other"


def test_mcp_write_and_connect_tools_are_refused():
    import guard
    for tool in ("drop-collection", "drop-database", "delete-many", "insert-many",
                 "update-many", "connect", "export", "create-index"):
        args, refusal = guard.prepare_mcp_call(tool, {})
        assert args is None and "not allowed" in refusal, tool


def test_mcp_aggregate_write_stages_are_refused():
    import guard
    for stage in ("$out", "$merge"):
        args, refusal = guard.prepare_mcp_call("aggregate", {"pipeline": [{"$match": {}}, {stage: "x"}]})
        assert args is None and stage in refusal
    args, refusal = guard.prepare_mcp_call("aggregate", {"pipeline": [{"$group": {"_id": "$role"}}]})
    assert refusal is None


def test_own_key_chats_skip_the_daily_cap_but_not_the_minute_limit(make_app):
    c = make_app(per_minute=2, per_day=1)
    h = {"X-Access-Code": "letmein"}
    assert c.post("/api/chat", headers=h).status_code == 200
    assert c.post("/api/chat", headers=h).status_code == 429  # shared daily cap reached
    own = dict(h, **{"X-Provider-Key": "sk-visitor"})
    assert c.post("/api/chat", headers=own).status_code == 200
    r = c.post("/api/chat", headers=own)
    assert r.status_code == 429 and "wait" in r.get_json()["error"]
