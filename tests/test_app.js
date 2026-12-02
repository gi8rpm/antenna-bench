// Front-end tests. Run from the project root:  node tests/test_app.js
const assert = require('assert');
const path = require('path');
const { execFileSync } = require('child_process');
const app = require('../web/app.js');

let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log('ok   ' + name); }
  catch (e) { console.error('FAIL ' + name + '\n' + e.stack); process.exitCode = 1; }
}
const near = (a, b, tol = 1e-9) => assert.ok(Math.abs(a - b) <= tol, `${a} vs ${b}`);

// ---- real solver output for the draw tests
const root = path.resolve(__dirname, '..');
function solve(req) {
  const py = 'import json,sys; sys.path.insert(0,"backend"); from antlab import simulate; ' +
             'print(json.dumps(simulate.run(json.loads(sys.argv[1]))))';
  return JSON.parse(execFileSync('python3', ['-c', py, JSON.stringify(req)], { cwd: root, maxBuffer: 1 << 26 }));
}
const base = { design_mhz: 14.175, freq_mhz: 14.175, sweep: { start: 13.3, stop: 15.05, points: 11 } };

// ---- recording mock canvas context
function mockCtx() {
  const calls = [];
  const target = { calls };
  return new Proxy(target, {
    get(t, k) {
      if (k === 'calls') return calls;
      if (k in t) return t[k];
      return (...a) => { calls.push([k, a]); };
    },
    set(t, k, v) { t[k] = v; return true; },
  });
}
function finite(ctx) {
  for (const [name, args] of ctx.calls) {
    for (const a of args) {
      if (typeof a === 'number') assert.ok(Number.isFinite(a), `non-finite arg in ${name}: ${args}`);
    }
  }
}

test('niceStep', () => {
  assert.strictEqual(niceStepOf(1.2), 1); assert.strictEqual(niceStepOf(2.4), 2);
  assert.strictEqual(niceStepOf(4.9), 5); assert.strictEqual(niceStepOf(8), 10);
  assert.strictEqual(niceStepOf(0.03), 0.02);
  function niceStepOf(x) { return app.niceStep(x); }
});

test('decimalsForStep / fmtValue', () => {
  assert.strictEqual(app.decimalsForStep(1), 0);
  assert.strictEqual(app.decimalsForStep(0.5), 1);
  assert.strictEqual(app.decimalsForStep(0.005), 3);
  assert.strictEqual(app.decimalsForStep(0.001), 3);
  assert.strictEqual(app.fmtValue(95, '%', 0.1), '95.0%');
  assert.strictEqual(app.fmtValue(10, 'm', 0.5), '10.0 m');
  assert.strictEqual(app.fmtValue(3, '', 1), '3');
  assert.strictEqual(app.fmtValue(0.47, '\u03bb', 0.001), '0.470 \u03bb');
});

test('compass', () => {
  assert.strictEqual(app.compass(0), 'N'); assert.strictEqual(app.compass(90), 'E');
  assert.strictEqual(app.compass(180), 'S'); assert.strictEqual(app.compass(270), 'W');
  assert.strictEqual(app.compass(359), 'N'); assert.strictEqual(app.compass(-90), 'W');
  assert.strictEqual(app.compass(45), 'NE'); assert.strictEqual(app.compass(360), 'N');
});

test('dirVec: bearing 0 is north (+y), 90 is east (+x), theta 0 is up', () => {
  const n = app.dirVec(90, 0), e = app.dirVec(90, 90), u = app.dirVec(0, 123);
  near(n[0], 0); near(n[1], 1); near(n[2], 0, 1e-12);
  near(e[0], 1); near(e[1], 0, 1e-12);
  near(u[2], 1); near(u[0], 0); near(u[1], 0);
});

test('gainToT clamps', () => {
  assert.strictEqual(app.gainToT(10, 10, 30), 1);
  assert.strictEqual(app.gainToT(-100, 10, 30), 0);
  near(app.gainToT(-5, 10, 30), 0.5);
});

test('lerpColor endpoints and clamping', () => {
  assert.strictEqual(app.lerpColor(0), 'rgb(59,111,224)');
  assert.strictEqual(app.lerpColor(1), 'rgb(229,25,122)');
  assert.strictEqual(app.lerpColor(-3), app.lerpColor(0));
  assert.strictEqual(app.lerpColor(7), app.lerpColor(1));
});

