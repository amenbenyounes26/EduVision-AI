"""Draws the wiring and architecture diagrams of docs/schemas (SVG, and PNG when PySide6 is installed).

Usage: venv\\Scripts\\python.exe scripts\\draw_schemas.py
"""
import json
from html import escape
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "docs" / "schemas"
INK, SOFT, LINE = "#16181d", "#5b6270", "#c9ced8"
COLORS = {"red": "#d23b3b", "black": "#2b2f36", "green": "#2c9a55", "blue": "#2f6fdb", "orange": "#d98a1f", "purple": "#8a4fd0"}


class Svg:
    def __init__(self, w, h, title, subtitle):
        self.w, self.h, self.out = w, h, []
        self.rect(0, 0, w, h, "#ffffff", None, 0)
        self.text(48, 58, title, 28, weight=700)
        self.text(48, 86, subtitle, 16, SOFT)

    def rect(self, x, y, w, h, fill="#fff", stroke=LINE, r=12, width=1.5):
        self.out.append(f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{r}" fill="{fill}"' + (f' stroke="{stroke}" stroke-width="{width}"' if stroke else "") + "/>")

    def text(self, x, y, s, size=15, fill=INK, anchor="start", weight=400):
        self.out.append(f'<text x="{x}" y="{y}" font-family="Segoe UI, Arial, sans-serif" font-size="{size}" font-weight="{weight}" fill="{fill}" text-anchor="{anchor}">{escape(s)}</text>')

    def line(self, points, color, width=2.5):
        self.out.append(f'<polyline points="{" ".join(f"{x},{y}" for x, y in points)}" fill="none" stroke="{color}" stroke-width="{width}"/>')

    def dot(self, x, y, color, r=4.5):
        self.out.append(f'<circle cx="{x}" cy="{y}" r="{r}" fill="{color}"/>')

    def arrow(self, x1, y1, x2, y2, color):
        """Straight arrow, horizontal or vertical."""
        dx, dy = (x2 > x1) - (x2 < x1), (y2 > y1) - (y2 < y1)
        self.line([(x1, y1), (x2 - 9 * dx, y2 - 9 * dy)], color)
        tip = [(x2, y2), (x2 - 12 * dx - 6 * dy, y2 - 12 * dy - 6 * dx), (x2 - 12 * dx + 6 * dy, y2 - 12 * dy + 6 * dx)]
        self.out.append(f'<polygon points="{" ".join(f"{x},{y}" for x, y in tip)}" fill="{color}"/>')

    def save(self, name):
        svg = f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {self.w} {self.h}" width="{self.w}" height="{self.h}">' + "".join(self.out) + "</svg>"
        (OUT / f"{name}.svg").write_text(svg, encoding="utf-8")
        try:
            from PySide6.QtCore import QByteArray
            from PySide6.QtGui import QGuiApplication, QImage, QPainter
            from PySide6.QtSvg import QSvgRenderer
        except ImportError:
            return
        app = QGuiApplication.instance() or QGuiApplication([])  # noqa: F841  (fonts need it)
        image = QImage(self.w * 2, self.h * 2, QImage.Format.Format_RGB32)
        painter = QPainter(image)
        QSvgRenderer(QByteArray(svg.encode())).render(painter)
        painter.end()
        image.save(str(OUT / f"{name}.png"))


def esp_pin(name):
    return {"3V3": "3V3", "GND.1": "GND"}.get(name, f"GPIO {name}")


def wiring():
    """Read from hardware/wokwi/diagram.json, so the drawing always matches the simulation."""
    links = json.loads((ROOT / "hardware" / "wokwi" / "diagram.json").read_text(encoding="utf-8"))["connections"]
    pins = {}                       # part -> [(part pin, ESP32 pin, colour)]
    for a, b, color, *_ in links:
        if b.startswith("esp:"):
            a, b = b, a
        if a.startswith("esp:"):
            part, pin = b.split(":")
            pins.setdefault(part, []).append((pin, a[4:], color))
    s = Svg(1500, 1010, "EduVision AI : schéma de câblage", "ESP32 DevKit C V4, simulation Wokwi. Les broches 3V3 et GND répétées sont le même point électrique.")
    left, right, top, step, esp = 330, 1130, 160, 38, (600, 900)
    s.rect(esp[0], 120, esp[1] - esp[0], 868, "#1f2430", None, 16)
    s.text(750, 530, "ESP32", 34, "#ffffff", "middle", 700)
    s.text(750, 560, "DevKit C V4", 17, "#aeb6c6", "middle")

    def wire(x1, y, x2, color, esp_x, pin):
        s.line([(x1, y), (x2, y)], COLORS[color])
        s.dot(x1, y, COLORS[color]), s.dot(x2, y, COLORS[color])
        inside = esp_x + (14 if esp_x == esp[0] else -14)
        s.text(inside, y + 5, esp_pin(pin), 15, "#ffffff", "start" if esp_x == esp[0] else "end")

    camera = pins["chipcam"]
    s.rect(70, 120, left - 70, len(camera) * step + 100, "#eaf6ee")
    s.text(90, 152, "Caméra OV2640", 18, weight=700)
    for i, (pin, gpio, color) in enumerate(camera):
        y = top + 26 + i * step
        s.text(left - 14, y + 5, pin, 15, anchor="end")
        wire(left, y, esp[0], color, esp[0], gpio)

    y = 120
    blocks = [("chip1", "Microphone INMP441", "#eaf6ee", None), ("btnLens", "Bouton caméra (noir) : enregistrer", "#f1f2f5", None),
              ("btn1", "Bouton vert : enregistrer", "#eaf6ee", None), ("btnCam", "Bouton rouge : photo du tableau", "#fdeeee", None),
              ("r1", "LED bleue : enregistrement en cours", "#eaf1fd", "led1"), ("rCam", "LED rouge : photo prise", "#fdeeee", "ledCam")]
    for part, title, fill, led in blocks:
        rows = [(p.split(".")[0] if part.startswith("btn") else p, g, c) for p, g, c in pins[part]]
        if led:
            rows = [("Anode, par résistance 220 Ω", rows[0][1], rows[0][2]), ("Cathode", "GND.1", "black")]
        elif part.startswith("btn"):
            rows = [(f"Borne {p}", g, c) for p, g, c in rows]
        height = 44 + len(rows) * 34
        s.rect(right, y, 320, height, fill)
        s.text(right + 16, y + 28, title, 16, weight=700)
        for i, (pin, gpio, color) in enumerate(rows):
            row = y + 54 + i * 34
            s.text(right + 16, row + 5, pin, 15)
            wire(right, row, esp[1], color, esp[1], gpio)
            if led and i == 0:
                s.rect(985, row - 9, 62, 18, "#f3e2bd", "#a98848", 4)
                s.text(1016, row - 15, "220 Ω", 13, SOFT, "middle")
        y += height + 12
    s.save("cablage")


def architecture():
    s = Svg(1600, 900, "EduVision AI : architecture du système", "L'ESP32 est simulé dans Wokwi. Tout le reste fonctionne en ligne : le site, le serveur, l'IA et le stockage.")

    def box(x, y, w, h, title, lines, fill, stroke):
        s.rect(x, y, w, h, fill, stroke, 14, 2)
        s.text(x + 22, y + 36, title, 20, weight=700)
        for i, row in enumerate(lines):
            s.text(x + 22, y + 68 + i * 27, row, 16, SOFT)

    green, amber, blue, violet, grey = "#2c9a55", "#d98a1f", "#2f6fdb", "#8a4fd0", "#8b93a3"
    box(48, 180, 400, 220, "ESP32 (simulation Wokwi)", ["Boutons vert et caméra : enregistrer", "Bouton rouge : photo du tableau", "LED bleue : enregistrement", "LED rouge : photo prise", "sketch.ino, WiFi, PubSubClient"], "#eff9f2", green)
    box(610, 180, 340, 220, "Broker MQTT", ["broker.hivemq.com", "topic/state : état de la carte", "topic/event : boutons", "topic/cmd : ordres pour la carte *"], "#fdf6ea", amber)
    box(1112, 180, 416, 220, "Site web (navigateur)", ["Interface JavaScript (Preact, Three.js)", "Cours, tableaux, messages vocaux", "Assistant pédagogique", "Salle de classe 3D", "Appareils de la carte en direct"], "#eef4fe", blue)
    box(1112, 540, 416, 220, "Serveur Flask (Vercel)", ["Comptes, espaces privés, invités", "Cours, documents et recherche", "Traitement des images et de la voix", "Création des PDF", "Clé de l'IA gardée sur le serveur"], "#f5effd", violet)
    box(610, 540, 340, 220, "Intelligence artificielle (Groq)", ["Lecture du tableau", "Transcription de la voix (Whisper)", "Résumés", "Réponses de l'assistant"], "#f7f8fa", grey)
    box(48, 540, 400, 220, "Stockage (Supabase)", ["Un espace séparé par utilisateur", "Base SQLite de chaque espace", "Images, sons, documents et PDF"], "#eff9f2", green)

    s.arrow(448, 290, 610, 290, green), s.arrow(950, 290, 1112, 290, amber)
    s.text(529, 278, "état, boutons", 15, INK, "middle"), s.text(1031, 278, "état, boutons", 15, INK, "middle")
    s.arrow(1260, 400, 1260, 540, blue), s.arrow(1380, 540, 1380, 400, violet)
    s.text(1248, 476, "requêtes", 15, INK, "end"), s.text(1392, 476, "pages, données", 15)
    s.arrow(1112, 620, 950, 620, violet), s.arrow(950, 680, 1112, 680, grey)
    s.text(1031, 608, "images, voix", 15, INK, "middle"), s.text(1031, 704, "textes", 15, INK, "middle")
    s.line([(1320, 806), (248, 806)], violet)
    s.arrow(248, 806, 248, 760, violet), s.arrow(1320, 806, 1320, 760, violet)
    s.text(784, 796, "données et fichiers", 15, INK, "middle")
    s.text(48, 862, "* Les ordres sont envoyés par l'application installée sur un ordinateur. En ligne, le site lit l'état et les boutons ; la carte simule seule l'enregistrement.", 15, SOFT)
    s.save("architecture")


if __name__ == "__main__":
    OUT.mkdir(parents=True, exist_ok=True)
    wiring()
    architecture()
    print("Diagrams written to", OUT)
