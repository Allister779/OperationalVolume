// Renderer entry point: wires the map, side view, form, results, import and export together.

import L from 'leaflet';
import * as turf from '@turf/turf';
import { parseMissionFile } from './lib/parsers.js';
import { computeVolumes, defaultInputs, cumulative, WEIGHT_CLASSES } from './lib/calc.js';
import { toMissionPlannerFence, toQgcPlan, toKml, toKmz, toGeoJson, toFenceParams, simplifyForFence } from './lib/exporters.js';
import { fmtDist, fmtHeight, fmtArea, fmtNum, fmtShort, asPrefs, defaultPrefs, UNITS, DISTANCE_UNITS, QUANTITY_LABELS, UNIT_PRESETS } from './lib/units.js';
import { renderForm, applyPreset } from './ui/form.js';
import { renderProfile, positionAt } from './ui/profile.js';
import { cdemProfile, openGeoTiffDem, demProfile } from './lib/terrain.js';
import { renderWaypointTable } from './ui/waypoints.js';
import sampleCarp from '../samples/Carp-ON-inspection.waypoints';
import sampleSask from '../samples/Saskatoon-SK-survey.plan';
import sampleColdLake from '../samples/ColdLake-AB-pipeline.kml';

const SAMPLES = {
  'Carp-ON-inspection.waypoints': sampleCarp,
  'Saskatoon-SK-survey.plan': sampleSask,
  'ColdLake-AB-pipeline.kml': sampleColdLake,
};

const api = window.ovc || {};
const $ = (id) => document.getElementById(id);
const STORE = 'ovc.settings.v1';

const state = {
  mission: null,
  inputs: defaultInputs(),
  terrain: null,
  result: null,
  units: defaultPrefs('metric'),
  theme: 'system',
  profileView: 'along',
  openSections: {},
  autoTerrain: true,
  dem: null,
};

// ------------------------------------------------------------------ persistence

function loadSettings() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE) || '{}');
    if (s.units) state.units = asPrefs(s.units);
    if (s.theme) state.theme = s.theme;
    if (s.inputs) state.inputs = deepMerge(defaultInputs(), s.inputs);
    if (s.basemap) state.basemap = s.basemap;
    if (typeof s.autoTerrain === 'boolean') state.autoTerrain = s.autoTerrain;
  } catch {
    /* ignore corrupt settings */
  }
}
function saveSettings() {
  localStorage.setItem(STORE, JSON.stringify({ units: state.units, theme: state.theme, inputs: state.inputs, basemap: state.basemap, autoTerrain: state.autoTerrain }));
}
function deepMerge(base, over) {
  for (const [k, v] of Object.entries(over || {})) {
    if (v && typeof v === 'object' && !Array.isArray(v) && base[k] && typeof base[k] === 'object') deepMerge(base[k], v);
    else base[k] = v;
  }
  return base;
}

// ------------------------------------------------------------------ toast

let toastTimer;
function toast(msg, isError = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'toast' + (isError ? ' error' : '');
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), isError ? 7000 : 3500);
}

// ------------------------------------------------------------------ map

const BASEMAPS = {
  nrcan: {
    name: 'Canada Base Map (NRCan)',
    layer: () =>
      L.layerGroup([
        L.tileLayer('https://geoappext.nrcan.gc.ca/arcgis/rest/services/BaseMaps/CBMT_CBCT_GEOM_3857/MapServer/tile/{z}/{y}/{x}', {
          maxNativeZoom: 17,
          maxZoom: 20,
          attribution: 'Base map © <a href="https://natural-resources.canada.ca/">Natural Resources Canada</a>',
        }),
        L.tileLayer('https://geoappext.nrcan.gc.ca/arcgis/rest/services/BaseMaps/CBMT_TXT_3857/MapServer/tile/{z}/{y}/{x}', { maxNativeZoom: 17, maxZoom: 20 }),
      ]),
  },
  osm: {
    name: 'OpenStreetMap',
    layer: () =>
      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        maxNativeZoom: 19,
        maxZoom: 20,
        attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }),
  },
  imagery: {
    name: 'Satellite imagery (Esri)',
    layer: () =>
      L.tileLayer('https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}', {
        maxNativeZoom: 19,
        maxZoom: 20,
        attribution: 'Imagery © Esri, Maxar, Earthstar Geographics',
      }),
  },
};

let map;
const layers = {};
let hoverMarker;

function initMap() {
  map = L.map('map', { zoomControl: true, preferCanvas: false, attributionControl: true }).setView([56.1, -96.0], 4); // Canada
  map.attributionControl.setPrefix('<a href="https://leafletjs.com">Leaflet</a>');
  const base = {};
  for (const [k, b] of Object.entries(BASEMAPS)) base[b.name] = b.layer();
  const chosen = BASEMAPS[state.basemap] ? state.basemap : 'nrcan';
  base[BASEMAPS[chosen].name].addTo(map);
  map.on('baselayerchange', (e) => {
    state.basemap = Object.keys(BASEMAPS).find((k) => BASEMAPS[k].name === e.name);
    saveSettings();
  });

  layers.adj = L.geoJSON(null, { style: () => ({ color: cssVar('--c-adj'), weight: 1.5, dashArray: '6 6', fill: false }) });
  layers.ov = L.geoJSON(null, { style: () => ({ color: cssVar('--c-ov'), weight: 1.5, fillColor: cssVar('--c-ov'), fillOpacity: 0.12 }) });
  layers.cv = L.geoJSON(null, { style: () => ({ color: cssVar('--c-cv'), weight: 1.8, fillColor: cssVar('--c-cv'), fillOpacity: 0.22 }) });
  layers.fg = L.geoJSON(null, { style: () => ({ color: cssVar('--c-fg'), weight: 1.5, fillColor: cssVar('--c-fg'), fillOpacity: 0.35 }) });
  layers.route = L.layerGroup();
  for (const k of ['adj', 'ov', 'cv', 'fg', 'route']) layers[k].addTo(map);

  L.control
    .layers(
      base,
      {
        '<span class="swatch" style="display:inline-block;background:var(--c-route)"></span> Route': layers.route,
        '<span class="swatch" style="display:inline-block;background:var(--c-fg)"></span> Flight Geography': layers.fg,
        '<span class="swatch" style="display:inline-block;background:var(--c-cv)"></span> Contingency Volume': layers.cv,
        '<span class="swatch" style="display:inline-block;background:var(--c-ov)"></span> Ground risk buffer': layers.ov,
        '<span class="swatch" style="display:inline-block;background:var(--c-adj)"></span> Adjacent area': layers.adj,
      },
      { position: 'topright', collapsed: true }
    )
    .addTo(map);
  L.control.scale({ metric: true, imperial: true, position: 'bottomleft' }).addTo(map);

  const legend = L.control({ position: 'bottomright' });
  legend.onAdd = () => {
    const d = L.DomUtil.create('div', 'legend');
    d.innerHTML = [
      ['--c-route', 'Planned route'],
      ['--c-fg', 'Flight Geography'],
      ['--c-cv', 'Contingency Volume'],
      ['--c-ov', 'Ground risk buffer (Operational Volume)'],
    ]
      .map(([c, l]) => `<div><span class="swatch" style="background:var(${c})"></span>${l}</div>`)
      .join('');
    return d;
  };
  legend.addTo(map);

  const coord = L.control({ position: 'bottomleft' });
  coord.onAdd = () => {
    const d = L.DomUtil.create('div', 'coord-box');
    d.textContent = '—';
    map.on('mousemove', (e) => (d.textContent = `${e.latlng.lat.toFixed(5)}, ${e.latlng.lng.toFixed(5)}`));
    return d;
  };
  coord.addTo(map);
}

