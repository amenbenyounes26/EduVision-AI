"""Whiteboard, documents and lectures with the real OCR, OpenCV, PDF and FFmpeg."""
import io
import shutil
import subprocess

import cv2
import numpy as np
import pypdfium2
import pytest
from PIL import Image, ImageDraw, ImageFont

from artificial_intelligence import ai_client, board_detection, speech_to_text
from artificial_intelligence.image_analysis import tesseract_path
from backend.database import db
from backend.services import files, rag, recordings, store

needs_ocr = pytest.mark.skipif(not tesseract_path(), reason="Tesseract is not installed")
needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="FFmpeg is not installed")
LINES = ["Theoreme de Thales", "Si les droites sont paralleles", "alors les rapports sont egaux", "Exercice pour lundi prochain"]


def board(lines=LINES):
    image = Image.new("RGB", (1200, 700), "#f8f8f5")
    draw = ImageDraw.Draw(image)
    try:
        font = ImageFont.truetype("arial.ttf", 58)
    except OSError:
        font = ImageFont.load_default(58)
    for i, line in enumerate(lines):
        draw.text((90, 90 + i * 130), line, fill="#1a2a6c", font=font)
    return cv2.cvtColor(np.array(image), cv2.COLOR_RGB2BGR)


def photo(lines=LINES, corners=((260, 150), (1500, 240), (1450, 960), (300, 1020))):
    """The board seen at an angle on a dark wall."""
    flat = board(lines)
    wall = np.full((1200, 1800, 3), (60, 75, 80), np.uint8)
    matrix = cv2.getPerspectiveTransform(np.float32([[0, 0], [1200, 0], [1200, 700], [0, 700]]), np.float32(corners))
    warped = cv2.warpPerspective(flat, matrix, (1800, 1200))
    mask = cv2.warpPerspective(np.full(flat.shape[:2], 255, np.uint8), matrix, (1800, 1200))
    wall[mask > 0] = warped[mask > 0]
    return cv2.GaussianBlur(wall, (3, 3), 0), np.float32(corners)


def jpg(image):
    return cv2.imencode(".jpg", image)[1].tobytes()


def test_board_is_found_and_straightened():
    image, corners = photo()
    found = board_detection.find_board(image)
    assert found is not None and np.abs(found - corners).max() < 15
    flat = board_detection.straighten(image, found)
    assert 1.4 < flat.shape[1] / flat.shape[0] < 1.9


def test_no_board_is_invented():
    noise = np.random.default_rng(1).integers(90, 120, (800, 1200, 3), np.uint8)
    assert board_detection.find_board(noise) is None
    assert board_detection.find_board(np.full((800, 1200, 3), 128, np.uint8)) is None


@needs_ocr
def test_capture_to_reviewed_pdf(api):
    cid = api.upload("captures", jpg(photo()[0]), "tableau.jpg", captured_at="2026-12-14T09:00:00")["id"]
    course = api("POST", "courses", 201, json={"name": "Géométrie"})["id"]
    api("POST", "timetable", 201, json={"subject_id": course, "weekday": 0, "start_time": "08:00", "end_time": "10:00"})
    assert api("GET", f"captures/{cid}")["status"] == "queued"
    api("POST", f"captures/{cid}/pdf", 400, json={})
    api.run_jobs()
    cap = api("GET", f"captures/{cid}")
    assert cap["status"] == "review" and cap["board_found"] == 1 and "Thales" in cap["text"]
    assert cap["subject_id"] == course and cap["class_method"] == "timetable"

    api("PATCH", f"captures/{cid}", json={"title": "Thalès", "text": "# Thalès\n\nTexte **corrigé** à la main\n\n$$\\frac{a}{b}=\\frac{c}{d}$$\n\n| a | b |\n|---|---|\n| 1 | 2 |"})
    doc = api("POST", f"captures/{cid}/pdf", 201, json={"include_image": True})["document_id"]
    assert api("GET", f"captures/{cid}")["status"] == "completed"
    pdf = pypdfium2.PdfDocument(api("GET", f"documents/{doc}/file").data)
    text = "".join(p.get_textpage().get_text_range() for p in pdf)
    for expected in ("Thalès", "Géométrie", "14/12/2026", "corrigé", "Captured whiteboard"):
        assert expected in text
    assert api("POST", f"captures/{cid}/pdf", 201, json={"include_image": False})["document_id"] == doc     # replaced, not duplicated
    assert len(api("GET", "documents")["documents"]) == 1
    assert [p["source_type"] for p in rag.search("corrigé")] == ["document"]
    assert api("GET", f"courses/{course}")["documents"][0]["title"] == "Thalès"
    page = api("GET", f"documents/{doc}/pages/0?width=400")
    assert page.mimetype == "image/webp"
    api("GET", f"documents/{doc}/pages/9", 404)


