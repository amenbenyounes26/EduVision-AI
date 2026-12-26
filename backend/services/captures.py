"""Capture du tableaus: detect the board, straighten it, read it, let the user review, then produce the PDF."""
import json
from pathlib import Path

from backend.database import create_alert, db, now_iso
from backend.schema import row_json
from backend.services import classification, documents, events, files, jobs, rag, store
from config.settings import CACHE_DIR, IMAGE_DIR, PDF_DIR

MANUAL = {"class_method": "manual", "class_confidence": 1, "class_reason": "Choisi par vous", "class_locked": 1}


def get(cid):
    with db() as c:
        row = c.execute("SELECT * FROM captures WHERE id=?", (cid,)).fetchone()
    if not row:
        raise LookupError("Capture introuvable")
    return row_json(row, "corners")


def _set(cid, **fields):
    with db() as c:
        c.execute(f"UPDATE captures SET {','.join(k + '=?' for k in fields)},updated_at=? WHERE id=?", (*fields.values(), now_iso(), cid))
    events.publish("captures", id=cid, status=fields.get("status"))


def register(media_id, source="camera", when=None, title=None, subject_id=None):
    """Adds a stored image to Smart Capture and starts the processing when the user wants it automatic."""
    auto = store.get("camera.auto_process")
    when = when or now_iso()
    with db() as c:
        m = c.execute("SELECT * FROM media WHERE id=?", (media_id,)).fetchone()
        fields = {"media_id": media_id, "session_id": m["session_id"], "title": title or f"Tableau {classification.local_time(when):%d/%m/%Y %H:%M}",
                  "subject_id": subject_id, "status": "queued" if auto else "received", "source": source, "original_path": m["path"],
                  "captured_at": when, "updated_at": now_iso(), **(MANUAL if subject_id else {})}
        cid = c.execute(f"INSERT INTO captures({','.join(fields)}) VALUES ({','.join('?' * len(fields))})", tuple(fields.values())).lastrowid
    if auto:
        jobs.enqueue("capture", cid)
    events.publish("captures", id=cid, status=fields["status"])
    return cid


def process(cid):
    if get(cid)["status"] in ("queued", "processing"):
        return
    _set(cid, status="queued", error=None)
    jobs.enqueue("capture", cid)


def _straighten(cap, corners=None):
    """(corrected path, corners as JSON); both None when no board is visible: the full photo is used."""
    try:
        from artificial_intelligence import board_detection as board
    except ImportError:            # hosting without OpenCV: the full photo is used
        return None, None
    image = board.read_image(files.absolute(cap["original_path"]))
    if corners is None and store.get("camera.auto_perspective"):
        corners = board.find_board(image)
    if corners is None:
        return None, None
    target = files.unique(IMAGE_DIR / "boards", f"board_{cap['id']}.jpg")
    board.write_image(target, board.straighten(image, corners))
    return files.relative(target), json.dumps([[round(float(x), 1), round(float(y), 1)] for x, y in corners])


@jobs.handler("capture")
def _process(cid):
    from artificial_intelligence.image_analysis import read_board
    cap = get(cid)
    try:
        _set(cid, status="processing", error=None)
        manual = cap["corners"] if cap["board_found"] == 2 else None   # corners placed by the user are kept
        corrected, corners = _straighten(cap, manual)
        _set(cid, corrected_path=corrected, corners=corners, board_found=2 if manual else int(corrected is not None))
        files.remove(cap["corrected_path"])
        text, engine = read_board(files.absolute(corrected or cap["original_path"]))
        _set(cid, text=text, ocr_engine=engine)
        if not get(cid)["class_locked"]:
            _classify(cid)
        index(cid)
        _set(cid, status="review")
        if store.get("notifications.processing"):
            create_alert("success", "Tableau prêt à vérifier", f"{cap['title']} : vérifiez le texte, puis créez le PDF.", f"capture:{cid}")
            events.publish("alert")
    except Exception as exc:
        _set(cid, status="error", error=str(exc)[:500])
        create_alert("error", "La capture n’a pas pu être traitée", f"{cap['title']}: {str(exc)[:200]}", f"capture:{cid}")
        events.publish("alert")
        raise


def _classify(cid):
    cap = get(cid)
    r = classification.classify(cap["captured_at"], cap["text"], use_ai=True)
    _set(cid, subject_id=r["subject_id"], class_method=r["method"], class_confidence=r["confidence"], class_reason=r["reason"], class_locked=0)


def reclassify(cid):
    _classify(cid)
    index(cid)
    return get(cid)


