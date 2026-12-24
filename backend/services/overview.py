"""Dashboard data, global search, notifications."""
from datetime import datetime

from backend.database import db
from backend.services import classification, courses, rag


def dashboard():
    now = datetime.now()
    with db() as c:
        rows = lambda sql: [dict(r) for r in c.execute(sql)]
        recent = {
            "documents": rows("""SELECT id,title,kind,subject_id,capture_id,created_at FROM documents WHERE kind IN ('whiteboard_pdf','lesson_pdf')
                                 ORDER BY created_at DESC LIMIT 6"""),
            "captures": rows("SELECT id,title,status,subject_id,captured_at FROM captures ORDER BY captured_at DESC LIMIT 6"),
            "recordings": rows("SELECT id,title,kind,status,duration,subject_id,recorded_at FROM recordings ORDER BY recorded_at DESC LIMIT 6"),
            "summaries": rows("SELECT id,title,subject_id,recorded_at,substr(summary,1,400) summary FROM recordings WHERE summary<>'' ORDER BY updated_at DESC LIMIT 4"),
            "to_review": c.execute("SELECT COUNT(*) FROM captures WHERE status='review'").fetchone()[0],
            "slots": c.execute("SELECT COUNT(*) FROM timetable_entries").fetchone()[0],
        }
    return {"today": classification.classes_on(now.date()), "upcoming": classification.upcoming(6, now=now), "courses": courses.listing(),
            "now": now.isoformat(timespec="seconds"), **recent}


def search(query):
    like, result = courses.like(query), []
    with db() as c:
        for kind, sql in (
            ("course", "SELECT id,name title,NULL subject_id FROM subjects WHERE name LIKE ? ESCAPE '\\' LIMIT 6"),
            ("document", "SELECT id,title,subject_id FROM documents WHERE title LIKE ? ESCAPE '\\' ORDER BY created_at DESC LIMIT 6"),
            ("capture", "SELECT id,title,subject_id FROM captures WHERE title LIKE ? ESCAPE '\\' ORDER BY captured_at DESC LIMIT 5"),
            ("recording", "SELECT id,title,subject_id FROM recordings WHERE title LIKE ? ESCAPE '\\' ORDER BY recorded_at DESC LIMIT 5"),
            ("classroom", "SELECT id,name title,NULL subject_id FROM classrooms WHERE name LIKE ? ESCAPE '\\' LIMIT 4"),
        ):
            result += [{"type": kind, **dict(r)} for r in c.execute(sql, (like,))]
    seen = {(r["type"], r["id"]) for r in result}
    for p in rag.search(query, None, 8):
        if (p["source_type"], p["source_id"]) not in seen:
            seen.add((p["source_type"], p["source_id"]))
            result.append({"type": p["source_type"], "id": p["source_id"], "title": p["title"], "subject_id": p["subject_id"],
                           "location": p["location"], "excerpt": p["text"][:180]})
    return result


def alerts():
    with db() as c:
        rows = [dict(r) for r in c.execute("SELECT * FROM alerts ORDER BY created_at DESC, id DESC LIMIT 60")]
        unread = c.execute("SELECT COUNT(*) FROM alerts WHERE is_read=0").fetchone()[0]
    return {"alerts": rows, "unread": unread}
