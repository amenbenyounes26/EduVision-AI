"""Courses (table `subjects`) and their materials."""
import re

from backend.database import db, now_iso
from backend.services import events, rag

COLORS = ["#6d7cff", "#2fb5a0", "#e8794a", "#c265d9", "#3d9be9", "#d9a02f", "#e35d7c", "#5fae4e"]
FIELDS = {"name": 120, "color": 7, "teacher": 120, "room": 80, "group_name": 80, "description": 2000}


def _clean(data):
    fields = {k: (str(data[k]).strip()[:n] if data[k] is not None else None) for k, n in FIELDS.items() if k in data}
    if "name" in fields and not fields["name"]:
        raise ValueError("The course needs a name")
    if fields.get("color") and not re.fullmatch(r"#[0-9a-fA-F]{6}", fields["color"]):
        raise ValueError("Invalid colour")
    return fields


def active_period(c):
    row = c.execute("SELECT id FROM academic_periods WHERE is_active=1 ORDER BY created_at DESC LIMIT 1").fetchone()
    return row["id"] if row else None


def listing():
    with db() as c:
        return [dict(r) for r in c.execute("""SELECT s.*,
            (SELECT COUNT(*) FROM documents d WHERE d.subject_id=s.id) documents,
            (SELECT COUNT(*) FROM documents d WHERE d.subject_id=s.id AND d.reviewed=1) reviewed,
            (SELECT COUNT(*) FROM captures k WHERE k.subject_id=s.id) captures,
            (SELECT COUNT(*) FROM recordings r WHERE r.subject_id=s.id) recordings,
            (SELECT COUNT(*) FROM timetable_entries t WHERE t.subject_id=s.id) slots
            FROM subjects s ORDER BY s.name COLLATE NOCASE""")]


def get(cid):
    course = next((x for x in listing() if x["id"] == cid), None)
    if not course:
        raise LookupError("Course not found")
    return course


def find(c, name, period, ignore=None):
    """Same name whatever the case, accents included (SQLite's NOCASE only knows ASCII)."""
    wanted = name.strip().casefold()
    return next((r["id"] for r in c.execute("SELECT id,name FROM subjects WHERE period_id IS ?", (period,))
                 if r["name"].strip().casefold() == wanted and r["id"] != ignore), None)


def insert(c, fields):
    """Adds a course inside the caller's transaction."""
    count = c.execute("SELECT COUNT(*) FROM subjects").fetchone()[0]
    fields = {**fields, "color": fields.get("color") or COLORS[count % len(COLORS)], "created_at": now_iso(), "updated_at": now_iso()}
    return c.execute(f"INSERT INTO subjects({','.join(fields)}) VALUES ({','.join('?' * len(fields))})", tuple(fields.values())).lastrowid


def create(data):
    fields = _clean({"name": "", **data})
    with db() as c:
        fields["period_id"] = active_period(c)
        if find(c, fields["name"], fields["period_id"]):
            raise ValueError("A course with this name already exists")
        cid = insert(c, fields)
    events.publish("courses", id=cid)
    return get(cid)


def update(cid, data):
    course, fields = get(cid), _clean(data)
    if fields:
        with db() as c:
            if "name" in fields and find(c, fields["name"], course["period_id"], cid):
                raise ValueError("A course with this name already exists")
            c.execute(f"UPDATE subjects SET {','.join(k + '=?' for k in fields)},updated_at=? WHERE id=?", (*fields.values(), now_iso(), cid))
        events.publish("courses", id=cid)
    return get(cid)


def delete(cid):
    """Removes the course and its timetable slots. Its materials are kept, unassigned."""
    get(cid)
    with db() as c:
        for table in ("documents", "captures", "recordings", "conversations", "sessions", "media", "lessons", "chunks"):
            c.execute(f"UPDATE {table} SET subject_id=NULL WHERE subject_id=?", (cid,))
        c.execute("DELETE FROM timetable_entries WHERE subject_id=?", (cid,))
        c.execute("DELETE FROM subjects WHERE id=?", (cid,))
    events.publish("courses", id=cid)


def materials(cid):
    get(cid)
    with db() as c:
        rows = lambda sql: [dict(r) for r in c.execute(sql, (cid,))]
        return {
            "documents": rows("""SELECT id,title,kind,mime,size,status,error,reviewed,created_at,updated_at,class_method,class_confidence,class_reason,
                                 folder_id,subject_id,capture_id,recording_id FROM documents WHERE subject_id=? ORDER BY created_at DESC"""),
            "captures": rows("""SELECT id,title,status,error,captured_at,document_id,class_method,class_confidence,class_reason,source,board_found,subject_id
                                FROM captures WHERE subject_id=? ORDER BY captured_at DESC"""),
            "recordings": rows("""SELECT id,title,kind,status,error,duration,recorded_at,size,class_method,class_confidence,class_reason,subject_id
                                  FROM recordings WHERE subject_id=? ORDER BY recorded_at DESC"""),
            "slots": rows("SELECT * FROM timetable_entries WHERE subject_id=? ORDER BY weekday,start_time"),
        }


def like(query):
    return "%" + re.sub(r"([\\%_])", r"\\\1", query) + "%"


def search(cid, query):
    """Titles first, then passages found inside the materials."""
    get(cid)
    with db() as c:
        titles = [dict(r) for r in c.execute(r"""SELECT 'document' type,id,title,kind FROM documents WHERE subject_id=? AND title LIKE ? ESCAPE '\'
            UNION ALL SELECT 'capture',id,title,'capture' FROM captures WHERE subject_id=? AND title LIKE ? ESCAPE '\'
            UNION ALL SELECT 'recording',id,title,kind FROM recordings WHERE subject_id=? AND title LIKE ? ESCAPE '\' LIMIT 30""", (cid, like(query)) * 3)]
    return {"titles": titles, "passages": rag.search(query, cid, 12)}
