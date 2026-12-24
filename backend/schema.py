"""Smart classroom tables. Additive only: existing databases are upgraded in place, never rewritten."""
import json
from pathlib import Path

TABLES = '''
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS folders (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL,
  parent_id INTEGER REFERENCES folders(id) ON DELETE CASCADE, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, kind TEXT NOT NULL,
  subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
  folder_id INTEGER REFERENCES folders(id) ON DELETE SET NULL,
  path TEXT NOT NULL, mime TEXT, size INTEGER DEFAULT 0, text TEXT DEFAULT '',
  session_id TEXT, capture_id INTEGER, recording_id INTEGER, reviewed INTEGER DEFAULT 0,
  status TEXT DEFAULT 'ready', error TEXT, class_method TEXT, class_confidence REAL, class_reason TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS captures (
  id INTEGER PRIMARY KEY AUTOINCREMENT, media_id INTEGER UNIQUE, session_id TEXT, title TEXT,
  subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL, status TEXT DEFAULT 'queued',
  source TEXT, original_path TEXT NOT NULL, corrected_path TEXT, board_found INTEGER DEFAULT 0, corners TEXT,
  text TEXT DEFAULT '', ocr_engine TEXT, error TEXT, document_id INTEGER,
  class_method TEXT, class_confidence REAL, class_reason TEXT, class_locked INTEGER DEFAULT 0,
  captured_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS recordings (
  id INTEGER PRIMARY KEY AUTOINCREMENT, media_id INTEGER UNIQUE, session_id TEXT, kind TEXT NOT NULL, title TEXT NOT NULL,
  subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL, path TEXT NOT NULL, web_path TEXT, mime TEXT,
  size INTEGER DEFAULT 0, duration REAL, language TEXT, segments TEXT, moments TEXT, summary TEXT,
  status TEXT DEFAULT 'queued', error TEXT, source TEXT,
  class_method TEXT, class_confidence REAL, class_reason TEXT, class_locked INTEGER DEFAULT 0,
  recorded_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL,
  subject_id INTEGER REFERENCES subjects(id) ON DELETE SET NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT, conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL, content TEXT NOT NULL, sources TEXT, grounding TEXT, attachments TEXT, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chunks (
  id INTEGER PRIMARY KEY AUTOINCREMENT, source_type TEXT NOT NULL, source_id INTEGER NOT NULL,
  subject_id INTEGER, title TEXT, location TEXT, text TEXT NOT NULL, embedding BLOB);
CREATE INDEX IF NOT EXISTS idx_chunks_source ON chunks(source_type, source_id);
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(text, title, content='', contentless_delete=1, tokenize="unicode61 remove_diacritics 2");
CREATE TABLE IF NOT EXISTS timetable_exceptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, entry_id INTEGER NOT NULL REFERENCES timetable_entries(id) ON DELETE CASCADE,
  date TEXT NOT NULL, kind TEXT NOT NULL, new_date TEXT, start_time TEXT, end_time TEXT, room TEXT,
  created_at TEXT NOT NULL, UNIQUE(entry_id, date));
CREATE TABLE IF NOT EXISTS classrooms (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, scene TEXT NOT NULL, thumbnail TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS models3d (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, category TEXT NOT NULL, path TEXT NOT NULL,
  size INTEGER DEFAULT 0, scale REAL DEFAULT 1, rotation_y REAL DEFAULT 0, is_default INTEGER DEFAULT 0, created_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, target_id INTEGER, status TEXT DEFAULT 'queued',
  message TEXT, error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
'''
COLUMNS = {
    "subjects": {"description": "TEXT", "group_name": "TEXT", "updated_at": "TEXT"},
    "timetable_entries": {"teacher": "TEXT", "group_name": "TEXT"},
}


def upgrade(c):
    for statement in TABLES.split(";\n"):
        if statement.strip():
            c.execute(statement)
    for table, cols in COLUMNS.items():
        existing = {r[1] for r in c.execute(f"PRAGMA table_info({table})")}
        for name, declaration in cols.items():
            if name not in existing:
                c.execute(f"ALTER TABLE {table} ADD COLUMN {name} {declaration}")
    _import_legacy(c)


def _import_legacy(c):
    """Shows media, lessons and PDFs created by earlier versions in the new library (runs once per item)."""
    from config.settings import DATA_DIR
    lessons = {r["session_id"]: r for r in c.execute("SELECT * FROM lessons")}
    for m in c.execute("""SELECT m.*, s.subject_id AS s_subject, s.title AS s_title FROM media m LEFT JOIN sessions s ON s.id=m.session_id
                          WHERE m.id NOT IN (SELECT media_id FROM captures WHERE media_id IS NOT NULL)
                          AND m.id NOT IN (SELECT media_id FROM recordings WHERE media_id IS NOT NULL)""").fetchall():
        if m["processing_status"] == "deleted" or not (DATA_DIR / str(m["path"])).is_file():
            continue
        lesson = lessons.get(m["session_id"])
        subject = m["subject_id"] or m["s_subject"]
        title = m["s_title"] or Path(m["original_name"] or m["path"]).stem
        if m["kind"] == "image":
            text = (lesson["board_text"] or "") if lesson else ""
            c.execute("""INSERT INTO captures(media_id,session_id,title,subject_id,status,source,original_path,text,class_method,captured_at,updated_at)
                         VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                      (m["id"], m["session_id"], title, subject, "review" if text else "received", "imported", m["path"], text,
                       "manual" if subject else None, m["received_at"], m["received_at"]))
        elif m["kind"] in ("audio", "video"):
            size = (DATA_DIR / m["path"]).stat().st_size
            c.execute("""INSERT INTO recordings(media_id,session_id,kind,title,subject_id,path,size,status,source,class_method,recorded_at,updated_at)
                         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)""",
                      (m["id"], m["session_id"], m["kind"], title, subject, m["path"], size, "received", "imported",
                       "manual" if subject else None, m["received_at"], m["received_at"]))
    known = {r[0] for r in c.execute("SELECT path FROM documents")}
    for sid, lesson in lessons.items():
        path = lesson["pdf_path"]
        if path and path not in known and (DATA_DIR / path).is_file():
            heading = next((l.lstrip("# ").strip() for l in (lesson["lesson_text"] or "").splitlines() if l.startswith("# ")), "")
            text = "\n\n".join(filter(None, (lesson["lesson_text"], lesson["board_text"], lesson["transcript"])))
            when = lesson["generated_at"] or c.execute("SELECT created_at FROM sessions WHERE id=?", (sid,)).fetchone()[0]
            c.execute("""INSERT INTO documents(title,kind,subject_id,path,mime,size,text,session_id,status,created_at,updated_at)
                         VALUES (?,?,?,?,?,?,?,?,?,?,?)""",
                      (heading or f"Lesson {sid[:12]}", "lesson_pdf", lesson["subject_id"], path, "application/pdf",
                       (DATA_DIR / path).stat().st_size, text, sid, "ready", when, when))


def row_json(row, *fields):
    """sqlite row to dict, decoding the JSON columns named in `fields`."""
    if row is None:
        return None
    data = dict(row)
    for field in fields:
        if field in data:
            data[field] = json.loads(data[field]) if data[field] else None
    return data
