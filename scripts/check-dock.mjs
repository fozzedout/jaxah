#!/usr/bin/env node
// Rendered check: the shell-owned Show/Hide Scrapbook toggle in document host
// windows, the docked Scrapbook window on desktop, and the inline fallback on
// phone and standalone pages.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

let playwright;
if (process.env.PLAYWRIGHT_CORE) {
  try { playwright = await import(pathToFileURL(path.join(process.env.PLAYWRIGHT_CORE, 'index.js')).href); } catch {}
}
if (!playwright) {
  try { playwright = await import('playwright-core'); } catch {}
}
if (!playwright) {
  console.log('SKIPPED: playwright-core not found (set PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core)');
  process.exit(2);
}

let fails = 0, passes = 0;
const ok = (cond, what) => { if (cond) passes++; else { fails++; console.log('FAIL ' + what); } return cond; };
const base = (process.argv[2] || 'http://localhost:8788').replace(/\/$/, '');
const manifest = JSON.parse(fs.readFileSync(fileURLToPath(new URL('../manifest.json', import.meta.url)), 'utf8'));
const writeEntry = manifest.apps.find((a) => a.id === 'write');
const shotDir = process.argv[3] ? path.resolve(process.argv[3]) : null;
if (shotDir) fs.mkdirSync(shotDir, { recursive: true });

const TIMEOUT = 8000;
const near = (a, b, tol) => typeof a === 'number' && typeof b === 'number' && Math.abs(a - b) <= (tol == null ? 2 : tol);

function savedStore(now) {
  return {
    rev: 1, seeded: true,
    folders: { '/Documents': { path: '/Documents', name: 'Documents', created: now, modified: now } },
    files: {
      '/Documents/a.wri': {
        path: '/Documents/a.wri', name: 'a.wri', type: 'write', size: 9,
        created: now, modified: now, content: '<p>hi</p>', scrapbook: [], smartFolders: []
      }
    },
    launch: { app: 'write', path: '/Documents/a.wri', at: now }
  };
}
async function setLaunch(page, app, path) {
  await page.evaluate(({ app, path }) => {
    try {
      const s = JSON.parse(localStorage.getItem('airis.files.v1') || 'null');
      if (!s) return;
      s.launch = { app: app, path: path, at: Date.now() };
      s.rev = (s.rev || 0) + 1;
      localStorage.setItem('airis.files.v1', JSON.stringify(s));
    } catch (e) {}
  }, { app, path });
}
function blankStore(now) {
  return {
    rev: 1, seeded: true,
    folders: { '/Documents': { path: '/Documents', name: 'Documents', created: now, modified: now } },
    files: {},
    launch: null
  };
}

async function bootPage(page) {
  page.setDefaultTimeout(TIMEOUT);
  page.setDefaultNavigationTimeout(TIMEOUT);
  await page.goto(base + '/', { waitUntil: 'load', timeout: TIMEOUT });
  await page.waitForFunction(() => {
    const os = document.getElementById('os');
    const pw = document.getElementById('programs-win');
    return !!os && !os.hidden && !!window.airis && !!pw && pw.getAttribute('data-slope') != null;
  }, null, { timeout: TIMEOUT, polling: 'raf' });
  return page;
}

async function putStore(page, store) {
  await page.evaluate((s) => { localStorage.setItem('airis.files.v1', JSON.stringify(s)); }, store);
}

async function appFrame(page, id) {
  await page.waitForFunction((appId) => {
    const w = document.querySelector('.window[data-app-id="' + appId + '"]');
    const f = w && w.querySelector('iframe');
    return !!(f && f.contentWindow);
  }, id, { timeout: TIMEOUT, polling: 'raf' });
  const win = page.locator('.window[data-app-id="' + id + '"]');
  const handle = await win.locator('iframe').elementHandle({ timeout: TIMEOUT });
  const frame = handle && await handle.contentFrame();
  if (!frame) throw new Error('no content frame for ' + id);
  await frame.waitForLoadState('load').catch(() => {});
  return { win, frame };
}

async function openApp(page, id) {
  await page.evaluate((appId) => { location.hash = '#app/' + appId; }, id);
  return await appFrame(page, id);
}

async function waitForPage(page, fn, arg, label) {
  try { await page.waitForFunction(fn, arg, { timeout: TIMEOUT, polling: 'raf' }); }
  catch (e) { throw new Error(label + ': timed out'); }
}
async function waitForFrame(frame, fn, arg, label) {
  try { await frame.waitForFunction(fn, arg, { timeout: TIMEOUT, polling: 'raf' }); }
  catch (e) { throw new Error(label + ': timed out'); }
}

async function settle(page, selector) {
  await page.waitForFunction((sel) => {
    const cache = window.__checkDockSettle || (window.__checkDockSettle = {});
    const els = Array.from(document.querySelectorAll(sel));
    const sig = els.map((el) => {
      const r = el.getBoundingClientRect();
      return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(',');
    }).join('|');
    const now = performance.now();
    const prev = cache[sel];
    if (!prev || prev.sig !== sig) { cache[sel] = { sig, since: now }; return false; }
    return now - prev.since >= 120;
  }, selector, { timeout: TIMEOUT, polling: 'raf' });
}

async function toggleInfo(page, id) {
  return await page.evaluate((appId) => {
    const w = document.querySelector('.window[data-app-id="' + appId + '"]');
    if (!w) return { win: false, exists: false };
    const b = w.querySelector(':scope > .slope-head [data-act="scrapbook"]');
    if (!b) return { win: true, exists: false };
    const r = b.getBoundingClientRect();
    const cs = getComputedStyle(b);
    const clone = b.cloneNode(true);
    clone.querySelectorAll('.slope-scrap-mark').forEach((n) => n.remove());
    return {
      win: true, exists: true,
      text: clone.textContent.replace(/\s+/g, ' ').trim(),
      shown: b.getAttribute('data-shown'),
      visible: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0,
      title: b.getAttribute('title'),
      ariaLabel: b.getAttribute('aria-label'),
      rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
    };
  }, id);
}

async function assertHeadFits(page, id, label) {
  const info = await page.evaluate((appId) => {
    const w = document.querySelector('.window[data-app-id="' + appId + '"]');
    if (!w) return null;
    const close = w.querySelector(':scope > .slope-head .slope-btn[data-act="close"]');
    const toggle = w.querySelector(':scope > .slope-head [data-act="scrapbook"]');
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        left: r.left, top: r.top, right: r.right, bottom: r.bottom,
        width: r.width, height: r.height,
        visible: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0
      };
    };
    return { win: box(w), close: box(close), toggle: box(toggle) };
  }, id);
  ok(info && info.win && info.close && info.toggle, label + ': head close and scrapbook toggle exist');
  if (!info || !info.win || !info.close || !info.toggle) return;
  const inside = (r, w) => r.left >= w.left - 0.5 && r.right <= w.right + 0.5 && r.top >= w.top - 0.5 && r.bottom <= w.bottom + 0.5;
  ok(info.close.visible && inside(info.close, info.win),
    label + ': close button is fully inside the window (' + JSON.stringify(info.close) + ' vs ' + JSON.stringify(info.win) + ')');
  ok(info.toggle.visible && inside(info.toggle, info.win),
    label + ': scrapbook toggle is fully inside the window (' + JSON.stringify(info.toggle) + ' vs ' + JSON.stringify(info.win) + ')');
  const overlap = info.close.left < info.toggle.right - 0.5 && info.toggle.left < info.close.right - 0.5 &&
    info.close.top < info.toggle.bottom - 0.5 && info.toggle.top < info.close.bottom - 0.5;
  ok(!overlap, label + ': close button and scrapbook toggle do not overlap (' +
    JSON.stringify(info.close) + ' vs ' + JSON.stringify(info.toggle) + ')');
}

