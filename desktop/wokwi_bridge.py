"""Pont Wokwi -> application EduVision par MQTT.

Le simulateur Wokwi (version gratuite) n'atteint pas le PC directement : l'ESP32 publie sur un
broker MQTT public, l'application écoute le même sujet et agit aussitôt.

Messages publiés par le sketch (sujet de base = MQTT_TOPIC dans .env) :
  <base>/camera            texte = identifiant de séance   -> photo prise avec la webcam du PC
  <base>/audio/<séance>    octets = fichier WAV             -> enregistrement ajouté à la séance
  <base>/status            texte                            -> ESP32 connecté (affiché dans l'application)
"""
import os
import re
import tempfile
import threading
from pathlib import Path

import requests
from PySide6.QtCore import QObject, QTimer, Signal
from PySide6.QtMultimedia import QCamera, QImageCapture, QMediaCaptureSession, QMediaDevices

SESSION_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


class MqttListener(QObject):
    """Écoute le broker dans le thread de paho et relaie les messages vers Qt par des signaux."""
    camera_requested = Signal(str)
    audio_received = Signal(str, bytes)
    status_changed = Signal(str)

    def __init__(self, broker, port, base_topic):
        super().__init__()
        self.broker, self.port, self.base = broker, port, base_topic.rstrip("/")
        self.client = None

    def start(self):
        try:
            import paho.mqtt.client as mqtt
        except ImportError:
            self.status_changed.emit("paho-mqtt manquant")
            return
        self.client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2)
        self.client.on_connect = self._on_connect
        self.client.on_disconnect = lambda *args: self.status_changed.emit("Wokwi : déconnecté")
        self.client.on_message = self._on_message
        self.client.reconnect_delay_set(2, 30)
        self.client.connect_async(self.broker, self.port, keepalive=30)
        self.client.loop_start()

    def stop(self):
        if self.client:
            self.client.loop_stop()
            self.client.disconnect()

    def _on_connect(self, client, userdata, flags, reason_code, properties=None):
        if reason_code.is_failure:
            self.status_changed.emit(f"Wokwi : échec MQTT ({reason_code})")
            return
        client.subscribe(self.base + "/#", qos=1)
        self.status_changed.emit("Wokwi : en attente")

    def _on_message(self, client, userdata, message):
        sub = message.topic[len(self.base) + 1:] if message.topic.startswith(self.base + "/") else ""
        if sub == "camera":
            sid = message.payload.decode("ascii", "ignore").strip()
            if SESSION_RE.fullmatch(sid):
                self.camera_requested.emit(sid)
        elif sub.startswith("audio/"):
            sid = sub.split("/", 1)[1]
            if SESSION_RE.fullmatch(sid) and message.payload[:4] == b"RIFF":
                self.audio_received.emit(sid, bytes(message.payload))
        elif sub == "status":
            self.status_changed.emit("Wokwi : " + message.payload.decode("utf-8", "ignore")[:60])


class WebcamCapture(QObject):
    """Prend une photo avec la webcam du PC (allumée seulement le temps de la capture)."""
    captured = Signal(str, str)   # session, chemin JPEG
    failed = Signal(str)

    WARMUP_MS = 1200   # laisse l'exposition automatique se régler (premières images souvent sombres)

    def __init__(self):
        super().__init__()
        self.session = QMediaCaptureSession()
        self.camera = None
        self.image_capture = QImageCapture()
        self.session.setImageCapture(self.image_capture)
        self.image_capture.imageCaptured.connect(self._on_image)
        self.image_capture.errorOccurred.connect(lambda _id, _err, text: self._fail(f"Capture : {text}"))
        self.pending = []

    def capture(self, sid):
        self.pending.append(sid)
        if self.camera and self.camera.isActive():
            return
        device = QMediaDevices.defaultVideoInput()
        if device.isNull():
            self._fail("Aucune webcam détectée sur ce PC.")
            return
        self.camera = QCamera(device)
        self.camera.errorOccurred.connect(lambda _err, text: self._fail(f"Webcam : {text}"))
        self.session.setCamera(self.camera)
        self.camera.start()
        QTimer.singleShot(self.WARMUP_MS, self._shoot)

    def _shoot(self):
        if not self.pending:
            return
        if not self.image_capture.isReadyForCapture():
            QTimer.singleShot(300, self._shoot)
            return
        self.image_capture.capture()

    def _on_image(self, _id, image):
        sid = self.pending.pop(0) if self.pending else None
        if sid:
            path = Path(tempfile.gettempdir()) / f"eduvision_webcam_{os.getpid()}_{_id}.jpg"
            if image.save(str(path), "JPG", 92):
                self.captured.emit(sid, str(path))
            else:
                self.failed.emit("Impossible d'enregistrer la photo de la webcam.")
        if self.pending:
            QTimer.singleShot(200, self._shoot)
        elif self.camera:
            self.camera.stop()

    def _fail(self, message):
        self.pending.clear()
        if self.camera:
            self.camera.stop()
        self.failed.emit(message)


class WokwiBridge(QObject):
    """Relie MQTT, la webcam et l'API locale. Émet `uploaded` après chaque média ajouté."""
    uploaded = Signal(str, str, str)   # type de média, séance, nom du fichier enregistré
    status = Signal(str)

    def __init__(self, api, headers, broker, port, base_topic):
        super().__init__()
        self.api, self.headers = api, headers
        self.listener = MqttListener(broker, port, base_topic)
        self.webcam = WebcamCapture()
        self.listener.camera_requested.connect(self._on_camera)
        self.listener.audio_received.connect(self._on_audio)
        self.listener.status_changed.connect(self.status)
        self.webcam.captured.connect(self._upload_photo)
        self.webcam.failed.connect(lambda msg: self.status.emit("Wokwi : " + msg))
        self._upload_done.connect(self._after_upload)

    _upload_done = Signal(str, str, str, str, bool)   # type, séance, fichier, message, succès

    def start(self):
        self.listener.start()

    def stop(self):
        self.listener.stop()

    def _on_camera(self, sid):
        self.status.emit("Wokwi : photo en cours…")
        self.webcam.capture(sid)

    def _on_audio(self, sid, wav):
        self.status.emit("Wokwi : audio reçu, envoi…")
        self._post_async("audio", sid, data=wav, content_type="audio/wav")

    def _upload_photo(self, sid, path):
        data = Path(path).read_bytes()
        Path(path).unlink(missing_ok=True)
        self._post_async("image", sid, data=data, content_type="image/jpeg")

    def _post_async(self, kind, sid, data, content_type):
        def run():
            filename = ""
            try:
                response = requests.post(
                    f"{self.api}/api/capture/{kind}", params={"session_id": sid},
                    headers={**self.headers(), "Content-Type": content_type}, data=data, timeout=60)
                body = response.json() if response.headers.get("content-type", "").startswith("application/json") else {}
                ok = response.ok and body.get("status") in ("success", "duplicate")
                filename = body.get("filename") or ""
                message = f"{kind} ajouté à la séance {sid}" if ok else (body.get("error") or f"HTTP {response.status_code}")
            except Exception as exc:
                ok, message = False, str(exc)
            self._upload_done.emit(kind, sid, filename, message, ok)
        threading.Thread(target=run, daemon=True).start()

    def _after_upload(self, kind, sid, filename, message, ok):
        self.status.emit(("Wokwi : " if ok else "Wokwi : échec — ") + message)
        if ok:
            self.uploaded.emit(kind, sid, filename)
