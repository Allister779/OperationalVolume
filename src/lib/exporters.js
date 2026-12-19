// Export of volumes as ArduPilot geofences (Mission Planner / QGroundControl), KML/KMZ and GeoJSON.

import * as turf from '@turf/turf';
import JSZip from 'jszip';

const MAV_CMD_NAV_FENCE_RETURN_POINT = 5000;
const MAV_CMD_NAV_FENCE_POLYGON_VERTEX_INCLUSION = 5001;
const MAV_CMD_NAV_FENCE_POLYGON_VERTEX_EXCLUSION = 5002;

/** Split a Polygon/MultiPolygon feature into [{ outer:[[lon,lat]], holes:[[[lon,lat]]] }] with open rings. */
export function polygonParts(feature) {
  if (!feature) return [];
  const g = feature.geometry || feature;
  const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
  const open = (ring) => {
    const r = ring.slice();
    const a = r[0];
    const b = r[r.length - 1];
    if (r.length > 1 && a[0] === b[0] && a[1] === b[1]) r.pop();
    return r;
  };
  return polys.map((rings) => ({ outer: open(rings[0]), holes: rings.slice(1).map(open) }));
}

/**
 * Reduce vertex count for the autopilot (ArduPilot polygons hold at most 70 vertices).
 * The simplified ring is pushed outward by the simplification tolerance so that the fence
 * never cuts inside the volume it represents. Returns { feature, toleranceM, vertices }.
 */
export function simplifyForFence(feature, maxVertices = 70) {
  if (!feature) return { feature, toleranceM: 0, vertices: 0 };
  const count = (f) => polygonParts(f).reduce((m, p) => Math.max(m, p.outer.length, ...p.holes.map((h) => h.length)), 0);
  if (count(feature) <= maxVertices) return { feature, toleranceM: 0, vertices: count(feature) };
  const lat = turf.centroid(feature).geometry.coordinates[1];
  const mPerDeg = 111320 * Math.cos((lat * Math.PI) / 180);
  let tolM = 0.5;
  let simplified = feature;
  for (let i = 0; i < 40; i++) {
    simplified = turf.simplify(feature, { tolerance: tolM / mPerDeg, highQuality: true, mutate: false });
    if (count(simplified) <= maxVertices) break;
    tolM *= 1.4;
  }
  // Grow outward by the tolerance so the fence stays outside the true boundary,
  // then simplify the (rounded) result again with a fine tolerance to remove arc vertices.
  let grown = turf.buffer(simplified, tolM, { units: 'meters', steps: 1 });
  let finalTol = tolM * 0.2;
  let out = grown;
  for (let i = 0; i < 30; i++) {
    out = turf.simplify(grown, { tolerance: finalTol / mPerDeg, highQuality: true, mutate: false });
    if (count(out) <= maxVertices) break;
    finalTol *= 1.4;
  }
  return { feature: out, toleranceM: tolM + finalTol, vertices: count(out) };
}

const fmt = (v, d = 8) => Number(v).toFixed(d);

/**
 * ArduPilot fence as a Mission Planner / MAVProxy "QGC WPL 110" fence file
 * (MAV_MISSION_TYPE_FENCE items). Load in Mission Planner: Plan > GeoFence > Load from file.
 */
export function toMissionPlannerFence(feature, { returnPoint = null, returnAlt = 30 } = {}) {
  const lines = ['QGC WPL 110'];
  let seq = 0;
  const row = (frame, cmd, p1, lat, lon, alt) =>
    lines.push([seq++, 0, frame, cmd, fmt(p1, 6), fmt(0, 6), fmt(0, 6), fmt(0, 6), fmt(lat), fmt(lon), fmt(alt, 6), 1].join('\t'));
  for (const part of polygonParts(feature)) {
    for (const [lon, lat] of part.outer) row(0, MAV_CMD_NAV_FENCE_POLYGON_VERTEX_INCLUSION, part.outer.length, lat, lon, 0);
    for (const h of part.holes) for (const [lon, lat] of h) row(0, MAV_CMD_NAV_FENCE_POLYGON_VERTEX_EXCLUSION, h.length, lat, lon, 0);
  }
  if (returnPoint) row(3, MAV_CMD_NAV_FENCE_RETURN_POINT, 0, returnPoint.lat, returnPoint.lon, returnAlt);
  return lines.join('\r\n') + '\r\n';
}