async function waitToggle(page, id, shown, label, expectedName) {
  await waitForPage(page, ({ appId, wantShown, name }) => {
    const w = document.querySelector('.window[data-app-id="' + appId + '"]');
    const b = w && w.querySelector(':scope > .slope-head [data-act="scrapbook"]');
    if (!b) return false;
    const r = b.getBoundingClientRect();
    const cs = getComputedStyle(b);
    if (cs.display === 'none' || cs.visibility === 'hidden' || !(r.width > 0 && r.height > 0)) return false;
    if (b.getAttribute('data-shown') !== (wantShown ? '1' : '0')) return false;
    const clone = b.cloneNode(true);
    clone.querySelectorAll('.slope-scrap-mark').forEach((n) => n.remove());
    const text = clone.textContent.replace(/\s+/g, ' ').trim();
    if (text !== (wantShown ? 'Hide' : 'Show') + ' Scrapbook') return false;
    if (name) {
      const want = (wantShown ? 'Hide' : 'Show') + ' Scrapbook for ' + name;
      if (b.getAttribute('title') !== want || b.getAttribute('aria-label') !== want) return false;
    }
    return true;
  }, { appId: id, wantShown: shown, name: expectedName || '' }, label);
}

async function noToggle(page, id) {
  return await page.evaluate((appId) => {
    const w = document.querySelector('.window[data-app-id="' + appId + '"]');
    return !w || !w.querySelector(':scope > .slope-head [data-act="scrapbook"]');
  }, id);
}

async function dockState(page, hostId) {
  return await page.evaluate((host) => {
    const h = document.querySelector('.window[data-app-id="' + host + '"]');
    const d = document.querySelector('.window[data-app-id="scrapbook"]');
    const box = (el) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return {
        left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height,
        z: parseFloat(cs.zIndex) || 0,
        visible: cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0
      };
    };
    const hb = box(h);
    const db = box(d);
    const dockTitle = d && d.querySelector(':scope > .slope-head[data-dock-head] .dock-title');
    return {
      host: hb, dock: db,
      dockHost: d ? d.getAttribute('data-dock-host') : null,
      dataDock: !!(d && d.hasAttribute('data-dock')),
      dockHiddenClass: !!(d && (d.classList.contains('dock-hidden') || d.classList.contains('dock-tucked'))),
      separateIframe: !!(d && h && d.querySelector('iframe') && d.querySelector('iframe') !== h.querySelector('iframe')),
      dockContentVisible: !!(db && db.visible),
      dockTitle: dockTitle ? dockTitle.textContent.trim() : null
    };
  }, hostId);
}

async function waitDockShown(page, hostId, label) {
  await waitForPage(page, (host) => {
    const h = document.querySelector('.window[data-app-id="' + host + '"]');
    const d = document.querySelector('.window[data-app-id="scrapbook"]');
    if (!h || !d) return false;
    if (!d.hasAttribute('data-dock') || d.getAttribute('data-dock-host') !== host) return false;
    if (d.classList.contains('dock-hidden') || d.classList.contains('dock-tucked')) return false;
    const cs = getComputedStyle(d);
    if (cs.display === 'none' || cs.visibility === 'hidden') return false;
    const hr = h.getBoundingClientRect();
    const dr = d.getBoundingClientRect();
    if (!(dr.width > 0 && dr.height > 0 && dr.left < hr.left && dr.right > hr.left)) return false;
    if (Math.abs((dr.right - hr.left) - 12) > 3) return false;
    if (Math.abs((dr.top - hr.top) - 48) > 3) return false;
    if (Math.abs((hr.bottom - dr.bottom) - 20) > 3) return false;
    return true;
  }, hostId, label || 'dock shown');
  await settle(page, '.window[data-app-id="' + hostId + '"], .window[data-app-id="scrapbook"]');
}

async function waitDockHidden(page, label) {
  await waitForPage(page, () => {
    const d = document.querySelector('.window[data-app-id="scrapbook"]');
    if (!d) return true;
    const cs = getComputedStyle(d);
    const r = d.getBoundingClientRect();
    return cs.display === 'none' || cs.visibility === 'hidden' || r.width <= 0 || r.height <= 0 ||
      d.classList.contains('dock-hidden') || d.classList.contains('dock-tucked');
  }, null, label || 'dock hidden');
}

async function clickToggle(page, id, label) {
  const btn = page.locator('.window[data-app-id="' + id + '"] > .slope-head [data-act="scrapbook"]');
  await btn.waitFor({ state: 'visible', timeout: TIMEOUT });
  await btn.click();
}

async function scrapFrame(page) {
  await waitForPage(page, () => {
    const d = document.querySelector('.window[data-app-id="scrapbook"]');
    const f = d && d.querySelector('iframe');
    return !!(f && f.contentWindow);
  }, null, 'scrapbook frame');
  const win = page.locator('.window[data-app-id="scrapbook"]');
  const handle = await win.locator('iframe').elementHandle({ timeout: TIMEOUT });
  const frame = handle && await handle.contentFrame();
  if (!frame) throw new Error('no scrapbook content frame');
  await frame.waitForLoadState('load').catch(() => {});
  return frame;
}

async function inlineSizes(frame) {
  return await frame.evaluate(() => {
    const size = (id) => {
      const el = document.getElementById(id);
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      return { width: r.width, height: r.height, display: cs.display, visibility: cs.visibility };
    };
    return { scrap: size('scrap'), toggle: size('scrapToggle') };
  });
}

function assertDockGeometry(g, label, fullCheck) {
  ok(g && g.host && g.dock, label + ': host and dock windows exist');
  if (!g || !g.host || !g.dock) return;
  ok(g.dataDock && g.dockHost, label + ': dock is marked data-dock with data-dock-host (got ' + g.dockHost + ')');
  ok(g.dockTitle === 'SCRAPBOOK', label + ': dock head shows SCRAPBOOK (got ' + JSON.stringify(g.dockTitle) + ')');
  ok(g.separateIframe, label + ': dock has its own iframe');
  ok(g.dockContentVisible && g.dock.visible, label + ': dock window is visible');
  ok(g.dock.z < g.host.z, label + ': dock z-index is below the host (' + g.dock.z + ' < ' + g.host.z + ')');
  ok(g.dock.left < g.host.left, label + ': dock visible part sits left of the host (' + g.dock.left + ' < ' + g.host.left + ')');
  ok(near(g.dock.right, g.host.left + 12), label + ': dock right edge = host left + 12 (' + g.dock.right + ' vs ' + (g.host.left + 12) + ')');
  if (fullCheck) {
    ok(near(g.dock.top, g.host.top + 48), label + ': dock top = host top + 48 (' + g.dock.top + ' vs ' + (g.host.top + 48) + ')');
    ok(near(g.dock.bottom, g.host.bottom - 20), label + ': dock bottom = host bottom - 20 (' + g.dock.bottom + ' vs ' + (g.host.bottom - 20) + ')');
  }
}

async function waitWriteLoaded(frame, pathText, label) {
  await waitForFrame(frame, (p) => {
    const editor = document.getElementById('editor');
    const labelEl = document.getElementById('pathLabel');
    if (!editor || !labelEl) return false;
    return labelEl.textContent === p;
  }, pathText, label || 'write ready');
}

async function scenario(label, viewport, options, run) {
  let context;
  try {
    context = await browser.newContext({ viewport, ...(options || {}) });
    const page = await context.newPage();
    await run(page, context);
  } catch (error) {
    ok(false, label + ': ' + (error && error.message ? error.message : error));
  } finally {
    if (context) { try { await context.close(); } catch (e) {} }
  }
}

