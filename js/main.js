import { TOWNS } from "./data/towns.js";
import { LINES } from "./data/lines.js";
import { COASTLINE } from "./data/coastline.js";
import { CLASSES, HUBS, FARE_DEFAULTS, TICKETING_SYSTEM } from "./data/config.js";
import { project, computeViewBox } from "./geo.js";
import { buildNetwork, findPinchPoints, findJourney, clockfaceMinutes, headwayMinutes } from "./engine.js";
import { computeCosts } from "./costs.js";

// ---------------------------------------------------------------- state ----
const state = {
  freqByClass: Object.fromEntries(Object.entries(CLASSES).map(([k, c]) => [k, c.defaultFreq])),
  options: {
    freeBuses: false,
    tapTicketing: true,
    fareYieldPence: FARE_DEFAULTS.fareYieldPencePerKm,
    loadFactor: FARE_DEFAULTS.loadFactor,
  },
  fromId: null,
  toId: null,
};

const SLIDER_CLASSES = ["trunk", "intercity", "regional", "local_rail", "bus_trunk", "local_bus", "ferry"];

const townById = new Map(TOWNS.map((t) => [t.id, t]));
const townCoord = new Map(TOWNS.map((t) => [t.id, project(t.lon, t.lat)]));

function isDark() {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark") return true;
  if (attr === "light") return false;
  return window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
}
function classColor(clsKey) {
  const c = CLASSES[clsKey];
  return isDark() && c.colorDark ? c.colorDark : c.color;
}

