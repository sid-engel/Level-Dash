"use strict";

const parkedWidgets = document.getElementById("parked-widgets").content;
const el = (id) => document.getElementById(id) ?? parkedWidgets.getElementById(id);
const number = new Intl.NumberFormat();
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: "short" });
const percent = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const relative = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });
const nameOrder = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" }).compare;
const threshold = 85;
const displayed = 3;
const windowMs = 15 * 60_000;
let history = [];
const onlineSeries = [
  { key: "servers", label: "Servers", color: "#c1de9d", dash: [] },
  { key: "workstations", label: "Workstations", color: "#a9cff5", dash: [6, 3] },
];
const utilizationSeries = [
  { key: "cpu", label: "CPU", color: "#c1de9d", dash: [] },
  { key: "ram", label: "RAM", color: "#a9cff5", dash: [6, 3] },
  { key: "disk", label: "Disk", color: "#f0c48b", dash: [2, 3] },
];
let refreshing = false;
let lastInventory;
const watchFilters = Object.fromEntries([
  ["uptime", "Longest uptime", renderUptime],
  ["offline", "Offline devices", renderOffline],
  ["utilization", "Busiest devices", renderPressure],
  ["high-usage", "High usage", renderPressure],
  ["updates", "Updates by device", renderUpdates, () => lastUpdatesSnapshot],
  ["update-count", "Pending updates", renderUpdateCount, () => lastUpdatesSnapshot],
  ["alerts", "Recent alerts", renderAlerts, () => lastAlertsSnapshot],
].map(([id, label, render, snapshot = () => watchSnapshot]) => [id, {
  label, render, snapshot, endpoint: `/api/${id}-filters`,
  controls: { servers: el(`${id}-servers`), workstations: el(`${id}-workstations`) },
  selected: { servers: true, workstations: true },
  pending: null, saving: false, error: "",
}]));
let watchSnapshot = null;

function matchesType(watch, type, includeUnknown = true) {
  const { servers, workstations } = watch.selected;
  if (type === "SERVER") return servers;
  if (type === "WORKSTATION") return workstations;
  return includeUnknown && servers && workstations;
}

function watchEmpty(watch, fallback) {
  return watch.selected.servers || watch.selected.workstations ? fallback : "Select servers or workstations.";
}

function node(tag, text, className = "") {
  const item = document.createElement(tag);
  item.className = className;
  item.textContent = text;
  return item;
}

function deviceIcon(type) {
  const kind = { SERVER: ["server", "Server"], WORKSTATION: ["workstation", "Workstation"] }[type];
  const icon = node("span", "", `type-icon ${kind?.[0] || "unknown"}`);
  icon.setAttribute("role", "img");
  icon.setAttribute("aria-label", kind?.[1] || "Device type unknown");
  return icon;
}

function deviceLabel(device, type) {
  const label = node("div", "", "device-label");
  const identity = node("div", "", "device-identity");
  const group = device.group?.join(" / ") || "Ungrouped";
  const name = node("strong", device.name || "Unnamed device", "device-name");
  name.title = name.textContent;
  label.append(name, node("span", group, "device-group"));
  identity.append(deviceIcon(type), label);
  return identity;
}

function showRows(id, rows, fallback) {
  el(id).replaceChildren(...(rows.length ? rows : [node("li", fallback, "empty")]));
}

function renderDeviceStatus(id, label, counts, unknown) {
  const { total, online, offline } = counts;
  const count = (value) => total || !unknown ? number.format(value) : "—";
  el(`${id}-online`).textContent = count(online);
  el(`${id}-online-share`).textContent = total
    ? `of ${number.format(total)} ${label}`
    : unknown ? "Count unavailable" : `No ${label} in fleet`;
  el(`${id}-offline`).textContent = count(offline);
  el(`${id}-offline-detail`).textContent = unknown
    ? `${number.format(unknown)} ${unknown === 1 ? "device type" : "device types"} unknown`
    : "Agent disconnected";
}

