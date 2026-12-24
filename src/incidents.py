"""Real incident pipeline: monitoring alert -> AI diagnosis -> GitHub issue.

An alert (from UptimeRobot or any JSON webhook) is saved in the MongoDB
`incidents` collection and diagnosed in a background thread, so the webhook
answers right away. When GITHUB_ISSUES_TOKEN and GITHUB_ISSUES_REPO are set,
a "down" alert opens an issue with the diagnosis and matched runbooks, and
the matching "up" alert comments on it and closes it.
"""

import json
import os
import threading
import urllib.error
import urllib.request
from datetime import datetime, timezone

from bson import ObjectId

GITHUB_TOKEN = os.getenv("GITHUB_ISSUES_TOKEN", "")
GITHUB_REPO = os.getenv("GITHUB_ISSUES_REPO", "")  # e.g. AvishManiar21/sentinelops-incidents
GITHUB_API = "https://api.github.com"


def utcnow():
    return datetime.now(timezone.utc)


def normalize_alert(data):
    """Maps an UptimeRobot or generic webhook payload to one alert shape."""
    data = data or {}
    monitor = (data.get("monitor") or data.get("monitorFriendlyName")
               or data.get("alert_name") or data.get("title") or data.get("name") or "Unknown monitor")
    alert_type = str(data.get("alert_type") or data.get("alertTypeFriendlyName") or data.get("status") or "down")
    is_up = alert_type.strip().lower() in ("up", "resolved", "ok", "2")
    details = (data.get("details") or data.get("alertDetails") or data.get("description")
               or data.get("message") or "No details provided")
    url = data.get("url") or data.get("monitorURL") or ""
    source = data.get("source") or ("uptimerobot" if "monitorFriendlyName" in data else "webhook")
    severity = data.get("severity") or ("INFO" if is_up else "CRITICAL")
    title = f"{monitor} is {'back up' if is_up else 'down'}"
    return {
        "monitor": str(monitor)[:200],
        "url": str(url)[:500],
        "status": "up" if is_up else "down",
        "severity": str(severity).upper()[:20],
        "details": str(details)[:2000],
        "duration": str(data.get("duration") or data.get("alertDuration") or ""),
        "source": str(source)[:50],
        "title": title[:250],
    }


def _github(method, path, body=None):
    req = urllib.request.Request(
        f"{GITHUB_API}{path}",
        data=json.dumps(body).encode() if body is not None else None,
        method=method,
        headers={
            "Authorization": f"Bearer {GITHUB_TOKEN}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "Content-Type": "application/json",
            "User-Agent": "sentinelops-incident-bot",
        },
    )
    with urllib.request.urlopen(req, timeout=20) as r:
        return json.loads(r.read() or b"{}")


def issue_body(alert, diagnosis, sources):
    lines = [
        f"**Monitor:** {alert['monitor']}",
        f"**URL:** {alert['url'] or 'n/a'}",
        f"**Severity:** {alert['severity']}",
        f"**Source:** {alert['source']}",
        f"**Details:** {alert['details']}",
        "",
        "## Matched runbooks (MongoDB Atlas Vector Search)",
    ]
    if sources:
        lines += [f"- {s.get('title')} ({round(float(s.get('score', 0)) * 100)}% match)" for s in sources]
    else:
        lines.append("- No runbook matched")
    lines += ["", "## Diagnosis", diagnosis or "_No diagnosis was produced._", "",
              "---", "_Opened automatically by SentinelOps. Closed automatically when the monitor is back up._"]
    return "\n".join(lines)


def failed_diagnosis_text(error):
    """A short note for the incident when the AI step fails. The full error is kept in diagnosis_error."""
    text = str(error)
    if "RESOURCE_EXHAUSTED" in text or "429" in text:
        reason = "the AI quota for this server is used up for now"
    elif "UNAVAILABLE" in text or "503" in text:
        reason = "the AI model was overloaded"
    else:
        reason = "the AI step returned an error"
    return (f"Automatic diagnosis failed because {reason}. Follow your usual runbook for this service. "
            "Sending the alert again after the incident is resolved will retry the diagnosis.")


