import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleWiki, htmlToBlocks } from './wiki.js';

const contract = JSON.parse(readFileSync(new URL('../airis.contract.json', import.meta.url), 'utf8'));
const wiki = contract.worker.wiki;
const origin = 'http://localhost:8788';

function request(path, init) {
  return new Request(`${origin}/api/wiki/${path}`, init);
}
function call(path, init, deps) {
  const req = request(path, init);
  const url = new URL(req.url);
  return handleWiki(wiki, req, {}, url, path, deps);
}
function fakeCache(initial) {
  const store = new Map(Object.entries(initial || {}));
  const calls = { match: [], put: [] };
  return {
    store, calls,
    async match(key) { calls.match.push(key); return store.get(key) || null; },
    async put(key, response) { calls.put.push(key); store.set(key, response); },
  };
}
function articlePage(overrides) {
  return {
    title: 'Wigan Pier', fullurl: 'https://en.wikipedia.org/wiki/Wigan_Pier',
    description: 'Pier in Wigan', extract: 'Wigan Pier is a pier.\n\n== History ==\nBuilt in 1777.',
    ...overrides,
  };
}
const pageResponse = (page, extra = {}) => new Response(JSON.stringify({ query: { pages: [page] } }), { status: 200, headers: { 'content-type': 'application/json', ...extra } });

function defaultParseHtml(body = 'Wigan Pier is a pier.') {
  return `<div class="mw-parser-output"><p>${body}</p></div>`;
}

function routeFetch(opts = {}) {
  const calls = [];
  const fetchImpl = async (input, init) => {
    const u = String(input && input.url ? input.url : input);
    const headers = new Headers(init && init.headers);
    calls.push({ url: u, headers });
    if (u.includes('action=parse')) {
      if (typeof opts.parse === 'function') return opts.parse(u, init, calls);
      const html = typeof opts.parseHtml === 'string' ? opts.parseHtml : defaultParseHtml();
      return new Response(JSON.stringify({ parse: { title: opts.parseTitle || 'Wigan Pier', text: html } }), {
        status: 200, headers: { 'content-type': 'application/json' },
      });
    }
    if (u.includes('action=query')) {
      if (typeof opts.query === 'function') return opts.query(u, init, calls);
      return pageResponse(opts.page || articlePage());
    }
    if (u.includes('upload.wikimedia.org')) {
      if (typeof opts.image === 'function') return opts.image(u, init, calls);
      return new Response(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), {
        status: 200, headers: { 'content-type': 'image/png' },
      });
    }
    return new Response('unexpected', { status: 404 });
  };
  return { fetchImpl, calls };
}

function pngBytes() {
  return new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
}

