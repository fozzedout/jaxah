/* Airis OS — shell. One static page owns all OS chrome: Halo, Whisper
   Strip, Summon, taskbar/dock, window manager, routing, and the shared room:
   install records, the app bridge, the action registry and the trail.
   The standalone terminal.js owns the fallback, including shell error recovery.
   Rules come from airis.contract.json (fetched at boot); the catalogue is
   manifest.json; what runs is the install record in localStorage. Apps run in
   opaque-origin sandboxed iframes (contract.sandbox.iframe, never
   allow-same-origin) and reach privileges only through the bridge. */
(function () {
'use strict';

/* ── tiny helpers ─────────────────────────────────────────────────────── */
var $ = function (id) { return document.getElementById(id); };
var osEl = $('os'), floor = window.AirisTerminal,
    wins = $('windows'),
    programsWin = $('programs-win'),
    whisper = $('whisper'),
    wWhy = $('whisper-why'), wText = $('whisper-text'),
    summon = $('summon'), summonIn = $('summon-in'), summonOut = $('summon-out');

var isPhone = function () {
  return window.matchMedia('(max-width: 767.98px)').matches;
};
var esc = function (s) {
  return String(s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
};

var APPS = [];          // normalised manifest entries
var byId = {};          // id -> entry
var openWins = {};      // id -> .window element
var pendingInstalls = Object.create(null); // app id -> install/update job promise
var pendingOpen = Object.create(null);     // app id -> shared open promise while pending
var booted = false;
var S = window.AirisSlope;
var D = window.AirisDock;
var PROGRAMS = window.AirisPrograms;
var programsSetup = PROGRAMS ? PROGRAMS.loadPrograms() : { folders: [], shortcuts: [], order: [] };
var programsFolderId = null, programsArranging = false, programsNaming = null;
var programsOver = null, programsDropped = false, programsDrag = null, programsRoot = null;
/* Shell-owned fixed folder: settings live here, never in user programsSetup. */
var CONTROL_PANEL = { id: 'control-panel', name: 'Control Panel' };

/* The shell enforces a default layout per app, so an app can't forget a
   mode: whatever the manifest omits, normaliseApp() fills in. */
function normaliseApp(a) {
  if (!a || typeof a.id !== 'string' || !a.id || typeof a.url !== 'string' || !a.url) {
    throw new Error('manifest app needs an id and URL');
  }
  // Deep copy: the caller's entry is often installs.records[id].entry, which is
  // saved and compared to the manifest by syncCatalogue(); filling defaults into
  // shared nested objects (desktop/phone) would make every record look stale.
  a = JSON.parse(JSON.stringify(a));
  a.name = a.name || a.title || a.id;
  a.title = a.title || a.name;
  a.icon = a.icon || '▢';
  a.size = a.size || 'window';            // small | window | full
  a.launch = a.launch || 'auto';         // auto | window | sheet | standalone
  a.desktop = a.desktop || {};
  a.phone = a.phone || {};
  if (!a.desktop.slot) a.desktop.slot = 'window';
  if (!a.phone.slot) a.phone.slot = 'sheet';
  if (a.launch !== 'standalone') a.launch = 'auto';
  return a;
}

/* ── Window session persistence ─────────────────────────────────────────
   Open windows (focus order) and the focus-slope state survive refresh/relaunch.
   One localStorage entry: { open: [ids in focus order], slope: slopeState }. */
var WIN_STORE = 'airis-os.windows.v1';
var savedWins = { open: [], slope: S.emptySlope(), docs: {} };
/* Focus order (most-recent-last); it is tracked live in focusWin/closeApp so
   the foremost window survives refresh. */
var focusOrder = [];
var slope = S.emptySlope();
var slopeMode = false;
var pan = 0, phoneCentre = null, phoneGeo = false;
var rockerEl = $('rocker');
var rockerTrack = rockerEl ? rockerEl.querySelector('.rk-track') : null;
var rkEndL = rockerEl ? rockerEl.querySelector('.rk-end[data-side="L"]') : null;
var rkEndR = rockerEl ? rockerEl.querySelector('.rk-end[data-side="R"]') : null;
var rkThumb = rockerTrack ? rockerTrack.querySelector('.rk-thumb') : null;
var rkView = { t: 0, target: 0, vel: 0, raf: 0, last: 0, holdTimer: 0, onDone: null, dragging: null, holdPointers: {}, carry: null };
var restoring = false;
var restoreDocuments = {};
try {
  var rawWins = localStorage.getItem(WIN_STORE);
  if (rawWins) {
    var parsed = JSON.parse(rawWins);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      var cleanOpen = Array.isArray(parsed.open)
        ? parsed.open.filter(function (id) { return typeof id === 'string'; })
        : [];
      var cleanDocs = {};
      if (parsed.docs && typeof parsed.docs === 'object' && !Array.isArray(parsed.docs)) {
        Object.keys(parsed.docs).forEach(function (id) {
          var v = parsed.docs[id];
          if (typeof id === 'string' && id && typeof v === 'string' && v && v.charAt(0) === '/') cleanDocs[id] = v;
        });
      }
      savedWins = { open: cleanOpen, slope: S.validSlope(parsed.slope), docs: cleanDocs };
    }
  }
} catch (e) {}
focusOrder = savedWins.open.slice();
slope = savedWins.slope || S.emptySlope();
if (slope.full === 'programs') slope.full = null;
function saveWins() {
  try {
    var open = focusOrder.filter(function (id) { return !!openWins[id] && !(id === DOCK_APP && scrapDockedHost); });
    var prevDocs = savedWins && savedWins.docs && typeof savedWins.docs === 'object' ? savedWins.docs : {};
    var docs = {};
    Object.keys(prevDocs).forEach(function (id) {
      if (openWins[id] && !Object.prototype.hasOwnProperty.call(hostDocs, id) &&
          typeof prevDocs[id] === 'string' && prevDocs[id]) docs[id] = prevDocs[id];
    });
    Object.keys(hostDocs).forEach(function (id) {
      if (openWins[id] && typeof hostDocs[id] === 'string' && hostDocs[id]) docs[id] = hostDocs[id];
    });
    savedWins = { open: open, slope: slope, docs: docs };
    localStorage.setItem(WIN_STORE, JSON.stringify(savedWins));
  } catch (e) {}
}

/* ── theme (persisted, both layouts) ──────────────────────────────────── */
function setTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  try { var tc = document.querySelector('meta[name="theme-color"]'); var bg = getComputedStyle(document.documentElement).getPropertyValue('--bg0').trim(); if (tc && bg) tc.setAttribute('content', bg); } catch (e) {}
  try { localStorage.setItem('airis-os.theme', t); } catch (e) {}
  if (typeof broadcast === 'function') broadcast({ event: 'theme', theme: t });
}
try {
  var savedTheme = localStorage.getItem('airis-os.theme');
  if (savedTheme === 'light' || savedTheme === 'dark') setTheme(savedTheme);
} catch (e) {}
function toggleTheme() {
  act('theme', { value: document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light' }, 'human');
}

/* ── Presence state marker. The orb itself is the single presence widget;
   open/close paths still record the calm/attentive state on #os. ──────── */
function setHalo(state) {
  osEl.setAttribute('data-presence', state || 'calm');
}

/* ── Whisper Strip: one line, fades if ignored ────────────────────────── */
var whisperTimer = null;
function whisperSay(text, why) {
  wText.textContent = text;
  wWhy.textContent = why || 'airis';
  whisper.hidden = false;
  whisper.classList.remove('fade');
  clearTimeout(whisperTimer);
  whisperTimer = setTimeout(function () {
    whisper.classList.add('fade');
    setTimeout(function () { whisper.hidden = true; }, 1300);
  }, 8000);
}
$('whisper-x').addEventListener('click', function () {
  clearTimeout(whisperTimer);
  whisper.hidden = true;
});
whisper.addEventListener('click', function (e) {
  if (e.target.id !== 'whisper-x') { clearTimeout(whisperTimer); whisper.hidden = true; }
});

/* The floor owns its input, keyboard door, routing, and failure guards.
   Shell shortcuts only apply while the shell is visible. */
document.addEventListener('keydown', function (e) {
  if (osEl.hidden) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    summon.hidden ? openSummon() : closeSummon();
  }
  if (e.key === 'Escape' && !summon.hidden) closeSummon();
});

/* ── window manager: the focus slope (desktop) / sheet (phone) ────────── */
function sizeFor(app) {
  var vw = wins.clientWidth, vh = wins.clientHeight;
  var maxW = Math.max(0, vw - 20);
  var maxH = Math.max(0, vh - 20);
  var w, h;
  if (app.size === 'small') { w = 480; h = 560; }
  else if (app.size === 'full') { w = maxW; h = maxH; }
  else { // "window"
    var dw = app.desktop.width || 920, dh = app.desktop.height || 620;
    w = vw >= 1024 ? dw : Math.min(dw, vw - 40);
    h = Math.min(dh, vh - 140);
  }
  return { w: Math.min(maxW, Math.max(300, w)), h: Math.min(maxH, Math.max(220, h)) };
}

/* ── Focus slope (every desktop width) ────────────────────────────────── */
function slopeOn() {
  return true;
}
function slopeDims() {
  if (isPhone()) {
    var stage = $('stage');
    return S.phonePlane(stage ? stage.clientWidth : wins.clientWidth, wins.clientHeight, S.slopeOccupied(slope));
  }
  return { width: wins.clientWidth, height: wins.clientHeight };
}
/** Cache key for the phone plane: a change of centre or span refits the view. */
function planeKey(d) {
  return d.centre + ':' + d.span;
}
/** Record attention to a window when it is not already the most recently attended one. */
function attendSlope(id) {
  if (id === DOCK_APP && scrapDockedHost) id = scrapDockedHost;
  if (!slope.wins[id]) return;
  var seen = slope.wins[id].seen || 0, top = -1;
  Object.keys(slope.wins).forEach(function (k) {
    var v = slope.wins[k].seen || 0;
    if (v > top) top = v;
  });
  if (seen >= top) return;
  var next = S.seeWindow(slope, id);
  if (next === slope) return;
  if (slopeOn()) commitSlope(next, focusedWinId() || id);
  else { slope = next; saveWins(); }
}
/** An app window by id, or the shell-owned Program Manager by its slope id. */
function winEl(id) {
  if (id === 'programs') return programsWin || (programsWin = $('programs-win'));
  return openWins[id] || null;
}
function focusedWinId() {
  var id = null;
  Object.keys(openWins).forEach(function (k) {
    if (openWins[k].classList.contains('focused')) id = k;
  });
  if (programsWin && programsWin.classList.contains('focused')) id = 'programs';
  return id;
}

/* ── Slope ground (PetSlope.tsx SlopeGround) ──────────────────────────── */
var slopeGround = null, slopeGroundKey = '';
function drawSlopeGround() {
  if (!slopeOn()) return;
  var dims = slopeDims();
  var width = dims.width, height = dims.height;
  if (!width || !height) return;
  var stage = $('stage');
  var L = 0, R = 0, B = 0;
  if (!isPhone() && stage) {
    L = Math.max(0, wins.offsetLeft);
    R = Math.max(0, stage.clientWidth - wins.offsetLeft - wins.clientWidth);
    B = Math.max(0, stage.clientHeight - wins.offsetTop - wins.clientHeight);
  }
  var key = width + 'x' + height + '+' + L + ',' + R + ',' + B;
  if (!slopeGround || !slopeGround.parentNode) {
    slopeGround = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    slopeGround.setAttribute('class', 'slope-ground');
    slopeGround.setAttribute('aria-hidden', 'true');
    if (stage) stage.insertBefore(slopeGround, wins);
    slopeGroundKey = '';
  }
  if (isPhone()) {
    slopeGround.style.width = width + 'px';
    slopeGround.style.height = height + 'px';
  } else {
    slopeGround.style.removeProperty('width');
    slopeGround.style.removeProperty('height');
  }
  if (slopeGroundKey === key) return;
  slopeGroundKey = key;
  // The ground box is the whole stage; widen the viewBox by the window layer's insets so
  // the grid runs to the screen edges in touch landscape (zero insets elsewhere).
  slopeGround.setAttribute('viewBox', (-L) + ' 0 ' + (width + L + R) + ' ' + (height + B));
  var q = S.quarter(dims), step = height / 9;
  var xs = [];
  for (var x = q; x > 6 && xs.length < 60; x -= Math.max(5, step * S.slopeScale(x, q))) xs.push(x);
  xs.push(0);
  var gapOut = Math.max(5, step * S.slopeScale(0, q));
  for (var o = gapOut; o <= Math.max(L, R) + gapOut; o += gapOut) xs.push(-o);
  var keep = function (d, inset) { return d >= 0 || (inset > 0 && -d < inset + gapOut); };
  var leftXs = xs.filter(function (d) { return keep(d, L); });
  var rightXs = xs.filter(function (d) { return keep(d, R); });
  var fall = [], level = [];
  for (var i = -4; i <= 13; i++) {
    (function (row) {
      var y = function (d) { return (height / 2 + (row * step - height / 2) * (0.35 + 0.65 * S.slopeScale(d, q))).toFixed(1); };
      var left = leftXs.slice().reverse().map(function (d) { return d.toFixed(1) + ' ' + y(d); });
      var right = rightXs.map(function (d) { return (width - d).toFixed(1) + ' ' + y(d); });
      fall.push('M' + left.concat(right).join('L'));
    })(i);
  }
  var low = height + B;
  xs.forEach(function (d) {
    if (keep(d, L)) fall.push('M' + d.toFixed(1) + ' 0V' + low);
    if (keep(d, R)) fall.push('M' + (width - d).toFixed(1) + ' 0V' + low);
  });
  for (var lx = q + step; lx < width - q; lx += step) level.push('M' + lx.toFixed(1) + ' 0V' + low);
  slopeGround.innerHTML =
    '<defs><linearGradient id="slope-fall">' +
      '<stop offset="0" class="slope-deep"></stop>' +
      '<stop offset="1" class="slope-deep" stop-opacity="0"></stop>' +
    '</linearGradient></defs>' +
    '<rect width="' + q + '" height="' + low + '" fill="url(#slope-fall)"></rect>' +
    '<rect width="' + q + '" height="' + low + '" fill="url(#slope-fall)" transform="translate(' + width + ') scale(-1 1)"></rect>' +
    (L > 0 ? '<rect class="slope-foot" x="' + (-L) + '" width="' + L + '" height="' + low + '"></rect>' : '') +
    (R > 0 ? '<rect class="slope-foot" x="' + width + '" width="' + R + '" height="' + low + '"></rect>' : '') +
    '<path d="' + fall.join('') + '"></path>' +
    '<path d="' + level.join('') + '" opacity="0.45"></path>';
}
function addSlopeWin(id, app, applyFull) {
  if (!app) app = byId[id];
  if (!app || slope.wins[id]) return false;
  var dims = slopeDims();
  var s = sizeFor(app);
  var fw = Math.max(1, dims.width / 2 - S.GAP);
  var fh = Math.max(1, dims.height - S.GAP);
  var share = { w: Math.min(1, s.w / fw), h: Math.min(1, s.h / fh) };
  slope = S.addWindow(slope, id, S.openingSize(share, dims), 'flat');
  if (applyFull && app.size === 'full') slope = S.toggleMax(slope, id);
  return true;
}
function ensureSlopeWinOnOpen(id, app) {
  if (!slope.wins[id]) addSlopeWin(id, app, !restoring);
  else if (!restoring && !isPhone()) slope = S.bringWindow(slope, id);
}
function putSlope(el, p, lifted) {
  var dock = p.mode === 'dock';
  var w = dock ? S.DOCK_WIDTH : p.width;
  var h = dock ? S.DOCK_HEIGHT : p.height;
  var sc = dock ? 1 : p.scale;
  el.style.width = w + 'px';
  el.style.height = h + 'px';
  el.style.setProperty('--room-w', p.width + 'px');
  el.style.setProperty('--room-h', p.height + 'px');
  if (isPhone()) {
    var left = p.x - (w * sc) / 2;
    var top = p.y - (h * sc) / 2;
    el.style.left = 'calc(' + left + 'px - var(--pan))';
    if (p.mode === 'flat' && sc === 1) {
      el.style.top = top + 'px';
      el.style.transform = 'none';
    } else {
      el.style.top = '0px';
      el.style.transform = 'translateY(' + top + 'px) scale(' + sc + ')';
    }
  } else {
    el.style.left = '0px';
    el.style.top = '0px';
    el.style.transform = 'translate(' + (p.x - (w * sc) / 2) + 'px, ' + (p.y - (h * sc) / 2) + 'px) scale(' + sc + ')';
  }
  // 4px spacing keeps an integer slot free directly below the host for its dock.
  el.style.zIndex = String(10 + p.z * 4 + (lifted ? 72 : 0));
  el.dataset.slope = p.mode;
  if (lifted) el.setAttribute('data-lifted', '');
  else el.removeAttribute('data-lifted');
}

/* ── Window chrome (PetSlope.tsx SlopeChrome) ─────────────────────────── */
var GROUP_ICON_SVG = '<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="1.6"></rect><path d="M3 8.25h18"></path><path d="M6.5 11h2.5v2.5H6.5zM10.75 11h2.5v2.5h-2.5zM15 11h2.5v2.5H15zM6.5 15.25h2.5v2H6.5zM10.75 15.25h2.5v2h-2.5z" fill="currentColor" stroke="none"></path></svg>';
function hudIcon(paths) {
  return '<svg class="hud-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + paths + '</svg>';
}
var HUD_CLOSE = hudIcon('<path d="M6 6 18 18"></path><path d="M18 6 6 18"></path>');
var HUD_FULL = hudIcon('<path d="M4 9V4h5"></path><path d="M20 9V4h-5"></path><path d="M4 15v5h5"></path><path d="M20 15v5h-5"></path>');
var HUD_EXIT_FULL = hudIcon('<path d="M9 4v5H4"></path><path d="M15 4v5h5"></path><path d="M9 20v-5H4"></path><path d="M15 20v-5h5"></path>');
var SLOPE_EDGES = [
  { edge: 'n', say: 'top' },
  { edge: 's', say: 'bottom' },
  { edge: 'w', say: 'left side' },
  { edge: 'e', say: 'right side' },
  { edge: 'nw' },
  { edge: 'ne' },
  { edge: 'sw' },
  { edge: 'se' }
];
function chromeNode(html) {
  var t = document.createElement('template');
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}
function programFolder() {
  if (!programsFolderId) return null;
  if (programsFolderId === CONTROL_PANEL.id) return CONTROL_PANEL;
  for (var i = 0; i < programsSetup.folders.length; i++) {
    if (programsSetup.folders[i].id === programsFolderId) return programsSetup.folders[i];
  }
  return null;
}
function isControlPanel(folder) {
  return !!folder && folder.id === CONTROL_PANEL.id;
}
function chromeMeta(id) {
  if (id === 'programs') {
    var folder = programFolder();
    return { text: 'Program Manager', mark: GROUP_ICON_SVG, place: folder ? folder.name : '' };
  }
  var app = byId[id] || {};
  return { text: app.name || id, mark: esc(app.icon || '▢'), place: '' };
}
function clearSlopeChrome(el) {
  for (var i = el.children.length - 1; i >= 0; i--) {
    var c = el.children[i];
    if (c.classList.contains('slope-head') || c.classList.contains('slope-edge') ||
        c.classList.contains('slope-icon') || c.classList.contains('slope-icon-face') ||
        c.classList.contains('slope-icon-close')) {
      el.removeChild(c);
    }
  }
  el._slopeChromeSig = null;
}
function renderSlopeChrome(id, el, mode) {
  var win = slope.wins[id];
  var active = el.classList.contains('focused');
  var full = slope.full === id;
  var maxed = !!(win && win.was);
  var meta = chromeMeta(id);
  var text = meta.text, place = meta.place || '', mark = meta.mark;
  var note = meta.note || '', hot = !!meta.hot;
  var tone = meta.tone === 'live' || meta.tone === 'error' ? meta.tone : null;
  var detail = meta.detail || '';
  var words = hot ? note : place || note;
  var toned = !hot && !place && note && tone ? ' tone-' + tone : '';
  var isPrograms = id === 'programs';
  var sig = [id, mode, maxed, full, text, mark, place, note, hot, tone, detail, isPrograms].join('\u0001');
  if (el._slopeChromeSig === sig) {
    for (var i = 0; i < el.children.length; i++) {
      var child = el.children[i];
      if (child.classList.contains('slope-head')) child.classList.toggle('active', active);
    }
    return;
  }
  clearSlopeChrome(el);
  el._slopeChromeSig = sig;
  var closing = isPrograms ? null : 'Close the ' + text + ' window';
  if (mode === 'dock') {
    var face = document.createElement('div');
    face.className = 'slope-icon-face' + (hot ? ' hot' : '');
    var iconBtn = document.createElement('button');
    iconBtn.type = 'button';
    iconBtn.className = 'slope-icon';
    iconBtn.setAttribute('data-slope-grip', '');
    iconBtn.setAttribute('aria-label', 'Bring ' + text + ' to the centre');
    iconBtn.title = detail ? text + ' \u00b7 ' + detail : place ? text + ' \u00b7 ' + place : text;
    iconBtn.innerHTML = '<span class="slope-mark" aria-hidden="true">' + mark + '</span>' +
      '<span class="slope-icon-words"><b>' + esc(text) + '</b>' +
      (words ? '<span' + (toned ? ' class="' + toned.trim() + '"' : '') + '>' + esc(words) + '</span>' : '') + '</span>';
    iconBtn.addEventListener('click', function (ev) {
      if (ev.detail === 0) act('focus', { id: id }, 'human');
    });
    face.appendChild(iconBtn);
    el.insertBefore(face, el.firstChild);
    if (closing) {
      var iconClose = document.createElement('button');
      iconClose.type = 'button';
      iconClose.className = 'slope-btn slope-icon-close';
      iconClose.setAttribute('aria-label', closing);
      iconClose.title = 'Close ' + text;
      iconClose.innerHTML = HUD_CLOSE;
      iconClose.addEventListener('click', function () { act('close', { id: id }, 'human'); });
      el.insertBefore(iconClose, face.nextSibling);
    }
    return;
  }
  var buttons = [
    ['top', 'Put ' + text + ' in the top half', 'M3 4h10v4H3z'],
    ['bottom', 'Put ' + text + ' in the bottom half', 'M3 8h10v4H3z'],
    ['max', 'Maximise ' + text, 'M5 4h6v8H5z'],
    ['aside', 'Send ' + text + ' down the slope', 'M10 5.5h3v5h-3z'],
    ['icon', 'Make ' + text + ' an icon', 'M11.5 7h2v2h-2z']
  ];
  var btnHtml = '';
  buttons.forEach(function (b) {
    var key = b[0];
    if (key === 'aside' && mode !== 'flat') return;
    var label = esc(b[1]);
    var pressed = key === 'max' ? ' aria-pressed="' + (maxed && !full ? 'true' : 'false') + '"' : '';
    btnHtml += '<button type="button" class="slope-btn" data-act="' + key + '" aria-label="' + label + '" title="' + label + '"' + pressed + '>' +
      '<svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">' +
      '<rect x="1.5" y="2.5" width="13" height="11" rx="1.5" fill="none" stroke="currentColor"></rect>' +
      '<path fill="currentColor" d="' + b[2] + '"></path></svg></button>';
  });
  if (!isPrograms) {
    var filling = 'Full screen ' + text;
    var fullTitle = full ? 'Leave full screen (F11)' : filling + ' (F11)';
    btnHtml += '<button type="button" class="slope-btn" data-act="full" aria-label="' + esc(filling) + '" title="' + esc(fullTitle) + '" aria-pressed="' + (full ? 'true' : 'false') + '">' +
      (full ? HUD_EXIT_FULL : HUD_FULL) + '</button>';
    btnHtml += '<button type="button" class="slope-btn slope-close" data-act="close" aria-label="' + esc(closing) + '" title="' + esc('Close ' + text) + '">' +
      HUD_CLOSE + '</button>';
  }
  var headTitle = mode === 'flat' && !full ? ' title="Shake to shunt the others"' : '';
  var placeClass = 'slope-place' + (hot ? ' hot' : '') + toned;
  var placeTitle = detail ? ' title="' + esc(detail) + '"' : '';
  var head = chromeNode('<div class="slope-head' + (active ? ' active' : '') + '" data-slope-grip' + headTitle + '>' +
    '<span class="slope-mark" aria-hidden="true">' + mark + '</span>' +
    '<b>' + esc(text) + '</b>' +
    '<span class="' + placeClass + '"' + placeTitle + '>' + esc(words) + '</span>' +
    '<span class="slope-btns">' + btnHtml + '</span></div>');
  head.addEventListener('mousedown', function (ev) { ev.preventDefault(); });
  head.querySelectorAll('button[data-act]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var key = btn.getAttribute('data-act');
      if (key === 'top') act('half', { id: id, half: 'top' }, 'human');
      else if (key === 'bottom') act('half', { id: id, half: 'bottom' }, 'human');
      else if (key === 'max') act('maximise', { id: id }, 'human');
      else if (key === 'aside') act('send', { id: id }, 'human');
      else if (key === 'icon') act('send', { id: id, icon: true }, 'human');
      else if (key === 'full') act('full', { id: id }, 'human');
      else if (key === 'close') act('close', { id: id }, 'human');
    });
  });
  el.insertBefore(head, el.firstChild);
  if (mode === 'flat' && !full) {
    SLOPE_EDGES.forEach(function (e) {
      var handle = document.createElement('div');
      handle.className = 'slope-edge';
      handle.setAttribute('data-edge', e.edge);
      if (e.say) {
        handle.setAttribute('role', 'button');
        handle.tabIndex = -1;
        handle.setAttribute('aria-label', 'Stretch the ' + e.say + ' of ' + text);
        handle.addEventListener('click', function (ev) {
          if (ev.detail === 0) act('stretch', { id: id, edge: e.edge }, 'human');
        });
      } else {
        handle.className = 'slope-edge slope-corner-edge';
        handle.setAttribute('aria-hidden', 'true');
      }
      el.appendChild(handle);
    });
  }
}

