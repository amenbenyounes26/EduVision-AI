import hashlib
import json
import re
import uuid
from datetime import datetime, timezone
from pathlib import Path
from functools import wraps
from flask import Blueprint, request, jsonify, send_file
from werkzeug.utils import secure_filename
from config.settings import IMAGE_DIR, AUDIO_DIR, VIDEO_DIR, PDF_DIR, MAX_IMAGE_MB, MAX_AUDIO_MB, MAX_VIDEO_MB, API_TOKEN
from backend.database import db, new_session, add_media, sessions, session_data, create_alert, now_iso

api = Blueprint("api", __name__)
ALLOWED_IMAGES = {".jpg", ".jpeg", ".png", ".webp"}
ALLOWED_AUDIO = {".wav", ".mp3", ".m4a", ".ogg", ".webm"}
ALLOWED_VIDEO = {".mp4", ".mov", ".avi", ".mkv", ".webm"}
SESSION_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def protected(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        if API_TOKEN and request.headers.get("X-API-Token") != API_TOKEN:
            return jsonify(error="Authentification requise"), 401
        return view(*args, **kwargs)
    return wrapped


def valid_session_id(value):
    return bool(value and SESSION_RE.fullmatch(value))


def get_session_id():
    sid = request.form.get("session_id") or request.args.get("session_id")
    if not sid:
        return new_session()
    if not valid_session_id(sid):
        raise ValueError("session_id invalide (1 à 64 caractères : lettres, chiffres, _ ou -)")
    return sid


def _sha256(path):
    h = hashlib.sha256()
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def store_upload(kind, folder, allowed, max_mb, file_obj=None, raw=None, content_type=""):
    if file_obj:
        original = file_obj.filename or ""
        ext = Path(original).suffix.lower()
        if ext not in allowed:
            return jsonify(error="Extension de fichier non autorisée"), 415
    else:
        ct = (content_type or "").lower()
        ext = next((x for x in allowed if x.lstrip(".") in ct), "")
        if not ext:
            ext = ".jpg" if kind == "image" else ".wav" if kind == "audio" else ".mp4" if kind == "video" else ""
        if ext not in allowed:
            return jsonify(error="Content-Type non pris en charge"), 415
    try:
        sid = get_session_id()
    except ValueError as exc:
        return jsonify(error=str(exc)), 400
    dest = folder / sid
    dest.mkdir(parents=True, exist_ok=True)
    safe_name = secure_filename(Path(file_obj.filename).name) if file_obj else f"esp32_{kind}_{uuid.uuid4().hex[:10]}{ext}"
    path = dest / f"{uuid.uuid4().hex[:8]}_{safe_name or kind + ext}"
    if file_obj:
        file_obj.save(path)
    else:
        if not raw:
            return jsonify(error="Corps de fichier vide"), 400
        if len(raw) > max_mb * 1024 * 1024:
            return jsonify(error=f"Fichier supérieur à {max_mb} Mo"), 413
        path.write_bytes(raw)
    if not path.is_file() or path.stat().st_size == 0:
        path.unlink(missing_ok=True)
        return jsonify(error="Fichier vide"), 400
    if path.stat().st_size > max_mb * 1024 * 1024:
        path.unlink(missing_ok=True)
        return jsonify(error=f"Fichier supérieur à {max_mb} Mo"), 413
    try:
        if kind == "image":
            from PIL import Image
            with Image.open(path) as im:
                im.verify()
        elif kind == "audio" and ext == ".wav":
            import wave
            with wave.open(str(path), "rb") as wav:
                if wav.getnframes() <= 0 or wav.getframerate() <= 0:
                    raise ValueError("WAV vide ou invalide")
    except Exception:
        path.unlink(missing_ok=True)
        return jsonify(error="Le contenu ne correspond pas à un fichier valide"), 415
    digest = _sha256(path)
    with db() as c:
        duplicate = c.execute("SELECT id,session_id FROM media WHERE sha256=? LIMIT 1", (digest,)).fetchone()
    if duplicate:
        path.unlink(missing_ok=True)
        create_alert("info", "Doublon détecté", f"Le fichier {safe_name} existe déjà dans la bibliothèque.", str(duplicate["id"]))
        return jsonify(status="duplicate", media_id=duplicate["id"], session_id=duplicate["session_id"]), 200
    media_id = add_media(sid, kind, path, digest, safe_name)
    from backend.services import captures, recordings
    if kind == "image":
        captures.register(media_id, "device")
    else:
        recordings.register(media_id, kind, "device")
    return jsonify(status="success", media_id=media_id, session_id=sid, filename=path.name, kind=kind), 201


@api.get("/health")
def health():
    return jsonify(project="EduVision AI", server="online", status="success")


@api.post("/capture/image")
@protected
def image():
    if request.files.get("file"):
        return store_upload("image", IMAGE_DIR, ALLOWED_IMAGES, MAX_IMAGE_MB, file_obj=request.files["file"])
    return store_upload("image", IMAGE_DIR, ALLOWED_IMAGES, MAX_IMAGE_MB, raw=request.get_data(), content_type=request.content_type)


@api.post("/capture/audio")
@protected
def audio():
    if request.files.get("file"):
        return store_upload("audio", AUDIO_DIR, ALLOWED_AUDIO, MAX_AUDIO_MB, file_obj=request.files["file"])
    return store_upload("audio", AUDIO_DIR, ALLOWED_AUDIO, MAX_AUDIO_MB, raw=request.get_data(), content_type=request.content_type)


@api.post("/capture/video")
@protected
def video():
    if not request.files.get("file"):
        return jsonify(error="Envoyez une vidéo dans le champ file"), 400
    return store_upload("video", VIDEO_DIR, ALLOWED_VIDEO, MAX_VIDEO_MB, file_obj=request.files["file"])


@api.get("/sessions")
@protected
def get_sessions():
    return jsonify(sessions=sessions())


@api.get("/sessions/<sid>")
@protected
def get_one(sid):
    if not valid_session_id(sid): return jsonify(error="Identifiant invalide"), 400
    data = session_data(sid)
    return (jsonify(data), 200) if data else (jsonify(error="Session not found"), 404)


@api.post("/sessions/<sid>/process")
@protected
def process_one(sid):
    if not valid_session_id(sid): return jsonify(error="Identifiant invalide"), 400
    if not session_data(sid): return jsonify(error="Session not found"), 404
    try:
        from scripts.process_session import process
        pdf = process(sid)
        return jsonify(status="success", pdf_url=f"/api/sessions/{sid}/pdf", pdf_path=str(pdf))
    except Exception as exc:
        return jsonify(error=f"Échec du traitement : {exc}"), 500


@api.get("/sessions/<sid>/pdf")
@protected
def download_pdf(sid):
    if not valid_session_id(sid): return jsonify(error="Identifiant invalide"), 400
    data = session_data(sid)
    if not data or not data.get("lesson") or not data["lesson"].get("pdf_path"):
        return jsonify(error="PDF indisponible"), 404
    raw_path = Path(data["lesson"]["pdf_path"])
    from config.settings import DATA_DIR as ROOT
    path = (ROOT / raw_path).resolve() if not raw_path.is_absolute() else raw_path.resolve()
    if not path.is_relative_to(PDF_DIR.resolve()) or not path.is_file():
        return jsonify(error="Fichier PDF introuvable"), 404
    inline_preview = request.args.get("download", "1").strip().lower() in {"0", "false", "no"}
    return send_file(path, as_attachment=not inline_preview, download_name=f"EduVision_{sid}.pdf", mimetype="application/pdf")


@api.get("/media/<int:media_id>/file")
@protected
def open_media(media_id):
    with db() as c:
        row = c.execute("SELECT path,kind FROM media WHERE id=?", (media_id,)).fetchone()
    if not row: return jsonify(error="Média introuvable"), 404
    raw_path = Path(row["path"])
    from config.settings import DATA_DIR as ROOT
    path = (ROOT / raw_path).resolve() if not raw_path.is_absolute() else raw_path.resolve()
    allowed_roots = [IMAGE_DIR.resolve(), AUDIO_DIR.resolve(), VIDEO_DIR.resolve()]
    if not any(path.is_relative_to(root) for root in allowed_roots) or not path.is_file():
        return jsonify(error="Fichier introuvable"), 404
    return send_file(path, as_attachment=False, download_name=path.name)


@api.get("/periods")
@protected
def list_periods():
    with db() as c:
        rows = c.execute("SELECT * FROM academic_periods ORDER BY starts_on DESC,created_at DESC").fetchall()
    return jsonify(periods=[dict(r) for r in rows])


@api.post("/periods")
@protected
def create_period():
    data = request.get_json(silent=True) or {}
    name = str(data.get("name", "")).strip()
    if not name: return jsonify(error="Le nom de la période est obligatoire"), 400
    pid = str(uuid.uuid4())
    with db() as c:
        if data.get("is_active"):
            c.execute("UPDATE academic_periods SET is_active=0")
        c.execute("INSERT INTO academic_periods(id,name,starts_on,ends_on,is_active,created_at) VALUES (?,?,?,?,?,?)",
                  (pid,name,data.get("starts_on"),data.get("ends_on"),int(bool(data.get("is_active", True))),now_iso()))
    return jsonify(id=pid,name=name), 201


@api.post("/periods/<period_id>/activate")
@protected
def activate_period(period_id):
    with db() as c:
        if not c.execute("SELECT id FROM academic_periods WHERE id=?", (period_id,)).fetchone(): return jsonify(error="Période introuvable"), 404
        c.execute("UPDATE academic_periods SET is_active=CASE WHEN id=? THEN 1 ELSE 0 END", (period_id,))
    return jsonify(status="success")


@api.get("/subjects")
@protected
def list_subjects():
    period_id = request.args.get("period_id")
    with db() as c:
        if period_id:
            rows = c.execute("SELECT * FROM subjects WHERE period_id=? ORDER BY name", (period_id,)).fetchall()
        else:
            rows = c.execute("SELECT * FROM subjects ORDER BY name").fetchall()
    return jsonify(subjects=[dict(r) for r in rows])


@api.post("/subjects")
@protected
def create_subject():
    data = request.get_json(silent=True) or {}
    name = str(data.get("name", "")).strip()
    if not name: return jsonify(error="Le nom de la matière est obligatoire"), 400
    with db() as c:
        cur = c.execute("INSERT INTO subjects(period_id,name,color,teacher,room,created_at) VALUES (?,?,?,?,?,?)",
                        (data.get("period_id"),name,data.get("color", "#35C96F"),data.get("teacher"),data.get("room"),now_iso()))
        sid = cur.lastrowid
    return jsonify(id=sid,name=name), 201


@api.route("/timetable", methods=["GET", "POST"])
@protected
def timetable():
    if request.method == "GET":
        period_id = request.args.get("period_id")
        with db() as c:
            rows = c.execute('''SELECT t.*,s.name AS subject_name,s.color FROM timetable_entries t
                JOIN subjects s ON s.id=t.subject_id WHERE (? IS NULL OR t.period_id=?)
                ORDER BY t.weekday,t.start_time''', (period_id,period_id)).fetchall()
        return jsonify(entries=[dict(r) for r in rows])
    data = request.get_json(silent=True) or {}
    required = ["subject_id", "weekday", "start_time", "end_time"]
    if any(k not in data for k in required): return jsonify(error="subject_id, weekday, start_time et end_time sont obligatoires"), 400
    try:
        weekday = int(data["weekday"])
        if weekday not in range(0,7): raise ValueError()
        datetime.strptime(data["start_time"], "%H:%M"); datetime.strptime(data["end_time"], "%H:%M")
    except (ValueError, TypeError): return jsonify(error="Jour ou horaire invalide"), 400
    with db() as c:
        subject = c.execute("SELECT period_id FROM subjects WHERE id=?", (data["subject_id"],)).fetchone()
        if not subject: return jsonify(error="Matière introuvable"), 404
        cur = c.execute('''INSERT INTO timetable_entries(period_id,subject_id,weekday,start_time,end_time,room,notes,created_at)
            VALUES (?,?,?,?,?,?,?,?)''', (data.get("period_id") or subject["period_id"],data["subject_id"],weekday,data["start_time"],data["end_time"],data.get("room"),data.get("notes"),now_iso()))
    return jsonify(id=cur.lastrowid,status="created"), 201


@api.delete("/timetable/<int:entry_id>")
@protected
def delete_timetable_entry(entry_id):
    with db() as c:
        cur = c.execute("DELETE FROM timetable_entries WHERE id=?", (entry_id,))
    return (jsonify(status="deleted"), 200) if cur.rowcount else (jsonify(error="Entrée introuvable"), 404)


@api.post("/timetable/import")
@protected
def import_timetable():
    upload = request.files.get("file")
    if not upload: return jsonify(error="Ajoutez une photo dans le champ file"), 400
    ext = Path(upload.filename or "").suffix.lower()
    if ext not in ALLOWED_IMAGES: return jsonify(error="Format d'image non autorisé"), 415
    folder = IMAGE_DIR / "timetables"; folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"timetable_{uuid.uuid4().hex}{ext}"
    upload.save(path)
    try:
        from artificial_intelligence.ai_client import ask_vision
        prompt = '''Analyse cette photo d'emploi du temps. Réponds UNIQUEMENT en JSON valide, sans Markdown, sous la forme :
{"entries":[{"subject":"Nom matière","weekday":0,"start_time":"08:00","end_time":"10:00","room":"Salle ou vide","teacher":"Enseignant ou vide"}],"uncertain":["éléments illisibles"]}
weekday : 0=lundi, 1=mardi, 2=mercredi, 3=jeudi, 4=vendredi, 5=samedi, 6=dimanche. N'invente aucune information; ignore ou signale les cases illisibles.'''
        raw = ask_vision(prompt, path) or "{}"
        cleaned = raw.strip().removeprefix("```json").removesuffix("```").strip()
        parsed = json.loads(cleaned)
    except Exception as exc:
        path.unlink(missing_ok=True)
        return jsonify(error=f"Analyse impossible : {exc}. Vérifiez la clé GROQ_API_KEY et la lisibilité de la photo."), 422
    period_id = request.form.get("period_id")
    with db() as c:
        if not period_id:
            active=c.execute("SELECT id FROM academic_periods WHERE is_active=1 ORDER BY created_at DESC LIMIT 1").fetchone()
            period_id=active["id"] if active else None
        cur = c.execute("INSERT INTO timetable_imports(period_id,image_path,extracted_json,status,created_at) VALUES (?,?,?,?,?)",
                        (period_id,str(path),json.dumps(parsed,ensure_ascii=False),"review",now_iso()))
    return jsonify(import_id=cur.lastrowid,original_image=path.name,extraction=parsed,needs_review=True), 201


@api.get("/alerts")
@protected
def list_alerts():
    with db() as c:
        rows = c.execute("SELECT * FROM alerts ORDER BY created_at DESC LIMIT 100").fetchall()
    return jsonify(alerts=[dict(r) for r in rows],unread=sum(1 for r in rows if not r["is_read"]))


@api.post("/alerts/<int:alert_id>/read")
@protected
def mark_alert_read(alert_id):
    with db() as c: cur = c.execute("UPDATE alerts SET is_read=1 WHERE id=?", (alert_id,))
    return (jsonify(status="read"),200) if cur.rowcount else (jsonify(error="Alerte introuvable"),404)


@api.get("/history")
@protected
def history():
    period_id = request.args.get("period_id")
    with db() as c:
        params = (period_id,period_id)
        stats = c.execute('''SELECT COUNT(DISTINCT s.id) sessions,COUNT(m.id) media,
            SUM(CASE WHEN m.kind='image' THEN 1 ELSE 0 END) images,
            SUM(CASE WHEN m.kind='audio' THEN 1 ELSE 0 END) audios,
            SUM(CASE WHEN m.kind='video' THEN 1 ELSE 0 END) videos,
            (SELECT COUNT(*) FROM lessons l WHERE (? IS NULL OR l.period_id=?)) pdfs
            FROM sessions s LEFT JOIN media m ON m.session_id=s.id WHERE (? IS NULL OR s.period_id=?)''', (period_id,period_id,period_id,period_id)).fetchone()
        events = c.execute("SELECT * FROM audit_events WHERE (? IS NULL OR period_id=?) ORDER BY created_at DESC LIMIT 200", params).fetchall()
    return jsonify(stats=dict(stats),events=[dict(r) for r in events])


@api.get("/search")
@protected
def global_search():
    q = request.args.get("q", "").strip()
    if len(q) < 2: return jsonify(results=[])
    like = f"%{q}%"
    with db() as c:
        rows = c.execute('''SELECT s.id,s.created_at,s.title,l.lesson_text,l.board_text,l.transcript
            FROM sessions s LEFT JOIN lessons l ON l.session_id=s.id
            WHERE s.id LIKE ? OR COALESCE(s.title,'') LIKE ? OR COALESCE(l.lesson_text,'') LIKE ?
            OR COALESCE(l.board_text,'') LIKE ? OR COALESCE(l.transcript,'') LIKE ? ORDER BY s.created_at DESC LIMIT 50''',
            (like,like,like,like,like)).fetchall()
    results=[]
    for r in rows:
        hay=" ".join(str(r[k] or "") for k in ("lesson_text","board_text","transcript"))
        pos=hay.lower().find(q.lower())
        results.append({"session_id":r["id"],"created_at":r["created_at"],"title":r["title"] or "Séance","snippet":hay[max(0,pos-80):pos+180] if pos>=0 else "Séance correspondante"})
    return jsonify(results=results)


@api.post("/assistant/ask")
@protected
def assistant_ask():
    data=request.get_json(silent=True) or {}
    question=str(data.get("question","")).strip()
    if not question: return jsonify(error="Question obligatoire"),400
    subject_id=data.get("subject_id")
    with db() as c:
        if subject_id:
            rows=c.execute('''SELECT l.lesson_text,l.board_text,l.transcript FROM lessons l
                JOIN sessions s ON s.id=l.session_id WHERE s.subject_id=? ORDER BY l.generated_at DESC LIMIT 20''',(subject_id,)).fetchall()
        else:
            rows=c.execute("SELECT lesson_text,board_text,transcript FROM lessons ORDER BY generated_at DESC LIMIT 20").fetchall()
    if not rows: return jsonify(error="Aucun cours généré disponible pour répondre à partir de tes sources."),404
    source="\n\n--- COURS ---\n\n".join("\n".join(str(r[k] or "") for k in ("lesson_text","board_text","transcript")) for r in rows)
    try:
        from artificial_intelligence.ai_client import ask_ai, fit_text
        answer=ask_ai("Réponds uniquement à partir des cours fournis. Si l'information n'y figure pas, dis-le explicitement. Cite le titre ou la section si disponible.\n\nCOURS :\n"+fit_text(source, 9000, 3000)+"\n\nQUESTION : "+question)
        return jsonify(answer=answer)
    except Exception as exc: return jsonify(error=f"Assistant indisponible : {exc}"),503


@api.post("/backup")
@protected
def create_backup():
    from backend.services import backup
    target = backup.create()
    return send_file(target, as_attachment=True, download_name=target.name)


@api.post("/timetable/import/<int:import_id>/confirm")
@protected
def confirm_timetable_import(import_id):
    data=request.get_json(silent=True) or {}
    with db() as c:
        imp=c.execute("SELECT * FROM timetable_imports WHERE id=?",(import_id,)).fetchone()
        if not imp: return jsonify(error="Import introuvable"),404
        extracted=json.loads(imp["extracted_json"] or "{}")
        entries=data.get("entries",extracted.get("entries",[]))
        created=[]
        for entry in entries:
            name=str(entry.get("subject","")).strip()
            if not name: continue
            subj=c.execute("SELECT id FROM subjects WHERE period_id IS ? AND name=?",(imp["period_id"],name)).fetchone()
            if subj: subject_id=subj["id"]
            else:
                subject_id=c.execute("INSERT INTO subjects(period_id,name,teacher,room,created_at) VALUES (?,?,?,?,?)",
                    (imp["period_id"],name,entry.get("teacher"),entry.get("room"),now_iso())).lastrowid
            weekday=int(entry.get("weekday",0))
            start=entry.get("start_time"); end=entry.get("end_time")
            datetime.strptime(start,"%H:%M"); datetime.strptime(end,"%H:%M")
            c.execute("INSERT INTO timetable_entries(period_id,subject_id,weekday,start_time,end_time,room,created_at) VALUES (?,?,?,?,?,?,?)",
                (imp["period_id"],subject_id,weekday,start,end,entry.get("room"),now_iso()))
            created.append({"subject_id":subject_id,"subject":name,"weekday":weekday,"start_time":start,"end_time":end})
        c.execute("UPDATE timetable_imports SET status='confirmed' WHERE id=?",(import_id,))
    create_alert("success","Emploi du temps importé",f"{len(created)} séance(s) ajoutée(s) au planning.",str(import_id))
    return jsonify(status="confirmed",entries=created)


@api.get("/subjects/<int:subject_id>/sessions")
@protected
def subject_sessions(subject_id):
    with db() as c:
        subject=c.execute("SELECT * FROM subjects WHERE id=?",(subject_id,)).fetchone()
        if not subject: return jsonify(error="Matière introuvable"),404
        rows=c.execute('''SELECT s.id,s.created_at,s.status,s.title,COUNT(m.id) media_count,
            l.pdf_path,l.generated_at FROM sessions s LEFT JOIN media m ON m.session_id=s.id
            LEFT JOIN lessons l ON l.session_id=s.id WHERE s.subject_id=? GROUP BY s.id ORDER BY s.created_at DESC''',(subject_id,)).fetchall()
        media=c.execute('''SELECT m.*,s.created_at AS session_created FROM media m JOIN sessions s ON s.id=m.session_id
            WHERE m.subject_id=? OR s.subject_id=? ORDER BY m.received_at DESC''',(subject_id,subject_id)).fetchall()
    return jsonify(subject=dict(subject),sessions=[dict(r) for r in rows],media=[dict(r) for r in media])


@api.post("/sessions/<sid>/assign-subject")
@protected
def assign_session_subject(sid):
    if not valid_session_id(sid): return jsonify(error="Identifiant invalide"),400
    data=request.get_json(silent=True) or {}
    subject_id=data.get("subject_id")
    with db() as c:
        if not c.execute("SELECT id FROM sessions WHERE id=?",(sid,)).fetchone(): return jsonify(error="Séance introuvable"),404
        if subject_id is not None and not c.execute("SELECT id FROM subjects WHERE id=?",(subject_id,)).fetchone(): return jsonify(error="Matière introuvable"),404
        c.execute("UPDATE sessions SET subject_id=?,period_id=(SELECT period_id FROM subjects WHERE id=?),updated_at=? WHERE id=?",
            (subject_id,subject_id,now_iso(),sid))
        c.execute("UPDATE media SET subject_id=? WHERE session_id=?",(subject_id,sid))
        c.execute("UPDATE lessons SET subject_id=?,period_id=(SELECT period_id FROM subjects WHERE id=?) WHERE session_id=?",
            (subject_id,subject_id,sid))
    create_alert("success","Matière associée","La séance a été associée à la matière sélectionnée.",sid)
    return jsonify(status="assigned",subject_id=subject_id)


@api.post("/sessions/<sid>/suggest-subject")
@protected
def suggest_session_subject(sid):
    if not valid_session_id(sid): return jsonify(error="Identifiant invalide"),400
    data=session_data(sid)
    if not data: return jsonify(error="Séance introuvable"),404
    with db() as c:
        subjects=c.execute("SELECT id,name,period_id FROM subjects ORDER BY name").fetchall()
        lesson=c.execute("SELECT board_text,transcript,lesson_text FROM lessons WHERE session_id=?",(sid,)).fetchone()
    if not subjects: return jsonify(error="Créez ou importez d'abord les matières de votre emploi du temps."),404
    source="\n".join(str(lesson[k] or "") for k in ("board_text","transcript","lesson_text")) if lesson else ""
    if not source:
        return jsonify(status="needs_review",message="Traitez d'abord la séance pour analyser son contenu."),200
    try:
        from artificial_intelligence.ai_client import ask_ai, fit_text
        choices=[{"id":s["id"],"name":s["name"]} for s in subjects]
        prompt=("Associe le cours à une seule matière uniquement si les indices sont suffisants. "
            "Réponds en JSON strict: {\"subject_id\": integer ou null, \"confidence\": nombre entre 0 et 1, \"reason\": string}. "
            "Si doute, subject_id=null et confidence faible. MATIERES="+json.dumps(choices,ensure_ascii=False)+"\nCONTENU="+fit_text(source, 6000, 2000))
        raw=ask_ai(prompt).strip().removeprefix("```json").removesuffix("```").strip()
        result=json.loads(raw)
        confidence=float(result.get("confidence",0))
        selected=result.get("subject_id")
        valid_ids={s["id"] for s in subjects}
        if selected in valid_ids and confidence >= 0.78:
            with db() as c:
                c.execute("UPDATE sessions SET subject_id=?,period_id=(SELECT period_id FROM subjects WHERE id=?),updated_at=? WHERE id=?",(selected,selected,now_iso(),sid))
                c.execute("UPDATE media SET subject_id=? WHERE session_id=?",(selected,sid))
                c.execute("UPDATE lessons SET subject_id=?,period_id=(SELECT period_id FROM subjects WHERE id=?) WHERE session_id=?",(selected,selected,sid))
            return jsonify(status="assigned",subject_id=selected,confidence=confidence,reason=result.get("reason",""))
        create_alert("warning","Matière à confirmer","L'IA n'est pas assez certaine de la matière de cette séance.",sid)
        return jsonify(status="needs_review",suggested_subject_id=selected,confidence=confidence,reason=result.get("reason","Confirmation nécessaire")),200
    except Exception as exc:
        create_alert("warning","Association à vérifier",f"L'association automatique a échoué : {exc}",sid)
        return jsonify(status="needs_review",message=str(exc)),200


@api.get("/sessions/incomplete")
@protected
def incomplete_sessions():
    with db() as c:
        rows=c.execute('''SELECT s.id,s.created_at,s.status,s.subject_id,COUNT(m.id) media_count,
            SUM(CASE WHEN m.kind='image' THEN 1 ELSE 0 END) images,
            SUM(CASE WHEN m.kind='audio' THEN 1 ELSE 0 END) audios,
            SUM(CASE WHEN m.kind='video' THEN 1 ELSE 0 END) videos,
            l.pdf_path FROM sessions s LEFT JOIN media m ON m.session_id=s.id
            LEFT JOIN lessons l ON l.session_id=s.id GROUP BY s.id
            HAVING COUNT(m.id)=0 OR SUM(CASE WHEN m.kind='image' THEN 1 ELSE 0 END)=0
            OR SUM(CASE WHEN m.kind='audio' THEN 1 ELSE 0 END)=0 OR l.pdf_path IS NULL
            ORDER BY s.created_at DESC''').fetchall()
    return jsonify(sessions=[dict(r) for r in rows])


@api.post("/backup/restore")
@protected
def restore_backup():
    upload = request.files.get("file")
    if not upload: return jsonify(error="Sélectionnez une archive ZIP de sauvegarde"), 400
    import tempfile
    from backend.services import backup
    try:
        with tempfile.TemporaryDirectory(prefix="eduvision_") as temp:
            archive = Path(temp) / "backup.zip"
            upload.save(archive)
            backup.restore(archive)
        return jsonify(status="restored")
    except (ValueError, OSError) as exc:
        return jsonify(error=f"Restauration impossible : {exc}"), 400


@api.post("/alerts/scan-upcoming")
@protected
def scan_upcoming_classes():
    now=datetime.now().astimezone()
    weekday=now.weekday()
    current=now.hour*60+now.minute
    with db() as c:
        entries=c.execute('''SELECT t.id,t.start_time,s.name FROM timetable_entries t JOIN subjects s ON s.id=t.subject_id
            WHERE t.weekday=?''',(weekday,)).fetchall()
        created=[]
        for entry in entries:
            hour,minute=map(int,entry["start_time"].split(":")); delta=hour*60+minute-current
            if 0 <= delta <= 30:
                key=f"timetable:{entry['id']}:{now.date().isoformat()}"
                exists=c.execute("SELECT id FROM alerts WHERE related_id=? AND title='Cours bientôt'",(key,)).fetchone()
                if not exists:
                    message=f"{entry['name']} commence à {entry['start_time']} (dans {delta} minute(s))."
                    c.execute("INSERT INTO alerts(kind,title,message,related_id,created_at) VALUES (?,?,?,?,?)",
                              ("reminder","Cours bientôt",message,key,now_iso()))
                    created.append(message)
    return jsonify(created=created,count=len(created))
