import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ctx = {};
vm.runInNewContext(
  readFileSync(new URL('./scrap-folders.js', import.meta.url), 'utf8'),
  ctx
);
const S = ctx.ScrapFolders;

const plain = (v) => JSON.parse(JSON.stringify(v));

function keywordFixture() {
  return [
    { id: 'c1', kind: 'text', label: 'Hotels', text: 'Hotel occupancy near the station rose.', folder: 'Mine' },
    { id: 'c2', kind: 'text', label: 'Hotel', text: 'Hotel shuttle stop requested by operators.' },
    { id: 'c3', kind: 'text', label: 'Transit', text: 'Transit ridership grew after the express bus opened.' },
    { id: 'c4', kind: 'text', label: 'Transit', text: 'Night transit service ends early for workers.' },
    { id: 'c5', kind: 'text', label: 'Zoning', text: 'Zoning rules cap building height along Main Street.' },
    { id: 'c6', kind: 'link', label: 'Zoning map', text: 'https://example.org/zoning/draft-map' },
    { id: 'c7', kind: 'text', label: 'Rent survey', text: 'Average rent rose faster near the planned station.' },
    { id: 'c8', kind: 'file', label: 'Zoning draft', text: '/Documents/Corridor/zoning-draft-map.png' },
  ];
}

test('exposes the ScrapFolders API and STOPWORDS', () => {
  for (const name of [
    'groupTokens', 'folderName', 'keywordGroups', 'localMatch', 'isYes', 'makeId',
    'makeSmartFolder', 'recomputeIds', 'normalizeSmart', 'unchecked', 'setVerdict',
    'localVerdict', 'fillLocal', 'pruneClip', 'renameSmart', 'deleteSmart',
    'findMatch', 'mergeSmart', 'foldersFromAssignments', 'foldersFromKeywordGroups',
    'humanFolderNames', 'cleanFolderName', 'assignHumanFolder',
    'contextPassage', 'makeContext',
  ]) {
    assert.equal(typeof S[name], 'function', name);
  }
  assert.equal(typeof S.STOPWORDS, 'object');
  assert.equal(S.STOPWORDS.about, true);
  assert.equal(S.STOPWORDS.http, true);
  assert.equal(S.STOPWORDS.hotel, undefined);
});

test('groupTokens and folderName follow the old write.html behaviour', () => {
  const clip = { kind: 'text', label: 'Hotels', text: 'hotel near station' };
  assert.deepEqual(Array.from(S.groupTokens(clip)), ['hotel', 'station']);
  assert.deepEqual(Array.from(S.groupTokens({ kind: 'file', label: 'Hotel', text: 'hotel' })), []);
  assert.equal(S.folderName('hotel', [{ label: 'Hotels', text: '' }]), 'Hotels');
  assert.equal(S.folderName('hotel', [{ label: 'Hotel', text: 'a hotel' }]), 'Hotel');
  assert.equal(S.folderName('transit', [{ label: 'Transit', text: 'transit' }]), 'Transit');
});

test('keywordGroups matches the old greedy grouping exactly and never writes folder', () => {
  const clips = keywordFixture();
  const before = structuredClone(clips);
  const groups = S.keywordGroups(clips);
  assert.deepEqual(plain(groups), [
    { name: 'Hotels', token: 'hotel', ids: ['c1', 'c2'] },
    { name: 'Transit', token: 'transit', ids: ['c3', 'c4'] },
    { name: 'Zoning', token: 'zoning', ids: ['c5', 'c6'] },
  ]);
  assert.deepEqual(clips, before);
  assert.equal(clips[0].folder, 'Mine');
  assert.equal('folder' in clips[1], false);
});

