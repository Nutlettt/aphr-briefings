// APHR event map. Reads data/events.geojson and renders the map, the filters,
// the event list, and the event card. No build step: this file is the source.

import * as maplibregl from "../vendor/maplibre-gl/maplibre-gl.mjs";

const app = document.getElementById("map-app");
const SITE_ROOT = siteRoot();
const TILE_HOST = "https://tiles.openfreemap.org";

// The briefings are published on the main site. A copy of this page on any
// other host links to them there; the main site and a local preview use
// relative links.
function siteRoot() {
  const relative = app.dataset.siteRoot || "../";
  let main;
  try {
    main = new URL(app.dataset.siteUrl);
  } catch {
    return relative;
  }
  const local = ["localhost", "127.0.0.1", "[::1]", ""].includes(location.hostname);
  return local || location.hostname === main.hostname ? relative : main.href;
}
const ALERTS = ["red", "orange", "yellow", "green", "none"];
const ALERT_LABEL = {
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  none: "None",
};
const ALERT_RANK = { none: 0, green: 1, yellow: 2, orange: 3, red: 4 };
const RECENT_DAYS = 14;
const DAY_MS = 86400000;
const TIME_WINDOWS = { "30d": 30, "90d": 90, "1y": 365 };
const FOCUS_ZOOM = 4.6;
const NARROW = window.matchMedia("(max-width: 760px)");
const REDUCED_MOTION = window.matchMedia("(prefers-reduced-motion: reduce)");

const BASEMAP = {
  light: {
    land: "#f6f5f1",
    water: "#cddfee",
    ice: "#ffffff",
    border: "#b3b7be",
    borderMinor: "#d8dadd",
    road: "#ffffff",
    roadCasing: "#e2e0da",
    building: "#eceae5",
    label: "#7b7b80",
    labelStrong: "#4b4b50",
    labelCountry: "#5e5e63",
    labelFaint: "#a4a4a9",
    labelWater: "#7b9ab6",
    halo: "#f6f5f1",
    pinStroke: "#ffffff",
    shadowOpacity: 0.3,
    clusterFill: "#ffffff",
    clusterText: "#1d1d1f",
    sky: {
      "sky-color": "#e9ecef",
      "horizon-color": "#ffffff",
      "fog-color": "#ffffff",
      "sky-horizon-blend": 0.8,
      "horizon-fog-blend": 0.8,
      "fog-ground-blend": 0.5,
    },
  },
  dark: {
    land: "#2b2b2e",
    water: "#17191e",
    ice: "#303034",
    border: "#55555b",
    borderMinor: "#3b3b40",
    road: "#3a3a3f",
    roadCasing: "#242427",
    building: "#333337",
    label: "#8e8e93",
    labelStrong: "#c7c7cc",
    labelCountry: "#a1a1a6",
    labelFaint: "#636366",
    labelWater: "#5d6a7c",
    halo: "#2b2b2e",
    pinStroke: "#ffffff",
    shadowOpacity: 0.55,
    clusterFill: "#2c2c2e",
    clusterText: "#f5f5f7",
    sky: {
      "sky-color": "#0e0e10",
      "horizon-color": "#3a3f48",
      "fog-color": "#1a1c20",
      "sky-horizon-blend": 0.8,
      "horizon-fog-blend": 0.8,
      "fog-ground-blend": 0.5,
    },
  },
};
const DEFAULT_PROJECTION = "globe";
const PIN_INK = "rgba(0, 0, 0, 0.82)";
const THEME_KEY = "aphr-map-appearance";
const THEME_COLOR = { light: "#f5f5f7", dark: "#1c1c1e" };
const DARK_SCHEME = window.matchMedia("(prefers-color-scheme: dark)");
const MAGNITUDE_TYPES = {
  mww: "Mww",
  mwc: "Mwc",
  mwb: "Mwb",
  mwr: "Mwr",
  mw: "Mw",
  ml: "ML",
  md: "Md",
  mb: "mb",
  ms: "Ms",
  mh: "Mh",
};

const state = {
  events: [],
  filtered: [],
  time: "all",
  from: "",
  to: "",
  magBounds: [0, 10],
  mag: [0, 10],
  alerts: new Set(),
  regions: new Set(),
  sort: "time",
  selected: null,
  hovered: null,
  theme: "light",
  projection: DEFAULT_PROJECTION,
};

let map = null;
let popup = null;

const $ = (id) => document.getElementById(id);
const el = {
  panel: $("map-panel"),
  body: $("panel-body"),
  handle: $("panel-handle"),
  timeButtons: [...$("filter-time").querySelectorAll("button")],
  dates: $("filter-dates"),
  from: $("filter-from"),
  to: $("filter-to"),
  magMin: $("filter-mag-min"),
  magMax: $("filter-mag-max"),
  magFill: $("filter-mag-fill"),
  magValue: $("filter-mag-value"),
  alertChips: $("filter-alert"),
  region: $("filter-region"),
  reset: $("filters-reset"),
  emptyReset: $("empty-reset"),
  count: $("result-count"),
  sort: $("sort-select"),
  list: $("event-list"),
  empty: $("empty-state"),
  sheet: $("card-sheet"),
  status: $("map-status"),
  legendSizes: $("legend-sizes"),
  legendAlerts: $("legend-alerts"),
  pagerInfo: $("pager-info"),
  pagerInfoButton: $("pager-info-button"),
};

/* ---------- formatting ---------- */

const dateFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  year: "numeric",
  month: "short",
  day: "numeric",
});
const timeFormat = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function formatDate(ms) {
  return Number.isFinite(ms) ? dateFormat.format(new Date(ms)) : "";
}

function formatMagnitude(value) {
  return Number.isFinite(value) ? value.toFixed(1) : "–";
}

function formatMagnitudeType(value) {
  return value ? MAGNITUDE_TYPES[value.toLowerCase()] || value : "";
}

function formatCoordinates([longitude, latitude]) {
  const part = (value, positive, negative) =>
    `${Math.abs(value).toFixed(2)}°${value >= 0 ? positive : negative}`;
  return `${part(latitude, "N", "S")}, ${part(longitude, "E", "W")}`;
}

// True when one label only repeats the other ("… Japan" / "… Japan Earthquake").
function sameText(first, second) {
  const plain = (text) =>
    (text || "")
      .toLowerCase()
      .replace(/earthquake/g, "")
      .replace(/[^a-z0-9]+/g, "");
  const [a, b] = [plain(first), plain(second)];
  return Boolean(a && b) && (a.includes(b) || b.includes(a));
}

function plural(count, word) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

function node(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === null || value === undefined || value === false) continue;
    if (name === "class") element.className = value;
    else if (name === "text") element.textContent = value;
    else element.setAttribute(name, value === true ? "" : value);
  }
  for (const child of children.flat()) {
    if (child === null || child === undefined || child === false) continue;
    element.append(child);
  }
  return element;
}

