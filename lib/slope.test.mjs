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

test('STRIP and PEEK relation', () => {
  assert.equal(S.STRIP, 20);
  assert.equal(S.PEEK, S.GAP + S.STRIP);
  assert.equal(S.PEEK, 32);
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

test('desktop parity: an explicit slope at width/4 changes nothing', () => {
  for (const d of [{ width: 1280, height: 760 }, { width: 1920, height: 1000 }]) {
    let s = S.emptySlope();
    s = S.addWindow(s, 'flat', size, 'flat');
    s = S.addWindow(s, 'slope', size, 'flat');
    s = S.sendWindow(s, 'slope', 'L');
    s = S.addWindow(s, 'dock', size, 'flat');
    s = S.minimise(s, 'dock');
    s = S.addWindow(s, 'full', size, 'flat');
    s = S.toggleFull(s, 'full');
    const plain = S.layoutSlope(s, d);
    const explicit = S.layoutSlope(s, { ...d, slope: d.width / 4 });
    assert.deepEqual(plain, explicit);
    assert.deepEqual(Object.keys(plain.full).sort(), ['height', 'mode', 'scale', 'width', 'x', 'y', 'z']);
  }
});

test('phonePlane values and a focused flat window spans the screen between the peeks', () => {
  for (const [screenW, height, expected] of [
    [390, 700, { slope: 293, centre: 273, width: 936 }],
    [360, 640, { slope: 270, centre: 250, width: 860 }],
  ]) {
    const plane = S.phonePlane(screenW, height);
    assert.deepEqual(plane, {
      width: expected.width, height, slope: expected.slope, lipGap: 0,
      peek: S.PEEK, peekL: S.PEEK, peekR: S.PEEK,
      screen: screenW, centre: expected.centre, centreR: expected.centre, span: 2 * expected.centre,
    });
    let s = withFlat(['a', 'b', 'c']);
    s = S.phoneFocus(s, 'a');
    const p = S.layoutSlope(s, plane).a;
    assert.equal(p.mode, 'flat');
    assert.ok(Math.abs((p.x - p.width / 2) - plane.centre - plane.peekL) <= 0.5, `left ${p.x - p.width / 2 - plane.centre}`);
    assert.ok(Math.abs((p.x + p.width / 2) - plane.centre - (screenW - plane.peekR)) <= 0.5, `right ${p.x + p.width / 2 - plane.centre}`);
    assert.equal(p.height, height - 2 * S.GAP);
  }
  for (const [sides, peekL, peekR] of [
    [{ L: false, R: true }, S.GAP, S.PEEK],
    [{ L: true, R: false }, S.PEEK, S.GAP],
    [{ L: false, R: false }, S.GAP, S.GAP],
  ]) {
    const plane = S.phonePlane(390, 700, sides);
    assert.equal(plane.peek, peekL);
    assert.equal(plane.peekL, peekL);
    assert.equal(plane.peekR, peekR);
    assert.equal(plane.lipGap, 0);
    assert.equal(plane.centre, plane.slope + S.GAP - peekL);
    assert.equal(plane.centreR, plane.slope + S.GAP - peekR);
    assert.equal(plane.span, plane.centre + plane.centreR);
    assert.equal(plane.width, 390 + plane.centre + plane.centreR);
    const s = S.phoneFocus(withFlat(['a', 'b']), 'a');
    const p = S.layoutSlope(s, plane).a;
    assert.ok(Math.abs((p.x - p.width / 2) - plane.centre - peekL) <= 0.5, `left edge ${p.x - p.width / 2 - plane.centre}`);
    assert.ok(Math.abs((p.x + p.width / 2) - plane.centre - (390 - peekR)) <= 0.5, `right edge ${p.x + p.width / 2 - plane.centre}`);
  }
});

test('slopeOccupied counts only windows laid out on that slope', () => {
  assert.deepEqual(S.slopeOccupied(S.emptySlope()), { L: false, R: false });
  let s = S.addWindow(S.emptySlope(), 'a', size, 'flat');
  s = S.sendWindow(s, 'a', 'L');
  assert.deepEqual(S.slopeOccupied(s), { L: true, R: false });
  s = S.minimise(s, 'a');
  assert.deepEqual(S.slopeOccupied(s), { L: false, R: false });
  let icons = S.addWindow(S.emptySlope(), 'pin', size, 'icon', true);
  icons = S.addWindow(icons, 'icon', size, 'icon');
  assert.equal(icons.wins.pin.pinned, true);
  assert.equal(icons.wins.pin.want, 0);
  assert.equal(icons.wins.icon.want, 0);
  assert.deepEqual(S.slopeOccupied(icons), { L: false, R: false });
});

test('phone slopes and dock sit in their side and are fully visible when rolled to', () => {
  const plane = S.phonePlane(390, 700);
  let s = S.emptySlope();
  s = S.addWindow(s, 'slopeL', size, 'flat');
  s = S.sendWindow(s, 'slopeL', 'L');
  s = S.addWindow(s, 'slopeR', size, 'flat');
  s = S.sendWindow(s, 'slopeR', 'R');
  s = S.addWindow(s, 'dockL', { w: 0.25, h: 0.5 }, 'flat');
  s = S.minimise(s, 'dockL');
  const placed = S.layoutSlope(s, plane);

  const span = (p, dock) => {
    const w = (dock ? 1 : p.scale) * p.width;
    return [p.x - w / 2, p.x + w / 2];
  };
  assert.equal(placed.slopeL.mode, 'slope');
  assert.equal(placed.dockL.mode, 'dock');
  const [l0, l1] = span(placed.slopeL, false);
  assert.ok(l0 >= 0 && l1 <= plane.slope, `left slope span ${l0}..${l1}`);
  const [r0, r1] = span(placed.slopeR, false);
  assert.ok(r0 >= plane.width - plane.slope && r1 <= plane.width, `right slope span ${r0}..${r1}`);
  const [d0, d1] = span(placed.dockL, true);
  assert.ok(d0 >= 0 && d1 <= plane.slope, `dock span ${d0}..${d1}`);

  const leftView = S.rockerView(-1, plane);
  const rightView = S.rockerView(1, plane);
  for (const [id, view, dock] of [['slopeL', leftView, false], ['dockL', leftView, true], ['slopeR', rightView, false]]) {
    const p = placed[id];
    const [a, b] = span(p, dock);
    assert.ok(a - view >= -1e-6 && b - view <= plane.screen + 1e-6, `${id} at view ${view}: ${a - view}..${b - view}`);
  }
});

test('phone slope nearest window sits at the lip in the strip, clear of older ones', () => {
  const plane = S.phonePlane(390, 700);
  let s = S.emptySlope();
  s = S.addWindow(s, 'oldL', size, 'flat');
  s = S.sendWindow(s, 'oldL', 'L');
  s = S.addWindow(s, 'newL', size, 'flat');
  s = S.sendWindow(s, 'newL', 'L');
  s = S.addWindow(s, 'newR', size, 'flat');
  s = S.sendWindow(s, 'newR', 'R');
  const placed = S.layoutSlope(s, plane);
  for (const [id, side] of [['newL', 'L'], ['newR', 'R']]) {
    const p = placed[id];
    assert.equal(p.mode, 'slope');
    const half = (p.scale * p.width) / 2;
    const inner = side === 'L' ? p.x + half : p.x - half;
    const x1 = side === 'L' ? inner : plane.width - inner;
    assert.ok(Math.abs(x1 - plane.slope) < 0.5, `${side} inner ${x1} vs lip ${plane.slope}`);
    const screenX = inner - plane.centre;
    if (side === 'L') assert.ok(screenX >= S.STRIP - 0.5, `left strip ${screenX}`);
    else assert.ok(screenX <= plane.screen - S.STRIP + 0.5, `right strip ${plane.screen - screenX}`);
  }
  const a = placed.oldL, b = placed.newL;
  assert.equal(a.mode, 'slope');
  const overlap = Math.abs(a.x - b.x) < (a.width * a.scale + b.width * b.scale) / 2 + S.GAP - 1e-6 &&
    Math.abs(a.y - b.y) < (a.height * a.scale + b.height * b.scale) / 2 + S.GAP - 1e-6;
  assert.equal(overlap, false, 'left slope windows keep GAP clearance');
});

test('snapBackDue is true only off centre and not busy', () => {
  assert.equal(S.snapBackDue(0, false), false);
  assert.equal(S.snapBackDue(0, true), false);
  assert.equal(S.snapBackDue(0.0001, false), false);
  assert.equal(S.snapBackDue(-0.0001, false), false);
  assert.equal(S.snapBackDue(0.00005, false), false);
  assert.equal(S.snapBackDue(-0.00005, false), false);
  assert.equal(S.snapBackDue(0.0002, false), true);
  assert.equal(S.snapBackDue(-0.0002, false), true);
  for (const t of [-1, -0.5, 0.5, 1]) {
    assert.equal(S.snapBackDue(t, false), true, `t ${t} idle`);
    assert.equal(S.snapBackDue(t, true), false, `t ${t} busy`);
  }
  assert.equal(S.snapBackDue(1, undefined), true);
});

test('rockerView and viewToRocker round trip and clamp', () => {
  const planes = [
    S.phonePlane(390, 700),
    S.phonePlane(390, 700, { L: false, R: true }),
    S.phonePlane(390, 700, { L: true, R: false }),
  ];
  for (const plane of planes) {
    assert.equal(S.rockerView(-1, plane), 0);
    assert.equal(S.rockerView(0, plane), plane.centre);
    assert.equal(S.rockerView(1, plane), plane.span);
    for (const t of [-1, -0.75, -0.5, -0.25, 0, 0.25, 0.5, 0.75, 1]) {
      assert.ok(Math.abs(S.viewToRocker(S.rockerView(t, plane), plane) - t) < 1e-9, `t ${t}`);
    }
    assert.equal(S.rockerView(-2, plane), 0);
    assert.equal(S.rockerView(2, plane), plane.span);
    assert.equal(S.viewToRocker(-100, plane), -1);
    assert.equal(S.viewToRocker(plane.width + 100, plane), 1);
  }
  const old = { centre: 100 };
  assert.equal(S.rockerView(0, old), 100);
  assert.equal(S.rockerView(1, old), 200);
  assert.equal(S.viewToRocker(150, old), 0.5);
});

test('rockerDeadZone uses the thumb covering the track centre', () => {
  const trackW = 390 - 16 - 2 * 44 - 2 * 8;
  assert.equal(trackW, 270);
  assert.ok(Math.abs(S.rockerDeadZone(trackW, 56) - 56 / 214) < 1e-12);
  assert.equal(S.rockerDeadZone(270, 270), 1);
  assert.equal(S.rockerDeadZone(40, 56), 1);
  assert.equal(S.rockerDeadZone(100, 200), 1);
  assert.equal(S.rockerDeadZone(100, 0), 0);
});

test('edgeRoll is linear in the edge zones and zero elsewhere', () => {
  assert.equal(S.edgeRoll(0, 390), -1);
  assert.equal(S.edgeRoll(-10, 390), -1);
  assert.equal(S.edgeRoll(S.EDGE_ZONE, 390), 0);
  assert.equal(S.edgeRoll(195, 390), 0);
  assert.equal(S.edgeRoll(390, 390), 1);
  assert.equal(S.edgeRoll(400, 390), 1);
  assert.equal(S.edgeRoll(S.EDGE_ZONE / 2, 390), -0.5);
  assert.equal(S.edgeRoll(390 - S.EDGE_ZONE / 2, 390), 0.5);
  assert.equal(S.edgeRoll(10, 390, 40), -0.75);
  assert.equal(S.edgeRoll(380, 390, 40), 0.75);
});

test('phoneFocus leaves one flat and sends other flats to the slopes', () => {
  const base = withFlat(['a', 'b', 'c']);
  const before = json(base);
  const focused = S.phoneFocus(base, 'a');
  assert.equal(json(base), before, 'phoneFocus mutated its input');
  assert.equal(focused.wins.a.where, 'flat');
  assert.deepEqual(focused.wins.a.r, { x: 0, y: 0, w: 1, h: 1 });
  assert.equal(focused.wins.a.was, null);
  assert.deepEqual(S.flatIds(focused), ['a']);
  for (const id of ['b', 'c']) {
    assert.notEqual(focused.wins[id].where, 'flat');
    assert.equal(focused.wins[id].want, 1);
    assert.ok(focused.sides[focused.wins[id].where].includes(id));
  }

  const left = S.phoneFocus(base, 'a', 'L');
  assert.equal(left.wins.a.where, 'flat');
  for (const id of ['b', 'c']) assert.equal(left.wins[id].where, 'L');
  assert.deepEqual(left.sides.L.slice(0, 2).sort(), ['b', 'c']);
});

test('phoneFocus from a dock, resets full and cleared, keeps slope order', () => {
  let s = withFlat(['a']);
  s = S.addWindow(s, 'd', size, 'icon');
  assert.equal(s.wins.d.want, 0);
  const fromDock = S.phoneFocus(s, 'd');
  assert.equal(fromDock.wins.d.where, 'flat');
  assert.deepEqual(fromDock.wins.d.r, { x: 0, y: 0, w: 1, h: 1 });
  assert.deepEqual(S.flatIds(fromDock), ['d']);
  assert.notEqual(fromDock.wins.a.where, 'flat');
  assert.equal(fromDock.wins.a.want, 1);

  const fullState = S.toggleFull(withFlat(['a', 'b']), 'a');
  assert.equal(fullState.full, 'a');
  const unfull = S.phoneFocus(fullState, 'b');
  assert.equal(unfull.full, null);
  assert.equal(unfull.wins.b.where, 'flat');

  const maxed = S.toggleMax(withFlat(['a', 'b', 'c']), 'a');
  assert.ok(maxed.cleared);
  const uncleared = S.phoneFocus(maxed, 'a');
  assert.equal(uncleared.cleared, null);

  let ordered = S.addWindow(S.emptySlope(), 'x', size, 'flat');
  ordered = S.sendWindow(ordered, 'x', 'L');
  ordered = S.addWindow(ordered, 'y', size, 'flat');
  ordered = S.sendWindow(ordered, 'y', 'L');
  ordered = S.addWindow(ordered, 'a', size, 'flat');
  const slopeOrder = [...ordered.sides.L];
  const kept = S.phoneFocus(ordered, 'a');
  assert.deepEqual(kept.sides.L, slopeOrder);
});

test('dropWindow on the phone plane lands flat at centre and on the slope otherwise', () => {
  const plane = S.phonePlane(390, 700);
  let s = withFlat(['a']);
  s = S.liftWindow(s, 'a');
  const centred = S.dropWindow(s, 'a', plane.width / 2, plane.height / 2, plane, false);
  assert.equal(centred.wins.a.where, 'flat');
  assert.equal(S.layoutSlope(centred, plane).a.mode, 'flat');
  const left = S.dropWindow(s, 'a', plane.slope / 2, plane.height / 2, plane, false);
  assert.equal(left.wins.a.where, 'L');
  assert.equal(S.layoutSlope(left, plane).a.mode, 'slope');
});

test('phone carriedScale is full once the centre crosses the lip, and dropWindow follows', () => {
  const plane = S.phonePlane(390, 700);
  const s = S.liftWindow(withFlat(['a']), 'a');
  const r = s.wins.a.r;
  for (let x = plane.slope; x <= plane.width - plane.slope; x++) {
    assert.equal(S.carriedScale(x, r, plane), 1, `x ${x}`);
  }
  const leftFlat = S.dropWindow(s, 'a', plane.slope + 8, plane.height / 2, plane, false);
  assert.equal(leftFlat.wins.a.where, 'flat');
  assert.equal(S.layoutSlope(leftFlat, plane).a.mode, 'flat');
  const leftSlope = S.dropWindow(s, 'a', plane.slope / 2, plane.height / 2, plane, false);
  assert.equal(leftSlope.wins.a.where, 'L');
  assert.equal(S.layoutSlope(leftSlope, plane).a.mode, 'slope');
  const rightFlat = S.dropWindow(s, 'a', plane.width - plane.slope - 8, plane.height / 2, plane, false);
  assert.equal(rightFlat.wins.a.where, 'flat');
  assert.equal(S.layoutSlope(rightFlat, plane).a.mode, 'flat');
  const rightSlope = S.dropWindow(s, 'a', plane.width - plane.slope / 2, plane.height / 2, plane, false);
  assert.equal(rightSlope.wins.a.where, 'R');
  assert.equal(S.layoutSlope(rightSlope, plane).a.mode, 'slope');
});

test('desktop carriedScale matches the old formula bit for bit', () => {
  const oldCarriedScale = (x, r, d) => {
    const q = d.width / 4;
    const fw = d.width - 2 * q - S.GAP;
    const width = r.w * fw - S.GAP;
    const dist = Math.min(x, d.width - x);
    const on = Math.min(d.width / 2, q + S.GAP / 2 + (r.w * fw) / 2);
    if (dist >= on - 1) return 1;
    let lo = 0, hi = q;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (mid + (S.slopeScale(mid, q) * width) / 2 < q - S.GAP) lo = mid;
      else hi = mid;
    }
    const rest = (lo + hi) / 2;
    const s = S.slopeScale(rest, q);
    return dist > rest ? s + ((1 - s) * (dist - rest)) / (on - rest) : S.slopeScale(dist, q);
  };
  const d = { width: 1920, height: 1000 };
  const rs = [
    { x: 0, y: 0, w: 0.5, h: 0.5 },
    { x: 0, y: 0, w: 1, h: 1 },
    { x: 0, y: 0, w: 0.6, h: 0.4 },
    { x: 0, y: 0, w: 0.25, h: 0.75 },
  ];
  for (const r of rs) {
    for (const x of [0, 50, 150, 300, 480, 700, 960, 1400]) {
      assert.equal(S.carriedScale(x, r, d), oldCarriedScale(x, r, d), `x ${x} w ${r.w}`);
    }
  }
});
