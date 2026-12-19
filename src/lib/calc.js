// Operational Volume calculation following Transport Canada AC 903-001 Issue 02, section 5.0:
//
//   Operational Volume = Flight Geography + Contingency Volume + Ground Risk Buffer (≥ 1:1)
//
// All values are SI (metres, m/s, seconds, kg).

import * as turf from '@turf/turf';
import { KT } from './units.js';

const G = 9.80665;

export function defaultInputs() {
  return {
    aircraft: {
      preset: 'multirotor-small',
      name: 'Small multirotor',
      type: 'multirotor',
      weight: 7,
      maxSpeed: 15,
      climbRate: 5,
      descentRate: 3,
      decel: 4,
      bankAngle: 30,
      turnRadius: null,
    },
    flight: {
      defaultHeight: 120,
      rtlAlt: 30,
      rthMode: 'direct',
      wind: 10.3, // 20 kt
      takeoffElev: null,
      useTerrain: true,
      heightOverride: null,
      loiterRadius: 60,
      rtlLoiterRadius: null,
      turnModel: 'overfly',
    },
    fg: {
      combine: 'sum',
      h: { pathDef: 1, fte: 3, nav: 3, latency: 0.2, margin: 0 },
      v: { pathDef: 2, fte: 2, alt: 5, latency: 0.2 },
    },
    cv: {
      manual: { on: true, recognise: 3, execute: 2 },
      c2: { on: true, timeout: 5 },
      gnss: { on: true, holdTime: 5, imuDrift: 1 * KT, descentRate: 1.5 },
      failure: { on: true, mode: 'ballistic', descentRate: 5, carry: 0 },
      custom: { on: false, distance: 50 },
      vMin: 10,
    },
    grb: { ratio: 1, basis: 'auto', perSegment: false, includeRtl: true },
    adj: { on: false, terp: 180 },
    grc: { density: 5, vlos: false, controlled: false },
  };
}

// --------------------------------------------------------------------------- paths & heights

/**
 * Resolve every waypoint to a height above takeoff (rel) and an above-ground height (agl).
 * Without terrain data the ground is assumed level with the takeoff point.
 */
export function resolveHeights(mission, inputs, terrain = null) {
  const f = inputs.flight;
  const warnings = [];
  const homeAmsl = Number.isFinite(f.takeoffElev) ? f.takeoffElev : mission.home?.amsl ?? null;
  let amslWarned = false;

  const paths = mission.paths.map((path) => {
    let prevRel = 0;
    return path.map((w) => {
      let rel;
      switch (w.ref) {
        case 'rel':
          rel = w.alt;
          break;
        case 'agl':
          rel = w.alt; // corrected below when terrain is known
          break;
        case 'amsl':
          if (Number.isFinite(homeAmsl)) rel = w.alt - homeAmsl;
          else {
            if (!amslWarned) warnings.push('Some altitudes are AMSL but the takeoff elevation is unknown. Enter it under Flight to get correct heights.');
            amslWarned = true;
            rel = w.alt;
          }
          break;
        case 'rtl':
          // ArduPilot RTL climbs to RTL altitude if lower, otherwise keeps current altitude
          rel = Math.max(prevRel, f.rtlAlt);
          break;
        default:
          rel = f.defaultHeight;
      }
      if (!Number.isFinite(rel)) rel = f.defaultHeight;
      // ArduPlane RTL ends loitering over home at RTL altitude instead of landing
      const fwLoiter = w.rtlLand && inputs.aircraft.type === 'fixedwing';
      if (fwLoiter) rel = Math.max(prevRel, f.rtlAlt);
      prevRel = rel;
      return { ...w, rel, agl: rel, ...(fwLoiter ? { label: 'RTL loiter over home' } : {}) };
    });
  });

  // Terrain correction (path 0 only – terrain is sampled along the primary path).
  // ArduPilot relative altitudes are measured from the ground at home, so the takeoff ground
  // elevation is taken from the same DEM (unless the operator entered one) to keep one datum.
  let terrainProfile = null;
  let usedHome = homeAmsl;
  if (terrain && f.useTerrain && terrain.samples?.length && paths[0]?.length) {
    const p = paths[0];
    const cum = cumulative(p);
    const homeGround = Number.isFinite(f.takeoffElev) ? f.takeoffElev : interpTerrain(terrain.samples, 0);
    usedHome = homeGround;
    terrainProfile = terrain.samples.map((s) => ({ ...s }));
    let prevRel = 0;
    p.forEach((w, i) => {
      const ground = interpTerrain(terrain.samples, cum[i]);
      if (!Number.isFinite(ground)) return;
      w.ground = ground;
      if (w.ref === 'agl') {
        w.agl = w.alt;
        w.rel = ground + w.alt - homeGround;
      } else if (w.ref === 'amsl') {
        w.rel = w.alt - homeGround;
        w.agl = w.alt - ground;
      } else {
        if (w.ref === 'rtl') w.rel = Math.max(prevRel, f.rtlAlt);
        w.agl = homeGround + w.rel - ground;
      }
      w.amsl = homeGround + w.rel;
      prevRel = w.rel;
    });
    // Lowest clearance along legs (between waypoints) – check all terrain samples
    terrainProfile.forEach((s) => {
      const rel = interpByDistance(p, cum, s.d, 'rel');
      s.agl = homeGround + rel - s.elev;
      s.rel = rel;
      s.groundRel = s.elev - homeGround;
    });
  } else if (Number.isFinite(homeAmsl)) {
    for (const p of paths) for (const w of p) w.amsl = homeAmsl + w.rel;
  }
  return { paths, warnings, homeAmsl: usedHome, terrainProfile, terrainSource: terrainProfile ? terrain.source || 'DEM' : null };
}