function icon(path) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("aria-hidden", "true");
  const shape = document.createElementNS("http://www.w3.org/2000/svg", "path");
  shape.setAttribute("d", path);
  svg.append(shape);
  return svg;
}

function cssColor(name) {
  return getComputedStyle(document.body).getPropertyValue(name).trim();
}

/* ---------- data ---------- */

function prepareEvent(feature) {
  const p = feature.properties;
  const coordinates = feature.geometry ? feature.geometry.coordinates : null;
  const timeMs = Date.parse(p.time_utc || (p.event_date ? `${p.event_date}T00:00:00Z` : ""));
  const alert = ALERT_RANK[p.pager_alert] ? p.pager_alert : "none";
  return {
    slug: p.slug,
    title: p.title,
    href: SITE_ROOT + p.href,
    type: p.event_type || "Event",
    timeMs,
    hasClockTime: Boolean(p.time_utc),
    magnitude: typeof p.magnitude === "number" ? p.magnitude : null,
    magnitudeType: p.magnitude_type,
    depthKm: typeof p.depth_km === "number" ? p.depth_km : null,
    place: p.place,
    country: p.country,
    location: shortLocation(p),
    region: p.region,
    alert,
    alertAsOfMs: Date.parse(p.pager_as_of || ""),
    sourceUrl: p.source_url,
    snapshots: p.snapshots || 0,
    latestSnapshotMs: Date.parse(p.latest_snapshot || ""),
    temporal: Boolean(p.temporal_analysis),
    reviewed: Boolean(p.expert_reviewed),
    lngLat: coordinates ? [coordinates[0], coordinates[1]] : null,
    recent: Number.isFinite(timeMs) && Date.now() - timeMs <= RECENT_DAYS * DAY_MS,
  };
}

// A short "where" for list rows and card headings: the resolved country, or
// the area named at the end of a USGS offset label ("… of City, Area").
function shortLocation(properties) {
  if (properties.country) return properties.country;
  const offset = /^\d+(?:\.\d+)?\s*km\s+[NSEW]{1,3}\s+of\s+.+,\s*([^,]+)$/i.exec(properties.place || "");
  return offset ? offset[1].trim() : properties.region;
}

function toFeatureCollection(events) {
  return {
    type: "FeatureCollection",
    features: events
      .filter((event) => event.lngLat)
      .map((event) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: event.lngLat },
        properties: {
          slug: event.slug,
          alert: event.alert,
          alert_rank: ALERT_RANK[event.alert],
          mag: event.magnitude ?? 5,
          mag_label: event.magnitude === null ? "" : event.magnitude.toFixed(1),
          recent: event.recent,
        },
      })),
  };
}

/* ---------- filters ---------- */

function timeRange() {
  if (TIME_WINDOWS[state.time]) {
    return [Date.now() - TIME_WINDOWS[state.time] * DAY_MS, Infinity];
  }
  if (state.time === "custom") {
    const from = state.from ? Date.parse(`${state.from}T00:00:00Z`) : -Infinity;
    const to = state.to ? Date.parse(`${state.to}T23:59:59Z`) : Infinity;
    return [from, to];
  }
  return [-Infinity, Infinity];
}

function magnitudeActive() {
  return state.mag[0] > state.magBounds[0] || state.mag[1] < state.magBounds[1];
}

function matches(event, skip) {
  if (skip !== "time" && state.time !== "all") {
    const [from, to] = timeRange();
    if (!(event.timeMs >= from && event.timeMs <= to)) return false;
  }
  if (skip !== "mag" && magnitudeActive()) {
    if (event.magnitude === null) return false;
    // Compare at the slider's 0.1 resolution so M 6.75 passes a 6.8 minimum.
    const rounded = Math.round(event.magnitude * 10) / 10;
    if (rounded < state.mag[0] || rounded > state.mag[1]) return false;
  }
  if (skip !== "alert" && state.alerts.size && !state.alerts.has(event.alert)) return false;
  if (skip !== "region" && state.regions.size && !state.regions.has(event.region)) return false;
  return true;
}

function activeFilterCount() {
  return (
    (state.time !== "all" ? 1 : 0) +
    (magnitudeActive() ? 1 : 0) +
    (state.alerts.size ? 1 : 0) +
    (state.regions.size ? 1 : 0)
  );
}

function resetFilters() {
  state.time = "all";
  state.from = "";
  state.to = "";
  state.mag = [...state.magBounds];
  state.alerts.clear();
  state.regions.clear();
  syncFilterControls();
  applyFilters();
}

function sortEvents(events) {
  const byTime = (a, b) => (b.timeMs || 0) - (a.timeMs || 0);
  if (state.sort === "magnitude") {
    return [...events].sort((a, b) => (b.magnitude ?? -1) - (a.magnitude ?? -1) || byTime(a, b));
  }
  return [...events].sort(byTime);
}

function applyFilters({ keepView = true } = {}) {
  state.filtered = sortEvents(state.events.filter((event) => matches(event)));
  if (state.selected && !state.filtered.some((event) => event.slug === state.selected)) {
    select(null);
  }
  renderList();
  renderFacets();
  const active = activeFilterCount();
  el.reset.hidden = active === 0;
  if (map && map.getSource("events")) {
    map.getSource("events").setData(toFeatureCollection(state.filtered));
    if (!keepView) fitToEvents();
  }
  writeUrl();
}

/* ---------- filter controls ---------- */

function chip(label, { alert, pressed, count, onToggle }) {
  const button = node(
    "button",
    {
      type: "button",
      class: "chip",
      "aria-pressed": String(pressed),
      "data-alert": alert,
      "data-empty": String(count === 0),
      title: plural(count, "event"),
    },
    node("span", { class: "alert-dot", "aria-hidden": "true" }),
    node("span", { text: label }),
    node("span", { class: "visually-hidden", text: `, ${plural(count, "event")}` }),
  );
  button.addEventListener("click", onToggle);
  return button;
}

function toggleIn(set, value) {
  if (set.has(value)) set.delete(value);
  else set.add(value);
}

function renderFacets() {
  const alertBase = state.events.filter((event) => matches(event, "alert"));
  el.alertChips.replaceChildren(
    ...ALERTS.filter((alert) => state.events.some((event) => event.alert === alert)).map((alert) =>
      chip(ALERT_LABEL[alert], {
        alert,
        pressed: state.alerts.has(alert),
        count: alertBase.filter((event) => event.alert === alert).length,
        onToggle: () => {
          toggleIn(state.alerts, alert);
          applyFilters();
        },
      }),
    ),
  );

  const regionBase = state.events.filter((event) => matches(event, "region"));
  const regions = [...new Set(state.events.map((event) => event.region).filter(Boolean))].sort();
  const selected = [...state.regions][0] || "";
  el.region.replaceChildren(
    node("option", { value: "", text: `All regions (${regionBase.length})` }),
    ...regions.map((region) =>
      node("option", {
        value: region,
        selected: region === selected,
        text: `${region} (${regionBase.filter((event) => event.region === region).length})`,
      }),
    ),
  );
  el.region.value = selected;
}