function renderFleet(devices, summaries) {
  const online = devices.filter((device) => device.online === true).length;
  const offline = devices.filter((device) => device.online === false).length;
  const types = {
    SERVER: { online: 0, offline: 0, total: 0 },
    WORKSTATION: { online: 0, offline: 0, total: 0 },
  };
  for (const device of devices) {
    const type = summaries[device.id]?.type;
    if (!Object.hasOwn(types, type)) continue;
    const counts = types[type];
    counts.total += 1;
    if (device.online === true) counts.online += 1;
    if (device.online === false) counts.offline += 1;
  }

  const servers = types.SERVER;
  const workstations = types.WORKSTATION;
  const unknown = devices.length - servers.total - workstations.total;
  el("total").textContent = number.format(devices.length);
  el("fleet-status").textContent = `${number.format(online)} online · ${number.format(offline)} offline`;
  renderDeviceStatus("server", "servers", servers, unknown);
  renderDeviceStatus("workstation", "workstations", workstations, unknown);
  el("server-offline-card").classList.toggle("warning", servers.offline > 0);
}

function renderPressure(devices, summaries) {
  const resources = ["CPU", "RAM", "Disk"];
  const online = devices.filter((device) => device.online === true);
  const ranked = online.flatMap((device) => {
    const data = summaries[device.id];
    const values = fleetData.usageValues(data);
    const peak = Math.max(...values.map((value) => value ?? -1));
    if (peak < 0 || data?.online === false) return [];
    return [{ device, peak, type: data?.type, label: resources[values.indexOf(peak)] }];
  }).sort((a, b) => b.peak - a.peak || nameOrder(a.device.name, b.device.name));
  const highWatch = watchFilters["high-usage"];
  const highReadings = ranked.filter(({ type }) => matchesType(highWatch, type));
  const matchingHigh = online.some((device) => matchesType(highWatch, summaries[device.id]?.type));
  const high = highReadings.filter(({ peak }) => peak >= threshold).length;
  el("high").textContent = highReadings.length || !matchingHigh ? number.format(high) : "—";
  el("coverage").textContent = `CPU, RAM, or disk ≥ ${threshold}%`;
  el("detail-sync").textContent = `Utilization reported by ${ranked.length} of ${online.length} online devices`;
  const watch = watchFilters.utilization;
  const rows = ranked.filter(({ type }) => matchesType(watch, type)).slice(0, displayed)
    .map(({ device, peak, type, label }) => {
      const row = node("li", "");
      const reading = node("div", "", "reading");
      reading.append(node("span", label), node("strong", `${percent.format(peak)}%`, peak >= threshold ? "alert" : ""));
      row.append(deviceLabel(device, type), reading);
      return row;
    });
  const matchingOnline = online.some((device) => matchesType(watch, summaries[device.id]?.type));
  showRows("pressure", rows, watchEmpty(watch,
    matchingOnline ? "Utilization readings unavailable." : "No matching online devices."));

}

function timeAgo(at) {
  if (!Number.isFinite(at) || at <= 0) return "Unknown";
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60_000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return relative.format(-minutes, "minute");
  if (minutes < 1440) return relative.format(-Math.floor(minutes / 60), "hour");
  return relative.format(-Math.floor(minutes / 1440), "day");
}

function renderOffline(devices, summaries) {
  const watch = watchFilters.offline;
  const ranked = devices.filter((device) =>
    device.online === false && matchesType(watch, summaries[device.id]?.type)
  ).map((device) => {
    const data = summaries[device.id];
    return { device, at: Date.parse(data?.lastSeenAt), server: data?.type === "SERVER" };
  }).sort((a, b) => Number(b.server) - Number(a.server) || (b.at || 0) - (a.at || 0)
    || nameOrder(a.device.name, b.device.name));
  const rows = ranked.slice(0, displayed).map(({ device, at }) => {
    const row = node("li", "");
    const time = node("span", timeAgo(at), "last-seen");
    if (Number.isFinite(at)) time.title = new Date(at).toLocaleString();
    row.append(deviceLabel(device, summaries[device.id]?.type), time);
    return row;
  });
  showRows("offline-list", rows, watchEmpty(watch, "No matching offline devices."));
}

function showFilterError(watch, message) {
  watch.error = message;
  const notice = el("watch-filter-error");
  const errors = Object.values(watchFilters).map(({ error }) => error).filter(Boolean);
  notice.textContent = errors.join(" ");
  notice.hidden = !errors.length;
}

function redrawWatch(watch) {
  const snapshot = watch.snapshot();
  if (snapshot) watch.render(...snapshot);
}

async function loadWatchFilters(watch) {
  try {
    const response = await fetch(watch.endpoint, { cache: "no-store" });
    if (!response.ok) throw new Error("Unavailable");
    watch.selected = (await response.json()) ?? watch.selected;
    for (const [key, input] of Object.entries(watch.controls)) input.checked = watch.selected[key];
    redrawWatch(watch);
  } catch {
    showFilterError(watch, `Could not load filters for ${watch.label}.`);
  } finally {
    for (const input of Object.values(watch.controls)) input.disabled = false;
  }
}