export function cumulative(path) {
  const out = [0];
  for (let i = 1; i < path.length; i++) {
    out.push(out[i - 1] + turf.distance([path[i - 1].lon, path[i - 1].lat], [path[i].lon, path[i].lat], { units: 'meters' }));
  }
  return out;
}

function interpTerrain(samples, d) {
  if (!samples.length) return NaN;
  if (d <= samples[0].d) return samples[0].elev;
  for (let i = 1; i < samples.length; i++) {
    if (d <= samples[i].d) {
      const a = samples[i - 1];
      const b = samples[i];
      const t = b.d === a.d ? 0 : (d - a.d) / (b.d - a.d);
      return a.elev + t * (b.elev - a.elev);
    }
  }
  return samples[samples.length - 1].elev;
}

function interpByDistance(path, cum, d, key) {
  if (d <= 0) return path[0][key];
  for (let i = 1; i < path.length; i++) {
    if (d <= cum[i]) {
      const t = cum[i] === cum[i - 1] ? 0 : (d - cum[i - 1]) / (cum[i] - cum[i - 1]);
      return path[i - 1][key] + t * (path[i][key] - path[i - 1][key]);
    }
  }
  return path[path.length - 1][key];
}

// --------------------------------------------------------------------------- error budget

/** Total System Error (AC 903-001 5.0(3)): path definition + FTE + navigation + latency. */
export function totalSystemError(inputs) {
  const { fg, aircraft, flight } = inputs;
  const vg = aircraft.maxSpeed + flight.wind;
  const hParts = [
    { id: 'pathDef', name: 'Path definition error', value: fg.h.pathDef },
    { id: 'fte', name: 'Flight technical error', value: fg.h.fte },
    { id: 'nav', name: 'Navigation solution accuracy', value: fg.h.nav },
    { id: 'latency', name: 'Latency × max groundspeed', value: fg.h.latency * vg },
  ];
  const vParts = [
    { id: 'pathDef', name: 'Path definition error (terrain/altitude)', value: fg.v.pathDef },
    { id: 'fte', name: 'Flight technical error', value: fg.v.fte },
    { id: 'alt', name: 'Altimetry system accuracy', value: fg.v.alt },
    { id: 'latency', name: 'Latency × max climb rate', value: fg.v.latency * aircraft.climbRate },
  ];
  const combine = (parts) =>
    fg.combine === 'rss' ? Math.sqrt(parts.reduce((s, p) => s + p.value ** 2, 0)) : parts.reduce((s, p) => s + p.value, 0);
  return { h: combine(hParts) + (fg.h.margin || 0), v: combine(vParts), hParts, vParts, margin: fg.h.margin || 0 };
}

// --------------------------------------------------------------------------- contingency scenarios

/**
 * Horizontal contingency buffer beyond the Flight Geography for each contingency procedure
 * (AC 903-001 5.0(4) and Appendix A(2)(b)). The largest enabled scenario sets the buffer.
 * `h` is the Flight Geography ceiling (worst-case height for descents).
 */