test('keywordGroups reproduces the original groupClips grouping on the busy demo clips', (t) => {
  const repoRoot = fileURLToPath(new URL('..', import.meta.url));
  let html;
  try {
    html = execFileSync('git', ['show', '090f5ed:apps/write.html'], { cwd: repoRoot, encoding: 'utf8' });
  } catch {
    t.skip('original source unavailable');
    return;
  }
  const sliceBetween = (startMarker, endMarker) => {
    const start = html.indexOf(startMarker);
    if (start === -1) throw new Error('missing ' + startMarker);
    const end = html.indexOf(endMarker, start + startMarker.length);
    if (end === -1) throw new Error('missing end for ' + startMarker);
    return html.slice(start, end + endMarker.length);
  };
  const extractFunction = (name) => {
    const startMarker = '  function ' + name + '(';
    const start = html.indexOf(startMarker);
    if (start === -1) throw new Error('missing function ' + name);
    const end = html.indexOf('\n  }\n', start + startMarker.length);
    if (end === -1) throw new Error('missing end of function ' + name);
    return html.slice(start, end + '\n  }'.length);
  };
  const stopStart = html.indexOf('var STOPWORDS = {};');
  if (stopStart === -1) throw new Error('missing STOPWORDS');
  const stopSecond = html.indexOf("('about", stopStart);
  if (stopSecond === -1) throw new Error('missing STOPWORDS list');
  const stopLineEnd = html.indexOf('\n', stopSecond);
  const stopSource = html.slice(stopStart, stopLineEnd);
  const busyTextsSource = sliceBetween('var BUSY_TEXTS = [', '\n  ];');
  const busyLinksSource = sliceBetween('var BUSY_LINKS = [', '\n  ];');
  const script = [
    'var folderCollapsed;',
    stopSource,
    busyTextsSource,
    busyLinksSource,
    extractFunction('folderName'),
    extractFunction('groupTokens'),
    extractFunction('groupClips'),
    'this.__parity = { BUSY_TEXTS: BUSY_TEXTS, BUSY_LINKS: BUSY_LINKS };',
  ].join('\n');
  const sandbox = {
    URL,
    scrap: [],
    renderScrap() {},
    persistScrap() {},
    publish() {},
    flash() {},
  };
  vm.createContext(sandbox);
  vm.runInContext(script, sandbox);

  const clips = [
    ...sandbox.__parity.BUSY_TEXTS.map((text, i) => ({
      id: 't' + i, kind: 'text', label: text, text,
    })),
    ...sandbox.__parity.BUSY_LINKS.map((url, i) => ({
      id: 'l' + i, kind: 'link', label: url, text: url,
    })),
  ];

  const originalCopy = structuredClone(clips);
  sandbox.scrap = originalCopy;
  vm.runInContext('groupClips();', sandbox);
  const originalGroups = {};
  for (const clip of originalCopy) {
    if (!clip.folder) continue;
    if (!originalGroups[clip.folder]) originalGroups[clip.folder] = [];
    originalGroups[clip.folder].push(clip.id);
  }

  const keywordCopy = structuredClone(clips);
  const groups = S.keywordGroups(keywordCopy);
  const keywordGroups = {};
  for (const g of groups) keywordGroups[g.name] = Array.from(g.ids);

  assert.ok(Object.keys(originalGroups).length >= 4, `original grouping made ${Object.keys(originalGroups).length} folders`);
  assert.deepEqual(keywordGroups, originalGroups);
  for (const clip of keywordCopy) assert.equal('folder' in clip, false);
});

test('localMatch requires every query word, case-insensitively; empty query is false', () => {
  const clip = { label: 'Hotels', text: 'Shuttle stop requested by operators' };
  assert.equal(S.localMatch('  Hotel   SHUTTLE ', clip), true);
  assert.equal(S.localMatch('hotel operators', clip), true);
  assert.equal(S.localMatch('hotel transit', clip), false);
  assert.equal(S.localMatch('', clip), false);
  assert.equal(S.localMatch('   ', clip), false);
  assert.equal(S.localMatch(null, clip), false);
});