def index(cid):
    """A capture is searchable until its PDF exists; then the document replaces it."""
    cap = get(cid)
    if cap["document_id"]:
        rag.remove("capture", cid)
    else:
        rag.index("capture", cid, cap["title"], cap["subject_id"], [("Tableau", cap["text"])])


def set_corners(cid, corners):
    if get(cid)["status"] in ("queued", "processing"):
        raise ValueError("Cette capture est encore en cours de traitement")
    if not isinstance(corners, list) or len(corners) != 4 or any(len(p) != 2 for p in corners):
        raise ValueError("Il faut quatre coins")
    _set(cid, corners=json.dumps([[float(x), float(y)] for x, y in corners]), board_found=2, status="queued", error=None)
    jobs.enqueue("capture", cid)


def update(cid, data):
    get(cid)
    fields = {}
    if "title" in data:
        fields["title"] = str(data["title"]).strip()[:200]
        if not fields["title"]:
            raise ValueError("Le titre ne peut pas être vide")
    if "text" in data:
        fields["text"] = str(data["text"])
    if "subject_id" in data:
        with db() as c:
            if data["subject_id"] is not None and not c.execute("SELECT id FROM subjects WHERE id=?", (data["subject_id"],)).fetchone():
                raise ValueError("Ce cours n’existe plus")
        fields.update(MANUAL, subject_id=data["subject_id"])
    if fields:
        _set(cid, **fields)
        index(cid)
    return get(cid)


def make_pdf(cid, include_image=True):
    """Creates the PDF, or replaces the previous one of the same capture."""
    from pdf.document_pdf import build_pdf
    cap = get(cid)
    if cap["status"] in ("queued", "processing"):
        raise ValueError("Cette capture est encore en cours de traitement")
    if not cap["text"].strip() and not include_image:
        raise ValueError("Il n’y a aucun texte à mettre dans le PDF. Ajoutez-en, ou incluez la photo du tableau.")
    with db() as c:
        course = c.execute("SELECT name FROM subjects WHERE id=?", (cap["subject_id"],)).fetchone()
        old = c.execute("SELECT * FROM documents WHERE id=?", (cap["document_id"],)).fetchone()
    path = build_pdf(files.unique(PDF_DIR, f"whiteboard_{cid}.pdf"), cap["title"], cap["text"], course["name"] if course else None,
                     classification.local_time(cap["captured_at"]).strftime("%d/%m/%Y, %H:%M"), "Capture du tableau",
                     files.absolute(cap["corrected_path"] or cap["original_path"]) if include_image else None)
    if old:
        doc_id = old["id"]
        with db() as c:
            c.execute("UPDATE documents SET title=?,subject_id=?,path=?,size=?,text=?,updated_at=? WHERE id=?",
                      (cap["title"], cap["subject_id"], files.relative(path), Path(path).stat().st_size, cap["text"], now_iso(), doc_id))
        files.remove(old["path"])
        events.publish("documents", id=doc_id)
    else:
        doc_id = documents.add(path, cap["title"], "whiteboard_pdf", cap["subject_id"], cap["text"], session_id=cap["session_id"], capture_id=cid,
                               result={"method": cap["class_method"], "confidence": cap["class_confidence"], "reason": cap["class_reason"]})
    _set(cid, document_id=doc_id, status="completed")
    rag.remove("capture", cid)
    documents.index(doc_id)
    return doc_id


def delete(cid):
    cap = get(cid)
    with db() as c:
        c.execute("UPDATE documents SET capture_id=NULL WHERE capture_id=?", (cid,))
        c.execute("DELETE FROM captures WHERE id=?", (cid,))
        c.execute("UPDATE media SET processing_status='deleted',sha256=NULL WHERE id=?", (cap["media_id"],))
    rag.remove("capture", cid)
    files.remove(cap["corrected_path"])
    files.remove(cap["original_path"])
    events.publish("captures", id=cid)


def thumbnail(cid, width=480):
    from PIL import Image, ImageOps
    cap = get(cid)
    source = files.absolute(cap["corrected_path"] or cap["original_path"])
    target = CACHE_DIR / f"capture_{cid}_{source.stat().st_mtime_ns}_{width}.jpg"
    if not target.is_file():
        for old in CACHE_DIR.glob(f"capture_{cid}_*"):
            old.unlink(missing_ok=True)
        with Image.open(source) as image:
            image = ImageOps.exif_transpose(image).convert("RGB")
            image.thumbnail((width, width))
            image.save(target, "JPEG", quality=85)
    return target
