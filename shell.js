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
    grid = $('icon-grid'), wins = $('windows'),
    taskApps = $('task-apps'), dockApps = $('dock-apps'),
    halo = $('halo'), whisper = $('whisper'),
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
var winControls = {};   // id -> legacy window controls (setMaximised)
var zTop = 10, cascade = 0;
var booted = false;
var S = window.AirisSlope;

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

/* ── Window geometry persistence ────────────────────────────────────────
   Positions AND sizes survive refresh/relaunch. One localStorage entry:
   { open: [ids in focus order], geo: { id: {l,t,w,h,max} }, slope: slopeState }.
   Geometry is kept when a window closes, so reopening restores it. */
var WIN_STORE = 'airis-os.windows.v1';
var savedWins = { open: [], geo: {}, slope: S.emptySlope() };
/* Focus order (most-recent-last) drives restore z-order; it is tracked
   live in focusWin/closeApp so the foremost window survives refresh. */
var focusOrder = [];
var slope = S.emptySlope();
var slopeMode = false;
var restoring = false;
function validGeoRec(g) {
  return !!g && typeof g === 'object' && !Array.isArray(g) &&
    Number.isFinite(+g.l) && Number.isFinite(+g.t) &&
    Number.isFinite(+g.w) && Number.isFinite(+g.h);
}
try {
  var rawWins = localStorage.getItem(WIN_STORE);
  if (rawWins) {
    var parsed = JSON.parse(rawWins);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      var cleanOpen = Array.isArray(parsed.open)
        ? parsed.open.filter(function (id) { return typeof id === 'string'; })
        : [];
      var geoSrc = (parsed.geo && typeof parsed.geo === 'object' && !Array.isArray(parsed.geo))
        ? parsed.geo : {};
      var cleanGeo = {};
      Object.keys(geoSrc).forEach(function (k) {
        if (validGeoRec(geoSrc[k])) {
          cleanGeo[k] = {
            l: +geoSrc[k].l, t: +geoSrc[k].t,
            w: +geoSrc[k].w, h: +geoSrc[k].h,
            max: !!geoSrc[k].max
          };
        }
      });
      savedWins = { open: cleanOpen, geo: cleanGeo, slope: S.validSlope(parsed.slope) };
    }
  }
} catch (e) {}
focusOrder = savedWins.open.slice();
slope = savedWins.slope || S.emptySlope();
function saveWins() {
  try {
    if (!savedWins.geo || typeof savedWins.geo !== 'object' || Array.isArray(savedWins.geo)) savedWins.geo = {};
    savedWins.open = focusOrder.filter(function (id) { return !!openWins[id]; });
    savedWins.slope = slope;
    localStorage.setItem(WIN_STORE, JSON.stringify(savedWins));
  } catch (e) {}
}
function recordWinGeo(id) {
  var el = openWins[id];
  if (!el || isPhone() || slopeOn()) return;
  if (!savedWins.geo || typeof savedWins.geo !== 'object' || Array.isArray(savedWins.geo)) savedWins.geo = {};
  savedWins.geo[id] = {
    l: parseFloat(el.style.left) || WINDOW_MARGIN,
    t: parseFloat(el.style.top) || WINDOW_MARGIN,
    w: parseFloat(el.style.width) || el.getBoundingClientRect().width,
    h: parseFloat(el.style.height) || el.getBoundingClientRect().height,
    max: el.classList.contains('max')
  };
  saveWins();
}

/* ── clock ────────────────────────────────────────────────────────────── */
function tickClock() {
  var d = new Date();
  var s = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  var a = $('sb-time'), b = $('tb-clock');
  if (a) a.textContent = s;
  if (b) b.textContent = s;
}
setInterval(tickClock, 10000); tickClock();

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
$('sb-theme').addEventListener('click', toggleTheme);
$('tb-clock').addEventListener('click', toggleTheme);

/* ── Halo: a single breathing glyph. It carries no state colour — presence
   lives in the three switchable treatments (bob / portrait / orb). This
   stub stays because open/close paths call it. ───────────────────────── */
