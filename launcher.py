"""Start Antenna Bench on this computer and open it in the default browser.

Works both as a plain script (python launcher.py) and when packaged with
PyInstaller into a single .exe. Close the console window to stop it.
"""
import os
import socket
import sys
import threading
import webbrowser
from pathlib import Path


def base_dir() -> Path:
    # PyInstaller unpacks bundled files to sys._MEIPASS
    return Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))


def free_port(start: int = 8000, tries: int = 50) -> int:
    for port in range(start, start + tries):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", port)) != 0:  # nothing listening
                return port
    raise RuntimeError("No free port found between 8000 and 8049.")


def main():
    base = base_dir()
    os.environ.setdefault("WEB_DIR", str(base / "web"))
    os.environ.setdefault("RATE_PER_MIN", "100000")   # local use: no throttling
    sys.path.insert(0, str(base / "backend"))

    from antlab import server  # imported after WEB_DIR is set

    port = free_port()
    srv = server.make_server("127.0.0.1", port)
    url = f"http://127.0.0.1:{port}/"
    print(f"Antenna Bench is running at {url}")
    print("Close this window (or press Ctrl+C) to stop it.")
    if "--no-browser" not in sys.argv:
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