function phonePlaneNow() {
  if (!isPhone()) return null;
  var d = slopeDims();
  return d && typeof d.centre === 'number' && d.centre > 0 ? d : null;
}
function rockerHalfTravel() {
  if (!rockerTrack) return 1;
  var w = rockerTrack.clientWidth || 0;
  var tw = rkThumb ? rkThumb.offsetWidth : 56;
  var half = (w - (tw || 0)) / 2;
  if (!(half > 0)) half = w / 2;
  return half > 0 ? half : 1;
}
function setPan(px, t) {
  pan = px;
  var stage = $('stage');
  if (stage) {
    stage.style.setProperty('--pan', px + 'px');
    stage.setAttribute('data-pan', String(Math.round(px)));
    var pd = phonePlaneNow();
    if (pd && Math.abs(px - pd.centre) < 0.5) stage.setAttribute('data-rest', '');
    else stage.removeAttribute('data-rest');
  }
  if (typeof t === 'number') rkView.t = Math.max(-1, Math.min(1, t));
  else {
    var d = phonePlaneNow();
    rkView.t = d ? S.viewToRocker(px, d) : 0;
  }
  renderRocker(rkView.t);
}
function renderRocker(t) {
  if (rkEndL) {
    var nL = (slope.sides && slope.sides.L ? slope.sides.L.length : 0);
    rkEndL.textContent = String(nL);
    rkEndL.setAttribute('aria-label', 'Left slope, ' + nL + ' items');
  }
  if (rkEndR) {
    var nR = (slope.sides && slope.sides.R ? slope.sides.R.length : 0);
    rkEndR.textContent = String(nR);
    rkEndR.setAttribute('aria-label', 'Right slope, ' + nR + ' items');
  }
  if (rockerTrack) {
    if (t == null) {
      var d = phonePlaneNow();
      t = d ? S.viewToRocker(pan, d) : 0;
    }
    t = Math.max(-1, Math.min(1, t));
    rockerTrack.setAttribute('aria-valuenow', String(Math.round(t * 100) / 100));
    if (rkThumb) {
      var off = t * rockerHalfTravel();
      rkThumb.style.transform = 'translateX(calc(-50% + ' + off.toFixed(2) + 'px))';
    }
  }
}
function applyViewT(t, d) {
  if (!d) d = phonePlaneNow();
  if (!d) return;
  rkView.t = Math.max(-1, Math.min(1, t));
  phoneCentre = planeKey(d);
  setPan(S.rockerView(rkView.t, d), rkView.t);
}
function viewReducedMotion() {
  return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
}
function viewStopHold() {
  if (rkView.holdTimer) { clearTimeout(rkView.holdTimer); rkView.holdTimer = 0; }
}
function viewStopSpring() {
  if (rkView.raf) { cancelAnimationFrame(rkView.raf); rkView.raf = 0; }
  rkView.onDone = null;
}
function viewBusy() {
  return !!(slopeGesture || rkView.dragging || rkView.carry || Object.keys(rkView.holdPointers).length);
}
function viewStartHold() {
  viewStopHold();
  if (!isPhone() || !phonePlaneNow() || rkView.raf) return;
  if (!S.snapBackDue(rkView.t, viewBusy())) return;
  rkView.holdTimer = setTimeout(function () {
    rkView.holdTimer = 0;
    if (!isPhone() || !phonePlaneNow()) return;
    if (!S.snapBackDue(rkView.t, viewBusy())) return;
    viewSpringTo(0);
  }, S.SNAP_HOLD_MS);
}
var RK_OMEGA = 2 * Math.PI / 0.25;
function viewSpringTick(now) {
  rkView.raf = 0;
  var d = phonePlaneNow();
  if (!d || viewBusy()) { rkView.vel = 0; rkView.onDone = null; return; }
  var dt = Math.min(0.05, Math.max(0, (now - rkView.last) / 1000));
  rkView.last = now;
  var target = rkView.target, x = rkView.t, v = rkView.vel;
  if (dt > 0) {
    var steps = Math.max(1, Math.ceil(dt / 0.004));
    var h = dt / steps;
    for (var i = 0; i < steps; i++) {
      var a = RK_OMEGA * RK_OMEGA * (target - x) - 2 * RK_OMEGA * v;
      v += a * h;
      x += v * h;
    }
  }
  if (Math.abs(target - x) < 0.002 && Math.abs(v) < 0.02) {
    rkView.vel = 0;
    applyViewT(target, d);
    var cb = rkView.onDone;
    rkView.onDone = null;
    if (cb) cb();
    return;
  }
  rkView.vel = v;
  applyViewT(x, d);
  rkView.raf = requestAnimationFrame(viewSpringTick);
}
function viewSpringTo(target, onDone) {
  if (!isPhone()) return;
  var d = phonePlaneNow();
  if (!d || viewBusy()) return;
  target = Math.max(-1, Math.min(1, target));
  if (rkView.raf) { cancelAnimationFrame(rkView.raf); rkView.raf = 0; }
  rkView.target = target;
  rkView.onDone = onDone || null;
  rkView.vel = 0;
  if (viewReducedMotion() || Math.abs(rkView.t - target) < 0.0005) {
    applyViewT(target, d);
    var cb = rkView.onDone;
    rkView.onDone = null;
    if (cb) cb();
    return;
  }
  rkView.last = performance.now();
  rkView.raf = requestAnimationFrame(viewSpringTick);
}
function springToCentre() {
  if (!isPhone()) return;
  var d = phonePlaneNow();
  if (!d) return;
  viewStopHold();
  viewSpringTo(0);
}
function stopCarryRoll() {
  var c = rkView.carry;
  if (!c) return;
  if (c.raf) cancelAnimationFrame(c.raf);
  rkView.carry = null;
}
function startCarryRoll(g) {
  if (!isPhone() || !g.lastClient) return;
  viewStopHold();
  viewStopSpring();
  stopCarryRoll();
  rkView.vel = 0;
  var c = { g: g, raf: 0, lastTime: 0, lastClient: { x: g.lastClient.x, y: g.lastClient.y }, detentLocked: false };
  rkView.carry = c;
  c.raf = requestAnimationFrame(function (now) { carryRollTick(now, c); });
}
function carryRollTick(now, c) {
  if (rkView.carry !== c) return;
  c.raf = 0;
  var g = c.g, d = phonePlaneNow();
  if (!d || slopeGesture !== g) { stopCarryRoll(); return; }
  var dt = c.lastTime ? Math.max(0, Math.min(0.05, (now - c.lastTime) / 1000)) : 0;
  c.lastTime = now;
  if (g.moved && g.preview && g.preview.wins[g.id]) {
    var stage = $('stage');
    var stageLeft = (stage || wins).getBoundingClientRect().left;
    var screenW = d.screen || wins.clientWidth;
    var roll = S.edgeRoll(c.lastClient.x - stageLeft, screenW);
    var centre = d.centre;
    if (c.detentLocked) {
      if (roll === 0) c.detentLocked = false;
    } else if (dt > 0 && roll !== 0) {
      var prev = pan;
      var next = prev + roll * S.ROLL_SPEED * dt;
      if ((prev < centre && next >= centre) || (prev > centre && next <= centre)) {
        next = centre;
        c.detentLocked = true;
      }
      next = Math.max(0, Math.min(d.span, next));
      if (next !== prev) {
        phoneCentre = planeKey(d);
        rkView.t = S.viewToRocker(next, d);
        setPan(next, rkView.t);
      }
    }
    var wr = wins.getBoundingClientRect();
    var p = { x: c.lastClient.x - wr.left + pan, y: c.lastClient.y - wr.top };
    paintCarryPreview(g, p);
  }
  if (rkView.carry === c && slopeGesture === g) c.raf = requestAnimationFrame(function (n) { carryRollTick(n, c); });
}
function stageHoldReleased(ev) {
  if (!isPhone()) return;
  var id = ev.pointerId;
  if (id == null || !rkView.holdPointers[id]) return;
  delete rkView.holdPointers[id];
  if (Object.keys(rkView.holdPointers).length) return;
  if (S.snapBackDue(rkView.t, viewBusy())) viewStartHold();
}
function rockerTapEnd(side) {
  if (!isPhone() || !phonePlaneNow()) return;
  viewStopHold();
  rkView.vel = 0;
  viewSpringTo(side, function () {
    if (isPhone() && phonePlaneNow()) viewStartHold();
  });
}
function initRocker() {
  if (!rockerEl) return;
  if (rockerTrack) {
    rockerTrack.addEventListener('keydown', function (e) {
      if (!isPhone() || !phonePlaneNow()) return;
      var t = rkView.t;
      if (e.key === 'ArrowLeft') t = Math.max(-1, t - 0.5);
      else if (e.key === 'ArrowRight') t = Math.min(1, t + 0.5);
      else if (e.key === 'Enter' || e.key === 'Escape') t = 0;
      else return;
      e.preventDefault();
      viewStopHold();
      viewStopSpring();
      rkView.vel = 0;
      applyViewT(t);
    });
    rockerTrack.addEventListener('pointerdown', function (ev) {
      if (!isPhone() || ev.button !== 0 || rkView.dragging) return;
      if (!phonePlaneNow()) return;
      ev.preventDefault();
      viewStopHold();
      viewStopSpring();
      rkView.vel = 0;
      var g = { pointerId: ev.pointerId, startX: ev.clientX, startT: rkView.t };
      rkView.dragging = g;
      if (rockerTrack.setPointerCapture && ev.pointerId != null) {
        try { rockerTrack.setPointerCapture(ev.pointerId); } catch (e) {}
      }
      var move = function (me) {
        if (rkView.dragging !== g) return;
        if (me.pointerId != null && g.pointerId != null && me.pointerId !== g.pointerId) return;
        var d = phonePlaneNow();
        if (!d) return;
        var t = g.startT + (me.clientX - g.startX) / rockerHalfTravel();
        rkView.vel = 0;
        applyViewT(t, d);
      };
      var end = function (me) {
        if (rkView.dragging !== g) return;
        if (me.pointerId != null && g.pointerId != null && me.pointerId !== g.pointerId) return;
        rkView.dragging = null;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        window.removeEventListener('lostpointercapture', end);
        if (rockerTrack.hasPointerCapture && g.pointerId != null && rockerTrack.hasPointerCapture(g.pointerId)) {
          try { rockerTrack.releasePointerCapture(g.pointerId); } catch (e) {}
        }
        if (isPhone() && phonePlaneNow()) {
          // Released with the thumb still covering the track centre: snap straight to centre.
          if (Math.abs(rkView.t) < S.rockerDeadZone(rockerTrack.clientWidth, rkThumb ? rkThumb.offsetWidth : 56)) {
            viewStopHold();
            viewSpringTo(0);
          } else {
            viewStartHold();
          }
        }
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
      window.addEventListener('lostpointercapture', end);
    });
  }
  if (rkEndL) rkEndL.addEventListener('click', function () { rockerTapEnd(-1); });
  if (rkEndR) rkEndR.addEventListener('click', function () { rockerTapEnd(1); });
  var stage = $('stage');
  if (stage) {
    stage.addEventListener('pointerdown', function (ev) {
      if (!isPhone()) return;
      if (rkView.holdTimer) {
        viewStopHold();
        if (ev.pointerId != null) rkView.holdPointers[ev.pointerId] = true;
      }
    }, true);
  }
  window.addEventListener('pointerup', stageHoldReleased, true);
  window.addEventListener('pointercancel', stageHoldReleased, true);
}
/** Drag the bare phone stage sideways to roll the view; vertical moves belong to the page. */
function initStageDrag() {
  var stage = $('stage');
  if (!stage) return;
  stage.addEventListener('pointerdown', function (ev) {
    if (!isPhone() || ev.button !== 0 || rkView.dragging || slopeGesture) return;
    var target = ev.target;
    if (!target || !target.closest) return;
    var tileWhitespace = target.closest('.slope-icon-face') && !target.closest('.slope-icon') && !target.closest('.slope-icon-close');
    if (!tileWhitespace) {
      if (target.closest('.window, #rocker')) return;
      if (target !== stage && target !== wins && !target.closest('.slope-ground')) return;
    }
    if (!phonePlaneNow()) return;
    var g = { pointerId: ev.pointerId, startX: ev.clientX, startY: ev.clientY, startPan: pan, drag: false };
    var move, end;
    var cleanup = function () {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('lostpointercapture', end);
      if (rkView.dragging === g) rkView.dragging = null;
      if (stage.hasPointerCapture && g.pointerId != null && stage.hasPointerCapture(g.pointerId)) {
        try { stage.releasePointerCapture(g.pointerId); } catch (e) {}
      }
    };
    move = function (me) {
      if (me.pointerId != null && g.pointerId != null && me.pointerId !== g.pointerId) return;
      if (!isPhone() || !phonePlaneNow()) { cleanup(); return; }
      var dx = me.clientX - g.startX, dy = me.clientY - g.startY;
      if (!g.drag) {
        if (Math.hypot(dx, dy) < 8) return;
        if (Math.abs(dx) <= Math.abs(dy)) { cleanup(); return; }
        g.drag = true;
        rkView.dragging = g;
        viewStopHold();
        viewStopSpring();
        if (stage.setPointerCapture && g.pointerId != null) {
          try { stage.setPointerCapture(g.pointerId); } catch (e) {}
        }
      }
      var d = phonePlaneNow();
      if (!d) { cleanup(); return; }
      var next = Math.max(0, Math.min(d.span, g.startPan - dx));
      applyViewT(S.viewToRocker(next, d), d);
    };
    end = function (me) {
      if (me.pointerId != null && g.pointerId != null && me.pointerId !== g.pointerId) return;
      var dragged = g.drag;
      cleanup();
      if (dragged && isPhone() && phonePlaneNow()) viewStartHold();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    window.addEventListener('lostpointercapture', end);
  });
}
function normalisePhone() {
  var changed = false;
  if (!slope.wins.programs) {
    var dims = slopeDims();
    slope = S.addWindow(slope, 'programs', S.openingSize({ w: 0.46, h: 0.46 }, dims),
      Object.keys(openWins).length ? 'slope' : 'flat', true);
    changed = true;
  }
  if (programsWin) {
    if (programsWin.hidden) changed = true;
    programsWin.hidden = false;
  }
  var flat = S.flatIds(slope);
  var top = flat.length ? flat[flat.length - 1] : null;
  var target = top || (slope.wins.programs ? 'programs' : null);
  if (target) {
    slope = S.phoneFocus(slope, target);
    changed = true;
  }
  return changed;
}
/* ── Dock (the Scrapbook window attached to a document host window) ──────
   Any window that calls window.document is a document host, even when its
   path is null (a new document not saved yet): the own key in hostDocs decides.
   On desktop one Scrapbook window docks to its document host: a real window
   directly below its host in the stacking order, following the host's flat
   rect, and stays visible while its host is open, flat, not minimised, not
   full screen and drawable (focus on another window does not hide it). The
   dock belongs to that document and never follows focus or another host
   while the document still wants it; only the explicit scrapbook action
   moves it. Mode is 'inline' only on phone; the shell draws a Show/Hide
   Scrapbook toggle in every desktop document host's head. lib/dock.js holds
   the pure geometry/rules. */
var DOCK_APP = 'scrapbook';
var hostDocs = {};          // app id -> current document path (string) or null
var hostDrafts = {};        // app id -> { scrapbook: [...], smartFolders: [...] } for an unsaved document
var hostDraftKept = {};     // app id -> true when the draft survived from an earlier window or page load
var hostScrapOverride = {}; // app id -> session Show/Hide for an unsaved document
var hostClipInfo = {};      // host id -> { path, hasClips } read on document publish/files.set
var scrapHost = null;       // host app id the Scrapbook is attached to
var scrapDockedHost = null; // non-null while the Scrapbook window exists as a dock
var scrapView = null;       // 'item' | 'split' workspace asked for by the docked Scrapbook, else null
var dragRevealDock = false; // item view lowered below its host during a drag out of the Scrapbook
var scrapSessionAsk = false; // the user's last Show/Hide this session was Show
var dockHostSent = {};      // host id -> last dock event key
var dockScrapSent = '';     // last dock event key sent to the Scrapbook window
var dockSyncing = false;
var SCRAP_STORE = 'airis-os.scrapbook.v1';
var scrapPrefs = { open: {} };
var scrapSaveWarned = false;
try {
  var rawScrapPrefs = localStorage.getItem(SCRAP_STORE);
  if (rawScrapPrefs) {
    var parsedScrapPrefs = JSON.parse(rawScrapPrefs);
    if (parsedScrapPrefs && typeof parsedScrapPrefs === 'object' && !Array.isArray(parsedScrapPrefs)) {
      if (parsedScrapPrefs.open && typeof parsedScrapPrefs.open === 'object' && !Array.isArray(parsedScrapPrefs.open)) {
        var keys = Object.keys(parsedScrapPrefs.open).filter(function (k) {
          return typeof parsedScrapPrefs.open[k] === 'boolean';
        });
        keys.slice(-300).forEach(function (k) {
          scrapPrefs.open[k] = parsedScrapPrefs.open[k];
        });
      }
      if (parsedScrapPrefs.drafts && typeof parsedScrapPrefs.drafts === 'object' && !Array.isArray(parsedScrapPrefs.drafts)) {
        Object.keys(parsedScrapPrefs.drafts).forEach(function (id) {
          var d = parsedScrapPrefs.drafts[id];
          if (!d || typeof d !== 'object' || Array.isArray(d)) return;
          var sb = Array.isArray(d.scrapbook) ? d.scrapbook : [];
          var sf = Array.isArray(d.smartFolders) ? d.smartFolders : [];
          if (!sb.length && !sf.length) return;
          hostDrafts[id] = { scrapbook: cloneDraftValue(sb), smartFolders: cloneDraftValue(sf) };
          hostDraftKept[id] = true;
        });
      }
    }
  }
} catch (e) {}
function draftHasClips(host) {
  var d = hostDrafts[host];
  if (!d) return false;
  return !!((Array.isArray(d.scrapbook) && d.scrapbook.length) || (Array.isArray(d.smartFolders) && d.smartFolders.length));
}
function draftsForStorage() {
  var out = {};
  Object.keys(hostDrafts).forEach(function (id) {
    var d = hostDrafts[id];
    if (!d) return;
    var sb = Array.isArray(d.scrapbook) ? d.scrapbook : [];
    var sf = Array.isArray(d.smartFolders) ? d.smartFolders : [];
    if (!sb.length && !sf.length) return;
    out[id] = { scrapbook: cloneDraftValue(sb), smartFolders: cloneDraftValue(sf) };
  });
  return out;
}
function saveScrapPrefs() {
  try {
    localStorage.setItem(SCRAP_STORE, JSON.stringify({ open: scrapPrefs.open, drafts: draftsForStorage() }));
    return true;
  } catch (e) {
    if (!scrapSaveWarned) {
      scrapSaveWarned = true;
      whisperSay('The Scrapbook draft could not be stored (storage full or blocked); it is kept for this window.', 'Scrapbook');
    }
    return false;
  }
}
function scrapPref(path) {
  if (typeof path !== 'string' || !path) return null;
  return Object.prototype.hasOwnProperty.call(scrapPrefs.open, path) ? scrapPrefs.open[path] : null;
}
function setScrapPref(path, open) {
  if (typeof path !== 'string' || !path) return;
  var o = scrapPrefs.open;
  delete o[path];
  o[path] = !!open;
  var keys = Object.keys(o);
  if (keys.length > 300) {
    for (var i = 0; i < keys.length - 300; i++) delete o[keys[i]];
  }
  saveScrapPrefs();
}
function recordScrapChoice(host, open) {
  scrapSessionAsk = !!open;
  if (!host) return;
  var path = hostDocs[host];
  if (typeof path === 'string' && path) { delete hostScrapOverride[host]; setScrapPref(path, !!open); }
  else if (Object.prototype.hasOwnProperty.call(hostDocs, host)) hostScrapOverride[host] = !!open;
}
function fileHasClips(store, path) {
  if (!store || typeof store !== 'object' || !store.files || typeof store.files !== 'object') return false;
  var f = store.files[path];
  return !!(f && Array.isArray(f.scrapbook) && f.scrapbook.length > 0);
}
function readHostHasClips(path) {
  if (typeof path !== 'string' || !path) return false;
  try {
    var raw = localStorage.getItem('airis.files.v1');
    if (!raw) return false;
    return fileHasClips(JSON.parse(raw), path);
  } catch (e) { return false; }
}
function refreshHostClips(host, path, store) {
  if (!host) return;
  if (path === undefined) path = hostDocs[host];
  var has = false;
  if (path == null) {
    has = draftHasClips(host);
  } else if (typeof path === 'string' && path) {
    has = store ? fileHasClips(store, path) : readHostHasClips(path);
  }
  hostClipInfo[host] = { path: path == null ? null : path, hasClips: !!has };
}
function refreshAllHostClips(store) {
  Object.keys(hostDocs).forEach(function (host) {
    refreshHostClips(host, hostDocs[host], store);
  });
}
function cloneDraftValue(v) {
  return v === undefined ? undefined : JSON.parse(JSON.stringify(v));
}
function hostDraftOf(host) {
  var d = hostDrafts[host];
  return {
    scrapbook: d && Array.isArray(d.scrapbook) ? cloneDraftValue(d.scrapbook) : [],
    smartFolders: d && Array.isArray(d.smartFolders) ? cloneDraftValue(d.smartFolders) : [],
    kept: !!(hostDraftKept[host] && draftHasClips(host))
  };
}
function setHostDraft(host, scrapbook, smartFolders) {
  var sb = cloneDraftValue(scrapbook);
  var sf = cloneDraftValue(smartFolders);
  if (!Array.isArray(sb)) sb = [];
  if (!Array.isArray(sf)) sf = [];
  if (!sb.length && !sf.length) {
    delete hostDrafts[host];
    delete hostDraftKept[host];
  } else {
    var kept = !!hostDraftKept[host];
    hostDrafts[host] = { scrapbook: sb, smartFolders: sf };
    hostDraftKept[host] = kept;
  }
  var ok = saveScrapPrefs();
  refreshHostClips(host);
  return ok;
}
/* Append the saved new document's in-memory draft to its file record. Runs
   before the dock event with the new path is sent. On failure the draft is
   kept for the window and the human is told. */
function flushDraftToFile(host, path) {
  var d = hostDrafts[host];
  if (!d) return true;
  var sbAdd = Array.isArray(d.scrapbook) ? d.scrapbook : [];
  var sfAdd = Array.isArray(d.smartFolders) ? d.smartFolders : [];
  if (!sbAdd.length && !sfAdd.length) { delete hostDrafts[host]; delete hostDraftKept[host]; saveScrapPrefs(); return true; }
  var cur = null;
  try {
    var raw = localStorage.getItem('airis.files.v1');
    if (raw != null) cur = JSON.parse(raw);
  } catch (e) { cur = null; }
  if (!cur || typeof cur !== 'object' || !cur.files || typeof cur.files !== 'object' ||
      !Object.prototype.hasOwnProperty.call(cur.files, path) || !cur.files[path] || typeof cur.files[path] !== 'object') {
    whisperSay('The Scrapbook draft could not be added to ' + dockPathName(path) + '; it is kept for this window.', 'Scrapbook');
    return false;
  }
  var next = cloneDraftValue(cur);
  var f = next.files[path];
  f.scrapbook = (Array.isArray(f.scrapbook) ? f.scrapbook : []).concat(cloneDraftValue(sbAdd));
  if (sfAdd.length || !Array.isArray(f.smartFolders)) {
    f.smartFolders = (Array.isArray(f.smartFolders) ? f.smartFolders : []).concat(cloneDraftValue(sfAdd));
  }
  next.rev = (typeof cur.rev === 'number' && isFinite(cur.rev) ? cur.rev : 0) + 1;
  try { localStorage.setItem('airis.files.v1', JSON.stringify(next)); }
  catch (e2) {
    whisperSay('The Scrapbook draft could not be saved with ' + dockPathName(path) + ' (storage full or blocked); it is kept for this window.', 'Scrapbook');
    return false;
  }
  refreshAllHostClips(next);
  delete hostDrafts[host];
  delete hostDraftKept[host];
  saveScrapPrefs();
  broadcast({ event: 'files', rev: next.rev }, 'files');
  return true;
}
function hostWanted(host) {
  if (!host || host === DOCK_APP || !openWins[host] ||
      !Object.prototype.hasOwnProperty.call(hostDocs, host)) return false;
  if (Object.prototype.hasOwnProperty.call(hostScrapOverride, host)) return !!hostScrapOverride[host];
  var path = hostDocs[host];
  if (typeof path === 'string' && path) {
    var pref = scrapPref(path);
    if (pref === true) return true;
    if (pref === false) return false;
  }
  var info = hostClipInfo[host];
  if (info && info.path === path && info.hasClips) return true;
  return !!scrapSessionAsk;
}
function flatDockHosts() {
  var out = [];
  function add(id) {
    if (!id || id === DOCK_APP || out.indexOf(id) !== -1) return;
    if (!Object.prototype.hasOwnProperty.call(hostDocs, id) || !openWins[id]) return;
    var w = slope.wins[id];
    if (!w || w.where !== 'flat' || slope.full === id) return;
    out.push(id);
  }
  for (var i = focusOrder.length - 1; i >= 0; i--) add(focusOrder[i]);
  Object.keys(hostDocs).forEach(add);
  return out;
}
function computeDockTarget(focused) {
  return D.targetHost({
    wanted: function (id) { return hostWanted(id); },
    currentHost: scrapHost,
    focusedId: focused,
    hostDocs: hostDocs,
    scrapId: DOCK_APP,
    flatHosts: flatDockHosts()
  });
}
function focusInDock() {
  var el = openWins[DOCK_APP];
  if (!el) return false;
  var a = document.activeElement;
  if (!a) return false;
  return a === el || el.contains(a);
}
function splitActivePlan(state, dims, held, target) {
  if (scrapView !== 'split' || isPhone() || held || !dims) return null;
  if (!openWins[DOCK_APP]) return null;
  var host = target === undefined ? computeDockTarget(focusedWinId()) : target;
  if (!host || !hostWanted(host)) return null;
  if (!Object.prototype.hasOwnProperty.call(hostDocs, host) || !openWins[host]) return null;
  var win = state && state.wins ? state.wins[host] : null;
  if (!win || win.where !== 'flat') return null;
  if (state && state.full === host) return null;
  // The split plan stays while its host is flat, open and wants the
  // Scrapbook, whatever has focus; layoutFor decides the host's z by focus.
  var layout = D.splitLayout({ width: dims.width, height: dims.height });
  if (!layout) return null;
  return { host: host, layout: layout };
}
function flatRectFromPlace(p) {
  return {
    x: p.x - (p.width * p.scale) / 2,
    y: p.y - (p.height * p.scale) / 2,
    w: p.width * p.scale,
    h: p.height * p.scale
  };
}
function flatRFromRect(rect, dims) {
  var q = S.quarter(dims);
  var fw = S.flatWidth(dims);
  var fh = dims.height - S.GAP;
  function cl(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }
  return {
    x: cl((rect.x - q - S.GAP) / fw, 0, 1),
    y: cl((rect.y - S.GAP) / fh, 0, 1),
    w: cl((rect.w + S.GAP) / fw, 0.001, 1),
    h: cl((rect.h + S.GAP) / fh, 0.001, 1)
  };
}
function placeFromFlatRect(rect, z, dims) {
  return {
    mode: 'flat', scale: 1, width: rect.w, height: rect.h,
    x: rect.x + rect.w / 2, y: rect.y + rect.h / 2, z: z
  };
}
function adoptPaintedPlace(id, at, dims) {
  if (!at || at.mode !== 'flat' || at.scale !== 1 || !dims || !(dims.width > 0) || !(dims.height > 0)) return false;
  var sw = slope.wins[id];
  if (!sw || sw.where !== 'flat') return false;
  if (!(at.width > 0) || !(at.height > 0)) return false;
  var r = flatRFromRect({ x: at.x - at.width / 2, y: at.y - at.height / 2, w: at.width, h: at.height }, dims);
  if (Math.abs(sw.r.x - r.x) < 1e-9 && Math.abs(sw.r.y - r.y) < 1e-9 &&
      Math.abs(sw.r.w - r.w) < 1e-9 && Math.abs(sw.r.h - r.h) < 1e-9) return false;
  sw.r = r;
  return true;
}
function resizeSlopeWindow(base, id, edge, dx, dy, dims) {
  var res = S.resizeWindow(base, id, edge, dx, dy, dims);
  if (!res || !base || !base.wins || !base.wins[id] || !res.wins || !res.wins[id]) return res;
  if (typeof edge !== 'string' || edge.indexOf('e') === -1 || typeof dx !== 'number' || !isFinite(dx)) return res;
  var a = base.wins[id].r, rw = res.wins[id].r;
  var fw = S.flatWidth(dims);
  if (!(fw > 0)) return res;
  var raw = a.x + a.w + dx / fw;
  // A window shifted right by makeRoom can sit past the flat's right edge;
  // S.resizeWindow clamps at 1, so put the east edge back under the pointer.
  if (raw > 1 + 1e-9 && rw.x + rw.w <= 1 + 1e-6) {
    var q = S.quarter(dims);
    var maxRight = (dims.width - 12 - q) / fw;
    rw.w = Math.max(rw.w, Math.min(raw, maxRight) - rw.x);
  }
  return res;
}
function dockRoomHost(state, dims, held, target, places) {
  if (!target || isPhone() || !dims || !places) return null;
  if (!openWins[target] || !hostWanted(target)) return null;
  if (!Object.prototype.hasOwnProperty.call(hostDocs, target)) return null;
  if (held && held.id === target) return null;
  if (slopeResizeId === target) return null;
  var win = state && state.wins ? state.wins[target] : null;
  if (!win || win.where !== 'flat') return null;
  if (state && state.full === target) return null;
  var p = places[target];
  if (!p || p.mode !== 'flat' || p.scale !== 1) return null;
  return target;
}
function slopeRoomHost(state, dims, held, target, places) {
  if (!target || isPhone() || !dims || !places) return null;
  if (!openWins[target] || !hostWanted(target)) return null;
  if (!Object.prototype.hasOwnProperty.call(hostDocs, target)) return null;
  if (held && held.id === target) return null;
  if (slopeResizeId === target) return null;
  var win = state && state.wins ? state.wins[target] : null;
  if (!win || win.where === 'flat') return null;
  if (state && state.full === target) return null;
  var p = places[target];
  if (!p || p.mode !== 'slope') return null;
  return target;
}
function layoutFor(state, dims, held) {
  state = state || slope;
  var places = S.layoutSlope(state, dims, held ? held.id : null);
  var focused = focusedWinId();
  var target = computeDockTarget(focused);
  if (scrapView === 'split' && !isPhone() && !held && target && openWins[DOCK_APP] && openWins[target] && hostWanted(target) && dims) {
    var tw = state && state.wins ? state.wins[target] : null;
    if (tw && tw.where === 'flat' && state.full !== target && !D.splitLayout({ width: dims.width, height: dims.height })) {
      scrapView = 'item';
      dockScrapSent = '';
    }
  }
  var split = splitActivePlan(state, dims, held, target);
  var hostSlopeNow = false;
  if (target && !isPhone()) {
    if (held && held.id === target && held.at) hostSlopeNow = held.at.mode === 'slope';
    else hostSlopeNow = !!(places[target] && places[target].mode === 'slope');
  }
  if (scrapView && hostSlopeNow) {
    scrapView = null;
    dockScrapSent = '';
  }
  if (split) {
    var h = split.layout.host;
    var own = places[split.host];
    var z = own && typeof own.z === 'number' ? own.z : 16;
    if (focused === split.host || focusInDock()) {
      var maxZ = 0;
      Object.keys(places).forEach(function (id) {
        if (id === split.host) return;
        var p = places[id];
        if (p && p.mode === 'flat' && p.z > maxZ) maxZ = p.z;
      });
      z = Math.max(17, maxZ + 1);
    }
    places[split.host] = {
      mode: 'flat', scale: 1, width: h.w, height: h.h,
      x: h.x + h.w / 2, y: h.y + h.h / 2,
      z: z
    };
  } else {
    var roomHost = dockRoomHost(state, dims, held, target, places);
    if (roomHost) {
      var rp = places[roomHost];
      var rect = flatRectFromPlace(rp);
      var moved = D.makeRoom(rect, { width: dims.width, height: dims.height });
      if (moved && (moved.x !== rect.x || moved.y !== rect.y || moved.w !== rect.w || moved.h !== rect.h)) {
        places[roomHost] = placeFromFlatRect(moved, rp.z, dims);
      }
    }
    var slopeHost = slopeRoomHost(state, dims, held, target, places);
    if (slopeHost) {
      var slopeMoved = D.slopeDock(places[slopeHost], { width: dims.width, height: dims.height });
      if (slopeMoved && slopeMoved.host) places[slopeHost] = slopeMoved.host;
    }
  }
  return { places: places, split: split };
}
function splitShape(plan) {
  return plan && plan.layout ? { list: plan.layout.list, editor: plan.layout.editor } : null;
}
function repaintDock() {
  if (slopeOn()) paintSlope(slope, null);
  else syncDock();
}
function endScrapSplit() {
  if (scrapView !== 'split') return;
  scrapView = null;
  dockScrapSent = '';
  repaintDock();
}
function endScrapWorkspaceForHost(id) {
  if (!scrapView) return;
  if (id && id !== scrapHost && id !== scrapDockedHost && id !== DOCK_APP) return;
  scrapView = null;
  dockScrapSent = '';
  repaintDock();
}
function endSplitForHost(id) {
  if (scrapView === 'split' && (id === scrapHost || id === scrapDockedHost)) endScrapSplit();
}
function dockPathName(path) {
  var s = String(path || '');
  var i = s.lastIndexOf('/');
  return i >= 0 ? s.slice(i + 1) : s;
}
function dockShown(host, g) {
  if (!host || host !== scrapHost || !hostWanted(host)) return false;
  var win = slope.wins[host];
  var mode = g && g.hostMode ? g.hostMode : (win && win.where === 'flat' ? 'flat' : 'dock');
  return !!(g && g.mode === 'dock' && D.visible({
    hostOpen: !!openWins[host],
    hostMode: mode,
    hostFlat: mode === 'flat',
    hostSlope: mode === 'slope',
    hostMinimised: !win || mode === 'dock',
    hostFull: slope.full === host,
    dockable: !!g.dockable
  }));
}
function dockWorkspaceName(open, view) {
  if (!open) return 'collapsed';
  return view === 'split' ? 'split_screen' : 'drawer_open';
}
function dockStatus(host) {
  host = host || scrapHost;
  var dims = slopeDims();
  var L = layoutFor(slope, dims);
  var g = host ? hostDockGeometry(host, L.places, dims, L.split) : { mode: 'inline', path: null, dockable: false };
  var open = !!(host && hostWanted(host) && scrapHost === host);
  var shown = !!(open && dockShown(host, g));
  var view = open && (scrapView === 'item' || scrapView === 'split') ? scrapView : null;
  return { host: host || null, path: hostDocs[host] || null, mode: g.mode === 'dock' ? 'dock' : 'inline', open: open, shown: shown,
    workspace: dockWorkspaceName(open, view), view: view };
}
function hostDockGeometry(host, places, dims, splitInfo) {
  var res = { host: host, path: hostDocs[host] || null, mode: 'inline', rect: null, hostRect: null, reason: '', dockable: false, view: null, list: 0, editor: 0 };
  if (!host || host === DOCK_APP || !openWins[host] || !Object.prototype.hasOwnProperty.call(hostDocs, host)) { res.reason = 'no-host'; return res; }
  if (isPhone()) { res.reason = 'phone'; return res; }
  res.mode = 'dock';
  res.hostMode = 'flat';
  var win = slope.wins[host];
  if (!win) { res.reason = 'no-win'; res.hostMode = 'dock'; return res; }
  if (slope.full === host) { res.reason = 'full'; return res; }
  if (splitInfo && splitInfo.host === host) {
    var lay = splitInfo.layout;
    res.hostRect = { x: lay.host.x, y: lay.host.y, w: lay.host.w, h: lay.host.h };
    res.dockable = true;
    res.rect = lay.dock;
    res.view = 'split';
    res.list = lay.list;
    res.editor = lay.editor;
    res.split = { list: lay.list, editor: lay.editor };
    return res;
  }
  var p = places && places[host];
  if (p && p.mode === 'slope') {
    var sd = D.slopeDock(p, { width: dims.width, height: dims.height });
    if (!sd || !sd.rect) { res.reason = 'room'; return res; }
    res.hostMode = 'slope';
    res.hostRect = sd.hostRect;
    res.dockable = true;
    res.rect = sd.rect;
    res.room = sd.room;
    return res;
  }
  if (p && p.mode === 'dock') { res.reason = 'minimised'; res.hostMode = 'dock'; return res; }
  if (!p || p.mode !== 'flat') {
    res.reason = win && win.where !== 'flat' ? 'not-flat' : 'no-place';
    if (win && win.where !== 'flat') res.hostMode = 'dock';
    return res;
  }
  if (win && win.where !== 'flat' && !(places && places[host])) { res.reason = 'not-flat'; return res; }
  var hostRect = {
    x: p.x - (p.width * p.scale) / 2,
    y: p.y - (p.height * p.scale) / 2,
    w: p.width * p.scale,
    h: p.height * p.scale
  };
  res.hostRect = hostRect;
  var tiles = [];
  Object.keys(places).forEach(function (id) {
    if (id === host || id === DOCK_APP) return;
    var q = places[id];
    if (!q || q.mode !== 'dock' || !(q.x < p.x)) return;
    tiles.push({ x: q.x - S.DOCK_WIDTH / 2, y: q.y - S.DOCK_HEIGHT / 2, w: S.DOCK_WIDTH, h: S.DOCK_HEIGHT });
  });
  var room = D.roomLeft(hostRect, tiles, S.GAP);
  var rect = D.dockRect(hostRect, room, { edge: hostRect.x });
  if (!rect) { res.reason = 'room'; return res; }
  var itemView = scrapView === 'item' && (host === scrapHost || host === scrapDockedHost);
  if (itemView) {
    if (!(rect.width > 0) || !(hostRect.h > D.HEAD)) { res.reason = 'room'; return res; }
    res.dockable = true;
    res.view = 'item';
    res.list = rect.width;
    res.editor = hostRect.w;
    res.rect = {
      x: rect.x, y: hostRect.y + D.HEAD,
      w: rect.width + hostRect.w, h: hostRect.h - D.HEAD,
      width: rect.width, tuck: 0, item: true
    };
    res.split = { list: rect.width, editor: hostRect.w };
    res.room = room;
    return res;
  }
  res.dockable = true;
  res.rect = rect;
  res.room = room;
  return res;
}
function sendDockToScrap(host, path, shown, split, view) {
  if (!openWins[DOCK_APP]) return;
  var sp = split ? split.list + ',' + split.editor : '0';
  var vw = shown && view ? view : '';
  var key = (host || '') + '|' + (path || '') + '|' + (shown ? '1' : '0') + '|' + sp + '|' + vw;
  if (dockScrapSent === key) return;
  dockScrapSent = key;
  var fr = openWins[DOCK_APP].querySelector('iframe');
  if (fr && fr.contentWindow) postToWindow(fr.contentWindow, {
    airis: 1, event: 'dock', host: host || null, path: path || null, shown: !!shown,
    split: shown && split ? { list: split.list, editor: split.editor } : null,
    view: shown && (view === 'item' || view === 'split') ? view : null
  });
}
function scrapDockPayload() {
  var host = scrapDockedHost || scrapHost;
  var dims = slopeDims();
  var L = layoutFor(slope, dims);
  var g = host ? hostDockGeometry(host, L.places, dims, L.split) : { mode: 'inline', path: null, dockable: false };
  var shown = !!(host && dockShown(host, g));
  var split = shown && g.split ? { list: g.split.list, editor: g.split.editor } : null;
  var view = shown && g.view ? g.view : null;
  return { host: host || null, path: hostDocs[host] || null, shown: shown, split: split, view: view };
}
var DOCK_FOLDER_SVG = '<svg viewBox="0 0 20 20" aria-hidden="true" focusable="false"><path d="M2 5.5A1.5 1.5 0 0 1 3.5 4h4l1.6 1.8h7.4A1.5 1.5 0 0 1 18 7.3v7.2A1.5 1.5 0 0 1 16.5 16h-13A1.5 1.5 0 0 1 2 14.5v-9z"></path></svg>';
function paintDockHead(el, host, path) {
  var head = el.querySelector(':scope > .slope-head[data-dock-head]');
  if (!head) {
    clearSlopeChrome(el);
    head = chromeNode('<div class="slope-head" data-dock-head>' +
      '<span class="slope-mark dock-folder" aria-hidden="true">' + DOCK_FOLDER_SVG + '</span>' +
      '<b class="dock-title">SCRAPBOOK</b>' +
      '<span class="slope-place" data-dock-place></span>' +
      '<button type="button" class="slope-btn slope-close slope-dock-close" data-act="dock-close" aria-label="Close Scrapbook" title="Close Scrapbook">' + HUD_CLOSE + '</button>' +
      '</div>');
    head.querySelector('[data-act="dock-close"]').addEventListener('click', function () {
      act('scrapbook', { id: scrapHost || scrapDockedHost, open: false }, 'human');
    });
    el.insertBefore(head, el.firstChild);
  }
  var place = head.querySelector('[data-dock-place]');
  if (place) {
    var label = dockPathName(path);
    place.textContent = label;
    place.title = path || '';
  }
  head.classList.remove('active');
}
function paintDockWindow(host, g, shown, places) {
  var el = openWins[DOCK_APP];
  if (!el) return;
  var rect = g && g.rect ? g.rect : g;
  if (!rect) return;
  var view = g && (g.view === 'item' || g.view === 'split') ? g.view : null;
  el.style.visibility = '';
  el.classList.remove('dock-hidden');
  el.setAttribute('data-dock', '');
  if (view) el.setAttribute('data-dock-view', view);
  else el.removeAttribute('data-dock-view');
  el.dataset.dockHost = host;
  Object.keys(openWins).forEach(function (id) {
    if (id !== DOCK_APP) openWins[id].removeAttribute('data-dock-host');
  });
  if (openWins[host]) openWins[host].setAttribute('data-dock-host', '');
  paintDockHead(el, host, hostDocs[host]);
  var zById = {};
  Object.keys(openWins).forEach(function (id) {
    if (id === DOCK_APP) return;
    var z = parseFloat(openWins[id].style.zIndex);
    if (isFinite(z)) zById[id] = z;
  });
  var order = Object.keys(zById).sort(function (a, b) { return zById[a] - zById[b]; });
  var reveal = view === 'item' && dragRevealDock;
  var hostZ = zById[host] != null ? zById[host] : 10;
  var z = hostZ - 1;
  if (view === 'item' && !reveal) {
    var dza = D.dockZAbove(order, host, DOCK_APP, zById);
    z = dza ? dza.z : hostZ + 1;
  } else {
    var dz = D.dockZ(order, host, DOCK_APP, zById);
    if (dz) z = dz.z;
  }
  var sc = rect.scale && rect.scale > 0 ? rect.scale : 1;
  var tuck = shown ? 0 : (view === 'item' ? rect.w : Math.max(0, rect.w - D.TUCK));
  var x = rect.x + tuck * sc;
  var listW = g && g.list > 0 ? g.list : rect.width || rect.w;
  var fr = el.querySelector('iframe');
  if (fr) {
    if (g && g.hostMode === 'slope') { fr.style.pointerEvents = 'none'; fr.setAttribute('data-dock-slope', ''); }
    else if (fr.hasAttribute('data-dock-slope')) { fr.removeAttribute('data-dock-slope'); fr.style.pointerEvents = ''; }
  }
  el.style.width = rect.w + 'px';
  el.style.height = rect.h + 'px';
  el.style.setProperty('--room-w', rect.w + 'px');
  el.style.setProperty('--room-h', rect.h + 'px');
  el.style.setProperty('--dock-list-w', listW + 'px');
  el.style.setProperty('--dock-tuck', D.TUCK + 'px');
  el.style.left = '0px';
  el.style.top = '0px';
  el.style.transform = 'translate(' + x + 'px, ' + rect.y + 'px) scale(' + sc + ')';
  el.style.zIndex = String(z);
  el.dataset.slope = 'flat';
  el.classList.toggle('dock-tucked', !shown);
  el.removeAttribute('data-lifted');
  el.removeAttribute('data-side');
  el.removeAttribute('data-full');
}
function removeDockedScrapWindow(keepScrap) {
  var el = openWins[DOCK_APP];
  var wasSyncing = dockSyncing;
  dockSyncing = true;
  scrapDockedHost = null;
  scrapView = null;
  dragRevealDock = false;
  dockScrapSent = '';
  try {
    if (!el) return;
    harnessClose(DOCK_APP);
    abortStreamsFor(DOCK_APP);
    frameGen[DOCK_APP] = (frameGen[DOCK_APP] || 0) + 1;
    clearPublished(DOCK_APP);
    delete watches[DOCK_APP];
    clearRunFrame(el.querySelector('iframe'));
    Object.keys(openWins).forEach(function (id) { if (id !== DOCK_APP) openWins[id].removeAttribute('data-dock-host'); });
    el.remove();
    delete openWins[DOCK_APP];
    focusOrder = focusOrder.filter(function (k) { return k !== DOCK_APP; });
    renderPrograms();
  } finally {
    scrapDockedHost = null;
    dockScrapSent = '';
    dockSyncing = wasSyncing;
  }
}
function closeDockWindowInternal(keepScrap) {
  if (scrapDockedHost && openWins[DOCK_APP]) {
    removeDockedScrapWindow(keepScrap);
    Object.keys(dockHostSent).forEach(function (id) { delete dockHostSent[id]; });
  } else {
    scrapDockedHost = null;
    scrapView = null;
    dragRevealDock = false;
    dockScrapSent = '';
  }
}
function openDockWindow(host) {
  if (!byId[DOCK_APP] || !openWins[host]) return false;
  if (openWins[DOCK_APP]) return true;
  scrapDockedHost = host;
  openApp(DOCK_APP, { dockHost: host });
  return !!openWins[DOCK_APP];
}
function convertScrapbookToDock(host) {
  if (!openWins[DOCK_APP] || !slope.wins[DOCK_APP]) return;
  slope = S.closeWindow(slope, DOCK_APP);
  focusOrder = focusOrder.filter(function (k) { return k !== DOCK_APP && !!openWins[k]; });
  var at = focusOrder.indexOf(host);
  if (at >= 0) focusOrder.splice(at, 0, DOCK_APP);
  else focusOrder.push(DOCK_APP);
  scrapDockedHost = host;
  dockScrapSent = '';
}
function syncDock(places, dims, splitInfo) {
  if (!D || dockSyncing) return;
  dockSyncing = true;
  try {
    var pDims = dims || slopeDims();
    var focused = focusedWinId();
    Object.keys(hostDocs).forEach(function (id) {
      if (!openWins[id]) { delete hostDocs[id]; delete dockHostSent[id]; delete hostClipInfo[id]; }
    });
    var target = computeDockTarget(focused);
    if (target !== scrapHost) { scrapHost = target; dockScrapSent = ''; }
    var pPlaces, splitPlan;
    if (places) {
      pPlaces = places;
      splitPlan = splitInfo !== undefined ? splitInfo : null;
    } else {
      var L = layoutFor(slope, pDims);
      pPlaces = L.places;
      splitPlan = L.split;
    }
    var desired = scrapHost && hostWanted(scrapHost) ? scrapHost : null;
    if (!desired) {
      if (openWins[DOCK_APP] && scrapDockedHost) closeDockWindowInternal(false);
      dockScrapSent = '';
    } else {
      var host = desired;
      var g = hostDockGeometry(host, pPlaces, pDims, splitPlan);
      if (g.mode === 'dock' && g.rect) {
        if (!openWins[DOCK_APP]) openDockWindow(host);
        else if (slope.wins[DOCK_APP]) convertScrapbookToDock(host);
        scrapDockedHost = host;
        var shown = dockShown(host, g);
        paintDockWindow(host, g, shown, pPlaces);
        sendDockToScrap(host, g.path, shown, shown && g.split ? g.split : null, g.view);
      } else if (g.mode === 'dock') {
        if (openWins[DOCK_APP] && scrapDockedHost) {
          var del = openWins[DOCK_APP];
          del.style.visibility = 'hidden';
          del.classList.add('dock-hidden');
          sendDockToScrap(host, g.path, false, null, null);
        } else {
          dockScrapSent = '';
        }
      } else {
        if (openWins[DOCK_APP] && scrapDockedHost) closeDockWindowInternal(true);
        dockScrapSent = '';
      }
    }

    // Tell every open document host where its Scrapbook stands (mode, open, shown).
    Object.keys(hostDocs).forEach(function (host) {
      if (!openWins[host]) return;
      var g = hostDockGeometry(host, pPlaces, pDims, splitPlan);
      var open = !!(scrapHost === host && hostWanted(host));
      var mode = g.mode;
      var shown = !!(open && dockShown(host, g));
      var ev = { event: 'dock', host: host, path: hostDocs[host] || null, mode: mode, open: open, shown: shown };
      var key = [ev.host, ev.path, ev.mode, ev.open ? 1 : 0, ev.shown ? 1 : 0].join('|');
      if (dockHostSent[host] === key) return;
      dockHostSent[host] = key;
      var fr = openWins[host].querySelector('iframe');
      if (fr && fr.contentWindow) postToWindow(fr.contentWindow, { airis: 1, event: ev.event, host: ev.host, path: ev.path, mode: ev.mode, open: ev.open, shown: ev.shown });
    });
    Object.keys(dockHostSent).forEach(function (id) { if (!openWins[id]) delete dockHostSent[id]; });
    paintScrapToggles();
    paintImportUpdates();
    updateDragZone();
  } finally {
    dockSyncing = false;
  }
}
function paintScrapToggles() {
  var ids = Object.keys(openWins);
  if (!byId[DOCK_APP]) {
    ids.forEach(function (id) {
      var el = openWins[id];
      if (!el) return;
      var olds = el.querySelectorAll('[data-act="scrapbook"]');
      for (var i = 0; i < olds.length; i++) olds[i].parentNode.removeChild(olds[i]);
    });
    return;
  }
  var app = byId[DOCK_APP];
  var icon = app.icon || '';
  ids.forEach(function (id) {
    if (id === DOCK_APP) return;
    var el = openWins[id];
    if (!el) return;
    var head = el.querySelector(':scope > .slope-head');
    var want = !isPhone() && Object.prototype.hasOwnProperty.call(hostDocs, id) && !!head;
    if (!want) {
      var olds = el.querySelectorAll('[data-act="scrapbook"]');
      for (var j = 0; j < olds.length; j++) olds[j].parentNode.removeChild(olds[j]);
      return;
    }
    var btn = head.querySelector('[data-act="scrapbook"]');
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'slope-scrap';
      btn.setAttribute('data-act', 'scrapbook');
      btn.innerHTML = '<span class="slope-scrap-mark" aria-hidden="true"></span><span class="slope-scrap-verb">Show</span> <span>Scrapbook</span>';
      var mark = btn.querySelector('.slope-scrap-mark');
      if (mark) mark.textContent = icon;
      var btns = head.querySelector(':scope > .slope-btns');
      if (btns) head.insertBefore(btn, btns); else head.appendChild(btn);
      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var wantOpen = typeof btn._want === 'boolean' ? btn._want : btn.dataset.shown !== '1';
        btn._want = null;
        var chain = Promise.resolve();
        if (wantOpen) {
          if (slope.full === id) {
            chain = chain.then(function () { return act('full', { id: id }, 'human'); });
          } else {
            var w = slope.wins[id];
            if (!w || w.where !== 'flat' || focusedWinId() !== id) {
              chain = chain.then(function () { return act('focus', { id: id }, 'human'); });
            }
          }
        }
        chain.then(function () {
          return act('scrapbook', { id: id, open: wantOpen }, 'human');
        }).catch(function (err) {
          whisperSay((err && err.message) || String(err), 'Scrapbook');
        });
      });
    } else {
      var btns2 = head.querySelector(':scope > .slope-btns');
      if (btns2 && btn.nextSibling !== btns2) head.insertBefore(btn, btns2);
    }
    var mark2 = btn.querySelector('.slope-scrap-mark');
    if (mark2 && mark2.textContent !== icon) mark2.textContent = icon;
    var st = dockStatus(id);
    var shown = !!st.shown;
    var verb = shown ? 'Hide' : 'Show';
    var verbEl = btn.querySelector('.slope-scrap-verb');
    if (verbEl && verbEl.textContent !== verb) verbEl.textContent = verb;
    var shownAttr = shown ? '1' : '0';
    if (btn.getAttribute('data-shown') !== shownAttr) btn.setAttribute('data-shown', shownAttr);
    var path = hostDocs[id];
    var name = dockPathName(path) || 'this new document';
    var label = verb + ' Scrapbook for ' + name;
    if (btn.getAttribute('title') !== label) btn.setAttribute('title', label);
    if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
  });
}
function paintImportUpdates() {
  Object.keys(openWins).forEach(function (id) {
    if (id === DOCK_APP) return;
    var el = openWins[id];
    if (!el) return;
    var head = el.querySelector(':scope > .slope-head');
    if (!head) return;
    var outdated = isOldImport(id);
    var btn = head.querySelector(':scope > .slope-update');
    if (!outdated || isPhone()) {
      if (btn && btn.parentNode) btn.parentNode.removeChild(btn);
      return;
    }
    var rec = installs.records[id], cat = catById[id];
    if (!rec || !cat) return;
    var name = (byId[id] && byId[id].name) || (rec.entry && rec.entry.name) || id;
    var x = recVersion(rec), y = cat.version;
    var title = name + ' is an imported copy, version ' + x + '. Replace it with version ' + y + ' from this site. Your files are kept.';
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'slope-update';
      btn.textContent = 'Update';
      btn.addEventListener('click', function (ev) {
        ev.stopPropagation();
        var r = installs.records[id], c = catById[id];
        if (!r || !c) return;
        var nm = (byId[id] && byId[id].name) || (r.entry && r.entry.name) || c.name || id;
        var pub = published[id];
        if (pub && pub.state && pub.state.dirty === true) {
          if (!window.confirm(nm + ' has unsaved changes. Replace it with version ' + c.version +
              ' from this site? Unsaved changes will be lost.')) return;
        }
        act('install', { id: id }, 'human').then(function () {
          if (openWins[id]) closeApp(id);
          return openApp(id);
        }).catch(function (err) {
          whisperSay((err && err.message) || String(err), 'Update');
        });
      });
    }
    if (btn.getAttribute('title') !== title) {
      btn.setAttribute('title', title);
      btn.setAttribute('aria-label', title);
    }
    var btns = head.querySelector(':scope > .slope-btns');
    if (btns) {
      if (btn.nextSibling !== btns) head.insertBefore(btn, btns);
    } else if (btn.parentNode !== head) {
      head.appendChild(btn);
    }
  });
}
function paintSlope(state, held) {
  if (!slopeOn()) return;
  held = held || null;
  if (isPhone()) {
    syncSlopeAttrs();
    var plane = slopeDims();
    var key = planeKey(plane);
    if (phoneCentre !== key) {
      phoneCentre = key;
      applyViewT(rkView.t, plane);
    }
  }
  drawSlopeGround();
  var dims = slopeDims();
  var layout = layoutFor(state, dims, held);
  var places = layout.places;
  var heldAt = held && held.id && held.at ? held.at : null;
  if (heldAt && !isPhone() && heldAt.mode === 'slope' && openWins[held.id] &&
      hostWanted(held.id) && Object.prototype.hasOwnProperty.call(hostDocs, held.id) &&
      held.id === computeDockTarget(focusedWinId())) {
    var heldDock = D.slopeDock(heldAt, { width: dims.width, height: dims.height });
    if (heldDock && heldDock.host) heldAt = heldDock.host;
  }
  var seen = {};
  Object.keys(state.wins).forEach(function (id) { seen[id] = true; });
  Object.keys(openWins).forEach(function (id) { seen[id] = true; });
  if (programsWin) seen.programs = true;
  Object.keys(seen).forEach(function (id) {
    var el = winEl(id);
    if (!el) return;
    if (id === DOCK_APP && !state.wins[DOCK_APP] && openWins[DOCK_APP]) return;
    var p = held && id === held.id && heldAt ? heldAt : places[id];
    if (!p) { el.style.visibility = ''; el.removeAttribute('data-side'); return; }
    putSlope(el, p, !!(held && id === held.id));
    if (isPhone() && p.mode === 'slope') el.setAttribute('data-side', p.x < dims.width / 2 ? 'L' : 'R');
    else el.removeAttribute('data-side');
    el.style.visibility = state.full && state.full !== id ? 'hidden' : '';
    if (state.full === id) el.setAttribute('data-full', '');
    else el.removeAttribute('data-full');
    renderSlopeChrome(id, el, p.mode);
  });
  renderStripRails(state, dims, held);
  renderRocker();
  var dockPlaces = places;
  if (held && held.id && heldAt) {
    dockPlaces = Object.assign({}, places);
    dockPlaces[held.id] = heldAt;
  }
  syncDock(dockPlaces, dims, layout.split);
}
/* ── Edge strips (phone): one slice per parked window ─────────────────────
   At rest the 20px strip shows only the edge of the window nearest the flat,
   so every other window parked on that side was out of sight. Each side's
   rail lists all of them instead, most recently attended at the top, one
   icon slice each down the strip's height. A slice presses the same 'focus'
   action Airis can call. */
