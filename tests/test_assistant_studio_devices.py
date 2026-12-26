import json
import struct
import time

import pytest

from artificial_intelligence import ai_client
from backend.services import assistant, events, store
from backend.services.devices import DeviceLink


# ---------------------------------------------------------------- assistant
def ask(api, conv, expect=200, **data):
    r = api("POST", f"conversations/{conv}/ask", expect, json=data)
    return [json.loads(line) for line in r.get_data(as_text=True).splitlines()] if expect == 200 else r


@pytest.fixture
def ai(monkeypatch):
    seen = {}

    def stream(messages, *_a):
        seen["messages"] = messages
        yield from seen.get("answer", "TCP garantit la livraison [1] et ceci est faux [9].").split(" ") if seen.get("split") else [seen.get("answer", "TCP garantit la livraison [1] et ceci est faux [9].")]
    monkeypatch.setattr(ai_client, "stream_chat", stream)
    return seen


def test_grounded_answer_keeps_only_real_citations(api, ai):
    course = api("POST", "courses", 201, json={"name": "Réseaux"})["id"]
    doc = api.upload("documents", b"TCP garantit la livraison des paquets.", "tcp.txt", subject_id=course)["id"]
    api.run_jobs()
    conv = api("POST", "conversations", 201, json={"subject_id": course})["id"]
    last = ask(api, conv, question="Que garantit TCP ?", subject_id=course)[-1]
    assert last["type"] == "done" and "[9]" not in last["content"] and last["grounding"] == "course"
    assert [(s["n"], s["type"], s["id"]) for s in last["sources"]] == [(1, "document", doc)]
    assert "TCP garantit la livraison des paquets" in ai["messages"][-1]["content"]
    saved = api("GET", f"conversations/{conv}")
    assert saved["title"] == "Que garantit TCP ?" and [m["role"] for m in saved["messages"]] == ["user", "assistant"]


def test_general_and_mixed_answers_are_labelled(api, ai):
    conv = api("POST", "conversations", 201, json={})["id"]
    ai["answer"] = "Paris."
    assert ask(api, conv, question="Capitale de la France ?")[-1]["grounding"] == "general"
    assert assistant.finish("A [1]\n\n## Connaissances générales\nB", [{"source_type": "document", "source_id": 1, "title": "t", "location": "p", "text": "x"}])[2] == "mixed"


def test_regenerate_attachments_and_errors(api, ai, monkeypatch):
    a = api.upload("documents", b"Alpha : la mitose cellulaire.", "a.txt")["id"]
    api.upload("documents", b"Beta : la mitose des plantes.", "b.txt")
    api.run_jobs()
    conv = api("POST", "conversations", 201, json={})["id"]
    ask(api, conv, question="mitose", attachments=[{"type": "document", "id": a, "title": "a"}])
    assert "Alpha" in ai["messages"][-1]["content"] and "Beta" not in ai["messages"][-1]["content"]
    ask(api, conv, regenerate=True)
    assert "Beta" not in ai["messages"][-1]["content"]
    assert len(api("GET", f"conversations/{conv}")["messages"]) == 2
    ask(api, conv, 400, question="  ")
    ask(api, 999, 404, question="x")

    def broken(*_a):
        raise RuntimeError("quota")
        yield
    monkeypatch.setattr(ai_client, "stream_chat", broken)
    assert ask(api, conv, question="encore")[-1] == {"type": "error", "message": "quota"}
    api("DELETE", f"conversations/{conv}/messages")
    assert api("GET", f"conversations/{conv}")["messages"] == []


# ---------------------------------------------------------------- classrooms and models
def glb(document=None):
    data = json.dumps(document or {"asset": {"version": "2.0"}, "meshes": [{"primitives": []}]}).encode()
    data += b" " * (-len(data) % 4)
    return b"glTF" + struct.pack("<II", 2, 20 + len(data)) + struct.pack("<I4s", len(data), b"JSON") + data


def thing(i="a", **kw):
    return {"id": i, "type": "table", "name": "Table", "position": [0, 0, 0], "rotation": [0, 0, 0], "scale": [1, 1, 1], **kw}


