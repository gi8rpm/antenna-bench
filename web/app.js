'use strict';

/* =====================================================================
   Antenna Bench front end. No dependencies: everything is drawn on canvas.
   Pure helpers and draw functions are exported at the bottom for tests.
   ===================================================================== */

const DEG = Math.PI / 180;
const DYN_RANGE_DB = 30;   // polar charts: three 10 dB rings
const MESH_RANGE_DB = 20;  // 3-D mesh: shorter range keeps lobe shapes readable
const INK = '#10242e';
const MUTED = '#566b77';
const RULE = '#c3cfd5';
const ACCENT = '#0b7a85';
const FONT_FAMILY = '"Segoe UI", system-ui, -apple-system, "Helvetica Neue", Arial, sans-serif';
const FONT = '12px ' + FONT_FAMILY;
const FONT_BOLD = 'bold 12px ' + FONT_FAMILY;

/* ---------------------------------------------------------------- helpers */

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

function niceStep(x) {
  const p = Math.pow(10, Math.floor(Math.log10(x)));
  const m = x / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

function decimalsForStep(step) {
  return Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
}

const COMPASS = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
function compass(bearing) {
  const b = ((bearing % 360) + 360) % 360;
  return COMPASS[Math.round(b / 22.5) % 16];
}

const STOPS = [[59, 111, 224], [139, 70, 201], [229, 25, 122]];
function lerpColor(t) {
  const x = clamp(t, 0, 1) * (STOPS.length - 1);
  const i = Math.min(STOPS.length - 2, Math.floor(x));
  const f = x - i;
  const c = STOPS[i].map((v, k) => Math.round(v + (STOPS[i + 1][k] - v) * f));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

function gainToT(g, gmax, range) {
  return clamp((g - (gmax - range)) / range, 0, 1);
}

/* x = east, y = north, z = up; theta from zenith, bearing clockwise from north */
function dirVec(thetaDeg, bearingDeg) {
  const t = thetaDeg * DEG, b = bearingDeg * DEG;
  return [Math.sin(t) * Math.sin(b), Math.sin(t) * Math.cos(b), Math.cos(t)];
}

/* Perspective projector. yaw/pitch in radians; pitch 0 = horizon, PI/2 = top-down. */
function makeProjector(view, W, H, target, fitRadius) {
  const cy = Math.cos(view.yaw), sy = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch), sp = Math.sin(view.pitch);
  const dist = fitRadius * 4;
  const scale = 0.5 * Math.min(W, H) / fitRadius * view.zoom;
  return function project(p) {
    const x = p[0] - target[0], y = p[1] - target[1], z = p[2] - target[2];
    const x1 = x * cy - y * sy;
    const y1 = x * sy + y * cy;
    const up = y1 * sp + z * cp;
    const depth = y1 * cp - z * sp;
    const s = dist / (dist + depth);
    return [W / 2 + scale * x1 * s, H / 2 - scale * up * s, depth];
  };
}

function formatZ(r, x) {
  return `${r.toFixed(1)} ${x < 0 ? '\u2212' : '+'} j${Math.abs(x).toFixed(1)} \u03a9`;
}

function formatFreq(f) {
  return f.toFixed(f < 30 ? 3 : 2);
}

function fmtValue(v, unit, step) {
  const s = Number(v).toFixed(decimalsForStep(step));
  if (unit === '\u00b0' || unit === '%') return s + unit;
  return unit ? `${s} ${unit}` : s;
}

/* Polar chart geometry. kind 'az': angle = compass bearing, north at the top.
   kind 'el': angle = elevation measured from the front horizon, counter-clockwise. */
function polarPoint(kind, cx, cy, r, angleDeg) {
  const a = angleDeg * DEG;
  return kind === 'az'
    ? [cx + r * Math.sin(a), cy - r * Math.cos(a)]
    : [cx + r * Math.cos(a), cy - r * Math.sin(a)];
}

function polarRadius(g, outer, R) {
  return R * clamp((g - (outer - DYN_RANGE_DB)) / DYN_RANGE_DB, 0, 1);
}

/* ---------------------------------------------------------------- garden */

const MAX_ANTENNAS = 6;
const MAX_OBJECTS = 20;
const POS_RANGE = 80;                       // metres either side of the origin
const Z0_CHOICES = [25, 50, 75, 100, 200, 300];

const OBJECT_SPECS = {
  house: {
    label: 'House',
    params: [
      { key: 'w', label: 'Width', unit: 'm', min: 4, max: 30, step: 0.5, default: 9 },
      { key: 'd', label: 'Depth', unit: 'm', min: 3, max: 20, step: 0.5, default: 6 },
      { key: 'h', label: 'Wall height', unit: 'm', min: 2, max: 12, step: 0.5, default: 5 },
      { key: 'roof', label: 'Roof rise', unit: 'm', min: 0, max: 8, step: 0.5, default: 2.5 },
      { key: 'rot', label: 'Rotation', unit: '°', min: 0, max: 359, step: 1, default: 0 },
    ],
  },
  tree: {
    label: 'Tree',
    params: [{ key: 'h', label: 'Height', unit: 'm', min: 2, max: 25, step: 0.5, default: 9 }],
  },
};
const POS_SPEC = { min: -POS_RANGE, max: POS_RANGE, step: 0.5, unit: 'm' };

function numIn(v, lo, hi, def) {
  return (typeof v === 'number' && Number.isFinite(v)) ? clamp(v, lo, hi) : def;
}

function rotPt(x, y, rotDeg) {            // clockwise from above, same as the solver
  const r = rotDeg * DEG, c = Math.cos(r), s = Math.sin(r);
  return [x * c + y * s, -x * s + y * c];
}

function defaultObject(type, x, y) {
  const o = { type, x, y };
  for (const p of OBJECT_SPECS[type].params) o[p.key] = p.default;
  return o;
}

/* ----------------------------------------------------------- custom antennas */

const MAX_CUSTOM_WIRES = 40;
const MAX_CUSTOM_POINTS = 40;       // per wire in a file or template; the editor splits them into straight wires
const MAX_CUSTOM_TOTAL = 160;
const COORD_LIMIT = 100;            // metres, each axis
const RADIUS_MM = [0.1, 25];
const MAX_WIRE_SEGMENTS = 100;
const NAME_MAX = 24;

const round3 = v => Math.round(v * 1000) / 1000 + 0;

/* A custom antenna is a list of straight wires {points: [[x,y,z],[x,y,z]], radius_mm?, segments?} and a
   source at a position (0 to 1) along one wire. Wires join where their ends share a point exactly. */
function defaultCustom(centreMhz) {
  const half = round3(0.95 * (299.792458 / centreMhz) / 4);
  return { wires: [{ points: [[-half, 0, 10], [half, 0, 10]] }], feed: { wire: 0, pos: 0.5 } };
}

function customWireLength(w) {
  let t = 0;
  for (let i = 1; i < w.points.length; i++) t += Math.hypot(...w.points[i].map((v, k) => v - w.points[i - 1][k]));
  return t;
}

/* The point `pos` (0 to 1) of the way along a wire. */
function polyAt(pts, pos) {
  const lens = [];
  let total = 0;
  for (let i = 1; i < pts.length; i++) { const l = Math.hypot(...pts[i].map((v, k) => v - pts[i - 1][k])); lens.push(l); total += l; }
  if (total < 1e-12) return pts[0].slice();
  let target = clamp(pos, 0, 1) * total;
  for (let i = 0; i < lens.length; i++) {
    if (target <= lens[i] || i === lens.length - 1) {
      const t = lens[i] ? clamp(target / lens[i], 0, 1) : 0;
      return pts[i].map((v, k) => v + t * (pts[i + 1][k] - v));
    }
    target -= lens[i];
  }
  return pts[0].slice();
}
function feedPoint(c) { return polyAt(c.wires[c.feed.wire].points, c.feed.pos); }

function fixFeed(c) {
  const wi = clamp(Math.round(Number.isFinite(c.feed.wire) ? c.feed.wire : 0), 0, c.wires.length - 1);
  const pos = Number.isFinite(c.feed.pos) ? clamp(c.feed.pos, 0, 1) : 0.5;
  c.feed = { wire: wi, pos: Math.round(pos * 10000) / 10000 };
}

/* Untrusted JSON -> a safe custom design made of straight wires, or null when it is unusable.
   Older designs (wires with several points, a feed at a point number) are split into straight wires. */
function sanitizeCustom(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.wires)) return null;
  const f = raw.feed && typeof raw.feed === 'object' ? raw.feed : {};
  const srcFeed = Math.round(numIn(f.wire, 0, Math.max(0, raw.wires.length - 1), 0));
  const wires = [];
  let feed = null, total = 0;
  raw.wires.slice(0, MAX_CUSTOM_WIRES).forEach((w, wi) => {
    if (!w || typeof w !== 'object' || !Array.isArray(w.points)) return;
    const pts = [];
    for (const p of w.points.slice(0, MAX_CUSTOM_POINTS)) {
      if (!Array.isArray(p) || p.length !== 3 || total + pts.length >= MAX_CUSTOM_TOTAL) continue;
      pts.push(p.map(v => round3(numIn(v, -COORD_LIMIT, COORD_LIMIT, 0))));
    }
    if (pts.length < 2 || wires.length >= MAX_CUSTOM_WIRES) return;
    total += pts.length;
    const r = Number(w.radius_mm);
    const radius = Number.isFinite(r) && w.radius_mm !== null && w.radius_mm !== '' ? clamp(r, RADIUS_MM[0], RADIUS_MM[1]) : undefined;
    const n = Number(w.segments);
    const segments = pts.length === 2 && Number.isInteger(n) && n >= 1 ? Math.min(n, MAX_WIRE_SEGMENTS) : undefined;
    const first = wires.length;
    for (let k = 0; k + 1 < pts.length && wires.length < MAX_CUSTOM_WIRES; k++) {
      const piece = { points: [pts[k], pts[k + 1]] };
      if (radius !== undefined) piece.radius_mm = radius;
      if (segments !== undefined) piece.segments = segments;
      wires.push(piece);
    }
    if (wi === srcFeed) {
      const lens = pts.slice(1).map((p, k) => Math.hypot(...p.map((v, j) => v - pts[k][j])));
      const sum = lens.reduce((x, y) => x + y, 0);
      if (f.point !== undefined && f.point !== null && !('pos' in f)) {            // an older design: a vertex
        const pi = clamp(Math.round(Number(f.point) || 0), 0, pts.length - 1);
        feed = pi === 0 ? { wire: first, pos: 0 } : { wire: first + pi - 1, pos: 1 };
      } else {
        let target = clamp(Number(f.pos), 0, 1) * sum, k = 0;
        if (!Number.isFinite(target)) target = 0.5 * sum;
        while (k < lens.length - 1 && target > lens[k]) { target -= lens[k]; k++; }
        feed = { wire: Math.min(first + k, wires.length - 1), pos: lens[k] ? clamp(target / lens[k], 0, 1) : 0 };
      }
    }
  });
  if (!wires.length) return null;
  const c = { wires, feed: feed || { wire: 0, pos: 0.5 } };
  fixFeed(c);
  return c;
}

function cloneCustom(c) { return JSON.parse(JSON.stringify(c)); }

function customAddWire(c) {
  if (c.wires.length >= MAX_CUSTOM_WIRES) return false;
  const top = Math.max(1, ...c.wires.flatMap(w => w.points.map(p => p[2])));
  const [x, y] = c.wires[0].points[0];
  const q = v => round3(clamp(v, -COORD_LIMIT, COORD_LIMIT));
  c.wires.push({ points: [[q(x), q(y + 2), top], [q(x + 3), q(y + 2), top]] });
  return true;
}

function customRemoveWire(c, wi) {
  if (c.wires.length <= 1 || wi < 0 || wi >= c.wires.length) return false;
  c.wires.splice(wi, 1);
  if (c.feed.wire === wi) c.feed = { wire: 0, pos: 0.5 };
  else if (c.feed.wire > wi) c.feed = { wire: c.feed.wire - 1, pos: c.feed.pos };
  fixFeed(c);
  return true;
}

/* Height of the lowest point, and a way to lift or lower the whole antenna. */
function customHeight(c) {
  let z = Infinity;
  for (const w of c.wires) for (const p of w.points) z = Math.min(z, p[2]);
  return z;
}
function customSetHeight(c, h) {
  const d = h - customHeight(c);
  for (const w of c.wires) w.points = w.points.map(p => [p[0], p[1], round3(clamp(p[2] + d, 0, COORD_LIMIT))]);
}

/* The points of a custom antenna as the solver will see them: scaled about the feed (and the lowest
   point's height), then turned by the rotation. Positions are relative to the antenna's own origin. */
function customTransform(cfg) {
  const c = cfg.custom;
  const f = feedPoint(c);
  const zmin = customHeight(c);
  const k = (cfg.params && Number.isFinite(cfg.params.scale_pct) ? cfg.params.scale_pct : 100) / 100;
  const rot = cfg.rotation || 0;
  return p => {
    const q = rotPt(f[0] + k * (p[0] - f[0]), f[1] + k * (p[1] - f[1]), rot);
    return [q[0], q[1], zmin + k * (p[2] - zmin)];
  };
}
function customVertices(cfg) {
  if (!cfg.custom) return [];
  const T = customTransform(cfg);
  return cfg.custom.wires.map(w => w.points.map(T));
}
function customFeedXYZ(cfg) { return customTransform(cfg)(feedPoint(cfg.custom)); }

function pointSegDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
  const t = l2 ? clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1) : 0;
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

/* Turn untrusted JSON (a saved file or localStorage) into a safe garden, or throw. */
function sanitizeGarden(raw, meta) {
  if (!raw || typeof raw !== 'object') throw new Error('This file is not a garden.');
  const ground = meta.grounds.some(g => g.id === raw.ground) ? raw.ground : 'average';
  const houseEffect = (meta.house_materials || []).some(m => m.id === raw.houseEffect) ? raw.houseEffect : (meta.default_house_material || 'typical');
  const antennas = [];
  for (const a of (Array.isArray(raw.antennas) ? raw.antennas : []).slice(0, MAX_ANTENNAS)) {
    if (!a || typeof a !== 'object' || !a.cfg || typeof a.cfg !== 'object') continue;
    const type = meta.antennas.find(t => t.id === a.cfg.antenna);
    if (!type) continue;
    const band = meta.bands.find(b => b.id === a.cfg.band) || meta.bands.find(b => b.id === '20m') || meta.bands[0];
    const given = (a.cfg.params && typeof a.cfg.params === 'object') ? a.cfg.params : {};
    const params = {};
    for (const p of type.params) params[p.key] = numIn(given[p.key], p.min, p.max, p.default);
    const cfg = {
      antenna: type.id, band: band.id,
      freq: numIn(a.cfg.freq, band.start, band.stop, band.centre),
      params,
      z0: Z0_CHOICES.includes(a.cfg.z0) ? a.cfg.z0 : 50,
      diameter: numIn(a.cfg.diameter, 0.5, 12, 2),
      rotation: numIn(a.cfg.rotation, 0, 359, 0),
    };
    const custom = sanitizeCustom(a.cfg.custom);
    if (custom) cfg.custom = custom;
    else if (type.id === 'custom') cfg.custom = defaultCustom(band.centre);
    if (typeof a.cfg.name === 'string' && a.cfg.name.trim()) cfg.name = a.cfg.name.trim().slice(0, NAME_MAX);
    antennas.push({
      cfg,
      x: numIn(a.x, -POS_RANGE, POS_RANGE, 0),
      y: numIn(a.y, -POS_RANGE, POS_RANGE, 0),
    });
  }
  if (!antennas.length) throw new Error('This garden has no antennas.');
  const objects = [];
  for (const o of (Array.isArray(raw.objects) ? raw.objects : []).slice(0, MAX_OBJECTS)) {
    if (!o || typeof o !== 'object' || !OBJECT_SPECS[o.type]) continue;
    const out = { type: o.type, x: numIn(o.x, -POS_RANGE, POS_RANGE, 0), y: numIn(o.y, -POS_RANGE, POS_RANGE, 0) };
    for (const p of OBJECT_SPECS[o.type].params) out[p.key] = numIn(o[p.key], p.min, p.max, p.default);
    objects.push(out);
  }
  return { ground, houseEffect, antennas, objects };
}

