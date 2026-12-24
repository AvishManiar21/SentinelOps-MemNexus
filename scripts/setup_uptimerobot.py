# ==============================================================================
# Connect UptimeRobot to SentinelOps (UptimeRobot API v3).
#
# 1. Creates a Webhook integration that posts alerts to SentinelOps.
# 2. Creates HTTP monitors that use it (skipped if a monitor for that URL exists).
#
#   python scripts/setup_uptimerobot.py --dry-run     # show what would be sent
#   python scripts/setup_uptimerobot.py
#
# Reads from .env (or the environment):
#   UPTIMEROBOT_API_KEY   Main API key: dashboard > Integrations & API > API
#   WEBHOOK_SECRET        Same value as on the SentinelOps server
#   SENTINELOPS_URL       Defaults to https://sentinelops-api-xrjl.onrender.com
#   MONITOR_URLS          Comma-separated "Name=URL" pairs (default: the Task API)
#
# Note: each monitor pings its site every 5 minutes, which keeps a Render free
# service from sleeping and uses its free instance hours.
# ==============================================================================

import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

from dotenv import load_dotenv

load_dotenv()

API = "https://api.uptimerobot.com/v3"
API_KEY = os.getenv("UPTIMEROBOT_API_KEY", "")
SECRET = os.getenv("WEBHOOK_SECRET", "")
BASE = os.getenv("SENTINELOPS_URL", "https://sentinelops-api-xrjl.onrender.com").rstrip("/")
DEFAULT_MONITORS = "Task API=https://task-management-api-lm5q.onrender.com/api/docs"
MONITORS = [m.split("=", 1) for m in os.getenv("MONITOR_URLS", DEFAULT_MONITORS).split(",") if "=" in m]
DRY_RUN = "--dry-run" in sys.argv

# UptimeRobot fills in the *variables*; SentinelOps reads these field names
POST_VALUE = json.dumps({
    "monitor": "*monitorFriendlyName*",
    "url": "*monitorURL*",
    "alert_type": "*alertTypeFriendlyName*",
    "details": "*alertDetails*",
    "duration": "*alertDuration*",
    "source": "uptimerobot",
})


def call(method, path, body=None, command="sentinelops-setup"):
    req = urllib.request.Request(
        f"{API}{path}",
        data=json.dumps(body).encode() if body is not None else None,
        method=method,
        headers={
            "Authorization": f"Bearer {API_KEY}",
            "Content-Type": "application/json",
            "Accept": "application/json",
            "x-uptimerobot-client": "sentinelops-setup",
            "x-uptimerobot-command": command,
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:500]
        sys.exit(f"[ERROR] {method} {path} -> HTTP {e.code}: {detail}")


def items(response):
    if isinstance(response, list):
        return response
    for key in ("data", "items", "integrations", "monitors"):
        if isinstance(response.get(key), list):
            return response[key]
    return []


if not SECRET:
    sys.exit("[ERROR] WEBHOOK_SECRET is not set.")
webhook_url = f"{BASE}/api/webhook/alert?{urllib.parse.urlencode({'secret': SECRET})}"
integration = {
    "type": "Webhook",
    "data": {
        "friendlyName": "SentinelOps",
        "urlToNotify": webhook_url,
        "postValue": POST_VALUE,
        "sendAsJSON": True,
        "sendAsQueryString": False,
        "sendAsPostParameters": False,
        "enableNotificationsFor": "UpAndDown",
    },
}

if DRY_RUN:
    shown = json.loads(json.dumps(integration))
    shown["data"]["urlToNotify"] = webhook_url.replace(SECRET, "<WEBHOOK_SECRET>")
    print("Would create integration:\n" + json.dumps(shown, indent=2))
    for name, url in MONITORS:
        print(f"Would create monitor: {name} -> {url} (every 300 s)")
    sys.exit(0)

if not API_KEY:
    sys.exit("[ERROR] UPTIMEROBOT_API_KEY is not set.")

existing = [i for i in items(call("GET", "/integrations")) if (i.get("friendlyName") or i.get("name")) == "SentinelOps"]
if existing:
    integration_id = existing[0]["id"]
    print(f"[*] Using existing SentinelOps integration {integration_id}")
else:
    created = call("POST", "/integrations", integration)
    integration_id = created.get("id") or (created.get("data") or {}).get("id")
    print(f"[+] Created SentinelOps webhook integration {integration_id}")
if not integration_id:
    sys.exit("[ERROR] Could not read the integration id from UptimeRobot's response.")

known_urls = {m.get("url") for m in items(call("GET", "/monitors"))}
for name, url in MONITORS:
    if url in known_urls:
        print(f"[*] Monitor for {url} already exists, skipped")
        continue
    monitor = {
        "type": "HTTP",
        "friendlyName": name.strip(),
        "url": url.strip(),
        "interval": 300,
        "timeout": 30,
        "assignedAlertContacts": [{"alertContactId": integration_id, "threshold": 0, "recurrence": 0}],
    }
    created = call("POST", "/monitors", monitor, command="create-monitor")
    print(f"[+] Created monitor '{name}' ({created.get('id')}) -> {url}")

print("\n[*] Done. Pause a monitor or stop the site to see an incident appear in SentinelOps.")