test('isYes accepts leading whitespace and word boundary only', () => {
  assert.equal(S.isYes('yes'), true);
  assert.equal(S.isYes('  YES, please'), true);
  assert.equal(S.isYes('yesterday'), false);
  assert.equal(S.isYes('no'), false);
  assert.equal(S.isYes(''), false);
  assert.equal(S.isYes(null), false);
});

test('makeId embeds the injected now and five random chars', () => {
  const now = 1700000000000;
  const id = S.makeId(now);
  assert.equal(typeof id, 'string');
  assert.equal(id.indexOf('sf' + now.toString(36)), 0);
  assert.equal(id.length, 2 + now.toString(36).length + 5);
  assert.match(id, /^sf[0-9a-z]+$/);
});

test('makeSmartFolder sanitises fields, copies verdicts and recomputes ids in clip order', () => {
  const clips = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const verdicts = { b: 'yes', a: 'yes', c: 'no', d: 'maybe' };
  const folder = S.makeSmartFolder({
    name: '  My   Folder  ',
    query: '  a   query  ',
    source: 'local',
    verdicts,
  }, clips, 12345);
  assert.match(folder.id, /^sf[0-9a-z]+$/);
  assert.equal(folder.name, 'My Folder');
  assert.equal(folder.query, 'a query');
  assert.equal(folder.source, 'local');
  assert.deepEqual(plain(folder.verdicts), { b: 'yes', a: 'yes', c: 'no' });
  assert.deepEqual(Array.from(folder.ids), ['a', 'b']);
  assert.equal(folder.created, 12345);
  assert.deepEqual(verdicts, { b: 'yes', a: 'yes', c: 'no', d: 'maybe' });

  const long = S.makeSmartFolder({ name: 'x'.repeat(80), query: 'q'.repeat(250) }, clips, 0);
  assert.equal(long.name.length, 40);
  assert.equal(long.query.length, 200);
  assert.equal(long.source, 'ai');

  const fallback = S.makeSmartFolder({ name: '   ', query: '  Fallback   Name  ' }, clips, 0);
  assert.equal(fallback.name, 'Fallback Name');
  const last = S.makeSmartFolder({ name: '', query: '' }, clips, 0);
  assert.equal(last.name, 'Folder');
});

test('recomputeIds mutates only ids and returns them', () => {
  const folder = { verdicts: { c2: 'yes', c1: 'yes', c3: 'no', gone: 'yes' }, ids: ['stale'] };
  const clips = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }];
  const ids = S.recomputeIds(folder, clips);
  assert.deepEqual(Array.from(ids), ['c1', 'c2']);
  assert.equal(folder.ids, ids);
  assert.deepEqual(plain(folder.verdicts), { c2: 'yes', c1: 'yes', c3: 'no', gone: 'yes' });
});

test('verdict cache: setVerdict, unchecked, JSON round-trip and normalizeSmart', () => {
  const clips = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }];
  const folder = S.makeSmartFolder({ name: 'Hotels', query: 'hotel', source: 'ai' }, clips, 1000);
  assert.deepEqual(Array.from(S.unchecked(folder, clips)).map((c) => c.id), ['c1', 'c2', 'c3']);
  S.setVerdict(folder, 'c1', true);
  S.setVerdict(folder, 'c2', false);
  assert.deepEqual(plain(folder.verdicts), { c1: 'yes', c2: 'no' });
  assert.deepEqual(Array.from(folder.ids), []);
  assert.deepEqual(Array.from(S.unchecked(folder, clips)).map((c) => c.id), ['c3']);
  assert.deepEqual(Array.from(S.recomputeIds(folder, clips)), ['c1']);

  const saved = JSON.parse(JSON.stringify(folder));
  saved.verdicts.c3 = 'no';
  saved.verdicts.c9 = 'yes';
  const remaining = [clips[0], clips[2]];
  const restored = S.normalizeSmart([saved], remaining);
  assert.equal(restored.length, 1);
  assert.equal(restored[0].id, saved.id);
  assert.equal(restored[0].created, saved.created);
  assert.deepEqual(plain(restored[0].verdicts), { c1: 'yes', c2: 'no', c3: 'no', c9: 'yes' });
  assert.deepEqual(Array.from(restored[0].ids), ['c1']);

  const raw = [
    null, 5, 'x', [], {},
    { id: 42, name: 'Number id' },
    {
      id: 'dup', name: '  Dup   One  ', query: '  q  ', source: 'bogus',
      verdicts: { c1: 'yes', c2: 'definitely', c3: 'no' }, ids: ['bogus'], created: 77,
    },
    { id: 'dup', name: 'Duplicate should drop' },
  ];
  const normalized = S.normalizeSmart(raw, clips);
  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].id, 'dup');
  assert.equal(normalized[0].name, 'Dup One');
  assert.equal(normalized[0].query, 'q');
  assert.equal(normalized[0].source, 'ai');
  assert.equal(normalized[0].created, 77);
  assert.deepEqual(plain(normalized[0].verdicts), { c1: 'yes', c3: 'no' });
  assert.deepEqual(Array.from(normalized[0].ids), ['c1']);
  assert.deepEqual(Array.from(S.normalizeSmart({}, clips)), []);
  assert.deepEqual(Array.from(S.normalizeSmart(null, clips)), []);
});