test('success shape, upstream query/parse calls and headers, no-store response', async () => {
  const { fetchImpl, calls } = routeFetch({ parseHtml: defaultParseHtml() });
  const res = await call('page/Success_Shape_Article', {}, { fetch: fetchImpl, cache: null });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('content-type'), /^application\/json/);
  const body = await res.json();
  assert.equal(body.title, 'Wigan Pier');
  assert.equal(body.url, 'https://en.wikipedia.org/wiki/Wigan_Pier');
  assert.equal(body.description, 'Pier in Wigan');
  assert.equal(body.text, 'Wigan Pier is a pier.\n\n== History ==\nBuilt in 1777.');
  assert.equal(typeof body.fetched, 'string');
  assert.ok(!Number.isNaN(Date.parse(body.fetched)));
  assert.equal(body.truncated, undefined);
  assert.ok(Array.isArray(body.blocks));
  assert.deepEqual(body.blocks, [{ type: 'p', runs: [{ text: 'Wigan Pier is a pier.' }] }]);

  assert.ok(calls.length > 1);
  const queryCall = calls.find((c) => c.url.includes('action=query'));
  const parseCall = calls.find((c) => c.url.includes('action=parse'));
  assert.ok(queryCall);
  assert.ok(queryCall.url.startsWith(wiki.upstream + '?'));
  assert.ok(queryCall.url.includes('action=query'));
  assert.ok(queryCall.url.includes('prop=extracts%7Cinfo%7Cdescription%7Cpageimages'));
  assert.ok(queryCall.url.includes('inprop=url'));
  assert.ok(queryCall.url.includes('explaintext=1'));
  assert.ok(queryCall.url.includes('exsectionformat=wiki'));
  assert.ok(queryCall.url.includes('piprop=thumbnail%7Cname'));
  assert.ok(queryCall.url.includes('pithumbsize=400'));
  assert.ok(queryCall.url.includes('redirects=1'));
  assert.ok(queryCall.url.includes('format=json'));
  assert.ok(queryCall.url.includes('formatversion=2'));
  assert.ok(queryCall.url.endsWith('&titles=Success_Shape_Article'));
  assert.equal(queryCall.headers.get('user-agent'), wiki.userAgent);
  assert.equal(queryCall.headers.get('api-user-agent'), wiki.userAgent);

  assert.ok(parseCall);
  assert.ok(parseCall.url.startsWith(wiki.upstream + '?'));
  assert.ok(parseCall.url.includes('action=parse'));
  assert.ok(parseCall.url.includes('prop=text'));
  assert.ok(parseCall.url.includes('disableeditsection=1'));
  assert.ok(parseCall.url.includes('disabletoc=1'));
  assert.ok(parseCall.url.includes('disablelimitreport=1'));
  assert.ok(parseCall.url.includes('redirects=1'));
  assert.ok(parseCall.url.includes('format=json'));
  assert.ok(parseCall.url.includes('formatversion=2'));
  assert.ok(parseCall.url.endsWith('&page=Success_Shape_Article'));
  assert.equal(parseCall.headers.get('user-agent'), wiki.userAgent);
  assert.equal(parseCall.headers.get('api-user-agent'), wiki.userAgent);
});

test('redirect-normalised title comes from the upstream page', async () => {
  const { fetchImpl, calls } = routeFetch({
    page: articlePage({ title: 'Wigan Pier', extract: 'Normalised.' }),
  });
  const res = await call('page/Wigan%20Pier_redirect_test', {}, { fetch: fetchImpl, cache: null });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.title, 'Wigan Pier');
  const queryCall = calls.find((c) => c.url.includes('action=query'));
  assert.ok(queryCall.url.includes('titles=Wigan%20Pier_redirect_test'));
});

test('missing page is 404 no such article', async () => {
  const { fetchImpl } = routeFetch({ page: { title: 'No Such Page', missing: true } });
  const res = await call('page/Missing_Article_Test', {}, { fetch: fetchImpl, cache: null });
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { error: 'no such article' });
});

