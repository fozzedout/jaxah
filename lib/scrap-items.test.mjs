import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ctx = {};
vm.runInNewContext(readFileSync(new URL('./scrap-items.js', import.meta.url), 'utf8'), ctx);
const I = ctx.ScrapItems;
const plain = (v) => JSON.parse(JSON.stringify(v));

test('exposes the ScrapItems API', () => {
  for (const name of ['itemIcon', 'originLine', 'parsePlace', 'layoutPoints', 'buildMap', 'mapTitle', 'mapText', 'isMapPrompt']) {
    assert.equal(typeof I[name], 'function', name);
  }
});

test('itemIcon picks icon and word per type', () => {
  assert.deepEqual(plain(I.itemIcon({ kind: 'text' })), { icon: '✂️', word: 'Clipping' });
  assert.equal(I.itemIcon({ kind: 'link' }).icon, '🌐');
  assert.equal(I.itemIcon({ kind: 'text', origin: { type: 'web' } }).icon, '🌐');
  assert.equal(I.itemIcon({ kind: 'file' }, 'text').icon, '📄');
  assert.equal(I.itemIcon({ kind: 'file' }, 'write').icon, '✍️');
  assert.equal(I.itemIcon({ kind: 'file' }, 'image').icon, '🖼️');
  assert.equal(I.itemIcon({ kind: 'file' }, 'sheet').icon, '📊');
  assert.equal(I.itemIcon({ kind: 'file' }, 'event').icon, '📅');
  assert.equal(I.itemIcon({ kind: 'file', text: '/Documents/x.sheet' }).icon, '📊');
  assert.equal(I.itemIcon({ kind: 'artifact', artifact: { type: 'map' } }).icon, '🗺️');
  assert.equal(I.itemIcon({ kind: 'artifact', artifact: { type: 'note' } }).icon, '✨');
});

test('originLine covers every origin kind and legacy fallbacks', () => {
  assert.equal(
    I.originLine({ origin: { type: 'document', path: '/Documents/a.wri', heading: 'Hotels' } }, '/Documents/a.wri', {}),
    'Passage in a.wri · Hotels'
  );
  assert.equal(
    I.originLine({ origin: { type: 'document', path: '/Documents/a.wri', heading: '' } }, '/Documents/a.wri', {}),
    'Passage in a.wri'
  );
  assert.equal(I.originLine({ origin: { type: 'file', path: '/Documents/x.sheet' } }), 'File /Documents/x.sheet');
  assert.equal(I.originLine({ origin: { type: 'web', url: 'https://example.org/p', title: 'A page' } }), 'Web page: A page');
  assert.equal(I.originLine({ origin: { type: 'web', url: 'https://example.org/p', title: '' } }), 'Web page: example.org');
  assert.equal(I.originLine({ origin: { type: 'web', url: '', title: '' } }), 'Web content; the browser gave no address');
  const byId = {
    a: { id: 'a', label: 'Hotel A' },
    b: { id: 'b', label: 'Hotel B' },
    c: { id: 'c', label: 'Hotel C' },
    d: { id: 'd', label: 'Hotel D' },
  };
  assert.equal(
    I.originLine({ origin: { type: 'artifact', inputs: ['a', 'b', 'c', 'd'], prompt: 'Map these' } }, '', byId),
    'Made from 4 items: Hotel A, Hotel B… · “Map these”'
  );
  assert.equal(I.originLine({ origin: { type: 'app', app: 'notepad', title: 'Notepad' } }), 'From Notepad');
  assert.equal(I.originLine({ origin: { type: 'app', app: 'filemanager' } }), 'From File Manager');
  assert.equal(I.originLine({ origin: { type: 'app', app: 'custom-app' } }), 'From Custom App');
  assert.equal(I.originLine({ origin: { type: 'typed' } }), 'Typed here');
  assert.equal(I.originLine({ cite: { title: 'Wiki', url: 'https://en.wikipedia.org/x' } }), 'Web page: Wiki');
  assert.equal(I.originLine({ context: { heading: 'Intro' } }), 'Clipped while in: Intro');
  assert.equal(I.originLine({}), 'Origin was not recorded');
});