function syncMagnitude() {
  const [low, high] = state.magBounds;
  const span = high - low || 1;
  el.magMin.value = state.mag[0];
  el.magMax.value = state.mag[1];
  el.magFill.style.left = `${((state.mag[0] - low) / span) * 100}%`;
  el.magFill.style.right = `${((high - state.mag[1]) / span) * 100}%`;
  el.magValue.textContent = magnitudeActive()
    ? `${state.mag[0].toFixed(1)} – ${state.mag[1].toFixed(1)}`
    : "Any";
  // Keep the upper thumb reachable when both sit at the maximum.
  el.magMin.style.zIndex = state.mag[0] >= high - 0.05 ? 3 : 1;
}

function syncFilterControls() {
  for (const button of el.timeButtons) {
    button.setAttribute("aria-pressed", String(button.dataset.time === state.time));
  }
  el.dates.hidden = state.time !== "custom";
  el.from.value = state.from;
  el.to.value = state.to;
  el.sort.value = state.sort;
  syncMagnitude();
}

function bindFilterControls() {
  for (const button of el.timeButtons) {
    button.addEventListener("click", () => {
      state.time = button.dataset.time;
      syncFilterControls();
      applyFilters();
    });
  }
  for (const [input, key] of [[el.from, "from"], [el.to, "to"]]) {
    input.addEventListener("change", () => {
      state[key] = input.value;
      applyFilters();
    });
  }
  el.magMin.addEventListener("input", () => {
    state.mag[0] = Math.min(Number(el.magMin.value), state.mag[1]);
    syncMagnitude();
    applyFilters();
  });
  el.magMax.addEventListener("input", () => {
    state.mag[1] = Math.max(Number(el.magMax.value), state.mag[0]);
    syncMagnitude();
    applyFilters();
  });
  el.region.addEventListener("change", () => {
    state.regions = new Set(el.region.value ? [el.region.value] : []);
    applyFilters();
  });
  el.sort.addEventListener("change", () => {
    state.sort = el.sort.value;
    applyFilters();
  });
  el.reset.addEventListener("click", resetFilters);
  el.emptyReset.addEventListener("click", resetFilters);
  el.body.addEventListener(
    "scroll",
    () => el.panel.classList.toggle("is-scrolled", el.body.scrollTop > 2),
    { passive: true },
  );
  el.pagerInfoButton.addEventListener("click", () => {
    const open = el.pagerInfo.hidden;
    el.pagerInfo.hidden = !open;
    el.pagerInfoButton.setAttribute("aria-expanded", String(open));
  });
}

/* ---------- list ---------- */

// The place is left out when the title already names it; the snapshot count
// appears only when an event has been revisited.
function rowMeta(event) {
  const bits = [formatDate(event.timeMs)];
  if (event.location && !event.title.toLowerCase().includes(event.location.toLowerCase())) {
    bits.push(event.location);
  }
  if (event.snapshots > 1) bits.push(plural(event.snapshots, "snapshot"));
  return bits.filter(Boolean).join(" · ");
}

function renderList() {
  const total = state.events.length;
  const shown = state.filtered.length;
  el.count.textContent =
    shown === total ? plural(total, "event") : `${shown} of ${plural(total, "event")}`;
  el.empty.hidden = shown > 0;
  el.list.replaceChildren(
    ...state.filtered.map((event) => {
      const row = node(
        "button",
        {
          type: "button",
          class: "event-row",
          "data-slug": event.slug,
          "data-alert": event.alert,
          "aria-current": event.slug === state.selected ? "true" : null,
        },
        node("span", { class: "mag-badge", text: formatMagnitude(event.magnitude), "aria-hidden": "true" }),
        node(
          "span",
          {},
          node("span", { class: "event-row-title", text: event.title }),
          node(
            "span",
            { class: "event-row-meta" },
            event.recent ? [node("span", { class: "new-tag", text: "New" }), " · "] : null,
            rowMeta(event),
          ),
          node("span", {
            class: "visually-hidden",
            text: `Magnitude ${formatMagnitude(event.magnitude)}, PAGER alert ${ALERT_LABEL[event.alert]}`,
          }),
        ),
      );
      row.addEventListener("click", () => select(event.slug, { fly: true, focusCard: true }));
      row.addEventListener("mouseenter", () => setHover(event.slug, false));
      row.addEventListener("mouseleave", () => setHover(null, false));
      return node("li", {}, row);
    }),
  );
}

function rowFor(slug) {
  return slug ? el.list.querySelector(`[data-slug="${CSS.escape(slug)}"]`) : null;
}

// Scroll only the panel body. scrollIntoView would also move the fixed app
// frame when the panel sits partly off screen as a bottom sheet.
function revealRow(row) {
  if (!row) return;
  const body = el.body;
  const bodyBox = body.getBoundingClientRect();
  const rowBox = row.getBoundingClientRect();
  let delta = 0;
  if (rowBox.top < bodyBox.top) delta = rowBox.top - bodyBox.top - 8;
  else if (rowBox.bottom > bodyBox.bottom) delta = rowBox.bottom - bodyBox.bottom + 8;
  if (delta) {
    body.scrollBy({ top: delta, behavior: REDUCED_MOTION.matches ? "auto" : "smooth" });
  }
}

function setHover(slug, fromMap) {
  if (state.hovered === slug) return;
  if (map && state.hovered && map.getSource("events")) {
    map.setFeatureState({ source: "events", id: state.hovered }, { hover: false });
  }
  rowFor(state.hovered)?.classList.remove("is-hovered");
  state.hovered = slug;
  if (!slug) return;
  if (map && map.getSource("events")) {
    map.setFeatureState({ source: "events", id: slug }, { hover: true });
  }
  if (fromMap) rowFor(slug)?.classList.add("is-hovered");
}

/* ---------- event card ---------- */

const ICONS = {
  close: "M3.5 3.5l9 9M12.5 3.5l-9 9",
  arrow: "M3.25 8h9.5M8.75 4l4 4-4 4",
  external: "M6 3.75h6.25V10M12.25 3.75 4 12",
  pin: "M8 14.25s4.75-4.2 4.75-7.75a4.75 4.75 0 0 0-9.5 0c0 3.55 4.75 7.75 4.75 7.75ZM8 8.25a1.75 1.75 0 1 0 0-3.5 1.75 1.75 0 0 0 0 3.5Z",
  layers: "M2.5 5.25 8 2.5l5.5 2.75L8 8 2.5 5.25ZM2.5 8.25 8 11l5.5-2.75M2.5 11 8 13.75 13.5 11",
  check: "M8 14.25a6.25 6.25 0 1 0 0-12.5 6.25 6.25 0 0 0 0 12.5ZM5.5 8.25l1.75 1.75L10.5 6.5",
};

