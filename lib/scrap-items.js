(function (root) {
  'use strict';

  function clean(s) {
    return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  }

  function firstLine(s) {
    var lines = String(s == null ? '' : s).replace(/\r\n?/g, '\n').split('\n');
    for (var i = 0; i < lines.length; i++) {
      var line = clean(lines[i]);
      if (line) return line;
    }
    return '';
  }

  function has(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function fileTypeOf(clip, fileType) {
    if (fileType) return String(fileType).toLowerCase();
    var c = clip || {};
    if (c.fileType) return String(c.fileType).toLowerCase();
    var p = '';
    if (c.origin && c.origin.type === 'file' && c.origin.path) p = String(c.origin.path);
    if (!p && c.kind === 'file') p = String(c.text || '');
    var m = /\.([A-Za-z0-9]+)$/.exec(p.trim());
    if (!m) return 'text';
    var ext = m[1].toLowerCase();
    if (ext === 'wri') return 'write';
    if (ext === 'sheet') return 'sheet';
    if (ext === 'evt' || ext === 'event' || ext === 'ics') return 'event';
    if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'gif' || ext === 'webp' || ext === 'bmp' || ext === 'svg') return 'image';
    return 'text';
  }

  function itemIcon(clip, fileType) {
    var c = clip || {};
    var out;
    if (c.kind === 'artifact') {
      var at = c.artifact && c.artifact.type;
      if (at === 'map') out = { icon: '🗺️', word: 'Map' };
      else out = { icon: '✨', word: 'Note' };
    } else if (c.kind === 'link') {
      out = { icon: '🌐', word: 'Web link/snippet' };
    } else if (c.kind === 'text' && c.origin && c.origin.type === 'web') {
      out = { icon: '🌐', word: 'Web link/snippet' };
    } else if (c.kind === 'file') {
      var t = fileTypeOf(c, fileType);
      if (t === 'write') out = { icon: '✍️', word: 'Write document' };
      else if (t === 'image') out = { icon: '🖼️', word: 'Image' };
      else if (t === 'sheet') out = { icon: '📊', word: 'Sheet' };
      else if (t === 'event') out = { icon: '📅', word: 'Event' };
      else out = { icon: '📄', word: 'Text file' };
    } else {
      out = { icon: '✂️', word: 'Clipping' };
    }
    // Friendly aliases for callers/tests that ask for a label.
    try {
      Object.defineProperty(out, 'label', {
        get: function () { return out.word; },
        enumerable: false,
        configurable: true
      });
    } catch (e) {}
    return out;
  }

  function baseName(path) {
    var s = String(path == null ? '' : path);
    var i = s.lastIndexOf('/');
    return i >= 0 ? s.slice(i + 1) : s;
  }

  function webHost(url) {
    var s = String(url == null ? '' : url).trim();
    s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '');
    s = s.split(/[\/?#]/)[0];
    s = s.replace(/^[^@]*@/, '');
    s = s.replace(/:\d+$/, '');
    return s;
  }

  function clipLookup(clipsById, id) {
    if (!clipsById) return null;
    if (typeof clipsById.get === 'function') {
      try { return clipsById.get(id) || null; } catch (e) {}
    }
    if (Array.isArray(clipsById)) {
      for (var i = 0; i < clipsById.length; i++) {
        var a = clipsById[i];
        if (a && a.id === id) return a;
      }
      return null;
    }
    if (typeof clipsById === 'object' && has(clipsById, id)) return clipsById[id];
    return null;
  }

  function webOriginLine(title, url) {
    var u = clean(url);
    if (!u) return 'Web content; the browser gave no address';
    var t = clean(title);
    if (t) return 'Web page: ' + t;
    var host = webHost(u);
    return 'Web page: ' + (host || u);
  }

  function appDisplayName(app) {
    var s = clean(app).replace(/[-_]+/g, ' ');
    if (!s) return '';
    var known = {
      write: 'Write', notepad: 'Notepad', paint: 'Paint', filemanager: 'File Manager',
      sheet: 'Sheet', session: 'Session', store: 'Store', calendar: 'Calendar',
      todo: 'To do', desk: 'Desk', house: 'House', example: 'Example',
      bench: 'Bench', scrapbook: 'Scrapbook'
    };
    var key = s.toLowerCase().replace(/\s+/g, '');
    if (has(known, key)) return known[key];
    return s.split(' ').map(function (w) {
      return w ? w.charAt(0).toUpperCase() + w.slice(1) : '';
    }).join(' ');
  }

  function originLine(clip, currentPath, clipsById) {
    var c = clip || {};
    var origin = c.origin && typeof c.origin === 'object' ? c.origin : null;
    if (origin) {
      if (origin.type === 'document') {
        var path = origin.path || currentPath || '';
        var name = baseName(path) || 'the document';
        var heading = clean(origin.heading);
        return 'Passage in ' + name + (heading ? ' · ' + heading : '');
      }
      if (origin.type === 'app') {
        var appName = appDisplayName(origin.app) || clean(origin.title);
        return 'From ' + (appName || 'an app');
      }
      if (origin.type === 'file') {
        return 'File ' + String(origin.path || c.text || '').trim();
      }
      if (origin.type === 'web') {
        return webOriginLine(origin.title, origin.url);
      }
      if (origin.type === 'artifact') {
        var inputs = Array.isArray(origin.inputs) ? origin.inputs : [];
        var labels = [];
        for (var i = 0; i < inputs.length; i++) {
          var id = inputs[i];
          var src = clipLookup(clipsById, id);
          var lbl = '';
          if (src) {
            lbl = clean(src.label) || firstLine(src.text);
            if (lbl.length > 40) lbl = lbl.slice(0, 39).trim() + '…';
          }
          if (!lbl) lbl = String(id == null ? '' : id);
          if (lbl) labels.push(lbl);
        }
        var shown = labels.slice(0, 2).join(', ');
        if (labels.length > 2) shown += '…';
        var count = inputs.length;
        var head = 'Made from ' + count + ' ' + (count === 1 ? 'item' : 'items');
        if (shown) head += ': ' + shown;
        var prompt = clean(origin.prompt);
        if (prompt) head += ' · \u201c' + prompt + '\u201d';
        return head;
      }
      if (origin.type === 'typed') return 'Typed here';
    }
    if (c.cite && (clean(c.cite.title) || clean(c.cite.url))) {
      var ct = clean(c.cite.title), cu = clean(c.cite.url);
      if (cu) return webOriginLine(ct, cu);
      return 'Web page: ' + ct;
    }
    if (c.context && clean(c.context.heading)) {
      return 'Clipped while in: ' + clean(c.context.heading);
    }
    return 'Origin was not recorded';
  }

  /* ── place parsing ──────────────────────────────────────────────────── */

  var STREET_RE = /\b\d+[A-Za-z]?(?:[-/]\d+[A-Za-z]?)?\s+(?:[A-Za-z0-9][A-Za-z0-9.'-]*\s+){0,6}(?:Street|St|Road|Rd|Avenue|Ave|Lane|Square|Sq|Way|Boulevard|Blvd|Drive|Dr|Place|Pl|Court|Ct|Terrace|Tce|Close|Cl|Crescent|Cres|Circle|Cir|Highway|Hwy|Parkway|Pkwy|Row|Walk|Mews|Green|Hill|Gardens|Gdns)\.?(?:\s*,\s*[A-Za-z][A-Za-z0-9 .'-]{0,30})?/i;

  function coordOk(lat, lon) {
    return typeof lat === 'number' && typeof lon === 'number' &&
      isFinite(lat) && isFinite(lon) &&
      lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  }

  function toCoord(str) {
    var n = Number(str);
    return isFinite(n) ? n : NaN;
  }

  function parseCoords(raw) {
    var s = String(raw == null ? '' : raw).replace(/%2C/ig, ',');
    function check(latS, lonS) {
      var lat = toCoord(latS), lon = toCoord(lonS);
      return coordOk(lat, lon) ? { lat: lat, lon: lon } : null;
    }
    var m;
    m = /geo:\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/i.exec(s);
    if (m) { var g = check(m[1], m[2]); if (g) return g; }
    m = /@(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/.exec(s);
    if (m) { var a = check(m[1], m[2]); if (a) return a; }
    m = /[?&](?:q|query|ll|location)=(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)/i.exec(s);
    if (m) { var q = check(m[1], m[2]); if (q) return q; }
    var mlat = /(?:[?&]|^)mlat=(-?\d+(?:\.\d+)?)/i.exec(s);
    var mlon = /(?:[?&]|^)mlon=(-?\d+(?:\.\d+)?)/i.exec(s);
    if (mlat && mlon) { var ml = check(mlat[1], mlon[1]); if (ml) return ml; }
    var latM = /\blat(?:itude)?\s*[:=]\s*(-?\d+(?:\.\d+)?)/i.exec(s);
    var lonM = /\b(?:lon|lng|long|longitude)\s*[:=]\s*(-?\d+(?:\.\d+)?)/i.exec(s);
    if (latM && lonM) { var ll = check(latM[1], lonM[1]); if (ll) return ll; }
    m = /(^|[^0-9.])(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)(?![.\d])/.exec(s);
    if (m) { var b = check(m[2], m[3]); if (b) return b; }
    return null;
  }

  function parsePlace(clip) {
    var c = clip || {};
    var raw = String(c.text != null ? c.text : (c.label != null ? c.label : '')).replace(/\r\n?/g, '\n');
    var lines = raw.split('\n');
    var first = '';
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i].trim();
      if (ln && !/^address\s*:/i.test(ln)) { first = ln; break; }
    }
    if (!first) {
      var lbl = clean(c.label);
      first = lbl;
    }
    var name = first;
    name = name.replace(/^\s*(?:[-*•·–—]+|\d+[.)]\s+)\s*/, '');
    var cut = name.length;
    function cutAt(idx) { if (idx >= 0 && idx < cut) cut = idx; }
    var dash = / — | - /.exec(name);
    if (dash) cutAt(dash.index);
    var colon = name.indexOf(':');
    if (colon >= 0) cutAt(colon);
    var commaDigit = /,\s*(?=\d)/.exec(name);
    if (commaDigit) cutAt(commaDigit.index);
    var sent = /[.!?](?=\s|$)/.exec(name);
    if (sent && sent.index > 0) cutAt(sent.index);
    name = name.slice(0, cut).trim().replace(/[\s,;:–—-]+$/, '');
    if (name.length > 60) name = name.slice(0, 60).trim();

    var address = '';
    var addrLine = /^\s*Address\s*:\s*(.*)$/im.exec(raw);
    if (addrLine) {
      address = addrLine[1].split('\n')[0].trim();
      if (!address) {
        var after = raw.slice(addrLine.index + addrLine[0].length).split('\n');
        for (var a = 0; a < after.length; a++) {
          if (after[a].trim()) { address = after[a].trim(); break; }
        }
      }
    }
    if (!address) {
      for (var l = 0; l < lines.length; l++) {
        var sm = STREET_RE.exec(lines[l]);
        if (sm) { address = sm[0].trim().replace(/[\s,]+$/, ''); break; }
      }
    }

    var coords = parseCoords(raw);
    return {
      name: name,
      address: address,
      lat: coords ? coords.lat : null,
      lon: coords ? coords.lon : null
    };
  }

  /* ── map layout and text ────────────────────────────────────────────── */

  function clamp(v, lo, hi) {
    if (v < lo) return lo;
    if (v > hi) return hi;
    return v;
  }

  function round4(v) {
    return Math.round(v * 10000) / 10000;
  }

  function isLocated(p) {
    if (!p || p.lat == null || p.lon == null || p.lat === '' || p.lon === '') return false;
    var lat = Number(p.lat), lon = Number(p.lon);
    return isFinite(lat) && isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180;
  }

  function layoutPoints(points) {
    var list = Array.isArray(points) ? points : [];
    var located = [], loose = [], keys = {}, distinct = 0;
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!p || typeof p !== 'object') continue;
      if (p.moved && typeof p.x === 'number' && isFinite(p.x) && typeof p.y === 'number' && isFinite(p.y)) continue;
      if (isLocated(p)) {
        located.push(p);
        var k = Number(p.lat) + ',' + Number(p.lon);
        if (!has(keys, k)) { keys[k] = true; distinct++; }
      } else {
        loose.push(p);
      }
    }
    if (distinct >= 2) {
      var meanLat = 0, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      var raws = [];
      for (var j = 0; j < located.length; j++) meanLat += Number(located[j].lat);
      meanLat /= located.length;
      var cosLat = Math.cos(meanLat * Math.PI / 180);
      if (!isFinite(cosLat) || Math.abs(cosLat) < 0.00001) cosLat = 0.00001;
      for (var n = 0; n < located.length; n++) {
        var lat = Number(located[n].lat), lon = Number(located[n].lon);
        var rx = lon * cosLat;
        var ry = -lat;
        raws.push({ p: located[n], x: rx, y: ry });
        if (rx < minX) minX = rx;
        if (rx > maxX) maxX = rx;
        if (ry < minY) minY = ry;
        if (ry > maxY) maxY = ry;
      }
      var spanX = maxX - minX, spanY = maxY - minY;
      var avail = 0.84;
      var scale = Infinity;
      if (spanX > 1e-12) scale = Math.min(scale, avail / spanX);
      if (spanY > 1e-12) scale = Math.min(scale, avail / spanY);
      if (!isFinite(scale)) scale = 0;
      var cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
      for (var r = 0; r < raws.length; r++) {
        raws[r].p.x = round4(clamp(0.5 + (raws[r].x - cx) * scale, 0.08, 0.92));
        raws[r].p.y = round4(clamp(0.5 + (raws[r].y - cy) * scale, 0.08, 0.92));
      }
    } else if (located.length) {
      for (var c = 0; c < located.length; c++) {
        located[c].x = 0.5;
        located[c].y = 0.5;
      }
    }
    var count = loose.length;
    for (var u = 0; u < count; u++) {
      loose[u].x = round4(count === 1 ? 0.5 : clamp(0.08 + 0.84 * ((u + 0.5) / count), 0.08, 0.92));
      loose[u].y = 0.9;
    }
    return list;
  }

  function sharedFolderOf(clips) {
    var list = Array.isArray(clips) ? clips : [];
    if (!list.length) return '';
    var folder = clean(list[0] && list[0].folder);
    if (!folder) return '';
    for (var i = 1; i < list.length; i++) {
      if (clean(list[i] && list[i].folder) !== folder) return '';
    }
    return folder;
  }

  function mapTitle(clips) {
    var list = Array.isArray(clips) ? clips : [];
    var folder = sharedFolderOf(list);
    if (folder) {
      var stem = folder.replace(/s$/i, '').trim();
      if (!stem) stem = folder;
      return stem + ' Map';
    }
    return 'Map of ' + list.length + ' ' + (list.length === 1 ? 'place' : 'places');
  }

  function buildMap(clips, prompt) {
    var list = Array.isArray(clips) ? clips : [];
    var title = mapTitle(list);
    var points = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (!c) continue;
      var place = parsePlace(c);
      var name = place.name || clean(c.label) || firstLine(c.text) || 'Place';
      if (name.length > 60) name = name.slice(0, 60).trim();
      points.push({
        id: 'p' + (i + 1),
        name: name,
        address: place.address || '',
        lat: place.lat,
        lon: place.lon,
        x: null,
        y: null,
        from: c.id != null ? c.id : null
      });
    }
    layoutPoints(points);
    return { type: 'map', title: title, points: points };
  }

  function coordText(n) {
    if (typeof n !== 'number' || !isFinite(n)) return '';
    return String(n);
  }

  function mapText(map) {
    var m = map || {};
    var title = clean(m.title) || 'Map';
    var lines = [title];
    var pts = Array.isArray(m.points) ? m.points : [];
    for (var i = 0; i < pts.length; i++) {
      var p = pts[i] || {};
      var name = clean(p.name) || 'Place';
      var line = (i + 1) + '. ' + name;
      if (clean(p.address)) line += ' — ' + clean(p.address);
      if (isLocated(p)) {
        line += ' (' + coordText(Number(p.lat)) + ', ' + coordText(Number(p.lon)) + ')';
      } else if (p.moved) {
        line += ' (position set by hand)';
      } else {
        line += ' (not located)';
      }
      lines.push(line);
    }
    return lines.join('\n');
  }

  function isMapPrompt(prompt) {
    return /\bmap\b/i.test(String(prompt == null ? '' : prompt));
  }

  var ScrapItems = {
    itemIcon: itemIcon,
    originLine: originLine,
    parsePlace: parsePlace,
    layoutPoints: layoutPoints,
    buildMap: buildMap,
    mapTitle: mapTitle,
    mapText: mapText,
    isMapPrompt: isMapPrompt
  };
  root.ScrapItems = ScrapItems;
})(typeof globalThis !== 'undefined' ? globalThis : this);
