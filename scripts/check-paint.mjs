#!/usr/bin/env node
// Rendered check: the phone focus-slope plane (flat canvas + status strip, corner row, rocker,
// Program Manager launcher, app windows) and the desktop/touch-landscape canvas.
import path from 'node:path';
import { pathToFileURL } from 'node:url';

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

// Desktop is the pet focus slope: no wallpaper, no taskbar, no icon tiles. The top strip
// (#status-tint) paints the same flat --bg-canvas as the page, and the slope ground is drawn.
async function desktopTop(page, label) {
  const r = await page.evaluate(() => {
    const tint = getComputedStyle(document.getElementById('status-tint'));
    const vis = (el) => !!el && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0;
    return { html: getComputedStyle(document.documentElement).backgroundColor, htmlImage: getComputedStyle(document.documentElement).backgroundImage,
      tint: tint.backgroundColor, tintImage: tint.backgroundImage, taskbar: !!document.getElementById('taskbar'),
      tiles: [...document.querySelectorAll('.tile')].filter(vis).length, ground: vis(document.querySelector('.slope-ground')),
      programs: vis(document.querySelector('[data-slope-id="programs"]')) };
  });
  ok(r.htmlImage === 'none' && r.tintImage === 'none' && r.tint === r.html, `${label}: top strip and page are the same flat canvas: ${JSON.stringify(r)}`);
  ok(!r.taskbar && r.tiles === 0, `${label}: no taskbar and no icon tiles`);
  ok(r.ground && r.programs, `${label}: slope ground and Program Manager are drawn`);
}

// Touch landscape on a notched phone: #stage is full-bleed left/right/bottom below the top
// dead-zone floor, the window layer keeps out of the notch and home
// indicator, and the ground covers the whole stage with a viewBox widened by the window
// layer's insets so its grid path runs to the screen edges.
async function landscapeEdges(page, label, ins) {
  const r = await page.evaluate(() => {
    const box = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { top: b.top, left: b.left, right: b.right, bottom: b.bottom, width: b.width, height: b.height }; };
    const pm = document.querySelector('[data-slope-id="programs"]');
    const g = document.querySelector('.slope-ground');
    const path = g ? g.querySelector('path') : null;
    const vb = g ? g.viewBox.baseVal : null;
    const bb = path ? path.getBBox() : null;
    return { w: innerWidth, h: innerHeight, stage: box(document.getElementById('stage')), wins: box(document.getElementById('windows')),
      ground: box(g), viewBox: vb ? { x: vb.x, y: vb.y, width: vb.width, height: vb.height } : null,
      bbox: bb ? { x: bb.x, y: bb.y, width: bb.width, height: bb.height } : null,
      programs: box(pm), orb: box(document.getElementById('presence-orb')) };
  });
  const near = (a, b) => a != null && Math.abs(a - b) < 0.5;
  ok(r.stage && near(r.stage.left, 0) && near(r.stage.right, r.w) && near(r.stage.bottom, r.h), `${label}: #stage is full-bleed left, right and bottom: ${JSON.stringify(r.stage)}`);
  ok(r.stage && r.stage.top >= Math.max(20, ins.top) - 0.5, `${label}: #stage keeps the top dead-zone floor (${r.stage?.top})`);
  ok(r.orb && r.orb.width >= 44 && r.orb.height >= 44 && r.orb.bottom <= r.h - ins.bottom + 0.5 && r.orb.right <= r.w - ins.right + 0.5, `${label}: orb is visible inside the safe area above the bottom inset: ${JSON.stringify(r.orb)}`);
  ok(r.wins && near(r.wins.left, ins.left) && near(r.wins.right, r.w - ins.right) && near(r.wins.bottom, r.h - ins.bottom), `${label}: window layer keeps out of the notch and home indicator: ${JSON.stringify(r.wins)}`);
  ok(r.ground && near(r.ground.left, 0) && near(r.ground.right, r.w) && near(r.ground.bottom, r.h), `${label}: ground box is full-bleed like #stage: ${JSON.stringify(r.ground)}`);
  ok(r.ground && r.wins && r.stage && r.viewBox && near(r.viewBox.x, -r.wins.left) && near(r.viewBox.width, r.stage.right - r.stage.left), `${label}: ground viewBox x is -(window layer left) and width is stage width: ${JSON.stringify(r.viewBox)}`);
  ok(r.bbox && r.wins && r.bbox.x <= -ins.left + 12 && r.bbox.x + r.bbox.width >= r.wins.width + ins.right - 12 && r.bbox.y + r.bbox.height >= r.wins.height + ins.bottom - 0.5, `${label}: grid path reaches the screen edges: ${JSON.stringify(r.bbox)}`);
  ok(r.programs && r.wins && r.programs.left >= r.wins.left - 0.5 && r.programs.right <= r.wins.right + 0.5 && r.programs.bottom <= r.wins.bottom + 0.5, `${label}: Program Manager inside the safe window layer: ${JSON.stringify(r.programs)}`);
}