async function s1(viewport, kind) {
  const label = `S1 ${viewport.width}x${viewport.height} ${kind}`;
  await scenario(label, viewport, {}, async (page) => {
    await bootPage(page);
    const now = Date.now();
    await putStore(page, kind === 'saved' ? savedStore(now) : blankStore(now));
    const { frame } = await openApp(page, 'write');
    await waitWriteLoaded(frame, kind === 'saved' ? '/Documents/a.wri' : 'Untitled', label + ' write ready');
    const expectedName = kind === 'saved' ? 'a.wri' : 'this new document';
    await waitToggle(page, 'write', false, label + ' toggle show initially', expectedName);
    await assertHeadFits(page, 'write', label + ' toggle show initially');

    const before = await inlineSizes(frame);
    ok(before.scrap && before.scrap.width === 0 && before.scrap.height === 0,
      label + ': inline #scrap has zero size before (got ' + JSON.stringify(before.scrap) + ')');
    ok(before.toggle && before.toggle.width === 0 && before.toggle.height === 0,
      label + ': inline #scrapToggle has zero size before (got ' + JSON.stringify(before.toggle) + ')');

    if (shotDir && viewport.width === 1440 && viewport.height === 900 && kind === 'saved') {
      await settle(page, '.window[data-app-id="write"]');
      await page.screenshot({ path: path.join(shotDir, 's1-1440x900-saved-hidden.png') });
    }

    await clickToggle(page, 'write', label);
    await waitToggle(page, 'write', true, label + ' toggle hide after show', expectedName);
    await assertHeadFits(page, 'write', label + ' toggle hide after show');
    await waitDockShown(page, 'write', label);
    const shown = await dockState(page, 'write');
    assertDockGeometry(shown, label);
    if (shotDir && viewport.width === 1440 && viewport.height === 900 && kind === 'saved') {
      await page.screenshot({ path: path.join(shotDir, 's1-1440x900-saved-shown.png') });
    }
    const after = await inlineSizes(frame);
    ok(after.scrap && after.scrap.width === 0 && after.scrap.height === 0,
      label + ': inline #scrap has zero size after (got ' + JSON.stringify(after.scrap) + ')');
    ok(after.toggle && after.toggle.width === 0 && after.toggle.height === 0,
      label + ': inline #scrapToggle has zero size after (got ' + JSON.stringify(after.toggle) + ')');

    await clickToggle(page, 'write', label);
    await waitToggle(page, 'write', false, label + ' toggle show after hide', expectedName);
    await assertHeadFits(page, 'write', label + ' toggle show after hide');
    await waitDockHidden(page, label + ' dock hidden');
    const hiddenDock = await dockState(page, 'write');
    ok(!hiddenDock.dock || !hiddenDock.dock.visible || hiddenDock.dockHiddenClass,
      label + ': scrapbook window is gone or hidden after Hide');

    await clickToggle(page, 'write', label);
    await waitToggle(page, 'write', true, label + ' toggle hide after re-show', expectedName);
    await assertHeadFits(page, 'write', label + ' toggle hide after re-show');
    await waitDockShown(page, 'write', label);
    assertDockGeometry(await dockState(page, 'write'), label);
  });
}

async function s2() {
  const label = 'S2 1280x720 left tile';
  await scenario(label, { width: 1280, height: 720 }, {}, async (page) => {
    await bootPage(page);
    await putStore(page, savedStore(Date.now()));
    await openApp(page, 'calculator');
    const calcIcon = page.locator('.window[data-app-id="calculator"] > .slope-head [data-act="icon"]');
    await calcIcon.waitFor({ state: 'visible', timeout: TIMEOUT });
    await calcIcon.click();
    await waitForPage(page, () => {
      const c = document.querySelector('.window[data-app-id="calculator"]');
      if (!c) return false;
      const r = c.getBoundingClientRect();
      return c.getAttribute('data-slope') === 'dock' && !!c.querySelector('.slope-icon') &&
        r.right < innerWidth * 0.4 && r.width > 0 && r.height > 0;
    }, null, label + ' calculator tile left');
    const calcRect = await page.evaluate(() => {
      const r = document.querySelector('.window[data-app-id="calculator"]').getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
    });
    ok(calcRect.right < 640, label + ': calculator is a left tile (' + JSON.stringify(calcRect) + ')');

    const { frame } = await openApp(page, 'write');
    await waitWriteLoaded(frame, '/Documents/a.wri', label + ' write ready');
    await waitToggle(page, 'write', false, label + ' toggle show', 'a.wri');
    await clickToggle(page, 'write', label);
    await waitToggle(page, 'write', true, label + ' toggle hide', 'a.wri');
    await waitDockShown(page, 'write', label);
    const g = await dockState(page, 'write');
    assertDockGeometry(g, label);
    const sizes = await inlineSizes(frame);
    ok(sizes.scrap && sizes.scrap.width === 0 && sizes.scrap.height === 0,
      label + ': Write never falls back to inline (it still docks)');
  });
}

async function s3() {
  const label = 'S3 1440x900 resize and drag with dock shown';
  await scenario(label, { width: 1440, height: 900 }, {}, async (page) => {
    await bootPage(page);
    await putStore(page, savedStore(Date.now()));
    const { frame } = await openApp(page, 'write');
    await waitWriteLoaded(frame, '/Documents/a.wri', label + ' write ready');
    await waitToggle(page, 'write', false, label + ' toggle show', 'a.wri');
    await clickToggle(page, 'write', label);
    await waitToggle(page, 'write', true, label + ' toggle hide', 'a.wri');
    await waitDockShown(page, 'write', label);
    await settle(page, '.window[data-app-id="write"], .window[data-app-id="scrapbook"]');
    const initial = await dockState(page, 'write');
    assertDockGeometry(initial, label + ' initial', true);

    const hostRect = async () => await page.evaluate(() => {
      const el = document.querySelector('.window[data-app-id="write"]');
      const r = el.getBoundingClientRect();
      return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
    });
    const dragEdge = async (edge, dx, dy) => {
      const handle = page.locator('.window[data-app-id="write"] > .slope-edge[data-edge="' + edge + '"]');
      await handle.waitFor({ state: 'visible', timeout: TIMEOUT });
      const box = await handle.boundingBox();
      if (!box) throw new Error('no box for edge ' + edge);
      const x = box.x + box.width / 2, y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + dx, y + dy, { steps: 10 });
      await page.mouse.up();
    };

    const r0 = await hostRect();
    await dragEdge('e', -200, 0);
    await waitForPage(page, (w) => {
      const el = document.querySelector('.window[data-app-id="write"]');
      return !!el && el.getBoundingClientRect().width < w - 120;
    }, r0.width, label + ' east resize');
    await settle(page, '.window[data-app-id="write"], .window[data-app-id="scrapbook"]');
    const r1 = await hostRect();
    ok(r1.width < r0.width - 120, label + ': Write really got narrower (' + r0.width + ' -> ' + r1.width + ')');
    assertDockGeometry(await dockState(page, 'write'), label + ' after east resize', true);

    await dragEdge('s', 0, -200);
    await waitForPage(page, (h) => {
      const el = document.querySelector('.window[data-app-id="write"]');
      return !!el && el.getBoundingClientRect().height < h - 120;
    }, r1.height, label + ' south resize');
    await settle(page, '.window[data-app-id="write"], .window[data-app-id="scrapbook"]');
    const r2 = await hostRect();
    ok(r2.height < r1.height - 120, label + ': Write really got shorter (' + r1.height + ' -> ' + r2.height + ')');
    assertDockGeometry(await dockState(page, 'write'), label + ' after south resize', true);

    const head = page.locator('.window[data-app-id="write"] > .slope-head');
    const hb = await head.boundingBox();
    if (!hb) throw new Error('no write head box');
    const hx = hb.x + 70, hy = hb.y + hb.height / 2;
    await page.mouse.move(hx, hy);
    await page.mouse.down();
    await page.mouse.move(hx + 120, hy + 40, { steps: 12 });
    await waitForPage(page, ({ left, top }) => {
      const h = document.querySelector('.window[data-app-id="write"]');
      const d = document.querySelector('.window[data-app-id="scrapbook"]');
      if (!h || !d) return false;
      const hr = h.getBoundingClientRect();
      const dr = d.getBoundingClientRect();
      return d.hasAttribute('data-dock') && hr.left > left + 80 && hr.top > top + 20 &&
        Math.abs((dr.right - hr.left) - 12) <= 2;
    }, { left: r2.left, top: r2.top }, label + ' dock follows host during head drag');
    const mid = await dockState(page, 'write');
    ok(mid.host && mid.dock && near(mid.dock.right, mid.host.left + 12),
      label + ': dock right edge = host left + 12 while mouse is still down (' +
      (mid.dock && mid.host ? mid.dock.right + ' vs ' + (mid.host.left + 12) : 'missing rects') + ')');
    await page.mouse.up();
    await waitForPage(page, ({ left, top }) => {
      const el = document.querySelector('.window[data-app-id="write"]');
      if (!el) return false;
      const r = el.getBoundingClientRect();
      return r.left > left + 80 && r.top > top + 20;
    }, { left: r2.left, top: r2.top }, label + ' head drag');
    await settle(page, '.window[data-app-id="write"], .window[data-app-id="scrapbook"]');
    const r3 = await hostRect();
    ok(r3.left > r2.left + 80 && r3.top > r2.top + 20,
      label + ': Write really moved right/down (' + r2.left + ',' + r2.top + ' -> ' + r3.left + ',' + r3.top + ')');
    assertDockGeometry(await dockState(page, 'write'), label + ' after head drag', true);
    await waitToggle(page, 'write', true, label + ' still shows Hide', 'a.wri');
  });
}

