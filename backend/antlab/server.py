"""Small HTTP server: serves the web app and the simulation API.

Only the standard library plus numpy. Run with:  python -m antlab.server

Environment variables
  HOST            bind address (default 0.0.0.0)
  PORT            port (default 8000)
  WEB_DIR         folder with index.html, app.js, style.css (default ../web)
  TRUST_PROXY     set to 1 when running behind Caddy/Nginx so the real client IP
                  is read from X-Forwarded-For (needed for per-IP rate limits)
  RATE_PER_MIN    API requests per minute per client (default 180)
  MAX_CONCURRENT  simultaneous simulations (default 2)
"""
from __future__ import annotations

import json
import os
import sys
import threading
import time
import traceback
from collections import defaultdict, deque
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from . import simulate

WEB_DIR = Path(os.environ.get("WEB_DIR", Path(__file__).resolve().parents[2] / "web")).resolve()
RATE_PER_MIN = int(os.environ.get("RATE_PER_MIN", "180"))
MAX_CONCURRENT = int(os.environ.get("MAX_CONCURRENT", "2"))
TRUST_PROXY = os.environ.get("TRUST_PROXY", "") == "1"
MAX_BODY = 64 * 1024
QUEUE_WAIT_S = 20

STATIC = {
    "/": ("index.html", "text/html; charset=utf-8"),
    "/index.html": ("index.html", "text/html; charset=utf-8"),
    "/app.js": ("app.js", "text/javascript; charset=utf-8"),
    "/style.css": ("style.css", "text/css; charset=utf-8"),
    "/favicon.svg": ("favicon.svg", "image/svg+xml"),
}

SECURITY_HEADERS = {
    "Content-Security-Policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "X-Frame-Options": "DENY",
}

_slots = threading.BoundedSemaphore(MAX_CONCURRENT)
_hits: dict[str, deque] = defaultdict(deque)
_hits_lock = threading.Lock()
_last_sweep = [time.monotonic()]


def rate_limited(client: str) -> bool:
    now = time.monotonic()
    with _hits_lock:
        q = _hits[client]
        while q and now - q[0] > 60.0:
            q.popleft()
        if len(q) >= RATE_PER_MIN:
            return True
        q.append(now)
        if now - _last_sweep[0] > 300:  # drop idle clients so the table cannot grow forever
            _last_sweep[0] = now
            for key in [k for k, v in _hits.items() if not v or now - v[-1] > 60.0]:
                del _hits[key]
    return False


class Handler(BaseHTTPRequestHandler):
    server_version = "AntennaLab"
    sys_version = ""
    timeout = 30  # socket timeout, limits slow clients

    # ---- plumbing
    def log_message(self, fmt, *args):
        sys.stderr.write("%s %s\n" % (self.log_date_time_string(), fmt % args))

    def _client(self) -> str:
        if TRUST_PROXY:
            xff = self.headers.get("X-Forwarded-For", "")
            if xff:
                return xff.split(",")[-1].strip()
        return self.client_address[0]

    def _send(self, status: int, body: bytes, ctype: str, extra: dict | None = None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-cache")
        for k, v in SECURITY_HEADERS.items():
            self.send_header(k, v)
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _json(self, status: int, obj, extra: dict | None = None):
        self._send(status, json.dumps(obj, separators=(",", ":")).encode(), "application/json", extra)

    # ---- routes
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path == "/healthz":
            return self._json(200, {"ok": True})
        if path == "/api/meta":
            return self._json(200, simulate.meta())
        if path in STATIC:
            name, ctype = STATIC[path]
            try:
                body = (WEB_DIR / name).read_bytes()
            except OSError:
                return self._json(404, {"error": "Not found."})
            return self._send(200, body, ctype)
        return self._json(404, {"error": "Not found."})

    def do_POST(self):
        path = self.path.split("?", 1)[0]
        if path not in ("/api/simulate", "/api/tune", "/api/template"):
            return self._json(404, {"error": "Not found."})
        if rate_limited(self._client()):
            return self._json(429, {"error": "Too many requests. Wait a moment and try again."},
                              {"Retry-After": "10"})
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            return self._json(400, {"error": "Bad Content-Length."})
        if length <= 0 or length > MAX_BODY:
            return self._json(413 if length > MAX_BODY else 400, {"error": "Request body missing or too large."})
        try:
            req = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeDecodeError):
            return self._json(400, {"error": "Request body is not valid JSON."})

        if not _slots.acquire(timeout=QUEUE_WAIT_S):
            return self._json(503, {"error": "The solver is busy. Try again in a few seconds."},
                              {"Retry-After": "5"})
        try:
            fn = {"/api/simulate": simulate.run, "/api/tune": simulate.tune, "/api/template": simulate.template}[path]
            result = fn(req)
        except ValueError as e:
            return self._json(400, {"error": str(e)})
        except Exception:
            traceback.print_exc()
            return self._json(500, {"error": "The solver failed on this antenna. Try different settings."})
        finally:
            _slots.release()
        self._json(200, result)


def make_server(host: str = "0.0.0.0", port: int = 8000) -> ThreadingHTTPServer:
    srv = ThreadingHTTPServer((host, port), Handler)
    srv.daemon_threads = True
    return srv


def main():
    host = os.environ.get("HOST", "0.0.0.0")
    port = int(os.environ.get("PORT", "8000"))
    srv = make_server(host, port)
    print(f"Antenna Lab listening on http://{host}:{port}  (web dir: {WEB_DIR})", flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