@needs_ocr
def test_manual_corners_and_manual_course_survive_reprocessing(api):
    image, corners = photo()
    course = api("POST", "courses", 201, json={"name": "Autre"})["id"]
    cid = api.upload("captures", jpg(image), "a.jpg", subject_id=course)["id"]
    api.run_jobs()
    api("POST", f"captures/{cid}/corners", 400, json={"corners": [[0, 0]]})
    api("POST", f"captures/{cid}/corners", 202, json={"corners": corners.tolist()})
    api.run_jobs()
    cap = api("GET", f"captures/{cid}")
    assert cap["board_found"] == 2 and cap["subject_id"] == course and cap["class_method"] == "manual"


def test_unreadable_capture_ends_in_error(api):
    cid = api.upload("captures", jpg(np.full((400, 600, 3), 200, np.uint8)), "vide.jpg")["id"]
    api.run_jobs()
    cap = api("GET", f"captures/{cid}")
    assert cap["status"] == "error" and cap["error"]
    assert api("GET", "alerts")["alerts"][0]["kind"] == "error"


def test_invalid_and_duplicate_images(api):
    api.upload("captures", b"not an image", "x.jpg", 400)
    data = jpg(np.full((40, 60, 3), 90, np.uint8))
    cid = api.upload("captures", data, "x.jpg")["id"]
    assert api.upload("captures", data, "x.jpg", 409)["code"] == "duplicate"
    api("DELETE", f"captures/{cid}")
    api.upload("captures", data, "x.jpg")          # deleted files can be added again


def test_photo_date_comes_from_exif(api):
    exif = Image.Exif()
    exif[0x0132] = "2026:12:14 09:15:00"
    buffer = io.BytesIO()
    Image.new("RGB", (60, 60), "white").save(buffer, "JPEG", exif=exif)
    cid = api.upload("captures", buffer.getvalue(), "phone.jpg")["id"]
    assert api("GET", f"captures/{cid}")["captured_at"].startswith("2026-12-14T09:15")


def test_device_api_feeds_smart_capture(api):
    r = api.raw.post("/api/capture/image?session_id=esp32_1", data=jpg(np.full((50, 70, 3), 30, np.uint8)), content_type="image/jpeg")
    assert r.status_code == 201
    assert api("GET", "captures")["captures"][0]["source"] == "device"


# ---------------------------------------------------------------- documents
def test_documents_text_folders_and_search(api):
    course = api("POST", "courses", 201, json={"name": "Réseaux"})["id"]
    a = api.upload("documents", "Le protocole TCP garantit la livraison des paquets.".encode(), "tcp.txt", subject_id=course)["id"]
    b = api.upload("documents", "Les volcans et la tectonique des plaques.".encode(), "geo.md")["id"]
    api.run_jobs()
    assert api("GET", f"documents/{a}")["status"] == "ready"
    assert [p["source_id"] for p in rag.search("livraison paquets")] == [a]
    assert rag.search("volcans", course) == []
    folder = api("POST", "folders", 201, json={"name": "Semestre 1"})["id"]
    api("PATCH", f"documents/{b}", json={"folder_id": folder, "title": "Géologie", "reviewed": True})
    api("PATCH", f"documents/{b}", 400, json={"title": " "})
    api("PATCH", f"documents/{b}", 400, json={"subject_id": 9999})
    api("DELETE", f"folders/{folder}")
    assert api("GET", f"documents/{b}")["folder_id"] is None
    r = api("GET", f"documents/{b}/file?download=1")
    assert "attachment" in r.headers["Content-Disposition"]
    assert {x["type"] for x in api("GET", "search?q=tcp")["results"]} == {"document"}
    assert api("GET", f"courses/{course}/search?q=protocole")["passages"][0]["source_id"] == a
    path = files.absolute(api("GET", f"documents/{a}")["path"])
    api("DELETE", f"documents/{a}")
    assert not path.exists() and rag.search("livraison paquets") == []


