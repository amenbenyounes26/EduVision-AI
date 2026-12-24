
import re
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.lib.units import cm
from reportlab.platypus import (
    SimpleDocTemplate,
    Paragraph,
    Spacer,
    PageBreak,
    Image,
)

from config.settings import PDF_DIR

# Matplotlib sert à transformer les formules LaTeX en images.
try:
    from matplotlib.mathtext import math_to_image
    LATEX_AVAILABLE = True
except ImportError:
    LATEX_AVAILABLE = False


# Palette EduVision AI : rouge, noir et blanc
RED = colors.HexColor("#1769D2")
DARK = colors.HexColor("#171717")
GREY = colors.HexColor("#666666")
LIGHT_GREY = colors.HexColor("#EEEEEE")


def create_styles():
    base = getSampleStyleSheet()

    return {
        "BodyText": ParagraphStyle(
            "EduBody",
            parent=base["BodyText"],
            fontName="Helvetica",
            fontSize=10,
            leading=16,
            textColor=DARK,
            spaceAfter=6,
        ),
        "Heading1": ParagraphStyle(
            "EduHeading1",
            parent=base["Heading1"],
            fontName="Helvetica-Bold",
            fontSize=17,
            leading=22,
            textColor=RED,
            spaceBefore=16,
            spaceAfter=10,
        ),
        "Heading2": ParagraphStyle(
            "EduHeading2",
            parent=base["Heading2"],
            fontName="Helvetica-Bold",
            fontSize=14,
            textColor=DARK,
            spaceBefore=12,
            spaceAfter=7,
        ),
        "Heading3": ParagraphStyle(
            "EduHeading3",
            parent=base["Heading3"],
            fontName="Helvetica-Bold",
            fontSize=12,
            textColor=RED,
            spaceBefore=8,
            spaceAfter=5,
        ),
        "Title": ParagraphStyle(
            "EduTitle",
            parent=base["Title"],
            fontName="Helvetica-Bold",
            alignment=TA_CENTER,
            textColor=RED,
            fontSize=25,
            leading=30,
            spaceAfter=12,
        ),
        "Subtitle": ParagraphStyle(
            "EduSubtitle",
            parent=base["Normal"],
            alignment=TA_CENTER,
            textColor=GREY,
            fontSize=10,
            spaceAfter=20,
        ),
    }


def render_formula(formula, formula_dir):
    """Transforme une formule LaTeX en image PNG."""

    if not LATEX_AVAILABLE:
        return None

    formula = formula.strip()

    # Retirer les délimiteurs LaTeX
    formula = re.sub(r"^\$\$|\$\$$", "", formula)
    formula = re.sub(r"^\\\[|\\\]$", "", formula)
    formula = re.sub(r"^\$|\$$", "", formula)

    formula = formula.strip()

    if not formula:
        return None

    filename = f"formula_{len(list(formula_dir.glob('formula_*.png')))}.png"
    image_path = formula_dir / filename

    try:
        math_to_image(
            f"${formula}$",
            str(image_path),
            dpi=200,
            format="png",
        )
        return image_path
    except Exception:
        return None


def is_formula_line(line):
    """Détecte les lignes contenant une formule complète."""

    line = line.strip()

    return (
        (line.startswith("$$") and line.endswith("$$"))
        or (line.startswith(r"\[") and line.endswith(r"\]"))
        or (
            line.startswith("$")
            and line.endswith("$")
            and len(line) > 2
        )
    )


