"""Timetable: weekly slots, one-off changes (cancelled or moved classes) and import from a photo, PDF, CSV or calendar file."""
import csv
import io
import json
import re
import tempfile
import unicodedata
from datetime import date, datetime
from pathlib import Path

from backend.database import create_alert, db, now_iso
from backend.services import classification, courses, events, files
from config.settings import IMAGE_DIR

ROOM = re.compile(r"(lab|labo|room|salle|amphi|hall|auditorium|b[âa]t)\b", re.I)
UPLOADS = {".png", ".jpg", ".jpeg", ".webp", ".pdf", ".csv", ".ics"}
DAYS = {w: i for i, group in enumerate((
    "lundi monday mon lun mo", "mardi tuesday tue mar tu", "mercredi wednesday wed mer we", "jeudi thursday thu jeu th",
    "vendredi friday fri ven fr", "samedi saturday sat sam sa", "dimanche sunday sun dim su")) for w in group.split()}
HEADERS = {"subject": "subject matiere cours course module title summary", "weekday": "day jour weekday", "start_time": "start debut from heuredebut starttime",
           "end_time": "end fin to heurefin endtime", "room": "room salle location lieu", "teacher": "teacher professor prof professeur enseignant",
           "group": "group groupe section classe td tp"}


def _time(value):
    match = re.fullmatch(r"\s*(\d{1,2})\s*(?:[:hH.]\s*(\d{2})?)?(?::\d{2})?\s*", str(value or ""))
    if not match or int(match[1]) > 23 or int(match[2] or 0) > 59:
        raise ValueError(f"Heure invalide : {value or 'vide'}")
    return f"{int(match[1]):02d}:{int(match[2] or 0):02d}"


def _date(value):
    try:
        return date.fromisoformat(str(value)).isoformat()
    except ValueError:
        raise ValueError("Date invalide") from None


def _slot(data):
    start, end = _time(data.get("start_time")), _time(data.get("end_time"))
    if end <= start:
        raise ValueError("La séance doit finir après son début")
    try:
        weekday = int(data.get("weekday"))
    except (TypeError, ValueError):
        raise ValueError("Choisissez un jour") from None
    if weekday not in range(7):
        raise ValueError("Choisissez un jour")
    text = lambda k: (str(data.get(k) or "").strip()[:200] or None)
    return {"weekday": weekday, "start_time": start, "end_time": end, "room": text("room"), "teacher": text("teacher"),
            "group_name": text("group_name"), "notes": text("notes")}


def overlaps(c, slot, ignore=None):
    return [dict(r) for r in c.execute("""SELECT t.id,s.name,t.start_time,t.end_time FROM timetable_entries t JOIN subjects s ON s.id=t.subject_id
        LEFT JOIN academic_periods p ON p.id=t.period_id WHERE t.weekday=? AND t.start_time<? AND t.end_time>? AND t.id IS NOT ?
        AND (p.id IS NULL OR p.is_active=1)""", (slot["weekday"], slot["end_time"], slot["start_time"], ignore))]


def save(data, entry_id=None):
    """Creates or edits a weekly slot. Overlaps are allowed (they happen in real timetables) but reported."""
    slot = _slot(data)
    with db() as c:
        course = c.execute("SELECT id,period_id FROM subjects WHERE id=?", (data.get("subject_id"),)).fetchone()
        if not course:
            raise ValueError("Choisissez un cours")
        fields = {**slot, "subject_id": course["id"], "period_id": course["period_id"]}
        if entry_id is None:
            fields["created_at"] = now_iso()
            entry_id = c.execute(f"INSERT INTO timetable_entries({','.join(fields)}) VALUES ({','.join('?' * len(fields))})", tuple(fields.values())).lastrowid
        elif not c.execute(f"UPDATE timetable_entries SET {','.join(k + '=?' for k in fields)} WHERE id=?", (*fields.values(), entry_id)).rowcount:
            raise LookupError("Cette séance n’existe plus")
        clash = overlaps(c, slot, entry_id)
    events.publish("timetable")
    return {"id": entry_id, "overlaps": clash}


