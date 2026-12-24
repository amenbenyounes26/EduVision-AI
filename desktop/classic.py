import os
import sys
import time
import subprocess
from pathlib import Path
from datetime import datetime

import requests
from dotenv import load_dotenv

from PySide6.QtCore import Qt, QUrl, QSettings, QThread, Signal
from PySide6.QtGui import QDesktopServices, QFont
try:
    from .viewers import open_media_viewer, open_pdf_viewer, show_live_media
    from .wokwi_bridge import WokwiBridge
except ImportError:
    from viewers import open_media_viewer, open_pdf_viewer, show_live_media
    from wokwi_bridge import WokwiBridge
import tempfile
from PySide6.QtWidgets import (
    QApplication, QMainWindow, QWidget, QVBoxLayout, QHBoxLayout,
    QLabel, QPushButton, QListWidget, QListWidgetItem, QMessageBox,
    QTextBrowser, QSplitter, QFrame, QLineEdit, QStackedWidget,
    QSizePolicy, QProgressBar, QFileDialog, QTableWidget, QTableWidgetItem, QHeaderView, QDialog, QPlainTextEdit, QInputDialog
)

BASE_DIR = Path(__file__).resolve().parents[1]
load_dotenv(BASE_DIR / ".env")

API = os.getenv("EDUVISION_API", "http://127.0.0.1:5000").rstrip("/")
TOKEN = os.getenv("API_TOKEN", "")
MQTT_BROKER = os.getenv("MQTT_BROKER", "broker.hivemq.com")
MQTT_PORT = int(os.getenv("MQTT_PORT", "1883"))
MQTT_TOPIC = os.getenv("MQTT_TOPIC", "")

RED = "#3185F5"
DARK = "#080D18"
DARK_SOFT = "#101D35"
WHITE = "#F4F7FC"
BG = "#0B1220"
MUTED = "#A6B4CA"
BORDER = "#22324D"




def ensure_backend_started():
    """Start the local API when it is not already responding."""
    try:
        if requests.get(f"{API}/api/health", timeout=1.5).ok:
            return
    except requests.RequestException:
        pass
    log_path = BASE_DIR / "storage" / "desktop_server.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    log_stream = open(log_path, "a", encoding="utf-8")
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if os.name == "nt" else 0
    try:
        subprocess.Popen(
            [sys.executable, str(BASE_DIR / "run_server.py")],
            cwd=str(BASE_DIR),
            stdout=log_stream,
            stderr=subprocess.STDOUT,
            creationflags=flags,
            start_new_session=(os.name != "nt"),
        )
    except Exception:
        log_stream.close()
        return
    # Give Flask a short startup window; the Desktop remains usable if it fails.
    for _ in range(20):
        try:
            if requests.get(f"{API}/api/health", timeout=1.0).ok:
                break
        except requests.RequestException:
            time.sleep(0.5)
    log_stream.close()


def pretty_date(value):
    if not value:
        return "Date inconnue"
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return dt.astimezone().strftime("%d/%m/%Y à %H:%M")
    except Exception:
        return value


class StatCard(QFrame):
    def __init__(self, label, value="—", accent=False):
        super().__init__()
        self.setObjectName("statCard")
        layout = QVBoxLayout(self)
        layout.setContentsMargins(18, 15, 18, 15)
        layout.setSpacing(7)

        self.label = QLabel(label.upper())
        self.label.setObjectName("statLabel")
        self.value = QLabel(str(value))
        self.value.setObjectName("statValue")
        if accent:
            self.value.setStyleSheet(f"color: {RED};")
        layout.addWidget(self.label)
        layout.addWidget(self.value)

    def set_value(self, value):
        self.value.setText(str(value))


class SessionProcessWorker(QThread):
    succeeded = Signal(str)
    failed = Signal(str)

    def __init__(self, sid, headers, api):
        super().__init__()
        self.sid = sid
        self.headers = dict(headers)
        self.api = api

    def run(self):
        try:
            response = requests.post(f"{self.api}/api/sessions/{self.sid}/process", headers=self.headers, timeout=900)
            response.raise_for_status()
            message = "Le support et le PDF sont prêts."
            try:
                suggestion = requests.post(f"{self.api}/api/sessions/{self.sid}/suggest-subject", headers=self.headers, timeout=90)
                if suggestion.ok and suggestion.json().get("status") == "assigned":
                    message += " La matière a été reconnue automatiquement."
                else:
                    message += " Vérifiez l’association à la matière."
            except Exception:
                message += " L’association à la matière reste à vérifier."
            self.succeeded.emit(message)
        except Exception as exc:
            detail = str(exc)
            response = getattr(exc, "response", None)
            if response is not None:
                try:
                    payload = response.json()
                    detail = payload.get("error") or payload.get("message") or response.text or detail
                except Exception:
                    detail = response.text or detail
            self.failed.emit(detail)