function buildCard(event) {
  const close = node(
    "button",
    { type: "button", class: "card-close", "aria-label": "Close event details" },
    icon(ICONS.close),
  );
  close.addEventListener("click", () => {
    const row = rowFor(event.slug);
    select(null);
    row?.focus();
  });

  const when = Number.isFinite(event.timeMs)
    ? event.hasClockTime
      ? `${formatDate(event.timeMs)} at ${timeFormat.format(new Date(event.timeMs))} UTC`
      : formatDate(event.timeMs)
    : "";

  const stat = (label, value, unit, attributes = {}) =>
    node(
      "div",
      { class: "card-stat", ...attributes },
      node("dt", { text: label }),
      node("dd", {}, value, unit ? node("small", { text: unit }) : null),
    );
  const stats = node(
    "dl",
    { class: "card-stats" },
    stat("Magnitude", formatMagnitude(event.magnitude), formatMagnitudeType(event.magnitudeType)),
    stat(
      "Depth",
      event.depthKm === null ? "–" : String(Math.round(event.depthKm)),
      event.depthKm === null ? "" : "km",
    ),
    node(
      "div",
      {
        class: "card-stat",
        title: Number.isFinite(event.alertAsOfMs)
          ? `USGS PAGER alert level as of ${formatDate(event.alertAsOfMs)}`
          : null,
      },
      node("dt", { text: "PAGER alert" }),
      node(
        "dd",
        { class: "is-alert" },
        node("span", { class: "alert-dot", "aria-hidden": "true" }),
        ALERT_LABEL[event.alert],
      ),
    ),
  );

  // Parts wrap as whole phrases; the separating dots are drawn in CSS.
  const fact = (path, ...parts) =>
    node(
      "li",
      {},
      icon(path),
      node(
        "span",
        { class: "fact-clip" },
        node(
          "span",
          { class: "fact-parts" },
          parts.filter(Boolean).map((part) => node("span", { class: "fact-part" }, part)),
        ),
      ),
    );
  const facts = node("ul", { class: "card-facts" });
  const area = sameText(event.place, event.title) ? event.region : event.place || event.region;
  const position = event.lngLat ? formatCoordinates(event.lngLat) : null;
  if (area || position) facts.append(fact(ICONS.pin, area, position));
  const coverage = [];
  if (event.snapshots) coverage.push(plural(event.snapshots, "snapshot"));
  if (Number.isFinite(event.latestSnapshotMs)) coverage.push(`latest ${formatDate(event.latestSnapshotMs)}`);
  if (event.temporal) coverage.push("temporal analysis");
  if (coverage.length) facts.append(fact(ICONS.layers, ...coverage));
  if (event.reviewed) facts.append(fact(ICONS.check, "Expert reviewed"));

  const actions = node(
    "div",
    { class: "card-actions" },
    node("a", { class: "card-cta", href: event.href }, "Open briefing", icon(ICONS.arrow)),
    event.sourceUrl
      ? node(
          "a",
          { class: "card-link", href: event.sourceUrl, target: "_blank", rel: "noopener" },
          "USGS event page",
          icon(ICONS.external),
        )
      : null,
  );

  return node(
    "article",
    {
      class: "event-card",
      "data-alert": event.alert,
      tabindex: "-1",
      role: "group",
      "aria-label": `${event.title} details`,
    },
    node(
      "header",
      { class: "card-head" },
      node("h2", { class: "card-title", text: event.title }),
      when ? node("p", { class: "card-time", text: when }) : null,
    ),
    close,
    stats,
    facts.children.length ? facts : null,
    actions,
  );
}

function closeCard() {
  if (popup) {
    popup.remove();
    popup = null;
  }
  el.sheet.hidden = true;
  el.sheet.replaceChildren();
  app.classList.remove("has-sheet-card");
}

function showCard(event, focusCard) {
  closeCard();
  const card = buildCard(event);
  if (map && event.lngLat && !NARROW.matches) {
    popup = new maplibregl.Popup({
      className: "event-popup",
      closeButton: false,
      closeOnClick: false,
      focusAfterOpen: false,
      maxWidth: "none",
      offset: 22,
    })
      .setLngLat(event.lngLat)
      .setDOMContent(card)
      .addTo(map);
  } else {
    el.sheet.replaceChildren(card);
    el.sheet.hidden = false;
    app.classList.add("has-sheet-card");
    setPanelState("peek");
  }
  if (focusCard) card.focus({ preventScroll: true });
}

function select(slug, { fly = false, focusCard = false } = {}) {
  const previous = rowFor(state.selected);
  previous?.removeAttribute("aria-current");
  state.selected = slug;
  const event = slug ? state.events.find((item) => item.slug === slug) : null;
  if (map && map.getLayer("event-selected")) {
    map.setFilter("event-selected", ["==", ["get", "slug"], slug || ""]);
  }
  if (!event) {
    closeCard();
    writeUrl();
    return;
  }
  const row = rowFor(slug);
  row?.setAttribute("aria-current", "true");
  revealRow(row);
  showCard(event, focusCard);
  if (map && event.lngLat && fly) {
    map.flyTo({
      center: event.lngLat,
      zoom: Math.max(map.getZoom(), FOCUS_ZOOM),
      speed: 1.1,
      curve: 1.5,
    });
  }
  writeUrl();
}

/* ---------- panel (bottom sheet on narrow screens) ---------- */

function setPanelState(value) {
  el.panel.dataset.state = value;
  el.handle.setAttribute("aria-expanded", String(value === "open"));
}

/* ---------- map style ---------- */

const NAME = ["coalesce", ["get", "name:en"], ["get", "name:latin"], ["get", "name"]];
const MAG_RADIUS = ["interpolate", ["linear"], ["get", "mag"], 3, 4, 5, 6, 6, 8.5, 7, 12.5, 8, 17, 9, 21];
const CLUSTER_RADIUS = ["step", ["get", "point_count"], 13, 5, 16, 15, 20];
const HOVERED = ["boolean", ["feature-state", "hover"], false];

function scaledRadius(extra = 0) {
  const radius = ["+", MAG_RADIUS, extra];
  return ["interpolate", ["linear"], ["zoom"], 0, ["*", radius, 0.8], 2, radius, 7, ["*", radius, 1.25]];
}

function alertColorExpression(property = "alert") {
  const colors = Object.fromEntries(ALERTS.map((alert) => [alert, cssColor(`--pager-${alert}`)]));
  if (property === "alert_rank") {
    return ["match", ["get", "alert_rank"], 4, colors.red, 3, colors.orange, 2, colors.yellow, 1, colors.green, colors.none];
  }
  return ["match", ["get", "alert"], "red", colors.red, "orange", colors.orange, "yellow", colors.yellow, "green", colors.green, colors.none];
}

