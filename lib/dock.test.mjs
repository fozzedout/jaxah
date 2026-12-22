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

test('visible stays shown while the host is open, flat, not minimised/full and dockable', () => {
  const base = { hostOpen: true, hostFlat: true, hostMinimised: false, hostFull: false, dockable: true };
  assert.equal(D.visible(base), true);
  assert.equal(D.visible({ ...base, hostFocused: false }), true, 'losing focus does not hide the dock');
  assert.equal(D.visible({ ...base, hostFlat: false }), false);
  assert.equal(D.visible({ ...base, hostMinimised: true }), false);
  assert.equal(D.visible({ ...base, hostFull: true }), false);
  assert.equal(D.visible({ ...base, hostOpen: false }), false);
  assert.equal(D.visible({ ...base, dockable: false }), false);
  assert.equal(D.visible(null), false);
});

test('targetHost keeps a wanted current host whatever has focus or where it is', () => {
  const hostDocs = { write: '/Documents/a.wri', notepad: '/Documents/b.txt', calc: null, other: '/c.txt' };
  const wanted = { write: true, notepad: true, calc: true };
  const flat = ['notepad', 'calc', 'write', 'other'];
  assert.equal(D.targetHost({ wanted, currentHost: 'write', focusedId: 'notepad', hostDocs, flatHosts: flat }), 'write', 'focus on another wanted host does not move the dock');
  assert.equal(D.targetHost({ wanted, currentHost: 'write', focusedId: 'calc', hostDocs, flatHosts: flat }), 'write', 'a focused null-path host does not move it');
  assert.equal(D.targetHost({ wanted, currentHost: 'write', focusedId: 'write', hostDocs, flatHosts: flat }), 'write');
  assert.equal(D.targetHost({ wanted, currentHost: 'write', focusedId: 'terminal', hostDocs, flatHosts: flat }), 'write', 'non-document focus keeps the current host');
  assert.equal(D.targetHost({ wanted, currentHost: 'write', focusedId: 'other', hostDocs, flatHosts: flat }), 'write', 'a document whose Scrapbook is not wanted keeps the current host');
  assert.equal(D.targetHost({ wanted, currentHost: 'write', focusedId: 'scrapbook', hostDocs, flatHosts: flat }), 'write');
  assert.equal(D.targetHost({ wanted, currentHost: 'write', focusedId: 'notepad', hostDocs, flatHosts: [] }), 'write', 'minimised, on a slope or full screen the dock stays with its host');
  assert.equal(D.targetHost({ wanted: { write: true, notepad: false, calc: false }, currentHost: 'write', focusedId: 'notepad', hostDocs, flatHosts: flat }), 'write');
  assert.equal(D.targetHost({ wanted, currentHost: 'write', focusedId: 'notepad', hostDocs: { write: '/a', notepad: null }, flatHosts: ['notepad', 'write'] }), 'write', 'null path counts as a host but does not steal the dock');
});

test('targetHost falls back only when the current host is gone or not wanted', () => {
  const hostDocs = { write: '/Documents/a.wri', notepad: '/Documents/b.txt', calc: null, other: '/c.txt' };
  const wanted = { write: true, notepad: true, calc: true };
  const flat = ['notepad', 'calc', 'write', 'other'];
  assert.equal(D.targetHost({ wanted, currentHost: 'closed', focusedId: 'write', hostDocs, flatHosts: flat }), 'write');
  assert.equal(D.targetHost({ wanted, currentHost: 'closed', focusedId: 'notepad', hostDocs, flatHosts: flat }), 'notepad');
  assert.equal(D.targetHost({ wanted: { write: false, notepad: true }, currentHost: 'write', focusedId: 'terminal', hostDocs, flatHosts: ['notepad'] }), 'notepad', 'an unwanted current host falls back to another flat wanted host');
  assert.equal(D.targetHost({ wanted: { notepad: true }, currentHost: 'write', focusedId: 'terminal', hostDocs, flatHosts: ['notepad'] }), 'notepad');
  assert.equal(D.targetHost({ wanted: { write: false, notepad: false }, currentHost: 'write', focusedId: 'notepad', hostDocs, flatHosts: flat }), 'write', 'keeps an existing unwanted current host when nothing else is wanted');
  assert.equal(D.targetHost({ wanted: { write: true }, currentHost: 'write', focusedId: 'terminal', hostDocs, flatHosts: [] }), 'write', 'keeps the current host when it is not flat and no other is wanted');
  assert.equal(D.targetHost({ wanted: { write: false }, currentHost: 'nohost', focusedId: 'terminal', hostDocs, flatHosts: flat }), null);
  assert.equal(D.targetHost({ wanted: false, currentHost: 'write', focusedId: 'notepad', hostDocs }), 'write');
});

test('splitLayout fits three side-by-side panes at desktop widths', () => {
  for (const [w, h] of [[1440, 900], [1280, 720], [1024, 700]]) {
    const s = D.splitLayout({ width: w, height: h });
    assert.ok(s, `${w}x${h} fits`);
    for (const key of ['host', 'dock']) {
      for (const v of Object.values(s[key])) assert.equal(Number.isInteger(v), true, `${key} geometry is integer`);
    }
    assert.equal(Number.isInteger(s.list) && Number.isInteger(s.editor), true);
    assert.equal(s.list >= 236 && s.list <= 290, true);
    assert.equal(s.editor >= 280, true);
    assert.equal(s.host.w >= 380, true);
    assert.equal(s.host.y, 6);
    assert.equal(s.host.h, h - 12);
    assert.equal(s.host.x, w - 12 - s.host.w);
    assert.equal(s.dock.width, s.list + s.editor, 'visible dock width is list plus editor');
    assert.equal(s.dock.x + s.dock.width, s.host.x, 'visible panes do not overlap the host');
    assert.ok(s.list + s.editor + s.host.w <= w - 12, 'panes fit inside the stage');
    assert.ok(s.dock.x >= 0);
    assert.equal(s.dock.x + s.dock.w, s.host.x + D.TUCK, 'right edge tucks under the host');
    assert.ok(s.dock.h < s.host.h, 'dock is shorter than the host');
    assert.ok(s.dock.y > s.host.y, 'dock starts below the host top');
    assert.equal(s.dock.y, s.host.y + D.HEAD + D.TOP);
    assert.equal(s.dock.y + s.dock.h, s.host.y + s.host.h - D.BOTTOM);
  }
});

test('splitLayout uses the narrow left margin and refuses when it cannot fit', () => {
  const narrow = D.splitLayout({ width: 1024, height: 700 });
  assert.ok(narrow);
  assert.equal(narrow.dock.x, 12);
  assert.equal(D.splitLayout({ width: 800, height: 600 }), null);
  const wide = D.splitLayout({ width: 1440, height: 900 });
  assert.ok(wide);
  assert.equal(wide.dock.x, 130);
  assert.equal(wide.list, Math.round(Math.max(236, Math.min(290, 0.2 * (1440 - 130 - 12)))));
  assert.equal(wide.host.x + wide.host.w, 1440 - 12);
});