function cssVar(n) {
  return getComputedStyle(document.documentElement).getPropertyValue(n).trim();
}

function restyleMap() {
  for (const k of ['adj', 'ov', 'cv', 'fg']) layers[k].setStyle(layers[k].options.style);
  if (state.result) drawRoute();
}

function drawVolumes(fit = false) {
  const r = state.result;
  for (const k of ['adj', 'ov', 'cv', 'fg']) layers[k].clearLayers();
  if (!r) return;
  if (r.adj) layers.adj.addData(r.adj.poly);
  layers.ov.addData(r.ov.poly);
  layers.cv.addData(r.cv.poly);
  layers.fg.addData(r.fg.poly);
  drawRoute();
  if (fit) map.fitBounds(layers.ov.getBounds(), { padding: [30, 30] });
}

function drawRoute() {
  const r = state.result;
  const m = state.mission;
  layers.route.clearLayers();
  if (!r) return;
  const col = cssVar('--c-route');
  for (const p of r.paths) {
    const ll = p.map((w) => [w.lat, w.lon]);
    L.polyline(ll, { color: '#ffffff', weight: 5, opacity: 0.8 }).addTo(layers.route);
    L.polyline(ll, { color: col, weight: 2.5 }).addTo(layers.route);
    p.forEach((w, i) => {
      if (w.cmd === 0 || w.ref === 'rtl') return;
      const many = p.length > 60;
      const c = L.circleMarker([w.lat, w.lon], { radius: many ? 2.5 : 4.5, color: '#fff', weight: 1.5, fillColor: col, fillOpacity: 1 }).addTo(layers.route);
      c.bindTooltip(`${i}. ${w.label} – ${fmtShort(w.rel, 'height', state.units)} above takeoff${r.terrainProfile ? `, ${fmtShort(w.agl, 'height', state.units)} AGL` : ''}`, {
        className: 'wp-label',
        direction: 'top',
      });
    });
  }
  for (const c of r.turns?.discs || []) {
    if (c.kind === 'turn') continue;
    L.circle([c.lat, c.lon], { radius: c.r, color: col, weight: 1.5, dashArray: '5 5', fill: false })
      .bindTooltip(`${c.label}: radius ${fmtShort(c.r, 'length', state.units)}`, { className: 'wp-label' })
      .addTo(layers.route);
  }
  for (const { ring } of m.areas) {
    L.polygon(ring.map(([lon, lat]) => [lat, lon]), { color: col, weight: 1.5, dashArray: '4 4', fill: false }).addTo(layers.route);
  }
  if (m.home) {
    L.marker([m.home.lat, m.home.lon], { icon: L.divIcon({ className: '', html: '<div class="home-icon">H</div>', iconSize: [22, 22], iconAnchor: [11, 11] }) })
      .bindTooltip('Home / takeoff', { className: 'wp-label', direction: 'top' })
      .addTo(layers.route);
  }
  for (const rp of m.rally || []) {
    L.circleMarker([rp.lat, rp.lon], { radius: 5, color: col, fillColor: '#fff', fillOpacity: 1, weight: 2 }).bindTooltip('Rally point', { className: 'wp-label' }).addTo(layers.route);
  }
}

function showHoverAt(pos) {
  if (!hoverMarker) hoverMarker = L.circleMarker(pos, { radius: 7, color: '#fff', weight: 2, fillColor: cssVar('--c-route'), fillOpacity: 1 }).addTo(map);
  else hoverMarker.setLatLng(pos);
}

function showHover(d) {
  const r = state.result;
  if (d == null || !r) {
    if (hoverMarker) hoverMarker.remove();
    hoverMarker = null;
    return;
  }
  const p = r.paths[0];
  const cum = cumulative(p);
  const pos = positionAt(p, cum, d);
  if (!hoverMarker) hoverMarker = L.circleMarker(pos, { radius: 7, color: '#fff', weight: 2, fillColor: cssVar('--c-route'), fillOpacity: 1 }).addTo(map);
  else hoverMarker.setLatLng(pos);
}

// ------------------------------------------------------------------ compute & render

let computeTimer;
function scheduleCompute(fit = false) {
  clearTimeout(computeTimer);
  computeTimer = setTimeout(() => compute(fit), 120);
}

function compute(fit = false) {
  saveSettings();
  if (!state.mission) {
    renderResults();
    return;
  }
  try {
    state.result = computeVolumes(state.mission, state.inputs, state.terrain);
  } catch (e) {
    console.error(e);
    toast(`Calculation failed: ${e.message}`, true);
    return;
  }
  drawVolumes(fit);
  renderSideView();
  renderResults();
}

