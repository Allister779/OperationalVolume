// "Waypoints vs terrain" table: each waypoint's planned height compared with the DEM ground under it.

import { fromSI, unitLabel, fmtNum } from '../lib/units.js';

const REF_LABEL = { rel: 'above home', agl: 'above terrain', amsl: 'AMSL', rtl: 'RTL altitude', none: 'not set' };
const LIMIT_400FT = 121.92;
const LOW_CLEARANCE = 15;

const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

export function renderWaypointTable(container, result, mission, prefs, { onLoadTerrain, onOpenDem, onHover } = {}) {
  container.innerHTML = '';
  const wrap = document.createElement('div');
  wrap.className = 'wp-table-wrap';
  container.appendChild(wrap);
  const path = result.paths[0];
  if (!path?.length) {
    wrap.innerHTML = '<div class="wp-empty">This mission has no waypoints (area only).</div>';
    return;
  }
  const hasTerrain = !!result.terrainProfile;
  const hu = unitLabel('height', prefs);
  const h = (m) => (Number.isFinite(m) ? fmtNum(fromSI(m, 'height', prefs), Math.abs(fromSI(m, 'height', prefs)) < 10 ? 1 : 0) : '–');

  let summary = '';
  if (hasTerrain) {
    const air = result.terrainProfile.filter((s) => s.rel >= 5);
    const minS = air.reduce((a, s) => (!a || s.agl < a.agl ? s : a), null);
    const maxS = air.reduce((a, s) => (!a || s.agl > a.agl ? s : a), null);
    const rows = [];
    if (minS) rows.push(`Lowest point above ground along the route: <b>${h(minS.agl)} ${hu}</b>`);
    if (maxS) rows.push(`highest: <b>${h(maxS.agl)} ${hu}</b>`);
    rows.push(`takeoff ground elevation ${h(result.homeAmsl)} ${hu}`);
    summary = `<p class="small" style="margin:8px 0">${rows.join(' · ')}. Checks: below ground, under ${h(LOW_CLEARANCE)} ${hu} clearance, over 400 ft AGL.</p>`;
  } else {
    summary = `<p class="small" style="margin:8px 0">No terrain loaded, so heights above ground assume level ground at the takeoff elevation.
      <button class="btn" id="wp-load" style="height:26px;margin-left:8px">Load NRCan CDEM</button>
      <button class="btn ghost" id="wp-dem" style="height:26px">Open DEM file…</button></p>`;
  }

  const rows = path
    .map((w, i) => {
      const isGround = w.cmd === 0 || w.cmd === 21 || w.cmd === 85;
      let check = '';
      let cls = '';
      if (hasTerrain && Number.isFinite(w.agl) && !isGround) {
        if (w.agl < 0) {
          check = 'Below ground';
          cls = 'bad';
        } else if (w.agl < LOW_CLEARANCE) {
          check = 'Low clearance';
          cls = 'warnc';
        } else if (w.agl > LIMIT_400FT + 0.5) {
          check = 'Over 400 ft AGL';
          cls = 'warnc';
        } else check = 'OK';
      }
      const fileAlt = w.ref === 'rtl' || w.alt == null ? '–' : `${h(w.alt)} ${REF_LABEL[w.ref] || ''}`;
      return `<tr data-i="${i}">
        <td>${i}</td>
        <td>${esc(w.label)}</td>
        <td>${fileAlt}</td>
        <td>${h(w.rel)}</td>
        <td>${hasTerrain ? h(w.ground) : '–'}</td>
        <td class="${cls}">${h(w.agl)}${hasTerrain ? '' : '*'}</td>
        <td>${h(w.amsl)}</td>
        <td class="${cls}">${check}</td>
      </tr>`;
    })
    .join('');

  wrap.innerHTML = `${summary}
    <table class="wp-table">
      <thead><tr>
        <th>#</th><th>Command</th><th>Altitude in file (${hu})</th><th>Above takeoff (${hu})</th>
        <th>Ground elevation (${hu})</th><th>Above ground (${hu})</th><th>Altitude ASL (${hu})</th><th>Check</th>
      </tr></thead>
      <tbody>${rows}</tbody>
    </table>
    ${hasTerrain ? '' : '<p class="hint" style="margin-top:6px">* assumes level ground</p>'}`;

  wrap.querySelector('#wp-load')?.addEventListener('click', () => onLoadTerrain?.());
  wrap.querySelector('#wp-dem')?.addEventListener('click', () => onOpenDem?.());
  wrap.querySelectorAll('tbody tr').forEach((tr) => {
    tr.addEventListener('mouseenter', () => onHover?.(path[+tr.dataset.i]));
    tr.addEventListener('mouseleave', () => onHover?.(null));
  });
}
