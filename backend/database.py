"""SQLite persistence layer for EduVision AI, with backward-compatible migrations."""
import sqlite3
import uuid
from datetime import datetime, timezone
from pathlib import Path
from backend import online
from config.settings import DB_PATH, DATA_DIR as ROOT, IMAGE_DIR, AUDIO_DIR, VIDEO_DIR, PDF_DIR


def now_iso():
    return datetime.now(timezone.utc).isoformat()


def db():
    con = online.connect(DB_PATH)
    con.row_factory = sqlite3.Row
    con.execute('PRAGMA foreign_keys = ON')
    return con


def _columns(con, table):
    return {row[1] for row in con.execute(f'PRAGMA table_info({table})')}


def init_db():
    with db() as c:
        c.execute("CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, created_at TEXT, status TEXT DEFAULT 'capturing')")
        c.execute("CREATE TABLE IF NOT EXISTS media (id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, kind TEXT, path TEXT, received_at TEXT)")
        c.execute("CREATE TABLE IF NOT EXISTS lessons (session_id TEXT PRIMARY KEY, board_text TEXT, transcript TEXT, lesson_text TEXT, pdf_path TEXT)")
        # Additive migrations keep existing user databases intact.
        additions = {
            'sessions': {'period_id': 'TEXT', 'subject_id': 'INTEGER', 'title': 'TEXT', 'updated_at': 'TEXT'},
            'media': {'sha256': 'TEXT', 'subject_id': 'INTEGER', 'timetable_entry_id': 'INTEGER', 'original_name': 'TEXT', 'processing_status': "TEXT DEFAULT 'pending'"},
            'lessons': {'subject_id': 'INTEGER', 'period_id': 'TEXT', 'generated_at': 'TEXT'},
        }
        for table, cols in additions.items():
            existing = _columns(c, table)
            for name, declaration in cols.items():
                if name not in existing:
                    c.execute(f'ALTER TABLE {table} ADD COLUMN {name} {declaration}')
        c.execute('''CREATE TABLE IF NOT EXISTS academic_periods (
            id TEXT PRIMARY KEY, name TEXT NOT NULL, starts_on TEXT, ends_on TEXT,
            is_active INTEGER DEFAULT 0, created_at TEXT NOT NULL)''')
        c.execute('''CREATE TABLE IF NOT EXISTS subjects (
            id INTEGER PRIMARY KEY AUTOINCREMENT, period_id TEXT, name TEXT NOT NULL,
            color TEXT DEFAULT '#35C96F', teacher TEXT, room TEXT, created_at TEXT NOT NULL,
            UNIQUE(period_id, name))''')
        c.execute('''CREATE TABLE IF NOT EXISTS timetable_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT, period_id TEXT, subject_id INTEGER NOT NULL,
            weekday INTEGER NOT NULL, start_time TEXT NOT NULL, end_time TEXT NOT NULL,
            room TEXT, notes TEXT, created_at TEXT NOT NULL,
            FOREIGN KEY(subject_id) REFERENCES subjects(id) ON DELETE CASCADE)''')
        c.execute('''CREATE TABLE IF NOT EXISTS timetable_imports (
            id INTEGER PRIMARY KEY AUTOINCREMENT, period_id TEXT, image_path TEXT NOT NULL,
            extracted_json TEXT, status TEXT DEFAULT 'review', created_at TEXT NOT NULL)''')
        c.execute('''CREATE TABLE IF NOT EXISTS alerts (
            id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, title TEXT NOT NULL,
            message TEXT NOT NULL, related_id TEXT, is_read INTEGER DEFAULT 0,
            created_at TEXT NOT NULL)''')
        c.execute('''CREATE TABLE IF NOT EXISTS audit_events (
            id INTEGER PRIMARY KEY AUTOINCREMENT, period_id TEXT, session_id TEXT,
            event_type TEXT NOT NULL, details TEXT, created_at TEXT NOT NULL)''')
        c.execute('CREATE INDEX IF NOT EXISTS idx_media_session ON media(session_id)')
        c.execute('CREATE INDEX IF NOT EXISTS idx_media_hash ON media(sha256)')
        c.execute('CREATE INDEX IF NOT EXISTS idx_entries_day_time ON timetable_entries(weekday,start_time)')
        c.execute('CREATE INDEX IF NOT EXISTS idx_alerts_unread ON alerts(is_read,created_at)')
        # Repair paths copied from another Windows project location, using this project's storage folders.
        for row in c.execute("SELECT id,path,kind,session_id FROM media").fetchall():
            raw = str(row["path"] or "")
            candidate = Path(raw)
            if not candidate.is_file():
                normalized = raw.replace("\\", "/")
                candidate = ROOT / normalized
                if not candidate.is_file():
                    base = Path(normalized).name
                    folder = {"image": IMAGE_DIR, "audio": AUDIO_DIR, "video": VIDEO_DIR}.get(row["kind"])
                    candidate = folder / str(row["session_id"]) / base if folder else candidate
            if candidate.is_file():
                try:
                    stored = candidate.resolve().relative_to(ROOT.resolve()).as_posix()
                except ValueError:
                    stored = str(candidate)
                if stored != raw:
                    c.execute("UPDATE media SET path=? WHERE id=?", (stored, row["id"]))
        for row in c.execute("SELECT session_id,pdf_path FROM lessons").fetchall():
            raw = str(row["pdf_path"] or "")
            if raw:
                candidate = Path(raw)
                if not candidate.is_file():
                    candidate = PDF_DIR / Path(raw.replace("\\", "/")).name
                if candidate.is_file():
                    try:
                        stored = candidate.resolve().relative_to(ROOT.resolve()).as_posix()
                    except ValueError:
                        stored = str(candidate)
                    if stored != raw:
                        c.execute("UPDATE lessons SET pdf_path=? WHERE session_id=?", (stored, row["session_id"]))
        c.execute("UPDATE sessions SET updated_at=created_at WHERE updated_at IS NULL")
        from backend.schema import upgrade
        upgrade(c)


