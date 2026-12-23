"""Serve a read-only Level inventory dashboard over loopback."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import shutil
import subprocess
from threading import Lock
from time import monotonic

from fleet_monitor import FleetMonitor
from layout_store import SettingsFile, validate_layout, validate_device_type_filters


STATIC = Path(__file__).resolve().parent / "static"
ASSETS = {
    "/": ("wallboard.html", "text/html; charset=utf-8"),
    "/wallboard": ("wallboard.html", "text/html; charset=utf-8"),
    "/wallboard.css": ("wallboard.css", "text/css; charset=utf-8"),
    "/wallboard-layout.js": ("wallboard-layout.js", "text/javascript; charset=utf-8"),
    "/wallboard.js": ("wallboard.js", "text/javascript; charset=utf-8"),
    "/fleet-data.js": ("fleet-data.js", "text/javascript; charset=utf-8"),
    "/engel-mark.png": ("engel-mark.png", "image/png"),
}
FIELDS = ("id", "name", "group", "online")
DETAIL_FIELDS = ("online", "type", "lastSeenAt", "uptimeStartedAt", "lastRebootAt")
USAGE_FIELDS = ("cpuPercent", "memoryPercent", "diskUsedBytes", "diskSizeBytes")
UPDATE_FIELDS = ("id", "name", "group", "type", "availableCount")
ALERT_FIELDS = ("id", "severity", "name", "deviceId", "device", "resolved", "startedAt", "resolvedAt")
SEVERITIES = {"INFORMATION", "WARNING", "CRITICAL", "EMERGENCY"}


def run_level(command):
    result = subprocess.run(
        command, stdin=subprocess.DEVNULL, capture_output=True,
        encoding="utf-8", timeout=40, check=True,
    )
    return json.loads(result.stdout)


def read_device(command, device_id):
    # Project the CLI response before it reaches the application or browser.
    fields = """{
        id, online, type,
        lastSeenAt: .access.lastSeenAt,
        uptimeStartedAt: .access.uptimeStartedAt, lastRebootAt: .access.lastRebootTime,
        usage: (.usage | {cpuPercent, memoryPercent, diskUsedBytes, diskSizeBytes})
    }"""
    data = run_level([*command, "device", "get", device_id, "--jq", fields])
    if data.get("id") != device_id:
        raise ValueError("Device ID mismatch")
    usage = data.get("usage") or {}
    if not isinstance(usage, dict):
        raise ValueError("Unexpected device usage format")
    return {
        **{field: data.get(field) for field in DETAIL_FIELDS},
        "usage": {field: usage.get(field) for field in USAGE_FIELDS},
    }


class DeviceStats:
    def __init__(self, command, executor):
        self.command = command
        self.executor = executor
        self.lock = Lock()
        self.entries = {}

    def request(self, device_ids):
        with self.lock:
            now = monotonic()
            self.entries = {
                key: (future, expires)
                for key, (future, expires) in self.entries.items()
                if not future.done() or expires > now
            }
            requests = {}
            for device_id in device_ids:
                if device_id not in self.entries:
                    future = self.executor.submit(self.fetch, device_id)
                    self.entries[device_id] = (future, now + 45)
                requests[device_id] = self.entries[device_id][0]

        return {device_id: future.result() for device_id, future in requests.items()}

    def fetch(self, device_id):
        try:
            return read_device(self.command, device_id)
        except subprocess.TimeoutExpired:
            return {"error": "Level took too long to respond. Try refreshing."}
        except (subprocess.CalledProcessError, OSError, ValueError, AttributeError):
            return {"error": "Device stats unavailable. Check your Level session and try again."}


class Inventory:
    def __init__(self, command, *, fields=FIELDS, subject="inventory", cache_seconds=15):
        self.command = command
        self.fields = fields
        self.subject = subject
        self.cache_seconds = cache_seconds
        self.lock = Lock()
        self.snapshot = None
        self.error = None
        self.retry_at = 0

    def read(self):
        with self.lock:
            if monotonic() >= self.retry_at:
                self.refresh()
                self.retry_at = monotonic() + (5 if self.error else self.cache_seconds)

            return {**(self.snapshot or {}), "error": self.error}

    def refresh(self):
        try:
            data = run_level(self.command)
            devices = [{key: row.get(key) for key in self.fields} for row in data["list"]]
            if data["count"] != len(devices) or data["count"] >= 10_000:
                raise ValueError("Incomplete Level inventory")
        except subprocess.CalledProcessError as exc:
            if "not logged in" in exc.stderr.lower():
                self.error = "Sign in with lvl auth login, then refresh."
            else:
                self.error = f"Level {self.subject} unavailable. Check your Level session and connection."
        except subprocess.TimeoutExpired:
            self.error = "Level took too long to respond. Try refreshing."
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            self.error = f"Could not read the complete {self.subject}. Check the Level CLI and result count."
        else:
            self.snapshot = {
                "devices": devices,
                "updatedAt": datetime.now(timezone.utc).isoformat(),
            }
            self.error = None


class Alerts:
    """Active alerts plus the most recent resolved ones, newest first."""

    def __init__(self, command, *, recent=25, cache_seconds=50):
        base = [*command, "alert", "list", "--sort", "started_at", "--direction", "desc", "-o", "json"]
        self.queries = (
            [*base, "--status", "active", "--limit", "100"],
            [*base, "--status", "resolved", "--limit", str(recent)],
        )
        self.cache_seconds = cache_seconds
        self.lock = Lock()
        self.snapshot = None
        self.error = None
        self.retry_at = 0

    def read(self):
        with self.lock:
            if monotonic() >= self.retry_at:
                self.refresh()
                self.retry_at = monotonic() + (5 if self.error else self.cache_seconds)
            return {**(self.snapshot or {}), "error": self.error}

    def refresh(self):
        try:
            active, resolved = (run_level(query) for query in self.queries)
            alerts = []
            for row in [*active["list"], *resolved["list"]]:
                alert = {key: row.get(key) for key in ALERT_FIELDS}
                if alert["severity"] not in SEVERITIES or type(alert["resolved"]) is not bool:
                    raise ValueError("Unexpected alert format")
                alerts.append(alert)
        except subprocess.CalledProcessError as exc:
            if "not logged in" in exc.stderr.lower():
                self.error = "Sign in with lvl auth login, then refresh."
            else:
                self.error = "Level alerts unavailable. Check your Level session and connection."
        except subprocess.TimeoutExpired:
            self.error = "Level took too long to respond. Try refreshing."
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            self.error = "Could not read Level alerts. Check the Level CLI."
        else:
            self.snapshot = {
                "alerts": alerts,
                "activeCount": active["count"],
                "updatedAt": datetime.now(timezone.utc).isoformat(),
            }
            self.error = None


class Handler(BaseHTTPRequestHandler):
    def version_string(self):
        return "Level-Dash"

    def reply(self, status, body, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        )
        self.end_headers()
        self.wfile.write(body)

    def local_request(self):
        port = self.server.server_port
        allowed = {f"127.0.0.1:{port}", f"localhost:{port}"}
        host = self.headers.get("Host")
        return (
            host in allowed
            and self.headers.get("Sec-Fetch-Site") in (None, "none", "same-origin")
            and self.headers.get("Origin") in (None, f"http://{host}")
        )

    def reply_json(self, status, data):
        self.reply(status, json.dumps(data).encode(), "application/json")

    def do_PUT(self):
        if not self.local_request():
            self.reply_json(403, {"error": "Use the local dashboard address."})
            return
        settings = self.server.settings_files.get(self.path)
        if settings is None:
            self.reply_json(404, {"error": "Not found."})
            return
        if self.headers.get_content_type() != "application/json":
            self.reply_json(415, {"error": "Expected JSON settings."})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 16_384:
                raise ValueError("Invalid settings size")
            value = json.loads(self.rfile.read(length))
            created = settings.save(value, create_only=self.headers.get("If-None-Match") == "*")
        except (ValueError, RecursionError):
            self.reply_json(400, {"error": "Invalid wallboard settings."})
        except OSError:
            self.reply_json(500, {"error": "The settings could not be written to disk."})
        else:
            if created:
                self.reply_json(200, value)
            else:
                self.reply_json(412, {"error": "These settings are already saved."})

    def do_GET(self):
        if not self.local_request():
            self.reply(403, b"Use the local dashboard address.", "text/plain")
            return

        if self.path == "/api/fleet":
            data = self.server.fleet.read()
            status = 200 if "devices" in data else 503 if data["error"] else 202
            self.reply_json(status, data)
        elif self.path == "/api/updates":
            data = self.server.updates.read()
            self.reply_json(200 if "devices" in data else 503, data)
        elif self.path == "/api/alerts":
            data = self.server.alerts.read()
            self.reply_json(200 if "alerts" in data else 503, data)
        elif self.path in self.server.settings_files:
            try:
                options = {"allow_legacy": True} if self.path == "/api/layout" else {}
                self.reply_json(200, self.server.settings_files[self.path].read(**options))
            except (OSError, ValueError, RecursionError):
                self.reply_json(500, {"error": "The saved settings could not be read."})
        elif self.path in ASSETS:
            filename, content_type = ASSETS[self.path]
            self.reply(200, (STATIC / filename).read_bytes(), content_type)
        else:
            self.reply(404, b"Not found", "text/plain")

    def log_message(self, format, *args):
        # Device data and request paths stay out of the local server log.
        pass


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8787)
    parser.add_argument("--profile", help="Use a specific Level CLI profile")
    args = parser.parse_args()
    if not 1 <= args.port <= 65535:
        parser.error("--port must be between 1 and 65535")

    executable = shutil.which("lvl")
    if not executable:
        parser.error("Install the Level CLI (lvl) and add it to PATH.")

    command = [executable]
    if args.profile:
        command += ["--profile", args.profile]

    try:
        with (
            ThreadPoolExecutor(max_workers=4) as executor,
            ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server,
        ):
            server.settings_files = {
                "/api/layout": SettingsFile("wallboard.json", validate_layout),
                **{
                    f"/api/{watch}-filters": SettingsFile(f"{watch}-filters.json", validate_device_type_filters)
                    for watch in ("uptime", "offline", "utilization", "updates", "update-count", "high-usage", "alerts")
                },
            }
            server.device_stats = DeviceStats(command, executor)
            server.inventory = Inventory([*command, "device", "list", "--limit", "all", "-o", "json"])
            server.updates = Inventory(
                [*command, "update", "device", "list", "--limit", "all", "-o", "json"],
                fields=UPDATE_FIELDS, subject="update inventory", cache_seconds=50,
            )
            server.alerts = Alerts(command)
            print(f"Level-Dash is listening at http://127.0.0.1:{args.port}", flush=True)
            with FleetMonitor(server.inventory, server.device_stats) as monitor:
                server.fleet = monitor
                server.serve_forever()
    except KeyboardInterrupt:
        pass
    except OSError as exc:
        parser.exit(1, f"Could not serve Level-Dash on port {args.port}. {exc}\n")


if __name__ == "__main__":
    main()
