"""Validate and persist wallboard settings in the local user configuration."""

import json
import os
from pathlib import Path
from tempfile import NamedTemporaryFile
from threading import Lock


COLUMNS = 4
ROWS = 3
HEADER_WIDGETS = {"title", "clock"}
WIDGETS = {
    "title", "clock", "server-online", "server-offline", "fleet", "high-usage",
    "workstation-online", "workstation-offline",
    "connectivity", "utilization", "offline-watch", "utilization-watch", "uptime-watch", "updates-watch", "update-count",
    "alerts-watch",
}


def validate_layout(layout, *, allow_legacy=False):
    if not isinstance(layout, dict) or not layout.keys() <= {"version", "widgets", "titleRevision"}:
        raise ValueError("Invalid wallboard layout")
    revision = layout.get("titleRevision", 1)
    if type(revision) is not int or revision < 1:
        raise ValueError("Invalid title revision")
    version = layout.get("version")
    if version != 5 and not (allow_legacy and version in (2, 3, 4)):
        raise ValueError("Unsupported wallboard layout")
    rows = {2: 60, 3: 4, 4: ROWS, 5: ROWS}[version]
    subdivisions = 1 if version == 2 else 2
    widgets = layout.get("widgets")
    if not isinstance(widgets, dict):
        raise ValueError("Invalid wallboard widgets")
    legacy_optional = {
        "uptime-watch", "workstation-online", "workstation-offline", "updates-watch", "update-count", "alerts-watch",
    }
    valid_ids = widgets.keys() <= WIDGETS
    if not valid_ids or (version < 5 and not WIDGETS - legacy_optional <= widgets.keys()):
        raise ValueError("Invalid wallboard widgets")
    occupied = set()
    for key, widget in widgets.items():
        header = version >= 4 and key in HEADER_WIDGETS
        fields = {"x", "w", "title"}
        if version < 5:
            fields.add("visible")
        if not header:
            fields.update(("y", "h"))
        if not isinstance(widget, dict) or set(widget) != fields:
            raise ValueError("Invalid widget")
        x, w = widget["x"], widget["w"]
        # The header has a separate horizontal track and no saved row or height.
        y, h = (-1, 1) if header else (widget["y"], widget["h"])
        coordinates = (x, y, w, h)
        if any(type(value) not in (int, float) or value * subdivisions % 1 for value in coordinates):
            raise ValueError("Widget layout must snap to the unit grid")
        minimum = 1 / subdivisions
        if not (w >= minimum and 0 <= x <= COLUMNS - w):
            raise ValueError("Widget outside the wallboard")
        if not header and not (h >= minimum and 0 <= y <= rows - h):
            raise ValueError("Widget outside the wallboard")
        title = widget["title"]
        if not isinstance(title, str) or not title.strip() or len(title) > 80:
            raise ValueError("Invalid widget title")
        if version < 5 and type(widget["visible"]) is not bool:
            raise ValueError("Invalid widget visibility")
        if widget.get("visible", True):
            left, top, width, height = (int(value * subdivisions) for value in coordinates)
            cells = {
                (col, row)
                for col in range(left, left + width)
                for row in range(top, top + height)
            }
            if occupied & cells:
                raise ValueError("Widgets overlap")
            occupied.update(cells)
    return layout


def validate_device_type_filters(filters):
    if (not isinstance(filters, dict) or filters.keys() != {"servers", "workstations"}
            or any(type(value) is not bool for value in filters.values())):
        raise ValueError("Invalid device type filters")
    return filters


class SettingsFile:
    def __init__(self, filename, validate):
        config = Path(os.environ.get("XDG_CONFIG_HOME", ""))
        if not config.is_absolute():
            config = Path.home() / ".config"
        self.path = config / "level-dash" / filename
        self.validate = validate
        self.lock = Lock()

    def read(self, **options):
        try:
            return self.validate(json.loads(self.path.read_text(encoding="utf-8")), **options)
        except FileNotFoundError:
            return None

    def save(self, value, *, create_only=False):
        self.validate(value)
        with self.lock:
            if create_only and self.path.exists():
                return False
            self.path.parent.mkdir(parents=True, exist_ok=True)
            with NamedTemporaryFile(
                mode="w", encoding="utf-8", dir=self.path.parent, delete=False
            ) as temp:
                pending = Path(temp.name)
                try:
                    json.dump(value, temp, ensure_ascii=False, indent=2)
                    temp.write("\n")
                    temp.flush()
                    os.fsync(temp.fileno())
                    os.replace(pending, self.path)
                finally:
                    pending.unlink(missing_ok=True)
            folder = os.open(self.path.parent, os.O_RDONLY)
            try:
                os.fsync(folder)
            finally:
                os.close(folder)
        return True