function renderSideView() {
  const note = $('profile-note');
  const r = state.result;
  if (!r) {
    $('profile').innerHTML = '';
    note.textContent = '';
    return;
  }
  if (state.profileView === 'table') {
    renderWaypointTable($('profile'), r, state.mission, state.units, {
      onLoadTerrain: () => loadTerrainCdem(),
      onOpenDem: loadTerrainFile,
      onHover: (wp) => (wp ? showHoverAt([wp.lat, wp.lon]) : showHover(null)),
    });
    note.textContent = r.terrainProfile
      ? `Each waypoint compared with the ground under it. Terrain: ${r.terrainSource}.`
      : 'Load terrain to compare each waypoint with the ground under it.';
    return;
  }
  renderProfile($('profile'), r, { view: state.profileView, system: state.units, onHover: showHover });
  if (state.profileView === 'along') {
    note.textContent = r.terrainProfile
      ? `Heights above takeoff. Terrain: ${r.terrainSource}.`
      : 'Heights above takeoff. Ground assumed level with the takeoff point; use Terrain to load elevations.';
  } else {
    note.textContent = 'Schematic section across the route at its highest planned point (AC 903-001 Figure 2).';
  }
}

function renderInputs() {
  renderForm($('inputs'), state.inputs, state.units, onInputChange, state.openSections);
}

function onInputChange(path) {
  if (path === 'aircraft.preset') {
    applyPreset(state.inputs, state.inputs.aircraft.preset);
    renderInputs();
  } else if (path.startsWith('aircraft.') && path !== 'aircraft.type') {
    if (state.inputs.aircraft.preset !== 'custom') {
      state.inputs.aircraft.preset = 'custom';
      const sel = document.querySelector('#inputs select');
      if (sel) sel.value = 'custom';
    }
  }
  if (['aircraft.type', 'flight.rthMode', 'cv.failure.mode'].includes(path)) renderInputs();
  scheduleCompute();
}

