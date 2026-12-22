#!/usr/bin/env node
// Rendered check: drag into and out of the Scrapbook workflow across Write,
// Notepad and File Manager, plus the docked Scrapbook features (Hotels smart
// folders, map artifact, sheet preview) and window states.
//
//   PLAYWRIGHT_CORE=/path/to/playwright-core node scripts/check-scrapbook.mjs \
//     http://localhost:8788 [screenshot-dir]
//
// Optional env:
//   CHROME=/path/to/chrome   run stock Chrome instead of bundled Chromium
//   AI=1                     also run the AI grouping/Ask scenario
import fs from 'node:fs';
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
const base = (process.argv[2] || 'http://localhost:8788').replace(/\/$/, '');
const shotDir = process.argv[3] ? path.resolve(process.argv[3]) : null;
if (shotDir) fs.mkdirSync(shotDir, { recursive: true });

const TIMEOUT = 12000;
const SCENARIO_TIMEOUT = 85000;
const now = Date.now();

const DOC = '<h1>London trip</h1><h2>Hotels</h2>' +
  '<p>Hotel Alpha is at 12 Strand Street, 51.5101, -0.1197 near the river.</p>' +
  '<p>Hotel Beta: 4 Park Lane, 51.5055, -0.1520 by the park.</p>' +
  '<p>The museum opens at ten every morning.</p>';
const sheet = JSON.stringify({
  v: 1, cols: 4, rows: 8, widths: {},
  cells: { A1: { v: 'Rooms' }, A2: { v: '2' }, A3: { v: '3' }, A4: { v: '=A2+A3' } }
});
const fileRecord = (p, type, content, extra = {}) => ({
  path: p, name: p.split('/').pop(), type, size: content.length,
  created: now, modified: now, content, ...extra
});
const makeStore = (scrapbook = [], app = 'write', launchPath = '/Documents/a.wri') => ({
  rev: 1, seeded: true,
  folders: { '/Documents': { path: '/Documents', name: 'Documents', created: now, modified: now } },
  files: Object.fromEntries([
    fileRecord('/Documents/a.wri', 'write', DOC, { scrapbook, smartFolders: [] }),
    fileRecord('/Documents/costs.sheet', 'sheet', sheet),
    fileRecord('/Documents/n.txt', 'text', 'First line\nThe ferry leaves at noon from pier 4.\nLast line', { scrapbook: [], smartFolders: [] })
  ].map((f) => [f.path, f])),
  launch: launchPath ? { app, path: launchPath, at: now } : null
});
const hotels = [
  'Hotel Alpha, 12 Strand Street, 51.5101, -0.1197',
  'Hotel Beta: 4 Park Lane, 51.5055, -0.1520',
  'Hotel Gamma — 9 Baker Street, 51.5205, -0.1569',
  'Hotel Delta'
].map((t, i) => ({ id: 'h' + i, kind: 'text', label: t.slice(0, 20), text: t, added: now + i, folder: 'Hotels' }));
const XLSX_B64 = 'UEsDBBQAAAAIAJshll0HMLe4CAEAALwCAAATAAAAW0NvbnRlbnRfVHlwZXNdLnhtbLWSPU8DMQyG9/6KKGt1SdsBIdRrBz5GYCg/IOR8vaiJHcXucf33qFdgQAWBBJMHv36fZ/ByPaSoeigcCGs9NzOtAD01Abe1ftrcVZdasThsXCSEWh+A9Xo1WW4OGVgNKSLXuhPJV9ay7yA5NpQBhxRbKskJGypbm53fuS3YxWx2YT2hAEolxw69mixvoHX7KOp2EMCTSYHIWl2fkkdYrV3OMXgngdD22HzCVG8IUyCOGe5C5umQorbnEcfV14T3w4ceSgkNqEdX5N4lqLUdon2hsnsm2pnvW854UtsGDw35fQIUw7mAa7gDkBTNOE1yAac/EBjTbMcx/2OTj/7fiiz+XcSOz7d6BVBLAwQUAAAACACbIZZdfm/AhbQAAAAqAQAACwAAAF9yZWxzLy5yZWxzjc+xbsIwEMbxnaewbicODKiq4rAgJFYUHsA4l8SKfWf5TGvevmuLGLp/+n36d8cag/rCLJ7JwK5pQSE5Hj3NBm7DefsBSoql0QYmNPBEgWO/6a4YbPFMsvgkqsZAYmApJX1qLW7BaKXhhFRjmDhHW6ThPOtk3Wpn1Pu2Pej824AXVF1GA/ky7kANz4T/wXmavMMTu0dEKm8+XhagBptnLAZq0N+c1zvz2tQYQPebTv9J7H8AUEsDBBQAAAAIAJshll1+cg2EzgAAAEoBAAAPAAAAeGwvd29ya2Jvb2sueG1sjZDBasMwEETv+Qqx91i2D6UYy4EQArn0lH6Aaq1tEWnXaJXE/fvSmEB662lgeLyBaXdLDOqGSTyTgaooQSH17DyNBj7Px+07KMmWnA1MaOAbBXbdpr1zunwxX9QSA4mBKee50Vr6CaOVgmekJYaBU7RZCk6jljmhdTIh5hh0XZZvOlpPsBqa9B8HD4Pv8cD9NSLlVZIw2OyZZPKzQLdpHxPSranIRjSwv7oRM6hHd3IGKlCp8c5AOrkK9F/6gzPKC1y/wPUvrJ8b+vlD9wNQSwMEFAAAAAgAmyGWXWZS8IfBAAAAuQEAABoAAAB4bC9fcmVscy93b3JrYm9vay54bWwucmVsc72QwWrDMBBE7/0Ksfd6bR9CKVFyCYVcg/sBQl7bItKu0KqN8/eBHkJbWuipp4E5vHnMdr+maN6paBC20DUtGGIvY+DZwuvw8vgERqvj0UVhsnAlhf3uYXui6GoQ1iVkNWuKrBaWWvMzovqFktNGMvGa4iQluaqNlBmz82c3E/Ztu8HymQHfoOY4WijHsQMzXDP9BS7TFDwdxL8l4vrDBl6knHUhqmAGV2aqFu6V4kd0zZoi4C82/T/b9Hcb/PL47gZQSwMEFAAAAAgAmyGWXU4uOe3yAAAA3AEAABgAAAB4bC93b3Jrc2hlZXRzL3NoZWV0MS54bWx1kUFqwzAQRfc5hZlloR7bIaUUSaFpKXTbpgcQthyLSBojDbZ7++JQHEqd3Wj4/z0Yif3kXTaYmCwFCWVeQGZCTY0NJwlfx7f7R8gS69BoR8FI+DYJ9mojRorn1BnD2eRdSBI65v4JMdWd8Trl1JsweddS9JpTTvGEqY9GN5eSd1gVxQN6bQMocdm9atZqIyKNWZRQghL1PDyXkLEEG5wN5pMjKGGTEqze2XiBrATOb6x/84db+RdK/DePkcarsVqM1Q3CB5FPa8q5OqhqVwgc1tDbBb29gT4Sa7eGnqutOlR3lcB2tuyKfxa83k/g8jHqB1BLAwQUAAAACACbIZZdPI4iTLIAAADqAAAAGAAAAHhsL3dvcmtzaGVldHMvc2hlZXQyLnhtbE2OwUrFMBBF935FmL2d1oWITOYhiFsX6geEdnwNJpOSGWz9e3lvIe4OB87l0umoJXxLt9w0wjSMEETntmQ9R/h4f7l9gGCedEmlqUT4EYMT39De+petIh6OWtQirO7bI6LNq9RkQ9tEj1o+W6/JbWj9jLZ1Scs1qgXvxvEea8oKTFf3nDwx9baHHmECpvkCTxMEj5C1ZJU378CUjcn51VfphM6EF4EzE/a2M+G/Nfy7yb9QSwECFAMUAAAACACbIZZdBzC3uAgBAAC8AgAAEwAAAAAAAAAAAAAAgAEAAAAAW0NvbnRlbnRfVHlwZXNdLnhtbFBLAQIUAxQAAAAIAJshll1+b8CFtAAAACoBAAALAAAAAAAAAAAAAACAATkBAABfcmVscy8ucmVsc1BLAQIUAxQAAAAIAJshll1+cg2EzgAAAEoBAAAPAAAAAAAAAAAAAACAARYCAAB4bC93b3JrYm9vay54bWxQSwECFAMUAAAACACbIZZdZlLwh8EAAAC5AQAAGgAAAAAAAAAAAAAAgAERAwAAeGwvX3JlbHMvd29ya2Jvb2sueG1sLnJlbHNQSwECFAMUAAAACACbIZZdTi457fIAAADcAQAAGAAAAAAAAAAAAAAAgAEKBAAAeGwvd29ya3NoZWV0cy9zaGVldDEueG1sUEsBAhQDFAAAAAgAmyGWXTyOIkyyAAAA6gAAABgAAAAAAAAAAAAAAIABMgUAAHhsL3dvcmtzaGVldHMvc2hlZXQyLnhtbFBLBQYAAAAABgAGAIsBAAAaBgAAAAA=';
const TINY_TILE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

async function frame(page, id) {
  const handle = await page.waitForSelector(`.window[data-app-id="${id}"] iframe`, { state: 'attached', timeout: TIMEOUT });
  for (let i = 0; i < 60; i++) {
    const content = await handle.contentFrame();
    if (content && await content.evaluate(() =>
      document.body && document.body.children.length > 1 && document.readyState === 'complete').catch(() => 0)) {
      return content;
    }
    await page.waitForTimeout(100);
  }
  throw new Error('frame ' + id);
}

const storeState = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('airis.files.v1')));

const box = (page, id) => page.evaluate((appId) => {
  const el = document.querySelector(`.window[data-app-id="${appId}"]`);
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom,
    z: +cs.zIndex, tl: cs.borderTopLeftRadius, bl: cs.borderBottomLeftRadius,
    tr: cs.borderTopRightRadius, vis: cs.visibility,
    tucked: el.classList.contains('dock-tucked') || el.classList.contains('dock-hidden')
  };
}, id);

async function poll(fn, ms = 6000) {
  const started = Date.now();
  let value;
  while (Date.now() - started < ms) {
    try {
      value = await fn();
      if (value) return value;
    } catch (e) {
      value = null;
    }
    await new Promise((resolve) => setTimeout(resolve, 120));
  }
  return value;
}

const toggle = (page, id) => page.locator(`.window[data-app-id="${id}"] > .slope-head [data-act="scrapbook"]`);

async function settledBoxes(page, host, hold = 250, max = 5000) {
  const started = Date.now();
  let lastKey = null;
  let unchangedSince = 0;
  let latest = { h: null, d: null };
  while (Date.now() - started < max) {
    const [h, d] = await Promise.all([box(page, host), box(page, 'scrapbook')]);
    latest = { h, d };
    const key = JSON.stringify([h, d]);
    const at = Date.now();
    if (key === lastKey) {
      if (at - unchangedSince >= hold) break;
    } else {
      lastKey = key;
      unchangedSince = at;
    }
    await page.waitForTimeout(50);
  }
  return latest;
}

async function shot(page, name) {
  if (!shotDir) return;
  await page.screenshot({ path: path.join(shotDir, name + '.png') });
}

async function assertDockGeometry(page, host, ok, label) {
  const { h, d } = await settledBoxes(page, host);
  ok(d && !d.tucked && d.vis === 'visible', label + ' dock visible');
  if (!d) return;
  ok(d.x < h.x && d.r > h.x && d.r < h.x + 30,
    label + ` dock tucked under left edge (${Math.round(d.x)}..${Math.round(d.r)} host ${Math.round(h.x)})`);
  ok(d.h < h.h && d.y > h.y && d.b < h.b,
    label + ` shorter, offset down (${Math.round(d.y - h.y)}px down, ${Math.round(h.h - d.h)}px shorter)`);
  ok(d.z < h.z, label + ' z below host');
  ok(parseFloat(d.tl) > 0 && parseFloat(d.bl) > 0 && parseFloat(d.tr) === 0,
    label + ` rounded left only ${d.tl} ${d.bl} ${d.tr}`);
}