async function s4() {
  const label = 'S4 Write keeps the dock until another document Show';
  await scenario(label, { width: 1280, height: 720 }, {}, async (page) => {
    await bootPage(page);
    await putStore(page, savedStore(Date.now()));
    const w = await openApp(page, 'write');
    await waitWriteLoaded(w.frame, '/Documents/a.wri', label + ' write ready');
    await waitToggle(page, 'write', false, label + ' write show', 'a.wri');
    await clickToggle(page, 'write', label + ' write show click');
    await waitToggle(page, 'write', true, label + ' write hide', 'a.wri');
    await waitDockShown(page, 'write', label + ' write dock');

    // Opening Notepad takes focus but never takes the dock away from Write.
    const n = await openApp(page, 'notepad');
    await waitForFrame(n.frame, () => !!document.getElementById('editor') && !!document.getElementById('pathLabel'), null, label + ' notepad ready');
    await waitToggle(page, 'notepad', false, label + ' notepad shows Show', 'this new document');
    await waitToggle(page, 'write', true, label + ' write still Hide', 'a.wri');
    await waitDockShown(page, 'write', label + ' dock stays on write after opening notepad');
    let g = await dockState(page, 'write');
    assertDockGeometry(g, label + ' after opening notepad');
    ok(g.dockHost === 'write', label + ': opening Notepad keeps data-dock-host on write (got ' + g.dockHost + ')');

    // Opening Paint does not move or hide the dock behind Write either.
    await openApp(page, 'paint');
    await waitForPage(page, () => {
      const p = document.querySelector('.window[data-app-id="paint"]');
      return !!(p && p.classList.contains('focused'));
    }, null, label + ' paint focused');
    await waitDockShown(page, 'write', label + ' dock stays on write after opening paint');
    await waitToggle(page, 'write', true, label + ' write still Hide after paint', 'a.wri');
    await waitToggle(page, 'notepad', false, label + ' notepad still Show after paint', 'this new document');
    await page.evaluate(() => window.airis.do('close', { id: 'paint' }));
    await waitForPage(page, () => !document.querySelector('.window[data-app-id="paint"]'), null, label + ' paint closed');

    // Arrange the two full-flat windows so each head is reachable: narrow
    // Notepad and move it right, then narrow Write at the left.
    await page.evaluate(async () => {
      await window.airis.do('resize', { id: 'notepad', edge: 'e', dx: -280, dy: 0 });
      await window.airis.do('place', { id: 'notepad', x: 0.61, y: 0.5 });
    });
    await settle(page, '.window[data-app-id="notepad"]');

    // Focus Write by clicking the exposed part of its head: the dock stays on Write.
    const whead = page.locator('.window[data-app-id="write"] > .slope-head');
    const wb = await whead.boundingBox();
    const nrect = await page.evaluate(() => {
      const r = document.querySelector('.window[data-app-id="notepad"]').getBoundingClientRect();
      return { left: r.left };
    });
    if (!wb) throw new Error('no write head box');
    await page.mouse.click(Math.min(wb.x + 70, nrect.left - 30), wb.y + wb.height / 2);
    await waitDockShown(page, 'write', label + ' dock stays on write after focusing write');
    await waitToggle(page, 'write', true, label + ' write hide after focus', 'a.wri');
    await waitToggle(page, 'notepad', false, label + ' notepad unfocused shows Show', 'this new document');
    await assertHeadFits(page, 'notepad', label + ' notepad narrow toggle show');
    g = await dockState(page, 'write');
    ok(g.dockHost === 'write', label + ': focusing Write keeps data-dock-host on write');
    await page.evaluate(async () => {
      await window.airis.do('resize', { id: 'write', edge: 'e', dx: -280, dy: 0 });
    });
    await settle(page, '.window[data-app-id="write"], .window[data-app-id="notepad"]');

    // Only the explicit Show on another document moves the dock: click Notepad's Show.
    await clickToggle(page, 'notepad', label + ' notepad show');
    await waitToggle(page, 'notepad', true, label + ' notepad hide after Show', 'this new document');
    await waitToggle(page, 'write', false, label + ' write shows Show after explicit move', 'a.wri');
    await waitDockShown(page, 'notepad', label + ' dock moved to notepad');
    g = await dockState(page, 'notepad');
    assertDockGeometry(g, label + ' notepad after Show');
    ok(g.dockHost === 'notepad' && g.dockContentVisible,
      label + ': clicking Notepad Show moves the dock to Notepad (got ' + JSON.stringify({ host: g.dockHost, visible: g.dockContentVisible }) + ')');
    await assertHeadFits(page, 'notepad', label + ' notepad narrow toggle hide');

    // The explicit action moves it back, and Write's button reads Hide again.
    await page.evaluate(() => window.airis.do('scrapbook', { id: 'write', open: true }));
    await waitDockShown(page, 'write', label + ' dock moved back to write');
    await waitToggle(page, 'write', true, label + ' write hide after move back', 'a.wri');
    await waitToggle(page, 'notepad', false, label + ' notepad shows Show after move back', 'this new document');
    g = await dockState(page, 'write');
    ok(g.dockHost === 'write', label + ': explicit scrapbook action moves the dock back to Write');
    assertDockGeometry(g, label + ' write after move back');

    // Focusing Notepad again still does not steal the dock from Write.
    const npt = await page.evaluate(() => {
      const w = document.querySelector('.window[data-app-id="notepad"]');
      const head = w && w.querySelector(':scope > .slope-head');
      if (!head) return null;
      const r = head.getBoundingClientRect();
      for (let x = r.left + 6; x < r.right - 6; x += 4) {
        for (let y = r.top + 4; y < r.bottom - 4; y += 6) {
          const el = document.elementFromPoint(x, y);
          if (!el || !head.contains(el) || el.closest('button, a')) continue;
          return { x, y };
        }
      }
      return null;
    });
    if (!npt) throw new Error('no non-button point on the notepad head');
    await page.mouse.click(npt.x, npt.y);
    await waitDockShown(page, 'write', label + ' dock stays on write after refocusing notepad');
    g = await dockState(page, 'write');
    ok(g.dockHost === 'write', label + ': focusing Notepad does not retarget the dock');
    if (shotDir) await page.screenshot({ path: path.join(shotDir, 's4-write-notepad-dock.png') });
  });
}

