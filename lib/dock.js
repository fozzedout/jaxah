/**
 * Pure rules for a docked window (the Scrapbook window attached to a document
 * host window): where the dock rect sits relative to its host, which windows
 * may be above it, when it is shown, and which host it belongs to.
 *
 * No DOM here. shell.js passes plain rects and z values in; the tests in
 * lib/dock.test.mjs exercise the same functions. The Scrapbook belongs to
 * its document: the dock stays with its current host until that host closes
 * or stops wanting it, or the human explicitly moves it.
 *
 * The dock is a real window immediately below its host in the stacking order:
 * its right edge is tucked under the host's left edge by TUCK pixels, its top
 * starts below the host's 34px head plus TOP, and its bottom leaves BOTTOM
 * pixels of the host showing. It prefers to clear left dock tiles with at
 * least MIN pixels of room; when tiles leave less than that it overlaps them
 * as little as possible using the host's distance from the stage's left edge,
 * refusing only when the result would be narrower than FLOOR. On phone there
 * is no dock window; the host keeps its own inline panel.
 */
(function (root) {
  'use strict';

  var W = 280;
  var MIN = 220;
  var FLOOR = 180;
  var TOP = 14;
  var BOTTOM = 20;
  var HEAD = 34;
  var TUCK = 12;
  var PAD = 8;
  var MARGIN = 12;
  var HOST_MIN = 380;

  function isNum(v) { return typeof v === 'number' && isFinite(v); }
  function rectOk(r) { return !!r && isNum(r.x) && isNum(r.y) && isNum(r.w) && isNum(r.h); }

  /**
   * Horizontal room left of the host: from the host's left edge to the right
   * edge of any left dock tile that overlaps the dock's vertical band, plus
   * half the gap (same clearance the old in-frame drawer used).
   */
  function roomLeft(host, tiles, gap) {
    if (!rectOk(host)) return 0;
    var g = isNum(gap) ? gap : 12;
    var top = host.y + HEAD + TOP;
    var bottom = host.y + host.h - BOTTOM;
    var limit = 0;
    var list = Array.isArray(tiles) ? tiles : [];
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      if (!rectOk(t) || t.x >= host.x) continue;
      if (t.y + t.h < top || t.y > bottom) continue;
      limit = Math.max(limit, t.x + t.w + g / 2);
    }
    return host.x - limit;
  }

  /**
   * Dock rect from the host rect and the available horizontal room. Keeps the
   * full MIN width whenever the room (clear of left tiles) allows it. With
   * less room, opts.edge (the host's distance from the stage's left edge,
   * ignoring tiles) lets the dock overlap the tiles as little as possible,
   * narrowing down to FLOOR. Returns null when docking is impossible (under
   * FLOOR visible width or no vertical room). The rect includes TUCK pixels
   * hidden under the host.
   */
  function dockRect(host, room, opts) {
    if (!rectOk(host) || !isNum(room)) return null;
    var o = opts || {};
    var maxW = isNum(o.w) ? o.w : W;
    var min = isNum(o.min) ? o.min : MIN;
    var top = isNum(o.top) ? o.top : TOP;
    var bottom = isNum(o.bottom) ? o.bottom : BOTTOM;
    var head = isNum(o.head) ? o.head : HEAD;
    var tuck = isNum(o.tuck) ? o.tuck : TUCK;
    var pad = isNum(o.pad) ? o.pad : PAD;
    var width = Math.min(maxW, Math.floor(room - pad));
    if (!(width >= min)) {
      if (!isNum(o.edge)) return null;
      width = Math.min(min, Math.floor(o.edge - pad));
      if (!(width >= FLOOR)) return null;
    }
    var y = host.y + head + top;
    var h = host.h - head - top - bottom;
    if (!(h > 0)) return null;
    return {
      x: host.x - width,
      y: y,
      w: width + tuck,
      h: h,
      width: width,
      tuck: tuck,
      top: top,
      bottom: bottom
    };
  }

  /**
   * Make room for the drawer at the stage's left edge. When the host sits so
   * close to the edge that dockRect would refuse or give under MIN visible
   * width, move the host right just enough for a MIN-wide drawer plus PAD.
   * Narrow the host only when the move would push it past the stage's right
   * margin (12px) further than it already was, and never below 380 wide.
   * Returns the same rect when there is room (or the stage is too narrow for
   * a 380-wide host plus the drawer, so the dock stays hidden as before).
   */
  function makeRoom(host, stage, opts) {
    if (!rectOk(host)) return host;
    if (!stage || typeof stage !== 'object') return host;
    var sw = isNum(stage.width) ? stage.width : isNum(stage.w) ? stage.w : 0;
    var sh = isNum(stage.height) ? stage.height : isNum(stage.h) ? stage.h : 0;
    if (!(sw > 0) || !(sh > 0)) return host;
    if (!(host.h - HEAD - TOP - BOTTOM > 0)) return host;
    var o = opts || {};
    var min = isNum(o.min) ? o.min : MIN;
    var pad = isNum(o.pad) ? o.pad : PAD;
    var margin = isNum(o.margin) ? o.margin : MARGIN;
    var minHost = isNum(o.hostMin) ? o.hostMin : HOST_MIN;
    var sx = isNum(stage.x) ? stage.x : 0;
    if (sw < min + pad + minHost) return host;
    var needX = sx + min + pad;
    if (host.x >= needX) return host;
    var nx = needX;
    var nw = host.w;
    var maxRight = Math.max(host.x + host.w, sx + sw - margin);
    if (nx + nw > maxRight) {
      var floorW = Math.min(minHost, host.w);
      nw = Math.max(floorW, maxRight - nx);
    }
    return { x: nx, y: host.y, w: nw, h: host.h };
  }

  function placeOk(p) {
    return !!p && isNum(p.x) && isNum(p.y) && isNum(p.width) && isNum(p.height) &&
      p.width > 0 && p.height > 0;
  }
  function placeScale(p) {
    return isNum(p.scale) && p.scale > 0 ? p.scale : 1;
  }

  /**
   * Make room for the drawer beside a SLOPE host, in painted pixels at the
   * host's scale. Same rule as makeRoom, with the MIN drawer, PAD, HOST_MIN
   * and stage-edge clearance scaled by the host's scale, so the visible
   * drawer still gets a MIN unscaled drawer beside the scaled host. Paint
   * time only: returns a shifted (and, only past the right margin, narrowed)
   * copy of the place; the slope state itself is never changed.
   */
  function makeRoomSlope(place, stage, opts) {
    if (!place || place.mode !== 'slope' || !placeOk(place)) return place;
    if (!stage || typeof stage !== 'object') return place;
    var sw = isNum(stage.width) ? stage.width : isNum(stage.w) ? stage.w : 0;
    var sh = isNum(stage.height) ? stage.height : isNum(stage.h) ? stage.h : 0;
    if (!(sw > 0) || !(sh > 0)) return place;
    if (!(place.height - HEAD - TOP - BOTTOM > 0)) return place;
    var sc = placeScale(place);
    var o = opts || {};
    var min = (isNum(o.min) ? o.min : MIN) * sc;
    var pad = (isNum(o.pad) ? o.pad : PAD) * sc;
    var margin = isNum(o.margin) ? o.margin : MARGIN;
    var minHost = (isNum(o.hostMin) ? o.hostMin : HOST_MIN) * sc;
    var sx = isNum(stage.x) ? stage.x : 0;
    if (sw < min + pad + minHost) return place;
    var w = place.width * sc;
    var x = place.x - w / 2;
    var needX = sx + min + pad;
    if (x >= needX) return place;
    var nx = needX;
    var nw = w;
    var maxRight = Math.max(x + w, sx + sw - margin);
    if (nx + nw > maxRight) {
      var floorW = Math.min(minHost, w);
      nw = Math.max(floorW, maxRight - nx);
    }
    var out = {};
    Object.keys(place).forEach(function (k) { out[k] = place[k]; });
    out.x = nx + nw / 2;
    out.width = nw / sc;
    return out;
  }

  /**
   * Geometry for the docked drawer beside a slope host. The dock rect is
   * computed in the host's unscaled coordinates (unscaled host rect at 0,0,
   * room = painted host left / scale), then painted with the same scale and
   * offset as putSlope: element size is the unscaled dock rect, transform is
   * translate(hostPaintedLeft + local.x * scale, hostPaintedTop + local.y *
   * scale) scale(scale). Its painted right edge therefore ends at the painted
   * host's left edge + TUCK * scale. Returns null when no drawer can be drawn.
   */
  function slopeDock(place, stage, opts) {
    if (!place || place.mode !== 'slope' || !placeOk(place)) return null;
    var moved = makeRoomSlope(place, stage, opts);
    var sc = placeScale(moved);
    var hostRect = {
      x: moved.x - (moved.width * sc) / 2,
      y: moved.y - (moved.height * sc) / 2,
      w: moved.width * sc,
      h: moved.height * sc
    };
    var room = hostRect.x / sc;
    if (!isNum(room)) room = 0;
    var local = dockRect({ x: 0, y: 0, w: moved.width, h: moved.height }, room, opts);
    if (!local) return null;
    var x = hostRect.x + local.x * sc;
    var y = hostRect.y + local.y * sc;
    var rect = {
      x: x, y: y, w: local.w, h: local.h,
      width: local.width, tuck: local.tuck, top: local.top, bottom: local.bottom,
      scale: sc
    };
    rect.painted = { x: x, y: y, w: local.w * sc, h: local.h * sc };
    return { host: moved, hostRect: hostRect, rect: rect, local: local, room: room, scale: sc };
  }

  /**
   * Insert dockId immediately below hostId in a back-to-front order. Windows
   * above the host stay above both; the pair acts as one unit.
   */
  function dockOrder(order, hostId, dockId) {
    var list = (Array.isArray(order) ? order : []).filter(function (id) { return id !== dockId; });
    var at = list.indexOf(hostId);
    if (at < 0) return list;
    list.splice(at, 0, dockId);
    return list;
  }

  /**
   * CSS z-index for the dock given the back-to-front order and the z values of
   * the other windows. The dock is placed strictly between the highest window
   * below the host and the host itself. Returns null when there is no integer
   * gap (the shell spaces window z values by 4, so there normally is).
   */
  function dockZ(order, hostId, dockId, zById, opts) {
    if (!zById || !isNum(zById[hostId])) return null;
    var base = (Array.isArray(order) ? order : Object.keys(zById))
      .filter(function (id) { return id !== dockId && isNum(zById[id]); });
    // Use the caller's order, but trust z values for the actual placement.
    base.sort(function (a, b) { return zById[a] - zById[b]; });
    var stacked = dockOrder(base, hostId, dockId);
    var at = stacked.indexOf(dockId);
    var hostZ = zById[hostId];
    var below = -Infinity;
    for (var i = 0; i < at; i++) {
      var z = zById[stacked[i]];
      if (isNum(z) && z > below) below = z;
    }
    var o = opts || {};
    var zDock = isNum(o.z) ? o.z : hostZ - 1;
    if (!(zDock < hostZ) || !(zDock > below)) {
      var mid = below === -Infinity ? hostZ - 1 : Math.floor((hostZ + below) / 2);
      if (mid < hostZ && mid > below) zDock = mid;
      else return null;
    }
    return { z: zDock, order: stacked, hostZ: hostZ, belowZ: below };
  }

  /**
   * CSS z-index for a dock that sits directly ABOVE its host (the item
   * workspace): strictly between the host and the lowest window above it.
   * Returns null when there is no integer gap.
   */
  function dockZAbove(order, hostId, dockId, zById) {
    if (!zById || !isNum(zById[hostId])) return null;
    var hostZ = zById[hostId];
    var above = Infinity;
    Object.keys(zById).forEach(function (id) {
      if (id === dockId || id === hostId) return;
      var z = zById[id];
      if (isNum(z) && z > hostZ && z < above) above = z;
    });
    var zDock = hostZ + 1;
    if (zDock < above) return { z: zDock, hostZ: hostZ, aboveZ: above === Infinity ? null : above };
    return null;
  }

  /** Whether the docked window is shown (not tucked away): while its host
   *  is open, flat OR on a slope, not minimised/icon, not full screen and the
   *  dock is drawable. Focus on another window does not hide it. */
  function visible(s) {
    var v = s || {};
    if (!(v.hostOpen && !v.hostMinimised && !v.hostFull && v.dockable)) return false;
    if (v.hostMode === 'dock') return false;
    if (v.hostMode === 'flat' || v.hostMode === 'slope') return true;
    if (v.hostSlope === true) return true;
    return v.hostFlat !== false;
  }

  /**
   * Which host the one Scrapbook window docks to. Any window that published
   * window.document is a document host: an own key in hostDocs counts even
   * when its path is null (a new document not saved yet).
   *
   * The Scrapbook belongs to its document: while the current host is still
   * an open document host and its Scrapbook is wanted, targetHost returns it
   * ALWAYS — whatever has focus, whether another host is wanted, and also
   * when the current host is minimised, on the slope or full screen (the dock
   * is then hidden together with its host, never moved to another one). The
   * only way to move it while its document still wants it is the explicit
   * `scrapbook` action, which sets the shell's current host directly.
   *
   * Only when the current host is gone (closed) or its Scrapbook is not
   * wanted does it fall back: the focused host if wanted, else the first
   * flat wanted host, else keep an existing current host, else null.
   *
   * `wanted` may be a per-host boolean map or function(id), or the legacy
   * single boolean. `flatHosts` (if given) lists flat open hosts; without it
   * every document host counts as flat.
   */
  function targetHost(s) {
    var v = s || {};
    var docs = v.hostDocs || {};
    var scrapId = v.scrapId || 'scrapbook';
    var flatList = Array.isArray(v.flatHosts) ? v.flatHosts : null;
    var w = v.wanted;
    function hasDoc(id) {
      return !!id && id !== scrapId && Object.prototype.hasOwnProperty.call(docs, id);
    }
    function isWanted(id) {
      if (typeof w === 'function') return !!w(id);
      if (w && typeof w === 'object') return !!w[id];
      return !!w;
    }
    function isFlat(id) {
      if (!hasDoc(id)) return false;
      if (!flatList) return true;
      return flatList.indexOf(id) !== -1;
    }
    var cur = v.currentHost;
    if (hasDoc(cur) && isWanted(cur)) return cur;
    var focused = v.focusedId;
    if (hasDoc(focused) && isWanted(focused)) return focused;
    var candidates = flatList || Object.keys(docs);
    for (var i = 0; i < candidates.length; i++) {
      var id = candidates[i];
      if (!isFlat(id) || !isWanted(id)) continue;
      return id;
    }
    if (hasDoc(cur)) return cur;
    return null;
  }

  function clamp(value, lo, hi) {
    return Math.max(lo, Math.min(hi, value));
  }

  /**
   * Split workspace: three side-by-side panes — item list | item editor |
   * document host — with the dock under the host. Pure geometry; returns null
   * when the stage cannot fit the three panes and the dock.
   */
  function splitLayout(stage, opts) {
    if (!stage || !isNum(stage.width) || !isNum(stage.height)) return null;
    var width = Math.floor(stage.width), height = Math.floor(stage.height);
    if (!(width > 0) || !(height > 0)) return null;
    var left = width >= 1200 ? 130 : 12;
    var right = 12;
    var available = width - left - right;
    if (!(available > 0)) return null;
    var list = Math.round(clamp(0.2 * available, 236, 290));
    var doc = Math.round(Math.max(400, 0.4 * available));
    var editor = available - list - doc;
    if (editor < 280) {
      list = 236;
      editor = available - list - doc;
      if (editor < 280) {
        doc = 380;
        editor = available - list - doc;
      }
    }
    if (editor < 280 || doc < 380) return null;
    var host = { x: width - right - doc, y: 6, w: doc, h: height - 12 };
    var visibleWidth = list + editor;
    var o = opts && typeof opts === 'object' ? opts : {};
    var dockOpts = {
      w: visibleWidth, min: FLOOR,
      top: isNum(o.top) ? o.top : TOP,
      bottom: isNum(o.bottom) ? o.bottom : BOTTOM,
      head: isNum(o.head) ? o.head : HEAD,
      tuck: isNum(o.tuck) ? o.tuck : TUCK,
      pad: isNum(o.pad) ? o.pad : PAD
    };
    var dock = dockRect(host, host.x, dockOpts);
    if (!dock) return null;
    return { host: host, dock: dock, list: list, editor: editor };
  }

  var api = {
    W: W, MIN: MIN, FLOOR: FLOOR, TOP: TOP, BOTTOM: BOTTOM, HEAD: HEAD, TUCK: TUCK, PAD: PAD,
    MARGIN: MARGIN, HOST_MIN: HOST_MIN,
    roomLeft: roomLeft,
    makeRoom: makeRoom,
    makeRoomSlope: makeRoomSlope,
    slopeDock: slopeDock,
    dockRect: dockRect,
    dockOrder: dockOrder,
    dockZ: dockZ,
    dockZAbove: dockZAbove,
    visible: visible,
    targetHost: targetHost,
    splitLayout: splitLayout
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.AirisDock = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
