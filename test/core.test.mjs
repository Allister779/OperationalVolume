import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DOMParser } from '@xmldom/xmldom';
import { parseMissionFile } from '../src/lib/parsers.js';
import { computeVolumes, contingencyScenarios, defaultInputs, intrinsicGrc } from '../src/lib/calc.js';
import { toMissionPlannerFence, toQgcPlan, toKml, toKmz, simplifyForFence, polygonParts } from '../src/lib/exporters.js';
import { KT, NM, FT, FPM } from '../src/lib/units.js';

const load = (f) => parseMissionFile(f, fs.readFileSync('samples/' + f), DOMParser);

test('AC 903-001 Appendix A loss-of-GNSS example gives 1.17 NM', () => {
  const inp = defaultInputs();
  inp.aircraft.type = 'fixedwing';
  inp.flight.wind = 25 * KT;
  inp.cv = { ...inp.cv, manual: { on: false }, c2: { on: false }, failure: { on: false }, custom: { on: false },
    gnss: { on: true, holdTime: 120, imuDrift: 2 * KT, descentRate: 500 * FPM } };
  const s = contingencyScenarios(inp, 300 * FT);
  assert.equal(s.length, 1);
  assert.ok(Math.abs(s[0].distance / NM - 1.17) < 0.01, `got ${s[0].distance / NM}`);
});

test('AC example spin descent gives ~0.25 NM incl. 200 m circle', () => {
  const inp = defaultInputs();
  inp.flight.wind = 25 * KT;
  inp.cv = { ...inp.cv, manual: { on: false }, c2: { on: false }, gnss: { on: false }, custom: { on: false },
    failure: { on: true, mode: 'descent', descentRate: 1000 * FPM, carry: 200 } };
  const s = contingencyScenarios(inp, 300 * FT);
  // 18 s * 25 kt = 231 m; + 200 m circle = 431 m = 0.23 NM (AC rounds to 0.25 NM)
  assert.ok(Math.abs(s[0].distance - 431.5) < 2, `got ${s[0].distance}`);
});

test('Mission Planner sample parses with home and RTL', async () => {
  const m = await load('Carp-ON-inspection.waypoints');
  assert.equal(m.source, 'mission-planner');
  assert.equal(m.home.amsl, 128);
  assert.equal(m.paths[0][0].label, 'Home');
  assert.equal(m.paths[0].at(-2).ref, 'rtl');
  assert.equal(m.paths[0].at(-1).alt, 0);
});

test('QGC survey sample parses transects and polygon', async () => {
  const m = await load('Saskatoon-SK-survey.plan');
  assert.equal(m.areas.length, 1);
  assert.ok(m.paths[0].length > 18);
});

test('KML sample parses takeoff point and AGL route', async () => {
  const m = await load('ColdLake-AB-pipeline.kml');
  assert.equal(m.paths[0][0].ref, 'agl');
  assert.ok(m.home);
});

test('volumes nest: FG ⊂ CV ⊂ OV and 1:1 buffer', async () => {
  const m = await load('Carp-ON-inspection.waypoints');
  const inp = defaultInputs();
  const r = computeVolumes(m, inp);
  assert.equal(r.plannedMax, 110);
  assert.ok(r.fg.area < r.cv.area && r.cv.area < r.ov.area);
  assert.equal(r.grb.distance, 110);
  assert.ok(r.cv.ceiling > r.fg.ceiling);
  console.log('FG ±', r.fg.halfWidth.toFixed(1), 'CV +', r.cv.buffer.toFixed(0), r.cv.driving.name, 'GRB', r.grb.distance, 'OV km2', (r.ov.area / 1e6).toFixed(3));
});

test('per-segment buffer is not larger than uniform buffer', async () => {
  const m = await load('Carp-ON-inspection.waypoints');
  const inp = defaultInputs();
  const a = computeVolumes(m, inp);
  inp.grb.perSegment = true;
  const b = computeVolumes(m, inp);
  assert.ok(b.ov.area <= a.ov.area + 1);
  assert.ok(b.ov.area >= b.cv.area);
});