async function s5() {
  const label = 'S5 shared document record';
  await scenario(label, { width: 1280, height: 720 }, {}, async (page) => {
    await bootPage(page);
    await putStore(page, savedStore(Date.now()));
    const { frame } = await openApp(page, 'write');
    await waitWriteLoaded(frame, '/Documents/a.wri', label + ' write ready');
    await waitToggle(page, 'write', false, label + ' show', 'a.wri');
    await clickToggle(page, 'write', label);
    await waitToggle(page, 'write', true, label + ' hide', 'a.wri');
    await waitDockShown(page, 'write', label);
    const scrap = await scrapFrame(page);
    await waitForFrame(scrap, () => !!document.getElementById('scrapAdd'), null, label + ' scrapbook ready');

    const clipText = 'Shared record clip for a.wri';
    await scrap.locator('#scrapAdd').click();
    await scrap.locator('#scrapComposer:not([hidden]) #scrapAddText').fill(clipText);
    await scrap.locator('#scrapComposerAdd').click();
    await waitForFrame(scrap, () => {
      const c = document.getElementById('scrapComposer');
      return !!c && c.hidden;
    }, null, label + ' add clip composer closed');
    await waitForPage(page, (text) => {
      try {
        const store = JSON.parse(localStorage.getItem('airis.files.v1'));
        const f = store && store.files && store.files['/Documents/a.wri'];
        return !!f && Array.isArray(f.scrapbook) && f.scrapbook.some((c) => c && c.text === text);
      } catch (e) { return false; }
    }, clipText, label + ' clip stored');
    ok(true, label + ': scrapbook clip is persisted in /Documents/a.wri');

    await frame.locator('#editor').click();
    await page.keyboard.type(' shared text');
    await frame.locator('#saveBtn').click();
    await waitForPage(page, (text) => {
      try {
        const store = JSON.parse(localStorage.getItem('airis.files.v1'));
        const f = store && store.files && store.files['/Documents/a.wri'];
        return !!f && typeof f.content === 'string' && f.content.indexOf(text) !== -1 && f.content !== '<p>hi</p>' &&
          Array.isArray(f.scrapbook) && f.scrapbook.some((c) => c && c.text === 'Shared record clip for a.wri');
      } catch (e) { return false; }
    }, 'shared text', label + ' write save keeps clip');
    const after = await page.evaluate(() => {
      const store = JSON.parse(localStorage.getItem('airis.files.v1'));
      const f = store.files['/Documents/a.wri'];
      return { content: f.content, clips: f.scrapbook.map((c) => c.text) };
    });
    ok(after.content.indexOf('shared text') !== -1 && after.content !== '<p>hi</p>',
      label + ': Write content changed after Save (' + after.content + ')');
    ok(after.clips.indexOf('Shared record clip for a.wri') !== -1,
      label + ': clip is still in the record after Write Save (' + JSON.stringify(after.clips) + ')');
  });
}

async function s6() {
  const label = 'S6 blank document unsaved note and Save As';
  await scenario(label, { width: 1280, height: 720 }, {}, async (page) => {
    await bootPage(page);
    await putStore(page, blankStore(Date.now()));
    const { frame } = await openApp(page, 'write');
    await waitWriteLoaded(frame, 'Untitled', label + ' write ready');
    await waitToggle(page, 'write', false, label + ' show', 'this new document');
    await clickToggle(page, 'write', label);
    await waitToggle(page, 'write', true, label + ' hide', 'this new document');
    await waitDockShown(page, 'write', label);
    const scrap = await scrapFrame(page);
    await scrap.waitForFunction(() => {
      const n = document.getElementById('unsavedNote');
      if (!n) return false;
      const r = n.getBoundingClientRect();
      return document.documentElement.classList.contains('unsaved') &&
        getComputedStyle(n).display !== 'none' && r.width > 0 && r.height > 0;
    }, null, { timeout: TIMEOUT, polling: 'raf' });
    const note = await scrap.evaluate(() => {
      const n = document.getElementById('unsavedNote');
      const b = document.querySelector('.scrap-body');
      const br = b ? b.getBoundingClientRect() : { width: 0, height: 0 };
      const add = document.getElementById('scrapAdd');
      const ar = add ? add.getBoundingClientRect() : { width: 0, height: 0 };
      const acs = add ? getComputedStyle(add) : null;
      const bcs = b ? getComputedStyle(b) : null;
      return {
        text: n ? n.textContent : '',
        unsaved: document.documentElement.classList.contains('unsaved'),
        bodyDisplay: bcs ? bcs.display : null,
        bodyShown: !!b && bcs.display !== 'none' && bcs.visibility !== 'hidden' && br.width > 0 && br.height > 0,
        addShown: !!add && acs.display !== 'none' && acs.visibility !== 'hidden' && ar.width > 0 && ar.height > 0
      };
    });
    ok(note.unsaved && note.text.indexOf('These clips are saved with the document when you save it.') !== -1,
      label + ': docked blank document shows #unsavedNote (' + JSON.stringify(note.text) + ')');
    ok(note.bodyShown && note.addShown,
      label + ': .scrap-body and #scrapAdd are shown while unsaved (body ' + note.bodyDisplay + ', add ' + note.addShown + ')');

    const unsavedClip = 'Clip added before Save As';
    await scrap.locator('#scrapAdd').click();
    await scrap.locator('#scrapComposer:not([hidden]) #scrapAddText').fill(unsavedClip);
    await scrap.locator('#scrapComposerAdd').click();
    await waitForFrame(scrap, (text) => {
      const c = document.getElementById('scrapComposer');
      const list = document.getElementById('scrapList');
      return !!c && c.hidden && !!list && list.textContent.indexOf(text) !== -1;
    }, unsavedClip, label + ' unsaved clip added');

    await frame.locator('#saveAsBtn').click();
    await waitForFrame(frame, () => {
      const o = document.getElementById('overlay');
      return !!o && !o.hidden && !!document.querySelector('#dlgBody input');
    }, null, label + ' save as dialog');
    await frame.locator('#dlgBody input').fill('/Documents/new.wri');
    await frame.locator('#dlgActions button.primary').click();
    await waitWriteLoaded(frame, '/Documents/new.wri', label + ' saved new.wri');
    await waitForPage(page, () => {
      try {
        const store = JSON.parse(localStorage.getItem('airis.files.v1'));
        return !!(store && store.files && store.files['/Documents/new.wri']);
      } catch (e) { return false; }
    }, null, label + ' new.wri stored');
    await waitForPage(page, (text) => {
      try {
        const store = JSON.parse(localStorage.getItem('airis.files.v1'));
        const f = store && store.files && store.files['/Documents/new.wri'];
        return !!(f && Array.isArray(f.scrapbook) && f.scrapbook.some((c) => c && c.text === text));
      } catch (e) { return false; }
    }, unsavedClip, label + ' unsaved clip stored in new.wri');
    const savedClips = await page.evaluate(() => {
      try {
        const store = JSON.parse(localStorage.getItem('airis.files.v1'));
        const f = store && store.files && store.files['/Documents/new.wri'];
        return f && Array.isArray(f.scrapbook) ? f.scrapbook.map((c) => c && c.text) : [];
      } catch (e) { return []; }
    });
    ok(savedClips.indexOf(unsavedClip) !== -1,
      label + ': unsaved clip is in new.wri.scrapbook after Save As (' + JSON.stringify(savedClips) + ')');
    await waitForFrame(scrap, () => {
      const n = document.getElementById('unsavedNote');
      const r = n ? n.getBoundingClientRect() : { width: 0, height: 0 };
      const cs = n ? getComputedStyle(n) : null;
      const doc = document.getElementById('scrapDoc');
      const header = document.querySelector('.scrap-head');
      const headerText = header ? header.textContent : '';
      const gone = !n || cs.display === 'none' || r.width === 0 || r.height === 0;
      const pathShown = (doc && doc.textContent.indexOf('/Documents/new.wri') !== -1) || headerText.indexOf('/Documents/new.wri') !== -1;
      return gone && pathShown && !document.documentElement.classList.contains('unsaved');
    }, null, label + ' scrapbook header path after Save As');
    const afterNote = await scrap.evaluate(() => {
      const n = document.getElementById('unsavedNote');
      const r = n ? n.getBoundingClientRect() : { width: 0, height: 0 };
      const cs = n ? getComputedStyle(n) : null;
      return {
        visible: !!n && cs.display !== 'none' && r.width > 0 && r.height > 0,
        header: (document.getElementById('scrapDoc') || {}).textContent || '',
        headText: document.querySelector('.scrap-head') ? document.querySelector('.scrap-head').textContent : '',
        bodyDisplay: document.querySelector('.scrap-body') ? getComputedStyle(document.querySelector('.scrap-body')).display : null
      };
    });
    ok(!afterNote.visible, label + ': #unsavedNote goes away after Save As');
    ok((afterNote.header + ' ' + afterNote.headText).indexOf('/Documents/new.wri') !== -1,
      label + ': scrapbook header shows /Documents/new.wri (got ' + JSON.stringify(afterNote.header) + ')');
    await waitToggle(page, 'write', true, label + ' hide after Save As', 'new.wri');
    await waitDockShown(page, 'write', label);
    assertDockGeometry(await dockState(page, 'write'), label + ' dock stays after Save As');
  });
}

