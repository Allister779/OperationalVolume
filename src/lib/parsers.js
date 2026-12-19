// Mission import: ArduPilot/Mission Planner WPL files, QGroundControl .plan, KML and KMZ.
//
// Every parser returns a normalized mission:
// {
//   name, source: 'mission-planner' | 'qgc' | 'kml',
//   home: { lat, lon, amsl|null } | null,
//   paths: [ [ { lat, lon, alt, ref, cmd, label } ] ],  // alt in metres, ref: 'rel' | 'agl' | 'amsl' | 'none'
//   areas: [ { ring: [[lon, lat], ...], alt, ref } ],   // planned areas, closed outer ring + height
//   rally: [ { lat, lon } ],
//   original: <raw parsed source, used to merge exports back into QGC plans>,
//   warnings: [string]
// }

import JSZip from 'jszip';

// MAVLink commands that place the vehicle at a position
export const NAV_COMMANDS = {
  16: 'Waypoint',
  17: 'Loiter unlimited',
  18: 'Loiter turns',
  19: 'Loiter time',
  20: 'Return to launch',
  21: 'Land',
  22: 'Takeoff',
  30: 'Continue and change alt',
  31: 'Loiter to alt',
  82: 'Spline waypoint',
  84: 'VTOL takeoff',
  85: 'VTOL land',
  94: 'Payload place',
};

// MAV_FRAME values -> altitude reference
function frameToRef(frame) {
  switch (Number(frame)) {
    case 0: // MAV_FRAME_GLOBAL
    case 5: // GLOBAL_INT
      return 'amsl';
    case 3: // GLOBAL_RELATIVE_ALT
    case 6: // GLOBAL_RELATIVE_ALT_INT
      return 'rel';
    case 10: // GLOBAL_TERRAIN_ALT
    case 11:
      return 'agl';
    default:
      return 'rel';
  }
}

const isZeroPos = (lat, lon) => Math.abs(lat) < 1e-7 && Math.abs(lon) < 1e-7;

/**
 * Turn a list of raw mission items (cmd, frame, lat, lon, alt) into a flight path.
 * Takeoff/land/RTL items without a position are resolved against the home point or the
 * previous position so the profile shows climbs and descents.
 */
function itemsToPath(items, home, warnings) {
  const path = [];
  let last = home ? { lat: home.lat, lon: home.lon } : null;
  if (home) path.push({ lat: home.lat, lon: home.lon, alt: 0, ref: 'rel', cmd: 0, label: 'Home' });

  for (const it of items) {
    const cmd = Number(it.cmd);
    if (!(cmd in NAV_COMMANDS)) continue;
    let { lat, lon } = it;
    let alt = Number(it.alt) || 0;
    const ref = frameToRef(it.frame);
    if (cmd === 20) {
      // RTL: return to home; altitude is resolved later from the RTL altitude input
      if (home) {
        path.push({ lat: home.lat, lon: home.lon, alt: null, ref: 'rtl', cmd, label: 'RTL' });
        path.push({ lat: home.lat, lon: home.lon, alt: 0, ref: 'rel', cmd: 21, label: 'RTL landing', rtlLand: true });
        last = { lat: home.lat, lon: home.lon };
      }
      continue;
    }
    if (isZeroPos(lat, lon)) {
      if (!last) {
        warnings.push(`Item ${it.seq ?? ''} (${NAV_COMMANDS[cmd]}) has no position and no home point is known; skipped.`);
        continue;
      }
      lat = last.lat;
      lon = last.lon;
    }
    if (cmd === 21 || cmd === 85) alt = 0; // land ends on the ground
    const pt = { lat, lon, alt, ref, cmd, label: NAV_COMMANDS[cmd] };
    // Loiter radius from the mission item (param3 for loiter unlim/turns/time, param2 for loiter-to-alt)
    if ([17, 18, 19, 31].includes(cmd) && it.p) {
      const r = Math.abs(Number(cmd === 31 ? it.p[1] : it.p[2]) || 0);
      if (r > 0) pt.loiterRadius = r;
    }
    path.push(pt);
    last = { lat, lon };
  }
  return path;
}

