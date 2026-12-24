"""EduVision desktop window: starts the local server and shows the application."""
import os
import socket
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
# Recording must go on while the window is minimised or covered.
os.environ["QTWEBENGINE_CHROMIUM_FLAGS"] = " ".join(filter(None, (
    os.environ.get("QTWEBENGINE_CHROMIUM_FLAGS", ""),
    "--disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows")))

import requests  # noqa: E402
from PySide6.QtCore import QSettings, QStandardPaths, Qt, QThread, QUrl, Signal  # noqa: E402
from PySide6.QtGui import QDesktopServices, QIcon  # noqa: E402
from PySide6.QtNetwork import QLocalServer, QLocalSocket  # noqa: E402
from PySide6.QtWebEngineCore import QWebEnginePage, QWebEnginePermission, QWebEngineProfile, QWebEngineSettings  # noqa: E402
from PySide6.QtWebEngineWidgets import QWebEngineView  # noqa: E402
from PySide6.QtWidgets import QApplication, QFileDialog, QMainWindow, QMessageBox, QSystemTrayIcon  # noqa: E402

from config.settings import DATA_DIR, PORT  # noqa: E402

LOG = DATA_DIR / "storage" / "desktop_server.log"
INSTANCE = f"EduVision-window-{os.getenv('EDUVISION_PORT', '')}".rstrip("-")      # one window per port