// ------------------------------------------------------------- formatting --
function fmtGBP(m) {
  const v = Math.abs(m);
  const sign = m < 0 ? "-" : "";
  if (v >= 1000) return `${sign}£${(v / 1000).toFixed(2)}bn`;
  if (v >= 1) return `${sign}£${v.toFixed(0)}m`;
  return `${sign}£${(v * 1000).toFixed(0)}k`;
}
function fmtMin(min) {
  if (min == null) return "–";
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}
function titleCase(s) {
  return s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

// ------------------------------------------------------------------ map ----
const svg = document.getElementById("map-svg");
const NS = "http://www.w3.org/2000/svg";
let zoomGroup, baseVB, currentVB;
let routeOverlayGroup;
let mapUnit = 1; // 1 CSS px expressed in viewBox user-units, set once baseVB is known

function buildMapSkeleton() {
  // Base framing uses UK/Ireland-gateway settlements + coastline only — the
  // international ferry gateways (Santander, Hoek van Holland, etc.) sit far
  // outside this bounding box and would otherwise zoom the whole map out to
  // a fraction of its usable size. They're still plotted; just reachable by
  // panning out, not part of the default view.
  const allPoints = [];
  for (const t of TOWNS) {
    if (t.tier === 4) continue;
    allPoints.push(townCoord.get(t.id));
  }
  for (const entry of COASTLINE) {
    for (let i = 0; i < entry.r.length; i += 2) {
      const [x, y] = project(entry.r[i], entry.r[i + 1]);
      allPoints.push([x, y]);
    }
  }
  baseVB = computeViewBox(allPoints, 20);
  currentVB = { ...baseVB };
  svg.setAttribute("viewBox", vbString(currentVB));
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");

  zoomGroup = document.createElementNS(NS, "g");
  svg.appendChild(zoomGroup);

  // SVG font-size/stroke-width live in viewBox user-units, but we want
  // consistent on-screen pixel sizes regardless of how wide the viewBox
  // ends up being. Calibrate against the container's CSS reference width.
  const REFERENCE_PX_WIDTH = 550; // must match .map-viewport max-width in css/style.css
  const px = (n) => (n / REFERENCE_PX_WIDTH) * baseVB.width;
  mapUnit = px(1); // exposed for use by renderLines()

  const coastGroup = document.createElementNS(NS, "g");
  coastGroup.setAttribute("id", "coast-group");
  for (const entry of COASTLINE) {
    let d = "";
    for (let i = 0; i < entry.r.length; i += 2) {
      const [x, y] = project(entry.r[i], entry.r[i + 1]);
      d += (i === 0 ? "M" : "L") + x.toFixed(2) + "," + y.toFixed(2) + " ";
    }
    d += "Z";
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("class", "coast-poly");
    path.style.strokeWidth = `${px(1)}px`;
    coastGroup.appendChild(path);
  }
  zoomGroup.appendChild(coastGroup);

  const lineGroup = document.createElementNS(NS, "g");
  lineGroup.setAttribute("id", "line-group");
  zoomGroup.appendChild(lineGroup);

  routeOverlayGroup = document.createElementNS(NS, "g");
  routeOverlayGroup.setAttribute("id", "route-overlay");
  zoomGroup.appendChild(routeOverlayGroup);

  const townGroup = document.createElementNS(NS, "g");
  townGroup.setAttribute("id", "town-group");
  zoomGroup.appendChild(townGroup);

  for (const t of TOWNS) {
    const [x, y] = townCoord.get(t.id);
    const r = t.tier === 0 ? px(7) : t.tier === 1 ? px(4.5) : t.tier === 2 ? px(3) : px(2.2);
    const circle = document.createElementNS(NS, "circle");
    circle.setAttribute("cx", x);
    circle.setAttribute("cy", y);
    circle.setAttribute("r", r);
    circle.setAttribute("data-town", t.id);
    circle.setAttribute("class", "town-dot" + (t.tier === 0 ? " hub" : "") + (t.tier === 4 ? " gateway" : ""));
    circle.style.fill = t.tier === 4 ? "var(--text-muted)" : "var(--accent)";
    if (t.tier <= 1) circle.style.fill = "var(--critical)";
    circle.style.strokeWidth = `${px(t.tier === 0 ? 1.3 : 0.7)}px`;
    circle.addEventListener("click", () => onTownClick(t.id));
    circle.addEventListener("mouseenter", (e) => showTooltip(e, t.name));
    circle.addEventListener("mousemove", (e) => moveTooltip(e));
    circle.addEventListener("mouseleave", hideTooltip);
    townGroup.appendChild(circle);

    if (t.tier === 0) {
      const label = document.createElementNS(NS, "text");
      label.setAttribute("x", x + r + px(3));
      label.setAttribute("y", y + px(4));
      label.setAttribute("class", "town-label hub-label tier-0");
      label.style.fontSize = `${px(13)}px`;
      label.textContent = t.name;
      townGroup.appendChild(label);
    } else {
      const label = document.createElementNS(NS, "text");
      label.setAttribute("x", x + r + px(3));
      label.setAttribute("y", y + px(4));
      label.setAttribute("class", `town-label tier-${t.tier}`);
      label.style.fontSize = `${px(9.5)}px`;
      label.textContent = t.name;
      label.style.display = "none";
      label.dataset.lazyLabel = "1";
      townGroup.appendChild(label);
    }
  }

  setupPanZoom();
}

function vbString(vb) {
  return `${vb.minX} ${vb.minY} ${vb.width} ${vb.height}`;
}

function renderLines(network) {
  const lineGroup = document.getElementById("line-group");
  lineGroup.innerHTML = "";
  for (const [lineId, info] of network.lineInfo) {
    const cls = CLASSES[info.cls];
    let d = "";
    info.stops.forEach((townId, i) => {
      const [x, y] = townCoord.get(townId);
      d += (i === 0 ? "M" : "L") + x.toFixed(2) + "," + y.toFixed(2) + " ";
    });
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("class", "route-line" + (cls.excludeFromTotals ? " intl" : ""));
    path.style.stroke = classColor(info.cls);
    const optIndex = Math.max(0, cls.freqOptions.indexOf(info.freq));
    const frac = cls.freqOptions.length > 1 ? optIndex / (cls.freqOptions.length - 1) : 0;
    path.style.strokeWidth = `${mapUnit * (1.3 + frac * 2.4)}px`;
    path.dataset.lineId = lineId;
    lineGroup.appendChild(path);
  }
}

function setupPanZoom() {
  const viewport = document.getElementById("map-viewport");
  let dragging = false;
  let last = null;

  function clientToUser(clientX, clientY) {
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    return pt.matrixTransform(svg.getScreenCTM().inverse());
  }

  viewport.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const before = clientToUser(e.clientX, e.clientY);
      const factor = e.deltaY > 0 ? 1.12 : 1 / 1.12;
      let newWidth = currentVB.width * factor;
      newWidth = Math.max(baseVB.width * 0.06, Math.min(baseVB.width * 1.15, newWidth));
      const newHeight = newWidth * (currentVB.height / currentVB.width);
      currentVB = {
        minX: before.x - (before.x - currentVB.minX) * (newWidth / currentVB.width),
        minY: before.y - (before.y - currentVB.minY) * (newHeight / currentVB.height),
        width: newWidth,
        height: newHeight,
      };
      svg.setAttribute("viewBox", vbString(currentVB));
      updateLazyLabels();
    },
    { passive: false }
  );

  viewport.addEventListener("pointerdown", (e) => {
    dragging = true;
    last = { x: e.clientX, y: e.clientY };
    viewport.classList.add("grabbing");
    viewport.setPointerCapture(e.pointerId);
  });
  viewport.addEventListener("pointermove", (e) => {
    if (!dragging) return;
    const scale = currentVB.width / viewport.clientWidth;
    currentVB.minX -= (e.clientX - last.x) * scale;
    currentVB.minY -= (e.clientY - last.y) * scale;
    last = { x: e.clientX, y: e.clientY };
    svg.setAttribute("viewBox", vbString(currentVB));
  });
  ["pointerup", "pointerleave", "pointercancel"].forEach((ev) =>
    viewport.addEventListener(ev, () => {
      dragging = false;
      viewport.classList.remove("grabbing");
    })
  );
}

