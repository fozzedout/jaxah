import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const S = createRequire(import.meta.url)('./slope.js');
const dims = { width: 1920, height: 1000 };
const json = (v) => JSON.stringify(v);
const size = { w: 0.5, h: 0.5 };

function withFlat(ids) {
  let s = S.emptySlope();
  for (const id of ids) s = S.addWindow(s, id, size, 'flat');
  return s;
}

test('constants', () => {
  assert.equal(S.SLOPE_MIN_WIDTH, 1400);
  assert.equal(S.GAP, 12);
  assert.equal(S.DOCK_WIDTH, 112);
  assert.equal(S.DOCK_HEIGHT, 92);
  assert.equal(S.SLOPE_MIN_SCALE, 0.2);
});

test('addWindow flat lands in the middle half at scale 1', () => {
  const s = S.addWindow(S.emptySlope(), 'a', size, 'flat');
  const p = S.layoutSlope(s, dims).a;
  assert.equal(p.mode, 'flat');
  assert.equal(p.scale, 1);
  assert.ok(p.x >= dims.width / 4 && p.x <= (dims.width * 3) / 4);
  assert.ok(p.y > dims.height / 4 && p.y < (dims.height * 3) / 4);
});

test("sendWindow to 'L' gives mode slope with 0 < scale < 1 and x < width/4", () => {
  let s = S.addWindow(S.emptySlope(), 'a', size, 'flat');
  s = S.sendWindow(s, 'a', 'L');
  assert.equal(s.wins.a.where, 'L');
  const p = S.layoutSlope(s, dims).a;
  assert.equal(p.mode, 'slope');
  assert.ok(p.scale > 0 && p.scale < 1, `scale ${p.scale}`);
  assert.ok(p.x < dims.width / 4, `x ${p.x}`);
});

test('a slope ranks by attention: newest biggest and nearest the flat, oldest icons only when full', () => {
  let s = S.emptySlope();
  const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'];
  for (const id of ids) s = S.addWindow(s, id, size, 'flat');
  for (const id of ids) s = S.sendWindow(s, id, 'L');
  const placed = S.layoutSlope(s, dims);
  assert.equal(ids.filter((id) => placed[id].mode === 'slope').length, ids.length);
  assert.ok(placed.j.scale > placed.a.scale, `newest ${placed.j.scale} > oldest ${placed.a.scale}`);
  assert.ok(placed.j.x > placed.a.x, `newest nearer the flat ${placed.j.x} > ${placed.a.x}`);
  assert.ok(ids.every((id) => placed[id].scale >= S.SLOPE_MIN_SCALE));

  let many = S.emptySlope();
  const crowd = Array.from({ length: 12 }, (_, i) => 'w' + i);
  for (const id of crowd) many = S.addWindow(many, id, size, 'flat');
  for (const id of crowd) many = S.sendWindow(many, id, 'L');
  const packed = S.layoutSlope(many, dims);
  const open = crowd.filter((id) => packed[id].mode === 'slope');
  assert.ok(crowd.some((id) => packed[id].mode === 'dock'), json(packed));
  assert.equal(packed.w11.mode, 'slope', 'most recently attended stays a window');
  assert.equal(packed.w0.mode, 'dock', 'least recently attended becomes an icon first');
  assert.ok(open.every((id) => packed[id].scale >= S.SLOPE_MIN_SCALE));
  for (let i = 0; i < open.length; i++) for (let j = i + 1; j < open.length; j++) {
    const a = packed[open[i]], b = packed[open[j]];
    const overlap = Math.abs(a.x - b.x) < (a.width * a.scale + b.width * b.scale) / 2 + S.GAP - 1e-6 &&
      Math.abs(a.y - b.y) < (a.height * a.scale + b.height * b.scale) / 2 + S.GAP - 1e-6;
    assert.equal(overlap, false, `${open[i]} overlaps ${open[j]}`);
  }
});

test('minimise sends a window to dock', () => {
  let s = S.addWindow(S.emptySlope(), 'a', size, 'flat');
  s = S.minimise(s, 'a');
  assert.equal(s.wins.a.want, 0);
  assert.equal(S.layoutSlope(s, dims).a.mode, 'dock');
});