def delete(entry_id):
    with db() as c:
        if not c.execute("DELETE FROM timetable_entries WHERE id=?", (entry_id,)).rowcount:
            raise LookupError("Cette séance n’existe plus")
    events.publish("timetable")


def change_once(entry_id, data):
    """Cancels or moves the class of one date only."""
    day, kind = _date(data.get("date")), data.get("kind")
    if kind not in ("cancelled", "moved"):
        raise ValueError("Modification inconnue")
    fields = {"new_date": None, "start_time": None, "end_time": None, "room": None}
    if kind == "moved":
        fields = {"new_date": _date(data.get("new_date") or day), "start_time": _time(data.get("start_time")), "end_time": _time(data.get("end_time")),
                  "room": str(data.get("room") or "").strip()[:200] or None}
        if fields["end_time"] <= fields["start_time"]:
            raise ValueError("La séance doit finir après son début")
    with db() as c:
        entry = c.execute("SELECT weekday FROM timetable_entries WHERE id=?", (entry_id,)).fetchone()
        if not entry:
            raise LookupError("Cette séance n’existe plus")
        if date.fromisoformat(day).weekday() != entry["weekday"]:
            raise ValueError("Cette séance n’a pas lieu à cette date")
        c.execute("""INSERT INTO timetable_exceptions(entry_id,date,kind,new_date,start_time,end_time,room,created_at) VALUES (?,?,?,?,?,?,?,?)
                     ON CONFLICT(entry_id,date) DO UPDATE SET kind=excluded.kind,new_date=excluded.new_date,start_time=excluded.start_time,
                     end_time=excluded.end_time,room=excluded.room""", (entry_id, day, kind, *fields.values(), now_iso()))
    events.publish("timetable")


def restore(exception_id):
    with db() as c:
        if not c.execute("DELETE FROM timetable_exceptions WHERE id=?", (exception_id,)).rowcount:
            raise LookupError("Cette modification n’existe plus")
    events.publish("timetable")


# ---------------------------------------------------------------- import
def _plain(text):
    return re.sub(r"[^a-z]", "", unicodedata.normalize("NFKD", str(text or "")).encode("ascii", "ignore").decode().lower())


def _day(value):
    if isinstance(value, int) and 0 <= value <= 6:
        return value
    word = _plain(value)
    if word in DAYS:
        return DAYS[word]
    return int(value) if str(value).strip() in "0123456" and str(value).strip() else None


def parse_csv(text):
    try:
        dialect = csv.Sniffer().sniff(text[:2000], ",;\t")
    except csv.Error:
        dialect = csv.excel
    rows = [r for r in csv.reader(io.StringIO(text), dialect) if any(x.strip() for x in r)]
    if not rows:
        raise ValueError("Le fichier est vide")
    columns = {}
    for i, name in enumerate(rows[0]):
        for field, words in HEADERS.items():
            if _plain(name) in words.split() and field not in columns:
                columns[field] = i
    missing = [x for x in ("subject", "weekday", "start_time", "end_time") if x not in columns]
    if missing:
        raise ValueError("Colonnes absentes : " + ", ".join(missing) + ". Colonnes attendues : matière, jour, début, fin, et si possible salle, professeur, groupe.")
    return [{f: (r[i].strip() if i < len(r) else "") for f, i in columns.items()} for r in rows[1:]]


def parse_ics(text):
    entries, seen = [], set()
    text = re.sub(r"\r?\n[ \t]", "", text)
    for block in re.findall(r"BEGIN:VEVENT(.*?)END:VEVENT", text, re.S):
        values = {}
        for line in block.strip().splitlines():
            key, _, value = line.partition(":")
            values.setdefault(key.split(";")[0], value.strip().replace("\\,", ",").replace("\\;", ";").replace("\\n", " "))
        moments = []
        for key in ("DTSTART", "DTEND"):
            m = re.fullmatch(r"(\d{8})T(\d{6})(Z?)", values.get(key, ""))
            if not m:
                break
            moment = datetime.strptime(m[1] + m[2], "%Y%m%d%H%M%S")
            moments.append(datetime.fromisoformat(moment.isoformat() + "+00:00").astimezone() if m[3] else moment)
        if len(moments) < 2:
            continue   # all-day event
        entry = {"subject": values.get("SUMMARY", ""), "weekday": moments[0].weekday(), "start_time": f"{moments[0]:%H:%M}", "end_time": f"{moments[1]:%H:%M}",
                 "room": values.get("LOCATION", ""), "teacher": "", "group": ""}
        key = tuple(entry.values())
        if key not in seen:
            seen.add(key)
            entries.append(entry)
    return entries