function serializeGarden(state) {
  return {
    app: 'antenna-bench', version: 1,
    ground: state.ground,
    houseEffect: state.houseEffect,
    antennas: state.antennas.map(a => ({ cfg: a.cfg, x: a.x, y: a.y })),
    objects: state.objects.map(o => {
      const out = { type: o.type, x: o.x, y: o.y };
      for (const p of OBJECT_SPECS[o.type].params) out[p.key] = o[p.key];
      return out;
    }),
  };
}

function defaultGardenRaw(meta) {
  const band = id => meta.bands.find(b => b.id === id);
  const cfg = (antenna, bandId, params, rotation = 0) => ({
    antenna, band: bandId, freq: band(bandId).centre, params, z0: 50, diameter: 2, rotation,
  });
  return {
    ground: 'average',
    antennas: [
      { cfg: cfg('yagi', '20m', { elements: 3, height_m: 12 }, 40), x: 9, y: 6 },
      { cfg: cfg('inverted_v', '40m', { apex_m: 12 }), x: -6, y: 18 },
      { cfg: cfg('vertical', '15m', {}), x: 14, y: -8 },
    ],
    objects: [
      { type: 'house', x: -8, y: -4, w: 10, d: 6, h: 5, roof: 2.5, rot: 0 },
      { type: 'tree', x: -18, y: 6, h: 11 },
      { type: 'tree', x: 3, y: -12, h: 7 },
    ],
  };
}

/* ------------------------------------------------------------ scene prep */

/* Everything needed to draw one solved antenna at world position (ox, oy). */
function prepareAntenna(res, ox, oy) {
  const geo = res.geometry;
  const f = geo.feed;
  let ext = 1, topWire = 0;
  for (const w of geo.wires) {
    for (const p of w.points) {
      ext = Math.max(ext, Math.hypot(p[0] - f[0], p[1] - f[1], p[2] - f[2]));
      topWire = Math.max(topWire, p[2]);
    }
  }
  const rmax = Math.max(1.8 * ext, 0.45 * geo.wavelength_m, 3);
  const origin = [f[0] + ox, f[1] + oy, f[2]];
  const wires = geo.wires.map(w => w.points.map(p => [p[0] + ox, p[1] + oy, p[2]]));

  const P = res.pattern;
  const gmax = res.summary.gain_dbi;
  const verts = [], tv = [];
  const reach = new Array(P.bearing.length).fill(0);
  for (let i = 0; i < P.theta.length; i++) {
    const vr = [], tr = [];
    const sinT = Math.sin(P.theta[i] * DEG);
    for (let j = 0; j < P.bearing.length; j++) {
      const t = gainToT(P.gain_dbi[i][j], gmax, MESH_RANGE_DB);
      const d = dirVec(P.theta[i], P.bearing[j]);
      const r = rmax * t;
      vr.push([origin[0] + r * d[0], origin[1] + r * d[1], origin[2] + r * d[2]]);
      tr.push(t);
      reach[j] = Math.max(reach[j], r * sinT);
    }
    verts.push(vr);
    tv.push(tr);
  }
  // ground shadow of the pattern: furthest horizontal reach in each compass direction
  const footprint = [];
  for (let j = 0; j < P.bearing.length - 1; j++) {
    const b = P.bearing[j] * DEG;
    footprint.push([origin[0] + reach[j] * Math.sin(b), origin[1] + reach[j] * Math.cos(b), 0]);
  }

  // peak direction: the solver's refined values when it gives a take-off angle
  let peakTheta, peakBearing;
  if (res.summary.takeoff_deg !== null && res.summary.takeoff_deg !== undefined) {
    peakTheta = 90 - res.summary.takeoff_deg;
    peakBearing = res.summary.bearing_deg;
  } else {
    let bi = 0, bj = 0, bv = -Infinity;
    for (let i = 0; i < P.theta.length; i++) {
      for (let j = 0; j < P.bearing.length; j++) {
        if (P.gain_dbi[i][j] > bv) { bv = P.gain_dbi[i][j]; bi = i; bj = j; }
      }
    }
    peakTheta = P.theta[bi];
    peakBearing = P.bearing[bj];
  }
  const pd = dirVec(peakTheta, peakBearing);
  const peak = [origin[0] + rmax * pd[0], origin[1] + rmax * pd[1], origin[2] + rmax * pd[2]];
  return { origin, feed: [origin[0], origin[1], origin[2]], rmax, wires, verts, tv, peak, footprint, top: Math.max(topWire, origin[2] + rmax) };
}

function objectTop(o) { return o.type === 'house' ? o.h + o.roof : o.h; }
function objectRadius(o) { return o.type === 'house' ? Math.hypot(o.w, o.d) / 2 : o.h * 0.35; }

/* Size of the garden and where the camera looks, from everything in it. */
function sceneBounds(ants, objs) {
  let ext = 12, top = 8;
  for (const a of ants) {
    if (a.cfg && a.cfg.antenna === 'custom' && a.cfg.custom) {
      for (const w of customVertices(a.cfg)) {
        for (const p of w) { ext = Math.max(ext, Math.abs(p[0] + a.x), Math.abs(p[1] + a.y)); top = Math.max(top, p[2]); }
      }
    }
    if (!a.scene) continue;
    const s = a.scene;
    ext = Math.max(ext, Math.abs(s.origin[0]) + s.rmax, Math.abs(s.origin[1]) + s.rmax);
    for (const w of s.wires) for (const p of w) ext = Math.max(ext, Math.abs(p[0]), Math.abs(p[1]));
    top = Math.max(top, s.top);
  }
  for (const o of objs) {
    const r = objectRadius(o);
    ext = Math.max(ext, Math.abs(o.x) + r, Math.abs(o.y) + r);
    top = Math.max(top, objectTop(o));
  }
  const half = ext * 1.1;
  return { half, top, target: [0, 0, top * 0.3], fit: Math.max(half * 1.15, top * 0.85) };
}

function sceneProjector(st, W, H) {
  const bounds = sceneBounds(st.antennas, st.objects);
  return { bounds, proj: makeProjector(st.view, W, H, bounds.target, bounds.fit) };
}

/* Inverse of the projector for points on a horizontal plane (Newton iteration). */
function unprojectGround(proj, sx, sy, guess, z = 0) {
  let x = guess[0], y = guess[1];
  for (let it = 0; it < 40; it++) {
    const p = proj([x, y, z]);
    const fx = p[0] - sx, fy = p[1] - sy;
    if (Math.hypot(fx, fy) < 0.01) return [x, y];
    const h = 0.05;
    const px = proj([x + h, y, z]), py = proj([x, y + h, z]);
    const a = (px[0] - p[0]) / h, c = (px[1] - p[1]) / h;
    const b = (py[0] - p[0]) / h, d = (py[1] - p[1]) / h;
    const det = a * d - b * c;
    if (Math.abs(det) < 1e-9) return null;
    let dx = (d * fx - b * fy) / det, dy = (-c * fx + a * fy) / det;
    const m = Math.hypot(dx, dy);
    if (m > 50) { dx *= 50 / m; dy *= 50 / m; }
    x -= dx; y -= dy;
  }
  return null;
}

/* What can be clicked: per item, the screen points and segments that count as "on" it. */
function pickItems(st) {
  const items = [];
  for (const a of st.antennas) {
    const pts = [[a.x, a.y, 0]], segs = [];
    if (a.scene) {
      segs.push([[a.scene.origin[0], a.scene.origin[1], 0], a.scene.feed]);
      for (const w of a.scene.wires) for (let k = 0; k + 1 < w.length; k++) segs.push([w[k], w[k + 1]]);
    }
    items.push({ kind: 'antenna', id: a.id, pts, segs });
  }
  for (const o of st.objects) {
    const top = objectTop(o);
    items.push({ kind: 'object', id: o.id, pts: [[o.x, o.y, 0], [o.x, o.y, top / 2], [o.x, o.y, top]], segs: [] });
  }
  return items;
}

function pickTarget(items, proj, sx, sy, maxDist) {
  let best = null, bd = maxDist;
  for (const it of items) {
    let d = Infinity;
    for (const p of it.pts) { const q = proj(p); d = Math.min(d, Math.hypot(q[0] - sx, q[1] - sy)); }
    for (const [a, b] of it.segs) {
      const qa = proj(a), qb = proj(b);
      d = Math.min(d, pointSegDist(sx, sy, qa[0], qa[1], qb[0], qb[1]));
    }
    if (d < bd) { bd = d; best = it; }
  }
  return best;
}

/* ------------------------------------------------ house and tree geometry */

const WALL = [201, 212, 218], ROOF = [92, 112, 126], GLASS = [72, 100, 124];
const LEAF_A = [48, 124, 86], LEAF_B = [66, 150, 100], TRUNK = [122, 94, 72];
const LIGHT = (() => { const v = [-0.35, -0.5, 0.8]; const m = Math.hypot(...v); return v.map(x => x / m); })();

function faceNormal(pts) {
  const a = pts[0], b = pts[1], c = pts[2];
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const m = Math.hypot(...n) || 1;
  return n.map(x => x / m);
}

function shadeFace(color, pts) {
  const n = faceNormal(pts);
  const k = 0.6 + 0.4 * Math.max(0, n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]);
  return `rgb(${Math.round(color[0] * k)},${Math.round(color[1] * k)},${Math.round(color[2] * k)})`;
}

/* Faces are listed counter-clockwise as seen from outside, so the winding tells us which face the viewer sees. */
function houseFaces(o) {
  const a = o.w / 2, b = o.d / 2, h = o.h, r = o.roof;
  const T = p => { const q = rotPt(p[0], p[1], o.rot); return [q[0] + o.x, q[1] + o.y, p[2]]; };
  const mkf = (pts, color, deco) => ({ pts: pts.map(T), color, deco: (deco || []).map(d => ({ pts: d.pts.map(T), color: d.color })) });

  const windows = (y, sign) => {
    const out = [];
    if (h < 3) return out;
    const ww = Math.min(1.4, a * 0.35), z0 = 0.3 * h, z1 = 0.75 * h, off = 0.04 * sign;
    for (const x of [-a * 0.5, a * 0.5]) {
      const xs = sign < 0 ? [x - ww / 2, x + ww / 2] : [x + ww / 2, x - ww / 2];
      out.push({ pts: [[xs[0], y + off, z0], [xs[1], y + off, z0], [xs[1], y + off, z1], [xs[0], y + off, z1]], color: GLASS });
    }
    return out;
  };

  const faces = [
    mkf([[-a, -b, 0], [a, -b, 0], [a, -b, h], [-a, -b, h]], WALL, windows(-b, -1)),   // south wall
    mkf([[a, b, 0], [-a, b, 0], [-a, b, h], [a, b, h]], WALL, windows(b, 1)),         // north wall
    mkf([[a, -b, 0], [a, b, 0], [a, b, h], [a, -b, h]], WALL),                        // east wall
    mkf([[-a, b, 0], [-a, -b, 0], [-a, -b, h], [-a, b, h]], WALL),                    // west wall
  ];
  if (r > 0) {
    faces.push(
      mkf([[a, -b, h], [a, b, h], [a, 0, h + r]], WALL),                              // east gable
      mkf([[-a, b, h], [-a, -b, h], [-a, 0, h + r]], WALL),                           // west gable
      mkf([[-a, -b, h], [a, -b, h], [a, 0, h + r], [-a, 0, h + r]], ROOF),            // south slope
      mkf([[a, b, h], [-a, b, h], [-a, 0, h + r], [a, 0, h + r]], ROOF),              // north slope
    );
  } else {
    faces.push(mkf([[-a, -b, h], [a, -b, h], [a, b, h], [-a, b, h]], ROOF));          // flat roof
  }
  return faces;
}

function coneFaces(cx, cy, z0, radius, z1, color, sides = 10) {
  const out = [];
  for (let i = 0; i < sides; i++) {
    const p0 = i * 2 * Math.PI / sides, p1 = (i + 1) * 2 * Math.PI / sides;
    out.push({
      pts: [[cx + radius * Math.cos(p0), cy + radius * Math.sin(p0), z0],
            [cx + radius * Math.cos(p1), cy + radius * Math.sin(p1), z0],
            [cx, cy, z1]],
      color, deco: [],
    });
  }
  return out;
}

function treeFaces(o) {
  const H = o.h, R = 0.3 * H;
  return [
    ...coneFaces(o.x, o.y, 0, 0.05 * H, 0.25 * H, TRUNK, 6),
    ...coneFaces(o.x, o.y, 0.18 * H, R, 0.7 * H, LEAF_A),
    ...coneFaces(o.x, o.y, 0.5 * H, 0.72 * R, H, LEAF_B),
  ];
}

function objectFaces(o) { return o.type === 'house' ? houseFaces(o) : treeFaces(o); }

/* Back-face cull by screen winding (visible faces have negative area in y-down pixels), then sort far to near. */
function visibleFaces(faces, proj) {
  const out = [];
  for (const f of faces) {
    const q = f.pts.map(proj);
    let area = 0;
    for (let i = 0; i < q.length; i++) {
      const a = q[i], b = q[(i + 1) % q.length];
      area += a[0] * b[1] - b[0] * a[1];
    }
    if (area >= 0) continue;
    const depth = q.reduce((s, p) => s + p[2], 0) / q.length;
    out.push({ q, depth, fill: shadeFace(f.color, f.pts), deco: f.deco.map(d => ({ q: d.pts.map(proj), fill: shadeFace(d.color, d.pts) })) });
  }
  out.sort((a, b) => b.depth - a.depth);
  return out;
}

function objectOutline(o) {                      // ground outline for the selection ring
  if (o.type === 'tree') {
    const R = 0.3 * o.h * 1.3, pts = [];
    for (let i = 0; i < 24; i++) pts.push([o.x + R * Math.cos(i * Math.PI / 12), o.y + R * Math.sin(i * Math.PI / 12), 0.02]);
    return pts;
  }
  const a = o.w / 2 + 0.6, b = o.d / 2 + 0.6;
  return [[-a, -b], [a, -b], [a, b], [-a, b]].map(([x, y]) => {
    const q = rotPt(x, y, o.rot);
    return [q[0] + o.x, q[1] + o.y, 0.02];
  });
}

/* ---------------------------------------------------------------- drawing */

function halo(ctx, text, x, y) {
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(255,255,255,0.92)';
  ctx.strokeText(text, x, y);
  ctx.fillText(text, x, y);
}

function tracePoly(ctx, pts, proj) {
  ctx.beginPath();
  pts.forEach((p, k) => { const q = proj(p); if (k === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]); });
  ctx.closePath();
}

