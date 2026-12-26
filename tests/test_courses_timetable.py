from datetime import date, datetime

import pytest

from artificial_intelligence import ai_client
from backend.services import classification, store, timetable

MONDAY = date(2026, 12, 14)


def course(api, name, **kw):
    return api("POST", "courses", 201, json={"name": name, **kw})["id"]


def slot(api, cid, start, end, weekday=0, **kw):
    return api("POST", "timetable", 201, json={"subject_id": cid, "weekday": weekday, "start_time": start, "end_time": end, **kw})


def at(hour, minute=0, day=14):
    return datetime(2026, 12, day, hour, minute)


def test_course_lifecycle(api):
    cid = course(api, "Analyse numérique", teacher="Mme Ben Ali")
    assert api("GET", f"courses/{cid}")["course"]["teacher"] == "Mme Ben Ali"
    api("POST", "courses", 400, json={"name": "ANALYSE NUMÉRIQUE"})       # duplicates ignore case and accents case
    api("POST", "courses", 400, json={"name": "  "})
    api("PATCH", f"courses/{cid}", 400, json={"color": "red"})
    assert api("PATCH", f"courses/{cid}", json={"name": "Analyse", "color": "#112233"})["name"] == "Analyse"
    slot(api, cid, "08:00", "10:00")
    api("DELETE", f"courses/{cid}")
    api("GET", f"courses/{cid}", 404)
    assert api("GET", "timetable?start=2026-12-14")["classes"] == []


def test_deleting_a_course_keeps_its_documents(api):
    cid = course(api, "Physique")
    doc = api.upload("documents", b"Les lois de Newton", "newton.txt", subject_id=cid)["id"]
    api.run_jobs()
    api("DELETE", f"courses/{cid}")
    assert api("GET", f"documents/{doc}")["subject_id"] is None


def test_slot_validation_overlap_and_edit(api):
    a, b = course(api, "Maths"), course(api, "Chimie")
    first = slot(api, a, "8h", "10h30")
    assert first["overlaps"] == []
    second = slot(api, b, "10:00", "12:00")
    assert [x["name"] for x in second["overlaps"]] == ["Maths"]
    api("POST", "timetable", 400, json={"subject_id": a, "weekday": 0, "start_time": "10:00", "end_time": "09:00"})
    api("POST", "timetable", 400, json={"subject_id": a, "weekday": 9, "start_time": "08:00", "end_time": "09:00"})
    api("PUT", f"timetable/{second['id']}", json={"subject_id": b, "weekday": 1, "start_time": "10:00", "end_time": "12:00"})
    days = [(x["subject_name"], x["date"]) for x in api("GET", "timetable?start=2026-12-16")["classes"]]
    assert days == [("Maths", "2026-12-14"), ("Chimie", "2026-12-15")]


def test_cancelled_and_moved_classes(api):
    cid = course(api, "Maths")
    sid = slot(api, cid, "08:00", "10:00")["id"]
    api("POST", f"timetable/{sid}/change", 400, json={"date": "2026-12-15", "kind": "cancelled"})   # not a Monday
    api("POST", f"timetable/{sid}/change", json={"date": "2026-12-14", "kind": "moved", "new_date": "2026-12-16", "start_time": "14:00", "end_time": "16:00"})
    assert classification.classify(at(9))["subject_id"] is None
    assert classification.classify(at(15, day=16))["subject_id"] == cid
    assert classification.classify(at(9, day=21))["subject_id"] == cid                               # other weeks unchanged
    moved = [x for x in api("GET", "timetable?start=2026-12-14")["classes"]]
    assert [(x["date"], x["change"]) for x in moved] == [("2026-12-16", "moved")]
    api("DELETE", f"timetable/changes/{moved[0]['exception_id']}")
    assert classification.classify(at(9))["subject_id"] == cid


def test_classification_rules(api):
    maths, chem = course(api, "Analyse numérique"), course(api, "Chimie organique", teacher="Trabelsi")
    slot(api, maths, "08:00", "10:00")
    r = classification.classify(at(9))
    assert (r["subject_id"], r["method"]) == (maths, "timetable") and r["confidence"] > 0.9
    assert classification.classify(at(10, 8))["subject_id"] == maths                   # photo just after the class
    assert classification.classify(at(18))["subject_id"] is None
    r = classification.classify(at(18), "Cours de chimie organique : les alcanes")      # outside class: the content decides
    assert (r["subject_id"], r["method"]) == (chem, "content")
    r = classification.classify(at(9), "Chimie organique, réactions des alcènes")       # content contradicts the timetable
    assert r["subject_id"] == chem and r["confidence"] < 0.7
    slot(api, chem, "09:00", "11:00")                                                   # overlap
    r = classification.classify(at(9, 30), "chimie organique : nomenclature des alcanes")
    assert (r["subject_id"], r["method"]) == (chem, "timetable+content")
    r = classification.classify(at(9, 30))
    assert r["confidence"] < 0.6 and "confirmer" in r["reason"]


