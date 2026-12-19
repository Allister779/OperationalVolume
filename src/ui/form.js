// Input form, generated from a schema so that unit conversion is handled in one place.

import { toSI, fromSI, unitFor, UNITS, KT, KMH, FPM } from '../lib/units.js';

export const AIRCRAFT_PRESETS = {
  'multirotor-small': {
    label: 'Multirotor ≤ 25 kg (generic)',
    aircraft: { name: 'Small multirotor', type: 'multirotor', weight: 7, maxSpeed: 15, climbRate: 5, descentRate: 3, decel: 4, bankAngle: 30 },
    flight: { rtlAlt: 30 },
    cv: { gnss: { holdTime: 5, descentRate: 1.5 }, failure: { mode: 'ballistic', descentRate: 5, carry: 0 }, c2: { timeout: 5 } },
  },
  'multirotor-large': {
    label: 'Multirotor 25–150 kg (generic)',
    aircraft: { name: 'Large multirotor', type: 'multirotor', weight: 60, maxSpeed: 18, climbRate: 4, descentRate: 2.5, decel: 3, bankAngle: 30 },
    flight: { rtlAlt: 40 },
    cv: { gnss: { holdTime: 5, descentRate: 1.5 }, failure: { mode: 'descent', descentRate: 6, carry: 10 }, c2: { timeout: 5 } },
  },
  'fixedwing-ac': {
    label: 'Fixed-wing 22 kg (AC 903-001 App. A example)',
    aircraft: { name: 'Fixed-wing (AC 903-001 App. A)', type: 'fixedwing', weight: 22, maxSpeed: 110 * KMH, climbRate: 1500 * FPM, descentRate: 500 * FPM, decel: 1, bankAngle: 30 },
    flight: { rtlAlt: 91, loiterRadius: 150, rtlLoiterRadius: null },
    cv: { gnss: { holdTime: 120, descentRate: 500 * FPM, imuDrift: 2 * KT }, failure: { mode: 'descent', descentRate: 1000 * FPM, carry: 200 }, c2: { timeout: 10 } },
  },
  vtol: {
    label: 'VTOL fixed-wing ≤ 25 kg (generic)',
    aircraft: { name: 'VTOL fixed-wing', type: 'vtol', weight: 12, maxSpeed: 25, climbRate: 3, descentRate: 2, decel: 2, bankAngle: 30 },
    flight: { rtlAlt: 60, loiterRadius: 80, rtlLoiterRadius: null },
    cv: { gnss: { holdTime: 10, descentRate: 1.5 }, failure: { mode: 'descent', descentRate: 5, carry: 30 }, c2: { timeout: 5 } },
  },
  custom: { label: 'Custom' },
};

// field: [path, label, qty|type, opts]
const S = (title, key, fields, opts = {}) => ({ title, key, fields, ...opts });

