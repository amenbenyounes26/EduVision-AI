"""Overview, courses, timetable, assistant."""
import json
from datetime import date, timedelta

from flask import Response, jsonify, request, stream_with_context

from backend.api import app_api, body, number, upload
from backend.services import assistant, classification, courses, overview, store, timetable


@app_api.get("/dashboard")
def dashboard():
    return jsonify(overview.dashboard())


@app_api.get("/search")
def search():
    query = request.args.get("q", "").strip()
    return jsonify(results=overview.search(query) if len(query) >= 2 else [])


# ---------------------------------------------------------------- courses
@app_api.get("/courses")
def list_courses():
    return jsonify(courses=courses.listing())


@app_api.post("/courses")
def create_course():
    return jsonify(courses.create(body())), 201


@app_api.get("/courses/<int:cid>")
def get_course(cid):
    return jsonify(course=courses.get(cid), **courses.materials(cid))


@app_api.patch("/courses/<int:cid>")
def update_course(cid):
    return jsonify(courses.update(cid, body()))


@app_api.delete("/courses/<int:cid>")
def delete_course(cid):
    courses.delete(cid)
    return jsonify(ok=True)


@app_api.get("/courses/<int:cid>/search")
def search_course(cid):
    query = request.args.get("q", "").strip()
    return jsonify(courses.search(cid, query) if len(query) >= 2 else {"titles": [], "passages": []})


# ---------------------------------------------------------------- timetable
@app_api.get("/timetable")
def week():
    start = date.fromisoformat(request.args["start"]) if request.args.get("start") else date.today()
    start -= timedelta(days=start.weekday())
    return jsonify(start=start.isoformat(), classes=classification.week(start), upcoming=classification.upcoming())


@app_api.post("/timetable")
def add_slot():
    return jsonify(timetable.save(body())), 201


@app_api.put("/timetable/<int:entry_id>")
def edit_slot(entry_id):
    return jsonify(timetable.save(body(), entry_id))


@app_api.delete("/timetable/<int:entry_id>")
def delete_slot(entry_id):
    timetable.delete(entry_id)
    return jsonify(ok=True)


@app_api.post("/timetable/<int:entry_id>/change")
def change_slot(entry_id):
    timetable.change_once(entry_id, body())
    return jsonify(ok=True)


@app_api.delete("/timetable/changes/<int:exception_id>")
def restore_slot(exception_id):
    timetable.restore(exception_id)
    return jsonify(ok=True)


@app_api.post("/timetable/import")
def import_timetable():
    return jsonify(timetable.read_file(upload(), store.get("storage.max_document_mb"))), 201


@app_api.post("/timetable/import/<int:import_id>")
def confirm_import(import_id):
    data = body()
    return jsonify(added=timetable.confirm(import_id, data.get("entries"), bool(data.get("replace"))))


# ---------------------------------------------------------------- assistant
@app_api.get("/conversations")
def list_conversations():
    return jsonify(conversations=assistant.conversations(), suggestions=assistant.suggestions(number("subject_id")))


@app_api.post("/conversations")
def create_conversation():
    return jsonify(id=assistant.create(body().get("subject_id"))), 201


@app_api.get("/conversations/<int:conv_id>")
def get_conversation(conv_id):
    return jsonify(assistant.get(conv_id))


@app_api.patch("/conversations/<int:conv_id>")
def update_conversation(conv_id):
    return jsonify(assistant.update(conv_id, body()))


@app_api.delete("/conversations/<int:conv_id>")
def delete_conversation(conv_id):
    assistant.delete(conv_id)
    return jsonify(ok=True)


@app_api.delete("/conversations/<int:conv_id>/messages")
def clear_conversation(conv_id):
    assistant.clear(conv_id)
    return jsonify(ok=True)


@app_api.post("/conversations/<int:conv_id>/ask")
def ask(conv_id):
    """Answer streamed as one JSON object per line."""
    data = body()
    stream = assistant.ask(conv_id, data.get("question"), data.get("subject_id"), data.get("attachments"), data.get("task"),
                           bool(data.get("strict")), bool(data.get("regenerate")))
    first = next(stream)    # invalid requests fail here, with a proper status code

    def lines():
        yield json.dumps(first) + "\n"
        for event in stream:
            yield json.dumps(event, ensure_ascii=False) + "\n"

    return Response(stream_with_context(lines()), mimetype="application/x-ndjson", headers={"Cache-Control": "no-store"})