function setHalo(state) {
  if (halo) halo.className = 'prompt-dot';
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

/* ── window manager (desktop) / sheet (phone) ─────────────────────────── */
var WINDOW_MARGIN = 10; // Matches .window.max's inset; keeps apps clear of the taskbar/Halo.

function sizeFor(app) {
  var vw = wins.clientWidth, vh = wins.clientHeight;
  var maxW = Math.max(0, vw - WINDOW_MARGIN * 2);
  var maxH = Math.max(0, vh - WINDOW_MARGIN * 2);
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

function fitWin(el, app) {
  if (isPhone() || app.size === 'full') return;
  // #windows ends at the taskbar's top edge. Fit the whole window, not
  // just its title bar, so the prompt marker below it remains clear.
  var s = sizeFor(app);
  var left = parseFloat(el.style.left) || WINDOW_MARGIN;
  var top = parseFloat(el.style.top) || WINDOW_MARGIN;
  el.style.width = s.w + 'px';
  el.style.height = s.h + 'px';
  el.style.left = Math.max(WINDOW_MARGIN, Math.min(left, wins.clientWidth - s.w - WINDOW_MARGIN)) + 'px';
  el.style.top = Math.max(WINDOW_MARGIN, Math.min(top, wins.clientHeight - s.h - WINDOW_MARGIN)) + 'px';
}

/* A window with no remembered geometry: default size, centred, cascaded. */
function cascadeWin(el, app) {
  var s = sizeFor(app);
  var n = cascade++ % 6;
  el.style.left = (wins.clientWidth - s.w) / 2 + (n - 2) * 28 + 'px';
  el.style.top = (wins.clientHeight - s.h) / 3 + (n - 2) * 24 + 'px';
  fitWin(el, app);
}

/* Clamp the window's current geometry into the stage without forcing the
   default size — user resizes survive viewport changes. Windows created
   on phone sheets carry no desktop geometry (phone CSS forces fullscreen
   via !important), so the first desktop clamp gives them a real default
   size instead of preserving their tiny intrinsic box. */
function clampWin(el) {
  if (isPhone() || el.classList.contains('max')) return;
  var appForEl = el.dataset && el.dataset.appId ? byId[el.dataset.appId] : null;
  if (appForEl && appForEl.size !== 'full' && !el.style.width && !el.style.height) {
    fitWin(el, appForEl);
    return;
  }
  var w = parseFloat(el.style.width) || el.getBoundingClientRect().width;
  var h = parseFloat(el.style.height) || el.getBoundingClientRect().height;
  var left = parseFloat(el.style.left) || WINDOW_MARGIN;
  var top = parseFloat(el.style.top) || WINDOW_MARGIN;
  el.style.width = Math.min(wins.clientWidth - WINDOW_MARGIN * 2, Math.max(300, w)) + 'px';
  el.style.height = Math.min(wins.clientHeight - WINDOW_MARGIN * 2, Math.max(220, h)) + 'px';
  el.style.left = Math.max(WINDOW_MARGIN, Math.min(left, wins.clientWidth - w - WINDOW_MARGIN)) + 'px';
  el.style.top = Math.max(WINDOW_MARGIN, Math.min(top, wins.clientHeight - h - WINDOW_MARGIN)) + 'px';
}

/* ── Focus slope (wide desktop, stages >= 1400px) ─────────────────────── */
function slopeOn() {
  return !isPhone() && wins.clientWidth >= S.SLOPE_MIN_WIDTH;
}
function slopeDims() {
  return { width: wins.clientWidth, height: wins.clientHeight };
}
function focusedWinId() {
  var id = null;
  Object.keys(openWins).forEach(function (k) {
    if (openWins[k].classList.contains('focused')) id = k;
  });
  return id;
}
function setMaxButton(el, restore) {
  var btn = el.querySelector('.w-max');
  if (!btn) return;
  btn.textContent = restore ? '❐' : '☐';
  btn.title = restore ? 'restore' : 'maximise';
  btn.setAttribute('aria-label', restore ? 'restore' : 'maximise');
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
  if (isPhone()) return;
  if (!slope.wins[id]) addSlopeWin(id, app, !restoring);
  else if (!restoring) slope = S.bringWindow(slope, id);
}
function putSlope(el, p, lifted) {
  var dock = p.mode === 'dock';
  var w = dock ? S.DOCK_WIDTH : p.width;
  var h = dock ? S.DOCK_HEIGHT : p.height;
  var sc = dock ? 1 : p.scale;
  el.style.left = '0px';
  el.style.top = '0px';
  el.style.width = w + 'px';
  el.style.height = h + 'px';
  el.style.setProperty('--room-w', p.width + 'px');
  el.style.setProperty('--room-h', p.height + 'px');
  el.style.transform = 'translate(' + (p.x - (w * sc) / 2) + 'px, ' + (p.y - (h * sc) / 2) + 'px) scale(' + sc + ')';
  el.style.zIndex = String(10 + p.z + (lifted ? 18 : 0));
  el.dataset.slope = p.mode;
  if (lifted) el.setAttribute('data-lifted', '');
  else el.removeAttribute('data-lifted');
}
function paintSlope(state, held) {
  if (!slopeOn()) return;
  held = held || null;
  var dims = slopeDims();
  var places = S.layoutSlope(state, dims, held ? held.id : null);
  Object.keys(places).forEach(function (id) {
    if (held && id === held.id) return;
    if (!openWins[id]) return;
    putSlope(openWins[id], places[id], false);
  });
  if (held && openWins[held.id]) putSlope(openWins[held.id], held.at, true);
}
function commitSlope(next, activeId) {
  slope = next;
  var dims = slopeDims();
  if (slopeOn()) paintSlope(slope, null);
  var active = activeId && slope.wins[activeId] && openWins[activeId] ? activeId : null;
  if (active && slopeOn()) {
    var placed = S.layoutSlope(slope, dims)[active];
    if (!placed || placed.mode === 'dock') active = null;
  }
  if (!active) active = S.nextActive(slope, dims);
  if (active && !openWins[active]) active = null;
  if (active) {
    focusOrder = focusOrder.filter(function (k) { return k !== active && !!openWins[k]; });
    focusOrder.push(active);
  }
  Object.keys(openWins).forEach(function (k) {
    openWins[k].classList.toggle('focused', k === active);
  });
  refreshTasks();
  saveWins();
  if (active && location.hash !== '#app/' + active) history.replaceState(null, '', '#app/' + active);
  return active;
}
function enterSlopeMode() {
  Object.keys(openWins).forEach(function (id) {
    var el = openWins[id];
    el.classList.remove('min', 'max');
    setMaxButton(el, false);
    if (!slope.wins[id]) addSlopeWin(id, byId[id], false);
  });
  paintSlope(slope, null);
  refreshTasks();
  saveWins();
}
function leaveSlopeMode() {
  cancelSlopeGesture();
  Object.keys(openWins).forEach(function (id) {
    var el = openWins[id];
    var app = byId[id];
    el.removeAttribute('data-slope');
    el.removeAttribute('data-lifted');
    el.classList.remove('min');
    ['transform', '--room-w', '--room-h', 'left', 'top', 'width', 'height', 'z-index'].forEach(function (prop) {
      el.style.removeProperty(prop);
    });
    var saved = savedWins.geo && savedWins.geo[id];
    if (app && app.size === 'full') {
      el.classList.add('max');
      delete el.dataset.prel;
      setMaxButton(el, false);
    } else if (validGeoRec(saved) && saved.w >= 300 && saved.h >= 220) {
      el.style.left = saved.l + 'px';
      el.style.top = saved.t + 'px';
      el.style.width = saved.w + 'px';
      el.style.height = saved.h + 'px';
      if (saved.max) {
        el.dataset.prel = saved.l + 'px|' + saved.t + 'px|' + saved.w + 'px|' + saved.h + 'px';
        el.classList.add('max');
        setMaxButton(el, true);
      } else {
        el.classList.remove('max');
        delete el.dataset.prel;
        setMaxButton(el, false);
        clampWin(el);
      }
    } else {
      el.classList.remove('max');
      delete el.dataset.prel;
      setMaxButton(el, false);
      if (app && app.size !== 'full') cascadeWin(el, app);
    }
  });
  zTop = 10;
  var ordered = focusOrder.filter(function (id) { return !!openWins[id]; });
  Object.keys(openWins).forEach(function (id) {
    if (ordered.indexOf(id) === -1) ordered.push(id);
  });
  ordered.forEach(function (id) { openWins[id].style.zIndex = ++zTop; });
  refreshTasks();
  saveWins();
}
function syncSlopeMode() {
  if (!wins.clientWidth || !wins.clientHeight) return;
  var on = slopeOn();
  if (on) {
    if (!slopeMode) {
      slopeMode = true;
      enterSlopeMode();
    } else paintSlope(slope, null);
  } else if (slopeMode) {
    slopeMode = false;
    leaveSlopeMode();
  }
}

// Also refit after returning from the hidden terminal, and include minimised
// windows so restoring one after a resize cannot bring back stale geometry.
new ResizeObserver(function () {
  if (!wins.clientWidth || !wins.clientHeight) return;
  syncSlopeMode();
  if (!slopeOn()) {
    Object.keys(openWins).forEach(function (id) { clampWin(openWins[id]); });
  }
}).observe(wins);

/* Phone sheets: html[data-app-open] tells shell.css to paint #status-tint in the band colour
   while any non-minimised window is open. Set on every viewport; the CSS rule is phone-scoped,
   so desktop paint is unaffected and a resize across 768px needs no listener. */
function syncAppOpen() {
  var any = Object.keys(openWins).some(function (k) { return !openWins[k].classList.contains('min'); });
  if (any) document.documentElement.setAttribute('data-app-open', '');
  else document.documentElement.removeAttribute('data-app-open');
}

function focusWin(id) {
  if (restoring && slopeOn()) return;
  if (slopeOn()) {
    if (!openWins[id]) return;
    if (!slope.wins[id]) addSlopeWin(id, byId[id], false);
    if (!slope.wins[id]) return;
    commitSlope(S.bringWindow(slope, id), id);
    return;
  }
  if (!restoring && !isPhone() && slope.wins[id]) slope = S.bringWindow(slope, id);
  focusOrder = focusOrder.filter(function (k) { return k !== id && !!openWins[k]; });
  if (openWins[id]) focusOrder.push(id);
  Object.keys(openWins).forEach(function (k) {
    openWins[k].style.zIndex = k === id ? ++zTop : openWins[k].style.zIndex;
    openWins[k].classList.toggle('focused', k === id);
  });
  refreshTasks();
  saveWins(); // focus order is the restore order
  if (openWins[id] && location.hash !== '#app/' + id) history.replaceState(null, '', '#app/' + id);
}

/* ── Focus slope pointer, resize and keyboard ─────────────────────────── */
var slopeGesture = null;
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
  return { x: ev.clientX - r.left, y: ev.clientY - r.top };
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
  if (!slopeOn()) { focusWin(id); return; }
  if (!openWins[id]) return;
  var placed = S.layoutSlope(slope, slopeDims())[id];
  var mode = placed ? placed.mode : 'dock';
  if (mode === 'dock') return;
  var win = slope.wins[id];
  if (!win) { focusWin(id); return; }
  if (win.where === 'flat' || slope.full) commitSlope(S.bringWindow(slope, id), id);
  else commitSlope(slope, id);
}

function cancelSlopeGesture() {
  var g = slopeGesture;
  if (!g) return;
  slopeGesture = null;
  if (g.cleanup) g.cleanup();
  if (g.kind === 'edge') {
    wins.removeAttribute('data-resizing');
    return;
  }
  wins.removeAttribute('data-carrying');
  hideSlopeGhost();
  if (openWins[g.id]) openWins[g.id].removeAttribute('data-lifted');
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
  for (var i = 0; i < 80; i++) x = (x + p.x - g.grip.x * S.carriedScale(x, r, d)) / 2;
  var icon = Math.min(p.x, d.width - p.x) < S.DOCK_WIDTH * 0.8;
  var scale = icon ? 1 : S.carriedScale(x, r, d);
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
  var overFlat = !icon && p.x > d.width / 4 && p.x < (d.width * 3) / 4;
  g.snap = !overFlat ? null : p.y < d.height * 0.03 ? 'top' : p.y > d.height * 0.97 ? 'bottom' : null;
  var ghost = ensureSlopeGhost();
  ghost.hidden = !g.snap;
  ghost.style.top = g.snap === 'bottom' ? '50%' : '0';
}

function startSlopeCarry(ev, id, title) {
  if (slopeGesture || !openWins[id] || !slope.wins[id]) return;
  if (ev.button !== 0) return;
  var target = ev.target;
  if (target && target.closest && (target.closest('button') || target.closest('a'))) return;
  var dims = slopeDims();
  var at = S.layoutSlope(slope, dims)[id];
  if (!at) return;
  var from = slopePoint(ev);
  var g = {
    kind: 'carry', id: id, from: from,
    grip: at.mode === 'dock'
      ? { x: 0, y: -at.height / 2 + S.SLOPE_HEAD / 2 }
      : { x: (from.x - at.x) / at.scale, y: (from.y - at.y) / at.scale },
    moved: false, shaken: false, snap: null,
    turns: [], track: { x: { mark: from.x, dir: 0 }, y: { mark: from.y, dir: 0 } },
    preview: null, at: null, last: from,
    target: title, pointerId: ev.pointerId, cleanup: null
  };
  var move = function (me) { onSlopeGestureMove(me, g); };
  var up = function (me) { onSlopeGestureUp(me, g); };
  g.cleanup = function () {
    title.removeEventListener('pointermove', move);
    title.removeEventListener('pointerup', up);
    title.removeEventListener('pointercancel', up);
    title.removeEventListener('lostpointercapture', up);
    if (title.hasPointerCapture && ev.pointerId != null && title.hasPointerCapture(ev.pointerId)) {
      try { title.releasePointerCapture(ev.pointerId); } catch (e) {}
    }
  };
  title.addEventListener('pointermove', move);
  title.addEventListener('pointerup', up);
  title.addEventListener('pointercancel', up);
  title.addEventListener('lostpointercapture', up);
  slopeGesture = g;
  ev.preventDefault();
  wins.setAttribute('data-carrying', '');
  if (title.setPointerCapture) {
    try { title.setPointerCapture(ev.pointerId); } catch (e) {}
  }
}

function startSlopeResize(ev, id, edge, handle) {
  if (slopeGesture || !slope.wins[id]) return;
  var placed = S.layoutSlope(slope, slopeDims())[id];
  if (!placed || placed.mode !== 'flat' || slope.full === id) return;
  ev.preventDefault();
  ev.stopPropagation();
  var g = {
    kind: 'edge', id: id, edge: edge, from: slopePoint(ev), base: slope,
    moved: false, dx: 0, dy: 0, target: handle, pointerId: ev.pointerId, cleanup: null
  };
  var move = function (me) { onSlopeGestureMove(me, g); };
  var up = function (me) { onSlopeGestureUp(me, g); };
  g.cleanup = function () {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', up);
    handle.removeEventListener('pointercancel', up);
    handle.removeEventListener('lostpointercapture', up);
    if (handle.hasPointerCapture && ev.pointerId != null && handle.hasPointerCapture(ev.pointerId)) {
      try { handle.releasePointerCapture(ev.pointerId); } catch (e) {}
    }
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', up);
  handle.addEventListener('pointercancel', up);
  handle.addEventListener('lostpointercapture', up);
  slopeGesture = g;
  if (handle.setPointerCapture) {
    try { handle.setPointerCapture(ev.pointerId); } catch (e) {}
  }
}

function onSlopeGestureMove(ev, g) {
  if (slopeGesture !== g) return;
  if (!openWins[g.id]) return;
  if (g.kind === 'carry' && !slope.wins[g.id]) return;
  var p = slopePoint(ev);
  if (!g.moved && Math.hypot(p.x - g.from.x, p.y - g.from.y) < 6) return;
  if (g.kind === 'edge') {
    g.moved = true;
    g.dx = p.x - g.from.x;
    g.dy = p.y - g.from.y;
    wins.setAttribute('data-resizing', '');
    paintSlope(S.resizeWindow(g.base, g.id, g.edge, g.dx, g.dy, slopeDims()), null);
    return;
  }
  if (!g.moved) {
    g.moved = true;
    var d = slopeDims();
    var before = S.sizeNow(slope, g.id, d);
    g.preview = S.liftWindow(slope, g.id);
    var after = S.sizeOf(g.preview.wins[g.id].r, d);
    g.grip.x *= after.width / before.width;
    g.grip.y += (before.height - after.height) / 2;
  }
  if (!g.shaken && isShake(g, p)) {
    g.shaken = true;
    var gRef = g;
    act('shunt', { id: g.id }, 'human').then(function () {
      if (slopeGesture !== gRef || !openWins[gRef.id] || !slope.wins[gRef.id]) return;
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
  slopeGesture = null;
  if (g.cleanup) g.cleanup();
  if (g.kind === 'edge') {
    wins.removeAttribute('data-resizing');
    if (!openWins[g.id]) {
      if (slopeOn()) paintSlope(slope, null);
      return;
    }
    if (g.moved) {
      act('resize', { id: g.id, edge: g.edge, dx: g.dx, dy: g.dy }, 'human').catch(function () {
        if (openWins[g.id] && slopeOn()) paintSlope(slope, null);
      });
    } else if (g.edge.length === 1 && twice(g.id + ':' + g.edge)) {
      act('stretch', { id: g.id, edge: g.edge }, 'human').catch(function () {
        if (openWins[g.id] && slopeOn()) paintSlope(slope, null);
      });
    }
    return;
  }
  wins.removeAttribute('data-carrying');
  hideSlopeGhost();
  if (openWins[g.id]) openWins[g.id].removeAttribute('data-lifted');
  if (!openWins[g.id] || !slope.wins[g.id]) {
    if (slopeOn()) paintSlope(slope, null);
    return;
  }
  if (!g.moved || !g.at) {
    if (g.preview && slopeOn()) paintSlope(slope, null);
    var win = slope.wins[g.id];
    if (win.where !== 'flat') {
      act('focus', { id: g.id }, 'human').catch(function () {
        if (openWins[g.id] && slopeOn()) paintSlope(slope, null);
      });
    } else if (twice(g.id)) {
      act('maximise', { id: g.id }, 'human').catch(function () {
        if (openWins[g.id] && slopeOn()) paintSlope(slope, null);
      });
    }
    return;
  }
  if (g.snap) {
    act('half', { id: g.id, half: g.snap }, 'human').catch(function () {
      if (openWins[g.id] && slopeOn()) paintSlope(slope, null);
    });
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
    if (openWins[g.id] && slopeOn()) paintSlope(slope, null);
  });
}

window.addEventListener('keydown', function (e) {
  if (!slopeOn() || osEl.hidden) return;
  if (e.shiftKey || e.metaKey || e.repeat) return;
  if (!e.ctrlKey || !e.altKey) return;
  var id = focusedWinId();
  if (!id || !openWins[id]) return;
  var handled = true;
  if (e.key === 'ArrowUp') act('half', { id: id, half: 'top' }, 'human');
  else if (e.key === 'ArrowDown') act('half', { id: id, half: 'bottom' }, 'human');
  else if (e.key === 'ArrowLeft') act('send', { id: id, side: 'L' }, 'human');
  else if (e.key === 'ArrowRight') act('send', { id: id, side: 'R' }, 'human');
  else if (e.key === 'Enter') act('maximise', { id: id }, 'human');
  else handled = false;
  if (!handled) return;
  e.preventDefault();
  e.stopPropagation();
}, true);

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

function openApp(id) {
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
    focusWin(id);
    return;
  }
  // Phone: one app at a time — opening one closes the others.
  if (isPhone()) {
    Object.keys(openWins).forEach(closeApp);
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
    frameGen[id] = (frameGen[id] || 0) + 1;
    abortStreamsFor(id);
    clearPublished(id);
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

  // Edge/corner resize handles (desktop only; hidden on phone sheets).
  ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].forEach(function (dir) {
    var h = document.createElement('div');
    h.className = 'rz rz-' + dir;
    h.setAttribute('aria-hidden', 'true');
    el.appendChild(h);
    h.addEventListener('pointerdown', function (ev) { startResize(ev, dir, h); });
  });

  function startResize(ev, dir, handle) {
    if (isPhone() || ev.button !== 0) return;
    if (slopeOn()) { startSlopeResize(ev, id, dir, handle); return; }
    if (el.classList.contains('max')) return;
    ev.preventDefault();
    ev.stopPropagation();
    focusWin(id);
    var r = el.getBoundingClientRect();
    var wr = wins.getBoundingClientRect();
    var sx = ev.clientX, sy = ev.clientY;
    var sl = r.left - wr.left, st = r.top - wr.top, sw = r.width, sh = r.height;
    handle.setPointerCapture && handle.setPointerCapture(ev.pointerId);
    var move = function (me) {
      var dx = me.clientX - sx, dy = me.clientY - sy;
      var w = sw, hh = sh;
      if (dir.indexOf('e') !== -1) w = sw + dx;
      if (dir.indexOf('s') !== -1) hh = sh + dy;
      if (dir.indexOf('w') !== -1) w = sw - dx;
      if (dir.indexOf('n') !== -1) hh = sh - dy;
      w = Math.max(300, Math.min(w, wins.clientWidth - WINDOW_MARGIN));
      var maxH = wins.clientHeight - WINDOW_MARGIN;
      // A north resize keeps the bottom fixed, including at the stage's
      // top margin, so the position clamp on release cannot move it.
      if (dir.indexOf('n') !== -1) maxH = Math.min(maxH, st + sh - WINDOW_MARGIN);
      hh = Math.max(220, Math.min(hh, maxH));
      // Anchor the opposite edge: derive the position from the clamped
      // size so dragging past the minimum cannot shift the far edge.
      var l = dir.indexOf('w') !== -1 ? sl + sw - w : sl;
      var t = dir.indexOf('n') !== -1 ? st + sh - hh : st;
      l = Math.max(WINDOW_MARGIN - w + 60, Math.min(l, wins.clientWidth - 60));
      t = Math.max(0, Math.min(t, wins.clientHeight - 60));
      el.style.left = l + 'px';
      el.style.top = t + 'px';
      el.style.width = w + 'px';
      el.style.height = hh + 'px';
    };
    var up = function () {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      fitWinKeepSize(el);
      recordWinGeo(id);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  }

  // Clamp position without forcing the default size (used after resize).
  function fitWinKeepSize(el) {
    var w = parseFloat(el.style.width) || el.getBoundingClientRect().width;
    var h = parseFloat(el.style.height) || el.getBoundingClientRect().height;
    var left = parseFloat(el.style.left) || WINDOW_MARGIN;
    var top = parseFloat(el.style.top) || WINDOW_MARGIN;
    el.style.width = Math.min(wins.clientWidth - WINDOW_MARGIN * 2, Math.max(300, w)) + 'px';
    el.style.height = Math.min(wins.clientHeight - WINDOW_MARGIN * 2, Math.max(220, h)) + 'px';
    el.style.left = Math.max(WINDOW_MARGIN, Math.min(left, wins.clientWidth - w - WINDOW_MARGIN)) + 'px';
    el.style.top = Math.max(WINDOW_MARGIN, Math.min(top, wins.clientHeight - h - WINDOW_MARGIN)) + 'px';
  }

  // Active title-drag handlers, so maximising mid-drag can cancel them.
  // Without this the stale pointermove listener keeps moving the window
  // on hover after the restore/maximise path.
  var dragMove = null, dragUp = null;
  function cancelTitleDrag() {
    if (dragMove) {
      title.removeEventListener('pointermove', dragMove);
      title.removeEventListener('pointerup', dragUp);
      title.removeEventListener('pointercancel', dragUp);
      dragMove = dragUp = null;
    }
  }

  function setMaximised(on) {
    var btn = title.querySelector('.w-max');
    if (on) {
      cancelTitleDrag();
      if (el.classList.contains('max')) return;
      el.dataset.prel = el.style.left + '|' + el.style.top + '|' + el.style.width + '|' + el.style.height;
      el.classList.add('max');
      btn.textContent = '❐';
      btn.title = 'restore';
      btn.setAttribute('aria-label', 'restore');
    } else {
      if (!el.classList.contains('max')) return;
      el.classList.remove('max');
      var p = (el.dataset.prel || '').split('|');
      if (p.length === 4 && p[2]) {
        el.style.left = p[0]; el.style.top = p[1];
        el.style.width = p[2]; el.style.height = p[3];
        fitWinKeepSize(el);
      } else fitWin(el, app);
      btn.textContent = '☐';
      btn.title = 'maximise';
      btn.setAttribute('aria-label', 'maximise');
    }
    recordWinGeo(id);
  }
  winControls[id] = { setMaximised: setMaximised };

  if (app.size !== 'full' && !isPhone() && !slopeOn()) {
    var saved = savedWins.geo[id];
    if (validGeoRec(saved) && saved.w >= 300 && saved.h >= 220) {
      el.style.left = saved.l + 'px';
      el.style.top = saved.t + 'px';
      el.style.width = saved.w + 'px';
      el.style.height = saved.h + 'px';
      if (saved.max) {
        el.dataset.prel = saved.l + 'px|' + saved.t + 'px|' + saved.w + 'px|' + saved.h + 'px';
        el.classList.add('max');
        var mb = title.querySelector('.w-max');
        mb.textContent = '❐'; mb.title = 'restore'; mb.setAttribute('aria-label', 'restore');
      } else fitWinKeepSize(el);
    } else cascadeWin(el, app);
  }
  el.style.zIndex = ++zTop;

  title.addEventListener('pointerdown', function (ev) {
    if (isPhone() || ev.button !== 0) return;
    if (slopeOn()) { startSlopeCarry(ev, id, title); return; }
    if (ev.target.closest('button') || ev.target.closest('a')) return;
    if (el.classList.contains('max')) return; // maximised windows don't drag
    ev.preventDefault();
    var r = el.getBoundingClientRect();
    var dx = ev.clientX - r.left, dy = ev.clientY - r.top;
    title.setPointerCapture && title.setPointerCapture(ev.pointerId);
    var move = function (me) {
      el.style.left = me.clientX - dx + 'px';
      el.style.top = me.clientY - dy + 'px';
      clampWin(el); // position only — the user's size is left alone
    };
    var up = function () {
      title.removeEventListener('pointermove', move);
      title.removeEventListener('pointerup', up);
      title.removeEventListener('pointercancel', up);
      dragMove = dragUp = null;
      recordWinGeo(id);
    };
    dragMove = move; dragUp = up;
    title.addEventListener('pointermove', move);
    title.addEventListener('pointerup', up);
    title.addEventListener('pointercancel', up);
    focusWin(id);
  });
  el.addEventListener('pointerdown', function () { slopePointerFocus(id); }, true);
  title.querySelector('.w-close').addEventListener('click', function () { act('close', { id: id }, 'human'); });
  title.querySelector('.w-max').addEventListener('click', function () {
    if (isPhone() || (!slopeOn() && app.size === 'full')) return;
    act('maximise', { id: id }, 'human');
  });
  title.addEventListener('dblclick', function (ev) {
    if (slopeOn() || isPhone() || app.size === 'full') return;
    if (ev.target.closest('button') || ev.target.closest('a')) return;
    act('maximise', { id: id }, 'human');
  });
  title.querySelector('.w-min').addEventListener('click', function () {
    if (isPhone()) closeApp(id); // ⌄ closes on phone
    else act('minimise', { id: id }, 'human');
  });

  wins.appendChild(el);
  openWins[id] = el;
  el.addEventListener('pointerenter', perkBob);
  ensureSlopeWinOnOpen(id, app);
  focusWin(id);
  recordWinGeo(id);
  setHalo('calm');
  try { localStorage.setItem('airis-os.last', id); } catch (e) {}
}

function closeApp(id) {
  var el = openWins[id];
  harnessClose(id);
  if (!el) return;
  cancelSlopeGesture();
  var wasFocused = el.classList.contains('focused');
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
  delete winControls[id];
  focusOrder = focusOrder.filter(function (k) { return k !== id; });
  if (slope.wins[id]) slope = S.closeWindow(slope, id);
  if (slopeOn()) {
    commitSlope(slope, wasFocused ? null : focusedWinId());
  } else {
    refreshTasks();
    saveWins();
  }
  if (location.hash === '#app/' + id) history.replaceState(null, '', location.pathname + location.search);
  // Whisper demo: closing Lexfall is the one proactive line in v1,
  // with its reason visible. Nothing else nags.
  if (id === 'lexfall') {
    whisperSay('“New best in Lexfall — replay?”', 'demo · lexfall closed');
  }
  setHalo('calm');
}

/* ── tiles, taskbar, dock — all rendered from the same manifest ───────── */
function visibleApps() { return APPS.filter(function (a) { return !a.hidden; }); }

function renderGrid() {
  grid.innerHTML = '';
  visibleApps().forEach(function (app) {
    var b = document.createElement('button');
    b.className = 'tile';
    b.setAttribute('role', 'listitem');
    b.innerHTML = '<span class="t-icon">' + esc(app.icon) + '</span>' +
      '<span class="t-name">' + esc(app.name) + '</span>' +
      '<span class="t-cat">' + esc(app.category || '') + '</span>';
    b.title = app.description || app.name;
    b.addEventListener('click', function () { act('open', { id: app.id }, 'human'); });
    grid.appendChild(b);
  });
}

function refreshTasks() {
  syncAppOpen();
  taskApps.innerHTML = '';
  Object.keys(openWins).forEach(function (id) {
    var app = byId[id];
    var b = document.createElement('button');
    b.className = 'task-btn open' + (openWins[id].classList.contains('focused') ? ' focused' : '');
    b.textContent = app.icon + ' ' + app.name;
    b.addEventListener('click', function () {
      if (isPhone()) {
        if (openWins[id].classList.contains('min') || !openWins[id].classList.contains('focused')) {
          openWins[id].classList.remove('min');
          focusWin(id);
        } else {
          openWins[id].classList.add('min');
          refreshTasks();
        }
        return;
      }
      if (slopeOn()) {
        var pl = S.layoutSlope(slope, slopeDims())[id];
        var mode = pl ? pl.mode : 'dock';
        if (openWins[id].classList.contains('focused') && mode !== 'dock') act('minimise', { id: id }, 'human');
        else act('focus', { id: id }, 'human');
      } else if (openWins[id].classList.contains('min') || !openWins[id].classList.contains('focused')) {
        act('focus', { id: id }, 'human');
      } else {
        act('minimise', { id: id }, 'human');
      }
    });
    taskApps.appendChild(b);
  });
}

function renderDock() {
  dockApps.innerHTML = '';
  var pins = visibleApps().filter(function (a) { return a.pinned; }).slice(0, 4);
  (pins.length ? pins : visibleApps().slice(0, 4)).forEach(function (app) {
    var b = document.createElement('button');
    b.textContent = app.icon;
    b.title = app.name;
    b.setAttribute('aria-label', app.name);
    b.addEventListener('click', function () { act('open', { id: app.id }, 'human'); });
    dockApps.appendChild(b);
  });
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
  bobComeClose(true);
  orbSetOpen(true);
}
function closeSummon() {
  summon.hidden = true;
  bobComeClose(false);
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
$('tb-summon').addEventListener('click', openSummon);
$('dock-summon').addEventListener('click', openSummon);

/* ── Presence: three switchable treatments, monochrome throughout ───────
   bob      — wandering desktop companion (wide viewport default).
   portrait — small living face in the corner (narrow viewport default).
   orb      — quiet breathing orb (content-max / "give me room" default).
   A small switcher in the shell overrides the default live; the choice
   persists. No state colours anywhere: all three are neutral ink/teal. */
var bobEl = $('presence-bob'), bobHit = $('bob-hit');
var portraitEl = $('presence-portrait'), orbEl = $('presence-orb');
var presenceSwitches = document.querySelectorAll('.presence-switch');
var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
var presencePick = null; // explicit user choice; null = follow context
var roomy = false;
try {
  presencePick = localStorage.getItem('airis-os.presence');
  if (['bob', 'portrait', 'orb'].indexOf(presencePick) === -1) presencePick = null;
  roomy = localStorage.getItem('airis-os.roomy') === '1';
} catch (e) {}
if (roomy) osEl.classList.add('roomy');

function resolvePresence() {
  if (presencePick) return presencePick;
  if (roomy) return 'orb';
  return isPhone() ? 'portrait' : 'bob';
}
function applyPresence() {
  var mode = resolvePresence();
  if (bobEl) bobEl.hidden = mode !== 'bob';
  if (portraitEl) portraitEl.hidden = mode !== 'portrait';
  if (orbEl) orbEl.hidden = mode !== 'orb';
  for (var s = 0; s < presenceSwitches.length; s++) {
    var btns = presenceSwitches[s].querySelectorAll('button[data-p]');
    for (var i = 0; i < btns.length; i++) {
      btns[i].setAttribute('aria-pressed', btns[i].getAttribute('data-p') === mode ? 'true' : 'false');
    }
    var rooms = presenceSwitches[s].querySelectorAll('.room-toggle');
    for (var r = 0; r < rooms.length; r++) rooms[r].setAttribute('aria-pressed', roomy ? 'true' : 'false');
  }
}
function setPresence(pick) {
  presencePick = pick;
  try {
    if (pick) localStorage.setItem('airis-os.presence', pick);
    else localStorage.removeItem('airis-os.presence');
  } catch (e) {}
  applyPresence();
}
for (var s = 0; s < presenceSwitches.length; s++) {
  presenceSwitches[s].addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    if (b.classList.contains('room-toggle')) {
      roomy = !roomy;
      osEl.classList.toggle('roomy', roomy);
      try { localStorage.setItem('airis-os.roomy', roomy ? '1' : '0'); } catch (err) {}
      applyPresence(); // room implies orb until the user picks otherwise
      return;
    }
    var p = b.getAttribute('data-p');
    if (p) setPresence(p);
  });
}
// Context changes only move the default; an explicit pick sticks.
if (window.matchMedia) {
  var mq = window.matchMedia('(max-width: 767.98px)');
  if (mq.addEventListener) mq.addEventListener('change', function () { applyPresence(); });
  else if (mq.addListener) mq.addListener(function () { applyPresence(); });
}

/* Bob perks up when a window gets attention, and comes close for summon. */
var perkTimer = null;
function perkBob() {
  if (!bobEl || bobEl.hidden) return;
  bobEl.classList.add('perk');
  clearTimeout(perkTimer);
  perkTimer = setTimeout(function () { bobEl.classList.remove('perk'); }, 950);
}
function bobWander() {
  if (!bobEl || bobEl.hidden || reducedMotion.matches) return;
  var stage = $('stage');
  if (!stage) return;
  var w = Math.max(80, stage.clientWidth - 90), h = Math.max(80, stage.clientHeight - 110);
  bobEl.classList.add('walking');
  bobEl.style.left = (8 + Math.random() * w) + 'px';
  bobEl.style.top = (8 + Math.random() * h) + 'px';
  setTimeout(function () { bobEl.classList.remove('walking'); }, 3300);
}
setInterval(bobWander, 6000);
setTimeout(bobWander, 2500);
function bobComeClose(on) {
  if (!bobEl) return;
  if (on && !bobEl.hidden && !reducedMotion.matches) {
    bobEl.classList.add('come-close');
    bobEl.style.left = 'calc(50% - 32px)';
    bobEl.style.top = '6vh';
    perkBob();
  } else {
    bobEl.classList.remove('come-close');
    if (on) perkBob();
  }
}
if (bobHit) {
  bobHit.addEventListener('click', function () {
    summon.hidden ? openSummon() : closeSummon();
  });
}

/* Portrait glances: pupils drift toward the pointer or wander idly. */
function portraitGlance(x, y) {
  if (!portraitEl || portraitEl.hidden || reducedMotion.matches) return;
  var r = portraitEl.getBoundingClientRect();
  var dx = Math.max(-3, Math.min(3, ((x - (r.left + r.width / 2)) / window.innerWidth) * 12));
  var dy = Math.max(-2.5, Math.min(2.5, ((y - (r.top + r.height / 2)) / window.innerHeight) * 12));
  portraitEl.style.setProperty('--gx', dx.toFixed(1) + 'px');
  portraitEl.style.setProperty('--gy', dy.toFixed(1) + 'px');
}
setInterval(function () {
  if (!portraitEl || portraitEl.hidden || reducedMotion.matches) return;
  portraitEl.style.setProperty('--gx', (Math.random() * 6 - 3).toFixed(1) + 'px');
  portraitEl.style.setProperty('--gy', (Math.random() * 4 - 2).toFixed(1) + 'px');
}, 4200);
if (portraitEl) {
  portraitEl.addEventListener('click', function () {
    summon.hidden ? openSummon() : closeSummon();
  });
}

/* Orb breathes quietly: dims when idle, leans to the pointer, swells near. */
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
  if (orbEl && !orbEl.hidden) orbWake();
  if (orbEl && !orbEl.hidden && !reducedMotion.matches) {
    var r = orbEl.getBoundingClientRect();
    var dx = (e.clientX - (r.left + r.width / 2)) / 40;
    var dy = (e.clientY - (r.top + r.height / 2)) / 40;
    dx = Math.max(-4, Math.min(4, dx));
    dy = Math.max(-4, Math.min(4, dy));
    orbEl.style.transform = 'translate(' + dx.toFixed(1) + 'px,' + dy.toFixed(1) + 'px)';
  }
  portraitGlance(e.clientX, e.clientY);
}, { passive: true });

/* ── routing: #app/<id> deep links (the floor owns #terminal) ────────── */
function route() {
  var h = location.hash;
  var m = h.match(/^#app\/(.+)$/);
  if (m && byId[m[1]]) openApp(m[1]);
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
  var badge = $('tb-trail');
  if (live && badge && trailEl && trailEl.hidden && ev.actor !== 'human') badge.classList.add('ping');
}
function renderTrail() { if (!trailList) return; trailList.innerHTML = ''; trail.slice(-200).forEach(function (ev) { renderTrailRow(ev, false); }); trailList.scrollTop = trailList.scrollHeight; }
function toggleTrail(force) {
  if (!trailEl) return;
  trailEl.hidden = typeof force === 'boolean' ? !force : !trailEl.hidden;
  var b = $('tb-trail'); if (b) { b.classList.remove('ping'); b.setAttribute('aria-pressed', trailEl.hidden ? 'false' : 'true'); }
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
    jobs.push(installFromCatalogue(e.id, null).then(function () {
      trailAdd('system', stale ? 'update' : 'install', e.id + ' v' + e.version);
    }, function (err) { trailAdd('system', 'install-failed', e.id + ': ' + err.message); }));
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
  renderGrid(); renderDock(); refreshTasks();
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
  var imported = [], unchanged = [], skipped = [], queued = [];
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
    // Identical to what is installed: leave it alone (keeps catalogue updates flowing).
    if (cur && cur.version === r.version && cur.code === (r.code == null ? null : r.code) &&
        JSON.stringify(cur.entry) === JSON.stringify(r.entry)) { unchanged.push(r.id); return; }
    var rec = makeRecord(r.entry, r.code, 'import');
    rec.version = r.version || r.entry.version;
    installs.records[r.id] = rec;
    installs.removed = installs.removed.filter(function (x) { return x !== r.id; });
    imported.push(r.id);
  });
  imported.forEach(closeApp);   // a replaced app restarts from its new record
  if (!saveInstalls()) throw new Error('browser storage is full or blocked');
  rebuildApps();
  return { imported: imported, unchanged: unchanged, skipped: skipped, queued: queued };
}

