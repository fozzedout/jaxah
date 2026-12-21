import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const D = createRequire(import.meta.url)('./dock.js');

const host = { x: 400, y: 100, w: 760, h: 640 };

test('constants match the dock geometry', () => {
  assert.equal(D.W, 280);
  assert.equal(D.MIN, 220);
  assert.equal(D.FLOOR, 180);
  assert.equal(D.TOP, 14);
  assert.equal(D.BOTTOM, 20);
  assert.equal(D.HEAD, 34);
  assert.equal(D.TUCK, 12);
});

test('dockRect sits left of the host under its head and leaves a bottom margin', () => {
  const r = D.dockRect(host, 400);
  assert.ok(r);
  assert.equal(r.width, 280, 'room is enough for the full width');
  assert.equal(r.x, 120, 'starts 280px left of the host');
  assert.equal(r.y, 148, 'host top + head 34 + top 14');
  assert.equal(r.h, 572, 'host height minus head, top and bottom');
  assert.equal(r.w, 292, '12px tucked under the host left edge');
  assert.equal(r.x + r.w, 412, 'right edge tucks 12px into the host');
  assert.equal(r.y + r.h, 720, 'bottom leaves 20px of the host showing');
});

test('dockRect narrows with tight room and refuses under MIN', () => {
  const tight = D.dockRect(host, 228);
  assert.ok(tight);
  assert.equal(tight.width, 220, 'floor(228 - 8) = 220, exactly the minimum');
  assert.equal(tight.x + tight.width, host.x, 'visible right edge at host left');
  assert.equal(D.dockRect(host, 227), null, '219px is below the minimum');
  assert.equal(D.dockRect(host, 100), null);
  assert.equal(D.dockRect(host, 400, { min: 300 }), null, 'custom min refuses 280');
});

test('dockRect refuses when there is no vertical room', () => {
  assert.equal(D.dockRect({ x: 400, y: 0, w: 700, h: 68 }, 400), null);
});

test('roomLeft stops at left dock tiles overlapping the dock band', () => {
  const tile = { x: 0, y: 200, w: 112, h: 92 };
  assert.equal(D.roomLeft(host, [tile], 12), 400 - (112 + 6));
  const far = { x: 0, y: 10, w: 112, h: 92 };
  assert.equal(D.roomLeft(host, [far], 12), 400, 'tile above the band does not count');
  const right = { x: 500, y: 200, w: 112, h: 92 };
  assert.equal(D.roomLeft(host, [right], 12), 400, 'tile right of the host does not count');
  const tileRect = D.dockRect(host, D.roomLeft(host, [tile], 12));
  assert.ok(tileRect);
  assert.equal(tileRect.width, 274, 'tile clearance narrows the dock from 280 to 274');
});

test('roomLeft tile leaves a narrower but valid dock', () => {
  const near = { x: 0, y: 200, w: 200, h: 92 };
  const room = D.roomLeft(host, [near], 12);
  assert.equal(room, 400 - 206);
  assert.equal(D.dockRect(host, room), null, '194px is below the minimum');
  const edge = { x: 0, y: 200, w: 160, h: 92 };
  const rect = D.dockRect(host, D.roomLeft(host, [edge], 12));
  assert.ok(rect);
  assert.equal(rect.width, 226);
});

test('dockRect overlaps left tiles when room is short, down to FLOOR', () => {
  const near = { x: 0, y: 200, w: 200, h: 92 };
  const room = D.roomLeft(host, [near], 12);
  assert.equal(room, 194, 'tile leaves less than MIN room');
  const overlap = D.dockRect(host, room, { edge: host.x });
  assert.ok(overlap, 'edge fallback still docks over the tile');
  assert.equal(overlap.width, 220, 'full MIN width when the stage edge allows it');
  const edge204 = D.dockRect(host, 100, { edge: 204 });
  assert.ok(edge204);
  assert.equal(edge204.width, 196, 'floor(204 - 8) = 196');
  assert.equal(D.dockRect(host, 100, { edge: 187 }), null, 'floor(187 - 8) = 179 is under FLOOR');
  const enough = D.dockRect(host, 228, { edge: 187 });
  assert.ok(enough);
  assert.equal(enough.width, 220, 'edge is ignored when the clear room is enough');
});