def test_pdf_pages_are_located(api):
    from reportlab.pdfgen import canvas
    buffer = io.BytesIO()
    c = canvas.Canvas(buffer)
    for text in ("Introduction aux graphes orientes et ponderes", "Algorithme de Dijkstra pour les plus courts chemins"):
        c.drawString(80, 700, text)
        c.showPage()
    c.save()
    api.upload("documents", buffer.getvalue(), "graphes.pdf")
    api.run_jobs()
    assert rag.search("Dijkstra")[0]["location"] == "Page 2"


def test_damaged_document_reports_an_error(api):
    doc = api.upload("documents", b"%PDF broken", "x.pdf")["id"]
    api.run_jobs()
    assert api("GET", f"documents/{doc}")["status"] == "error"
    api.upload("documents", b"", "empty.txt", 400)


# ---------------------------------------------------------------- lectures
SEGMENTS = [{"start": 0.0, "end": 4.0, "text": "Bonjour, aujourd'hui la photosynthèse."}, {"start": 4.0, "end": 9.0, "text": "La chlorophylle capte la lumière."}]


@pytest.fixture
def speech(monkeypatch):
    monkeypatch.setattr(speech_to_text, "transcribe_segments", lambda path, progress=None: ("fr", SEGMENTS))


def media(tmp_path, *args, name):
    target = tmp_path / name
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args, str(target)], check=True)
    return target.read_bytes()


@needs_ffmpeg
def test_audio_lecture(api, tmp_path, speech, monkeypatch):
    monkeypatch.setattr(store, "api_key", lambda: "test")
    monkeypatch.setattr(ai_client, "ask_json", lambda *a, **k: {"moments": [{"time": "00:04", "title": "Chlorophylle"}, {"time": "59:00", "title": "Inventé"}]})
    monkeypatch.setattr(ai_client, "ask_ai", lambda *a, **k: "## Résumé\n- La lumière est captée")
    course = api("POST", "courses", 201, json={"name": "Biologie"})["id"]
    api("POST", "timetable", 201, json={"subject_id": course, "weekday": 0, "start_time": "08:00", "end_time": "10:00"})
    data = media(tmp_path, "-f", "lavfi", "-i", "sine=duration=9", name="cours.m4a")
    rid = api.upload("recordings", data, "cours.m4a", recorded_at="2026-12-14T08:30:00")["id"]
    api.run_jobs()
    rec = api("GET", f"recordings/{rid}")
    assert (rec["status"], rec["error"], rec["kind"], rec["subject_id"]) == ("ready", None, "audio", course)
    assert 8.5 < rec["duration"] < 9.5 and rec["moments"] == [{"time": 4.0, "title": "Chlorophylle"}]
    assert rec["documents"][0]["kind"] == "summary"
    assert "00:04" in api("GET", f"recordings/{rid}/transcript").get_data(as_text=True)
    assert api("GET", f"recordings/{rid}/media").mimetype == "audio/mpeg"
    api("POST", f"recordings/{rid}/transcript-pdf", 201)
    hit = rag.search("chlorophylle lumière")[0]
    assert (hit["source_type"], hit["source_id"]) == ("recording", rid)
    api("PATCH", f"recordings/{rid}", json={"title": "Photosynthèse"})
    api("DELETE", f"recordings/{rid}")
    assert rag.search("chlorophylle") == [] and len(api("GET", "documents")["documents"]) == 2


@needs_ffmpeg
def test_video_lecture_gives_playable_copy_and_boards(api, tmp_path, speech):
    for i, lines in enumerate((LINES[:2], LINES, ["Chimie des solutions", "Acides et bases forts", "Calcul du potentiel"])):
        cv2.imwrite(str(tmp_path / f"b{i}.png"), photo(lines)[0])
    data = media(tmp_path, "-framerate", "1/8", "-i", str(tmp_path / "b%d.png"), "-f", "lavfi", "-i", "sine=duration=24", "-r", "5", "-pix_fmt", "yuv420p", "-shortest",
                 name="cours.mp4")
    rid = api.upload("recordings", data, "cours.mp4")["id"]
    api.run_jobs()
    rec = api("GET", f"recordings/{rid}")
    assert rec["kind"] == "video" and rec["mime"] == "video/webm" and rec["status"] == "ready"
    assert len(rec["boards"]) == 2             # the first board, completed, then a new one after erasing
    assert api("GET", f"recordings/{rid}/thumb").mimetype == "image/jpeg"
    part = api("GET", f"recordings/{rid}/media", 206, headers={"Range": "bytes=0-99"})
    assert len(part.data) == 100