test('mergeSmart keeps existing id/position, merges verdicts incoming-wins, appends others', () => {
  const existing = [
    { id: 'sfold', name: 'Hotels', query: 'old', source: 'local', verdicts: { c1: 'yes', c2: 'no' }, ids: ['stale'], created: 10 },
    { id: 'sfkeep', name: 'Transit', query: 'transit', source: 'keyword', verdicts: { c3: 'yes' }, ids: ['c3'], created: 11 },
  ];
  const incoming = [
    { id: 'sfnew', name: 'hotel', query: '  hotel  ', source: 'ai', verdicts: { c2: 'yes', c3: 'yes' }, ids: [], created: 12 },
    { id: 'sfapp', name: 'Zoning', query: 'zoning', source: 'keyword', verdicts: { c1: 'yes', c4: 'bogus' }, ids: [], created: 13 },
  ];
  const clips = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }];
  const existingBefore = structuredClone(existing);
  const incomingBefore = structuredClone(incoming);
  const merged = S.mergeSmart(existing, incoming, clips);
  assert.equal(merged.length, 3);
  assert.equal(merged[0].id, 'sfold');
  assert.equal(merged[0].name, 'Hotels');
  assert.equal(merged[0].query, 'hotel');
  assert.equal(merged[0].source, 'ai');
  assert.deepEqual(plain(merged[0].verdicts), { c1: 'yes', c2: 'yes', c3: 'yes' });
  assert.deepEqual(Array.from(merged[0].ids), ['c1', 'c2', 'c3']);
  assert.equal(merged[1].id, 'sfkeep');
  assert.deepEqual(Array.from(merged[1].ids), ['c3']);
  assert.equal(merged[2].id, 'sfapp');
  assert.equal(merged[2].name, 'Zoning');
  assert.deepEqual(plain(merged[2].verdicts), { c1: 'yes' });
  assert.deepEqual(Array.from(merged[2].ids), ['c1']);
  assert.deepEqual(existing, existingBefore);
  assert.deepEqual(incoming, incomingBefore);
});

test('findMatch matches name key within the same source family only', () => {
  const folders = [
    { id: 'k1', name: 'Hotels', source: 'keyword' },
    { id: 'a1', name: 'Hotel', source: 'ai' },
    { id: 'l1', name: 'Hotel', source: 'local' },
  ];
  assert.equal(S.findMatch(folders, { name: 'Hotel', source: 'keyword' }), 0);
  assert.equal(S.findMatch(folders, { name: 'hotels', source: 'keyword' }), 0);
  assert.equal(S.findMatch(folders, { name: 'Hotel', source: 'ai' }), 1);
  assert.equal(S.findMatch(folders, { name: 'Hotels', source: 'local' }), 1);
  assert.equal(S.findMatch(folders, { name: 'Transit', source: 'ai' }), -1);
  assert.equal(S.findMatch([], { name: 'Hotel', source: 'ai' }), -1);
  assert.equal(S.findMatch(folders, { name: '   ', source: 'ai' }), -1);
  assert.equal(S.findMatch(null, { name: 'Hotel', source: 'ai' }), -1);
  assert.equal(S.findMatch(folders, null), -1);
});