test('upstream 429 passes through with retry-after', async () => {
  const { fetchImpl } = routeFetch({
    query: async () => new Response('{}', { status: 429, headers: { 'retry-after': '120' } }),
  });
  const res = await call('page/Rate_Limited_Article', {}, { fetch: fetchImpl, cache: null });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '120');
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('upstream 500 becomes 502', async () => {
  const { fetchImpl } = routeFetch({
    query: async () => new Response('oops', { status: 500 }),
  });
  const res = await call('page/Upstream_Failure_Article', {}, { fetch: fetchImpl, cache: null });
  assert.equal(res.status, 502);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('bad titles are 400 and never fetch upstream', async () => {
  const { fetchImpl, calls } = routeFetch();
  for (const path of ['page/', 'page/Bad%3FTitle', 'page/Bad%2FTitle', 'page/' + 'a'.repeat(201), 'page/Bad%0ATitle']) {
    const res = await call(path, {}, { fetch: fetchImpl, cache: null });
    assert.equal(res.status, 400, path);
  }
  assert.equal(calls.length, 0);
});

test('wrong method 405, OPTIONS 204, unknown path 404', async () => {
  const { fetchImpl, calls } = routeFetch();
  const post = await call('page/Wigan_Post_Test', { method: 'POST' }, { fetch: fetchImpl, cache: null });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
  const options = await call('page/Wigan_Options_Test', { method: 'OPTIONS' }, { fetch: fetchImpl, cache: null });
  assert.equal(options.status, 204);
  assert.equal(options.headers.get('allow'), 'GET');
  assert.equal(options.headers.get('cache-control'), 'no-store');
  const other = await call('other/Wigan', {}, { fetch: fetchImpl, cache: null });
  assert.equal(other.status, 404);
  assert.equal(calls.length, 0);
});

test('cross-origin 403, null origin allowed', async () => {
  const { fetchImpl, calls } = routeFetch({ page: articlePage({ extract: 'ok' }) });
  const forbidden = await call('page/Origin_Test_Article', { headers: { origin: 'https://evil.example' } }, { fetch: fetchImpl, cache: null });
  assert.equal(forbidden.status, 403);
  assert.equal(calls.length, 0);
  const opaque = await call('page/Null_Origin_Article', { headers: { origin: 'null' } }, { fetch: fetchImpl, cache: null });
  assert.equal(opaque.status, 200);
  assert.equal(calls.length, 2);
});

test('cache hit avoids a second fetch (Cache API and in-isolate map)', async () => {
  const { fetchImpl, calls } = routeFetch({
    page: articlePage({ extract: 'fresh' }),
    parseHtml: defaultParseHtml('fresh blocks'),
  });
  const cache = fakeCache();
  const first = await call('page/Cache_Hit_Article', {}, { fetch: fetchImpl, cache });
  assert.equal(first.status, 200);
  assert.equal(calls.length, 2);
  assert.deepEqual(cache.calls.put, ['https://wiki-cache.airis.invalid/page/Cache_Hit_Article']);
  const second = await call('page/Cache_Hit_Article', {}, { fetch: fetchImpl, cache });
  assert.equal(second.status, 200);
  assert.equal(calls.length, 2);
  const secondBody = await second.json();
  assert.equal(secondBody.text, 'fresh');
  assert.deepEqual(secondBody.blocks, [{ type: 'p', runs: [{ text: 'fresh blocks' }] }]);

  // Pre-populated Cache API entry (no in-isolate map entry yet) is used without fetching.
  const cachedBody = { title: 'Prewarmed', url: 'https://en.wikipedia.org/wiki/Prewarmed', description: '', text: 'from cache', fetched: new Date().toISOString() };
  const prewarmed = fakeCache({
    'https://wiki-cache.airis.invalid/page/Prewarmed_Article': new Response(JSON.stringify(cachedBody), { status: 200 }),
  });
  const before = calls.length;
  const hit = await call('page/Prewarmed_Article', {}, { fetch: fetchImpl, cache: prewarmed });
  assert.equal(hit.status, 200);
  assert.equal((await hit.json()).text, 'from cache');
  assert.equal(calls.length, before);
  assert.deepEqual(prewarmed.calls.match, ['https://wiki-cache.airis.invalid/page/Prewarmed_Article']);
});

test('long extracts are capped with truncated:true', async () => {
  const long = 'x'.repeat(120);
  const { fetchImpl } = routeFetch({ page: articlePage({ extract: long }) });
  const res = await call('page/Long_Extract_Article', {}, {
    fetch: fetchImpl, cache: null,
  });
  // uses contract maxTextChars; exercise the cap with a small injected config
  const req = request('page/Long_Extract_Article_Two');
  const url = new URL(req.url);
  const capped = await handleWiki({ ...wiki, maxTextChars: 10 }, req, {}, url, 'page/Long_Extract_Article_Two', {
    fetch: fetchImpl, cache: null,
  });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).truncated, undefined);
  assert.equal(capped.status, 200);
  const body = await capped.json();
  assert.equal(body.text.length, 10);
  assert.equal(body.truncated, true);
});

test('links: internal titles, fragments, underscores, percent-decoding, namespaces, in-page, external', () => {
  const one = (html) => htmlToBlocks(html).blocks;

  assert.deepEqual(one('<p><a href="/wiki/Wigan_Pier">Wigan Pier</a></p>'), [
    { type: 'p', runs: [{ text: 'Wigan Pier', title: 'Wigan Pier' }] },
  ]);
  assert.deepEqual(one('<p><a href="/wiki/Wigan_Pier#History">History</a></p>'), [
    { type: 'p', runs: [{ text: 'History', title: 'Wigan Pier' }] },
  ]);
  assert.deepEqual(one('<p><a href="/wiki/Caf%C3%A9_au_lait">Café</a></p>'), [
    { type: 'p', runs: [{ text: 'Café', title: 'Café au lait' }] },
  ]);
  assert.deepEqual(one('<p><a href="https://en.wikipedia.org/wiki/Wigan_Pier">Full</a></p>'), [
    { type: 'p', runs: [{ text: 'Full', title: 'Wigan Pier' }] },
  ]);
  assert.deepEqual(one('<p><a href="//en.wikipedia.org/wiki/Wigan_Pier">Proto</a></p>'), [
    { type: 'p', runs: [{ text: 'Proto', title: 'Wigan Pier' }] },
  ]);

  for (const href of [
    '/wiki/File:Wigan_Pier.jpg',
    '/wiki/Help:Contents',
    '/wiki/Category:Piers',
    '/wiki/Talk:Wigan',
    '/wiki/Template_talk:Foo',
    '#History',
  ]) {
    assert.deepEqual(one(`<p><a href="${href}">Visible</a></p>`), [
      { type: 'p', runs: [{ text: 'Visible' }] },
    ], href);
  }

  assert.deepEqual(one('<p><a href="https://example.com/x">Example</a></p>'), [
    { type: 'p', runs: [{ text: 'Example', href: 'https://example.com/x' }] },
  ]);
  assert.deepEqual(one('<p><a href="//example.com/y">Proto</a></p>'), [
    { type: 'p', runs: [{ text: 'Proto', href: 'https://example.com/y' }] },
  ]);
});

test('red links render as plain text', () => {
  const { blocks } = htmlToBlocks(
    '<p><a class="new" href="/wiki/Red_Link">Red link</a> ' +
    '<a href="/w/index.php?title=Other&redlink=1">Other</a> ' +
    '<a href="/wiki/Editable?action=edit">Editable</a></p>'
  );
  const runs = blocks[0].runs;
  assert.ok(runs.every((r) => r.title === undefined && r.href === undefined));
  const text = runs.map((r) => r.text).join('');
  assert.ok(text.includes('Red link'));
  assert.ok(text.includes('Other'));
  assert.ok(text.includes('Editable'));
});

test('sanitisation: scripts, styles, event attributes, dangerous schemes, dropped subtrees, entities', () => {
  const { blocks } = htmlToBlocks(`
    <div class="mw-parser-output">
      <p>Safe<script>alert(1)</script> text<style>.evil{color:red}</style> end</p>
      <p><img src="x.png" onerror="alert(2)"> After image</p>
      <p><a href="javascript:alert(3)">js</a>
         <a href="JAVASCRIPT:alert(4)">upper</a>
         <a href=" javascript:alert(5)">space</a>
         <a href="data:text/html,hi">data</a>
         <a href="vbscript:msgbox(1)">vb</a></p>
      <table><tr><td>Table Secret</td></tr></table>
      <div class="infobox">Infobox Secret</div>
      <div class="navbox">Navbox Secret</div>
      <div class="reflist">Reflist Secret</div>
      <p>Keep<sup class="reference">[1]</sup> this</p>
      <p>Tom &amp; Jerry &#8212; &#x2014; &mdash; &nbsp; &#39;ok&#39;</p>
    </div>
  `);
  const serialized = JSON.stringify(blocks);
  for (const bad of ['alert', '.evil', 'Table Secret', 'Infobox Secret', 'Navbox Secret', 'Reflist Secret', '[1]', 'onerror', '<script']) {
    assert.ok(!serialized.includes(bad), `unexpected ${bad} in ${serialized}`);
  }
  const allRuns = blocks.flatMap((b) => b.runs || []);
  assert.ok(allRuns.every((r) => r.href === undefined), 'dangerous hrefs must render as plain text');
  const allText = allRuns.map((r) => r.text).join('');
  assert.ok(allText.includes('js'));
  assert.ok(allText.includes('upper'));
  assert.ok(allText.includes('space'));
  assert.ok(allText.includes('data'));
  assert.ok(allText.includes('vb'));
  assert.ok(allText.includes('Keep this'));
  assert.ok(allText.includes('Tom & Jerry'));
  assert.ok(allText.includes('—'));
  assert.ok(allText.includes("'ok'"));
});

test('headings keep document order and lists become li blocks with ordered flag', () => {
  const { blocks } = htmlToBlocks(
    '<div class="mw-parser-output"><p>Lead</p>' +
    '<div class="mw-heading"><h2>History</h2></div><p>One</p>' +
    '<h3>Early</h3><p>Two</p><h1>Ignore</h1></div>'
  );
  assert.deepEqual(blocks.map((b) => b.type), ['p', 'h', 'p', 'h', 'p']);
  assert.deepEqual(blocks.filter((b) => b.type === 'h').map((b) => ({ level: b.level, text: b.text })), [
    { level: 2, text: 'History' },
    { level: 3, text: 'Early' },
  ]);
  assert.equal(blocks[0].runs.map((r) => r.text).join(''), 'Lead');

  const lists = htmlToBlocks(
    '<ul><li>One</li><li>Two<ul><li>Nested</li></ul></li></ul><ol><li>First</li></ol>'
  ).blocks;
  assert.deepEqual(
    lists.map((b) => ({ type: b.type, ordered: b.ordered, text: b.runs.map((r) => r.text).join('') })),
    [
      { type: 'li', ordered: false, text: 'One' },
      { type: 'li', ordered: false, text: 'Two' },
      { type: 'li', ordered: false, text: 'Nested' },
      { type: 'li', ordered: true, text: 'First' },
    ]
  );
});

test('figures become img blocks with upload src, file, filePage, caption runs; non-upload dropped', () => {
  const html = '<figure typeof="mw:File/Thumb"><a href="/wiki/File:Wigan_Pier.jpg">' +
    '<img src="//upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Wigan_Pier.jpg/400px-Wigan_Pier.jpg" width="400" height="300"></a>' +
    '<figcaption>A <a href="/wiki/Pier">pier</a> in Wigan</figcaption></figure>';
  const { blocks } = htmlToBlocks(html);
  assert.deepEqual(blocks, [{
    type: 'img',
    src: 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Wigan_Pier.jpg/400px-Wigan_Pier.jpg',
    file: 'Wigan Pier.jpg',
    filePage: 'https://en.wikipedia.org/wiki/File:Wigan_Pier.jpg',
    caption: [{ text: 'A ' }, { text: 'pier', title: 'Pier' }, { text: ' in Wigan' }],
    credit: 'Wikimedia Commons / Wikipedia — see file page for author and licence',
    width: 400,
    height: 300,
  }]);

  for (const src of [
    'https://example.com/a.jpg',
    'https://upload.wikimedia.org.evil.example/a.jpg',
    'http://upload.wikimedia.org/a.jpg',
  ]) {
    const out = htmlToBlocks(`<figure typeof="mw:File/Thumb"><img src="${src}"><figcaption>Bad</figcaption></figure>`);
    assert.equal(out.blocks.length, 0, src);
  }
});

test('thumb.wikimedia.org thumbnails are accepted and utm params stripped', () => {
  const { blocks } = htmlToBlocks('<figure typeof="mw:File/Thumb"><a href="/wiki/File:First_passenger_railway_1830.jpg" class="mw-file-description">' +
    '<img src="//thumb.wikimedia.org/wikipedia/commons/thumb/3/3f/First_passenger_railway_1830.jpg/250px-First_passenger_railway_1830.jpg?utm_source=en.wikipedia.org&amp;utm_campaign=parser&amp;utm_content=thumbnail" width="250" height="200"></a>' +
    '<figcaption>First train</figcaption></figure>');
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].src, 'https://thumb.wikimedia.org/wikipedia/commons/thumb/3/3f/First_passenger_railway_1830.jpg/250px-First_passenger_railway_1830.jpg');
  assert.equal(blocks[0].file, 'First passenger railway 1830.jpg');
  for (const src of ['https://thumb.wikimedia.org.evil.example/a.jpg', 'https://thumb.wikimedia.org:8443/a.jpg']) {
    assert.equal(htmlToBlocks(`<figure typeof="mw:File/Thumb"><img src="${src}"></figure>`).blocks.length, 0, src);
  }
});

