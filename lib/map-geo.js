(function (root) {
  'use strict';

  var TILE = 256;
  var MAX_LAT = 85.05112878;
  var PAD = 48;
  var MAX_ZOOM = 18;

  function isNum(v) {
    return typeof v === 'number' && isFinite(v);
  }

  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function clean(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  function worldSize(z) {
    return TILE * Math.pow(2, z);
  }

  function latToFrac(lat) {
    var phi = clamp(lat, -MAX_LAT, MAX_LAT) * Math.PI / 180;
    var s = Math.sin(phi);
    return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
  }

  function fracToLat(y) {
    var n = Math.PI - 2 * Math.PI * y;
    return Math.atan(Math.sinh(n)) * 180 / Math.PI;
  }

  function locatedPoint(p) {
    if (!p || p.lat == null || p.lon == null || p.lat === '' || p.lon === '') return null;
    var lat = Number(p.lat);
    var lon = Number(p.lon);
    if (!isFinite(lat) || !isFinite(lon) || lat < -90 || lat > 90 || lon < -180 || lon > 180) return null;
    return { lat: lat, lon: lon };
  }

  function queries(point) {
    var p = point || {};
    var name = clean(p.name);
    var address = clean(p.address);
    var near = clean(p.near);
    var out = [];
    var seen = {};
    function add(s) {
      var t = clean(s);
      if (!t) return;
      var k = t.toLowerCase();
      if (Object.prototype.hasOwnProperty.call(seen, k)) return;
      seen[k] = true;
      out.push(t);
    }
    if (name && address) add(name + ', ' + address);
    if (address) add(address);
    if (name && near) add(name + ', ' + near);
    if (name && name.split(/\s+/).length >= 2) add(name);
    return out;
  }

  function fit(points, width, height, maxZoom) {
    var w = Number(width);
    var h = Number(height);
    if (!isFinite(w)) w = 0;
    if (!isFinite(h)) h = 0;
    var maxZ = isNum(maxZoom) ? Math.max(0, maxZoom) : MAX_ZOOM;
    var list = Array.isArray(points) ? points : [];

    var minX = Infinity, maxX = -Infinity;
    var minY = Infinity, maxY = -Infinity;
    var centerX = 0.5, centerY = 0.5;
    var count = 0;
    var firstLat = 0, firstLon = 0;

    for (var i = 0; i < list.length; i++) {
      var q = locatedPoint(list[i]);
      if (!q) continue;
      if (count === 0) { firstLat = q.lat; firstLon = q.lon; }
      count++;
      var x = (q.lon + 180) / 360;
      var y = latToFrac(q.lat);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }

    var z;
    if (count === 0) {
      centerX = 0.5;
      centerY = latToFrac(0);
      z = Math.min(2, maxZ);
    } else {
      var spanX = maxX - minX;
      var spanY = maxY - minY;
      centerX = (minX + maxX) / 2;
      centerY = (minY + maxY) / 2;
      if (spanX <= 1e-12 && spanY <= 1e-12) {
        z = Math.min(15, maxZ);
      } else {
        var padX = Math.min(PAD, Math.max(0, w / 4));
        var padY = Math.min(PAD, Math.max(0, h / 4));
        var availW = Math.max(0, w - 2 * padX);
        var availH = Math.max(0, h - 2 * padY);
        var rawZ = Infinity;
        if (spanX > 1e-12 && availW > 0) {
          rawZ = Math.min(rawZ, Math.log(availW / (spanX * TILE)) / Math.LN2);
        }
        if (spanY > 1e-12 && availH > 0) {
          rawZ = Math.min(rawZ, Math.log(availH / (spanY * TILE)) / Math.LN2);
        }
        if (!isFinite(rawZ)) rawZ = 0;
        z = Math.floor(rawZ);
        if (!isFinite(z)) z = 0;
        z = clamp(z, 0, maxZ);
      }
    }

    var ws = worldSize(z);
    return {
      z: z,
      originX: centerX * ws - w / 2,
      originY: centerY * ws - h / 2,
      width: w,
      height: h
    };
  }

  function project(view, lat, lon) {
    var v = view || {};
    var z = Number(v.z);
    if (!isFinite(z)) z = 0;
    var ws = worldSize(z);
    var la = Number(lat);
    var lo = Number(lon);
    if (!isFinite(la)) la = 0;
    if (!isFinite(lo)) lo = 0;
    var wx = (lo + 180) / 360 * ws;
    var wy = latToFrac(la) * ws;
    return {
      x: wx - (Number(v.originX) || 0),
      y: wy - (Number(v.originY) || 0)
    };
  }

  function unproject(view, x, y) {
    var v = view || {};
    var z = Number(v.z);
    if (!isFinite(z)) z = 0;
    var ws = worldSize(z);
    var wx = (Number(v.originX) || 0) + (Number(x) || 0);
    var wy = (Number(v.originY) || 0) + (Number(y) || 0);
    return {
      lat: fracToLat(wy / ws),
      lon: wx / ws * 360 - 180
    };
  }

  function tiles(view) {
    var v = view || {};
    var z = Math.round(Number(v.z));
    if (!isFinite(z)) z = 0;
    var n = Math.pow(2, z);
    var ox = Number(v.originX) || 0;
    var oy = Number(v.originY) || 0;
    var w = Number(v.width) || 0;
    var h = Number(v.height) || 0;
    var out = [];
    if (!(w > 0) || !(h > 0)) return out;

    var minTx = Math.floor(ox / TILE);
    var maxTx = Math.ceil((ox + w) / TILE) - 1;
    var minTy = Math.floor(oy / TILE);
    var maxTy = Math.ceil((oy + h) / TILE) - 1;

    for (var ty = minTy; ty <= maxTy; ty++) {
      if (ty < 0 || ty >= n) continue;
      for (var tx = minTx; tx <= maxTx; tx++) {
        var wrapped = ((tx % n) + n) % n;
        out.push({
          z: z,
          x: wrapped,
          y: ty,
          left: tx * TILE - ox,
          top: ty * TILE - oy
        });
      }
    }
    return out;
  }

  function copyView(view, originX, originY, z) {
    var v = view || {};
    return {
      z: z == null ? v.z : z,
      originX: originX,
      originY: originY,
      width: v.width,
      height: v.height
    };
  }

  function pan(view, dx, dy) {
    var v = view || {};
    // dx/dy are pointer movement on screen: drag right moves the content right,
    // which means the view's world origin decreases.
    var ox = (Number(v.originX) || 0) - (Number(dx) || 0);
    var oy = (Number(v.originY) || 0) - (Number(dy) || 0);
    return copyView(v, ox, oy, v.z);
  }

  function zoom(view, delta, atX, atY) {
    var v = view || {};
    var oldZ = Number(v.z);
    if (!isFinite(oldZ)) oldZ = 0;
    var d = Number(delta);
    if (!isFinite(d)) d = 0;
    var newZ = clamp(Math.round(oldZ + d), 0, MAX_ZOOM);
    var w = Number(v.width) || 0;
    var h = Number(v.height) || 0;
    var ax = atX != null && isNum(Number(atX)) ? Number(atX) : w / 2;
    var ay = atY != null && isNum(Number(atY)) ? Number(atY) : h / 2;
    var oldWs = worldSize(oldZ);
    var newWs = worldSize(newZ);
    var ox = Number(v.originX) || 0;
    var oy = Number(v.originY) || 0;
    var gx = (ox + ax) / oldWs;
    var gy = (oy + ay) / oldWs;
    return copyView(v, gx * newWs - ax, gy * newWs - ay, newZ);
  }

  root.MapGeo = {
    queries: queries,
    fit: fit,
    project: project,
    unproject: unproject,
    tiles: tiles,
    pan: pan,
    zoom: zoom
  };
})(typeof globalThis !== 'undefined' ? globalThis : this);