test('mergeSmart keeps keyword and AI/local folders apart by source family', () => {
  const clips = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }];
  const ai = {
    id: 'sfai', name: 'Hotel', query: 'hotel', source: 'ai',
    verdicts: { c1: 'yes', c2: 'no' }, ids: ['c1'], created: 10,
  };
  const beforeAi = structuredClone(ai);
  const keyword = {
    id: 'sfkw', name: 'Hotels', query: 'hotel', source: 'keyword',
    verdicts: { c1: 'yes', c2: 'yes', c3: 'no' }, ids: ['c1', 'c2'], created: 11,
  };
  const merged = S.mergeSmart([ai], [keyword], clips);
  assert.equal(merged.length, 2);
  assert.equal(merged[0].id, 'sfai');
  assert.equal(merged[0].source, 'ai');
  assert.equal(merged[0].name, 'Hotel');
  assert.deepEqual(plain(merged[0].verdicts), { c1: 'yes', c2: 'no' });
  assert.deepEqual(Array.from(merged[0].ids), ['c1']);
  assert.equal(merged[1].id, 'sfkw');
  assert.equal(merged[1].source, 'keyword');
  assert.equal(merged[1].name, 'Hotels');
  assert.deepEqual(plain(merged[1].verdicts), { c1: 'yes', c2: 'yes', c3: 'no' });
  assert.deepEqual(Array.from(merged[1].ids), ['c1', 'c2']);
  assert.deepEqual(ai, beforeAi);

  const remaining = merged.filter((f) => f.source !== 'keyword');
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, 'sfai');
  assert.equal(remaining[0].source, 'ai');
  assert.deepEqual(plain(remaining[0].verdicts), beforeAi.verdicts);
  assert.equal(remaining[0], merged[0]);
});

test('mergeSmart merges ai into local of the same name', () => {
  const clips = [{ id: 'c1' }, { id: 'c2' }];
  const local = {
    id: 'sfloc', name: 'Hotels', query: 'old', source: 'local',
    verdicts: { c1: 'yes', c2: 'no' }, ids: ['c1'], created: 10,
  };
  const ai = {
    id: 'sfai', name: 'Hotel', query: 'hotel', source: 'ai',
    verdicts: { c2: 'yes' }, ids: [], created: 11,
  };
  const merged = S.mergeSmart([local], [ai], clips);
  assert.equal(merged.length, 1);
  assert.equal(merged[0].id, 'sfloc');
  assert.equal(merged[0].name, 'Hotels');
  assert.equal(merged[0].query, 'hotel');
  assert.equal(merged[0].source, 'ai');
  assert.deepEqual(plain(merged[0].verdicts), { c1: 'yes', c2: 'yes' });
  assert.deepEqual(Array.from(merged[0].ids), ['c1', 'c2']);
});

test('renameSmart and deleteSmart return new arrays without mutating the input', () => {
  const clips = [{ id: 'c1' }, { id: 'c2' }];
  const a = S.makeSmartFolder({ name: 'Hotels', query: 'hotel', source: 'ai', verdicts: { c1: 'yes', c2: 'no' } }, clips, 1);
  const b = S.makeSmartFolder({ name: 'Transit', query: 'transit', source: 'ai', verdicts: { c2: 'yes' } }, clips, 2);
  const folders = [a, b];
  const before = plain(folders);

  const renamed = S.renameSmart(folders, a.id, '  Renamed   Folder  ');
  assert.notEqual(renamed, folders);
  assert.equal(renamed[0].name, 'Renamed Folder');
  assert.equal(renamed[0].id, a.id);
  assert.equal(renamed[1], b);
  assert.equal(a.name, 'Hotels');

  const emptyRename = S.renameSmart(folders, a.id, '   ');
  assert.equal(emptyRename[0].name, 'Hotels');
  assert.equal(emptyRename[0].id, a.id);

  assert.deepEqual(plain(folders), before);
});