test('formatZ / formatFreq', () => {
  assert.strictEqual(app.formatZ(41.04, 2.36), '41.0 + j2.4 \u03a9');
  assert.strictEqual(app.formatZ(50, -10), '50.0 \u2212 j10.0 \u03a9');
  assert.strictEqual(app.formatFreq(14.175), '14.175');
  assert.strictEqual(app.formatFreq(145.5), '145.50');
});

test('projector: target maps to centre, east is right, north is up from above, higher is up', () => {
  const T = [1, 2, 3];
  let p = app.makeProjector({ yaw: 0, pitch: 0.5, zoom: 1 }, 800, 600, T, 10);
  const c = p(T);
  near(c[0], 400); near(c[1], 300);
  assert.ok(p([T[0] + 1, T[1], T[2]])[0] > 400, 'east -> right');
  assert.ok(p([T[0], T[1], T[2] + 1])[1] < 300, 'up -> smaller y');
  const top = app.makeProjector({ yaw: 0, pitch: Math.PI / 2, zoom: 1 }, 800, 600, T, 10);
  assert.ok(top([T[0], T[1] + 1, T[2]])[1] < 300, 'north is up on screen when seen from above');
  const far = p([T[0], T[1] + 5, T[2]]), near1 = p([T[0], T[1] - 5, T[2]]);
  assert.ok(far[2] > near1[2], 'north is farther away from a southern camera');
  const z2 = app.makeProjector({ yaw: 0, pitch: 0.5, zoom: 2 }, 800, 600, T, 10);
  near((z2([T[0] + 1, T[1], T[2]])[0] - 400) / (p([T[0] + 1, T[1], T[2]])[0] - 400), 2, 1e-9);
});

test('polar geometry', () => {
  let p = app.polarPoint('az', 100, 100, 50, 0);   near(p[0], 100); near(p[1], 50);     // north: up
  p = app.polarPoint('az', 100, 100, 50, 90);      near(p[0], 150); near(p[1], 100);    // east: right
  p = app.polarPoint('el', 100, 100, 50, 0);       near(p[0], 150); near(p[1], 100);    // front horizon: right
  p = app.polarPoint('el', 100, 100, 50, 90);      near(p[0], 100); near(p[1], 50);     // zenith: up
  p = app.polarPoint('el', 100, 100, 50, 180);     near(p[0], 50);  near(p[1], 100, 1e-9); // back horizon: left
  assert.strictEqual(app.polarRadius(10, 10, 80), 80);
  assert.strictEqual(app.polarRadius(-50, 10, 80), 0);
  near(app.polarRadius(-5, 10, 80), 40);
});


// ------------------------------------------------------------ garden tests
const meta = JSON.parse(execFileSync('python3', ['-c',
  'import json,sys; sys.path.insert(0,"backend"); from antlab import simulate; print(json.dumps(simulate.meta()))'],
  { cwd: root }));

test('unprojectGround inverts the projector for many views and points', () => {
  const views = [{ yaw: -0.55, pitch: 0.5, zoom: 1 }, { yaw: 2.2, pitch: 1.1, zoom: 2 }, { yaw: 0, pitch: 0.2, zoom: 0.6 }, { yaw: -3, pitch: 1.4, zoom: 3 }];
  for (const v of views) {
    const proj = app.makeProjector(v, 900, 700, [0, 0, 4], 30);
    for (const [x, y] of [[0, 0], [10, -7], [-20, 15], [25, 25], [-5, -30]]) {
      const p = proj([x, y, 0]);
      const g = app.unprojectGround(proj, p[0], p[1], [0, 0]);
      assert.ok(g, `no solution for ${x},${y} in view ${JSON.stringify(v)}`);
      near(g[0], x, 0.05); near(g[1], y, 0.05);
    }
  }
});

function cameraPos(v, target, fit) {
  const dist = fit * 4, cp = Math.cos(v.pitch), sp = Math.sin(v.pitch);
  const y1 = -dist * cp, z = dist * sp;
  const cy = Math.cos(v.yaw), sy = Math.sin(v.yaw);
  return [target[0] + y1 * sy, target[1] + y1 * cy, target[2] + z];
}
function normalOf(pts) {
  const a = pts[0], b = pts[1], c = pts[2];
  const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], w = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  return [u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]];
}