test('dockOrder inserts the dock directly below its host in focus order', () => {
  const order = D.dockOrder(['a', 'host', 'c', 'd'], 'host', 'scrapbook');
  assert.deepEqual(order, ['a', 'scrapbook', 'host', 'c', 'd']);
  assert.equal(D.dockOrder(['a', 'b'], 'missing', 'scrapbook').includes('scrapbook'), false);
  assert.deepEqual(D.dockOrder(['a', 'b'], 'a', 'scrapbook'), ['scrapbook', 'a', 'b']);
});

test('dockZ places the dock directly below the host and never above a window above it', () => {
  const z = { low: 10, host: 14, high: 18 };
  const res = D.dockZ(['low', 'host', 'high'], 'host', 'scrapbook', z);
  assert.ok(res);
  assert.ok(res.z > z.low, 'above whatever was below the host');
  assert.ok(res.z < z.host, 'below its host');
  assert.ok(res.z < z.high, 'never above a window above the host');
  assert.deepEqual(res.order, ['low', 'scrapbook', 'host', 'high']);
  assert.equal(res.z, 13);
});

test('dockZ works for the lowest flat window over dock tiles and when host is topmost', () => {
  const low = D.dockZ(['tile', 'host'], 'host', 'scrapbook', { tile: 42, host: 46 });
  assert.ok(low && low.z > 42 && low.z < 46);
  const top = D.dockZ(['a', 'host'], 'host', 'scrapbook', { a: 10, host: 14 });
  assert.ok(top && top.z > 10 && top.z < 14);
  assert.equal(D.dockZ(['host'], 'host', 'scrapbook', { host: 10 }).z, 9, 'lowest window still has room below');
  assert.equal(D.dockZ(['low', 'host'], 'host', 'scrapbook', { low: 9, host: 10 }), null, 'no integer gap between adjacent z values');
});

test('visible hides the dock when the host is unfocused, minimised or closed', () => {
  const base = { hostOpen: true, hostFocused: true, hostMinimised: false, dockable: true };
  assert.equal(D.visible(base), true);
  assert.equal(D.visible({ ...base, hostFocused: false }), false);
  assert.equal(D.visible({ ...base, hostMinimised: true }), false);
  assert.equal(D.visible({ ...base, hostOpen: false }), false);
  assert.equal(D.visible({ ...base, dockable: false }), false);
  assert.equal(D.visible(null), false);
});

test('targetHost retargets to the focused document host and keeps the old host for non-doc focus', () => {
  const hostDocs = { write: '/Documents/a.wri', notepad: '/Documents/b.txt', calc: null };
  assert.equal(D.targetHost({ wanted: true, currentHost: 'write', focusedId: 'notepad', hostDocs }), 'notepad');
  assert.equal(D.targetHost({ wanted: true, currentHost: 'write', focusedId: 'calc', hostDocs }), 'calc', 'a null path is still a document host');
  assert.equal(D.targetHost({ wanted: true, currentHost: 'write', focusedId: 'write', hostDocs }), 'write');
  assert.equal(D.targetHost({ wanted: true, currentHost: 'closed', focusedId: 'write', hostDocs }), 'write');
  assert.equal(D.targetHost({ wanted: false, currentHost: 'write', focusedId: 'notepad', hostDocs }), 'write');
  assert.equal(D.targetHost({ wanted: true, currentHost: 'write', focusedId: 'scrapbook', hostDocs }), 'write');
  assert.equal(D.targetHost({ wanted: true, currentHost: 'write', focusedId: 'terminal', hostDocs }), 'write', 'an id absent from hostDocs is not a document');
  assert.equal(D.targetHost({ wanted: true, currentHost: 'nohost', focusedId: 'terminal', hostDocs }), null);
  assert.equal(D.targetHost({ wanted: true, currentHost: 'write', focusedId: 'notepad', hostDocs: { write: '/a', notepad: null } }), 'notepad', 'null path counts as a host');
});