test('parsePlace takes name, address and explicit coordinates only', () => {
  const a = I.parsePlace({
    text: '• Hotel A: 12 High Street, London\nAddress: 12 High Street, London\nlat: 51.5074 lon: -0.1278'
  });
  assert.equal(a.name, 'Hotel A');
  assert.equal(a.address, '12 High Street, London');
  assert.equal(a.lat, 51.5074);
  assert.equal(a.lon, -0.1278);

  const b = I.parsePlace({ text: 'Museum - 4 Round Square\nSee https://maps.example/@51.5,-0.12,15z' });
  assert.equal(b.name, 'Museum');
  assert.equal(b.address, '4 Round Square');
  assert.equal(b.lat, 51.5);
  assert.equal(b.lon, -0.12);

  assert.deepEqual(plain(I.parsePlace({ text: 'A place with no coords' })), {
    name: 'A place with no coords', address: '', lat: null, lon: null
  });
  assert.equal(I.parsePlace({ text: 'geo:-33.8688,151.2093' }).lat, -33.8688);
  assert.equal(I.parsePlace({ text: 'https://x.test/?q=48.8566,2.3522' }).lon, 2.3522);
  assert.equal(I.parsePlace({ text: 'https://x.test/?mlat=40.7&mlon=-74.0' }).lat, 40.7);
  assert.equal(I.parsePlace({ text: '51.5074, -0.1278' }).lon, -0.1278);
  const bad = I.parsePlace({ text: 'lat: 120 lon: 300' });
  assert.equal(bad.lat, null);
  assert.equal(bad.lon, null);
  const two = I.parsePlace({ text: 'Cafe, 2 Short Way' });
  assert.equal(two.name, 'Cafe');
  assert.equal(two.address, '2 Short Way');
});

test('parsePlace reads real copied hotel text, international streets and noise', () => {
  const adlon = I.parsePlace({ text: 'Hotel Adlon Kempinski, Unter den Linden 77, 10117 Berlin' });
  assert.equal(adlon.name, 'Hotel Adlon Kempinski');
  assert.equal(adlon.address, 'Unter den Linden 77, 10117 Berlin');
  assert.equal(adlon.lat, null);
  assert.equal(adlon.lon, null);

  const oderberger = I.parsePlace({
    text: 'Hotel Oderberger\nOderberger Straße 57, 10435 Berlin, Germany\n€120 per night, 8.9 Fabulous'
  });
  assert.equal(oderberger.name, 'Hotel Oderberger');
  assert.equal(oderberger.address, 'Oderberger Straße 57, 10435 Berlin, Germany');
  assert.equal(oderberger.lat, null);
  assert.equal(oderberger.lon, null);

  const paris = I.parsePlace({ text: 'Hôtel Lutetia\n45 Boulevard Raspail, 75006 Paris, France' });
  assert.equal(paris.name, 'Hôtel Lutetia');
  assert.equal(paris.address, '45 Boulevard Raspail, 75006 Paris, France');

  const madrid = I.parsePlace({ text: 'Hotel Ritz\nCalle de Alcalá 45, 28014 Madrid, Spain' });
  assert.equal(madrid.name, 'Hotel Ritz');
  assert.equal(madrid.address, 'Calle de Alcalá 45, 28014 Madrid, Spain');

  const london = I.parsePlace({ text: 'The Savoy\n10 Downing Street, London SW1A 2AA, UK' });
  assert.equal(london.name, 'The Savoy');
  assert.equal(london.address, '10 Downing Street, London SW1A 2AA, UK');

  const pancras = I.parsePlace({ text: 'St. Pancras Renaissance Hotel\nEuston Road, London NW1 2AR, UK' });
  assert.equal(pancras.name, 'St. Pancras Renaissance Hotel');
  assert.equal(pancras.address, 'Euston Road, London NW1 2AR, UK');

  const priced = I.parsePlace({
    text: 'Hotel Y\n12 High Street, London, SW1A 2AA · £150 per night\nFabulous hotel near the park'
  });
  assert.equal(priced.name, 'Hotel Y');
  assert.equal(priced.address, '12 High Street, London, SW1A 2AA');
  assert.equal(priced.lat, null);
});