test('back-face culling matches the camera position for houses and trees', () => {
  const objs = [
    { type: 'house', x: 3, y: -2, w: 10, d: 6, h: 5, roof: 2.5, rot: 0 },
    { type: 'house', x: -4, y: 5, w: 8, d: 5, h: 4, roof: 0, rot: 37 },
    { type: 'tree', x: 6, y: 6, h: 10 },
  ];
  const target = [0, 0, 5], fit = 30;
  const views = [{ yaw: -0.55, pitch: 0.5, zoom: 1 }, { yaw: 1.9, pitch: 0.9, zoom: 1 }, { yaw: 3.5, pitch: 0.25, zoom: 1 }, { yaw: -2, pitch: 1.3, zoom: 1 }];
  for (const v of views) {
    const proj = app.makeProjector(v, 900, 700, target, fit);
    const cam = cameraPos(v, target, fit);
    for (const o of objs) {
      const faces = app.objectFaces(o);
      const vis = app.visibleFaces(faces, proj);
      let expected = 0;
      for (const f of faces) {
        const n = normalOf(f.pts);
        const c = f.pts.reduce((s, p) => [s[0] + p[0] / f.pts.length, s[1] + p[1] / f.pts.length, s[2] + p[2] / f.pts.length], [0, 0, 0]);
        if (n[0] * (cam[0] - c[0]) + n[1] * (cam[1] - c[1]) + n[2] * (cam[2] - c[2]) > 0) expected++;
      }
      assert.strictEqual(vis.length, expected, `${o.type} view ${JSON.stringify(v)}: ${vis.length} visible vs ${expected} facing the camera`);
      for (let i = 1; i < vis.length; i++) assert.ok(vis[i - 1].depth >= vis[i].depth, 'sorted far to near');
    }
  }
});

test('house geometry: dimensions, rotation and height', () => {
  const o = { type: 'house', x: 10, y: 20, w: 8, d: 4, h: 5, roof: 3, rot: 0 };
  const pts = app.objectFaces(o).flatMap(f => f.pts);
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]), zs = pts.map(p => p[2]);
  near(Math.min(...xs), 6); near(Math.max(...xs), 14);
  near(Math.min(...ys), 18); near(Math.max(...ys), 22);
  near(Math.min(...zs), 0); near(Math.max(...zs), 8);
  const r = app.objectFaces({ ...o, rot: 90 }).flatMap(f => f.pts);
  near(Math.max(...r.map(p => p[0])) - Math.min(...r.map(p => p[0])), 4, 1e-9);
  near(Math.max(...r.map(p => p[1])) - Math.min(...r.map(p => p[1])), 8, 1e-9);
  assert.strictEqual(app.objectFaces({ ...o, roof: 0 }).length, 5);
});

test('sanitizeGarden: safe against bad input, clamps, drops unknown things', () => {
  for (const bad of [null, undefined, 5, 'x', [], {}, { antennas: [] }, { antennas: [{ cfg: { antenna: 'teapot' } }] }]) {
    assert.throws(() => app.sanitizeGarden(bad, meta), Error);
  }
  const g = app.sanitizeGarden({
    ground: 'lava',
    antennas: [{ cfg: { antenna: 'yagi', band: 'nope', freq: 9999, params: { elements: 99, height_m: -5, bogus: 1 }, z0: 7, diameter: 'x', rotation: 1e9 }, x: 1e9, y: 'q' },
               { cfg: { antenna: 'dipole', band: '40m' }, x: 5, y: 6 }],
    objects: [{ type: 'house', x: 0, y: 0, w: 1e6, roof: -3, rot: NaN }, { type: 'ufo', x: 0, y: 0 }, null, { type: 'tree', x: 1, y: 1, h: 3 }],
  }, meta);
  assert.strictEqual(g.ground, 'average');
  assert.strictEqual(g.antennas.length, 2);
  const y = g.antennas[0];
  assert.strictEqual(y.cfg.band, '20m');
  assert.ok(y.cfg.freq >= 14 && y.cfg.freq <= 14.35);
  assert.strictEqual(y.cfg.params.elements, 6);
  assert.strictEqual(y.cfg.params.height_m, 2);
  assert.ok(!('bogus' in y.cfg.params));
  assert.strictEqual(y.cfg.z0, 50); assert.strictEqual(y.cfg.diameter, 2); assert.strictEqual(y.cfg.rotation, 359);
  assert.strictEqual(y.x, app.POS_RANGE); assert.strictEqual(y.y, 0);
  assert.strictEqual(g.objects.length, 2);
  assert.strictEqual(g.objects[0].w, 30); assert.strictEqual(g.objects[0].roof, 0); assert.strictEqual(g.objects[0].rot, 0);
  const capped = app.sanitizeGarden({ antennas: Array.from({ length: 50 }, () => ({ cfg: { antenna: 'dipole' }, x: 0, y: 0 })),
                                      objects: Array.from({ length: 80 }, () => ({ type: 'tree' })) }, meta);
  assert.strictEqual(capped.antennas.length, app.MAX_ANTENNAS);
  assert.strictEqual(capped.objects.length, app.MAX_OBJECTS);
});

