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