class IncidentService:
    def __init__(self, db, diagnose_fn, logger):
        """diagnose_fn(alert) -> (diagnosis_text, grounding_sources)"""
        self.db = db
        self.diagnose_fn = diagnose_fn
        self.logger = logger

    @property
    def github_enabled(self):
        return bool(GITHUB_TOKEN and GITHUB_REPO)

    def _col(self):
        if self.db is None:
            raise RuntimeError("MongoDB is not connected")
        return self.db.incidents

    def receive(self, payload, background=True):
        """Saves the alert and starts handling it. Returns (incident_id, action)."""
        alert = normalize_alert(payload)
        col = self._col()
        open_incident = col.find_one(
            {"monitor": alert["monitor"], "status": {"$in": ["diagnosing", "open"]}},
            sort=[("created_at", -1)])

        if alert["status"] == "up":
            if not open_incident:
                self.logger.info(f"[Incidents] '{alert['monitor']}' is up and had no open incident")
                return None, "ignored"
            col.update_one({"_id": open_incident["_id"]},
                           {"$set": {"status": "resolved", "resolved_at": utcnow(),
                                     "resolution": alert["details"]}})
            self._run(self._close_issue, open_incident["_id"], alert, background)
            return str(open_incident["_id"]), "resolved"

        if open_incident:
            # The monitor is still down: don't open a second issue for the same outage
            col.update_one({"_id": open_incident["_id"]},
                           {"$inc": {"repeat_alerts": 1}, "$set": {"last_alert_at": utcnow()}})
            return str(open_incident["_id"]), "duplicate"

        doc = dict(alert, created_at=utcnow(), status="diagnosing", diagnosis=None,
                   grounding_sources=[], issue_number=None, issue_url=None, repeat_alerts=0)
        incident_id = col.insert_one(doc).inserted_id
        self._run(self._diagnose_and_report, incident_id, alert, background)
        return str(incident_id), "created"

    def _run(self, fn, incident_id, alert, background):
        if background:
            threading.Thread(target=fn, args=(incident_id, alert), daemon=True).start()
        else:
            fn(incident_id, alert)

    def _diagnose_and_report(self, incident_id, alert):
        col = self._col()
        try:
            diagnosis, sources = self.diagnose_fn(alert)
            update = {"status": "open", "diagnosis": diagnosis, "grounding_sources": sources,
                      "diagnosed_at": utcnow()}
            col.update_one({"_id": incident_id}, {"$set": update})
            self.logger.info(f"[Incidents] Diagnosed '{alert['monitor']}' with {len(sources)} runbooks")
        except Exception as e:
            self.logger.error(f"[Incidents] Diagnosis failed for '{alert['monitor']}': {e}")
            diagnosis, sources = failed_diagnosis_text(e), []
            col.update_one({"_id": incident_id}, {"$set": {"status": "open", "diagnosis": diagnosis,
                                                           "diagnosis_error": str(e)[:500]}})

        if not self.github_enabled:
            return
        try:
            issue = _github("POST", f"/repos/{GITHUB_REPO}/issues", {
                "title": f"[SentinelOps] {alert['title']}",
                "body": issue_body(alert, diagnosis, sources),
                "labels": ["incident", alert["severity"].lower()],
            })
            col.update_one({"_id": incident_id}, {"$set": {"issue_number": issue.get("number"),
                                                           "issue_url": issue.get("html_url")}})
            self.logger.info(f"[Incidents] Opened GitHub issue #{issue.get('number')}")
        except urllib.error.HTTPError as e:
            self.logger.error(f"[Incidents] GitHub issue creation failed: HTTP {e.code}")
            col.update_one({"_id": incident_id}, {"$set": {"issue_error": f"HTTP {e.code}"}})
        except Exception as e:
            self.logger.error(f"[Incidents] GitHub issue creation failed: {e}")
            col.update_one({"_id": incident_id}, {"$set": {"issue_error": str(e)[:200]}})

    def _close_issue(self, incident_id, alert):
        incident = self._col().find_one({"_id": incident_id})
        number = incident and incident.get("issue_number")
        if not (self.github_enabled and number):
            return
        try:
            _github("POST", f"/repos/{GITHUB_REPO}/issues/{number}/comments",
                    {"body": f"✅ **{alert['monitor']}** is back up. {alert['details']}".strip()})
            _github("PATCH", f"/repos/{GITHUB_REPO}/issues/{number}",
                    {"state": "closed", "state_reason": "completed"})
            self.logger.info(f"[Incidents] Closed GitHub issue #{number}")
        except Exception as e:
            self.logger.error(f"[Incidents] Closing GitHub issue #{number} failed: {e}")

    def recent(self, limit=20):
        out = []
        for d in self._col().find({}, sort=[("created_at", -1)], limit=limit):
            d["id"] = str(d.pop("_id"))
            for k, v in list(d.items()):
                if isinstance(v, datetime):
                    d[k] = v.replace(tzinfo=timezone.utc).isoformat() if v.tzinfo is None else v.isoformat()
                elif isinstance(v, ObjectId):
                    d[k] = str(v)
            out.append(d)
        return out