test('exports: MP fence, QGC plan, KML, KMZ', async () => {
  const m = await load('Saskatoon-SK-survey.plan');
  const r = computeVolumes(m, defaultInputs());
  const s = simplifyForFence(r.cv.poly, 70);
  assert.ok(s.vertices <= 70, `vertices ${s.vertices}`);
  const fence = toMissionPlannerFence(s.feature, { returnPoint: m.home, returnAlt: 30 });
  assert.match(fence, /^QGC WPL 110/);
  assert.match(fence, /\t5001\t/);
  assert.match(fence, /\t5000\t/);
  const plan = JSON.parse(toQgcPlan(s.feature, m, {}));
  assert.equal(plan.geoFence.polygons[0].inclusion, true);
  assert.ok(plan.mission.items.length >= 3);
  const kml = toKml(r, m, { layers: ['route', 'fg', 'cv', 'ov'] });
  assert.match(kml, /Contingency Volume/);
  const kmz = await toKmz(kml);
  assert.ok(kmz.length > 100);
  // round-trip the KML back through the importer
  const back = await parseMissionFile('x.kml', kml, DOMParser);
  assert.ok(back.areas.length >= 3);
});

test('simplified fence contains the original contingency volume', async () => {
  const turf = await import('@turf/turf');
  const m = await load('ColdLake-AB-pipeline.kml');
  const r = computeVolumes(m, defaultInputs());
  const s = simplifyForFence(r.cv.poly, 30);
  const outside = turf.difference(turf.featureCollection([r.cv.poly, s.feature]));
  const lost = outside ? turf.area(outside) : 0;
  assert.ok(lost < r.cv.area * 0.001, `area outside fence ${lost}`);
});

test('Table 1 GRC lookup', () => {
  assert.equal(intrinsicGrc(22, { density: 700, vlos: true, controlled: false }).final, 4);
  assert.equal(intrinsicGrc(22, { density: 3, vlos: false, controlled: false }).final, 1);
  assert.equal(intrinsicGrc(200, { density: 20000, vlos: false, controlled: false }).final, null);
});

test('QGC survey height comes from the survey, not the default', async () => {
  const m = await load('Saskatoon-SK-survey.plan');
  const r = computeVolumes(m, defaultInputs());
  assert.equal(r.plannedMax, 90);
});

test('terrain profile changes AGL heights and the ground risk buffer', async () => {
  const m = await load('Carp-ON-inspection.waypoints');
  const inp = defaultInputs();
  // Ground falls away by 40 m along the route: the aircraft ends up higher above ground
  const samples = Array.from({ length: 50 }, (_, i) => ({ d: i * 60, elev: 128 - i * (40 / 49) }));
  const flat = computeVolumes(m, inp);
  const hilly = computeVolumes(m, inp, { samples });
  assert.ok(hilly.plannedMax > flat.plannedMax + 10, `${hilly.plannedMax} vs ${flat.plannedMax}`);
  assert.ok(hilly.grb.distance > flat.grb.distance);
  assert.ok(hilly.terrainProfile.length === 50);
});

// ------------------------------------------------------------------ units

test('per-quantity units and per-field overrides', async () => {
  const { defaultPrefs, toSI, fromSI, fmtShort } = await import('../src/lib/units.js');
  const p = defaultPrefs('metric');
  assert.equal(p.speed, 'm/s');
  assert.equal(fromSI(10, 'speed', p), 10);
  p.fields = { 'flight.wind': 'kt' };
  assert.ok(Math.abs(fromSI(10, 'speed', p, 'flight.wind') - 19.438) < 0.01);
  assert.equal(fromSI(10, 'speed', p, 'aircraft.maxSpeed'), 10);
  assert.ok(Math.abs(toSI(1000, 'rate', { ...p, rate: 'ft/min' }) - 5.08) < 0.001);
  assert.equal(fmtShort(120, 'height', { ...p, height: 'ft' }), '394 ft');
  // legacy string still works
  assert.equal(fromSI(0.3048, 'height', 'aviation'), 1);
});

// ------------------------------------------------------------------ terrain

test('sample points include every waypoint', async () => {
  const { samplePoints } = await import('../src/lib/terrain.js');
  const m = await load('Carp-ON-inspection.waypoints');
  const { points } = samplePoints(m.paths[0], 250, 25);
  const { cumulative } = await import('../src/lib/calc.js');
  const cum = cumulative(m.paths[0]);
  for (const d of cum) assert.ok(points.some((p) => Math.abs(p.d - d) < 0.01), `missing vertex at ${d}`);
  assert.ok(points.length > 50 && points.length <= 250);
});