function geoFenceSection(feature, returnPoint, returnAlt) {
  const polygons = [];
  for (const part of polygonParts(feature)) {
    polygons.push({ inclusion: true, polygon: part.outer.map(([lon, lat]) => [lat, lon]), version: 1 });
    for (const h of part.holes) polygons.push({ inclusion: false, polygon: h.map(([lon, lat]) => [lat, lon]), version: 1 });
  }
  const gf = { circles: [], polygons, version: 2 };
  if (returnPoint) gf.breachReturn = [returnPoint.lat, returnPoint.lon, returnAlt];
  return gf;
}

const VEHICLE_TYPE = { multirotor: 2, fixedwing: 1, vtol: 20 };

/**
 * QGroundControl .plan containing the fence. If the mission came from a QGC plan it is kept as-is;
 * Mission Planner missions are converted to QGC simple items so one file carries mission + fence.
 */
export function toQgcPlan(feature, mission, { includeMission = true, returnPoint = null, returnAlt = 30, aircraftType = 'multirotor', cruiseSpeed = 15 } = {}) {
  const geoFence = geoFenceSection(feature, returnPoint, returnAlt);
  if (includeMission && mission?.source === 'qgc' && mission.original) {
    const plan = JSON.parse(JSON.stringify(mission.original));
    plan.geoFence = geoFence;
    return JSON.stringify(plan, null, 4);
  }
  const home = mission?.home;
  const items = [];
  if (includeMission && mission?.source === 'mission-planner' && mission.original?.rows) {
    let id = 1;
    for (const r of mission.original.rows) {
      if (r.seq === 0) continue;
      items.push({
        AMSLAltAboveTerrain: null,
        Altitude: r.alt,
        AltitudeMode: r.frame === 10 ? 3 : r.frame === 0 ? 2 : 1,
        autoContinue: true,
        command: r.cmd,
        doJumpId: id++,
        frame: r.frame,
        params: [r.p[0], r.p[1], r.p[2], r.p[3], r.lat, r.lon, r.alt],
        type: 'SimpleItem',
      });
    }
  }
  const plan = {
    fileType: 'Plan',
    geoFence,
    groundStation: 'QGroundControl',
    mission: {
      cruiseSpeed,
      firmwareType: 3, // ArduPilot
      globalPlanAltitudeMode: 1,
      hoverSpeed: 5,
      items,
      plannedHomePosition: home ? [home.lat, home.lon, home.amsl ?? 0] : [0, 0, 0],
      vehicleType: VEHICLE_TYPE[aircraftType] ?? 2,
      version: 2,
    },
    rallyPoints: { points: (mission?.rally || []).map((r) => [r.lat, r.lon, returnAlt]), version: 2 },
    version: 1,
  };
  return JSON.stringify(plan, null, 4);
}

/** Suggested ArduPilot fence parameters (Mission Planner .param format). */
export function toFenceParams({ ceiling, margin = 2, action = 1 }) {
  return [
    '# ArduPilot fence parameters suggested by Operational Volume Calculator',
    '# Review before loading. FENCE_ALT_MAX is metres above home.',
    'FENCE_ENABLE,1',
    'FENCE_TYPE,5', // altitude max + polygon
    `FENCE_ACTION,${action}`,
    `FENCE_ALT_MAX,${Math.ceil(ceiling)}`,
    `FENCE_MARGIN,${margin}`,
    '',
  ].join('\r\n');
}

// ----------------------------------------------------------------------- KML / KMZ

const esc = (s) => String(s).replace(/[<>&'"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' })[c]);

// KML colours are aabbggrr
function kmlColor(hex, alpha) {
  const h = hex.replace('#', '');
  const a = Math.round(alpha * 255).toString(16).padStart(2, '0');
  return `${a}${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}`;
}

export const LAYER_STYLE = {
  route: { name: 'Planned route', color: '#2563eb' },
  fg: { name: 'Flight Geography', color: '#16a34a' },
  cv: { name: 'Contingency Volume', color: '#f59e0b' },
  ov: { name: 'Operational Volume (incl. ground risk buffer)', color: '#dc2626' },
  adj: { name: 'Adjacent area', color: '#7c3aed' },
};

function kmlPolygon(feature, { altitude = null } = {}) {
  const ring = (r) => {
    const closed = r.concat([r[0]]);
    return closed.map(([lon, lat]) => `${fmt(lon)},${fmt(lat)},${altitude == null ? 0 : altitude.toFixed(1)}`).join(' ');
  };
  const mode = altitude == null ? '<altitudeMode>clampToGround</altitudeMode>' : '<extrude>1</extrude><altitudeMode>relativeToGround</altitudeMode>';
  const polys = polygonParts(feature).map(
    (p) =>
      `<Polygon>${mode}<outerBoundaryIs><LinearRing><coordinates>${ring(p.outer)}</coordinates></LinearRing></outerBoundaryIs>` +
      p.holes.map((h) => `<innerBoundaryIs><LinearRing><coordinates>${ring(h)}</coordinates></LinearRing></innerBoundaryIs>`).join('') +
      '</Polygon>'
  );
  return polys.length > 1 ? `<MultiGeometry>${polys.join('')}</MultiGeometry>` : polys[0] || '';
}

