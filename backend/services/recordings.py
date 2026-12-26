"""Lecture audio and video: playable file, transcript, key moments, summary, course."""
import json
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

from backend.database import add_media, create_alert, db, now_iso
from backend.schema import row_json
from backend.services import classification, documents, events, files, jobs, rag, store
from config.settings import AUDIO_DIR, CACHE_DIR, DATA_DIR, IMAGE_DIR, ONLINE, PDF_DIR, VIDEO_DIR

AUDIO = {".wav", ".mp3", ".m4a", ".ogg", ".webm", ".flac", ".aac", ".opus"}
VIDEO = {".mp4", ".mov", ".avi", ".mkv", ".webm", ".m4v"}
MIME = {".wav": "audio/wav", ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".ogg": "audio/ogg", ".flac": "audio/flac", ".aac": "audio/aac",
        ".opus": "audio/ogg", ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".avi": "video/x-msvideo", ".mkv": "video/x-matroska"}
FLAGS = getattr(subprocess, "CREATE_NO_WINDOW", 0)
MANUAL = {"class_method": "manual", "class_confidence": 1, "class_reason": "Choisi par vous", "class_locked": 1}
PART = 14000   # characters per AI request (free tier limit)


def get(rid):
    with db() as c:
        row = c.execute("SELECT * FROM recordings WHERE id=?", (rid,)).fetchone()
    if not row:
        raise LookupError("Enregistrement introuvable")
    return row_json(row, "segments", "moments")


def _set(rid, **fields):
    with db() as c:
        c.execute(f"UPDATE recordings SET {','.join(k + '=?' for k in fields)},updated_at=? WHERE id=?", (*fields.values(), now_iso(), rid))
    events.publish("recordings", id=rid, status=fields.get("status"))


def _ffmpeg(*args, timeout=3600):
    tool = shutil.which("ffmpeg")
    if not tool:
        raise RuntimeError("FFmpeg n’est pas installé : les enregistrements ne peuvent pas être traités")
    r = subprocess.run([tool, "-nostdin", "-y", "-v", "error", *map(str, args)], capture_output=True, text=True, encoding="utf-8", errors="replace",
                       timeout=timeout, creationflags=FLAGS)
    if r.returncode:
        raise RuntimeError("FFmpeg: " + (r.stderr or "erreur inconnue")[-400:])


def _look(path):
    """Online there is no FFmpeg: the first bytes tell the kind of file. The duration comes from the page or from the transcript."""
    with open(path, "rb") as f:
        head = f.read(8192)
    if not (head.startswith((b"\x1a\x45\xdf\xa3", b"ID3", b"RIFF", b"OggS", b"fLaC")) or head[4:8] == b"ftyp" or (head[:1] == b"\xff" and head[1:2] >= b"\xe0")):
        raise ValueError("Ce fichier audio ou vidéo est illisible")
    suffix = Path(path).suffix.lower()
    return None, any(x in head for x in (b"V_VP", b"V_AV1", b"V_MPEG")) if suffix == ".webm" else suffix in VIDEO, True


def probe(path):
    """(duration, has_video, has_audio); raises ValueError when the file is not a readable media file."""
    if ONLINE:
        return _look(path)
    tool = shutil.which("ffprobe")
    if not tool:
        raise RuntimeError("FFmpeg n’est pas installé : les enregistrements ne peuvent pas être lus")
    out = subprocess.run([tool, "-v", "error", "-show_entries", "format=duration:stream=codec_type:stream_disposition=attached_pic", "-of", "json", str(path)],
                         capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=60, creationflags=FLAGS)
    data = json.loads(out.stdout or "{}")
    streams = data.get("streams", [])
    video = any(s.get("codec_type") == "video" and not s.get("disposition", {}).get("attached_pic") for s in streams)
    audio = any(s.get("codec_type") == "audio" for s in streams)
    if out.returncode or not (video or audio):
        raise ValueError("Ce fichier audio ou vidéo est illisible")
    duration = data.get("format", {}).get("duration")
    return (float(duration) if duration else None), video, audio