function placeLabel(id, c, { filter, minzoom, maxzoom, size, font = "Noto Sans Regular", color, transform, spacing = 0 }) {
  return {
    id,
    type: "symbol",
    source: "basemap",
    "source-layer": "place",
    ...(minzoom !== undefined ? { minzoom } : {}),
    ...(maxzoom !== undefined ? { maxzoom } : {}),
    filter,
    layout: {
      "text-field": NAME,
      "text-font": [font],
      "text-size": size,
      "text-max-width": 7,
      "text-letter-spacing": spacing,
      "text-padding": 8,
      "symbol-sort-key": ["coalesce", ["get", "rank"], 20],
      ...(transform ? { "text-transform": transform } : {}),
    },
    paint: {
      "text-color": color || c.label,
      "text-halo-color": c.halo,
      "text-halo-width": 1.4,
    },
  };
}

function buildStyle() {
  const c = BASEMAP[state.theme];
  const alertColor = alertColorExpression();
  const isEvent = ["!", ["has", "point_count"]];
  const isCluster = ["has", "point_count"];
  const basemap = (id, type, layer, rest) => ({ id, type, source: "basemap", "source-layer": layer, ...rest });
  const round = { "line-cap": "round", "line-join": "round" };
  const majorRoad = ["in", ["get", "class"], ["literal", ["motorway", "trunk", "primary"]]];

  return {
    version: 8,
    name: "APHR event map",
    projection: { type: state.projection },
    glyphs: `${TILE_HOST}/fonts/{fontstack}/{range}.pbf`,
    sky: {
      ...c.sky,
      "atmosphere-blend": ["interpolate", ["linear"], ["zoom"], 0, 0.7, 4, 0.45, 6.5, 0],
    },
    sources: {
      basemap: { type: "vector", url: `${TILE_HOST}/planet` },
      events: {
        type: "geojson",
        data: toFeatureCollection(state.filtered),
        promoteId: "slug",
        cluster: true,
        clusterRadius: 14,
        clusterMaxZoom: 4,
        clusterProperties: { alert_rank: ["max", ["get", "alert_rank"]] },
      },
    },
    layers: [
      { id: "land", type: "background", paint: { "background-color": c.land } },
      basemap("water", "fill", "water", { paint: { "fill-color": c.water } }),
      basemap("ice", "fill", "landcover", {
        filter: ["==", ["get", "class"], "ice"],
        paint: { "fill-color": c.ice, "fill-opacity": 0.75 },
      }),
      basemap("waterway", "line", "waterway", {
        minzoom: 7,
        layout: round,
        paint: { "line-color": c.water, "line-width": ["interpolate", ["linear"], ["zoom"], 7, 0.5, 12, 1.6] },
      }),
      basemap("building", "fill", "building", { minzoom: 13, paint: { "fill-color": c.building } }),
      basemap("road-major-casing", "line", "transportation", {
        minzoom: 8,
        filter: majorRoad,
        layout: round,
        paint: { "line-color": c.roadCasing, "line-width": ["interpolate", ["linear"], ["zoom"], 8, 1.6, 10, 2.6, 14, 5.2] },
      }),
      basemap("road-minor", "line", "transportation", {
        minzoom: 10,
        filter: ["in", ["get", "class"], ["literal", ["secondary", "tertiary", "minor"]]],
        layout: round,
        paint: { "line-color": c.road, "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.5, 14, 2.4] },
      }),
      basemap("road-major", "line", "transportation", {
        minzoom: 5,
        filter: majorRoad,
        layout: round,
        paint: { "line-color": c.road, "line-width": ["interpolate", ["linear"], ["zoom"], 5, 0.4, 10, 1.6, 14, 3.8] },
      }),
      basemap("boundary-state", "line", "boundary", {
        minzoom: 3,
        filter: ["all", ["==", ["get", "admin_level"], 4], ["!=", ["get", "maritime"], 1]],
        layout: round,
        paint: { "line-color": c.borderMinor, "line-width": ["interpolate", ["linear"], ["zoom"], 3, 0.4, 8, 0.9] },
      }),
      basemap("boundary-country", "line", "boundary", {
        filter: ["all", ["==", ["get", "admin_level"], 2], ["!=", ["get", "maritime"], 1]],
        layout: round,
        paint: { "line-color": c.border, "line-width": ["interpolate", ["linear"], ["zoom"], 1, 0.5, 5, 0.9, 10, 1.5] },
      }),
      basemap("label-water", "symbol", "water_name", {
        filter: ["in", ["get", "class"], ["literal", ["ocean", "sea"]]],
        layout: {
          "text-field": NAME,
          "text-font": ["Noto Sans Italic"],
          "text-size": ["interpolate", ["linear"], ["zoom"], 1, 10.5, 5, 13],
          "text-letter-spacing": 0.1,
          "text-max-width": 6,
        },
        paint: { "text-color": c.labelWater, "text-halo-color": c.water, "text-halo-width": 1 },
      }),
      placeLabel("label-village", c, {
        minzoom: 10,
        filter: ["in", ["get", "class"], ["literal", ["village", "suburb"]]],
        size: 11,
      }),
      placeLabel("label-town", c, {
        minzoom: 7,
        filter: ["==", ["get", "class"], "town"],
        size: ["interpolate", ["linear"], ["zoom"], 7, 10.5, 12, 13],
      }),
      placeLabel("label-city", c, {
        minzoom: 5,
        filter: ["==", ["get", "class"], "city"],
        size: ["interpolate", ["linear"], ["zoom"], 5, 11, 10, 15],
        color: c.labelStrong,
      }),
      placeLabel("label-city-major", c, {
        minzoom: 3.2,
        maxzoom: 5,
        filter: ["all", ["==", ["get", "class"], "city"], ["<=", ["coalesce", ["get", "rank"], 20], 3]],
        size: 10.5,
      }),
      placeLabel("label-state", c, {
        minzoom: 5,
        maxzoom: 8,
        filter: ["==", ["get", "class"], "state"],
        size: 10.5,
        color: c.labelFaint,
      }),
      placeLabel("label-country", c, {
        maxzoom: 8,
        filter: ["==", ["get", "class"], "country"],
        size: ["interpolate", ["linear"], ["zoom"], 1, 10.5, 5, 14.5],
        color: c.labelCountry,
        spacing: 0.01,
      }),

      // Events: a soft drop shadow, then a solid disc with a white rim.
      {
        id: "event-shadow",
        type: "circle",
        source: "events",
        filter: isEvent,
        paint: {
          "circle-radius": scaledRadius(4.5),
          "circle-color": "#000000",
          "circle-opacity": c.shadowOpacity,
          "circle-blur": 0.65,
          "circle-translate": [0, 1.5],
        },
      },
      {
        id: "cluster-shadow",
        type: "circle",
        source: "events",
        filter: isCluster,
        paint: {
          "circle-radius": ["+", CLUSTER_RADIUS, 5.5],
          "circle-color": "#000000",
          "circle-opacity": c.shadowOpacity,
          "circle-blur": 0.65,
          "circle-translate": [0, 1.5],
        },
      },
      {
        id: "event-recent",
        type: "circle",
        source: "events",
        filter: ["all", isEvent, ["==", ["get", "recent"], true]],
        paint: {
          "circle-radius": scaledRadius(2),
          "circle-color": "rgba(0,0,0,0)",
          "circle-stroke-color": alertColor,
          "circle-stroke-width": 1.5,
          "circle-stroke-opacity": 0,
        },
      },
      {
        id: "event-selected",
        type: "circle",
        source: "events",
        filter: ["==", ["get", "slug"], state.selected || ""],
        paint: {
          "circle-radius": scaledRadius(9),
          "circle-color": alertColor,
          "circle-opacity": 0.3,
        },
      },
      {
        id: "event-point",
        type: "circle",
        source: "events",
        filter: isEvent,
        layout: { "circle-sort-key": ["-", 0, ["get", "mag"]] },
        paint: {
          "circle-radius": scaledRadius(["case", HOVERED, 1.5, 0]),
          "circle-color": alertColor,
          "circle-stroke-color": c.pinStroke,
          "circle-stroke-width": 2,
        },
      },
      {
        id: "event-magnitude",
        type: "symbol",
        source: "events",
        filter: ["all", isEvent, [">=", ["get", "mag"], 4.95], ["!=", ["get", "mag_label"], ""]],
        layout: {
          "text-field": ["get", "mag_label"],
          "text-font": ["Noto Sans Bold"],
          "text-size": ["interpolate", ["linear"], ["get", "mag"], 5, 8, 6, 9.5, 7, 11, 8, 13.5],
          "text-allow-overlap": true,
          "text-ignore-placement": true,
          "symbol-sort-key": ["-", 0, ["get", "mag"]],
        },
        paint: { "text-color": PIN_INK },
      },
      {
        id: "cluster",
        type: "circle",
        source: "events",
        filter: isCluster,
        paint: {
          "circle-radius": CLUSTER_RADIUS,
          "circle-color": c.clusterFill,
          "circle-stroke-color": alertColorExpression("alert_rank"),
          "circle-stroke-width": 3,
        },
      },
      {
        id: "cluster-count",
        type: "symbol",
        source: "events",
        filter: isCluster,
        layout: {
          "text-field": ["get", "point_count_abbreviated"],
          "text-font": ["Noto Sans Bold"],
          "text-size": 12.5,
          "text-allow-overlap": true,
          "text-ignore-placement": true,
        },
        paint: { "text-color": c.clusterText },
      },
    ],
  };
}

// Ripple a ring out of each recent event a few times, then leave it at rest.
function pulseRecent(cycles = 3) {
  if (!map || REDUCED_MOTION.matches || !map.getLayer("event-recent")) return;
  const period = 1900;
  const started = performance.now();
  const step = (now) => {
    if (!map || !map.getLayer("event-recent")) return;
    const elapsed = now - started;
    const done = elapsed >= cycles * period;
    const phase = done ? 0 : (elapsed % period) / period;
    const eased = 1 - (1 - phase) ** 3;
    map.setPaintProperty("event-recent", "circle-radius", scaledRadius(2 + eased * 12));
    map.setPaintProperty("event-recent", "circle-stroke-opacity", done ? 0 : 0.6 * (1 - phase) ** 1.5);
    if (!done) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/* ---------- map view ---------- */

// The map keeps this padding, so every camera move centers on the area the
// panel, toolbar, and legend leave free.
function viewPadding() {
  if (NARROW.matches) return { top: 64, right: 56, bottom: 112, left: 24 };
  const panel = el.panel.getBoundingClientRect();
  return { top: 72, right: 84, bottom: 96, left: Math.round(panel.right) + 44 };
}

function applyPadding() {
  if (map) map.setPadding(viewPadding());
}

// Longitudes are unwrapped around the largest empty gap, so a set of events
// that straddles the antimeridian is framed across the Pacific.
function eventExtent(events) {
  const located = events.filter((event) => event.lngLat);
  if (!located.length) return null;
  const longitudes = located.map((event) => event.lngLat[0]).sort((a, b) => a - b);
  let west = longitudes[0];
  let widestGap = longitudes[0] + 360 - longitudes[longitudes.length - 1];
  for (let index = 1; index < longitudes.length; index += 1) {
    const gap = longitudes[index] - longitudes[index - 1];
    if (gap > widestGap) {
      widestGap = gap;
      west = longitudes[index];
    }
  }
  const east = west + 360 - widestGap;
  const latitudes = located.map((event) => event.lngLat[1]);
  return {
    west,
    east,
    south: Math.min(...latitudes),
    north: Math.max(...latitudes),
  };
}

// A globe shows about half the world. Face it toward the longitude that keeps
// the most events in view, and among equals the one they sit closest to.
function globeLongitude(events) {
  const longitudes = events.filter((event) => event.lngLat).map((event) => event.lngLat[0]);
  let best = 0;
  let bestScore = -Infinity;
  for (let center = -180; center < 180; center += 5) {
    const offsets = longitudes
      .map((longitude) => Math.abs(((longitude - center + 540) % 360) - 180))
      .filter((offset) => offset <= 70);
    const spread = offsets.reduce((sum, offset) => sum + offset, 0) / (offsets.length || 1);
    const score = offsets.length * 1000 - spread;
    if (score > bestScore) {
      best = center;
      bestScore = score;
    }
  }
  return best;
}

// The zoom at which the globe's disc fills most of the area the panel and
// controls leave free. The disc is about 600 px across at zoom 2.1.
function globeZoom() {
  const padding = viewPadding();
  const box = map.getContainer().getBoundingClientRect();
  const free = Math.min(
    box.width - padding.left - padding.right,
    box.height - padding.top - padding.bottom,
  );
  return Math.max(0.4, Math.min(3, 2.1 + Math.log2((Math.max(free, 120) * 0.9) / 600)));
}

function fitToEvents({ animate = true } = {}) {
  if (!map) return;
  const events = state.filtered.length ? state.filtered : state.events;
  const extent = eventExtent(events);
  const duration = animate && !REDUCED_MOTION.matches ? 900 : 0;
  if (!extent) return;
  if (state.projection === "globe") {
    map.easeTo({
      center: [globeLongitude(events), Math.max(-35, Math.min(35, (extent.south + extent.north) / 2))],
      zoom: globeZoom(),
      duration,
    });
    return;
  }
  map.fitBounds(
    [
      [extent.west, extent.south],
      [extent.east, extent.north],
    ],
    { maxZoom: 4.5, duration },
  );
}

function bindMapEvents() {
  map.on("click", "event-point", (event) => {
    select(event.features[0].properties.slug);
  });
  map.on("click", "cluster", async (event) => {
    const feature = event.features[0];
    const zoom = await map.getSource("events").getClusterExpansionZoom(feature.properties.cluster_id);
    map.easeTo({ center: feature.geometry.coordinates, zoom: zoom + 0.4 });
  });
  map.on("click", (event) => {
    const hits = map.queryRenderedFeatures(event.point, { layers: ["event-point", "cluster"] });
    if (!hits.length && state.selected) select(null);
  });
  map.on("mousemove", "event-point", (event) => {
    map.getCanvas().style.cursor = "pointer";
    setHover(event.features[0].properties.slug, true);
  });
  map.on("mouseleave", "event-point", () => {
    map.getCanvas().style.cursor = "";
    setHover(null, true);
  });
  map.on("mouseenter", "cluster", () => {
    map.getCanvas().style.cursor = "pointer";
  });
  map.on("mouseleave", "cluster", () => {
    map.getCanvas().style.cursor = "";
  });
}

function startMap() {
  try {
    map = new maplibregl.Map({
      container: "map",
      style: buildStyle(),
      center: [160, 15],
      zoom: 1.2,
      minZoom: -1,
      maxZoom: 15,
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
      touchPitch: false,
      renderWorldCopies: true,
    });
  } catch (error) {
    map = null;
    app.classList.add("is-mapless");
    return;
  }
  map.touchZoomRotate.disableRotation();
  map.keyboard.disableRotation();
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
  bindMapEvents();
  applyPadding();
  map.on("resize", applyPadding);
  const reveal = () => app.classList.add("is-map-loaded");
  setTimeout(reveal, 2500);
  map.once("load", () => {
    reveal();
    // The credit starts collapsed where it would run into the legend.
    if (window.innerWidth < 1260) {
      app.querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show");
    }
    fitToEvents({ animate: false });
    if (state.selected) select(state.selected, { fly: true });
  });
  map.once("idle", () => {
    document.documentElement.dataset.mapReady = "true";
    pulseRecent();
  });
  map.on("error", (event) => {
    if (event && event.error && /webgl/i.test(String(event.error.message))) {
      app.classList.add("is-mapless");
    }
  });
}

/* ---------- toolbar ---------- */

function preferredTheme() {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === "light" || stored === "dark") return stored;
  } catch (error) {
    /* storage may be unavailable */
  }
  return DARK_SCHEME.matches ? "dark" : "light";
}

// The page follows the system appearance until the visitor picks one.
function applyTheme(theme, { restyle = true, remember = false } = {}) {
  state.theme = theme === "dark" ? "dark" : "light";
  document.body.dataset.theme = state.theme;
  $("theme-color").content = THEME_COLOR[state.theme];
  const button = $("tool-theme");
  const next = state.theme === "dark" ? "Light appearance" : "Dark appearance";
  button.setAttribute("aria-label", next);
  button.dataset.tip = next;
  if (remember) {
    try {
      localStorage.setItem(THEME_KEY, state.theme);
    } catch (error) {
      /* storage may be unavailable */
    }
  }
  if (restyle && map) map.setStyle(buildStyle());
}

function applyProjection(projection, { refit = true } = {}) {
  state.projection = projection === "globe" ? "globe" : "mercator";
  const button = $("tool-projection");
  const next = state.projection === "globe" ? "Flat map" : "Globe view";
  button.setAttribute("aria-label", next);
  button.dataset.tip = next;
  document.body.dataset.projection = state.projection;
  if (map) {
    map.setProjection({ type: state.projection });
    if (refit) fitToEvents();
  }
}

function bindToolbar() {
  $("tool-zoom-in").addEventListener("click", () => map?.zoomIn());
  $("tool-zoom-out").addEventListener("click", () => map?.zoomOut());
  $("tool-fit").addEventListener("click", () => {
    select(null);
    fitToEvents();
  });
  $("tool-projection").addEventListener("click", () => {
    applyProjection(state.projection === "globe" ? "mercator" : "globe");
    writeUrl();
  });
  $("tool-theme").addEventListener("click", () => {
    applyTheme(state.theme === "dark" ? "light" : "dark", { remember: true });
  });
  DARK_SCHEME.addEventListener("change", () => applyTheme(preferredTheme()));
  $("tool-export").addEventListener("click", exportImage);
  el.handle.addEventListener("click", () => {
    setPanelState(el.panel.dataset.state === "open" ? "peek" : "open");
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && state.selected) {
      const row = rowFor(state.selected);
      select(null);
      row?.focus();
    }
  });
  NARROW.addEventListener("change", () => {
    setPanelState(NARROW.matches ? "peek" : "open");
    applyPadding();
    if (state.selected) select(state.selected);
  });
}

