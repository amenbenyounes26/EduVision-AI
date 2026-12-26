"""Clean course documents (whiteboards, summaries, transcripts) from light Markdown."""
import os
import re
import tempfile
from pathlib import Path
from xml.sax.saxutils import escape

from reportlab.lib import colors
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import cm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import HRFlowable, Image, KeepTogether, Paragraph, Preformatted, SimpleDocTemplate, Spacer, Table, TableStyle

from pdf.pdf_generator import is_formula_line, render_formula

INK, MUTED, LINE, ACCENT = (colors.HexColor(x) for x in ("#1b1d24", "#6b7080", "#e3e5ec", "#4f5bd5"))


def _fonts():
    """Unicode fonts when the system has them (Helvetica lacks many accents and symbols)."""
    folder = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
    files = {"Edu": "arial.ttf", "Edu-Bold": "arialbd.ttf", "Edu-Italic": "ariali.ttf", "Edu-BoldItalic": "arialbi.ttf"}
    if "Edu" in pdfmetrics.getRegisteredFontNames():
        return "Edu", "Edu-Bold"
    if not all((folder / f).is_file() for f in files.values()):      # no Windows fonts (online): those of Matplotlib
        try:
            import matplotlib
            folder = Path(matplotlib.get_data_path()) / "fonts" / "ttf"
        except ImportError:
            pass
        files = {"Edu": "DejaVuSans.ttf", "Edu-Bold": "DejaVuSans-Bold.ttf", "Edu-Italic": "DejaVuSans-Oblique.ttf", "Edu-BoldItalic": "DejaVuSans-BoldOblique.ttf"}
    if not all((folder / f).is_file() for f in files.values()):
        return "Helvetica", "Helvetica-Bold"
    for name, file in files.items():
        pdfmetrics.registerFont(TTFont(name, str(folder / file)))
    pdfmetrics.registerFontFamily("Edu", normal="Edu", bold="Edu-Bold", italic="Edu-Italic", boldItalic="Edu-BoldItalic")
    return "Edu", "Edu-Bold"


def _inline(text):
    text = escape(text)
    text = re.sub(r"`([^`]+)`", r'<font face="Courier">\1</font>', text)
    text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
    text = re.sub(r"(?<![\w*])\*(?!\s)([^*]+?)(?<!\s)\*(?![\w*])", r"<i>\1</i>", text)
    return re.sub(r"\$([^$]+)\$", r"<i>\1</i>", text)


def _flow(text, styles, width, formulas):
    lines, out, i = (text or "").replace("\r", "").split("\n"), [], 0
    while i < len(lines):
        line = lines[i].strip()
        i += 1
        if not line:
            continue
        if line.startswith("```"):
            code = []
            while i < len(lines) and not lines[i].strip().startswith("```"):
                code.append(lines[i][:100])
                i += 1
            i += 1
            out += [Preformatted("\n".join(code), styles["code"]), Spacer(1, 6)]
            continue
        if line.startswith("|") and i < len(lines) and re.fullmatch(r"\|?[\s:|-]+\|?", lines[i].strip() or "x"):
            rows = [line]
            i += 1
            while i < len(lines) and lines[i].strip().startswith("|"):
                rows.append(lines[i].strip())
                i += 1
            cells = [[Paragraph(_inline(c.strip()), styles["cell"]) for c in r.strip("|").split("|")] for r in rows]
            n = max(len(r) for r in cells)
            table = Table([r + [""] * (n - len(r)) for r in cells], colWidths=[width / n] * n, repeatRows=1)
            table.setStyle(TableStyle([("GRID", (0, 0), (-1, -1), 0.5, LINE), ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f4f5fa")),
                                       ("VALIGN", (0, 0), (-1, -1), "TOP"), ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 5)]))
            out += [table, Spacer(1, 8)]
            continue
        if line in ("$$", r"\["):
            block = []
            while i < len(lines) and lines[i].strip() not in ("$$", r"\]"):
                block.append(lines[i].strip())
                i += 1
            i += 1
            line = "$$" + " ".join(block) + "$$"
        if is_formula_line(line):
            picture = render_formula(line, formulas)
            if picture:
                img = Image(str(picture))
                img._restrictSize(width * 0.9, 4 * cm)
                img.drawWidth, img.drawHeight = img.drawWidth * 0.62, img.drawHeight * 0.62
                out += [Spacer(1, 4), img, Spacer(1, 8)]
                continue
            line = line.strip("$").strip()
        heading = re.match(r"(#{1,6})\s+(.*)", line)
        bullet = re.match(r"[-*•]\s+(.*)", line)
        number = re.match(r"(\d+[.)])\s+(.*)", line)
        if heading:
            out.append(Paragraph(_inline(heading[2]), styles[f"h{min(len(heading[1]), 3)}"]))
        elif re.fullmatch(r"[-*_]{3,}", line):
            out.append(HRFlowable(width="100%", color=LINE, spaceBefore=6, spaceAfter=8))
        elif bullet:
            out.append(Paragraph(_inline(bullet[1]), styles["item"], bulletText="•"))
        elif number:
            out.append(Paragraph(_inline(number[2]), styles["item"], bulletText=number[1]))
        else:
            out.append(Paragraph(_inline(line), styles["body"]))
    return out