def new_session():
    sid = str(uuid.uuid4())
    with db() as c:
        c.execute('INSERT INTO sessions(id, created_at, updated_at) VALUES (?,?,?)', (sid, now_iso(), now_iso()))
    return sid


def add_media(sid, kind, path, sha256=None, original_name=None):
    media_path = Path(path)
    try:
        stored_path = media_path.resolve().relative_to(ROOT.resolve()).as_posix()
    except ValueError:
        stored_path = str(media_path)
    with db() as c:
        # OR IGNORE : deux médias d'une même nouvelle séance peuvent arriver en même temps.
        c.execute('INSERT OR IGNORE INTO sessions(id, created_at, updated_at) VALUES (?,?,?)', (sid, now_iso(), now_iso()))
        cur = c.execute('''INSERT INTO media(session_id,kind,path,received_at,sha256,original_name)
                           VALUES (?,?,?,?,?,?)''', (sid, kind, stored_path, now_iso(), sha256, original_name or Path(path).name))
        c.execute('UPDATE sessions SET updated_at=? WHERE id=?', (now_iso(), sid))
        return cur.lastrowid


def sessions():
    with db() as c:
        rows = c.execute('''SELECT s.id,s.created_at,s.status,s.title,s.subject_id,s.period_id,
                            COUNT(m.id) media_count FROM sessions s LEFT JOIN media m
                            ON s.id=m.session_id GROUP BY s.id ORDER BY s.created_at DESC''').fetchall()
        return [dict(x) for x in rows]


def session_data(sid):
    with db() as c:
        s = c.execute('SELECT * FROM sessions WHERE id=?', (sid,)).fetchone()
        if not s: return None
        m = c.execute('SELECT * FROM media WHERE session_id=? ORDER BY received_at', (sid,)).fetchall()
        l = c.execute('SELECT * FROM lessons WHERE session_id=?', (sid,)).fetchone()
        return {'session':dict(s),'media':[dict(x) for x in m],'lesson':dict(l) if l else None}


def save_lesson(sid, board, transcript, lesson, pdf):
    pdf_path = Path(pdf)
    try:
        stored_pdf = pdf_path.resolve().relative_to(ROOT.resolve()).as_posix()
    except ValueError:
        stored_pdf = str(pdf_path)
    with db() as c:
        s = c.execute('SELECT period_id,subject_id FROM sessions WHERE id=?', (sid,)).fetchone()
        c.execute('''INSERT OR REPLACE INTO lessons(session_id,board_text,transcript,lesson_text,pdf_path,subject_id,period_id,generated_at)
                     VALUES (?,?,?,?,?,?,?,?)''', (sid,board,transcript,lesson,stored_pdf,s['subject_id'] if s else None,s['period_id'] if s else None,now_iso()))
        c.execute("UPDATE sessions SET status='processed',updated_at=? WHERE id=?", (now_iso(), sid))
        c.execute('INSERT INTO audit_events(period_id,session_id,event_type,details,created_at) VALUES (?,?,?,?,?)',
                  (s['period_id'] if s else None,sid,'pdf_generated',str(pdf),now_iso()))
        c.execute("INSERT INTO alerts(kind,title,message,related_id,created_at) VALUES ('success','PDF prêt','Le support PDF de votre séance est disponible.',?,?)", (sid,now_iso()))


def create_alert(kind, title, message, related_id=None):
    with db() as c:
        c.execute('INSERT INTO alerts(kind,title,message,related_id,created_at) VALUES (?,?,?,?,?)',
                  (kind,title,message,related_id,now_iso()))


init_db()