/**
 * Build a KML document. `layers` chooses which volumes are written; `threeD` extrudes
 * the Flight Geography and Contingency Volume to their ceilings.
 */
export function toKml(result, mission, { layers = ['cv'], threeD = true, title = 'Operational Volume', description = '' } = {}) {
  const styles = Object.entries(LAYER_STYLE)
    .map(
      ([id, s]) =>
        `<Style id="${id}"><LineStyle><color>${kmlColor(s.color, 1)}</color><width>${id === 'route' ? 3 : 2}</width></LineStyle>` +
        `<PolyStyle><color>${kmlColor(s.color, id === 'route' ? 0 : 0.25)}</color></PolyStyle></Style>`
    )
    .join('');
  const parts = [];
  const placemark = (id, name, geom, desc = '') =>
    `<Placemark><name>${esc(name)}</name>${desc ? `<description>${esc(desc)}</description>` : ''}<styleUrl>#${id}</styleUrl>${geom}</Placemark>`;

  // Outer layers first so inner ones draw on top in Google Earth
  if (layers.includes('adj') && result.adj) parts.push(placemark('adj', LAYER_STYLE.adj.name, kmlPolygon(result.adj.poly), `Reachable in TERP: ${result.adj.distance.toFixed(0)} m beyond the operational volume`));
  if (layers.includes('ov')) parts.push(placemark('ov', LAYER_STYLE.ov.name, kmlPolygon(result.ov.poly), `Ground risk buffer ${result.grb.distance.toFixed(0)} m (${result.grb.ratio}:1)`));
  if (layers.includes('cv'))
    parts.push(placemark('cv', LAYER_STYLE.cv.name, kmlPolygon(result.cv.poly, { altitude: threeD ? result.cv.ceiling : null }), `Ceiling ${result.cv.ceiling.toFixed(0)} m above takeoff; horizontal buffer ${result.cv.buffer.toFixed(0)} m beyond flight geography`));
  if (layers.includes('fg'))
    parts.push(placemark('fg', LAYER_STYLE.fg.name, kmlPolygon(result.fg.poly, { altitude: threeD ? result.fg.ceiling : null }), `±${result.fg.halfWidth.toFixed(1)} m horizontal, ceiling ${result.fg.ceiling.toFixed(0)} m`));
  if (layers.includes('route')) {
    result.paths.forEach((p, i) => {
      const coords = p.map((w) => `${fmt(w.lon)},${fmt(w.lat)},${Math.max(0, w.agl ?? 0).toFixed(1)}`).join(' ');
      parts.push(placemark('route', result.paths.length > 1 ? `Route ${i + 1}` : 'Planned route', `<LineString><altitudeMode>relativeToGround</altitudeMode><coordinates>${coords}</coordinates></LineString>`));
    });
    if (mission?.home) parts.push(`<Placemark><name>Home / takeoff</name><Point><coordinates>${fmt(mission.home.lon)},${fmt(mission.home.lat)},0</coordinates></Point></Placemark>`);
  }
  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<kml xmlns="http://www.opengis.net/kml/2.2">\n<Document>' +
    `<name>${esc(title)}</name>` +
    (description ? `<description>${esc(description)}</description>` : '') +
    styles +
    parts.join('\n') +
    '</Document>\n</kml>\n'
  );
}

export async function toKmz(kmlText) {
  const zip = new JSZip();
  zip.file('doc.kml', kmlText);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export function toGeoJson(result) {
  const fc = [];
  const add = (f, props) => f && fc.push({ ...f, properties: { ...(f.properties || {}), ...props } });
  add(result.fg.poly, { layer: 'flight_geography', ceiling_m: result.fg.ceiling });
  add(result.cv.poly, { layer: 'contingency_volume', ceiling_m: result.cv.ceiling });
  add(result.ov.poly, { layer: 'operational_volume', ground_risk_buffer_m: result.grb.distance });
  if (result.adj) add(result.adj.poly, { layer: 'adjacent_area', distance_m: result.adj.distance });
  result.paths.forEach((p) => fc.push(turf.lineString(p.map((w) => [w.lon, w.lat, w.agl]), { layer: 'route' })));
  return JSON.stringify(turf.featureCollection(fc), null, 2);
}