test('default garden is valid and survives save and load unchanged', () => {
  const g = app.sanitizeGarden(app.defaultGardenRaw(meta), meta);
  assert.strictEqual(g.antennas.length, 3);
  assert.ok(g.objects.some(o => o.type === 'house'));
  const again = app.sanitizeGarden(JSON.parse(JSON.stringify(app.serializeGarden({
    ground: g.ground, antennas: g.antennas, objects: g.objects.map((o, i) => ({ id: i, ...o })),
  }))), meta);
  assert.deepStrictEqual(again, g);
});

function gardenState(ground, view) {
  const raw = app.sanitizeGarden(app.defaultGardenRaw(meta), meta);
  const ants = raw.antennas.map((a, i) => {
    const b = meta.bands.find(x => x.id === a.cfg.band);
    let res = null;
    try {
      res = solve({
        antenna: a.cfg.antenna, params: a.cfg.params, design_mhz: b.centre, freq_mhz: a.cfg.freq,
        sweep: { start: b.sweep_start, stop: b.sweep_stop, points: 9 }, ground,
        z0: a.cfg.z0, wire_radius_mm: a.cfg.diameter / 2, rotation_deg: a.cfg.rotation,
      });
    } catch (e) {
      assert.ok(ground === 'free' && a.cfg.antenna === 'vertical', 'only a ground-standing vertical may fail, in free space');
    }
    return { id: i + 1, x: a.x, y: a.y, result: res, scene: res ? app.prepareAntenna(res, a.x, a.y) : null, label: `${b.label} ${a.cfg.antenna}` };
  });
  return {
    view: view || { yaw: -0.55, pitch: 0.5, zoom: 1 }, antennas: ants,
    objects: raw.objects.map((o, i) => ({ id: 100 + i, ...o })),
    activeId: 1, selObj: 0, showPattern: true, showFootprints: true, showGround: true, hasGround: ground !== 'free',
  };
}

test('prepareAntenna: offsets by position, footprint is a sensible ground shadow', () => {
  const st = gardenState('average');
  const [yagi, , vert] = st.antennas;
  near(yagi.scene.origin[0], yagi.result.geometry.feed[0] + yagi.x, 1e-9);
  near(yagi.scene.origin[1], yagi.result.geometry.feed[1] + yagi.y, 1e-9);
  assert.strictEqual(yagi.scene.footprint.length, yagi.result.pattern.bearing.length - 1);
  for (const p of yagi.scene.footprint) { assert.strictEqual(p[2], 0); p.forEach(v => assert.ok(Number.isFinite(v))); }
  const radii = vert.scene.footprint.map(p => Math.hypot(p[0] - vert.scene.origin[0], p[1] - vert.scene.origin[1]));
  assert.ok(Math.max(...radii) / Math.min(...radii) < 1.2, 'vertical footprint is roughly circular');
  const yr = yagi.scene.footprint.map(p => Math.hypot(p[0] - yagi.scene.origin[0], p[1] - yagi.scene.origin[1]));
  assert.ok(Math.max(...yr) / Math.min(...yr) > 2, 'yagi footprint is directional');
  for (const row of yagi.scene.verts) for (const v of row) assert.ok(v[2] >= yagi.scene.origin[2] - 1e-9);
});

