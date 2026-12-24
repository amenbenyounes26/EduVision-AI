import os

from backend.app import app, start_services
from config.settings import HOST, PORT, DEBUG

if __name__ == "__main__":
    start_services()
    app.run(host=HOST, port=int(os.getenv("EDUVISION_PORT", PORT)), debug=DEBUG, threaded=True, use_reloader=False)
