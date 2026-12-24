"""Integrated image, audio, video and PDF viewers for EduVision AI."""
from pathlib import Path

from PySide6.QtCore import Qt, QTimer, QUrl
from PySide6.QtGui import QPixmap
from PySide6.QtWidgets import (
    QDialog, QVBoxLayout, QHBoxLayout, QLabel, QPushButton, QSlider,
    QScrollArea, QWidget, QMessageBox, QSizePolicy
)


class ImageViewerDialog(QDialog):
    def __init__(self, path, parent=None):
        super().__init__(parent)
        self.path = Path(path)
        self.setWindowTitle(self.path.name)
        self.resize(1000, 720)
        self.scale = 1.0
        root = QVBoxLayout(self)
        bar = QHBoxLayout()
        for label, factor in (("−", 0.8), ("100 %", None), ("+", 1.25)):
            btn = QPushButton(label)
            btn.clicked.connect(lambda checked=False, f=factor: self.set_scale(f))
            bar.addWidget(btn)
        fit = QPushButton("Ajuster à la fenêtre")
        fit.clicked.connect(self.fit_image)
        bar.addWidget(fit)
        bar.addStretch()
        root.addLayout(bar)
        self.scroll = QScrollArea()
        self.scroll.setWidgetResizable(True)
        self.image = QLabel(alignment=Qt.AlignCenter)
        self.pixmap = QPixmap(str(self.path))
        if self.pixmap.isNull():
            raise ValueError("Format d’image illisible ou fichier endommagé.")
        self.image.setPixmap(self.pixmap)
        self.scroll.setWidget(self.image)
        root.addWidget(self.scroll, 1)
        self.fit_image()

    def set_scale(self, factor):
        if factor is None:
            self.scale = 1.0
        else:
            self.scale = max(0.1, min(8.0, self.scale * factor))
        self.image.resize(self.pixmap.size() * self.scale)
        self.image.setPixmap(self.pixmap.scaled(self.pixmap.size() * self.scale, Qt.KeepAspectRatio, Qt.SmoothTransformation))

    def fit_image(self):
        viewport = self.scroll.viewport().size()
        scaled = self.pixmap.scaled(viewport, Qt.KeepAspectRatio, Qt.SmoothTransformation)
        self.image.setPixmap(scaled)
        self.image.resize(scaled.size())


class MediaPlayerDialog(QDialog):
    def __init__(self, path, kind, parent=None):
        super().__init__(parent)
        from PySide6.QtMultimedia import QAudioOutput, QMediaPlayer
        from PySide6.QtMultimediaWidgets import QVideoWidget
        self.path = Path(path)
        self.kind = kind
        self.setWindowTitle(self.path.name)
        self.resize(900, 620 if kind == "video" else 220)
        root = QVBoxLayout(self)
        self.player = QMediaPlayer(self)
        self.audio = QAudioOutput(self)
        self.player.setAudioOutput(self.audio)
        if kind == "video":
            self.video = QVideoWidget()
            self.video.setMinimumHeight(360)
            self.player.setVideoOutput(self.video)
            root.addWidget(self.video, 1)
        else:
            title = QLabel(self.path.name)
            title.setAlignment(Qt.AlignCenter)
            title.setWordWrap(True)
            root.addWidget(title, 1)
        self.seek = QSlider(Qt.Horizontal)
        self.seek.setRange(0, 0)
        self.seek.sliderMoved.connect(self.player.setPosition)
        root.addWidget(self.seek)
        controls = QHBoxLayout()
        self.play = QPushButton("▶ Lire")
        self.play.clicked.connect(self.toggle_play)
        stop = QPushButton("■ Arrêter")
        stop.clicked.connect(self.player.stop)
        controls.addWidget(self.play)
        controls.addWidget(stop)
        controls.addWidget(QLabel("Volume"))
        volume = QSlider(Qt.Horizontal)
        volume.setRange(0, 100)
        volume.setValue(70)
        volume.setMaximumWidth(150)
        self.audio.setVolume(0.7)
        volume.valueChanged.connect(lambda v: self.audio.setVolume(v / 100))
        controls.addWidget(volume)
        controls.addStretch()
        root.addLayout(controls)
        self.player.positionChanged.connect(self.seek.setValue)
        self.player.durationChanged.connect(lambda d: self.seek.setRange(0, d))
        self.player.playbackStateChanged.connect(lambda s: self.play.setText("⏸ Pause" if s == QMediaPlayer.PlayingState else "▶ Lire"))
        self.player.setSource(QUrl.fromLocalFile(str(self.path.resolve())))

    def toggle_play(self):
        from PySide6.QtMultimedia import QMediaPlayer
        if self.player.playbackState() == QMediaPlayer.PlayingState:
            self.player.pause()
        else:
            self.player.play()

    def closeEvent(self, event):
        self.player.stop()
        super().closeEvent(event)


class PdfViewerDialog(QDialog):
    def __init__(self, path, parent=None):
        super().__init__(parent)
        from PySide6.QtPdf import QPdfDocument
        from PySide6.QtPdfWidgets import QPdfView
        self.setWindowTitle(Path(path).name)
        self.resize(1000, 760)
        root = QVBoxLayout(self)
        self.document = QPdfDocument(self)
        self.document.load(str(Path(path).resolve()))
        if self.document.status() == QPdfDocument.Status.Error:
            raise ValueError("Impossible de lire ce document PDF.")
        self.view = QPdfView()
        self.view.setDocument(self.document)
        self.view.setPageMode(QPdfView.PageMode.MultiPage)
        self.view.setZoomMode(QPdfView.ZoomMode.FitToWidth)
        root.addWidget(self.view, 1)


def open_media_viewer(path, kind, parent=None):
    path = Path(path)
    if not path.is_file():
        raise FileNotFoundError(f"Fichier introuvable : {path}")
    if kind == "image":
        dialog = ImageViewerDialog(path, parent)
    elif kind in ("audio", "video"):
        dialog = MediaPlayerDialog(path, kind, parent)
    else:
        raise ValueError(f"Type de média non pris en charge : {kind}")
    dialog.exec()


def show_live_media(path, kind, parent=None):
    """Ouvre un média sans bloquer l'application, au premier plan ; un audio démarre aussitôt."""
    path = Path(path)
    if not path.is_file():
        raise FileNotFoundError(f"Fichier introuvable : {path}")
    dialog = ImageViewerDialog(path, parent) if kind == "image" else MediaPlayerDialog(path, kind, parent)
    dialog.setAttribute(Qt.WA_DeleteOnClose)
    dialog.setWindowFlag(Qt.WindowStaysOnTopHint, True)   # visible par-dessus le navigateur (Wokwi)
    dialog.show()
    dialog.raise_()
    if kind == "image":
        QTimer.singleShot(0, dialog, dialog.fit_image)
    else:
        dialog.player.play()
    return dialog


def open_pdf_viewer(path, parent=None):
    path = Path(path)
    if not path.is_file():
        raise FileNotFoundError(f"PDF introuvable : {path}")
    dialog = PdfViewerDialog(path, parent)
    dialog.exec()