async function saveWatchFilters(watch) {
  if (watch.saving) return;
  watch.saving = true;
  while (watch.pending) {
    const filters = watch.pending;
    watch.pending = null;
    let saved = false;
    try {
      const response = await fetch(watch.endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(filters),
      });
      saved = response.ok;
    } catch {
      // Report a failed request the same way as a rejected save.
    }
    showFilterError(watch, saved ? "" : `Could not save filters for ${watch.label}.`);
  }
  watch.saving = false;
}

function renderUptime(devices, summaries) {
  const watch = watchFilters.uptime;
  const now = Date.now();
  const online = devices.filter((device) => {
    const detail = summaries[device.id];
    return device.online === true && detail?.online !== false
      && matchesType(watch, detail?.type, false);
  });
  const ranked = online.flatMap((device) => {
    const data = summaries[device.id];
    const at = [data.uptimeStartedAt, data.lastRebootAt]
      .map((value) => Date.parse(value))
      .find((value) => Number.isFinite(value) && value > 0 && value <= now);
    return at === undefined ? [] : [{ device, at, type: data.type }];
  }).sort((a, b) => a.at - b.at || nameOrder(a.device.name, b.device.name));
  const rows = ranked.slice(0, displayed).map(({ device, at, type }) => {
    const row = node("li", "");
    const hours = Math.floor((now - at) / 3_600_000);
    const days = Math.floor(hours / 24);
    const minutes = Math.floor((now - at) / 60_000) % 60;
    const duration = days ? `${number.format(days)}d ${hours % 24}h`
      : hours ? `${hours}h ${minutes}m` : `${minutes}m`;
    const reading = node("strong", duration, "uptime-reading");
    reading.title = `Booted ${new Date(at).toLocaleString()}`;
    row.append(deviceLabel(device, type), reading);
    return row;
  });
  showRows("uptime-list", rows, watchEmpty(watch,
    online.length ? "Boot times unavailable." : "No matching online devices."));
}

const updateWidgets = [el("updates-summary"), el("pending-updates")].map((element) => element.closest("[data-widget]"));
let updatingPatchCounts = false;
let lastUpdatesSnapshot;

function pendingUpdates(devices, watch) {
  return devices.filter((device) =>
    Number.isInteger(device.availableCount) && device.availableCount > 0 && matchesType(watch, device.type)
  );
}

function updateTotal(devices) {
  return devices.reduce((count, device) => count + device.availableCount, 0);
}

function renderUpdateCount(devices, stale) {
  const total = updateTotal(pendingUpdates(devices, watchFilters["update-count"]));
  el("pending-updates").textContent = number.format(total);
  el("pending-updates-stale").hidden = !stale;
}

function renderUpdates(devices, stale) {
  const watch = watchFilters.updates;
  const summaries = watchSnapshot?.[1];
  const pending = pendingUpdates(devices, watch)
    .sort((a, b) => b.availableCount - a.availableCount || nameOrder(a.name, b.name));
  const total = updateTotal(pending);
  const summary = el("updates-summary");
  const updates = `${number.format(total)} ${total === 1 ? "update" : "updates"}`;
  const deviceCount = `${number.format(pending.length)} ${pending.length === 1 ? "device" : "devices"}`;
  summary.textContent = `${updates} · ${deviceCount}${stale ? " · stale" : ""}`;
  summary.classList.toggle("stale", stale);
  const rows = pending.slice(0, displayed).map((device) => {
    const row = node("li", "");
    const count = node("strong", `${number.format(device.availableCount)} pending`, "update-count");
    const at = Date.parse(summaries?.[device.id]?.lastSeenAt);
    const seen = node("span", `Last seen: ${timeAgo(at)}`, "update-last-seen");
    if (Number.isFinite(at) && at > 0) seen.title = new Date(at).toLocaleString();
    const status = node("div", "", "update-status");
    status.append(count, seen);
    row.append(deviceLabel(device, device.type), status);
    return row;
  });
  showRows("updates-list", rows, watchEmpty(watch, "No available updates for matching devices."));
}

