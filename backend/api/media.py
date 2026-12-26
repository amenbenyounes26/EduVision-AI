"""Captures, lecture recordings, documents and folders."""
from pathlib import Path

from flask import Response, jsonify, request, send_file

from backend.api import app_api, body, number, upload
from backend.database import db, now_iso
from backend.services import captures, documents, events, files, intake, jobs, recordings, store


def _send(stored, name=None, mime=None, max_age=0):
    return send_file(files.absolute(stored), mimetype=mime, as_attachment=name is not None, download_name=name, conditional=True, max_age=max_age)


# ---------------------------------------------------------------- captures
@app_api.get("/captures")
def list_captures():
    with db() as c:
        rows = c.execute("""SELECT id,title,subject_id,status,source,board_found,error,document_id,class_method,class_confidence,class_reason,captured_at,
                            updated_at,substr(text,1,160) excerpt FROM captures ORDER BY captured_at DESC,id DESC LIMIT ?""", (min(number("limit") or 200, 500),)).fetchall()
    return jsonify(captures=[dict(r) for r in rows])


@app_api.post("/captures")
def add_capture():
    form = request.form
    source = form.get("source") if form.get("source") in ("camera", "device", "upload") else "upload"
    return jsonify(id=intake.image(upload(), source, form.get("session"), form.get("captured_at"), form.get("title"), number("subject_id"))), 201


@app_api.get("/captures/<int:cid>")
def get_capture(cid):
    return jsonify(captures.get(cid))


@app_api.patch("/captures/<int:cid>")
def update_capture(cid):
    return jsonify(captures.update(cid, body()))


@app_api.delete("/captures/<int:cid>")
def delete_capture(cid):
    captures.delete(cid)
    return jsonify(ok=True)


@app_api.post("/captures/<int:cid>/process")
def process_capture(cid):
    captures.process(cid)
    return jsonify(ok=True), 202


@app_api.post("/captures/<int:cid>/corners")
def capture_corners(cid):
    captures.set_corners(cid, body().get("corners"))
    return jsonify(ok=True), 202


@app_api.post("/captures/<int:cid>/classify")
def classify_capture(cid):
    return jsonify(captures.reclassify(cid))


@app_api.post("/captures/<int:cid>/pdf")
def capture_pdf(cid):
    return jsonify(document_id=captures.make_pdf(cid, body().get("include_image", True))), 201


@app_api.get("/captures/<int:cid>/<any(original,board,thumb):which>")
def capture_image(cid, which):
    if which == "thumb":
        return send_file(captures.thumbnail(cid), max_age=0)
    cap = captures.get(cid)
    return _send(cap["original_path"] if which == "original" else cap["corrected_path"] or cap["original_path"])


# ---------------------------------------------------------------- recordings
@app_api.get("/recordings")
def list_recordings():
    with db() as c:
        rows = c.execute("""SELECT id,title,kind,subject_id,status,error,duration,size,source,language,class_method,class_confidence,class_reason,recorded_at,
                            summary<>'' has_summary FROM recordings ORDER BY recorded_at DESC,id DESC""").fetchall()
    return jsonify(recordings=[dict(r) for r in rows])


@app_api.post("/recordings")
def add_recording():
    form = request.form
    return jsonify(id=intake.lecture(upload(), form.get("recorded_at"), form.get("title"), number("subject_id"),
                                     min(max(float(form.get("duration") or 0), 0), 86400))), 201


@app_api.post("/recordings/live/<session>")
def live_piece(session):
    return jsonify(position=intake.live_piece(session, number("position") or 0, request.get_data()))


@app_api.post("/recordings/live/<session>/finish")
def live_finish(session):
    return jsonify(id=intake.live_finish(session, body().get("started_at"))), 201


@app_api.get("/recordings/<int:rid>")
def get_recording(rid):
    rec = recordings.get(rid)
    with db() as c:
        rec["documents"] = [dict(r) for r in c.execute("SELECT id,title,kind FROM documents WHERE recording_id=?", (rid,))]
        rec["boards"] = [dict(r) for r in c.execute("SELECT id,title,status FROM captures WHERE source=? ORDER BY id", (f"recording:{rid}",))]
    return jsonify(rec)


@app_api.patch("/recordings/<int:rid>")
def update_recording(rid):
    return jsonify(recordings.update(rid, body()))


@app_api.delete("/recordings/<int:rid>")
def delete_recording(rid):
    recordings.delete(rid)
    return jsonify(ok=True)


@app_api.post("/recordings/<int:rid>/process")
def process_recording(rid):
    recordings.process(rid)
    return jsonify(ok=True), 202


@app_api.post("/recordings/<int:rid>/summary")
def summarize_recording(rid):
    return jsonify(summary=recordings.summarize(rid))


@app_api.post("/recordings/<int:rid>/transcript-pdf")
def transcript_pdf(rid):
    return jsonify(document_id=recordings.save_document(rid, "transcript")), 201


