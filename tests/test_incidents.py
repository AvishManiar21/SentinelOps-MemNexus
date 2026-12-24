import importlib
import logging

import mongomock
import pytest


@pytest.fixture
def setup(monkeypatch):
    monkeypatch.setenv("GITHUB_ISSUES_TOKEN", "test-token")
    monkeypatch.setenv("GITHUB_ISSUES_REPO", "someone/incidents")
    import incidents
    incidents = importlib.reload(incidents)

    calls = []

    def fake_github(method, path, body=None):
        calls.append((method, path, body))
        if method == "POST" and path.endswith("/issues"):
            return {"number": 7, "html_url": "https://github.com/someone/incidents/issues/7"}
        return {}

    monkeypatch.setattr(incidents, "_github", fake_github)
    db = mongomock.MongoClient().db
    sources = [{"title": "Docker Container Restart Loop", "score": 0.91}]
    service = incidents.IncidentService(db, lambda alert: ("Check the logs.", sources), logging.getLogger("t"))
    return incidents, service, db, calls


UPTIMEROBOT_DOWN = {
    "monitorFriendlyName": "Task API",
    "monitorURL": "https://example.onrender.com",
    "alertTypeFriendlyName": "Down",
    "alertDetails": "Connection Timeout",
}


def test_normalize_uptimerobot_variables(setup):
    incidents, *_ = setup
    a = incidents.normalize_alert(UPTIMEROBOT_DOWN)
    assert a["monitor"] == "Task API" and a["status"] == "down"
    assert a["source"] == "uptimerobot" and a["severity"] == "CRITICAL"
    up = incidents.normalize_alert(dict(UPTIMEROBOT_DOWN, alertTypeFriendlyName="Up"))
    assert up["status"] == "up" and up["title"] == "Task API is back up"


def test_normalize_generic_payload(setup):
    incidents, *_ = setup
    a = incidents.normalize_alert({"alert_name": "CPU high", "severity": "warning", "description": "98%"})
    assert a["monitor"] == "CPU high" and a["severity"] == "WARNING" and a["details"] == "98%"


def test_down_alert_creates_incident_and_issue(setup):
    _, service, db, calls = setup
    incident_id, action = service.receive(UPTIMEROBOT_DOWN, background=False)
    assert action == "created"
    doc = db.incidents.find_one()
    assert doc["status"] == "open" and doc["diagnosis"] == "Check the logs."
    assert doc["issue_number"] == 7 and doc["grounding_sources"][0]["score"] == 0.91
    method, path, body = calls[0]
    assert (method, path) == ("POST", "/repos/someone/incidents/issues")
    assert "Task API is down" in body["title"] and "91% match" in body["body"]


def test_repeat_down_alert_does_not_open_second_issue(setup):
    _, service, db, calls = setup
    service.receive(UPTIMEROBOT_DOWN, background=False)
    _, action = service.receive(UPTIMEROBOT_DOWN, background=False)
    assert action == "duplicate"
    assert db.incidents.count_documents({}) == 1
    assert db.incidents.find_one()["repeat_alerts"] == 1
    assert len([c for c in calls if c[1].endswith("/issues")]) == 1


def test_up_alert_resolves_and_closes_issue(setup):
    _, service, db, calls = setup
    service.receive(UPTIMEROBOT_DOWN, background=False)
    _, action = service.receive(dict(UPTIMEROBOT_DOWN, alertTypeFriendlyName="Up"), background=False)
    assert action == "resolved"
    assert db.incidents.find_one()["status"] == "resolved"
    assert ("PATCH", "/repos/someone/incidents/issues/7") in [(m, p) for m, p, _ in calls]
    assert any(p.endswith("/issues/7/comments") for _, p, _ in calls)


def test_up_alert_without_open_incident_is_ignored(setup):
    _, service, db, _ = setup
    _, action = service.receive(dict(UPTIMEROBOT_DOWN, alertTypeFriendlyName="Up"), background=False)
    assert action == "ignored" and db.incidents.count_documents({}) == 0


def test_failed_diagnosis_still_opens_issue(setup):
    incidents, _, db, calls = setup

    def broken(alert):
        raise RuntimeError("429 quota")

    service = incidents.IncidentService(db, broken, logging.getLogger("t"))
    service.receive(UPTIMEROBOT_DOWN, background=False)
    doc = db.incidents.find_one()
    assert doc["status"] == "open" and "quota" in doc["diagnosis"] and "429" not in doc["diagnosis"]
    assert "429 quota" in doc["diagnosis_error"]
    assert calls and calls[0][1].endswith("/issues")


def test_no_github_when_not_configured(setup, monkeypatch):
    incidents, _, db, calls = setup
    monkeypatch.setattr(incidents, "GITHUB_TOKEN", "")
    service = incidents.IncidentService(db, lambda a: ("ok", []), logging.getLogger("t"))
    service.receive(UPTIMEROBOT_DOWN, background=False)
    assert calls == [] and db.incidents.find_one()["issue_number"] is None


def test_recent_returns_json_ready_documents(setup):
    _, service, _, _ = setup
    service.receive(UPTIMEROBOT_DOWN, background=False)
    item = service.recent()[0]
    assert isinstance(item["id"], str) and isinstance(item["created_at"], str)
    assert "_id" not in item