test('sceneBounds contains every antenna and object, and copes with an empty garden', () => {
  const st = gardenState('average');
  const b = app.sceneBounds(st.antennas, st.objects);
  for (const o of st.objects) assert.ok(Math.abs(o.x) < b.half && Math.abs(o.y) < b.half);
  for (const a of st.antennas) assert.ok(Math.abs(a.x) < b.half && Math.abs(a.y) < b.half);
  assert.ok(b.top >= 12 && b.fit > b.half);
  const empty = app.sceneBounds([], []);
  assert.ok(empty.half > 0 && empty.fit > 0);
});

test('picking: antenna, house and empty ground', () => {
  const st = gardenState('average');
  const { proj } = app.sceneProjector(st, 900, 700);
  const items = app.pickItems(st);
  const yagi = st.antennas[0];
  let q = proj(yagi.scene.feed);
  let hit = app.pickTarget(items, proj, q[0] + 3, q[1] - 2, 22);
  assert.deepStrictEqual([hit.kind, hit.id], ['antenna', 1]);
  q = proj([yagi.x, yagi.y, 0]);
  assert.strictEqual(app.pickTarget(items, proj, q[0], q[1], 22).id, 1);
  const house = st.objects.find(o => o.type === 'house');
  q = proj([house.x, house.y, 0]);
  hit = app.pickTarget(items, proj, q[0], q[1], 22);
  assert.deepStrictEqual([hit.kind, hit.id], ['object', house.id]);
  assert.strictEqual(app.pickTarget(items, proj, 2, 2, 22), null);
});

for (const [ground, name] of [['average', 'real ground'], ['perfect', 'perfect ground'], ['free', 'free space']]) {
  test('draw the whole garden: ' + name, () => {
    const st = gardenState(ground);
    for (const view of [{ yaw: -0.55, pitch: 0.5, zoom: 1 }, { yaw: 3, pitch: 1.5, zoom: 4 }, { yaw: 0, pitch: 0.05, zoom: 0.4 }]) {
      const ctx = mockCtx();
      app.drawScene(ctx, 900, 700, { ...st, view });
      finite(ctx);
      assert.ok(ctx.calls.filter(c => c[0] === 'stroke').length > 30);
      assert.ok(ctx.calls.filter(c => c[0] === 'fill').length > 10);
    }
    const variants = [
      { selObj: 100 }, { showPattern: false }, { showFootprints: false }, { showGround: false },
      { antennas: st.antennas.map((a, i) => i === 1 ? { ...a, result: null, scene: null } : a) },
      { antennas: st.antennas.map(a => ({ ...a, result: null, scene: null })) },
      { objects: [] },
    ];
    for (const v of variants) { const ctx = mockCtx(); app.drawScene(ctx, 700, 500, { ...st, ...v }); finite(ctx); }
    const res = st.antennas[0].result;
    const c3 = mockCtx(); app.drawSwr(c3, 380, 214, res, { start: 14.0, stop: 14.35 }); finite(c3);
    const { azSpec, elSpec } = app.polarSpecs(res);
    assert.strictEqual(elSpec.half, ground !== 'free');
    const c5 = mockCtx(); app.drawPolar(c5, 180, 180, azSpec); finite(c5);
    const c6 = mockCtx(); app.drawPolar(c6, 180, 180, elSpec); finite(c6);
    assert.strictEqual(elSpec.series[0].pts.length, 2 * res.cuts.elevation.elevation.length);
  });
}

test('footprints are only drawn when there is ground', () => {
  const a = mockCtx(); app.drawScene(a, 900, 700, gardenState('free'));
  const b = mockCtx(); app.drawScene(b, 900, 700, gardenState('average'));
  assert.ok(b.calls.filter(c => c[0] === 'fill').length > a.calls.filter(c => c[0] === 'fill').length);
});