def test_classroom_is_saved_exactly(api):
    scene = {"objects": [thing(position=[1.25, 0, -2.5], rotation=[0, 0.7, 0], hidden=True), thing("b", type="camera", camera={"fov": 60})], "room": {"width": 8}}
    cid = api("POST", "classrooms", 201, json={"name": "Salle A", "scene": scene})["id"]
    assert api("GET", f"classrooms/{cid}")["scene"] == scene
    scene["objects"].pop()
    api("PATCH", f"classrooms/{cid}", json={"scene": scene, "name": "Salle B"})
    assert api("GET", "classrooms")["classrooms"][0]["objects"] == 1
    for bad in ({}, {"objects": [thing(), thing()]}, {"objects": [thing(scale=[1, 1])]}, {"objects": [thing(position=[None, 0, 0])]}):
        api("PATCH", f"classrooms/{cid}", 400, json={"scene": bad})
    assert api("GET", f"classrooms/{cid}")["scene"] == scene          # a refused save leaves the classroom intact
    api("DELETE", f"classrooms/{cid}")
    api("GET", f"classrooms/{cid}", 404)


def test_models_import_default_and_replace(api):
    a = api.upload("models", glb(), "desk.glb", category="table")
    b = api.upload("models", glb(), "desk2.glb", category="table", name="Bureau")
    api("PATCH", f"models/{a['id']}", json={"is_default": True})
    api("PATCH", f"models/{b['id']}", json={"is_default": True, "scale": 0.01})
    assert {m["id"]: m["is_default"] for m in api("GET", "models")["models"]} == {a["id"]: 0, b["id"]: 1}
    replaced = api.upload(f"models/{a['id']}/file", glb({"asset": {}, "meshes": [{"name": "new", "primitives": []}]}), "v2.glb", 200)
    assert replaced["path"] != a["path"] and b"new" in api("GET", f"models/{a['id']}/file").data
    api("POST", "classrooms", 201, json={"name": "S", "scene": {"objects": [thing(model_id=a["id"])]}})
    assert api("GET", f"models/{a['id']}/usage")["classrooms"] == ["S"]
    api("DELETE", f"models/{a['id']}")


@pytest.mark.parametrize("data,name,reason", [
    (b"nope" * 10, "x.glb", "pas un GLB"), (b"{}", "x.gltf", "non pris en charge"),
    (glb({"meshes": [{}], "buffers": [{"uri": "scene.bin"}]}), "x.glb", "fichiers séparés"),
    (glb({"meshes": [{}], "extensionsRequired": ["KHR_draco_mesh_compression"]}), "x.glb", "sans compression"),
    (glb({"nodes": []}), "x.glb", "aucune géométrie")])
def test_bad_models_are_refused(api, data, name, reason):
    assert reason in api.upload("models", data, name, 400, category="table")["error"]


# ---------------------------------------------------------------- recording lifecycle with the device
class Broker:
    def __init__(self):
        self.sent = []

    def publish(self, topic, payload, qos=0):
        self.sent.append(json.loads(payload))


@pytest.fixture
def link(api, monkeypatch):
    commands = []
    monkeypatch.setattr(events, "publish", lambda kind, target=None, /, **d: commands.append(d) if kind == "capture_command" else None)
    monkeypatch.setattr(events, "capture_host", lambda: "window")
    d = DeviceLink()
    d.client, d.broker, d.base = Broker(), "connected", "base"
    d.commands = commands
    d.say = lambda state, session="": d._handle("state", json.dumps({"state": state, "session": session}).encode())
    yield d
    d._disarm()


def actions(link):
    return [c["action"] for c in link.commands]


def test_start_and_stop_from_the_application(link):
    link.say("idle")
    session = link.begin("iot")
    assert link.client.sent[-1]["action"] == "start" and actions(link) == [] and link.recording["state"] == "starting"
    link.say("recording", session)                       # the camera starts only after the device has confirmed
    assert actions(link) == ["start"] and link.recording["state"] == "starting"
    link.camera(session, "recording")
    assert link.recording["state"] == "recording"
    with pytest.raises(RuntimeError):
        link.begin("local")
    link.end()
    assert link.client.sent[-1]["action"] == "stop" and actions(link) == ["start", "stop"]
    link.camera(session, "stopped")
    assert link.recording["state"] == "stopping"         # still waiting for the device
    link.say("idle")
    assert link.recording["state"] == "idle" and link.recording["error"] is None