export function contingencyScenarios(inputs, h) {
  const { aircraft: a, flight, cv } = inputs;
  const w = flight.wind;
  const v = a.maxSpeed;
  const vg = v + w;
  const out = [];

  const manoeuvre = () => {
    if (a.type !== 'multirotor') {
      const tr = turnRadius(inputs);
      const r = tr.radius;
      const drift = w * ((Math.PI * r) / Math.max(v, 1));
      return { dist: r + drift, text: `turn radius ${r.toFixed(0)} m (${tr.source}) + wind drift ${drift.toFixed(0)} m during the turn` };
    }
    const stop = (v * v) / (2 * Math.max(a.decel, 0.1));
    const drift = w * (v / Math.max(a.decel, 0.1));
    return { dist: stop + drift, text: `stopping distance ${stop.toFixed(0)} m at ${a.decel} m/s² + wind drift ${drift.toFixed(0)} m while stopping` };
  };

  if (cv.manual.on) {
    const t = cv.manual.recognise + cv.manual.execute;
    const m = manoeuvre();
    out.push({
      id: 'manual',
      name: 'Pilot manual control takeover',
      ref: 'AC 903-001 5.0(4)(d)',
      distance: t * vg + m.dist,
      detail: `${t} s to recognise and take over × ${vg.toFixed(1)} m/s max groundspeed = ${(t * vg).toFixed(0)} m, plus ${m.text}`,
    });
  }
  if (cv.c2.on) {
    const m = manoeuvre();
    out.push({
      id: 'c2',
      name: 'Loss of C2 link (failsafe then RTL)',
      ref: 'AC 903-001 5.0(4)(b)',
      distance: cv.c2.timeout * vg + m.dist,
      detail: `${cv.c2.timeout} s failsafe timeout × ${vg.toFixed(1)} m/s = ${(cv.c2.timeout * vg).toFixed(0)} m, plus ${m.text}. The RTL path itself is covered by the RTH setting.`,
    });
  }
  if (cv.gnss.on) {
    const tDesc = h / Math.max(cv.gnss.descentRate, 0.1);
    const t = cv.gnss.holdTime + tDesc;
    const drift = w + cv.gnss.imuDrift;
    out.push({
      id: 'gnss',
      name: 'Loss of GNSS (hold, then descend and land)',
      ref: 'AC 903-001 5.0(4)(c), App. A(2)(b)(ii)',
      distance: t * drift,
      detail: `(${cv.gnss.holdTime} s hold + ${tDesc.toFixed(0)} s descent from ${h.toFixed(0)} m at ${cv.gnss.descentRate} m/s) × (wind ${w.toFixed(1)} + IMU drift ${cv.gnss.imuDrift.toFixed(2)} m/s)`,
    });
  }
  if (cv.failure.on) {
    if (cv.failure.mode === 'ballistic') {
      const t = Math.sqrt((2 * h) / G);
      out.push({
        id: 'failure',
        name: 'Power/IMU failure – ballistic fall',
        ref: 'AC 903-001 App. A(2)(b)(iii)',
        distance: t * vg,
        detail: `free fall from ${h.toFixed(0)} m takes ${t.toFixed(1)} s; carried at ${vg.toFixed(1)} m/s (max speed + wind, no drag – conservative)`,
      });
    } else {
      const t = h / Math.max(cv.failure.descentRate, 0.1);
      out.push({
        id: 'failure',
        name: 'Failure – parachute / spin / controlled descent',
        ref: 'AC 903-001 App. A(2)(b)(iii)',
        distance: cv.failure.carry + t * w,
        detail: `${cv.failure.carry} m forward carry + ${t.toFixed(0)} s descent from ${h.toFixed(0)} m at ${cv.failure.descentRate} m/s × wind ${w.toFixed(1)} m/s`,
      });
    }
  }
  if (cv.custom.on) {
    out.push({ id: 'custom', name: 'Operator-defined buffer', ref: 'Operator', distance: cv.custom.distance, detail: 'Fixed distance entered by the operator' });
  }
  return out;
}

// --------------------------------------------------------------------------- fixed-wing turns