def register(media_id, kind, source="upload", when=None, title=None, subject_id=None, duration=None):
    when = when or now_iso()
    with db() as c:
        m = c.execute("SELECT * FROM media WHERE id=?", (media_id,)).fetchone()
        path = DATA_DIR / m["path"]
        fields = {"media_id": media_id, "session_id": m["session_id"], "kind": kind, "title": title or Path(m["original_name"] or path).stem,
                  "subject_id": subject_id, "path": m["path"], "mime": MIME.get(path.suffix.lower(), f"{kind}/webm"), "size": path.stat().st_size,
                  "duration": duration or None, "status": "queued", "source": source, "recorded_at": when, "updated_at": now_iso(), **(MANUAL if subject_id else {})}
        rid = c.execute(f"INSERT INTO recordings({','.join(fields)}) VALUES ({','.join('?' * len(fields))})", tuple(fields.values())).lastrowid
    jobs.enqueue("recording", rid)
    events.publish("recordings", id=rid, status="queued")
    return rid


def process(rid):
    if get(rid)["status"] not in ("ready", "error", "received"):
        return
    _set(rid, status="queued", error=None)
    jobs.enqueue("recording", rid)


def _playable(rec, source, has_video):
    """Browser recordings have no seek index, and AVI/MOV/MKV/MP4 may not play in the app: a clean copy is made for the player."""
    suffix = source.suffix.lower()
    if ONLINE:
        return None, MIME.get(suffix) or ("video/webm" if has_video else "audio/webm")
    if not has_video and suffix in (".mp3", ".wav", ".ogg", ".flac"):
        return None, MIME[suffix]
    folder = (VIDEO_DIR if has_video else AUDIO_DIR) / "playable"
    if suffix == ".webm":
        target = files.unique(folder, f"{rec['id']}.webm")
        _ffmpeg("-i", source, "-c", "copy", target)
        return target, "video/webm" if has_video else "audio/webm"
    if has_video:   # QtWebEngine ships without H.264/AAC: VP8 and Opus always play
        target = files.unique(folder, f"{rec['id']}.webm")
        _ffmpeg("-i", source, "-vf", "scale='min(1280,iw)':-2", "-c:v", "libvpx", "-b:v", "1800k", "-cpu-used", "5", "-deadline", "realtime",
                "-c:a", "libopus", "-b:a", "96k", target, timeout=4 * 3600)
        return target, "video/webm"
    target = files.unique(folder, f"{rec['id']}.mp3")
    _ffmpeg("-i", source, "-vn", "-b:a", "128k", target)
    return target, "audio/mpeg"


@jobs.handler("recording", lane="heavy")
def _process(rid):
    rec = get(rid)
    try:
        source = files.absolute(rec["path"])
        _set(rid, status="preparing", error=None)
        duration, has_video, has_audio = probe(source)
        duration = duration or rec["duration"]
        if not rec["web_path"]:
            playable, mime = _playable(rec, source, has_video)
            if playable:
                duration = probe(playable)[0] or duration
            _set(rid, web_path=files.relative(playable) if playable else None, mime=mime)
        else:
            duration = probe(files.absolute(rec["web_path"]))[0] or duration
        _set(rid, duration=duration, kind="video" if has_video else "audio")
        if has_video and store.get("camera.board_frames") and not ONLINE:
            jobs.enqueue("board_frames", rid)
        language, segments = None, []
        if has_audio:
            _set(rid, status="transcribing")
            language, segments = _transcribe(rid, source)
            if segments and not duration:
                _set(rid, duration=segments[-1]["end"])
        _set(rid, language=language, segments=json.dumps(segments, ensure_ascii=False))
        if not get(rid)["class_locked"]:
            _classify(rid)
        index(rid)
        note = None if segments else ("Aucune parole détectée" if has_audio else "Cette vidéo n’a pas de son")
        if segments and store.api_key():
            _set(rid, status="summarizing")
            try:
                _set(rid, moments=json.dumps(_find_moments(segments), ensure_ascii=False))
                summarize(rid)
            except Exception as exc:   # the transcript is still useful without the AI step
                jobs.log.warning("AI step failed for recording %s: %s", rid, exc)
                note = f"La transcription est prête, mais le résumé par l’IA a échoué : {str(exc)[:250]}"
        _set(rid, status="ready", error=note)
        if store.get("notifications.processing"):
            create_alert("success", "Enregistrement prêt", f"{rec['title']} : {note or 'la transcription est disponible.'}", f"recording:{rid}")
            events.publish("alert")
    except Exception as exc:
        _set(rid, status="error", error=str(exc)[:500])
        create_alert("error", "L’enregistrement n’a pas pu être traité", f"{rec['title']}: {str(exc)[:200]}", f"recording:{rid}")
        events.publish("alert")
        raise