test('a clip can be a member of two smart folders; deleteSmart removes only one', () => {
  const clips = [{ id: 'c1', kind: 'text', label: 'A', text: 'alpha' }, { id: 'c2', kind: 'text', label: 'B', text: 'beta' }];
  const before = structuredClone(clips);
  const f1 = S.makeSmartFolder({ name: 'Hotels', query: 'hotel', source: 'ai', verdicts: { c1: 'yes', c2: 'no' } }, clips, 1000);
  const f2 = S.makeSmartFolder({ name: 'Premium', query: 'luxury', source: 'ai', verdicts: { c1: 'yes', c2: 'yes' } }, clips, 1001);
  const folders = [f1, f2];
  assert.deepEqual(Array.from(f1.ids), ['c1']);
  assert.deepEqual(Array.from(f2.ids), ['c1', 'c2']);

  const remaining = S.deleteSmart(folders, f1.id);
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, f2.id);
  assert.deepEqual(Array.from(remaining[0].ids), ['c1', 'c2']);
  assert.deepEqual(clips, before);
  assert.equal(folders.length, 2);
});

test('fillLocal fills keyword/local folders and leaves ai folders unchecked', () => {
  const clips = [
    { id: 'c1', kind: 'text', label: 'Hotels', text: 'hotel occupancy' },
    { id: 'c2', kind: 'text', label: 'Transit', text: 'transit ridership' },
    { id: 'c3', kind: 'file', label: 'Hotel map', text: '/docs/hotel-map.pdf' },
    { id: 'c4', kind: 'text', label: 'Zoning', text: 'hotel on the corner?' },
  ];
  const keyword = S.makeSmartFolder({ name: 'Hotels', query: 'hotel', source: 'keyword' }, clips, 1);
  S.setVerdict(keyword, 'c1', false);
  const local = S.makeSmartFolder({ name: 'Hotel word', query: 'hotel', source: 'local' }, clips, 2);
  const ai = S.makeSmartFolder({ name: 'AI', query: 'hotel', source: 'ai', verdicts: { c1: 'yes' } }, clips, 3);
  ai.ids = [];

  const folders = [keyword, local, ai];
  assert.equal(S.fillLocal(folders, clips), folders);

  assert.deepEqual(plain(keyword.verdicts), { c1: 'no', c2: 'no', c3: 'no', c4: 'yes' });
  assert.deepEqual(Array.from(keyword.ids), ['c4']);
  assert.deepEqual(plain(local.verdicts), { c1: 'yes', c2: 'no', c3: 'yes', c4: 'yes' });
  assert.deepEqual(Array.from(local.ids), ['c1', 'c3', 'c4']);
  assert.deepEqual(plain(ai.verdicts), { c1: 'yes' });
  assert.deepEqual(Array.from(ai.ids), ['c1']);
  assert.deepEqual(Array.from(S.unchecked(ai, clips)).map((c) => c.id), ['c2', 'c3', 'c4']);
});

test('localVerdict handles keyword, local and ai sources', () => {
  const clips = [{ id: 'c1', kind: 'text', label: 'Hotels', text: 'hotel occupancy' }];
  assert.equal(S.localVerdict({ source: 'keyword', query: 'hotel' }, clips[0]), true);
  assert.equal(S.localVerdict({ source: 'keyword', query: 'transit' }, clips[0]), false);
  assert.equal(S.localVerdict({ source: 'local', query: 'hotel occupancy' }, clips[0]), true);
  assert.equal(S.localVerdict({ source: 'local', query: 'hotel transit' }, clips[0]), false);
  assert.equal(S.localVerdict({ source: 'ai', query: 'hotel' }, clips[0]), null);
});