/** Turn radius for fixed-wing / VTOL in forward flight: operator value, or v² / (g·tan φ). */
export function turnRadius(inputs) {
  const a = inputs.aircraft;
  if (a.type === 'multirotor') return { radius: 0, source: 'not applicable' };
  if (Number.isFinite(a.turnRadius) && a.turnRadius > 0) return { radius: a.turnRadius, source: 'entered' };
  const r = (a.maxSpeed * a.maxSpeed) / (G * Math.tan((Math.min(75, Math.max(5, a.bankAngle)) * Math.PI) / 180));
  return { radius: r, source: `${a.bankAngle}° bank at ${a.maxSpeed.toFixed(1)} m/s` };
}

const LOITER_CMDS = new Set([17, 18, 19, 31]);
const NO_TURN_CMDS = new Set([0, 21, 22, 84, 85]);

/**
 * Circles the aircraft can fly outside the straight legs:
 *  - loiter waypoints (mission radius or WP_LOITER_RAD, never tighter than the turn radius)
 *  - turns at waypoints, flown after passing the waypoint: lateral excursion R·sinΔ (Δ ≤ 90°)
 *    or R·(1−cosΔ) (Δ > 90°), plus wind drift during the turn
 *  - the RTL loiter around home (RTL_RADIUS, or WP_LOITER_RAD when 0)
 */
export function turnDiscs(paths, inputs) {
  const a = inputs.aircraft;
  const f = inputs.flight;
  const out = [];
  if (a.type === 'multirotor') return { discs: out, loiterR: 0 };
  const R = turnRadius(inputs).radius;
  const v = Math.max(a.maxSpeed, 1);
  const loiterR = Math.max(f.loiterRadius || 0, R);
  for (const p of paths) {
    for (let i = 0; i < p.length; i++) {
      const b = p[i];
      if (b.ref === 'rtl') continue;
      if (LOITER_CMDS.has(b.cmd)) {
        out.push({ lat: b.lat, lon: b.lon, r: Math.max(b.loiterRadius || f.loiterRadius || 0, R), h: b.agl, kind: 'loiter', label: `${b.label} (wp ${i})` });
        continue;
      }
      if (f.turnModel !== 'overfly' || i === 0 || i === p.length - 1 || NO_TURN_CMDS.has(b.cmd)) continue;
      // find neighbours at a different position
      let j = i - 1;
      while (j >= 0 && turf.distance([p[j].lon, p[j].lat], [b.lon, b.lat], { units: 'meters' }) < 1) j--;
      let k = i + 1;
      while (k < p.length && turf.distance([p[k].lon, p[k].lat], [b.lon, b.lat], { units: 'meters' }) < 1) k++;
      if (j < 0 || k >= p.length) continue;
      const b1 = turf.bearing([p[j].lon, p[j].lat], [b.lon, b.lat]);
      const b2 = turf.bearing([b.lon, b.lat], [p[k].lon, p[k].lat]);
      let d = Math.abs(((b2 - b1 + 540) % 360) - 180);
      if (d < 20) continue;
      const rad = (d * Math.PI) / 180;
      const excursion = R * (d <= 90 ? Math.sin(rad) : 1 - Math.cos(rad)) + f.wind * ((rad * R) / v);
      out.push({ lat: b.lat, lon: b.lon, r: excursion, h: b.agl, kind: 'turn', angle: d, label: `Turn ${d.toFixed(0)}° at wp ${i}` });
    }
  }
  return { discs: out, loiterR };
}

// --------------------------------------------------------------------------- geometry helpers

function lineFeature(path) {
  const coords = [];
  for (const w of path) {
    const c = [w.lon, w.lat];
    const l = coords[coords.length - 1];
    if (!l || l[0] !== c[0] || l[1] !== c[1]) coords.push(c);
  }
  if (coords.length === 1) return turf.point(coords[0]);
  return turf.lineString(coords);
}

function safeBuffer(feature, dist, steps = 16) {
  return turf.buffer(feature, Math.max(dist, 0.5), { units: 'meters', steps });
}

function unionAll(features) {
  const fs = features.filter(Boolean).flatMap((f) => (f.type === 'FeatureCollection' ? f.features : [f]));
  if (!fs.length) return null;
  if (fs.length === 1) return fs[0];
  return turf.union(turf.featureCollection(fs));
}

/** Buffer the flight paths and planned areas by a distance. */
function bufferBase(paths, areas, dist, discs = []) {
  const parts = [];
  for (const p of paths) if (p.length) parts.push(safeBuffer(lineFeature(p), dist));
  for (const a of areas) parts.push(safeBuffer(turf.polygon([a.ring]), dist));
  for (const c of discs) parts.push(discPoly(c, dist));
  return unionAll(parts);
}