async function phonePlane(page, label, inset) {
  const flat = await page.evaluate(() => {
    const tint = getComputedStyle(document.getElementById('status-tint'));
    const html = getComputedStyle(document.documentElement);
    const glassTop = [];
    for (const el of document.querySelectorAll('*')) {
      const c = getComputedStyle(el);
      const backdrop = [c.backdropFilter, c.webkitBackdropFilter, c.getPropertyValue('-webkit-backdrop-filter')].find((v) => v && v !== 'none');
      if (!backdrop) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < 6 && r.right > 0 && r.left < innerWidth) glassTop.push({ el: el.tagName + '#' + el.id, rect: [r.top, r.bottom, r.left, r.right], backdrop });
    }
    return {
      html: html.backgroundColor, htmlImage: html.backgroundImage,
      tint: tint.backgroundColor, tintImage: tint.backgroundImage,
      glassTop,
      chrome: document.querySelectorAll('#statusbar, #icon-grid, #dock, .tile').length,
    };
  });
  ok(flat.htmlImage === 'none' && flat.tintImage === 'none' && flat.tint === flat.html, `${label}: top strip and page are the same flat canvas: ${JSON.stringify(flat)}`);
  ok(!flat.glassTop.length, `${label}: no backdrop-filter intersects the top 6px band: ${JSON.stringify(flat.glassTop)}`);
  ok(flat.chrome === 0, `${label}: no #statusbar, #icon-grid, #dock or .tile in the DOM (${flat.chrome})`);

  const layout = await page.evaluate(() => {
    const vis = (el) => !!el && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden' && el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().height > 0;
    const rect = (el) => { const r = el.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }; };
    const rocker = document.getElementById('rocker');
    const stage = document.getElementById('stage');
    const orb = document.getElementById('presence-orb');
    const ground = document.querySelector('.slope-ground');
    const pm = document.querySelector('[data-slope-id="programs"]');
    const whisperTop = parseFloat(getComputedStyle(document.getElementById('whisper')).top);
    return {
      innerWidth, innerHeight,
      whisperTop,
      touchLandscape: matchMedia('(orientation: landscape) and (hover: none) and (pointer: coarse)').matches,
      rockerDisplay: rocker ? getComputedStyle(rocker).display : null,
      rocker: rocker ? rect(rocker) : null,
      stage: stage ? rect(stage) : null,
      orbVisible: vis(orb),
      orb: orb ? rect(orb) : null,
      groundVisible: vis(ground),
      ground: ground ? rect(ground) : null,
      pmVisible: vis(pm),
      pmSlope: pm ? pm.getAttribute('data-slope') : null,
      pm: pm ? rect(pm) : null,
    };
  });
  ok(layout.rockerDisplay === 'flex' && layout.rocker, `${label}: #rocker is displayed: ${layout.rockerDisplay}`);
  if (layout.rocker) {
    ok(Math.abs(layout.rocker.bottom - layout.innerHeight) <= 0.5, `${label}: #rocker sits at the bottom edge (${layout.rocker.bottom} vs ${layout.innerHeight})`);
    ok(layout.rocker.height >= 56, `${label}: #rocker height >= 56 (${layout.rocker.height})`);
  }
  ok(layout.stage && layout.rocker && layout.stage.bottom <= layout.rocker.top + 0.5, `${label}: #stage ends above the rocker (${layout.stage?.bottom} <= ${layout.rocker?.top})`);
  ok(layout.orbVisible && layout.orb, `${label}: #presence-orb is visible`);
  ok(layout.orb && layout.orb.bottom <= layout.rocker.top + 0.5, `${label}: #presence-orb sits above the rocker, clear of the bottom inset (${layout.orb?.bottom} <= ${layout.rocker?.top})`);
  ok(layout.orb && layout.orb.width >= 44 && layout.orb.height >= 44, `${label}: #presence-orb hit target is >= 44px (${layout.orb?.width}x${layout.orb?.height})`);
  ok(layout.orb && layout.orb.left >= 0 && layout.orb.right <= layout.innerWidth + 0.5, `${label}: #presence-orb stays inside the screen (${layout.orb?.left}..${layout.orb?.right})`);
  const topInset = layout.touchLandscape ? Math.max(20, inset) : inset;
  const stageFloor = topInset;
  ok(layout.stage && Math.abs(layout.stage.top - stageFloor) <= 0.5, `${label}: #stage starts at the top safe area with no top band (${layout.stage?.top} vs ${stageFloor})`);
  ok(layout.whisperTop >= topInset, `${label}: #whisper sits below the top safe area (${layout.whisperTop} >= ${topInset})`);
  ok(layout.groundVisible && layout.ground.width > layout.innerWidth, `${label}: slope ground is wider than the screen (${layout.ground?.width} > ${layout.innerWidth})`);
  ok(layout.pmVisible && layout.pmSlope === 'flat' && layout.pm.left >= 0 && layout.pm.right <= layout.innerWidth, `${label}: Program Manager is visible on the flat inside the screen: ${JSON.stringify({ slope: layout.pmSlope, ...layout.pm })}`);

  const centrePan = await page.evaluate(() => document.getElementById('stage').getAttribute('data-pan'));
  const pmLeftBefore = await page.evaluate(() => document.querySelector('[data-slope-id="programs"]').getBoundingClientRect().left);
  await page.locator('.rk-end[data-side="L"]').click();
  await page.waitForTimeout(300);
  const afterTap = await page.evaluate(() => ({
    pan: document.getElementById('stage').getAttribute('data-pan'),
    pmLeft: document.querySelector('[data-slope-id="programs"]').getBoundingClientRect().left,
  }));
  ok(afterTap.pan === '0', `${label}: tapping the left rocker end pans to 0 (got ${afterTap.pan})`);
  const moved = afterTap.pmLeft - pmLeftBefore;
  ok(Math.abs(moved - Number(centrePan)) <= 2, `${label}: the plane moved with the rocker: Program Manager left moved ${moved}px, want about ${centrePan}px`);
  const hold = await page.evaluate(() => window.AirisSlope.SNAP_HOLD_MS);
  await page.waitForTimeout(hold + 800);
  const settledPan = await page.evaluate(() => document.getElementById('stage').getAttribute('data-pan'));
  ok(settledPan === centrePan, `${label}: the rocker snaps back to the centre pan (${settledPan} vs ${centrePan})`);

  await page.locator('[data-slope-id="programs"] .program[data-program]').first().click({ force: true });
  await page.waitForTimeout(900);
  const app = await page.evaluate(() => {
    const win = document.querySelector('.window[data-app-id]');
    const pm = document.querySelector('[data-slope-id="programs"]');
    const stage = document.getElementById('stage');
    const rocker = document.getElementById('rocker');
    if (!win) return { exists: false, pmSlope: pm?.getAttribute('data-slope') };
    const head = win.querySelector('.slope-head');
    const title = win.querySelector('.w-title');
    const wr = win.getBoundingClientRect();
    const hr = head ? head.getBoundingClientRect() : null;
    const sr = stage ? stage.getBoundingClientRect() : null;
    const rr = rocker ? rocker.getBoundingClientRect() : null;
    return {
      exists: true,
      slope: win.getAttribute('data-slope'),
      headVisible: !!head && getComputedStyle(head).display !== 'none' && getComputedStyle(head).visibility !== 'hidden' && hr.width > 0 && hr.height > 0,
      headTop: hr?.top, winTop: wr.top, winBottom: wr.bottom,
      titleDisplay: title ? getComputedStyle(title).display : null,
      pmSlope: pm?.getAttribute('data-slope'),
      stageTop: sr?.top, rockerTop: rr?.top,
    };
  });
  ok(app.exists, `${label}: clicking a Program Manager icon opens a .window[data-app-id]`);
  if (app.exists) {
    ok(app.slope === 'flat', `${label}: the opened window is on the flat (${app.slope})`);
    ok(app.headVisible && Math.abs(app.headTop - app.winTop) <= 2, `${label}: the window has a visible .slope-head at its top (${app.headTop} vs ${app.winTop})`);
    ok(app.titleDisplay === 'none', `${label}: the window .w-title is display:none (${app.titleDisplay})`);
    ok(app.pmSlope !== 'flat', `${label}: Program Manager is no longer on the flat (${app.pmSlope})`);
    ok(app.winTop >= app.stageTop - 0.5 && app.winBottom <= app.rockerTop + 0.5, `${label}: the window sits between the stage top and the rocker (${app.winTop}..${app.winBottom} in ${app.stageTop}..${app.rockerTop})`);
  }
}