var stripRails = { L: null, R: null };
function stripRail(side) {
  var rail = stripRails[side];
  if (rail && rail.parentNode) return rail;
  var stage = $('stage');
  if (!stage) return null;
  rail = document.createElement('nav');
  rail.className = 'strip-rail';
  rail.setAttribute('data-side', side);
  rail.setAttribute('aria-label', (side === 'L' ? 'Left' : 'Right') + ' slope windows');
  rail.addEventListener('click', function (ev) {
    var b = ev.target.closest && ev.target.closest('.strip-slice');
    if (!b || !rail.contains(b)) return;
    var id = b.getAttribute('data-id');
    act('focus', { id: id }, 'human').catch(function () {});
  });
  stage.appendChild(rail);
  stripRails[side] = rail;
  return rail;
}
function renderStripRails(state, dims, held) {
  ['L', 'R'].forEach(function (side) {
    var on = isPhone() && dims && (side === 'L' ? dims.peekL : dims.peekR) > S.GAP;
    var rail = on ? stripRail(side) : stripRails[side];
    if (!rail) return;
    var ids = on ? S.stripOrder(state, side).filter(function (id) {
      return id !== (held && held.id) && !!winEl(id);
    }) : [];
    rail.hidden = !ids.length;
    rail.style.setProperty('--strip', S.STRIP + 'px');
    var sig = ids.map(function (id) { var m = chromeMeta(id); return id + '\u0002' + m.text + '\u0002' + m.mark; }).join('\u0001');
    if (rail._sig === sig) return;
    rail._sig = sig;
    rail.innerHTML = ids.map(function (id) {
      var m = chromeMeta(id);
      return '<button type="button" class="strip-slice" data-id="' + esc(id) + '" aria-label="' + esc('Bring ' + m.text + ' to the centre') + '" title="' + esc(m.text) + '">' +
        '<span class="slope-mark" aria-hidden="true">' + m.mark + '</span></button>';
    }).join('');
  });
}
function commitSlope(next, activeId) {
  slope = next;
  syncSlopeAttrs();
  var dims = slopeDims();
  var active = activeId && slope.wins[activeId] && winEl(activeId) ? activeId : null;
  if (active && slopeOn()) {
    var placed = layoutFor(slope, dims).places[active];
    if (!placed || placed.mode === 'dock') active = null;
  }
  if (!active) active = S.nextActive(slope, dims);
  if (active && !winEl(active)) active = null;
  if (active && openWins[active]) {
    focusOrder = focusOrder.filter(function (k) { return k !== active && !!openWins[k]; });
    focusOrder.push(active);
  } else {
    focusOrder = focusOrder.filter(function (k) { return k !== active && !!openWins[k]; });
  }
  // A docked Scrapbook rides with its host as one unit in the focus order.
  if (openWins[DOCK_APP] && scrapDockedHost && openWins[scrapDockedHost]) {
    focusOrder = focusOrder.filter(function (k) { return k !== DOCK_APP; });
    var dat = focusOrder.indexOf(scrapDockedHost);
    if (dat >= 0) focusOrder.splice(dat, 0, DOCK_APP);
    else focusOrder.push(DOCK_APP);
  }
  Object.keys(openWins).forEach(function (k) {
    openWins[k].classList.toggle('focused', k === active);
  });
  if (programsWin) programsWin.classList.toggle('focused', active === 'programs');
  if (slopeOn()) paintSlope(slope, null);
  syncDock();
  saveWins();
  if (active && openWins[active] && location.hash !== '#app/' + active) history.replaceState(null, '', '#app/' + active);
  return active;
}
function resetSlopeWindowStyles(el) {
  el.removeAttribute('data-slope');
  el.removeAttribute('data-side');
  el.removeAttribute('data-lifted');
  el.removeAttribute('data-full');
  el.style.removeProperty('visibility');
  ['transform', '--room-w', '--room-h', 'left', 'top', 'width', 'height', 'z-index'].forEach(function (prop) {
    el.style.removeProperty(prop);
  });
  clearSlopeChrome(el);
}
function enterSlopeMode() {
  if (isPhone()) {
    phoneGeo = true;
  } else {
    phoneGeo = false;
  }
  if (programsWin) programsWin.hidden = false;
  Object.keys(openWins).forEach(function (id) {
    if (id === DOCK_APP && scrapDockedHost) return;
    var el = openWins[id];
    el.classList.remove('min', 'max');
    delete el.dataset.prel;
    if (!slope.wins[id]) addSlopeWin(id, byId[id], false);
  });
  if (isPhone()) {
    normalisePhone();
  } else if (!slope.wins.programs) {
    var dims = slopeDims();
    slope = S.addWindow(slope, 'programs', S.openingSize({ w: 0.46, h: 0.46 }, dims),
      Object.keys(openWins).length ? 'slope' : 'flat', true);
  }
  syncSlopeAttrs();
  paintSlope(slope, null);
  saveWins();
}
function leaveSlopeMode() {
  cancelSlopeGesture();
  viewStopHold();
  viewStopSpring();
  stopCarryRoll();
  rkView.holdPointers = {};
  Object.keys(openWins).forEach(function (id) {
    var el = openWins[id];
    var app = byId[id];
    resetSlopeWindowStyles(el);
    if (app && app.size === 'full') el.classList.add('max');
    else el.classList.remove('max');
    el.classList.remove('min');
  });
  if (programsWin) {
    resetSlopeWindowStyles(programsWin);
    programsWin.hidden = true;
    programsWin.classList.remove('focused');
  }
  if (slopeGround && slopeGround.parentNode) slopeGround.parentNode.removeChild(slopeGround);
  slopeGround = null;
  slopeGroundKey = '';
  saveWins();
}
function syncSlopeMode() {
  if (!wins.clientWidth || !wins.clientHeight) return;
  var on = slopeOn();
  if (on) {
    if (!slopeMode) {
      slopeMode = true;
      enterSlopeMode();
      return;
    }
    if (isPhone() && !phoneGeo) {
      phoneGeo = true;
      if (programsWin) programsWin.hidden = false;
      Object.keys(openWins).forEach(function (id) {
        if (id === DOCK_APP && scrapDockedHost) return;
        if (!slope.wins[id]) addSlopeWin(id, byId[id], false);
      });
      normalisePhone();
      var flat = S.flatIds(slope);
      var top = flat.length ? flat[flat.length - 1] : null;
      syncSlopeAttrs();
      commitSlope(slope, top || S.nextActive(slope, slopeDims()));
      return;
    }
    if (!isPhone() && phoneGeo) {
      phoneGeo = false;
      viewStopHold();
      viewStopSpring();
      stopCarryRoll();
      rkView.holdPointers = {};
      rkView.t = 0;
      rkView.vel = 0;
      pan = 0;
      phoneCentre = null;
      syncSlopeAttrs();
      if (programsWin) programsWin.hidden = false;
      if (!slope.wins.programs) {
        var dims = slopeDims();
        slope = S.addWindow(slope, 'programs', S.openingSize({ w: 0.46, h: 0.46 }, dims),
          Object.keys(openWins).length ? 'slope' : 'flat', true);
      }
      paintSlope(slope, null);
      saveWins();
      return;
    }
    paintSlope(slope, null);
  } else if (slopeMode) {
    slopeMode = false;
    leaveSlopeMode();
  }
}
if (window.matchMedia) {
  var slopeMq = window.matchMedia('(max-width: 767.98px)');
  var onSlopeMq = function () { syncSlopeMode(); };
  if (slopeMq.addEventListener) slopeMq.addEventListener('change', onSlopeMq);
  else if (slopeMq.addListener) slopeMq.addListener(onSlopeMq);
}