/* ---------- legend ---------- */

// Disc diameters match the markers at world zoom, rim included.
function renderLegend() {
  el.legendSizes.replaceChildren(
    ...[
      [5, 13],
      [6, 17],
      [7, 23],
      [8, 30],
    ].map(([magnitude, diameter]) =>
      node(
        "span",
        { class: "legend-size" },
        node("i", { style: `width:${diameter}px;height:${diameter}px` }),
        String(magnitude),
      ),
    ),
  );
  el.legendAlerts.replaceChildren(
    ...ALERTS.map((alert) =>
      node("li", { "data-alert": alert }, node("span", { class: "alert-dot", "aria-hidden": "true" }), ALERT_LABEL[alert]),
    ),
  );
}

/* ---------- image export ---------- */

function exportImage() {
  if (!map) return;
  select(null);
  map.once("render", () => {
    const source = map.getCanvas();
    const ratio = source.width / source.clientWidth;
    const left = NARROW.matches ? 0 : Math.round((el.panel.getBoundingClientRect().right + 16) * ratio);
    const width = source.width - left;
    // Crop tall views to 16:9 around the padded map center for a banner image.
    const padding = viewPadding();
    const height = Math.min(source.height, Math.round((width * 9) / 16));
    const middle = ((padding.top + source.clientHeight - padding.bottom) / 2) * ratio;
    const cropTop = Math.round(Math.max(0, Math.min(source.height - height, middle - height / 2)));
    const footer = Math.round(64 * ratio);
    const output = document.createElement("canvas");
    output.width = width;
    output.height = height + footer;
    const context = output.getContext("2d");
    context.fillStyle = cssColor("--page");
    context.fillRect(0, 0, output.width, output.height);
    context.drawImage(source, left, cropTop, width, height, 0, 0, width, height);

    const top = height;
    context.fillStyle = cssColor("--surface-solid");
    context.fillRect(0, top, width, footer);
    context.fillStyle = state.theme === "dark" ? "rgba(255,255,255,0.14)" : "rgba(0,0,0,0.1)";
    context.fillRect(0, top, width, Math.max(1, Math.round(ratio)));
    const font = getComputedStyle(document.body).fontFamily;
    const pad = 20 * ratio;
    context.textBaseline = "middle";
    context.fillStyle = cssColor("--text");
    context.font = `600 ${16 * ratio}px ${font}`;
    context.fillText("APHR Event Map", pad, top + 24 * ratio);
    context.fillStyle = cssColor("--text-2");
    context.font = `${11.5 * ratio}px ${font}`;
    const latest = Math.max(...state.filtered.map((event) => event.timeMs).filter(Number.isFinite));
    const summary = `${plural(state.filtered.length, "event")}${Number.isFinite(latest) ? ` through ${formatDate(latest)}` : ""} · preliminary automated briefings`;
    context.fillText(summary, pad, top + 45 * ratio);

    context.textAlign = "right";
    context.font = `${10.5 * ratio}px ${font}`;
    context.fillText("© OpenStreetMap contributors · OpenMapTiles · OpenFreeMap", width - pad, top + 45 * ratio);
    let x = width - pad;
    context.font = `${12 * ratio}px ${font}`;
    for (const alert of [...ALERTS].reverse()) {
      const label = ALERT_LABEL[alert];
      context.fillStyle = cssColor("--text-2");
      context.fillText(label, x, top + 24 * ratio);
      x -= context.measureText(label).width + 8 * ratio;
      context.fillStyle = cssColor(`--pager-${alert}`);
      context.beginPath();
      context.arc(x, top + 24 * ratio, 4.5 * ratio, 0, Math.PI * 2);
      context.fill();
      x -= 16 * ratio;
    }
    context.fillStyle = cssColor("--text-3");
    context.fillText("PAGER alert", x, top + 24 * ratio);

    // Name the numbered cluster circles too, where the footer has room.
    x -= context.measureText("PAGER alert").width + 24 * ratio;
    const grouped = "Grouped events";
    const radius = 9 * ratio;
    const groupedStart = x - context.measureText(grouped).width - 8 * ratio - radius * 2;
    context.font = `600 ${16 * ratio}px ${font}`;
    if (groupedStart > pad + context.measureText("APHR Event Map").width + 24 * ratio) {
      context.font = `${12 * ratio}px ${font}`;
      context.fillStyle = cssColor("--text-2");
      context.fillText(grouped, x, top + 24 * ratio);
      x -= context.measureText(grouped).width + 8 * ratio + radius;
      context.beginPath();
      context.arc(x, top + 24 * ratio, radius - ratio, 0, Math.PI * 2);
      context.fillStyle = cssColor("--cluster-fill");
      context.fill();
      context.lineWidth = 2 * ratio;
      context.strokeStyle = cssColor("--text-3");
      context.stroke();
      context.textAlign = "center";
      context.fillStyle = cssColor("--cluster-text");
      context.font = `700 ${10 * ratio}px ${font}`;
      context.fillText("2", x, top + 24 * ratio);
    }

    output.toBlob((blob) => {
      if (!blob) return;
      const link = node("a", {
        href: URL.createObjectURL(blob),
        download: `aphr-event-map-${new Date().toISOString().slice(0, 10)}.png`,
      });
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 2000);
    }, "image/png");
  });
  map.triggerRepaint();
}