class Dashboard(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("EduVision | Espace académique")
        self.resize(1440, 900)
        self.setMinimumSize(1120, 720)

        self.sessions = []
        self.current_session_data = None
        self.settings = QSettings("EduVision", "EduVisionAI")
        self.theme = self.settings.value("theme", "dark")

        self.build_ui()
        self.apply_styles()
        self.refresh()
        self.start_wokwi_bridge()

    def start_wokwi_bridge(self):
        """Boutons du simulateur Wokwi -> photo webcam / audio ajoutés en direct (via MQTT)."""
        self.wokwi_bridge = None
        self._live_viewer = None
        if not MQTT_TOPIC:
            self.wokwi_badge.setText("● Wokwi : désactivé")
            self.wokwi_badge.setToolTip("Renseignez MQTT_TOPIC dans .env pour relier le simulateur Wokwi.")
            return
        self.wokwi_bridge = WokwiBridge(API, self.headers, MQTT_BROKER, MQTT_PORT, MQTT_TOPIC)
        self.wokwi_bridge.status.connect(self.wokwi_badge.setText)
        self.wokwi_bridge.uploaded.connect(self._on_wokwi_upload)
        self.wokwi_bridge.start()

    def _on_wokwi_upload(self, kind, sid, filename):
        """Bouton Wokwi : affiche la bibliothèque concernée et ouvre le nouveau média."""
        self.refresh()
        if self.isMinimized():
            self.showNormal()
        self.show_page(2 if kind == "image" else 3)
        if not filename:
            return
        folder = "images" if kind == "image" else "audio"
        try:
            if self._live_viewer is not None:
                self._live_viewer.close()   # une seule fenêtre : le nouveau média remplace le précédent
            viewer = show_live_media(BASE_DIR / "storage" / folder / sid / filename, kind, self)
            self._live_viewer = viewer
            viewer.finished.connect(lambda _result, v=viewer: self._forget_live_viewer(v))
        except Exception as exc:
            self.wokwi_badge.setText(f"Wokwi : ouverture impossible — {exc}"[:90])

    def _forget_live_viewer(self, viewer):
        if self._live_viewer is viewer:
            self._live_viewer = None

    def closeEvent(self, event):
        if getattr(self, "wokwi_bridge", None):
            self.wokwi_bridge.stop()
        super().closeEvent(event)

    def build_ui(self):
        central = QWidget()
        self.setCentralWidget(central)
        shell = QHBoxLayout(central)
        shell.setContentsMargins(0, 0, 0, 0)
        shell.setSpacing(0)

        # Sidebar
        sidebar = QFrame()
        sidebar.setObjectName("sidebar")
        sidebar.setFixedWidth(245)
        side = QVBoxLayout(sidebar)
        side.setContentsMargins(20, 26, 20, 22)
        side.setSpacing(13)

        brand = QHBoxLayout()
        mark = QLabel("E")
        mark.setObjectName("brandMark")
        brand_text = QVBoxLayout()
        brand_name = QLabel("EduVision")
        brand_name.setObjectName("brandName")
        brand_sub = QLabel("ESPACE ACADÉMIQUE")
        brand_sub.setObjectName("brandSub")
        brand_text.addWidget(brand_name)
        brand_text.addWidget(brand_sub)
        brand.addWidget(mark)
        brand.addLayout(brand_text)
        brand.addStretch()
        side.addLayout(brand)
        side.addSpacing(38)

        nav_title = QLabel("ESPACE DE TRAVAIL")
        nav_title.setObjectName("navCaption")
        side.addWidget(nav_title)

        self.nav_overview = self.nav_button("▦", "Vue d'ensemble", True)
        self.nav_courses = self.nav_button("▤", "Mes cours")
        self.nav_images = self.nav_button("▧", "Images")
        self.nav_audio = self.nav_button("♫", "Audios")
        self.nav_videos = self.nav_button("▷", "Vidéos")
        self.nav_timetable = self.nav_button("▦", "Emploi du temps")
        self.nav_assistant = self.nav_button("✦", "Assistant pédagogique")
        for nav in (self.nav_overview, self.nav_courses, self.nav_images, self.nav_audio,
                    self.nav_videos, self.nav_timetable, self.nav_assistant):
            side.addWidget(nav)
        self.nav_overview.clicked.connect(lambda: self.show_page(0))
        self.nav_courses.clicked.connect(lambda: self.show_page(1))
        self.nav_images.clicked.connect(lambda: self.show_page(2))
        self.nav_audio.clicked.connect(lambda: self.show_page(3))
        self.nav_videos.clicked.connect(lambda: self.show_page(4))
        self.nav_timetable.clicked.connect(lambda: self.show_page(5))
        self.nav_assistant.clicked.connect(lambda: self.show_page(6))

        side.addStretch()

        version = QLabel("MONTASSAR DAHMEN  •  AMENALLAH BENYOUNES")
        version.setObjectName("sideVersion")
        side.addWidget(version)

        shell.addWidget(sidebar)

        # Main area
        main = QWidget()
        main.setObjectName("mainArea")
        main_layout = QVBoxLayout(main)
        main_layout.setContentsMargins(34, 28, 34, 28)
        main_layout.setSpacing(20)

        topbar = QHBoxLayout()
        top_text = QVBoxLayout()
        eyebrow = QLabel("VOTRE ESPACE PÉDAGOGIQUE")
        eyebrow.setObjectName("eyebrow")
        self.page_title = QLabel("Vue d'ensemble")
        self.page_title.setObjectName("pageTitle")
        top_text.addWidget(eyebrow)
        top_text.addWidget(self.page_title)
        topbar.addLayout(top_text)
        topbar.addStretch()

        self.global_search = QLineEdit()
        self.global_search.setPlaceholderText("⌕  Rechercher dans vos cours...")
        self.global_search.setFixedWidth(280)
        self.global_search.returnPressed.connect(self.run_global_search)
        topbar.addWidget(self.global_search)

        self.theme_btn = QPushButton("☀" if self.theme == "dark" else "☾")
        self.theme_btn.setObjectName("iconButton")
        self.theme_btn.setToolTip("Basculer entre le thème clair et sombre")
        self.theme_btn.setFixedSize(34, 34)
        self.theme_btn.clicked.connect(self.toggle_theme)

        self.history_btn = QPushButton("◷")
        self.history_btn.setObjectName("iconButton")
        self.history_btn.setToolTip("Historique et sauvegardes")
        self.history_btn.setFixedSize(34, 34)
        self.history_btn.clicked.connect(self.open_history_dialog)
        self.connection_badge = QLabel("● Serveur")
        self.connection_badge.setObjectName("connectionBadge")
        self.connection_badge.setToolTip("État de connexion au serveur local")
        self.refresh_btn = QPushButton("↻")
        self.refresh_btn.setObjectName("iconButton")
        self.refresh_btn.setToolTip("Actualiser les données")
        self.refresh_btn.setFixedSize(34, 34)
        self.refresh_btn.clicked.connect(self.refresh)
        topbar.addWidget(self.theme_btn)
        topbar.addWidget(self.history_btn)
        topbar.addWidget(self.connection_badge)
        self.wokwi_badge = QLabel("● Wokwi : connexion…")
        self.wokwi_badge.setObjectName("connectionBadge")
        self.wokwi_badge.setToolTip("Boutons du simulateur Wokwi : rouge = photo webcam, vert = audio")
        topbar.addWidget(self.wokwi_badge)
        topbar.addWidget(self.refresh_btn)
        main_layout.addLayout(topbar)

        self.pages = QStackedWidget()
        self.pages.addWidget(self.build_overview_page())
        self.pages.addWidget(self.build_courses_page())
        self.pages.addWidget(self.build_media_page("image", "Bibliothèque d’images", "Captures de tableau, documents visuels et séances associées.", "Importer une image"))
        self.pages.addWidget(self.build_media_page("audio", "Bibliothèque audio", "Enregistrements, transcriptions et séances associées.", "Importer un audio"))
        self.pages.addWidget(self.build_media_page("video", "Bibliothèque vidéo", "Vidéos pédagogiques et séances associées.", "Importer une vidéo"))
        self.pages.addWidget(self.build_timetable_page())
        self.pages.addWidget(self.build_assistant_page())
        main_layout.addWidget(self.pages, 1)

        shell.addWidget(main, 1)

    def nav_button(self, icon, text, active=False):
        button = QPushButton(f"{icon}    {text}")
        button.setObjectName("navActive" if active else "navButton")
        button.setCursor(Qt.PointingHandCursor)
        button.setMinimumHeight(46)
        button.setSizePolicy(QSizePolicy.Expanding, QSizePolicy.Fixed)
        return button

    def section_heading(self, title, subtitle=None):
        box = QVBoxLayout()
        label = QLabel(title)
        label.setObjectName("sectionTitle")
        box.addWidget(label)
        if subtitle:
            sub = QLabel(subtitle)
            sub.setObjectName("sectionSubtitle")
            box.addWidget(sub)
        return box

    def build_overview_page(self):
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(20)

        hero = QFrame()
        hero.setObjectName("hero")
        hero_layout = QHBoxLayout(hero)
        hero_layout.setContentsMargins(26, 22, 26, 22)
        hero_text = QVBoxLayout()
        hero_kicker = QLabel("VOTRE ESPACE D’ÉTUDES")
        hero_kicker.setObjectName("heroKicker")
        hero_title = QLabel("Vos cours, mieux organisés.")
        hero_title.setObjectName("heroTitle")
        hero_desc = QLabel("Retrouvez vos captures, transformez-les en cours structurés et concentrez-vous sur l'essentiel.")
        hero_desc.setObjectName("heroDesc")
        hero_desc.setWordWrap(True)
        hero_text.addWidget(hero_kicker)
        hero_text.addWidget(hero_title)
        hero_text.addWidget(hero_desc)
        hero_layout.addLayout(hero_text, 1)
        hero_symbol = QLabel("✦")
        hero_symbol.setObjectName("heroSymbol")
        hero_layout.addWidget(hero_symbol)
        layout.addWidget(hero)

        stats = QHBoxLayout()
        stats.setSpacing(14)
        self.stat_sessions = StatCard("Séances enregistrées", "0")
        self.stat_media = StatCard("Médias capturés", "0", True)
        self.stat_processed = StatCard("Cours générés", "0")
        self.stat_pending = StatCard("À traiter", "0")
        for card in (self.stat_sessions, self.stat_media, self.stat_processed, self.stat_pending):
            stats.addWidget(card)
        layout.addLayout(stats)

        content = QHBoxLayout()
        content.setSpacing(16)

        left = QFrame()
        left.setObjectName("panel")
        left_layout = QVBoxLayout(left)
        left_layout.setContentsMargins(20, 18, 20, 18)
        left_layout.setSpacing(12)
        header = QHBoxLayout()
        title = QLabel("Séances récentes")
        title.setObjectName("sectionTitle")
        header.addWidget(title)
        header.addStretch()
        see_all = QPushButton("Voir tout  →")
        see_all.setObjectName("textButton")
        see_all.clicked.connect(lambda: self.show_page(2))
        header.addWidget(see_all)
        left_layout.addLayout(header)
        self.overview_list = QListWidget()
        self.overview_list.setObjectName("sessionList")
        self.overview_list.currentRowChanged.connect(self.select_overview_session)
        left_layout.addWidget(self.overview_list, 1)
        content.addWidget(left, 3)

        right = QFrame()
        right.setObjectName("panel")
        right_layout = QVBoxLayout(right)
        right_layout.setContentsMargins(20, 18, 20, 18)
        right_layout.setSpacing(12)
        right_title = QLabel("Votre espace académique")
        right_title.setObjectName("sectionTitle")
        right_layout.addWidget(right_title)
        feature = QLabel(
            "<b>Capture intelligente</b><br><span style='color:#77777F'>Images du tableau et explications audio.</span><br><br>"
            "<b>Organisation des cours</b><br><span style='color:#77777F'>Extraction, transcription et organisation des informations.</span><br><br>"
            "<b>Supports de révision</b><br><span style='color:#77777F'>Des cours organisés et exportables en PDF.</span>"
        )
        feature.setObjectName("featureText")
        feature.setWordWrap(True)
        feature.setTextFormat(Qt.RichText)
        right_layout.addWidget(feature)
        right_layout.addStretch()
        content.addWidget(right, 2)
        layout.addLayout(content, 1)
        return page

    def build_sessions_page(self):
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(16)

        heading = QHBoxLayout()
        heading.addLayout(self.section_heading("Toutes les séances", "Sélectionnez une séance pour consulter ses médias et son état."))
        heading.addStretch()
        self.search = QLineEdit()
        self.search.setPlaceholderText("⌕  Rechercher une séance...")
        self.search.setFixedWidth(280)
        self.search.textChanged.connect(self.filter_sessions)
        heading.addWidget(self.search)
        layout.addLayout(heading)

        splitter = QSplitter(Qt.Horizontal)
        splitter.setObjectName("contentSplitter")
        self.session_list = QListWidget()
        self.session_list.setObjectName("sessionList")
        self.session_list.currentRowChanged.connect(self.show_details)
        splitter.addWidget(self.session_list)

        detail_panel = QFrame()
        detail_panel.setObjectName("panel")
        detail_layout = QVBoxLayout(detail_panel)
        detail_layout.setContentsMargins(22, 20, 22, 20)
        detail_layout.setSpacing(14)
        detail_header = QHBoxLayout()
        detail_label = QLabel("DÉTAILS DE LA SÉANCE")
        detail_label.setObjectName("eyebrow")
        detail_header.addWidget(detail_label)
        detail_header.addStretch()
        self.detail_status = QLabel("Aucune sélection")
        self.detail_status.setObjectName("statusPill")
        detail_header.addWidget(self.detail_status)
        detail_layout.addLayout(detail_header)

        self.media_list = QListWidget()
        self.media_list.setObjectName("sessionList")
        self.media_list.setMaximumHeight(145)
        self.media_list.itemDoubleClicked.connect(self.open_selected_media)
        detail_layout.addWidget(self.media_list)

        self.details = QTextBrowser()
        self.details.setObjectName("detailsBrowser")
        self.details.setOpenExternalLinks(True)
        self.details.setPlaceholderText("Sélectionnez une séance pour afficher ses informations.")
        detail_layout.addWidget(self.details, 1)

        actions = QHBoxLayout()
        self.process_btn = QPushButton("✦  Préparer le support de cours")
        self.process_btn.setObjectName("primaryButton")
        self.process_btn.clicked.connect(self.process_selected)
        self.download_btn = QPushButton("↓  Télécharger le PDF")
        self.download_btn.setObjectName("secondaryButton")
        self.download_btn.clicked.connect(self.download_pdf)
        actions.addWidget(self.process_btn)
        actions.addWidget(self.download_btn)
        detail_layout.addLayout(actions)
        splitter.addWidget(detail_panel)
        splitter.setSizes([330, 760])
        layout.addWidget(splitter, 1)
        return page

    def build_courses_page(self):
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(16)
        layout.addLayout(self.section_heading("Bibliothèque de cours", "Retrouvez ici les supports de cours préparés à partir de vos séances."))
        self.courses_list = QListWidget()
        self.courses_list.setObjectName("sessionList")
        self.courses_list.itemDoubleClicked.connect(lambda item: self.preview_session_pdf(item.data(Qt.UserRole)) if item.data(Qt.UserRole) else None)
        layout.addWidget(self.courses_list, 1)
        course_actions = QHBoxLayout()
        preview_course = QPushButton("◉ Aperçu du PDF")
        preview_course.setObjectName("secondaryButton")
        preview_course.clicked.connect(self.preview_selected_course)
        download_course = QPushButton("↓ Télécharger le PDF")
        download_course.setObjectName("secondaryButton")
        download_course.clicked.connect(self.download_selected_course)
        course_actions.addWidget(preview_course)
        course_actions.addWidget(download_course)
        course_actions.addStretch()
        layout.addLayout(course_actions)
        note = QLabel("Les supports sont créés depuis les détails d’une séance, directement dans Images, Audios ou Vidéos.")
        note.setObjectName("sectionSubtitle")
        layout.addWidget(note)
        return page

    def build_media_page(self, kind, title, subtitle, import_label):
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(14)

        head = QHBoxLayout()
        head.addLayout(self.section_heading(title, subtitle))
        head.addStretch()
        button = QPushButton("＋  " + import_label)
        button.setObjectName("primaryButton")
        button.clicked.connect(lambda checked=False, k=kind: self.import_media(k))
        head.addWidget(button)
        refresh = QPushButton("↻")
        refresh.setObjectName("iconButton")
        refresh.setFixedSize(34, 34)
        refresh.setToolTip("Actualiser cette bibliothèque")
        refresh.clicked.connect(lambda checked=False, k=kind: self.populate_media_library(k))
        head.addWidget(refresh)
        layout.addLayout(head)

        splitter = QSplitter(Qt.Horizontal)
        splitter.setObjectName("contentSplitter")
        listing = QListWidget()
        listing.setObjectName("sessionList")
        listing.itemDoubleClicked.connect(self.open_library_media)
        listing.currentItemChanged.connect(
            lambda current, previous, k=kind: self.show_media_session_details(k, current)
        )
        splitter.addWidget(listing)

        detail_panel = QFrame()
        detail_panel.setObjectName("panel")
        detail_layout = QVBoxLayout(detail_panel)
        detail_layout.setContentsMargins(18, 16, 18, 16)
        detail_layout.setSpacing(10)
        detail_header = QHBoxLayout()
        detail_label = QLabel("SÉANCE ASSOCIÉE")
        detail_label.setObjectName("eyebrow")
        detail_header.addWidget(detail_label)
        detail_header.addStretch()
        status = QLabel("Sélectionnez un média")
        status.setObjectName("statusPill")
        detail_header.addWidget(status)
        detail_layout.addLayout(detail_header)

        details = QTextBrowser()
        details.setObjectName("detailsBrowser")
        details.setOpenExternalLinks(True)
        details.setPlaceholderText("Les détails de la séance apparaîtront ici.")
        detail_layout.addWidget(details, 1)

        actions = QHBoxLayout()
        process_btn = QPushButton("✦ Préparer le support de cours")
        process_btn.setObjectName("primaryButton")
        process_btn.setEnabled(False)
        process_btn.clicked.connect(lambda checked=False, k=kind: self.process_media_session(k))
        preview_btn = QPushButton("◉ Aperçu PDF")
        preview_btn.setObjectName("secondaryButton")
        preview_btn.setEnabled(False)
        preview_btn.clicked.connect(lambda checked=False, k=kind: self.preview_media_session_pdf(k))
        download_btn = QPushButton("↓ Télécharger")
        download_btn.setObjectName("secondaryButton")
        download_btn.setEnabled(False)
        download_btn.clicked.connect(lambda checked=False, k=kind: self.download_media_session_pdf(k))
        actions.addWidget(process_btn)
        actions.addWidget(preview_btn)
        actions.addWidget(download_btn)
        detail_layout.addLayout(actions)
        splitter.addWidget(detail_panel)
        splitter.setSizes([360, 760])
        layout.addWidget(splitter, 1)

        setattr(self, f"{kind}_library_list", listing)
        setattr(self, f"{kind}_details", details)
        setattr(self, f"{kind}_status", status)
        setattr(self, f"{kind}_process_btn", process_btn)
        setattr(self, f"{kind}_preview_btn", preview_btn)
        setattr(self, f"{kind}_download_btn", download_btn)
        setattr(self, f"{kind}_current_session_id", None)
        return page

    def media_absolute_path(self, raw):
        path = Path(str(raw or ""))
        return path if path.is_absolute() else (BASE_DIR / path).resolve()

    def populate_media_library(self, kind):
        listing = getattr(self, f"{kind}_library_list", None)
        if listing is None:
            return
        listing.clear()
        try:
            response = requests.get(f"{API}/api/sessions", headers=self.headers(), timeout=12)
            response.raise_for_status()
            for session in response.json().get("sessions", []):
                sid = session.get("id")
                detail = requests.get(f"{API}/api/sessions/{sid}", headers=self.headers(), timeout=12)
                detail.raise_for_status()
                for media in detail.json().get("media", []):
                    if media.get("kind") != kind:
                        continue
                    raw = media.get("path", "")
                    filename = media.get("original_name") or Path(raw).name
                    label = f"{filename}    •    {pretty_date(media.get('received_at'))}    •    Séance {str(sid)[:8]}"
                    item = QListWidgetItem(label)
                    item.setData(Qt.UserRole, raw)
                    item.setData(Qt.UserRole + 1, kind)
                    item.setData(Qt.UserRole + 2, sid)
                    listing.addItem(item)
            if not listing.count():
                listing.addItem("Aucun fichier pour le moment. Utilisez « Importer » pour ajouter votre premier média.")
        except Exception as exc:
            listing.addItem(f"Bibliothèque indisponible : {exc}")

    def show_media_session_details(self, kind, item):
        details = getattr(self, f"{kind}_details")
        status = getattr(self, f"{kind}_status")
        process_btn = getattr(self, f"{kind}_process_btn")
        preview_btn = getattr(self, f"{kind}_preview_btn")
        download_btn = getattr(self, f"{kind}_download_btn")
        if item is None:
            setattr(self, f"{kind}_current_session_id", None)
            details.setHtml("<p>Sélectionnez un média pour afficher sa séance, préparer le support pédagogique et accéder au PDF.</p>")
            status.setText("Aucune sélection")
            process_btn.setEnabled(False)
            preview_btn.setEnabled(False)
            download_btn.setEnabled(False)
            return
        sid = item.data(Qt.UserRole + 2)
        if not sid:
            return
        setattr(self, f"{kind}_current_session_id", sid)
        try:
            response = requests.get(f"{API}/api/sessions/{sid}", headers=self.headers(), timeout=12)
            response.raise_for_status()
            data = response.json()
            session = data.get("session", {})
            media_items = data.get("media", [])
            lesson = data.get("lesson")
            media_html = "".join(
                f"<li><b>{str(m.get('kind','')).upper()}</b> — {Path(str(m.get('path','fichier'))).name}</li>"
                for m in media_items
            ) or "<li>Aucun média associé.</li>"
            lesson_html = (
                f"<h3>Support pédagogique disponible</h3><p>{'Un cours a déjà été préparé pour cette séance.' if lesson else 'Le support n’est pas encore préparé. Lancez le traitement pour générer le cours et son PDF.'}</p>"
            )
            details.setHtml(
                "<div style='color:#E8EEF8;font-family:Segoe UI'>"
                f"<p style='color:#6EAFFF;font-weight:700'>SÉANCE DU {pretty_date(session.get('created_at'))}</p>"
                f"<p>État : <b>{session.get('status','inconnu')}</b></p>"
                f"<p style='color:#91A4C0;font-size:9pt'>Identifiant : {sid}</p>"
                "<hr><h3>Médias de cette séance</h3>"
                f"<ul>{media_html}</ul><hr>{lesson_html}</div>"
            )
            status.setText(str(session.get("status", "PRÊT")).upper())
            process_btn.setEnabled(True)
            preview_btn.setEnabled(bool(lesson))
            download_btn.setEnabled(bool(lesson))
        except Exception as exc:
            details.setPlainText(f"Impossible de charger la séance : {exc}")
            status.setText("Indisponible")
            process_btn.setEnabled(False)
            preview_btn.setEnabled(False)
            download_btn.setEnabled(False)

    def process_media_session(self, kind):
        sid = getattr(self, f"{kind}_current_session_id", None)
        if not sid:
            QMessageBox.information(self, "Sélection requise", "Sélectionnez d’abord un média.")
            return
        self._start_session_processing(sid, getattr(self, f"{kind}_process_btn"), kind)

    def download_media_session_pdf(self, kind):
        sid = getattr(self, f"{kind}_current_session_id", None)
        if not sid:
            return
        try:
            response = requests.get(f"{API}/api/sessions/{sid}/pdf", headers=self.headers(), timeout=45)
            response.raise_for_status()
            target, _ = QFileDialog.getSaveFileName(
                self, "Enregistrer le support PDF",
                str(Path.home() / "Downloads" / f"EduVision_{str(sid)[:8]}.pdf"),
                "Document PDF (*.pdf)"
            )
            if not target:
                return
            if not target.lower().endswith(".pdf"):
                target += ".pdf"
            Path(target).write_bytes(response.content)
            QMessageBox.information(self, "PDF enregistré", f"Le document a été enregistré :\\n{target}")
            QDesktopServices.openUrl(QUrl.fromLocalFile(target))
        except Exception as exc:
            detail = exc.response.text if getattr(exc, "response", None) is not None else str(exc)
            QMessageBox.warning(self, "Téléchargement impossible", detail)

    def import_media(self, kind):
        filters = {
            "image": "Images (*.jpg *.jpeg *.png *.webp)",
            "audio": "Fichiers audio (*.wav *.mp3 *.m4a *.ogg *.webm)",
            "video": "Vidéos (*.mp4 *.mov *.avi *.mkv *.webm)",
        }
        path, _ = QFileDialog.getOpenFileName(self, "Importer un fichier", str(Path.home()), filters[kind])
        if not path:
            return
        try:
            with open(path, "rb") as stream:
                response = requests.post(f"{API}/api/capture/{kind}", headers=self.headers(),
                                         files={"file": (Path(path).name, stream)}, timeout=300)
            response.raise_for_status()
            result = response.json()
            if result.get("status") == "duplicate":
                QMessageBox.information(self, "Fichier déjà présent", "Ce fichier existe déjà. Aucun doublon n’a été ajouté.")
            else:
                QMessageBox.information(self, "Import terminé", "Le fichier a été ajouté à la bibliothèque.")
            self.refresh()
            self.populate_media_library(kind)
        except Exception as exc:
            detail = exc.response.text if getattr(exc, "response", None) is not None else str(exc)
            QMessageBox.warning(self, "Import impossible", detail)

    def open_library_media(self, item):
        if not item or not item.data(Qt.UserRole + 1):
            return
        path = self.media_absolute_path(item.data(Qt.UserRole))
        kind = str(item.data(Qt.UserRole + 1))
        try:
            open_media_viewer(path, kind, self)
        except Exception as exc:
            QMessageBox.warning(self, "Ouverture du média impossible", str(exc))

    def preview_media_session_pdf(self, kind):
        sid = getattr(self, f"{kind}_current_session_id", None)
        if sid:
            self.preview_session_pdf(sid)

    def preview_session_pdf(self, sid):
        temp_path = None
        try:
            response = requests.get(f"{API}/api/sessions/{sid}/pdf?download=0", headers=self.headers(), timeout=45)
            response.raise_for_status()
            with tempfile.NamedTemporaryFile(prefix="eduvision_preview_", suffix=".pdf", delete=False) as tmp:
                tmp.write(response.content)
                temp_path = Path(tmp.name)
            open_pdf_viewer(temp_path, self)
        except Exception as exc:
            QMessageBox.warning(self, "Aperçu PDF indisponible", str(exc))
        finally:
            if temp_path:
                try:
                    temp_path.unlink(missing_ok=True)
                except OSError:
                    pass

    def build_timetable_page(self):
        page = QWidget(); layout = QVBoxLayout(page); layout.setContentsMargins(0,0,0,0); layout.setSpacing(14)
        head = QHBoxLayout(); head.addLayout(self.section_heading("Emploi du temps intelligent", "Importez une photo et vérifiez les séances détectées.")); head.addStretch()
        period_btn=QPushButton("＋ Période / semestre"); period_btn.setObjectName("secondaryButton"); period_btn.clicked.connect(self.create_period); head.addWidget(period_btn)
        self.import_timetable_btn = QPushButton("＋  Importer une photo"); self.import_timetable_btn.setObjectName("primaryButton"); self.import_timetable_btn.clicked.connect(self.import_timetable_photo); head.addWidget(self.import_timetable_btn)
        refresh_btn = QPushButton("Actualiser"); refresh_btn.setObjectName("secondaryButton"); refresh_btn.clicked.connect(self.populate_timetable); head.addWidget(refresh_btn)
        layout.addLayout(head)
        self.timetable_table = QTableWidget(0,5); self.timetable_table.setHorizontalHeaderLabels(["Jour","Matière","Début","Fin","Salle"])
        self.timetable_table.horizontalHeader().setSectionResizeMode(QHeaderView.Stretch); self.timetable_table.setObjectName("dataTable"); self.timetable_table.cellDoubleClicked.connect(self.open_subject_from_timetable); layout.addWidget(self.timetable_table,1)
        note=QLabel("Vérifiez les informations reconnues avant leur ajout au planning."); note.setObjectName("sectionSubtitle"); layout.addWidget(note)
        return page

    def build_history_page(self):
        page=QWidget(); layout=QVBoxLayout(page); layout.setContentsMargins(0,0,0,0); layout.setSpacing(14)
        layout.addLayout(self.section_heading("Historique académique", "Activité, médias et générations PDF enregistrés."))
        self.history_text=QTextBrowser(); self.history_text.setObjectName("detailsBrowser"); layout.addWidget(self.history_text,1)
        actions=QHBoxLayout()
        backup=QPushButton("Créer une sauvegarde ZIP"); backup.setObjectName("secondaryButton"); backup.clicked.connect(self.download_backup); actions.addWidget(backup)
        restore=QPushButton("Restaurer une sauvegarde"); restore.setObjectName("secondaryButton"); restore.clicked.connect(self.restore_backup); actions.addWidget(restore)
        refresh=QPushButton("Actualiser l'historique"); refresh.setObjectName("secondaryButton"); refresh.clicked.connect(self.populate_history); actions.addWidget(refresh)
        layout.addLayout(actions)
        return page

    def build_alerts_page(self):
        page=QWidget(); layout=QVBoxLayout(page); layout.setContentsMargins(0,0,0,0); layout.setSpacing(14)
        layout.addLayout(self.section_heading("Centre de notifications", "Retrouvez les alertes de traitement et les rappels."))
        self.alerts_list=QListWidget(); self.alerts_list.setObjectName("sessionList"); layout.addWidget(self.alerts_list,1)
        btn=QPushButton("Actualiser les alertes"); btn.setObjectName("secondaryButton"); btn.clicked.connect(self.populate_alerts); layout.addWidget(btn,0,Qt.AlignRight)
        return page

    def build_assistant_page(self):
        page = QWidget()
        layout = QVBoxLayout(page)
        layout.setContentsMargins(0, 0, 0, 0)
        layout.setSpacing(14)
        layout.addLayout(self.section_heading(
            "Assistant pédagogique",
            "Un espace de révision qui s’appuie sur vos cours déjà traités."
        ))
        supports_label = QLabel("SUPPORTS PDF DISPONIBLES — double-cliquez pour prévisualiser")
        supports_label.setObjectName("eyebrow")
        layout.addWidget(supports_label)
        self.assistant_courses = QListWidget()
        self.assistant_courses.setObjectName("sessionList")
        self.assistant_courses.setMaximumHeight(112)
        self.assistant_courses.itemDoubleClicked.connect(lambda item: self.preview_session_pdf(item.data(Qt.UserRole)) if item.data(Qt.UserRole) else None)
        layout.addWidget(self.assistant_courses)

        self.assistant_answer = QTextBrowser()
        self.assistant_answer.setObjectName("detailsBrowser")
        self.assistant_answer.setHtml(
            "<h3>Bonjour !</h3><p>Je peux vous aider à expliquer une notion, "
            "résumer un chapitre ou comparer deux concepts à partir de vos supports traités.</p>"
        )
        layout.addWidget(self.assistant_answer, 1)

        self.assistant_question = QPlainTextEdit()
        self.assistant_question.setObjectName("assistantInput")
        self.assistant_question.setPlaceholderText(
            "Écrivez votre question… (ex. : résume les idées principales de mon dernier cours)"
        )
        self.assistant_question.setMaximumHeight(105)
        layout.addWidget(self.assistant_question)

        footer = QHBoxLayout()
        hint = QLabel("Les réponses dépendent des contenus disponibles dans votre bibliothèque.")
        hint.setObjectName("sectionSubtitle")
        footer.addWidget(hint)
        footer.addStretch()
        ask = QPushButton("✦  Envoyer la question")
        ask.setObjectName("primaryButton")
        ask.clicked.connect(self.ask_assistant)
        footer.addWidget(ask)
        layout.addLayout(footer)
        return page

    def ask_assistant(self):
        question=self.assistant_question.toPlainText().strip()
        if not question: return
        self.assistant_answer.setHtml("<p>Recherche dans vos cours en cours...</p>")
        try:
            response=requests.post(f"{API}/api/assistant/ask",headers={**self.headers(),"Content-Type":"application/json"},json={"question":question},timeout=120)
            response.raise_for_status(); answer=response.json().get("answer","")
            self.assistant_answer.setPlainText(answer)
        except Exception as exc:
            detail=exc.response.text if getattr(exc,"response",None) is not None else str(exc)
            self.assistant_answer.setPlainText(f"Assistant indisponible : {detail}")

    def create_period(self):
        name,ok=QInputDialog.getText(self,"Nouvelle période académique","Nom du semestre ou de la période :")
        if not ok or not name.strip(): return
        try:
            response=requests.post(f"{API}/api/periods",headers={**self.headers(),"Content-Type":"application/json"},json={"name":name.strip(),"is_active":True},timeout=15)
            response.raise_for_status(); QMessageBox.information(self,"Période créée",f"La période « {name.strip()} » est maintenant active.")
        except Exception as exc:
            detail=exc.response.text if getattr(exc,"response",None) is not None else str(exc); QMessageBox.warning(self,"Création impossible",detail)

    def import_timetable_photo(self):
        path,_=QFileDialog.getOpenFileName(self,"Choisir la photo de l'emploi du temps","","Images (*.png *.jpg *.jpeg *.webp)")
        if not path: return
        try:
            with open(path,"rb") as stream:
                response=requests.post(f"{API}/api/timetable/import",headers=self.headers(),files={"file":(Path(path).name,stream)},timeout=120)
            response.raise_for_status(); result=response.json(); extraction=result.get("extraction",{}); entries=extraction.get("entries",[])
            if not entries:
                QMessageBox.information(self,"Analyse terminée","Aucune séance lisible n'a été extraite. Essayez une photo plus nette."); return
            preview="\n".join(f"{e.get('subject')} — jour {e.get('weekday')} — {e.get('start_time')} à {e.get('end_time')}" for e in entries)
            answer=QMessageBox.question(self,"Vérifier l'emploi du temps",f"Les outils ont détecté {len(entries)} séance(s) :\n\n{preview}\n\nConfirmer l'ajout au planning ?",QMessageBox.Yes|QMessageBox.No)
            if answer==QMessageBox.Yes:
                confirm=requests.post(f"{API}/api/timetable/import/{result['import_id']}/confirm",headers={**self.headers(),"Content-Type":"application/json"},json={"entries":entries},timeout=30); confirm.raise_for_status()
                QMessageBox.information(self,"Planning importé","Les séances ont été ajoutées."); self.populate_timetable()
        except Exception as exc:
            detail=exc.response.text if getattr(exc,"response",None) is not None else str(exc)
            QMessageBox.warning(self,"Import impossible",detail)

    def populate_timetable(self):
        if not hasattr(self,"timetable_table"): return
        try:
            response=requests.get(f"{API}/api/timetable",headers=self.headers(),timeout=10); response.raise_for_status(); entries=response.json().get("entries",[])
            days=["Lundi","Mardi","Mercredi","Jeudi","Vendredi","Samedi","Dimanche"]
            self.timetable_table.setRowCount(len(entries))
            for r,e in enumerate(entries):
                values=[days[int(e.get("weekday",0))],e.get("subject_name",""),e.get("start_time",""),e.get("end_time",""),e.get("room") or "—"]
                for col,value in enumerate(values): self.timetable_table.setItem(r,col,QTableWidgetItem(str(value)))
                self.timetable_table.item(r,1).setData(Qt.UserRole,e.get("subject_id"))
        except Exception as exc: self.timetable_table.setRowCount(0)

    def open_subject_from_timetable(self, row, column):
        cell=self.timetable_table.item(row,1)
        if not cell: return
        subject_id=cell.data(Qt.UserRole)
        if not subject_id: return
        try:
            response=requests.get(f"{API}/api/subjects/{subject_id}/sessions",headers=self.headers(),timeout=15); response.raise_for_status(); data=response.json()
            dialog=QDialog(self); dialog.setWindowTitle(f"Matière — {data.get('subject',{}).get('name','Cours')}"); dialog.resize(760,560)
            layout=QVBoxLayout(dialog); heading=QLabel(data.get('subject',{}).get('name','Matière')); heading.setObjectName("sectionTitle"); layout.addWidget(heading)
            listing=QListWidget(); listing.setObjectName("sessionList"); layout.addWidget(listing,1)
            for session in data.get("sessions",[]):
                if session.get("pdf_path"):
                    item=QListWidgetItem(f"PDF du cours · {pretty_date(session.get('generated_at'))}"); item.setData(Qt.UserRole,session["pdf_path"]); item.setData(Qt.UserRole + 1, "pdf"); listing.addItem(item)
            for media in data.get("media",[]):
                path=media.get("path",""); item=QListWidgetItem(f"{str(media.get('kind','media')).upper()} · {Path(path).name} · {pretty_date(media.get('received_at'))}"); item.setData(Qt.UserRole,self.media_absolute_path(path)); item.setData(Qt.UserRole + 1, media.get("kind")); listing.addItem(item)
            listing.itemDoubleClicked.connect(self.open_media_path_item)
            dialog.exec()
        except Exception as exc:
            QMessageBox.warning(self,"Matière indisponible",str(exc))

    def download_backup(self):
        try:
            response=requests.post(f"{API}/api/backup",headers=self.headers(),timeout=120); response.raise_for_status()
            target=Path.home()/"Downloads"/f"EduVision_backup_{datetime.now().strftime('%Y%m%d_%H%M%S')}.zip"; target.parent.mkdir(parents=True,exist_ok=True); target.write_bytes(response.content)
            QMessageBox.information(self,"Sauvegarde créée",f"Archive enregistrée :\n{target}")
        except Exception as exc: QMessageBox.warning(self,"Sauvegarde impossible",str(exc))

    def restore_backup(self):
        path,_=QFileDialog.getOpenFileName(self,"Choisir une sauvegarde EduVision","","Archives ZIP (*.zip)")
        if not path: return
        answer=QMessageBox.warning(self,"Confirmer la restauration","La restauration remplacera la base et les médias actuels. Créez une sauvegarde avant de continuer. Voulez-vous poursuivre ?",QMessageBox.Yes|QMessageBox.No)
        if answer!=QMessageBox.Yes: return
        try:
            with open(path,"rb") as stream:
                response=requests.post(f"{API}/api/backup/restore",headers=self.headers(),files={"file":(Path(path).name,stream)},timeout=180)
            response.raise_for_status(); QMessageBox.information(self,"Restauration terminée","Les données ont été restaurées. Redémarrez le serveur et le Desktop.")
        except Exception as exc:
            detail=exc.response.text if getattr(exc,"response",None) is not None else str(exc); QMessageBox.warning(self,"Restauration impossible",detail)

    def populate_history(self):
        try:
            response=requests.get(f"{API}/api/history",headers=self.headers(),timeout=10); response.raise_for_status(); data=response.json(); stats=data.get("stats",{})
            html=("<h2>Statistiques globales</h2><ul>"+"".join(f"<li><b>{label}</b> : {stats.get(key,0) or 0}</li>" for key,label in [("sessions","Séances"),("media","Médias"),("images","Images"),("audios","Audios"),("videos","Vidéos"),("pdfs","PDF générés")])+"</ul><h2>Activité récente</h2>")
            for event in data.get("events",[]): html+=f"<p><b>{event.get('event_type')}</b> — {event.get('created_at')}<br>{event.get('details') or ''}</p>"
            self.history_text.setHtml(html)
        except Exception as exc: self.history_text.setHtml(f"<p>Historique indisponible : {exc}</p>")

    def populate_alerts(self):
        try:
            response=requests.get(f"{API}/api/alerts",headers=self.headers(),timeout=10); response.raise_for_status(); alerts=response.json().get("alerts",[])
            self.alerts_list.clear()
            for alert in alerts:
                mark="●" if not alert.get("is_read") else "○"
                item=QListWidgetItem(f"{mark}  {alert.get('title')}\n     {alert.get('message')}\n     {pretty_date(alert.get('created_at'))}")
                item.setData(Qt.UserRole,alert.get("id")); self.alerts_list.addItem(item)
        except Exception as exc:
            self.alerts_list.clear(); self.alerts_list.addItem(f"Alertes indisponibles : {exc}")

    def run_global_search(self):
        query=self.global_search.text().strip()
        if len(query)<2: return
        try:
            response=requests.get(f"{API}/api/search",params={"q":query},headers=self.headers(),timeout=15); response.raise_for_status(); results=response.json().get("results",[])
            text="\n\n".join(f"{r.get('title')} — {pretty_date(r.get('created_at'))}\n{r.get('snippet')}\nID: {r.get('session_id')}" for r in results)
            QMessageBox.information(self,"Résultats de recherche",text or "Aucun résultat trouvé.")
        except Exception as exc: QMessageBox.warning(self,"Recherche impossible",str(exc))

    def show_page(self, index):
        self.pages.setCurrentIndex(index)
        titles = ["Vue d'ensemble", "Mes cours", "Images", "Audios", "Vidéos",
                  "Emploi du temps", "Assistant pédagogique"]
        self.page_title.setText(titles[index])
        buttons = [self.nav_overview, self.nav_courses, self.nav_images, self.nav_audio,
                   self.nav_videos, self.nav_timetable, self.nav_assistant]
        for i, button in enumerate(buttons):
            button.setObjectName("navActive" if i == index else "navButton")
            button.style().unpolish(button)
            button.style().polish(button)
        if index == 1:
            self.populate_courses()
        elif index == 2:
            self.populate_media_library("image")
        elif index == 3:
            self.populate_media_library("audio")
        elif index == 4:
            self.populate_media_library("video")
        elif index == 5:
            self.populate_timetable()

    def open_history_dialog(self):
        dialog = QDialog(self)
        dialog.setWindowTitle("Historique académique")
        dialog.resize(760, 560)
        dialog.setStyleSheet(self.styleSheet())
        layout = QVBoxLayout(dialog)
        title = QLabel("Historique et sauvegardes")
        title.setObjectName("sectionTitle")
        layout.addWidget(title)
        self.history_text = QTextBrowser()
        self.history_text.setObjectName("detailsBrowser")
        layout.addWidget(self.history_text, 1)
        actions = QHBoxLayout()
        backup = QPushButton("Créer une sauvegarde ZIP")
        backup.setObjectName("secondaryButton")
        backup.clicked.connect(self.download_backup)
        restore = QPushButton("Restaurer une sauvegarde")
        restore.setObjectName("secondaryButton")
        restore.clicked.connect(self.restore_backup)
        refresh = QPushButton("↻")
        refresh.setObjectName("iconButton")
        refresh.setFixedSize(34, 34)
        refresh.setToolTip("Actualiser l’historique")
        refresh.clicked.connect(self.populate_history)
        actions.addWidget(backup)
        actions.addWidget(restore)
        actions.addStretch()
        actions.addWidget(refresh)
        layout.addLayout(actions)
        self.populate_history()
        dialog.exec()

    def apply_styles(self):
        self.setStyleSheet(f"""
            QMainWindow, QWidget {{ background: {BG}; color: {WHITE}; font-family: 'Segoe UI'; font-size: 10pt; }}
            #sidebar {{ background: #070B14; border-right: 1px solid #1D2B42; }}
            #brandMark {{ background: {RED}; color: #07110B; border-radius: 13px; font-size: 24px; font-weight: 900; min-width: 43px; max-width: 43px; min-height: 43px; max-height: 43px; qproperty-alignment: AlignCenter; }}
            #brandName {{ color: #F5F8F6; font-size: 19px; font-weight: 800; }} #brandSub {{ color: #78837D; font-size: 8px; letter-spacing: 2px; }}
            #navCaption {{ color: #68736D; font-size: 9px; font-weight: 700; letter-spacing: 1px; margin-bottom: 7px; }}
            #navButton, #navActive {{ text-align:left; border:0; border-radius:12px; padding:0 13px; font-weight:600; min-height:44px; }}
            #navButton {{ color:#AAB4AE; background:transparent; }} #navButton:hover {{ background:#17263E; color:white; }}
            #navActive {{ color:#07110B; background:{RED}; }}
            #helpCard {{ background:#101D35; border:1px solid #263A58; border-radius:16px; }} #helpTitle {{ color:#F3F7F4; font-weight:700; }} #helpDesc {{ color:#A6B0AA; font-size:9pt; }} #sideVersion {{ color:#59635D; font-size:8px; margin-top:13px; }}
            #mainArea {{ background:{BG}; }} #eyebrow {{ color:#9AA79F; font-size:9px; font-weight:800; letter-spacing:1.5px; }} #pageTitle {{ font-size:27px; font-weight:800; color:#F5F8F6; }}
            #connectionBadge {{ color:#6BE49A; background:#14251D; border:1px solid #294A38; border-radius:10px; padding:5px 8px; font-size:8pt; }}
            #iconButton {{ background:#15243A; color:#DCE8F8; border:1px solid #2B4163; border-radius:10px; font-size:15px; font-weight:700; padding:3px; }}
            #iconButton:hover {{ background:#203A5D; border:1px solid {RED}; color:white; }}
            #hero {{ background:#171E1B; border:1px solid #2B3730; border-radius:18px; }} #heroKicker {{ color:{RED}; font-size:9px; font-weight:800; letter-spacing:1.4px; }} #heroTitle {{ color:white; font-size:25px; font-weight:800; }} #heroDesc {{ color:#B3BDB6; font-size:10pt; }} #heroSymbol {{ color:{RED}; font-size:65px; padding:0 22px; }}
            #statCard, #panel {{ background:#111D30; border:1px solid #263A58; border-radius:16px; }} #statLabel {{ color:#93A098; font-size:9px; font-weight:700; letter-spacing:1px; }} #statValue {{ color:#F5F8F6; font-size:27px; font-weight:800; }}
            #sectionTitle {{ color:#F4F7F5; font-size:16px; font-weight:800; }} #sectionSubtitle {{ color:#9AA69E; font-size:9pt; }} #featureText {{ color:#DCE3DE; font-size:10pt; }}
            #sessionList {{ background:transparent; border:0; outline:0; }} #sessionList::item {{ background:#111D30; border:1px solid #263A58; border-radius:11px; padding:13px; margin:4px 0; color:#E9EFEB; }} #sessionList::item:selected {{ background:#18345A; border:1px solid {RED}; color:white; }} #sessionList::item:hover {{ border:1px solid #397FD6; }}
            #detailsBrowser {{ border:1px solid #263A58; background:#0D1728; color:#E7EEE9; border-radius:12px; padding:12px; }} #statusPill {{ color:#08120B; background:{RED}; border-radius:12px; padding:6px 10px; font-size:9px; font-weight:800; }}
            QLineEdit, QPlainTextEdit {{ background:#0D1728; color:#F4F7F5; border:1px solid #2B4163; border-radius:12px; padding:10px 12px; selection-background-color:#286FD0; }}
            QLineEdit:focus, QPlainTextEdit:focus {{ border:1px solid {RED}; }}
            #primaryButton {{ background:{RED}; color:#07110B; border:0; border-radius:11px; padding:12px 16px; font-weight:800; }} #primaryButton:hover {{ background:#6EACFF; }} #primaryButton:disabled {{ background:#36547A; color:#9CAFA2; }}
            #secondaryButton {{ background:#15243A; color:#EAF0EC; border:1px solid #2B4163; border-radius:11px; padding:11px 15px; font-weight:700; }} #secondaryButton:hover {{ border:1px solid {RED}; color:{RED}; }} #textButton {{ background:transparent; border:0; color:{RED}; font-weight:700; }}
            QTableWidget {{ background:#151C18; alternate-background-color:#1B241F; color:#EAF0EC; border:1px solid #2D3932; border-radius:12px; gridline-color:#263A58; }} QHeaderView::section {{ background:#1B2D48; color:#C9D4CC; border:0; padding:9px; font-weight:700; }}
            QSplitter::handle {{ background:transparent; width:10px; }} QMessageBox {{ background:#151C18; color:#F3F7F4; }}
        """)
        if self.theme == "light":
            self.setStyleSheet(self.styleSheet() + """
                QMainWindow, QWidget { background:#F3F6FB; color:#172033; }
                #sidebar { background:#FFFFFF; border-right:1px solid #DCE3EE; }
                #brandName, #pageTitle, #heroTitle, #sectionTitle, #statValue { color:#172033; }
                #brandSub, #navCaption, #eyebrow, #sectionSubtitle, #statLabel, #sideVersion { color:#64748B; }
                #navButton { color:#475569; } #navButton:hover { background:#E8EFF9; color:#1E293B; }
                #navActive { color:#FFFFFF; background:#2878D8; }
                #mainArea { background:#F3F6FB; }
                #hero, #statCard, #panel { background:#FFFFFF; border:1px solid #DCE3EE; }
                #heroDesc, #featureText { color:#475569; }
                #sessionList::item { background:#FFFFFF; border:1px solid #E1E7F0; color:#263449; }
                #sessionList::item:selected { background:#E4F0FF; color:#153A67; border:1px solid #438DE5; }
                #detailsBrowser { background:#FFFFFF; color:#263449; border:1px solid #DCE3EE; }
                QLineEdit, QPlainTextEdit, #assistantInput { background:#FFFFFF; color:#172033; border:1px solid #CBD5E1; }
                #secondaryButton, #iconButton { background:#FFFFFF; color:#334155; border:1px solid #CBD5E1; }
                QTableWidget { background:#FFFFFF; alternate-background-color:#F1F5F9; color:#172033; border:1px solid #DCE3EE; gridline-color:#DCE3EE; }
                QHeaderView::section { background:#E8EEF6; color:#334155; }
                QMessageBox { background:#FFFFFF; color:#172033; }
            """)

    def toggle_theme(self):
        self.theme = "light" if self.theme == "dark" else "dark"
        self.settings.setValue("theme", self.theme)
        self.theme_btn.setText("☀" if self.theme == "dark" else "☾")
        self.apply_styles()

    def headers(self):
        return {"X-API-Token": TOKEN} if TOKEN else {}

    def selected(self):
        row = self.session_list.currentRow()
        visible = self.visible_sessions()
        return visible[row] if 0 <= row < len(visible) else None

    def visible_sessions(self):
        if not hasattr(self, "search"):
            return self.sessions
        query = self.search.text().strip().lower()
        if not query:
            return self.sessions
        return [
            s for s in self.sessions
            if query in str(s.get("id", "")).lower()
            or query in str(s.get("created_at", "")).lower()
            or query in str(s.get("status", "")).lower()
        ]

    def refresh(self):
        try:
            response = requests.get(f"{API}/api/sessions", headers=self.headers(), timeout=8)
            response.raise_for_status()
            self.sessions = response.json().get("sessions", [])
            self.connection_badge.setText("● Connecté")
            self.connection_badge.setStyleSheet("color:#6BE49A; background:#17271D; border:1px solid #31563D; border-radius:10px; padding:5px 8px;")
            self.update_stats()
            self.populate_overview()
            if hasattr(self, "session_list"):
                self.populate_session_list()
            if hasattr(self, "courses_list"):
                self.populate_courses()
        except Exception as exc:
            self.connection_badge.setText("● Hors ligne")
            self.connection_badge.setStyleSheet("color:#FF9A83; background:#2A1B18; border:1px solid #654036; border-radius:10px; padding:5px 8px;")
            self.connection_badge.setToolTip(f"Serveur indisponible : {exc}")

    def update_stats(self):
        total = len(self.sessions)
        media = sum(int(s.get("media_count", 0) or 0) for s in self.sessions)
        processed = sum(1 for s in self.sessions if str(s.get("status", "")).lower() in ("processed", "completed", "done", "ready"))
        self.stat_sessions.set_value(total)
        self.stat_media.set_value(media)
        self.stat_processed.set_value(processed)
        self.stat_pending.set_value(max(0, total - processed))

    def session_title(self, item):
        return (
            f"{pretty_date(item.get('created_at'))}\n"
            f"{item.get('media_count', 0)} média(s)   •   {item.get('status', 'inconnu')}"
        )

    def populate_overview(self):
        self.overview_list.clear()
        for session in self.sessions[:6]:
            entry = QListWidgetItem(self.session_title(session))
            entry.setData(Qt.UserRole, session.get("id"))
            self.overview_list.addItem(entry)
        if not self.sessions:
            self.overview_list.addItem("Aucune séance pour le moment.")

    def select_overview_session(self, row):
        if row < 0 or row >= min(6, len(self.sessions)):
            return
        sid = self.sessions[row].get("id")
        try:
            response = requests.get(f"{API}/api/sessions/{sid}", headers=self.headers(), timeout=8)
            response.raise_for_status()
            media = response.json().get("media", [])
            kind = next((m.get("kind") for m in media if m.get("kind") in ("image", "audio", "video")), "image")
            page_index = {"image": 2, "audio": 3, "video": 4}[kind]
            self.show_page(page_index)
            listing = getattr(self, f"{kind}_library_list")
            for i in range(listing.count()):
                if listing.item(i).data(Qt.UserRole + 2) == sid:
                    listing.setCurrentRow(i)
                    break
        except Exception as exc:
            QMessageBox.warning(self, "Séance indisponible", str(exc))

    def populate_session_list(self):
        self.session_list.clear()
        for session in self.visible_sessions():
            entry = QListWidgetItem(self.session_title(session))
            entry.setData(Qt.UserRole, session.get("id"))
            self.session_list.addItem(entry)
        if self.session_list.count():
            self.session_list.setCurrentRow(0)
        else:
            self.details.setHtml("<h3>Aucune séance trouvée</h3><p>Essayez une autre recherche ou actualisez la liste.</p>")

    def filter_sessions(self):
        self.populate_session_list()

    def show_details(self, row):
        visible = self.visible_sessions()
        if row < 0 or row >= len(visible):
            return
        session = visible[row]
        sid = session.get("id")
        try:
            response = requests.get(f"{API}/api/sessions/{sid}", headers=self.headers(), timeout=8)
            response.raise_for_status()
            data = response.json()
            session_data = data.get("session", {})
            media_items = data.get("media", [])
            lesson = data.get("lesson")
            self.current_session_data = data
            self.detail_status.setText(str(session_data.get("status", "INCONNU")).upper())

            media_html = ""
            self.media_list.clear()
            for media in media_items:
                kind = str(media.get("kind", "média")).upper()
                name = Path(str(media.get("path", "fichier"))).name
                media_item = QListWidgetItem(f"{kind}  ·  {name}  ·  {pretty_date(media.get('received_at'))}")
                media_item.setData(Qt.UserRole, str(media.get("path", "")))
                media_item.setData(Qt.UserRole + 1, str(media.get("kind", "")))
                self.media_list.addItem(media_item)
                media_html += (
                    "<div style='background:#1B241F;border:1px solid #354239;"
                    "border-radius:8px;padding:10px;margin:6px 0;'>"
                    f"<b>{kind}</b> &nbsp; {name}<br>"
                    f"<span style='color:#9AA69E;font-size:9pt'>{pretty_date(media.get('received_at'))}</span>"
                    "</div>"
                )
            if not media_html:
                media_html = "<p style='color:#888'>Aucun média associé à cette séance.</p>"

            if lesson:
                lesson_html = (
                    "<h3 style='color:#171719'>Cours généré</h3>"
                    f"<p>{lesson.get('lesson_text', 'Aucun texte de cours.')}</p>"
                    "<h3 style='color:#171719'>Texte du tableau</h3>"
                    f"<p>{lesson.get('board_text', 'Aucun texte extrait.')}</p>"
                    "<h3 style='color:#171719'>Transcription audio</h3>"
                    f"<p>{lesson.get('transcript', 'Aucune transcription.')}</p>"
                )
            else:
                lesson_html = "<p style='color:#888'>Aucun cours généré pour cette séance. Lancez le traitement automatique pour créer votre support.</p>"

            html = f"""
            <div style='font-family:Segoe UI;color:#222'>
              <div style='color:{RED};font-size:9pt;font-weight:700'>IDENTIFIANT DE SÉANCE</div>
              <p style='font-size:9pt;color:#777;word-break:break-all'>{sid}</p>
              <h2 style='margin-bottom:4px'>{pretty_date(session_data.get('created_at'))}</h2>
              <p style='color:#777'>État : <b>{session_data.get('status', 'inconnu')}</b></p>
              <hr style='border:0;border-top:1px solid #354239'>
              <h3>Médias capturés ({len(media_items)})</h3>
              {media_html}
              <hr style='border:0;border-top:1px solid #354239'>
              {lesson_html}
            </div>
            """
            self.details.setHtml(html)
            self.process_btn.setEnabled(True)
            self.download_btn.setEnabled(bool(lesson))
        except Exception as exc:
            self.details.setHtml(f"<p style='color:{RED}'>Impossible de charger la séance : {exc}</p>")
            self.download_btn.setEnabled(False)

    def open_media_path_item(self, item):
        if not item:
            return
        raw = item.data(Qt.UserRole)
        kind = item.data(Qt.UserRole + 1)
        path = self.media_absolute_path(raw)
        try:
            if kind == "pdf" or path.suffix.lower() == ".pdf":
                open_pdf_viewer(path, self)
                return
            if not kind:
                suffix = path.suffix.lower()
                kind = "image" if suffix in {".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif"} else ("video" if suffix in {".mp4", ".mov", ".avi", ".mkv", ".webm"} else "audio")
            open_media_viewer(path, str(kind), self)
        except Exception as exc:
            QMessageBox.warning(self, "Ouverture du média impossible", str(exc))

    def open_selected_media(self, item):
        self.open_media_path_item(item)

    def process_selected(self):
        item = self.selected()
        if not item:
            QMessageBox.information(self, "Sélection requise", "Sélectionnez une séance.")
            return
        self._start_session_processing(item["id"], self.process_btn, None)

    def _start_session_processing(self, sid, button, kind=None):
        if getattr(self, "_process_worker", None) and self._process_worker.isRunning():
            QMessageBox.information(self, "Traitement en cours", "Une autre séance est déjà en cours de traitement.")
            return
        self._processing_button = button
        self._processing_kind = kind
        button.setEnabled(False)
        button.setText("Préparation en cours…")
        self._process_worker = SessionProcessWorker(sid, self.headers(), API)
        self._process_worker.succeeded.connect(self._on_session_processed)
        self._process_worker.failed.connect(self._on_session_process_failed)
        self._process_worker.finished.connect(self._on_session_process_finished)
        self._process_worker.start()

    def _on_session_processed(self, message):
        QMessageBox.information(self, "Préparation terminée", message)
        self.refresh()
        if self._processing_kind:
            self.populate_media_library(self._processing_kind)

    def _on_session_process_failed(self, detail):
        QMessageBox.critical(self, "Erreur de préparation", detail)

    def _on_session_process_finished(self):
        button = getattr(self, "_processing_button", None)
        if button:
            button.setText("✦ Préparer le support de cours" if button is not getattr(self, "process_btn", None) else "✦  Préparer le support de cours")
            button.setEnabled(True)
        self._process_worker = None

    def download_pdf(self):
        item = self.selected()
        if not item:
            QMessageBox.information(self, "Sélection requise", "Sélectionnez une séance.")
            return
        try:
            response = requests.get(
                f"{API}/api/sessions/{item['id']}/pdf",
                headers=self.headers(), timeout=30
            )
            response.raise_for_status()
            target = Path.home() / "Downloads" / f"EduVision_{item['id']}.pdf"
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(response.content)
            QDesktopServices.openUrl(QUrl.fromLocalFile(str(target)))
            QMessageBox.information(self, "PDF téléchargé", f"Fichier enregistré :\n{target}")
        except Exception as exc:
            QMessageBox.warning(self, "PDF indisponible", str(exc))

    def preview_selected_course(self):
        item = self.courses_list.currentItem() if hasattr(self, "courses_list") else None
        if item and item.data(Qt.UserRole):
            self.preview_session_pdf(item.data(Qt.UserRole))

    def download_selected_course(self):
        item = self.courses_list.currentItem() if hasattr(self, "courses_list") else None
        if item and item.data(Qt.UserRole):
            self.download_session_pdf(item.data(Qt.UserRole))

    def download_session_pdf(self, sid):
        try:
            response = requests.get(f"{API}/api/sessions/{sid}/pdf", headers=self.headers(), timeout=45)
            response.raise_for_status()
            target, _ = QFileDialog.getSaveFileName(self, "Enregistrer le support PDF", str(Path.home() / "Downloads" / f"EduVision_{str(sid)[:8]}.pdf"), "Document PDF (*.pdf)")
            if not target:
                return
            if not target.lower().endswith(".pdf"):
                target += ".pdf"
            Path(target).parent.mkdir(parents=True, exist_ok=True)
            Path(target).write_bytes(response.content)
            QMessageBox.information(self, "PDF enregistré", f"Document enregistré :\n{target}")
        except Exception as exc:
            QMessageBox.warning(self, "Téléchargement impossible", str(exc))

    def populate_courses(self):
        if not hasattr(self, "courses_list"):
            return
        self.courses_list.clear()
        found = 0
        for session in self.sessions:
            sid = session.get("id")
            try:
                response = requests.get(f"{API}/api/sessions/{sid}", headers=self.headers(), timeout=5)
                response.raise_for_status()
                data = response.json()
                if data.get("lesson"):
                    found += 1
                    lesson_item = QListWidgetItem(
                        f"✦  Cours de la séance du {pretty_date(data.get('session', {}).get('created_at'))}\n"
                        f"     {session.get('media_count', 0)} média(s)  •  {sid}"
                    )
                    lesson_item.setData(Qt.UserRole, sid)
                    self.courses_list.addItem(lesson_item)
            except Exception:
                continue
        if found == 0:
            self.courses_list.addItem("Aucun cours généré pour le moment.")
        self.populate_assistant_courses()

    def populate_assistant_courses(self):
        if not hasattr(self, "assistant_courses") or not hasattr(self, "courses_list"):
            return
        self.assistant_courses.clear()
        for index in range(self.courses_list.count()):
            source = self.courses_list.item(index)
            clone = QListWidgetItem(source.text())
            clone.setData(Qt.UserRole, source.data(Qt.UserRole))
            self.assistant_courses.addItem(clone)


if __name__ == "__main__":
    ensure_backend_started()
    app = QApplication(sys.argv)
    app.setFont(QFont("Segoe UI", 10))
    window = Dashboard()
    window.show()
    sys.exit(app.exec())