def build_pdf(path, title, body, course=None, date=None, label="Document", image=None, note=None):
    """Writes the PDF and returns its path."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    font, bold = _fonts()
    base = dict(fontName=font, textColor=INK)
    styles = {
        "label": ParagraphStyle("label", fontName=bold, textColor=ACCENT, fontSize=8.5, leading=12, spaceAfter=4),
        "title": ParagraphStyle("title", fontName=bold, textColor=INK, fontSize=21, leading=26, spaceAfter=6),
        "meta": ParagraphStyle("meta", fontName=font, textColor=MUTED, fontSize=9.5, leading=14, spaceAfter=10),
        "h1": ParagraphStyle("h1", fontName=bold, textColor=INK, fontSize=15, leading=20, spaceBefore=12, spaceAfter=5, keepWithNext=1),
        "h2": ParagraphStyle("h2", fontName=bold, textColor=INK, fontSize=12.5, leading=17, spaceBefore=10, spaceAfter=4, keepWithNext=1),
        "h3": ParagraphStyle("h3", fontName=bold, textColor=ACCENT, fontSize=10.5, leading=15, spaceBefore=8, spaceAfter=3, keepWithNext=1),
        "body": ParagraphStyle("body", fontSize=10.5, leading=16, spaceAfter=6, **base),
        "item": ParagraphStyle("item", fontSize=10.5, leading=15.5, spaceAfter=3, leftIndent=18, bulletIndent=4, bulletFontName=font, **base),
        "cell": ParagraphStyle("cell", fontSize=9, leading=12.5, **base),
        "code": ParagraphStyle("code", fontName="Courier", fontSize=8.5, leading=12, textColor=INK, backColor=colors.HexColor("#f4f5fa"), borderPadding=8, spaceBefore=6, spaceAfter=8, leftIndent=8),
    }
    width = A4[0] - 4.4 * cm

    def footer(canvas, doc):
        canvas.saveState()
        canvas.setStrokeColor(LINE)
        canvas.line(2.2 * cm, 1.7 * cm, A4[0] - 2.2 * cm, 1.7 * cm)
        canvas.setFont(font, 8)
        canvas.setFillColor(MUTED)
        canvas.drawString(2.2 * cm, 1.2 * cm, (f"{course} / {title}" if course else title)[:90])
        canvas.drawRightString(A4[0] - 2.2 * cm, 1.2 * cm, str(doc.page))
        canvas.restoreState()

    with tempfile.TemporaryDirectory(prefix="eduvision_pdf_") as temp:
        story = [Paragraph(escape(label.upper()), styles["label"]), Paragraph(escape(title), styles["title"]),
                 Paragraph(escape("   |   ".join(x for x in (course, date) if x)), styles["meta"]),
                 HRFlowable(width="100%", color=LINE, spaceAfter=12)]
        story += _flow(body, styles, width, Path(temp))
        if image:
            img = Image(str(image))
            img._restrictSize(width - 12, 17 * cm)          # the text column has 6 pt of padding on each side
            story.append(KeepTogether([Paragraph("Captured whiteboard", styles["h2"]), Spacer(1, 4), img]))
        if note:
            story += [Spacer(1, 10), Paragraph(escape(note), styles["meta"])]
        doc = SimpleDocTemplate(str(path), pagesize=A4, leftMargin=2.2 * cm, rightMargin=2.2 * cm, topMargin=2 * cm, bottomMargin=2.3 * cm,
                                title=title, author="EduVision", subject=course or "")
        doc.build(story, onFirstPage=footer, onLaterPages=footer)
    return path