let browser;
try {
  browser = await playwright.default.chromium.launch();
  async function scenario(theme, inset, options, run) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, ...options });
    try {
      await context.addInitScript((value) => localStorage.setItem('airis-os.theme', value), theme);
      const page = await context.newPage(), cdp = await context.newCDPSession(page);
      await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets: typeof inset === 'object' ? inset : { top: inset } });
      await page.goto(base + '/', { waitUntil: 'load' });
      await page.waitForTimeout(1200);
      await run(page, cdp);
    } finally { await context.close(); }
  }
  for (const theme of ['dark', 'light']) {
    for (const inset of [0, 47, 59]) await scenario(theme, inset, { reducedMotion: 'reduce' }, async (page) => {
      await phonePlane(page, `${theme} plane @${inset}`, inset);
    });
  }
  await scenario('dark', 0, { viewport: { width: 1280, height: 800 } }, (page) => desktopTop(page, 'desktop'));
  await scenario('dark', 0, { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true }, (page) => desktopTop(page, 'landscape touch'));
  for (const theme of ['dark', 'light']) {
    const notch = { top: 0, left: 59, right: 59, bottom: 21 };
    await scenario(theme, notch, { viewport: { width: 852, height: 393 }, hasTouch: true, isMobile: true }, (page) => landscapeEdges(page, `${theme} landscape touch edges`, notch));
  }
  await scenario('dark', 0, { viewport: { width: 700, height: 390 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' }, async (page) => {
    await phonePlane(page, 'phone landscape plane', 0);
  });
} catch (error) {
  ok(false, 'browser check error: ' + (error.stack || error));
} finally {
  if (browser) {
    try { await browser.close(); } catch (error) { ok(false, 'browser close error: ' + error); }
  }
}
console.log(`${fails ? 'FAILED' : 'OK'}: ${passes} passed, ${fails} failed`);
if (fails) process.exitCode = 1;