test('MAX_IMAGES cap drops extra figure images', () => {
  const figs = Array.from({ length: 6 }, (_, i) =>
    `<figure typeof="mw:File/Thumb"><img src="//upload.wikimedia.org/wikipedia/commons/a/a1/Img_${i}.jpg" width="100"></figure>`
  ).join('');
  const { blocks } = htmlToBlocks(figs);
  assert.equal(blocks.length, 4);
  assert.deepEqual(blocks.map((b) => b.file), ['Img 0.jpg', 'Img 1.jpg', 'Img 2.jpg', 'Img 3.jpg']);
});

test('htmlToBlocks caps HTML length and text length with truncated:true', () => {
  const longHtml = '<p>one</p>'.repeat(20);
  const htmlCapped = htmlToBlocks(longHtml, { maxHtmlChars: 50 });
  assert.equal(htmlCapped.truncated, true);
  assert.ok(htmlCapped.blocks.length < 20);

  const textCapped = htmlToBlocks('<p>12345</p><p>67890</p><p>abcde</p>', { maxTextChars: 6 });
  assert.equal(textCapped.truncated, true);
  assert.equal(textCapped.blocks.length, 1);
});

test('backwards compat: text equals extract and blocks present when parse succeeds', async () => {
  const extract = 'Wigan Pier is a pier.\n\n== History ==\nBuilt in 1777.';
  const { fetchImpl } = routeFetch({
    page: articlePage({ extract }),
    parseHtml: defaultParseHtml('Parsed paragraph.'),
  });
  const res = await call('page/Backwards_Compat_Article', {}, { fetch: fetchImpl, cache: null });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.text, extract);
  assert.ok(Array.isArray(body.blocks));
  assert.deepEqual(body.blocks, [{ type: 'p', runs: [{ text: 'Parsed paragraph.' }] }]);
});