PROMPT = '''Lis cet emploi du temps. Réponds UNIQUEMENT en JSON valide et compact, sans Markdown :
{"entries":[{"subject":"matière","weekday":0,"start_time":"08:00","end_time":"10:00","room":"","teacher":"","group":""}],"uncertain":["cases illisibles"]}
weekday : 0=lundi, 1=mardi, 2=mercredi, 3=jeudi, 4=vendredi, 5=samedi, 6=dimanche. room = salle, amphi ou laboratoire (\"Lab 2\", \"Room B1\", \"Amphi A\"), jamais dans group. group = groupe ou section d'étudiants (\"G1\", \"TD2\"). Une entrée par cours et par jour.
Une case fusionnée sur plusieurs créneaux est une seule entrée. N'invente rien : laisse vide ce qui n'est pas écrit et signale les cases illisibles.'''


def _read_with_ai(path):
    from artificial_intelligence.ai_client import ask_ai, ask_vision, parse_json
    if path.suffix.lower() != ".pdf":
        return parse_json(ask_vision(PROMPT, path))
    import pypdfium2
    pdf = pypdfium2.PdfDocument(str(path))
    try:
        merged = {"entries": [], "uncertain": []}
        for number in range(min(len(pdf), 3)):
            with tempfile.TemporaryDirectory() as temp:   # the page image keeps the table layout that plain text loses
                picture = Path(temp) / "page.png"
                pdf[number].render(scale=2.2).to_pil().save(picture)
                try:
                    part = parse_json(ask_vision(PROMPT, picture))
                except (ValueError, RuntimeError):
                    text = pdf[number].get_textpage().get_text_range()
                    if len(text.strip()) < 40:
                        raise
                    part = parse_json(ask_ai(PROMPT + "\n\nTEXTE DE LA PAGE :\n" + text[:9000]))
            merged["entries"] += part.get("entries", [])
            merged["uncertain"] += part.get("uncertain", [])
        return merged
    finally:
        pdf.close()


def normalise(raw):
    """Cleans extracted rows. Doubtful ones are kept and flagged: the user corrects them in the review."""
    result = []
    for x in raw:
        entry = {"subject": str(x.get("subject") or "").strip()[:120], "weekday": _day(x.get("weekday")), "start_time": "", "end_time": "",
                 "room": str(x.get("room") or "").strip()[:80], "teacher": str(x.get("teacher") or "").strip()[:120], "group": str(x.get("group") or "").strip()[:80]}
        if not entry["room"] and ROOM.match(entry["group"]):
            entry["room"], entry["group"] = entry["group"], ""
        problems = []
        for key in ("start_time", "end_time"):
            try:
                entry[key] = _time(x.get(key))
            except ValueError:
                problems.append("time")
        if entry["weekday"] is None:
            problems.append("day")
        if not entry["subject"]:
            problems.append("subject")
        if entry["start_time"] and entry["end_time"] and entry["end_time"] <= entry["start_time"]:
            problems.append("time")
        if len(problems) < 4 and any(entry[k] for k in ("subject", "start_time", "room", "teacher")):
            result.append({**entry, "problems": sorted(set(problems))})
    return result