def test_buttons_on_the_device(link):
    link.say("idle")
    link._handle("event", b'{"type":"photo","session":"wokwi_1"}')
    assert link.commands[-1] == {"action": "photo", "session": "wokwi_1"}
    link._handle("event", b'{"type":"record_toggle"}')
    session = link.recording["session"]
    link.say("recording", session)
    link.camera(session, "recording")
    link._handle("event", b'{"type":"record_toggle"}')
    assert link.recording["state"] == "stopping"


def test_unexpected_stops(link):
    link.say("idle")
    for incident, word in (("offline", "déconnecté"), ("idle", "arrêté")):
        link.say("idle")
        session = link.begin("iot")
        link.say("recording", session)
        link.camera(session, "recording")
        link.say(incident)
        assert link.recording["state"] == "stopping" and actions(link)[-1] == "stop"
        link.camera(session, "stopped")
        assert link.recording["state"] == "idle" and word in link.recording["error"]


def test_refusals_and_timeouts(link):
    with pytest.raises(RuntimeError, match="hors ligne"):
        link.begin("iot")
    link._handle("status", b"ESP32 connecte")
    with pytest.raises(RuntimeError, match="ancien programme"):
        link.begin("iot")
    link.say("idle")
    store.update({"iot.ack_timeout": 2})
    link.begin("iot")
    time.sleep(2.4)
    assert link.recording["state"] == "idle" and "pas confirmé" in link.recording["error"]
    assert link.client.sent[-1]["action"] == "stop" and actions(link)[-1] == "cancel"
    store.update({"iot.allow_camera": False})
    link.commands.clear()
    link._handle("event", b'{"type":"photo","session":"x"}')
    assert link.commands == []


def test_local_recording_needs_no_device(link):
    session = link.begin("local")
    assert actions(link) == ["start"]
    link.camera(session, "error", "Camera in use")
    assert link.recording["state"] == "idle" and link.recording["error"] == "Camera in use"
    session = link.begin("local")
    link.camera(session, "recording")
    link.camera(session, "stopped")
    assert link.recording["state"] == "idle" and link.client.sent == []


def test_old_retained_state_is_ignored(link):
    link._handle("state", b'{"state":"idle"}', retained=True)
    assert link.device["state"] == "offline"
    link._handle("state", b"not json at all") if False else None
    with pytest.raises(ValueError):
        link._handle("state", b"not json")


# ---------------------------------------------------------------- access and secrets
def test_other_computers_and_sites_are_refused(api):
    get = api.raw.get
    assert get("/api/v2/courses", environ_overrides={"REMOTE_ADDR": "192.168.1.9"}).status_code == 403
    assert get("/api/sessions", environ_overrides={"REMOTE_ADDR": "192.168.1.9"}).status_code == 403
    assert get("/api/health", environ_overrides={"REMOTE_ADDR": "192.168.1.9"}).status_code == 200
    assert get("/api/v2/courses", headers={"Host": "rebind.example"}).status_code == 403
    assert api.raw.post("/api/v2/courses", json={"name": "x"}, headers={"Origin": "http://evil.example"}).status_code == 403


def test_api_key_is_never_returned(api, monkeypatch):
    monkeypatch.setenv("GROQ_API_KEY", "secret-value-123")
    data = api("GET", "settings")
    assert data["has_api_key"] is True and "secret-value-123" not in json.dumps(data)


def test_window_allowed_to_use_the_camera_is_preferred():
    from backend.services import events
    ready, newer = events.stream("ready", True), events.stream("newer")
    next(ready), next(newer)
    try:
        assert events.capture_host() == "ready"
        ready.close()
        assert events.capture_host() == "newer"
    finally:
        newer.close()


def test_uncited_strict_answer_is_not_called_general_knowledge():
    from backend.services.assistant import finish
    assert finish("Not in the excerpts.", [], strict=True)[2] == "none"
    assert finish("Canberra.", [])[2] == "general"


def test_silent_device_is_pinged_then_declared_offline(monkeypatch):
    from backend.services import devices
    link, sent = devices.link, []
    monkeypatch.setattr(link, "_send", lambda action, session=None: sent.append(action))
    monkeypatch.setattr(link, "broker", "connected")
    before = dict(link.device)
    try:
        link.device.update(state="idle", legacy=False, seen=devices.time.time() - 70)
        link.check_alive()
        assert sent == ["ping"] and link.device["state"] == "idle"
        link.device["seen"] = devices.time.time() - devices.STALE - 1
        link.check_alive()
        assert link.device["state"] == "offline"
    finally:
        link.device.update(before)
