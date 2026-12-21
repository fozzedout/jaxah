// Wikipedia article text through the Worker (rules in airis.contract.json -> worker.wiki).
// Pure fetch API: the Worker and scripts/dev.mjs both run this; mediawiki is never called
// from the browser. Successful articles are cached for 24h in the Workers Cache API when
// caches exists, plus a small in-isolate Map as a second layer. Client responses are no-store.

const json = (status, body, extra) =>
  new Response(JSON.stringify(body), {
    status,
    headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, extra || {}),
  });

const CACHE_ORIGIN = 'https://wiki-cache.airis.invalid';
const MEM_MAX = 50;
const memCache = new Map();

function memGet(key, now) {
  const entry = memCache.get(key);
  if (!entry) return null;
  if (entry.expires <= now) { memCache.delete(key); return null; }
  return entry.body;
}

function memSet(key, body, ttlSeconds, now) {
  if (memCache.has(key)) memCache.delete(key);
  memCache.set(key, { body, expires: now + ttlSeconds * 1000 });
  while (memCache.size > MEM_MAX) memCache.delete(memCache.keys().next().value);
}

function parsePath(path) {
  if (!path.startsWith('page/')) return { status: 404, error: 'not found' };
  const raw = path.slice('page/'.length);
  let title;
  try { title = decodeURIComponent(raw); } catch { return { status: 400, error: 'bad title' }; }
  if (title.length < 1 || title.length > 200) return { status: 400, error: 'bad title' };
  if (/[\/\\#<>\[\]{}|?]/.test(title) || /[\u0000-\u001f\u007f]/.test(title)) return { status: 400, error: 'bad title' };
  return { title };
}

/**
 * Handle /api/wiki/*. path is the raw path after /api/wiki/ (from lib/router.js).
 * deps: { fetch, cache } injectable for tests; defaults to globalThis.fetch and
 * (typeof caches !== 'undefined' ? caches.default : null).
 */
export async function handleWiki(wiki, request, env, url, path, deps) {
  const parsed = parsePath(path);
  if (parsed.error) return json(parsed.status, { error: parsed.error });

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { allow: 'GET', 'cache-control': 'no-store' } });
  }
  if (request.method !== 'GET') return json(405, { error: 'method not allowed' }, { allow: 'GET' });

  // Same rule as the other routes: absent, same-origin, or null (opaque-origin app frames).
  const origin = request.headers.get('origin');
  if (origin !== null && origin !== 'null' && origin !== url.origin) {
    return json(403, { error: 'cross-origin requests are refused' });
  }

  const title = parsed.title;
  const cfg = wiki || {};
  const ttl = Number.isFinite(cfg.cacheSeconds) ? cfg.cacheSeconds : 86400;
  const maxChars = Number.isFinite(cfg.maxTextChars) ? cfg.maxTextChars : 200000;
  const fetchImpl = (deps && deps.fetch) || globalThis.fetch;
  const cache = deps && Object.prototype.hasOwnProperty.call(deps, 'cache')
    ? deps.cache
    : (typeof caches !== 'undefined' && caches && caches.default ? caches.default : null);
  const cacheKey = `${CACHE_ORIGIN}/page/${title}`;

  const now = Date.now();
  const memo = memGet(cacheKey, now);
  if (memo) return json(200, memo);

  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        const body = await hit.json();
        memSet(cacheKey, body, ttl, now);
        return json(200, body);
      }
    } catch {}
  }

  const base = cfg.upstream || 'https://en.wikipedia.org/w/api.php';
  const ua = cfg.userAgent || 'airis-os/1.0 (+https://jaxah.com)';
  const upstreamUrl = base +
    '?action=query&prop=extracts%7Cinfo%7Cdescription&inprop=url&explaintext=1&exsectionformat=wiki&redirects=1&format=json&formatversion=2&titles=' +
    encodeURIComponent(title);

  let upstream;
  try {
    upstream = await fetchImpl(upstreamUrl, {
      method: 'GET',
      headers: { 'user-agent': ua, 'api-user-agent': ua },
    });
  } catch {
    return json(502, { error: 'upstream unreachable' });
  }

  if (upstream.status === 429) {
    const retry = upstream.headers.get('retry-after');
    return json(429, { error: 'rate limited' }, { 'retry-after': retry || '60' });
  }
  if (!upstream.ok) return json(502, { error: 'upstream failed' });

  let data;
  try { data = await upstream.json(); } catch { return json(502, { error: 'upstream failed' }); }
  const page = data && data.query && Array.isArray(data.query.pages) ? data.query.pages[0] : null;
  if (!page || page.missing || page.invalid) return json(404, { error: 'no such article' });

  const articleTitle = page.title || title;
  let text = typeof page.extract === 'string' ? page.extract : '';
  let truncated = false;
  if (text.length > maxChars) { text = text.slice(0, maxChars); truncated = true; }

  const body = {
    title: articleTitle,
    url: page.fullurl || page.canonicalurl || ('https://en.wikipedia.org/wiki/' + encodeURIComponent(articleTitle.replace(/ /g, '_'))),
    description: page.description || '',
    text,
    fetched: new Date().toISOString(),
  };
  if (truncated) body.truncated = true;

  memSet(cacheKey, body, ttl, Date.now());
  if (cache) {
    try {
      await cache.put(cacheKey, new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `max-age=${ttl}` },
      }));
    } catch {}
  }
  return json(200, body);
}
