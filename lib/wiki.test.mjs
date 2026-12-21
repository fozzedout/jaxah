import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleWiki } from './wiki.js';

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

test('success shape, upstream query and headers, no-store response', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, headers: new Headers(init.headers) });
    return pageResponse(articlePage());
  };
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
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.startsWith(wiki.upstream + '?'));
  assert.ok(calls[0].url.includes('action=query'));
  assert.ok(calls[0].url.includes('prop=extracts%7Cinfo%7Cdescription'));
  assert.ok(calls[0].url.includes('inprop=url'));
  assert.ok(calls[0].url.includes('explaintext=1'));
  assert.ok(calls[0].url.includes('exsectionformat=wiki'));
  assert.ok(calls[0].url.includes('redirects=1'));
  assert.ok(calls[0].url.includes('format=json'));
  assert.ok(calls[0].url.includes('formatversion=2'));
  assert.ok(calls[0].url.endsWith('&titles=Success_Shape_Article'));
  assert.equal(calls[0].headers.get('user-agent'), wiki.userAgent);
  assert.equal(calls[0].headers.get('api-user-agent'), wiki.userAgent);
});

test('redirect-normalised title comes from the upstream page', async () => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(url);
    return pageResponse(articlePage({ title: 'Wigan Pier', extract: 'Normalised.' }));
  };
  const res = await call('page/Wigan%20Pier_redirect_test', {}, { fetch: fetchImpl, cache: null });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.title, 'Wigan Pier');
  assert.ok(calls[0].includes('titles=Wigan%20Pier_redirect_test'));
});

test('missing page is 404 no such article', async () => {
  const fetchImpl = async () => pageResponse({ title: 'No Such Page', missing: true });
  const res = await call('page/Missing_Article_Test', {}, { fetch: fetchImpl, cache: null });
  assert.equal(res.status, 404);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await res.json(), { error: 'no such article' });
});

test('upstream 429 passes through with retry-after', async () => {
  const fetchImpl = async () => new Response('{}', { status: 429, headers: { 'retry-after': '120' } });
  const res = await call('page/Rate_Limited_Article', {}, { fetch: fetchImpl, cache: null });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get('retry-after'), '120');
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('upstream 500 becomes 502', async () => {
  const fetchImpl = async () => new Response('oops', { status: 500 });
  const res = await call('page/Upstream_Failure_Article', {}, { fetch: fetchImpl, cache: null });
  assert.equal(res.status, 502);
  assert.equal(res.headers.get('cache-control'), 'no-store');
});

test('bad titles are 400 and never fetch upstream', async () => {
  let fetched = 0;
  const fetchImpl = async () => { fetched++; return pageResponse(articlePage()); };
  for (const path of ['page/', 'page/Bad%3FTitle', 'page/Bad%2FTitle', 'page/' + 'a'.repeat(201), 'page/Bad%0ATitle']) {
    const res = await call(path, {}, { fetch: fetchImpl, cache: null });
    assert.equal(res.status, 400, path);
  }
  assert.equal(fetched, 0);
});

test('wrong method 405, OPTIONS 204, unknown path 404', async () => {
  let fetched = 0;
  const fetchImpl = async () => { fetched++; return pageResponse(articlePage()); };
  const post = await call('page/Wigan_Post_Test', { method: 'POST' }, { fetch: fetchImpl, cache: null });
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET');
  const options = await call('page/Wigan_Options_Test', { method: 'OPTIONS' }, { fetch: fetchImpl, cache: null });
  assert.equal(options.status, 204);
  assert.equal(options.headers.get('allow'), 'GET');
  assert.equal(options.headers.get('cache-control'), 'no-store');
  const other = await call('other/Wigan', {}, { fetch: fetchImpl, cache: null });
  assert.equal(other.status, 404);
  assert.equal(fetched, 0);
});

test('cross-origin 403, null origin allowed', async () => {
  let fetched = 0;
  const fetchImpl = async () => { fetched++; return pageResponse(articlePage({ extract: 'ok' })); };
  const forbidden = await call('page/Origin_Test_Article', { headers: { origin: 'https://evil.example' } }, { fetch: fetchImpl, cache: null });
  assert.equal(forbidden.status, 403);
  assert.equal(fetched, 0);
  const opaque = await call('page/Null_Origin_Article', { headers: { origin: 'null' } }, { fetch: fetchImpl, cache: null });
  assert.equal(opaque.status, 200);
  assert.equal(fetched, 1);
});

test('cache hit avoids a second fetch (Cache API and in-isolate map)', async () => {
  let fetched = 0;
  const fetchImpl = async () => { fetched++; return pageResponse(articlePage({ extract: 'fresh' })); };
  const cache = fakeCache();
  const first = await call('page/Cache_Hit_Article', {}, { fetch: fetchImpl, cache });
  assert.equal(first.status, 200);
  assert.equal(fetched, 1);
  assert.deepEqual(cache.calls.put, ['https://wiki-cache.airis.invalid/page/Cache_Hit_Article']);
  const second = await call('page/Cache_Hit_Article', {}, { fetch: fetchImpl, cache });
  assert.equal(second.status, 200);
  assert.equal(fetched, 1);
  assert.equal((await second.json()).text, 'fresh');

  // Pre-populated Cache API entry (no in-isolate map entry yet) is used without fetching.
  const cachedBody = { title: 'Prewarmed', url: 'https://en.wikipedia.org/wiki/Prewarmed', description: '', text: 'from cache', fetched: new Date().toISOString() };
  const prewarmed = fakeCache({
    'https://wiki-cache.airis.invalid/page/Prewarmed_Article': new Response(JSON.stringify(cachedBody), { status: 200 }),
  });
  const hit = await call('page/Prewarmed_Article', {}, { fetch: fetchImpl, cache: prewarmed });
  assert.equal(hit.status, 200);
  assert.equal((await hit.json()).text, 'from cache');
  assert.equal(fetched, 1);
  assert.deepEqual(prewarmed.calls.match, ['https://wiki-cache.airis.invalid/page/Prewarmed_Article']);
});

test('long extracts are capped with truncated:true', async () => {
  const long = 'x'.repeat(120);
  const fetchImpl = async () => pageResponse(articlePage({ extract: long }));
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