test('toggleMax fills the flat, sends others to slopes, and restores only its own size', () => {
  let s = withFlat(['a', 'b', 'c']);
  const rA = { ...s.wins.a.r };
  const beforeB = { ...s.wins.b.r };

  const maxed = S.toggleMax(s, 'a');
  assert.deepEqual(maxed.wins.a.r, { x: 0, y: 0, w: 1, h: 1 });
  assert.equal(maxed.wins.a.where, 'flat');
  assert.equal(S.layoutSlope(maxed, dims).a.mode, 'flat');
  for (const id of ['b', 'c']) {
    assert.notEqual(maxed.wins[id].where, 'flat');
    assert.equal(S.layoutSlope(maxed, dims)[id].mode, 'slope');
  }

  const restored = S.toggleMax(maxed, 'a');
  assert.deepEqual(restored.wins.a.r, rA);
  assert.equal(restored.wins.a.was, null);
  assert.notEqual(restored.wins.b.where, 'flat');
  assert.deepEqual(restored.wins.b.r, beforeB);
  assert.notEqual(restored.wins.c.where, 'flat');
  assert.equal(restored.cleared, null);
});

test('dropWindow at centre lands flat, x=5 as icon lands dock', () => {
  let s = withFlat(['a', 'b']);
  s = S.liftWindow(s, 'a');
  const centred = S.dropWindow(s, 'a', dims.width / 2, dims.height / 2, dims, false);
  assert.equal(centred.wins.a.where, 'flat');
  assert.equal(S.layoutSlope(centred, dims).a.mode, 'flat');

  const icon = S.dropWindow(s, 'a', 5, dims.height / 2, dims, true);
  assert.equal(icon.wins.a.where, 'L');
  assert.equal(S.layoutSlope(icon, dims).a.mode, 'dock');

  const low = S.dropWindow(s, 'a', 100, dims.height / 2, dims, false);
  assert.equal(low.wins.a.where, 'L');
  assert.equal(S.layoutSlope(low, dims).a.mode, 'slope');
  assert.ok(S.layoutSlope(low, dims).a.scale >= S.SLOPE_MIN_SCALE);
});

test('attention never pulls a window dropped low back above its drop depth', () => {
  let s = withFlat(['a', 'b']);
  s = S.dropWindow(S.liftWindow(s, 'a'), 'a', 300, 500, dims, false);
  s = S.seeWindow(s, 'b');
  const p = S.layoutSlope(s, dims);
  assert.ok(p.a.x <= s.wins.a.want * (dims.width / 4) + 1e-6, `a stayed at its depth ${p.a.x}`);
  assert.ok(p.b.scale >= p.a.scale && p.b.x >= p.a.x, 'b attended is bigger and nearer the flat');
});

test('nextActive chooses the most recently attended slope window when the flat is empty', () => {
  let s = withFlat(['a', 'b', 'c']);
  s = S.sendWindow(s, 'a', 'L');
  s = S.sendWindow(s, 'b', 'R');
  s = S.sendWindow(s, 'c', 'L');
  s.wins.a.v = 0.1;
  s.wins.b.v = 0.5;
  s.wins.c.v = 0.9;
  assert.equal(S.nextActive(s, dims), 'c');
  s = S.seeWindow(s, 'b');
  assert.equal(S.nextActive(s, dims), 'b');
});

test('carriedScale is 1 at centre and < 1 near the edge', () => {
  const s = S.addWindow(S.emptySlope(), 'a', size, 'flat');
  const r = s.wins.a.r;
  assert.equal(S.carriedScale(dims.width / 2, r, dims), 1);
  assert.ok(S.carriedScale(100, r, dims) < 1);
});

test('resizeWindow east edge grows w and respects minimum', () => {
  const s = S.addWindow(S.emptySlope(), 'a', size, 'flat');
  const r = s.wins.a.r;
  const grown = S.resizeWindow(s, 'a', 'e', 100, 0, dims);
  assert.ok(grown.wins.a.r.w > r.w);
  assert.ok(Math.abs(grown.wins.a.r.w - (r.w + 100 / (dims.width / 2 - S.GAP))) < 1e-9);
  assert.equal(grown.wins.a.r.x, r.x);

  const shrunk = S.resizeWindow(s, 'a', 'e', -100000, 0, dims);
  const minW = Math.min(0.9, 340 / (dims.width / 2 - S.GAP));
  assert.ok(shrunk.wins.a.r.w >= minW - 1e-9);
  assert.ok(shrunk.wins.a.r.w < r.w);
});

test('tileFlat with 3 windows makes a full first row', () => {
  let s = withFlat(['a', 'b', 'c']);
  s = S.tileFlat(s);
  const rects = Object.values(s.wins).map((w) => w.r);
  assert.ok(rects.some((r) => r.w === 1 && r.h === 0.5 && r.x === 0 && r.y === 0));
  assert.equal(rects.filter((r) => r.w === 0.5 && r.h === 0.5).length, 2);
});

