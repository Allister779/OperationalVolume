// Unit handling. Everything is stored internally in SI (m, m/s, s, kg).
// Two display systems are offered, both common in Canadian RPAS work:
//   metric   – m, km/h, m/s
//   aviation – ft, kt, ft/min, NM (as used in the CFS, NOTAMs and AC 903-001 examples)

export const FT = 0.3048;
export const NM = 1852;
export const KT = NM / 3600; // m/s
export const KMH = 1000 / 3600;
export const FPM = FT / 60;

export const QUANTITIES = {
  height: { metric: { u: 'm', f: 1 }, aviation: { u: 'ft', f: FT } },
  length: { metric: { u: 'm', f: 1 }, aviation: { u: 'ft', f: FT } },
  speed: { metric: { u: 'km/h', f: KMH }, aviation: { u: 'kt', f: KT } },
  rate: { metric: { u: 'm/s', f: 1 }, aviation: { u: 'ft/min', f: FPM } },
  accel: { metric: { u: 'm/s²', f: 1 }, aviation: { u: 'm/s²', f: 1 } },
  time: { metric: { u: 's', f: 1 }, aviation: { u: 's', f: 1 } },
  mass: { metric: { u: 'kg', f: 1 }, aviation: { u: 'kg', f: 1 } },
  angle: { metric: { u: '°', f: 1 }, aviation: { u: '°', f: 1 } },
  ratio: { metric: { u: ': 1', f: 1 }, aviation: { u: ': 1', f: 1 } },
  density: { metric: { u: 'ppl/km²', f: 1 }, aviation: { u: 'ppl/km²', f: 1 } },
};

export function toSI(value, qty, system) {
  const q = QUANTITIES[qty]?.[system];
  return q ? value * q.f : value;
}

export function fromSI(value, qty, system) {
  const q = QUANTITIES[qty]?.[system];
  return q ? value / q.f : value;
}

export function unitLabel(qty, system) {
  return QUANTITIES[qty]?.[system]?.u ?? '';
}

function round(v, digits) {
  const p = 10 ** digits;
  return Math.round(v * p) / p;
}

export function fmtNum(v, digits = 0) {
  if (!Number.isFinite(v)) return '–';
  return round(v, digits).toLocaleString('en-CA', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

/** Format a horizontal distance with the secondary unit in brackets. */
export function fmtDist(m, system) {
  if (!Number.isFinite(m)) return '–';
  if (system === 'aviation') {
    const ft = m / FT;
    const primary = ft >= 6076 ? `${fmtNum(m / NM, 2)} NM` : `${fmtNum(ft)} ft`;
    return `${primary} (${m >= 1000 ? fmtNum(m / 1000, 2) + ' km' : fmtNum(m) + ' m'})`;
  }
  const primary = m >= 1000 ? `${fmtNum(m / 1000, 2)} km` : `${fmtNum(m, m < 10 ? 1 : 0)} m`;
  return `${primary} (${m >= NM ? fmtNum(m / NM, 2) + ' NM' : fmtNum(m / FT) + ' ft'})`;
}

/** Format a height (AGL / above takeoff). */
export function fmtHeight(m, system) {
  if (!Number.isFinite(m)) return '–';
  return system === 'aviation' ? `${fmtNum(m / FT)} ft (${fmtNum(m)} m)` : `${fmtNum(m, m < 10 ? 1 : 0)} m (${fmtNum(m / FT)} ft)`;
}

export function fmtArea(m2) {
  if (!Number.isFinite(m2)) return '–';
  return m2 >= 1e6 ? `${fmtNum(m2 / 1e6, 2)} km²` : `${fmtNum(m2 / 1e4, 2)} ha`;
}

export function fmtShort(m, qty, system, digits = 0) {
  return `${fmtNum(fromSI(m, qty, system), digits)} ${unitLabel(qty, system)}`;
}
