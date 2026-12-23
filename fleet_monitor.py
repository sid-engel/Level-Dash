"""Collect the dashboard snapshot and a rolling window of fleet chart points."""

from collections import deque
from datetime import datetime, timezone
from threading import Event, Lock, Thread
from time import monotonic, time


WINDOW_MS = 15 * 60_000


def _percent(value):
    return value if type(value) in (int, float) and 0 <= value <= 100 else None


def chart_point(devices, summaries, at):
    counts = {"SERVER": [0, 0], "WORKSTATION": [0, 0]}
    peaks = {"cpu": None, "ram": None, "disk": None}
    for device in devices:
        detail = summaries.get(device.get("id"), {})
        online = device.get("online") is True
        kind = detail.get("type")
        if kind in counts:
            counts[kind][0] += int(online)
            counts[kind][1] += 1
        if not online or detail.get("online") is False:
            continue

        usage = detail.get("usage") or {}
        used, size = usage.get("diskUsedBytes"), usage.get("diskSizeBytes")
        disk = used / size * 100 if type(used) in (int, float) and type(size) in (int, float) and size > 0 else None
        readings = (usage.get("cpuPercent"), usage.get("memoryPercent"), disk)
        for key, raw in zip(peaks, readings):
            value = _percent(raw)
            if value is not None and (peaks[key] is None or value > peaks[key]):
                peaks[key] = value

    def online_share(kind):
        online, total = counts[kind]
        return 100 * online / total if total else None

    return {
        "at": at,
        "servers": online_share("SERVER"),
        "workstations": online_share("WORKSTATION"),
        **peaks,
    }


class FleetMonitor:
    def __init__(self, inventory, device_stats, *, interval=60, batch_size=4):
        self.inventory = inventory
        self.device_stats = device_stats
        self.interval = interval
        self.batch_size = batch_size
        self.lock = Lock()
        self.stop = Event()
        self.thread = Thread(target=self.run, name="fleet-monitor", daemon=True)
        self.snapshot = {}
        self.error = None
        self.history = deque(maxlen=16)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, exc_type, exc_value, traceback):
        self.stop.set()
        self.thread.join()

    def run(self):
        while not self.stop.is_set():
            started = monotonic()
            self.collect()
            self.stop.wait(max(0, self.interval - (monotonic() - started)))

    def collect(self):
        inventory = self.inventory.read()
        if inventory["error"]:
            with self.lock:
                self.error = inventory["error"]
            return

        devices = inventory["devices"]
        ids = [device["id"] for device in devices if device.get("id")]
        summaries = {}
        for start in range(0, len(ids), self.batch_size):
            if self.stop.is_set():
                return
            batch = ids[start:start + self.batch_size]
            summaries.update(self.device_stats.request(batch))

        now = time()
        at = int(now * 1000)
        point = chart_point(devices, summaries, at)
        with self.lock:
            self.snapshot = {
                "devices": devices,
                "summaries": summaries,
                "updatedAt": datetime.fromtimestamp(now, timezone.utc).isoformat(),
            }
            self.error = None
            self.history.append(point)
            self.prune(at)

    def prune(self, at):
        cutoff = at - WINDOW_MS
        while self.history and self.history[0]["at"] < cutoff:
            self.history.popleft()

    def read(self):
        with self.lock:
            self.prune(int(time() * 1000))
            return {**self.snapshot, "history": list(self.history), "error": self.error}
