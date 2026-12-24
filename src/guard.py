"""Access control and rate limiting for the public SentinelOps API.

Every /api/* call needs the X-Access-Code header to match ACCESS_CODE, except
the health check and the alert webhooks, which use their own secret. Calls
that spend Gemini quota are also rate limited per visitor and capped per day.

The limits are kept in memory. That is enough for the single gunicorn worker
this app runs with; they reset when the server restarts.
"""

import hmac
import os
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timezone

from flask import jsonify, request

ACCESS_CODE = os.getenv("ACCESS_CODE", "")
WEBHOOK_SECRET = os.getenv("WEBHOOK_SECRET", "")
AI_REQUESTS_PER_MINUTE = int(os.getenv("AI_REQUESTS_PER_MINUTE", "5"))
AI_REQUESTS_PER_DAY = int(os.getenv("AI_REQUESTS_PER_DAY", "150"))

# Paths that need no access code
OPEN_PATHS = {"/", "/api/health"}
# Webhooks check WEBHOOK_SECRET instead of the access code
WEBHOOK_PREFIX = "/api/webhook/"
# Paths that call Gemini and therefore count against the limits
AI_PATHS = {"/api/chat", "/api/diagnose", "/api/incidents/test",
            "/api/runbook/ingest", "/api/runbook/ingest-library", "/api/models"}
# With their own API key a visitor pays for the AI, so the shared daily cap
# does not apply; the per-minute limit still does.
OWN_KEY_PATHS = {"/api/chat", "/api/models"}

_lock = threading.Lock()
_recent = defaultdict(deque)  # client id -> timestamps of AI calls in the last minute
_day = {"date": None, "count": 0}


def secrets_match(provided, expected):
    """Constant-time comparison; an unset expected value never matches."""
    if not expected or not provided:
        return False
    return hmac.compare_digest(str(provided).encode(), str(expected).encode())


def client_id():
    """The visitor's IP. Render puts the real client first in X-Forwarded-For."""
    forwarded = request.headers.get("X-Forwarded-For", "")
    return forwarded.split(",")[0].strip() or request.remote_addr or "unknown"


def check_ai_quota(cid, now=None, shared=True):
    """Records one AI call for cid. Returns an error message if a limit is hit.

    shared=False is for calls made with the visitor's own key: they skip the
    daily cap of the demo's shared key.
    """
    now = now or time.time()
    today = datetime.now(timezone.utc).date()
    with _lock:
        if _day["date"] != today:
            _day["date"], _day["count"] = today, 0
        if shared and _day["count"] >= AI_REQUESTS_PER_DAY:
            return "The demo has reached its daily AI limit. Please try again tomorrow."
        calls = _recent[cid]
        while calls and now - calls[0] > 60:
            calls.popleft()
        if len(calls) >= AI_REQUESTS_PER_MINUTE:
            wait = int(60 - (now - calls[0])) + 1
            return f"Too many requests. Please wait {wait} seconds."
        calls.append(now)
        if shared:
            _day["count"] += 1
    return None


def webhook_secret_ok():
    """UptimeRobot can't always send custom headers, so ?secret= is accepted too."""
    provided = request.headers.get("X-Webhook-Secret") or request.args.get("secret")
    return secrets_match(provided, WEBHOOK_SECRET)


def install(app, logger):
    """Registers the access check on the Flask app."""
    if not ACCESS_CODE:
        logger.warning("[Guard] ACCESS_CODE is not set: the API is open to anyone")
    if not WEBHOOK_SECRET:
        logger.warning("[Guard] WEBHOOK_SECRET is not set: alert webhooks are disabled")

    @app.before_request
    def _guard():
        path = request.path
        if request.method == "OPTIONS" or path in OPEN_PATHS or not path.startswith("/api/"):
            return None

        if path.startswith(WEBHOOK_PREFIX):
            if not webhook_secret_ok():
                logger.warning(f"[Guard] Rejected webhook call from {client_id()}")
                return jsonify({"error": "Unauthorized: invalid or missing webhook secret"}), 401
        elif ACCESS_CODE and not secrets_match(request.headers.get("X-Access-Code"), ACCESS_CODE):
            return jsonify({"error": "Access code required", "code": "access_code"}), 401

        if path in AI_PATHS or path.startswith(WEBHOOK_PREFIX):
            own_key = path in OWN_KEY_PATHS and bool(request.headers.get("X-Provider-Key", "").strip())
            message = check_ai_quota(client_id(), shared=not own_key)
            if message:
                return jsonify({"error": message, "code": "rate_limited"}), 429
        return None

    @app.route("/api/access/check", methods=["GET"])
    def _access_check():
        # Reached only when the before_request check passed
        return jsonify({"ok": True})


# ------------------------------------------------------------------------------
# MongoDB MCP tool policy (the AI can call these tools on the public demo)
# ------------------------------------------------------------------------------
MCP_ALLOWED_TOOLS = frozenset({
    "find", "aggregate", "count", "list-databases", "list-collections",
    "collection-schema", "collection-indexes", "collection-storage-size",
    "db-stats", "explain",
})
_WRITE_STAGES = ('"$out"', '"$merge"')


def prepare_mcp_call(tool_name, arguments):
    """Returns (arguments, None) for an allowed call, or (None, reason) to refuse it.

    Only read tools are allowed, aggregation stages that write are refused,
    and the configured connection is used when the AI does not name one.
    """
    if tool_name not in MCP_ALLOWED_TOOLS:
        return None, f"Tool '{tool_name}' is not allowed. Allowed tools: {', '.join(sorted(MCP_ALLOWED_TOOLS))}"
    args = dict(arguments or {})
    import json
    if any(stage in json.dumps(args.get("pipeline", "")) for stage in _WRITE_STAGES):
        return None, "Aggregation stages that write data ($out, $merge) are not allowed."
    # mongodb-mcp-server 3.x needs a connectionId; the configured URI is "preconfigured"
    args.setdefault("connectionId", "preconfigured")
    return args, None