test('closeWindow removes from sides', () => {
  let s = S.addWindow(S.emptySlope(), 'a', size, 'flat');
  s = S.addWindow(s, 'b', size, 'flat');
  s = S.sendWindow(s, 'b', 'L');
  assert.deepEqual(s.sides.L, ['b']);
  s = S.closeWindow(s, 'b');
  assert.equal(s.wins.b, undefined);
  assert.deepEqual(s.sides.L, []);
  assert.deepEqual(s.sides.R, []);
});

test('no change function mutates its input', () => {
  const base = withFlat(['a', 'b', 'c']);
  const sent = S.sendWindow(base, 'c', 'L');
  const maxed = S.toggleMax(base, 'a');
  const half = S.takeHalf(base, 'b', 'top');
  const cases = [
    ['addWindow', (s) => S.addWindow(s, 'x', size, 'flat')],
    ['bringWindow', (s) => S.bringWindow(S.sendWindow(s, 'a', 'L'), 'a')],
    ['minimise', (s) => S.minimise(s, 'a')],
    ['sendWindow', (s) => S.sendWindow(s, 'a', 'R')],
    ['shuntOthers', (s) => S.shuntOthers(s, 'a')],
    ['toggleMax', (s) => S.toggleMax(s, 'a')],
    ['toggleFull', (s) => S.toggleFull(s, 'a')],
    ['closeWindow', (s) => S.closeWindow(s, 'b')],
    ['takeHalf', (s) => S.takeHalf(s, 'a', 'bottom')],
    ['tileFlat', (s) => S.tileFlat(s)],
    ['liftWindow', (s) => S.liftWindow(maxed, 'a')],
    ['dropWindow', (s) => S.dropWindow(s, 'a', 100, 500, dims, false)],
    ['resizeWindow', (s) => S.resizeWindow(s, 'a', 'se', 40, 30, dims)],
    ['stretchWindow', (s) => S.stretchWindow(s, 'a', 'e', dims)],
  ];
  for (const [name, fn] of cases) {
    const input = name === 'liftWindow' ? maxed : base;
    const before = json(input);
    fn(input);
    assert.equal(json(input), before, `${name} mutated its input`);
  }
  const beforeSent = json(sent);
  S.bringWindow(sent, 'c');
  assert.equal(json(sent), beforeSent, 'bringWindow mutated its input');
  const beforeHalf = json(half);
  S.toggleMax(half, 'b');
  assert.equal(json(half), beforeHalf);
});

test('validSlope repairs garbage to a usable state', () => {
  assert.deepEqual(S.validSlope(null), S.emptySlope());
  assert.deepEqual(S.validSlope('nope'), S.emptySlope());
  assert.deepEqual(S.validSlope(42), S.emptySlope());
  assert.deepEqual(S.validSlope([]), S.emptySlope());

  const goodWin = {
    r: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 },
    was: null,
    where: 'L',
    z: 3,
    v: 0.5,
    want: 1,
    side: 'L',
    pinned: false,
  };
  const garbage = {
    wins: {
      good: goodWin,
      bad: { ...goodWin, r: { x: NaN, y: 0, w: 0.5, h: 0.5 } },
      wrong: { ...goodWin, where: 'flat', r: { x: 0.2, y: 0.2, w: 0.4, h: 0.4 } },
    },
    sides: { L: ['ghost', 'wrong'], R: ['ghost2', 7] },
    top: 'many',
    cleared: { by: 'ghost', ids: ['ghost'] },
    full: 99,
  };
  const fixed = S.validSlope(garbage);
  assert.ok(fixed.wins.good);
  assert.equal(fixed.wins.bad, undefined);
  assert.ok(fixed.wins.wrong);
  assert.deepEqual(fixed.sides.L, ['good']);
  assert.deepEqual(fixed.sides.R, []);
  assert.equal(fixed.cleared, null);
  assert.equal(fixed.full, null);
  assert.ok(Number.isFinite(fixed.top));
  assert.ok(fixed.wins.good.seen > 0 && fixed.wins.wrong.seen > 0, 'saved state without seen migrates');
  assert.notEqual(fixed.wins.good.seen, fixed.wins.wrong.seen);
  assert.equal(fixed.seenTop, Math.max(fixed.wins.good.seen, fixed.wins.wrong.seen));
  assert.doesNotThrow(() => S.layoutSlope(fixed, dims));
  const changed = S.sendWindow(fixed, 'wrong', 'R');
  assert.equal(changed.wins.wrong.where, 'R');
  assert.doesNotThrow(() => JSON.stringify(fixed));
});
