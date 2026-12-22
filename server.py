"""
ClassRescue — Lightweight local server (Python stdlib, zero pip installs needed).

Serves the static web app cleanly AND optionally proxies POST /api/parse
to the Gemini API when GEMINI_API_KEY is set in the environment.

Usage:
    python server.py
    # Optional live Gemini mode:
    # set GEMINI_API_KEY=your_key && python server.py
"""

import json
import mimetypes
import os
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("PORT", "8000"))
GEMINI_API_KEY = os.environ.get("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.0-flash").strip()

ROOT = os.path.dirname(os.path.abspath(__file__))

mimetypes.add_type("application/javascript", ".js")
mimetypes.add_type("text/css", ".css")


class ClassRescueHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def _send_json(self, code, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/api/status":
            self._send_json(200, {"serverAI": bool(GEMINI_API_KEY), "model": GEMINI_MODEL})
            return
        super().do_GET()

    def do_POST(self):
        if self.path != "/api/parse":
            self._send_json(404, {"error": "Not found"})
            return
        if not GEMINI_API_KEY:
            self._send_json(400, {"error": "GEMINI_API_KEY not configured on server"})
            return

        length = int(self.headers.get("Content-Length", "0"))
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            self._send_json(400, {"error": "Invalid JSON body"})
            return

        message = str(data.get("message", "")).strip()
        prompt = str(data.get("prompt", "")).strip()
        url = (
            f"https://generativelanguage.googleapis.com/v1beta/models/"
            f"{GEMINI_MODEL}:generateContent?key={GEMINI_API_KEY}"
        )
        req_body = json.dumps(
            {
                "contents": [
                    {
                        "role": "user",
                        "parts": [{"text": f"{prompt}\n\nCoordinator message: \"{message}\""}],
                    }
                ],
                "generationConfig": {
                    "temperature": 0.1,
                    "responseMimeType": "application/json",
                },
            }
        ).encode("utf-8")

        req = urllib.request.Request(
            url,
            data=req_body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                result = json.loads(resp.read().decode("utf-8"))
                text = (
                    result.get("candidates", [{}])[0]
                    .get("content", {})
                    .get("parts", [{}])[0]
                    .get("text", "")
                )
                self._send_json(200, {"text": text})
        except urllib.error.HTTPError as e:
            self._send_json(502, {"error": f"Gemini API error {e.code}"})
        except Exception as e:
            self._send_json(502, {"error": str(e)})

    def log_message(self, format, *args):
        print(f"[ClassRescue] {format % args}")


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", PORT), ClassRescueHandler)
    mode = "Gemini AI Proxy + Static" if GEMINI_API_KEY else "Local Smart NLP + Static"
    print(f"ClassRescue running at http://127.0.0.1:{PORT}  ({mode})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")
        server.server_close()