// Repaint after returning from the hidden terminal or resizing the stage.
new ResizeObserver(function () {
  if (!wins.clientWidth || !wins.clientHeight) return;
  syncSlopeMode();
}).observe(wins);
window.addEventListener('resize', function () {
  if (slopeMode) paintSlope(slope, null);
});

function syncSlopeAttrs() {
  var has = isPhone() && slopeOn();
  if (has) document.documentElement.setAttribute('data-rocker', '');
  else document.documentElement.removeAttribute('data-rocker');
}

function focusWin(id) {
  if (id === DOCK_APP && scrapDockedHost) id = scrapDockedHost;
  if (restoring && slopeOn()) return;
  if (slopeOn()) {
    if (id === 'programs') {
      if (!slope.wins.programs) return;
      if (isPhone()) {
        var pwin = slope.wins.programs;
        var pfrom = pwin.where === 'L' || pwin.where === 'R' ? pwin.where : undefined;
        commitSlope(S.phoneFocus(slope, 'programs', pfrom), 'programs');
        springToCentre();
        return;
      }
      commitSlope(S.bringWindow(slope, 'programs'), 'programs');
      return;
    }
    if (!openWins[id]) return;
    if (!slope.wins[id]) addSlopeWin(id, byId[id], false);
    if (!slope.wins[id]) return;
    if (isPhone()) {
      var win = slope.wins[id];
      var from = win.where === 'L' || win.where === 'R' ? win.where : undefined;
      commitSlope(S.phoneFocus(slope, id, from), id);
      springToCentre();
      return;
    }
    commitSlope(S.bringWindow(slope, id), id);
    return;
  }
  if (id === 'programs') return;
  focusOrder = focusOrder.filter(function (k) { return k !== id && !!openWins[k]; });
  if (openWins[id]) focusOrder.push(id);
  Object.keys(openWins).forEach(function (k) {
    openWins[k].classList.toggle('focused', k === id);
  });
  saveWins(); // focus order is the restore order
  if (openWins[id] && location.hash !== '#app/' + id) history.replaceState(null, '', '#app/' + id);
}

/* ── Focus slope pointer, resize and keyboard ─────────────────────────── */
var slopeGesture = null;
var slopeResizeId = null;
var slopeGhost = null;
var lastTap = { key: '', at: 0 };

function twice(key) {
  var t = performance.now();
  var second = lastTap.key === key && t - lastTap.at < 420;
  lastTap = { key: second ? '' : key, at: t };
  return second;
}
function slopePoint(ev) {
  var r = wins.getBoundingClientRect();
  return { x: ev.clientX - r.left + (isPhone() ? pan : 0), y: ev.clientY - r.top };
}
function ensureSlopeGhost() {
  if (!slopeGhost || !slopeGhost.parentNode) {
    slopeGhost = document.createElement('div');
    slopeGhost.className = 'slope-ghost';
    slopeGhost.hidden = true;
    wins.appendChild(slopeGhost);
  }
  return slopeGhost;
}
function hideSlopeGhost() {
  if (slopeGhost) slopeGhost.hidden = true;
}

/** Press or focus in a window on the slope: icons wait for the tap, slopes only focus, flats come forward. */
function slopePointerFocus(id) {
  if (id === DOCK_APP && scrapDockedHost) {
    if (focusedWinId() !== scrapDockedHost) focusWin(scrapDockedHost);
    return;
  }
  if (!slopeOn()) { focusWin(id); return; }
  if (!winEl(id)) return;
  var placed = layoutFor(slope, slopeDims()).places[id];
  var mode = placed ? placed.mode : 'dock';
  if (mode === 'dock') { attendSlope(id); return; }
  var win = slope.wins[id];
  if (!win) { focusWin(id); return; }
  if (focusedWinId() !== id) {
    if (win.where === 'flat' || slope.full) { commitSlope(S.bringWindow(slope, id), id); return; }
    commitSlope(S.seeWindow(slope, id), id);
    return;
  }
  attendSlope(id);
}

function cancelSlopeGesture() {
  var g = slopeGesture;
  if (!g) return;
  slopeGesture = null;
  if (g.kind === 'edge') slopeResizeId = null;
  stopCarryRoll();
  if (g.cleanup) g.cleanup();
  if (g.kind === 'edge') {
    wins.removeAttribute('data-resizing');
    viewStartHold();
    return;
  }
  wins.removeAttribute('data-carrying');
  hideSlopeGhost();
  if (winEl(g.id)) winEl(g.id).removeAttribute('data-lifted');
  viewStartHold();
}

function isShake(g, p) {
  var t = performance.now();
  ['x', 'y'].forEach(function (axis) {
    var k = g.track[axis], d = p[axis] - k.mark;
    if (Math.abs(d) > 18) {
      if (k.dir && Math.sign(d) !== k.dir) g.turns.push({ axis: axis, at: t });
      k.dir = Math.sign(d);
      k.mark = p[axis];
    } else if (d * k.dir > 0) k.mark = p[axis];
  });
  return ['x', 'y'].some(function (axis) {
    return g.turns.filter(function (n) { return n.axis === axis && t - n.at < 900; }).length >= 3;
  });
}

function paintCarryPreview(g, p) {
  var d = slopeDims();
  var r = g.preview.wins[g.id].r;
  var x = g.at ? g.at.x : p.x;
  for (var i = 0; i < 80; i++) x = (x + p.x - g.grip.x * Math.max(S.SLOPE_MIN_SCALE, S.carriedScale(x, r, d))) / 2;
  var icon = Math.min(p.x, d.width - p.x) < S.DOCK_WIDTH * 0.8;
  // Never drawn smaller than it will be put down: what he lets go of is what stays.
  var scale = icon ? 1 : Math.max(S.SLOPE_MIN_SCALE, S.carriedScale(x, r, d));
  var mode = icon ? 'dock' : scale === 1 ? 'flat' : 'slope';
  var sized = S.sizeOf(r, d);
  var at = {
    mode: mode, scale: scale, width: sized.width, height: sized.height, z: 0,
    x: icon ? Math.max(S.DOCK_WIDTH / 2, Math.min(d.width - S.DOCK_WIDTH / 2, p.x)) : Math.max(0, Math.min(d.width, x)),
    y: icon ? p.y : p.y - g.grip.y * scale
  };
  g.at = at;
  g.last = p;
  paintSlope(g.preview, { id: g.id, at: at });
  var q = S.quarter(d);
  var overFlat = !icon && p.x > q && p.x < d.width - q;
  g.snap = isPhone() ? null : !overFlat ? null : p.y < d.height * 0.03 ? 'top' : p.y > d.height * 0.97 ? 'bottom' : null;
  var ghost = ensureSlopeGhost();
  ghost.hidden = !g.snap;
  ghost.style.top = g.snap === 'bottom' ? '50%' : '0';
}

