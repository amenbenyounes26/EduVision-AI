"""Document library: storage, text extraction, indexing."""
import re
import zipfile
from pathlib import Path
from xml.etree import ElementTree

from backend.database import db, now_iso
from backend.services import classification, events, files, jobs, rag
from config.settings import DOCUMENT_DIR

KINDS = {"whiteboard_pdf": "Tableau", "lesson_pdf": "Leçon", "course_pdf": "Document de cours", "transcript": "Transcription",
         "summary": "Résumé IA", "resource": "Ressource"}
UPLOADS = {".pdf", ".docx", ".pptx", ".txt", ".md", ".csv", ".png", ".jpg", ".jpeg", ".webp"}
MIME = {".pdf": "application/pdf", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        ".pptx": "application/vnd.openxmlformats-officedocument.presentationml.presentation", ".txt": "text/plain; charset=utf-8",
        ".md": "text/plain; charset=utf-8", ".csv": "text/plain; charset=utf-8", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp"}
MAX_OCR_PAGES = 12


def get(doc_id):
    with db() as c:
        row = c.execute("SELECT * FROM documents WHERE id=?", (doc_id,)).fetchone()
    if not row:
        raise LookupError("Document introuvable")
    return dict(row)


def add(path, title, kind, subject_id=None, text="", status="ready", when=None, result=None, **links):
    path, result = Path(path), result or {}
    fields = {"title": title.strip()[:200] or path.stem, "kind": kind, "subject_id": subject_id, "path": files.relative(path),
              "mime": MIME.get(path.suffix.lower(), "application/octet-stream"), "size": path.stat().st_size, "text": text, "status": status,
              "class_method": result.get("method"), "class_confidence": result.get("confidence"), "class_reason": result.get("reason"),
              "created_at": when or now_iso(), "updated_at": now_iso(), **links}
    with db() as c:
        doc_id = c.execute(f"INSERT INTO documents({','.join(fields)}) VALUES ({','.join('?' * len(fields))})", tuple(fields.values())).lastrowid
    events.publish("documents", id=doc_id)
    return doc_id


def pages(path):
    """[(location, text)] from any supported file. Scanned PDF pages and images go through OCR."""
    path = Path(path)
    ext = path.suffix.lower()
    if ext == ".pdf":
        return _pdf_pages(path)
    if ext == ".docx":
        with zipfile.ZipFile(path) as z:
            root = ElementTree.fromstring(z.read("word/document.xml"))
        ns = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
        return [("Document", "\n".join("".join(t.text or "" for t in p.iter(ns + "t")) for p in root.iter(ns + "p")))]
    if ext == ".pptx":
        ns, result = "{http://schemas.openxmlformats.org/drawingml/2006/main}", []
        with zipfile.ZipFile(path) as z:
            names = [n for n in z.namelist() if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)]
            for name in sorted(names, key=lambda n: int(re.search(r"\d+", n)[0])):
                root = ElementTree.fromstring(z.read(name))
                result.append((f"Diapositive {re.search(r'[0-9]+', name)[0]}", "\n".join("".join(t.text or "" for t in p.iter(ns + "t")) for p in root.iter(ns + "p"))))
        return result
    if ext in (".txt", ".md", ".csv"):
        raw = path.read_bytes()
        try:
            text = raw.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = raw.decode("cp1252", "replace")
        return [("Document", text)]
    from artificial_intelligence.image_analysis import read_board
    return [("Image", read_board(path)[0])]


def _pdf_pages(path):
    import tempfile
    import pypdfium2
    from artificial_intelligence.image_analysis import read_board
    result, scanned = [], 0
    pdf = pypdfium2.PdfDocument(str(path))
    try:
        for number in range(len(pdf)):
            page = pdf[number]
            text = page.get_textpage().get_text_range().replace("\r", "").strip()
            if len(text) < 20 and scanned < MAX_OCR_PAGES:
                scanned += 1
                with tempfile.TemporaryDirectory() as temp:
                    picture = Path(temp) / "page.png"
                    page.render(scale=2).to_pil().save(picture)
                    try:
                        text = read_board(picture)[0]
                    except RuntimeError:
                        pass   # blank or unreadable page: it simply has no text
            if text:
                result.append((f"Page {number + 1}", text))
    finally:
        pdf.close()
    return result