test('pruneClip removes the clip from verdicts and ids everywhere', () => {
  const clips = [{ id: 'c1' }, { id: 'c2' }, { id: 'c3' }];
  const before = structuredClone(clips);
  const folders = [
    S.makeSmartFolder({ name: 'One', query: 'one', source: 'ai', verdicts: { c1: 'yes', c2: 'yes' } }, clips, 1),
    S.makeSmartFolder({ name: 'Two', query: 'two', source: 'ai', verdicts: { c1: 'yes', c3: 'yes' } }, clips, 2),
  ];
  const result = S.pruneClip(folders, 'c1');
  assert.equal(result, folders);
  assert.equal('c1' in folders[0].verdicts, false);
  assert.deepEqual(Array.from(folders[0].ids), ['c2']);
  assert.equal('c1' in folders[1].verdicts, false);
  assert.deepEqual(Array.from(folders[1].ids), ['c3']);
  assert.deepEqual(clips, before);
});

test('foldersFromAssignments builds ai smart folders without touching clips', () => {
  const clips = [
    { id: 'a', kind: 'text', label: 'A', text: 'one' },
    { id: 'b', kind: 'text', label: 'B', text: 'two', folder: 'Mine' },
    { id: 'c', kind: 'text', label: 'C', text: 'three' },
    { id: 'd', kind: 'file', label: 'D', text: '/x', folder: 'Mine' },
  ];
  const before = structuredClone(clips);
  const assignments = { a: 'Hotels', b: 'Hotels', c: 'Transit', d: 'Transit' };
  const folders = S.foldersFromAssignments(['Hotels', 'Transit', 'Rare'], assignments, clips, 2, 1700);
  assert.equal(folders.length, 2);
  assert.deepEqual(plain(folders.map((f) => ({ name: f.name, query: f.query, source: f.source, created: f.created, verdicts: f.verdicts, ids: f.ids }))), [
    {
      name: 'Hotels', query: 'Hotels', source: 'ai', created: 1700,
      verdicts: { a: 'yes', b: 'yes', c: 'no', d: 'no' }, ids: ['a', 'b'],
    },
    {
      name: 'Transit', query: 'Transit', source: 'ai', created: 1700,
      verdicts: { a: 'no', b: 'no', c: 'yes', d: 'yes' }, ids: ['c', 'd'],
    },
  ]);
  assert.deepEqual(clips, before);
  assert.equal(clips[1].folder, 'Mine');
  assert.equal('folder' in clips[0], false);
});

test('foldersFromKeywordGroups turns groups into keyword smart folders without touching clips', () => {
  const clips = keywordFixture();
  const before = structuredClone(clips);
  const groups = S.keywordGroups(clips);
  const folders = S.foldersFromKeywordGroups(groups, clips, 1701);
  assert.equal(folders.length, 3);
  assert.equal(folders[0].name, 'Hotels');
  assert.equal(folders[0].query, 'hotel');
  assert.equal(folders[0].source, 'keyword');
  assert.equal(folders[0].created, 1701);
  assert.deepEqual(plain(folders[0].verdicts), {
    c1: 'yes', c2: 'yes', c3: 'no', c4: 'no', c5: 'no', c6: 'no', c7: 'no', c8: 'no',
  });
  assert.deepEqual(Array.from(folders[0].ids), ['c1', 'c2']);
  assert.equal(folders[1].name, 'Transit');
  assert.deepEqual(Array.from(folders[1].ids), ['c3', 'c4']);
  assert.equal(folders[2].name, 'Zoning');
  assert.deepEqual(Array.from(folders[2].ids), ['c5', 'c6']);
  assert.deepEqual(clips, before);
  assert.equal(clips[0].folder, 'Mine');
  assert.equal('folder' in clips[1], false);
});