def read_file(upload, max_mb):
    """Extracts a proposal; nothing is written to the timetable before `confirm`."""
    path = files.save_upload(upload, IMAGE_DIR / "timetables", UPLOADS, max_mb)
    try:
        ext, uncertain = path.suffix.lower(), []
        if ext in (".csv", ".ics"):
            raw = path.read_bytes()
            try:
                text = raw.decode("utf-8-sig")
            except UnicodeDecodeError:
                text = raw.decode("cp1252", "replace")
            rows = parse_csv(text) if ext == ".csv" else parse_ics(text)
        else:
            found = _read_with_ai(path)
            rows, uncertain = found.get("entries", []), [str(u)[:200] for u in found.get("uncertain", [])]
        entries = normalise(rows)
        if not entries:
            raise ValueError("Aucune séance trouvée dans ce fichier")
    except Exception:
        path.unlink(missing_ok=True)
        raise
    with db() as c:
        import_id = c.execute("INSERT INTO timetable_imports(period_id,image_path,extracted_json,status,created_at) VALUES (?,?,?,?,?)",
                              (courses.active_period(c), files.relative(path), json.dumps({"entries": entries, "uncertain": uncertain}, ensure_ascii=False),
                               "review", now_iso())).lastrowid
    return {"import_id": import_id, "entries": entries, "uncertain": uncertain}


def confirm(import_id, entries, replace=False):
    slots = []
    for i, x in enumerate(entries or []):
        name = str(x.get("subject") or "").strip()[:120]
        if not name:
            raise ValueError(f"Ligne {i + 1} : le nom du cours est absent")
        try:
            slots.append((name, _slot({**x, "group_name": x.get("group")})))
        except ValueError as exc:
            raise ValueError(f"Ligne {i + 1} ({name}) : {exc}") from None
    if not slots:
        raise ValueError("Il n’y a aucune séance à ajouter")
    added = 0
    with db() as c:
        row = c.execute("SELECT * FROM timetable_imports WHERE id=?", (import_id,)).fetchone()
        if not row:
            raise LookupError("Import introuvable")
        period = row["period_id"]
        if replace:
            c.execute("DELETE FROM timetable_entries WHERE period_id IS ?", (period,))
        for name, slot in slots:
            course = courses.find(c, name, period) or courses.insert(c, {
                "name": name, "period_id": period, "teacher": slot["teacher"], "room": slot["room"], "group_name": slot["group_name"]})
            if c.execute("SELECT 1 FROM timetable_entries WHERE subject_id=? AND weekday=? AND start_time=? AND end_time=?",
                         (course, slot["weekday"], slot["start_time"], slot["end_time"])).fetchone():
                continue   # importing the same timetable twice changes nothing
            fields = {**slot, "subject_id": course, "period_id": period, "created_at": now_iso()}
            c.execute(f"INSERT INTO timetable_entries({','.join(fields)}) VALUES ({','.join('?' * len(fields))})", tuple(fields.values()))
            added += 1
        c.execute("UPDATE timetable_imports SET status='confirmed' WHERE id=?", (import_id,))
    create_alert("success", "Emploi du temps importé", f"{added} séance(s) ajoutée(s).", f"timetable:{import_id}")
    for kind in ("timetable", "courses", "alert"):
        events.publish(kind)
    return added


def remind(now=None):
    """Creates one notification shortly before each class. Called every minute by the server."""
    from backend.services import store
    if not store.get("notifications.upcoming"):
        return 0
    now, lead, created = now or datetime.now(), store.get("notifications.lead_minutes"), 0
    minutes = now.hour * 60 + now.minute
    for x in classification.classes_on(now.date()):
        delta = int(x["start_time"][:2]) * 60 + int(x["start_time"][3:]) - minutes
        if x["change"] == "cancelled" or not 0 <= delta <= lead:
            continue
        key = f"class:{x['id']}:{x['date']}:{x['start_time']}"
        with db() as c:
            if c.execute("SELECT 1 FROM alerts WHERE related_id=?", (key,)).fetchone():
                continue
        room = f", {x['room']}" if x["room"] else ""
        create_alert("reminder", f"{x['subject_name']} {'commence maintenant' if delta == 0 else f'dans {delta} min'}", f"{x['start_time']} à {x['end_time']}{room}", key)
        created += 1
    if created:
        events.publish("alert")
    return created
