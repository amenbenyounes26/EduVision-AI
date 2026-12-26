"""Which course does this material belong to? Timetable first, then the content, and the user always has the last word."""
import re
import unicodedata
from datetime import date, datetime, timedelta

from backend.database import db

GRACE = 12   # minutes: captures often happen just before the start or after the end of a class
STOP = set("de du des la le les et en au aux un une the of and to in for a an cours tp td introduction".split())


def _words(text):
    plain = unicodedata.normalize("NFKD", text or "").encode("ascii", "ignore").decode().lower()
    return [w for w in re.findall(r"[a-z0-9+#]{2,}", plain) if w not in STOP]


def _minutes(value):
    h, m = value.split(":")[:2]
    return int(h) * 60 + int(m)


def local_time(value):
    """ISO text or datetime to a local datetime."""
    moment = datetime.fromisoformat(value) if isinstance(value, str) else value
    return moment.astimezone() if moment.tzinfo else moment


def classes_on(day, c=None):
    """Actual classes of a day: weekly timetable of the active period, with cancelled and moved classes applied."""
    own = c is None
    c = c or db()
    key = day.isoformat()
    rows = [dict(r) for r in c.execute("""
        SELECT t.*, s.name AS subject_name, s.color, COALESCE(NULLIF(t.teacher,''), s.teacher) AS teacher_name
        FROM timetable_entries t JOIN subjects s ON s.id=t.subject_id LEFT JOIN academic_periods p ON p.id=t.period_id
        WHERE (p.id IS NULL OR (p.is_active=1 AND (p.starts_on IS NULL OR p.starts_on='' OR p.starts_on<=?)
               AND (p.ends_on IS NULL OR p.ends_on='' OR p.ends_on>=?)))""", (key, key))]
    changes = {}
    for x in c.execute("SELECT * FROM timetable_exceptions WHERE date=? OR new_date=?", (key, key)):
        changes.setdefault(x["entry_id"], []).append(dict(x))
    if own:
        c.close()
    result = []
    for r in rows:
        r["date"], r["change"] = key, None
        mine = changes.get(r["id"], [])
        original = next((x for x in mine if x["date"] == key), None)
        if r["weekday"] == day.weekday():
            if not original:
                result.append(r)
            elif original["kind"] == "cancelled":
                result.append({**r, "change": "cancelled", "exception_id": original["id"]})
        for x in mine:
            if x["kind"] == "moved" and (x["new_date"] or x["date"]) == key:
                result.append({**r, "change": "moved", "exception_id": x["id"], "original_date": x["date"], "room": x["room"] or r["room"],
                               "start_time": x["start_time"] or r["start_time"], "end_time": x["end_time"] or r["end_time"]})
    return sorted(result, key=lambda x: x["start_time"])


def _by_time(moment):
    """Classes in progress, best match first, with a 0..1 closeness."""
    now = moment.hour * 60 + moment.minute
    found = []
    for x in classes_on(moment.date()):
        if x["change"] == "cancelled":
            continue
        start, end = _minutes(x["start_time"]), _minutes(x["end_time"])
        if start <= now < end:
            found.append((1.0, x))
        elif start - GRACE <= now < end + GRACE:
            found.append((0.6, x))
    return sorted(found, key=lambda f: -f[0])


def _by_content(text, subjects):
    """How strongly the text points to each course: its name, teacher, and vocabulary already filed under it."""
    words = _words(text)
    if len(words) < 3:
        return {}
    bag, plain, scores = set(words), " ".join(words), {}
    for s in subjects:
        name = _words(s["name"])
        score = 0
        if name:
            score = (0.75 if " ".join(name) in plain else 0) or 0.45 * sum(w in bag for w in name) / len(name)
        teacher = [w for w in _words(s["teacher"]) if len(w) > 3]
        if teacher and all(w in bag for w in teacher):
            score += 0.2
        scores[s["id"]] = score
    from backend.services import rag
    hits = rag.subject_votes(" ".join(list(dict.fromkeys(words))[:40]))
    total = sum(hits.values())
    if total:
        for sid, votes in hits.items():
            if sid in scores:
                scores[sid] += 0.5 * votes / total * min(total / 5, 1)
    return {k: min(v, 1) for k, v in scores.items() if v > 0.1}


