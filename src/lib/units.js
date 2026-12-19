// Unit handling. Everything is stored internally in SI (m, m/s, s, kg).
//
// Display units are chosen per quantity (speed, height, ...) in a "prefs" object, and can be
// overridden for any single input field (prefs.fields[path]). Presets give a starting point.

export const FT = 0.3048;
export const NM = 1852;
export const KT = NM / 3600; // m/s
export const KMH = 1000 / 3600;
export const MPH = 0.44704;
export const FPM = FT / 60;
export const G0 = 9.80665;

/** Units offered for each quantity: id -> SI factor. */
export const UNITS = {
  speed: { 'm/s': 1, 'km/h': KMH, kt: KT, mph: MPH },
  height: { m: 1, ft: FT },
  length: { m: 1, ft: FT, km: 1000, NM: NM },
  rate: { 'm/s': 1, 'ft/min': FPM, 'ft/s': FT },
  accel: { 'm/s²': 1, g: G0 },
  time: { s: 1, min: 60 },
  mass: { kg: 1, lb: 0.45359237 },
  angle: { '°': 1 },
  ratio: { ': 1': 1 },
};

/** Distances in results can also scale automatically (m → km, ft → NM). */
export const DISTANCE_UNITS = {
  'auto-m': 'm / km (automatic)',
  'auto-ft': 'ft / NM (automatic)',
  m: 'm',
  km: 'km',
  ft: 'ft',
  NM: 'NM',
};

export const QUANTITY_LABELS = {
  speed: 'Speeds (airspeed, wind)',
  height: 'Heights and altitudes',
  length: 'Error and buffer inputs',
  distance: 'Distances in results',
  rate: 'Climb and descent rates',
  accel: 'Acceleration',
  time: 'Times',
  mass: 'Weight',
};

export const UNIT_PRESETS = {
  metric: { label: 'Metric (m, m/s)', speed: 'm/s', height: 'm', length: 'm', distance: 'auto-m', rate: 'm/s', accel: 'm/s²', time: 's', mass: 'kg' },
  'metric-kmh': { label: 'Metric (m, km/h)', speed: 'km/h', height: 'm', length: 'm', distance: 'auto-m', rate: 'm/s', accel: 'm/s²', time: 's', mass: 'kg' },
  aviation: { label: 'Aviation (ft, kt, NM)', speed: 'kt', height: 'ft', length: 'ft', distance: 'auto-ft', rate: 'ft/min', accel: 'm/s²', time: 's', mass: 'kg' },
};

export function defaultPrefs(preset = 'metric') {
  const { label, ...p } = UNIT_PRESETS[preset] || UNIT_PRESETS.metric;
  void label;
  return { ...p, fields: {} };
}

/** Accept the old 'metric' / 'aviation' strings as well as a prefs object. */
export function asPrefs(p) {
  if (!p) return defaultPrefs();
  if (typeof p === 'string') return defaultPrefs(p);
  return p;
}

/** The unit id used for a quantity (optionally for one input field). */
export function unitFor(qty, prefs, path) {
  const p = asPrefs(prefs);
  const table = UNITS[qty];
  if (!table) return '';
  const u = (path && p.fields?.[path]) || p[qty];
  return u in table ? u : Object.keys(table)[0];
}

export function toSI(value, qty, prefs, path) {
  const u = unitFor(qty, prefs, path);
  return UNITS[qty] ? value * UNITS[qty][u] : value;
}

export function fromSI(value, qty, prefs, path) {
  const u = unitFor(qty, prefs, path);
  return UNITS[qty] ? value / UNITS[qty][u] : value;
}

export function unitLabel(qty, prefs, path) {
  return unitFor(qty, prefs, path);
}

function round(v, digits) {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
}

export function fmtNum(v, digits = 0) {
  if (!Number.isFinite(v)) return '–';
  return round(v, digits).toLocaleString('en-CA', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

const isImperialLen = (u) => u === 'ft' || u === 'NM' || u === 'auto-ft';

function distPrimary(m, unit) {
  switch (unit) {
    case 'm':
      return `${fmtNum(m, m < 10 ? 1 : 0)} m`;
    case 'km':
      return `${fmtNum(m / 1000, 2)} km`;
    case 'ft':
      return `${fmtNum(m / FT)} ft`;
    case 'NM':
      return `${fmtNum(m / NM, 2)} NM`;
    case 'auto-ft':
      return m / FT >= 6076 ? `${fmtNum(m / NM, 2)} NM` : `${fmtNum(m / FT)} ft`;
    default:
      return m >= 1000 ? `${fmtNum(m / 1000, 2)} km` : `${fmtNum(m, m < 10 ? 1 : 0)} m`;
  }
}

/** Format a horizontal distance with the other system's unit in brackets. */
export function fmtDist(m, prefs) {
  if (!Number.isFinite(m)) return '–';
  const u = asPrefs(prefs).distance || 'auto-m';
  return `${distPrimary(m, u)} (${distPrimary(m, isImperialLen(u) ? 'auto-m' : 'auto-ft')})`;
}

/** Format a height (AGL / above takeoff) with the other unit in brackets. */
export function fmtHeight(m, prefs) {
  if (!Number.isFinite(m)) return '–';
  return unitFor('height', prefs) === 'ft' ? `${fmtNum(m / FT)} ft (${fmtNum(m)} m)` : `${fmtNum(m, m < 10 ? 1 : 0)} m (${fmtNum(m / FT)} ft)`;
}

export function fmtArea(m2) {
  if (!Number.isFinite(m2)) return '–';
  return m2 >= 1e6 ? `${fmtNum(m2 / 1e6, 2)} km²` : `${fmtNum(m2 / 1e4, 2)} ha`;
}

export function fmtShort(m, qty, prefs, digits = 0) {
  return `${fmtNum(fromSI(m, qty, prefs), digits)} ${unitLabel(qty, prefs)}`;
}

/** Axis unit for long distances in charts. */
export function chartDistUnit(prefs, maxM) {
  const u = asPrefs(prefs).distance || 'auto-m';
  if (u === 'ft') return { f: FT, u: 'ft', d: 0 };
  if (u === 'NM') return { f: NM, u: 'NM', d: 1 };
  if (u === 'm') return { f: 1, u: 'm', d: 0 };
  if (u === 'km') return { f: 1000, u: 'km', d: 1 };
  if (u === 'auto-ft') return maxM > 3 * NM ? { f: NM, u: 'NM', d: 1 } : { f: FT, u: 'ft', d: 0 };
  return maxM > 3000 ? { f: 1000, u: 'km', d: 1 } : { f: 1, u: 'm', d: 0 };
}
