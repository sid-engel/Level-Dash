"use strict";

(() => {
  const byId = (id) => document.getElementById(id);
  const board = byId("wallboard");
  const grid = byId("wallboard-grid");
  const header = byId("wallboard-header");
  const editor = byId("layout-editor");
  const settings = byId("layout-settings");
  const status = byId("layout-status");
  const widgetPicker = byId("layout-widget");
  const addPicker = byId("layout-available");
  const addButton = byId("layout-add");
  const removeButton = byId("layout-remove");
  const geometry = byId("layout-geometry");
  const parked = byId("parked-widgets").content;
  const fields = Object.fromEntries(["x", "y", "w", "h"].map((key) => [key, byId(`layout-${key}`)]));
  const widgets = Object.fromEntries([...board.querySelectorAll("[data-widget]")].map((node) => [node.dataset.widget, node]));
  const legacyStorageKey = "level-dash.wallboard-layout.v1";
  const columns = 4;
  const rows = 3;
  const step = 0.5;
  const defaults = {
    title:                 { x: 0, w: 3 },
    clock:                 { x: 3, w: 1 },
    "server-online":       { x: 0, y: 0, w: 1, h: 1 },
    "server-offline":      { x: 1, y: 0, w: 1, h: 1 },
    "workstation-online":  { x: 2, y: 0, w: 0.5, h: 1 },
    "workstation-offline": { x: 2.5, y: 0, w: 0.5, h: 1 },
    fleet:                 { x: 3, y: 0, w: 0.5, h: 1 },
    "high-usage":          { x: 3.5, y: 0, w: 0.5, h: 0.5 },
    "update-count":       { x: 3.5, y: 0.5, w: 0.5, h: 0.5 },
    connectivity:         { x: 0, y: 1, w: 2, h: 1 },
    utilization:          { x: 2, y: 1, w: 2, h: 1 },
    "offline-watch":       { x: 0, y: 2, w: 1, h: 1 },
    "utilization-watch":   { x: 1, y: 2, w: 1, h: 1 },
    "uptime-watch":        { x: 2, y: 2, w: 1, h: 1 },
    "updates-watch":       { x: 3, y: 2, w: 1, h: 1 },
    "alerts-watch":        { x: 3, y: 2, w: 1, h: 1 },
  };
  // Available from Settings but not on the stock board, which is already full.
  const offByDefault = new Set(["alerts-watch"]);
  const ids = Object.keys(defaults);
  const workstationIds = ["workstation-online", "workstation-offline"];
  const headerIds = new Set([...header.children].map((node) => node.dataset.widget));
  const inHeader = (id) => headerIds.has(id);
  for (const id of ids) {
    defaults[id].title = widgets[id].querySelector("[data-widget-title]").textContent.trim();
    defaults[id].visible = !offByDefault.has(id);
  }

  const formerTitles = {
    fleet: "Managed devices",
    "high-usage": "High utilization",
    connectivity: "Connectivity",
    utilization: "Fleet utilization",
    "offline-watch": "Offline watch",
    "utilization-watch": "Utilization watch",
    "updates-watch": "Updates available",
  };

  function refreshDefaultTitles(layout) {
    return Object.fromEntries(Object.entries(layout).map(([id, rect]) => [
      id, rect.title === formerTitles[id] ? { ...rect, title: defaults[id].title } : rect,
    ]));
  }

  function activeWidgets(layout) {
    return Object.fromEntries(Object.entries(layout).flatMap(([id, { visible, ...rect }]) =>
      visible === false ? [] : [[id, rect]]
    ));
  }

  const defaultLayout = activeWidgets(defaults);
  let saved = defaultLayout;
  let draft = null;
  let selected = ids[0];
  let gesture;
  let saving = false;
  let loadError = "";

  function clamp(value, min, max) {
    return Math.max(min, Math.min(value, max));
  }

  function constrain(rect) {
    const w = clamp(rect.w, step, columns);
    const result = { ...rect, x: clamp(rect.x, 0, columns - w), w };
    if (rect.h === undefined) return result;
    result.h = clamp(rect.h, step, rows);
    result.y = clamp(rect.y, 0, rows - result.h);
    return result;
  }

  function overlaps(a, b) {
    return a.x < b.x + b.w && a.x + a.w > b.x
      && (a.h === undefined || (a.y < b.y + b.h && a.y + a.h > b.y));
  }

  function same(a, b) {
    return ["x", "y", "w", "h"].every((key) => a[key] === b[key]);
  }

  function findSlot(rect, occupied) {
    let best;
    let distance = Infinity;
    const horizontal = rect.h === undefined;
    const lastRow = horizontal ? 0 : rows - rect.h;
    for (let y = 0; y <= lastRow; y += step) {
      for (let x = 0; x <= columns - rect.w; x += step) {
        const candidate = horizontal ? { ...rect, x } : { ...rect, x, y };
        const cost = Math.abs(x - rect.x) + (horizontal ? 0 : Math.abs(y - rect.y));
        if (cost >= distance || occupied.some((item) => overlaps(candidate, item))) continue;
        best = candidate;
        distance = cost;
      }
    }
    return best;
  }

  function migrate(stored, browserOnly = false) {
    const optional = ["uptime-watch", "updates-watch", "update-count", "alerts-watch", ...workstationIds];
    const oldIds = ids.filter((id) => (optional.includes(id) ? Boolean(stored?.[id])
      : !browserOnly || !inHeader(id)));
    if (!stored || !oldIds.every((id) => {
      const rect = stored[id];
      return rect && ["x", "y", "w", "h"].every((key) => Number.isFinite(rect[key]));
    })) return null;

    const migrated = { ...defaults };
    for (const id of optional) if (!stored[id]) delete migrated[id];
    const body = oldIds.filter((id) => !inHeader(id) && stored[id].visible !== false);
    const extent = Math.max(1, ...body.map((id) => stored[id].y + stored[id].h));
    const offset = browserOnly ? 0 : 1;
    const ratio = Math.min(1, rows / Math.max(1, extent - offset));
    const snap = (value) => Math.round(value / step) * step;
    const occupied = { header: [], body: [] };
    oldIds.sort((a, b) => stored[a].y - stored[b].y || stored[a].x - stored[b].x);
    for (const id of oldIds) {
      const old = stored[id];
      const region = inHeader(id) ? "header" : "body";
      const horizontal = browserOnly ? 3 : 1;
      const rect = {
        title: old.title || defaults[id].title, visible: old.visible ?? true,
        x: snap(old.x / horizontal), w: snap(old.w / horizontal),
      };
      if (region === "body") {
        rect.y = snap(Math.max(0, old.y - offset) * ratio);
        rect.h = snap(old.h * ratio);
      }
      const bounded = constrain(rect);
      const slot = bounded.visible ? findSlot(bounded, occupied[region]) : bounded;
      if (!slot) {
        return Object.fromEntries(ids.map((key) => [key, {
          ...defaults[key],
          title: stored[key]?.title || defaults[key].title,
          visible: stored[key]?.visible ?? defaults[key].visible,
        }]));
      }
      migrated[id] = slot;
      if (slot.visible) occupied[region].push(slot);
    }
    return addUpdateCountWidget(addUpdatesWidget(addWorkstationWidgets(addUptimeWidget(migrated))));
  }

  function addUptimeWidget(layout) {
    if (layout["uptime-watch"]) return layout;
    const uptime = defaults["uptime-watch"];
    const occupied = Object.entries(layout).filter(([id, rect]) => !inHeader(id) && rect.visible).map(([, rect]) => rect);
    for (const width of [2, 1.5, 1]) {
      const slot = findSlot(constrain({ ...uptime, w: width }), occupied);
      if (slot) return { ...layout, "uptime-watch": slot };
    }
    const offline = layout["offline-watch"];
    const utilization = layout["utilization-watch"];
    if (offline.visible && utilization.visible && same(offline, { x: 0, y: 2, w: 2, h: 1 })
        && same(utilization, { x: 2, y: 2, w: 2, h: 1 })) {
      return {
        ...layout,
        "offline-watch": { ...offline, w: 1.5 },
        "utilization-watch": { ...utilization, x: 1.5, w: 1.5 },
        "uptime-watch": { ...uptime, x: 3 },
      };
    }
    return { ...layout, "uptime-watch": { ...uptime, visible: false } };
  }

  function addWorkstationWidgets(layout) {
    const missing = workstationIds.filter((id) => !layout[id]);
    if (!missing.length) return layout;

    const result = { ...layout };
    const occupied = Object.entries(result)
      .filter(([id, rect]) => !inHeader(id) && rect.visible)
      .map(([, rect]) => rect);
    for (const [w, h] of [[1, 1], [0.5, 1], [1, 0.5], [0.5, 0.5]]) {
      const started = defaults[missing[0]];
      const slot = findSlot(constrain({ ...started, w: w * missing.length, h }), occupied);
      if (!slot) continue;
      missing.forEach((id, index) => {
        result[id] = { ...defaults[id], x: slot.x + index * w, y: slot.y, w, h };
      });
      return result;
    }

    const stockMetricRow = ["server-online", "server-offline", "fleet", "high-usage"]
      .every((id, index) => same(layout[id], { x: index, y: 0, w: 1, h: 1 }) && layout[id].visible);
    if (missing.length === 2 && stockMetricRow) {
      for (const id of ["fleet", "high-usage", ...missing]) {
        const { x, y, w, h } = defaults[id];
        result[id] = { ...(layout[id] || defaults[id]), x, y, w, h };
      }
      return result;
    }

    for (const id of missing) {
      const slot = findSlot({ ...defaults[id], h: step }, occupied);
      result[id] = slot ?? { ...defaults[id], visible: false };
      if (slot) occupied.push(slot);
    }
    return result;
  }

  function addUpdatesWidget(layout) {
    if (layout["updates-watch"]) return layout;
    const widget = defaults["updates-watch"];
    const occupied = Object.entries(layout)
      .filter(([id, rect]) => !inHeader(id) && rect.visible)
      .map(([, rect]) => rect);
    for (const [w, h] of [[2, 1], [1.5, 1], [1, 1], [2, 0.5], [1.5, 0.5], [1, 0.5], [0.5, 0.5]]) {
      const slot = findSlot(constrain({ ...widget, w, h }), occupied);
      if (slot) return { ...layout, "updates-watch": slot };
    }

    const stockPositions = {
      "offline-watch": { x: 0, y: 2, w: 1.5, h: 1 },
      "utilization-watch": { x: 1.5, y: 2, w: 1.5, h: 1 },
      "uptime-watch": { x: 3, y: 2, w: 1, h: 1 },
    };
    if (Object.entries(stockPositions).every(([id, rect]) => layout[id]?.visible && same(layout[id], rect))) {
      const result = { ...layout, "updates-watch": widget };
      for (const id of Object.keys(stockPositions)) {
        const { x, y, w, h } = defaults[id];
        result[id] = { ...result[id], x, y, w, h };
      }
      return result;
    }
    return { ...layout, "updates-watch": { ...widget, visible: false } };
  }

  function addUpdateCountWidget(layout) {
    if (layout["update-count"]) return layout;
    const widget = defaults["update-count"];
    const occupied = Object.entries(layout)
      .filter(([id, rect]) => !inHeader(id) && rect.visible)
      .map(([, rect]) => rect);
    for (const h of [1, 0.5]) {
      const slot = findSlot(constrain({ ...widget, h }), occupied);
      if (slot) return { ...layout, "update-count": slot };
    }
    const high = layout["high-usage"];
    if (high.visible && same(high, { x: 3.5, y: 0, w: 0.5, h: 1 })) {
      return { ...layout, "high-usage": { ...high, h: 0.5 }, "update-count": widget };
    }
    return { ...layout, "update-count": { ...widget, visible: false } };
  }

  function legacyLayout() {
    try {
      const legacy = migrate(JSON.parse(localStorage.getItem(legacyStorageKey)), true);
      return legacy ? refreshDefaultTitles(activeWidgets(legacy)) : null;
    } catch {
      return null;
    }
  }

  async function writeLayout(layout, migrate = false) {
    const headers = { "Content-Type": "application/json" };
    if (migrate) headers["If-None-Match"] = "*";
    return fetch("/api/layout", {
      method: "PUT", headers, body: JSON.stringify({ version: 5, titleRevision: 1, widgets: layout }),
    });
  }

  async function readLayout() {
    const response = await fetch("/api/layout", { cache: "no-store" });
    if (!response.ok) throw new Error("The saved layout could not be read.");
    const document = await response.json();
    if (!document) return null;
    if (document.version === 5) {
      return document.titleRevision === 1 ? document.widgets : refreshDefaultTitles(document.widgets);
    }
    const legacy = document.version === 4
      ? addUpdateCountWidget(addUpdatesWidget(addWorkstationWidgets(document.widgets)))
      : migrate(document.widgets);
    return legacy ? refreshDefaultTitles(activeWidgets(legacy)) : null;
  }

  async function load() {
    try {
      const onDisk = await readLayout();
      if (onDisk) {
        saved = onDisk;
      } else {
        const migrated = legacyLayout();
        if (migrated) {
          saved = migrated;
          const response = await writeLayout(migrated, true);
          if (response.status === 412) saved = (await readLayout()) || migrated;
          else if (!response.ok) loadError = "The previous layout could not be saved to disk. Try Save layout.";
        }
      }
    } catch {
      loadError = "The saved layout could not be loaded. You can save a new layout from this preview.";
    } finally {
      settings.disabled = false;
      render();
    }
  }

  function arrange(layout, id, target) {
    const next = constrain(target);
    const result = { ...layout, [id]: next };
    const horizontal = inHeader(id);
    const region = Object.keys(layout).filter((other) => inHeader(other) === horizontal);
    const obstructing = region
      .filter((other) => other !== id && overlaps(layout[other], next))
      .sort((a, b) => layout[a].y - layout[b].y || layout[a].x - layout[b].x);
    const original = layout[id];
    if (obstructing.length === 1 && same(layout[obstructing[0]], next)
        && original.w === next.w && original.h === next.h) {
      const swapped = { ...layout[obstructing[0]], x: original.x };
      if (!horizontal) swapped.y = original.y;
      result[obstructing[0]] = swapped;
      return result;
    }

    const occupied = Object.entries(result)
      .filter(([other]) => region.includes(other) && !obstructing.includes(other))
      .map(([, rect]) => rect);
    for (const other of obstructing) {
      const rect = findSlot(layout[other], occupied);
      if (!rect) return layout;
      result[other] = rect;
      occupied.push(rect);
    }
    return result;
  }

  function syncPicker(picker, choices, emptyLabel) {
    const idsInPicker = [...picker.options].map((option) => option.value);
    const selection = picker.value;
    if (!choices.length) {
      if (idsInPicker.length !== 1 || idsInPicker[0] !== "") {
        picker.replaceChildren(new Option(emptyLabel, ""));
      }
    } else if (choices.length !== idsInPicker.length
        || choices.some(([id], index) => id !== idsInPicker[index])) {
      picker.replaceChildren(...choices.map(([id, title]) => new Option(title, id)));
      if (choices.some(([id]) => id === selection)) picker.value = selection;
    } else {
      choices.forEach(([, title], index) => { picker.options[index].text = title; });
    }
    picker.disabled = !choices.length;
  }

  function render() {
    const layout = draft || saved;
    const added = ids.filter((id) => Object.hasOwn(layout, id));
    header.hidden = !added.some(inHeader);
    grid.hidden = !added.some((id) => !inHeader(id));
    byId("wallboard-empty").hidden = Boolean(draft) || added.length > 0;
    for (const id of ids) {
      const rect = layout[id];
      const node = widgets[id];
      if (!rect) {
        if (node.parentNode !== parked) parked.append(node);
        continue;
      }
      const { x, y, w, h, title } = rect;
      const horizontal = inHeader(id);
      const region = horizontal ? header : grid;
      if (node.parentNode !== region) region.append(node);
      node.style.gridColumn = `${x / step + 1} / span ${w / step}`;
      if (!horizontal) node.style.gridRow = `${y / step + 1} / span ${h / step}`;
      node.style.order = String((y ?? 0) * columns / (step * step) + x / step);
      node.toggleAttribute("data-wide", w >= 2);
      node.toggleAttribute("data-half-height", h === step);
      node.toggleAttribute("data-narrow", w === 1);
      node.querySelector("[data-widget-title]").textContent = title;
      const input = node.querySelector(".widget-title-input");
      if (document.activeElement !== input) input.value = title;
      node.querySelector(".widget-units").textContent = horizontal ? `${w}u wide` : `${w} × ${h}`;
      node.toggleAttribute("data-selected", Boolean(draft) && id === selected);
    }
    if (!draft) return;

    if (!Object.hasOwn(draft, selected)) selected = added[0];
    const available = ids.filter((id) => !Object.hasOwn(draft, id));
    syncPicker(widgetPicker, added.map((id) => [id, draft[id].title]), "No widgets added");
    syncPicker(addPicker, available.map((id) => [id, defaults[id].title]), "All widgets added");
    addButton.disabled = !available.length;
    removeButton.disabled = !selected;
    geometry.hidden = !selected;
    if (!selected) return;

    const rect = draft[selected];
    const horizontal = inHeader(selected);
    widgetPicker.value = selected;
    byId("layout-row-field").hidden = horizontal;
    byId("layout-height-field").hidden = horizontal;
    fields.x.value = rect.x + 1;
    fields.w.value = rect.w;
    fields.w.min = step;
    fields.x.max = columns - rect.w + 1;
    fields.w.max = columns;
    if (!horizontal) {
      fields.y.value = rect.y + 1;
      fields.h.value = rect.h;
      fields.h.min = step;
      fields.y.max = rows - rect.h + 1;
      fields.h.max = rows;
    }
  }

  function addWidget(id) {
    const { visible, ...widget } = defaults[id];
    const horizontal = inHeader(id);
    const occupied = Object.entries(draft).filter(([other]) => inHeader(other) === horizontal)
      .map(([, rect]) => rect);
    const sizes = [];
    for (let w = widget.w; w >= step; w -= step) {
      if (horizontal) sizes.push({ ...widget, w });
      else {
        for (let h = widget.h; h >= step; h -= step) sizes.push({ ...widget, w, h });
      }
    }
    if (!horizontal) sizes.sort((a, b) => b.w * b.h - a.w * a.h);
    for (const size of sizes) {
      const slot = findSlot(constrain(size), occupied);
      if (!slot) continue;
      draft = { ...draft, [id]: slot };
      selected = id;
      return true;
    }
    return false;
  }

  function startEdit() {
    draft = saved;
    editor.hidden = false;
    board.classList.add("is-editing");
    settings.setAttribute("aria-expanded", "true");
    status.textContent = loadError;
    render();
    (widgetPicker.disabled ? addPicker : widgetPicker).focus();
  }

  function stopEdit() {
    if (saving) return;
    if (gesture) endGesture(gesture.pointer);
    draft = null;
    editor.hidden = true;
    board.classList.remove("is-editing");
    settings.setAttribute("aria-expanded", "false");
    render();
    settings.focus();
  }

  function applyField(key, field) {
    if (!draft || !selected || saving || (inHeader(selected) && (key === "y" || key === "h"))) return;
    const value = field.valueAsNumber;
    if (Number.isFinite(value)) {
      const next = { ...draft[selected], [key]: Math.round(value / step) * step - (key === "x" || key === "y" ? 1 : 0) };
      const layout = arrange(draft, selected, next);
      status.textContent = layout === draft ? "Free space by shrinking or removing another widget." : "";
      draft = layout;
    }
    render();
  }

  function endGesture(pointer) {
    if (gesture?.pointer !== pointer) return;
    const { handle, id } = gesture;
    gesture = null;
    widgets[id].classList.remove("is-dragging");
    if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
  }

  function addHandle(id, kind) {
    const node = widgets[id];
    const horizontal = inHeader(id);
    const region = horizontal ? header : grid;
    const handle = document.createElement("span");
    handle.className = `widget-${kind}`;
    handle.title = kind === "move" ? "Move widget" : horizontal ? "Resize width" : "Resize widget";
    handle.setAttribute("aria-hidden", "true");
    if (kind === "move") handle.textContent = "⠿";
    node.append(handle);
    handle.addEventListener("pointerdown", (event) => {
      if (!draft || saving || gesture || event.button !== 0) return;
      event.preventDefault();
      selected = id;
      status.textContent = "";
      const box = region.getBoundingClientRect();
      const css = getComputedStyle(region);
      const gap = parseFloat(css.columnGap);
      gesture = {
        id, kind, handle, pointer: event.pointerId, base: draft,
        x: event.clientX - box.left, y: event.clientY - box.top,
        colStep: (box.width + gap) / (columns / step),
        rowStep: parseFloat(css.gridTemplateRows) + parseFloat(css.rowGap),
      };
      handle.setPointerCapture(event.pointerId);
      node.classList.add("is-dragging");
      render();
    });
    handle.addEventListener("pointermove", (event) => {
      if (gesture?.pointer !== event.pointerId) return;
      const box = region.getBoundingClientRect();
      const dx = Math.round((event.clientX - box.left - gesture.x) / gesture.colStep) * step;
      const dy = horizontal ? 0 : Math.round((event.clientY - box.top - gesture.y) / gesture.rowStep) * step;
      const target = { ...gesture.base[id] };
      if (kind === "move") {
        target.x += dx;
        if (!horizontal) target.y += dy;
      } else {
        target.w = Math.min(target.w + dx, columns - target.x);
        if (!horizontal) target.h += dy;
      }
      const layout = arrange(gesture.base, id, target);
      status.textContent = layout === gesture.base ? "Free space by shrinking or removing another widget." : "";
      draft = layout;
      render();
    });
    for (const event of ["pointerup", "pointercancel", "lostpointercapture"]) {
      handle.addEventListener(event, (change) => endGesture(change.pointerId));
    }
  }

  for (const id of ids) {
    const node = widgets[id];
    const input = document.createElement("input");
    input.type = "text";
    input.maxLength = 80;
    input.className = "widget-title-input";
    input.setAttribute("aria-label", `Edit ${defaults[id].title} title`);
    node.querySelector("[data-widget-title]").after(input);
    input.addEventListener("focus", () => {
      if (!draft) return;
      selected = id;
      render();
    });
    input.addEventListener("input", () => {
      if (!draft || saving) return;
      const title = input.value.trim();
      if (!title) return;
      draft = { ...draft, [id]: { ...draft[id], title } };
      const option = [...widgetPicker.options].find((item) => item.value === id);
      if (option) option.text = title;
      status.textContent = "";
    });
    input.addEventListener("blur", () => {
      if (!draft || saving) return;
      if (!input.value.trim()) status.textContent = "Enter a title for this widget.";
      input.value = draft[id].title;
    });
    const units = document.createElement("span");
    units.className = "widget-units";
    units.setAttribute("aria-hidden", "true");
    node.append(units);
    addHandle(id, "move");
    addHandle(id, "resize");
    node.addEventListener("click", () => {
      if (!draft) return;
      selected = id;
      render();
    });
  }
  for (const [key, field] of Object.entries(fields)) {
    field.addEventListener("change", () => applyField(key, field));
  }
  widgetPicker.addEventListener("change", () => {
    selected = widgetPicker.value || undefined;
    render();
  });
  addButton.addEventListener("click", () => {
    const id = addPicker.value;
    if (!draft || saving || !id || Object.hasOwn(draft, id)) return;
    if (!addWidget(id)) {
      status.textContent = "This widget needs more room. Resize or remove another widget first.";
      return;
    }
    status.textContent = `${draft[id].title} added to the preview.`;
    render();
    widgetPicker.focus();
  });
  removeButton.addEventListener("click", () => {
    if (!draft || saving || !selected) return;
    const { [selected]: removed, ...remaining } = draft;
    draft = remaining;
    status.textContent = `${removed.title} removed from the preview.`;
    render();
    (widgetPicker.disabled ? addPicker : widgetPicker).focus();
  });
  settings.addEventListener("click", () => draft ? stopEdit() : startEdit());
  byId("layout-cancel").addEventListener("click", stopEdit);
  byId("layout-reset").addEventListener("click", () => {
    if (saving) return;
    draft = defaultLayout;
    status.textContent = "Default layout restored in the preview.";
    render();
  });
  byId("layout-save").addEventListener("click", async () => {
    if (!draft || saving) return;
    saving = true;
    const controls = [...editor.querySelectorAll("input,select,button"), ...board.querySelectorAll(".widget-title-input"), settings];
    controls.forEach((control) => { control.disabled = true; });
    status.textContent = "Saving layout…";
    let complete = false;
    try {
      const response = await writeLayout(draft);
      if (!response.ok) throw new Error((await response.json()).error || "Could not save the layout.");
      saved = (await response.json()).widgets;
      loadError = "";
      complete = true;
    } catch (error) {
      status.textContent = error instanceof TypeError ? "Could not reach the local dashboard to save." : error.message;
    } finally {
      saving = false;
      controls.forEach((control) => { control.disabled = false; });
      if (complete) stopEdit();
      else render();
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && draft) stopEdit();
  });
  render();
  load();
})();