// ---- custom antennas
test('sanitizeCustom: clamps, drops junk, repairs the feed, splits old polylines', () => {
  assert.strictEqual(app.sanitizeCustom(null), null);
  assert.strictEqual(app.sanitizeCustom({ wires: [{ points: [[0, 0, 1]] }] }), null);
  const c = app.sanitizeCustom({
    wires: [{ points: [[1e9, 'x', 5], [0, 0, 5], [1, 2], [2, 0, 5]], radius_mm: 1e6 }, 'bad', { points: [[0, 0, 1], [1, 0, 1]], segments: 9999 }],
    feed: { wire: 99, pos: 7 },
  });
  assert.strictEqual(c.wires.length, 3);                          // the 3-point polyline became two straight wires
  assert.ok(c.wires.every(w => w.points.length === 2));
  assert.strictEqual(c.wires[0].points[0][0], app.COORD_LIMIT);
  assert.strictEqual(c.wires[0].points[0][1], 0);
  assert.ok(c.wires[0].radius_mm <= 25 && c.wires[1].radius_mm === c.wires[0].radius_mm);
  assert.strictEqual(c.wires[2].segments, 100);
  assert.ok(c.feed.wire >= 0 && c.feed.wire < c.wires.length && c.feed.pos >= 0 && c.feed.pos <= 1);
  const old = app.sanitizeCustom({ wires: [{ points: [[-4, 0, 10], [0, 0, 10], [4, 0, 10]] }], feed: { wire: 0, point: 1 } });
  assert.deepStrictEqual(old.feed, { wire: 0, pos: 1 });          // the old vertex 1 is the end of the first piece
  const many = { wires: Array.from({ length: 80 }, (_, i) => ({ points: [[i, 0, 3], [i, 1, 3]] })) };
  const m = app.sanitizeCustom(many);
  assert.ok(m.wires.length <= app.MAX_CUSTOM_WIRES);
});

test('custom edit helpers respect limits and keep the feed valid', () => {
  const c = app.defaultCustom(14.175);
  assert.strictEqual(c.wires[0].points.length, 2);
  assert.ok(app.customAddWire(c));
  assert.strictEqual(c.wires.length, 2);
  c.feed = { wire: 1, pos: 0.5 };
  assert.ok(app.customRemoveWire(c, 1));
  assert.ok(!app.customRemoveWire(c, 0), 'the last wire stays');
  assert.ok(c.feed.wire < c.wires.length);
  for (let i = 0; i < 100; i++) app.customAddWire(c);
  assert.ok(c.wires.length <= app.MAX_CUSTOM_WIRES);
  const f = app.feedPoint(app.defaultCustom(14.175));
  near(f[0], 0, 1e-9); near(f[2], 10, 1e-9);
});

test('height: read the lowest point, set it, and it clamps', () => {
  const c = app.defaultCustom(14.175);
  assert.strictEqual(app.customHeight(c), 10);
  app.customAddWire(c);
  app.customSetHeight(c, 6);
  assert.strictEqual(app.customHeight(c), 6);
  assert.ok(c.wires.every(w => w.points.every(p => p[2] >= 6)));
  app.customSetHeight(c, -5);
  assert.strictEqual(app.customHeight(c), 0);
  app.customSetHeight(c, 1e9);
  assert.strictEqual(app.customHeight(c), app.COORD_LIMIT);
});

test('sanitizeGarden keeps a custom antenna and its name through save and load', () => {
  const raw = JSON.parse(JSON.stringify(app.defaultGardenRaw(meta)));
  raw.antennas[0].cfg.antenna = 'custom';
  raw.antennas[0].cfg.name = '  My Beam <b>  ';
  raw.antennas[0].cfg.custom = app.defaultCustom(14.175);
  const g = app.sanitizeGarden(raw, meta);
  assert.strictEqual(g.antennas[0].cfg.antenna, 'custom');
  assert.ok(g.antennas[0].cfg.name.length <= 24 && g.antennas[0].cfg.name.startsWith('My Beam'));
  assert.strictEqual(g.antennas[0].cfg.custom.wires.length, 1);
  const again = app.sanitizeGarden(JSON.parse(JSON.stringify(app.serializeGarden({
    ground: g.ground, antennas: g.antennas, objects: g.objects.map((o, i) => ({ id: i, ...o })),
  }))), meta);
  assert.deepStrictEqual(again.antennas[0].cfg.custom, g.antennas[0].cfg.custom);
  // a custom antenna with no usable shape falls back to a preset instead of breaking
  raw.antennas[0].cfg.custom = { wires: [] };
  const h = app.sanitizeGarden(raw, meta);
  assert.notStrictEqual(h.antennas[0].cfg.antenna === 'custom' && !h.antennas[0].cfg.custom, true);
});