function discPoly(c, dist) {
  return turf.circle([c.lon, c.lat], Math.max(c.r + dist, 0.5) / 1000, { units: 'kilometers', steps: 48 });
}

function rthHull(mission, paths) {
  const pts = [];
  for (const p of paths) for (const w of p) pts.push(turf.point([w.lon, w.lat]));
  for (const a of mission.areas) for (const c of a.ring) pts.push(turf.point(c));
  if (mission.home) pts.push(turf.point([mission.home.lon, mission.home.lat]));
  for (const r of mission.rally || []) pts.push(turf.point([r.lon, r.lat]));
  if (pts.length < 3) return null;
  return turf.convex(turf.featureCollection(pts));
}

// --------------------------------------------------------------------------- main entry

export function computeVolumes(mission, inputs, terrain = null) {
  const warnings = [];
  const res = resolveHeights(mission, inputs, terrain);
  warnings.push(...res.warnings);
  const paths = res.paths;

  // Planned heights
  const flightPts = paths.flat().filter((w) => w.ref !== 'rtl');
  let plannedMax = flightPts.length ? Math.max(...flightPts.map((w) => w.agl)) : 0;
  if (res.terrainProfile) plannedMax = Math.max(plannedMax, ...res.terrainProfile.map((s) => s.agl).filter(Number.isFinite));
  const areaHeights = mission.areas.map((a) => {
    if (a.ref === 'rel' || a.ref === 'agl') return a.alt;
    if (a.ref === 'amsl' && Number.isFinite(res.homeAmsl)) return a.alt - res.homeAmsl;
    return inputs.flight.defaultHeight;
  });
  if (areaHeights.length) plannedMax = Math.max(plannedMax, ...areaHeights);
  const autoMax = plannedMax;
  if (Number.isFinite(inputs.flight.heightOverride) && inputs.flight.heightOverride > 0) plannedMax = inputs.flight.heightOverride;
  if (plannedMax > 122.5) warnings.push(`Planned height ${plannedMax.toFixed(0)} m exceeds 122 m (400 ft) AGL. Above 400 ft the air risk class changes (AC 903-001 7.0) and an SFOC-RPAS is required.`);
  if (res.terrainProfile) {
    // Ignore takeoff and landing, where the aircraft is meant to be near the ground
    const airborne = res.terrainProfile.filter((s) => s.rel >= 5).map((s) => s.agl);
    const minClear = airborne.length ? Math.min(...airborne) : Infinity;
    if (minClear < 10) warnings.push(`Terrain clearance falls to ${minClear.toFixed(0)} m along the route. Check the profile.`);
  }

  // Flight Geography
  const tse = totalSystemError(inputs);
  const fgHalf = Math.max(tse.h, 0.5);
  const fgCeiling = plannedMax + tse.v;

  // Contingency volume
  const scenarios = contingencyScenarios(inputs, fgCeiling);
  const driving = scenarios.reduce((best, s) => (!best || s.distance > best.distance ? s : best), null);
  const cvBuffer = driving ? driving.distance : 0;
  if (!driving) warnings.push('No contingency procedures are enabled, so the contingency volume has zero width.');
  const reaction = inputs.cv.manual.on ? inputs.cv.manual.recognise + inputs.cv.manual.execute : inputs.cv.c2.on ? inputs.cv.c2.timeout : 0;
  const vClimb = reaction * inputs.aircraft.climbRate;
  const vBuffer = Math.max(inputs.cv.vMin, vClimb);
  const rthClimbs = inputs.flight.rthMode !== 'land';
  let cvCeiling = fgCeiling + vBuffer;
  const rtlCeiling = inputs.flight.rtlAlt + tse.v;
  let ceilingSource = 'Flight Geography ceiling + vertical contingency buffer';
  if (rthClimbs && rtlCeiling > cvCeiling) {
    cvCeiling = rtlCeiling;
    ceilingSource = 'RTL altitude + vertical total system error (AC 903-001 5.0(4)(b))';
  }

  // Ceilings expressed as height above takeoff (what ArduPilot's FENCE_ALT_MAX uses)
  const maxRel = flightPts.length ? Math.max(...flightPts.map((w) => w.rel)) : plannedMax;
  const fgCeilingRel = Math.max(maxRel, Number.isFinite(inputs.flight.heightOverride) && inputs.flight.heightOverride > 0 && !res.terrainProfile ? plannedMax : maxRel) + tse.v;
  let cvCeilingRel = fgCeilingRel + vBuffer;
  if (rthClimbs) cvCeilingRel = Math.max(cvCeilingRel, rtlCeiling);

  // Ground risk buffer (1:1 rule, AC 903-001 5.0(5))
  const g = inputs.grb;
  let grbHeight;
  let grbRule;
  const tenPct = tse.v > 0.1 * plannedMax;
  switch (g.basis) {
    case 'planned':
      grbHeight = plannedMax;
      grbRule = 'Planned maximum height AGL';
      break;
    case 'fg':
      grbHeight = fgCeiling;
      grbRule = 'Flight Geography maximum height';
      break;
    case 'cv':
      grbHeight = cvCeiling;
      grbRule = 'Contingency Volume ceiling (conservative)';
      break;
    default:
      grbHeight = tenPct ? fgCeiling : plannedMax;
      grbRule = tenPct
        ? 'Flight Geography maximum height – vertical error is more than 10% of planned height (AC 903-001 5.0(5)(b))'
        : 'Planned maximum height AGL (AC 903-001 5.0(5))';
  }
  if (g.includeRtl && rthClimbs && inputs.flight.rtlAlt > grbHeight) {
    grbHeight = inputs.flight.rtlAlt;
    grbRule += '; raised to RTL altitude because RTL climbs above it';
  }
  const ratio = Math.max(1, g.ratio || 1);
  if ((g.ratio || 1) < 1) warnings.push('Ground risk buffer ratio below 1:1 is not acceptable under AC 903-001; 1:1 was used.');
  const grbDist = ratio * grbHeight;

  // ---------------------------------------------------------------- geometry
  const steps = 16;
  const tr = turnRadius(inputs);
  const { discs: fgDiscs } = turnDiscs(paths, inputs);
  // RTL loiter around home (fixed-wing / VTOL), part of the contingency volume
  const cvDiscs = [...fgDiscs];
  if (inputs.aircraft.type !== 'multirotor' && rthClimbs && mission.home) {
    const r = Math.max(inputs.flight.rtlLoiterRadius > 0 ? inputs.flight.rtlLoiterRadius : inputs.flight.loiterRadius || 0, tr.radius);
    cvDiscs.push({ lat: mission.home.lat, lon: mission.home.lon, r, h: inputs.flight.rtlAlt, kind: 'rtl-loiter', label: 'RTL loiter at home' });
  }
  const fgPoly = bufferBase(paths, mission.areas, fgHalf, fgDiscs);
  const hull = rthClimbs && inputs.flight.rthMode === 'direct' ? rthHull(mission, paths) : null;
  let cvPoly = bufferBase(paths, mission.areas, fgHalf + cvBuffer, cvDiscs);
  if (hull) cvPoly = unionAll([cvPoly, safeBuffer(hull, fgHalf + cvBuffer, steps)]);

  let ovPoly;
  const segments = [];
  if (g.perSegment && paths.some((p) => p.length > 1)) {
    // AC 903-001 5.0(5)(a): buffer may follow the planned height of each segment
    const segHeight = (h) => {
      let hs = h;
      if (g.basis === 'fg' || (g.basis === 'auto' && tenPct)) hs += tse.v;
      if (g.basis === 'cv') hs += tse.v + vBuffer;
      return hs;
    };
    const groups = new Map();
    for (const p of paths) {
      for (let i = 1; i < p.length; i++) {
        const a = p[i - 1];
        const b = p[i];
        if (a.ref === 'rtl' || b.ref === 'rtl') continue;
        const hSeg = segHeight(Math.max(a.agl, b.agl));
        const dist = Math.ceil(ratio * Math.max(hSeg, 1));
        segments.push({ from: i - 1, to: i, height: hSeg, buffer: dist });
        if (!groups.has(dist)) groups.set(dist, []);
        groups.get(dist).push([[a.lon, a.lat], [b.lon, b.lat]]);
      }
    }
    const parts = [];
    for (const [dist, lines] of groups) parts.push(safeBuffer(turf.multiLineString(lines), fgHalf + cvBuffer + dist, steps));
    for (const a of mission.areas) parts.push(safeBuffer(turf.polygon([a.ring]), fgHalf + cvBuffer + grbDist, steps));
    for (const c of cvDiscs) parts.push(discPoly(c, fgHalf + cvBuffer + ratio * Math.max(c.kind === 'rtl-loiter' ? c.h : segHeight(c.h), 1)));
    if (hull) parts.push(safeBuffer(hull, fgHalf + cvBuffer + ratio * Math.max(inputs.flight.rtlAlt, 1), steps));
    // The ground risk buffer never ends inside the contingency volume
    parts.push(cvPoly);
    ovPoly = unionAll(parts);
  } else {
    ovPoly = bufferBase(paths, mission.areas, fgHalf + cvBuffer + grbDist, cvDiscs);
    if (hull) ovPoly = unionAll([ovPoly, safeBuffer(hull, fgHalf + cvBuffer + grbDist, steps)]);
  }

  // Adjacent area (AC 903-001 9.1): reachable in TERP at max performance
  let adj = null;
  if (inputs.adj.on) {
    const vg = inputs.aircraft.maxSpeed + inputs.flight.wind;
    const dist = inputs.adj.terp * vg;
    const base = bufferBase(paths, mission.areas, fgHalf + cvBuffer + grbDist + dist, cvDiscs);
    adj = { distance: dist, groundspeed: vg, poly: hull ? unionAll([base, safeBuffer(hull, fgHalf + cvBuffer + grbDist + dist, steps)]) : base };
  }

  const area = (f) => (f ? turf.area(f) : 0);

  // Route length
  let routeLength = 0;
  for (const p of paths) {
    const c = cumulative(p);
    routeLength += c[c.length - 1] || 0;
  }

  return {
    paths,
    terrainProfile: res.terrainProfile,
    terrainSource: res.terrainSource,
    homeAmsl: res.homeAmsl,
    plannedMax,
    autoMax,
    routeLength,
    tse,
    fg: { halfWidth: fgHalf, ceiling: fgCeiling, ceilingRel: fgCeilingRel, poly: fgPoly, area: area(fgPoly) },
    cv: {
      scenarios,
      driving,
      buffer: cvBuffer,
      vBuffer,
      ceiling: cvCeiling,
      ceilingRel: cvCeilingRel,
      ceilingSource,
      rthHull: hull,
      poly: cvPoly,
      area: area(cvPoly),
      totalHalfWidth: fgHalf + cvBuffer,
    },
    grb: { height: grbHeight, ratio, distance: grbDist, rule: grbRule, segments, perSegment: g.perSegment },
    ov: { poly: ovPoly, area: area(ovPoly), totalHalfWidth: fgHalf + cvBuffer + grbDist },
    adj,
    turns: { radius: tr.radius, source: tr.source, discs: cvDiscs },
    grc: intrinsicGrc(inputs.aircraft.weight, inputs.grc),
    warnings,
  };
}

