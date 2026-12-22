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

  function filePathOf(c) {
    if (c.origin && c.origin.type === 'file' && c.origin.path) return String(c.origin.path);
    if (c.kind === 'file' && c.text != null) return String(c.text);
    if (c.path != null) return String(c.path);
    if (c.name != null) return String(c.name);
    return '';
  }

  function fileExtOf(clip, fileType) {
    var c = clip || {};
    var p = filePathOf(c);
    if (!p && c.text != null) p = String(c.text);
    var m = /\.([A-Za-z0-9]+)$/.exec(p.trim());
    return m ? m[1].toLowerCase() : '';
  }

  function fileTypeOf(clip, fileType) {
    if (fileType) return String(fileType).toLowerCase();
    var c = clip || {};
    if (c.fileType) return String(c.fileType).toLowerCase();
    var p = filePathOf(c);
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

  function iconForFileExt(ext) {
    if (ext === 'xlsx' || ext === 'xls' || ext === 'xlsm' || ext === 'xlsb' || ext === 'ods' || ext === 'csv' || ext === 'tsv') {
      return { icon: '📊', word: 'Spreadsheet' };
    }
    if (ext === 'pdf') return { icon: '📕', word: 'PDF' };
    if (ext === 'doc' || ext === 'docx' || ext === 'odt' || ext === 'rtf' || ext === 'pages') {
      return { icon: '📘', word: 'Document' };
    }
    if (ext === 'zip' || ext === 'rar' || ext === '7z' || ext === 'tar' || ext === 'gz' || ext === 'bz2' || ext === 'xz') {
      return { icon: '📦', word: 'Archive' };
    }
    if (ext === 'mp3' || ext === 'wav' || ext === 'ogg' || ext === 'm4a' || ext === 'flac' || ext === 'aac' || ext === 'opus') {
      return { icon: '🎵', word: 'Audio' };
    }
    if (ext === 'mp4' || ext === 'mov' || ext === 'webm' || ext === 'mkv' || ext === 'avi' || ext === 'm4v' || ext === 'ogv') {
      return { icon: '🎬', word: 'Video' };
    }
    return { icon: '📎', word: 'File' };
  }

  function isKnownFileExt(ext) {
    return /^(?:xlsx|xls|xlsm|xlsb|ods|csv|tsv|pdf|doc|docx|odt|rtf|pages|zip|rar|7z|tar|gz|bz2|xz|mp3|wav|ogg|m4a|flac|aac|opus|mp4|mov|webm|mkv|avi|m4v|ogv)$/.test(ext);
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
      var ext = fileExtOf(c, fileType);
      if (t === 'write') out = { icon: '✍️', word: 'Write document' };
      else if (t === 'image') out = { icon: '🖼️', word: 'Image' };
      else if (t === 'sheet') out = { icon: '📊', word: 'Sheet' };
      else if (t === 'event') out = { icon: '📅', word: 'Event' };
      else if (isKnownFileExt(ext)) out = iconForFileExt(ext);
      else if (t === 'file') out = iconForFileExt(ext);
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

  var STREET_WORD = '[A-Za-zÀ-ÖØ-öø-ÿĀ-ž0-9][A-Za-zÀ-ÖØ-öø-ÿĀ-ž0-9.\'’-]*';
  var STREET_KEY = '(?:Street|St|Road|Rd|Avenue|Ave|Lane|Ln|Square|Sq|Way|Boulevard|Blvd|Drive|Dr|Place|Pl|Court|Ct|Terrace|Tce|Close|Cl|Crescent|Cres|Circle|Cir|Highway|Hwy|Parkway|Pkwy|Row|Walk|Mews|Green|Hill|Gardens|Gdns|Grove|Parade|Chase|Quay|Embankment|Rue|All[ée]e|Impasse|Chemin|Route|Cours|Passage|Calle|Avenida|Avda|Plaza|Paseo|Carretera|Camino|Ronda|V[ií]a|Traves[ií]a|Cuesta|Glorieta|Alameda|Stra(?:ß|ss)e|Str|Weg|Allee|Platz|Gasse|Ring|Damm|Steig|Ufer|Chaussee)(?![A-Za-zÀ-ÖØ-öø-ÿ])\\.?';
  var NUM_FIRST_RE = new RegExp(
    '\\b\\d+[A-Za-z]?(?:[-/]\\d+[A-Za-z]?)?\\s+(?:' +
      '(?:' + STREET_KEY + ')\\s+(?:' + STREET_WORD + '\\s*){0,5}' +
    '|' +
      '(?:' + STREET_WORD + '\\s+){0,6}(?:' + STREET_KEY + ')' +
    ')', 'i');
  var POST_KEY = '(?:[A-Za-zÀ-ÖØ-öø-ÿĀ-ž0-9.\'’-]*?(?:stra(?:ß|ss)e|str\\.?|weg|allee|platz|gasse|ring|damm|steig|ufer|chaussee)|calle|avenida|avda\\.?|plaza|paseo|carretera|camino|ronda|v[ií]a|traves[ií]a|cuesta|glorieta|alameda|rue|avenue|boulevard|place|all[ée]e|impasse|quai|chemin)(?![A-Za-zÀ-ÖØ-öø-ÿ])';
  var NUM_POST_RE = new RegExp(
    '\\b(?:' + STREET_WORD + '\\s+){0,4}' + POST_KEY +
    '(?:\\s+' + STREET_WORD + '){0,4}\\s+\\d+[A-Za-z]?(?:[-/]\\d+[A-Za-z]?)?', 'i');
  var GENERIC_POST_RE = /(?:[A-ZÀ-ÖØ-ÞA-Za-zÀ-ÖØ-öø-ÿ][A-Za-zÀ-ÖØ-öø-ÿ0-9.'’-]*\s+){1,5}\d{1,4}[A-Za-z]?(?:[-/]\d{1,4}[A-Za-z]?)?/;
  var GENERIC_PRE_RE = /\b\d{1,4}[A-Za-z]?(?:[-/]\d{1,4}[A-Za-z]?)?\s+(?:[A-ZÀ-ÖØ-Þ][A-Za-zÀ-ÖØ-öø-ÿ0-9.'’-]*\s*){1,4}/;

  var POSTCODE_RE = /\b(?:\d{4,5}|[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})\b/i;
  var STREET_HINT_RE = /\b(?:street|st|road|rd|avenue|ave|straße|strasse|rue|calle|platz|weg|allee|plaza|via)\b/i;
  var NAMED_STREET_RE = new RegExp(
    '(?:^|\\s)(?:' +
      '(?:' + STREET_WORD + '\\s+){1,5}' + STREET_KEY +
    '|' +
      STREET_KEY + '(?:\\s+' + STREET_WORD + '){1,5}' +
    ')', 'i');

  function hasPostcode(s) {
    return POSTCODE_RE.test(clean(s));
  }

  function isNoiseSegment(s) {
    var t = clean(s);
    if (!t) return true;
    if (/^https?:\/\//i.test(t)) return true;
    if (/^(?:from\s+|only\s+|avg\.?\s+|average\s+)?[€$£¥]\s*\d/i.test(t)) return true;
    if (/^\d+(?:[.,]\d+)?\s*[€$£¥](?:\b|$)/.test(t)) return true;
    if (/\b(?:EUR|USD|GBP|CHF|JPY)\s*\d|^\s*\d+(?:[.,]\d+)?\s*(?:EUR|USD|GBP|CHF|JPY)\b/i.test(t)) return true;
    if (/^(?:from\s+|only\s+)?\d+(?:[.,]\d+)?\s*(?:per\s+night|a\s+night|\/\s*night|per\s+person|per\s+stay|nightly)\b/i.test(t)) return true;
    if (/^\s*(?:rated\s+)?\d{1,2}(?:[.,]\d{1,2})?\s*(?:\/\s*(?:5|10)|out\s+of\s+(?:5|10)|stars?)?\s*(?:fabulous|excellent|very good|good|pleasant|wonderful|superb|great|review|reviews|rating|score)(?:\s+(?:based\s+on\s+)?[\d,.]+\s*(?:reviews?|ratings?))?\s*$/i.test(t)) return true;
    if (/^\s*\d+(?:[.,]\d+)?\s*\(\s*\d+\s*(?:reviews?|ratings?)\s*\)\s*$/i.test(t)) return true;
    if (/^(?:(?:from|only)\s+)?(?:[€$£¥]\s*)?\d+(?:[.,]\d+)?\s*(?:per\s+night|a\s+night|\/\s*night|per\s+person|per\s+stay|nightly)\b/i.test(t)) return true;
    if (/^(?:per\s+night|a\s+night|\/\s*night|nightly)\b/i.test(t) && !STREET_HINT_RE.test(t)) return true;
    if (/\b(?:free\s+(?:wifi|wi-fi|parking|cancellation)|breakfast\s+included|swimming\s+pool|air\s*conditioning)\b/i.test(t) && !STREET_HINT_RE.test(t)) return true;
    return false;
  }

  function stripTrailingNoise(s) {
    var t = clean(s);
    if (!t) return '';
    var cut = -1;
    function cutAt(idx) { if (idx >= 0 && (cut < 0 || idx < cut)) cut = idx; }
    var m = /[€$£¥]/.exec(t);
    if (m) cutAt(m.index);
    var pm = /\b(?:per\s+night|a\s+night|\/\s*night|per\s+person|per\s+stay|nightly)\b/i.exec(t);
    if (pm) cutAt(pm.index);
    var rm = /(?:^|\s)(?:rated\s+)?\d{1,2}(?:[.,]\d{1,2})?\s*(?:\/\s*(?:5|10)|out\s+of\s+(?:5|10)|stars?)?\s*(?:fabulous|excellent|very good|good|pleasant|wonderful|superb|great|reviews?|rating|score)\b(?=\s*(?:$|[·|,;]|[€$£¥]))/i.exec(t);
    if (rm) cutAt(rm.index);
    var rev = /\b\d+(?:[.,]\d+)?\s*\(\s*\d+\s*(?:reviews?|ratings?)\s*\)/i.exec(t);
    if (rev) cutAt(rev.index);
    if (cut === 0) return '';
    if (cut > 0) t = t.slice(0, cut);
    t = t.replace(/[\s,;·|–—-]+$/, '');
    return clean(t);
  }

  function splitCommaSegments(line) {
    var parts = String(line == null ? '' : line).split(',');
    var out = [];
    var pos = 0;
    for (var i = 0; i < parts.length; i++) {
      var rawPart = parts[i];
      var text = rawPart.trim();
      var lead = rawPart.length - rawPart.replace(/^\s+/, '').length;
      if (text) out.push({ text: text, start: pos + lead });
      pos += rawPart.length + 1;
    }
    return out;
  }

  function looksLikeLocality(s) {
    var t = clean(s);
    if (!t || isNoiseSegment(t)) return false;
    if (/\b\d{4,5}\b/.test(t)) return true;
    if (/\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/i.test(t)) return true;
    if (t.length <= 60 && /^[A-Za-zÀ-ÖØ-öø-ÿ.' -]+$/.test(t)) return true;
    return false;
  }

  function looksLikeAddressContinuation(s) {
    var t = clean(s);
    if (!t || isNoiseSegment(t)) return false;
    if (/^https?:\/\//i.test(t) || /^address\s*:/i.test(t)) return false;
    if (/\b\d{4,5}\b/.test(t) || /\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}\b/.test(t)) return true;
    if (t.length > 40) return false;
    return /^[A-ZÀ-ÖØ-Þ0-9][A-Za-zÀ-ÖØ-öø-ÿ0-9.'’-]*(?:(?:\s*,\s*|\s+)[A-ZÀ-ÖØ-Þ0-9][A-Za-zÀ-ÖØ-öø-ÿ0-9.'’-]*)*$/.test(t);
  }

  function findStreetInSegment(seg, segments, index, allowGenericAlone, isNameSegment, nextLineLocality, nextLinePostcode) {
    var best = null;
    function consider(m, generic) {
      if (!m) return;
      var cand = { start: m.index, end: m.index + m[0].length, generic: !!generic };
      if (!best || cand.start < best.start ||
          (cand.start === best.start && !cand.generic && best.generic) ||
          (cand.start === best.start && cand.generic === best.generic && cand.end > best.end)) {
        best = cand;
      }
    }
    consider(NUM_FIRST_RE.exec(seg), false);
    consider(NUM_POST_RE.exec(seg), false);
    if (best) return best;
    var next = segments && index + 1 < segments.length ? segments[index + 1].text : '';
    var nextLocality = !!next && !isNoiseSegment(next) && looksLikeLocality(next);
    var nextPostcode = !!next && hasPostcode(next);
    if (nextLocality || allowGenericAlone) {
      consider(GENERIC_POST_RE.exec(seg), true);
      consider(GENERIC_PRE_RE.exec(seg), true);
    }
    if (!best && !isNameSegment && (nextLocality || nextLineLocality)) {
      var named = NAMED_STREET_RE.exec(seg);
      if (named && named.index === 0) best = { start: 0, end: named[0].length, generic: false };
    }
    if (!best && !isNameSegment && (nextPostcode || nextLinePostcode) &&
        /[A-Za-zÀ-ÖØ-öø-ÿ]/.test(seg) && seg.length <= 80) {
      best = { start: 0, end: seg.length, generic: false };
    }
    return best;
  }

  function cleanAddressString(s) {
    var segs = splitCommaSegments(s);
    var parts = [];
    for (var i = 0; i < segs.length; i++) {
      var t = segs[i].text;
      if (isNoiseSegment(t)) continue;
      var cleaned = stripTrailingNoise(t);
      if (!cleaned || isNoiseSegment(cleaned)) continue;
      parts.push(cleaned);
    }
    return clean(parts.join(', '));
  }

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
    var firstIndex = -1;
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i].trim();
      if (ln && !/^address\s*:/i.test(ln)) { first = ln; firstIndex = i; break; }
    }
    if (!first) {
      var lbl = clean(c.label);
      first = lbl;
    }

    var found = null;
    var addrLine = /^\s*Address\s*:\s*([^\n]*)$/im.exec(raw);
    if (addrLine) {
      var addrVal = clean(addrLine[1]);
      if (!addrVal) {
        var after = raw.slice(addrLine.index + addrLine[0].length).split('\n');
        for (var a = 0; a < after.length; a++) {
          if (after[a].trim()) { addrVal = after[a].trim(); break; }
        }
      }
      var explicitAddr = cleanAddressString(addrVal);
      if (explicitAddr) found = { address: explicitAddr, explicit: true };
    }
    if (!found) {
      for (var l = 0; l < lines.length; l++) {
        var lineRaw = lines[l].trim();
        if (!lineRaw) continue;
        if (/^address\s*:/i.test(lineRaw)) continue;
        if (isNoiseSegment(lineRaw) || /^https?:\/\//i.test(lineRaw)) continue;
        var stripped = lineRaw.replace(/^\s*(?:[-*•·–—]+|\d+[.)]\s+)\s*/, '');
        var lead = lineRaw.length - stripped.length;
        var segs = splitCommaSegments(stripped);
        var nextLineText = '';
        for (var nl = l + 1; nl < lines.length; nl++) {
          var tline = lines[nl].trim();
          if (tline) { nextLineText = tline; break; }
        }
        var nextLineLoc = !!nextLineText && looksLikeAddressContinuation(nextLineText);
        var nextLinePost = !!nextLineText && hasPostcode(nextLineText);
        for (var s = 0; s < segs.length; s++) {
          var segText = segs[s].text;
          if (isNoiseSegment(segText)) continue;
          var isNameSegment = l === firstIndex && s === 0;
          var match = findStreetInSegment(segText, segs, s, l !== firstIndex, isNameSegment, nextLineLoc, nextLinePost);
          if (!match) continue;
          var firstPart = segText.slice(match.start).trim();
          if (match.end < segText.length) {
            var rest = stripTrailingNoise(segText.slice(match.end).trim());
            if (rest && !isNoiseSegment(rest)) firstPart = clean(firstPart + ' ' + rest);
          }
          firstPart = stripTrailingNoise(firstPart);
          var parts = [];
          if (firstPart && !isNoiseSegment(firstPart)) parts.push(firstPart);
          for (var t = s + 1; t < segs.length; t++) {
            var nt = segs[t].text;
            if (isNoiseSegment(nt)) break;
            var cleanedNext = stripTrailingNoise(nt);
            if (!cleanedNext || isNoiseSegment(cleanedNext)) break;
            parts.push(cleanedNext);
          }
          var addedLines = 0;
          for (var al = l + 1; al < lines.length && al <= l + 4 && addedLines < 3; al++) {
            var nextLine = lines[al].trim();
            if (!nextLine) continue;
            if (/^address\s*:/i.test(nextLine) || /^https?:\/\//i.test(nextLine)) break;
            if (!looksLikeAddressContinuation(nextLine)) break;
            var cleanLine = stripTrailingNoise(nextLine);
            if (!cleanLine || isNoiseSegment(cleanLine)) break;
            parts.push(cleanLine);
            addedLines++;
          }
          var address = cleanAddressString(parts.join(', '));
          if (address) {
            found = {
              address: address,
              lineIndex: l,
              lineStart: lead + segs[s].start + match.start
            };
            break;
          }
        }
        if (found) break;
      }
    }
    var address = found ? found.address : '';

    var name = first;
    var cut = name.length;
    function cutAt(idx) { if (idx >= 0 && idx < cut) cut = idx; }
    if (found && found.lineIndex === firstIndex && typeof found.lineStart === 'number') cutAt(found.lineStart);
    var dash = / — | - /.exec(name);
    if (dash) cutAt(dash.index);
    var colon = name.indexOf(':');
    if (colon >= 0) cutAt(colon);
    var commaDigit = /,\s*(?=\d)/.exec(name);
    if (commaDigit) cutAt(commaDigit.index);
    var sentRe = /[.!?](?=\s|$)/g;
    var sentM;
    while ((sentM = sentRe.exec(name))) {
      if (sentM.index <= 0) continue;
      var pre = name.slice(0, sentM.index + 1);
      if (/(?:^|\s)(?:St|Mt|Ft|No|Dr|Mr|Mrs|Ms|Ave|Rd|Blvd|Sq|Ln|Ct|Pl|Ste|Str|Hauptstr|Tel)\.$/i.test(pre)) continue;
      if (/(?:^|\s)[A-Z]\.$/.test(pre)) continue;
      cutAt(sentM.index);
      break;
    }
    name = name.slice(0, cut).trim();
    name = name.replace(/^\s*(?:[-*•·–—]+|\d+[.)]\s+)\s*/, '');
    name = name.replace(/[\s,;:–—-]+$/, '');
    if (name.length > 60) name = name.slice(0, 60).trim();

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

  function mapTitle(clips, groupName) {
    var list = Array.isArray(clips) ? clips : [];
    var folder = clean(groupName) || sharedFolderOf(list);
    if (folder) {
      var stem = folder.replace(/s$/i, '').trim();
      if (!stem) stem = folder;
      return stem + ' Map';
    }
    return 'Map of ' + list.length + ' ' + (list.length === 1 ? 'place' : 'places');
  }

  function buildMap(clips, prompt, groupName) {
    var list = Array.isArray(clips) ? clips : [];
    var title = mapTitle(list, groupName);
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

  /* ── spec item schema ───────────────────────────────────────────────── */

  function isoTime(v, fallback) {
    if (v == null || v === '') return fallback != null ? fallback : new Date().toISOString();
    if (typeof v === 'number' && isFinite(v)) return new Date(v).toISOString();
    if (typeof v === 'string' && /^\d+$/.test(v.trim())) return new Date(Number(v)).toISOString();
    var d = new Date(v);
    if (!isNaN(d.getTime())) return d.toISOString();
    return fallback != null ? fallback : new Date().toISOString();
  }

  function schemaType(clip) {
    var c = clip || {};
    var kind = c.kind;
    var originType = c.origin && typeof c.origin === 'object' ? c.origin.type : null;
    if (kind === 'file') return 'file_ref';
    if (kind === 'artifact') return 'generated_artifact';
    if (kind === 'link' || ((kind === 'text' || kind == null) && originType === 'web')) return 'web_clip';
    return 'text_clip';
  }

  function schemaSource(clip) {
    var c = clip || {};
    var o = c.origin && typeof c.origin === 'object' ? c.origin : null;
    if (o) {
      if (o.type === 'document') {
        return {
          type: 'document_range',
          path: o.path != null ? String(o.path) : '',
          quote: o.quote != null ? String(o.quote) : (c.text != null ? String(c.text) : ''),
          before: o.before != null ? String(o.before) : '',
          after: o.after != null ? String(o.after) : '',
          heading: o.heading != null ? String(o.heading) : ''
        };
      }
      if (o.type === 'file') {
        return { type: 'filesystem_path', path: o.path != null ? String(o.path) : (c.text != null ? String(c.text) : '') };
      }
      if (o.type === 'web') {
        return {
          type: 'browser_url',
          url: o.url != null ? String(o.url) : '',
          title: o.title != null ? String(o.title) : ''
        };
      }
      if (o.type === 'artifact') {
        var ids = Array.isArray(o.ids) ? o.ids.slice() : (Array.isArray(o.inputs) ? o.inputs.slice() : []);
        return {
          type: 'derived_item_ids',
          ids: ids,
          prompt: o.prompt != null ? String(o.prompt) : '',
          engine: o.engine != null ? String(o.engine) : ''
        };
      }
      if (o.type === 'app') {
        return {
          type: 'app_window',
          app: o.app != null ? String(o.app) : '',
          title: o.title != null ? String(o.title) : ''
        };
      }
      if (o.type === 'typed') return { type: 'typed' };
    }
    if (c.cite && (clean(c.cite.url) || clean(c.cite.title))) {
      return {
        type: 'browser_url',
        url: c.cite.url != null ? String(c.cite.url) : '',
        title: c.cite.title != null ? String(c.cite.title) : ''
      };
    }
    return { type: 'typed' };
  }

  function schemaContent(clip, type) {
    var c = clip || {};
    var o = c.origin && typeof c.origin === 'object' ? c.origin : null;
    if (type === 'file_ref') {
      if (o && o.type === 'file' && o.path != null) return String(o.path);
      if (c.path != null) return String(c.path);
      return c.text != null ? String(c.text) : '';
    }
    if (c.text != null) return String(c.text);
    if (c.artifact && typeof c.artifact === 'object') {
      if (c.artifact.type === 'map') return mapText(c.artifact);
      if (c.artifact.type === 'note' && c.artifact.body != null) return String(c.artifact.body);
    }
    return '';
  }

  function schemaTitle(clip, type) {
    var c = clip || {};
    if (clean(c.label)) return clean(c.label);
    if (clean(c.title)) return clean(c.title);
    if (c.artifact && clean(c.artifact.title)) return clean(c.artifact.title);
    if (type === 'file_ref') {
      var content = schemaContent(c, type);
      if (baseName(content)) return baseName(content);
    }
    if (c.cite && clean(c.cite.title)) return clean(c.cite.title);
    if (c.text != null && firstLine(c.text)) return firstLine(c.text);
    return '';
  }

  function toSchema(clip, folderIdFor) {
    var c = clip || {};
    var type = schemaType(c);
    var folder = c.folder;
    var parent = null;
    if (folder != null && clean(folder) && typeof folderIdFor === 'function') {
      var fid = folderIdFor(folder);
      if (fid != null && fid !== '') parent = fid;
    }
    return {
      id: c.id,
      type: type,
      title: schemaTitle(c, type),
      content_or_path: schemaContent(c, type),
      parent_group_id: parent,
      created_at: isoTime(c.created_at != null ? c.created_at : c.added),
      source: schemaSource(c)
    };
  }

  function folderSchema(kind, id, title, created, ids, engine) {
    var auto = false;
    var srcIds = [];
    var eng = '';
    if (kind && typeof kind === 'object') {
      var ks = clean(kind.kind || kind.type || '').toLowerCase();
      srcIds = Array.isArray(kind.ids) ? kind.ids.slice() : (Array.isArray(kind.inputs) ? kind.inputs.slice() : []);
      eng = clean(kind.engine || kind.source || '');
      if (/^(manual|human|hand|handmade|user|plain|folder)$/.test(ks) || !(ks || srcIds.length || eng)) auto = false;
      else auto = true;
    } else {
      var s = clean(kind).toLowerCase();
      if (s !== '' && !/^(manual|human|hand|handmade|user|plain|folder)$/.test(s)) {
        auto = true;
        if (s === 'ai' || s === 'local' || s === 'keyword') eng = s;
        else if (s === 'auto' || s === 'smart' || s === 'automatic') eng = 'local';
        else eng = s;
      }
    }
    if (Array.isArray(ids)) srcIds = ids.slice();
    if (engine != null && clean(engine)) eng = clean(engine);
    return {
      id: id,
      type: 'folder',
      title: clean(title),
      content_or_path: '',
      parent_group_id: null,
      created_at: isoTime(created),
      source: auto ? { type: 'derived_item_ids', ids: srcIds, engine: eng || 'local' } : null
    };
  }

  function decodeBasicEntities(s) {
    return String(s == null ? '' : s).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, function (m, ent) {
      if (ent.charAt(0) === '#') {
        var code = ent.charAt(1) === 'x' || ent.charAt(1) === 'X' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
        if (isFinite(code) && code >= 0 && code <= 0x10ffff) {
          try { return String.fromCodePoint(code); } catch (e) { return m; }
        }
        return m;
      }
      var map = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
      return has(map, ent) ? map[ent] : m;
    });
  }

  function htmlTitle(html) {
    var m = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    if (m) {
      var t = clean(decodeBasicEntities(m[1].replace(/<[^>]*>/g, ' ')));
      if (t) return t;
    }
    var metas = html.match(/<meta\b[^>]*>/ig) || [];
    for (var i = 0; i < metas.length; i++) {
      var tag = metas[i];
      var key = /\b(?:property|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
      var k = key ? clean(key[1] || key[2] || key[3]).toLowerCase() : '';
      if (k === 'og:title' || k === 'twitter:title') {
        var cm = /\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag);
        if (cm) {
          var ct = clean(decodeBasicEntities(cm[1] || cm[2] || cm[3]));
          if (ct) return ct;
        }
      }
    }
    var h = /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html);
    if (h) {
      var ht = clean(decodeBasicEntities(h[1].replace(/<[^>]*>/g, ' ')));
      if (ht) return ht;
    }
    return '';
  }

  function attrValue(tag, name) {
    var re = new RegExp('\\b' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i');
    var m = re.exec(tag);
    return m ? (m[1] != null ? m[1] : (m[2] != null ? m[2] : (m[3] || ''))) : '';
  }

  function sourceUrlFromHtml(html) {
    var src = html == null ? '' : String(html);
    if (!src) return null;
    var title = htmlTitle(src);
    var su = /^[\t ]*SourceURL[\t ]*:[\t ]*(\S+)[\t ]*$/im.exec(src);
    if (su) {
      var suUrl = clean(su[1]).replace(/^[<"']+|[>"']+$/g, '');
      if (/^https?:\/\//i.test(suUrl)) return { url: suUrl, title: title, certain: true };
    }
    var bases = src.match(/<base\b[^>]*>/ig) || [];
    for (var b = 0; b < bases.length; b++) {
      var href = clean(decodeBasicEntities(attrValue(bases[b], 'href')));
      if (/^https?:\/\//i.test(href)) return { url: href, title: title, certain: false };
    }
    var counts = {};
    var order = [];
    var total = 0;
    function addUrl(raw) {
      var u = clean(decodeBasicEntities(raw));
      if (!/^https?:\/\//i.test(u)) return;
      var m = /^(https?):\/\/([^\/?#\s]+)/i.exec(u);
      if (!m) return;
      var host = m[2].replace(/^[^@]*@/, '').toLowerCase();
      var key = m[1].toLowerCase() + '://' + host;
      if (!has(counts, key)) { counts[key] = 0; order.push(key); }
      counts[key]++;
      total++;
    }
    var tags = src.match(/<(?:a|img|source|link|area|image)\b[^>]*>/ig) || [];
    for (var i = 0; i < tags.length; i++) {
      var tag = tags[i];
      addUrl(attrValue(tag, 'href'));
      addUrl(attrValue(tag, 'src'));
      var srcset = attrValue(tag, 'srcset');
      if (srcset) {
        var entries = srcset.split(',');
        for (var e = 0; e < entries.length; e++) {
          var part = clean(entries[e]).split(/\s+/)[0];
          if (part) addUrl(part);
        }
      }
    }
    if (!total) return null;
    var best = null, bestCount = 0;
    for (var k = 0; k < order.length; k++) {
      var key = order[k];
      if (counts[key] > bestCount) { best = key; bestCount = counts[key]; }
    }
    if (!best || bestCount * 2 <= total) return null;
    return { url: best, title: title, certain: false };
  }

  var ScrapItems = {
    itemIcon: itemIcon,
    originLine: originLine,
    parsePlace: parsePlace,
    layoutPoints: layoutPoints,
    buildMap: buildMap,
    mapTitle: mapTitle,
    mapText: mapText,
    isMapPrompt: isMapPrompt,
    toSchema: toSchema,
    folderSchema: folderSchema,
    sourceUrlFromHtml: sourceUrlFromHtml
  };
  root.ScrapItems = ScrapItems;
})(typeof globalThis !== 'undefined' ? globalThis : this);