def _classify(rid):
    rec = get(rid)
    r = classification.classify(rec["recorded_at"], rec["title"] + "\n" + transcript_text(rec["segments"])[:6000], use_ai=True)
    if rec["source"] == "upload" and r["method"] == "timetable":   # the upload time is not the lecture time
        r.update(confidence=min(r["confidence"], 0.5), reason=r["reason"] + " (heure de l’envoi). À confirmer.")
    _set(rid, subject_id=r["subject_id"], class_method=r["method"], class_confidence=r["confidence"], class_reason=r["reason"])


def _transcribe(rid, source):
    last = [-1]

    def progress(value):
        step = int(value * 100)
        if step != last[0]:
            last[0] = step
            events.publish("progress", id=rid, target="recording", percent=step)

    if store.get("speech.engine") == "cloud":
        from artificial_intelligence.ai_client import transcribe_cloud
        if ONLINE:
            return transcribe_cloud(source)
        with tempfile.TemporaryDirectory(prefix="eduvision_") as temp:   # 16 kHz mono keeps an hour under the 25 MB limit
            small = Path(temp) / "audio.mp3"
            _ffmpeg("-i", source, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "32k", small)
            if small.stat().st_size > 24 * 1024 * 1024:
                raise RuntimeError("Cet enregistrement est trop long pour la transcription en ligne. Choisissez le moteur local dans les paramètres.")
            return transcribe_cloud(small)
    from artificial_intelligence.speech_to_text import transcribe_segments
    return transcribe_segments(source, progress=progress)


def stamp(seconds):
    return f"{int(seconds) // 60:02d}:{int(seconds) % 60:02d}"


def transcript_text(segments, times=False):
    return "\n".join((f"[{stamp(x['start'])}] " if times else "") + x["text"] for x in segments or [])


def _find_moments(segments):
    from artificial_intelligence.ai_client import ask_json, fit_text
    found = ask_json("Voici la transcription horodatée d'un cours. Repère au plus 8 moments importants (définition, formule, consigne d'examen, "
                     "changement de sujet). Utilise uniquement des horodatages présents. Titres courts, en français. Réponds en JSON strict : "
                     '{"moments":[{"time":"MM:SS","title":"..."}]}\n\n' + fit_text(transcript_text(segments, True), 9000, 4000), 1200)
    starts, result = [x["start"] for x in segments], []
    for m in found.get("moments", [])[:8]:
        match = re.fullmatch(r"\[?(\d+):(\d{2})\]?", str(m.get("time", "")).strip())
        if match and m.get("title"):
            wanted = int(match[1]) * 60 + int(match[2])
            nearest = min(starts, key=lambda s: abs(s - wanted))
            if abs(nearest - wanted) <= 5:   # invented timestamps are dropped
                result.append({"time": nearest, "title": str(m["title"])[:120]})
    return sorted(result, key=lambda m: m["time"])


