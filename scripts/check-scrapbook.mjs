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

const TIMEOUT = 8000;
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

  // editor pane
  await scrap.locator('#scrapList').getByText('museum', { exact: false }).first().click();
  const { h: writeBox, d: dockBox } = await settledBoxes(page, 'write');
  ok(await scrap.locator('#pane').isVisible(), '(h) editor pane open');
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
  ok(await poll(() => write.evaluate(() => !!document.querySelector('#editor img[src^="data:image/png"]'))),
    '(E) map inserted in document');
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
  await scrap.locator('#dlgBody input, #dlgBody textarea').first().fill('Write one sentence describing this place');
  await scrap.locator('#dlgActions .primary').click();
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
  for (const [w, h] of [[1280, 720], [1024, 700], [800, 600]]) {
    const page = await open({ 'airis.files.v1': makeStore(hotels) }, { hash: '#app/write', w, h });
    ok(await poll(async () => {
      const d = await box(page, 'scrapbook');
      return d && !d.tucked;
    }), w + ' dock shown');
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
    ['phone', phoneScenario]
  ];
  if (process.env.AI === '1') scenarios.push(['ai', aiScenario]);
  const output = await Promise.all(scenarios.map(([name, fn]) => runScenario(name, fn)));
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
