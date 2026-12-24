"""Creates the sample data of the online demo in demo/ (nothing comes from the personal database).

Usage: venv\\Scripts\\python.exe scripts\\build_demo.py
"""
import json
import os
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEMO = ROOT / "demo"
sys.path.insert(0, str(ROOT))
for part in ("data_base", "storage"):
    shutil.rmtree(DEMO / part, ignore_errors=True)
os.environ["EDUVISION_DATA_DIR"] = str(DEMO)

from backend.database import db, now_iso  # noqa: E402
from backend.services import captures, classrooms, courses, documents, intake, store, timetable  # noqa: E402,F401
from config.settings import IMAGE_DIR, PDF_DIR  # noqa: E402
from pdf.document_pdf import build_pdf  # noqa: E402

BOARD = r"""# Algèbre linéaire

## 1. Matrices
Une matrice $A$ est un tableau de nombres.

$$A = \begin{pmatrix} a_{11} & a_{12} & a_{13} \\ a_{21} & a_{22} & a_{23} \end{pmatrix}$$

- Matrice carrée : $n$ lignes et $n$ colonnes
- Matrice diagonale : $a_{ij} = 0$ si $i \neq j$
- Matrice identité : $I_n$

## 2. Opérations
- Addition : $(A+B)_{ij} = a_{ij} + b_{ij}$
- Multiplication par un scalaire : $(\lambda A)_{ij} = \lambda a_{ij}$
- Produit de matrices : $(AB)_{ij} = \sum_{k=1}^{n} a_{ik} b_{kj}$

## 3. Déterminant
Pour une matrice 2 x 2, $\det(A) = ad - bc$.

## 4. Inverse
Si $\det(A) \neq 0$, la matrice $A$ est inversible.

## 5. Système linéaire
$Ax = b$ équivaut à $x = A^{-1} b$ si $A$ est inversible.
"""
LESSON = """# MQTT et ESP32

## Principe
MQTT est un protocole de messagerie léger. Un appareil publie un message sur un sujet (topic). Le broker le transmet à tous les abonnés de ce sujet.

## Dans EduVision AI
- L'ESP32 publie son état sur `topic/state` : en attente, enregistrement ou hors ligne.
- Un appui sur un bouton est publié sur `topic/event`.
- L'application envoie ses ordres sur `topic/cmd` : démarrer, arrêter ou répondre.

## Dernière volonté
À la connexion, la carte confie au broker un message de dernière volonté. Si la connexion est perdue, le broker le publie et l'application sait que la carte est hors ligne.
"""
COURSES = [("Internet des objets", 0, "08:30", "10:00"), ("Algèbre linéaire", 1, "10:15", "11:45"), ("Théorie des langages", 2, "08:30", "10:00"),
           ("Programmation C++", 3, "13:30", "15:00"), ("Intelligence artificielle", 4, "10:15", "11:45")]


def main():
    store.update({"ai.semantic_search": False, "iot.allow_camera": False, "iot.enabled": True, "iot.topic": "eduvision/707340430af52f6d"})
    ids = {}
    for name, day, start, end in COURSES:
        ids[name] = courses.create({"name": name, "room": "Salle B201"})["id"]
        timetable.save({"subject_id": ids[name], "weekday": day, "start_time": start, "end_time": end, "room": "Salle B201"})

    picture = IMAGE_DIR / "tableau_algebre.png"
    shutil.copyfile(ROOT / "samples" / "tableau_test.png", picture)
    with db() as c:
        capture = c.execute("""INSERT INTO captures(title,subject_id,status,source,original_path,text,ocr_engine,class_method,captured_at,updated_at)
                               VALUES (?,?,?,?,?,?,?,?,?,?)""", ("Tableau : algèbre linéaire", ids["Algèbre linéaire"], "review", "upload",
                            "storage/images/tableau_algebre.png", BOARD, "vision", "manual", now_iso(), now_iso())).lastrowid
    captures.make_pdf(capture)

    pdf = build_pdf(PDF_DIR / "mqtt_esp32.pdf", "MQTT et ESP32", LESSON.split("\n", 1)[1], "Internet des objets", None, "Cours")
    documents.index(documents.add(pdf, "MQTT et ESP32", "lesson_pdf", ids["Internet des objets"], LESSON))

    room = json.loads((DEMO / "classroom.json").read_text(encoding="utf-8"))
    classrooms.update(classrooms.create(room["name"], room["scene"]), {"thumbnail": room["thumbnail"]})
    folder = ROOT / "samples" / "studio_models"
    with db() as c:
        for m in json.loads((folder / "manifest.json").read_text(encoding="utf-8")):
            c.execute("INSERT INTO models3d(name,category,path,size,is_default,created_at) VALUES (?,?,?,?,?,?)",
                      (m["name"], m["category"], f"storage/models3d/{m['id']}.glb", (folder / f"{m['id']}.glb").stat().st_size, int(m["is_default"]), now_iso()))
        # The hosting service has an older SQLite (before 3.43) that cannot read the usual index. The demo never deletes, so a plain one is enough.
        c.execute("DROP TABLE chunks_fts")
        c.execute("""CREATE VIRTUAL TABLE chunks_fts USING fts5(text, title, content='', tokenize="unicode61 remove_diacritics 2")""")
        c.execute("INSERT INTO chunks_fts(rowid,text,title) SELECT id,text,title FROM chunks")
        c.execute("DELETE FROM jobs")
        c.execute("DELETE FROM alerts")
    with db() as c:
        print({t: c.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ("subjects", "captures", "documents", "classrooms", "models3d", "chunks")})


if __name__ == "__main__":
    main()