// ---------------------------------------------------------------- Mission Planner (QGC WPL 110)

export function parseWaypointsFile(text, name = 'Mission') {
  const warnings = [];
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length);
  if (!lines.length || !/^QGC WPL/i.test(lines[0])) {
    throw new Error('Not a Mission Planner waypoint file (missing "QGC WPL 110" header).');
  }
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const f = lines[i].split(/\t|\s+/);
    if (f.length < 12) continue;
    rows.push({
      seq: Number(f[0]),
      current: Number(f[1]),
      frame: Number(f[2]),
      cmd: Number(f[3]),
      p: [Number(f[4]), Number(f[5]), Number(f[6]), Number(f[7])],
      lat: Number(f[8]),
      lon: Number(f[9]),
      alt: Number(f[10]),
    });
  }
  if (!rows.length) throw new Error('The waypoint file contains no mission items.');

  // Row 0 is the home position (absolute altitude) in Mission Planner files
  let home = null;
  let items = rows;
  if (rows[0].seq === 0) {
    const h = rows[0];
    if (!isZeroPos(h.lat, h.lon)) home = { lat: h.lat, lon: h.lon, amsl: h.alt || null };
    items = rows.slice(1);
  }

  // Geofence / rally files loaded by mistake
  const fenceCmds = items.filter((r) => r.cmd >= 5000 && r.cmd <= 5004);
  const rally = items.filter((r) => r.cmd === 5100).map((r) => ({ lat: r.lat, lon: r.lon }));
  if (fenceCmds.length && fenceCmds.length === items.length) {
    throw new Error('This file is a geofence, not a mission. Import the mission (.waypoints) instead.');
  }

  const path = itemsToPath(items, home, warnings);
  if (!home && path.length) {
    warnings.push('No home position in file; the first waypoint is used as the takeoff point.');
    home = { lat: path[0].lat, lon: path[0].lon, amsl: null };
  }
  if (path.length < 2) throw new Error('The mission needs at least two positioned waypoints.');
  return { name, source: 'mission-planner', home, paths: [path], areas: [], rally, original: { rows }, warnings };
}

// ---------------------------------------------------------------- QGroundControl .plan

function qgcSimpleToItem(it) {
  const p = it.params || [];
  return { seq: it.doJumpId, cmd: it.command, frame: it.frame, lat: Number(p[4]), lon: Number(p[5]), alt: Number(p[6]), p: [p[0], p[1], p[2], p[3]] };
}

