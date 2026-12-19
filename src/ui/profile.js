// Side view of the Operational Volume, drawn as SVG.
//   along  – vertical profile along the route (route, Flight Geography band, ceilings, terrain)
//   cross  – schematic cross-section perpendicular to the route (as in AC 903-001 Figure 2)

import { cumulative } from '../lib/calc.js';
import { FT, NM, fromSI, unitLabel, fmtNum } from '../lib/units.js';

const NS = 'http://www.w3.org/2000/svg';
const css = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();

function el(tag, attrs = {}, parent) {
  const e = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) if (v != null) e.setAttribute(k, v);
  if (parent) parent.appendChild(e);
  return e;
}

function niceTicks(min, max, count = 6) {
  const span = max - min || 1;
  const step0 = span / count;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || mag * 10;
  const out = [];
  for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) out.push(+v.toFixed(10));
  return out;
}

function distUnit(system, maxM) {
  if (system === 'aviation') return maxM > 3 * NM ? { f: NM, u: 'NM', d: 1 } : { f: FT, u: 'ft', d: 0 };
  return maxM > 3000 ? { f: 1000, u: 'km', d: 1 } : { f: 1, u: 'm', d: 0 };
}

/**
 * Render into `container`. `onHover(distanceAlongPath | null)` lets the map show the matching point.
 */