test('sourceUrlFromHtml takes SourceURL, base href, else the majority origin', () => {
  const direct = I.sourceUrlFromHtml('<a href="https://example.org/x">x</a>\nSourceURL:https://example.org/page');
  assert.deepEqual(plain(direct), { url: 'https://example.org/page', title: '', certain: true });
  const base = I.sourceUrlFromHtml('<head><base href="https://example.org/a/"><title>A &amp; B</title></head>');
  assert.deepEqual(plain(base), { url: 'https://example.org/a/', title: 'A & B', certain: false });
  const majority = I.sourceUrlFromHtml('<a href="https://example.org/a">a</a><a href="https://example.org/b">b</a><img src="https://cdn.example/i.png">');
  assert.deepEqual(plain(majority), { url: 'https://example.org', title: '', certain: false });
  assert.equal(I.sourceUrlFromHtml('<a href="https://a.example/x">a</a><img src="https://b.example/i.png">'), null);
});

test('layoutPoints projects to scale, centres a single point and rows unlocated points', () => {
  const pts = [
    { id: 'a', lat: 51.5, lon: -0.1 },
    { id: 'b', lat: 51.6, lon: -0.1 },
    { id: 'c', lat: null, lon: null },
    { id: 'd', lat: null, lon: null },
    { id: 'm', lat: null, lon: null, moved: true, x: 0.3, y: 0.4 },
  ];
  I.layoutPoints(pts);
  for (const p of [pts[0], pts[1], pts[2], pts[3]]) {
    assert.ok(p.x >= 0.08 && p.x <= 0.92 && p.y >= 0.08 && p.y <= 0.92);
  }
  assert.ok(pts[1].y < pts[0].y, 'north is up');
  assert.equal(pts[0].x, pts[1].x);
  assert.equal(pts[2].y, 0.9);
  assert.equal(pts[3].y, 0.9);
  assert.ok(pts[2].x < pts[3].x);
  assert.equal(pts[4].x, 0.3);
  assert.equal(pts[4].y, 0.4);

  const one = [{ lat: 10, lon: 20 }];
  I.layoutPoints(one);
  assert.equal(one[0].x, 0.5);
  assert.equal(one[0].y, 0.5);
});

test('buildMap and mapText produce a map artifact rendition', () => {
  const clips = [
    { id: 'c1', label: 'Hotel A', text: 'Hotel A\nAddress: 1 High Street\n51.5074, -0.1278' },
    { id: 'c2', label: 'Hotel B', text: 'Hotel B, 2 Low Road' },
  ];
  const map = I.buildMap(clips, 'Map these');
  assert.equal(map.type, 'map');
  assert.equal(map.title, 'Map of 2 places');
  assert.equal(map.points.length, 2);
  assert.equal(map.points[0].from, 'c1');
  assert.equal(map.points[0].lat, 51.5074);
  assert.equal(map.points[1].lat, null);
  const text = I.mapText(map);
  assert.ok(text.startsWith('Map of 2 places\n'));
  assert.ok(text.includes('1. Hotel A — 1 High Street (51.5074, -0.1278)'));
  assert.ok(text.includes('2. Hotel B — 2 Low Road (not located)'));
  assert.equal(I.isMapPrompt('Map these'), true);
  assert.equal(I.isMapPrompt('make a map'), true);
  assert.equal(I.isMapPrompt('summarise'), false);
});

test('mapTitle uses a shared folder and drops a trailing s, else counts places', () => {
  assert.equal(I.mapTitle([{ folder: 'Hotels' }, { folder: 'Hotels' }]), 'Hotel Map');
  assert.equal(I.mapTitle([{ folder: 'Food' }, { folder: 'Food' }]), 'Food Map');
  assert.equal(I.mapTitle([{ folder: 'Hotels' }, { folder: 'Food' }]), 'Map of 2 places');
  assert.equal(I.mapTitle([{}, {}]), 'Map of 2 places');
  const map = I.buildMap([{ id: 'a', folder: 'Hotels', text: 'Hotel A' }], 'anything');
  assert.equal(map.title, 'Hotel Map');
});