async function noInline(page, id) {
  const content = await frame(page, id);
  return content.evaluate(() => ['#scrap', '#scrapToggle'].every((selector) => {
    const el = document.querySelector(selector);
    return !el || el.getBoundingClientRect().width === 0;
  }));
}

async function writeScenario({ open, ok }) {
  const page = await open({ 'airis.files.v1': makeStore() }, { hash: '#app/write' });
  const write = await frame(page, 'write');
  ok(await poll(() => toggle(page, 'write').isVisible()), '(a) toggle visible');
  ok(/Show\s*Scrapbook/.test(await toggle(page, 'write').textContent()), '(a) label Show Scrapbook');
  ok(await noInline(page, 'write'), '(c) no inline before');
  await toggle(page, 'write').click();
  await assertDockGeometry(page, 'write', ok, '(b)');
  ok(/Hide/.test(await toggle(page, 'write').textContent()), '(a) Hide label');
  ok(await noInline(page, 'write'), '(c) no inline after');
  const scrap = await frame(page, 'scrapbook');
  const head = await page.evaluate(() => {
    const h = document.querySelector('.window[data-app-id=scrapbook] > .slope-head');
    const el = [...h.querySelectorAll('*')].find((x) =>
      x.children.length === 0 && /scrapbook/i.test(x.textContent) && x.getBoundingClientRect().width > 0);
    return el && (getComputedStyle(el).textTransform === 'uppercase' ? el.textContent.toUpperCase() : el.textContent);
  });
  ok(/SCRAPBOOK/.test(head || ''), '(d) SCRAPBOOK label ' + head);
  ok(await scrap.locator('#historyBtn').isVisible(), '(d) History toggle');
  ok(/a\.wri/.test(await scrap.locator('#docRoot').textContent()), '(d) filename root');
  ok(await scrap.locator('#docRoot').getAttribute('aria-current'), '(d) active doc marked');

  // select + drag
  const selectText = async (text) => write.evaluate((t) => {
    const editor = document.querySelector('#editor');
    const walker = document.createTreeWalker(editor, 4);
    let node;
    while ((node = walker.nextNode())) {
      const i = node.data.indexOf(t);
      if (i >= 0) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + t.length);
        const sel = getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        node.parentElement.scrollIntoView({ block: 'center' });
        const b = range.getBoundingClientRect();
        return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
      }
    }
  }, text);
  const q = await selectText('Hotel Beta: 4 Park Lane');
  let fb = await (await page.$('.window[data-app-id=write] iframe')).boundingBox();
  let sb = await (await page.$('.window[data-app-id=scrapbook] iframe')).boundingBox();
  await page.mouse.move(fb.x + q.x, fb.y + q.y);
  await page.mouse.down();
  await page.mouse.move(fb.x + q.x - 20, fb.y + q.y + 5, { steps: 3 });
  await page.mouse.move(sb.x + 120, sb.y + sb.height * 0.6, { steps: 4 });
  await page.mouse.up();
  let clips = await poll(async () => {
    const x = (await storeState(page)).files['/Documents/a.wri'].scrapbook;
    return x.length && x;
  });
  ok(clips && /Hotel Beta/.test(clips[0].text), '(e) real mouse drag from document adds item');
  ok(clips && clips[0].origin && clips[0].origin.type === 'document' && clips[0].origin.quote,
    '(e) origin stored ' + JSON.stringify(clips && clips[0].origin || 0).slice(0, 160));
  ok(/Hotel Beta/.test(await scrap.locator('#scrapList').textContent()), '(e) listed');
  await selectText('The museum opens at ten');
  await page.waitForTimeout(400);
  await scrap.locator('#scrapClipSel').click();
  clips = await poll(async () => {
    const x = (await storeState(page)).files['/Documents/a.wri'].scrapbook;
    return x.length > 1 && x;
  });
  ok(clips && /museum/.test(clips[1].text) && clips[1].origin?.type === 'document',
    '(e) Clip selection adds with origin');
  await scrap.locator('#historyBtn').click();
  const highlights = await poll(() => write.evaluate(() =>
    window.CSS && CSS.highlights && [...CSS.highlights.values()].flatMap((h) => [...h].map((r) => r.toString())).filter(Boolean)
  ).then((x) => x && x.length >= 2 && x));
  ok(highlights && highlights.some((x) => /Hotel Beta/.test(x)) && highlights.some((x) => /museum/.test(x)),
    '(g) passages highlighted: ' + JSON.stringify(highlights));
  ok(/a\.wri/.test(await scrap.locator('#scrapList').textContent()), '(g) origin text in rows');
  await shot(page, 'g-history');
  await scrap.locator('#historyBtn').click();
  ok(await poll(() => write.evaluate(() => ![...CSS.highlights.values()].some((h) => h.size)).then((x) => x)),
    '(g) highlight cleared');

  // editor pane: clicking an item opens item view (drawer at left, editor over the document body)
  const beforeOpen = await box(page, 'write');
  await scrap.locator('#scrapList').getByText('museum', { exact: false }).first().click();
  await page.waitForTimeout(700);
  ok(await scrap.locator('#pane').isVisible(), '(h) editor pane open');
  ok(await scrap.evaluate(() => document.documentElement.classList.contains('item')), '(h) opens in item view');
  ok((await scrap.locator('#paneSplit').getAttribute('aria-pressed')) === 'false', '(h) split toggle off in item view');
  const itemView = await scrap.evaluate(() => {
    const a = document.querySelector('#listCol').getBoundingClientRect();
    const b = document.querySelector('#pane').getBoundingClientRect();
    return { list: [a.x, a.right], pane: [b.x, b.right], w: document.documentElement.classList.contains('item') };
  });
  let { h: writeBox, d: dockBox } = await settledBoxes(page, 'write');
  ok(dockBox.w > writeBox.w + 150, '(G) item view widens the Scrapbook over the document body ' + JSON.stringify({ d: [dockBox.x, dockBox.w], w: [writeBox.x, writeBox.w] }));
  ok(Math.abs(writeBox.x - beforeOpen.x) < 3, '(G) document window does not move in item view');
  ok(await scrap.locator('#paneBack').isVisible() && /Back to document/.test(await scrap.locator('#paneBack').textContent()),
    '(G) Back to document control');
  await scrap.locator('#paneSplit').click();
  await page.waitForTimeout(800);
  ok(await scrap.evaluate(() => document.documentElement.classList.contains('split')), '(G) Split screen turns split on');
  ok((await scrap.locator('#paneSplit').getAttribute('aria-pressed')) === 'true', '(G) split toggle pressed');
  ({ h: writeBox, d: dockBox } = await settledBoxes(page, 'write'));
  const layout = await scrap.evaluate(() => {
    const a = document.querySelector('#scrapList').getBoundingClientRect();
    const b = document.querySelector('#pane').getBoundingClientRect();
    return { l: [a.x, a.right], p: [b.x, b.right] };
  });
  ok(layout.l[1] <= layout.p[0] + 1 && dockBox.x + layout.p[1] <= writeBox.x + 14 && layout.p[1] - layout.p[0] >= 250,
    '(G) three panes left to right ' + JSON.stringify({ L: layout, D: [dockBox.x, dockBox.r], W: [writeBox.x, writeBox.r] }));
  await shot(page, 'h-split');
  const textarea = scrap.locator('#pane textarea').first();
  await textarea.fill('The museum opens at eleven');
  ok(await poll(async () => /eleven/.test(JSON.stringify((await storeState(page)).files['/Documents/a.wri'].scrapbook))),
    '(h) live edit persisted');
  await scrap.locator('#paneBack').click();
  await page.waitForTimeout(400);

  // save keeps
  await write.locator('#editor').click();
  await write.evaluate(() => getSelection().selectAllChildren(document.querySelector('#editor').lastElementChild));
  await page.keyboard.press('End');
  await page.keyboard.type(' Extra');
  await write.locator('#saveBtn').click();
  await page.waitForTimeout(600);
  let saved = (await storeState(page)).files['/Documents/a.wri'];
  ok(saved.scrapbook.length === 2 && /Extra/.test(saved.content), '(A) save keeps clips ' + saved.scrapbook.length);

  // drag back
  const row = await scrap.locator('#scrapList [data-clip-id]').filter({ hasText: 'Hotel Beta' }).first().boundingBox();
  fb = await (await page.$('.window[data-app-id=write] iframe')).boundingBox();
  const before = (await write.locator('#editor').textContent()).split('Hotel Beta').length;
  await page.mouse.move(row.x + 90, row.y + row.height / 2);
  await page.mouse.down();
  await page.mouse.move(row.x + 110, row.y + row.height / 2 + 5, { steps: 3 });
  const lastParagraph = await write.locator('#editor p').last().boundingBox();
  await page.mouse.move(lastParagraph.x + 30, lastParagraph.y + lastParagraph.height / 2, { steps: 4 });
  await page.mouse.up();
  ok(await poll(async () => (await write.locator('#editor').textContent()).split('Hotel Beta').length === before + 1),
    '(D) drag back into document');
  await page.waitForTimeout(300);
  await shot(page, 'after-dragback');

  // hide/show & reload
  await page.reload();
  await page.waitForTimeout(500);
  await assertDockGeometry(page, 'write', ok, '(A) after reload');
  const scrap2 = await poll(() => frame(page, 'scrapbook'));
  ok(await poll(async () => /Hotel Beta/.test(await scrap2.locator('#scrapList').textContent())),
    '(A) items restored after reload');
  await page.locator('.window[data-app-id=write] > .slope-head [data-act=close]').click();
  await page.waitForTimeout(500);
  ok(!await box(page, 'scrapbook'), '(A) closing document closes Scrapbook');
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('airis.files.v1'));
    s.launch = { app: 'write', path: '/Documents/a.wri', at: Date.now() };
    localStorage.setItem('airis.files.v1', JSON.stringify(s));
    location.hash = '#app/write';
  });
  await frame(page, 'write');
  ok(await poll(async () => {
    const d = await box(page, 'scrapbook');
    return d && !d.tucked;
  }), '(A) reopening document restores Scrapbook');
  await toggle(page, 'write').click();
  ok(await poll(async () => {
    const d = await box(page, 'scrapbook');
    return !d || d.tucked;
  }), 'Hide hides');
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function hotelsScenario({ open, ok }) {
  const store = makeStore([
    ...hotels,
    { id: 't1', kind: 'text', label: 'Loose note', text: 'Loose note', added: now },
    { id: 'f1', kind: 'file', label: 'costs.sheet', text: '/Documents/costs.sheet', added: now }
  ]);
  const page = await open({ 'airis.files.v1': store }, { hash: '#app/write' });
  ok(await poll(async () => {
    const d = await box(page, 'scrapbook');
    return d && !d.tucked;
  }), 'document with clips opens its Scrapbook by itself');
  const scrap = await frame(page, 'scrapbook');
  const write = await frame(page, 'write');
  await poll(async () => /Hotels/.test(await scrap.locator('#scrapList').textContent()));
  await page.waitForTimeout(400);
  await shot(page, 'f-hotels');
  ok(await scrap.locator('#scrapAdd').isVisible() && await scrap.locator('#scrapClipSel').isVisible(),
    'default view shows Add row');
  ok(await scrap.locator('#scrapMoreBtn').isVisible(), 'default view shows Search / Organise toggle');
  ok(!(await scrap.locator('#scrapMore').isVisible()), 'organise panel is closed by default');
  ok((await scrap.locator('#scrapMoreBtn').getAttribute('aria-expanded')) === 'false', 'toggle aria-expanded false');
  ok(!(await scrap.locator('#scrapSuggest').isVisible()) && !(await scrap.locator('#scrapMapThese').isVisible()) &&
    !(await scrap.locator('#scrapAsk').isVisible()) && !(await scrap.locator('#scrapSummarise').isVisible()),
    'organise controls hidden in default view');

  const folderHead = scrap.locator('.folder-head').filter({ hasText: 'Hotels' }).first();
  const visibleItems = async () => scrap.evaluate(() =>
    [...document.querySelectorAll('#scrapList .clip-item')].filter((e) => e.getBoundingClientRect().height > 0).length);
  const count = await visibleItems();
  ok(count === 6, '(f) items visible ' + count);
  await folderHead.click({ position: { x: 12, y: 10 } });
  ok(await poll(async () => await visibleItems() === 2), '(f) Hotels collapsed ' + await visibleItems());
  await folderHead.click({ position: { x: 12, y: 10 } });
  ok(await poll(async () => await visibleItems() === 6), '(f) expanded');

  const icons = await scrap.evaluate(() =>
    [...document.querySelectorAll('#scrapList .clip-icon')].map((e) => e.textContent));
  ok(new Set(icons).size > 1, '(C) type icons ' + icons.join(' '));

  // map via published action
  await scrap.locator('#scrapList .clip-item input[type=checkbox]').first().waitFor({ state: 'attached' });
  for (let i = 0; i < 4; i++) {
    await scrap.locator('#scrapList .clip-folder').filter({ hasText: 'Hotels' })
      .locator('input[type=checkbox]').nth(i).check({ force: true });
  }
  await scrap.locator('#scrapMoreBtn').click();
  ok(await scrap.locator('#scrapMore').isVisible(), 'organise panel opens');
  await scrap.getByRole('button', { name: /^Map these/ }).last().click();
  const artifact = await poll(async () =>
    (await storeState(page)).files['/Documents/a.wri'].scrapbook.find((x) => x.kind === 'artifact'));
  ok(artifact && artifact.artifact?.type === 'map' && artifact.artifact.points.length === 4,
    '(E) Map these made a map with 4 places');
  ok(artifact && artifact.origin?.inputs?.length === 4 && artifact.origin.engine === 'local',
    '(E) inputs recorded');
  ok(artifact && artifact.artifact.points.filter((q) => q.lat != null).length === 3,
    '(E) only stated coordinates used');
  await page.waitForTimeout(900);
  ok(await scrap.locator('#pane').isVisible(), '(E) map opens in pane');
  await shot(page, 'e-map');
  await scrap.locator('#historyBtn').click();
  ok(await poll(() => scrap.evaluate(() => document.querySelectorAll('.origin-input').length === 4)),
    '(g) artifact inputs highlighted');
  await shot(page, 'g-artifact');
  await scrap.locator('#historyBtn').click();
  await scrap.locator('#pane').getByRole('button', { name: /Insert into document/ }).click();
  ok(await poll(() => write.evaluate(() => !!document.querySelector('#editor img[src^="data:image/jpeg"]'))),
    '(E) map picture inserted in document');
  await scrap.locator('#scrapList').getByText('costs.sheet').first().click();
  await page.waitForTimeout(700);
  await shot(page, 'h-sheet');
  ok(/5/.test(await scrap.locator('#pane').textContent()) && /Rooms/.test(await scrap.locator('#pane').innerHTML()),
    '(h) sheet grid shows computed values');
  await toggle(page, 'write').click();
  await page.waitForTimeout(500);
  const writeBox = await box(page, 'write');
  ok(writeBox.x < 420, 'split ends on Hide, host back ' + writeBox.x);
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function aiScenario({ open, ok }) {
  const clips = [
    ...hotels.map((h) => ({ ...h, folder: undefined })),
    { id: 'm1', kind: 'text', label: 'Museum', text: 'The museum opens at ten and has a modern art gallery.', added: now },
    { id: 'm2', kind: 'text', label: 'Gallery', text: 'The national museum gallery is free on Fridays.', added: now }
  ];
  const page = await open({ 'airis.files.v1': makeStore(clips) }, { hash: '#app/write' });
  const scrap = await frame(page, 'scrapbook');
  await poll(async () => /Hotel/.test(await scrap.locator('#scrapList').textContent()));
  await scrap.locator('#scrapMoreBtn').click();
  await scrap.locator('#scrapSuggest').click();
  const folders = await poll(async () => {
    const x = (await storeState(page)).files['/Documents/a.wri'].smartFolders;
    return x && x.length && x;
  }, 45000);
  ok(folders, '(E) grouping made folders ' + JSON.stringify((folders || []).map((x) => [x.name, x.source, x.ids.length])));
  ok(true, 'status: ' + await scrap.locator('#scrapAiStatus').textContent());
  await shot(page, 'e-group');
  await scrap.locator('#scrapList .clip-item input[type=checkbox]').first().check({ force: true });
  await scrap.getByRole('button', { name: /^Ask/ }).last().click();
  await scrap.locator('.prompt-pop .prompt-input').fill('Write one sentence describing this place');
  await scrap.locator('.prompt-pop .prompt-go').click();
  const note = await poll(async () =>
    (await storeState(page)).files['/Documents/a.wri'].scrapbook.find((x) => x.kind === 'artifact'), 40000);
  ok(note && note.artifact.type === 'note' && note.origin.engine === 'ai' && note.origin.inputs.length === 1,
    '(E) Ask makes an editable AI note: ' +
      JSON.stringify(note && note.artifact.body || await scrap.locator('#scrapAiStatus').textContent()).slice(0, 200));
  await shot(page, 'e-ask');
}

async function notepadScenario({ open, ok }) {
  const page = await open({ 'airis.files.v1': makeStore([], 'notepad', '/Documents/n.txt') }, { hash: '#app/notepad' });
  const note = await frame(page, 'notepad');
  ok(await poll(() => toggle(page, 'notepad').isVisible()), '(i) toggle');
  await toggle(page, 'notepad').click();
  await assertDockGeometry(page, 'notepad', ok, '(i)');
  ok(await note.evaluate(() => !document.querySelector('#scrap') && !/scrapbook/i.test(document.body.innerText)),
    '(i) no inline Scrapbook');
  const scrap = await frame(page, 'scrapbook');
  ok(await poll(async () => /n\.txt/.test(await scrap.locator('#docRoot').textContent())), '(i) filename');
  await note.evaluate(() => {
    const editor = document.querySelector('#editor');
    editor.focus();
    const i = editor.value.indexOf('The ferry');
    editor.setSelectionRange(i, i + 22);
    editor.dispatchEvent(new Event('select'));
  });
  await page.waitForTimeout(400);
  await scrap.locator('#scrapClipSel').click();
  const clips = await poll(async () => {
    const x = (await storeState(page)).files['/Documents/n.txt'].scrapbook;
    return x.length && x;
  });
  ok(clips && /ferry/.test(clips[0].text) && clips[0].origin?.type === 'document', '(i) clip with origin');
  await scrap.locator('#historyBtn').click();
  ok(await poll(() => note.evaluate(() => [...document.querySelectorAll('mark')].some((m) => /ferry/.test(m.textContent)))),
    '(i) History highlights passage');
  await shot(page, 'i-notepad');
  ok(!page.errs.length, 'no page errors ' + page.errs);
}

async function fileManagerScenario({ open, ok }) {
  const page = await open({ 'airis.files.v1': makeStore() }, { hash: '#app/write' });
  await frame(page, 'write');
  await poll(() => toggle(page, 'write').isVisible());
  await toggle(page, 'write').click();
  await frame(page, 'scrapbook');
  await page.evaluate(() => { location.hash = '#app/filemanager'; });
  const files = await frame(page, 'filemanager');
  await page.waitForTimeout(700);
  const dock = await box(page, 'scrapbook');
  const write = await box(page, 'write');
  ok(dock && !dock.tucked, 'dock stays with Write when File Manager has focus');
  const manager = await box(page, 'filemanager');
  ok(manager.z > write.z && write.z > dock.z, 'stack: files > write > dock ' + [manager.z, write.z, dock.z]);
  await files.getByText('Documents').first().click();
  const row = files.locator('tr[data-path="/Documents/costs.sheet"]');
  await poll(() => row.isVisible());
  if (!await row.isVisible()) await files.locator('tr[data-path="/Documents"]').dblclick();
  const rowBox = await row.boundingBox();
  const scrapBox = await (await page.$('.window[data-app-id=scrapbook] iframe')).boundingBox();
  await page.mouse.move(rowBox.x + 80, rowBox.y + rowBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(rowBox.x + 60, rowBox.y + rowBox.height / 2 + 6, { steps: 3 });
  await page.mouse.move(scrapBox.x + 70, scrapBox.y + scrapBox.height * 0.6, { steps: 4 });
  await page.mouse.up();
  const clips = await poll(async () => {
    const x = (await storeState(page)).files['/Documents/a.wri'].scrapbook;
    return x.length && x;
  });
  ok(clips && clips[0].kind === 'file' && clips[0].origin?.type === 'file',
    '(D) drag from File Manager adds file ' + JSON.stringify(clips && clips[0] || 0).slice(0, 140));
  await shot(page, 'd-filemanager');
  ok(!page.errs.length, 'no page errors ' + page.errs);
}

async function sizesScenario({ open, ok }) {
  for (const [w, h] of [[1280, 800], [1024, 700], [800, 600]]) {
    const page = await open({ 'airis.files.v1': makeStore(hotels) }, { hash: '#app/write', w, h });
    ok(await poll(async () => {
      const d = await box(page, 'scrapbook');
      return d && !d.tucked;
    }), w + ' dock shown');
    await page.waitForTimeout(700);
    await assertDockGeometry(page, 'write', ok, String(w));
    const scrap = await frame(page, 'scrapbook');
    await scrap.locator('#scrapList .clip-item .clip-label').first().click();
    await page.waitForTimeout(700);
    ok(await scrap.locator('#pane').isVisible(), w + ' editor usable');
    await shot(page, 'size-' + w);
    await page.context().close();
  }
}

async function minScenario({ open, ok }) {
  const page = await open({ 'airis.files.v1': makeStore(hotels) }, { hash: '#app/write' });
  await poll(async () => {
    const d = await box(page, 'scrapbook');
    return d && !d.tucked;
  });
  await page.evaluate(() => window.airis.act
    ? window.airis.act('minimise', { id: 'write' })
    : window.airis.do('minimise', { id: 'write' }));
  ok(await poll(async () => {
    const d = await box(page, 'scrapbook');
    return !d || d.tucked || d.vis === 'hidden';
  }), 'minimise hides the dock');
  await page.evaluate(() => window.airis.act
    ? window.airis.act('focus', { id: 'write' })
    : window.airis.do('focus', { id: 'write' }));
  ok(await poll(async () => {
    const d = await box(page, 'scrapbook');
    return d && !d.tucked && d.vis === 'visible';
  }), 'restore brings the dock back');
  await frame(page, 'scrapbook');
  const head = await page.locator('.window[data-app-id=write] > .slope-head').boundingBox();
  await page.mouse.move(head.x + 100, head.y + 15);
  await page.mouse.down();
  await page.mouse.move(head.x + 130, head.y + 65, { steps: 5 });
  await page.mouse.up();
  await assertDockGeometry(page, 'write', ok, 'after moving host');
  const closeLeft = await page.evaluate(() => {
    const b = document.querySelector('.window[data-app-id=scrapbook] [data-act=dock-close]').getBoundingClientRect();
    const w = document.querySelector('.window[data-app-id=write]').getBoundingClientRect();
    return [b.right, w.left];
  });
  ok(closeLeft[0] <= closeLeft[1], 'dock close button fully visible ' + closeLeft);
}

async function unsavedScenario({ open, ok }) {
  const store = makeStore([]);
  store.launch = null;
  const page = await open({ 'airis.files.v1': store }, { hash: '#app/write' });
  const write = await frame(page, 'write');
  await poll(() => toggle(page, 'write').isVisible());
  await toggle(page, 'write').click();
  const scrap = await frame(page, 'scrapbook');
  ok(await poll(async () => /These clips are saved with the document when you save it\./.test(await scrap.locator('#unsavedNote').textContent())),
    'unsaved doc shows the draft note');
  ok(await scrap.locator('#unsavedNote').isVisible(), 'draft note visible');
  await scrap.locator('#scrapAdd').click();
  await scrap.locator('#scrapAddText').fill('Ferry times are on the wall');
  await scrap.locator('#scrapAddName').fill('Ferry');
  await scrap.locator('#scrapComposerAdd').click();
  ok(await poll(async () => /Ferry/.test(await scrap.locator('#scrapList').textContent())),
    'clip added before Save As');
  await write.locator('#editor').click();
  await page.keyboard.type('Ferry times are on the wall');
  await write.locator('#saveAsBtn').click();
  await write.locator('#dlgBody input').fill('/Documents/new.wri');
  await write.locator('#dlgActions .primary').click();
  ok(await poll(async () => /new\.wri/.test(await scrap.locator('#docRoot').textContent())),
    'after Save As the same Scrapbook binds to the file');
  ok(await poll(async () => {
    const f = (await storeState(page)).files['/Documents/new.wri'];
    return f && Array.isArray(f.scrapbook) && f.scrapbook.some((c) => /Ferry times/.test(c.text) && c.label === 'Ferry');
  }), 'clip added before Save As is in the file after');
  ok(await poll(async () => /Ferry/.test(await scrap.locator('#scrapList').textContent())),
    'merged draft clip shown after Save As');
  const dock = await box(page, 'scrapbook');
  ok(dock && !dock.tucked, 'still docked');
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function sharedScenario({ open, ok }) {
  const store = makeStore([], 'notepad', '/Documents/n.txt');
  store.files['/Documents/n.txt'].scrapbook = [
    { id: 'z1', kind: 'text', label: 'Shared clip', text: 'Shared clip', added: now }
  ];
  const page = await open({ 'airis.files.v1': store }, { hash: '#app/notepad' });
  let scrap = await frame(page, 'scrapbook');
  ok(await poll(async () => /Shared clip/.test(await scrap.locator('#scrapList').textContent())),
    'Notepad shows the file Scrapbook');
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('airis.files.v1'));
    s.launch = { app: 'write', path: '/Documents/n.txt', at: Date.now() };
    localStorage.setItem('airis.files.v1', JSON.stringify(s));
    location.hash = '#app/write';
  });
  const write = await frame(page, 'write');
  ok(await poll(() => toggle(page, 'write').isVisible()), 'Write opened with the same file');
  await page.waitForTimeout(700);
  ok(await poll(async () => page.evaluate(() =>
    document.querySelector('.window[data-app-id=scrapbook]')?.dataset.dockHost === 'notepad')),
    'dock STAYS with Notepad when Write opens the same file');
  await toggle(page, 'write').click();
  ok(await poll(async () => page.evaluate(() =>
    document.querySelector('.window[data-app-id=scrapbook]')?.dataset.dockHost === 'write')),
    'dock moves to Write when its Scrapbook toggle is clicked');
  scrap = await frame(page, 'scrapbook');
  ok(await poll(async () => /Shared clip/.test(await scrap.locator('#scrapList').textContent())),
    'Write shows the SAME Scrapbook');
  ok(await poll(async () => /n\.txt/.test(await scrap.locator('#docRoot').textContent())), 'Write dock shows n.txt');
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function addScenario({ open, ok }) {
  const page = await open({ 'airis.files.v1': makeStore([], 'write', '/Documents/a.wri') }, { hash: '#app/write' });
  const write = await frame(page, 'write');
  await poll(() => toggle(page, 'write').isVisible());
  await toggle(page, 'write').click();
  const scrap = await frame(page, 'scrapbook');
  ok(await poll(() => scrap.locator('#scrapAdd').isVisible()), 'Add row visible');
  ok(await scrap.locator('#scrapClipSel').isVisible(), 'Clip selection visible');
  ok(await scrap.locator('#scrapMoreBtn').isVisible(), 'Search / Organise toggle visible');
  ok(!(await scrap.locator('#scrapMore').isVisible()), 'organise panel closed by default');
  ok((await scrap.locator('#scrapMoreBtn').getAttribute('aria-expanded')) === 'false', 'aria-expanded false');
  ok(!(await scrap.locator('#scrapSuggest').isVisible()) && !(await scrap.locator('#scrapMapThese').isVisible()) &&
    !(await scrap.locator('#scrapAsk').isVisible()) && !(await scrap.locator('#scrapSummarise').isVisible()),
    'default view hides organise controls');
  ok(!(await scrap.locator('.bottom-status').isVisible()), 'status hidden when empty');
  ok(/Drag text here, or click Add\./.test(await scrap.locator('#scrapList').textContent()), 'empty drop zone');
  const geom = await scrap.evaluate(() => {
    const a = document.querySelector('#addRow').getBoundingClientRect();
    const l = document.querySelector('#scrapList').getBoundingClientRect();
    return { ab: a.bottom, lt: l.top };
  });
  ok(geom.ab <= geom.lt + 1, 'Add row sits above the list ' + JSON.stringify(geom));
  await shot(page, 'add-empty');

  await scrap.locator('#scrapAdd').click();
  ok(await poll(() => scrap.locator('#scrapAddText').evaluate((el) => document.activeElement === el)), 'composer focused');
  await shot(page, 'add-composer');
  await scrap.locator('#scrapAddText').fill('Alpha note about ferries');
  await scrap.locator('#scrapComposerAdd').click();
  ok(await poll(async () => /Alpha note about ferries/.test(await scrap.locator('#scrapList').textContent())), 'clip added via composer');
  ok(await scrap.locator('#scrapComposer').isHidden(), 'composer closes after adding');
  ok(await poll(async () => {
    const s = await storeState(page);
    return s.files['/Documents/a.wri'].scrapbook.some((c) => c.label === 'Alpha note about ferries');
  }), 'composer clip persisted');

  await scrap.locator('#scrapAdd').click();
  await scrap.locator('#scrapAddText').fill('Scratch text');
  await scrap.locator('#scrapAddText').press('Escape');
  ok(await scrap.locator('#scrapComposer').isHidden() && !/Scratch text/.test(await scrap.locator('#scrapList').textContent()),
    'Cancel (Esc) closes composer without adding');

  await scrap.locator('#scrapAdd').click();
  await scrap.locator('#scrapAddText').fill('Beta note about trains');
  await scrap.locator('#scrapAddText').press('Control+Enter');
  ok(await poll(async () => /Beta note about trains/.test(await scrap.locator('#scrapList').textContent())),
    'Ctrl+Enter adds a clip');
  ok(await scrap.locator('#scrapComposer').isHidden(), 'composer closes after Ctrl+Enter');

  await scrap.locator('#scrapAdd').click();
  await scrap.locator('#scrapComposerFile').click();
  ok(await poll(async () => (await scrap.locator('#scrapFileList .file-pick-row').count()) >= 2), 'From file lists store files');
  await scrap.locator('#scrapFileFilter').fill('costs');
  ok(await poll(async () => (await scrap.locator('#scrapFileList .file-pick-row').count()) === 1), 'file list filters');
  await scrap.locator('#scrapFileList .file-pick-row').first().click();
  ok(await poll(async () => {
    const s = await storeState(page);
    return s.files['/Documents/a.wri'].scrapbook.some((c) => c.kind === 'file' && c.text === '/Documents/costs.sheet');
  }), 'From file adds a file clip');
  ok(await scrap.locator('#scrapComposer').isHidden(), 'composer closes after From file add');

  await scrap.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData('text/uri-list', 'https://example.com/ferry');
    dt.setData('text/html', '<a href="https://example.com/ferry">Ferry times page link</a>');
    const r = document.querySelector('#scrapList').getBoundingClientRect();
    document.dispatchEvent(new DragEvent('drop', {
      bubbles: true, cancelable: true, clientX: r.left + 30, clientY: r.top + 30, dataTransfer: dt
    }));
  });
  ok(await poll(async () => {
    const s = await storeState(page);
    return s.files['/Documents/a.wri'].scrapbook.some((c) => c.kind === 'link' && c.label === 'Ferry times page link');
  }), 'link drop label equals the anchor text');
  const writeHost = await box(page, 'write');
  const menuBtnBox = await scrap.locator('.clip-menu-btn').first().boundingBox();
  const selBox = await scrap.locator('#scrapClipSel').boundingBox();
  ok(writeHost && menuBtnBox && selBox &&
    menuBtnBox.x + menuBtnBox.width <= writeHost.x + 1 &&
    selBox.x + selBox.width <= writeHost.x + 1,
    'compact drawer controls sit left of the host window left edge ' +
    JSON.stringify({ host: writeHost && writeHost.x, menu: menuBtnBox && menuBtnBox.x + menuBtnBox.width,
      sel: selBox && selBox.x + selBox.width }));

  const alphaItem = scrap.locator('.clip-item').filter({ hasText: 'Alpha' }).first();
  await alphaItem.locator('.clip-row').hover();
  ok(await alphaItem.getByRole('button', { name: 'Edit' }).isVisible(), 'Edit shown on row hover');
  ok(await alphaItem.getByRole('button', { name: 'Move to folder' }).isVisible(), 'Move button shown on row hover');
  ok(await alphaItem.getByRole('button', { name: 'Remove' }).isVisible(), 'Remove button shown on row hover');
  await shot(page, 'add-three-clips');
  await alphaItem.getByRole('button', { name: 'Edit' }).click();
  ok(await scrap.locator('.clip-edit-form').isVisible(), 'inline edit form open');
  ok(await scrap.locator('.clip-edit-form textarea').isVisible(), 'text clip has textarea');
  await shot(page, 'add-inline-edit');
  await scrap.locator('.clip-edit-form textarea').fill('Alpha note now about ferries and tides');
  await scrap.locator('.clip-edit-form textarea').press('Control+Enter');
  ok(await poll(async () => {
    const s = await storeState(page);
    const c = s.files['/Documents/a.wri'].scrapbook.find((x) => /ferries and tides/.test(x.text || ''));
    return c && c.label === 'Alpha note now about ferries and tides';
  }), 'automatic name follows edited text');
  ok(!(await scrap.locator('.clip-edit-form').count()), 'edit form closes on save');

  const renamedItem = scrap.locator('.clip-item').filter({ hasText: 'Alpha note now' }).first();
  await renamedItem.locator('.clip-row').hover();
  await renamedItem.getByRole('button', { name: 'Edit' }).click();
  await scrap.locator('.clip-edit-form input').fill('Ferry alpha');
  await scrap.locator('.clip-edit-form input').press('Enter');
  ok(await poll(async () => {
    const s = await storeState(page);
    return s.files['/Documents/a.wri'].scrapbook.some((c) => c.label === 'Ferry alpha' && /ferries and tides/.test(c.text || ''));
  }), 'inline rename saved');

  const ferryItem = scrap.locator('.clip-item').filter({ hasText: 'Ferry alpha' }).first();
  await ferryItem.locator('.clip-row').hover();
  await ferryItem.getByRole('button', { name: 'Remove' }).click();
  ok(await poll(async () => (await scrap.locator('#scrapAiStatus').textContent()) === 'Removed \u201cFerry alpha\u201d.'),
    'remove status line with name');
  ok(await scrap.locator('#scrapUndo').isVisible(), 'Undo offered after remove');
  ok(await poll(async () => !(await storeState(page)).files['/Documents/a.wri'].scrapbook.some((c) => c.label === 'Ferry alpha')),
    'remove persisted');
  await scrap.locator('#scrapUndo').click();
  ok(await poll(async () => (await storeState(page)).files['/Documents/a.wri'].scrapbook.some((c) => c.label === 'Ferry alpha')),
    'Undo puts the clip back');
  const ferryAgain = scrap.locator('.clip-item').filter({ hasText: 'Ferry alpha' }).first();
  await ferryAgain.locator('.clip-row').hover();
  await ferryAgain.getByRole('button', { name: 'Remove' }).click();
  ok(await poll(async () => !(await storeState(page)).files['/Documents/a.wri'].scrapbook.some((c) => c.label === 'Ferry alpha')),
    'second remove persisted');

  // Move to folder and human folder menu
  const betaItem = scrap.locator('.clip-item').filter({ hasText: 'Beta note about trains' }).first();
  await betaItem.locator('.clip-row').hover();
  await betaItem.getByRole('button', { name: 'Move to folder' }).click();
  await scrap.locator('#dlgBody select').selectOption('__new__');
  await scrap.locator('#dlgBody input').fill('Travel');
  await scrap.locator('#dlgActions .primary').click();
  ok(await poll(async () => {
    const s = await storeState(page);
    const c = s.files['/Documents/a.wri'].scrapbook.find((x) => /Beta note/.test(x.text || ''));
    return c && c.folder === 'Travel';
  }), 'Move to folder files the clip');
  const folderRow = scrap.locator('.folder-row').filter({ hasText: 'Travel' }).first();
  await folderRow.getByRole('button', { name: 'Folder actions' }).click();
  ok(await scrap.locator('.row-menu').getByRole('menuitem', { name: 'Rename…' }).isVisible(), 'human folder menu has Rename…');
  ok(await scrap.locator('.row-menu').getByRole('menuitem', { name: 'Remove folder (keep clips)' }).isVisible(),
    'human folder menu has Remove folder (keep clips)');
  await scrap.locator('.row-menu').getByRole('menuitem', { name: 'Rename…' }).click();
  await scrap.locator('#dlgBody input').fill('Trips');
  await scrap.locator('#dlgActions .primary').click();
  ok(await poll(async () => {
    const s = await storeState(page);
    const c = s.files['/Documents/a.wri'].scrapbook.find((x) => /Beta note/.test(x.text || ''));
    return c && c.folder === 'Trips';
  }), 'folder rename updates its clips');
  const tripsRow = scrap.locator('.folder-row').filter({ hasText: 'Trips' }).first();
  await tripsRow.getByRole('button', { name: 'Folder actions' }).click();
  await scrap.locator('.row-menu').getByRole('menuitem', { name: 'Remove folder (keep clips)' }).click();
  ok(await poll(async () => {
    const s = await storeState(page);
    const c = s.files['/Documents/a.wri'].scrapbook.find((x) => /Beta note/.test(x.text || ''));
    return c && !c.folder;
  }), 'Remove folder keeps its clips');

  await page.reload();
  await page.waitForTimeout(600);
  const scrap2 = await poll(() => frame(page, 'scrapbook'));
  ok(await poll(async () => {
    const text = await scrap2.locator('#scrapList').textContent();
    return /Beta note about trains/.test(text) && /costs\.sheet/.test(text) && !/Ferry alpha/.test(text);
  }), 'reload keeps edits and removal');
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function behindScenario({ open, ok }) {
  const page = await open({ 'airis.files.v1': makeStore([], 'write', '/Documents/a.wri') }, { hash: '#app/write' });
  await frame(page, 'write');
  await poll(() => toggle(page, 'write').isVisible());
  await toggle(page, 'write').click();
  await frame(page, 'scrapbook');
  await page.evaluate(() => window.airis.do('open', { id: 'notepad' }));
  await frame(page, 'notepad');
  await page.evaluate(() => window.airis.do('open', { id: 'paint' }));
  await frame(page, 'paint');
  await page.waitForTimeout(700);
  const d = await box(page, 'scrapbook');
  ok(d && !d.tucked && d.vis === 'visible' && d.w > 80 && d.h > 200,
    'Scrapbook stays visible behind Write when Notepad and Paint open ' + JSON.stringify(d));
  ok(await poll(async () => page.evaluate(() =>
    document.querySelector('.window[data-app-id=scrapbook]')?.dataset.dockHost === 'write')),
    'Scrapbook stays docked to Write');
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function notepadDragScenario({ open, ok }) {
  const page = await open({ 'airis.files.v1': makeStore([], 'write', '/Documents/a.wri') }, { hash: '#app/write' });
  await frame(page, 'write');
  await poll(() => toggle(page, 'write').isVisible());
  await toggle(page, 'write').click();
  const scrap = await frame(page, 'scrapbook');
  await page.evaluate(() => window.airis.do('open', { id: 'notepad' }));
  const note = await frame(page, 'notepad');
  const text = 'A line from Notepad to carry across';
  await note.locator('#editor').fill(text);
  await note.evaluate((t) => {
    const ed = document.querySelector('#editor');
    ed.focus();
    ed.setSelectionRange(0, t.length);
    ed.dispatchEvent(new Event('select'));
  }, text);
  await page.waitForTimeout(500);
  const edBox = await note.locator('#editor').boundingBox();
  const sb = await (await page.$('.window[data-app-id=scrapbook] iframe')).boundingBox();
  await page.mouse.move(edBox.x + 60, edBox.y + 20);
  await page.mouse.down();
  await page.mouse.move(edBox.x + 70, edBox.y + 25, { steps: 2 });
  await page.waitForTimeout(250);
  await page.mouse.move(edBox.x + 95, edBox.y + 45, { steps: 3 });
  await page.waitForTimeout(150);
  await page.mouse.move(sb.x + sb.width / 2, sb.y + sb.height * 0.55, { steps: 8 });
  await page.waitForTimeout(250);
  await page.mouse.up();
  const clips = await poll(async () => {
    const s = await storeState(page);
    const list = s.files['/Documents/a.wri'] && s.files['/Documents/a.wri'].scrapbook;
    return list && list.length && list;
  }, 8000);
  ok(clips && clips.some((c) => /Notepad/.test(c.text || '')), 'text dragged from Notepad lands in Write Scrapbook');
  if (clips && clips.length) {
    const c = clips.find((x) => /Notepad/.test(x.text || '')) || clips[0];
    ok(c.origin && c.origin.type === 'app' && c.origin.app === 'notepad',
      'Notepad drop records app origin, not a passage of a.wri ' + JSON.stringify(c.origin || null));
  }
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function phoneScenario({ open, ok }) {
  const page = await open({ 'airis.files.v1': makeStore(hotels) }, { hash: '#app/write', w: 390, h: 844 });
  const write = await frame(page, 'write');
  await page.waitForTimeout(700);
  ok(!await box(page, 'scrapbook'), 'phone: no dock window');
  ok(await poll(() => write.locator('#scrapToggle').isVisible()), 'phone: inline button stays');
}

async function popoverScenario({ open, ok }) {
  const page = await open({ 'airis.files.v1': makeStore(hotels) }, { hash: '#app/write' });
  const scrap = await frame(page, 'scrapbook');
  await poll(async () => /Hotels/.test(await scrap.locator('#scrapList').textContent()));
  const folder = scrap.locator('.folder-row').filter({ hasText: 'Hotels' }).first();
  await folder.locator('.folder-name-btn').click();
  const pop = scrap.locator('.prompt-pop');
  ok(await pop.isVisible(), 'group name opens inline prompt popover');
  ok((await pop.locator('.prompt-input').getAttribute('placeholder')) === 'Ask, e.g. Map these',
    'group hint is shortened: ' + await pop.locator('.prompt-input').getAttribute('placeholder'));
  ok(/Ask about "Hotels"/.test((await pop.locator('.prompt-input').getAttribute('aria-label')) || ''),
    'group aria-label keeps full wording with name: ' + await pop.locator('.prompt-input').getAttribute('aria-label'));
  ok(await pop.locator('.prompt-map').isVisible() && /Map these/.test(await pop.locator('.prompt-map').textContent()),
    'group popover has one-press Map these chip');
  const popLayout = await pop.evaluate((el) => {
    const i = el.querySelector('.prompt-input').getBoundingClientRect();
    const go = el.querySelector('.prompt-go').getBoundingClientRect();
    const m = el.querySelector('.prompt-map').getBoundingClientRect();
    return { inputTop: i.top, goTop: go.top, firstBottom: Math.max(i.bottom, go.bottom), mapTop: m.top };
  });
  ok(Math.abs(popLayout.inputTop - popLayout.goTop) <= 2 && popLayout.mapTop >= popLayout.firstBottom - 1,
    'group popover has input + Ask on line 1 and Map these on line 2 ' + JSON.stringify(popLayout));
  await pop.locator('.prompt-input').fill('Map these later');
  await scrap.evaluate(() => {
    const f = document.querySelector('#scrapFilter');
    f.value = '';
    f.dispatchEvent(new Event('input', { bubbles: true }));
  });
  ok(await pop.locator('.prompt-input').inputValue() === 'Map these later', 'popover keeps text across list re-render');
  ok(await pop.locator('.prompt-input').evaluate((el) => document.activeElement === el), 'popover keeps focus across list re-render');
  await page.keyboard.press('Escape');
  ok(!(await scrap.locator('.prompt-pop').count()), 'Escape closes the popover');
  await folder.locator('.folder-name-btn').click();
  ok(await scrap.locator('.prompt-pop').isVisible(), 'second open works');
  await folder.locator('.folder-name-btn').click();
  ok(!(await scrap.locator('.prompt-pop').count()), 'second click on the name closes the popover');
  await folder.locator('.folder-name-btn').click();
  await scrap.locator('.prompt-pop .prompt-map').click();
  ok(await poll(async () => !(await scrap.locator('.prompt-pop').count())),
    'successful group Map these closes the popover');
  const artifact = await poll(async () =>
    (await storeState(page)).files['/Documents/a.wri'].scrapbook.find((x) => x.kind === 'artifact' && x.artifact?.type === 'map'));
  ok(artifact && artifact.artifact.points.length >= 4, 'Map these chip from the group popover builds the map');
  ok(await poll(async () => {
    const st = await scrap.locator('#scrapAiStatus').textContent();
    return /located\)/.test(st) && !/err/.test((await scrap.locator('#scrapAiStatus').getAttribute('class')) || '');
  }), 'map result reported once in status line without error: ' + JSON.stringify(await scrap.locator('#scrapAiStatus').textContent()));
  ok(await poll(async () => {
    const p = scrap.locator('.map-progress');
    return (await p.count()) === 0 || await p.evaluate((el) => el.hidden && !el.textContent.trim());
  }), 'map pane progress line is cleared after the result');
  ok((await scrap.locator('#scrapList .clip-check input:checked').count()) === 0,
    'new map artifact is not ticked automatically');
  await page.waitForTimeout(500);
  // ticked clips move the popover to the foot of the list
  await scrap.locator('.clip-row[data-clip-id="h0"] .clip-check input').check({ force: true });
  await scrap.locator('.clip-row[data-clip-id="h1"] .clip-check input').check({ force: true });
  await folder.locator('.folder-name-btn').click();
  const tickedPop = scrap.locator('.prompt-pop');
  await tickedPop.waitFor();
  ok((await tickedPop.locator('.prompt-input').getAttribute('placeholder')) === 'Ask about this\u2026',
    'item hint is shortened: ' + await tickedPop.locator('.prompt-input').getAttribute('placeholder'));
  ok(/2 ticked clips/.test((await tickedPop.locator('.prompt-input').getAttribute('aria-label')) || ''),
    'ticked clips aria-label keeps the full target name: ' + await tickedPop.locator('.prompt-input').getAttribute('aria-label'));
  ok((await tickedPop.locator('.prompt-input').inputValue()) === '', 'prompt text is cleared after success');
  ok(await tickedPop.evaluate((el) => {
    const list = document.querySelector('#scrapList');
    return el.parentElement === list && el === list.lastElementChild;
  }), 'ticked clips popover sits at the foot of the list');
  await page.keyboard.press('Escape');
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function itemSplitScenario({ open, ok }) {
  const page = await open({ 'airis.files.v1': makeStore(hotels) }, { hash: '#app/write' });
  const scrap = await frame(page, 'scrapbook');
  await poll(async () => /Hotel/.test(await scrap.locator('#scrapList').textContent()));
  const before = await box(page, 'write');
  await scrap.locator('.clip-row[data-clip-id="h0"]').click({ position: { x: 90, y: 10 } });
  await page.waitForTimeout(700);
  ok(await scrap.locator('#pane').isVisible(), 'item click opens editor');
  ok(await scrap.evaluate(() => document.documentElement.classList.contains('item')), 'editor opens in item view');
  ok((await scrap.locator('#paneSplit').getAttribute('aria-pressed')) === 'false', 'Split screen toggle off in item view');
  const itemGeom = await scrap.evaluate(() => {
    const l = document.querySelector('#listCol').getBoundingClientRect();
    const p = document.querySelector('#pane').getBoundingClientRect();
    return { listRight: l.right, paneX: p.x, paneW: p.width };
  });
  ok(itemGeom.paneX >= itemGeom.listRight - 1 && itemGeom.listRight > 180 && itemGeom.paneW > 300,
    'item view has drawer at left and editor beside it ' + JSON.stringify(itemGeom));
  const fillGeom = await scrap.evaluate(() => {
    const pane = document.querySelector('#pane').getBoundingClientRect();
    const scrap = document.querySelector('#scrap').getBoundingClientRect();
    const body = document.querySelector('#paneBody');
    const br = body.getBoundingClientRect();
    const ta = document.querySelector('#pane textarea');
    const tr = ta ? ta.getBoundingClientRect() : null;
    return {
      paneRight: pane.right, scrapRight: scrap.right, strip: scrap.right - pane.right,
      bodyH: br.height, taH: tr ? tr.height : 0,
      taBottomGap: tr ? br.bottom - tr.bottom : null
    };
  });
  ok(fillGeom.strip <= 1, 'item view pane reaches the right edge with no gutter strip ' + JSON.stringify(fillGeom));
  ok(fillGeom.taH > fillGeom.bodyH * 0.7, 'plain text editor fills the available pane height ' + JSON.stringify(fillGeom));
  const { h: write1, d: dock1 } = await settledBoxes(page, 'write');
  ok(dock1.w > write1.w + 120 && Math.abs(write1.x - before.x) < 3,
    'item view widens Scrapbook over the document body and document does not move');
  ok(await scrap.locator('#paneIcon').isVisible() && await scrap.locator('#paneTitle').isVisible() &&
    await scrap.locator('#paneSaved').isVisible() && await scrap.locator('#paneInsert').isVisible() &&
    await scrap.locator('#paneDrag').isVisible() && await scrap.locator('#paneSplit').isVisible() &&
    await scrap.locator('#paneBack').isVisible(), 'pane controls all present');
  await scrap.locator('#paneSplit').click();
  await page.waitForTimeout(800);
  ok(await scrap.evaluate(() => document.documentElement.classList.contains('split')), 'Split screen toggles split on');
  ok((await scrap.locator('#paneSplit').getAttribute('aria-pressed')) === 'true' &&
    (await scrap.locator('#scrapSplitBtn').getAttribute('aria-pressed')) === 'true', 'both split toggles pressed');
  await scrap.locator('.clip-row[data-clip-id="h1"]').click({ position: { x: 90, y: 10 } });
  await page.waitForTimeout(500);
  ok(await scrap.evaluate(() => document.documentElement.classList.contains('split')), 'clicking another item stays in split');
  ok(/Hotel Beta/.test(await scrap.locator('#paneTitle').inputValue()), 'clicked item opened in split');
  await scrap.locator('#scrapSplitBtn').click();
  await page.waitForTimeout(700);
  ok(await scrap.evaluate(() => document.documentElement.classList.contains('item')), 'split off returns to item view');
  ok((await scrap.locator('#paneSplit').getAttribute('aria-pressed')) === 'false', 'split toggle off');
  // Escape when not typing closes, when typing it does not
  await scrap.locator('#pane textarea').focus();
  await page.keyboard.press('Escape');
  ok(await scrap.locator('#pane').isVisible(), 'Escape while typing does not close the pane');
  await scrap.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
  await page.keyboard.press('Escape');
  ok(await poll(async () => await scrap.locator('#pane').isHidden()), 'Escape closes the pane back to the drawer');
  await page.waitForTimeout(500);
  const { h: write2, d: dock2 } = await settledBoxes(page, 'write');
  ok(dock2.w < write2.w && dock2.x < write2.x, 'closed pane returns to compact drawer + document');
  // header split toggle with nothing open opens the last opened item in split
  await scrap.locator('#scrapSplitBtn').click();
  await page.waitForTimeout(800);
  ok(await scrap.locator('#pane').isVisible() && await scrap.evaluate(() => document.documentElement.classList.contains('split')),
    'header Split screen with nothing open opens an item in split');
  ok(/Hotel Beta/.test(await scrap.locator('#paneTitle').inputValue()), 'header Split screen reopens the last opened item');
  // state: collapse folder + history on, then reload and restore view/open item/history/collapsed
  const folder = scrap.locator('.folder-row').filter({ hasText: 'Hotels' }).first();
  await folder.locator('.folder-chev').click();
  await scrap.locator('#historyBtn').click();
  await page.waitForTimeout(500);
  await page.reload();
  await page.waitForTimeout(900);
  const scrap2 = await poll(() => frame(page, 'scrapbook'));
  ok(await poll(async () => await scrap2.locator('#pane').isVisible()), 'reload restores the open item');
  ok(await scrap2.evaluate(() => document.documentElement.classList.contains('split')), 'reload restores split view');
  ok((await scrap2.locator('#historyBtn').getAttribute('aria-pressed')) === 'true', 'reload restores History on');
  ok((await scrap2.locator('.folder-row').filter({ hasText: 'Hotels' }).first().locator('.folder-chev').getAttribute('aria-expanded')) === 'false',
    'reload restores collapsed folder');
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function xlsxScenario({ open, ok }) {
  const page = await open({ 'airis.files.v1': makeStore([], 'write', '/Documents/a.wri') }, { hash: '#app/write' });
  await frame(page, 'write');
  await poll(() => toggle(page, 'write').isVisible());
  await toggle(page, 'write').click();
  const scrap = await frame(page, 'scrapbook');
  await scrap.locator('#scrapAdd').click();
  await scrap.locator('#scrapFileInput').setInputFiles([
    { name: 'Q1 Budget.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(XLSX_B64, 'base64') },
    { name: 'mystery.bin', mimeType: 'application/octet-stream', buffer: Buffer.from([0, 1, 2, 255, 254, 0, 7, 8]) }
  ]);
  const xfile = await poll(async () => (await storeState(page)).files['/Documents/Q1 Budget.xlsx']);
  ok(xfile && xfile.type === 'sheet' && /"A1"/.test(xfile.content) && xfile.name === 'Q1 Budget.xlsx',
    'xlsx drop stores a live sheet keeping its real name ' + (xfile && xfile.type));
  const clips = await poll(async () => {
    const x = (await storeState(page)).files['/Documents/a.wri'].scrapbook;
    return x.length >= 2 && x;
  });
  ok(clips && clips.some((c) => c.kind === 'file' && /Q1 Budget\.xlsx/.test(c.label || '')) &&
    clips.some((c) => c.kind === 'file' && /mystery\.bin/.test(c.label || '')),
    'both dropped files become clips: ' + JSON.stringify((clips || []).map((c) => c.label)));
  const xclip = clips.find((c) => /Q1 Budget/.test(c.label || ''));
  ok(xclip && xclip.origin?.type === 'file' && xclip.origin?.name === 'Q1 Budget.xlsx' && xclip.origin?.computer,
    'file clip keeps computer origin name/size/modified');
  ok(await poll(async () => {
    const st = scrap.locator('#scrapAiStatus');
    return /Added 2 file clips/.test(await st.textContent()) && !/err/.test((await st.getAttribute('class')) || '');
  }), 'xlsx drop status reports success, not an error: ' + JSON.stringify(await scrap.locator('#scrapAiStatus').textContent()) +
    ' class=' + JSON.stringify(await scrap.locator('#scrapAiStatus').getAttribute('class')));
  const bfile = (await storeState(page)).files['/Documents/mystery.bin'];
  ok(bfile && bfile.type === 'file' && /^data:/.test(bfile.content) && bfile.origName === 'mystery.bin',
    'other binary file stored as type file with data URL');
  await scrap.locator('.clip-row').filter({ hasText: 'Q1 Budget.xlsx' }).first().click({ position: { x: 90, y: 10 } });
  await page.waitForTimeout(700);
  ok(await scrap.locator('#pane .sheet-grid-wrap').isVisible(), 'xlsx opens as a live editable sheet');
  const sheetFill = await scrap.evaluate(() => {
    const wrap = document.querySelector('#pane .sheet-grid-wrap').getBoundingClientRect();
    const body = document.querySelector('#paneBody');
    const br = body.getBoundingClientRect();
    return { wrapH: wrap.height, bodyH: br.height, wrapTop: wrap.top - br.top, wrapBottom: wrap.bottom };
  });
  ok(sheetFill.wrapH > sheetFill.bodyH * 0.6, 'sheet table fills the available pane height ' + JSON.stringify(sheetFill));
  ok(/Rooms/.test(await scrap.locator('#pane').textContent()) && /500/.test(await scrap.locator('#pane').textContent()),
    'sheet values and formulas computed');
  ok(/other sheet/.test(await scrap.locator('#pane').textContent()), 'pane note lists skipped workbook parts');
  await scrap.locator('#pane td[data-ref="B2"]').dblclick();
  await scrap.locator('#pane input.sheet-edit').fill('100');
  await scrap.locator('#pane input.sheet-edit').press('Enter');
  ok(await poll(async () => {
    const f = (await storeState(page)).files['/Documents/Q1 Budget.xlsx'];
    const doc = JSON.parse(f.content);
    return doc.cells && doc.cells.B2 && doc.cells.B2.v === '100' && doc.cells.B3 && doc.cells.B3.v === '=B2*2';
  }), 'sheet edit persists live');
  await scrap.locator('.clip-row').filter({ hasText: 'mystery.bin' }).first().click({ position: { x: 90, y: 10 } });
  await page.waitForTimeout(600);
  ok(await scrap.locator('#pane').getByRole('button', { name: 'Download' }).isVisible() &&
    /mystery\.bin/.test(await scrap.locator('#pane').textContent()) &&
    await scrap.locator('#pane textarea').isVisible(), 'type file pane has icon/name/size/type, Download and caption');
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function historyFileScenario({ open, ok }) {
  const store = makeStore([
    { id: 'f1', kind: 'file', label: 'notes.txt', text: '/Documents/notes.txt', added: now,
      origin: { type: 'file', path: '/Documents/notes.txt', name: 'notes.txt', size: 9, modified: now, computer: true } },
    { id: 'w1', kind: 'text', label: 'Web snippet', text: 'A sentence from a web page', added: now + 1,
      origin: { type: 'web', url: 'https://example.com/article', title: 'Example article' } }
  ]);
  store.files['/Documents/notes.txt'] = fileRecord('/Documents/notes.txt', 'text', 'note text', { scrapbook: [], smartFolders: [] });
  const page = await open({ 'airis.files.v1': store }, { hash: '#app/write' });
  const scrap = await frame(page, 'scrapbook');
  await poll(async () => /notes\.txt/.test(await scrap.locator('#scrapList').textContent()));
  await scrap.locator('#historyBtn').click();
  await page.waitForTimeout(400);
  ok(await scrap.locator('#historyHint').isVisible(), 'History shows its quiet hint line');
  const text = await scrap.locator('#scrapList').textContent();
  ok(/Copied from your computer; the browser does not tell us the folder/.test(text), 'computer file history line');
  ok(/https:\/\/example\.com\/article/.test(text) && await scrap.locator('.origin-open').isVisible(),
    'web origin line shows address with Open page link');
  ok((await scrap.locator('.origin-open').getAttribute('href')) === 'https://example.com/article', 'Open page href');
  const histGeom = await scrap.evaluate(() => {
    const rows = [...document.querySelectorAll('.clip-row')];
    const fileRow = rows.find((r) => r.getAttribute('data-clip-id') === 'f1');
    const webRow = rows.find((r) => r.getAttribute('data-clip-id') === 'w1');
    const measure = (row) => {
      const rr = row.getBoundingClientRect();
      const hr = row.querySelector('.clip-history-row');
      const ol = row.querySelector('.origin-line');
      const hrR = hr.getBoundingClientRect(), olR = ol.getBoundingClientRect();
      const title = row.querySelector('.clip-main').getBoundingClientRect();
      const btn = row.querySelector('.origin-file-btn, .origin-open');
      const btnR = btn ? btn.getBoundingClientRect() : null;
      return {
        rowW: rr.width, histW: hrR.width, originW: olR.width,
        underTitle: hrR.top >= title.bottom - 1,
        originTop: olR.top, buttonBottom: btnR ? btnR.bottom : 0, rowBottom: rr.bottom,
        buttonRight: btnR ? btnR.right : 0, rowRight: rr.right
      };
    };
    return { file: measure(fileRow), web: measure(webRow) };
  });
  ok(histGeom.file.histW >= histGeom.file.rowW - 2 && histGeom.file.originW >= histGeom.file.rowW * 0.7 &&
    histGeom.file.underTitle && histGeom.file.buttonRight <= histGeom.file.rowRight + 1 &&
    histGeom.web.histW >= histGeom.web.rowW - 2 && histGeom.web.originW >= histGeom.web.rowW * 0.7 &&
    histGeom.web.underTitle, 'history origin line and link/button span the full row width under the title ' +
    JSON.stringify(histGeom));
  await page.evaluate(() => window.airis.do('open', { id: 'filemanager' }));
  const fm = await frame(page, 'filemanager');
  await page.waitForTimeout(600);
  await scrap.locator('.clip-row[data-clip-id="f1"]').hover();
  ok(await poll(async () => {
    const row = fm.locator('tr[data-path="/Documents/notes.txt"]');
    return await row.count() && await row.evaluate((el) => el.classList.contains('selected'));
  }), 'hovering a local file source highlights it in an already-open File Manager');
  await page.evaluate(() => window.airis.do('close', { id: 'filemanager' }));
  await page.waitForTimeout(500);
  await scrap.locator('.clip-row[data-clip-id="f1"]').click({ position: { x: 90, y: 10 } });
  await page.waitForTimeout(700);
  ok(await scrap.locator('#pane').isHidden(), 'History click selects the source instead of opening the editor');
  const fm2 = await frame(page, 'filemanager');
  ok(await poll(async () => {
    const row = fm2.locator('tr[data-path="/Documents/notes.txt"]');
    return await row.count() && await row.evaluate((el) => el.classList.contains('selected'));
  }), 'clicking opens File Manager and highlights the file');
  const dock = await box(page, 'scrapbook');
  ok(dock && !dock.tucked && dock.vis === 'visible' && await page.evaluate(() =>
    document.querySelector('.window[data-app-id=scrapbook]')?.dataset.dockHost === 'write'),
    'dock stays with its document when File Manager opens');
  await scrap.locator('.clip-row[data-clip-id="f1"]').dblclick({ position: { x: 90, y: 10 } });
  await page.waitForTimeout(700);
  ok(await scrap.locator('#pane').isVisible(), 'double click opens the editor in History mode');
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function mapScenario({ open, ok }) {
  const clips = [
    { id: 'm1', kind: 'text', label: 'Gate', text: 'Brandenburg Gate, Pariser Platz, Berlin, 52.5163, 13.3777', added: now },
    { id: 'm2', kind: 'text', label: 'Adlon', text: 'Hotel Adlon, Unter den Linden 77, Berlin', added: now + 1 },
    { id: 'm3', kind: 'text', label: 'Mystery', text: 'Nowhere Mystery House, Unknown village', added: now + 2 }
  ];
  const mapFind = (q) => {
    if (/Adlon|Unter den Linden 77/.test(q)) {
      return { lat: 52.5166, lon: 13.3805, name: 'Hotel Adlon Kempinski, Berlin, Germany', type: 'hotel' };
    }
    return null;
  };
  const page = await open({ 'airis.files.v1': makeStore(clips) }, { hash: '#app/write', mapFind });
  const scrap = await frame(page, 'scrapbook');
  const write = await frame(page, 'write');
  await poll(async () => /Mystery/.test(await scrap.locator('#scrapList').textContent()));
  for (let i = 0; i < 3; i++) await scrap.locator('#scrapList .clip-item input[type=checkbox]').nth(i).check({ force: true });
  await scrap.locator('#scrapMoreBtn').click();
  await scrap.getByRole('button', { name: /^Map these/ }).last().click();
  const clip = await poll(async () =>
    (await storeState(page)).files['/Documents/a.wri'].scrapbook.find((x) => x.kind === 'artifact' && x.artifact?.type === 'map'));
  ok(clip && clip.artifact.points.length === 3, 'map artifact made');
  ok(await poll(async () => {
    const c = (await storeState(page)).files['/Documents/a.wri'].scrapbook.find((x) => x.kind === 'artifact' && x.artifact?.type === 'map');
    const p1 = c && c.artifact.points[1], p2 = c && c.artifact.points[2];
    return p1 && p1.by === 'lookup' && p1.found && p2 && p2.by === 'lookup' && p2.lat == null;
  }, 8000), 'lookups settle: found point located, unfound stays null');
  const settled = (await storeState(page)).files['/Documents/a.wri'].scrapbook.find((x) => x.id === clip.id);
  const p0 = settled.artifact.points[0], p1 = settled.artifact.points[1], p2 = settled.artifact.points[2];
  ok(p0.by === 'stated' && p0.lat === 52.5163 && p0.lon === 13.3777, 'stated coordinates kept with by stated');
  ok(p1.by === 'lookup' && Math.abs(p1.lat - 52.5166) < 1e-6 && p1.found === 'Hotel Adlon Kempinski, Berlin, Germany',
    'lookup point stores lat/lon/found and by lookup');
  ok(p2.lat === null && p2.lon === null && !p2.found && /not located/.test(settled.text || ''),
    'not found stays not located and is never faked');
  ok(page.mapCalls.some((c) => c.type === 'find') && page.mapCalls.some((c) => c.type === 'tile'),
    'lookup and tile requests went through /api/map');
  ok(await poll(async () => await scrap.locator('.map-board .map-tile').count() > 0), 'OSM tiles drawn under pins');
  ok(/OpenStreetMap/.test(await scrap.locator('.map-attrib').textContent()), 'OpenStreetMap attribution shown');
  ok(/looked up with OpenStreetMap/.test(await scrap.locator('.map-note').textContent()), 'map note names OpenStreetMap');
  ok(await scrap.locator('.map-table tbody tr').count() === 3, 'table row per point');
  const pinsInBoard = (target) => target.evaluate(() => {
    const board = document.querySelector('.map-board');
    if (!board) return [];
    const br = board.getBoundingClientRect();
    return [...board.querySelectorAll('.map-pin')]
      .filter((p) => getComputedStyle(p).display !== 'none')
      .map((p) => {
        const r = p.getBoundingClientRect();
        return {
          left: r.left, top: r.top, right: r.right, bottom: r.bottom,
          inside: r.left >= br.left - 1 && r.top >= br.top - 1 && r.right <= br.right + 1 && r.bottom <= br.bottom + 1
        };
      });
  });
  const pinsFit = await poll(async () => {
    const list = await pinsInBoard(scrap);
    return list.length === 2 && list.every((p) => p.inside) && list;
  });
  ok(pinsFit, 'every located pin is inside the board after lookups ' + JSON.stringify(await pinsInBoard(scrap)));
  const zoomPos = await scrap.evaluate(() => {
    const b = document.querySelector('.map-board').getBoundingClientRect();
    const z = document.querySelector('.map-zoom').getBoundingClientRect();
    const a = document.querySelector('.map-attrib').getBoundingClientRect();
    return { top: z.top - b.top, right: b.right - z.right, bottomGap: b.bottom - z.bottom, attribTop: a.top - b.top };
  });
  ok(zoomPos.top <= 12 && zoomPos.right <= 12 && zoomPos.bottomGap > 100,
    'map zoom buttons sit top right, clear of attribution ' + JSON.stringify(zoomPos));
  // Find again after an address edit
  const beforeCalls = page.mapCalls.filter((c) => c.type === 'find').length;
  const tr2 = scrap.locator('.map-table tbody tr[data-index="2"]');
  await tr2.locator('input[aria-label="Place address"]').fill('Unter den Linden 77, Berlin');
  await tr2.getByRole('button', { name: /Find again|Find/ }).click();
  ok(await poll(async () => {
    const c = (await storeState(page)).files['/Documents/a.wri'].scrapbook.find((x) => x.id === clip.id);
    return c.artifact.points[2].lat != null && /Hotel Adlon/.test(JSON.stringify(c.artifact.points[2]));
  }), 'Find again after address edit locates the point');
  ok(page.mapCalls.filter((c) => c.type === 'find').length > beforeCalls, 'Find again called /api/map/find');
  // Dragging a pin sets lat/lon by unproject
  const pin = scrap.locator('.map-pin[data-index="2"]');
  const pb = await pin.boundingBox();
  const beforePoint = (await storeState(page)).files['/Documents/a.wri'].scrapbook.find((x) => x.id === clip.id).artifact.points[2];
  await page.mouse.move(pb.x + pb.width / 2, pb.y + pb.height / 2);
  await page.mouse.down();
  await page.mouse.move(pb.x + pb.width / 2 + 35, pb.y + pb.height / 2 + 22, { steps: 5 });
  await page.mouse.up();
  ok(await poll(async () => {
    const c = (await storeState(page)).files['/Documents/a.wri'].scrapbook.find((x) => x.id === clip.id);
    const p = c.artifact.points[2];
    return Math.abs(p.lat - beforePoint.lat) > 1e-5 || Math.abs(p.lon - beforePoint.lon) > 1e-5;
  }), 'dragging a pin updates lat/lon by unproject');
  // Picture for insertion includes tiles/pins/attribution, 640x400 JPEG
  await scrap.locator('#pane').getByRole('button', { name: /Insert into document/ }).click();
  ok(await poll(() => write.evaluate(async () => {
    const img = document.querySelector('#editor img[src^="data:image/jpeg"]');
    if (!img) return false;
    if (!img.complete) await new Promise((r) => { img.onload = r; img.onerror = r; });
    return img.naturalWidth === 640 && img.naturalHeight === 400;
  })), 'map picture is a 640x400 JPEG inserted into the document');
  await shot(page, 'map-osm');
  // two hotels located one after the other, far apart: refit after each found point
  const farClips = [
    { id: 'fc1', kind: 'text', label: 'Hotel Alpha London', text: 'Hotel Alpha, 12 Strand Street, London', added: now },
    { id: 'fc2', kind: 'text', label: 'Hotel Gamma Berlin', text: 'Hotel Gamma, 9 Baker Street, Berlin', added: now + 1 }
  ];
  const farFind = (q) => /Alpha|Strand/.test(q)
    ? { lat: 51.5101, lon: -0.1197, name: 'Hotel Alpha, London', type: 'hotel' }
    : /Gamma|Baker/.test(q)
      ? { lat: 52.5205, lon: 13.3777, name: 'Hotel Gamma, Berlin', type: 'hotel' }
      : null;
  const pageFar = await open({ 'airis.files.v1': makeStore(farClips) }, { hash: '#app/write', mapFind: farFind });
  const scrapFar = await frame(pageFar, 'scrapbook');
  await poll(async () => /Hotel Alpha/.test(await scrapFar.locator('#scrapList').textContent()));
  for (let i = 0; i < 2; i++) await scrapFar.locator('#scrapList .clip-item input[type=checkbox]').nth(i).check({ force: true });
  await scrapFar.locator('#scrapMoreBtn').click();
  await scrapFar.getByRole('button', { name: /^Map these/ }).last().click();
  const bothFound = await poll(async () => {
    const c = (await storeState(pageFar)).files['/Documents/a.wri'].scrapbook.find((x) => x.kind === 'artifact' && x.artifact?.type === 'map');
    return c && c.artifact.points.length === 2 && c.artifact.points.every((p) => p.by === 'lookup' && p.lat != null) && c;
  }, 8000);
  ok(bothFound, 'two hotel lookups settle one after the other');
  const farPins = await poll(async () => {
    const list = await pinsInBoard(scrapFar);
    return list.length === 2 && list.every((p) => p.inside) && list;
  });
  ok(farPins, 'refit after the second hotel keeps both pins inside the board ' +
    JSON.stringify(await pinsInBoard(scrapFar)));
  // opening the saved map again fits all its pins
  await scrapFar.locator('#paneClose').click();
  await pageFar.waitForTimeout(400);
  await scrapFar.locator('.clip-row').last().click({ position: { x: 90, y: 10 } });
  ok(await poll(async () => await scrapFar.locator('#pane .map-board').isVisible()), 'saved map reopens in pane');
  const reopenedPins = await poll(async () => {
    const list = await pinsInBoard(scrapFar);
    return list.length === 2 && list.every((p) => p.inside) && list;
  });
  ok(reopenedPins, 'opening a saved map fits all pins inside the board ' +
    JSON.stringify(await pinsInBoard(scrapFar)));
  // fallback to schematic when tiles are unavailable
  const page2 = await open({ 'airis.files.v1': makeStore([clips[0]]) }, { hash: '#app/write', mapDown: true });
  const scrapB = await frame(page2, 'scrapbook');
  await poll(async () => /Gate/.test(await scrapB.locator('#scrapList').textContent()));
  await scrapB.locator('#scrapList .clip-item input[type=checkbox]').first().check({ force: true });
  await scrapB.locator('#scrapMoreBtn').click();
  await scrapB.getByRole('button', { name: /^Map these/ }).last().click();
  ok(await poll(async () => await scrapB.locator('.map-board.schematic').count() > 0 && await scrapB.locator('.map-tile').count() === 0),
    'tile failure falls back to the schematic board');
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function keptScenario({ open, ok }) {
  const store = makeStore([], 'write', null);
  store.launch = null;
  store['airis-os.scrapbook.v1'] = {
    open: {},
    drafts: { write: { scrapbook: [{ id: 'k1', kind: 'text', label: 'Kept clip', text: 'Kept clip text', added: now }], smartFolders: [] } }
  };
  const page = await open({ 'airis.files.v1': store, 'airis-os.scrapbook.v1': store['airis-os.scrapbook.v1'] }, { hash: '#app/write' });
  await frame(page, 'write');
  await poll(() => toggle(page, 'write').isVisible());
  if (/Show/.test(await toggle(page, 'write').textContent())) await toggle(page, 'write').click();
  const scrap = await frame(page, 'scrapbook');
  ok(await poll(async () => await scrap.locator('#keptNote').isVisible()) &&
    /Kept from a document you did not save/.test(await scrap.locator('#keptNote').textContent()),
    'kept draft shows one line with Clear');
  ok(await poll(async () => /Kept clip/.test(await scrap.locator('#scrapList').textContent())), 'kept clip is listed');
  await scrap.locator('#keptClear').click();
  ok(await poll(async () => !/Kept clip/.test(await scrap.locator('#scrapList').textContent())), 'Clear removes the kept draft');
  ok(await scrap.locator('#keptUndo').isVisible(), 'Undo is offered after Clear');
  ok(await poll(async () => {
    const prefs = JSON.parse(await page.evaluate(() => localStorage.getItem('airis-os.scrapbook.v1')) || '{}');
    return !prefs.drafts || !prefs.drafts.write;
  }), 'Clear removes the stored draft');
  await scrap.locator('#keptUndo').click();
  ok(await poll(async () => /Kept clip/.test(await scrap.locator('#scrapList').textContent())), 'Undo brings the kept clip back');
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function autoGroupScenario({ open, ok }) {
  const berlin = [
    'Hotel Adlon Kempinski, Unter den Linden 77, Berlin, from €250 a night',
    'Hotel Oderberger, Oderberger Straße 57, Berlin, from €120 a night',
    'Motel One Alexanderplatz, Alexanderstraße 5, Berlin, from €90 a night',
    'Casa Camper Berlin, Weinmeisterstraße 1, Berlin, from €180 a night'
  ].map((t, i) => ({ id: 'b' + i, kind: 'text', label: t.slice(0, 26), text: t, added: now + i }));
  const page = await open({ 'airis.files.v1': makeStore(berlin) }, { hash: '#app/write' });
  await page.route('**/api/free/chat', (route) => route.fulfill({
    status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'free tier not configured' })
  }));
  const scrap = await frame(page, 'scrapbook');
  await poll(async () => /Hotel Adlon/.test(await scrap.locator('#scrapList').textContent()));
  await scrap.locator('#scrapMoreBtn').click();
  await scrap.locator('#scrapSuggest').click();
  const folder = await poll(async () => {
    const f = (await storeState(page)).files['/Documents/a.wri'];
    const hit = (f.smartFolders || []).find((x) => x.name === 'Hotels');
    return hit && hit.ids && hit.ids.length === 4 && hit;
  }, 15000);
  ok(folder && folder.source === 'keyword' && folder.ids.length === 4,
    'autoGroup no-model fallback groups Berlin hotel clips into Hotels ' +
    JSON.stringify(((await storeState(page)).files['/Documents/a.wri'].smartFolders || []).map((x) => [x.name, x.source, x.ids.length])));
  ok(await poll(async () => {
    const f = (await storeState(page)).files['/Documents/a.wri'];
    return (f.scrapbook || []).every((c) => !c.folder);
  }), 'autoGroup does not set human folders');
  ok(!page.errs.length, 'no page errors ' + page.errs.slice(0, 3));
}

async function runScenario(name, fn) {
  const lines = [];
  const contexts = [];
  const ok = (cond, message) => {
    if (cond) passes++; else fails++;
    lines.push((cond ? '  ok   ' : '  FAIL ') + message);
    return cond;
  };
  const open = async (store = {}, opts = {}) => {
    const context = await browser.newContext({
      viewport: { width: opts.w || 1440, height: opts.h || 900 }
    });
    contexts.push(context);
    const page = await context.newPage();
    page.setDefaultTimeout(TIMEOUT);
    page.setDefaultNavigationTimeout(TIMEOUT);
    page.errs = [];
    page.on('pageerror', (e) => page.errs.push(e.message));
    page.mapCalls = [];
    const mapFind = opts.mapFind || (() => null);
    const mapTile = opts.mapTile || (() => TINY_TILE);
    const mapDown = !!opts.mapDown;
    await page.route('**/api/map/find/**', async (route) => {
      const url = route.request().url();
      const raw = url.split('/api/map/find/')[1] || '';
      let q = raw;
      try { q = decodeURIComponent(raw); } catch (e) {}
      page.mapCalls.push({ type: 'find', q, at: Date.now() });
      let found = null;
      try { found = await mapFind(q, page.mapCalls); } catch (e) { found = null; }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ found: found || null }) });
    });
    await page.route('**/api/map/tile/**', async (route) => {
      const url = route.request().url();
      page.mapCalls.push({ type: 'tile', url, at: Date.now() });
      if (mapDown) return route.fulfill({ status: 502, contentType: 'application/json', body: JSON.stringify({ error: 'map down' }) });
      let data = typeof mapTile === 'function' ? await mapTile(url) : mapTile;
      if (data && typeof data === 'object' && data.data) data = data.data;
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ data: data || TINY_TILE }) });
    });
    await page.goto(base + '/privacy', { waitUntil: 'load' });
    await page.evaluate((ls) => {
      for (const k in ls) localStorage.setItem(k, JSON.stringify(ls[k]));
    }, store);
    await page.goto(base + '/' + (opts.hash || ''), { waitUntil: 'load' });
    await page.waitForTimeout(300);
    await page.waitForFunction(() =>
      document.querySelector('#programs-win')?.getAttribute('data-slope') != null,
      null, { timeout: TIMEOUT });
    return page;
  };
  let timer;
  try {
    await Promise.race([
      fn({ open, ok }),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('scenario timeout')), SCENARIO_TIMEOUT);
      })
    ]);
  } catch (error) {
    ok(false, 'threw ' + String(error && error.message || error).slice(0, 400));
  } finally {
    clearTimeout(timer);
    for (const context of contexts) {
      try { await context.close(); } catch (e) {}
    }
  }
  return '[' + name + ']\n' + lines.join('\n');
}