export function renderProfile(container, result, { view = 'along', system = 'metric', onHover } = {}) {
  container.innerHTML = '';
  const pending = [];
  if (!result) return;
  const W = Math.max(container.clientWidth, 300);
  const H = Math.max(container.clientHeight, 120);
  const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none' }, container);
  const m = { l: 58, r: 150, t: 14, b: 30 };
  const iw = W - m.l - m.r;
  const ih = H - m.t - m.b;
  const hq = 'height';
  const hu = unitLabel(hq, system);
  const toH = (v) => fromSI(v, hq, system);

  const colors = {
    route: css('--c-route'),
    fg: css('--c-fg'),
    cv: css('--c-cv'),
    ov: css('--c-ov'),
    terrain: css('--c-terrain'),
    terrainFill: css('--c-terrain-fill'),
    text: css('--muted'),
  };

  const fgH = result.fg.halfWidth;
  const cvH = result.cv.totalHalfWidth;
  const ovH = result.ov.totalHalfWidth;

  if (view === 'cross') renderCross();
  else renderAlong();
  placeLabels();

  // Right-hand reference labels, pushed apart so they never overlap
  function placeLabels() {
    pending.sort((a, b) => a.y - b.y);
    for (let i = 1; i < pending.length; i++) if (pending[i].y - pending[i - 1].y < 13) pending[i].y = pending[i - 1].y + 13;
    for (const p of pending) el('text', { x: m.l + iw + 6, y: p.y, class: 'pf-label', fill: p.color }, p.g).textContent = p.text;
  }

  // -------------------------------------------------------------- along-route profile
  function renderAlong() {
    const path = result.paths[0];
    if (!path || path.length < 2) {
      el('text', { x: W / 2, y: H / 2, 'text-anchor': 'middle', class: 'pf-label' }, svg).textContent =
        'No route to profile (area only). Use the cross-section view.';
      return;
    }
    const cum = cumulative(path);
    const L = cum[cum.length - 1];
    const ext = Math.min(ovH, Math.max(L * 0.5, cvH)); // how much to show past each end
    const x0 = -ext;
    const x1 = L + ext;
    const terr = result.terrainProfile;
    const groundMin = terr ? Math.min(0, ...terr.map((s) => s.groundRel)) : 0;
    const groundMax = terr ? Math.max(0, ...terr.map((s) => s.groundRel)) : 0;
    const yTop = Math.max(result.cv.ceilingRel, ...path.map((w) => w.rel + result.tse.v)) * 1.12 + 5;
    const yBot = groundMin - Math.max(5, (yTop - groundMin) * 0.06);
    const sx = (d) => m.l + ((d - x0) / (x1 - x0)) * iw;
    const sy = (h) => m.t + (1 - (h - yBot) / (yTop - yBot)) * ih;
    const du = distUnit(system, x1 - x0);

    drawAxes(x0, x1, yBot, yTop, sx, sy, du, 'Distance along route', `Height above takeoff (${hu})`);

    const g = el('g', {}, svg);
    const ground = (d) => (terr ? interp(terr, d, 'groundRel') : 0);

    // Ground risk buffer: band on the ground beyond the contingency volume
    const gb = Math.max(4, ih * 0.035);
    el('rect', { x: sx(-ext), y: sy(0) - gb / 2, width: sx(-cvH) - sx(-ext), height: gb, fill: colors.ov, opacity: 0.55, rx: 2 }, g);
    el('rect', { x: sx(L + cvH), y: sy(0) - gb / 2, width: sx(L + ext) - sx(L + cvH), height: gb, fill: colors.ov, opacity: 0.55, rx: 2 }, g);

    // Contingency volume: ground to CV ceiling (follows terrain if any)
    const cvPts = [];
    const steps = 80;
    for (let i = 0; i <= steps; i++) {
      const d = -cvH + ((L + 2 * cvH) * i) / steps;
      cvPts.push([sx(d), sy(result.cv.ceilingRel)]);
    }
    const cvFloor = [];
    for (let i = steps; i >= 0; i--) {
      const d = -cvH + ((L + 2 * cvH) * i) / steps;
      cvFloor.push([sx(d), sy(ground(Math.min(Math.max(d, 0), L)))]);
    }
    el('polygon', { points: cvPts.concat(cvFloor).map((p) => p.join(',')).join(' '), fill: colors.cv, opacity: 0.22, stroke: colors.cv, 'stroke-width': 1.2 }, g);

    // Flight geography: route ± vertical TSE, extended by horizontal TSE at the ends
    const up = [];
    const lo = [];
    up.push([sx(-fgH), sy(path[0].rel + result.tse.v)]);
    lo.push([sx(-fgH), sy(Math.max(ground(0), path[0].rel - result.tse.v))]);
    path.forEach((w, i) => {
      up.push([sx(cum[i]), sy(w.rel + result.tse.v)]);
      lo.push([sx(cum[i]), sy(Math.max(ground(cum[i]), w.rel - result.tse.v))]);
    });
    up.push([sx(L + fgH), sy(path.at(-1).rel + result.tse.v)]);
    lo.push([sx(L + fgH), sy(Math.max(ground(L), path.at(-1).rel - result.tse.v))]);
    el('polygon', { points: up.concat(lo.reverse()).map((p) => p.join(',')).join(' '), fill: colors.fg, opacity: 0.3, stroke: colors.fg, 'stroke-width': 1 }, g);

    // Terrain
    if (terr) {
      const pts = terr.map((s) => [sx(s.d), sy(s.groundRel)]);
      const poly = [[sx(terr[0].d), sy(yBot)], ...pts, [sx(terr.at(-1).d), sy(yBot)]];
      el('polygon', { points: poly.map((p) => p.join(',')).join(' '), fill: colors.terrainFill, stroke: colors.terrain, 'stroke-width': 1.2 }, g);
    } else {
      el('line', { x1: sx(x0), x2: sx(x1), y1: sy(0), y2: sy(0), stroke: colors.terrain, 'stroke-width': 1.5 }, g);
    }

    // Reference lines
    const refLine = (h, label, color, dash) => {
      el('line', { x1: m.l, x2: m.l + iw, y1: sy(h), y2: sy(h), stroke: color, 'stroke-width': 1.2, 'stroke-dasharray': dash }, g);
      pending.push({ y: sy(h) + 4, text: `${label} ${fmtNum(toH(h))} ${hu}`, color, g });
    };
    refLine(result.cv.ceilingRel, 'CV ceiling', colors.cv, '6 4');
    refLine(result.fg.ceilingRel, 'FG ceiling', colors.fg, '3 3');
    if (!terr) refLine(122, '400 ft AGL', colors.text, '1 4');

    // Route
    const routePts = path.map((w, i) => [sx(cum[i]), sy(w.rel)]);
    el('polyline', { points: routePts.map((p) => p.join(',')).join(' '), fill: 'none', stroke: colors.route, 'stroke-width': 2.2, 'stroke-linejoin': 'round' }, g);
    path.forEach((w, i) => el('circle', { cx: routePts[i][0], cy: routePts[i][1], r: 3, fill: colors.route }, g));

    // Labels for buffers at the left end
    const lab = (x, y, text, color) => (el('text', { x, y, class: 'pf-label', fill: color, 'text-anchor': 'middle' }, g).textContent = text);
    if (sx(-cvH) - sx(-ext) > 60) lab((sx(-ext) + sx(-cvH)) / 2, sy(0) - gb - 4, 'Ground risk buffer', colors.ov);

    // Hover
    const tip = el('g', { class: 'pf-tip', visibility: 'hidden' }, svg);
    const vline = el('line', { y1: m.t, y2: m.t + ih, stroke: colors.text, 'stroke-dasharray': '2 3' }, tip);
    const dot = el('circle', { r: 4, fill: colors.route, stroke: '#fff', 'stroke-width': 1.5 }, tip);
    const box = el('rect', { rx: 6, width: 170, height: 52 }, tip);
    const t1 = el('text', {}, tip);
    const t2 = el('text', {}, tip);
    const t3 = el('text', {}, tip);
    const hit = el('rect', { x: m.l, y: m.t, width: iw, height: ih, fill: 'transparent' }, svg);
    hit.addEventListener('mousemove', (e) => {
      const r = svg.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * W;
      const d = x0 + ((px - m.l) / iw) * (x1 - x0);
      if (d < 0 || d > L) {
        tip.setAttribute('visibility', 'hidden');
        onHover?.(null);
        return;
      }
      const rel = interpPath(path, cum, d, 'rel');
      const gr = ground(d);
      const agl = rel - gr;
      tip.setAttribute('visibility', 'visible');
      vline.setAttribute('x1', sx(d));
      vline.setAttribute('x2', sx(d));
      dot.setAttribute('cx', sx(d));
      dot.setAttribute('cy', sy(rel));
      const bx = Math.min(sx(d) + 10, W - 175);
      box.setAttribute('x', bx);
      box.setAttribute('y', m.t + 4);
      [t1, t2, t3].forEach((t, i) => {
        t.setAttribute('x', bx + 8);
        t.setAttribute('y', m.t + 20 + i * 14);
      });
      t1.textContent = `Distance ${fmtNum(d / du.f, du.d + 1)} ${du.u}`;
      t2.textContent = `Height above takeoff ${fmtNum(toH(rel))} ${hu}`;
      t3.textContent = terr ? `Above ground ${fmtNum(toH(agl))} ${hu}` : 'Ground assumed level (no terrain)';
      onHover?.(d);
    });
    hit.addEventListener('mouseleave', () => {
      tip.setAttribute('visibility', 'hidden');
      onHover?.(null);
    });
  }

  // -------------------------------------------------------------- cross-section
  function renderCross() {
    const half = ovH * 1.08;
    const x0 = -half;
    const x1 = half;
    const yTop = result.cv.ceiling * 1.18 + 2;
    const yBot = -yTop * 0.05;
    const sx = (d) => m.l + ((d - x0) / (x1 - x0)) * iw;
    const sy = (h) => m.t + (1 - (h - yBot) / (yTop - yBot)) * ih;
    const du = distUnit(system, x1 - x0);
    drawAxes(x0, x1, yBot, yTop, sx, sy, du, 'Distance from route centreline', `Height (${hu})`);
    const g = el('g', {}, svg);
    const gb = Math.max(5, ih * 0.04);

    // Ground risk buffer strips
    for (const s of [-1, 1]) {
      const a = sx(s * cvH);
      const b = sx(s * ovH);
      el('rect', { x: Math.min(a, b), y: sy(0) - gb / 2, width: Math.abs(b - a), height: gb, fill: colors.ov, opacity: 0.55, rx: 2 }, g);
    }
    // CV and FG boxes
    el('rect', { x: sx(-cvH), y: sy(result.cv.ceiling), width: sx(cvH) - sx(-cvH), height: sy(0) - sy(result.cv.ceiling), fill: colors.cv, opacity: 0.2, stroke: colors.cv, 'stroke-width': 1.2 }, g);
    el('rect', { x: sx(-fgH), y: sy(result.fg.ceiling), width: Math.max(2, sx(fgH) - sx(-fgH)), height: sy(0) - sy(result.fg.ceiling), fill: colors.fg, opacity: 0.35, stroke: colors.fg, 'stroke-width': 1.2 }, g);
    // 1:1 line from CV top corner to ground buffer edge (illustration of the 1:1 rule)
    for (const s of [-1, 1]) {
      el('line', { x1: sx(s * cvH), y1: sy(result.grb.height), x2: sx(s * ovH), y2: sy(0), stroke: colors.ov, 'stroke-dasharray': '5 4', 'stroke-width': 1.2 }, g);
    }
    el('line', { x1: sx(x0), x2: sx(x1), y1: sy(0), y2: sy(0), stroke: colors.terrain, 'stroke-width': 1.5 }, g);
    // Aircraft at planned max height
    el('circle', { cx: sx(0), cy: sy(result.plannedMax), r: 4.5, fill: colors.route, stroke: '#fff', 'stroke-width': 1.5 }, g);

    // Dimension labels
    const dimY = (h) => sy(h);
    const dim = (a, b, y, text, color) => {
      el('line', { x1: sx(a), x2: sx(b), y1: y, y2: y, stroke: color, 'stroke-width': 1, 'marker-start': null }, g);
      el('line', { x1: sx(a), x2: sx(a), y1: y - 4, y2: y + 4, stroke: color }, g);
      el('line', { x1: sx(b), x2: sx(b), y1: y - 4, y2: y + 4, stroke: color }, g);
      if (Math.abs(sx(b) - sx(a)) > 40) el('text', { x: (sx(a) + sx(b)) / 2, y: y - 5, 'text-anchor': 'middle', class: 'pf-label', fill: color }, g).textContent = text;
    };
    const fd = (v) => `${fmtNum(v / du.f, du.d + (du.f > 1 ? 1 : 0))} ${du.u}`;
    dim(cvH, ovH, sy(0) - 14, `GRB ${fd(result.grb.distance)}`, colors.ov);
    dim(fgH, cvH, dimY(result.cv.ceiling) - 10, `CV ${fd(result.cv.buffer)}`, colors.cv);
    dim(-fgH, fgH, dimY(result.fg.ceiling) - 8, `FG ±${fd(fgH)}`, colors.fg);

    const refLine = (h, label, color, dash) => {
      el('line', { x1: m.l, x2: m.l + iw, y1: sy(h), y2: sy(h), stroke: color, 'stroke-width': 1, 'stroke-dasharray': dash }, g);
      pending.push({ y: sy(h) + 4, text: `${label} ${fmtNum(toH(h))} ${hu}`, color, g });
    };
    refLine(result.cv.ceiling, 'CV ceiling', colors.cv, '6 4');
    refLine(result.fg.ceiling, 'FG ceiling', colors.fg, '3 3');
    refLine(result.plannedMax, 'Planned max', colors.route, '1 3');
    if (Math.abs(result.grb.height - result.plannedMax) > 1) refLine(result.grb.height, 'GRB height', colors.ov, '1 3');
  }

  // -------------------------------------------------------------- shared
  function drawAxes(x0, x1, y0, y1, sx, sy, du, xLabel, yLabel) {
    const grid = el('g', { class: 'pf-grid' }, svg);
    const axis = el('g', { class: 'pf-axis' }, svg);
    const yTicksU = niceTicks(toH(y0), toH(y1), Math.max(3, Math.floor(ih / 40)));
    for (const tu of yTicksU) {
      const y = sy(tu * (system === 'aviation' ? FT : 1));
      el('line', { x1: m.l, x2: m.l + iw, y1: y, y2: y }, grid);
      el('text', { x: m.l - 6, y: y + 4, 'text-anchor': 'end' }, axis).textContent = fmtNum(tu);
    }
    const xt = niceTicks(x0 / du.f, x1 / du.f, Math.max(3, Math.floor(iw / 90)));
    for (const t of xt) {
      const x = sx(t * du.f);
      el('line', { x1: x, x2: x, y1: m.t, y2: m.t + ih }, grid);
      el('text', { x, y: m.t + ih + 14, 'text-anchor': 'middle' }, axis).textContent = fmtNum(t, 2);
    }
    el('text', { x: m.l + iw, y: H - 3, 'text-anchor': 'end' }, axis).textContent = `${xLabel} (${du.u})`;
    const yl = el('text', { x: 12, y: m.t + ih / 2, 'text-anchor': 'middle', transform: `rotate(-90 12 ${m.t + ih / 2})` }, axis);
    yl.textContent = yLabel;
    el('rect', { x: m.l, y: m.t, width: iw, height: ih, fill: 'none', stroke: css('--border-strong') }, axis);
  }
}