async function s7() {
  const label = 'S7 full screen';
  await scenario(label, { width: 1280, height: 720 }, {}, async (page) => {
    await bootPage(page);
    await putStore(page, savedStore(Date.now()));
    const { frame } = await openApp(page, 'write');
    await waitWriteLoaded(frame, '/Documents/a.wri', label + ' write ready');
    await waitToggle(page, 'write', false, label + ' show', 'a.wri');
    await clickToggle(page, 'write', label);
    await waitToggle(page, 'write', true, label + ' hide', 'a.wri');
    await waitDockShown(page, 'write', label);

    await page.locator('.window[data-app-id="write"] > .slope-head [data-act="full"]').click();
    await waitForPage(page, () => {
      const w = document.querySelector('.window[data-app-id="write"]');
      return !!w && w.hasAttribute('data-full');
    }, null, label + ' enters full screen');
    await waitToggle(page, 'write', false, label + ' show in full', 'a.wri');
    await waitDockHidden(page, label + ' dock hidden in full');
    const sizes = await inlineSizes(frame);
    ok(sizes.scrap && sizes.scrap.width === 0 && sizes.scrap.height === 0,
      label + ': no inline aside in full screen (got ' + JSON.stringify(sizes.scrap) + ')');
    const gFull = await dockState(page, 'write');
    ok(!gFull.dock || !gFull.dock.visible || gFull.dockHiddenClass,
      label + ': separate scrapbook window hidden in full screen');

    await clickToggle(page, 'write', label + ' show from full');
    await waitForPage(page, () => {
      const w = document.querySelector('.window[data-app-id="write"]');
      return !!w && !w.hasAttribute('data-full');
    }, null, label + ' leaves full screen');
    await waitToggle(page, 'write', true, label + ' hide after leaving full', 'a.wri');
    await waitDockShown(page, 'write', label);
    assertDockGeometry(await dockState(page, 'write'), label + ' dock shown after leaving full');
  });
}

async function s8() {
  const label = 'S8 minimise and restore';
  await scenario(label, { width: 1280, height: 720 }, {}, async (page) => {
    await bootPage(page);
    await putStore(page, savedStore(Date.now()));
    const { frame } = await openApp(page, 'write');
    await waitWriteLoaded(frame, '/Documents/a.wri', label + ' write ready');
    await waitToggle(page, 'write', false, label + ' show', 'a.wri');
    await clickToggle(page, 'write', label);
    await waitToggle(page, 'write', true, label + ' hide', 'a.wri');
    await waitDockShown(page, 'write', label);

    await page.locator('.window[data-app-id="write"] > .slope-head [data-act="icon"]').click();
    await waitForPage(page, () => {
      const w = document.querySelector('.window[data-app-id="write"]');
      return !!w && w.getAttribute('data-slope') === 'dock' && !!w.querySelector('.slope-icon');
    }, null, label + ' write minimised to icon');
    await waitDockHidden(page, label + ' dock hidden when minimised');
    const sizes = await inlineSizes(frame);
    ok(sizes.scrap && sizes.scrap.width === 0 && sizes.scrap.height === 0,
      label + ': no inline aside while minimised (got ' + JSON.stringify(sizes.scrap) + ')');

    const icon = page.locator('.window[data-app-id="write"] .slope-icon');
    await icon.waitFor({ state: 'visible', timeout: TIMEOUT });
    await icon.click();
    await waitToggle(page, 'write', true, label + ' hide after restore', 'a.wri');
    await waitDockShown(page, 'write', label + ' dock shown after restore');
    assertDockGeometry(await dockState(page, 'write'), label + ' restored');
  });
}

async function s9() {
  const label = 'S9 phone 390x844';
  await scenario(label, { width: 390, height: 844 }, { isMobile: true, hasTouch: true }, async (page) => {
    await bootPage(page);
    await putStore(page, savedStore(Date.now()));
    const { frame } = await openApp(page, 'write');
    await waitWriteLoaded(frame, '/Documents/a.wri', label + ' write ready');
    await waitForFrame(frame, () => {
      const b = document.getElementById('scrapToggle');
      if (!b) return false;
      const r = b.getBoundingClientRect();
      const cs = getComputedStyle(b);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0 &&
        !document.documentElement.classList.contains('dock-mode');
    }, null, label + ' inline #scrapToggle visible');
    ok(await noToggle(page, 'write'), label + ': no shell-owned toggle on phone');
    ok((await page.locator('.window[data-app-id="scrapbook"]').count()) === 0,
      label + ': no separate Scrapbook window before click');
    const before = await frame.evaluate(() => {
      const s = document.getElementById('scrap');
      const r = s ? s.getBoundingClientRect() : { width: 0, height: 0 };
      return { width: r.width, height: r.height };
    });
    await frame.locator('#scrapToggle').click();
    await waitForFrame(frame, () => {
      const s = document.getElementById('scrap');
      if (!s) return false;
      const r = s.getBoundingClientRect();
      const cs = getComputedStyle(s);
      return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0;
    }, null, label + ' inline aside opens');
    const after = await frame.evaluate(() => {
      const s = document.getElementById('scrap');
      const r = s.getBoundingClientRect();
      const cs = getComputedStyle(s);
      return { width: r.width, height: r.height, display: cs.display, open: s.classList.contains('open') };
    });
    ok(after.width > 0 && after.height > 0 && after.width !== before.width,
      label + ': inline #scrap opens on #scrapToggle click (before ' + JSON.stringify(before) + ', after ' + JSON.stringify(after) + ')');
    ok((await page.locator('.window[data-app-id="scrapbook"]').count()) === 0,
      label + ': no separate Scrapbook window after inline toggle');
  });
}

async function s10() {
  const label = 'S10 standalone write.html desktop';
  await scenario(label, { width: 1280, height: 720 }, {}, async (page) => {
    page.setDefaultTimeout(TIMEOUT);
    page.setDefaultNavigationTimeout(TIMEOUT);
    await page.goto(base + '/apps/write.html', { waitUntil: 'load', timeout: TIMEOUT });
    await page.waitForFunction(() => !!document.getElementById('editor'), null, { timeout: TIMEOUT, polling: 'raf' });
    const hidden = await page.evaluate(() => {
      const size = (id) => {
        const el = document.getElementById(id);
        if (!el) return { missing: true };
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return { width: r.width, height: r.height, display: cs.display, visibility: cs.visibility };
      };
      return { scrap: size('scrap'), toggle: size('scrapToggle') };
    });
    const notShown = (x) => x && (x.missing || x.display === 'none' || x.visibility === 'hidden' || (x.width === 0 && x.height === 0));
    ok(notShown(hidden.scrap), label + ': no inline Scrapbook panel on standalone desktop (got ' + JSON.stringify(hidden.scrap) + ')');
    ok(notShown(hidden.toggle), label + ': no inline Scrapbook toggle on standalone desktop (got ' + JSON.stringify(hidden.toggle) + ')');
  });
}

