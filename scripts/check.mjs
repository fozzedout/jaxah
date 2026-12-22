#!/usr/bin/env node
// Contract checker: proves the repo obeys airis.contract.json. No dependencies.
//   node scripts/check.mjs                         offline checks
//   node scripts/check.mjs --live http://localhost:8788   + live URL/API checks
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const exists = (f) => { try { return fs.statSync(path.join(root, f)).isFile(); } catch { return false; } };
let fails = 0, passes = 0;
const ok = (cond, what) => { if (cond) passes++; else { fails++; console.log('FAIL ' + what); } return cond; };

const C = JSON.parse(read('airis.contract.json'));
const M = JSON.parse(read('manifest.json'));

// ── manifest entries vs contract.appEntry (same rules shell.js validateEntry applies)
const isLocal = (u) => typeof u === 'string' && u && !/^[a-z][a-z0-9+.-]*:/i.test(u) && u[0] !== '/' && !u.split(/[/?#]/).includes('..');
function validate(e) {
  const spec = C.appEntry, errs = [];
  for (const k of spec.required) if (e[k] === undefined || e[k] === '') errs.push('missing ' + k);
  for (const [k, f] of Object.entries(spec.fields)) {
    const v = e[k]; if (v === undefined) continue;
    const t = Array.isArray(v) ? 'array' : typeof v;
    if (t !== f.type) { errs.push(`${k} must be ${f.type}`); continue; }
    if (f.enum && !f.enum.includes(v)) errs.push(`${k} not in ${f.enum}`);
    if (f.pattern && !new RegExp(f.pattern).test(v)) errs.push(`${k} !~ ${f.pattern}`);
    if (f.items?.enum) for (const x of v) if (!f.items.enum.includes(x)) errs.push(`${k}: unknown ${x}`);
  }
  for (const k of Object.keys(e)) if (!spec.fields[k]) errs.push('unknown field ' + k);
  if (typeof e.url === 'string' && !isLocal(e.url) && !/^https:\/\//.test(e.url)) errs.push('url must be root-relative or https');
  if (e.install === 'code' && (!isLocal(e.url) || !/\.html$/.test(e.url) || e.launch === 'standalone')) errs.push("install:'code' needs local .html + launch auto");
  return errs;
}
ok(Array.isArray(M.apps) && M.apps.length > 0, 'manifest.apps is a non-empty array');
const ids = new Set();
for (const e of M.apps) {
  const errs = validate(e);
  ok(!errs.length, `manifest ${e.id}: ${errs.join('; ')}`);
  ok(!ids.has(e.id), `manifest ${e.id}: duplicate id`); ids.add(e.id);
  if (isLocal(e.url)) ok(exists(e.url.split(/[?#]/)[0]), `manifest ${e.id}: file ${e.url} exists`);
  if (e.install === 'code' && exists(e.url)) {
    const html = read(e.url);
    ok(!/<script[^>]+src=/i.test(html) && !/<link[^>]+rel=["']?stylesheet/i.test(html), `${e.url}: code app is self-contained (no external script/style)`);
  }
}
// Sheet engine inlined verbatim: every apps/*.html carrying the begin marker must match lib/sheet-engine.js;
// apps/sheet.html, apps/write.html and apps/scrapbook.html are required to have it.
{
  const engine = read('lib/sheet-engine.js').trim();
  const begin = '/* sheet-engine:begin (generated from lib/sheet-engine.js by scripts/sync-sheet-engine.mjs; do not edit) */';
  const end = '/* sheet-engine:end */';
  const appDir = path.join(root, 'apps');
  const names = fs.readdirSync(appDir).filter((n) => n.endsWith('.html')).sort();
  const required = ['sheet.html', 'write.html', 'scrapbook.html'];
  for (const r of required) ok(names.includes(r), `apps/${r} exists`);
  for (const name of names) {
    if (required.indexOf(name) === -1) {
      const html = read('apps/' + name);
      if (!html.includes(begin)) continue;
    }
    const html = read('apps/' + name);
    const b = html.indexOf(begin);
    const e = b >= 0 ? html.indexOf(end, b + begin.length) : -1;
    ok(b >= 0 && e > b, `apps/${name}: has the sheet-engine marker block`);
    const inlined = (b >= 0 && e > b) ? html.slice(b + begin.length, e).trim() : null;
    ok(inlined === engine, `apps/${name}: inlined sheet engine equals lib/sheet-engine.js`);
  }
}
// Scrap folder helpers inlined verbatim: apps/write.html and apps/scrapbook.html are required to carry the marker block;
// any apps/*.html carrying the begin marker must match lib/scrap-folders.js.
{
  const source = read('lib/scrap-folders.js').trim();
  const begin = '/* scrap-folders:begin (generated from lib/scrap-folders.js by scripts/sync-sheet-engine.mjs; do not edit) */';
  const end = '/* scrap-folders:end */';
  const appDir = path.join(root, 'apps');
  const names = fs.readdirSync(appDir).filter((n) => n.endsWith('.html')).sort();
  const required = ['write.html', 'scrapbook.html'];
  for (const r of required) ok(names.includes(r), `apps/${r} exists`);
  for (const name of names) {
    if (required.indexOf(name) === -1) {
      const html = read('apps/' + name);
      if (!html.includes(begin)) continue;
    }
    const html = read('apps/' + name);
    const b = html.indexOf(begin);
    const e = b >= 0 ? html.indexOf(end, b + begin.length) : -1;
    ok(b >= 0 && e > b, `apps/${name}: has the scrap-folders marker block`);
    const inlined = (b >= 0 && e > b) ? html.slice(b + begin.length, e).trim() : null;
    ok(inlined === source, `apps/${name}: inlined scrap folders equals lib/scrap-folders.js`);
  }
}
// Scrap items helpers inlined verbatim: apps/scrapbook.html is required to carry the marker block;
// any apps/*.html carrying the begin marker must match lib/scrap-items.js.
{
  const source = read('lib/scrap-items.js').trim();
  const begin = '/* scrap-items:begin (generated from lib/scrap-items.js by scripts/sync-sheet-engine.mjs; do not edit) */';
  const end = '/* scrap-items:end */';
  const appDir = path.join(root, 'apps');
  const names = fs.readdirSync(appDir).filter((n) => n.endsWith('.html')).sort();
  const required = ['scrapbook.html'];
  for (const r of required) ok(names.includes(r), `apps/${r} exists`);
  for (const name of names) {
    if (required.indexOf(name) === -1) {
      const html = read('apps/' + name);
      if (!html.includes(begin)) continue;
    }
    const html = read('apps/' + name);
    const b = html.indexOf(begin);
    const e = b >= 0 ? html.indexOf(end, b + begin.length) : -1;
    ok(b >= 0 && e > b, `apps/${name}: has the scrap-items marker block`);
    const inlined = (b >= 0 && e > b) ? html.slice(b + begin.length, e).trim() : null;
    ok(inlined === source, `apps/${name}: inlined scrap items equals lib/scrap-items.js`);
  }
}
// Airis drag helper inlined verbatim: apps/write.html, notepad.html, filemanager.html and scrapbook.html are required to carry the marker block;
// any apps/*.html carrying the begin marker must match lib/airis-drag.js.
{
  const source = read('lib/airis-drag.js').trim();
  const begin = '/* airis-drag:begin (generated from lib/airis-drag.js by scripts/sync-sheet-engine.mjs; do not edit) */';
  const end = '/* airis-drag:end */';
  const appDir = path.join(root, 'apps');
  const names = fs.readdirSync(appDir).filter((n) => n.endsWith('.html')).sort();
  const required = ['write.html', 'notepad.html', 'filemanager.html', 'scrapbook.html'];
  for (const r of required) ok(names.includes(r), `apps/${r} exists`);
  for (const name of names) {
    if (required.indexOf(name) === -1) {
      const html = read('apps/' + name);
      if (!html.includes(begin)) continue;
    }
    const html = read('apps/' + name);
    const b = html.indexOf(begin);
    const e = b >= 0 ? html.indexOf(end, b + begin.length) : -1;
    ok(b >= 0 && e > b, `apps/${name}: has the airis-drag marker block`);
    const inlined = (b >= 0 && e > b) ? html.slice(b + begin.length, e).trim() : null;
    ok(inlined === source, `apps/${name}: inlined airis drag equals lib/airis-drag.js`);
  }
}
// Human folders belong to the human: no app code outside the generated helper block may write clip.folder.
{
  const begin = '/* scrap-folders:begin (generated from lib/scrap-folders.js by scripts/sync-sheet-engine.mjs; do not edit) */';
  const end = '/* scrap-folders:end */';
  for (const name of ['write.html', 'scrapbook.html']) {
    const html = read('apps/' + name);
    let stripped = html;
    for (;;) {
      const b = stripped.indexOf(begin);
      if (b < 0) break;
      const e = stripped.indexOf(end, b + begin.length);
      stripped = e < 0 ? stripped.slice(0, b) : stripped.slice(0, b) + stripped.slice(e + end.length);
    }
    ok(
      !/\.folder\s*=(?!=)/.test(stripped) && !/delete\s+[\w.$\[\]'"]+\.folder\b/.test(stripped),
      `apps/${name}: only ScrapFolders.assignHumanFolder writes clip.folder`
    );
  }
}
// ── example document app ships the worked example (offline)
{
  const example = read('apps/example.html');
  const exampleEntry = M.apps.find((a) => a.id === 'example');
  ok(example.includes('/Documents/Examples/Wigan railway mileage.sheet'), 'apps/example.html contains the example sheet path');
  ok(/<figure\b[^>]*class=["'][^"']*\bsheet-embed\b[^"']*["'][^>]*data-sheet=["']\/Documents\/Examples\/Wigan railway mileage\.sheet["']/.test(example), 'apps/example.html embeds a sheet-embed figure with data-sheet for the example sheet');
  const citedClips = (example.match(/<blockquote\b[^>]*class=["'][^"']*\bclip\b[^"']*["'][^>]*cite=["'][^"']*en\.wikipedia\.org[^"']*["']/g) || []).length;
  ok(citedClips >= 2, `apps/example.html has at least two blockquote.clip quotes cited to en.wikipedia.org (${citedClips})`);
  ok(/<img\b[^>]*src=["']data:image\/jpeg;base64,/.test(example), 'apps/example.html embeds a data:image/jpeg image');
  ok(/<table\b[^>]*class=["'][^"']*\bdoc-table\b[^"']*["']/.test(example), 'apps/example.html embeds a doc-table');
  ok(!!exampleEntry && Array.isArray(exampleEntry.capabilities) && exampleEntry.capabilities.includes('files') && exampleEntry.capabilities.includes('actions'), 'manifest example entry has capabilities files and actions');
}
// ── ideas app: static folder-management canvass (offline). 12 Codex + 8 agy + 1 Airis cards, both Codex tables,
// build-first picks marked, every card shows its "What breaks it", no script beyond theme, no network.
{
  const ideas = exists('apps/ideas.html') ? read('apps/ideas.html') : '';
  const ideasEntry = M.apps.find((a) => a.id === 'ideas');
  ok(!!ideasEntry && ideasEntry.url === 'apps/ideas.html' && ideasEntry.preinstalled === true, 'manifest ideas entry is preinstalled at apps/ideas.html (reachable at #app/ideas)');
  ok(!!ideasEntry && !(ideasEntry.capabilities || []).length, 'manifest ideas entry asks for no capabilities');
  const cardIds = (m) => new Set((ideas.match(new RegExp('\\bid=["\']' + m + '-(\\d+)["\']', 'g')) || []));
  ok(cardIds('codex').size === 12, `apps/ideas.html has 12 Codex cards (${cardIds('codex').size})`);
  ok(cardIds('agy').size === 8, `apps/ideas.html has 8 agy cards (${cardIds('agy').size})`);
  ok(cardIds('airis').size === 1, `apps/ideas.html has 1 Airis card (${cardIds('airis').size})`);
  ok((ideas.match(/<table\b/g) || []).length >= 2 && (ideas.match(/<thead\b/g) || []).length >= 2, 'apps/ideas.html renders the two Codex tables as tables');
  ok((ideas.match(/What breaks it/g) || []).length >= 20, 'apps/ideas.html shows "What breaks it" on every Codex and agy card');
  ok(/\bBuild first\b/.test(ideas), 'apps/ideas.html marks the build-first picks');
  ok(ideas.includes('29/30 at yes/no') && ideas.includes('Provenance rides with each clip'), "apps/ideas.html carries Airis's pick verbatim");
  ok(!/\bfetch\s*\(|XMLHttpRequest|postMessage\s*\(/.test(ideas), 'apps/ideas.html is static (no fetch, no bridge calls)');
  ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(ideas), 'apps/ideas.html has no emoji');
}
// ── scrapbook-ideas app: graded A/B/C Writer + Scrapbook page with both screenshots (offline, static).
// 8 grade-A cards (a-1..a-8), 7 B/C items (bc-1..bc-7), desktop/phone/owner sections, no network, no emoji.
{
  const sb = exists('apps/scrapbook-ideas.html') ? read('apps/scrapbook-ideas.html') : '';
  const sbEntry = M.apps.find((a) => a.id === 'scrapbook-ideas');
  ok(!!sbEntry && sbEntry.url === 'apps/scrapbook-ideas.html' && sbEntry.preinstalled === true, 'manifest scrapbook-ideas entry is preinstalled at apps/scrapbook-ideas.html');
  ok(!!sbEntry && !(sbEntry.capabilities || []).length, 'manifest scrapbook-ideas entry asks for no capabilities');
  for (const shot of ['write-scrapbook-busy-desktop-1440x900.png', 'write-scrapbook-busy-phone-390x844.png']) {
    ok(sb.includes(`/assets/ideas/${shot}`), `apps/scrapbook-ideas.html references /assets/ideas/${shot}`);
    ok(exists(`assets/ideas/${shot}`), `assets/ideas/${shot} exists`);
  }
  const aIds = new Set(sb.match(/\bid=["']a-(\d+)["']/g) || []);
  ok(aIds.size === 8, `apps/scrapbook-ideas.html has 8 grade-A cards (${aIds.size})`);
  for (let i = 1; i <= 8; i++) ok(new RegExp(`\\bid=["']a-${i}["']`).test(sb), `apps/scrapbook-ideas.html has grade-A card a-${i}`);
  const bcIds = new Set(sb.match(/\bid=["']bc-(\d+)["']/g) || []);
  ok(bcIds.size >= 7, `apps/scrapbook-ideas.html has at least 7 B/C items (${bcIds.size})`);
  ok(/\bid=["']desktop["']/.test(sb) && /\bid=["']phone["']/.test(sb), 'apps/scrapbook-ideas.html has both desktop and phone sections');
  ok(sb.includes('about 1.5 of 56 clips'), 'apps/scrapbook-ideas.html states the measured problem (about 1.5 of 56 clips)');
  ok(!/\bfetch\s*\(|XMLHttpRequest|postMessage\s*\(/.test(sb), 'apps/scrapbook-ideas.html is static (no fetch, no bridge calls)');
  ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test(sb.replace(/✓/g, '')), 'apps/scrapbook-ideas.html has no emoji (✓ allowed)');
}
const session = M.apps.find((a) => a.id === 'session');
ok(session && Array.isArray(session.settings?.presets) && session.settings.presets.length >= 2, 'session has data presets');
for (const p of session?.settings?.presets || []) {
  for (const k of ['id', 'label', 'baseUrl']) ok(typeof p[k] === 'string', `preset ${p.id}: ${k}`);
  ok(!('model' in p), `preset ${p.id}: carries no model (there is no default model)`);
  ok(!Object.keys(p.headers || {}).some((h) => /^authorization$/i.test(h)), `preset ${p.id}: no Authorization in headers`);
  // contract.sessionPreset.hint: shown in the strip, so it must not leak a URL, host or path
  ok(!('hint' in p) || (typeof p.hint === 'string' && !/:\/\/|\/|\b[a-z0-9-]+\.[a-z]{2,}\b/i.test(p.hint)), `preset ${p.id}: hint has no URL/host/path`);
  // contract.sessionPreset.transport (+ .why: opencode answers no CORS preflight, OpenRouter does)
  if (!ok(p.transport === 'proxy' || p.transport === 'direct', `preset ${p.id}: transport is proxy|direct`)) continue;
  if (p.transport === 'proxy') {
    const name = (/^\/api\/([a-z0-9-]+)$/.exec(p.baseUrl) || [])[1];
    const up = name && Object.prototype.hasOwnProperty.call(C.worker.upstreams, name) ? C.worker.upstreams[name] : null;
    ok(up, `preset ${p.id}: proxy baseUrl ${p.baseUrl} is /api/<a worker.upstreams key>`);
    ok(p.editable === false, `preset ${p.id}: proxy is not editable`);
    ok(up && p.upstream === up.base, `preset ${p.id}: upstream ${p.upstream} equals worker.upstreams.${name}.base`);
  } else {
    ok(/^https?:\/\/[^/]/.test(p.baseUrl), `preset ${p.id}: direct baseUrl is an absolute http(s) URL`);
    ok(typeof p.editable === 'boolean', `preset ${p.id}: direct editable is a boolean`);
    ok(!('upstream' in p), `preset ${p.id}: direct has no upstream field`);
  }
}
{ // the strip renders no provider URL: only p.hint, and the Base URL box only for the editable custom preset
  const src = read('apps/session.html');
  ok(!/p\.upstream|p\.note|via\.title/.test(src), 'session.html strip never renders upstream/note/title URLs');
}
for (const id of Object.keys(C.sessionPreset.why).filter((k) => k !== 'doc')) ok(session?.settings?.presets?.some((p) => p.id === id), `contract sessionPreset.why.${id} names a real preset`);

// ── offline URL resolution (file or redirect -> file), as the Worker would
function redirect(p) {
  for (const r of C.worker.redirects) {
    if (r.from === p) return r.to;
    if (r.fromPrefix && p.startsWith(r.fromPrefix)) return r.toPrefix + p.slice(r.fromPrefix.length);
  }
  return null;
}
function resolvesOffline(u) {
  let p = new URL(u, 'http://x').pathname;
  for (let hop = 0; hop < 3; hop++) {
    const f = p.endsWith('/') ? p.slice(1) + 'index.html' : p.slice(1);
    if (exists(f || 'index.html')) return true;
    const to = redirect(p); if (!to) return false; p = to;
  }
  return false;
}
for (const u of C.tests.legacyUrls) ok(resolvesOffline(u), `legacy URL ${u} resolves (offline)`);
for (const e of M.apps) for (const u of e.legacyUrls || []) ok(C.tests.legacyUrls.includes(u), `${e.id}: legacy URL ${u} is listed in contract tests.legacyUrls`);

// ── CSP, sandbox, worker config, code obeys registry
const idx = read('index.html');
for (const page of ['about.html', 'privacy.html']) {
  const present = exists(page);
  ok(present, `${page} exists`);
  const html = present ? read(page) : '';
  ok(!/<script/i.test(html), `${page} has no script`);
  ok(/<meta\s+http-equiv="Content-Security-Policy"\s+content="default-src 'none'/i.test(html), `${page} has a strict CSP`);
}
const aboutPage = exists('about.html') ? read('about.html') : '';
const privacyPage = exists('privacy.html') ? read('privacy.html') : '';
ok(/href="\/"/.test(aboutPage) && /href="\/privacy"/.test(aboutPage), 'about links to the shell and privacy');
ok(/diagnostic/i.test(privacyPage) && /href="https:\/\/github\.com\/fozzedout\/jaxah\/issues"/.test(privacyPage), 'privacy mentions diagnostics and links to issues');
const hint = idx.match(/<div\s+id="term-hint"[^>]*>([\s\S]*?)<\/div>/i)?.[1] || '';
ok(/href="\/about"/.test(hint) && /href="\/privacy"/.test(hint), 'terminal hint links to about and privacy');
ok(M.apps.some((a) => a.id === 'about' && a.install === 'link' && a.url === 'about.html' && a.launch !== 'standalone'), 'manifest has framed About link');
const csp = (idx.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/) || [])[1];
ok(csp === C.csp.shell, 'index.html CSP equals contract.csp.shell');
const runExists = exists('run.html');
ok(runExists, 'run.html exists');
const runner = runExists ? read('run.html') : '';
const runCsp = (runner.match(/http-equiv="Content-Security-Policy" content="([^"]*)"/) || [])[1];
ok(runCsp === C.csp.run, 'run.html CSP equals contract.csp.run');
const scriptSrc = C.csp.shell.split(';').map((directive) => directive.trim()).find((directive) => /^script-src(?:\s|$)/.test(directive));
ok(!!scriptSrc && !scriptSrc.split(/\s+/).includes("'unsafe-inline'"), 'shell script-src has no unsafe-inline');
ok(runner.includes("self.origin !== 'null'"), 'run.html refuses a non-opaque origin');
ok(exists('lib/drag-carry.js'), 'lib/drag-carry.js exists');
ok(/<script src="\/lib\/drag-carry\.js"/.test(runner), 'run.html loads lib/drag-carry.js');
ok(runner.indexOf('AirisCarry.install') > runner.indexOf('document.open()'), 'run.html installs AirisCarry after document.open()');
for (const bad of C.sandbox.never) ok(!C.sandbox.iframe.split(/\s+/).includes(bad), `sandbox does not grant ${bad}`);
const shell = read('shell.js');
ok(!shell.includes('srcdoc'), 'shell.js never uses srcdoc');
ok(shell.includes("'/run'"), 'shell.js frames code apps through /run');
ok(/setAttribute\('sandbox', CONTRACT\.sandbox\.iframe\)/.test(shell), 'shell.js takes the sandbox attribute from the contract');
ok(!/allow-same-origin['"]/.test(shell), 'shell.js never sets allow-same-origin');
for (const op of Object.keys(C.bridge.ops)) ok(shell.includes(`'${op}'`), `bridge op ${op} implemented in shell.js`);
for (const [op, cap] of Object.entries({ 'app.publish': null, 'app.selection': null, 'app.state': 'actions', 'app.act': 'actions', 'app.reply': null })) {
  ok(Object.hasOwn(C.bridge.ops, op) && C.bridge.ops[op].cap === cap, `bridge ${op} exists with cap ${cap}`);
}
ok(C.bridge.event.event.split(/\s*\|\s*/).includes('act'), 'bridge events include act');
ok(read('apps/todo.html').includes('app.publish'), 'todo publishes app state');
for (const a of Object.keys(C.actions.list)) ok(new RegExp(`(^|\\s|')${a}'?: function`, 'm').test(shell), `action ${a} implemented in shell.js`);
const wr = JSON.parse(read('wrangler.jsonc').replace(/^\s*\/\/.*$/gm, '').replace(/,(\s*[}\]])/g, '$1'));
ok(wr.main === C.worker.entry, 'wrangler main = contract.worker.entry');
ok(wr.assets?.directory === '.', 'wrangler assets.directory is the repo root');
ok(JSON.stringify(wr.assets?.run_worker_first) === JSON.stringify(C.worker.runWorkerFirst), 'run_worker_first matches contract');
ok(!['kv_namespaces', 'd1_databases', 'r2_buckets'].some((k) => k in wr), 'worker has no KV / D1 / R2 bindings');
ok(JSON.stringify(wr.durable_objects?.bindings || []) === JSON.stringify([{ name: C.worker.free.binding, class_name: C.worker.free.className }]), 'the only Durable Object is the free queue (contract.worker.free)');
ok((wr.migrations || []).some((m) => (m.new_sqlite_classes || []).includes(C.worker.free.className)), 'free queue class has a SQLite migration');
ok(new RegExp('export \\{ ' + C.worker.free.className + ' \\} from').test(read('worker.js')), 'worker.js exports the free queue class');
ok(/import contract from '\.\/airis\.contract\.json'/.test(read('worker.js')), 'worker.js reads the contract');
ok(/<script src="\.\/lib\/dock\.js" defer><\/script>[\s\S]*<script src="\.\/shell\.js" defer><\/script>/.test(idx), 'index.html loads lib/dock.js before shell.js');
ok(exists('terminal.js') && !/fetch\(|manifest\.json|airis\.contract/.test(read('terminal.js')), 'terminal.js has no network/manifest/contract dependency');

// ── Workers asset limit (25 MiB per file)
const ignore = read('.assetsignore').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
ok(!ignore.some((p) => p === 'lib' || p === 'lib/drag-carry.js' || p === 'lib/*.js' || p === 'lib/*'), 'lib/drag-carry.js is a served asset (not in .assetsignore)');
(function walk(dir) {
  for (const n of fs.readdirSync(path.join(root, dir))) {
    const rel = dir ? dir + '/' + n : n;
    if (ignore.some((p) => rel === p || rel.startsWith(p + '/'))) continue;
    const st = fs.statSync(path.join(root, rel));
    if (st.isDirectory()) walk(rel);
    else ok(st.size <= 25 * 1024 * 1024, `${rel} is under the 25 MiB asset limit (${st.size})`);
  }
})('');

// ── live checks
const live = process.argv.indexOf('--live');
if (live !== -1) {
  const base = (process.argv[live + 1] || 'http://localhost:8788').replace(/\/$/, '');
  const runResponse = await fetch(base + '/run');
  ok(runResponse.status === 200 && /^text\/html(?:\s*;|$)/i.test(runResponse.headers.get('content-type') || ''), 'live /run serves the runner');
  await runResponse.arrayBuffer().catch(() => {});
  for (const u of C.tests.legacyUrls) {
    let res, url = base + u, hops = 0;
    for (; hops < 4; hops++) {
      res = await fetch(url, { redirect: 'manual' });
      if (res.status >= 300 && res.status < 400 && res.headers.get('location')) { url = new URL(res.headers.get('location'), url).toString(); continue; }
      break;
    }
    ok(res.status === 200, `live ${u} -> ${res.status} (after ${hops} redirect(s), at ${url.replace(base, '')})`);
    await res.arrayBuffer().catch(() => {});
  }
  for (const t of C.tests.apiMustRefuse) {
    const headers = { 'content-type': 'application/json' };
    if (t.origin) headers.origin = t.origin;
    // raw path (no client-side normalisation) via http module would be stricter; fetch normalises ../
    const res = await fetch(base + t.path, { method: t.method, headers, body: t.method === 'GET' ? undefined : '{}', redirect: 'manual' });
    ok(res.status === t.status, `live ${t.method} ${t.path}${t.origin ? ' (Origin ' + t.origin + ')' : ''} -> ${res.status}, want ${t.status}`);
    await res.arrayBuffer().catch(() => {});
  }
  const r = await fetch(base + '/airis.contract.json'); ok(r.ok, 'live contract is served at /airis.contract.json');
  for (const u of ['/site.webmanifest', '/assets/icons/icon-192.png']) {
    const asset = await fetch(base + u); ok(asset.ok, `live ${u} is served (${asset.status})`);
    await asset.arrayBuffer().catch(() => {});
  }
  for (const hidden of ['/worker.js', '/lib/router.js', '/wrangler.jsonc', '/.git/HEAD', '/scripts/dev.mjs']) {
    const h = await fetch(base + hidden, { redirect: 'manual' }); ok(h.status === 404, `live ${hidden} is not served (${h.status})`);
  }
}

// ── PWA shell and catalogue (offline)
ok(/<meta\s+name="viewport"[^>]*content="[^"]*viewport-fit=cover/i.test(idx), 'viewport fits cover');
const css = read('shell.css').replace(/\/\*[\s\S]*?\*\//g, '');
const rootBg = css.match(/:root\s*\{[^}]*--bg0\s*:\s*([^;}]*)/i)?.[1].trim();
const lightBg = css.match(/html\[data-theme="light"\]\s*\{[^}]*--bg0\s*:\s*([^;}]*)/i)?.[1].trim();
const rootBand = css.match(/:root\s*\{[^}]*--band\s*:\s*([^;}]*)/i)?.[1].trim();
const lightBand = css.match(/html\[data-theme="light"\]\s*\{[^}]*--band\s*:\s*([^;}]*)/i)?.[1].trim();
ok(/<body\b[^>]*>\s*<div id="status-tint"/i.test(idx), 'status-tint is the first child of body');
ok(/<style>:root\s*\{[^}]*--sai-top:\s*6px;[^}]*\}\s*#status-tint\s*\{[^}]*position:\s*fixed;[^}]*height:\s*var\(--sai-top,\s*6px\);[^}]*background:[^;]*url\(\/assets\/wallpaper\.webp\)\s+center\s+top\s*\/\s*max\(100%,\s*calc\(100vh\s*\*\s*1376\s*\/\s*1600\)\)\s+auto\s+no-repeat\b[^;]*;[^}]*z-index:\s*21;/i.test(idx), 'status-tint rule is inline in the head');
ok(!/#status-tint\b/.test(css), 'no status-tint rule in shell.css');
const htmlRule = css.match(/(?:^|})\s*html\s*\{([^}]*)\}/)?.[1] || '';
ok(/background\s*:[^;]*url\(\s*['"]?\/assets\/wallpaper\.webp['"]?\s*\)[^;]*\bcover\b/i.test(htmlRule), 'root background uses wallpaper with cover');
ok(exists('assets/wallpaper.webp'), 'wallpaper exists');
ok(/<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">/i.test(idx) && idx.match(/<meta\s+name="theme-color"\s+content="([^"]*)"\s*>/i)?.[1] === rootBg, 'black-translucent status-bar style; theme-color matches root background');
ok(!/--sa[tblr]\b/.test(css) && !/--sa[tblr]\b/.test(shell) && !/safe-area-inset/.test(shell), 'no JS mirrors or fakes the safe-area insets: CSS reads env() directly');
ok(rootBg === '#070d12' && lightBg === '#dfe9e7', 'dark and light --bg0 values are unchanged');
ok(rootBand === '#0e1f26' && lightBand === 'var(--bg0)', 'dark --band is the measured header composite; light --band uses --bg0');
// Phone is the pet focus-slope plane + rocker; no webOS chrome remains anywhere.
ok(!/\bid\s*=\s*["'](?:statusbar|icon-grid|dock|dock-apps|dock-summon|sb-time|sb-theme|sb-trail)["']/i.test(idx), 'index.html has no webOS phone element ids');
ok(!/\bdata-app-open\b/.test(idx), 'index.html has no data-app-open');
ok(!/#statusbar\b/.test(css) && !/#icon-grid\b/.test(css) && !/#dock\b/.test(css) && !/\.tile(?![-\w])/.test(css) && !/data-app-open/.test(css), 'shell.css has no statusbar/icon-grid/dock/.tile/data-app-open');
for (const bad of ['icon-grid', 'dock-apps', 'dock-summon', 'data-app-open', 'renderGrid', 'renderDock', 'dropProgramsOnPhone']) ok(!shell.includes(bad), `shell.js has no ${bad}`);
// The pet look applies at every width; it lives outside every @media block.
const stripMedia = (src) => {
  let out = '', i = 0;
  while (i < src.length) {
    const at = src.indexOf('@media', i);
    if (at < 0) { out += src.slice(i); break; }
    out += src.slice(i, at);
    const open = src.indexOf('{', at); if (open < 0) break;
    let depth = 1, j = open + 1;
    for (; j < src.length && depth; j++) { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; }
    i = j;
  }
  return out;
};
const mediaBlocks = (src, test) => {
  const blocks = [];
  for (let from = 0; ;) {
    const at = src.indexOf('@media', from); if (at < 0) break;
    const open = src.indexOf('{', at); if (open < 0) break;
    const prelude = src.slice(at, open).replace(/\s+/g, ' ').trim();
    let depth = 1, j = open + 1;
    for (; j < src.length && depth; j++) { if (src[j] === '{') depth++; else if (src[j] === '}') depth--; }
    const body = src.slice(open + 1, j - 1);
    if (test(prelude)) blocks.push(body);
    from = open + 1;
  }
  return blocks;
};
const rules = (src) => [...src.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ sel: m[1].replace(/\s+/g, ' ').trim(), body: m[2] }));
const hasRule = (src, sel, test = () => true) => rules(src).some((r) => r.sel.split(',').map((x) => x.trim()).includes(sel) && test(r.body.trim()));
const baseNoMedia = stripMedia(css);
ok(hasRule(baseNoMedia, '.slope-head'), 'pet .slope-head rule exists outside every @media block');
ok(hasRule(baseNoMedia, '.window[data-slope]'), 'pet .window[data-slope] rule exists outside every @media block');
ok(hasRule(baseNoMedia, '.w-title', (b) => /(?:^|;)\s*display\s*:\s*none\s*(?:;|$)/.test(b)), '.w-title has display:none outside every @media block');
ok(hasRule(baseNoMedia, '.slope-icon', (b) => !/(?:^|;)\s*inset\s*:\s*0(?:\s|;|$)/.test(b) && !/(?:^|;)\s*position\s*:\s*absolute\b/.test(b)), '.slope-icon is not an absolute full-tile box');
ok(hasRule(baseNoMedia, '.slope-icon-face', (b) => /(?:^|;)\s*inset\s*:\s*0(?:\s|;|$)/.test(b)), '.slope-icon-face fills the dock tile (inset: 0)');
ok(hasRule(baseNoMedia, '.program-cell', (b) => !/(?:^|;)\s*touch-action\s*:\s*none\s*(?:;|$)/.test(b)), '.program-cell does not block touch scrolling');
const min768Blocks = mediaBlocks(css, (prelude) => /\(min-width:\s*768px\)/.test(prelude));
ok(min768Blocks.every((body) => !/\.slope-head\b/.test(body)), 'no @media (min-width: 768px) block contains .slope-head');
// Phone hides refused head buttons: the hiding rule must outrank the base `.slope-btn` display rule.
const spec = (sel) => {
  const s = sel.replace(/::?[\w-]+(\([^)]*\))?/g, (m) => (m.startsWith('::') ? ' E' : ' .c'));
  return [(s.match(/#[\w-]+/g) || []).length, (s.match(/\.[\w-]+|\[[^\]]*\]/g) || []).length, (s.replace(/[#.][\w-]+|\[[^\]]*\]/g, ' ').match(/[a-z][\w-]*/gi) || []).length];
};
const specGte = (a, b) => a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : a[2] >= b[2];
const phoneBlock = (() => {
  const at = css.search(/@media\s*\(max-width:\s*767\.98px\)\s*\{/); if (at < 0) return '';
  let i = css.indexOf('{', at) + 1, depth = 1; const start = i;
  for (; i < css.length && depth; i++) { if (css[i] === '{') depth++; else if (css[i] === '}') depth--; }
  return css.slice(start, i - 1);
})();
const phoneRule = (sel) => {
  const hit = rules(phoneBlock).filter((r) => r.sel.split(',').map((x) => x.trim()).includes(sel));
  return hit.length ? hit.map((r) => r.body).join(';') : null;
};
ok(rules(phoneBlock).some((r) => r.sel.split(',').map((x) => x.trim()).some((s) => /^(?:html\[data-rocker\]\s+)?#rocker$/.test(s)) && /(?:^|;)\s*display\s*:\s*flex\s*(?:;|$)/.test(r.body.trim())), 'phone #rocker gets display:flex');
const stageRule = phoneRule('#stage') || '';
ok(/(?:^|;)\s*touch-action\s*:\s*pan-y\s*(?:;|$)/.test(stageRule), 'phone #stage leaves vertical gestures to the page (touch-action: pan-y)');
const dockWindowRule = phoneRule('.window[data-slope="dock"]') || '';
ok(/(?:^|;)\s*touch-action\s*:\s*pan-y\s*(?:;|$)/.test(dockWindowRule) && !/(?:^|;)\s*touch-action\s*:\s*none\s*(?:;|$)/.test(dockWindowRule), 'phone dock window leaves vertical gestures to the page (touch-action: pan-y)');
const insetDecl = stageRule.match(/(?:^|;)\s*inset\s*:\s*([^;]*)/)?.[1] || '';
const topDecl = stageRule.match(/(?:^|;)\s*top\s*:\s*([^;]*)/)?.[1] || '';
const bottomDecl = stageRule.match(/(?:^|;)\s*bottom\s*:\s*([^;]*)/)?.[1] || '';
ok(/^\s*env\(\s*safe-area-inset-top\s*\)(?=\s|$)/.test(topDecl || insetDecl) && /calc\(\s*56px\s*\+\s*env\(\s*safe-area-inset-bottom\s*\)\s*\)/.test(bottomDecl || insetDecl), 'phone #stage starts at the top inset (no top band) and clears the rocker');
const bandRule = rules(css).find((r) => /44px\s*\+/.test(r.body) && /(?:safe-area-inset-top|max\(\s*20px\s*,\s*env\(\s*safe-area-inset-top\s*\))/.test(r.body));
ok(!bandRule, `no shell.css rule keeps a 44px top band${bandRule ? ': ' + bandRule.sel : ''}`);
const groundRule = phoneRule('.slope-ground') || '';
ok(/transform\s*:[^;]*translateX\([^;]*var\(--pan\)/.test(groundRule), 'phone .slope-ground follows --pan in translateX');
const phoneDisplayNone = rules(phoneBlock)
  .filter((r) => /(?:^|;)\s*display\s*:\s*none\s*(?:;|$)/.test(r.body.trim()))
  .flatMap((r) => r.sel.split(',').map((x) => x.trim()));
for (const sel of ['.slope-ghost', '.slope-edge']) ok(phoneDisplayNone.includes(sel), `phone hides ${sel}`);
const baseSlopeBtnDisplay = rules(css.slice(0, css.search(/@media/)))
  .filter((r) => /(?:^|;)\s*display\s*:\s*(?!none)/.test(r.body))
  .flatMap((r) => r.sel.split(',').map((x) => x.trim())).filter((sel) => sel === '.slope-btn');
for (const act of ['top', 'bottom', 'max', 'full']) {
  const hiders = phoneDisplayNone.filter((sel) => /\.slope-btn\b/.test(sel) && new RegExp('\\[data-act=["\']?' + act + '["\']?\\]').test(sel));
  ok(baseSlopeBtnDisplay.length > 0 && hiders.some((h) => baseSlopeBtnDisplay.every((b) => specGte(spec(h), spec(b)))), `phone head hides data-act="${act}" over the base .slope-btn display rule`);
}
const leftSlopeHead = phoneRule('.window[data-side="L"] .slope-head') || '';
ok(/(?:^|;)\s*flex-direction\s*:\s*row-reverse\s*(?:;|$)/.test(leftSlopeHead), 'phone mirrors the left slope head at its inner edge');
const orbRule = phoneRule('#presence-orb') || '';
ok(/(?:^|;)\s*position\s*:\s*fixed\s*(?:;|$)/.test(orbRule), 'phone #presence-orb is fixed to the viewport');
ok(/(?:^|;)\s*bottom\s*:[^;]*calc\([^;]*env\(\s*safe-area-inset-bottom\s*\)/.test(orbRule), 'phone #presence-orb bottom clears the rocker and bottom safe-area inset');
const orbW = parseFloat((orbRule.match(/(?:^|;)\s*width\s*:\s*([\d.]+)px/) || [])[1] || '0');
const orbH = parseFloat((orbRule.match(/(?:^|;)\s*height\s*:\s*([\d.]+)px/) || [])[1] || '0');
ok(orbW >= 44 && orbH >= 44, `phone #presence-orb has a >=44px hit target (${orbW}x${orbH})`);
const orbBackdrop = [...orbRule.matchAll(/(?:^|;)\s*(?:-webkit-)?backdrop-filter\s*:\s*([^;]*)/gi)].map((m) => m[1].trim().toLowerCase());
ok(orbBackdrop.every((v) => v === 'none'), 'phone #presence-orb has no backdrop-filter');
// The inline status strip paints the pet canvas at every width and has no phone media rule.
const inlineStyle = idx.match(/<style[^>]*>([\s\S]*?)<\/style>/i)?.[1] || '';
const inlineCanvasRules = [...stripMedia(inlineStyle).matchAll(/#status-tint\s*\{\s*background\s*:\s*var\(--bg-canvas\)\s*;?\s*\}/g)];
ok(inlineCanvasRules.length === 1, 'inline #status-tint paints --bg-canvas once outside any media query');
ok(!/767\.98px/.test(inlineStyle), 'inline head style has no 767.98px media rule');
ok(shell.includes('S.snapBackDue'), 'shell.js uses S.snapBackDue');
const programLiftSrc = shell.slice(shell.indexOf('function programLift(e)'), shell.indexOf('function programCarry(e)'));
ok(programLiftSrc.length > 0 && /\.closest\(\s*['"]\.program['"]\s*\)/.test(programLiftSrc), 'shell.js programLift checks .program');
ok(shell.includes('S.rockerDeadZone'), 'shell.js uses S.rockerDeadZone');
ok(shell.includes('S.slopeOccupied'), 'shell.js uses S.slopeOccupied when sizing the phone plane');
ok(/setAttribute\(\s*['"]data-side['"]/.test(shell) && /removeAttribute\(\s*['"]data-side['"]\)/.test(shell), 'shell.js sets and clears slope window data-side');
ok(/\bsnapBackDue\s*,/.test(read('lib/slope.js')), 'lib/slope.js exports snapBackDue');
const setThemeSrc = shell.slice(shell.indexOf('function setTheme(t)'), shell.indexOf('function toggleTheme()'));
ok(/querySelector\(['"]meta\[name=["']theme-color["']\]['"]\)/.test(setThemeSrc) && /setAttribute\(['"]content['"],\s*bg\)/.test(setThemeSrc), 'setTheme queries theme-color meta and sets content');
ok(/apple-mobile-web-app-capable/i.test(idx), 'Apple standalone meta exists');
ok(/<link\s+rel="manifest"[^>]*href="\/site\.webmanifest"/i.test(idx), 'PWA manifest linked');
const touchIcon = idx.match(/<link\s+rel="apple-touch-icon"[^>]*href="([^"]+)"/i);
ok(!!touchIcon, 'Apple touch icon linked');
ok(!!touchIcon && exists(touchIcon[1].replace(/^\//, '')), 'Apple touch icon exists');
let pwa;
try { pwa = JSON.parse(read('site.webmanifest')); } catch {}
ok(!!pwa, 'site.webmanifest parses as JSON');
ok(pwa?.display === 'standalone', 'PWA display is standalone');
ok(pwa?.start_url === '/', 'PWA starts at root');
ok(pwa?.theme_color === rootBg && pwa?.background_color === rootBg, 'site.webmanifest theme_color and background_color match dark --bg0');
const baseBody = css.slice(0, css.search(/@media/)).match(/(?:^|})\s*body\s*\{([^}]*)\}/)?.[1] || '';
const baseBg = baseBody.match(/(?:^|;)\s*background\s*:\s*([^;]*)/i)?.[1] || '';
ok(!!baseBg && (baseBg.match(/radial-gradient\(/g) || []).length === 3 && !/linear-gradient|var\(\s*--band\s*\)/i.test(baseBg), 'base body has three radial tints and no linear or band layer');
const icons = Array.isArray(pwa?.icons) ? pwa.icons : [];
ok(icons.some((i) => i.sizes === '192x192'), 'PWA has a 192px icon');
ok(icons.some((i) => i.sizes === '512x512'), 'PWA has a 512px icon');
ok(icons.some((i) => typeof i.purpose === 'string' && i.purpose.split(/\s+/).includes('maskable')), 'PWA has a maskable icon');
for (const icon of icons) ok(typeof icon.src === 'string' && exists(icon.src.replace(/^\//, '')), `PWA icon ${icon.src} exists`);
const combinedRoot = css.match(/html\s*,\s*body\s*\{[^}]*\}/g) || [];
const singleRoot = [...css.matchAll(/(?:^|(?<=\}))\s*(?:html|body)\s*\{[^}]*\}/g)].map((m) => m[0]);
ok(combinedRoot.some((rule) => /\bheight\s*:\s*100vh\s*[;}]/.test(rule)), 'html, body height is 100vh');
ok([...combinedRoot, ...singleRoot].every((rule) => !/\bheight\s*:\s*(?:100%|100dvh)\s*[;}]/.test(rule)), 'root height is not 100% or 100dvh');
ok(Array.isArray(M.apps), 'manifest.json remains the app catalogue');

// ── endpoint shape + bridge auth header (offline)
{
  const src = read('apps/session.html');
  const endpointSrc = src.slice(src.indexOf('function endpointShape('), src.indexOf('function shape()'));
  const shapeSrc = src.slice(src.indexOf('function shape()'), src.indexOf('function chatUrl()'));
  const errorSrc = src.slice(src.indexOf('function errorDialect('), src.indexOf("$('test').addEventListener"));
  ok(shapeSrc.includes("style === 'anthropic' ? '/v1/messages'") && !shapeSrc.includes("style === 'anthropic' ? '/messages'"), 'ambiguous Anthropic base uses /v1/messages');
  ok(endpointSrc.includes('/\\/v1\\/messages$/') && endpointSrc.includes('/\\/messages$/'), 'endpointShape retains both Messages suffix branches');
  const endpointShape = new Function(endpointSrc + '; return endpointShape;')();
  ok(endpointShape('https://api.deepseek.com/anthropic/v1/messages').chatPath === '/v1/messages', 'explicit v1 Messages path');
  ok(endpointShape('https://api.deepseek.com/anthropic/messages').chatPath === '/messages', 'explicit Messages path');
  ok(endpointShape('https://api.deepseek.com/anthropic').ambiguous === true, 'Anthropic base is ambiguous');
  ok(errorSrc.includes('function errorDialect(') && errorSrc.includes("type === 'error'"), 'errorDialect checks Anthropic error type');
  const errorDialect = new Function(errorSrc + '; return errorDialect;')();
  ok(errorDialect('{"type":"error","error":{}}') === 'anthropic' && errorDialect('{"error":{}}') === 'openai' && errorDialect('not JSON') === '', 'errorDialect classifies error bodies');
  const netSrc = shell.slice(shell.indexOf('function netStream('), shell.indexOf("window.addEventListener('message'"));
  ok(netSrc.includes('/^authorization$/i') && netSrc.includes('a.auth.header') && netSrc.includes("'Authorization'"), 'netStream protects authorization and defaults auth header');
  ok(netSrc.includes("/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/"), 'netStream validates auth header token');
  ok(C.bridge.ops['net.stream'].args.includes('header'), 'contract documents auth header argument');
  const authSrc = src.slice(src.indexOf('function authFor('), src.indexOf('function refreshKey()'));
  const { authFor, requestHeaders } = new Function('keyName', authSrc + '; return { authFor, requestHeaders };')(() => 'key.test');
  const anthropicAuth = authFor('anthropic'), openaiAuth = authFor('openai');
  ok(anthropicAuth.secret === 'key.test' && anthropicAuth.header === 'x-api-key' && anthropicAuth.scheme === '', 'Anthropic auth uses raw x-api-key from secret store');
  ok(openaiAuth.secret === 'key.test' && !('header' in openaiAuth) && openaiAuth.scheme === 'Bearer', 'OpenAI auth uses default Bearer header');
  const browserHeader = 'anthropic-dangerous-direct-browser-access';
  ok(requestHeaders({}, 'anthropic', 'direct')[browserHeader] === 'true', 'direct Anthropic sends browser access header');
  ok(!(browserHeader in requestHeaders({}, 'anthropic', 'proxy')), 'proxy Anthropic omits browser access header');
  ok(!(browserHeader in requestHeaders({}, 'openai', 'direct')), 'direct OpenAI omits browser access header');
  ok(session?.version === '1.2.3', 'session version is 1.2.3');
}

console.log(`${fails ? 'FAILED' : 'OK'}: ${passes} passed, ${fails} failed`);
process.exit(fails ? 1 : 0);