function drawPatternMesh(ctx, proj, sc, alpha) {
  const NB = 24;
  const buckets = Array.from({ length: NB }, () => []);
  const pv = sc.verts.map(row => row.map(proj));
  const nT = pv.length, nB = pv[0].length;
  const add = (i0, j0, i1, j1) => {
    const t = 0.5 * (sc.tv[i0][j0] + sc.tv[i1][j1]);
    buckets[Math.min(NB - 1, Math.floor(t * NB))].push(pv[i0][j0], pv[i1][j1]);
  };
  for (let i = 0; i < nT; i += 2) for (let j = 0; j < nB - 1; j++) add(i, j, i, j + 1);   // 6 degree rings
  for (let j = 0; j < nB - 1; j += 2) for (let i = 0; i < nT - 1; i++) add(i, j, i + 1, j); // 8 degree meridians
  ctx.lineWidth = 1;
  ctx.lineCap = 'round';
  ctx.globalAlpha = alpha;
  for (let b = 0; b < NB; b++) {
    const seg = buckets[b];
    if (!seg.length) continue;
    ctx.beginPath();
    for (let k = 0; k < seg.length; k += 2) {
      ctx.moveTo(seg[k][0], seg[k][1]);
      ctx.lineTo(seg[k + 1][0], seg[k + 1][1]);
    }
    ctx.strokeStyle = lerpColor((b + 0.5) / NB);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawScene(ctx, W, H, st) {
  ctx.clearRect(0, 0, W, H);
  ctx.font = FONT;
  const { proj, bounds } = sceneProjector(st, W, H);
  const G = bounds.half;
  const ants = st.antennas.filter(a => a.scene);

  // ground
  if (st.showGround) {
    if (st.hasGround) {
      tracePoly(ctx, [[-G, -G, 0], [G, -G, 0], [G, G, 0], [-G, G, 0]], proj);
      ctx.fillStyle = 'rgba(86,120,135,0.10)';
      ctx.fill();
    }
    const step = niceStep(G / 4);
    const n = Math.floor(G / step);
    ctx.beginPath();
    for (let k = -n; k <= n; k++) {
      const a = proj([k * step, -G, 0]), b = proj([k * step, G, 0]);
      const c = proj([-G, k * step, 0]), d = proj([G, k * step, 0]);
      ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]);
      ctx.moveTo(c[0], c[1]); ctx.lineTo(d[0], d[1]);
    }
    ctx.lineWidth = 1;
    ctx.strokeStyle = st.hasGround ? 'rgba(86,120,135,0.35)' : 'rgba(86,120,135,0.18)';
    ctx.stroke();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const [label, x, y] of [['N', 0, G * 1.08], ['E', G * 1.08, 0], ['S', 0, -G * 1.08], ['W', -G * 1.08, 0]]) {
      const p = proj([x, y, 0]);
      ctx.fillStyle = label === 'N' ? ACCENT : MUTED;
      ctx.font = label === 'N' ? FONT_BOLD : FONT;
      ctx.fillText(label, p[0], p[1]);
    }
    ctx.font = FONT;
  }

  // footprints: the shadow each pattern casts on the ground
  if (st.showFootprints && st.hasGround) {
    for (const a of ants) {
      const on = a.id === st.activeId;
      tracePoly(ctx, a.scene.footprint, proj);
      ctx.fillStyle = on ? 'rgba(139,70,201,0.20)' : 'rgba(139,70,201,0.11)';
      ctx.fill();
      ctx.lineWidth = on ? 1.5 : 1;
      ctx.strokeStyle = on ? 'rgba(139,70,201,0.75)' : 'rgba(139,70,201,0.4)';
      ctx.stroke();
    }
  }

  // houses and trees, far to near
  const faces = [];
  for (const o of st.objects) faces.push(...objectFaces(o));
  ctx.lineJoin = 'round';
  for (const f of visibleFaces(faces, proj)) {
    ctx.beginPath();
    f.q.forEach((p, k) => { if (k === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
    ctx.closePath();
    ctx.fillStyle = f.fill;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(16,36,46,0.38)';
    ctx.stroke();
    for (const d of f.deco) {
      ctx.beginPath();
      d.q.forEach((p, k) => { if (k === 0) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]); });
      ctx.closePath();
      ctx.fillStyle = d.fill;
      ctx.fill();
    }
  }

  // selection ring for a house or tree
  if (st.selObj) {
    const o = st.objects.find(x => x.id === st.selObj);
    if (o) {
      tracePoly(ctx, objectOutline(o), proj);
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 2;
      ctx.strokeStyle = ACCENT;
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // antennas: active one last so it sits on top
  const ordered = [...ants.filter(a => a.id !== st.activeId), ...ants.filter(a => a.id === st.activeId)];
  for (const a of ordered) {
    const on = a.id === st.activeId && !st.selObj;
    const sc = a.scene;
    if (st.hasGround && sc.feed[2] > 0.3) {                  // mast
      const p0 = proj([sc.origin[0], sc.origin[1], 0]), p1 = proj(sc.feed);
      ctx.beginPath();
      ctx.setLineDash([4, 4]);
      ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]);
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = 'rgba(86,107,119,0.8)';
      ctx.stroke();
      ctx.setLineDash([]);
    }
    if (on && st.hasGround) {                                // ring at the foot of the selected antenna
      const ring = [];
      for (let i = 0; i < 24; i++) ring.push([sc.origin[0] + 1.3 * Math.cos(i * Math.PI / 12), sc.origin[1] + 1.3 * Math.sin(i * Math.PI / 12), 0.02]);
      tracePoly(ctx, ring, proj);
      ctx.lineWidth = 2;
      ctx.strokeStyle = ACCENT;
      ctx.stroke();
    }
    if (st.showPattern) drawPatternMesh(ctx, proj, sc, a.id === st.activeId ? 0.88 : 0.5);

    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.lineWidth = a.id === st.activeId ? 3 : 2.4;
    ctx.strokeStyle = a.id === st.activeId ? INK : '#34505e';
    for (const w of sc.wires) {
      ctx.beginPath();
      w.forEach((p, k) => { const q = proj(p); if (k === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]); });
      ctx.stroke();
    }
    const fp = proj(sc.feed);
    ctx.beginPath();
    ctx.arc(fp[0], fp[1], 4.5, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = ACCENT;
    ctx.stroke();
  }

  // the points of the custom antenna being edited (also shown while it cannot be solved)
  const editing = st.selObj ? null : st.antennas.find(a => a.id === st.activeId);
  if (editing && editing.cfg && editing.cfg.antenna === 'custom' && editing.cfg.custom) {
    const verts = customVertices(editing.cfg);
    const at = p => proj([p[0] + editing.x, p[1] + editing.y, p[2]]);
    if (!editing.scene) {
      ctx.setLineDash([5, 4]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = ACCENT;
      for (const w of verts) {
        ctx.beginPath();
        w.forEach((p, k) => { const q = at(p); if (k === 0) ctx.moveTo(q[0], q[1]); else ctx.lineTo(q[0], q[1]); });
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    verts.forEach(w => w.forEach(p => {
      const q = at(p);
      ctx.beginPath();
      ctx.arc(q[0], q[1], 3.5, 0, Math.PI * 2);
      ctx.fillStyle = '#fff';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = INK;
      ctx.stroke();
    }));
    const fq = at(customFeedXYZ(editing.cfg));
    ctx.beginPath();
    ctx.arc(fq[0], fq[1], 6, 0, Math.PI * 2);
    ctx.fillStyle = ACCENT;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.strokeStyle = '#fff';
    ctx.stroke();
  }

  // peak markers and labels on top of everything
  if (st.showPattern) {
    for (const a of ordered) {
      const sc = a.scene, s = a.result.summary, isActive = a.id === st.activeId;
      const p0 = proj(sc.origin), p1 = proj(sc.peak);
      ctx.beginPath();
      ctx.setLineDash([5, 4]);
      ctx.moveTo(p0[0], p0[1]); ctx.lineTo(p1[0], p1[1]);
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = lerpColor(1);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.arc(p1[0], p1[1], 4, 0, Math.PI * 2);
      ctx.fillStyle = lerpColor(1);
      ctx.fill();
      const gain = `${s.gain_dbi.toFixed(1)} dBi` + (isActive && s.takeoff_deg !== null ? ` at ${s.takeoff_deg.toFixed(0)}° up` : '');
      const text = a.label ? `${a.label}: ${gain}` : gain;
      ctx.font = isActive ? FONT_BOLD : FONT;
      ctx.fillStyle = INK;
      const right = p1[0] > W * 0.7;
      ctx.textAlign = right ? 'right' : 'left';
      ctx.textBaseline = 'bottom';
      halo(ctx, text, p1[0] + (right ? -8 : 8), p1[1] - 6);
    }
    ctx.font = FONT;
  }
}

function drawSwr(ctx, W, H, res, band) {
  ctx.clearRect(0, 0, W, H);
  ctx.font = FONT;
  const m = { l: 34, r: 10, t: 10, b: 22 };
  const pw = W - m.l - m.r, ph = H - m.t - m.b;
  const sw = res.sweep;
  const f0 = sw[0].f, f1 = sw[sw.length - 1].f;
  const best = Math.min(...sw.map(p => p.swr));
  const ymax = best > 3.5 ? 10 : 5;
  const X = f => m.l + (f - f0) / (f1 - f0) * pw;
  const Y = v => m.t + (ymax - clamp(v, 1, ymax)) / (ymax - 1) * ph;

  if (band) {
    const x0 = clamp(X(band.start), m.l, m.l + pw), x1 = clamp(X(band.stop), m.l, m.l + pw);
    ctx.fillStyle = 'rgba(11,122,133,0.10)';
    ctx.fillRect(x0, m.t, Math.max(0, x1 - x0), ph);
  }

  ctx.textBaseline = 'middle';
  ctx.textAlign = 'right';
  ctx.fillStyle = MUTED;
  ctx.strokeStyle = RULE;
  ctx.lineWidth = 1;
  const ticks = ymax === 10 ? [1, 2, 3, 5, 10] : [1, 1.5, 2, 3, 5];
  for (const v of ticks) {
    const y = Math.round(Y(v)) + 0.5;
    ctx.beginPath(); ctx.moveTo(m.l, y); ctx.lineTo(m.l + pw, y); ctx.stroke();
    ctx.fillText(String(v), m.l - 5, y);
  }
  // 2:1 reference
  ctx.setLineDash([4, 3]);
  ctx.strokeStyle = MUTED;
  ctx.beginPath(); ctx.moveTo(m.l, Y(2)); ctx.lineTo(m.l + pw, Y(2)); ctx.stroke();
  ctx.setLineDash([]);

  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  const nx = W < 280 ? 3 : 5;
  for (let k = 0; k < nx; k++) {
    const f = f0 + (f1 - f0) * k / (nx - 1);
    ctx.fillStyle = MUTED;
    ctx.fillText((f1 - f0) < 3 ? f.toFixed(2) : f.toFixed(1), clamp(X(f), m.l + 12, m.l + pw - 12), H - m.b + 6);
  }

  // curve
  ctx.beginPath();
  sw.forEach((p, k) => { const x = X(p.f), y = Y(p.swr); if (k === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y); });
  ctx.lineWidth = 2;
  ctx.strokeStyle = INK;
  ctx.lineJoin = 'round';
  ctx.stroke();

  // current frequency
  const fx = clamp(X(res.freq_mhz), m.l, m.l + pw);
  ctx.beginPath(); ctx.moveTo(fx, m.t); ctx.lineTo(fx, m.t + ph);
  ctx.lineWidth = 1.5; ctx.strokeStyle = ACCENT; ctx.stroke();
  ctx.beginPath(); ctx.arc(fx, Y(res.summary.swr), 4, 0, Math.PI * 2);
  ctx.fillStyle = ACCENT; ctx.fill();
}

/* spec: { kind, half, outer, series: [{pts: [[angleDeg, gainDb], ...], color, fill}] } */
function drawPolar(ctx, W, H, spec) {
  ctx.clearRect(0, 0, W, H);
  ctx.font = FONT;
  const half = !!spec.half;
  const cx = W / 2;
  const cy = half ? H - 18 : H / 2;
  const R = half ? Math.min(W / 2 - 14, H - 34) : Math.min(W, H) / 2 - 16;
  const a0 = half ? Math.PI : 0, a1 = Math.PI * 2;

  ctx.lineWidth = 1;
  ctx.strokeStyle = RULE;
  for (let k = 1; k <= 3; k++) {
    ctx.beginPath();
    ctx.arc(cx, cy, R * k / 3, half ? a0 : 0, half ? a1 : Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  if (spec.kind === 'az') {
    ctx.moveTo(cx, cy - R); ctx.lineTo(cx, cy + R);
    ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
  } else {
    ctx.moveTo(cx - R, cy); ctx.lineTo(cx + R, cy);
    ctx.moveTo(cx, cy - R); ctx.lineTo(cx, half ? cy : cy + R);
  }
  ctx.stroke();

  // ring labels (dBi), placed on the upper-right diagonal
  ctx.fillStyle = MUTED;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  for (let k = 1; k <= 3; k++) {
    const db = spec.outer - (3 - k) * 10;
    const p = spec.kind === 'az' ? polarPoint('az', cx, cy, R * k / 3, 40) : polarPoint('el', cx, cy, R * k / 3, 50);
    halo(ctx, String(db), p[0] + 2, p[1]);
  }

  // axis labels
  ctx.textAlign = 'center';
  ctx.fillStyle = INK;
  if (spec.kind === 'az') {
    ctx.textBaseline = 'top'; ctx.fillText('N', cx, 2);
    ctx.textBaseline = 'bottom'; ctx.fillText('S', cx, H - 2);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left'; ctx.fillText('W', 3, cy);
    ctx.textAlign = 'right'; ctx.fillText('E', W - 3, cy);
  } else {
    ctx.textBaseline = half ? 'bottom' : 'middle';
    ctx.textAlign = 'right'; ctx.fillText('front', W - 3, half ? H - 2 : cy);
    ctx.textAlign = 'left'; ctx.fillText('back', 3, half ? H - 2 : cy);
  }

  for (const s of spec.series) {
    if (!s.pts.length) continue;
    ctx.beginPath();
    if (spec.kind === 'el' && half) ctx.moveTo(cx, cy);
    s.pts.forEach(([ang, g], k) => {
      const p = polarPoint(spec.kind, cx, cy, polarRadius(g, spec.outer, R), ang);
      if (k === 0 && !(spec.kind === 'el' && half)) ctx.moveTo(p[0], p[1]); else ctx.lineTo(p[0], p[1]);
    });
    ctx.closePath();
    if (s.fill) { ctx.fillStyle = s.fill; ctx.fill(); }
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = s.color;
    ctx.stroke();
  }
}

function polarSpecs(res) {
  const outer = Math.ceil(res.summary.gain_dbi / 5) * 5;
  const az = res.cuts.azimuth;
  const el = res.cuts.elevation;
  const azSpec = {
    kind: 'az', half: false, outer,
    series: [{ pts: az.bearing.map((b, k) => [b, az.gain_dbi[k]]), color: ACCENT, fill: 'rgba(11,122,133,0.16)' }],
  };
  const pts = el.elevation.map((e, k) => [e, el.front[k]]);
  for (let k = el.elevation.length - 1; k >= 0; k--) pts.push([180 - el.elevation[k], el.back[k]]);
  const half = el.elevation[0] >= 0;
  const elSpec = { kind: 'el', half, outer, series: [{ pts, color: '#c4166a', fill: 'rgba(196,22,106,0.14)' }] };
  return { azSpec, elSpec };
}

/* =================================================================== app */

const STORAGE_KEY = 'antenna-bench-garden-v1';
const ADD_SPOTS = [[9, 6], [-6, 18], [14, -8], [-20, -12], [20, 18], [0, -20]];

function mk(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function initApp() {
  const $ = id => document.getElementById(id);
  const state = {
    meta: null, ground: 'average', houseEffect: 'typical',
    antennas: [], objects: [],
    activeId: 0, selObj: 0,                    // activeId: antenna shown in results; selObj: selected house/tree id or 0
    view: { yaw: -0.55, pitch: 0.5, zoom: 1 },
    showPattern: true, showFootprints: true, showGround: true,
  };
  let uid = 0;
  const els = { scene: $('scene'), swr: $('swr'), az: $('az'), el: $('el') };
  let refs = {};                               // live editor controls, so dragging can update the sliders

  const antById = id => state.antennas.find(a => a.id === id);
  const objById = id => state.objects.find(o => o.id === id);
  const active = () => antById(state.activeId);
  const bandOf = a => state.meta.bands.find(b => b.id === a.cfg.band);
  const typeOf = a => state.meta.antennas.find(t => t.id === a.cfg.antenna);
  const displayName = a => (a.cfg.name || typeOf(a).label);
  const labelOf = a => `${bandOf(a).label} ${displayName(a)}`;
  // Antennas with the same name get (2), (3) after it so they can be told apart everywhere.
  function refreshLabels() {
    const seen = {};
    for (const a of state.antennas) {
      const base = labelOf(a);
      seen[base] = (seen[base] || 0) + 1;
      a.label = seen[base] > 1 ? `${base} (${seen[base]})` : base;
    }
  }
  function uniqueName(base, exceptId) {
    const taken = new Set(state.antennas.filter(a => a.id !== exceptId).map(a => displayName(a).toLowerCase()));
    let name = base.slice(0, NAME_MAX), n = 1;
    while (taken.has(name.toLowerCase()) && n < 99) {
      n++;
      const tail = ` ${n}`;
      name = base.slice(0, NAME_MAX - tail.length) + tail;
    }
    return name;
  }

  function addAntenna(entry) {
    const a = { id: ++uid, cfg: entry.cfg, x: entry.x, y: entry.y, result: null, scene: null, error: null, seq: 0, ctrl: null, timer: null, pending: false };
    a.label = labelOf(a);
    state.antennas.push(a);
    refreshLabels();
    return a;
  }
  function addObject(entry) {
    const o = { id: ++uid, ...entry };
    state.objects.push(o);
    return o;
  }
  function loadGarden(g) {
    for (const a of state.antennas) { clearTimeout(a.timer); if (a.ctrl) a.ctrl.abort(); a.seq++; }
    state.antennas = []; state.objects = [];
    state.ground = g.ground;
    state.houseEffect = g.houseEffect;
    g.antennas.forEach(addAntenna);
    g.objects.forEach(addObject);
    state.activeId = state.antennas[0].id;
    state.selObj = 0;
  }

  /* ---- drawing ---- */
  function fitCanvas(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(canvas.clientWidth));
    const h = Math.max(1, Math.round(canvas.clientHeight));
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
  }
  function sceneState() {
    return {
      view: state.view, antennas: state.antennas, objects: state.objects,
      activeId: state.activeId, selObj: state.selObj,
      showPattern: state.showPattern, showFootprints: state.showFootprints, showGround: state.showGround,
      hasGround: state.ground !== 'free',
    };
  }
  function redrawScene() {
    if (!state.meta) return;
    const { ctx, w, h } = fitCanvas(els.scene);
    drawScene(ctx, w, h, sceneState());
  }
  function clearCanvas(c) {
    const { ctx, w, h } = fitCanvas(c);
    ctx.clearRect(0, 0, w, h);
  }
  function redrawCharts() {
    const a = active();
    if (!a || !a.result) { [els.swr, els.az, els.el].forEach(clearCanvas); return; }
    let c = fitCanvas(els.swr);
    drawSwr(c.ctx, c.w, c.h, a.result, bandOf(a));
    const { azSpec, elSpec } = polarSpecs(a.result);
    c = fitCanvas(els.az); drawPolar(c.ctx, c.w, c.h, azSpec);
    c = fitCanvas(els.el); drawPolar(c.ctx, c.w, c.h, elSpec);
  }

  /* ---- server calls ---- */
  function buildRequest(a) {
    const b = bandOf(a), c = a.cfg;
    return {
      antenna: c.antenna, params: c.params, custom: c.antenna === 'custom' ? c.custom : undefined,
      design_mhz: b.centre, freq_mhz: c.freq,
      sweep: { start: b.sweep_start, stop: b.sweep_stop, points: 21 },
      ground: state.ground, z0: c.z0, wire_radius_mm: c.diameter / 2, rotation_deg: c.rotation,
      ...housePart(a),
    };
  }
  /* Houses go to the solver relative to the antenna they are being solved for. */
  function housePart(a) {
    if (state.houseEffect === 'off' || !Number.isFinite(a.x) || !Number.isFinite(a.y)) return {};   // the designer tests an antenna on its own
    const houses = state.objects.filter(o => o.type === 'house').map(o => ({
      x: round3(o.x - a.x), y: round3(o.y - a.y), w: o.w, d: o.d, h: o.h, roof: o.roof, rot: o.rot,
    }));
    return houses.length ? { houses, house_material: state.houseEffect } : {};
  }
  const hasHouses = () => state.houseEffect !== 'off' && state.objects.some(o => o.type === 'house');
  function housesChanged(o) {                    // a house moved, resized, came or went: every antenna feels it
    if (o && o.type !== 'house') return;
    if (hasHouses() || !o) scheduleAll(600);
  }
  async function post(path, body, signal) {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });
    let data;
    try { data = await res.json(); } catch (e) { data = { error: 'Unexpected response from the server.' }; }
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status}).`);
    return data;
  }

  const setStatus = t => { $('status').textContent = t; };
  let notice = '';                             // message about a file or startup problem; stays until the next user action
  function refreshError() {
    const a = active(), box = $('error');
    const msg = notice || (a && a.error ? `${a.label}: ${a.error}` : '');
    box.textContent = msg;
    box.hidden = !msg;
  }
  function showNotice(msg) { notice = msg; refreshError(); }

  function schedule(a, delay = 220) {
    clearTimeout(a.timer);
    a.pending = true;
    document.body.classList.add('busy');
    setStatus('Calculating…');
    a.timer = setTimeout(() => run(a), delay);
  }
  function scheduleAll(delay = 0) { state.antennas.forEach(a => schedule(a, delay)); }

  async function run(a) {
    if (a.ctrl) a.ctrl.abort();
    a.ctrl = new AbortController();
    const mine = ++a.seq;
    let data = null, msg = null;
    try {
      data = await post('/api/simulate', buildRequest(a), a.ctrl.signal);
    } catch (e) {
      if (e.name === 'AbortError') return;
      msg = e.message === 'Failed to fetch' ? 'Could not reach the server.' : e.message;
    }
    if (mine !== a.seq) return;
    a.pending = false;
    const hadError = !!a.error;
    if (data) {
      a.error = null; a.result = data; a.scene = prepareAntenna(data, a.x, a.y);
    } else {
      a.error = msg; a.result = null; a.scene = null;
    }
    if (!!a.error !== hadError) renderItems();
    if (a.id === state.activeId) { render(); refreshError(); }
    redrawScene();
    if (!state.antennas.some(x => x.pending)) {
      document.body.classList.remove('busy');
      const cur = active();
      setStatus(cur && cur.result ? `Solved in ${cur.result.elapsed_ms} ms` : '');
    }
  }

  /* ---- autosave ---- */
  let saveTimer = null;
  function writeNow() {
    saveTimer = null;
    if (!state.antennas.length) return;
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(serializeGarden(state))); } catch (e) { /* storage unavailable */ }
  }
  function save() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(writeNow, 400);
  }
  window.addEventListener('pagehide', () => { if (saveTimer) { clearTimeout(saveTimer); writeNow(); } });

  /* ---- results panel ---- */
  function facts(dl, rows) {
    dl.textContent = '';
    for (const [k, v] of rows) {
      const row = mk('div');
      row.append(mk('dt', '', k), mk('dd', '', v));
      dl.append(row);
    }
  }
  function renderBlank() {
    $('gain-num').textContent = '–';
    $('swr-num').textContent = '–';
    $('gain-sub').textContent = '';
    $('swr-sub').textContent = '';
    facts($('facts'), []);
    facts($('dims'), []);
    $('warnings').textContent = '';
    $('results-title').textContent = 'No result yet';
    redrawCharts();
  }
  function render() {
    const a = active();
    if (!a || !a.result) { renderBlank(); return; }
    const r = a.result, s = r.summary;
    $('results-title').textContent = a.label;
    $('gain-num').textContent = s.gain_dbi.toFixed(1);
    const where = [];
    if (s.takeoff_deg !== null) where.push(`${s.takeoff_deg.toFixed(0)}° above the horizon`);
    if (s.directional) where.push(`toward ${s.bearing_deg.toFixed(0)}° ${compass(s.bearing_deg)}`);
    $('gain-sub').textContent = where.length ? `Peak gain, ${where.join(', ')}` : 'Peak gain';
    $('swr-num').textContent = s.swr >= 99 ? '>50' : s.swr.toFixed(2);
    $('swr-sub').textContent = `at ${formatFreq(r.freq_mhz)} MHz into ${r.z0} Ω`;

    const rows = [['Feed impedance', formatZ(s.zin[0], s.zin[1])],
                  ['Best SWR', `${s.best_swr.swr.toFixed(2)} at ${formatFreq(s.best_swr.f)} MHz`],
                  ['Below 2:1', s.bandwidth_mhz ? `${formatFreq(s.bandwidth_mhz[0])} – ${formatFreq(s.bandwidth_mhz[1])} MHz` : 'Not within the sweep']];
    if (s.directional) rows.push(['Front-to-back', `${s.front_to_back_db.toFixed(1)} dB`]);
    rows.push(['Efficiency', `${Math.round(s.efficiency * 100)}%`]);
    rows.push(['Wavelength', `${r.geometry.wavelength_m.toFixed(1)} m`]);
    if (r.houses && r.houses.used) rows.push(['Houses in the model', `${r.houses.used} of ${r.houses.requested}`]);
    facts($('facts'), rows);
    facts($('dims'), r.geometry.dimensions.map(d => {
      const pos = d.pos_m !== undefined ? ` (${d.pos_m >= 0 ? '+' : '−'}${Math.abs(d.pos_m).toFixed(2)} m)` : '';
      return [d.label, `${d.m.toFixed(2)} m${pos}`];
    }));

    const wh = $('warnings');
    wh.textContent = '';
    for (const w of r.warnings) wh.append(mk('p', 'warn', w));

    $('az-cap').textContent = s.takeoff_deg !== null ? `Compass view at ${s.takeoff_deg.toFixed(0)}° elevation` : 'Compass view at peak elevation';
    $('el-cap').textContent = s.directional ? `Side view along ${s.bearing_deg.toFixed(0)}° ${compass(s.bearing_deg)}` : 'Side view';
    els.scene.setAttribute('aria-label',
      `3-D garden with ${state.antennas.length} antennas. ${a.label}: peak gain ${s.gain_dbi.toFixed(1)} dBi` +
      (s.takeoff_deg !== null ? ` at ${s.takeoff_deg.toFixed(0)} degrees elevation.` : '.'));
    redrawCharts();
  }

  /* ---- generic controls ---- */
  function slider({ id, label, min, max, step, value, unit, onInput }) {
    const wrap = mk('div', 'field');
    const row = mk('div', 'row');
    const lab = mk('label', 'label', label);
    lab.htmlFor = id;
    const out = mk('output', '', fmtValue(value, unit, step));
    out.setAttribute('for', id);
    row.append(lab, out);
    const inp = document.createElement('input');
    inp.type = 'range'; inp.id = id; inp.min = min; inp.max = max; inp.step = step; inp.value = value;
    inp.addEventListener('input', () => { out.textContent = fmtValue(inp.value, unit, step); onInput(Number(inp.value)); });
    wrap.append(row, inp);
    return { wrap, inp, out, set(v) { inp.value = v; out.textContent = fmtValue(v, unit, step); } };
  }
  function selectField(id, label, options, value, onChange) {
    const wrap = mk('div', 'field');
    const lab = mk('label', 'label', label);
    lab.htmlFor = id;
    const sel = document.createElement('select');
    sel.id = id;
    for (const [v, t] of options) { const o = mk('option', '', t); o.value = v; sel.append(o); }
    sel.value = value;
    sel.addEventListener('change', () => onChange(sel.value));
    wrap.append(lab, sel);
    return { wrap, sel };
  }
  function fieldWith(child) { const d = mk('div', 'field'); d.append(child); return d; }

  /* ---- garden list ---- */
  function renderItems() {
    refreshLabels();
    const ul = $('items');
    ul.textContent = '';
    const entry = (text, pressed, onClick) => {
      const li = mk('li');
      const b = mk('button', 'item', text);
      b.type = 'button';
      b.setAttribute('aria-pressed', String(pressed));
      b.addEventListener('click', onClick);
      li.append(b);
      ul.append(li);
    };
    for (const a of state.antennas) {
      entry(a.error ? `${a.label} (not solved)` : a.label, !state.selObj && a.id === state.activeId, () => select('antenna', a.id));
    }
    const counts = {};
    for (const o of state.objects) {
      counts[o.type] = (counts[o.type] || 0) + 1;
      entry(`${OBJECT_SPECS[o.type].label} ${counts[o.type]}`, o.id === state.selObj, () => select('object', o.id));
    }
    $('add-antenna').disabled = state.antennas.length >= MAX_ANTENNAS;
    $('add-house').disabled = $('add-tree').disabled = state.objects.length >= MAX_OBJECTS;
    renderLibrary();
  }

  function select(kind, id) {
    notice = '';
    if (kind === 'antenna') { state.activeId = id; state.selObj = 0; } else { state.selObj = id; }
    renderItems();
    buildEditor();
    render();
    refreshError();
    redrawScene();
  }

  /* ---- editors ---- */
  function positionSliders(item, onMove) {
    const frag = document.createDocumentFragment();
    refs.x = slider({ id: 'pos-x', label: 'East–west position', ...POS_SPEC, value: item.x, onInput: v => { item.x = v; onMove(); } });
    refs.y = slider({ id: 'pos-y', label: 'North–south position', ...POS_SPEC, value: item.y, onInput: v => { item.y = v; onMove(); } });
    frag.append(refs.x.wrap, refs.y.wrap);
    return frag;
  }

  function buildEditor() {
    const host = $('editor');
    host.textContent = '';
    refs = {};
    if (state.selObj) buildObjectEditor(host, objById(state.selObj));
    else buildAntennaEditor(host, active());
  }

  function buildObjectEditor(host, o) {
    host.append(mk('h2', '', OBJECT_SPECS[o.type].label));
    const moved = () => { redrawScene(); save(); housesChanged(o); };
    host.append(positionSliders(o, moved));
    for (const p of OBJECT_SPECS[o.type].params) {
      const s = slider({ id: 'o-' + p.key, label: p.label, min: p.min, max: p.max, step: p.step, unit: p.unit, value: o[p.key],
                         onInput: v => { o[p.key] = v; moved(); } });
      host.append(s.wrap);
    }
    const rm = mk('button', 'btn danger', `Remove ${OBJECT_SPECS[o.type].label.toLowerCase()}`);
    rm.type = 'button';
    rm.addEventListener('click', () => {
      state.objects = state.objects.filter(x => x.id !== o.id);
      state.selObj = 0;
      renderItems(); buildEditor(); redrawScene(); save();
      if (o.type === 'house' && state.houseEffect !== 'off') scheduleAll(0);
    });
    host.append(fieldWith(rm));
  }

  function buildAntennaEditor(host, a) {
    const f1 = mk('div', 'field');
    f1.append(mk('span', 'label', 'Antenna'));
    const seg = mk('div', 'seg');
    seg.id = 'antenna-buttons';
    seg.setAttribute('role', 'radiogroup');
    for (const t of state.meta.antennas) {
      const b = mk('button', '', t.label);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(t.id === a.cfg.antenna));
      b.dataset.id = t.id;
      b.addEventListener('click', () => setType(a, t.id));
      seg.append(b);
    }
    f1.append(seg, mk('p', 'note', typeOf(a).blurb));
    host.append(f1);

    const nm = mk('div', 'field');
    const nmLab = mk('label', 'label', 'Name');
    nmLab.htmlFor = 'a-name';
    const nmIn = document.createElement('input');
    nmIn.type = 'text'; nmIn.id = 'a-name'; nmIn.maxLength = NAME_MAX; nmIn.placeholder = typeOf(a).label;
    nmIn.value = a.cfg.name || '';
    nmIn.addEventListener('input', () => {
      const v = nmIn.value.trim().slice(0, NAME_MAX);
      if (v) a.cfg.name = v; else delete a.cfg.name;
      relabel(a);
      if (a.id === state.activeId) $('results-title').textContent = a.label;
      redrawScene();
      save();
    });
    nm.append(nmLab, nmIn);
    host.append(nm);

    const bandSel = selectField('band', 'Band', state.meta.bands.map(b => [b.id, `${b.label} (${b.start}–${b.stop} MHz)`]), a.cfg.band, v => {
      a.cfg.band = v;
      a.cfg.freq = bandOf(a).centre;
      relabel(a);
      buildEditor();
      schedule(a, 0);
      save();
    });
    host.append(bandSel.wrap);
    const b = bandOf(a);
    const fstep = Math.max(0.0005, niceStep((b.stop - b.start) / 100));
    const fsl = slider({ id: 'freq', label: 'Frequency', min: b.start, max: b.stop, step: fstep, value: a.cfg.freq, unit: '',
                         onInput: v => { a.cfg.freq = v; fsl.out.textContent = formatFreq(v) + ' MHz'; schedule(a); save(); } });
    fsl.out.textContent = formatFreq(a.cfg.freq) + ' MHz';
    host.append(fsl.wrap);

    host.append(buildHeightControl(a));
    if (a.cfg.antenna === 'custom') host.append(buildCustomSummary(a));

    for (const spec of typeOf(a).params) {
      if (HEIGHT_KEYS.includes(spec.key)) continue;           // shown above as the height control
      const val = a.cfg.params[spec.key] ?? spec.default;
      a.cfg.params[spec.key] = val;
      const s = slider({ id: 'p-' + spec.key, label: spec.label, min: spec.min, max: spec.max, step: spec.step, unit: spec.unit, value: val,
                         onInput: v => { a.cfg.params[spec.key] = v; schedule(a); save(); } });
      refs['p-' + spec.key] = s;
      host.append(s.wrap);
    }

    const ft = mk('div', 'field');
    const tune = mk('button', 'btn', 'Tune to resonance');
    tune.type = 'button';
    tune.id = 'tune';
    tune.addEventListener('click', () => tuneAntenna(a, tune));
    ft.append(tune, mk('p', 'note', a.cfg.antenna === 'custom'
      ? 'Scales the whole antenna until the feed has no reactance at the chosen frequency.'
      : 'Adjusts the length so the feed has no reactance at the chosen frequency.'));
    host.append(ft);

    host.append(positionSliders(a, () => {
      if (a.result) a.scene = prepareAntenna(a.result, a.x, a.y);
      redrawScene(); save();
    }));

    const more = mk('details', 'more');
    more.append(mk('summary', '', 'More settings'));
    more.append(selectField('z0', 'Feed line impedance', Z0_CHOICES.map(z => [z, `${z} Ω`]), a.cfg.z0, v => { a.cfg.z0 = Number(v); schedule(a, 0); save(); }).wrap);
    more.append(slider({ id: 'radius', label: 'Wire diameter', min: 0.5, max: 12, step: 0.5, unit: 'mm', value: a.cfg.diameter,
                         onInput: v => { a.cfg.diameter = v; schedule(a); save(); } }).wrap);
    const rot = slider({ id: 'rotation', label: 'Rotation (clockwise from north)', min: 0, max: 359, step: 1, unit: '°', value: a.cfg.rotation,
                         onInput: v => { a.cfg.rotation = v; rot.out.textContent = `${v}° ${compass(v)}`; schedule(a); save(); } });
    rot.out.textContent = `${a.cfg.rotation}° ${compass(a.cfg.rotation)}`;
    more.append(rot.wrap);
    host.append(more);

    const dup = mk('button', 'btn', 'Duplicate antenna');
    dup.type = 'button';
    dup.disabled = state.antennas.length >= MAX_ANTENNAS;
    dup.addEventListener('click', () => {
      if (state.antennas.length >= MAX_ANTENNAS) return;
      const cfg = JSON.parse(JSON.stringify(a.cfg));
      cfg.name = uniqueName(displayName(a));
      const copy = addAntenna({ cfg, x: clamp(a.x + 4, -POS_RANGE, POS_RANGE), y: clamp(a.y + 4, -POS_RANGE, POS_RANGE) });
      select('antenna', copy.id);
      schedule(copy, 0);
      save();
    });
    host.append(fieldWith(dup));

    const rm = mk('button', 'btn danger', 'Remove antenna');
    rm.type = 'button';
    rm.disabled = state.antennas.length <= 1;
    rm.addEventListener('click', () => {
      clearTimeout(a.timer); if (a.ctrl) a.ctrl.abort(); a.seq++;
      state.antennas = state.antennas.filter(x => x.id !== a.id);
      state.activeId = state.antennas[0].id;
      renderItems(); buildEditor(); render(); refreshError(); redrawScene(); save();
    });
    host.append(fieldWith(rm));
  }

  function relabel(a) { refreshLabels(); renderItems(); }

  async function setType(a, id) {
    if (id === a.cfg.antenna) return;
    const prev = a.cfg.antenna, prevParams = a.cfg.params;
    a.cfg.antenna = id;
    a.cfg.params = {};
    a.sel = null;
    if (id === 'custom' && !a.cfg.custom) {
      a.cfg.custom = defaultCustom(bandOf(a).centre);
      relabel(a); buildEditor(); redrawScene();
      try {                                    // start from the shape that was on screen
        const t = sanitizeCustom(await post('/api/template', { template: prev, params: prevParams, design_mhz: bandOf(a).centre }));
        if (t && a.cfg.antenna === 'custom') { a.cfg.custom = t; a.sel = null; }
      } catch (e) { /* keep the plain dipole */ }
    }
    relabel(a);
    buildEditor();
    schedule(a, 0);
    save();
  }

  /* ---- custom antenna editor ---- */
  /* The compact editor inside the garden panel; the full wire table lives in the designer. */
  function buildCustomSummary(a) {
    const c = a.cfg.custom;
    const sec = mk('section', 'custom');
    sec.setAttribute('aria-label', 'Shape of the custom antenna');
    sec.append(mk('h3', '', 'Shape'));
    const total = c.wires.reduce((t, w) => t + customWireLength(w), 0);
    sec.append(mk('p', 'note', `${c.wires.length} ${c.wires.length === 1 ? 'wire' : 'wires'}, ${total.toFixed(1)} m of wire in total. `
      + 'Edit the wire table, source and views in the designer.'));
    const open = mk('button', 'btn primary', 'Edit shape in the designer');
    open.type = 'button';
    open.id = 'open-shape';
    open.addEventListener('click', () => openDesigner({ kind: 'antenna', id: a.id }));
    sec.append(open);
    return sec;
  }

  /* Height above ground: the preset's own height setting, or the lowest point of a custom shape. */
  const HEIGHT_KEYS = ['height_m', 'apex_m'];
  function buildHeightControl(a) {
    const custom = a.cfg.antenna === 'custom';
    const spec = custom
      ? { label: 'Height above ground', min: 0, max: 60, step: 0.1 }
      : typeOf(a).params.find(p => HEIGHT_KEYS.includes(p.key));
    const wrap = mk('div', 'field height');
    if (!spec) {
      wrap.append(mk('span', 'label', 'Height above ground'),
        mk('p', 'note', 'A vertical stands on the ground, so it has no height setting. To raise a design, build it as a custom antenna.'));
      return wrap;
    }
    const get = () => custom ? customHeight(a.cfg.custom) : (a.cfg.params[spec.key] ?? spec.default);
    const set = v => {
      if (custom) customSetHeight(a.cfg.custom, v); else a.cfg.params[spec.key] = v;
      schedule(a); redrawScene(); save();
    };
    const lab = mk('label', 'label', spec.label + (custom ? ' (lowest point)' : ''));
    lab.htmlFor = 'h-num';
    const row = mk('div', 'height-row');
    const range = document.createElement('input');
    range.type = 'range'; range.min = spec.min; range.max = spec.max; range.step = spec.step;
    range.setAttribute('aria-label', 'Height in metres');
    const num = document.createElement('input');
    num.type = 'number'; num.id = 'h-num'; num.min = spec.min; num.max = custom ? COORD_LIMIT : spec.max; num.step = 0.1;
    const unit = mk('span', 'unit', 'm');
    const show = v => { num.value = round3(v); range.value = clamp(v, spec.min, spec.max); };
    show(get());
    range.addEventListener('input', () => { const v = Number(range.value); num.value = round3(v); num.removeAttribute('aria-invalid'); set(v); });
    num.addEventListener('input', () => {
      const v = parseFloat(num.value);
      const ok = Number.isFinite(v) && v >= spec.min && v <= (custom ? COORD_LIMIT : spec.max);
      num.setAttribute('aria-invalid', String(!ok));
      if (!ok) return;
      range.value = clamp(v, spec.min, spec.max);
      set(v);
    });
    row.append(range, num, unit);
    wrap.append(lab, row);
    return wrap;
  }

  function setParamValue(a, key, value) {
    a.cfg.params[key] = value;
    const r = refs['p-' + key];
    if (r) r.set(value);
  }

  async function tuneAntenna(a, btn) {
    btn.disabled = true;
    setStatus('Tuning…');
    try {
      const t = await post('/api/tune', buildRequest(a));
      a.error = null;
      setParamValue(a, t.key, t.value);
      await run(a);
      const spec = typeOf(a).params.find(p => p.key === t.key);
      setStatus(`Tuned ${spec.label.toLowerCase()} to ${fmtValue(t.value, spec.unit, spec.step)}`);
      save();
    } catch (e) {
      a.error = e.message; refreshError(); setStatus('');
    } finally {
      btn.disabled = false;
    }
  }

  /* ---- add / ground / files ---- */
  function buildGround() {
    const sel = $('ground');
    sel.textContent = '';
    for (const g of state.meta.grounds) { const o = mk('option', '', g.label); o.value = g.id; sel.append(o); }
    sel.value = state.ground;
    sel.addEventListener('change', () => { state.ground = sel.value; scheduleAll(0); redrawScene(); save(); });
    const he = $('house-effect');
    he.textContent = '';
    for (const m of state.meta.house_materials) { const o = mk('option', '', m.label); o.value = m.id; he.append(o); }
    he.value = state.houseEffect;
    he.addEventListener('change', () => { state.houseEffect = he.value; scheduleAll(0); save(); });
  }

  $('add-antenna').addEventListener('click', () => {
    if (!state.meta || state.antennas.length >= MAX_ANTENNAS) return;
    const spot = ADD_SPOTS[state.antennas.length % ADD_SPOTS.length];
    const band = state.meta.bands.find(b => b.id === '20m');
    const a = addAntenna({ cfg: { antenna: 'dipole', band: band.id, freq: band.centre, params: {}, z0: 50, diameter: 2, rotation: 0 }, x: spot[0], y: spot[1] });
    select('antenna', a.id);
    schedule(a, 0);
    save();
  });
  for (const type of ['house', 'tree']) {
    $('add-' + type).addEventListener('click', () => {
      if (!state.meta || state.objects.length >= MAX_OBJECTS) return;
      const n = state.objects.length;
      const o = addObject(defaultObject(type, -10 + (n % 5) * 5, -16 + Math.floor(n / 5) * 5));
      select('object', o.id);
      save();
      housesChanged(o);
    });
  }

  $('save-garden').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(serializeGarden(state), null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = mk('a');
    link.href = url;
    link.download = 'my-garden.antenna.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  });
  $('open-garden').addEventListener('click', () => $('open-file').click());
  $('open-file').addEventListener('change', async () => {
    const file = $('open-file').files[0];
    $('open-file').value = '';
    if (!file) return;
    try {
      if (file.size > 200000) throw new Error('That file is too large to be a garden.');
      const g = sanitizeGarden(JSON.parse(await file.text()), state.meta);
      notice = '';
      loadGarden(g);
      $('ground').value = state.ground;
      $('house-effect').value = state.houseEffect;
      renderItems(); buildEditor(); render(); refreshError(); redrawScene();
      scheduleAll(0);
      save();
    } catch (e) {
      showNotice(e instanceof SyntaxError ? 'That file is not valid JSON.' : e.message);
    }
  });
  $('controls').addEventListener('submit', e => e.preventDefault());

  /* ---- scene interaction: orbit, zoom, pick and drag ---- */
  const pointers = new Map();
  let pinch = 0, drag = null;
  els.scene.tabIndex = 0;

  function localXY(e) {
    const r = els.scene.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  }
  function currentProjector() {
    return sceneProjector(sceneState(), Math.max(1, els.scene.clientWidth), Math.max(1, els.scene.clientHeight)).proj;
  }
  function pick(e) {
    const [sx, sy] = localXY(e);
    return pickTarget(pickItems(sceneState()), currentProjector(), sx, sy, 22);
  }
  function itemOf(hit) { return hit.kind === 'antenna' ? antById(hit.id) : objById(hit.id); }

  els.scene.addEventListener('pointerdown', e => {
    if (!state.meta) return;
    els.scene.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    els.scene.classList.add('dragging');
    drag = { mode: 'orbit', travelled: 0 };
    if (pointers.size === 1) {
      const hit = pick(e);
      if (hit) {
        const wasSelected = hit.kind === 'antenna' ? (!state.selObj && state.activeId === hit.id) : state.selObj === hit.id;
        if (!wasSelected) select(hit.kind, hit.id);
        const item = itemOf(hit);
        const [sx, sy] = localXY(e);
        const g0 = unprojectGround(currentProjector(), sx, sy, [item.x, item.y]);
        if (g0) drag = { mode: 'move', kind: hit.kind, id: hit.id, g0, p0: [item.x, item.y], travelled: 0 };
      }
    } else if (pointers.size === 2) {
      const [p, q] = [...pointers.values()];
      pinch = Math.hypot(p[0] - q[0], p[1] - q[1]);
      drag = { mode: 'orbit', travelled: 0 };
    }
  });

  els.scene.addEventListener('pointermove', e => {
    if (!pointers.has(e.pointerId)) {                      // hover: show a move cursor over things you can drag
      if (state.meta && !pointers.size) els.scene.classList.toggle('over-item', !!pick(e));
      return;
    }
    const prev = pointers.get(e.pointerId);
    pointers.set(e.pointerId, [e.clientX, e.clientY]);
    if (drag) drag.travelled += Math.abs(e.clientX - prev[0]) + Math.abs(e.clientY - prev[1]);
    if (pointers.size === 1 && drag && drag.mode === 'move') {
      if (drag.travelled < 4) return;                      // a click, not a drag
      const [sx, sy] = localXY(e);
      const g = unprojectGround(currentProjector(), sx, sy, drag.p0);
      if (!g) return;
      const item = itemOf(drag);
      item.x = Math.round(clamp(drag.p0[0] + g[0] - drag.g0[0], -POS_RANGE, POS_RANGE) * 2) / 2;
      item.y = Math.round(clamp(drag.p0[1] + g[1] - drag.g0[1], -POS_RANGE, POS_RANGE) * 2) / 2;
      if (drag.kind === 'antenna' && item.result) item.scene = prepareAntenna(item.result, item.x, item.y);
      if (refs.x) refs.x.set(item.x);
      if (refs.y) refs.y.set(item.y);
      redrawScene();
      save();
      if (drag.kind === 'antenna') { if (hasHouses()) schedule(item, 600); } else housesChanged(item);
    } else if (pointers.size === 1) {
      state.view.yaw -= (e.clientX - prev[0]) * 0.008;
      state.view.pitch = clamp(state.view.pitch + (e.clientY - prev[1]) * 0.006, 0.05, 1.5);
      redrawScene();
    } else if (pointers.size === 2) {
      const [p, q] = [...pointers.values()];
      const d = Math.hypot(p[0] - q[0], p[1] - q[1]);
      if (pinch > 0) state.view.zoom = clamp(state.view.zoom * d / pinch, 0.4, 4);
      pinch = d;
      redrawScene();
    }
  });
  const endPointer = e => {
    pointers.delete(e.pointerId);
    if (!pointers.size) { els.scene.classList.remove('dragging'); drag = null; }
    pinch = 0;
  };
  els.scene.addEventListener('pointerup', endPointer);
  els.scene.addEventListener('pointercancel', endPointer);
  els.scene.addEventListener('pointerleave', () => els.scene.classList.remove('over-item'));
  els.scene.addEventListener('wheel', e => {
    e.preventDefault();
    state.view.zoom = clamp(state.view.zoom * Math.exp(-e.deltaY * 0.0015), 0.4, 4);
    redrawScene();
  }, { passive: false });
  els.scene.addEventListener('keydown', e => {
    const k = e.key;
    if (k === 'ArrowLeft') state.view.yaw += 0.1;
    else if (k === 'ArrowRight') state.view.yaw -= 0.1;
    else if (k === 'ArrowUp') state.view.pitch = clamp(state.view.pitch - 0.06, 0.05, 1.5);
    else if (k === 'ArrowDown') state.view.pitch = clamp(state.view.pitch + 0.06, 0.05, 1.5);
    else if (k === '+' || k === '=') state.view.zoom = clamp(state.view.zoom * 1.1, 0.4, 4);
    else if (k === '-') state.view.zoom = clamp(state.view.zoom / 1.1, 0.4, 4);
    else return;
    e.preventDefault();
    redrawScene();
  });
  $('reset-view').addEventListener('click', () => { state.view = { yaw: -0.55, pitch: 0.5, zoom: 1 }; redrawScene(); });
  $('show-pattern').addEventListener('change', e => { state.showPattern = e.target.checked; redrawScene(); });
  $('show-footprints').addEventListener('change', e => { state.showFootprints = e.target.checked; redrawScene(); });
  $('show-ground').addEventListener('change', e => { state.showGround = e.target.checked; redrawScene(); });

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(entries => {
      for (const en of entries) { if (en.target === els.scene) redrawScene(); else redrawCharts(); }
    });
    Object.values(els).forEach(c => ro.observe(c));
  }

  /* ---- antenna designer ---- */
  const LIB_KEY = 'antenna-bench-library-v1';
  const DRAFT_KEY = 'antenna-bench-draft-v1';
  state.library = [];
  const dz = { open: false, d: null, target: null, view: { mode: '3d', yaw: -0.6, pitch: 0.45, zoom: 1 }, timer: null, ctrl: null, seq: 0,
    result: null, error: '', msg: '', pending: false, opener: null, drag: null };
  const dCanvas = $('d-canvas');

  function loadLibrary() {
    try { state.library = sanitizeLibrary(JSON.parse(localStorage.getItem(LIB_KEY)), state.meta); } catch (e) { state.library = []; }
  }
  function saveLibrary() { try { localStorage.setItem(LIB_KEY, JSON.stringify(state.library)); } catch (e) { /* storage unavailable */ } }
  const bandById = id => state.meta.bands.find(b => b.id === id) || state.meta.bands.find(b => b.id === '20m') || state.meta.bands[0];

  function makeDraft(src) {
    const band = bandById(src.band);
    return {
      id: 0, label: '', sel: null, prevCustom: null,
      cfg: { antenna: 'custom', band: band.id, freq: band.centre, params: { scale_pct: 100 }, z0: 50,
        diameter: src.diameter, rotation: 0, custom: cloneCustom(src.custom), name: src.name },
    };
  }
  function draftSnapshot() {
    const c = JSON.parse(JSON.stringify(dz.d.cfg));
    return { name: c.name || '', band: c.band, diameter: c.diameter, custom: c.custom };
  }
  function saveDraft() {
    if (!dz.target || dz.target.kind !== 'new') return;
    try { localStorage.setItem(DRAFT_KEY, JSON.stringify(draftSnapshot())); } catch (e) { /* storage unavailable */ }
  }
  function readDraft() {
    try {
      const [e] = sanitizeLibrary([JSON.parse(localStorage.getItem(DRAFT_KEY))], state.meta);
      if (e) { const raw = JSON.parse(localStorage.getItem(DRAFT_KEY)); e.name = typeof raw.name === 'string' ? raw.name.trim().slice(0, NAME_MAX) : ''; return e; }
    } catch (err) { /* no draft */ }
    return null;
  }

  function openDesigner(target) {
    if (!state.meta) return;
    let src;
    if (target.kind === 'antenna') {
      const a = antById(target.id);
      if (!a || !a.cfg.custom) return;
      const cfg = JSON.parse(JSON.stringify(a.cfg));
      bakeScale(cfg);
      src = { name: cfg.name || '', band: cfg.band, diameter: cfg.diameter, custom: cfg.custom };
    } else if (target.kind === 'library') {
      const e = state.library[target.id];
      if (!e) return;
      src = e;
    } else {
      const band = bandById('20m');
      src = readDraft() || { name: '', band: band.id, diameter: 2, custom: defaultCustom(band.centre) };
    }
    dz.target = target;
    dz.d = makeDraft(src);
    dz.view = { mode: '3d', yaw: -0.6, pitch: 0.45, zoom: 1 };
    dz.result = null; dz.error = ''; dz.msg = '';
    dz.opener = document.activeElement;
    dz.open = true;
    $('designer').hidden = false;
    document.body.classList.add('modal-open');
    document.querySelectorAll('.top, .layout, .foot').forEach(n => n.setAttribute('inert', ''));
    const titles = { new: 'Design a new antenna', antenna: 'Edit this antenna', library: 'Edit saved antenna' };
    $('designer-h').textContent = titles[target.kind];
    $('d-add').textContent = target.kind === 'antenna' ? 'Update antenna in garden' : 'Add to garden';
    $('d-save').textContent = target.kind === 'library' ? 'Save changes' : 'Save to my antennas';
    buildDesignerForm();
    setViewMode('3d');
    scheduleD(0);
    $('d-close').focus();
  }
  function closeDesigner() {
    if (!dz.open) return;
    saveDraft();
    dz.open = false;
    clearTimeout(dz.timer);
    if (dz.ctrl) dz.ctrl.abort();
    dz.seq++;
    $('designer').hidden = true;
    document.body.classList.remove('modal-open');
    document.querySelectorAll('.top, .layout, .foot').forEach(n => n.removeAttribute('inert'));
    if (dz.opener && dz.opener.isConnected && dz.opener.focus) dz.opener.focus();
  }
  function setDMsg(text) {
    dz.msg = text;
    const box = $('d-msg');
    box.textContent = text;
    box.hidden = !text;
  }

  const dChanged = () => { saveDraft(); drawD(); scheduleD(); };

  /* The left side of the designer: name, height, the wire table, the source and templates. */
  const WIRE_COLS = [['x1', 0, 0], ['y1', 0, 1], ['z1', 0, 2], ['x2', 1, 0], ['y2', 1, 1], ['z2', 1, 2]];
  let tableCells = [];

  function refreshTable() {                    // after a drag, a height change or a scale: show the model again
    const c = dz.d.cfg.custom;
    tableCells.forEach((row, wi) => {
      const w = c.wires[wi];
      if (!w) return;
      WIRE_COLS.forEach(([, pi, k], ci) => { const el = row.inputs[ci]; if (el !== document.activeElement) { el.value = w.points[pi][k]; el.removeAttribute('aria-invalid'); } });
      row.len.textContent = customWireLength(w).toFixed(2);
    });
    const h = $('d-height');
    if (h && h !== document.activeElement) h.value = round3(customHeight(c));
  }
  function highlightRow() {
    const sel = dz.d.sel;
    document.querySelectorAll('#d-form .wires tbody tr').forEach((tr, i) => tr.classList.toggle('sel', !!sel && i === sel.wire));
  }

  function buildDesignerForm() {
    const d = dz.d, c = d.cfg.custom, host = $('d-form');
    host.textContent = '';
    tableCells = [];
    if (!d.sel || d.sel.wire >= c.wires.length) d.sel = { wire: c.feed.wire, point: 0 };
    const rebuild = () => { buildDesignerForm(); dChanged(); };
    const field = (label, id) => {
      const wrap = mk('div', 'field');
      const lab = mk('label', 'label', label);
      lab.htmlFor = id;
      wrap.append(lab);
      return wrap;
    };
    const num = (id, value, { min, max, step, label } = {}) => {
      const el = document.createElement('input');
      el.type = 'number'; el.id = id; el.value = value;
      if (min !== undefined) el.min = min;
      if (max !== undefined) el.max = max;
      if (step !== undefined) el.step = step;
      if (label) el.setAttribute('aria-label', label);
      return el;
    };
    const validate = (el, lo, hi, apply) => el.addEventListener('input', () => {
      const v = parseFloat(el.value);
      const ok = Number.isFinite(v) && v >= lo && v <= hi;
      el.setAttribute('aria-invalid', String(!ok));
      if (ok) apply(v);
    });

    // name
    const nameWrap = field('Name', 'd-name');
    const nameIn = document.createElement('input');
    nameIn.type = 'text'; nameIn.id = 'd-name'; nameIn.maxLength = NAME_MAX; nameIn.placeholder = 'My antenna';
    nameIn.value = d.cfg.name || '';
    nameIn.addEventListener('input', () => {
      const v = nameIn.value.trim().slice(0, NAME_MAX);
      if (v) d.cfg.name = v; else delete d.cfg.name;
      saveDraft();
    });
    nameWrap.append(nameIn);
    host.append(nameWrap);

    // band and default wire diameter
    const top = mk('div', 'pair');
    const bandWrap = field('Test frequency band', 'd-band');
    const bandSel = document.createElement('select');
    bandSel.id = 'd-band';
    for (const b of state.meta.bands) { const o = mk('option', '', `${b.label} (${b.start}–${b.stop} MHz)`); o.value = b.id; bandSel.append(o); }
    bandSel.value = d.cfg.band;
    bandSel.addEventListener('change', () => {
      const b = bandById(bandSel.value);
      d.cfg.band = b.id; d.cfg.freq = b.centre;
      saveDraft(); scheduleD(0);
    });
    bandWrap.append(bandSel);
    const diaWrap = field('Wire diameter (mm)', 'd-dia');
    const diaIn = num('d-dia', d.cfg.diameter, { min: 0.5, max: 12, step: 0.5 });
    validate(diaIn, 0.5, 12, v => { d.cfg.diameter = v; refreshRadiusHints(); saveDraft(); scheduleD(); });
    diaWrap.append(diaIn);
    top.append(bandWrap, diaWrap);
    host.append(top);

    // height and scale, like MMANA's height and wire-scale boxes
    const hs = mk('div', 'pair');
    const hWrap = field('Height of lowest point (m)', 'd-height');
    const hIn = num('d-height', round3(customHeight(c)), { min: 0, max: COORD_LIMIT, step: 0.1 });
    validate(hIn, 0, COORD_LIMIT, v => { customSetHeight(c, v); refreshTable(); dChanged(); });
    hWrap.append(hIn);
    const sWrap = field('Scale all wires (%)', 'd-scale');
    const sRow = mk('div', 'inline');
    const sIn = num('d-scale', 100, { min: 10, max: 400, step: 1 });
    const sBtn = mk('button', 'btn small', 'Apply');
    sBtn.type = 'button';
    sBtn.addEventListener('click', () => {
      const v = parseFloat(sIn.value);
      if (!Number.isFinite(v) || v < 10 || v > 400) { sIn.setAttribute('aria-invalid', 'true'); return; }
      sIn.setAttribute('aria-invalid', 'false');
      d.cfg.params.scale_pct = v;
      bakeScale(d.cfg);
      sIn.value = 100;
      refreshTable(); dChanged();
    });
    sRow.append(sIn, sBtn);
    sWrap.append(sRow);
    hs.append(hWrap, sWrap);
    host.append(hs);

    // the wire table
    host.append(mk('h3', '', 'Wires'));
    const wrapT = mk('div', 'tbl-wrap');
    const table = mk('table', 'wires');
    table.append(mk('caption', 'sr-only', 'Wires, with their end points in metres'));
    const thead = mk('thead'), hr = mk('tr');
    for (const t of ['#', 'X1', 'Y1', 'Z1', 'X2', 'Y2', 'Z2', 'Radius mm', 'Segs', 'Length', '']) hr.append(mk('th', '', t));
    hr.lastChild.className = 'sr-only'; hr.lastChild.textContent = 'Remove';
    thead.append(hr);
    const body = mk('tbody');
    const radiusInputs = [];
    const refreshRadiusHints = () => radiusInputs.forEach(el => { el.placeholder = String(d.cfg.diameter / 2); });
    c.wires.forEach((w, wi) => {
      const tr = mk('tr', wi === d.sel.wire ? 'sel' : '');
      const th = mk('th', '', String(wi + 1)); th.scope = 'row';
      tr.append(th);
      const inputs = [];
      WIRE_COLS.forEach(([name, pi, k]) => {
        const td = mk('td');
        const inp = num(`d-w${wi}-${name}`, w.points[pi][k], { step: 0.1, min: -COORD_LIMIT, max: COORD_LIMIT, label: `Wire ${wi + 1} ${name.toUpperCase()}` });
        validate(inp, -COORD_LIMIT, COORD_LIMIT, v => { w.points[pi][k] = v; row.len.textContent = customWireLength(w).toFixed(2); dChanged(); });
        td.append(inp); tr.append(td); inputs.push(inp);
      });
      const tdR = mk('td'), rad = num(`d-w${wi}-r`, w.radius_mm ?? '', { step: 0.1, min: RADIUS_MM[0], max: RADIUS_MM[1], label: `Wire ${wi + 1} radius in mm` });
      rad.addEventListener('input', () => {
        if (rad.value === '') { delete w.radius_mm; rad.removeAttribute('aria-invalid'); dChanged(); return; }
        const v = parseFloat(rad.value), ok = Number.isFinite(v) && v >= RADIUS_MM[0] && v <= RADIUS_MM[1];
        rad.setAttribute('aria-invalid', String(!ok));
        if (ok) { w.radius_mm = v; dChanged(); }
      });
      radiusInputs.push(rad); tdR.append(rad); tr.append(tdR);
      const tdS = mk('td'), seg = num(`d-w${wi}-s`, w.segments ?? '', { step: 1, min: 1, max: MAX_WIRE_SEGMENTS, label: `Wire ${wi + 1} segments` });
      seg.placeholder = 'auto';
      seg.addEventListener('input', () => {
        if (seg.value === '') { delete w.segments; seg.removeAttribute('aria-invalid'); dChanged(); return; }
        const v = Number(seg.value), ok = Number.isInteger(v) && v >= 1 && v <= MAX_WIRE_SEGMENTS;
        seg.setAttribute('aria-invalid', String(!ok));
        if (ok) { w.segments = v; dChanged(); }
      });
      tdS.append(seg); tr.append(tdS);
      const len = mk('td', 'len', customWireLength(w).toFixed(2));
      tr.append(len);
      const tdX = mk('td'), rm = mk('button', 'x', '×');
      rm.type = 'button';
      rm.setAttribute('aria-label', `Remove wire ${wi + 1}`);
      rm.disabled = c.wires.length <= 1;
      rm.addEventListener('click', () => { if (customRemoveWire(c, wi)) { d.sel = null; rebuild(); } });
      tdX.append(rm); tr.append(tdX);
      const row = { inputs, len };
      tableCells.push(row);
      tr.addEventListener('focusin', () => {
        if (d.sel && d.sel.wire === wi) return;
        d.sel = { wire: wi, point: 0 };
        highlightRow(); drawD();
      });
      body.append(tr);
    });
    refreshRadiusHints();
    table.append(thead, body);
    wrapT.append(table);
    host.append(wrapT);

    const add = mk('button', 'btn small', 'Add wire');
    add.type = 'button';
    add.id = 'd-add-wire';
    add.disabled = c.wires.length >= MAX_CUSTOM_WIRES;
    add.addEventListener('click', () => { if (customAddWire(c)) { d.sel = { wire: c.wires.length - 1, point: 0 }; rebuild(); } });
    host.append(add);

    // the source
    const src = field('Source (where the transmitter connects)', 'd-src-wire');
    const srcRow = mk('div', 'pair');
    const sw = document.createElement('select');
    sw.id = 'd-src-wire';
    sw.setAttribute('aria-label', 'Source wire');
    c.wires.forEach((_, k) => { const o = mk('option', '', `Wire ${k + 1}`); o.value = k; sw.append(o); });
    sw.value = c.feed.wire;
    const posWrap = mk('div', 'inline');
    const pos = num('d-src-pos', round3(c.feed.pos * 100), { min: 0, max: 100, step: 1, label: 'Source position along the wire, percent' });
    posWrap.append(pos, mk('span', 'unit', '% along'));
    sw.addEventListener('change', () => { c.feed = { wire: Number(sw.value), pos: c.feed.pos }; fixFeed(c); dChanged(); });
    validate(pos, 0, 100, v => { c.feed = { wire: c.feed.wire, pos: v / 100 }; dChanged(); });
    srcRow.append(sw, posWrap);
    src.append(srcRow, mk('p', 'note', 'Use 50 % for the middle of a wire. At 0 or 100 % the wire end must touch another wire '
      + '(or the ground): a free end cannot be fed.'));
    host.append(src);

    // templates
    const tplWrap = field('Start from a template', 'd-template');
    const tplRow = mk('div', 'pair');
    const tplSel = document.createElement('select');
    tplSel.id = 'd-template';
    for (const t of state.meta.templates) { const o = mk('option', '', t.label); o.value = t.id; tplSel.append(o); }
    const tplBtn = mk('button', 'btn small', 'Replace shape');
    tplBtn.type = 'button';
    tplBtn.addEventListener('click', async () => {
      tplBtn.disabled = true;
      try {
        const t = sanitizeCustom(await post('/api/template', { template: tplSel.value, design_mhz: bandOf(d).centre }));
        if (!t) throw new Error('That template could not be loaded.');
        d.prevCustom = cloneCustom(d.cfg.custom);
        d.cfg.custom = t;
        d.sel = null;
        setDMsg('');
        rebuild();
      } catch (e) { setDMsg(e.message); } finally { tplBtn.disabled = false; }
    });
    tplRow.append(tplSel, tplBtn);
    tplWrap.append(tplRow);
    if (d.prevCustom) {
      const undo = mk('button', 'btn small', 'Undo replace');
      undo.type = 'button';
      undo.addEventListener('click', () => { d.cfg.custom = d.prevCustom; d.prevCustom = null; d.sel = null; rebuild(); });
      tplWrap.append(undo);
    }
    host.append(tplWrap);

    const tune = mk('button', 'btn', 'Tune to resonance');
    tune.type = 'button';
    tune.id = 'd-tune';
    tune.addEventListener('click', async () => {
      tune.disabled = true;
      setDMsg('');
      try {
        const t = await post('/api/tune', buildRequest(d));
        if (t.key !== 'scale_pct') throw new Error('Could not tune this shape.');
        d.cfg.params.scale_pct = t.value;
        bakeScale(d.cfg);
        refreshTable(); dChanged(); scheduleD(0);
      } catch (e) { setDMsg(e.message); } finally { tune.disabled = false; }
    });
    host.append(tune, mk('p', 'note', 'Resizes the whole shape, keeping its proportions, until the feed has no reactance. '
      + 'The new coordinates are written into the table.'));
    host.append(mk('p', 'note', 'Wires join where an end of one is at exactly the same position as an end of another. '
      + 'Dragging a point in the views moves every wire end that sits there. Radius is blank to use the wire diameter; '
      + 'Segs is blank to let the program choose.'));
    highlightRow();
  }

  const VIEW_MODES = ['3d', 'top', 'front', 'side'];
  function setViewMode(mode) {
    dz.view.mode = mode;
    document.querySelectorAll('#d-views .pill').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.mode === mode)));
    $('d-vertical-wrap').hidden = mode !== '3d';
    $('d-hint').textContent = mode === '3d'
      ? 'Drag a point to move it. Drag empty space to rotate. Scroll to zoom.'
      : 'Drag a point to move it in this view. Scroll to zoom.';
    drawD();
  }
  document.querySelectorAll('#d-views .pill').forEach(b => b.addEventListener('click', () => setViewMode(b.dataset.mode)));

  function drawD() {
    if (!dz.open) return;
    const { ctx, w, h } = fitCanvas(dCanvas);
    drawDesigner(ctx, w, h, { custom: dz.d.cfg.custom, view: dz.view, sel: dz.d.sel });
  }
  function scheduleD(delay = 350) {
    clearTimeout(dz.timer);
    dz.pending = true;
    renderResultD();
    dz.timer = setTimeout(runD, delay);
  }
  async function runD() {
    if (!dz.open) return;
    if (dz.ctrl) dz.ctrl.abort();
    dz.ctrl = new AbortController();
    const mine = ++dz.seq;
    let data = null, msg = '';
    try {
      data = await post('/api/simulate', buildRequest(dz.d), dz.ctrl.signal);
    } catch (e) {
      if (e.name === 'AbortError') return;
      msg = e.message === 'Failed to fetch' ? 'Could not reach the server.' : e.message;
    }
    if (mine !== dz.seq || !dz.open) return;
    dz.pending = false; dz.result = data; dz.error = msg;
    renderResultD();
  }
  function renderResultD() {
    const box = $('d-stats');
    box.textContent = '';
    const c = dz.d.cfg.custom;
    const stat = (value, label) => { const s = mk('div', 'stat'); s.append(mk('b', '', value), mk('span', '', label)); box.append(s); };
    const total = c.wires.reduce((t, w) => t + customWireLength(w), 0);
    stat(`${total.toFixed(1)} m`, `of wire, ${c.wires.length} ${c.wires.length === 1 ? 'wire' : 'wires'}`);
    const charts = document.querySelector('.d-charts');
    if (dz.error) { box.append(mk('div', 'bad wide', dz.error)); charts.hidden = true; return; }
    if (!dz.result) { box.append(mk('div', 'wide', dz.pending ? 'Calculating…' : '')); charts.hidden = true; return; }
    const r = dz.result, sm = r.summary;
    stat(sm.swr >= 100 ? '>100' : sm.swr.toFixed(2), `SWR at ${formatFreq(r.freq_mhz)} MHz`);
    stat(`${sm.gain_dbi.toFixed(1)} dBi`, `gain, ${sm.takeoff_deg.toFixed(0)}° take-off`);
    stat(formatZ(sm.zin[0], sm.zin[1]), 'feed impedance');
    if (dz.pending) box.append(mk('div', 'wide', 'Updating…'));
    for (const w of r.warnings || []) box.append(mk('div', 'warn wide', w));
    charts.hidden = false;
    let k = fitCanvas($('d-swr'));
    drawSwr(k.ctx, k.w, k.h, r, bandOf(dz.d));
    const { azSpec, elSpec } = polarSpecs(r);
    k = fitCanvas($('d-az')); drawPolar(k.ctx, k.w, k.h, azSpec);
    k = fitCanvas($('d-el')); drawPolar(k.ctx, k.w, k.h, elSpec);
  }

  /* preview interaction */
  function dPoint(e) {
    const r = dCanvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top, w: r.width, h: r.height };
  }
  dCanvas.addEventListener('pointerdown', e => {
    if (!dz.open) return;
    dCanvas.setPointerCapture(e.pointerId);
    const q = dPoint(e);
    const hit = pickDesignerPoint(dz.d.cfg.custom, dz.view, q.w, q.h, q.x, q.y, 14);
    dz.drag = { mode: hit ? 'point' : 'view', sx: q.x, sy: q.y, moved: false, hit, yaw: dz.view.yaw, pitch: dz.view.pitch, group: null };
    if (hit) {
      dz.d.sel = hit;
      dz.drag.group = coincidentPoints(dz.d.cfg.custom, hit.wire, hit.point);
      dz.drag.vertical = dz.view.mode === '3d' && ($('d-vertical').checked || e.shiftKey);
      highlightRow();
      drawD();
    }
    dCanvas.classList.add('dragging');
  });
  dCanvas.addEventListener('pointermove', e => {
    if (!dz.open) return;
    const q = dPoint(e), dr = dz.drag;
    if (!dr) {
      dCanvas.classList.toggle('over-point', !!pickDesignerPoint(dz.d.cfg.custom, dz.view, q.w, q.h, q.x, q.y, 14));
      return;
    }
    if (Math.hypot(q.x - dr.sx, q.y - dr.sy) > 3) dr.moved = true;
    if (!dr.moved) return;
    if (dr.mode === 'view') {
      if (dz.view.mode !== '3d') return;
      dz.view.yaw = dr.yaw + (q.x - dr.sx) * 0.008;
      dz.view.pitch = clamp(dr.pitch + (q.y - dr.sy) * 0.008, 0.05, 1.5);
      drawD();
      return;
    }
    const c = dz.d.cfg.custom;
    const cur = c.wires[dr.hit.wire].points[dr.hit.point];
    const np = designerProjector(dz.view, q.w, q.h, c).unproject(q.x, q.y, cur, dr.vertical);
    movePoints(c, dr.group, np[0], np[1], np[2]);
    refreshTable();
    dChanged();
  });
  const endDrag = () => { dz.drag = null; dCanvas.classList.remove('dragging'); };
  dCanvas.addEventListener('pointerup', endDrag);
  dCanvas.addEventListener('pointercancel', endDrag);
  dCanvas.addEventListener('wheel', e => {
    e.preventDefault();
    dz.view.zoom = clamp(dz.view.zoom * Math.exp(-e.deltaY * 0.001), 0.3, 6);
    drawD();
  }, { passive: false });
  $('d-reset').addEventListener('click', () => { dz.view = { mode: dz.view.mode, yaw: -0.6, pitch: 0.45, zoom: 1 }; drawD(); });
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => { drawD(); if (dz.open && dz.result && !dz.error) renderResultD(); }).observe(dCanvas);

  /* designer actions */
  function designerCfg() {
    const cfg = JSON.parse(JSON.stringify(dz.d.cfg));
    bakeScale(cfg);
    cfg.name = (cfg.name || '').trim().slice(0, NAME_MAX) || 'My antenna';
    cfg.params = { scale_pct: 100 };
    return cfg;
  }
  function placeCfg(cfg) {
    if (state.antennas.length >= MAX_ANTENNAS) { setDMsg(`The garden already has ${MAX_ANTENNAS} antennas. Remove one first.`); return false; }
    const spot = ADD_SPOTS[state.antennas.length % ADD_SPOTS.length];
    cfg.name = uniqueName(cfg.name || 'My antenna');
    const a = addAntenna({ cfg, x: spot[0], y: spot[1] });
    select('antenna', a.id);
    schedule(a, 0);
    save();
    return true;
  }
  $('d-add').addEventListener('click', () => {
    if (dz.error) { setDMsg('Fix the problem shown under the preview first.'); return; }
    const cfg = designerCfg();
    if (dz.target.kind === 'antenna') {
      const a = antById(dz.target.id);
      if (!a) { setDMsg('That antenna is no longer in the garden.'); return; }
      cfg.name = uniqueName(cfg.name, a.id);
      cfg.rotation = a.cfg.rotation; cfg.z0 = a.cfg.z0;
      if (a.cfg.band === cfg.band) cfg.freq = a.cfg.freq;
      a.cfg = cfg;
      a.error = null;
      relabel(a);
      select('antenna', a.id);
      schedule(a, 0);
      save();
    } else if (!placeCfg(cfg)) return;
    closeDesigner();
  });
  $('d-save').addEventListener('click', () => {
    if (dz.error) { setDMsg('Fix the problem shown under the preview first.'); return; }
    const cfg = designerCfg();
    const entry = { name: cfg.name, band: cfg.band, diameter: cfg.diameter, custom: cfg.custom };
    if (dz.target.kind === 'library' && state.library[dz.target.id]) state.library[dz.target.id] = entry;
    else if (state.library.length >= MAX_LIBRARY) { setDMsg(`You can keep ${MAX_LIBRARY} saved antennas. Delete one first.`); return; }
    else { state.library.push(entry); dz.target = { kind: 'library', id: state.library.length - 1 }; $('d-save').textContent = 'Save changes'; $('designer-h').textContent = 'Edit saved antenna'; }
    saveLibrary();
    renderLibrary();
    setDMsg('');
    setStatus(`Saved “${cfg.name}” to My antennas`);
  });
  $('d-close').addEventListener('click', closeDesigner);
  $('designer').addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); closeDesigner(); } });
  $('designer').addEventListener('pointerdown', e => { if (e.target === $('designer')) closeDesigner(); });
  $('open-designer').addEventListener('click', () => openDesigner({ kind: 'new' }));

  function renderLibrary() {
    const ul = $('library');
    ul.textContent = '';
    $('library-empty').hidden = state.library.length > 0;
    state.library.forEach((e, i) => {
      const li = mk('li');
      li.append(mk('span', 'lib-name', `${e.name} · ${bandById(e.band).label}`));
      const add = mk('button', 'btn small', 'Add');
      add.type = 'button';
      add.setAttribute('aria-label', `Add ${e.name} to the garden`);
      add.disabled = state.antennas.length >= MAX_ANTENNAS;
      add.addEventListener('click', () => {
        const b = bandById(e.band);
        placeCfg({ antenna: 'custom', band: b.id, freq: b.centre, params: { scale_pct: 100 }, z0: 50,
          diameter: e.diameter, rotation: 0, custom: cloneCustom(e.custom), name: e.name });
      });
      const edit = mk('button', 'btn small', 'Edit');
      edit.type = 'button';
      edit.setAttribute('aria-label', `Edit ${e.name}`);
      edit.addEventListener('click', () => openDesigner({ kind: 'library', id: i }));
      const del = mk('button', 'btn small danger', 'Delete');
      del.type = 'button';
      del.setAttribute('aria-label', `Delete ${e.name}`);
      let armed = null;
      del.addEventListener('click', () => {
        if (!armed) {
          del.textContent = 'Sure?';
          armed = setTimeout(() => { armed = null; del.textContent = 'Delete'; }, 3000);
          return;
        }
        clearTimeout(armed);
        state.library.splice(i, 1);
        saveLibrary();
        renderLibrary();
      });
      li.append(add, edit, del);
      ul.append(li);
    });
  }

  /* ---- start ---- */
  fetch('/api/meta').then(r => r.json()).then(meta => {
    state.meta = meta;
    let garden = null;
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) garden = sanitizeGarden(JSON.parse(saved), meta);
    } catch (e) { garden = null; }
    loadGarden(garden || sanitizeGarden(defaultGardenRaw(meta), meta));
    loadLibrary();
    renderLibrary();
    buildGround();
    renderItems();
    buildEditor();
    render();
    redrawScene();
    scheduleAll(0);
  }).catch(() => showNotice('Could not load the app settings from the server.'));
}

if (typeof document !== 'undefined') {
  initApp();
}


/* ---------- antenna designer (pure helpers) ---------- */
const MAX_LIBRARY = 24;

function designerFit(custom) {
  const pts = custom.wires.flatMap(w => w.points);
  let ext = 4, top = 3;
  for (const p of pts) { ext = Math.max(ext, Math.abs(p[0]), Math.abs(p[1])); top = Math.max(top, p[2]); }
  return { half: ext * 1.15, top, target: [0, 0, top * 0.45], fit: Math.max(ext * 1.2, top * 0.9, 4) };
}
// Scale the stored points about (feed x, feed y, lowest z) and reset scale_pct to 100.
function bakeScale(cfg) {
  const k = (cfg.params && Number.isFinite(cfg.params.scale_pct) ? cfg.params.scale_pct : 100) / 100;
  if (k === 1 || !cfg.custom) return cfg;
  const f = feedPoint(cfg.custom);
  const zmin = customHeight(cfg.custom);
  const q = v => round3(clamp(v, -COORD_LIMIT, COORD_LIMIT));
  for (const w of cfg.custom.wires) {
    w.points = w.points.map(p => [q(f[0] + k * (p[0] - f[0])), q(f[1] + k * (p[1] - f[1])), q(Math.max(0, zmin + k * (p[2] - zmin)))]);
  }
  cfg.params = { ...cfg.params, scale_pct: 100 };
  return cfg;
}
function sanitizeLibrary(raw, meta) {
  const out = [];
  if (!Array.isArray(raw)) return out;
  for (const e of raw.slice(0, MAX_LIBRARY)) {
    if (!e || typeof e !== 'object') continue;
    const custom = sanitizeCustom(e.custom);
    if (!custom) continue;
    const name = typeof e.name === 'string' && e.name.trim() ? e.name.trim().slice(0, NAME_MAX) : 'My antenna';
    const band = meta.bands.find(b => b.id === e.band) || meta.bands.find(b => b.id === '20m') || meta.bands[0];
    out.push({ name, band: band.id, diameter: numIn(e.diameter, 0.5, 12, 2), custom });
  }
  return out;
}
function gridStep(span) {
  const raw = Math.max(span, 1e-6) / 8, p = 10 ** Math.floor(Math.log10(raw)), m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}
function designerBox(custom) {
  const b = { x0: 0, x1: 0, y0: 0, y1: 0, z0: 0, z1: 0 };
  for (const w of custom.wires) for (const p of w.points) {
    b.x0 = Math.min(b.x0, p[0]); b.x1 = Math.max(b.x1, p[0]);
    b.y0 = Math.min(b.y0, p[1]); b.y1 = Math.max(b.y1, p[1]);
    b.z1 = Math.max(b.z1, p[2]);
  }
  return b;
}
const VIEW_AXES = { top: [0, 1], front: [0, 2], side: [1, 2] };
const VIEW_TITLES = {
  top: 'Top view: x east →, y north ↑',
  front: 'Front view: x east →, z height ↑',
  side: 'Side view: y north →, z height ↑',
};

/* One projector for the 3-D view and the three flat views. `unproject` turns a screen position back into
   coordinates for a point being dragged, keeping the axis that the view cannot see. */
function designerProjector(view, W, H, custom) {
  const mode = view.mode || '3d';
  if (mode === '3d') {
    const f = designerFit(custom);
    const P = makeProjector(view, W, H, f.target, f.fit);
    return {
      mode, P,
      unproject(sx, sy, p, vertical) {
        if (vertical) return [p[0], p[1], unprojectAtXY(P, sy, p[0], p[1], p[2])];
        const [x, y] = unprojectAtZ(P, sx, sy, p[2], p[0], p[1]);
        return [x, y, p[2]];
      },
    };
  }
  const box = designerBox(custom), lo = [box.x0, box.y0, box.z0], hi = [box.x1, box.y1, box.z1];
  const [i, j] = VIEW_AXES[mode];
  const margin = 38;
  const s = Math.min((W - 2 * margin) / Math.max(hi[i] - lo[i], 4), (H - 2 * margin) / Math.max(hi[j] - lo[j], 4)) * (view.zoom || 1);
  const ca = (lo[i] + hi[i]) / 2, cb = (lo[j] + hi[j]) / 2;
  return {
    mode, scale: s, axes: [i, j], center: [ca, cb],
    P: p => [W / 2 + (p[i] - ca) * s, H / 2 - (p[j] - cb) * s],
    unproject(sx, sy, p) {
      const q = p.slice();
      q[i] = ca + (sx - W / 2) / s;
      q[j] = cb - (sy - H / 2) / s;
      return q;
    },
  };
}

function drawDesigner(ctx, W, H, st) {
  const { custom, view, sel } = st;
  ctx.clearRect(0, 0, W, H);
  const pr = designerProjector(view, W, H, custom), P = pr.P;
  const line = (a, b, style, width) => {
    const p = P(a), q = P(b);
    ctx.strokeStyle = style; ctx.lineWidth = width;
    ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); ctx.stroke();
  };
  ctx.font = '12px sans-serif';
  if (pr.mode === '3d') {
    const f = designerFit(custom);
    const g = Math.ceil(f.half / 2) * 2 + 2;
    for (let v = -g; v <= g; v += 2) {
      const col = v % 10 === 0 ? 'rgba(86,120,135,0.45)' : 'rgba(86,120,135,0.16)';
      line([v, -g, 0], [v, g, 0], col, 1);
      line([-g, v, 0], [g, v, 0], col, 1);
    }
    line([0, 0, 0], [0, g, 0], 'rgba(163,18,46,0.55)', 1.5);
    const n = P([0, g, 0]);
    ctx.fillStyle = 'rgba(163,18,46,0.8)'; ctx.textAlign = 'center';
    ctx.fillText('N', n[0], n[1] - 6);
    for (const w of custom.wires) for (const p of w.points) {
      if (p[2] > 0.01) line(p, [p[0], p[1], 0], 'rgba(16,36,46,0.18)', 1);
    }
  } else {
    const [i, j] = pr.axes, s = pr.scale;
    const step = gridStep(Math.max(W, H) / s);
    const aLo = pr.center[0] - W / 2 / s, aHi = pr.center[0] + W / 2 / s;
    const bLo = pr.center[1] - H / 2 / s, bHi = pr.center[1] + H / 2 / s;
    const at = (a, b) => { const p = [0, 0, 0]; p[i] = a; p[j] = b; return P(p); };
    ctx.textAlign = 'center'; ctx.fillStyle = MUTED;
    for (let a = Math.ceil(aLo / step) * step; a <= aHi; a += step) {
      const p = at(a, bLo), q = at(a, bHi);
      ctx.strokeStyle = Math.abs(a) < 1e-9 ? 'rgba(86,120,135,0.55)' : 'rgba(86,120,135,0.2)';
      ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(p[0], 0); ctx.lineTo(p[0], H); ctx.stroke();
      ctx.fillText(String(round3(a)), p[0], H - 6);
    }
    ctx.textAlign = 'left';
    for (let b = Math.ceil(bLo / step) * step; b <= bHi; b += step) {
      const p = at(aLo, b);
      ctx.strokeStyle = Math.abs(b) < 1e-9 ? 'rgba(86,120,135,0.55)' : 'rgba(86,120,135,0.2)';
      ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(0, p[1]); ctx.lineTo(W, p[1]); ctx.stroke();
      ctx.fillText(String(round3(b)), 4, p[1] - 3);
    }
    if (pr.mode !== 'top') {                                  // the ground
      const g0 = at(aLo, 0)[1];
      ctx.fillStyle = 'rgba(122,94,72,0.18)';
      ctx.fillRect(0, g0, W, Math.max(0, H - g0));
      ctx.strokeStyle = 'rgba(122,94,72,0.9)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(0, g0); ctx.lineTo(W, g0); ctx.stroke();
    }
    ctx.fillStyle = INK; ctx.textAlign = 'right';
    ctx.fillText(VIEW_TITLES[pr.mode] + '  (metres)', W - 8, 16);
    if (pr.mode === 'top') {
      const n = at(0, bHi);
      ctx.fillStyle = 'rgba(163,18,46,0.85)'; ctx.textAlign = 'center';
      ctx.fillText('N', n[0] + 10, 32);
    }
  }
  custom.wires.forEach((w, wi) => {
    const path = () => {
      ctx.beginPath();
      w.points.forEach((p, k) => { const q = P(p); if (k) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); });
    };
    ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    if (sel && sel.wire === wi) { path(); ctx.strokeStyle = 'rgba(242,183,5,0.7)'; ctx.lineWidth = 8; ctx.stroke(); }
    path(); ctx.strokeStyle = '#0b7a85'; ctx.lineWidth = 3; ctx.stroke();
  });
  custom.wires.forEach((w, wi) => w.points.forEach((p, pi) => {
    const q = P(p), on = sel && sel.wire === wi && sel.point === pi;
    ctx.beginPath(); ctx.arc(q[0], q[1], on ? 7 : 4, 0, Math.PI * 2);
    ctx.fillStyle = on ? '#f2b705' : '#fff'; ctx.fill();
    ctx.strokeStyle = '#075c65'; ctx.lineWidth = 2; ctx.stroke();
  }));
  const fp = P(feedPoint(custom));
  ctx.beginPath();
  ctx.moveTo(fp[0], fp[1] - 11); ctx.lineTo(fp[0] + 8, fp[1]); ctx.lineTo(fp[0], fp[1] + 11); ctx.lineTo(fp[0] - 8, fp[1]); ctx.closePath();
  ctx.strokeStyle = '#a3122e'; ctx.lineWidth = 2; ctx.stroke();
  ctx.fillStyle = '#a3122e'; ctx.textAlign = 'left'; ctx.fillText('source', fp[0] + 12, fp[1] - 8);
  return pr;
}
function pickDesignerPoint(custom, view, W, H, x, y, radius = 12) {
  const P = designerProjector(view, W, H, custom).P;
  let best = null, bd = radius * radius;
  custom.wires.forEach((w, wi) => w.points.forEach((p, pi) => {
    const q = P(p);
    const d = (q[0] - x) ** 2 + (q[1] - y) ** 2;
    if (d <= bd) { bd = d; best = { wire: wi, point: pi }; }
  }));
  return best;
}
function customLength(custom) {
  let t = 0;
  for (const w of custom.wires) for (let i = 1; i < w.points.length; i++) {
    t += Math.hypot(w.points[i][0] - w.points[i - 1][0], w.points[i][1] - w.points[i - 1][1], w.points[i][2] - w.points[i - 1][2]);
  }
  return t;
}


// Screen point -> (x, y) on the horizontal plane at height z (Newton iteration on the projector).
function unprojectAtZ(P, sx, sy, z, x0 = 0, y0 = 0) {
  let x = x0, y = y0;
  for (let i = 0; i < 20; i++) {
    const p = P([x, y, z]);
    const ex = sx - p[0], ey = sy - p[1];
    if (Math.hypot(ex, ey) < 0.02) break;
    const h = 0.01, px = P([x + h, y, z]), py = P([x, y + h, z]);
    const a = (px[0] - p[0]) / h, c = (px[1] - p[1]) / h, b = (py[0] - p[0]) / h, d = (py[1] - p[1]) / h;
    const det = a * d - b * c;
    if (Math.abs(det) < 1e-9) break;
    x += (d * ex - b * ey) / det;
    y += (-c * ex + a * ey) / det;
  }
  return [x, y];
}
// Screen height -> z for a point that stays above (x, y).
function unprojectAtXY(P, sy, x, y, z0 = 0) {
  let z = z0;
  for (let i = 0; i < 12; i++) {
    const p = P([x, y, z]), q = P([x, y, z + 0.01]);
    const dz = (q[1] - p[1]) / 0.01;
    if (Math.abs(dz) < 1e-9) break;
    z += (sy - p[1]) / dz;
  }
  return z;
}
// Every point that sits exactly where (wi, pi) does, so joined wires stay joined when it moves.
function coincidentPoints(custom, wi, pi) {
  const t = custom.wires[wi].points[pi], out = [];
  custom.wires.forEach((w, a) => w.points.forEach((p, b) => {
    if (p[0] === t[0] && p[1] === t[1] && p[2] === t[2]) out.push({ wire: a, point: b });
  }));
  return out;
}
function movePoints(custom, group, x, y, z) {
  const q = v => round3(Math.round(clamp(v, -COORD_LIMIT, COORD_LIMIT) * 10) / 10);
  const nz = round3(Math.round(clamp(z, 0, COORD_LIMIT) * 10) / 10);
  for (const g of group) custom.wires[g.wire].points[g.point] = [q(x), q(y), nz];
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    clamp, niceStep, decimalsForStep, compass, lerpColor, gainToT, dirVec, makeProjector,
    formatZ, formatFreq, fmtValue, polarPoint, polarRadius,
    prepareAntenna, sceneBounds, sceneProjector, unprojectGround, pickItems, pickTarget,
    objectFaces, visibleFaces, objectOutline, defaultObject, sanitizeGarden, serializeGarden, defaultGardenRaw,
    defaultCustom, sanitizeCustom, customAddWire, customRemoveWire, customVertices, customFeedXYZ, feedPoint, polyAt,
    customHeight, customSetHeight, customWireLength, fixFeed, MAX_CUSTOM_WIRES, MAX_CUSTOM_POINTS, MAX_CUSTOM_TOTAL, COORD_LIMIT,
    unprojectAtZ, unprojectAtXY, coincidentPoints, movePoints,
    bakeScale, sanitizeLibrary, drawDesigner, pickDesignerPoint, designerFit, designerProjector, designerBox, gridStep, customLength, MAX_LIBRARY,
    drawScene, drawSwr, drawPolar, polarSpecs, OBJECT_SPECS, MAX_ANTENNAS, MAX_OBJECTS, POS_RANGE,
  };
}