async function seedBeforeBoot(page, installs, store) {
  await page.addInitScript(({ installs, store }) => {
    localStorage.setItem('airis.installs.v1', JSON.stringify(installs));
    localStorage.setItem('airis.files.v1', JSON.stringify(store));
    localStorage.removeItem('airis-os.windows.v1');
    localStorage.removeItem('airis-os.scrapbook.v1');
    localStorage.removeItem('airis-os.trail.v1');
  }, { installs, store });
}

function simpleWriteRecord(source, version) {
  return {
    schema: 'airis.install/1',
    id: 'write',
    version: version,
    source: source,
    installedAt: new Date().toISOString(),
    entry: Object.assign({}, writeEntry, { version: version }),
    code: '<!DOCTYPE html><html><body><p id="old-write">old Write ' + version + '</p></body></html>'
  };
}

async function s11() {
  const label = 'S11 old imported Write Update';
  await scenario(label, { width: 1280, height: 720 }, {}, async (page) => {
    const now = Date.now();
    await seedBeforeBoot(page,
      { records: { write: simpleWriteRecord('import', '1.0.0') }, removed: [] },
      savedStore(now));
    await bootPage(page);
    const { frame } = await openApp(page, 'write');
    await waitForFrame(frame, () => !!document.getElementById('old-write'), null, label + ' old imported record runs');
    await waitForPage(page, () => {
      const w = document.querySelector('.window[data-app-id="write"]');
      const b = w && w.querySelector(':scope > .slope-head > .slope-update');
      return !!(b && b.textContent.trim() === 'Update');
    }, null, label + ' Update button shown');
    const updateInfo = await page.evaluate(() => {
      const w = document.querySelector('.window[data-app-id="write"]');
      const b = w.querySelector(':scope > .slope-head > .slope-update');
      return {
        text: b.textContent.trim(),
        title: b.getAttribute('title'),
        beforeBtns: !!(b.nextElementSibling && b.nextElementSibling.classList.contains('slope-btns'))
      };
    });
    ok(updateInfo.text === 'Update' && updateInfo.beforeBtns,
      label + ': Update button sits before .slope-btns (got ' + JSON.stringify(updateInfo) + ')');
    ok(updateInfo.title && updateInfo.title.indexOf('imported copy, version 1.0.0') !== -1 &&
      updateInfo.title.indexOf(writeEntry.version) !== -1,
      label + ': Update title names old and catalogue versions (got ' + JSON.stringify(updateInfo.title) + ')');
    await page.locator('.window[data-app-id="write"] > .slope-head > .slope-update').click();
    await waitForPage(page, (wantVersion) => {
      try {
        const records = JSON.parse(localStorage.getItem('airis.installs.v1') || '{}').records || {};
        const r = records.write;
        return !!(r && r.source === 'catalogue' && r.version === wantVersion);
      } catch (e) { return false; }
    }, writeEntry.version, label + ' record replaced by catalogue version');
    let newFrame = null;
    for (let i = 0; i < 60 && !newFrame; i++) {
      const win = page.locator('.window[data-app-id="write"]');
      if (await win.count()) {
        const handle = await win.locator('iframe').elementHandle().catch(() => null);
        const candidate = handle && await handle.contentFrame().catch(() => null);
        if (candidate) {
          const isNew = await candidate.evaluate(() =>
            !!document.getElementById('editor') && !document.getElementById('old-write')
          ).catch(() => false);
          if (isNew) newFrame = candidate;
        }
      }
      if (!newFrame) await page.waitForTimeout(100);
    }
    ok(!!newFrame, label + ': window reopens with catalogue Write code');
    if (!newFrame) return;
    await waitWriteLoaded(newFrame, '/Documents/a.wri', label + ' new Write loaded document');
    await waitToggle(page, 'write', false, label + ' new Write has shell toggle', 'a.wri');
    ok((await page.locator('.window[data-app-id="write"] > .slope-head > .slope-update').count()) === 0,
      label + ': Update button is gone after update');
    await assertHeadFits(page, 'write', label + ' updated Write head');
  });
}

async function s12() {
  const label = 'S12 per-document Scrapbook reload';
  await scenario(label, { width: 1280, height: 720 }, {}, async (page) => {
    await bootPage(page);
    await putStore(page, savedStore(Date.now()));
    let opened = await openApp(page, 'write');
    await waitWriteLoaded(opened.frame, '/Documents/a.wri', label + ' write ready');
    await waitToggle(page, 'write', false, label + ' show initially', 'a.wri');
    await clickToggle(page, 'write', label + ' show');
    await waitToggle(page, 'write', true, label + ' hide after show', 'a.wri');
    await waitDockShown(page, 'write', label + ' shown');
    assertDockGeometry(await dockState(page, 'write'), label + ' initially shown');

    await page.evaluate(() => window.airis.do('open', { id: 'calculator' }));
    await waitForPage(page, () => {
      const c = document.querySelector('.window[data-app-id="calculator"]');
      return !!(c && c.classList.contains('focused'));
    }, null, label + ' calculator focused');
    await waitDockShown(page, 'write', label + ' dock stays when another window has focus');
    await page.evaluate(() => window.airis.do('close', { id: 'calculator' }));

    await setLaunch(page, 'write', '/Documents/a.wri');
    await page.reload({ waitUntil: 'load' });
    await waitForPage(page, () => {
      const os = document.getElementById('os');
      const w = document.querySelector('.window[data-app-id="write"]');
      return !!os && !os.hidden && !!w;
    }, null, label + ' Write restored after reload');
    opened = await appFrame(page, 'write');
    await waitWriteLoaded(opened.frame, '/Documents/a.wri', label + ' write ready after reload');
    await waitToggle(page, 'write', true, label + ' reload keeps open', 'a.wri');
    await waitDockShown(page, 'write', label + ' dock open after reload');
    const prefOpen = await page.evaluate(() => {
      try { return JSON.parse(localStorage.getItem('airis-os.scrapbook.v1') || 'null'); } catch (e) { return null; }
    });
    ok(prefOpen && prefOpen.open && prefOpen.open['/Documents/a.wri'] === true,
      label + ': Show recorded per document path (got ' + JSON.stringify(prefOpen) + ')');

    await clickToggle(page, 'write', label + ' hide');
    await waitToggle(page, 'write', false, label + ' hide after hide', 'a.wri');
    await waitDockHidden(page, label + ' dock hidden');
    const prefHide = await page.evaluate(() => {
      try { return JSON.parse(localStorage.getItem('airis-os.scrapbook.v1') || 'null'); } catch (e) { return null; }
    });
    ok(prefHide && prefHide.open && prefHide.open['/Documents/a.wri'] === false,
      label + ': Hide recorded per document path (got ' + JSON.stringify(prefHide) + ')');

    await setLaunch(page, 'write', '/Documents/a.wri');
    await page.reload({ waitUntil: 'load' });
    await waitForPage(page, () => {
      const w = document.querySelector('.window[data-app-id="write"]');
      return !!w;
    }, null, label + ' Write restored after hide reload');
    opened = await appFrame(page, 'write');
    await waitWriteLoaded(opened.frame, '/Documents/a.wri', label + ' write ready after hide reload');
    await waitToggle(page, 'write', false, label + ' reload keeps hidden', 'a.wri');
    await waitDockHidden(page, label + ' dock stays hidden after reload');
  });
}