export function parseQgcPlan(text, name = 'Mission') {
  const warnings = [];
  let plan;
  try {
    plan = JSON.parse(text);
  } catch {
    throw new Error('The .plan file is not valid JSON.');
  }
  if (plan.fileType !== 'Plan' || !plan.mission) throw new Error('Not a QGroundControl plan file.');
  const m = plan.mission;
  let home = null;
  if (Array.isArray(m.plannedHomePosition) && !isZeroPos(m.plannedHomePosition[0], m.plannedHomePosition[1])) {
    home = { lat: m.plannedHomePosition[0], lon: m.plannedHomePosition[1], amsl: m.plannedHomePosition[2] ?? null };
  }
  const items = [];
  const areas = [];
  for (const it of m.items || []) {
    if (it.type === 'SimpleItem') {
      items.push(qgcSimpleToItem(it));
    } else if (it.type === 'ComplexItem') {
      const kind = it.complexItemType;
      const poly = it.polygon || it.polyline;
      const tsi = it.TransectStyleComplexItem;
      if (it.polygon && it.polygon.length >= 3) {
        const ring = it.polygon.map(([lat, lon]) => [lon, lat]);
        ring.push(ring[0]);
        const h = tsi?.CameraCalc?.DistanceToSurface;
        areas.push({ ring, alt: Number.isFinite(h) ? h : null, ref: Number.isFinite(h) ? (tsi?.CameraCalc?.DistanceToSurfaceRelative === false ? 'amsl' : 'rel') : 'none' });
      }
      if (tsi && Array.isArray(tsi.Items) && tsi.Items.length) {
        for (const s of tsi.Items) if (s.type === 'SimpleItem') items.push(qgcSimpleToItem(s));
      } else if (poly && poly.length) {
        // Older plan without generated items: fly the outline at the survey height
        const alt = tsi?.CameraCalc?.DistanceToSurface ?? it.altitude ?? 50;
        for (const [lat, lon] of poly) items.push({ cmd: 16, frame: 3, lat, lon, alt });
        warnings.push(`${kind} pattern has no generated transects; its outline was used as the path.`);
      } else {
        warnings.push(`Unsupported complex item "${kind}" skipped.`);
      }
    }
  }
  const rally = (plan.rallyPoints?.points || []).map(([lat, lon]) => ({ lat, lon }));
  const path = itemsToPath(items, home, warnings);
  if (!home && path.length) {
    warnings.push('No planned home position; the first waypoint is used as the takeoff point.');
    home = { lat: path[0].lat, lon: path[0].lon, amsl: null };
  }
  if (path.length < 2 && !areas.length) throw new Error('The plan needs at least two positioned waypoints.');
  return { name, source: 'qgc', home, paths: [path], areas, rally, original: plan, warnings };
}

// ---------------------------------------------------------------- KML / KMZ

function parseCoords(text) {
  return text
    .trim()
    .split(/\s+/)
    .map((t) => t.split(',').map(Number))
    .filter((c) => c.length >= 2 && Number.isFinite(c[0]) && Number.isFinite(c[1]));
}

function kmlAltRef(el) {
  const mode = textOf(el, 'altitudeMode') || textOf(el, 'gx:altitudeMode') || 'clampToGround';
  if (mode === 'absolute') return 'amsl';
  if (mode === 'relativeToGround' || mode === 'relativeToSeaFloor') return 'agl';
  return 'none';
}

function textOf(el, tag) {
  const n = el.getElementsByTagName(tag)[0];
  return n ? n.textContent.trim() : '';
}