/* ── state: the whole OS as plain data (no secret values, ever) ─────── */
function secretNames(id) {
  var out = [], pre = 'airis.secret.' + id + '.';
  try { for (var i = 0; i < localStorage.length; i++) { var k = localStorage.key(i); if (k && k.indexOf(pre) === 0) out.push(k.slice(pre.length)); } } catch (e) {}
  return out;
}
function state() {
  var focused = null;
  Object.keys(openWins).forEach(function (id) { if (openWins[id].classList.contains('focused')) focused = id; });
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
      mode: p ? p.mode : (w.want === 0 ? 'dock' : w.where === 'flat' ? 'flat' : 'slope')
    };
  });
  return {
    contract: CONTRACT ? CONTRACT.contract : null,
    theme: document.documentElement.getAttribute('data-theme'),
    layout: isPhone() ? 'phone' : 'desktop',
    view: osEl.hidden ? 'terminal' : 'os',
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
  open: function (a) { need(a.id); return openApp(a.id) || 'open'; },
  close: function (a) { need(a.id); closeApp(a.id); return 'closed'; },
  focus: function (a) { need(a.id); if (!openWins[a.id]) return openApp(a.id) || 'opened'; if (!slopeOn()) openWins[a.id].classList.remove('min'); focusWin(a.id); return 'focused'; },
  minimise: function (a) {
    needWin(a.id);
    if (slopeOn()) { commitSlope(S.minimise(slope, a.id), a.id); return 'minimised'; }
    openWins[a.id].classList.add('min');
    refreshTasks();
    saveWins();
    return 'minimised';
  },
  maximise: function (a) {
    needWin(a.id);
    if (slopeOn()) { commitSlope(S.toggleMax(slope, a.id), a.id); return 'maximised'; }
    var app = byId[a.id];
    if (isPhone() || app.size === 'full') return 'maximised';
    var ctl = winControls[a.id];
    if (ctl) ctl.setMaximised(!openWins[a.id].classList.contains('max'));
    focusWin(a.id);
    return 'maximised';
  },
  send: function (a) {
    requireSlope();
    needWin(a.id);
    if (a.side !== undefined && a.side !== null && a.side !== 'L' && a.side !== 'R') throw new Error("side must be 'L' or 'R'");
    var next = S.sendWindow(slope, a.id, a.side == null ? undefined : a.side, a.icon ? 0 : 1);
    commitSlope(next, a.id);
    return 'sent';
  },
  half: function (a) {
    requireSlope();
    needWin(a.id);
    if (a.half !== 'top' && a.half !== 'bottom') throw new Error('half must be top or bottom');
    commitSlope(S.takeHalf(slope, a.id, a.half), a.id);
    return 'halved';
  },
  tile: function () {
    requireSlope();
    commitSlope(S.tileFlat(slope), focusedWinId());
    return 'tiled';
  },
  shunt: function (a) {
    requireSlope();
    needWin(a.id);
    commitSlope(S.shuntOthers(slope, a.id), a.id);
    return 'shunted';
  },
  place: function (a) {
    requireSlope();
    needWin(a.id);
    if (typeof a.x !== 'number' || !Number.isFinite(a.x)) throw new Error('x must be a finite number');
    if (typeof a.y !== 'number' || !Number.isFinite(a.y)) throw new Error('y must be a finite number');
    var dims = slopeDims();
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
    commitSlope(S.resizeWindow(slope, a.id, a.edge, a.dx, a.dy, slopeDims()), a.id);
    return 'resized';
  },
  stretch: function (a) {
    requireSlope();
    needWin(a.id);
    if (!STRETCH_EDGES[a.edge]) throw new Error('edge must be n, s, e or w');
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
  diagnostic: function () { if (!window.airisDiagnostic) throw new Error('Diagnostic is unavailable'); window.airisDiagnostic.open(); return 'shown'; }
};
function need(id) { if (!byId[id]) throw new Error('no such installed app: ' + id); }
function needWin(id) {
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
  'hello': function (id) {
    var a = byId[id];
    return { appId: id, entry: installs.records[id] ? installs.records[id].entry : a, theme: document.documentElement.getAttribute('data-theme'),
      capabilities: a.capabilities || [], contract: CONTRACT.contract };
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
    applyPresence();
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
  if (isPhone()) toOpen = toOpen.slice(-1);
  restoring = true;
  try {
    toOpen.forEach(function (id) {
      try { openApp(id); } catch (e) {}
    });
  } finally {
    restoring = false;
  }
  var droppedSlope = false;
  Object.keys(slope.wins).forEach(function (id) {
    if (!openWins[id]) { slope = S.closeWindow(slope, id); droppedSlope = true; }
  });
  if (slopeOn()) {
    if (deepId && slope.wins[deepId] && openWins[deepId]) {
      commitSlope(S.bringWindow(slope, deepId), deepId);
    } else {
      commitSlope(slope, S.nextActive(slope, slopeDims()));
    }
  } else if (droppedSlope) {
    saveWins();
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

var trailBtn = $('tb-trail'), trailX = $('trail-x');
if (trailBtn) trailBtn.addEventListener('click', function () { act('trail', {}, 'human'); });
if (trailX) trailX.addEventListener('click', function () { act('trail', {}, 'human'); });
var trailDiag = $('trail-diag');
if (trailDiag) trailDiag.addEventListener('click', function () { act('diagnostic', {}, 'human'); });
var sbTrail = $('sb-trail');
if (sbTrail) sbTrail.addEventListener('click', function () { act('trail', {}, 'human'); });

function getJSON(u) {
  return fetch(u, { cache: 'no-store' }).then(function (r) {
    if (!r.ok) throw new Error(u + ' HTTP ' + r.status);
    return r.json();
  });
}
Promise.all([getJSON('./airis.contract.json'), getJSON('./manifest.json')])
  .then(function (both) { CONTRACT = both[0]; return boot(both[1]); })
  .catch(function (err) {
    // Boot guard: hide OS chrome, reveal the floor with the error in one line.
    floor.fail('Shell boot failed (' + err.message + '). Try ls for standalone app links.');
  });

})();