function startSlopeCarry(ev, id, grip) {
  if (slopeGesture || !winEl(id) || !slope.wins[id]) return;
  if (ev.button !== 0) return;
  var target = ev.target;
  if (target && target.closest && target.closest('button:not([data-slope-grip]), a')) return;
  endSplitForHost(id);
  var dims = slopeDims();
  var at = layoutFor(slope, dims).places[id];
  if (!at) return;
  var from = slopePoint(ev);
  var g = {
    kind: 'carry', id: id, from: from,
    painted: at,
    grip: at.mode === 'dock'
      ? { x: 0, y: -at.height / 2 + S.SLOPE_HEAD / 2 }
      : { x: (from.x - at.x) / at.scale, y: (from.y - at.y) / at.scale },
    moved: false, shaken: false, snap: null,
    turns: [], track: { x: { mark: from.x, dir: 0 }, y: { mark: from.y, dir: 0 } },
    preview: null, at: null, last: from,
    lastClient: { x: ev.clientX, y: ev.clientY },
    target: grip, pointerId: ev.pointerId, cleanup: null
  };
  var move = function (me) { onSlopeGestureMove(me, g); };
  var up = function (me) { onSlopeGestureUp(me, g); };
  g.cleanup = function () {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    window.removeEventListener('lostpointercapture', up);
    stopCarryRoll();
    if (wins.hasPointerCapture && ev.pointerId != null && wins.hasPointerCapture(ev.pointerId)) {
      try { wins.releasePointerCapture(ev.pointerId); } catch (e) {}
    }
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  window.addEventListener('lostpointercapture', up);
  slopeGesture = g;
  ev.preventDefault();
  if (isPhone()) { viewStopHold(); viewStopSpring(); }
  wins.setAttribute('data-carrying', '');
  if (wins.setPointerCapture) {
    try { wins.setPointerCapture(ev.pointerId); } catch (e) {}
  }
}

function startSlopeResize(ev, id, edge, handle) {
  if (slopeGesture || !slope.wins[id]) return;
  endSplitForHost(id);
  var placed = layoutFor(slope, slopeDims()).places[id];
  if (!placed || placed.mode !== 'flat' || slope.full === id) return;
  ev.preventDefault();
  ev.stopPropagation();
  var g = {
    kind: 'edge', id: id, edge: edge, from: slopePoint(ev), base: slope, painted: placed,
    moved: false, dx: 0, dy: 0, target: handle, pointerId: ev.pointerId, cleanup: null
  };
  slopeResizeId = id;
  var move = function (me) { onSlopeGestureMove(me, g); };
  var up = function (me) { onSlopeGestureUp(me, g); };
  g.cleanup = function () {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    window.removeEventListener('lostpointercapture', up);
    if (wins.hasPointerCapture && ev.pointerId != null && wins.hasPointerCapture(ev.pointerId)) {
      try { wins.releasePointerCapture(ev.pointerId); } catch (e) {}
    }
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
  window.addEventListener('lostpointercapture', up);
  slopeGesture = g;
  if (wins.setPointerCapture) {
    try { wins.setPointerCapture(ev.pointerId); } catch (e) {}
  }
}

function onSlopeGestureMove(ev, g) {
  if (slopeGesture !== g) return;
  if (ev.pointerId != null && g.pointerId != null && ev.pointerId !== g.pointerId) return;
  if (!winEl(g.id)) return;
  if (g.kind === 'carry' && !slope.wins[g.id]) return;
  var p = slopePoint(ev);
  if (g.kind === 'carry' && isPhone()) {
    g.lastClient = { x: ev.clientX, y: ev.clientY };
    if (rkView.carry && rkView.carry.g === g) {
      rkView.carry.lastClient.x = ev.clientX;
      rkView.carry.lastClient.y = ev.clientY;
    }
  }
  if (!g.moved && Math.hypot(p.x - g.from.x, p.y - g.from.y) < 6) return;
  if (g.kind === 'edge') {
    if (!g.moved && g.painted) {
      if (adoptPaintedPlace(g.id, g.painted, slopeDims())) g.base = slope;
      else g.base = slope;
    }
    g.moved = true;
    g.dx = p.x - g.from.x;
    g.dy = p.y - g.from.y;
    wins.setAttribute('data-resizing', '');
    paintSlope(resizeSlopeWindow(g.base, g.id, g.edge, g.dx, g.dy, slopeDims()), null);
    return;
  }
  if (!g.moved) {
    g.moved = true;
    var d = slopeDims();
    if (g.painted) adoptPaintedPlace(g.id, g.painted, d);
    var before = S.sizeNow(slope, g.id, d);
    g.preview = S.liftWindow(slope, g.id);
    var after = S.sizeOf(g.preview.wins[g.id].r, d);
    g.grip.x *= after.width / before.width;
    g.grip.y += (before.height - after.height) / 2;
    if (isPhone()) startCarryRoll(g);
  }
  if (!g.shaken && isShake(g, p)) {
    g.shaken = true;
    var gRef = g;
    act('shunt', { id: g.id }, 'human').then(function () {
      if (slopeGesture !== gRef || !winEl(gRef.id) || !slope.wins[gRef.id]) return;
      gRef.preview = S.liftWindow(slope, gRef.id);
      paintCarryPreview(gRef, gRef.last || p);
    }, function () {
      if (slopeGesture !== gRef || !gRef.preview || !gRef.preview.wins[gRef.id]) return;
      paintCarryPreview(gRef, gRef.last || p);
    });
  }
  if (!g.preview || !g.preview.wins[g.id]) return;
  paintCarryPreview(g, p);
}

function onSlopeGestureUp(ev, g) {
  if (slopeGesture !== g) return;
  if (ev.pointerId != null && g.pointerId != null && ev.pointerId !== g.pointerId) return;
  slopeGesture = null;
  if (g.cleanup) g.cleanup();
  if (g.kind === 'edge') {
    wins.removeAttribute('data-resizing');
    slopeResizeId = null;
    if (!winEl(g.id)) {
      if (slopeOn()) paintSlope(slope, null);
      viewStartHold();
      return;
    }
    if (g.moved) {
      act('resize', { id: g.id, edge: g.edge, dx: g.dx, dy: g.dy }, 'human').catch(function () {
        if (winEl(g.id) && slopeOn()) paintSlope(slope, null);
      });
    } else if (g.edge.length === 1 && twice(g.id + ':' + g.edge)) {
      act('stretch', { id: g.id, edge: g.edge }, 'human').catch(function () {
        if (winEl(g.id) && slopeOn()) paintSlope(slope, null);
      });
    }
    viewStartHold();
    return;
  }
  wins.removeAttribute('data-carrying');
  hideSlopeGhost();
  if (winEl(g.id)) winEl(g.id).removeAttribute('data-lifted');
  if (!winEl(g.id) || !slope.wins[g.id]) {
    if (slopeOn()) paintSlope(slope, null);
    viewStartHold();
    return;
  }
  if (!g.moved || !g.at) {
    if (g.preview && slopeOn()) paintSlope(slope, null);
    var win = slope.wins[g.id];
    if (win.where !== 'flat') {
      act('focus', { id: g.id }, 'human').catch(function () {
        if (winEl(g.id) && slopeOn()) paintSlope(slope, null);
      });
    } else if (twice(g.id)) {
      act('maximise', { id: g.id }, 'human').catch(function () {
        if (winEl(g.id) && slopeOn()) paintSlope(slope, null);
      });
    }
    viewStartHold();
    return;
  }
  if (g.snap) {
    act('half', { id: g.id, half: g.snap }, 'human').catch(function () {
      if (winEl(g.id) && slopeOn()) paintSlope(slope, null);
    });
    viewStartHold();
    return;
  }
  var dims = slopeDims();
  var at = g.at;
  act('place', {
    id: g.id,
    x: at.x / dims.width,
    y: at.y / dims.height,
    icon: at.mode === 'dock'
  }, 'human').catch(function () {
    if (winEl(g.id) && slopeOn()) paintSlope(slope, null);
  });
  viewStartHold();
}

window.addEventListener('keydown', function (e) {
  if (!slopeOn() || osEl.hidden) return;
  var typed = focusedWinId();
  if (typed && slope.wins[typed]) attendSlope(typed);
  if (e.shiftKey || e.metaKey) return;
  var id = focusedWinId();
  var run = null;
  if (!e.ctrlKey && !e.altKey) {
    if (e.code === 'F11' && id && winEl(id) && id !== 'programs') {
      run = function () { act('full', { id: id }, 'human'); };
    }
  } else if (e.ctrlKey && e.altKey) {
    if (e.code === 'Home' && slope.wins.programs) {
      run = function () { act('focus', { id: 'programs' }, 'human'); };
    } else if (id && winEl(id)) {
      if (e.code === 'ArrowUp') run = function () { act('half', { id: id, half: 'top' }, 'human'); };
      else if (e.code === 'ArrowDown') run = function () { act('half', { id: id, half: 'bottom' }, 'human'); };
      else if (e.code === 'ArrowLeft') run = function () { act('send', { id: id, side: 'L' }, 'human'); };
      else if (e.code === 'ArrowRight') run = function () { act('send', { id: id, side: 'R' }, 'human'); };
      else if (e.code === 'Enter') run = function () { act('maximise', { id: id }, 'human'); };
    }
  }
  if (!run) return;
  e.preventDefault();
  e.stopPropagation();
  if (!e.repeat) run();
}, true);
// Clicking or typing inside a sandboxed app frame moves keyboard focus to its iframe.
window.addEventListener('blur', function () {
  setTimeout(function () {
    var a = document.activeElement;
    if (!a || !a.closest || !slopeOn()) return;
    var win = a.closest('.window');
    var id = win && win.getAttribute('data-app-id');
    if (id === DOCK_APP && scrapDockedHost) id = scrapDockedHost;
    if (id && openWins[id]) attendSlope(id);
    else if (a === programsWin && slope.wins.programs) attendSlope('programs');
  }, 0);
});

// Code frames run in /run (run.html), so the shell CSP needs no 'unsafe-inline'.
// frame -> { code, started, token, loadedUsed, verifying, verifySeq, verifyTimer, verifyQueue, onNewDocument };
// see the runner handshake in the message listener and appFiles.runner in the contract.
var runFrames = new WeakMap();

function randomRunToken() {
  var a = new Uint8Array(16);
  if (globalThis.crypto && crypto.getRandomValues) crypto.getRandomValues(a);
  else for (var i = 0; i < a.length; i++) a[i] = (Math.random() * 256) | 0;
  return Array.prototype.map.call(a, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
}
function runnerForSource(src) {
  if (!src) return null;
  var frames = document.querySelectorAll('iframe');
  for (var i = 0; i < frames.length; i++) {
    var run = runFrames.get(frames[i]);
    if (run && frames[i].contentWindow === src) return { frame: frames[i], run: run };
  }
  return null;
}
function finishRunVerify(frame, run, flush) {
  if (run.verifyTimer) { clearTimeout(run.verifyTimer); run.verifyTimer = null; }
  var q = run.verifyQueue;
  run.verifyQueue = [];
  run.verifying = false;
  if (flush && frame.isConnected && frame.contentWindow) {
    for (var i = 0; i < q.length; i++) {
      try { frame.contentWindow.postMessage(q[i], '*'); } catch (e) {}
    }
  }
}
function clearRunFrame(frame) {
  var run = frame && runFrames.get(frame);
  if (!run) return;
  finishRunVerify(frame, run, false);
  run.token = null;
}
function invalidateRunFrame(frame, run) {
  finishRunVerify(frame, run, false);
  if (run.token !== null) {
    run.token = null;
    run.loadedUsed = false;
    if (run.onNewDocument) run.onNewDocument();
  }
}
function postToWindow(win, msg) {
  var hit = runnerForSource(win);
  if (hit && hit.run.verifying) {
    hit.run.verifyQueue.push(msg);
    return;
  }
  try { win.postMessage(msg, '*'); } catch (e) {}
}

// The shell does not enforce the new-tab rule. Each framed app is responsible
// for opening off-origin links with target="_blank" rel="noopener".
function sandboxFrame(title, code, url) {
  var frame = document.createElement('iframe');
  frame.setAttribute('sandbox', CONTRACT.sandbox.iframe);
  frame.setAttribute('title', title);
  frame.setAttribute('referrerpolicy', 'no-referrer');
  if (typeof code === 'string') {
    frame.src = '/run';
    var run = { code: code, started: false, token: null, loadedUsed: false, verifying: false, verifySeq: 0, verifyTimer: null, verifyQueue: [], onNewDocument: null };
    runFrames.set(frame, run);
    frame.addEventListener('load', function () {
      if (!frame.isConnected || !run.started) return;
      if (run.token === null) {
        if (run.onNewDocument) run.onNewDocument();
        return;
      }
      run.verifying = true;
      var seq = ++run.verifySeq;
      if (run.verifyTimer) clearTimeout(run.verifyTimer);
      run.verifyTimer = setTimeout(function () {
        if (!run.verifying || run.verifySeq !== seq) return;
        invalidateRunFrame(frame, run);
      }, 300);
      try {
        if (frame.contentWindow) frame.contentWindow.postMessage({ airisRun: 'ping', seq: seq }, '*');
      } catch (e) {
        invalidateRunFrame(frame, run);
      }
    });
  } else frame.src = url;
  return frame;
}

function waitForPendingInstall(id, opts) {
  if (pendingOpen[id]) return pendingOpen[id];
  var pending = pendingInstalls[id];
  var meta = byId[id] || catById[id] || {};
  whisperSay('Updating ' + (meta.name || meta.title || id) + '\u2026', 'apps');
  var gate = new Promise(function (resolve) {
    var done = false, timer = null;
    var finish = function () {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      resolve();
    };
    timer = setTimeout(finish, 15000);
    Promise.resolve(pending).then(finish, finish);
  });
  var copy = {};
  Object.keys(opts || {}).forEach(function (k) { copy[k] = opts[k]; });
  copy._waited = true;
  var p = gate.then(function () { return openApp(id, copy); }).then(function (v) {
    delete pendingOpen[id];
    return v;
  }, function (err) {
    delete pendingOpen[id];
    throw err;
  });
  pendingOpen[id] = p;
  return p;
}

function pressDockedThumbnail(ev, el, host) {
  if (ev.target && ev.target.closest && ev.target.closest('.slope-btn')) return false;
  if (ev.__airisDockPress) return true;
  ev.__airisDockPress = true;
  var fr = el.querySelector('iframe');
  var prior = fr ? fr.style.pointerEvents : '';
  if (fr) fr.style.pointerEvents = 'none';
  var placed = slope.wins[host] ? layoutFor(slope, slopeDims()).places[host] : null;
  if (!(placed && placed.mode === 'slope')) {
    var restore = function () {
      window.removeEventListener('pointerup', restore, true);
      window.removeEventListener('pointercancel', restore, true);
      if (fr) fr.style.pointerEvents = prior;
    };
    window.addEventListener('pointerup', restore, true);
    window.addEventListener('pointercancel', restore, true);
    focusWin(host);
    return true;
  }
  var sx = ev.clientX, sy = ev.clientY, moved = false;
  var move = function (me) {
    if (!moved && Math.hypot(me.clientX - sx, me.clientY - sy) > 5) moved = true;
  };
  var cleanup = function () {
    window.removeEventListener('pointermove', move, true);
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', cancel, true);
    if (fr) fr.style.pointerEvents = prior;
  };
  var cancel = function () { cleanup(); };
  var up = function () {
    cleanup();
    if (!moved) act('focus', { id: host }, 'human').catch(function () {});
  };
  window.addEventListener('pointermove', move, true);
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', cancel, true);
  return true;
}
function openApp(id, opts) {
  opts = opts || {};
  if (!openWins[id] && pendingInstalls[id] && !opts._waited) return waitForPendingInstall(id, opts);
  var app = byId[id];
  if (!app) { floor.show('no such app: ' + id); return; }
  if (app.launch === 'standalone') {
    var opened = window.open('', '_blank');
    if (opened) { opened.opener = null; opened.location.replace(app.url); }
    else location.assign(app.url);
    return 'opened standalone in a new tab';
  }
  if (openWins[id]) {
    openWins[id].classList.remove('min');
    if (id === DOCK_APP && scrapDockedHost) focusWin(scrapDockedHost);
    else focusWin(id);
    return;
  }
  var el = document.createElement('div');
  el.className = 'window' + (app.size === 'full' && !slopeOn() ? ' max' : '');
  el.dataset.appId = id;
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-label', app.name);

  var title = document.createElement('div');
  title.className = 'w-title';
  var rec = installs.records[id];
  var external = !(rec && typeof rec.code === 'string');
  title.innerHTML =
    '<span>' + esc(app.icon) + '</span>' +
    '<span class="w-name">' + esc(app.name) + '</span>' +
    '<span class="w-btns">' +
    (external ? '<a class="w-ext" title="open standalone" aria-label="open standalone" href="' + esc(app.url) + '" target="_blank" rel="noopener">↗</a>' : '') +
    '<button class="w-min" title="minimise" aria-label="minimise">–</button>' +
    '<button class="w-max" title="maximise" aria-label="maximise">☐</button>' +
    '<button class="w-close" title="close" aria-label="close">×</button>' +
    '</span>';
  el.appendChild(title);

  // Opaque-origin sandbox: scripts run, but the frame gets no origin —
  // no shell DOM, no shell storage, no sibling frames, no top navigation.
  // The install record is what runs: code posted to /run, link records by URL.
  var frame = sandboxFrame(app.name, rec && rec.code, app.url);
  el.appendChild(frame);
  frameIds.set(frame, id);
  function newDocument() {
    if (openWins[id] !== el) return;
    if (dragState && dragState.from === id) dragAbort();
    else if (dragState && dragState.target === id) dragFinish(false);
    delete dragAccepts[id];
    if (id === DOCK_APP) updateDragZone();
    frameGen[id] = (frameGen[id] || 0) + 1;
    abortStreamsFor(id);
    clearPublished(id);
    if (id === DOCK_APP) dockScrapSent = '';
  }
  if (runFrames.has(frame)) {
    runFrames.get(frame).onNewDocument = newDocument;
    // Runner frames fire load for /run and for the written document, and also on
    // any navigation away. Liveness verification distinguishes them; see sandboxFrame.
  } else {
    var frameLoaded = false;   // the first load is the app's own first document: nothing to cancel, generation unchanged
    frame.addEventListener('load', function () {
      if (frameLoaded) newDocument();
      frameLoaded = true;
    });
  }

  // Desktop: carry by a grip and resize by an edge handle. Phone: carry by the
  // slope head on the flat, or the whole window on a slope or dock.
  el.addEventListener('pointerdown', function (ev) {
    if (ev.button !== 0) return;
    if (id === DOCK_APP && scrapDockedHost) { pressDockedThumbnail(ev, el, scrapDockedHost); return; }
    var target = ev.target;
    if (!target || !target.closest) return;
    if (isPhone()) {
      var placed = slope.wins[id] ? layoutFor(slope, slopeDims()).places[id] : null;
      if (!placed || placed.mode === 'flat') {
        var phoneGrip = target.closest('[data-slope-grip]');
        if (phoneGrip && !target.closest('.slope-btn, button, a')) startSlopeCarry(ev, id, phoneGrip);
        return;
      }
      if (placed.mode === 'dock') {
        if (target.closest('.slope-icon')) startSlopeCarry(ev, id, el);
        return;
      }
      startSlopeCarry(ev, id, el);
      return;
    }
    var edgeEl = target.closest('.slope-edge');
    if (edgeEl) {
      var edge = edgeEl.getAttribute('data-edge');
      if (edge) startSlopeResize(ev, id, edge, edgeEl);
      return;
    }
    var grip = target.closest('[data-slope-grip]');
    if (grip && !target.closest('.slope-btn')) startSlopeCarry(ev, id, grip);
  });
  el.addEventListener('pointerdown', function (ev) {
    var target = ev.target;
    if (target && target.closest) {
      var scrapBtn = target.closest('.slope-scrap');
      if (scrapBtn) scrapBtn._want = scrapBtn.dataset.shown !== '1';
    }
    if (id === DOCK_APP && scrapDockedHost) { pressDockedThumbnail(ev, el, scrapDockedHost); return; }
    if (target && target.closest && target.closest('.slope-icon-face') && !target.closest('.slope-icon')) return;
    slopePointerFocus(id);
  }, true);
  el.addEventListener('focusin', function () { if (slopeOn()) attendSlope(id); });
  frame.addEventListener('focus', function () {
    if (id === DOCK_APP && scrapDockedHost) {
      if (slopeOn() && focusedWinId() !== scrapDockedHost) focusWin(scrapDockedHost);
      return;
    }
    if (slopeOn()) attendSlope(id);
  });
  title.querySelector('.w-close').addEventListener('click', function () { act('close', { id: id }, 'human'); });
  title.querySelector('.w-max').addEventListener('click', function () { act('maximise', { id: id }, 'human'); });
  title.querySelector('.w-min').addEventListener('click', function () { act('minimise', { id: id }, 'human'); });

  wins.appendChild(el);
  openWins[id] = el;
  if (id !== DOCK_APP && isOldImport(id)) {
    var rec = installs.records[id], cat = catById[id];
    if (rec && cat) {
      var nm = app.name || (rec.entry && rec.entry.name) || id;
      whisperSay(nm + ' here is an old imported copy (v' + recVersion(rec) + '). Press Update in its title bar to get v' + cat.version + '.', 'imported copy');
    }
  }
  if (id === DOCK_APP && opts.dockHost) {
    scrapDockedHost = opts.dockHost;
    focusOrder = focusOrder.filter(function (k) { return k !== id && !!openWins[k]; });
    var dhi = focusOrder.indexOf(opts.dockHost);
    if (dhi >= 0) focusOrder.splice(dhi, 0, id);
    else focusOrder.push(id);
    if (openWins[opts.dockHost] && focusedWinId() !== opts.dockHost) focusWin(opts.dockHost);
    renderPrograms();
    setHalo('calm');
    syncDock();
    return;
  }
  ensureSlopeWinOnOpen(id, app);
  focusWin(id);
  syncDock();
  renderPrograms();
  setHalo('calm');
  try { localStorage.setItem('airis-os.last', id); } catch (e) {}
}

function closeApp(id, opts) {
  opts = opts || {};
  var el = openWins[id];
  if (dragState && dragState.from === id) dragAbort();
  else if (dragState && dragState.target === id) dragFinish(false);
  delete dragAccepts[id];
  if (scrapView && (id === DOCK_APP || id === scrapHost || id === scrapDockedHost)) endScrapWorkspaceForHost(id === DOCK_APP ? null : id);
  harnessClose(id);
  if (id === DOCK_APP) {
    if (!opts.keepScrap) recordScrapChoice(scrapHost || scrapDockedHost, false);
    scrapDockedHost = null;
    scrapView = null;
    dockScrapSent = '';
  }
  delete hostDocs[id];
  if (draftHasClips(id)) { hostDraftKept[id] = true; saveScrapPrefs(); }
  else { delete hostDrafts[id]; delete hostDraftKept[id]; }
  delete hostScrapOverride[id];
  delete hostClipInfo[id];
  delete dockHostSent[id];
  delete restoreDocuments[id];
  if (!el) return;
  cancelSlopeGesture();
  var wasFocused = el.classList.contains('focused');
  var central = !!(slopeOn() && slope.wins[id] && slope.wins[id].where === 'flat');
  abortStreamsFor(id);
  frameGen[id] = (frameGen[id] || 0) + 1;
  clearPublished(id);
  delete watches[id];
  Object.keys(runLocks).forEach(function (ws) {
    if (runLocks[ws].id === id) { runLocks[ws].fs.releaseRun(ws); delete runLocks[ws]; }
  });
  clearRunFrame(el.querySelector('iframe'));
  el.remove();
  delete openWins[id];
  focusOrder = focusOrder.filter(function (k) { return k !== id; });
  if (slope.wins[id]) slope = S.closeWindow(slope, id);
  if (slopeOn()) {
    var flat = S.flatIds(slope);
    var front = flat.length ? flat[flat.length - 1] : null;
    if (isPhone()) {
      if (central || !front) {
        var next = front || (slope.wins.programs ? 'programs' : null);
        if (next) {
          var nextWin = slope.wins[next];
          var from = nextWin && (nextWin.where === 'L' || nextWin.where === 'R') ? nextWin.where : undefined;
          commitSlope(S.phoneFocus(slope, next, from), next);
          springToCentre();
        } else {
          commitSlope(slope, null);
        }
      } else {
        commitSlope(slope, focusedWinId() || front);
      }
    } else if (wasFocused) {
      if (front) commitSlope(slope, front);
      else if (slope.wins.programs) commitSlope(S.bringWindow(slope, 'programs'), 'programs');
      else commitSlope(slope, null);
    } else if (central && !front) {
      if (slope.wins.programs) commitSlope(S.bringWindow(slope, 'programs'), focusedWinId());
      else commitSlope(slope, focusedWinId());
    } else {
      commitSlope(slope, focusedWinId());
    }
  } else {
    saveWins();
  }
  renderPrograms();
  if (location.hash === '#app/' + id) history.replaceState(null, '', location.pathname + location.search);
  // Whisper demo: closing Lexfall is the one proactive line in v1,
  // with its reason visible. Nothing else nags.
  if (id === 'lexfall') {
    whisperSay('“New best in Lexfall — replay?”', 'demo · lexfall closed');
  }
  setHalo('calm');
  if (!opts.skipSync) syncDock();
}

function visibleApps() { return APPS.filter(function (a) { return !a.hidden; }); }

/* ── Program Manager (PetPrograms.tsx) ────────────────────────────────── */
function programItems() {
  return visibleApps().map(function (a) { return { key: a.id, app: a }; });
}
function updatePrograms(next) {
  programsSetup = next;
  if (PROGRAMS) PROGRAMS.savePrograms(next);
  renderPrograms();
}
function drillPrograms(id) {
  programsFolderId = id;
  programsNaming = null;
  renderPrograms();
}
function launchProgram(id) {
  act('open', { id: id }, 'human').then(function () {
    return act('minimise', { id: 'programs' }, 'human');
  }).catch(function () {});
}
function programFrameScale(el) {
  var room = el && el.closest ? el.closest('.window[data-slope]') : null;
  if (!room || !room.offsetWidth) return 1;
  var box = room.getBoundingClientRect();
  return box.width / room.offsetWidth || 1;
}
function setProgramsOver(drop) {
  programsOver = drop;
  if (!programsRoot) return;
  programsRoot.querySelectorAll('[data-drop]').forEach(function (el) {
    el.classList.toggle('over', el.getAttribute('data-drop') === drop);
  });
}
function programsDropAt(x, y) {
  var el = document.elementFromPoint(x, y);
  var hit = el && el.closest ? el.closest('[data-drop]') : null;
  return hit ? hit.getAttribute('data-drop') : null;
}
function programLift(e) {
  if (e.button !== 0) return;
  var target = e.target;
  if (!target || !target.closest) return;
  if (target.closest('select, input, .program-tool')) return;
  var cell = target.closest('.program-cell');
  if (!cell) return;
  var program = target.closest('.program');
  if (!program || !cell.contains(program)) return;
  var btn = cell.querySelector('button');
  if (btn && btn.setPointerCapture && e.pointerId != null) {
    try { btn.setPointerCapture(e.pointerId); } catch (err) {}
  }
  programsDrag = { key: cell.getAttribute('data-key'), x: e.clientX, y: e.clientY, scale: programFrameScale(cell), el: cell, moved: false };
}
function programCarry(e) {
  var d = programsDrag;
  if (!d) return;
  var dx = e.clientX - d.x, dy = e.clientY - d.y;
  if (!d.moved) {
    if (Math.hypot(dx, dy) < 6) return;
    d.moved = true;
    d.el.classList.add('lifted');
  }
  d.el.style.transform = 'translate(' + (dx / d.scale) + 'px, ' + (dy / d.scale) + 'px)';
  setProgramsOver(programsDropAt(e.clientX, e.clientY));
}
function programDrop(e) {
  var d = programsDrag;
  programsDrag = null;
  if (!d || !d.moved) return;
  var at = e.type === 'pointerup' ? programsDropAt(e.clientX, e.clientY) : null;
  d.el.classList.remove('lifted');
  d.el.style.transform = '';
  programsDropped = true;
  setTimeout(function () { programsDropped = false; }, 0);
  setProgramsOver(null);
  var all = programItems();
  if (at && at.indexOf('folder:') === 0) {
    updatePrograms(PROGRAMS.moveProgram(programsSetup, all, d.key, at.slice(7) || null));
  } else if (at && at.indexOf('before:') === 0) {
    var folder = programFolder();
    updatePrograms(PROGRAMS.moveProgram(programsSetup, all, d.key, folder ? folder.id : null, at.slice(7)));
  }
}
function ensureProgramsBody() {
  if (!programsWin) return null;
  if (!programsRoot || programsRoot.parentNode !== programsWin) {
    programsRoot = document.createElement('div');
    programsRoot.className = 'programs';
    programsRoot.addEventListener('pointerdown', programLift);
    programsRoot.addEventListener('pointermove', programCarry);
    programsRoot.addEventListener('pointerup', programDrop);
    programsRoot.addEventListener('pointercancel', programDrop);
    programsRoot.addEventListener('lostpointercapture', programDrop);
    programsWin.appendChild(programsRoot);
  }
  return programsRoot;
}
function syncProgramsChrome() {
  if (!slopeOn() || !programsWin || !slope.wins.programs) return;
  var dims = slopeDims();
  if (!dims.width || !dims.height) return;
  var placed = S.layoutSlope(slope, dims).programs;
  if (placed) renderSlopeChrome('programs', programsWin, placed.mode);
}
function renameProgramFolder(value) {
  var folder = programFolder();
  if (isControlPanel(folder)) { programsNaming = null; return; }
  if (folder && value != null && String(value).trim() && value !== folder.name) {
    programsNaming = null;
    updatePrograms(PROGRAMS.renameFolder(programsSetup, folder.id, value));
    return;
  }
  programsNaming = null;
  if (programsRoot) {
    var input = programsRoot.querySelector('.programs-path input');
    if (input) input.value = folder ? folder.name : '';
  }
}
function renderPrograms() {
  if (!programsWin || !PROGRAMS) return;
  var root = ensureProgramsBody();
  if (!root) return;
  var all = programItems();
  var folder = programFolder();
  var controlPanel = isControlPanel(folder);
  var shown = controlPanel ? [] : PROGRAMS.programsIn(programsSetup, all, folder ? folder.id : null);
  var folders = folder ? [] : programsSetup.folders;
  var html = [];
  html.push('<div class="programs-menu">' +
    '<button type="button" data-pact="arrange" aria-label="Arrange programs" aria-pressed="' + (programsArranging ? 'true' : 'false') + '" title="Folders, and what goes in them">Arrange</button>' +
    '<button type="button" data-pact="tile" aria-label="Tile the centre" title="Share the centre out between its windows">Tile</button>' +
    '<button type="button" data-pact="shunt" aria-label="Shunt the others" title="Clear the centre around the window in front. Again puts them back">Shunt</button>' +
    '</div>');
  if (folder) {
    html.push('<div class="programs-path' + (programsOver === 'folder:' ? ' over' : '') + '" data-drop="folder:">');
    html.push('<button type="button" data-pact="up" aria-label="Up to all programs" title="Up to all programs. Drop an icon here to take it out">◂ All programs</button>');
    if (programsArranging && !controlPanel) {
      var value = programsNaming !== null ? programsNaming : folder.name;
      html.push('<input aria-label="Folder name" value="' + esc(value) + '" maxlength="40">');
      html.push('<button type="button" data-pact="delete-folder" aria-label="Delete folder ' + esc(folder.name) + '" title="What is in it goes back to all programs">Delete folder</button>');
    } else {
      html.push('<b>' + esc(folder.name) + '</b>');
    }
    html.push('</div>');
  }
  html.push('<div class="programs-icons">');
  if (!folder) {
    html.push('<button type="button" class="program program-folder" data-folder="' + CONTROL_PANEL.id + '" aria-label="Open folder ' + CONTROL_PANEL.name + '">' +
      '<span class="program-icon" aria-hidden="true">' + GROUP_ICON_SVG + '</span>' +
      '<span class="program-name">' + CONTROL_PANEL.name + '</span>' +
      '<span class="program-place">2</span></button>');
  }
  folders.forEach(function (f) {
    var inside = PROGRAMS.programsIn(programsSetup, all, f.id);
    html.push('<button type="button" class="program program-folder' + (programsOver === 'folder:' + f.id ? ' over' : '') + '" data-drop="folder:' + esc(f.id) + '" data-folder="' + esc(f.id) + '" aria-label="Open folder ' + esc(f.name) + '">' +
      '<span class="program-icon" aria-hidden="true">' + GROUP_ICON_SVG + '</span>' +
      '<span class="program-name">' + esc(f.name) + '</span>' +
      '<span class="program-place">' + (inside.length || 'empty') + '</span></button>');
  });
  if (controlPanel) {
    var themeNow = document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
    html.push('<button type="button" class="program" data-setting="trail" aria-label="Trail" title="Every action, by whom">' +
      '<span class="program-icon" aria-hidden="true">≡</span>' +
      '<span class="program-name">Trail</span>' +
      '<span class="program-place">' + (trailEl && !trailEl.hidden ? 'open' : '') + '</span></button>');
    html.push('<button type="button" class="program" data-setting="theme" aria-label="Theme" title="Switch theme">' +
      '<span class="program-icon" aria-hidden="true">◐</span>' +
      '<span class="program-name">Theme</span>' +
      '<span class="program-place">' + esc(themeNow) + '</span></button>');
  }
  shown.forEach(function (item, i) {
    var app = item.app;
    var running = !!openWins[item.key];
    html.push('<div class="program-cell' + (programsOver === 'before:' + item.key ? ' over' : '') + '" data-drop="before:' + esc(item.key) + '" data-key="' + esc(item.key) + '">' +
      '<button type="button" class="program' + (running ? ' open' : '') + '" data-program="' + esc(item.key) + '" aria-label="' + esc(app.name) + '" title="' + esc(app.name) + '">' +
      '<span class="program-icon" aria-hidden="true">' + esc(app.icon) + '</span>' +
      '<span class="program-name">' + esc(app.name) + '</span>' +
      '<span class="program-place">' + (running ? 'open' : '') + '</span>' +
      '</button>');
    if (programsArranging) {
      html.push('<span class="program-tool">');
      html.push('<select aria-label="Folder for ' + esc(app.name) + '" data-foldersel="' + esc(item.key) + '">' +
        '<option value=""' + (!folder ? ' selected' : '') + '>All programs</option>');
      programsSetup.folders.forEach(function (f) {
        html.push('<option value="' + esc(f.id) + '"' + (folder && folder.id === f.id ? ' selected' : '') + '>' + esc(f.name) + '</option>');
      });
      html.push('</select>');
      html.push('<button type="button" data-earlier="' + esc(item.key) + '"' + (i === 0 ? ' disabled' : '') + ' aria-label="Move ' + esc(app.name) + ' earlier" title="Earlier">◂</button>');
      html.push('</span>');
    }
    html.push('</div>');
  });
  if (folder && !controlPanel && !shown.length) html.push('<p class="programs-note">Nothing in here yet. Drag an icon onto the folder, or choose it under Arrange.</p>');
  html.push('</div>');
  if (programsArranging) {
    html.push('<div class="programs-more">');
    if (!folder) html.push('<button type="button" data-pact="new-folder" aria-label="New folder">New folder</button>');
    html.push('</div>');
  }
  root.innerHTML = html.join('');

  root.querySelectorAll('[data-pact]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var kind = btn.getAttribute('data-pact');
      if (kind === 'arrange') {
        programsArranging = !programsArranging;
        renderPrograms();
      } else if (kind === 'tile') {
        act('tile', {}, 'human').catch(function () {});
      } else if (kind === 'shunt') {
        act('clear', {}, 'human').catch(function () {});
      } else if (kind === 'up') {
        drillPrograms(null);
      } else if (kind === 'delete-folder') {
        if (!folder || isControlPanel(folder)) return;
        programsFolderId = null;
        programsNaming = null;
        updatePrograms(PROGRAMS.removeFolder(programsSetup, folder.id));
      } else if (kind === 'new-folder') {
        var made = PROGRAMS.addFolder(programsSetup);
        programsSetup = made.setup;
        PROGRAMS.savePrograms(programsSetup);
        programsFolderId = made.id;
        programsNaming = null;
        renderPrograms();
      }
    });
  });
  if (folder && programsArranging && !controlPanel) {
    var input = root.querySelector('.programs-path input');
    if (input) {
      input.addEventListener('input', function () { programsNaming = input.value; });
      input.addEventListener('blur', function () { renameProgramFolder(input.value); });
      input.addEventListener('keydown', function (e) { if (e.key === 'Enter') input.blur(); });
    }
  }
  root.querySelectorAll('[data-folder]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      if (!programsDropped) drillPrograms(btn.getAttribute('data-folder'));
    });
  });
  root.querySelectorAll('[data-program]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      if (!programsDropped) launchProgram(btn.getAttribute('data-program'));
    });
  });
  root.querySelectorAll('[data-setting]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var setting = btn.getAttribute('data-setting');
      var done = function () { if (isControlPanel(programFolder())) renderPrograms(); };
      var fail = function (err) { whisperSay(err.message, setting); };
      if (setting === 'trail') {
        act('trail', {}, 'human').then(done, fail);
      } else if (setting === 'theme') {
        var next = document.documentElement.getAttribute('data-theme') === 'light' ? 'dark' : 'light';
        act('theme', { value: next }, 'human').then(done, fail);
      }
    });
  });
  root.querySelectorAll('[data-foldersel]').forEach(function (sel) {
    sel.addEventListener('change', function () {
      updatePrograms(PROGRAMS.moveProgram(programsSetup, all, sel.getAttribute('data-foldersel'), sel.value || null));
    });
  });
  root.querySelectorAll('[data-earlier]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var key = btn.getAttribute('data-earlier'), idx = -1;
      for (var n = 0; n < shown.length; n++) if (shown[n].key === key) { idx = n; break; }
      if (idx <= 0) return;
      updatePrograms(PROGRAMS.moveProgram(programsSetup, all, key, folder ? folder.id : null, shown[idx - 1].key));
    });
  });
  syncProgramsChrome();
}
function initProgramsWin() {
  if (!programsWin) return;
  programsWin.addEventListener('pointerdown', function (ev) {
    if (ev.button !== 0) return;
    var target = ev.target;
    if (!target || !target.closest) return;
    if (isPhone()) {
      var pplaced = slope.wins.programs ? S.layoutSlope(slope, slopeDims()).programs : null;
      if (!pplaced || pplaced.mode === 'flat') {
        var pgrip = target.closest('[data-slope-grip]');
        if (pgrip && !target.closest('.slope-btn, button, a')) startSlopeCarry(ev, 'programs', pgrip);
        return;
      }
      if (pplaced.mode === 'dock') {
        if (target.closest('.slope-icon')) startSlopeCarry(ev, 'programs', programsWin);
        return;
      }
      startSlopeCarry(ev, 'programs', programsWin);
      return;
    }
    var edgeEl = target.closest('.slope-edge');
    if (edgeEl) {
      var edge = edgeEl.getAttribute('data-edge');
      if (edge) startSlopeResize(ev, 'programs', edge, edgeEl);
      return;
    }
    var grip = target.closest('[data-slope-grip]');
    if (grip && !target.closest('.slope-btn')) startSlopeCarry(ev, 'programs', grip);
  });
  programsWin.addEventListener('pointerdown', function (ev) {
    var target = ev.target;
    if (target && target.closest && target.closest('.slope-icon-face') && !target.closest('.slope-icon')) return;
    slopePointerFocus('programs');
  }, true);
}

/* ── Summon: app/command palette. Never auto-opens. ───────────── */
var RULES = [
  { re: /who are you|your name|about yourself/i,
    say: 'This palette is scripted, not live. For a live agent, open Session.' },
  { re: /^(hi|hello|hey)\b/i, say: 'Hello. This palette is scripted \u2014 Session is the live one.' },
  { re: /what can (you|i) (run|do)|help|commands/i,
    say: 'Type an app name, or a command: open <id> \u00b7 close <id> \u00b7 install <id> \u00b7 theme dark \u00b7 trail \u00b7 diagnostic \u00b7 export \u00b7 terminal.' },
  { re: /theme/i, say: 'Say \u2018theme dark\u2019 or \u2018theme light\u2019.' }
];
function scriptedAnswer(q) {
  for (var i = 0; i < RULES.length; i++) {
    if (RULES[i].re.test(q)) return RULES[i].say;
  }
  return null;
}

function openSummon() {
  summon.hidden = false;
  summonIn.value = '';
  renderSummon('');
  setTimeout(function () { summonIn.focus(); }, 30);
  orbSetOpen(true);
}
function closeSummon() {
  summon.hidden = true;
  orbSetOpen(false);
}

function renderSummon(q) {
  summonOut.innerHTML = '';
  var query = q.trim().toLowerCase();
  var limit = isPhone() ? 5 : 8;   // 5 large rows on phone, 8 on desktop
  var matches = visibleApps().filter(function (a) {
    return !query || a.name.toLowerCase().indexOf(query) !== -1 ||
      (a.category || '').toLowerCase().indexOf(query) !== -1;
  }).slice(0, limit);
  matches.forEach(function (app, i) {
    var b = document.createElement('button');
    b.className = 'sr' + (i === 0 ? ' sel' : '');
    b.innerHTML = '<span class="k">' + esc(app.icon) + '</span>' +
      '<span>' + esc(app.name) + '<small>' + esc(app.category || '') + '</small></span>';
    b.addEventListener('click', function () { closeSummon(); act('open', { id: app.id }, 'human'); });
    summonOut.appendChild(b);
  });
  // Any registered action is runnable from here, exactly as from a pointer.
  var cmd = parseCommand(q);
  if (cmd && cmd.name !== 'terminal') {
    var c = document.createElement('button');
    c.className = 'sr' + (matches.length ? '' : ' sel');
    c.innerHTML = '<span class="k">⌁</span><span>' + esc(cmd.name + ' ' + summarise(cmd.name, cmd.args)) + '<small>action · logged to the trail</small></span>';
    c.addEventListener('click', function () {
      closeSummon();
      act(cmd.name, cmd.args, 'human').catch(function (err) { whisperSay(err.message, cmd.name); });
    });
    if (matches.length && /\s/.test(q.trim())) summonOut.insertBefore(c, summonOut.firstChild);
    else summonOut.appendChild(c);
  }
  var say = scriptedAnswer(q);
  if (say) {
    var d = document.createElement('div');
    d.className = 'sr';
    d.innerHTML = '<span class="k">🌙</span><span class="say">Airis · “' + esc(say) + '”</span>';
    summonOut.appendChild(d);
  }
  if (query === 'terminal' || 'terminal'.indexOf(query) === 0) {
    var t = document.createElement('button');
    t.className = 'sr';
    t.innerHTML = '<span class="k">&gt;_</span><span>Terminal<small>local floor · help · ls · open</small></span>';
    t.addEventListener('click', function () { closeSummon(); floor.show(); });
    summonOut.appendChild(t);
  }
}
summonIn.addEventListener('input', function () { renderSummon(summonIn.value); });
summonIn.addEventListener('keydown', function (e) {
  if (e.key === 'Enter') {
    var q = summonIn.value.trim();
    if (!q) return;
    if (q.toLowerCase() === 'terminal') { closeSummon(); floor.show(); return; }
    var first = summonOut.querySelector('button.sr');
    if (first) first.click();
    else { var say = scriptedAnswer(q); if (say) renderSummon(q); }
  }
});
summon.addEventListener('pointerdown', function (e) {
  if (e.target === summon) closeSummon();
});
/* ── Orb: the single always-shown summon widget. Monochrome, quiet:
   breathes, dims when idle, leans toward the pointer, grows when near. */
var orbEl = $('presence-orb');
var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
var orbIdle = null;
function orbSetOpen(on) {
  if (!orbEl) return;
  orbEl.classList.toggle('open', !!on);
}
function orbWake() {
  if (!orbEl) return;
  orbEl.classList.remove('dim');
  clearTimeout(orbIdle);
  orbIdle = setTimeout(function () { orbEl.classList.add('dim'); }, 12000);
}
if (orbEl) {
  orbEl.addEventListener('pointerenter', function () { orbEl.classList.add('near'); orbWake(); });
  orbEl.addEventListener('pointerleave', function () { orbEl.classList.remove('near'); });
  orbEl.addEventListener('click', function () {
    summon.hidden ? openSummon() : closeSummon();
  });
  orbWake();
}
document.addEventListener('pointermove', function (e) {
  if (!orbEl) return;
  orbWake();
  if (!reducedMotion.matches) {
    var r = orbEl.getBoundingClientRect();
    var dx = (e.clientX - (r.left + r.width / 2)) / 40;
    var dy = (e.clientY - (r.top + r.height / 2)) / 40;
    dx = Math.max(-4, Math.min(4, dx));
    dy = Math.max(-4, Math.min(4, dy));
    orbEl.style.transform = 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px)';
  }
}, { passive: true });