const customReq = {
  antenna: 'custom', params: { scale_pct: 110 },
  custom: { wires: [{ points: [[-4, 0, 10], [0, 0, 10]] }, { points: [[0, 0, 10], [4, 0, 10]] }, { points: [[4, 0, 10], [4, 3, 12]], radius_mm: 3, segments: 6 }], feed: { wire: 0, pos: 1 } },
  ground: 'average', rotation_deg: 30,
};

test('customVertices lands on the same corners as the solver', () => {
  const res = solve({ ...base, ...customReq });
  const mine = app.customVertices({ antenna: 'custom', params: customReq.params, rotation: 30, custom: customReq.custom });
  assert.strictEqual(mine.length, res.geometry.wires.length);
  mine.forEach((w, i) => {
    const theirs = res.geometry.wires[i].points;
    for (const [mp, tp] of [[w[0], theirs[0]], [w[w.length - 1], theirs[theirs.length - 1]]]) {
      near(mp[0], tp[0], 0.01); near(mp[1], tp[1], 0.01); near(mp[2], tp[2], 0.01);
    }
  });
});

test('drawScene draws custom antennas, selected point and unsolved ones', () => {
  const res = solve({ ...base, ...customReq });
  const cfg = { antenna: 'custom', params: customReq.params, rotation: 30, custom: customReq.custom };
  const st = gardenState('average');
  st.antennas[0] = { id: 1, x: 0, y: 0, cfg, sel: { wire: 0, point: 1 }, label: 'Custom',
    result: res, scene: app.prepareAntenna(res, 0, 0) };
  const c1 = mockCtx(); app.drawScene(c1, 900, 700, st); finite(c1);
  st.antennas[0] = { ...st.antennas[0], result: null, scene: null };
  const c2 = mockCtx(); app.drawScene(c2, 900, 700, st); finite(c2);
  const b = app.sceneBounds(st.antennas, st.objects);
  for (const w of app.customVertices(cfg)) for (const p of w) {
    assert.ok(Math.abs(p[0]) <= b.half + 1e-6 && Math.abs(p[1]) <= b.half + 1e-6, 'bounds cover the custom wires');
  }
});


// ---- antenna designer helpers
test('bakeScale writes the scale into the coordinates and matches customVertices', () => {
  const cfg = { antenna: 'custom', params: { scale_pct: 125 }, rotation: 0, custom: JSON.parse(JSON.stringify(customReq.custom)) };
  const expected = app.customVertices(cfg);
  app.bakeScale(cfg);
  assert.strictEqual(cfg.params.scale_pct, 100);
  const after = app.customVertices(cfg);
  after.forEach((w, i) => w.forEach((p, j) => p.forEach((v, k) => near(v, expected[i][j][k], 0.002))));
  assert.ok(cfg.custom.wires.every(w => w.points.every(p => p[2] >= 0)));
});

test('unprojectAtZ / unprojectAtXY invert the projector', () => {
  for (const view of [{ yaw: -0.6, pitch: 0.45, zoom: 1 }, { yaw: 2, pitch: 1.2, zoom: 2.5 }, { yaw: 0, pitch: 0.2, zoom: 0.6 }]) {
    const P = app.makeProjector(view, 700, 500, [0, 0, 4], 14);
    for (const [x, y, z] of [[3, -2, 5], [-6, 7, 0], [0, 0, 9.5]]) {
      const s = P([x, y, z]);
      const [rx, ry] = app.unprojectAtZ(P, s[0], s[1], z, 0, 0);
      near(rx, x, 0.01); near(ry, y, 0.01);
      near(app.unprojectAtXY(P, s[1], x, y, 1), z, 0.01);
    }
  }
});

test('moving a point moves everything joined to it, and keeps values sane', () => {
  const c = JSON.parse(JSON.stringify(customReq.custom));          // wire 2 starts where wire 1 ends
  const group = app.coincidentPoints(c, 0, 1);
  assert.strictEqual(group.length, 2);
  app.movePoints(c, group, 5.04, -1.26, 8.77);
  assert.deepStrictEqual(c.wires[0].points[1], c.wires[1].points[0]);
  assert.deepStrictEqual(c.wires[0].points[1], [5, -1.3, 8.8]);
  app.movePoints(c, group, 1e9, -1e9, -5);
  assert.deepStrictEqual(c.wires[0].points[1], [app.COORD_LIMIT, -app.COORD_LIMIT, 0]);
});