function renderResults() {
  const root = $('results');
  const r = state.result;
  const u = state.units;
  if (!r) {
    root.innerHTML = '<div class="results-empty">Results appear here after you import a mission.<br/><br/>All distances follow Transport Canada AC 903-001 section 5.0.</div>';
    return;
  }
  const m = state.mission;
  const srcName = { 'mission-planner': 'Mission Planner', qgc: 'QGroundControl', kml: 'KML/KMZ' }[m.source];
  const wpCount = r.paths.reduce((n, p) => n + p.length, 0);
  const maxScen = Math.max(...r.cv.scenarios.map((s) => s.distance), 1);
  const grc = r.grc;
  const warnings = [...(m.warnings || []), ...r.warnings];

  root.innerHTML = `
    ${warnings.map((w) => `<div class="warn">${esc(w)}</div>`).join('')}
    <div class="card">
      <h4>Mission</h4>
      <div style="font-weight:600">${esc(m.name)}</div>
      <div class="kv">
        <span class="k">Source</span><span class="v">${srcName}</span>
        <span class="k">Waypoints</span><span class="v">${wpCount}${m.areas.length ? ` + ${m.areas.length} area(s)` : ''}</span>
        <span class="k">Route length</span><span class="v">${fmtDist(r.routeLength, u)}</span>
        <span class="k">Planned max height AGL</span><span class="v">${fmtHeight(r.plannedMax, u)}</span>
        ${Number.isFinite(r.homeAmsl) ? `<span class="k">Takeoff elevation</span><span class="v">${fmtShort(r.homeAmsl, 'height', u)} ASL</span>` : ''}
      </div>
      ${r.plannedMax !== r.autoMax ? `<div class="small" style="margin-top:6px">From mission: ${fmtHeight(r.autoMax, u)} (overridden)</div>` : ''}
    </div>

    <div class="card">
      <h4><span class="swatch" style="background:var(--c-fg)"></span>Flight Geography</h4>
      <div class="big">± ${fmtDist(r.fg.halfWidth, u)}</div>
      <div class="kv">
        <span class="k">Ceiling (AGL)</span><span class="v">${fmtHeight(r.fg.ceiling, u)}</span>
        <span class="k">Vertical error</span><span class="v">± ${fmtShort(r.tse.v, 'height', u, 1)}</span>
        <span class="k">Area</span><span class="v">${fmtArea(r.fg.area)}</span>
        ${r.turns.radius > 0 ? `<span class="k">Turn radius</span><span class="v">${fmtShort(r.turns.radius, 'length', u)}</span>` : ''}
      </div>
      ${
        r.turns.discs.length
          ? `<details class="more"><summary>Turns and loiters (${r.turns.discs.length})</summary><div class="kv">${r.turns.discs
              .map((c) => `<span class="k">${esc(c.label)}</span><span class="v">${c.kind === 'turn' ? '+' : 'r '}${fmtShort(c.r, 'length', u)}</span>`)
              .join('')}</div><p class="small">Turn radius from ${esc(r.turns.source)}. Turns allow for the aircraft passing the waypoint before turning, plus wind drift. The RTL loiter is part of the Contingency Volume.</p></details>`
          : ''
      }
      <details class="more"><summary>Total system error breakdown</summary>
        <div class="kv">
          ${r.tse.hParts.map((p) => `<span class="k">${p.name}</span><span class="v">${fmtShort(p.value, 'length', u, 1)}</span>`).join('')}
          ${r.tse.margin ? `<span class="k">Additional margin</span><span class="v">${fmtShort(r.tse.margin, 'length', u, 1)}</span>` : ''}
          <span class="k"><b>Horizontal (${state.inputs.fg.combine === 'rss' ? 'RSS' : 'sum'})</b></span><span class="v"><b>${fmtShort(r.tse.h, 'length', u, 1)}</b></span>
          ${r.tse.vParts.map((p) => `<span class="k">${p.name}</span><span class="v">${fmtShort(p.value, 'height', u, 1)}</span>`).join('')}
          <span class="k"><b>Vertical</b></span><span class="v"><b>${fmtShort(r.tse.v, 'height', u, 1)}</b></span>
        </div>
      </details>
    </div>

    <div class="card">
      <h4><span class="swatch" style="background:var(--c-cv)"></span>Contingency Volume</h4>
      <div class="big">+ ${fmtDist(r.cv.buffer, u)}</div>
      <div class="small">beyond the Flight Geography${r.cv.driving ? `, set by <b>${esc(r.cv.driving.name)}</b>` : ''}</div>
      <div class="kv">
        <span class="k">Ceiling (AGL)</span><span class="v">${fmtHeight(r.cv.ceiling, u)}</span>
        <span class="k">Ceiling above takeoff</span><span class="v">${fmtShort(r.cv.ceilingRel, 'height', u)}</span>
        <span class="k">Total half-width</span><span class="v">${fmtDist(r.cv.totalHalfWidth, u)}</span>
        <span class="k">Area</span><span class="v">${fmtArea(r.cv.area)}</span>
      </div>
      <div class="small" style="margin-top:6px">Ceiling: ${esc(r.cv.ceilingSource)}.${r.cv.rthHull ? ' Includes the area between the route and home for a direct RTL.' : ''}</div>
      <div class="scen">
        ${r.cv.scenarios
          .map(
            (s) => `<div class="scen-row ${s === r.cv.driving ? 'drive' : ''}" title="${esc(s.detail)}">
              <div class="scen-top"><span>${s === r.cv.driving ? '<b>' : ''}${esc(s.name)}${s === r.cv.driving ? '</b>' : ''}</span><span>${fmtShort(s.distance, 'length', u)}</span></div>
              <div class="bar"><i style="width:${(100 * s.distance) / maxScen}%"></i></div>
            </div>`
          )
          .join('')}
      </div>
      <details class="more"><summary>How each value was calculated</summary>
        ${r.cv.scenarios.map((s) => `<p class="small"><b>${esc(s.name)}</b> (${esc(s.ref)}): ${esc(s.detail)}.</p>`).join('')}
      </details>
    </div>

    <div class="card">
      <h4><span class="swatch" style="background:var(--c-ov)"></span>Ground risk buffer</h4>
      <div class="big">${fmtDist(r.grb.distance, u)}</div>
      <div class="small">${fmtNum(r.grb.ratio, 1)}:1 on ${fmtHeight(r.grb.height, u)}. ${esc(r.grb.rule)}.${r.grb.perSegment ? ' Applied per segment height.' : ''}</div>
    </div>

    <div class="card">
      <h4>Operational Volume</h4>
      <div class="big">${fmtArea(r.ov.area)}</div>
      <div class="kv">
        <span class="k">Half-width from route</span><span class="v">${fmtDist(r.ov.totalHalfWidth, u)}</span>
        <span class="k">FG + CV + ground risk buffer</span><span class="v">${fmtShort(r.fg.halfWidth, 'length', u)} + ${fmtShort(r.cv.buffer, 'length', u)} + ${fmtShort(r.grb.distance, 'length', u)}</span>
      </div>
      ${
        r.adj
          ? `<div class="kv" style="margin-top:8px"><span class="k">Adjacent area (TERP ${state.inputs.adj.terp} s at ${fmtShort(r.adj.groundspeed, 'speed', u)})</span><span class="v">+ ${fmtDist(r.adj.distance, u)}</span></div>`
          : ''
      }
    </div>

    <div class="card">
      <h4>Intrinsic ground risk (Table 1)</h4>
      <div class="kv">
        <span class="k">Weight class</span><span class="v">${WEIGHT_CLASSES[grc.column]}</span>
      </div>
      <label class="field" style="margin-top:8px"><span>Max population density in the Operational Volume</span>
        <div class="inp"><input type="number" id="grc-density" min="0" step="1" value="${state.inputs.grc.density}"/><span class="unit">ppl/km²</span></div></label>
      <label class="check" style="margin-top:6px"><input type="checkbox" id="grc-controlled" ${state.inputs.grc.controlled ? 'checked' : ''}/> Controlled ground area</label>
      <label class="check" style="margin-top:4px"><input type="checkbox" id="grc-vlos" ${state.inputs.grc.vlos ? 'checked' : ''}/> VLOS with ground surveillance (−1, 6.0(4)(a))</label>
      <div class="kv" style="margin-top:8px">
        <span class="k">Density band</span><span class="v">${grc.row}</span>
        <span class="k">Intrinsic GRC</span><span class="v">${grc.intrinsic ?? 'Not covered'}</span>
        <span class="k"><b>GRC</b></span><span class="v"><b>${grc.final ?? 'Outside Table 1'}</b></span>
      </div>
      <p class="hint" style="margin-top:6px">Use Statistics Canada census population density for the area under the Operational Volume.</p>
    </div>
  `;
  const d = root.querySelector('#grc-density');
  d.addEventListener('change', () => {
    state.inputs.grc.density = Math.max(0, parseFloat(d.value) || 0);
    compute();
  });
  root.querySelector('#grc-controlled').addEventListener('change', (e) => {
    state.inputs.grc.controlled = e.target.checked;
    compute();
  });
  root.querySelector('#grc-vlos').addEventListener('change', (e) => {
    state.inputs.grc.vlos = e.target.checked;
    compute();
  });
}

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

// ------------------------------------------------------------------ import

async function importFile(name, data) {
  try {
    const mission = await parseMissionFile(name, data);
    state.mission = mission;
    state.terrain = null;
    if (mission.home?.amsl == null && state.inputs.flight.takeoffElev != null) {
      // keep user value
    }
    $('empty').hidden = true;
    for (const b of ['btn-terrain', 'btn-export', 'btn-report']) $(b).disabled = false;
    compute(true);
    toast(`Imported ${mission.name}`);
    autoTerrain();
  } catch (e) {
    console.error(e);
    toast(e.message || String(e), true);
  }
}