test('humanFolderNames returns sorted unique non-empty folder values', () => {
  const names = S.humanFolderNames([
    { folder: 'Work' },
    { folder: 'Mine' },
    { folder: '' },
    {},
    { folder: 'Work' },
    { folder: '   ' },
    { folder: 42 },
  ]);
  assert.deepEqual(Array.from(names), ['Mine', 'Work']);
});

test('cleanFolderName and assignHumanFolder set, trim and clear clip.folder', () => {
  assert.equal(S.cleanFolderName('  a \n\t b  '), 'a b');
  assert.equal(S.cleanFolderName('x'.repeat(60)), 'x'.repeat(40));
  assert.equal(S.cleanFolderName(null), '');

  const clip = { id: 'c1', folder: 'Old' };
  assert.equal(S.assignHumanFolder(clip, '  My   Folder  '), clip);
  assert.equal(clip.folder, 'My Folder');
  S.assignHumanFolder(clip, '   ');
  assert.equal('folder' in clip, false);
  S.assignHumanFolder(clip, 'ok');
  S.assignHumanFolder(clip, null);
  assert.equal('folder' in clip, false);
  const long = S.assignHumanFolder({}, 'y'.repeat(80));
  assert.equal(long.folder.length, 40);
});

test('contextPassage caps length, keeps both sides and collapses whitespace', () => {
  assert.equal(S.contextPassage('', '', 240), '');
  assert.equal(S.contextPassage('  \n\t ', '   ', 240), '');
  assert.equal(S.contextPassage('a \n\t b', ' c  d ', 240), 'a b c d');
  assert.equal(S.contextPassage('hel', 'lo', 240), 'hello');
  assert.equal(S.contextPassage('hello ', 'world', 240), 'hello world');
  assert.equal(S.contextPassage('one two three', '', 8), 'three');
  assert.equal(S.contextPassage('', 'one two three', 6), 'one');
  assert.equal(S.contextPassage('anything', 'anything', 0), '');
  assert.equal(S.contextPassage('anything', 'anything', -5), '');

  const before = Array.from({ length: 30 }, (_, i) => 'b' + i).join(' ') + ' zend';
  const after = 'zstart ' + Array.from({ length: 30 }, (_, i) => 'a' + i).join(' ');
  const capped = S.contextPassage(before, after, 50);
  assert.ok(capped.length <= 50, 'length cap: ' + capped.length);
  assert.ok(capped.indexOf('zend') !== -1);
  assert.ok(capped.indexOf('zstart') !== -1);
  assert.equal(capped.indexOf('b0'), -1);
  assert.equal(capped.indexOf('a29'), -1);

  const shortBefore = S.contextPassage('short tail ', 'a0 a1 a2 a3 a4 a5 a6 a7 a8 a9', 40);
  assert.ok(shortBefore.length <= 40);
  assert.equal(shortBefore.indexOf('short tail'), 0);
  assert.ok(shortBefore.indexOf('a0') !== -1);

  const longDefault = S.contextPassage('word '.repeat(300), 'word '.repeat(300));
  assert.ok(longDefault.length <= 240);
  assert.ok(longDefault.length > 0);
});

test('makeContext returns null only when both heading and passage are empty', () => {
  assert.equal(S.makeContext('', '', ''), null);
  assert.equal(S.makeContext('  \n ', '  ', '  '), null);
  const ctxObj = S.makeContext('  Section \n One  ', 'before text ', ' after text');
  assert.deepEqual(plain(ctxObj), { heading: 'Section One', passage: 'before text after text' });
  const headingOnly = S.makeContext('Heading', '', '');
  assert.deepEqual(plain(headingOnly), { heading: 'Heading', passage: '' });
  const passageOnly = S.makeContext('', 'some ', 'text');
  assert.deepEqual(plain(passageOnly), { heading: '', passage: 'some text' });
  const longHeading = S.makeContext('h'.repeat(200), '', '');
  assert.equal(longHeading.heading.length, 120);
  const longPassage = S.makeContext('H', 'x '.repeat(200), 'y '.repeat(200));
  assert.ok(longPassage.passage.length <= 240);
});