export const SCHEMA = [
  S('Aircraft', 'aircraft', [
    { path: 'aircraft.preset', label: 'Preset', type: 'select', options: Object.entries(AIRCRAFT_PRESETS).map(([v, p]) => [v, p.label]) },
    { path: 'aircraft.type', label: 'Aircraft type', type: 'select', options: [['multirotor', 'Multirotor / helicopter'], ['fixedwing', 'Fixed-wing'], ['vtol', 'VTOL fixed-wing']] },
    { path: 'aircraft.weight', label: 'Operating weight', qty: 'mass', step: 0.1, min: 0.25 },
    { path: 'aircraft.maxSpeed', label: 'Maximum airspeed', qty: 'speed', step: 1, min: 1 },
    { path: 'aircraft.climbRate', label: 'Maximum climb rate', qty: 'rate', step: 0.1, min: 0 },
    { path: 'aircraft.descentRate', label: 'Normal descent rate', qty: 'rate', step: 0.1, min: 0.1 },
    { path: 'aircraft.decel', label: 'Braking deceleration', qty: 'accel', step: 0.1, min: 0.1, show: (i) => i.aircraft.type !== 'fixedwing' },
    { path: 'aircraft.bankAngle', label: 'Maximum bank angle', qty: 'angle', step: 1, min: 5, max: 75, show: (i) => i.aircraft.type !== 'multirotor' },
    { path: 'aircraft.turnRadius', label: 'Turn radius (blank = from bank angle and airspeed)', qty: 'length', step: 1, min: 0, nullable: true, show: (i) => i.aircraft.type !== 'multirotor' },
  ]),
  S('Flight', 'flight', [
    { path: 'flight.wind', label: 'Worst-case wind', qty: 'speed', step: 1, min: 0, help: 'Use the forecast upper wind or the aircraft wind limit, whichever is higher.' },
    { path: 'flight.heightOverride', label: 'Planned max height AGL (blank = from mission)', qty: 'height', step: 1, min: 0, nullable: true },
    { path: 'flight.defaultHeight', label: 'Height for points without altitude', qty: 'height', step: 1, min: 0 },
    { path: 'flight.takeoffElev', label: 'Takeoff ground elevation ASL (blank = from terrain/mission)', qty: 'height', step: 1, nullable: true },
    { path: 'flight.rthMode', label: 'Return-to-home behaviour', type: 'select', options: [['direct', 'Climb, fly direct to home (RTL)'], ['route', 'Follow the route back (SmartRTL / route RTH)'], ['land', 'Land in place']] },
    { path: 'flight.rtlAlt', label: 'RTL altitude (RTL_ALT / RTL_ALTITUDE)', qty: 'height', step: 1, min: 0, show: (i) => i.flight.rthMode !== 'land' },
    { path: 'flight.loiterRadius', label: 'Loiter radius (WP_LOITER_RAD)', qty: 'length', step: 1, min: 0, show: (i) => i.aircraft.type !== 'multirotor', help: 'Used for loiter waypoints without their own radius. Never smaller than the turn radius.' },
    { path: 'flight.rtlLoiterRadius', label: 'RTL loiter radius (RTL_RADIUS, blank = loiter radius)', qty: 'length', step: 1, min: 0, nullable: true, show: (i) => i.aircraft.type !== 'multirotor' && i.flight.rthMode !== 'land' },
    {
      path: 'flight.turnModel',
      label: 'Turns at waypoints',
      type: 'select',
      options: [['overfly', 'Allow for turning after the waypoint (conservative)'], ['none', 'Ignore (aircraft turns inside the legs)']],
      show: (i) => i.aircraft.type !== 'multirotor',
    },
    { path: 'flight.useTerrain', label: 'Use terrain (DEM) when loaded', type: 'check' },
  ]),
  S(
    'Flight Geography',
    'fg',
    [
      { path: 'fg.combine', label: 'Combine errors', type: 'select', options: [['sum', 'Linear sum (conservative)'], ['rss', 'Root-sum-square']] },
      { heading: 'Horizontal' },
      { path: 'fg.h.pathDef', label: 'Path definition error', qty: 'length', step: 0.5, min: 0 },
      { path: 'fg.h.fte', label: 'Flight technical error', qty: 'length', step: 0.5, min: 0 },
      { path: 'fg.h.nav', label: 'Navigation (GNSS) accuracy', qty: 'length', step: 0.5, min: 0 },
      { path: 'fg.h.latency', label: 'Latency', qty: 'time', step: 0.1, min: 0 },
      { path: 'fg.h.margin', label: 'Additional margin', qty: 'length', step: 1, min: 0 },
      { heading: 'Vertical' },
      { path: 'fg.v.pathDef', label: 'Path definition (terrain data) error', qty: 'height', step: 0.5, min: 0 },
      { path: 'fg.v.fte', label: 'Flight technical error', qty: 'height', step: 0.5, min: 0 },
      { path: 'fg.v.alt', label: 'Altimetry accuracy', qty: 'height', step: 0.5, min: 0 },
      { path: 'fg.v.latency', label: 'Latency', qty: 'time', step: 0.1, min: 0 },
    ],
    { ref: 'AC 903-001 5.0(3)' }
  ),
  S(
    'Contingency Volume',
    'cv',
    [
      {
        group: 'cv.manual',
        title: 'Pilot manual takeover',
        ref: '5.0(4)(d)',
        fields: [
          { path: 'cv.manual.recognise', label: 'Time to recognise deviation', qty: 'time', step: 0.5, min: 0 },
          { path: 'cv.manual.execute', label: 'Time to take over', qty: 'time', step: 0.5, min: 0 },
        ],
      },
      {
        group: 'cv.c2',
        title: 'Loss of C2 link',
        ref: '5.0(4)(b)',
        fields: [{ path: 'cv.c2.timeout', label: 'Failsafe timeout (FS_GCS_TIMEOUT)', qty: 'time', step: 0.5, min: 0 }],
      },
      {
        group: 'cv.gnss',
        title: 'Loss of GNSS',
        ref: '5.0(4)(c)',
        fields: [
          { path: 'cv.gnss.holdTime', label: 'Time holding course before descent', qty: 'time', step: 1, min: 0 },
          { path: 'cv.gnss.descentRate', label: 'Descent rate to land', qty: 'rate', step: 0.1, min: 0.1 },
          { path: 'cv.gnss.imuDrift', label: 'IMU / dead-reckoning drift', qty: 'speed', step: 0.5, min: 0 },
        ],
      },
      {
        group: 'cv.failure',
        title: 'Power, IMU or flight termination',
        ref: 'App. A(2)(b)(iii)',
        fields: [
          { path: 'cv.failure.mode', label: 'Descent model', type: 'select', options: [['ballistic', 'Ballistic fall (no lift, no drag)'], ['descent', 'Parachute / spin / controlled descent']] },
          { path: 'cv.failure.descentRate', label: 'Descent rate', qty: 'rate', step: 0.5, min: 0.1, show: (i) => i.cv.failure.mode === 'descent' },
          { path: 'cv.failure.carry', label: 'Forward carry / spin radius', qty: 'length', step: 1, min: 0, show: (i) => i.cv.failure.mode === 'descent' },
        ],
      },
      {
        group: 'cv.custom',
        title: 'Operator-defined buffer',
        ref: 'Operator',
        fields: [{ path: 'cv.custom.distance', label: 'Buffer distance', qty: 'length', step: 1, min: 0 }],
      },
      { path: 'cv.vMin', label: 'Minimum vertical contingency buffer', qty: 'height', step: 1, min: 0 },
    ],
    { ref: 'AC 903-001 5.0(4)' }
  ),
  S(
    'Ground risk buffer',
    'grb',
    [
      { path: 'grb.ratio', label: 'Buffer ratio (minimum 1:1)', qty: 'ratio', step: 0.1, min: 1 },
      {
        path: 'grb.basis',
        label: 'Height used',
        type: 'select',
        options: [
          ['auto', 'AC rule (planned max, or FG max if vertical error > 10 %)'],
          ['planned', 'Planned maximum height AGL'],
          ['fg', 'Flight Geography maximum height'],
          ['cv', 'Contingency Volume ceiling (conservative)'],
        ],
      },
      { path: 'grb.perSegment', label: 'Vary buffer with each segment height (5.0(5)(a))', type: 'check' },
      { path: 'grb.includeRtl', label: 'Include RTL altitude if higher', type: 'check' },
    ],
    { ref: 'AC 903-001 5.0(5)' }
  ),
  S(
    'Adjacent area',
    'adj',
    [
      { path: 'adj.on', label: 'Show adjacent area', type: 'check' },
      { path: 'adj.terp', label: 'TERP (emergency response time)', qty: 'time', step: 10, min: 0, help: 'AC 903-001 allows 3 minutes (180 s) when no tested value exists.' },
    ],
    { ref: 'AC 903-001 9.1', closed: true }
  ),
];