/* ── routing: #app/<id> deep links (the floor owns #terminal) ────────── */
function route() {
  var h = location.hash;
  var m = h.match(/^#app\/(.+)$/);
  if (m && (byId[m[1]] || pendingInstalls[m[1]])) {
    var res = openApp(m[1]);
    if (res && typeof res.catch === 'function') res.catch(function () {});
  }
}
window.addEventListener('hashchange', route);

/* ══ THE SHARED ROOM ═══════════════════════════════════════════════════
   Everything below is how a human and an agent share this surface:
   - state():   the whole OS as plain JSON (window.airis.state(), terminal
                `state`, the Session agent's airis_state tool)
   - act():     one action registry; pointer, palette, terminal, console
                and agent tool calls all dispatch through it
   - trail:     every action and bridge privilege lands here with its actor,
                visible in the Trail panel and readable as data
   Rules (actions, capabilities, storage keys, record shapes) come from
   airis.contract.json — this code obeys it rather than restating it. */

var CONTRACT = null;     // airis.contract.json, loaded at boot
var CATALOGUE = [];      // validated manifest entries
var catById = {};
var frameIds = new WeakMap();   // iframe element -> app id (bridge identity)
var frameGen = {};   // app id -> count of frame reloads/navigations; replies to an older document are dropped

/* ── contract validation (appEntry) ─────────────────────────────────── */
function isLocalUrl(u) {
  return typeof u === 'string' && !!u && !/^[a-z][a-z0-9+.-]*:/i.test(u) &&
    u.charAt(0) !== '/' && u.split(/[/?#]/).indexOf('..') === -1;
}
function validateEntry(e) {
  var spec = CONTRACT.appEntry, errs = [];
  if (!e || typeof e !== 'object' || Array.isArray(e)) return ['not an object'];
  spec.required.forEach(function (k) { if (e[k] === undefined || e[k] === '') errs.push('missing ' + k); });
  Object.keys(spec.fields).forEach(function (k) {
    var f = spec.fields[k], v = e[k];
    if (v === undefined) return;
    var t = Array.isArray(v) ? 'array' : typeof v;
    if (t !== f.type) { errs.push(k + ' must be ' + f.type); return; }
    if (f.enum && f.enum.indexOf(v) === -1) errs.push(k + ' must be one of ' + f.enum.join('|'));
    if (f.pattern && !new RegExp(f.pattern).test(v)) errs.push(k + ' does not match ' + f.pattern);
    if (f.items && f.items.enum) v.forEach(function (x) { if (f.items.enum.indexOf(x) === -1) errs.push(k + ': unknown ' + x); });
  });
  if (typeof e.url === 'string' && !isLocalUrl(e.url) && !/^https:\/\//.test(e.url)) errs.push('url must be root-relative or https');
  if (e.install === 'code' && (!isLocalUrl(e.url) || !/\.html$/.test(e.url) || e.launch === 'standalone')) errs.push("install:'code' needs a local .html url and launch:'auto'");
  if (/^https:\/\//.test(e.url || '') && e.install === 'code') errs.push('external url cannot be install:code');
  return errs;
}

/* ── trail ──────────────────────────────────────────────────────────── */
var TRAIL_KEY = 'airis.trail.v1';
var trail = [];
try { var tr = JSON.parse(localStorage.getItem(TRAIL_KEY) || '[]'); if (Array.isArray(tr)) trail = tr.filter(function (x) { return x && typeof x.action === 'string'; }); } catch (e) {}
var trailEl = $('trail'), trailList = $('trail-list');
function trailAdd(actor, action, detail) {
  var ev = { t: new Date().toISOString(), actor: String(actor || 'system'), action: String(action), detail: String(detail == null ? '' : detail).slice(0, 240) };
  trail.push(ev);
  var max = (CONTRACT && CONTRACT.trail.max) || 300;
  if (trail.length > max) trail = trail.slice(-max);
  try { localStorage.setItem(TRAIL_KEY, JSON.stringify(trail)); } catch (e) {}
  renderTrailRow(ev, true);
  broadcast({ event: 'trail', entry: ev }, 'actions');
  return ev;
}
function actorClass(a) { return a === 'human' ? 'human' : a.indexOf('agent') === 0 ? 'agent' : a.indexOf('app') === 0 ? 'app' : 'system'; }
function renderTrailRow(ev, live) {
  if (!trailList) return;
  var li = document.createElement('li');
  li.className = 'tr-' + actorClass(ev.actor);
  var d = new Date(ev.t);
  var hm = isNaN(d) ? '' : ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) + ':' + ('0' + d.getSeconds()).slice(-2);
  li.innerHTML = '<time>' + esc(hm) + '</time><b>' + esc(ev.actor) + '</b><code>' + esc(ev.action) + '</code><span>' + esc(ev.detail) + '</span>';
  trailList.appendChild(li);
  while (trailList.children.length > 200) trailList.removeChild(trailList.firstChild);
  if (live) trailList.scrollTop = trailList.scrollHeight;
}
function renderTrail() { if (!trailList) return; trailList.innerHTML = ''; trail.slice(-200).forEach(function (ev) { renderTrailRow(ev, false); }); trailList.scrollTop = trailList.scrollHeight; }
function toggleTrail(force) {
  if (!trailEl) return;
  trailEl.hidden = typeof force === 'boolean' ? !force : !trailEl.hidden;
  if (!trailEl.hidden) trailList.scrollTop = trailList.scrollHeight;
}

/* ── install records (the store) ────────────────────────────────────── */
var INSTALL_KEY = 'airis.installs.v1';
var installs = { records: {}, removed: [] };
try {
  var ri = JSON.parse(localStorage.getItem(INSTALL_KEY) || 'null');
  if (ri && typeof ri.records === 'object' && !Array.isArray(ri.records)) {
    installs.records = ri.records;
    installs.removed = Array.isArray(ri.removed) ? ri.removed.filter(function (x) { return typeof x === 'string'; }) : [];
  }
} catch (e) {}
function saveInstalls() {
  try { localStorage.setItem(INSTALL_KEY, JSON.stringify(installs)); return true; }
  catch (e) { trailAdd('system', 'storage', 'could not save install records: ' + e.message); return false; }
}
function validRecord(r) {
  if (!r || r.schema !== CONTRACT.installRecord.schema) return ['schema must be ' + CONTRACT.installRecord.schema];
  var errs = validateEntry(r.entry);
  if (r.entry && r.id !== r.entry.id) errs.push('id differs from entry.id');
  if (r.entry && r.entry.install === 'code' && typeof r.code !== 'string') errs.push('code record without code');
  if (r.entry && r.entry.install === 'link' && r.code != null) errs.push('link record must not carry code');
  return errs;
}
function makeRecord(entry, code, source) {
  return { schema: CONTRACT.installRecord.schema, id: entry.id, version: entry.version, source: source,
    installedAt: new Date().toISOString(), entry: JSON.parse(JSON.stringify(entry)), code: entry.install === 'code' ? code : null };
}
function recVersion(rec) {
  if (!rec) return '';
  return rec.version != null ? rec.version : (rec.entry && rec.entry.version != null ? rec.entry.version : '');
}
function compareVersions(a, b) {
  var pa = String(a == null ? '' : a).split('.');
  var pb = String(b == null ? '' : b).split('.');
  var n = Math.max(pa.length, pb.length);
  for (var i = 0; i < n; i++) {
    var xa = parseInt(pa[i] || '0', 10), xb = parseInt(pb[i] || '0', 10);
    if (!isFinite(xa)) xa = 0;
    if (!isFinite(xb)) xb = 0;
    if (xa !== xb) return xa < xb ? -1 : 1;
  }
  return 0;
}
function isOldImport(id) {
  var rec = installs.records[id], cat = catById[id];
  if (!rec || !cat || rec.source !== 'import') return false;
  return compareVersions(recVersion(rec), cat.version) < 0;
}
function fetchCode(entry) {
  return fetch(entry.url, { cache: 'no-store' }).then(function (r) {
    if (!r.ok) throw new Error(entry.url + ' HTTP ' + r.status);
    return r.text();
  });
}
function installFromCatalogue(id, actor) {
  var entry = catById[id];
  if (!entry) return Promise.reject(new Error('not in the catalogue: ' + id));
  var p = entry.install === 'code' ? fetchCode(entry) : Promise.resolve(null);
  return p.then(function (code) {
    installs.records[id] = makeRecord(entry, code, 'catalogue');
    installs.removed = installs.removed.filter(function (x) { return x !== id; });
    saveInstalls();
    if (actor) trailAdd(actor, 'install', id + ' v' + entry.version + (code ? ' (' + code.length + ' bytes of code stored)' : ' (link)'));
    rebuildApps();
    return { id: id, version: entry.version };
  });
}
function uninstall(id) {
  if (!installs.records[id]) throw new Error('not installed: ' + id);
  closeApp(id);
  delete installs.records[id];
  if (catById[id] && catById[id].preinstalled && installs.removed.indexOf(id) === -1) installs.removed.push(id);
  saveInstalls();
  rebuildApps();
  return { id: id };
}
/* Boot sync: preinstall missing catalogue apps, refresh catalogue records whose
   version moved, never touch imported records. */
function syncCatalogue() {
  var jobs = [];
  CATALOGUE.forEach(function (e) {
    var rec = installs.records[e.id];
    var stale = rec && rec.source === 'catalogue' && (rec.version !== e.version || JSON.stringify(rec.entry) !== JSON.stringify(e));
    var missing = !rec && e.preinstalled && installs.removed.indexOf(e.id) === -1;
    if (!stale && !missing) return;
    if (stale && e.install === 'link' && rec.version === e.version) {
      installs.records[e.id] = makeRecord(e, null, 'catalogue'); return; // metadata-only refresh
    }
    var job = installFromCatalogue(e.id, null).then(function () {
      trailAdd('system', stale ? 'update' : 'install', e.id + ' v' + e.version);
    }, function (err) { trailAdd('system', 'install-failed', e.id + ': ' + err.message); });
    pendingInstalls[e.id] = job;
    job.then(function () {
      if (pendingInstalls[e.id] === job) delete pendingInstalls[e.id];
    });
    jobs.push(job);
  });
  Object.keys(installs.records).forEach(function (id) {
    var errs = validRecord(installs.records[id]);
    if (errs.length) { trailAdd('system', 'record-invalid', id + ': ' + errs.join('; ') + ' (removed)'); delete installs.records[id]; }
  });
  saveInstalls();
  return Promise.all(jobs);
}
function rebuildApps() {
  APPS = Object.keys(installs.records).map(function (id) {
    var a = normaliseApp(installs.records[id].entry);
    a.source = installs.records[id].source;
    return a;
  });
  // Catalogue order first, then imported extras.
  var order = CATALOGUE.map(function (e) { return e.id; });
  APPS.sort(function (a, b) {
    var ia = order.indexOf(a.id), ib = order.indexOf(b.id);
    return (ia === -1 ? 1e6 : ia) - (ib === -1 ? 1e6 : ib);
  });
  byId = {};
  APPS.forEach(function (a) { byId[a.id] = a; });
  Object.keys(openWins).forEach(function (id) { if (!byId[id]) closeApp(id); });
  renderPrograms();
  if (floor && floor.update) floor.update(APPS);
}
function storeList() {
  var cat = CATALOGUE.map(function (e) {
    var r = installs.records[e.id];
    return { id: e.id, name: e.name, icon: e.icon || '', category: e.category || '', description: e.description || '',
      version: e.version, install: e.install, launch: e.launch || 'auto', capabilities: e.capabilities || [], hidden: !!e.hidden,
      installed: !!r, installedVersion: r ? r.version : null, source: r ? r.source : null };
  });
  var extra = Object.keys(installs.records).filter(function (id) { return !catById[id]; }).map(function (id) {
    var r = installs.records[id], e = r.entry;
    return { id: id, name: e.name, icon: e.icon || '', category: e.category || '', description: e.description || '',
      version: r.version, install: e.install, launch: e.launch || 'auto', capabilities: e.capabilities || [], hidden: !!e.hidden,
      installed: true, installedVersion: r.version, source: r.source, orphan: r.source === 'catalogue' };
  });
  return { catalogue: cat, extra: extra };
}
function exportBundle() {
  var recs = Object.keys(installs.records).map(function (id) { return installs.records[id]; });
  var bundle = { schema: CONTRACT.bundle.schema, exportedAt: new Date().toISOString(), records: recs };
  var text = JSON.stringify(bundle, null, 2);
  var a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = 'airis-apps-' + new Date().toISOString().slice(0, 10) + '.json';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 5000);
  return { count: recs.length, bytes: text.length, file: a.download };
}
function importBundle(text) {
  var b;
  try { b = JSON.parse(text); } catch (e) { throw new Error('not JSON: ' + e.message); }
  if (!b || b.schema !== CONTRACT.bundle.schema || !Array.isArray(b.records)) throw new Error('not an ' + CONTRACT.bundle.schema + ' bundle');
  var imported = [], unchanged = [], skipped = [], queued = [], refresh = [];
  b.records.forEach(function (r) {
    if (r && r.schema === 'airis.workspace/1') {
      queued.push(r.ws);
      fsLib().then(function (fs) { return fs.importWorkspace(r, {}); }).then(function (res) {
        fsTrail('system', 'fs.import', r.ws, '', res);
      }, function (err) { trailAdd('system', 'fs.import', r.ws + ': → ' + err.message); });
      return;
    }
    var errs = validRecord(r);
    if (errs.length) { skipped.push({ id: r && r.id, reason: errs.join('; ') }); return; }
    var cur = installs.records[r.id];
    var catEntry = catById[r.id];
    var source = r.source === 'catalogue' && catEntry ? 'catalogue' : 'import';
    // Identical to what is installed: leave it alone (keeps catalogue updates flowing),
    // except a catalogue-sourced record adopting the catalogue source.
    if (cur && cur.version === r.version && cur.code === (r.code == null ? null : r.code) &&
        JSON.stringify(cur.entry) === JSON.stringify(r.entry) && cur.source === source) {
      unchanged.push(r.id); return;
    }
    var rec = makeRecord(r.entry, r.code, source);
    rec.version = r.version || r.entry.version;
    installs.records[r.id] = rec;
    installs.removed = installs.removed.filter(function (x) { return x !== r.id; });
    imported.push(r.id);
    if (source === 'catalogue' && String(rec.version) !== String(catEntry.version)) refresh.push(r.id);
  });
  imported.forEach(closeApp);   // a replaced app restarts from its new record
  if (!saveInstalls()) throw new Error('browser storage is full or blocked');
  rebuildApps();
  var jobs = [];
  refresh.forEach(function (id) {
    var job = installFromCatalogue(id, null).then(function () {
      trailAdd('system', 'update', id + ' v' + catById[id].version);
    }, function (err) {
      trailAdd('system', 'install-failed', id + ': ' + err.message);
    });
    pendingInstalls[id] = job;
    job.then(function () { if (pendingInstalls[id] === job) delete pendingInstalls[id]; });
    jobs.push(job);
  });
  var result = { imported: imported, unchanged: unchanged, skipped: skipped, queued: queued };
  return jobs.length ? Promise.all(jobs).then(function () { return result; }) : result;
}

/* ── state: the whole OS as plain data (no secret values, ever) ─────── */
function secretNames(id) {
  var out = [], pre = 'airis.secret.' + id + '.';
  try { for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf(pre) === 0) out.push(k.slice(pre.length)); } } catch (e) {}
  return out;
}
function stateDock() {
  var st = scrapHost ? dockStatus(scrapHost) : null;
  return { host: scrapHost, dockedHost: scrapDockedHost, path: hostDocs[scrapHost] || null,
    open: !!(st && st.open), shown: !!(st && st.shown),
    workspace: st ? st.workspace : 'collapsed', view: st ? st.view : null };
}
function state() {
  var focused = focusedWinId();
  var on = slopeOn();
  var dims = slopeDims();
  var placed = dims.width && dims.height ? S.layoutSlope(slope, dims) : {};
  var slopeWins = {};
  Object.keys(slope.wins).forEach(function (id) {
    var w = slope.wins[id], p = placed[id];
    slopeWins[id] = {
      where: w.where,
      r: { x: w.r.x, y: w.r.y, w: w.r.w, h: w.r.h },
      want: w.want,
      mode: p ? p.mode : (w.want === 0 && w.where !== 'flat' ? 'dock' : w.where === 'flat' ? 'flat' : 'slope')
    };
  });
  return {
    contract: CONTRACT ? CONTRACT.contract : null,
    theme: document.documentElement.getAttribute('data-theme'),
    layout: isPhone() ? 'phone' : 'desktop',
    view: osEl.hidden ? 'terminal' : 'os',
    dock: stateDock(),
    apps: APPS.map(function (a) {
      var w = openWins[a.id];
      var minimised = false;
      if (w) minimised = on ? !!(placed[a.id] && placed[a.id].mode === 'dock') : w.classList.contains('min');
      return { id: a.id, name: a.name, description: a.description || '', version: a.version, source: a.source, launch: a.launch, hidden: !!a.hidden,
        capabilities: a.capabilities || [], open: !!w, minimised: minimised,
        secrets: secretNames(a.id) };
    }),
    notInstalled: CATALOGUE.filter(function (e) { return !installs.records[e.id]; }).map(function (e) { return e.id; }),
    windows: {
      open: focusOrder.filter(function (id) { return !!openWins[id]; }),
      focused: focused,
      dock: stateDock(),
      slope: {
        on: on,
        full: slope.full,
        sides: { L: slope.sides.L.slice(), R: slope.sides.R.slice() },
        wins: slopeWins
      }
    },
    actions: Object.keys(CONTRACT.actions.list),
    agentActions: Object.keys(CONTRACT.actions.list).filter(function (k) { return CONTRACT.actions.list[k].agent; }),
    trail: trail.slice(-40)
  };
}

/* ── the action registry ─────────────────────────────────────────────── */
var RESIZE_EDGES = { n: true, s: true, e: true, w: true, ne: true, nw: true, se: true, sw: true };
var STRETCH_EDGES = { n: true, s: true, e: true, w: true };
var ACTIONS = {
  open: function (a) {
    if (a.id === 'programs') throw new Error('Program Manager is always on the desktop');
    if (!byId[a.id] && !pendingInstalls[a.id]) throw new Error('no such installed app: ' + a.id);
    var res = openApp(a.id);
    if (res && typeof res.then === 'function') {
      return res.then(function (v) { return typeof v === 'string' ? v : 'open'; });
    }
    return res || 'open';
  },
  close: function (a) {
    if (a.id === 'programs') throw new Error('Program Manager is not closed');
    need(a.id);
    closeApp(a.id);
    return 'closed';
  },
  focus: function (a) {
    if (a.id === 'programs') {
      requireSlope();
      if (!slope.wins.programs) throw new Error('Program Manager is not on the slope');
      focusWin('programs');
      return 'focused';
    }
    need(a.id);
    if (!openWins[a.id]) {
      var opened = openApp(a.id);
      if (opened && typeof opened.then === 'function') {
        return opened.then(function (v) { return typeof v === 'string' ? v : 'opened'; });
      }
      return opened || 'opened';
    }
    if (!slopeOn()) openWins[a.id].classList.remove('min');
    focusWin(a.id);
    return 'focused';
  },
  minimise: function (a) {
    needWin(a.id);
    endSplitForHost(a.id);
    if (slopeOn()) { commitSlope(S.minimise(slope, a.id), a.id); return 'minimised'; }
    openWins[a.id].classList.add('min');
    saveWins();
    return 'minimised';
  },
  maximise: function (a) {
    needWin(a.id);
    if (isPhone()) return 'phone: the focus window is already full';
    endSplitForHost(a.id);
    if (slopeOn()) { commitSlope(S.toggleMax(slope, a.id), a.id); return 'maximised'; }
    return 'maximised';
  },
  send: function (a) {
    requireSlope();
    needWin(a.id);
    if (a.side !== undefined && a.side !== null && a.side !== 'L' && a.side !== 'R') throw new Error("side must be 'L' or 'R'");
    endSplitForHost(a.id);
    var next = S.sendWindow(slope, a.id, a.side == null ? undefined : a.side, a.icon ? 0 : 1);
    commitSlope(next, a.id);
    return 'sent';
  },
  half: function (a) {
    requireSlope();
    needWin(a.id);
    if (a.half !== 'top' && a.half !== 'bottom') throw new Error('half must be top or bottom');
    if (isPhone()) return 'phone: halves are desktop-only';
    endSplitForHost(a.id);
    commitSlope(S.takeHalf(slope, a.id, a.half), a.id);
    return 'halved';
  },
  tile: function () {
    requireSlope();
    if (isPhone()) return 'phone: tiling is desktop-only';
    var others = S.flatIds(slope).some(function (id) { return id !== 'programs'; });
    var next = others && slope.wins.programs && slope.wins.programs.where === 'flat'
      ? S.minimise(slope, 'programs') : slope;
    next = S.tileFlat(next);
    var flat = S.flatIds(next);
    var front = flat.length ? flat[flat.length - 1] : focusedWinId();
    commitSlope(next, front);
    return 'tiled';
  },
  clear: function () {
    requireSlope();
    var flat = S.flatIds(slope);
    var front = null;
    for (var i = flat.length - 1; i >= 0; i--) {
      if (flat[i] !== 'programs') { front = flat[i]; break; }
    }
    if (!front) return 'cleared';
    var next = slope;
    if (slope.wins.programs && slope.wins.programs.where === 'flat') next = S.minimise(next, 'programs');
    next = S.shuntOthers(next, front);
    commitSlope(next, front);
    return 'cleared';
  },
  full: function (a) {
    requireSlope();
    if (a.id === 'programs') throw new Error('Program Manager is not full screen');
    needWin(a.id);
    if (isPhone()) return 'phone: the focus window is already full';
    endSplitForHost(a.id);
    commitSlope(S.toggleFull(slope, a.id), a.id);
    return slope.full === a.id ? 'full' : 'restored';
  },
  shunt: function (a) {
    requireSlope();
    needWin(a.id);
    endSplitForHost(a.id);
    commitSlope(S.shuntOthers(slope, a.id), a.id);
    return 'shunted';
  },
  place: function (a) {
    requireSlope();
    needWin(a.id);
    if (typeof a.x !== 'number' || !Number.isFinite(a.x)) throw new Error('x must be a finite number');
    if (typeof a.y !== 'number' || !Number.isFinite(a.y)) throw new Error('y must be a finite number');
    var dims = slopeDims();
    if (isPhone()) {
      var before = slope.wins[a.id];
      var from = before && (before.where === 'L' || before.where === 'R') ? before.where : undefined;
      var placed = S.dropWindow(S.liftWindow(slope, a.id), a.id, a.x * dims.width, a.y * dims.height, dims, !!a.icon);
      if (placed.wins[a.id] && placed.wins[a.id].where === 'flat') {
        placed = S.phoneFocus(placed, a.id, from);
        commitSlope(placed, a.id);
        springToCentre();
        return 'placed';
      }
      commitSlope(placed, a.id);
      viewStartHold();
      return 'placed';
    }
    endSplitForHost(a.id);
    var next = S.dropWindow(S.liftWindow(slope, a.id), a.id, a.x * dims.width, a.y * dims.height, dims, !!a.icon);
    commitSlope(next, a.id);
    return 'placed';
  },
  resize: function (a) {
    requireSlope();
    needWin(a.id);
    if (!RESIZE_EDGES[a.edge]) throw new Error('edge must be n, s, e, w, ne, nw, se or sw');
    if (typeof a.dx !== 'number' || !Number.isFinite(a.dx)) throw new Error('dx must be a finite number');
    if (typeof a.dy !== 'number' || !Number.isFinite(a.dy)) throw new Error('dy must be a finite number');
    endSplitForHost(a.id);
    commitSlope(resizeSlopeWindow(slope, a.id, a.edge, a.dx, a.dy, slopeDims()), a.id);
    return 'resized';
  },
  stretch: function (a) {
    requireSlope();
    needWin(a.id);
    if (!STRETCH_EDGES[a.edge]) throw new Error('edge must be n, s, e or w');
    endSplitForHost(a.id);
    commitSlope(S.stretchWindow(slope, a.id, a.edge, slopeDims()), a.id);
    return 'stretched';
  },
  theme: function (a) { if (a.value !== 'dark' && a.value !== 'light') throw new Error('value must be dark or light'); setTheme(a.value); return a.value; },
  note: function (a) { return String(a.text || '').slice(0, 240); },
  install: function (a) { return installFromCatalogue(a.id, null); },
  uninstall: function (a) { return uninstall(a.id); },
  grant: function (a) { need(a.id); fsGrant(a.ws, a.id); return 'granted'; },
  revoke: function (a) { need(a.id); fsRevoke(a.ws, a.id); return 'revoked'; },
  'export': function () { return exportBundle(); },
  'import': function (a) { return importBundle(String(a.text || '')); },
  terminal: function () { floor.show(); return 'terminal'; },
  trail: function () { toggleTrail(); return trailEl && !trailEl.hidden ? 'shown' : 'hidden'; },
  diagnostic: function () { if (!window.airisDiagnostic) throw new Error('Diagnostic is unavailable'); window.airisDiagnostic.open(); return 'shown'; },
  scrapbook: function (a) {
    var open = a.open !== false;
    var host = a.id || a.host;
    if (!open) {
      var oldHost = host || scrapHost || scrapDockedHost || focusedWinId();
      var hideHost = host || scrapHost || scrapDockedHost || focusedWinId();
      scrapView = null;
      recordScrapChoice(hideHost, false);
      if (openWins[DOCK_APP] && scrapDockedHost) closeDockWindowInternal(false);
      scrapHost = scrapeTargetAfterHide(hideHost);
      dockScrapSent = '';
      repaintDock();
      return dockStatus(host || oldHost);
    }
    if (!host) host = focusedWinId();
    if (!host || host === DOCK_APP) host = scrapHost;
    if (!host || !openWins[host]) throw new Error('no document host window');
    if (!Object.prototype.hasOwnProperty.call(hostDocs, host)) throw new Error('window has no document open');
    recordScrapChoice(host, true);
    scrapHost = host;
    scrapDockedHost = scrapDockedHost || null;
    dockScrapSent = '';
    repaintDock();
    return dockStatus(host);
  }
};
function scrapeTargetAfterHide(host) {
  if (host && openWins[host] && Object.prototype.hasOwnProperty.call(hostDocs, host)) return host;
  return null;
}
function need(id) { if (!byId[id]) throw new Error('no such installed app: ' + id); }
function needWin(id) {
  if (id === 'programs') {
    requireSlope();
    if (!slope.wins.programs) throw new Error('Program Manager is not on the slope');
    return;
  }
  need(id);
  if (!openWins[id]) throw new Error('window is not open: ' + id);
}
function requireSlope() {
  if (!slopeOn()) throw new Error('needs the wide desktop');
}
function summarise(name, args) {
  if (!args) return '';
  if (name === 'import') return (String(args.text || '').length) + ' bytes';
  if (name === 'note') return String(args.text || '');
  return Object.keys(args).map(function (k) { return k + '=' + (typeof args[k] === 'string' ? args[k] : JSON.stringify(args[k])); }).join(' ');
}
/* act(name, args, actor) -> Promise<result>. The one way anything changes. */
function act(name, args, actor) {
  args = args && typeof args === 'object' ? args : {};
  actor = actor || 'console';
  var spec = CONTRACT && CONTRACT.actions.list[name];
  if (!spec || !ACTIONS[name]) { trailAdd(actor, name, 'refused: unknown action'); return Promise.reject(new Error('unknown action: ' + name)); }
  if (actor.indexOf('agent') === 0 && !spec.agent) { trailAdd(actor, name, 'refused: not allowed for agents'); return Promise.reject(new Error(name + ' is not available to agents')); }
  return Promise.resolve().then(function () { return ACTIONS[name](args); }).then(function (res) {
    trailAdd(actor, name, summarise(name, args));
    return res;
  }, function (err) {
    trailAdd(actor, name, summarise(name, args) + ' → error: ' + err.message);
    throw err;
  });
}

/* ── the bridge: app frames ⇄ shell, capability-checked ─────────────── */
var streams = {};   // appId + ':' + re -> AbortController
var watches = Object.create(null), runLocks = Object.create(null), fsPromise, fsWatching = false;
function fsLib() {
  if (!fsPromise) fsPromise = import('./lib/fs.js').then(function (lib) { return lib.openFs(); });
  return fsPromise;
}
function validWorkspace(ws) {
  if (typeof ws !== 'string' || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(ws)) throw new Error('invalid workspace');
  return ws;
}
function fsGrants() {
  var grants;
  try { grants = JSON.parse(localStorage.getItem('airis.fs.grants.v1') || '{}'); } catch (e) { grants = {}; }
  return grants && typeof grants === 'object' && !Array.isArray(grants) ? grants : {};
}
function fsGranted(ws, id) {
  var grants = fsGrants();
  return Array.isArray(grants[ws]) && grants[ws].indexOf(id) !== -1;
}
function fsGrant(ws, id) {
  validWorkspace(ws);
  var grants = fsGrants(), ids = Array.isArray(grants[ws]) ? grants[ws] : [];
  if (ids.indexOf(id) === -1) ids.push(id);
  grants[ws] = ids;
  localStorage.setItem('airis.fs.grants.v1', JSON.stringify(grants));
}
function fsRevoke(ws, id) {
  validWorkspace(ws);
  var grants = fsGrants(), ids = Array.isArray(grants[ws]) ? grants[ws] : [];
  grants[ws] = ids.filter(function (x) { return x !== id; });
  localStorage.setItem('airis.fs.grants.v1', JSON.stringify(grants));
  if (watches[id]) watches[id] = watches[id].filter(function (w) { return w.ws !== ws; });
}
function fsRequire(ws, id) { if (!fsGranted(ws, id)) throw new Error('workspace not granted: ' + ws); }
function fsActor(id, a) { return (a.actor === 'agent' ? 'agent:' : 'app:') + id; }
function fsContext(id, a) {
  var ctx = { actor: fsActor(id, a) };
  if (a.runId !== undefined) ctx.runId = a.runId;
  if (a.callId !== undefined) ctx.callId = a.callId;
  return ctx;
}
function fsTrail(actor, op, ws, path, res) {
  var detail = 'ok';
  if (res && res.ok === false) {
    detail = res.error === 'quota' ? 'refused: quota (storage full)' : res.error;
    if (res.error === 'conflict' && res.current != null) detail += ' (current v' + res.current + (res.actor ? ' by ' + res.actor : '') + ')';
  } else if (res && res.deleted) detail = 'deleted';
  else if (res && res.ver != null) detail = 'v' + res.ver;
  else if (res && Array.isArray(res.restored)) detail = 'restored ' + res.restored.length + ' file(s)';
  trailAdd(actor, op, ws + ':' + (path || '') + ' → ' + detail);
  return res;
}
function fsRefusal(id, a, op, fn) {
  return Promise.resolve().then(fn).catch(function (err) {
    var quota = err && (err.name === 'QuotaExceededError' || (typeof DOMException !== 'undefined' && err instanceof DOMException && err.code === 22));
    trailAdd(op === 'fs.lock' || op === 'fs.unlock' ? 'app:' + id : fsActor(id, a), op, (a.ws || a.as || '') + ':' + (a.path || a.to || a.from || '') + ' → refused: ' + (quota ? 'quota (storage full)' : (err && (err.message || err.name)) || String(err)));
    throw err;
  });
}
function fsCall(id, a, op, method, mutation) {
  var call = function () {
    fsRequire(a.ws, id);
    return fsLib().then(function (fs) { return fs[method](a, fsContext(id, a)); }).then(function (res) {
      return mutation ? fsTrail(fsActor(id, a), op, a.ws, res.path || a.path || a.to || '', res) : res;
    });
  };
  return mutation ? fsRefusal(id, a, op, call) : Promise.resolve().then(call);
}
/* ── test harness: workspace files run here, never as apps ── */
var harnesses = new Map();  // owner app id -> { el, frame, ws, path, ver }
var harnessPending = new Map();
function harnessRules() { return CONTRACT.devEnvironment; }
function harnessPathOk(ws, path) {
  var rules = harnessRules();
  if (ws !== rules.workspace || typeof path !== 'string' || path.indexOf(rules.dir + '/') !== 0) return false;
  var name = path.slice(rules.dir.length + 1);
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name) && name.indexOf('..') === -1 &&
    name.indexOf('.') !== -1 && rules.runExtensions.indexOf(name.split('.').pop().toLowerCase()) !== -1;
}
function harnessClose(ownerId) {
  harnessPending.delete(ownerId);
  var h = harnesses.get(ownerId);
  if (!h) return false;
  clearRunFrame(h.frame);
  h.el.remove();
  var owner = openWins[ownerId];
  if (owner) owner.classList.remove('has-harness');
  harnesses.delete(ownerId);
  syncDock();
  return true;
}
function harnessForSource(src) {
  var found = null;
  harnesses.forEach(function (h, ownerId) {
    if (src && h.frame.contentWindow === src) found = h;
  });
  return found;
}
function harnessRun(ownerId, ws, path, reload) {
  return Promise.resolve().then(function () {
    var owner = openWins[ownerId], generation = frameGen[ownerId];
    if (!owner) throw new Error('owner window is not open');
    fsRequire(ws, ownerId);
    if (!harnessPathOk(ws, path)) throw new Error('invalid test harness file path');
    var token = {};
    harnessPending.set(ownerId, token);
    return fsLib().then(function (fs) { return fs.read({ ws: ws, path: path }); }).then(function (file) {
      if (harnessPending.get(ownerId) !== token || openWins[ownerId] !== owner || frameGen[ownerId] !== generation) throw new Error('test harness run cancelled');
      fsRequire(ws, ownerId);
      if (!file || typeof file.content !== 'string') throw new Error('test harness file is missing or not text');
      var h = harnesses.get(ownerId);
      if (reload && (!h || h.ws !== ws || h.path !== path)) throw new Error('test harness was closed or changed');
      if (!h) {
        var section = document.createElement('section');
        section.className = 'harness';
        var header = document.createElement('header');
        var heading = document.createElement('strong');
        heading.textContent = 'Test harness — not an app';
        var label = document.createElement('span');
        label.className = 'harness-label';
        var reloadButton = document.createElement('button');
        reloadButton.textContent = 'Reload';
        var closeButton = document.createElement('button');
        closeButton.textContent = '×';
        closeButton.setAttribute('aria-label', 'Close test harness');
        header.append(heading, label, reloadButton, closeButton);
        section.appendChild(header);
        h = { el: section, frame: null, ws: ws, path: path, ver: file.ver, label: label, ownerId: ownerId };
        reloadButton.addEventListener('click', function () {
          harnessRun(ownerId, h.ws, h.path, true).catch(function (err) {
            trailAdd('app:' + ownerId, 'harness.reload', 'refused: ' + err.message);
            label.textContent = h.ws + ':' + h.path + ' v' + h.ver + ' — ' + err.message;
          });
        });
        closeButton.addEventListener('click', function () { harnessClose(ownerId); });
        owner.appendChild(section); // owner's iframe remains the first iframe
        owner.classList.add('has-harness');
        harnesses.set(ownerId, h);
        syncDock();
      }
      var frame = sandboxFrame('Test harness: ' + path, file.content);
      if (h.frame) { clearRunFrame(h.frame); h.frame.replaceWith(frame); } else h.el.appendChild(frame);
      h.frame = frame; h.ws = ws; h.path = path; h.ver = file.ver;
      h.label.textContent = ws + ':' + path + ' v' + file.ver;
      trailAdd('app:' + ownerId, reload ? 'harness.reload' : 'harness.run', ws + ':' + path + ' v' + file.ver);
      return { ok: true, ws: ws, path: path, ver: file.ver };
    }).finally(function () { if (harnessPending.get(ownerId) === token) harnessPending.delete(ownerId); });
  }).catch(function (err) { throw new Error('test harness: ' + (err && err.message || String(err))); });
}
/* ── end test harness ── */