function updateLazyLabels() {
  const zoomRatio = currentVB.width / baseVB.width;
  const showTier1 = zoomRatio < 0.8;
  const showTier2 = zoomRatio < 0.45;
  const showTier3 = zoomRatio < 0.22;
  const thresholds = { 1: showTier1, 2: showTier2, 3: showTier3, 4: showTier3 };
  document.querySelectorAll('[data-lazy-label="1"]').forEach((el) => {
    const tier = el.className.baseVal.match(/tier-(\d)/)[1];
    el.style.display = thresholds[tier] ? "" : "none";
  });
}

function fitViewToTowns(townIds) {
  const pts = townIds.map((id) => townCoord.get(id));
  const vb = computeViewBox(pts, 60);
  currentVB = { ...vb };
  svg.setAttribute("viewBox", vbString(currentVB));
  updateLazyLabels();
}

// ---------------------------------------------------------------- legend ---
function renderLegend() {
  const el = document.getElementById("map-legend");
  el.innerHTML = "";
  for (const clsKey of [...SLIDER_CLASSES, "intl_ferry", "intl_land"]) {
    const c = CLASSES[clsKey];
    const item = document.createElement("div");
    item.className = "legend-item";
    item.innerHTML = `<span class="legend-swatch" style="background:${classColor(clsKey)}"></span>${c.label}`;
    el.appendChild(item);
  }
  const hub = document.createElement("div");
  hub.className = "legend-item";
  hub.innerHTML = `<span class="legend-swatch dot" style="background:var(--critical)"></span>Hub / major city`;
  el.appendChild(hub);
}

// ---------------------------------------------------------------- tooltip --
let tooltipEl;
function showTooltip(e, text) {
  if (!tooltipEl) {
    tooltipEl = document.createElement("div");
    tooltipEl.className = "map-tooltip";
    document.getElementById("map-viewport").appendChild(tooltipEl);
  }
  tooltipEl.textContent = text;
  tooltipEl.style.display = "block";
  moveTooltip(e);
}
function moveTooltip(e) {
  if (!tooltipEl) return;
  const bounds = document.getElementById("map-viewport").getBoundingClientRect();
  tooltipEl.style.left = e.clientX - bounds.left + 14 + "px";
  tooltipEl.style.top = e.clientY - bounds.top + 10 + "px";
}
function hideTooltip() {
  if (tooltipEl) tooltipEl.style.display = "none";
}

// ------------------------------------------------------------ frequency ----
function freqLabel(clsKey, freq) {
  const c = CLASSES[clsKey];
  if (c.mode === "ferry") return `${freq} sailings/day`;
  const hw = headwayMinutes(clsKey, freq);
  return `${freq}/hr · every ${hw}min`;
}