/* ---------- URL state ---------- */

function writeUrl() {
  const params = new URLSearchParams();
  if (state.time !== "all") params.set("time", state.time);
  if (state.time === "custom") {
    if (state.from) params.set("from", state.from);
    if (state.to) params.set("to", state.to);
  }
  if (magnitudeActive()) params.set("mag", `${state.mag[0].toFixed(1)}-${state.mag[1].toFixed(1)}`);
  if (state.alerts.size) params.set("alert", [...state.alerts].join(","));
  if (state.regions.size) params.set("region", [...state.regions][0]);
  if (state.sort !== "time") params.set("sort", state.sort);
  if (state.projection !== DEFAULT_PROJECTION) params.set("view", state.projection === "globe" ? "globe" : "map");
  if (state.selected) params.set("event", state.selected);
  const hash = params.toString();
  history.replaceState(null, "", hash ? `#${hash}` : location.pathname + location.search);
}

function readUrl() {
  const params = new URLSearchParams(location.hash.slice(1));
  const time = params.get("time");
  if (time === "custom" || TIME_WINDOWS[time]) state.time = time;
  const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value || "");
  if (isDate(params.get("from"))) state.from = params.get("from");
  if (isDate(params.get("to"))) state.to = params.get("to");
  const mag = /^(\d+(?:\.\d)?)-(\d+(?:\.\d)?)$/.exec(params.get("mag") || "");
  if (mag) {
    const low = Math.max(state.magBounds[0], Math.min(Number(mag[1]), state.magBounds[1]));
    const high = Math.max(low, Math.min(Number(mag[2]), state.magBounds[1]));
    state.mag = [low, high];
  }
  for (const alert of (params.get("alert") || "").split(",")) {
    if (ALERTS.includes(alert)) state.alerts.add(alert);
  }
  const regions = new Set(state.events.map((event) => event.region));
  if (regions.has(params.get("region"))) state.regions.add(params.get("region"));
  if (params.get("sort") === "magnitude") state.sort = "magnitude";
  if (params.get("view") === "globe") state.projection = "globe";
  else if (params.get("view") === "map") state.projection = "mercator";
  const slug = params.get("event");
  if (slug && state.events.some((event) => event.slug === slug)) state.selected = slug;
}