def format_text(text, styles, formula_dir):
    """Transforme le texte en éléments PDF."""

    text = text or "Aucun contenu disponible."
    elements = []

    for original_line in text.splitlines():
        line = original_line.strip()

        if not line:
            continue

        # Formules mathématiques
        if is_formula_line(line):
            formula_image = render_formula(line, formula_dir)

            if formula_image:
                try:
                    img = Image(str(formula_image))
                    img._restrictSize(15 * cm, 5 * cm)
                    elements.append(Spacer(1, 0.15 * cm))
                    elements.append(img)
                    elements.append(Spacer(1, 0.2 * cm))
                    continue
                except Exception:
                    pass

            # Si le rendu échoue, afficher la formule sans ses délimiteurs
            line = line.strip("$").strip()

        # Titres Markdown
        if line.startswith("### "):
            style = "Heading3"
            line = line[4:]
        elif line.startswith("## "):
            style = "Heading2"
            line = line[3:]
        elif line.startswith("# "):
            style = "Heading1"
            line = line[2:]
        else:
            style = "BodyText"

        # Listes
        is_bullet = line.startswith(("- ", "* "))
        if is_bullet:
            line = "• " + line[2:]

        # Échapper le HTML avant d'ajouter le formatage
        line = escape(line)

        line = re.sub(
            r"\*\*(.+?)\*\*",
            r"<b>\1</b>",
            line
        )
        line = re.sub(
            r"\*(.+?)\*",
            r"<i>\1</i>",
            line
        )

        elements.append(Paragraph(line, styles[style]))
        elements.append(Spacer(1, 0.08 * cm))

    return elements


def add_page_number(canvas, document):
    canvas.saveState()

    page_width, _ = A4

    # Ligne rouge en bas de page
    canvas.setStrokeColor(RED)
    canvas.setLineWidth(1)
    canvas.line(
        2 * cm,
        1.6 * cm,
        page_width - 2 * cm,
        1.6 * cm,
    )

    canvas.setFont("Helvetica", 8)
    canvas.setFillColor(GREY)

    canvas.drawString(
        2 * cm,
        1.1 * cm,
        "EduVision - Support de cours",
    )

    canvas.drawRightString(
        page_width - 2 * cm,
        1.1 * cm,
        f"Page {document.page}",
    )

    canvas.restoreState()


def generate_pdf(sid, board, transcript, lesson):
    """Génère le support de cours PDF EduVision AI."""

    PDF_DIR.mkdir(parents=True, exist_ok=True)

    path = PDF_DIR / f"eduvision_{sid}.pdf"

    # Dossier des images de formules
    formula_dir = PDF_DIR / f"formulas_{sid}"
    formula_dir.mkdir(parents=True, exist_ok=True)

    styles = create_styles()

    story = []

    # Couverture
    story.append(Spacer(1, 2 * cm))
    story.append(
        Paragraph("EduVision", styles["Title"])
    )
    story.append(
        Paragraph(
            "Votre assistant intelligent de prise de notes",
            styles["Subtitle"],
        )
    )

    story.append(Spacer(1, 1 * cm))

    story.append(
        Paragraph(
            "SUPPORT DE COURS",
            ParagraphStyle(
                "CoverLabel",
                parent=styles["Heading1"],
                alignment=TA_CENTER,
                textColor=DARK,
            ),
        )
    )

    story.append(Spacer(1, 0.5 * cm))

    story.append(
        Paragraph(
            f"Session : {escape(str(sid))}",
            styles["Subtitle"],
        )
    )

    story.append(Spacer(1, 2 * cm))

    story.append(
        Paragraph(
            "Montassar Dahmen • Amenallah Benyounes",
            styles["Subtitle"],
        )
    )

    story.append(PageBreak())

    # Contenu du document
    sections = [
        ("Contenu du tableau", board),
        ("Transcription audio", transcript),
        ("Cours structuré", lesson),
    ]

    for title, body in sections:

        # Éviter les sections vides
        if not body or not str(body).strip():
            continue

        story.append(
            Paragraph(escape(title), styles["Heading1"])
        )

        story.extend(
            format_text(body, styles, formula_dir)
        )

        story.append(Spacer(1, 0.5 * cm))

    document = SimpleDocTemplate(
        str(path),
        pagesize=A4,
        rightMargin=2 * cm,
        leftMargin=2 * cm,
        topMargin=2 * cm,
        bottomMargin=2.2 * cm,
        title="EduVision - Support de cours",
        author="Montassar Dahmen et Amenallah Benyounes",
    )

    document.build(
        story,
        onFirstPage=add_page_number,
        onLaterPages=add_page_number,
    )

    return path