test('pageimages thumbnail becomes first block, duplicate figure removed, images inlined', async () => {
  const png = pngBytes();
  const page = articlePage({
    title: 'Main Image Article',
    extract: 'Extract text',
    pageimage: 'Main_image.png',
    thumbnail: {
      source: '//upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Main_image.png/400px-Main_image.png',
      width: 400,
      height: 300,
    },
  });
  const parseHtml = `<div class="mw-parser-output">
    <p>Body text</p>
    <figure typeof="mw:File/Thumb"><a href="/wiki/File:Main_image.png"><img src="//upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Main_image.png/400px-Main_image.png" width="400" height="300"></a><figcaption>Main caption</figcaption></figure>
    <figure typeof="mw:File/Thumb"><a href="/wiki/File:Second_image.png"><img src="//upload.wikimedia.org/wikipedia/commons/thumb/b/b2/Second_image.png/220px-Second_image.png" width="220" height="160"></a><figcaption>Second caption</figcaption></figure>
  </div>`;
  const { fetchImpl, calls } = routeFetch({
    page, parseHtml,
    image: async () => new Response(png, { status: 200, headers: { 'content-type': 'image/png' } }),
  });
  const res = await call('page/Main_Image_Article', {}, { fetch: fetchImpl, cache: null });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.blocks[0].type, 'img');
  assert.equal(body.blocks[0].file, 'Main image.png');
  assert.equal(body.blocks[0].src, 'https://upload.wikimedia.org/wikipedia/commons/thumb/a/a1/Main_image.png/400px-Main_image.png');
  assert.deepEqual(body.blocks[0].caption, [{ text: 'Main caption' }]);
  assert.equal(body.blocks[0].width, 400);
  assert.equal(body.blocks[0].height, 300);

  const images = body.blocks.filter((b) => b.type === 'img');
  assert.equal(images.length, 2);
  assert.equal(images.filter((b) => b.file.toLowerCase() === 'main image.png').length, 1);
  assert.equal(images[1].file, 'Second image.png');
  const expectedData = 'data:image/png;base64,' + Buffer.from(png).toString('base64');
  assert.equal(images[0].data, expectedData);
  assert.equal(images[1].data, expectedData);

  const imageCalls = calls.filter((c) => c.url.includes('upload.wikimedia.org'));
  assert.equal(imageCalls.length, 2);
  assert.equal(imageCalls[0].headers.get('user-agent'), wiki.userAgent);
  assert.equal(imageCalls[0].headers.get('api-user-agent'), wiki.userAgent);
});