test('CDEM profile response is mapped to path distances (vertex mapping)', async () => {
  const { cdemProfile } = await import('../src/lib/terrain.js');
  const m = await load('Carp-ON-inspection.waypoints');
  const elevAt = (lon, lat) => 100 + (lon + 76.04) * 1000 + (lat - 45.34) * 500;
  const fake = async (wkt) => {
    const pts = wkt.replace(/^LINESTRING\(|\)$/g, '').split(', ').map((s) => s.split(' ').map(Number));
    const out = [];
    pts.forEach((c, i) => {
      out.push({ altitude: elevAt(...c), vertex: true, geometry: { type: 'Point', coordinates: c } });
      const n = pts[i + 1];
      if (n) {
        const mid = [(c[0] + n[0]) / 2, (c[1] + n[1]) / 2];
        out.push({ altitude: elevAt(...mid), vertex: false, geometry: { type: 'Point', coordinates: mid } });
      }
    });
    return out;
  };
  const t = await cdemProfile(m.paths[0], fake);
  const r = computeVolumes(m, defaultInputs(), t);
  const wp = r.paths[0][3];
  assert.ok(Math.abs(wp.ground - elevAt(wp.lon, wp.lat)) < 0.5, `ground ${wp.ground} vs ${elevAt(wp.lon, wp.lat)}`);
  assert.ok(Math.abs(wp.agl - (r.homeAmsl + wp.rel - wp.ground)) < 1e-6);
});

test('GeoTIFF DEM sampling (geographic, bilinear)', async () => {
  const { writeArrayBuffer } = await import('geotiff');
  const { openGeoTiffDem, demProfile } = await import('../src/lib/terrain.js');
  const W = 200, H = 200, x0 = -76.06, y0 = 45.36, res = 0.0002;
  const values = new Float32Array(W * H);
  for (let r = 0; r < H; r++) for (let c = 0; c < W; c++) values[r * W + c] = 100 + c * 0.5; // rises eastward
  const buf = writeArrayBuffer(values, {
    width: W, height: H, ModelPixelScale: [res, res, 0], ModelTiepoint: [0, 0, 0, x0, y0, 0],
    GeographicTypeGeoKey: 4326, GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 1, SampleFormat: [3], BitsPerSample: [32],
  });
  const dem = await openGeoTiffDem(buf, 'test.tif');
  const lon = x0 + 50.5 * res; // centre of column 50
  const e = await dem.sample(lon, 45.35);
  assert.ok(Math.abs(e - 125) < 0.01, `got ${e}`);
  const m = await load('Carp-ON-inspection.waypoints');
  const t = await demProfile(m.paths[0], dem);
  assert.ok(t.samples.length > 20);
  const r = computeVolumes(m, defaultInputs(), t);
  assert.ok(r.paths[0].every((w) => Number.isFinite(w.ground)));
});

// ------------------------------------------------------------------ fixed-wing turns

test('fixed-wing turn radius, waypoint turns and RTL loiter enlarge the volumes', async () => {
  const { turnRadius, turnDiscs } = await import('../src/lib/calc.js');
  const m = await parseMissionFile('t.waypoints', fs.readFileSync('test/fixtures/reversal.waypoints'), DOMParser);
  const inp = defaultInputs();
  const multi = computeVolumes(m, inp);
  inp.aircraft.type = 'fixedwing';
  inp.aircraft.maxSpeed = 25;
  inp.aircraft.bankAngle = 30;
  const R = turnRadius(inp).radius;
  assert.ok(Math.abs(R - (25 * 25) / (9.80665 * Math.tan(Math.PI / 6))) < 0.01);
  const { discs } = turnDiscs(m.paths.map((p) => p.map((w) => ({ ...w, agl: w.alt ?? 0 }))), inp);
  // the 35 m hop between two parallel legs gives two ~90° turns, each needing at least R
  const sharp = discs.filter((d) => d.kind === 'turn' && d.angle > 85);
  assert.equal(sharp.length, 2, JSON.stringify(discs.map((d) => [d.kind, d.angle])));
  for (const d of sharp) assert.ok(d.r >= R, `excursion ${d.r} vs R ${R}`);
  const loiter = discs.find((d) => d.kind === 'loiter');
  assert.equal(loiter.r, Math.max(200, R)); // mission radius 200 m
  const fw = computeVolumes(m, inp);
  assert.ok(fw.fg.area > multi.fg.area * 1.5, 'FG grows with turns and loiter');
  assert.ok(fw.turns.discs.some((d) => d.kind === 'rtl-loiter'));
  inp.aircraft.turnRadius = 300;
  assert.equal(turnRadius(inp).radius, 300);
});