async function s13() {
  const label = 'S13 delayed catalogue update waits';
  await scenario(label, { width: 1280, height: 720 }, {}, async (page) => {
    const now = Date.now();
    let releaseWrite;
    const gate = new Promise((resolve) => { releaseWrite = resolve; });
    let noteRequest;
    const writeRequested = new Promise((resolve) => { noteRequest = resolve; });
    await page.route('**/apps/write.html', async (route) => {
      noteRequest();
      await gate;
      await route.continue().catch(() => {});
    });
    await seedBeforeBoot(page,
      { records: { write: simpleWriteRecord('catalogue', '1.0.0') }, removed: [] },
      blankStore(now));
    try {
      await page.goto(base + '/', { waitUntil: 'load', timeout: TIMEOUT });
      await writeRequested;
      await page.evaluate(() => { location.hash = '#app/write'; });
      await page.waitForTimeout(250);
      const early = await page.evaluate(() => {
        const w = document.querySelector('.window[data-app-id="write"]');
        return !!(w && w.querySelector('iframe'));
      });
      ok(!early, label + ': Write does not open with old code while update downloads');
      releaseWrite();
      await waitForPage(page, () => !!document.querySelector('.window[data-app-id="write"] iframe'), null, label + ' Write opens after update');
      const opened = await appFrame(page, 'write');
      await waitForFrame(opened.frame, () => {
        const e = document.getElementById('editor');
        const l = document.getElementById('pathLabel');
        return !!(e && l && l.textContent === 'Untitled' && !document.getElementById('old-write'));
      }, null, label + ' new catalogue Write runs');
      ok(true, label + ': opening while update was pending ran the new code');
      await waitToggle(page, 'write', false, label + ' new Write has shell toggle', 'this new document');
      const rec = await page.evaluate(() => {
        try { return JSON.parse(localStorage.getItem('airis.installs.v1') || '{}').records.write || null; } catch (e) { return null; }
      });
      ok(!!rec && rec.source === 'catalogue' && rec.version === writeEntry.version,
        label + ': catalogue record updated before opening (got ' + JSON.stringify(rec && { source: rec.source, version: rec.version }) + ')');
    } finally {
      releaseWrite();
    }
  });
}

async function s14() {
  for (const viewport of [{ width: 1440, height: 900 }, { width: 1280, height: 800 }]) {
    const label = `S14 ${viewport.width}x${viewport.height} split stays and dock never hides when another app opens`;
    await scenario(label, viewport, {}, async (page) => {
      await bootPage(page);
      await putStore(page, savedStore(Date.now()));
      const opened = await openApp(page, 'write');
      await waitWriteLoaded(opened.frame, '/Documents/a.wri', label + ' write ready');
      await waitToggle(page, 'write', false, label + ' show', 'a.wri');
      await clickToggle(page, 'write', label + ' show click');
      await waitToggle(page, 'write', true, label + ' hide', 'a.wri');
      await waitDockShown(page, 'write', label + ' dock');
      const scrap = await scrapFrame(page);
      await settle(page, '.window[data-app-id="write"], .window[data-app-id="scrapbook"]');
      // Ask for the split workspace from the docked Scrapbook frame.
      await scrap.evaluate(() => {
        window.parent.postMessage({ airis: 1, id: 'check-split', op: 'window.workspace', args: { open: true } }, '*');
      });
      await waitForPage(page, () => {
        const d = document.querySelector('.window[data-app-id="scrapbook"]');
        return !!d && d.getBoundingClientRect().width > 450;
      }, null, label + ' split workspace');
      await settle(page, '.window[data-app-id="write"], .window[data-app-id="scrapbook"]');
      await page.evaluate(() => {
        const d = document.querySelector('.window[data-app-id="scrapbook"]');
        window.__dockBad = [];
        const check = () => {
          if (!d || !d.isConnected) return;
          if (d.classList.contains('dock-hidden')) window.__dockBad.push('dock-hidden');
          if (d.classList.contains('dock-tucked')) window.__dockBad.push('dock-tucked');
          if (d.style.visibility === 'hidden' || getComputedStyle(d).visibility === 'hidden') window.__dockBad.push('visibility-hidden');
        };
        new MutationObserver(check).observe(d, { attributes: true, attributeFilter: ['class', 'style'] });
        check();
      });
      await openApp(page, 'calculator');
      await waitForPage(page, () => {
        const c = document.querySelector('.window[data-app-id="calculator"]');
        return !!(c && c.classList.contains('focused'));
      }, null, label + ' calculator focused');
      await waitDockShown(page, 'write', label + ' dock still shown with calculator focused');
      await settle(page, '.window[data-app-id="write"], .window[data-app-id="scrapbook"], .window[data-app-id="calculator"]');
      const state = await page.evaluate(() => {
        const d = document.querySelector('.window[data-app-id="scrapbook"]');
        const h = document.querySelector('.window[data-app-id="write"]');
        const c = document.querySelector('.window[data-app-id="calculator"]');
        const z = (el) => parseFloat(getComputedStyle(el).zIndex) || 0;
        const r = d.getBoundingClientRect();
        return {
          bad: window.__dockBad || [],
          dockHost: d.getAttribute('data-dock-host'),
          dockVisible: getComputedStyle(d).visibility !== 'hidden' && r.width > 0,
          dockWidth: r.width,
          hostZ: z(h), calcZ: z(c)
        };
      });
      ok(state.bad.length === 0, label + ': dock never got dock-hidden/dock-tucked/visibility hidden (' + JSON.stringify(state.bad) + ')');
      ok(state.dockHost === 'write' && state.dockVisible, label + ': dock stayed on Write and visible');
      ok(state.dockWidth > 450, label + ': split workspace stayed open (width ' + state.dockWidth + ')');
      ok(state.calcZ > state.hostZ, label + ': newly opened app is above the split host (' + state.calcZ + ' > ' + state.hostZ + ')');
      await page.evaluate(() => window.airis.do('focus', { id: 'write' }));
      await settle(page, '.window[data-app-id="write"], .window[data-app-id="scrapbook"], .window[data-app-id="calculator"]');
      const state2 = await page.evaluate(() => {
        const h = document.querySelector('.window[data-app-id="write"]');
        const c = document.querySelector('.window[data-app-id="calculator"]');
        const z = (el) => parseFloat(getComputedStyle(el).zIndex) || 0;
        return { hostZ: z(h), calcZ: z(c), bad: window.__dockBad || [] };
      });
      ok(state2.bad.length === 0, label + ': dock never hid during the focus change (' + JSON.stringify(state2.bad) + ')');
      ok(state2.hostZ > state2.calcZ, label + ': focusing the split host raises it above the other app (' + state2.hostZ + ' > ' + state2.calcZ + ')');
    });
  }
}

let browser;
try {
  browser = await playwright.default.chromium.launch();
  const tasks = [];
  for (const viewport of [
    { width: 1024, height: 768 },
    { width: 1280, height: 720 },
    { width: 1440, height: 900 },
    { width: 1920, height: 1080 }
  ]) {
    for (const kind of ['saved', 'blank']) tasks.push(() => s1(viewport, kind));
  }
  tasks.push(s2, s3, s4, s5, s6, s7, s8, s9, s10, s11, s12, s13, s14);
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= tasks.length) return;
      await tasks[i]();
    }
  }
  await Promise.all(Array.from({ length: Math.min(6, tasks.length) }, () => worker()));
} catch (error) {
  ok(false, 'browser check error: ' + (error && error.stack || error));
} finally {
  if (browser) {
    try { await browser.close(); } catch (error) { ok(false, 'browser close error: ' + error); }
  }
}
console.log(`${passes} passed, ${fails} failed`);
if (fails) process.exitCode = 1;