test('image inlining skips svg, oversize bodies, and failures; result still caches', async () => {
  const page = articlePage({
    title: 'Image Limits Article',
    extract: 'Extract',
    pageimage: undefined,
    thumbnail: undefined,
  });
  const fig = (name) =>
    `<figure typeof="mw:File/Thumb"><img src="//upload.wikimedia.org/wikipedia/commons/a/a1/${name}"></figure>`;
  const parseHtml = fig('Good.png') + fig('Svg.svg') + fig('Big.png') + fig('Broken.png');
  const { fetchImpl } = routeFetch({
    page, parseHtml,
    image: async (u) => {
      if (u.includes('Good.png')) return new Response(pngBytes(), { status: 200, headers: { 'content-type': 'image/png' } });
      if (u.includes('Svg.svg')) return new Response('<svg></svg>', { status: 200, headers: { 'content-type': 'image/svg+xml' } });
      if (u.includes('Big.png')) return new Response(new Uint8Array(120001), { status: 200, headers: { 'content-type': 'image/png' } });
      return new Response('gone', { status: 500 });
    },
  });
  const cache = fakeCache();
  const res = await call('page/Image_Limits_Article', {}, { fetch: fetchImpl, cache });
  assert.equal(res.status, 200);
  const body = await res.json();
  const images = body.blocks.filter((b) => b.type === 'img');
  assert.equal(images.length, 4);
  const byFile = Object.fromEntries(images.map((b) => [b.file, b]));
  assert.equal(byFile['Good.png'].data, 'data:image/png;base64,' + Buffer.from(pngBytes()).toString('base64'));
  assert.equal(byFile['Svg.svg'].data, undefined);
  assert.equal(byFile['Big.png'].data, undefined);
  assert.equal(byFile['Broken.png'].data, undefined);
  assert.equal(cache.calls.put.length, 1);
});