def summarize(rid):
    """Long lectures are summarised part by part, so nothing in the middle is skipped."""
    from artificial_intelligence.ai_client import ask_ai
    rec = get(rid)
    text = transcript_text(rec["segments"], True)
    if not text.strip():
        raise ValueError("Il n’y a aucune transcription à résumer")
    rules = "N'utilise que cette transcription, n'invente rien, réponds en français, en Markdown. "
    parts = [text[i:i + PART] for i in range(0, len(text), PART)]
    if len(parts) > 1:
        notes = [ask_ai(f"{rules}Résume les points importants de la partie {i + 1} sur {len(parts)} de ce cours, en gardant définitions et formules.\n\n{p}", 900)
                 for i, p in enumerate(parts[:12])]
        text = "\n\n".join(notes)[:16000]
    summary = ask_ai(rules + "Rédige un résumé de révision structuré : une vue d'ensemble, les points clés, les définitions et formules citées, "
                     "ce qu'il faut retenir. Pas de section vide.\n\n" + text, 2000)
    if not summary.strip():
        raise RuntimeError("L’IA a renvoyé un résumé vide")
    if len(parts) > 12:
        summary += f"\n\n*Cet enregistrement est très long : seules les {stamp(rec['segments'][-1]['end'] * 12 / len(parts))} premières minutes sont résumées.*"
    _set(rid, summary=summary)
    save_document(rid, "summary")
    return summary


def save_document(rid, kind):
    """Transcript or summary as a PDF in the library, replacing its earlier version."""
    from pdf.document_pdf import build_pdf
    rec = get(rid)
    body = rec["summary"] if kind == "summary" else transcript_text(rec["segments"], True)
    if not (body or "").strip():
        raise ValueError("Il n’y a pas encore de résumé" if kind == "summary" else "Il n’y a pas encore de transcription")
    title = f"{'Résumé' if kind == 'summary' else 'Transcription'} : {rec['title']}"
    with db() as c:
        course = c.execute("SELECT name FROM subjects WHERE id=?", (rec["subject_id"],)).fetchone()
        old = c.execute("SELECT id FROM documents WHERE recording_id=? AND kind=?", (rid, kind)).fetchone()
    path = build_pdf(files.unique(PDF_DIR, f"{kind}_{rid}.pdf"), title, body, course["name"] if course else None,
                     classification.local_time(rec["recorded_at"]).strftime("%d/%m/%Y, %H:%M"), "Résumé IA" if kind == "summary" else "Transcription du cours",
                     note="Rédigé par l’IA à partir de la transcription. Vérifiez les informations importantes." if kind == "summary" else None)
    if old:
        documents.delete(old["id"])
    return documents.add(path, title, kind, rec["subject_id"], body, session_id=rec["session_id"], recording_id=rid)