test('designer: picking and drawing in every view, and the saved library', () => {
  const c = app.defaultCustom(14.175);
  c.wires.push({ points: [[c.wires[0].points[1][0], 0, 10], [c.wires[0].points[1][0], 0, 7]] });
  for (const mode of ['3d', 'top', 'front', 'side']) {
    const view = { mode, yaw: -0.6, pitch: 0.45, zoom: 1 };
    const pr = app.designerProjector(view, 600, 400, c);
    const q = pr.P(c.wires[0].points[1]);
    const hit = app.pickDesignerPoint(c, view, 600, 400, q[0] + 3, q[1] - 2);
    assert.ok(hit && hit.wire <= 1, 'picks an end in ' + mode);
    assert.strictEqual(app.pickDesignerPoint(c, view, 600, 400, 2, 2), null);
    const ctx = mockCtx();
    app.drawDesigner(ctx, 600, 400, { custom: c, view, sel: { wire: 0, point: 1 } });
    finite(ctx);
    if (mode !== '3d') {                                           // flat views: dragging keeps the hidden axis
      const p = c.wires[0].points[1];
      const r = pr.unproject(q[0] + 20, q[1] - 20, p);
      const hidden = 3 - pr.axes[0] - pr.axes[1];
      assert.strictEqual(r[hidden], p[hidden]);
      near(pr.P(r)[0], q[0] + 20, 1e-6); near(pr.P(r)[1], q[1] - 20, 1e-6);
    }
  }
  assert.ok(app.customLength(c) > 8 && app.customLength(c) < 15);
  const lib = app.sanitizeLibrary([
    { name: '  Loop A  ', band: '40m', diameter: 3, custom: c }, { name: 'bad', custom: { wires: [] } }, 7, null,
    { custom: c, band: 'nope', diameter: 999 },
  ], meta);
  assert.strictEqual(lib.length, 2);
  assert.strictEqual(lib[0].name, 'Loop A');
  assert.strictEqual(lib[1].name, 'My antenna');
  assert.strictEqual(lib[1].diameter, 12);
  assert.ok(meta.bands.some(b => b.id === lib[1].band));
  assert.deepStrictEqual(app.sanitizeLibrary('x', meta), []);
  assert.strictEqual(app.sanitizeLibrary(Array(100).fill({ custom: c }), meta).length, app.MAX_LIBRARY);
});

test('the house setting is validated and survives save and load', () => {
  const raw = JSON.parse(JSON.stringify(app.defaultGardenRaw(meta)));
  assert.strictEqual(app.sanitizeGarden(raw, meta).houseEffect, meta.default_house_material);
  raw.houseEffect = 'metal';
  const g = app.sanitizeGarden(raw, meta);
  assert.strictEqual(g.houseEffect, 'metal');
  const out = app.serializeGarden({ ground: g.ground, houseEffect: g.houseEffect, antennas: g.antennas, objects: g.objects.map((o, i) => ({ id: i, ...o })) });
  assert.strictEqual(app.sanitizeGarden(JSON.parse(JSON.stringify(out)), meta).houseEffect, 'metal');
  for (const bad of ['granite', 7, null, {}, '__proto__']) {
    raw.houseEffect = bad;
    assert.strictEqual(app.sanitizeGarden(raw, meta).houseEffect, meta.default_house_material);
  }
  assert.ok(meta.house_materials.some(m => m.id === 'off'));
});

test('antenna names of any type are kept, trimmed and limited', () => {
  const raw = JSON.parse(JSON.stringify(app.defaultGardenRaw(meta)));
  raw.antennas[0].cfg.name = '  Front garden beam with a very long name indeed  ';
  raw.antennas[1].cfg.name = 42;
  const g = app.sanitizeGarden(raw, meta);
  assert.ok(g.antennas[0].cfg.name.length <= 24 && g.antennas[0].cfg.name.startsWith('Front garden'));
  assert.strictEqual(g.antennas[1].cfg.name, undefined);
});

console.log(`\n${passed} passed`);