async function refreshUpdates() {
  if (updatingPatchCounts || updateWidgets.every((widget) => !widget.isConnected)) return;
  updatingPatchCounts = true;
  try {
    const response = await fetch("/api/updates", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok || !Array.isArray(data.devices)) throw new Error("Unavailable");
    lastUpdatesSnapshot = [data.devices, Boolean(data.error)];
    redrawWatch(watchFilters.updates);
    redrawWatch(watchFilters["update-count"]);
  } catch {
    if (lastUpdatesSnapshot) {
      lastUpdatesSnapshot[1] = true;
      redrawWatch(watchFilters.updates);
      redrawWatch(watchFilters["update-count"]);
    } else {
      el("updates-summary").textContent = "Unavailable";
      el("pending-updates").textContent = "—";
      showRows("updates-list", [], "Could not load update counts from Level.");
    }
  } finally {
    updatingPatchCounts = false;
  }
}

const alertsWidget = el("alerts-list").closest("[data-widget]");
const severityRank = { EMERGENCY: 4, CRITICAL: 3, WARNING: 2, INFORMATION: 1 };
const severityLabel = { EMERGENCY: "Emergency", CRITICAL: "Critical", WARNING: "Warning", INFORMATION: "Info" };
let refreshingAlerts = false;
let lastAlertsSnapshot;

function renderAlerts(alerts, activeCount, stale) {
  const watch = watchFilters.alerts;
  const [devices = [], summaries = {}] = watchSnapshot || [];
  const byId = new Map(devices.map((device) => [device.id, device]));
  const shown = alerts.flatMap((alert) => {
    const type = summaries[alert.deviceId]?.type;
    if (!matchesType(watch, type)) return [];
    const at = Date.parse(alert.resolved ? alert.resolvedAt : alert.startedAt);
    return [{ alert, type, at, started: Date.parse(alert.startedAt) }];
  }).sort((a, b) => Number(a.alert.resolved) - Number(b.alert.resolved)
    || (a.alert.resolved ? 0 : severityRank[b.alert.severity] - severityRank[a.alert.severity])
    || (b.started || 0) - (a.started || 0));
  const summary = el("alerts-summary");
  summary.textContent = `${number.format(activeCount)} active${stale ? " · stale" : ""}`;
  summary.classList.toggle("stale", stale);
  summary.classList.toggle("has-active", activeCount > 0);
  const rows = shown.slice(0, displayed).map(({ alert, type, at }) => {
    const row = node("li", "", alert.resolved ? "resolved" : "active");
    const identity = node("div", "", "device-identity");
    const label = node("div", "", "device-label");
    const name = node("strong", alert.name || "Alert", "device-name");
    name.title = name.textContent;
    const device = byId.get(alert.deviceId);
    const where = [alert.device || device?.name || "Unknown device", device?.group?.join(" / ")].filter(Boolean).join(" · ");
    label.append(name, node("span", where, "device-group"));
    const badge = node("span", severityLabel[alert.severity], `severity ${alert.severity.toLowerCase()}`);
    identity.append(badge, label);
    const when = node("span", `${alert.resolved ? "Resolved" : "Active"} ${shortAge(at)}`, "alert-time");
    if (Number.isFinite(at)) when.title = new Date(at).toLocaleString();
    row.append(identity, when);
    return row;
  });
  showRows("alerts-list", rows, watchEmpty(watch, "No recent alerts for matching devices."));
}