/** Parse KML text. `DOMParserImpl` is injectable so the parser can run under Node tests. */
export function parseKml(text, name = 'Route', DOMParserImpl = globalThis.DOMParser) {
  const warnings = [];
  const doc = new DOMParserImpl().parseFromString(text, 'text/xml');
  const placemarks = Array.from(doc.getElementsByTagName('Placemark'));
  if (!placemarks.length) throw new Error('No placemarks found in KML.');
  const paths = [];
  const areas = [];
  const points = [];

  for (const pm of placemarks) {
    const pmName = textOf(pm, 'name');
    for (const ls of Array.from(pm.getElementsByTagName('LineString'))) {
      const ref = kmlAltRef(ls);
      const coords = parseCoords(textOf(ls, 'coordinates'));
      if (coords.length >= 2) {
        paths.push(
          coords.map(([lon, lat, alt], i) => ({
            lat,
            lon,
            alt: ref === 'none' ? null : alt ?? null,
            ref,
            cmd: 16,
            label: `${pmName || 'Line'} ${i + 1}`,
          }))
        );
      }
    }
    for (const pg of Array.from(pm.getElementsByTagName('Polygon'))) {
      const outer = pg.getElementsByTagName('outerBoundaryIs')[0] || pg;
      const ref = kmlAltRef(pg);
      const coords = parseCoords(textOf(outer, 'coordinates'));
      if (coords.length >= 3) {
        const ring = coords.map(([lon, lat]) => [lon, lat]);
        const a = ring[0];
        const b = ring[ring.length - 1];
        if (a[0] !== b[0] || a[1] !== b[1]) ring.push(a);
        const alts = coords.map((c) => c[2]).filter((v) => Number.isFinite(v) && v !== 0);
        const hasAlt = ref !== 'none' && alts.length > 0;
        areas.push({ ring, alt: hasAlt ? Math.max(...alts) : null, ref: hasAlt ? ref : 'none' });
      }
    }
    for (const pt of Array.from(pm.getElementsByTagName('Point'))) {
      const ref = kmlAltRef(pt);
      const c = parseCoords(textOf(pt, 'coordinates'))[0];
      if (c) points.push({ lat: c[1], lon: c[0], alt: ref === 'none' ? null : c[2] ?? null, ref, cmd: 16, label: pmName || `Point ${points.length + 1}` });
    }
    // Google Earth tracks
    for (const tr of Array.from(pm.getElementsByTagName('gx:Track'))) {
      const coords = Array.from(tr.getElementsByTagName('gx:coord')).map((n) => n.textContent.trim().split(/\s+/).map(Number));
      const ref = kmlAltRef(tr);
      if (coords.length >= 2) paths.push(coords.map(([lon, lat, alt], i) => ({ lat, lon, alt: ref === 'none' ? null : alt, ref, cmd: 16, label: `Track ${i + 1}` })));
    }
  }

  let home = null;
  if (!paths.length && points.length >= 2) {
    paths.push(points);
    warnings.push('No lines in KML; the placemark points were joined in file order to make the route.');
  } else if (points.length) {
    // A lone point named like home/takeoff/launch sets the takeoff location
    const h = points.find((p) => /home|takeoff|take-off|launch|départ|decollage|décollage/i.test(p.label));
    if (h) home = { lat: h.lat, lon: h.lon, amsl: h.ref === 'amsl' ? h.alt : null };
  }
  if (!paths.length && !areas.length) throw new Error('The KML contains no lines, polygons or usable points.');
  if (!home) {
    const first = paths[0]?.[0] || { lat: areas[0].ring[0][1], lon: areas[0].ring[0][0] };
    home = { lat: first.lat, lon: first.lon, amsl: null };
    warnings.push('No home/takeoff placemark found; the start of the route is used as the takeoff point.');
  }
  if (paths.some((p) => p.some((w) => w.ref === 'none'))) {
    warnings.push('Some KML coordinates are clamped to ground; the planned flight height is used for them.');
  }
  return { name, source: 'kml', home, paths, areas, rally: [], original: null, warnings };
}

export async function parseKmz(buffer, name = 'Route', DOMParserImpl = globalThis.DOMParser) {
  const zip = await JSZip.loadAsync(buffer);
  const kmlFile = zip.file('doc.kml') || zip.file(/\.kml$/i)[0];
  if (!kmlFile) throw new Error('No KML document found inside the KMZ.');
  return parseKml(await kmlFile.async('string'), name, DOMParserImpl);
}

/** Pick a parser from the file extension (and content sniffing for .txt). */
export async function parseMissionFile(fileName, data, DOMParserImpl = globalThis.DOMParser) {
  const base = fileName.replace(/^.*[\\/]/, '');
  const name = base.replace(/\.[^.]+$/, '');
  const ext = (base.match(/\.([^.]+)$/)?.[1] || '').toLowerCase();
  const asText = () => (typeof data === 'string' ? data : new TextDecoder().decode(data));
  if (ext === 'kmz') return parseKmz(data, name, DOMParserImpl);
  if (ext === 'kml') return parseKml(asText(), name, DOMParserImpl);
  if (ext === 'plan') return parseQgcPlan(asText(), name);
  const text = asText();
  if (/^\s*QGC WPL/i.test(text)) return parseWaypointsFile(text, name);
  if (/^\s*\{/.test(text)) return parseQgcPlan(text, name);
  if (/<kml/i.test(text)) return parseKml(text, name, DOMParserImpl);
  throw new Error(`Unrecognised file type ".${ext}". Use .waypoints, .txt, .plan, .kml or .kmz.`);
}
