#!/usr/bin/env python3
"""
Zero-dependency HTTP server for the SnapBooth Receiver Dashboard.
Supports CORS, base64 JSON uploads, multipart/form-data uploads,
photo listing, deletion, and static dashboard serving.
"""

import base64
import json
import mimetypes
import os
import re
import threading
import uuid
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

BASE_DIR = Path(__file__).resolve().parent
UPLOADS_DIR = BASE_DIR / "uploads"
METADATA_FILE = UPLOADS_DIR / "metadata.json"
HOST = os.environ.get("DASHBOARD_HOST", "0.0.0.0")
PORT = int(os.environ.get("DASHBOARD_PORT") or os.environ.get("PORT") or "8000")
API_KEY = os.environ.get("DASHBOARD_API_KEY", "").strip()

DATA_LOCK = threading.Lock()
ALLOWED_EXTENSIONS = {".png", ".jpg", ".jpeg", ".webp"}


def ensure_storage() -> None:
    UPLOADS_DIR.mkdir(parents=True, exist_ok=True)
    if not METADATA_FILE.exists():
        METADATA_FILE.write_text("[]", encoding="utf-8")


def load_metadata() -> list[dict]:
    ensure_storage()
    try:
        data = json.loads(METADATA_FILE.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except (json.JSONDecodeError, OSError):
        return []


def save_metadata(items: list[dict]) -> None:
    ensure_storage()
    METADATA_FILE.write_text(json.dumps(items, indent=2), encoding="utf-8")


def parse_multipart(content_type: str, body: bytes) -> tuple[dict[str, str], bytes | None, str | None]:
    """Minimal multipart/form-data parser for Python 3.12+ (without cgi module)."""
    match = re.search(r'boundary=([^;\s]+)', content_type)
    if not match:
        return {}, None, None

    boundary = match.group(1).strip('"').encode("utf-8")
    delimiter = b"--" + boundary
    parts = body.split(delimiter)

    fields: dict[str, str] = {}
    file_bytes: bytes | None = None
    file_name: str | None = None

    for part in parts[1:]:
        if part.startswith(b"--"):
            break
        part = part.lstrip(b"\r\n")
        if b"\r\n\r\n" not in part:
            continue
        header_raw, content = part.split(b"\r\n\r\n", 1)
        if content.endswith(b"\r\n"):
            content = content[:-2]

        headers_text = header_raw.decode("utf-8", errors="replace")
        name_match = re.search(r'name="([^"]+)"', headers_text)
        if not name_match:
            continue
        field_name = name_match.group(1)
        filename_match = re.search(r'filename="([^"]*)"', headers_text)

        if filename_match and filename_match.group(1):
            file_bytes = content
            file_name = Path(filename_match.group(1)).name
        else:
            fields[field_name] = content.decode("utf-8", errors="replace")

    return fields, file_bytes, file_name


class DashboardHandler(BaseHTTPRequestHandler):
    server_version = "SnapBoothDashboard/1.0"

    def _send_cors_headers(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, DELETE, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, X-API-Key, Authorization")

    def _send_json(self, status: int, payload: dict) -> None:
        raw = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self._send_cors_headers()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def _check_auth(self) -> bool:
        if not API_KEY:
            return True
        provided = self.headers.get("X-API-Key", "").strip()
        if not provided:
            auth = self.headers.get("Authorization", "").strip()
            if auth.lower().startswith("bearer "):
                provided = auth[7:].strip()
        return provided == API_KEY

    def do_OPTIONS(self) -> None:
        self.send_response(204)
        self._send_cors_headers()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        path = unquote(parsed.path)

        if path == "/api/health":
            self._send_json(200, {"ok": True, "authRequired": bool(API_KEY)})
            return

        if path == "/api/photos":
            with DATA_LOCK:
                items = load_metadata()
            total_bytes = sum(int(item.get("size", 0)) for item in items)
            self._send_json(
                200,
                {
                    "ok": True,
                    "photos": items,
                    "stats": {
                        "total": len(items),
                        "totalBytes": total_bytes,
                    },
                },
            )
            return

        if path.startswith("/uploads/"):
            rel_name = Path(path[len("/uploads/"):]).name
            target = (UPLOADS_DIR / rel_name).resolve()
            if target.parent != UPLOADS_DIR.resolve() or not target.is_file():
                self._send_json(404, {"ok": False, "error": "File not found"})
                return
            self._serve_file(target)
            return

        # Serve static dashboard files
        if path == "/" or path == "":
            target = BASE_DIR / "index.html"
        else:
            rel_path = path.lstrip("/")
            if rel_path in {"index.html", "style.css", "app.js"}:
                target = BASE_DIR / rel_path
            else:
                self._send_json(404, {"ok": False, "error": "Not found"})
                return

        if not target.is_file():
            self._send_json(404, {"ok": False, "error": "Asset not found"})
            return
        self._serve_file(target)

    def do_POST(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path != "/api/upload":
            self._send_json(404, {"ok": False, "error": "Endpoint not found"})
            return

        if not self._check_auth():
            self._send_json(401, {"ok": False, "error": "Invalid or missing API key"})
            return

        content_length = int(self.headers.get("Content-Length", "0"))
        if content_length <= 0 or content_length > 25 * 1024 * 1024:
            self._send_json(400, {"ok": False, "error": "Invalid payload size (max 25MB)"})
            return

        body = self.rfile.read(content_length)
        content_type = self.headers.get("Content-Type", "")

        image_bytes: bytes | None = None
        ext = ".png"
        layout = "strip"
        source = "snapbooth-web"

        if "application/json" in content_type:
            try:
                payload = json.loads(body.decode("utf-8"))
            except (json.JSONDecodeError, UnicodeDecodeError):
                self._send_json(400, {"ok": False, "error": "Malformed JSON payload"})
                return

            raw_image = str(payload.get("image", ""))
            layout = str(payload.get("layout", "strip"))[:40] or "strip"
            source = str(payload.get("source", "snapbooth-web"))[:60] or "snapbooth-web"

            if raw_image.startswith("data:image/"):
                header, _, b64_data = raw_image.partition(",")
                if "jpeg" in header or "jpg" in header:
                    ext = ".jpg"
                elif "webp" in header:
                    ext = ".webp"
                else:
                    ext = ".png"
            else:
                b64_data = raw_image

            try:
                image_bytes = base64.b64decode(b64_data, validate=True)
            except Exception:
                self._send_json(400, {"ok": False, "error": "Invalid base64 image data"})
                return

        elif "multipart/form-data" in content_type:
            fields, file_bytes, orig_name = parse_multipart(content_type, body)
            if not file_bytes:
                self._send_json(400, {"ok": False, "error": "No image file provided"})
                return
            image_bytes = file_bytes
            layout = fields.get("layout", "strip")[:40] or "strip"
            source = fields.get("source", "snapbooth-web")[:60] or "snapbooth-web"
            if orig_name:
                candidate_ext = Path(orig_name).suffix.lower()
                if candidate_ext in ALLOWED_EXTENSIONS:
                    ext = candidate_ext
        else:
            self._send_json(415, {"ok": False, "error": "Use application/json or multipart/form-data"})
            return

        if not image_bytes:
            self._send_json(400, {"ok": False, "error": "Empty image data"})
            return

        photo_id = uuid.uuid4().hex[:12]
        stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
        filename = f"snap_{stamp}_{photo_id}{ext}"
        dest = UPLOADS_DIR / filename

        with DATA_LOCK:
            ensure_storage()
            dest.write_bytes(image_bytes)
            items = load_metadata()
            record = {
                "id": photo_id,
                "filename": filename,
                "url": f"/uploads/{filename}",
                "layout": layout,
                "source": source,
                "size": len(image_bytes),
                "createdAt": datetime.now(timezone.utc).isoformat(),
            }
            items.insert(0, record)
            save_metadata(items)

        self._send_json(201, {"ok": True, "photo": record})

    def do_DELETE(self) -> None:
        parsed = urlparse(self.path)
        if not parsed.path.startswith("/api/photos/"):
            self._send_json(404, {"ok": False, "error": "Endpoint not found"})
            return

        if not self._check_auth():
            self._send_json(401, {"ok": False, "error": "Invalid or missing API key"})
            return

        photo_id = parsed.path[len("/api/photos/"):].strip("/")
        if not photo_id:
            self._send_json(400, {"ok": False, "error": "Missing photo id"})
            return

        with DATA_LOCK:
            items = load_metadata()
            target_item = next((item for item in items if item.get("id") == photo_id), None)
            if not target_item:
                self._send_json(404, {"ok": False, "error": "Photo not found"})
                return

            file_path = UPLOADS_DIR / Path(target_item["filename"]).name
            if file_path.is_file():
                file_path.unlink()

            updated = [item for item in items if item.get("id") != photo_id]
            save_metadata(updated)

        self._send_json(200, {"ok": True, "deleted": photo_id})

    def _serve_file(self, target: Path) -> None:
        mime, _ = mimetypes.guess_type(str(target))
        content = target.read_bytes()
        self.send_response(200)
        self._send_cors_headers()
        self.send_header("Content-Type", mime or "application/octet-stream")
        self.send_header("Content-Length", str(len(content)))
        self.end_headers()
        self.wfile.write(content)

    def log_message(self, format: str, *args) -> None:
        # Clean concise stdout logging
        print(f"[{self.log_date_time_string()}] {self.address_string()} - {format % args}")


if __name__ == "__main__":
    ensure_storage()
    server = ThreadingHTTPServer((HOST, PORT), DashboardHandler)
    print(f"SnapBooth Receiver Dashboard running at http://localhost:{PORT}")
    print(f"Upload endpoint: POST http://localhost:{PORT}/api/upload")
    if API_KEY:
        print("API key protection: ENABLED (X-API-Key required)")
    else:
        print("API key protection: DISABLED (set DASHBOARD_API_KEY env var to enable)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server...")
        server.server_close()