def test_back_to_back_classes_use_the_one_in_progress(api):
    a, b = course(api, "Maths"), course(api, "Physique")
    slot(api, a, "08:00", "10:00"), slot(api, b, "10:00", "12:00")
    assert classification.classify(at(9, 55))["subject_id"] == a
    assert classification.classify(at(10, 0))["subject_id"] == b


def test_import_csv_and_confirm(api):
    data = "Matière;Jour;Début;Fin;Salle;Prof;Groupe\nMaths;Lundi;8h30;10h;B12;M. Sassi;G1\nPhysique;mardi;10:15;12:00;;;\nBizarre;??;8:00;9:00;;;\n".encode("cp1252")
    r = api.upload("timetable/import", data, "edt.csv")
    assert [(x["subject"], x["weekday"], x["start_time"], x["group"]) for x in r["entries"][:2]] == [("Maths", 0, "08:30", "G1"), ("Physique", 1, "10:15", "")]
    assert r["entries"][2]["problems"] == ["day"]
    api("POST", f"timetable/import/{r['import_id']}", 400, json={"entries": r["entries"]})           # the doubtful row must be corrected
    assert api("GET", "courses")["courses"] == []                                                     # and nothing was half written
    r["entries"][2]["weekday"] = 4
    assert api("POST", f"timetable/import/{r['import_id']}", json={"entries": r["entries"]})["added"] == 3
    assert api("POST", f"timetable/import/{r['import_id']}", json={"entries": r["entries"]})["added"] == 0
    assert len(api("GET", "timetable?start=2026-12-14")["classes"]) == 3


def test_import_ics(api):
    data = b"BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nDTSTART;TZID=Africa/Tunis:20261214T083000\r\nDTEND;TZID=Africa/Tunis:20261214T100000\r\nSUMMARY:Rese\r\n aux\r\nLOCATION:C3\r\nEND:VEVENT\r\n" \
           b"BEGIN:VEVENT\r\nDTSTART:20261221T083000\r\nDTEND:20261221T100000\r\nSUMMARY:Reseaux\r\nLOCATION:C3\r\nEND:VEVENT\r\nEND:VCALENDAR"
    entries = api.upload("timetable/import", data, "edt.ics")["entries"]
    assert [(x["subject"], x["weekday"], x["start_time"], x["room"]) for x in entries] == [("Reseaux", 0, "08:30", "C3")]


def test_import_photo_uses_the_vision_model(api, monkeypatch):
    monkeypatch.setattr(ai_client, "ask_vision", lambda prompt, path: '```json\n{"entries":[{"subject":"IA","weekday":2,"start_time":"14:00","end_time":"16:00"}],"uncertain":["jeudi 8h"]}\n```')
    r = api.upload("timetable/import", b"fake image", "edt.png")
    assert r["entries"][0]["weekday"] == 2 and r["uncertain"] == ["jeudi 8h"]


def test_import_errors_are_reported(api):
    assert "Colonnes absentes" in api.upload("timetable/import", b"a,b\n1,2", "x.csv", 400)["error"]
    assert "non pris en charge" in api.upload("timetable/import", b"x", "x.exe", 400)["error"]
    assert "AI disabled" in api.upload("timetable/import", _png(), "x.png", 503)["error"]


def _png():
    import io
    from PIL import Image
    b = io.BytesIO()
    Image.new("RGB", (50, 50)).save(b, "PNG")
    return b.getvalue()


def test_reminder_is_sent_once(api):
    slot(api, course(api, "Maths"), "08:00", "10:00", room="B12")
    assert timetable.remind(at(7, 50)) == 1
    assert timetable.remind(at(7, 51)) == 0
    assert timetable.remind(at(6, 0)) == 0
    assert "B12" in api("GET", "alerts")["alerts"][0]["message"]
    store.update({"notifications.upcoming": False})
    assert timetable.remind(at(7, 50, 21)) == 0


@pytest.mark.parametrize("change", [{"iot.port": 0}, {"appearance.accent": "blue"}, {"unknown": 1}, {"appearance.theme": "pink"}, {"iot.topic": "a/#"}])
def test_invalid_settings_are_refused(api, change):
    api("PATCH", "settings", 400, json=change)


def test_a_room_read_as_a_group_is_put_back():
    from backend.services.timetable import normalise
    row = {"subject": "Algorithms", "weekday": 1, "start_time": "10:15", "end_time": "11:45"}
    lab, group = normalise([{**row, "group": "Lab 2"}, {**row, "weekday": 2, "group": "G1"}])
    assert (lab["room"], lab["group"]) == ("Lab 2", "") and (group["room"], group["group"]) == ("", "G1")
