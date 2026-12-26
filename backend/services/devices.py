"""Recording lifecycle and link with the IoT device (Wokwi or a real ESP32) over MQTT.

The device decides when a recording starts and stops; the pixels come from the camera of the open application window.
A start is only confirmed once the device has acknowledged it AND the camera reports that it records."""
import json
import logging
import re
import threading
import time
import uuid

from backend.database import create_alert
from backend.services import events, store

log = logging.getLogger("eduvision.devices")
SESSION = re.compile(r"[A-Za-z0-9_-]{1,64}")
STALE = 240          # seconds; a busy simulation can run ten times slower than real time, heartbeat included


class DeviceLink:
    def __init__(self):
        self.lock = threading.RLock()
        self.client, self.base, self.config = None, "", None
        self.broker = "disabled"      # disabled, connecting, connected, error
        self.broker_error = None
        self.device = {"state": "offline", "session": None, "seen": 0, "legacy": False}
        # idle, starting, recording, stopping
        self.recording = {"state": "idle", "session": None, "via": None, "started_at": None, "camera": False, "device_ok": False, "error": None}
        self._timer = None
        self._attempt = 0
        self.on_audio = None          # set by the API layer: fn(session, wav_bytes)

    # ------------------------------------------------ status
    def status(self):
        with self.lock:
            device = dict(self.device)
            if device["state"] != "offline" and time.time() - device["seen"] > STALE and not device["legacy"]:
                device["state"] = "offline"
            return {"enabled": store.get("iot.enabled"), "broker": self.broker, "broker_error": self.broker_error, "topic": self.base,
                    "device": device["state"], "device_seen": device["seen"] or None, "device_legacy": device["legacy"], "recording": dict(self.recording)}

    def _changed(self):
        events.publish("device", **self.status())

    # ------------------------------------------------ connection
    def start(self):
        """(Re)connects with the current settings; does nothing when they have not changed."""
        config = (store.get("iot.enabled"), store.get("iot.broker"), store.get("iot.port"), store.get("iot.topic").strip("/"))
        with self.lock:
            if config == self.config:
                return
            self.stop()
            self.config = config
            enabled, broker, port, self.base = config
            if not enabled or not self.base:
                self.broker = "disabled"
                self._changed()
                return
            import paho.mqtt.client as mqtt
            client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
            client.on_connect, client.on_disconnect, client.on_message = self._on_connect, self._on_disconnect, self._on_message
            client.on_connect_fail = lambda *a: self._broker_failed("Le broker MQTT est injoignable")
            client.reconnect_delay_set(2, 30)
            self.client, self.broker, self.broker_error = client, "connecting", None
            client.connect_async(broker, port, keepalive=30)
            client.loop_start()
        self._changed()

    def stop(self):
        with self.lock:
            client, self.client, self.config = self.client, None, None
            self.broker, self.device["state"] = "disabled", "offline"
        if client:
            client.disconnect()
            client.loop_stop()

    def _broker_failed(self, message):
        self.broker, self.broker_error = "error", message
        self._changed()

    def _on_connect(self, client, _userdata, _flags, reason, _properties=None):
        if client is not self.client:
            return
        if reason.is_failure:
            return self._broker_failed(f"Le broker MQTT a refusé la connexion : {reason}")
        client.subscribe(self.base + "/#", qos=1)
        self.broker, self.broker_error = "connected", None
        self._send("ping")
        self._changed()

    def _on_disconnect(self, client, _userdata, _flags, reason, _properties=None):
        if client is not self.client:
            return
        with self.lock:
            self.broker, self.device["state"] = "connecting", "offline"
            if self.recording["via"] == "iot" and self.recording["state"] in ("starting", "recording"):
                self._lost("La connexion au broker MQTT a été perdue")
        self._changed()

    def _send(self, action, session=None):
        if not self.client or self.broker != "connected":
            raise RuntimeError("Le broker MQTT n’est pas connecté")
        self.client.publish(self.base + "/cmd", json.dumps({"id": uuid.uuid4().hex[:8], "action": action, "session": session or ""}), qos=1)

    # ------------------------------------------------ messages from the device
    def _on_message(self, client, _userdata, message):
        if client is not self.client or not message.topic.startswith(self.base + "/"):
            return
        try:
            self._handle(message.topic[len(self.base) + 1:], message.payload, message.retain)
        except Exception:
            log.exception("Bad MQTT message on %s", message.topic)

    def _handle(self, topic, payload, retained=False):
        if topic == "state":
            data = json.loads(payload)
            if isinstance(data, dict) and data.get("state") in ("idle", "recording", "offline"):
                self._device_state(data["state"], str(data.get("session") or "") or None, retained)
        elif topic == "event":
            data = json.loads(payload)
            if data.get("type") in ("photo", "record_toggle"):
                events.publish("board", name=data["type"])
            if data.get("type") == "photo":
                self._photo(data.get("session"))
            elif data.get("type") == "record_toggle":
                self._toggle(data.get("session"))
        elif topic == "camera":            # earlier sketch
            self._legacy()
            self._photo(payload.decode("ascii", "ignore").strip())
        elif topic == "status":
            self._legacy()
        elif topic.startswith("audio/"):
            session = topic.split("/", 1)[1]
            if SESSION.fullmatch(session) and payload[:4] == b"RIFF" and self.on_audio:
                threading.Thread(target=self.on_audio, args=(session, bytes(payload)), daemon=True).start()

    def _legacy(self):
        """The first version of the sketch has no heartbeat and does not listen to commands."""
        with self.lock:
            if self.device["state"] == "offline":
                self.device.update(state="idle", legacy=True)
            self.device["seen"] = time.time()
        self._changed()

    def _device_state(self, state, session, retained):
        with self.lock:
            before = self.device["state"]
            if retained and state != "offline":
                return   # may be from an old simulation: the answer to our ping tells the truth
            self.device.update(state=state, session=session, seen=time.time(), legacy=False)
            r = self.recording
            if state == "recording" and session != r["session"] and self.broker == "connected":
                self._send("stop", session)     # left over from an application that was closed
            if r["via"] == "iot" and r["session"]:
                if state == "recording" and session == r["session"] and r["state"] == "starting":
                    r["device_ok"] = True
                    self._confirm()
                elif state == "idle" and r["state"] == "stopping":
                    r["device_ok"] = False
                    self._finish()
                elif state == "idle" and r["state"] == "recording":
                    self._stop_camera("L’appareil a arrêté l’enregistrement")
                elif state == "offline" and r["state"] in ("starting", "recording"):
                    self._lost("L’appareil s’est déconnecté pendant l’enregistrement")
        if before != state and store.get("notifications.devices") and "offline" in (before, state):
            create_alert("info", "Appareil connecté" if state != "offline" else "Appareil déconnecté", "Wokwi / ESP32", "device")
            events.publish("alert")
        self._changed()

    def _allowed(self):
        if store.get("iot.allow_camera"):
            return True
        create_alert("warning", "Demande de caméra bloquée", "L’appareil a demandé la caméra. Autorisez-le dans Paramètres, IoT et Wokwi.", "device")
        events.publish("alert")
        return False

    def check_alive(self):
        """Called every minute: a simulation that froze sends no last will."""
        with self.lock:
            if self.device["state"] == "offline" or self.device["legacy"]:
                return
            silence = time.time() - self.device["seen"]
            if silence > STALE:
                self._device_state("offline", None, False)
            elif silence > 60 and self.broker == "connected":
                self._send("ping")

    def _photo(self, session):
        if not SESSION.fullmatch(str(session or "")) or not self._allowed():
            return
        host = events.capture_host()
        if not host:
            log.warning("Photo requested by the device but no application window is open")
            return
        events.publish("capture_command", host, action="photo", session=session)

    def _toggle(self, _session):
        """Record button on the device."""
        if self.recording["state"] == "idle":
            if self._allowed():
                try:
                    self.begin("iot")
                except RuntimeError as exc:
                    create_alert("error", "L’enregistrement n’a pas pu démarrer", str(exc), "device")
                    events.publish("alert")
        elif self.recording["state"] == "recording":
            self.end()

    # ------------------------------------------------ lifecycle
    def begin(self, via="local", host=None):
        """Starts a recording. via='iot': the device must acknowledge first; via='local': this computer's camera only."""
        with self.lock:
            if self.recording["state"] != "idle":
                raise RuntimeError("Un enregistrement est déjà en cours")
            host = host or events.capture_host()
            if not host:
                raise RuntimeError("Ouvrez EduVision AI dans votre navigateur : il fournit la caméra")
            if via == "iot":
                s = self.status()
                if s["broker"] != "connected":
                    raise RuntimeError("La liaison IoT n’est pas connectée")
                if s["device"] == "offline":
                    raise RuntimeError("L’appareil est hors ligne. Démarrez d’abord la simulation Wokwi.")
                if s["device_legacy"]:
                    raise RuntimeError("La simulation utilise l’ancien programme, qui ne peut pas recevoir d’ordres. Mettez-la à jour avec hardware/wokwi/sketch.ino.")
            session = f"rec_{uuid.uuid4().hex[:10]}"
            self._attempt += 1
            self.recording = {"state": "starting", "session": session, "via": via, "started_at": None, "camera": False, "device_ok": via != "iot",
                              "error": None, "host": host}
            if via == "iot":
                try:
                    self._send("start", session)
                except RuntimeError:
                    self._reset()
                    raise
            else:
                events.publish("capture_command", host, action="start", session=session)
            self._arm("La caméra n’a pas démarré à temps" if via != "iot" else "L’appareil n’a pas confirmé le départ à temps")
        self._changed()
        return session

    def _confirm(self):
        """The device has acknowledged: now the camera may start."""
        events.publish("capture_command", self.recording["host"], action="start", session=self.recording["session"])
        self._arm("La caméra n’a pas démarré à temps")

    def camera(self, session, state, error=None):
        """Report from the window that drives the camera: recording, stopped or error."""
        with self.lock:
            r = self.recording
            if session != r["session"]:
                raise LookupError("Cet enregistrement n’est plus actif")
            if state == "recording" and r["state"] == "starting":
                self._disarm()
                r.update(state="recording", camera=True, started_at=time.time())
            elif state == "error":
                self._fail(error or "La caméra a signalé une erreur")
            elif state == "stopped":
                r["camera"] = False
                if r["state"] == "recording":     # stopped from the camera side: tell the device
                    r["state"] = "stopping"
                    self._tell_device_to_stop()
                if r["state"] == "stopping":
                    self._finish()
        self._changed()

    def end(self):
        with self.lock:
            r = self.recording
            if r["state"] == "starting":
                self._fail(None)
            elif r["state"] == "recording":
                self._tell_device_to_stop()
                self._stop_camera(None)
        self._changed()

    def _tell_device_to_stop(self):
        if self.recording["via"] == "iot":
            try:
                self._send("stop", self.recording["session"])
            except RuntimeError as exc:
                self.recording["error"] = f"L’ordre d’arrêt n’a pas pu être envoyé à l’appareil : {exc}"
                self.recording["device_ok"] = False

    def _stop_camera(self, note):
        r = self.recording
        r["state"] = "stopping"
        if note:
            r["error"] = note
        events.publish("capture_command", r["host"], action="stop", session=r["session"])
        self._arm("L’appareil n’a pas confirmé l’arrêt")

    def _finish(self):
        """Idle again once the camera has stopped and the device (if any) has confirmed."""
        r = self.recording
        if r["camera"] or (r["via"] == "iot" and r["device_ok"] and self.device["state"] == "recording"):
            return
        self._disarm()
        self._reset(r["error"])

    def _lost(self, message):
        """Unexpected stop: what was filmed so far is kept."""
        r = self.recording
        if r["state"] == "recording":
            r["device_ok"] = False
            self._stop_camera(message + ". L’enregistrement fait jusque-là est conservé.")
            create_alert("warning", "Enregistrement interrompu", message, "device")
            events.publish("alert")
        else:
            self._fail(message)

    def _fail(self, message):
        r = self.recording
        self._disarm()
        if r["via"] == "iot" and self.broker == "connected":
            try:
                self._send("stop", r["session"])
            except RuntimeError as exc:
                log.warning("Stop not sent: %s", exc)
        events.publish("capture_command", r.get("host"), action="cancel", session=r["session"])
        self._reset(message)

    def _reset(self, error=None):
        self.recording = {"state": "idle", "session": None, "via": None, "started_at": None, "camera": False, "device_ok": False, "error": error}

    def _arm(self, message):
        self._disarm()
        attempt, state = self._attempt, self.recording["state"]

        def expired():
            with self.lock:
                r = self.recording
                if self._attempt != attempt or r["state"] != state:
                    return
                if state == "starting":
                    self._fail(message)
                else:
                    self._reset(message if r["via"] == "iot" else r["error"])
            self._changed()

        self._timer = threading.Timer(store.get("iot.ack_timeout"), expired)
        self._timer.daemon = True
        self._timer.start()

    def _disarm(self):
        if self._timer:
            self._timer.cancel()
            self._timer = None

    def window_closed(self, client):
        """The window that films has closed or reloaded: what it already sent is kept."""
        def check():
            with self.lock:
                r = self.recording
                if r["state"] == "idle" or r.get("host") != client or events.connected(client):
                    return
                session = r["session"]
                self._fail("La fenêtre qui enregistrait a été fermée")
            self._changed()
            from backend.services import intake
            try:
                intake.live_finish(session, source="recovered")
            except (LookupError, ValueError, RuntimeError) as exc:
                log.warning("Recording %s: %s", session, exc)

        timer = threading.Timer(5, check)   # a short network cut reconnects by itself
        timer.daemon = True
        timer.start()

    def test(self):
        """Sends a ping and waits for the device to answer."""
        if not self.client or self.broker != "connected":
            raise RuntimeError(self.broker_error or "Le broker MQTT n’est pas connecté")
        asked = time.time()
        self._send("ping")
        while time.time() - asked < 6:
            if self.device["seen"] > asked:
                return round((self.device["seen"] - asked) * 1000)
            time.sleep(0.1)
        raise RuntimeError("Le broker répond, mais aucun appareil n’a répondu. La simulation Wokwi est-elle démarrée avec le programme actuel ?")


link = DeviceLink()
