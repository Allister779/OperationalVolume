// Terrain (DEM) sampling along the flight path.
//
// Two sources:
//   - NRCan Canadian Digital Elevation Model (CDEM) web service, online
//   - a local DEM file (GeoTIFF), offline – e.g. CDEM/HRDEM tiles from open.canada.ca or a
//     provincial DEM. Geographic, Web Mercator, UTM (NAD83, NAD83(CSRS), WGS84),
//     Canada Atlas Lambert and Alberta 10TM are understood.
//
// Both return { samples: [{ d, elev }], source } where d is the distance along path 0 (m).
// The sample points always include every waypoint, so waypoint ground elevations are exact.

import * as turf from '@turf/turf';
import proj4 from 'proj4';
import { fromArrayBuffer } from 'geotiff';
import { cumulative } from './calc.js';

/** Points along the path: every vertex plus evenly spaced fill points, in path order. */
export function samplePoints(path, maxPoints = 250, spacing = 25) {
  const cum = cumulative(path);
  const total = cum.at(-1) || 0;
  const fill = Math.max(0, Math.min(maxPoints - path.length, Math.ceil(total / spacing)));
  const ds = new Set(cum.map((d) => +d.toFixed(3)));
  for (let i = 1; i < fill; i++) ds.add(+((total * i) / fill).toFixed(3));
  const sorted = [...ds].sort((a, b) => a - b);
  return { total, points: sorted.map((d) => ({ d, ...positionAt(path, cum, d) })) };
}

function positionAt(path, cum, d) {
  for (let i = 1; i < path.length; i++) {
    if (d <= cum[i] + 1e-6) {
      const t = cum[i] === cum[i - 1] ? 0 : (d - cum[i - 1]) / (cum[i] - cum[i - 1]);
      return { lat: path[i - 1].lat + t * (path[i].lat - path[i - 1].lat), lon: path[i - 1].lon + t * (path[i].lon - path[i - 1].lon) };
    }
  }
  return { lat: path.at(-1).lat, lon: path.at(-1).lon };
}

// ------------------------------------------------------------------ NRCan CDEM (web service)

/**
 * `fetchProfile(wkt, steps)` performs the HTTP request (in the Electron main process).
 * Consecutive duplicate points (e.g. takeoff at home) are collapsed for the request and
 * expanded again afterwards.
 */
export async function cdemProfile(path, fetchProfile, fetchPoint) {
  const { total, points } = samplePoints(path, 250, 25);
  try {
    return await cdemViaProfile(points, total, fetchProfile);
  } catch (e) {
    if (!fetchPoint) throw e;
    // Fall back to one request per point (slower, but works if the profile service is down)
    const samples = [];
    const queue = points.slice(0, 200);
    const workers = Array.from({ length: 6 }, async () => {
      while (queue.length) {
        const p = queue.shift();
        try {
          const r = await fetchPoint(p.lat, p.lon);
          if (r && r.altitude != null) samples.push({ d: p.d, elev: r.altitude });
        } catch {
          /* skip point */
        }
      }
    });
    await Promise.all(workers);
    if (samples.length < 2) throw e;
    samples.sort((a, b) => a.d - b.d);
    return { samples, source: 'NRCan CDEM (web service)' };
  }
}

async function cdemViaProfile(points, total, fetchProfile) {
  const uniq = [];
  for (const p of points) {
    const l = uniq.at(-1);
    if (!l || Math.abs(l.d - p.d) > 0.5) uniq.push(p);
  }
  const wkt = `LINESTRING(${uniq.map((p) => `${p.lon.toFixed(6)} ${p.lat.toFixed(6)}`).join(', ')})`;
  const json = await fetchProfile(wkt, 0);
  if (!Array.isArray(json) || !json.length) throw new Error('No elevation data returned.');
  const samples = [];
  const vertices = json.filter((s) => s.vertex);
  if (vertices.length === uniq.length) {
    // Each requested point comes back flagged as a vertex: use its known distance along the path
    let vi = -1;
    let prevC = null;
    let sinceVertex = 0;
    const pending = [];
    for (const s of json) {
      const c = s.geometry?.coordinates;
      if (s.vertex) {
        vi++;
        const d1 = uniq[vi].d;
        // place interpolated points proportionally between the two vertices
        if (pending.length && vi > 0) {
          const d0 = uniq[vi - 1].d;
          const segLen = sinceVertex + (prevC && c ? turf.distance(prevC, c, { units: 'meters' }) : 0) || 1;
          for (const pt of pending) samples.push({ d: d0 + ((d1 - d0) * pt.along) / segLen, elev: pt.elev });
        }
        pending.length = 0;
        sinceVertex = 0;
        if (s.altitude != null) samples.push({ d: d1, elev: s.altitude });
      } else if (c && prevC) {
        sinceVertex += turf.distance(prevC, c, { units: 'meters' });
        if (s.altitude != null) pending.push({ along: sinceVertex, elev: s.altitude });
      }
      if (c) prevC = c;
    }
    samples.sort((a, b) => a.d - b.d);
  } else {
    // Otherwise accumulate distances between consecutive returned points (all lie on the path)
    let d = 0;
    let prev = null;
    for (const s of json) {
      const c = s.geometry?.coordinates;
      if (!c) continue;
      if (prev) d += turf.distance(prev, c, { units: 'meters' });
      prev = c;
      if (s.altitude != null) samples.push({ d, elev: s.altitude });
    }
    const k = total / (samples.at(-1)?.d || total || 1);
    samples.forEach((s) => (s.d *= k));
  }
  if (samples.length < 2) throw new Error('The elevation service has no data for this area (CDEM covers Canada only).');
  return { samples, source: 'NRCan CDEM (web service)' };
}