test('handleWiki caps total images including the pageimages main image', async () => {
  const page = articlePage({
    title: 'Main Cap Article',
    extract: 'Cap',
    pageimage: 'Main.png',
    thumbnail: {
      source: '//upload.wikimedia.org/wikipedia/commons/a/a1/Main.png',
      width: 100,
      height: 100,
    },
  });
  const figs = ['A.png', 'B.png', 'C.png', 'D.png']
    .map((name) => `<figure typeof="mw:File/Thumb"><img src="//upload.wikimedia.org/wikipedia/commons/a/a1/${name}"></figure>`)
    .join('');
  const { fetchImpl } = routeFetch({ page, parseHtml: figs });
  const res = await call('page/Main_Cap_Article', {}, { fetch: fetchImpl, cache: null });
  assert.equal(res.status, 200);
  const body = await res.json();
  const images = body.blocks.filter((b) => b.type === 'img');
  assert.equal(images.length, 4);
  assert.deepEqual(images.map((b) => b.file), ['Main.png', 'A.png', 'B.png', 'C.png']);
});

test('parse failure (500 or bad JSON) returns 200 text without blocks and is not cached', async () => {
  const cases = [
    {
      label: '500',
      title: 'Parse_Failure_500_Article',
      parse: async () => new Response('boom', { status: 500 }),
    },
    {
      label: 'bad JSON',
      title: 'Parse_Failure_Json_Article',
      parse: async () => new Response('not json', { status: 200, headers: { 'content-type': 'application/json' } }),
    },
  ];
  for (const tc of cases) {
    let queryCalls = 0;
    let parseCalls = 0;
    const page = articlePage({ title: 'Parse Failure', extract: 'Still text.' });
    const { fetchImpl } = routeFetch({
      query: async () => { queryCalls++; return pageResponse(page); },
      parse: async () => { parseCalls++; return tc.parse(); },
    });
    const cache = fakeCache();

    const first = await call(`page/${tc.title}`, {}, { fetch: fetchImpl, cache });
    assert.equal(first.status, 200, tc.label);
    const body1 = await first.json();
    assert.equal(body1.text, 'Still text.', tc.label);
    assert.equal('blocks' in body1, false, tc.label);
    assert.equal(cache.calls.put.length, 0, tc.label);

    const second = await call(`page/${tc.title}`, {}, { fetch: fetchImpl, cache });
    assert.equal(second.status, 200, tc.label);
    const body2 = await second.json();
    assert.equal(body2.text, 'Still text.', tc.label);
    assert.equal('blocks' in body2, false, tc.label);
    assert.equal(queryCalls, 2, tc.label);
    assert.equal(parseCalls, 2, tc.label);
    assert.equal(cache.calls.put.length, 0, tc.label);
  }
});