export const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
export function set(obj, path, val) {
  const ks = path.split('.');
  let o = obj;
  for (let i = 0; i < ks.length - 1; i++) o = o[ks[i]] ??= {};
  o[ks.at(-1)] = val;
}

function displayValue(v, step) {
  const a = Math.abs(v);
  const d = a >= 100 ? 0 : a >= 1 ? Math.max(decimals(step), 1) : 3;
  return +v.toFixed(d);
}

function decimals(step) {
  const s = String(step);
  return s.includes('.') ? s.split('.')[1].length : 0;
}

/** Build the form. `onChange(path)` is called after every edit. */
export function renderForm(root, inputs, system, onChange, openState = {}) {
  root.innerHTML = '';
  for (const sec of SCHEMA) {
    const det = document.createElement('details');
    det.className = 'section';
    det.open = openState[sec.key] ?? !sec.closed;
    det.addEventListener('toggle', () => (openState[sec.key] = det.open));
    const sum = document.createElement('summary');
    sum.innerHTML = `<span>${sec.title}</span>${sec.ref ? `<span class="badge" title="Reference">${sec.ref.replace('AC 903-001 ', '')}</span>` : ''}`;
    det.appendChild(sum);
    const body = document.createElement('div');
    body.className = 'section-body';
    det.appendChild(body);
    for (const f of sec.fields) body.appendChild(renderField(f, inputs, system, onChange));
    root.appendChild(det);
  }
}