/* ---------- start ---------- */

function showStatus(message) {
  el.status.textContent = message;
  el.status.hidden = false;
}

async function start() {
  document.querySelector(".panel-home").setAttribute("href", SITE_ROOT);
  applyTheme(preferredTheme(), { restyle: false });
  renderLegend();
  setPanelState(NARROW.matches ? "peek" : "open");
  bindFilterControls();
  bindToolbar();

  let collection;
  try {
    const response = await fetch(app.dataset.eventsUrl);
    if (!response.ok) throw new Error(String(response.status));
    collection = await response.json();
  } catch (error) {
    showStatus("The event list could not be loaded. Reload the page to try again.");
    return;
  }

  state.events = collection.features.map(prepareEvent);
  const magnitudes = state.events.map((event) => event.magnitude).filter((value) => value !== null);
  const low = magnitudes.length ? Math.floor(Math.min(...magnitudes)) : 0;
  const high = magnitudes.length ? Math.ceil(Math.max(...magnitudes)) : 10;
  state.magBounds = [low, Math.max(high, low + 1)];
  state.mag = [...state.magBounds];
  for (const input of [el.magMin, el.magMax]) {
    input.min = state.magBounds[0];
    input.max = state.magBounds[1];
  }

  state.projection = DEFAULT_PROJECTION;
  readUrl();
  const initial = state.selected;
  state.selected = null;
  applyProjection(state.projection, { refit: false });
  syncFilterControls();
  applyFilters();
  state.selected = initial && state.filtered.some((event) => event.slug === initial) ? initial : null;
  startMap();
  if (!map && state.selected) select(state.selected);
}

start();
