/**
 * Pure rules for a docked window (the Scrapbook window attached to a document
 * host window): where the dock rect sits relative to its host, which windows
 * may be above it, when it is shown, and which host it retargets to.
 *
 * No DOM here. shell.js passes plain rects and z values in; the tests in
 * lib/dock.test.mjs exercise the same functions.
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

  /** Whether the docked window is shown (not tucked away). */
  function visible(s) {
    var v = s || {};
    return !!(v.hostOpen && v.hostFocused && !v.hostMinimised && v.dockable);
  }

  /**
   * Which host the one Scrapbook window docks to. Any window that published
   * window.document is a document host: an own key in hostDocs counts even
   * when its path is null (a new document not saved yet). Focusing another
   * document host retargets the dock to it; focusing a non-document window
   * keeps the current host (so the dock can tuck away and come back); a host
   * that closed or never published a document falls back to null.
   */
  function targetHost(s) {
    var v = s || {};
    var docs = v.hostDocs || {};
    var scrapId = v.scrapId || 'scrapbook';
    function hasDoc(id) {
      return !!id && id !== scrapId && Object.prototype.hasOwnProperty.call(docs, id);
    }
    if (v.wanted) {
      if (hasDoc(v.focusedId)) return v.focusedId;
      if (hasDoc(v.currentHost)) return v.currentHost;
    }
    var cur = v.currentHost;
    if (hasDoc(cur)) return cur;
    if (hasDoc(v.focusedId)) return v.focusedId;
    return null;
  }

  var api = {
    W: W, MIN: MIN, FLOOR: FLOOR, TOP: TOP, BOTTOM: BOTTOM, HEAD: HEAD, TUCK: TUCK, PAD: PAD,
    roomLeft: roomLeft,
    dockRect: dockRect,
    dockOrder: dockOrder,
    dockZ: dockZ,
    visible: visible,
    targetHost: targetHost
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.AirisDock = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