@app_api.get("/recordings/<int:rid>/<any(media,original,transcript,thumb):which>")
def recording_file(rid, which):
    if which == "thumb":
        return send_file(recordings.thumbnail(rid), max_age=0)
    rec = recordings.get(rid)
    if which == "media":
        return _send(rec["web_path"] or rec["path"], mime=rec["mime"])
    if which == "original":
        return _send(rec["path"], files.download_name(rec["title"], Path(rec["path"]).suffix))
    response = Response(recordings.transcript_text(rec["segments"], True), mimetype="text/plain; charset=utf-8")
    response.headers.set("Content-Disposition", "attachment", filename="transcript.txt")
    return response


# ---------------------------------------------------------------- documents
@app_api.get("/documents")
def list_documents():
    with db() as c:
        docs = c.execute("""SELECT id,title,kind,subject_id,folder_id,mime,size,reviewed,status,error,capture_id,recording_id,class_method,class_confidence,
                            class_reason,created_at,updated_at FROM documents ORDER BY created_at DESC,id DESC""").fetchall()
        folders = c.execute("SELECT * FROM folders ORDER BY name COLLATE NOCASE").fetchall()
    return jsonify(documents=[dict(d) for d in docs], folders=[dict(f) for f in folders], kinds=documents.KINDS)


@app_api.post("/documents")
def add_document():
    return jsonify(id=documents.upload(upload(), store.get("storage.max_document_mb"), number("subject_id"), number("folder_id"), request.form.get("title"))), 201


@app_api.get("/documents/<int:doc_id>")
def get_document(doc_id):
    return jsonify(documents.get(doc_id))


@app_api.patch("/documents/<int:doc_id>")
def update_document(doc_id):
    return jsonify(documents.update(doc_id, body()))


@app_api.delete("/documents/<int:doc_id>")
def delete_document(doc_id):
    documents.delete(doc_id)
    return jsonify(ok=True)


@app_api.post("/documents/<int:doc_id>/process")
def process_document(doc_id):
    documents.get(doc_id)
    with db() as c:
        c.execute("UPDATE documents SET status='processing',error=NULL WHERE id=?", (doc_id,))
    jobs.enqueue("document", doc_id)
    return jsonify(ok=True), 202


@app_api.get("/documents/<int:doc_id>/file")
def document_file(doc_id):
    doc = documents.get(doc_id)
    name = files.download_name(doc["title"], Path(doc["path"]).suffix) if request.args.get("download") else None
    return _send(doc["path"], name, doc["mime"])


@app_api.get("/documents/<int:doc_id>/pages")
def document_pages(doc_id):
    """Page sizes of a PDF, for the built-in viewer."""
    import pypdfium2
    pdf = pypdfium2.PdfDocument(str(files.absolute(documents.get(doc_id)["path"])))
    try:
        return jsonify(pages=[[round(x, 1) for x in pdf.get_page_size(i)] for i in range(len(pdf))])
    finally:
        pdf.close()


@app_api.get("/documents/<int:doc_id>/pages/<int:page>")
def document_page(doc_id, page):
    import io
    import pypdfium2
    width = min(max(number("width") or 1000, 200), 2400)
    pdf = pypdfium2.PdfDocument(str(files.absolute(documents.get(doc_id)["path"])))
    try:
        if not 0 <= page < len(pdf):
            raise LookupError("Cette page n’existe pas")
        buffer = io.BytesIO()
        pdf[page].render(scale=width / pdf.get_page_size(page)[0]).to_pil().convert("RGB").save(buffer, "WEBP", quality=88)
    finally:
        pdf.close()
    return Response(buffer.getvalue(), mimetype="image/webp", headers={"Cache-Control": "private, max-age=600"})


# ---------------------------------------------------------------- folders
def _folder_name():
    name = str(body().get("name") or "").strip()[:120]
    if not name:
        raise ValueError("Le dossier doit avoir un nom")
    return name


@app_api.post("/folders")
def add_folder():
    with db() as c:
        fid = c.execute("INSERT INTO folders(name,parent_id,created_at) VALUES (?,?,?)", (_folder_name(), body().get("parent_id"), now_iso())).lastrowid
    events.publish("documents")
    return jsonify(id=fid), 201


@app_api.patch("/folders/<int:fid>")
def rename_folder(fid):
    with db() as c:
        if not c.execute("UPDATE folders SET name=? WHERE id=?", (_folder_name(), fid)).rowcount:
            raise LookupError("Dossier introuvable")
    events.publish("documents")
    return jsonify(ok=True)


@app_api.delete("/folders/<int:fid>")
def delete_folder(fid):
    """The documents inside are kept and move to the parent folder."""
    with db() as c:
        row = c.execute("SELECT parent_id FROM folders WHERE id=?", (fid,)).fetchone()
        if not row:
            raise LookupError("Dossier introuvable")
        c.execute("UPDATE documents SET folder_id=? WHERE folder_id=?", (row["parent_id"], fid))
        c.execute("UPDATE folders SET parent_id=? WHERE parent_id=?", (row["parent_id"], fid))
        c.execute("DELETE FROM folders WHERE id=?", (fid,))
    events.publish("documents")
    return jsonify(ok=True)