async function pickMission() {
  if (api.openFile) {
    const f = await api.openFile({
      filters: [
        { name: 'Missions and routes', extensions: ['waypoints', 'txt', 'mission', 'plan', 'kml', 'kmz'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    if (f) importFile(f.name, f.data);
  } else {
    $('file-input').click();
  }
}

// ------------------------------------------------------------------ terrain (NRCan CDEM)

async function withTerrainBusy(fn) {
  const btn = $('btn-terrain');
  btn.classList.add('busy');
  btn.disabled = true;
  try {
    await fn();
  } catch (e) {
    console.error(e);
    toast(`Could not load terrain: ${e.message}`, true);
  } finally {
    btn.classList.remove('busy');
    btn.disabled = !state.mission;
  }
}

function primaryPath() {
  const p = state.mission?.paths?.[0];
  if (!p || p.length < 2) throw new Error('Terrain needs a route with at least two points.');
  return p;
}

/** Ground elevations along the route from the NRCan CDEM web service. */
async function loadTerrainCdem({ quiet = false } = {}) {
  if (!state.mission || !api.terrainProfile) return;
  await withTerrainBusy(async () => {
    const t = await cdemProfile(primaryPath(), api.terrainProfile, api.terrainPoint);
    state.terrain = t;
    state.terrainKind = 'cdem';
    compute();
    if (!quiet) toast(`Terrain loaded: ${t.samples.length} elevation points from NRCan CDEM.`);
  });
}

/** Ground elevations from a DEM file the user picks (GeoTIFF). The DEM stays open for later missions. */
async function loadTerrainFile() {
  const f = api.openFile
    ? await api.openFile({ filters: [{ name: 'DEM (GeoTIFF)', extensions: ['tif', 'tiff'] }, { name: 'All files', extensions: ['*'] }] })
    : null;
  if (!f) return;
  await withTerrainBusy(async () => {
    state.dem = await openGeoTiffDem(f.data, f.name);
    if (state.mission) await applyDem();
  });
}

async function applyDem() {
  const t = await demProfile(primaryPath(), state.dem);
  state.terrain = t;
  state.terrainKind = 'file';
  compute();
  toast(`Terrain from ${state.dem.name}: ${t.samples.length} points${t.coverage < 0.98 ? ` (${Math.round(t.coverage * 100)}% of the route is inside the DEM)` : ''}.`, t.coverage < 0.98);
}

function clearTerrain() {
  state.terrain = null;
  state.dem = null;
  state.terrainKind = null;
  compute();
  toast('Terrain cleared; ground is assumed level with the takeoff point.');
}

/** After a new mission is imported, fetch terrain the way the user prefers. */
async function autoTerrain() {
  if (!state.mission?.paths?.[0] || state.mission.paths[0].length < 2) return;
  if (state.dem) return withTerrainBusy(applyDem);
  if (state.autoTerrain) return loadTerrainCdem({ quiet: true });
}

// ------------------------------------------------------------------ export

function exportDialog() {
  if (!state.result) return;
  const dlg = $('dlg-export');
  const fmtSel = $('exp-format');
  const update = () => {
    const f = fmtSel.value;
    $('exp-fence-opts').hidden = !['mp', 'qgc'].includes(f);
    $('exp-kml-opts').hidden = !['kml', 'kmz'].includes(f);
    $('exp-incl-wrap').hidden = f !== 'qgc' || state.mission.source === 'kml';
    const hints = {
      mp: 'Mission Planner: Plan › GeoFence › Load from file, then Upload. Needs a MAVLink 2 link. ArduPilot polygons hold up to 70 vertices.',
      qgc: 'QGroundControl: open the plan, check the GeoFence tab, then Upload. An existing QGC mission is kept unchanged.',
      kml: 'Opens in Google Earth and most GIS software. Volumes are extruded to their ceilings above ground.',
      kmz: 'Compressed KML for Google Earth and most GIS software.',
      geojson: 'All volumes and the route for GIS software (QGIS, ArcGIS).',
      param: `Suggested fence parameters: polygon + maximum altitude ${fmtShort(state.result.cv.ceilingRel, 'height', state.units)} above home, breach action RTL.`,
    };
    $('exp-hint').textContent = hints[f];
  };
  fmtSel.onchange = update;
  update();
  dlg.onclose = () => {
    if (dlg.returnValue === 'ok') doExport(fmtSel.value);
  };
  dlg.showModal();
}

function b64(u8) {
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
}

async function save(defaultName, filters, data, encoding) {
  if (api.saveFile) {
    const p = await api.saveFile({ defaultName, filters, data, encoding });
    if (p) toast(`Saved ${p}`);
    return p;
  }
  // Browser fallback
  const blob = new Blob([encoding === 'base64' ? Uint8Array.from(atob(data), (c) => c.charCodeAt(0)) : data]);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = defaultName;
  a.click();
}

async function doExport(fmt) {
  const r = state.result;
  const m = state.mission;
  const base = `${m.name}`.replace(/[^\w\-. ]+/g, '_');
  try {
    if (fmt === 'mp' || fmt === 'qgc') {
      const layer = $('exp-layer').value;
      const maxV = Math.max(8, parseInt($('exp-maxv').value, 10) || 70);
      const s = simplifyForFence(r[layer].poly, maxV);
      const rp = $('exp-return').checked ? m.home : null;
      const retAlt = Math.max(state.inputs.flight.rtlAlt, 10);
      const parts = s.feature.geometry.type === 'MultiPolygon' ? s.feature.geometry.coordinates.length : 1;
      if (parts > 1) toast(`The ${layer.toUpperCase()} has ${parts} separate parts; each becomes an inclusion polygon. Check how your firmware treats multiple inclusion fences.`, true);
      if (fmt === 'mp') {
        await save(`${base}_${layer}_fence.waypoints`, [{ name: 'Mission Planner fence', extensions: ['waypoints', 'txt'] }], toMissionPlannerFence(s.feature, { returnPoint: rp, returnAlt: retAlt }));
      } else {
        const txt = toQgcPlan(s.feature, m, {
          includeMission: $('exp-incl').checked,
          returnPoint: rp,
          returnAlt: retAlt,
          aircraftType: state.inputs.aircraft.type,
          cruiseSpeed: state.inputs.aircraft.maxSpeed,
        });
        await save(`${base}_${layer}_fence.plan`, [{ name: 'QGroundControl plan', extensions: ['plan'] }], txt);
      }
      if (s.toleranceM > 0) setTimeout(() => toast(`Fence simplified to ${s.vertices} vertices; boundary moved out by up to ${fmtShort(s.toleranceM, 'length', state.units, 1)} so it still contains the volume.`), 3600);
    } else if (fmt === 'kml' || fmt === 'kmz') {
      const lyr = [...document.querySelectorAll('#exp-kml-opts [data-layer]')].filter((c) => c.checked).map((c) => c.dataset.layer);
      const kml = toKml(r, m, { layers: lyr, threeD: $('exp-3d').checked, title: `${m.name} – Operational Volume`, description: reportText() });
      if (fmt === 'kml') await save(`${base}_operational_volume.kml`, [{ name: 'KML', extensions: ['kml'] }], kml);
      else await save(`${base}_operational_volume.kmz`, [{ name: 'KMZ', extensions: ['kmz'] }], b64(await toKmz(kml)), 'base64');
    } else if (fmt === 'geojson') {
      await save(`${base}_operational_volume.geojson`, [{ name: 'GeoJSON', extensions: ['geojson', 'json'] }], toGeoJson(r));
    } else if (fmt === 'param') {
      await save(`${base}_fence.param`, [{ name: 'ArduPilot parameters', extensions: ['param', 'parm'] }], toFenceParams({ ceiling: r.cv.ceilingRel }));
    }
  } catch (e) {
    console.error(e);
    toast(`Export failed: ${e.message}`, true);
  }
}

function reportText() {
  const r = state.result;
  const u = state.units;
  return [
    `Flight Geography: ±${fmtDist(r.fg.halfWidth, u)}, ceiling ${fmtHeight(r.fg.ceiling, u)} AGL`,
    `Contingency Volume: +${fmtDist(r.cv.buffer, u)} (${r.cv.driving?.name ?? 'none'}), ceiling ${fmtHeight(r.cv.ceiling, u)} AGL`,
    `Ground risk buffer: ${fmtDist(r.grb.distance, u)} (${r.grb.ratio}:1)`,
    `Operational Volume area: ${fmtArea(r.ov.area)}`,
    'Method: Transport Canada AC 903-001 Issue 02, section 5.0',
  ].join('\n');
}

// ------------------------------------------------------------------ PDF report

async function exportReport() {
  const r = state.result;
  if (!r || !api.reportPdf) return;
  const m = state.mission;
  const u = state.units;
  const mapEl = $('map');
  // Capture the map as shown (hide transient UI first)
  showHover(null);
  const rect = mapEl.getBoundingClientRect();
  let mapImg = '';
  try {
    mapImg = await api.captureRect({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
  } catch {
    /* map image optional */
  }
  const prof = $('profile').querySelector('svg');
  let profSvg = '';
  if (prof) {
    const clone = prof.cloneNode(true);
    // Inline computed colours so the SVG renders the same outside the app
    clone.querySelectorAll('text').forEach((t) => t.setAttribute('fill', t.getAttribute('fill') || '#555'));
    clone.querySelectorAll('.pf-grid line').forEach((l) => l.setAttribute('stroke', '#e5e7eb'));
    clone.querySelectorAll('.pf-axis line, .pf-axis rect').forEach((l) => l.setAttribute('stroke', '#9ca3af'));
    clone.querySelectorAll('.pf-tip').forEach((t) => t.remove());
    profSvg = new XMLSerializer().serializeToString(clone);
  }
  const i = state.inputs;
  const row = (k, v) => `<tr><td>${esc(k)}</td><td>${v}</td></tr>`;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Operational Volume – ${esc(m.name)}</title>
  <style>
    body{font-family:'Segoe UI',system-ui,Ubuntu,Arial,sans-serif;font-size:10.5pt;color:#111;margin:0}
    h1{font-size:17pt;margin:0 0 2px} h2{font-size:12pt;margin:16px 0 6px;border-bottom:1px solid #ddd;padding-bottom:3px}
    .sub{color:#555;margin-bottom:10px} table{border-collapse:collapse;width:100%} td{padding:3px 6px;border-bottom:1px solid #eee;vertical-align:top}
    td:first-child{color:#444;width:45%} .grid{display:grid;grid-template-columns:1fr 1fr;gap:16px}
    img{width:100%;border:1px solid #ddd;border-radius:6px} .svg{border:1px solid #ddd;border-radius:6px;height:230px} .svg svg{width:100%;height:100%}
    .note{color:#666;font-size:9pt;margin-top:14px} table.wp td,table.wp th{text-align:right;font-size:9pt;padding:2px 6px;width:auto;color:#111} table.wp th{border-bottom:1px solid #ccc} table.wp td:nth-child(2),table.wp th:nth-child(2){text-align:left} .big{font-weight:600}
  </style></head><body>
  <h1>Operational Volume – ${esc(m.name)}</h1>
  <div class="sub">Prepared ${new Date().toLocaleString('en-CA')} · Method: Transport Canada AC 903-001 Issue 02, section 5.0</div>
  ${mapImg ? `<img src="${mapImg}"/>` : ''}
  <h2>Side view</h2><div class="svg">${profSvg}</div>
  <div class="grid">
   <div><h2>Results</h2><table>
    ${row('Planned maximum height AGL', fmtHeight(r.plannedMax, u))}
    ${row('Flight Geography', `<span class="big">± ${fmtDist(r.fg.halfWidth, u)}</span>, ceiling ${fmtHeight(r.fg.ceiling, u)}`)}
    ${row('Contingency Volume', `<span class="big">+ ${fmtDist(r.cv.buffer, u)}</span>, ceiling ${fmtHeight(r.cv.ceiling, u)} (${fmtShort(r.cv.ceilingRel, 'height', u)} above takeoff)`)}
    ${row('Driving contingency', esc(r.cv.driving?.name ?? 'none'))}
    ${row('Ground risk buffer', `<span class="big">${fmtDist(r.grb.distance, u)}</span> – ${esc(r.grb.rule)}`)}
    ${row('Operational Volume half-width', fmtDist(r.ov.totalHalfWidth, u))}
    ${row('Operational Volume area', fmtArea(r.ov.area))}
    ${r.adj ? row('Adjacent area', `+ ${fmtDist(r.adj.distance, u)} (TERP ${i.adj.terp} s)`) : ''}
    ${row('Intrinsic GRC (Table 1)', `${r.grc.final ?? 'outside Table 1'} – ${esc(r.grc.weightClass)}, ${esc(r.grc.row)}${i.grc.vlos ? ', VLOS −1' : ''}`)}
   </table>
   <h2>Contingency procedures</h2><table>
    ${r.cv.scenarios.map((s) => row(s.name, `${fmtShort(s.distance, 'length', u)}<br><span style="color:#666;font-size:9pt">${esc(s.detail)}</span>`)).join('')}
   </table></div>
   <div><h2>Inputs</h2><table>
    ${row('Mission file', `${esc(m.name)} (${esc(m.source)})`)}
    ${row('Aircraft', `${esc(i.aircraft.name || i.aircraft.type)}, ${i.aircraft.weight} kg`)}
    ${row('Maximum airspeed', fmtShort(i.aircraft.maxSpeed, 'speed', u))}
    ${row('Worst-case wind', fmtShort(i.flight.wind, 'speed', u))}
    ${r.turns.radius > 0 ? row('Turn radius', `${fmtShort(r.turns.radius, 'length', u)} (${esc(r.turns.source)}); loiter radius ${fmtShort(i.flight.loiterRadius, 'length', u)}`) : ''}
    ${row('Return-to-home', `${esc(i.flight.rthMode)}, RTL altitude ${fmtShort(i.flight.rtlAlt, 'height', u)}`)}
    ${row('Horizontal total system error', `${fmtShort(r.tse.h, 'length', u, 1)} (${i.fg.combine === 'rss' ? 'RSS' : 'linear sum'})`)}
    ${row('Vertical total system error', fmtShort(r.tse.v, 'height', u, 1))}
    ${row('Ground risk buffer ratio', `${r.grb.ratio}:1${i.grb.perSegment ? ', per segment' : ''}`)}
    ${row('Terrain', r.terrainProfile ? esc(r.terrainSource) : 'Not used (level ground assumed)')}
   </table>
   ${[...(m.warnings || []), ...r.warnings].length ? `<h2>Notes</h2><ul>${[...(m.warnings || []), ...r.warnings].map((w) => `<li>${esc(w)}</li>`).join('')}</ul>` : ''}
   </div>
  </div>
  <h2>Waypoints${r.terrainProfile ? ' compared with terrain' : ''}</h2>
  <table class="wp"><tr><th>#</th><th>Command</th><th>Above takeoff</th><th>Ground elevation</th><th>Above ground</th><th>Altitude ASL</th></tr>
  ${r.paths[0]
    .map((w, n) => `<tr><td>${n}</td><td>${esc(w.label)}</td><td>${fmtShort(w.rel, 'height', u)}</td><td>${r.terrainProfile && Number.isFinite(w.ground) ? fmtShort(w.ground, 'height', u) : '–'}</td><td>${fmtShort(w.agl, 'height', u)}${r.terrainProfile ? '' : '*'}</td><td>${Number.isFinite(w.amsl) ? fmtShort(w.amsl, 'height', u) : '–'}</td></tr>`)
    .join('')}
  </table>${r.terrainProfile ? '' : '<p class="note">* level ground assumed (no terrain loaded)</p>'}
  <p class="note">This report supports the operator's RPAS Operational Risk Assessment. It does not replace the operator's own assessment or any Transport Canada authorization. Verify airspace with NAV CANADA, NOTAMs and the Canada Flight Supplement.</p>
  </body></html>`;
  try {
    const p = await api.reportPdf(html, `${m.name}_operational_volume.pdf`);
    if (p) toast(`Saved ${p}`);
  } catch (e) {
    toast(`Report failed: ${e.message}`, true);
  }
}

// ------------------------------------------------------------------ project files

async function saveProject() {
  const data = { app: 'operational-volume-calculator', version: 1, inputs: state.inputs, mission: state.mission, terrain: state.terrain, units: state.units };
  await save(`${state.mission?.name || 'operational-volume'}.ovproj`, [{ name: 'Operational Volume project', extensions: ['ovproj'] }], JSON.stringify(data));
}

function loadProjectText(text) {
  try {
    const d = JSON.parse(text);
    if (d.app !== 'operational-volume-calculator') throw new Error('Not an Operational Volume project file.');
    state.inputs = deepMerge(defaultInputs(), d.inputs);
    state.mission = d.mission;
    state.terrain = d.terrain || null;
    if (d.units) setUnits(d.units, false);
    renderInputs();
    if (state.mission) {
      $('empty').hidden = true;
      for (const b of ['btn-terrain', 'btn-export', 'btn-report']) $(b).disabled = false;
    }
    compute(true);
    toast('Project opened');
  } catch (e) {
    toast(e.message, true);
  }
}

async function openProject() {
  if (api.openFile) {
    const f = await api.openFile({ filters: [{ name: 'Operational Volume project', extensions: ['ovproj', 'json'] }] });
    if (f) loadProjectText(new TextDecoder().decode(f.data));
  } else $('project-input').click();
}

// ------------------------------------------------------------------ units & theme

function setUnits(u, recompute = true) {
  state.units = typeof u === 'string' ? defaultPrefs(u) : asPrefs(u);
  state.units.fields ??= {};
  if (recompute) {
    renderInputs();
    compute();
  }
}

function unitsDialog() {
  const dlg = $('dlg-units');
  const body = $('units-body');
  const draw = () => {
    const p = state.units;
    body.innerHTML =
      `<div class="preset-row">${Object.entries(UNIT_PRESETS)
        .map(([k, v]) => `<button type="button" class="btn" data-preset="${k}">${v.label}</button>`)
        .join('')}</div>` +
      Object.entries(QUANTITY_LABELS)
        .map(([q, label]) => {
          const opts = q === 'distance' ? Object.entries(DISTANCE_UNITS) : Object.keys(UNITS[q]).map((u) => [u, u]);
          return `<label class="field"><span>${label}</span><select data-q="${q}">${opts
            .map(([v, l]) => `<option value="${v}" ${p[q] === v ? 'selected' : ''}>${l}</option>`)
            .join('')}</select></label>`;
        })
        .join('') +
      `<p class="hint">You can also change the unit of any single input with the small unit menu beside it.${
        Object.keys(p.fields || {}).length ? ` ${Object.keys(p.fields).length} input(s) currently use their own unit.` : ''
      }</p>` +
      (Object.keys(p.fields || {}).length ? '<button type="button" class="btn ghost" id="units-clear">Use these units for every input</button>' : '');
    body.querySelectorAll('[data-preset]').forEach(
      (b) =>
        (b.onclick = () => {
          setUnits(b.dataset.preset);
          draw();
        })
    );
    body.querySelectorAll('select[data-q]').forEach(
      (sel) =>
        (sel.onchange = () => {
          state.units[sel.dataset.q] = sel.value;
          setUnits(state.units);
        })
    );
    const clr = body.querySelector('#units-clear');
    if (clr)
      clr.onclick = () => {
        state.units.fields = {};
        setUnits(state.units);
        draw();
      };
  };
  draw();
  dlg.showModal();
}

async function setTheme(t) {
  state.theme = t;
  document.querySelectorAll('#seg-theme button').forEach((b) => b.classList.toggle('on', b.dataset.theme === t));
  if (api.setTheme) await api.setTheme(t);
  else document.documentElement.style.colorScheme = t === 'system' ? 'light dark' : t;
  saveSettings();
  // Colours come from CSS variables; redraw SVG and map styles after the media query flips
  requestAnimationFrame(() => {
    if (map) restyleMap();
    renderSideView();
  });
}

// ------------------------------------------------------------------ wiring

function closeMenus() {
  document.querySelectorAll('.menu').forEach((m) => (m.hidden = true));
}

function wire() {
  $('btn-import').onclick = pickMission;
  $('btn-import-2').onclick = pickMission;
  $('btn-example-2').onclick = () => importFile('Carp-ON-inspection.waypoints', SAMPLES['Carp-ON-inspection.waypoints']);
  $('file-input').onchange = async (e) => {
    const f = e.target.files[0];
    if (f) importFile(f.name, new Uint8Array(await f.arrayBuffer()));
    e.target.value = '';
  };
  $('project-input').onchange = async (e) => {
    const f = e.target.files[0];
    if (f) loadProjectText(await f.text());
    e.target.value = '';
  };

  $('btn-export').onclick = exportDialog;
  $('btn-report').onclick = exportReport;

  const toggleMenu = (btn, menu) => {
    $(btn).onclick = (e) => {
      e.stopPropagation();
      const was = $(menu).hidden;
      closeMenus();
      $(menu).hidden = !was;
    };
  };
  toggleMenu('btn-samples', 'menu-samples');
  toggleMenu('btn-project', 'menu-project');
  toggleMenu('btn-terrain', 'menu-terrain');
  $('btn-terrain-cdem').onclick = () => loadTerrainCdem();
  $('btn-terrain-file').onclick = loadTerrainFile;
  $('btn-terrain-clear').onclick = clearTerrain;
  const autoChk = $('chk-auto-terrain');
  autoChk.checked = state.autoTerrain;
  $('lbl-auto-terrain').onclick = (e) => e.stopPropagation();
  autoChk.onchange = () => {
    state.autoTerrain = autoChk.checked;
    saveSettings();
  };  document.addEventListener('click', closeMenus);
  document.querySelectorAll('[data-sample]').forEach((b) => (b.onclick = () => importFile(b.dataset.sample, SAMPLES[b.dataset.sample])));
  $('btn-save-project').onclick = saveProject;
  $('btn-open-project').onclick = openProject;
  $('btn-reset').onclick = () => {
    state.inputs = defaultInputs();
    renderInputs();
    compute();
    toast('Inputs reset to defaults');
  };

  $('btn-units').onclick = unitsDialog;
  document.querySelectorAll('#seg-theme button').forEach((b) => (b.onclick = () => setTheme(b.dataset.theme)));
  document.querySelectorAll('#seg-profile button').forEach(
    (b) =>
      (b.onclick = () => {
        state.profileView = b.dataset.view;
        document.querySelectorAll('#seg-profile button').forEach((x) => x.classList.toggle('on', x === b));
        renderSideView();
      })
  );

  // Theme changes coming from the OS
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (map) restyleMap();
    renderSideView();
  });

  // Drag & drop
  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    $('dropzone').hidden = false;
  });
  window.addEventListener('dragleave', () => {
    if (--dragDepth <= 0) $('dropzone').hidden = true;
  });
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', async (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('dropzone').hidden = true;
    const f = e.dataTransfer.files[0];
    if (!f) return;
    if (/\.ovproj$/i.test(f.name)) loadProjectText(await f.text());
    else importFile(f.name, new Uint8Array(await f.arrayBuffer()));
  });

  // Splitter between map and side view
  const split = $('splitter');
  const pw = $('profile-wrap');
  split.addEventListener('pointerdown', (e) => {
    split.setPointerCapture(e.pointerId);
    const startY = e.clientY;
    const startH = pw.getBoundingClientRect().height;
    const move = (ev) => {
      pw.style.flexBasis = `${Math.min(Math.max(140, startH - (ev.clientY - startY)), window.innerHeight * 0.7)}px`;
      map.invalidateSize();
      renderSideView();
    };
    const up = () => {
      split.removeEventListener('pointermove', move);
      split.removeEventListener('pointerup', up);
    };
    split.addEventListener('pointermove', move);
    split.addEventListener('pointerup', up);
  });
  new ResizeObserver(() => {
    map?.invalidateSize();
    renderSideView();
  }).observe($('profile'));

  // Native menu commands
  api.onMenu?.((cmd) => {
    const actions = {
      import: pickMission,
      'open-project': openProject,
      'save-project': saveProject,
      export: exportDialog,
      report: exportReport,
      'theme-system': () => setTheme('system'),
      'theme-light': () => setTheme('light'),
      'theme-dark': () => setTheme('dark'),
      about: async () => {
        const info = (await api.appInfo?.()) || {};
        $('about-version').textContent = `Version ${info.version ?? ''}`;
        $('dlg-about').showModal();
      },
    };
    actions[cmd]?.();
  });
}

// ------------------------------------------------------------------ start

loadSettings();
initMap();
wire();
setUnits(state.units, false);
setTheme(state.theme);
renderInputs();
renderResults();

// Expose for automated UI checks
window.__ovc = { state, importFile, compute, setTheme, setUnits, SAMPLES, doExport, exportReport, saveProject };