@jobs.handler("board_frames")
def _board_frames(rid):
    """Extracts the distinct whiteboard views of a video and sends them through the capture pipeline."""
    import cv2
    import numpy as np
    from artificial_intelligence import board_detection as board
    from backend.services import captures
    rec = get(rid)
    with db() as c:
        if c.execute("SELECT 1 FROM captures WHERE source=?", (f"recording:{rid}",)).fetchone():
            return
    video = files.absolute(rec["web_path"] or rec["path"])
    step = max(2, (rec["duration"] or probe(video)[0] or 0) / 150)
    with tempfile.TemporaryDirectory(prefix="eduvision_") as temp:
        _ffmpeg("-i", video, "-vf", f"fps=1/{step:.2f}", "-q:v", "2", Path(temp) / "f%04d.jpg")
        kept, last = [], None
        for frame in sorted(Path(temp).glob("*.jpg")):
            image = board.read_image(frame)
            corners = board.find_board(image)
            if corners is None:
                continue
            flat = cv2.resize(cv2.cvtColor(board.straighten(image, corners), cv2.COLOR_BGR2GRAY), (480, 300))
            ink = cv2.adaptiveThreshold(cv2.GaussianBlur(flat, (3, 3), 0), 1, cv2.ADAPTIVE_THRESH_MEAN_C, cv2.THRESH_BINARY_INV, 31, 12)[8:-8, 8:-8]
            if last is not None:
                erased = np.logical_and(last, cv2.dilate(ink, np.ones((3, 3), np.uint8)) == 0).sum() / max(last.sum(), 1)
                if erased < 0.25:            # same board with more writing: keep the newest view
                    kept[-1], last = frame, ink
                    continue
            kept.append(frame)
            last = ink
        current = get(rid)
        for i, frame in enumerate(kept[:10]):
            target = files.unique(IMAGE_DIR / "frames", f"recording_{rid}_{i + 1}.jpg")
            shutil.copyfile(frame, target)
            media_id = add_media(rec["session_id"], "image", target, original_name=target.name)
            captures.register(media_id, f"recording:{rid}", rec["recorded_at"], f"{rec['title']}, board {i + 1}",
                              current["subject_id"] if current["class_locked"] else None)


def index(rid):
    rec = get(rid)
    parts, bucket, start = [], [], 0
    for s in rec["segments"] or []:
        if not bucket:
            start = s["start"]
        bucket.append(s["text"])
        if sum(map(len, bucket)) > 700:
            parts.append((stamp(start), " ".join(bucket)))
            bucket = []
    if bucket:
        parts.append((stamp(start), " ".join(bucket)))
    rag.index("recording", rid, rec["title"], rec["subject_id"], parts)


def update(rid, data):
    get(rid)
    fields = {}
    if "title" in data:
        fields["title"] = str(data["title"]).strip()[:200]
        if not fields["title"]:
            raise ValueError("Le titre ne peut pas être vide")
    with db() as c:
        if "subject_id" in data:
            if data["subject_id"] is not None and not c.execute("SELECT id FROM subjects WHERE id=?", (data["subject_id"],)).fetchone():
                raise ValueError("Ce cours n’existe plus")
            c.execute("UPDATE documents SET subject_id=? WHERE recording_id=?", (data["subject_id"], rid))
            fields.update(MANUAL, subject_id=data["subject_id"])
        if "title" in fields:
            c.execute("UPDATE chunks SET title=? WHERE source_type='recording' AND source_id=?", (fields["title"], rid))
    if fields:
        _set(rid, **fields)
        if "subject_id" in fields:
            rag.set_subject("recording", rid, fields["subject_id"])
    return get(rid)


def delete(rid):
    rec = get(rid)
    if rec["status"] in ("preparing", "transcribing", "summarizing"):
        raise ValueError("Cet enregistrement est en cours de traitement. Attendez la fin pour le supprimer.")
    with db() as c:
        c.execute("UPDATE documents SET recording_id=NULL WHERE recording_id=?", (rid,))
        c.execute("DELETE FROM recordings WHERE id=?", (rid,))
        c.execute("UPDATE media SET processing_status='deleted',sha256=NULL WHERE id=?", (rec["media_id"],))
        c.execute("UPDATE jobs SET status='cancelled' WHERE kind='recording' AND target_id=? AND status='queued'", (rid,))
    rag.remove("recording", rid)
    files.remove(rec["web_path"])
    files.remove(rec["path"])
    events.publish("recordings", id=rid)


def thumbnail(rid):
    rec = get(rid)
    target = CACHE_DIR / f"recording_{rid}.jpg"
    if not target.is_file():
        if rec["kind"] != "video":
            raise FileNotFoundError("Pas d’image pour un enregistrement audio")
        _ffmpeg("-ss", min((rec["duration"] or 0) / 3, 30), "-i", files.absolute(rec["web_path"] or rec["path"]), "-frames:v", "1", "-vf", "scale=480:-2",
                target, timeout=60)
    return target