function interp(samples, d, key) {
  if (d <= samples[0].d) return samples[0][key];
  for (let i = 1; i < samples.length; i++) {
    if (d <= samples[i].d) {
      const a = samples[i - 1];
      const b = samples[i];
      const t = b.d === a.d ? 0 : (d - a.d) / (b.d - a.d);
      return a[key] + t * (b[key] - a[key]);
    }
  }
  return samples.at(-1)[key];
}

export function interpPath(path, cum, d, key) {
  if (d <= 0) return path[0][key];
  for (let i = 1; i < path.length; i++) {
    if (d <= cum[i]) {
      const t = cum[i] === cum[i - 1] ? 0 : (d - cum[i - 1]) / (cum[i] - cum[i - 1]);
      return path[i - 1][key] + t * (path[i][key] - path[i - 1][key]);
    }
  }
  return path.at(-1)[key];
}

/** Lat/lon at a distance along a path (for the map hover marker). */
export function positionAt(path, cum, d) {
  for (let i = 1; i < path.length; i++) {
    if (d <= cum[i]) {
      const t = cum[i] === cum[i - 1] ? 0 : (d - cum[i - 1]) / (cum[i] - cum[i - 1]);
      return [path[i - 1].lat + t * (path[i].lat - path[i - 1].lat), path[i - 1].lon + t * (path[i].lon - path[i - 1].lon)];
    }
  }
  return [path.at(-1).lat, path.at(-1).lon];
}