function renderClassSliders() {
  const wrap = document.getElementById("class-sliders");
  wrap.innerHTML = "";
  for (const clsKey of SLIDER_CLASSES) {
    const c = CLASSES[clsKey];
    const row = document.createElement("div");
    row.className = "class-slider";
    const optIndex = c.freqOptions.indexOf(state.freqByClass[clsKey]);
    row.innerHTML = `
      <div class="class-slider-head">
        <span class="class-swatch" style="background:${classColor(clsKey)}"></span>
        <span class="class-name">${c.label}</span>
        <span class="class-hint">${c.tierHint}</span>
      </div>
      <input type="range" min="0" max="${c.freqOptions.length - 1}" step="1" value="${optIndex}" data-cls="${clsKey}" />
      <div class="freq-readout"><span>${freqLabel(clsKey, state.freqByClass[clsKey])}</span></div>
    `;
    const input = row.querySelector("input");
    const readout = row.querySelector(".freq-readout span");
    input.addEventListener("input", () => {
      const freq = c.freqOptions[Number(input.value)];
      state.freqByClass[clsKey] = freq;
      readout.textContent = freqLabel(clsKey, freq);
      recomputeAll();
    });
    wrap.appendChild(row);
  }
}

// --------------------------------------------------------------- planner ---
function populateTownList() {
  const dl = document.getElementById("town-list");
  dl.innerHTML = TOWNS.slice()
    .sort((a, b) => a.name.localeCompare(b.name))
    .map((t) => `<option value="${t.name}">`)
    .join("");
}

function findTownIdByName(name) {
  const n = name.trim().toLowerCase();
  const exact = TOWNS.find((t) => t.name.toLowerCase() === n);
  if (exact) return exact.id;
  const partial = TOWNS.find((t) => t.name.toLowerCase().startsWith(n));
  return partial ? partial.id : null;
}

const MODE_ICON = { rail: "🚆", bus: "🚌", ferry: "⛴" };

function renderClockface(clsKey, freq) {
  const marks = clockfaceMinutes(clsKey, freq);
  const div = document.createElement("div");
  div.className = "clockface";
  div.innerHTML = '<div class="center"></div>';
  if (marks) {
    for (const m of marks) {
      const angle = (m / 60) * 360 - 90;
      const rad = (angle * Math.PI) / 180;
      const mark = document.createElement("div");
      mark.className = "mark";
      mark.style.left = `${50 + Math.cos(rad) * 42}%`;
      mark.style.top = `${50 + Math.sin(rad) * 42}%`;
      div.appendChild(mark);
    }
  }
  return div;
}

function planJourney(network) {
  const resultEl = document.getElementById("planner-result");
  if (!state.fromId || !state.toId) {
    resultEl.innerHTML = "";
    return;
  }
  const journey = findJourney(network, state.fromId, state.toId);
  if (!journey) {
    resultEl.innerHTML = `<p class="panel-sub">No route found between these two settlements at the current network settings.</p>`;
    return;
  }
  const fromName = townById.get(state.fromId).name;
  const toName = townById.get(state.toId).name;

  let html = `<div class="journey-summary">
    <div class="big">${fmtMin(journey.totalMin)}</div>
    <div>${fromName} → ${toName} · ${journey.legs.length} leg${journey.legs.length !== 1 ? "s" : ""}${journey.legs.length > 1 ? ` · ${journey.legs.length - 1} interchange${journey.legs.length - 1 !== 1 ? "s" : ""}` : ""}</div>
  </div><div class="leg-list"></div>`;
  resultEl.innerHTML = html;

  const legList = resultEl.querySelector(".leg-list");
  const routeTowns = [state.fromId];
  journey.legs.forEach((leg, i) => {
    const info = network.lineInfo.get(leg.lineId);
    const card = document.createElement("div");
    card.className = "leg-card";
    const chip = document.createElement("div");
    chip.className = "leg-mode-chip";
    chip.style.background = classColor(info.cls);
    chip.textContent = MODE_ICON[leg.mode] ?? "•";
    card.appendChild(chip);

    const body = document.createElement("div");
    body.className = "leg-body";
    const fromT = townById.get(leg.fromTown).name;
    const toT = townById.get(leg.toTown).name;
    body.innerHTML = `
      <div class="leg-route">${info.name} — ${fromT} → ${toT}</div>
      <div class="leg-meta">${i === 0 ? `wait ${Math.round(leg.boardWaitMin)}m + ` : `transfer ${Math.round(leg.boardWaitMin + leg.interchangePenaltyMin)}m + `}ride ${fmtMin(leg.rideMin)} · ${freqLabel(info.cls, info.freq)}</div>
    `;
    card.appendChild(body);
    card.appendChild(renderClockface(info.cls, info.freq));
    legList.appendChild(card);
    routeTowns.push(...leg.stops.slice(1));
  });

  routeOverlayGroup.innerHTML = "";
  journey.legs.forEach((leg) => {
    let d = "";
    leg.stops.forEach((townId, i) => {
      const [x, y] = townCoord.get(townId);
      d += (i === 0 ? "M" : "L") + x.toFixed(2) + "," + y.toFixed(2) + " ";
    });
    const path = document.createElementNS(NS, "path");
    path.setAttribute("d", d);
    path.setAttribute("class", "route-line");
    path.style.stroke = "var(--critical)";
    path.style.strokeWidth = `${mapUnit * 4}px`;
    path.style.opacity = "0.9";
    routeOverlayGroup.appendChild(path);
  });
  fitViewToTowns(routeTowns);
}