let browser;
try {
  browser = await playwright.default.chromium.launch(
    process.env.CHROME ? { executablePath: process.env.CHROME } : {});
  const scenarios = [
    ['write', writeScenario],
    ['hotels', hotelsScenario],
    ['notepad', notepadScenario],
    ['fm', fileManagerScenario],
    ['sizes', sizesScenario],
    ['min', minScenario],
    ['unsaved', unsavedScenario],
    ['shared', sharedScenario],
    ['add', addScenario],
    ['behind', behindScenario],
    ['notepadDrag', notepadDragScenario],
    ['phone', phoneScenario],
    ['popover', popoverScenario],
    ['itemSplit', itemSplitScenario],
    ['xlsx', xlsxScenario],
    ['historyFile', historyFileScenario],
    ['map', mapScenario],
    ['kept', keptScenario],
    ['autoGroup', autoGroupScenario]
  ];
  if (process.env.AI === '1') scenarios.push(['ai', aiScenario]);
  const output = [];
  for (let i = 0; i < scenarios.length; i += 6) {
    const batch = scenarios.slice(i, i + 6);
    output.push(...await Promise.all(batch.map(([name, fn]) => runScenario(name, fn))));
  }
  console.log(output.sort().join('\n'));
} catch (error) {
  fails++;
  console.log('FAIL browser check error: ' + (error && error.stack || error));
} finally {
  if (browser) {
    try { await browser.close(); } catch (error) {
      fails++;
      console.log('FAIL browser close error: ' + error);
    }
  }
}
console.log(`${passes} passed, ${fails} failed`);
if (fails) process.exitCode = 1;
