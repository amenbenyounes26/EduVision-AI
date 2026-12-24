from backend import database


def test_academic_schema_and_legacy_compatibility(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "eduvision-test.db")
    database.init_db()
    with database.db() as con:
        tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert {"sessions", "media", "lessons", "academic_periods", "subjects", "timetable_entries", "alerts", "audit_events"} <= tables
        session_cols = {r[1] for r in con.execute("PRAGMA table_info(sessions)")}
        assert {"period_id", "subject_id", "updated_at"} <= session_cols


def test_period_subject_timetable_and_alerts(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "eduvision-test.db")
    database.init_db()
    period_id = "period-test"
    with database.db() as con:
        con.execute("INSERT INTO academic_periods(id,name,is_active,created_at) VALUES (?,?,?,?)",
                    (period_id, "Semestre test", 1, database.now_iso()))
        subject_id = con.execute("INSERT INTO subjects(period_id,name,created_at) VALUES (?,?,?)",
                                 (period_id, "Mathématiques", database.now_iso())).lastrowid
        con.execute("INSERT INTO timetable_entries(period_id,subject_id,weekday,start_time,end_time,created_at) VALUES (?,?,?,?,?,?)",
                    (period_id, subject_id, 0, "08:00", "10:00", database.now_iso()))
    with database.db() as con:
        assert con.execute("SELECT COUNT(*) FROM timetable_entries").fetchone()[0] == 1
        assert con.execute("SELECT name FROM subjects WHERE id=?", (subject_id,)).fetchone()[0] == "Mathématiques"