class Server(QThread):
    """Finds or starts the local server without freezing the window."""
    ready = Signal(str)
    failed = Signal(str)

    def __init__(self):
        super().__init__()
        self.process = None

    @staticmethod
    def _speaks_v2(port):
        try:
            return "values" in requests.get(f"http://127.0.0.1:{port}/api/v2/settings", timeout=2).json()
        except (requests.RequestException, ValueError):
            return False

    @staticmethod
    def _free(port):
        with socket.socket() as s:
            return s.connect_ex(("127.0.0.1", port)) != 0

    def run(self):
        port = int(os.getenv("EDUVISION_PORT", PORT))
        if self._speaks_v2(port):
            return self.ready.emit(f"http://127.0.0.1:{port}/")
        # A server of an earlier version may still hold the port: use the next free one.
        port = next((p for p in range(port, port + 20) if self._free(p)), None)
        if port is None:
            return self.failed.emit("No free network port was found on this computer.")
        LOG.parent.mkdir(parents=True, exist_ok=True)
        # In a virtual environment pythonw.exe can start python.exe, which opens a console: python.exe with NO_WINDOW stays hidden.
        python = Path(sys.executable)
        if python.name.lower() == "pythonw.exe":
            python = python.with_name("python.exe")
        with open(LOG, "a", encoding="utf-8") as log:
            self.process = subprocess.Popen([str(python), str(ROOT / "run_server.py")], cwd=ROOT, stdout=log, stderr=subprocess.STDOUT,
                                            env={**os.environ, "EDUVISION_PORT": str(port)}, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        limit = time.time() + 90            # the first start can be slow: large libraries, antivirus
        while time.time() < limit:
            if self.process.poll() is not None:
                return self.failed.emit(f"The EduVision server stopped at start-up.\nDetails: {LOG}")
            if self._speaks_v2(port):
                return self.ready.emit(f"http://127.0.0.1:{port}/")
            time.sleep(0.3)
        self.failed.emit(f"The EduVision server did not answer.\nDetails: {LOG}")

    def stop(self):
        """Unfinished processing resumes at the next start."""
        if self.process and self.process.poll() is None:
            self.process.terminate()


class Page(QWebEnginePage):
    """Only the application itself is shown here; every other address opens in the browser."""
    home = None

    def acceptNavigationRequest(self, url, kind, main_frame):
        if url.scheme() in ("http", "https") and self.home and url.authority() != self.home.authority():
            QDesktopServices.openUrl(url)
            return False
        return True

    def createWindow(self, _kind):
        page = QWebEnginePage(self.profile(), self)

        def forward(url):
            if url.scheme() in ("http", "https"):
                QDesktopServices.openUrl(url)
            page.deleteLater()
        page.urlChanged.connect(forward)
        return page

    def javaScriptConsoleMessage(self, level, message, line, source):
        if level == QWebEnginePage.JavaScriptConsoleMessageLevel.ErrorMessageLevel:
            print(f"[page] {message} ({source}:{line})", file=sys.stderr)


class Window(QMainWindow):
    def __init__(self):
        super().__init__()
        self.setWindowTitle("EduVision")
        self.setMinimumSize(760, 560)
        self.closing = False
        self.store = QSettings("EduVision", "Desktop")
        if not self.restoreGeometry(self.store.value("window", b"")):
            self.resize(1380, 860)

        profile = QWebEngineProfile("EduVision", self)      # named: keeps camera choices and view preferences
        profile.downloadRequested.connect(self.download)
        self.tray = None
        if QSystemTrayIcon.isSystemTrayAvailable():
            self.tray = QSystemTrayIcon(self.windowIcon(), self)
            self.tray.setToolTip("EduVision")
            self.tray.activated.connect(self.show_front)
            self.tray.messageClicked.connect(self.show_front)
            self.tray.show()
            profile.setNotificationPresenter(lambda n: self.tray.showMessage(n.title(), n.message(), self.windowIcon()))

        self.view = QWebEngineView(self)
        self.page = Page(profile, self.view)
        options = self.page.settings()
        for name in ("PlaybackRequiresUserGesture", "ScrollAnimatorEnabled"):
            options.setAttribute(getattr(QWebEngineSettings.WebAttribute, name), name == "ScrollAnimatorEnabled")
        for name in ("FullScreenSupportEnabled", "JavascriptCanAccessClipboard", "WebGLEnabled", "Accelerated2dCanvasEnabled"):
            options.setAttribute(getattr(QWebEngineSettings.WebAttribute, name), True)
        self.page.setBackgroundColor(Qt.GlobalColor.transparent)
        self.page.permissionRequested.connect(self.permission)
        self.page.fullScreenRequested.connect(self.full_screen)
        self.page.windowCloseRequested.connect(self.leave)
        self.page.renderProcessTerminated.connect(lambda *_: self.page.triggerAction(QWebEnginePage.WebAction.Reload))
        self.view.setPage(self.page)
        self.view.setContextMenuPolicy(Qt.ContextMenuPolicy.NoContextMenu)     # the application has its own menus
        self.setCentralWidget(self.view)
        self.view.setHtml("<body style='margin:0;height:100vh;display:grid;place-items:center;background:#17181d;color:#979aab;"
                          "font:15px Segoe UI'>Starting EduVision</body>")

        self.server = Server()
        self.server.ready.connect(self.open)
        self.server.failed.connect(self.server_failed)
        self.server.start()

    def open(self, address):
        self.page.home = QUrl(address)
        self.view.load(self.page.home)

    def server_failed(self, message):
        QMessageBox.critical(self, "EduVision", message)

    def show_front(self, *_):
        self.setWindowState(self.windowState() & ~Qt.WindowState.WindowMinimized)
        self.show()
        self.raise_()
        self.activateWindow()

    def permission(self, request):
        """Camera, microphone, clipboard and notifications, for the application only."""
        kinds = QWebEnginePermission.PermissionType
        wanted = (kinds.MediaAudioCapture, kinds.MediaVideoCapture, kinds.MediaAudioVideoCapture, kinds.Notifications, kinds.ClipboardReadWrite)
        own = self.page.home and request.origin().authority() == self.page.home.authority()
        request.grant() if own and request.permissionType() in wanted else request.deny()

    def full_screen(self, request):
        request.accept()
        self.showFullScreen() if request.toggleOn() else self.showNormal()

    def download(self, item):
        folder = self.store.value("downloads") or QStandardPaths.writableLocation(QStandardPaths.StandardLocation.DownloadLocation)
        path, _ = QFileDialog.getSaveFileName(self, "Save file", str(Path(folder) / item.downloadFileName()))
        if not path:
            return item.cancel()
        self.store.setValue("downloads", str(Path(path).parent))
        item.setDownloadDirectory(str(Path(path).parent))
        item.setDownloadFileName(Path(path).name)
        item.accept()

    def closeEvent(self, event):
        """The page is asked first: it warns about unsaved work and a recording in progress."""
        if self.closing or not self.page.home:
            self.store.setValue("window", self.saveGeometry())
            if self.tray:
                self.tray.hide()
            self.server.stop()
            return event.accept()
        event.ignore()
        self.page.triggerAction(QWebEnginePage.WebAction.RequestClose)

    def leave(self):
        self.closing = True
        self.close()


def main():
    app = QApplication(sys.argv)
    app.setApplicationName("EduVision")
    app.setWindowIcon(QIcon(str(ROOT / "frontend" / "icon.svg")))
    if sys.platform == "win32":             # own icon in the task bar instead of the Python one
        import ctypes
        ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("EduVision.Desktop")

    running = QLocalSocket()
    running.connectToServer(INSTANCE)
    # Already open: that window comes to the front and answers. After a crash the channel can outlive the window: no answer.
    if running.waitForConnected(300) and running.waitForReadyRead(2000):
        return 0
    running.abort()
    QLocalServer.removeServer(INSTANCE)
    single = QLocalServer()
    single.listen(INSTANCE)
    window = Window()

    def opened_again():
        other = single.nextPendingConnection()
        other.disconnected.connect(other.deleteLater)
        other.write(b"open")
        other.flush()
        window.show_front()

    single.newConnection.connect(opened_again)
    window.show()
    return app.exec()


if __name__ == "__main__":
    sys.exit(main())
