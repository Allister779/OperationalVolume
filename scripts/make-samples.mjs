// Generates the Canadian example missions in samples/
import fs from 'node:fs';
import path from 'node:path';
const out = path.resolve(process.argv[2] || 'samples');
fs.mkdirSync(out, { recursive: true });

// 1. Mission Planner: multirotor bridge / tower inspection near Carp, Ontario
const home = [45.34880, -76.03620, 128.0];
const wps = [
  [22, 3, 0, 0, 40],
  [16, 3, 45.35020, -76.03410, 60],
  [16, 3, 45.35210, -76.03180, 90],
  [16, 3, 45.35390, -76.02870, 110],
  [16, 3, 45.35290, -76.02550, 110],
  [16, 3, 45.35050, -76.02690, 100],
  [16, 3, 45.34920, -76.03050, 80],
  [20, 3, 0, 0, 0],
];
let wpl = 'QGC WPL 110\r\n' + `0\t1\t0\t16\t0\t0\t0\t0\t${home[0]}\t${home[1]}\t${home[2]}\t1\r\n`;
wps.forEach((w, i) => { wpl += `${i + 1}\t0\t${w[1]}\t${w[0]}\t0\t0\t0\t0\t${w[2].toFixed(8)}\t${w[3].toFixed(8)}\t${w[4].toFixed(6)}\t1\r\n`; });
fs.writeFileSync(path.join(out, 'Carp-ON-inspection.waypoints'), wpl);

// 2. QGroundControl: survey of a quarter section near Saskatoon, Saskatchewan
const h2 = [52.07150, -106.81020, 505];
const poly = [[52.07300, -106.80800], [52.07300, -106.79600], [52.08020, -106.79600], [52.08020, -106.80800]];
const items = [{ AMSLAltAboveTerrain: null, Altitude: 60, AltitudeMode: 1, autoContinue: true, command: 22, doJumpId: 1, frame: 3, params: [0, 0, 0, null, 0, 0, 60], type: 'SimpleItem' }];
const transects = [];
let id = 2;
const nLines = 9;
for (let i = 0; i < nLines; i++) {
  const lon = -106.80780 + i * (0.01160 / (nLines - 1));
  const a = [52.07320, lon], b = [52.08000, lon];
  const pair = i % 2 ? [b, a] : [a, b];
  for (const p of pair) transects.push({ autoContinue: true, command: 16, doJumpId: id++, frame: 3, params: [0, 0, 0, null, p[0], p[1], 90], type: 'SimpleItem' });
}
items.push({
  TransectStyleComplexItem: { CameraCalc: { DistanceToSurface: 90, DistanceToSurfaceRelative: true }, Items: transects, Refly90Degrees: false, TurnAroundDistance: 10, VisualTransectPoints: [], version: 1 },
  angle: 0, complexItemType: 'survey', flyAlternateTransects: false, polygon: poly, type: 'ComplexItem', version: 5,
});
items.push({ autoContinue: true, command: 20, doJumpId: id++, frame: 2, params: [0, 0, 0, 0, 0, 0, 0], type: 'SimpleItem' });
const plan = {
  fileType: 'Plan', geoFence: { circles: [], polygons: [], version: 2 }, groundStation: 'QGroundControl',
  mission: { cruiseSpeed: 15, firmwareType: 3, globalPlanAltitudeMode: 1, hoverSpeed: 5, items, plannedHomePosition: h2, vehicleType: 2, version: 2 },
  rallyPoints: { points: [], version: 2 }, version: 1,
};
fs.writeFileSync(path.join(out, 'Saskatoon-SK-survey.plan'), JSON.stringify(plan, null, 4));

// 3. KML: fixed-wing pipeline patrol west of Cold Lake, Alberta, 300 ft AGL (91 m)
const route = [[-110.2050, 54.4150], [-110.2600, 54.4420], [-110.3400, 54.4510], [-110.4100, 54.4800], [-110.4700, 54.4950]];
const kml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Cold Lake AB pipeline patrol</name>
<Placemark><name>Takeoff</name><Point><coordinates>-110.2050,54.4150,0</coordinates></Point></Placemark>
<Placemark><name>Pipeline patrol route</name><LineString><altitudeMode>relativeToGround</altitudeMode><coordinates>
${route.map(([x, y]) => `${x},${y},91`).join(' ')}
</coordinates></LineString></Placemark></Document></kml>`;
fs.writeFileSync(path.join(out, 'ColdLake-AB-pipeline.kml'), kml);
console.log('samples written to', out);