// --------------------------------------------------------------------------- Table 1 – intrinsic GRC

export const GRC_ROWS = [
  { label: 'Controlled ground area', max: -1, values: [1, 1, 1, 1] },
  { label: 'Up to 5 ppl/km²', max: 5, values: [1, 2, 3, 4] },
  { label: 'Above 5 up to 25', max: 25, values: [3, 4, 5, 6] },
  { label: 'Above 25 up to 400', max: 400, values: [4, 5, 6, 7] },
  { label: 'Above 400 up to 1,000', max: 1000, values: [5, 6, 7, 8] },
  { label: 'Above 1,000 up to 4,000', max: 4000, values: [6, 7, 8, 9] },
  { label: 'Above 4,000 up to 10,000', max: 10000, values: [7, 8, 9, 10] },
  { label: 'Above 10,000', max: Infinity, values: [7, 9, null, null] },
];
export const WEIGHT_CLASSES = ['Up to 25 kg', 'Above 25 kg up to 150 kg', 'Above 150 kg up to 600 kg', 'Above 600 kg'];

export function weightClass(kg) {
  if (kg <= 25) return 0;
  if (kg <= 150) return 1;
  if (kg <= 600) return 2;
  return 3;
}

export function intrinsicGrc(weightKg, grc) {
  const col = weightClass(weightKg);
  const row = grc.controlled ? GRC_ROWS[0] : GRC_ROWS.slice(1).find((r) => grc.density <= r.max);
  const value = row.values[col];
  const final = value == null ? null : Math.max(1, value - (grc.vlos && !grc.controlled ? 1 : 0));
  return { column: col, weightClass: WEIGHT_CLASSES[col], row: row.label, intrinsic: value, final };
}