function fsChanges(event) {
  Object.keys(watches).forEach(function (id) {
    var win = openWins[id], fr = win && win.querySelector('iframe');
    if (!fr || !fr.contentWindow || !fsGranted(event.ws, id)) return;
    if (watches[id].some(function (w) {
      return w.ws === event.ws && (!w.path || event.path === w.path || event.path.indexOf(w.path + '/') === 0);
    })) reply(fr.contentWindow, { event: 'fs', ws: event.ws, path: event.path, ver: event.ver, actor: event.actor });
  });
}
function fsImport(fs, id, a) {
  if (a.blob !== undefined) return fs.importWorkspace(a.blob, { as: a.as }).then(function (res) {
    if (res.ok) fsGrant(res.ws, id);
    fsTrail(fsActor(id, a), 'fs.import', res.ws || a.as || '', '', res);
    return [res];
  });
  var bundle = JSON.parse(a.text), records;
  if (bundle && bundle.schema === 'airis.workspace/1') records = [bundle];
  else if (bundle && bundle.schema === 'airis.bundle/1' && Array.isArray(bundle.records)) {
    records = bundle.records.filter(function (r) { return r && r.schema === 'airis.workspace/1'; });
  } else throw new Error('not a workspace or bundle');
  var results = [];
  return records.reduce(function (p, record) {
    return p.then(function () { return fs.importWorkspace(record, { as: a.as }); }).then(function (res) {
      if (res.ok) fsGrant(res.ws, id);
      fsTrail(fsActor(id, a), 'fs.import', res.ws || a.as || record.ws, '', res);
      results.push(res);
    });
  }, Promise.resolve()).then(function () { return results; });
}
function broadcast(msg, cap) {
  msg.airis = 1;
  Object.keys(openWins).forEach(function (id) {
    var app = byId[id], fr = openWins[id].querySelector('iframe');
    if (!fr || !fr.contentWindow || !app) return;
    if (cap && (app.capabilities || []).indexOf(cap) === -1) return;
    postToWindow(fr.contentWindow, msg);
  });
}
function abortStreamsFor(id) {
  Object.keys(streams).forEach(function (k) { if (k.indexOf(id + ':') === 0) { try { streams[k].abort(); } catch (e) {} delete streams[k]; } });
}
function appIdForSource(src) {
  var ids = Object.keys(openWins);
  for (var i = 0; i < ids.length; i++) {
    var fr = openWins[ids[i]].querySelector('iframe');
    if (fr && fr.contentWindow === src) return frameIds.get(fr) || null;
  }
  return null;
}
function storageKey(id, k) {
  if (typeof k !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(k)) throw new Error('bad key');
  return 'airis.app.' + id + '.' + k;
}
function secretKey(id, k) {
  if (typeof k !== 'string' || !/^[A-Za-z0-9._-]{1,40}$/.test(k)) throw new Error('bad secret name');
  return 'airis.secret.' + id + '.' + k;
}
function secretOrigin(v) {
  try { var u = new URL(String(v).trim()); if (!/^https?:$/.test(u.protocol)) return null; return u.origin; } catch (e) { return null; }
}
function secretDecode(raw) {
  if (raw == null) return null;
  try {
    var o = JSON.parse(raw);
    if (o && typeof o.value === 'string' && typeof o.origin === 'string') {
      var norm = secretOrigin(o.origin);
      if (norm) return { value: o.value, origin: norm };
    }
  } catch (e) {}
  if (typeof raw === 'string' && raw) return { value: raw, origin: null, unbound: true };
  return null;
}
function netUrl(u) {
  var url = new URL(String(u), location.href);
  if (!/^https?:$/.test(url.protocol)) throw new Error('only http(s) urls');
  if (url.username || url.password) throw new Error('no credentials in urls');
  return url;
}

/* ── shell-carried drag ───────────────────────────────────────────────
   HTML5 DnD is never delivered between opaque-origin sandboxed iframes,
   so an app asks the shell to carry its drag and the shell hit-tests
   accepting windows with elementsFromPoint while frames are click-through. */
var dragState = null;
var dragAccepts = Object.create(null);
var DRAG_MAX_BYTES = 3 * 1024 * 1024;
var DRAG_IDLE_MS = 60000;
var dragZoneLast = null;
/* The drag zone is open when the Scrapbook window is visible (docked and
   shown, or standalone flat) and has declared non-empty drag.accept types. */