function onTownClick(townId) {
  if (!state.fromId || (state.fromId && state.toId)) {
    state.fromId = townId;
    state.toId = null;
  } else {
    state.toId = townId;
  }
  document.getElementById("from-input").value = state.fromId ? townById.get(state.fromId).name : "";
  document.getElementById("to-input").value = state.toId ? townById.get(state.toId).name : "";
  updateSelectedDots();
  if (state.fromId && state.toId) recomputeAll();
}

function updateSelectedDots() {
  document.querySelectorAll(".town-dot").forEach((el) => {
    const id = el.dataset.town;
    el.classList.toggle("selected", id === state.fromId || id === state.toId);
  });
}

// ------------------------------------------------------------ pinch pts ----
function renderPinchPoints(pinchPoints) {
  const summary = document.getElementById("pinch-summary");
  const critical = pinchPoints.filter((p) => p.excess >= 4).length;
  summary.innerHTML = `
    <span class="pinch-badge${pinchPoints.length ? " critical" : ""}">${pinchPoints.length} pinch point${pinchPoints.length !== 1 ? "s" : ""} at current frequencies</span>
    <span class="pinch-badge">${critical} severe (needs major capacity works)</span>
  `;
  const wrap = document.getElementById("pinch-table-wrap");
  if (!pinchPoints.length) {
    wrap.innerHTML = `<p class="panel-sub" style="padding:18px">No segment exceeds its assumed capacity ceiling at these settings — turn the trunk and intercity sliders up to see where the network would strain first.</p>`;
    return;
  }
  const maxExcess = Math.max(...pinchPoints.map((p) => p.excess));
  const rows = pinchPoints
    .slice(0, 25)
    .map((p) => {
      const a = townById.get(p.townA).name;
      const b = townById.get(p.townB).name;
      const classesInvolved = [...new Set(p.lines.map((lid) => network.lineInfo.get(lid).cls))];
      const tags = classesInvolved.map((c) => `<span class="tag" style="background:${classColor(c)}">${titleCase(c)}</span>`).join(" ");
      const barPct = Math.min(100, (p.excess / maxExcess) * 100);
      return `<tr>
        <td>${a} – ${b}</td>
        <td>${tags}</td>
        <td>${p.totalFreq}/hr</td>
        <td>${p.ceiling}/hr</td>
        <td><span class="excess-bar-track"><span class="excess-bar-fill" style="width:${barPct}%"></span></span>+${p.excess}/hr</td>
      </tr>`;
    })
    .join("");
  wrap.innerHTML = `<table>
    <thead><tr><th>Segment</th><th>Line classes</th><th>Required</th><th>Ceiling</th><th>Excess</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

// -------------------------------------------------------------- costing ----
function renderCostCards(costs) {
  const el = document.getElementById("cost-cards");
  const cards = [
    ["Total capital cost", fmtGBP(costs.totalCapexM), false],
    ["Annualised capex (30yr, 3.5%)", fmtGBP(costs.annualisedCapexM) + "/yr", false],
    ["Annual operating cost", fmtGBP(costs.totalOpexM) + "/yr", false],
    ["Annual fare revenue", fmtGBP(costs.totalRevenueM) + "/yr", false],
    ["Net annual public cost", fmtGBP(costs.netAnnualPublicCostM) + "/yr", true],
    ["Farebox recovery", `${Math.round(costs.farebox * 100)}%`, false],
  ];
  el.innerHTML = cards
    .map(
      ([label, value, emphasis]) =>
        `<div class="cost-card${emphasis ? " emphasis" : ""}"><div class="cc-label">${label}</div><div class="cc-value">${value}</div></div>`
    )
    .join("");
}

function renderCapexChart(costs) {
  const el = document.getElementById("chart-capex");
  const rows = SLIDER_CLASSES.map((k) => {
    const b = costs.byClass[k];
    const total = b.capexM + b.stockCapexM;
    return { k, total };
  }).sort((a, b) => b.total - a.total);
  const max = Math.max(...rows.map((r) => r.total), 1);
  el.innerHTML = rows
    .map(
      (r) => `<div class="bar-row">
        <div class="bar-label">${CLASSES[r.k].label}</div>
        <div class="bar-track"><div class="bar-fill" style="width:${(r.total / max) * 100}%;background:${classColor(r.k)}"></div></div>
        <div class="bar-value">${fmtGBP(r.total)}</div>
      </div>`
    )
    .join("");
}

function renderOpexRevChart(costs) {
  const el = document.getElementById("chart-opex-rev");
  const max = Math.max(...SLIDER_CLASSES.map((k) => Math.max(costs.byClass[k].opexM, costs.byClass[k].revenueM)), 1);
  const legend = `<div class="bar-legend-inline">
    <span><span class="legend-swatch" style="background:var(--text-secondary);display:inline-block"></span> Opex</span>
    <span><span class="legend-swatch" style="background:var(--accent);display:inline-block"></span> Revenue</span>
  </div>`;
  const rows = SLIDER_CLASSES.map(
    (k) => `<div class="bar-row">
      <div class="bar-label">${CLASSES[k].label}</div>
      <div class="bar-group">
        <div class="bar-track"><div class="bar-fill" style="width:${(costs.byClass[k].opexM / max) * 100}%;background:var(--text-secondary)"></div></div>
        <div class="bar-track"><div class="bar-fill" style="width:${(costs.byClass[k].revenueM / max) * 100}%;background:var(--accent)"></div></div>
      </div>
      <div class="bar-value">${fmtGBP(costs.byClass[k].opexM)} / ${fmtGBP(costs.byClass[k].revenueM)}</div>
    </div>`
  ).join("");
  el.innerHTML = legend + rows;
}

function renderPolicyCallouts(costs) {
  const el = document.getElementById("policy-callouts");
  const parts = [];
  if (state.options.freeBuses) {
    parts.push(`<div class="callout"><h4>Free local buses</h4>
      <div class="callout-figure">${fmtGBP(costs.freeBusForegoneM)}/yr</div>
      <p>Fare revenue foregone by making local and express-coach buses free at the point of use, at current frequencies. This amount is added to the net public subsidy figure above.</p>
    </div>`);
  }
  if (state.options.tapTicketing) {
    parts.push(`<div class="callout"><h4>National tap-in/tap-out ticketing</h4>
      <div class="callout-figure">${fmtGBP(TICKETING_SYSTEM.capexM)} capex + ${fmtGBP(TICKETING_SYSTEM.opexPerYearM)}/yr</div>
      <p>One contactless account-based fare system across every rail, bus and ferry operator nationwide — validators at every stop and station plus a central clearing platform, scaled from TfL's Oyster/contactless programme.</p>
    </div>`);
  }
  parts.push(`<div class="callout"><h4>International ferry gateways</h4>
      <div class="callout-figure">${fmtGBP(costs.excludedOpexM)}/yr opex</div>
      <p>Dover–Calais, Holyhead–Dublin and similar routes are shown on the map for connectivity but excluded from all UK cost totals above.</p>
    </div>`);
  el.innerHTML = parts.join("");
}

function renderCostTable(costs) {
  const wrap = document.getElementById("cost-table-wrap");
  const rows = Object.keys(CLASSES)
    .map((k) => {
      const b = costs.byClass[k];
      const c = CLASSES[k];
      return `<tr>
        <td><span class="tag" style="background:${classColor(k)}">${c.label}</span>${c.excludeFromTotals ? " <em>(context only)</em>" : ""}</td>
        <td>${Math.round(b.distKm).toLocaleString()} km</td>
        <td>${b.lines}</td>
        <td>${b.fleet.toLocaleString()}</td>
        <td>${fmtGBP(b.capexM + b.stockCapexM)}</td>
        <td>${fmtGBP(b.opexM)}/yr</td>
        <td>${fmtGBP(b.revenueM)}/yr</td>
      </tr>`;
    })
    .join("");
  wrap.innerHTML = `<table>
    <thead><tr><th>Line class</th><th>Route km</th><th>Lines</th><th>Fleet</th><th>Capex</th><th>Opex</th><th>Revenue</th></tr></thead>
    <tbody>${rows}</tbody>
  </table>`;
}

// ----------------------------------------------------------- headline -----
function renderHeadlineStats(costs, pinchPoints) {
  const ukTowns = TOWNS.filter((t) => t.tier < 4).length;
  const el = document.getElementById("headline-stats");
  const tiles = [
    [ukTowns, "UK settlements connected"],
    [LINES.length, "rail / bus / ferry corridors"],
    [fmtGBP(costs.totalCapexM), "total capital cost"],
    [fmtGBP(costs.netAnnualPublicCostM) + "/yr", "net public subsidy"],
    [pinchPoints.length, "pinch points at current settings"],
  ];
  el.innerHTML = tiles
    .map(([v, l]) => `<div class="stat-tile"><div class="stat-value">${v}</div><div class="stat-label">${l}</div></div>`)
    .join("");
}

// ------------------------------------------------------------ recompute ----
let network;
function recomputeAll() {
  network = buildNetwork(TOWNS, LINES, state.freqByClass);
  renderLines(network);
  const pinchPoints = findPinchPoints(network);
  renderPinchPoints(pinchPoints);
  const costs = computeCosts(network, state.options);
  renderCostCards(costs);
  renderCapexChart(costs);
  renderOpexRevChart(costs);
  renderPolicyCallouts(costs);
  renderCostTable(costs);
  renderHeadlineStats(costs, pinchPoints);
  if (state.fromId && state.toId) planJourney(network);
}

// ------------------------------------------------------------------ init --
function initControls() {
  renderClassSliders();

  const freeBus = document.getElementById("toggle-free-bus");
  freeBus.checked = state.options.freeBuses;
  freeBus.addEventListener("change", () => {
    state.options.freeBuses = freeBus.checked;
    recomputeAll();
  });

  const tap = document.getElementById("toggle-tap");
  tap.checked = state.options.tapTicketing;
  tap.addEventListener("change", () => {
    state.options.tapTicketing = tap.checked;
    recomputeAll();
  });

  const fare = document.getElementById("slider-fare");
  const fareOut = document.getElementById("slider-fare-out");
  fare.addEventListener("input", () => {
    state.options.fareYieldPence = Number(fare.value);
    fareOut.textContent = `${fare.value}p/km`;
    recomputeAll();
  });

  const load = document.getElementById("slider-load");
  const loadOut = document.getElementById("slider-load-out");
  load.addEventListener("input", () => {
    state.options.loadFactor = Number(load.value) / 100;
    loadOut.textContent = `${load.value}%`;
    recomputeAll();
  });

  populateTownList();
  document.getElementById("plan-btn").addEventListener("click", () => {
    const f = findTownIdByName(document.getElementById("from-input").value);
    const t = findTownIdByName(document.getElementById("to-input").value);
    if (!f || !t) {
      document.getElementById("planner-result").innerHTML = `<p class="panel-sub">Pick two valid settlements from the list.</p>`;
      return;
    }
    state.fromId = f;
    state.toId = t;
    updateSelectedDots();
    planJourney(network);
  });
}

function initTheme() {
  const stored = localStorage.getItem("cb-theme");
  if (stored) document.documentElement.setAttribute("data-theme", stored);
  document.getElementById("theme-toggle").addEventListener("click", () => {
    const cur = document.documentElement.getAttribute("data-theme") || (isDark() ? "dark" : "light");
    const next = cur === "dark" ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    localStorage.setItem("cb-theme", next);
    renderLegend();
    recomputeAll();
  });
}

buildMapSkeleton();
renderLegend();
initControls();
initTheme();
recomputeAll();
