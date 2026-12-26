"""New material entering the application: uploads, camera pictures, live recordings, device audio."""
import hashlib
import logging
import re
import shutil
import uuid
from datetime import datetime
from pathlib import Path

from backend.database import add_media, db
from backend.services import captures, events, files, recordings, store
from config.settings import AUDIO_DIR, IMAGE_DIR, VIDEO_DIR

log = logging.getLogger("eduvision.intake")
IMAGES = {".jpg", ".jpeg", ".png", ".webp"}
SESSION = re.compile(r"[A-Za-z0-9_-]{1,64}")
LIVE = VIDEO_DIR / "live"


class Duplicate(ValueError):
    pass


def session_id(value=None):
    if value and not SESSION.fullmatch(value):
        raise ValueError("Session invalide")
    return value or f"s_{uuid.uuid4().hex[:12]}"


def moment(value):
    """Date given by the user or a device, as ISO text; None when absent."""
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00")).astimezone().isoformat(timespec="seconds")
    except ValueError:
        raise ValueError("Date invalide") from None


def _digest(path):
    with open(path, "rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def _refuse_duplicate(path, table):
    digest = _digest(path)
    with db() as c:
        row = c.execute(f"SELECT t.title FROM media m JOIN {table} t ON t.media_id=m.id WHERE m.sha256=? LIMIT 1", (digest,)).fetchone()
    if row:
        path.unlink()
        raise Duplicate(f"Ce fichier est déjà dans la bibliothèque : {row['title']}")
    return digest


def _taken_at(path):
    """Date the photo was taken (EXIF): it decides which class the photo belongs to."""
    from PIL import Image
    with Image.open(path) as image:
        exif = image.getexif()
        value = exif.get_ifd(0x8769).get(0x9003) or exif.get(0x0132)
    try:
        taken = datetime.strptime(str(value), "%Y:%m:%d %H:%M:%S").astimezone()
        return taken.isoformat(timespec="seconds") if taken.timestamp() < datetime.now().timestamp() + 86400 else None
    except ValueError:
        return None


def image(upload, source="upload", session=None, when=None, title=None, subject_id=None):
    from PIL import Image
    sid = session_id(session)
    path = files.save_upload(upload, IMAGE_DIR / sid, IMAGES, store.get("storage.max_image_mb"))
    try:
        with Image.open(path) as check:
            check.verify()
        taken = _taken_at(path)
    except Exception:
        path.unlink()
        raise ValueError("Ce fichier n’est pas une image valide") from None
    digest = _refuse_duplicate(path, "captures")
    media = add_media(sid, "image", path, digest, Path(upload.filename).name)
    return captures.register(media, source, moment(when) or taken, title, subject_id)


def lecture(upload, when=None, title=None, subject_id=None, duration=None):
    ext = Path(upload.filename or "").suffix.lower()
    is_video = ext in recordings.VIDEO and not (ext == ".webm" and str(upload.mimetype).startswith("audio"))
    folder, limit = (VIDEO_DIR, "storage.max_video_mb") if is_video else (AUDIO_DIR, "storage.max_audio_mb")
    sid = session_id()
    path = files.save_upload(upload, folder / sid, recordings.AUDIO | recordings.VIDEO, store.get(limit))
    try:
        _, has_video, _ = recordings.probe(path)
    except Exception:
        path.unlink()
        raise
    digest = _refuse_duplicate(path, "recordings")
    kind = "video" if has_video else "audio"
    media = add_media(sid, kind, path, digest, Path(upload.filename).name)
    # Without a date from the user, the upload time says nothing about the lecture time.
    return recordings.register(media, kind, "dated_upload" if when else "upload", moment(when), title, subject_id, duration)


def device_audio(session, data):
    """WAV sent by the device over MQTT."""
    path = files.unique(AUDIO_DIR / session_id(session), "device.wav")
    path.write_bytes(data)
    try:
        recordings.probe(path)
        media = add_media(session, "audio", path, _refuse_duplicate(path, "recordings"), path.name)
        recordings.register(media, "audio", "device", title=f"Enregistrement de l’appareil {datetime.now():%d/%m/%Y %H:%M}")
    except Exception as exc:
        path.unlink(missing_ok=True)
        log.warning("Device audio ignored: %s", exc)


# ---------------------------------------------------------------- live recording, saved piece by piece
def live_piece(session, position, data):
    """Appends a piece at an exact position, so a retried request cannot duplicate data."""
    LIVE.mkdir(parents=True, exist_ok=True)
    path = LIVE / f"{session_id(session)}.webm"
    size = path.stat().st_size if path.is_file() else 0
    if position < size:
        return size          # already received
    if position > size:
        raise ValueError(f"Il manque un morceau de l’enregistrement (attendu {size}, reçu {position})")
    with open(path, "ab") as f:
        f.write(data)
    return size + len(data)


def live_finish(session, started=None, source="camera"):
    path = LIVE / f"{session_id(session)}.webm"
    if not path.is_file():
        raise LookupError("Rien n’a été enregistré")
    try:
        _, has_video, _ = recordings.probe(path)
    except ValueError:
        path.unlink()
        raise ValueError("L’enregistrement est trop court pour être lisible") from None
    kind = "video" if has_video else "audio"
    target = files.unique((VIDEO_DIR if has_video else AUDIO_DIR) / session, "lecture.webm")
    shutil.move(path, target)
    when = moment(started) or datetime.fromtimestamp(target.stat().st_mtime).astimezone().isoformat(timespec="seconds")
    title = f"Enregistrement {datetime.fromisoformat(when):%d/%m/%Y %H:%M}"
    return recordings.register(add_media(session, kind, target, _digest(target), target.name), kind, source, when, title)


def recover_live():
    """Recordings cut by a crash or a power failure are added to the library at the next start."""
    for path in LIVE.glob("*.webm") if LIVE.is_dir() else []:
        try:
            live_finish(path.stem, source="recovered")
            log.info("Recovered interrupted recording %s", path.stem)
        except (ValueError, LookupError, RuntimeError) as exc:
            log.warning("Recording %s could not be recovered: %s", path.name, exc)
    events.publish("recordings")