// ------------------------------------------------------------------ local GeoTIFF DEM

const GEOGRAPHIC = new Set([4326, 4269, 4617, 4140, 8237, 4167]);

function crsDef(code) {
  if (GEOGRAPHIC.has(code)) return '+proj=longlat +datum=WGS84 +no_defs';
  if (code === 3857 || code === 900913 || code === 3785) return 'EPSG:3857';
  if (code >= 32601 && code <= 32660) return `+proj=utm +zone=${code - 32600} +datum=WGS84 +units=m +no_defs`;
  if (code >= 32701 && code <= 32760) return `+proj=utm +zone=${code - 32700} +south +datum=WGS84 +units=m +no_defs`;
  if (code >= 26901 && code <= 26923) return `+proj=utm +zone=${code - 26900} +datum=NAD83 +units=m +no_defs`;
  // NAD83(CSRS) / UTM zones (treated as NAD83 – sub-metre difference)
  const csrs = { 3154: 7, 3155: 8, 3156: 9, 3157: 10, 2955: 11, 2956: 12, 2957: 13, 3158: 14, 3159: 15, 3160: 16, 2958: 17, 2959: 18, 2960: 19, 2961: 20, 2962: 21, 3761: 22 };
  if (csrs[code]) return `+proj=utm +zone=${csrs[code]} +ellps=GRS80 +towgs84=0,0,0 +units=m +no_defs`;
  if (code >= 22707 && code <= 22722) return `+proj=utm +zone=${code - 22700} +ellps=GRS80 +towgs84=0,0,0 +units=m +no_defs`;
  if (code === 3978 || code === 3979) return '+proj=lcc +lat_0=49 +lon_0=-95 +lat_1=49 +lat_2=77 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0 +units=m +no_defs';
  if (code === 3400 || code === 3402) return '+proj=tmerc +lat_0=0 +lon_0=-115 +k=0.9992 +x_0=500000 +y_0=0 +ellps=GRS80 +towgs84=0,0,0 +units=m +no_defs';
  if (code === 3401 || code === 3403) return '+proj=tmerc +lat_0=0 +lon_0=-115 +k=0.9992 +x_0=0 +y_0=0 +ellps=GRS80 +towgs84=0,0,0 +units=m +no_defs';
  return null;
}

/** Open a GeoTIFF DEM. Returns an object with `sample(lon, lat)` (async) and metadata. */
export async function openGeoTiffDem(buffer, name = 'DEM') {
  const ab = buffer instanceof ArrayBuffer ? buffer : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const tiff = await fromArrayBuffer(ab);
  const image = await tiff.getImage();
  const keys = image.getGeoKeys() || {};
  const code = keys.ProjectedCSTypeGeoKey || keys.GeographicTypeGeoKey;
  const def = code ? crsDef(code) : null;
  if (!def) {
    throw new Error(
      code
        ? `This DEM uses coordinate system EPSG:${code}, which isn't supported. Reproject it to WGS84 (EPSG:4326) or UTM and try again.`
        : 'This file has no coordinate system information. Use a GeoTIFF with georeferencing.'
    );
  }
  const toDem = def.startsWith('+proj=longlat') ? (lon, lat) => [lon, lat] : (lon, lat) => proj4('EPSG:4326', def, [lon, lat]);
  const [ox, oy] = image.getOrigin();
  const [rx, ry] = image.getResolution();
  const w = image.getWidth();
  const h = image.getHeight();
  const nd = image.getGDALNoData();
  const vFactor = keys.VerticalUnitsGeoKey === 9002 || keys.VerticalUnitsGeoKey === 9003 ? 0.3048 : 1;

  // Read the whole band for normal tile sizes; very large files are read point by point
  let full = null;
  if (w * h <= 60e6) full = (await image.readRasters({ samples: [0], interleave: true }));

  const valid = (v) => Number.isFinite(v) && v !== nd && v > -1000 && v < 9000;
  const pixel = async (x, y) => {
    if (x < 0 || y < 0 || x >= w || y >= h) return NaN;
    if (full) return full[y * w + x];
    const r = await image.readRasters({ window: [x, y, x + 1, y + 1], samples: [0], interleave: true });
    return r[0];
  };

  async function sample(lon, lat) {
    const [X, Y] = toDem(lon, lat);
    const fx = (X - ox) / rx - 0.5;
    const fy = (Y - oy) / ry - 0.5;
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const v = await Promise.all([pixel(x0, y0), pixel(x0 + 1, y0), pixel(x0, y0 + 1), pixel(x0 + 1, y0 + 1)]);
    const wts = [(1 - tx) * (1 - ty), tx * (1 - ty), (1 - tx) * ty, tx * ty];
    let sum = 0;
    let ws = 0;
    v.forEach((val, i) => {
      if (valid(val)) {
        sum += val * wts[i];
        ws += wts[i];
      }
    });
    return ws > 0 ? (sum / ws) * vFactor : NaN;
  }

  return { name, epsg: code, width: w, height: h, resolution: Math.abs(rx), sample };
}

export async function demProfile(path, dem) {
  const spacing = Math.max(5, Math.min(50, (dem.resolution > 1 ? dem.resolution : dem.resolution * 111000) || 25));
  const { points } = samplePoints(path, 1500, spacing);
  const samples = [];
  for (const p of points) {
    const elev = await dem.sample(p.lon, p.lat);
    if (Number.isFinite(elev)) samples.push({ d: p.d, elev });
  }
  if (samples.length < 2) throw new Error('The route is outside this DEM, or the DEM has no data under it.');
  const covered = samples.length / points.length;
  return { samples, source: `DEM file: ${dem.name}`, coverage: covered };
}