function shortAge(at) {
  if (!Number.isFinite(at) || at <= 0) return "";
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h`;
  return `${number.format(Math.floor(minutes / 1440))}d`;
}

async function refreshAlerts() {
  if (refreshingAlerts || !alertsWidget.isConnected) return;
  refreshingAlerts = true;
  try {
    const response = await fetch("/api/alerts", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok || !Array.isArray(data.alerts)) throw new Error("Unavailable");
    lastAlertsSnapshot = [data.alerts, data.activeCount, Boolean(data.error)];
    redrawWatch(watchFilters.alerts);
  } catch {
    if (lastAlertsSnapshot) {
      lastAlertsSnapshot[2] = true;
      redrawWatch(watchFilters.alerts);
    } else {
      el("alerts-summary").textContent = "Unavailable";
      showRows("alerts-list", [], "Could not load alerts from Level.");
    }
  } finally {
    refreshingAlerts = false;
  }
}

function drawChart(id, series, now) {
  const canvas = el(id);
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (width < 75 || height < 22) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  const left = 39;
  const right = width - 11;
  const margin = height < 40 ? 5 : 10;
  const top = margin;
  const bottom = height - margin;
  const from = now - windowMs;
  const samples = history.filter((point) => point.at >= from && point.at <= now);
  ctx.font = "11px Arial";
  ctx.fillStyle = "#bfccb6";
  ctx.textBaseline = "middle";
  ctx.strokeStyle = "#41513e";
  for (const level of (height < 40 ? [0, 100] : [0, 50, 100])) {
    const y = bottom - level / 100 * (bottom - top);
    ctx.fillText(`${level}%`, 0, y);
    ctx.beginPath();
    ctx.moveTo(left, y);
    ctx.lineTo(right, y);
    ctx.stroke();
  }

  const readings = [];
  for (const { key, label, color, dash } of series) {
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 2;
    ctx.setLineDash(dash);
    let previous;
    let lastValue = null;
    for (const sample of samples) {
      const value = sample[key];
      if (value == null) {
        previous = null;
        continue;
      }
      const x = left + (sample.at - from) / windowMs * (right - left);
      const y = bottom - value / 100 * (bottom - top);
      if (previous && sample.at - previous.at <= 90_000) {
        ctx.beginPath();
        ctx.moveTo(previous.x, previous.y);
        ctx.lineTo(x, y);
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.arc(x, y, 2.3, 0, 2 * Math.PI);
      ctx.fill();
      previous = { x, y, at: sample.at };
      lastValue = value;
    }
    readings.push(`${label} ${lastValue === null ? "unavailable" : `${percent.format(lastValue)}%`}`);
  }
  canvas.setAttribute("aria-label", `Last 15 minutes. Latest plotted readings: ${readings.join(", ")}.`);
}

function drawCharts() {
  const now = Date.now();
  drawChart("connectivity-graph", onlineSeries, now);
  drawChart("utilization-graph", utilizationSeries, now);
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const response = await fetch("/api/fleet", { cache: "no-store" });
    const inventory = await response.json();
    history = inventory.history || [];
    if (!response.ok) throw new Error(inventory.error || "Could not load the Level inventory.");
    if (!inventory.devices) return;
    const updated = new Date(inventory.updatedAt);
    if (updated.getTime() !== lastInventory?.getTime()) {
      const { devices, summaries } = inventory;
      lastInventory = updated;
      watchSnapshot = [devices, summaries];
      renderFleet(...watchSnapshot);
      renderPressure(...watchSnapshot);
      renderOffline(...watchSnapshot);
      renderUptime(...watchSnapshot);
      redrawWatch(watchFilters.updates);
      redrawWatch(watchFilters.alerts);
    }
    if (inventory.error) throw new Error(inventory.error);
    el("sync").textContent = `Updated ${clock.format(lastInventory)}`;
    el("notice").hidden = true;
  } catch (error) {
    el("sync").textContent = lastInventory ? `Last inventory ${clock.format(lastInventory)}` : "Inventory unavailable";
    el("notice").textContent = error instanceof TypeError ? "Could not reach the local dashboard." : error.message;
    el("notice").hidden = false;
  } finally {
    drawCharts();
    refreshing = false;
  }
}

const fullscreen = el("fullscreen");
fullscreen.hidden = !document.fullscreenEnabled;
fullscreen.addEventListener("click", async () => {
  if (document.fullscreenElement) await document.exitFullscreen();
  else await document.documentElement.requestFullscreen().catch(() => { fullscreen.hidden = true; });
});
document.addEventListener("fullscreenchange", () => {
  fullscreen.textContent = document.fullscreenElement ? "Exit full screen" : "Full screen";
});

function updateClock() {
  el("clock").textContent = clock.format(new Date());
}
const graphResize = new ResizeObserver(drawCharts);
for (const id of ["connectivity-graph", "utilization-graph"]) graphResize.observe(el(id));
for (const watch of Object.values(watchFilters)) {
  for (const input of Object.values(watch.controls)) {
    input.addEventListener("change", () => {
      watch.selected = Object.fromEntries(Object.entries(watch.controls).map(([key, control]) => [key, control.checked]));
      redrawWatch(watch);
      watch.pending = watch.selected;
      saveWatchFilters(watch);
    });
  }
  loadWatchFilters(watch);
}
updateClock();
setInterval(updateClock, 15_000);
refresh();
setInterval(refresh, 15_000);
refreshUpdates();
setInterval(refreshUpdates, 60_000);
refreshAlerts();
setInterval(refreshAlerts, 60_000);
const updateVisibility = new MutationObserver(() => { refreshUpdates(); refreshAlerts(); });
updateVisibility.observe(el("wallboard-grid"), { childList: true });