@needs_ffmpeg
def test_live_recording_is_saved_piece_by_piece(api, tmp_path, speech):
    data = media(tmp_path, "-f", "lavfi", "-i", "sine=duration=3", "-c:a", "libopus", name="live.webm")
    half = len(data) // 2
    assert api("POST", "recordings/live/rec_1?position=0", data=data[:half])["position"] == half
    assert api("POST", "recordings/live/rec_1?position=0", data=data[:half])["position"] == half      # a retry changes nothing
    api("POST", f"recordings/live/rec_1?position={half + 5}", 400, data=data[half:])
    api("POST", f"recordings/live/rec_1?position={half}", data=data[half:])
    rid = api("POST", "recordings/live/rec_1/finish", 201, json={"started_at": "2026-12-14T08:30:00Z"})["id"]
    api.run_jobs()
    assert api("GET", f"recordings/{rid}")["status"] == "ready"
    api("POST", "recordings/live/rec_1/finish", 404, json={})
    api("POST", "recordings/live/..%2Fx?position=0", 404, data=b"x")


@needs_ffmpeg
def test_invalid_lecture_files(api, tmp_path):
    api.upload("recordings", b"not audio", "x.mp3", 400)
    api.upload("recordings", b"x", "x.exe", 400)
    silent = media(tmp_path, "-f", "lavfi", "-i", "testsrc=duration=2", name="muet.mp4")
    rid = api.upload("recordings", silent, "muet.mp4")["id"]
    api.run_jobs()
    rec = api("GET", f"recordings/{rid}")
    assert rec["status"] == "ready" and rec["error"] == "This video has no sound"


def test_long_lecture_is_summarised_in_parts(api, monkeypatch):
    calls = []
    monkeypatch.setattr(ai_client, "ask_ai", lambda p, *a: calls.append(p) or "notes")
    monkeypatch.setattr(recordings, "save_document", lambda *a: 1)
    import json
    long = [{"start": i * 5.0, "end": i * 5 + 5.0, "text": "mot " * 60} for i in range(150)]
    with db() as c:
        rid = c.execute("INSERT INTO recordings(kind,title,path,segments,recorded_at,updated_at) VALUES ('audio','L','x',?,'2026-12-14T08:00:00','x')", (json.dumps(long),)).lastrowid
    recordings.summarize(rid)
    assert len(calls) == 4 and "partie 3 sur 3" in calls[2]


def test_backup_and_restore(api, tmp_path):
    kept = api.upload("documents", b"contenu garde", "garde.txt")["id"]
    api.run_jobs()
    name = api("POST", "storage/backup", 201)["name"]
    archive = api("GET", f"storage/backup/{name}").data
    api("DELETE", f"documents/{kept}")
    api("POST", "courses", 201, json={"name": "Après"})
    api.upload("storage/restore", archive, "b.zip", 200)
    api.run_jobs()
    assert api("GET", "courses")["courses"] == []
    assert b"garde" in api("GET", f"documents/{kept}/file").data
    assert rag.search("contenu garde")[0]["source_id"] == kept
    api.upload("storage/restore", b"nope", "b.zip", 400)
    api("GET", "storage/backup/..%2F..%2F.env", 404)


def test_a_block_of_text_is_not_a_board():
    """A picture filled by the board has no visible border: nothing may be cropped."""
    import cv2
    import numpy as np
    from artificial_intelligence import board_detection as board
    page = np.full((360, 620, 3), 255, np.uint8)
    for i, line in enumerate(("Automates finis", "Un automate fini est un quintuplet", "A = (Q, E, T, I, F)", "Q : ensemble fini", "T : transition Q x E")):
        cv2.putText(page, line, (18, 50 + i * 55), cv2.FONT_HERSHEY_SIMPLEX, 0.9, (0, 0, 0), 2)
    assert board.find_board(page) is None