def classify(when, text="", use_ai=False):
    """Returns {subject_id, method, confidence, reason}. subject_id is None when nothing is convincing."""
    moment = local_time(when)
    with db() as c:
        subjects = [dict(r) for r in c.execute("SELECT * FROM subjects")]
    if not subjects:
        return {"subject_id": None, "method": None, "confidence": 0, "reason": "Aucun cours n’existe encore"}
    names = {s["id"]: s["name"] for s in subjects}
    slots, content = _by_time(moment), _by_content(text, subjects)
    top = max(content, key=content.get) if content else None
    strong = top is not None and content[top] >= 0.6
    clock = moment.strftime("%H:%M")

    if slots:
        in_slot = {x["subject_id"] for _, x in slots}
        best = slots[0][1]
        if len(in_slot) == 1:
            sid = best["subject_id"]
            if strong and top != sid:
                return {"subject_id": top, "method": "content", "confidence": 0.6,
                        "reason": f"Le contenu correspond à {names[top]}, alors que {names[sid]} est prévu à {clock}. À confirmer."}
            return {"subject_id": sid, "method": "timetable", "confidence": 0.95 if slots[0][0] == 1 else 0.75,
                    "reason": f"{names[sid]} est prévu de {best['start_time']} à {best['end_time']}"}
        ranked = sorted(in_slot, key=lambda s: -content.get(s, 0))
        first, second = content.get(ranked[0], 0), content.get(ranked[1], 0)
        listed = ", ".join(names[s] for s in ranked)
        if first - second >= 0.15:
            return {"subject_id": ranked[0], "method": "timetable+content", "confidence": 0.85,
                    "reason": f"Plusieurs séances à {clock} ({listed}) ; le contenu correspond à {names[ranked[0]]}"}
        in_progress = [x for closeness, x in slots if closeness == 1]
        if len({x["subject_id"] for x in in_progress}) == 1:
            sid = in_progress[0]["subject_id"]
            return {"subject_id": sid, "method": "timetable", "confidence": 0.7, "reason": f"{names[sid]} était en cours à {clock}"}
        return {"subject_id": ranked[0], "method": "timetable", "confidence": 0.4,
                "reason": f"Séances simultanées à {clock} : {listed}. À confirmer."}
    if strong:
        return {"subject_id": top, "method": "content", "confidence": round(content[top], 2), "reason": f"Le contenu correspond à {names[top]}"}
    if use_ai and len(_words(text)) >= 12:
        guess = _ask_ai(text, subjects)
        if guess:
            return guess
    if top is not None and content[top] >= 0.35:
        return {"subject_id": top, "method": "content", "confidence": round(content[top], 2),
                "reason": f"Le contenu pourrait correspondre à {names[top]}. À confirmer."}
    return {"subject_id": None, "method": None, "confidence": 0, "reason": f"Aucune séance à {clock} et aucune correspondance nette dans le contenu"}


def _ask_ai(text, subjects):
    import json
    import logging
    from artificial_intelligence.ai_client import ask_json, fit_text
    choices = [{"id": s["id"], "name": s["name"]} for s in subjects]
    try:
        r = ask_json("Associe ce contenu à une seule matière uniquement si les indices sont suffisants. Réponds en JSON strict : "
                     '{"subject_id": entier ou null, "confidence": nombre entre 0 et 1, "reason": "une phrase courte en français"}. '
                     "MATIERES=" + json.dumps(choices, ensure_ascii=False) + "\nCONTENU=" + fit_text(text, 4000, 1000), 600)
        confidence = float(r.get("confidence") or 0)
        if r.get("subject_id") in {s["id"] for s in subjects} and confidence >= 0.6:
            return {"subject_id": r["subject_id"], "method": "ai", "confidence": round(min(confidence, 0.9), 2), "reason": str(r.get("reason", ""))[:300]}
    except Exception as exc:
        logging.getLogger("eduvision").warning("AI classification unavailable: %s", exc)
    return None


def upcoming(limit=6, days=7, now=None):
    """Classes in progress or still to come."""
    now = now or datetime.now()
    result = []
    for offset in range(days + 1):
        day = now.date() + timedelta(days=offset)
        for x in classes_on(day):
            if x["change"] == "cancelled" or (offset == 0 and _minutes(x["end_time"]) <= now.hour * 60 + now.minute):
                continue
            result.append(x)
        if len(result) >= limit:
            break
    return result[:limit]


def week(start: date):
    with db() as c:
        return [x for i in range(7) for x in classes_on(start + timedelta(days=i), c)]