function dragZoneOpen() {
  var list = dragAccepts[DOCK_APP];
  if (!openWins[DOCK_APP] || !Array.isArray(list) || !list.length) return false;
  if (scrapDockedHost) {
    var st = dockStatus(scrapDockedHost);
    return !!(st && st.open && st.shown && st.host === scrapDockedHost);
  }
  var w = slope.wins[DOCK_APP];
  if (!w || w.where !== 'flat') return false;
  if (slope.full && slope.full !== DOCK_APP) return false;
  var el = openWins[DOCK_APP];
  if (el && (el.classList.contains('dock-hidden') || el.classList.contains('dock-tucked') || el.style.visibility === 'hidden')) return false;
  return true;
}
function updateDragZone() {
  var open = dragZoneOpen();
  if (dragZoneLast === open) return;
  dragZoneLast = open;
  broadcast({ event: 'dragzone', open: open }, null);
}
function dragBytes(data) {
  var enc = typeof TextEncoder === 'function' ? new TextEncoder() : null;
  var total = 0;
  Object.keys(data).forEach(function (k) {
    var s = String(data[k]);
    total += enc ? enc.encode(s).length : unescape(encodeURIComponent(s)).length;
    total += k.length;
  });
  return total;
}
function dragFrameOf(id) {
  var el = openWins[id];
  return el ? el.querySelector('iframe') : null;
}
function dragSourcePoint(id, x, y) {
  var fr = dragFrameOf(id);
  if (!fr) return null;
  var rect = fr.getBoundingClientRect();
  var sx = fr.offsetWidth ? rect.width / fr.offsetWidth : 1;
  var sy = fr.offsetHeight ? rect.height / fr.offsetHeight : 1;
  if (!sx) sx = 1;
  if (!sy) sy = 1;
  return { x: rect.left + x * sx, y: rect.top + y * sy };
}
function dragTargetPoint(id, x, y) {
  var fr = dragFrameOf(id);
  if (!fr) return { x: x, y: y };
  var rect = fr.getBoundingClientRect();
  var sx = fr.offsetWidth ? rect.width / fr.offsetWidth : 1;
  var sy = fr.offsetHeight ? rect.height / fr.offsetHeight : 1;
  if (!sx) sx = 1;
  if (!sy) sy = 1;
  return { x: (x - rect.left) / sx, y: (y - rect.top) / sy };
}
function dragAcceptsTypes(id, types) {
  var list = dragAccepts[id];
  if (!Array.isArray(list) || !list.length) return false;
  for (var i = 0; i < types.length; i++) {
    if (list.indexOf(types[i]) !== -1) return true;
  }
  return false;
}
function dragHitTest(x, y, types) {
  var els = [];
  try { els = document.elementsFromPoint(x, y) || []; } catch (e) { els = []; }
  var winEl = null;
  for (var i = 0; i < els.length; i++) {
    var el = els[i];
    if (!el) continue;
    if (dragState && dragState.ghost && (el === dragState.ghost || (dragState.ghost.contains && dragState.ghost.contains(el)))) continue;
    if (el.closest) {
      var w = el.closest('.window[data-app-id]');
      if (w) { winEl = w; break; }
    }
  }
  if (!winEl) return null;
  var id = winEl.getAttribute('data-app-id');
  if (!id || !openWins[id] || openWins[id] !== winEl) return null;
  if (!dragFrameOf(id)) return null;
  if (!dragAcceptsTypes(id, types)) return null;
  return id;
}
function dragGhostMove(x, y) {
  if (!dragState || !dragState.ghost) return;
  dragState.ghost.style.transform = 'translate(' + Math.round(x + 12) + 'px,' + Math.round(y + 12) + 'px)';
}
function dragIdleReset() {
  if (!dragState) return;
  clearTimeout(dragState.idleTimer);
  dragState.idleTimer = setTimeout(function () {
    if (dragState) dragFinish(false);
  }, DRAG_IDLE_MS);
}
function dragSendToTarget(id, phase, x, y, extra) {
  if (!dragState) return;
  var fr = dragFrameOf(id);
  if (!fr || !fr.contentWindow) return;
  var pt = dragTargetPoint(id, x, y);
  var msg = { airis: 1, event: 'drag', phase: phase, x: pt.x, y: pt.y, types: dragState.types.slice(), from: dragState.from };
  if (extra) Object.keys(extra).forEach(function (k) { msg[k] = extra[k]; });
  postToWindow(fr.contentWindow, msg);
}
function dragScheduleOver() {
  if (!dragState || dragState.raf) return;
  dragState.raf = requestAnimationFrame(function () {
    if (!dragState) return;
    dragState.raf = 0;
    dragUpdateOver();
  });
}
function dragUpdateOver() {
  if (!dragState) return;
  var x = dragState.x, y = dragState.y;
  var target = dragHitTest(x, y, dragState.types);
  var prev = dragState.target;
  if (prev && prev !== target) dragSendToTarget(prev, 'leave', x, y);
  dragState.target = target;
  if (target) dragSendToTarget(target, 'over', x, y);
}
function dragMoveTo(x, y) {
  if (!dragState) return;
  if (x === dragState.x && y === dragState.y) return;
  dragState.x = x;
  dragState.y = y;
  dragGhostMove(x, y);
  dragIdleReset();
  dragScheduleOver();
}
function restoreDragDock() {
  if (!dragRevealDock) return;
  dragRevealDock = false;
  if (openWins[DOCK_APP]) syncDock();
}
function dragTeardown() {
  if (!dragState) return null;
  var d = dragState;
  if (d.raf) { try { cancelAnimationFrame(d.raf); } catch (e) {} d.raf = 0; }
  clearTimeout(d.idleTimer);
  dragState = null;
  if (wins) wins.removeAttribute('data-app-drag');
  if (d.ghost && d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
  restoreDragDock();
  return d;
}
function dragAbort() {
  dragTeardown();
}
function dragFinish(drop, x, y) {
  if (!dragState) return false;
  var d = dragState;
  if (typeof x === 'number' && isFinite(x)) d.x = x;
  if (typeof y === 'number' && isFinite(y)) d.y = y;
  if (d.raf) { try { cancelAnimationFrame(d.raf); } catch (e) {} d.raf = 0; }
  var targetId = drop ? dragHitTest(d.x, d.y, d.types) : null;
  if (d.target && d.target !== targetId) dragSendToTarget(d.target, 'leave', d.x, d.y);
  var targetFr = targetId ? dragFrameOf(targetId) : null;
  if (targetId && (!targetFr || !targetFr.contentWindow)) targetId = null;
  var dropMsg = null;
  if (targetId) {
    var pt = dragTargetPoint(targetId, d.x, d.y);
    dropMsg = {
      airis: 1, event: 'drag', phase: 'drop', x: pt.x, y: pt.y,
      types: d.types.slice(), from: d.from, data: d.data, self: targetId === d.from
    };
  }
  clearTimeout(d.idleTimer);
  dragState = null;
  if (wins) wins.removeAttribute('data-app-drag');
  if (d.ghost && d.ghost.parentNode) d.ghost.parentNode.removeChild(d.ghost);
  if (dropMsg && targetFr && targetFr.contentWindow) postToWindow(targetFr.contentWindow, dropMsg);
  var sourceFr = dragFrameOf(d.from);
  if (sourceFr && sourceFr.contentWindow) {
    postToWindow(sourceFr.contentWindow, { airis: 1, event: 'drag', phase: 'end', dropped: !!targetId });
  }
  if (targetId) {
    trailAdd('app:' + d.from, 'drag.drop', d.from + ' -> ' + targetId + ' (' + d.types.join(', ') + ')');
  }
  restoreDragDock();
  return true;
}
function dragStart(id, a) {
  if (dragState) throw new Error('another drag is active');
  if (!a || !a.data || typeof a.data !== 'object' || Array.isArray(a.data)) throw new Error('drag data object required');
  var data = {};
  var keys = Object.keys(a.data);
  if (!keys.length) throw new Error('drag data required');
  keys.forEach(function (k) {
    if (typeof k !== 'string' || !k) throw new Error('invalid drag type');
    if (typeof a.data[k] !== 'string') throw new Error('drag data must be strings');
    data[k] = a.data[k];
  });
  // The origin of a drag out of an app window is filled in from this frame's
  // own record, never trusted from the caller.
  if (data['application/x-airis-origin']) {
    try {
      var orig = JSON.parse(data['application/x-airis-origin']);
      if (orig && typeof orig === 'object' && orig.type === 'app') {
        var ownApp = byId[id];
        orig.app = id;
        orig.title = (ownApp && (ownApp.name || ownApp.title)) || id;
        data['application/x-airis-origin'] = JSON.stringify(orig);
      } else if (orig && typeof orig === 'object' && orig.type === 'document') {
        var ownDoc = byId[id];
        orig.app = id;
        orig.appTitle = (ownDoc && ownDoc.name) || id;
        data['application/x-airis-origin'] = JSON.stringify(orig);
      }
    } catch (e) {}
  }
  if (dragBytes(data) > DRAG_MAX_BYTES) throw new Error('drag data too large');
  if (typeof navigator !== 'undefined' && navigator.userActivation && !navigator.userActivation.isActive) {
    throw new Error('drag needs a user gesture');
  }
  if (typeof a.x !== 'number' || !isFinite(a.x) || typeof a.y !== 'number' || !isFinite(a.y)) throw new Error('drag position required');
  var fr = dragFrameOf(id);
  if (!fr) throw new Error('source frame unavailable');
  var pt = dragSourcePoint(id, a.x, a.y) || { x: a.x, y: a.y };
  var ghost = document.createElement('div');
  ghost.className = 'app-drag-ghost';
  ghost.textContent = String(a.label == null ? '' : a.label);
  ghost.style.transform = 'translate(' + Math.round(pt.x + 12) + 'px,' + Math.round(pt.y + 12) + 'px)';
  document.body.appendChild(ghost);
  dragState = {
    from: id, sourceGen: frameGen[id] || 0,
    data: data, types: keys,
    x: pt.x, y: pt.y, target: null,
    ghost: ghost, raf: 0, idleTimer: 0
  };
  if (wins) wins.setAttribute('data-app-drag', '');
  if (id === DOCK_APP && scrapView === 'item' && scrapDockedHost && openWins[DOCK_APP]) {
    dragRevealDock = true;
    syncDock();
  }
  dragIdleReset();
  dragScheduleOver();
  return true;
}
function initAppDrag() {
  window.addEventListener('pointermove', function (ev) {
    if (!dragState) return;
    dragMoveTo(ev.clientX, ev.clientY);
  }, true);
  window.addEventListener('pointerup', function (ev) {
    if (!dragState) return;
    if (ev.pointerType === 'mouse' && ev.button !== 0) return;
    dragFinish(true, ev.clientX, ev.clientY);
  }, true);
  window.addEventListener('pointercancel', function () {
    if (dragState) dragFinish(false);
  }, true);
  window.addEventListener('blur', function () {
    if (dragState) dragFinish(false);
  });
  window.addEventListener('keydown', function (ev) {
    if (dragState && ev.key === 'Escape') {
      ev.preventDefault();
      ev.stopPropagation();
      dragFinish(false);
    }
  }, true);
}

var published = Object.create(null), selections = Object.create(null), publishTrail = Object.create(null);
var pendingActs = Object.create(null), actSequence = 0;
function clearPublished(id) {
  delete published[id]; delete selections[id];
  Object.keys(pendingActs).forEach(function (key) {
    var p = pendingActs[key];
    if (p.target === id || p.caller === id) p.finish(false, 'frame closed or reloaded');
  });
}
function publishedTarget(id) {
  if (typeof id !== 'string' || !byId[id] || !openWins[id] || !published[id]) throw new Error('app not open or not published');
  return published[id];
}
var OPS = {
  'harness.run': function (id, a) { return harnessRun(id, a.ws, a.path); },
  'harness.close': function (id) { return harnessClose(id); },
  'drag.accept': function (id, a) {
    var list = Array.isArray(a.types) ? a.types : [];
    var clean = [];
    list.forEach(function (t) {
      if (typeof t === 'string' && t && clean.indexOf(t) === -1) clean.push(t);
    });
    dragAccepts[id] = clean;
    if (id === DOCK_APP) updateDragZone();
    return true;
  },
  'drag.zone': function () { return { open: dragZoneOpen() }; },
  'drag.start': function (id, a) { return dragStart(id, a); },
  'drag.move': function (id, a) {
    if (!dragState) return false;
    if (dragState.from !== id) throw new Error('not the drag source');
    if ((frameGen[id] || 0) !== dragState.sourceGen) throw new Error('drag source changed');
    if (typeof a.x !== 'number' || !isFinite(a.x) || typeof a.y !== 'number' || !isFinite(a.y)) throw new Error('drag position required');
    var pt = dragSourcePoint(id, a.x, a.y);
    if (pt) dragMoveTo(pt.x, pt.y);
    return true;
  },
  'drag.end': function (id, a) {
    if (!dragState) return false;
    if (dragState.from !== id) throw new Error('not the drag source');
    if ((frameGen[id] || 0) !== dragState.sourceGen) throw new Error('drag source changed');
    var pt = null;
    if (typeof a.x === 'number' && isFinite(a.x) && typeof a.y === 'number' && isFinite(a.y)) pt = dragSourcePoint(id, a.x, a.y);
    dragFinish(a.drop !== false, pt ? pt.x : dragState.x, pt ? pt.y : dragState.y);
    return true;
  },
  'app.publish': function (id, a) {
    if (!Array.isArray(a.actions) || !a.actions.every(function (x) {
      return x && typeof x.name === 'string' && x.name.length > 0 && ['read', 'write', 'external', 'secret'].indexOf(x.effect) !== -1 && typeof x.agent === 'boolean' && x.args && typeof x.args === 'object' && !Array.isArray(x.args);
    })) throw new Error('invalid actions');
    var json;
    try { json = JSON.stringify({ state: a.state, actions: a.actions }); } catch (e) { throw new Error('invalid JSON'); }
    if (a.state === undefined || !json) throw new Error('invalid state');
    var bytes = new TextEncoder().encode(json).length;
    if (bytes > 16384) throw new Error('publish too large');
    if (published[id] && published[id].json === json) return true;
    var copy = JSON.parse(json);
    published[id] = { json: json, state: copy.state, actions: copy.actions, publishedAt: Date.now() };
    if (!publishTrail[id] || Date.now() - publishTrail[id] >= 1000) {
      publishTrail[id] = Date.now(); trailAdd('app:' + id, 'app.publish', copy.actions.length + ' actions, ' + bytes + ' bytes');
    }
    return true;
  },
  'app.human': function (id, a) {
    var p = publishedTarget(id);
    if (typeof a.action !== 'string' || !p.actions.some(function (x) { return x.name === a.action; })) throw new Error('unknown action');
    trailAdd('human', 'app:' + id, a.action + ' (app-reported)'); return true;
  },
  'app.selection': function (id, a) {
    if (a.ref === undefined) throw new Error('missing ref');
    if (a.text !== undefined && typeof a.text !== 'string') throw new Error('invalid text');
    var json = JSON.stringify({ ref: a.ref, text: a.text === undefined ? undefined : a.text.slice(0, 2000) });
    if (new TextEncoder().encode(json).length > 16384) throw new Error('selection too large');
    selections[id] = JSON.parse(json); return true;
  },
  'app.state': function (id, a) {
    try {
      var p = publishedTarget(a.id);
      trailAdd('agent:' + id, 'app.state', a.id + ' → ok');
      return { id: a.id, state: p.state, actions: p.actions, selection: selections[a.id] || null, publishedAt: p.publishedAt };
    } catch (err) { trailAdd('agent:' + id, 'app.state', String(a.id) + ' → error: ' + err.message); throw err; }
  },
  'app.act': function (id, a) {
    var detail = String(a.id) + '/' + String(a.action), actor = 'agent:' + id;
    return Promise.resolve().then(function () {
      var p = publishedTarget(a.id), action = p.actions.find(function (x) { return x.name === a.action; });
      if (!action) throw new Error('unknown action');
      if (!action.agent) throw new Error('action is not available to agents');
      if (a.args != null && (typeof a.args !== 'object' || Array.isArray(a.args))) throw new Error('invalid args');
      var frame = openWins[a.id].querySelector('iframe');
      if (!frame || !frame.contentWindow) throw new Error('target frame unavailable');
      return new Promise(function (resolve, reject) {
        var re = 'act:' + (++actSequence), timer;
        var entry = { target: a.id, caller: id, finish: function (ok, value) {
          if (!pendingActs[re]) return;
          delete pendingActs[re]; clearTimeout(timer);
          if (ok) resolve(value); else reject(new Error(String(value || 'action failed')));
        } };
        pendingActs[re] = entry;
        timer = setTimeout(function () { entry.finish(false, 'timeout'); }, 15000);
        try { postToWindow(frame.contentWindow, { airis: 1, event: 'act', re: re, action: a.action, args: a.args || {}, from: id }); }
        catch (err) { entry.finish(false, err.message); }
      });
    }).then(function (value) { trailAdd(actor, 'app.act', detail + ' → ok'); return value; }, function (err) {
      trailAdd(actor, 'app.act', detail + ' → error: ' + err.message); throw err;
    });
  },
  'app.reply': function (id, a) {
    var p = pendingActs[a.re];
    if (!p || p.target !== id || typeof a.ok !== 'boolean') throw new Error('no pending action for this frame');
    p.finish(a.ok, a.ok ? a.value : a.error); return true;
  },
  'window.document': function (id, a) {
    if (!openWins[id]) throw new Error('window not open');
    var path = a.path == null || a.path === '' ? null : String(a.path);
    if (path !== null && path.charAt(0) !== '/') throw new Error('path must be absolute');
    var had = Object.prototype.hasOwnProperty.call(hostDocs, id);
    var prev = had ? hostDocs[id] : undefined;
    var changed = had && prev !== path;
    var savingNew = had && prev === null && typeof path === 'string' && !!path;
    var wasWanted = had && hostWanted(id);
    var hadOverride = Object.prototype.hasOwnProperty.call(hostScrapOverride, id);
    var overrideVal = hadOverride ? !!hostScrapOverride[id] : false;
    if (changed && !savingNew && (id === scrapHost || id === scrapDockedHost)) endScrapWorkspaceForHost(id);
    // A successful save of a new document binds its in-memory Scrapbook draft
    // to the new file record before the dock event with the new path goes out.
    if (savingNew && a.saved === true) flushDraftToFile(id, path);
    hostDocs[id] = path;
    refreshHostClips(id, path);
    if (savingNew) {
      if (hadOverride) setScrapPref(path, overrideVal);
      else if (wasWanted) setScrapPref(path, true);
      delete hostScrapOverride[id];
    } else if (changed) {
      delete hostScrapOverride[id];
    }
    saveWins();
    syncDock();
    return { path: path };
  },
  'scrapbook.draft': function (id, a) {
    if (id !== DOCK_APP) throw new Error('only the Scrapbook may use scrapbook.draft');
    var host = scrapDockedHost;
    if (!openWins[DOCK_APP] || !host || !openWins[host] ||
        !Object.prototype.hasOwnProperty.call(hostDocs, host)) {
      throw new Error('Scrapbook is not docked to a document host');
    }
    if (hostDocs[host] !== null) throw new Error('the host document is saved; its Scrapbook is in the file record');
    var isSet = a && (Object.prototype.hasOwnProperty.call(a, 'scrapbook') || Object.prototype.hasOwnProperty.call(a, 'smartFolders'));
    if (!isSet) return hostDraftOf(host);
    var sb = a.scrapbook === undefined ? [] : a.scrapbook;
    var sf = a.smartFolders === undefined ? [] : a.smartFolders;
    if (!Array.isArray(sb) || !Array.isArray(sf)) throw new Error('scrapbook and smartFolders must be arrays');
    setHostDraft(host, sb, sf);
    return true;
  },
  'window.workspace': function (id, a) {
    if (id !== DOCK_APP) throw new Error('only the Scrapbook window may use window.workspace');
    if (!openWins[DOCK_APP] || !scrapDockedHost) throw new Error('Scrapbook is not docked');
    var open = a.open !== false;
    if (!open) {
      if (scrapView) { scrapView = null; dockScrapSent = ''; repaintDock(); }
      else syncDock();
      return { view: null, split: null };
    }
    var asked = a.view == null ? 'split' : a.view;
    if (asked !== 'item' && asked !== 'split') throw new Error("view must be 'item' or 'split'");
    var host = scrapDockedHost;
    var dims = slopeDims();
    var actual = asked;
    if (actual === 'split') {
      var check = isPhone() ? null : D.splitLayout({ width: dims.width, height: dims.height });
      if (!check) actual = 'item';
    }
    scrapView = actual;
    dockScrapSent = '';
    repaintDock();
    var L = layoutFor(slope, dims);
    var g = hostDockGeometry(host, L.places, dims, L.split);
    var split = g && g.split ? { list: g.split.list, editor: g.split.editor } : null;
    if (!split && actual === 'item') split = { list: D.MIN, editor: Math.round(dims.width) };
    if (!split && actual === 'split') {
      var fallback = D.splitLayout({ width: dims.width, height: dims.height });
      if (fallback) split = { list: fallback.list, editor: fallback.editor };
    }
    return { view: actual, split: split };
  },
  'window.scrapbook': function (id, a) {
    return act('scrapbook', { id: id, open: a.open !== false }, 'app:' + id);
  },
  'hello': function (id) {
    var a = byId[id];
    var v = { appId: id, entry: installs.records[id] ? installs.records[id].entry : a, theme: document.documentElement.getAttribute('data-theme'),
      capabilities: a.capabilities || [], contract: CONTRACT.contract };
    if (Object.prototype.hasOwnProperty.call(restoreDocuments, id)) {
      if (typeof restoreDocuments[id] === 'string' && restoreDocuments[id]) v.document = restoreDocuments[id];
      delete restoreDocuments[id];
    }
    if (id === DOCK_APP) v.dock = scrapDockPayload();
    return v;
  },
  'trail.note': function (id, a) { trailAdd('app:' + id, 'note', String(a.text || '')); return true; },
  'storage.get': function (id, a) { var v = localStorage.getItem(storageKey(id, a.key)); return v == null ? null : JSON.parse(v); },
  'storage.set': function (id, a) { localStorage.setItem(storageKey(id, a.key), JSON.stringify(a.value === undefined ? null : a.value)); return true; },
  'storage.remove': function (id, a) { localStorage.removeItem(storageKey(id, a.key)); return true; },
  'storage.keys': function (id) {
    var out = [], pre = 'airis.app.' + id + '.';
    for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf(pre) === 0) out.push(k.slice(pre.length)); }
    return out;
  },
  'files.get': function () {
    var raw = localStorage.getItem('airis.files.v1');
    if (raw == null) return null;
    try { var v = JSON.parse(raw); return v && typeof v === 'object' && !Array.isArray(v) ? v : null; } catch (e) { return null; }
  },
  'files.set': function (id, a) {
    if (typeof a.base !== 'number' || !isFinite(a.base) || a.base < 0) throw new Error('base revision required');
    if (!a.store || typeof a.store !== 'object' || Array.isArray(a.store)) throw new Error('store object required');
    var raw = localStorage.getItem('airis.files.v1'), cur = null;
    if (raw != null) { try { cur = JSON.parse(raw); } catch (e) { cur = null; } }
    var curRev = cur && typeof cur.rev === 'number' ? cur.rev : 0;
    if (a.base !== curRev) return { ok: false, error: 'conflict', rev: curRev, store: cur };
    var next = JSON.parse(JSON.stringify(a.store));
    next.rev = curRev + 1;
    try { localStorage.setItem('airis.files.v1', JSON.stringify(next)); }
    catch (e) { return { ok: false, error: 'quota' }; }
    refreshAllHostClips(next);
    syncDock();
    broadcast({ event: 'files', rev: next.rev }, 'files');
    return { ok: true, rev: next.rev };
  },
  'secret.has': function (id, a) { return localStorage.getItem(secretKey(id, a.name)) != null; },
  'secret.set': function (id, a) {
    if (typeof a.value !== 'string' || !a.value) throw new Error('empty secret');
    if (typeof a.origin !== 'string' || !a.origin.trim()) throw new Error('origin required');
    var origin = secretOrigin(a.origin);
    if (!origin) throw new Error('invalid origin');
    localStorage.setItem(secretKey(id, a.name), JSON.stringify({ value: a.value, origin: origin }));
    trailAdd('app:' + id, 'secret.set', a.name + ' bound to ' + origin + ' (value not shown)');
    return true;
  },
  'secret.use': function (id, a) {
    if (typeof a.name !== 'string' || !a.name) throw new Error('bad secret name');
    var raw = localStorage.getItem(secretKey(id, a.name));
    if (raw == null) throw new Error('no ' + a.name + ' stored');
    var rec = secretDecode(raw);
    if (!rec || !rec.origin) throw new Error("secret '" + a.name + "' is unbound \u2014 re-enter it with an origin");
    try { localStorage.setItem('airis.secret.grant.' + id + '.' + a.name, rec.origin); } catch (e) {}
    trailAdd('app:' + id, 'secret.use', "grant '" + a.name + "' for " + rec.origin);
    return { name: a.name, origin: rec.origin };
  },
  'secret.forget': function (id, a) {
    localStorage.removeItem(secretKey(id, a.name));
    try { localStorage.removeItem('airis.secret.grant.' + id + '.' + a.name); } catch (e) {}
    trailAdd('app:' + id, 'secret.forget', a.name + ' removed from this browser');
    return true;
  },
  'os.state': function () { return state(); },
  'os.do': function (id, a) { return act(String(a.action || ''), a.args || {}, 'agent:' + id); },
  'store.list': function () { return storeList(); },
  'store.install': function (id, a) { return act('install', { id: a.id }, 'human'); },
  'store.uninstall': function (id, a) { return act('uninstall', { id: a.id }, 'human'); },
  'store.export': function () { return act('export', {}, 'human'); },
  'store.import': function (id, a) { return act('import', { text: a.text }, 'human'); },
  'fs.workspaces': function (id) { return fsLib().then(function (fs) { return fs.listWorkspaces(); }).then(function (list) { return list.filter(function (w) { return fsGranted(w.ws, id); }); }); },
  'bench.grantHome': function (id) {
    if (id !== 'bench') throw new Error('only Bench can request this grant');
    var win = openWins[id], gen = frameGen[id];
    return fsLib().then(function (fs) { return fs.listWorkspaces(); }).then(function (list) {
      if (!win || openWins[id] !== win || frameGen[id] !== gen) throw new Error('Bench was closed or reloaded');
      if (!list.some(function (w) { return w.ws === 'home'; })) throw new Error('workspace home does not exist');
      if (fsGranted('home', id)) return true;
      if (!window.confirm('Allow Bench to read and change all files in the home workspace, including files outside dev/?')) {
        trailAdd('human', 'grant', 'home to bench declined');
        return false;
      }
      fsGrant('home', id);
      trailAdd('human', 'grant', 'ws=home id=bench');
      return true;
    });
  },
  'fs.create': function (id, a) { return fsRefusal(id, a, 'fs.create', function () { return fsLib().then(function (fs) { return fs.createWorkspace(a); }).then(function (res) { if (res.ok) fsGrant(res.ws, id); return fsTrail(fsActor(id, a), 'fs.create', a.ws, '', res); }); }); },
  'fs.list': function (id, a) { return fsCall(id, a, 'fs.list', 'list'); },
  'fs.read': function (id, a) { return fsCall(id, a, 'fs.read', 'read'); },
  'fs.stat': function (id, a) { return fsCall(id, a, 'fs.stat', 'stat'); },
  'fs.write': function (id, a) { return fsCall(id, a, 'fs.write', 'write', true); },
  'fs.edit': function (id, a) { return fsCall(id, a, 'fs.edit', 'edit', true); },
  'fs.delete': function (id, a) { return fsCall(id, a, 'fs.delete', 'delete', true); },
  'fs.move': function (id, a) { return fsCall(id, a, 'fs.move', 'move', true); },
  'fs.diff': function (id, a) { return fsCall(id, a, 'fs.diff', 'diff'); },
  'fs.history': function (id, a) { return fsCall(id, a, 'fs.history', 'history'); },
  'fs.versions': function (id, a) { return fsCall(id, a, 'fs.versions', 'versions'); },
  'fs.revert': function (id, a) { return fsCall(id, a, 'fs.revert', 'revertRun', true); },
  'fs.lock': function (id, a) {
    return fsRefusal(id, a, 'fs.lock', function () {
      fsRequire(a.ws, id);
      var win = openWins[id];
      return fsLib().then(function (fs) {
        return fs.acquireRun(a.ws, id).then(function (res) {
          if (res.held && (openWins[id] !== win || !win || !fsGranted(a.ws, id))) { fs.releaseRun(a.ws); res.held = false; }
          if (res.held) runLocks[a.ws] = { id: id, fs: fs };
          fsTrail('app:' + id, 'fs.lock', a.ws, '', res);
          return { held: res.held };
        });
      });
    });
  },
  'fs.unlock': function (id, a) {
    return fsRefusal(id, a, 'fs.unlock', function () {
      fsRequire(a.ws, id);
      var held = runLocks[a.ws];
      if (held && held.id === id) { held.fs.releaseRun(a.ws); delete runLocks[a.ws]; }
      fsTrail('app:' + id, 'fs.unlock', a.ws, '', { ok: true });
      return true;
    });
  },
  'fs.watch': function (id, a) {
    fsRequire(a.ws, id);
    var win = openWins[id];
    return fsLib().then(function (fs) {
      if (!fsWatching) { fs.onChange(fsChanges); fsWatching = true; }
      if (!win || openWins[id] !== win || !fsGranted(a.ws, id)) return false;
      if (!watches[id]) watches[id] = [];
      watches[id].push({ ws: a.ws, path: a.path });
      return true;
    });
  },
  'fs.unwatch': function (id, a) {
    fsRequire(a.ws, id);
    return fsLib().then(function () { if (watches[id]) watches[id] = watches[id].filter(function (w) { return w.ws !== a.ws; }); return true; });
  },
  'fs.usage': function () { return fsLib().then(function (fs) { return fs.usage(); }); },
  'fs.import': function (id, a) { return fsRefusal(id, a, 'fs.import', function () { return fsLib().then(function (fs) { return fsImport(fs, id, a); }); }); }
};
function reply(win, msg) {
  msg.airis = 1;
  if (typeof postToWindow === 'function') { postToWindow(win, msg); return; }
  try { win.postMessage(msg, '*'); } catch (e) {}
}
function fsExportStream(id, win, re, a) {
  var gen = frameGen[id];
  fsRequire(a.ws, id);
  var reader, aborted = false;
  var ctrl = { fs: true, abort: function () {
    aborted = true;
    if (reader) reader.cancel().catch(function () {});
  } };
  streams[id + ':' + re] = ctrl;
  return fsLib().then(function (fs) { return fs.exportBundle(a); }).then(function (res) {
    if (res.ok === false) return res;
    reader = res.stream.getReader();
    if (aborted) { reader.cancel().catch(function () {}); throw new Error('aborted'); }
    return new Promise(function (resolve, reject) {   // one promise for the whole stream, not a chain per chunk
      (function pump() {
        reader.read().then(function (r) {
          if (aborted || frameGen[id] !== gen) throw new Error('aborted');
          if (r.done) return resolve({ ok: true, filename: res.filename, type: res.type, exportedAt: res.exportedAt });
          reply(win, { re: re, chunk: r.value });
          pump();
        }).catch(reject);
      })();
    });
  }).finally(function () { if (streams[id + ':' + re] === ctrl) delete streams[id + ':' + re]; });
}
function netStream(id, win, re, a) {
  var url = netUrl(a.url);
  var headers = {}, authHeader = a.auth ? (a.auth.header == null ? 'Authorization' : a.auth.header) : null;
  if (a.auth && (typeof authHeader !== 'string' || !/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(authHeader))) throw new Error('bad auth header');
  Object.keys(a.headers || {}).forEach(function (k) {
    if (/^authorization$/i.test(k) || (authHeader && k.toLowerCase() === authHeader.toLowerCase())) return; // auth only via the secret store
    headers[k] = String(a.headers[k]);
  });
  if (a.auth && a.auth.secret) {
    var raw = localStorage.getItem(secretKey(id, a.auth.secret));
    if (!raw) throw new Error('no ' + a.auth.secret + ' stored');
    var rec = secretDecode(raw);
    if (!rec || !rec.origin) throw new Error("secret '" + a.auth.secret + "' is unbound \u2014 re-enter it with an origin");
    if (rec.origin !== url.origin) throw new Error("secret '" + a.auth.secret + "' is bound to " + rec.origin + ", not " + url.origin);
    headers[authHeader] = /^authorization$/i.test(authHeader) ? (a.auth.scheme || 'Bearer') + ' ' + rec.value : (a.auth.scheme ? a.auth.scheme + ' ' : '') + rec.value;
    trailAdd('app:' + id, 'secret.use', "secret '" + a.auth.secret + "' attached to " + url.origin);
  }
  var ctrl = new AbortController();
  streams[id + ':' + re] = ctrl;
  var method = String(a.method || 'GET').toUpperCase();
  var where = (url.origin === location.origin ? '' : url.origin) + url.pathname;
  return fetch(url.toString(), {
    method: method, headers: headers, body: a.body == null ? undefined : String(a.body),
    signal: ctrl.signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error'
  }).then(function (res) {
    var meta = { status: res.status, statusText: res.statusText, contentType: res.headers.get('content-type') || '' };
    if (!res.ok || !res.body) {
      return res.text().then(function (t) { meta.text = t.slice(0, 4000); trailAdd('app:' + id, 'net', method + ' ' + where + ' → ' + res.status); return meta; });
    }
    var reader = res.body.getReader(), dec = new TextDecoder(), bytes = 0;
    function pump() {
      return reader.read().then(function (r) {
        if (r.done) { var tail = dec.decode(); if (tail) reply(win, { re: re, chunk: tail }); trailAdd('app:' + id, 'net', method + ' ' + where + ' → ' + res.status + ' (' + bytes + ' bytes streamed)'); return meta; }
        bytes += r.value.length;
        var text = dec.decode(r.value, { stream: true });
        if (text) reply(win, { re: re, chunk: text });
        return pump();
      });
    }
    return pump();
  }).catch(function (err) {
    // Covers both a failed fetch and an abort/failure mid-body.
    var msg = err && err.name === 'AbortError' ? 'aborted' : 'network error (' + (err && err.message || err) + ')';
    trailAdd('app:' + id, 'net', method + ' ' + where + ' → ' + msg);
    throw new Error(msg);
  }).finally(function () { delete streams[id + ':' + re]; });
}
window.addEventListener('message', function (e) {
  var m = e.data;
  // Runner handshake and liveness checks (run.html). Only an opaque-origin document
  // in a frame this shell created for code receives that frame's code; nothing here
  // grants bridge access, which is still decided by event.source below.
  if (m && typeof m.airisRun === 'string') {
    if (e.origin !== 'null') return;
    var hit = runnerForSource(e.source);
    if (!hit) return;
    var r = hit.run;
    if (m.airisRun === 'ready') {
      invalidateRunFrame(hit.frame, r);
      r.started = true;
      r.token = randomRunToken();
      r.loadedUsed = false;
      try { e.source.postMessage({ airisRun: 'code', code: r.code, token: r.token }, '*'); } catch (err) {}
    } else if (m.airisRun === 'pong') {
      if (r.verifying && typeof m.token === 'string' && m.token === r.token && m.seq === r.verifySeq) {
        finishRunVerify(hit.frame, r, true);
      }
    } else if (m.airisRun === 'loaded') {
      if (r.verifying && !r.loadedUsed && typeof m.token === 'string' && m.token === r.token) {
        r.loadedUsed = true;
        finishRunVerify(hit.frame, r, true);
      }
    }
    return;
  }
  if (!m || m.airis !== 1 || typeof m.op !== 'string' || !CONTRACT) return;
  var harness = harnessForSource(e.source);
  if (harness) {
    var h = harness, ownerId = harness.ownerId;
    var ha = m.args && typeof m.args === 'object' ? m.args : {};
    if (m.op === 'hello') reply(e.source, { re: m.id, ok: true, value: {
      appId: null, harness: true, owner: ownerId, file: { ws: h.ws, path: h.path, ver: h.ver },
      theme: document.documentElement.getAttribute('data-theme'), capabilities: [], contract: CONTRACT.contract
    } });
    else if (m.op === 'trail.note') {
      trailAdd('harness:' + ownerId, 'note', String(ha.text));
      reply(e.source, { re: m.id, ok: true, value: true });
    } else {
      trailAdd('harness:' + ownerId, m.op, 'refused: test harness');
      reply(e.source, { re: m.id, ok: false, error: 'not available in the test harness' });
    }
    return;
  }
  var id = appIdForSource(e.source);
  var gen = frameGen[id];
  if (!id || !byId[id]) return;             // not one of our frames
  var win = e.source, spec = CONTRACT.bridge.ops[m.op], caps = byId[id].capabilities || [];
  if (!spec && m.op === 'window.workspace') spec = { cap: null, args: '{ open }' };
  if (!spec && (m.op === 'drag.accept' || m.op === 'drag.start' || m.op === 'drag.move' || m.op === 'drag.end')) spec = { cap: null };
  var args = m.args && typeof m.args === 'object' ? m.args : {};
  var p;
  if (!spec) p = Promise.reject(new Error('unknown op ' + m.op));
  else if (spec.cap && caps.indexOf(spec.cap) === -1) {
    trailAdd('app:' + id, m.op, 'refused: needs capability ' + spec.cap);
    p = Promise.reject(new Error(m.op + ' needs capability ' + spec.cap));
  } else if (m.op === 'net.stream') p = Promise.resolve().then(function () { return netStream(id, win, m.id, args); });
  else if (m.op === 'fs.export') p = Promise.resolve().then(function () { return fsExportStream(id, win, m.id, args); });
  else if (m.op === 'net.abort') { var c = streams[id + ':' + args.re]; if (c) c.abort(); p = Promise.resolve(!!c); }
  else if (m.op === 'fs.abort') { var fc = streams[id + ':' + args.re]; if (fc && fc.fs) fc.abort(); p = Promise.resolve(!!(fc && fc.fs)); }
  else p = Promise.resolve().then(function () { return OPS[m.op](id, args); });
  p.then(function (v) { if (frameGen[id] === gen) reply(win, { re: m.id, ok: true, value: v === undefined ? null : v }); },
         function (err) { if (frameGen[id] === gen) reply(win, { re: m.id, ok: false, error: String(err && err.message || err) }); });
});

/* One command grammar for the palette, the terminal and the console:
   "<action> [arg]" — the arg fills the action's single contract argument. */
function parseCommand(line) {
  var m = String(line || '').trim().match(/^([a-z]+)(?:\s+([\s\S]*))?$/i);
  if (!m || !CONTRACT || !CONTRACT.actions.list[m[1].toLowerCase()]) return null;
  var name = m[1].toLowerCase(), rest = (m[2] || '').trim();
  var keys = Object.keys(CONTRACT.actions.list[name].args || {});
  var args = {};
  if (keys.length && rest) args[keys[0]] = rest;
  return { name: name, args: args };
}

/* ── window.airis: the same room for anyone holding a console ────────── */
window.airis = {
  state: function () { return state(); },
  do: function (name, args) { return act(name, args, 'console'); },
  run: function (line, actor) {
    var c = parseCommand(line);
    if (!c) return Promise.reject(new Error('not a command: ' + line));
    return act(c.name, c.args, actor === 'human' ? 'human' : 'console');
  },
  trail: function () { return trail.slice(); },
  contract: function () { return CONTRACT; },
  actions: function () { return CONTRACT && CONTRACT.actions.list; }
};

/* ── boot ─────────────────────────────────────────────────────────────── */
function boot(manifest) {
  if (booted) return;
  booted = true;
  var entries = manifest && manifest.apps;
  if (!Array.isArray(entries) || !entries.length) {
    floor.fail('The manifest is empty or unreadable. Try ls for standalone app links.');
    return;
  }
  // Invalid entries are skipped and named in the trail, never fatal.
  var seen = {};
  CATALOGUE = entries.filter(function (e) {
    var errs = validateEntry(e);
    if (!errs.length && seen[e.id]) errs = ['duplicate id'];
    if (errs.length) { trailAdd('system', 'manifest-invalid', (e && e.id || '?') + ': ' + errs.join('; ')); return false; }
    seen[e.id] = true;
    return true;
  });
  catById = {};
  CATALOGUE.forEach(function (e) { catById[e.id] = e; });
  renderTrail();
  rebuildApps();   // what is installed already runs immediately
  return syncCatalogue().then(function () {
    rebuildApps();
    if (!APPS.length) { floor.fail('Nothing is installed and the catalogue could not install. Try ls.'); return; }
    floor.ready(APPS);
    if (osEl.hidden) return;
    restoreSession();
  });
}
function restoreSession() {
  // Restore the full saved session even when a deep-link hash is present.
  // Opening any window writes #app/<id>, so a plain refresh always carries
  // a hash — skipping the restore on hash would lose every window but one
  // and overwrite storage with that single window. The deep link joins the
  // restore instead and is focused last; on phone the deep link (or the
  // last focused window) is the one that comes back.
  var deepId = null;
  var dm = (location.hash || '').match(/^#app\/(.+)$/);
  if (dm && byId[dm[1]]) {
    if (byId[dm[1]].launch === 'standalone') { route(); return; }
    deepId = dm[1]; // Explicit links may open hidden apps; automatic restore may not.
  }
  var toOpen = savedWins.open.filter(function (id) {
    return byId[id] && !byId[id].hidden && byId[id].launch !== 'standalone';
  });
  if (deepId && toOpen.indexOf(deepId) === -1) {
    if (byId[deepId]) toOpen.push(deepId);
  } else if (deepId) {
    toOpen = toOpen.filter(function (id) { return id !== deepId; });
    toOpen.push(deepId);
  }
  var savedOpenIds = savedWins.open.slice();
  var savedDocs = savedWins.docs && typeof savedWins.docs === 'object' ? savedWins.docs : {};
  restoreDocuments = {};
  restoring = true;
  try {
    toOpen.forEach(function (id) {
      if (savedOpenIds.indexOf(id) !== -1 && typeof savedDocs[id] === 'string' && savedDocs[id]) {
        restoreDocuments[id] = savedDocs[id];
      }
      try { openApp(id); } catch (e) {}
    });
  } finally {
    restoring = false;
  }
  var droppedSlope = false;
  Object.keys(slope.wins).forEach(function (id) {
    if (id !== 'programs' && !openWins[id]) { slope = S.closeWindow(slope, id); droppedSlope = true; }
  });
  if (isPhone()) {
    if (programsWin) programsWin.hidden = false;
    normalisePhone();
    var flat = S.flatIds(slope);
    var top = flat.length ? flat[flat.length - 1] : null;
    commitSlope(slope, top || S.nextActive(slope, slopeDims()));
  } else {
    var addedPrograms = false;
    if (!slope.wins.programs) {
      slope = S.addWindow(slope, 'programs', S.openingSize({ w: 0.46, h: 0.46 }, slopeDims()),
        Object.keys(openWins).length ? 'slope' : 'flat', true);
      addedPrograms = true;
    }
    if (programsWin) {
      if (slopeOn()) programsWin.hidden = false;
      else programsWin.hidden = true;
    }
    if (slopeOn()) {
      if (deepId && slope.wins[deepId] && openWins[deepId]) {
        commitSlope(S.bringWindow(slope, deepId), deepId);
      } else {
        commitSlope(slope, S.nextActive(slope, slopeDims()));
      }
    } else if (droppedSlope || addedPrograms) {
      saveWins();
    }
  }
  if (!toOpen.length) {
    try {
      var last = localStorage.getItem('airis-os.last');
      if (!location.hash && last && byId[last] && !byId[last].hidden) {
        whisperSay('Welcome back — “' + byId[last].name + '” is where you left off.', 'local memory');
      }
    } catch (e) {}
  }
}

var trailX = $('trail-x');
if (trailX) trailX.addEventListener('click', function () { act('trail', {}, 'human'); });
var trailDiag = $('trail-diag');
if (trailDiag) trailDiag.addEventListener('click', function () { act('diagnostic', {}, 'human'); });
function getJSON(u) {
  return fetch(u, { cache: 'no-store' }).then(function (r) {
    if (!r.ok) throw new Error(u + ' HTTP ' + r.status);
    return r.json();
  });
}
initRocker();
initStageDrag();
initProgramsWin();
initAppDrag();
Promise.all([getJSON('./airis.contract.json'), getJSON('./manifest.json')])
  .then(function (both) { CONTRACT = both[0]; return boot(both[1]); })
  .catch(function (err) {
    // Boot guard: hide OS chrome, reveal the floor with the error in one line.
    floor.fail('Shell boot failed (' + err.message + '). Try ls for standalone app links.');
  });

})();