function renderField(f, inputs, system, onChange) {
  if (f.heading) {
    const h = document.createElement('div');
    h.className = 'hint';
    h.style.cssText = 'font-weight:600;text-transform:uppercase;letter-spacing:.05em;margin-top:4px';
    h.textContent = f.heading;
    return h;
  }
  if (f.group) {
    const box = document.createElement('div');
    const on = get(inputs, f.group + '.on');
    box.className = 'sub' + (on ? '' : ' off');
    const head = document.createElement('label');
    head.className = 'sub-head';
    head.innerHTML = `<input type="checkbox" ${on ? 'checked' : ''}/> <span>${f.title}</span><span class="ref">${f.ref}</span>`;
    head.querySelector('input').addEventListener('change', (e) => {
      set(inputs, f.group + '.on', e.target.checked);
      box.classList.toggle('off', !e.target.checked);
      onChange(f.group + '.on');
    });
    box.appendChild(head);
    for (const sf of f.fields) box.appendChild(renderField(sf, inputs, system, onChange));
    return box;
  }
  const wrap = document.createElement(f.type === 'check' || f.type === 'select' ? 'label' : 'div');
  if (f.show && !f.show(inputs)) {
    wrap.hidden = true;
  }
  const val = get(inputs, f.path);
  if (f.type === 'check') {
    wrap.className = 'check';
    wrap.innerHTML = `<input type="checkbox" ${val ? 'checked' : ''}/> <span>${f.label}</span>`;
    wrap.querySelector('input').addEventListener('change', (e) => {
      set(inputs, f.path, e.target.checked);
      onChange(f.path);
    });
  } else if (f.type === 'select') {
    wrap.className = 'field full';
    const sel = document.createElement('select');
    for (const [v, l] of f.options) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = l;
      if (v === val) o.selected = true;
      sel.appendChild(o);
    }
    sel.addEventListener('change', () => {
      set(inputs, f.path, sel.value);
      onChange(f.path);
    });
    wrap.innerHTML = `<span>${f.label}</span>`;
    wrap.appendChild(sel);
  } else {
    wrap.className = 'field';
    const unit = unitFor(f.qty, system, f.path);
    const choices = Object.keys(UNITS[f.qty] || {});
    const shown = val == null ? '' : displayValue(fromSI(val, f.qty, system, f.path), f.step);
    const unitHtml =
      choices.length > 1
        ? `<select class="unit-sel" title="Unit for this value">${choices.map((u) => `<option ${u === unit ? 'selected' : ''}>${u}</option>`).join('')}</select>`
        : `<span class="unit">${unit}</span>`;
    wrap.innerHTML = `<span>${f.label}</span><div class="inp"><input type="number" step="any" ${f.max != null ? `max="${f.max}"` : ''} value="${shown}"/>${unitHtml}</div>`;
    if (f.help) wrap.title = f.help;
    const input = wrap.querySelector('input');
    input.addEventListener('input', () => {
      if (input.value === '' && f.nullable) {
        set(inputs, f.path, null);
        onChange(f.path);
        return;
      }
      const v = parseFloat(input.value);
      if (!Number.isFinite(v)) return;
      let si = toSI(v, f.qty, system, f.path);
      if (f.min != null && si < f.min) si = f.min;
      set(inputs, f.path, si);
      onChange(f.path);
    });
    const sel = wrap.querySelector('.unit-sel');
    if (sel) {
      sel.addEventListener('change', () => {
        system.fields ??= {};
        system.fields[f.path] = sel.value;
        const cur = get(inputs, f.path);
        if (cur != null) input.value = displayValue(fromSI(cur, f.qty, system, f.path), f.step);
        onChange('units:' + f.path);
      });
    }
  }
  return wrap;
}

/** Apply a preset on top of the inputs (deep merge of the preset's objects). */
export function applyPreset(inputs, key) {
  const p = AIRCRAFT_PRESETS[key];
  inputs.aircraft.preset = key;
  if (!p || key === 'custom') return;
  const merge = (dst, src) => {
    for (const [k, v] of Object.entries(src)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) merge((dst[k] ??= {}), v);
      else dst[k] = v;
    }
  };
  merge(inputs, { aircraft: p.aircraft, flight: p.flight || {}, cv: p.cv || {} });
  inputs.aircraft.preset = key;
}