@jobs.handler("document")
def process(doc_id):
    """Reads, files and indexes an uploaded document."""
    doc = get(doc_id)
    try:
        parts = pages(files.absolute(doc["path"]))
        text = "\n\n".join(t for _, t in parts)
        with db() as c:
            c.execute("UPDATE documents SET text=?,status='ready',error=?,updated_at=? WHERE id=?",
                      (text, None if text.strip() else "Aucun texte lisible dans ce fichier", now_iso(), doc_id))
        if doc["class_method"] != "manual":
            result = classification.classify(doc["created_at"], doc["title"] + "\n" + text[:6000], use_ai=True)
            # An upload is often made outside class: the timetable alone is a weak clue here.
            if result["method"] == "timetable":
                result.update(confidence=min(result["confidence"], 0.5), reason=result["reason"] + ". À confirmer.")
            apply_classification(doc_id, result)
        index(doc_id, parts)
    except Exception as exc:
        with db() as c:
            c.execute("UPDATE documents SET status='error',error=?,updated_at=? WHERE id=?", (str(exc)[:500], now_iso(), doc_id))
        raise
    finally:
        events.publish("documents", id=doc_id)


def apply_classification(doc_id, result):
    with db() as c:
        c.execute("UPDATE documents SET subject_id=?,class_method=?,class_confidence=?,class_reason=? WHERE id=?",
                  (result["subject_id"], result["method"], result["confidence"], result["reason"], doc_id))
    rag.set_subject("document", doc_id, result["subject_id"])


def index(doc_id, parts=None):
    doc = get(doc_id)
    if doc["kind"] in ("summary", "transcript"):
        return   # AI text must not be quoted as a source; transcripts are indexed with their recording
    rag.index("document", doc_id, doc["title"], doc["subject_id"], parts or [("Document", doc["text"])])


def update(doc_id, data):
    doc = get(doc_id)
    fields = {}
    if "title" in data:
        fields["title"] = str(data["title"]).strip()[:200]
        if not fields["title"]:
            raise ValueError("Le nom ne peut pas être vide")
    with db() as c:
        for key, table in (("subject_id", "subjects"), ("folder_id", "folders")):
            if key in data:
                if data[key] is not None and not c.execute(f"SELECT id FROM {table} WHERE id=?", (data[key],)).fetchone():
                    raise ValueError("Ce cours n’existe plus" if key == "subject_id" else "Ce dossier n’existe plus")
                fields[key] = data[key]
        if "subject_id" in fields:
            fields.update(class_method="manual", class_confidence=1, class_reason="Choisi par vous")
        if "reviewed" in data:
            fields["reviewed"] = int(bool(data["reviewed"]))
        if fields:
            c.execute(f"UPDATE documents SET {','.join(k + '=?' for k in fields)},updated_at=? WHERE id=?", (*fields.values(), now_iso(), doc_id))
            if "title" in fields:
                c.execute("UPDATE chunks SET title=? WHERE source_type='document' AND source_id=?", (fields["title"], doc_id))
    if "subject_id" in fields:
        rag.set_subject("document", doc_id, fields["subject_id"])
        if doc["capture_id"]:
            with db() as c:
                c.execute("UPDATE captures SET subject_id=?,class_method='manual',class_confidence=1,class_reason='Choisi par vous',class_locked=1 WHERE id=?",
                          (fields["subject_id"], doc["capture_id"]))
    events.publish("documents", id=doc_id)
    return get(doc_id)


def delete(doc_id):
    doc = get(doc_id)
    with db() as c:
        c.execute("UPDATE captures SET document_id=NULL,status='review' WHERE document_id=?", (doc_id,))
        if doc["session_id"] and doc["kind"] == "lesson_pdf":
            c.execute("UPDATE lessons SET pdf_path=NULL WHERE session_id=? AND pdf_path=?", (doc["session_id"], doc["path"]))
        c.execute("DELETE FROM documents WHERE id=?", (doc_id,))
    rag.remove("document", doc_id)
    files.remove(doc["path"])
    events.publish("documents", id=doc_id)


def upload(file, max_mb, subject_id=None, folder_id=None, title=None):
    path = files.save_upload(file, DOCUMENT_DIR, UPLOADS, max_mb)
    kind = "course_pdf" if path.suffix.lower() == ".pdf" else "resource"
    result = {"method": "manual", "confidence": 1, "reason": "Choisi par vous"} if subject_id else {}
    doc_id = add(path, title or Path(file.filename).stem, kind, subject_id, status="processing", folder_id=folder_id, result=result)
    jobs.enqueue("document", doc_id)
    return doc_id


@jobs.handler("reindex")
def reindex(_target=None):
    """Indexes everything that has text but no passages yet (first start, or after a restore)."""
    from backend.services import captures, recordings
    with db() as c:
        missing = lambda kind, table, where: [r["id"] for r in c.execute(
            f"SELECT id FROM {table} t WHERE {where} AND NOT EXISTS (SELECT 1 FROM chunks WHERE source_type=? AND source_id=t.id)", (kind,))]
        docs = missing("document", "documents", "text<>'' AND kind NOT IN ('summary','transcript')")
        caps = missing("capture", "captures", "text<>'' AND document_id IS NULL")
        recs = missing("recording", "recordings", "segments IS NOT NULL")
    for d in docs:
        index(d)
    for x in caps:
        captures.index(x)
    for r in recs:
        recordings.index(r)
