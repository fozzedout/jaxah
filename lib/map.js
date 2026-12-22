// Map lookups and raster tiles through the Worker (rules in
// airis.contract.json -> worker.map). Pure fetch API: the Worker and
// scripts/dev.mjs both run this; Nominatim and OpenStreetMap tiles are never
// called from the browser.
//
// Public lookups and tiles are cached (30 days / 7 days) in the Workers Cache
// API when caches exists, plus a small in-isolate Map as a second layer.
// Nominatim requests are serialised in the isolate with at least 1.1 s between
// starts. Client responses are no-store and errors never echo the query.

const json = (status, body, extra) =>
  new Response(JSON.stringify(body), {
    status,
    headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, extra || {}),
  });

const CACHE_ORIGIN = 'https://map-cache.airis.invalid';
const MEM_MAX = 50;
const memCache = new Map();

let nominatimTail = Promise.resolve();
let nominatimLastStart = 0;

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

function bytesToBase64(bytes) {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    const slice = bytes.subarray(i, i + chunk);
    binary += String.fromCharCode.apply(null, slice);
  }
  if (typeof btoa === 'function') return btoa(binary);
  return Buffer.from(binary, 'binary').toString('base64');
}

function parseIntStrict(s) {
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

function parsePath(path, cfg) {
  if (path.startsWith('find/')) {
    const raw = path.slice('find/'.length);
    if (raw.indexOf('/') !== -1) return { status: 404, error: 'not found' };
    let query;
    try { query = decodeURIComponent(raw); } catch { return { status: 400, error: 'bad query' }; }
    query = query.replace(/\s+/g, ' ').trim();
    const min = Number.isFinite(cfg.minQueryChars) ? cfg.minQueryChars : 2;
    const max = Number.isFinite(cfg.maxQueryChars) ? cfg.maxQueryChars : 200;
    if (query.length < min || query.length > max || /[\u0000-\u001f\u007f]/.test(query)) {
      return { status: 400, error: 'bad query' };
    }
    return { type: 'find', query };
  }
  if (path.startsWith('tile/')) {
    const raw = path.slice('tile/'.length);
    const parts = raw.split('/');
    if (parts.length !== 3) return { status: 404, error: 'not found' };
    const z = parseIntStrict(parts[0]);
    const x = parseIntStrict(parts[1]);
    const y = parseIntStrict(parts[2]);
    const maxZ = Number.isFinite(cfg.maxZoom) ? cfg.maxZoom : 18;
    if (z === null || x === null || y === null || z < 0 || z > maxZ) return { status: 400, error: 'bad tile' };
    const n = Math.pow(2, z);
    if (x < 0 || y < 0 || x >= n || y >= n) return { status: 400, error: 'bad tile' };
    return { type: 'tile', z, x, y };
  }
  return { status: 404, error: 'not found' };
}

function scheduleNominatim(fn, minInterval, deps) {
  const now = deps && typeof deps.now === 'function' ? deps.now : () => Date.now();
  const sleep = deps && typeof deps.sleep === 'function'
    ? deps.sleep
    : (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const run = async () => {
    const wait = nominatimLastStart + minInterval - now();
    if (wait > 0) await sleep(wait);
    nominatimLastStart = now();
    return fn();
  };
  const p = nominatimTail.then(run, run);
  nominatimTail = p.then(() => {}, () => {});
  return p;
}

async function cacheGet(cache, key, ttl, now) {
  const memo = memGet(key, now);
  if (memo) return memo;
  if (!cache) return null;
  try {
    const hit = await cache.match(key);
    if (!hit) return null;
    const body = await hit.json();
    memSet(key, body, ttl, now);
    return body;
  } catch {
    return null;
  }
}

async function cachePut(cache, key, body, ttl, now) {
  memSet(key, body, ttl, now);
  if (!cache) return;
  try {
    await cache.put(key, new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': `max-age=${ttl}` },
    }));
  } catch {}
}

/**
 * Handle /api/map/*. path is the raw path after /api/map/ (from lib/router.js).
 * deps: { fetch, cache, now, sleep } injectable for tests; defaults to
 * globalThis.fetch, caches.default and real timers.
 */
export async function handleMap(map, request, env, url, path, deps) {
  const cfg = map || {};
  const parsed = parsePath(path, cfg);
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

  const fetchImpl = (deps && deps.fetch) || globalThis.fetch;
  const cache = deps && Object.prototype.hasOwnProperty.call(deps, 'cache')
    ? deps.cache
    : (typeof caches !== 'undefined' && caches && caches.default ? caches.default : null);
  const nowFn = deps && typeof deps.now === 'function' ? deps.now : () => Date.now();
  const ua = cfg.userAgent || 'airis-os/1.0 (+https://jaxah.com)';

  if (parsed.type === 'find') {
    const ttl = Number.isFinite(cfg.findCacheSeconds) ? cfg.findCacheSeconds : 2592000;
    const key = `${CACHE_ORIGIN}/find/${encodeURIComponent(parsed.query.toLowerCase())}`;
    const cached = await cacheGet(cache, key, ttl, nowFn());
    if (cached) return json(200, cached);

    const base = cfg.upstream || 'https://nominatim.openstreetmap.org/search';
    const queryUrl = base + '?format=jsonv2&limit=1&accept-language=en&q=' + encodeURIComponent(parsed.query);
    const headers = { 'user-agent': ua, 'accept': 'application/json' };
    const minInterval = Number.isFinite(cfg.minIntervalMs) ? cfg.minIntervalMs : 1100;

    let upstream;
    try {
      upstream = await scheduleNominatim(
        () => fetchImpl(queryUrl, { method: 'GET', headers }),
        minInterval,
        deps
      );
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
    let found = null;
    if (Array.isArray(data) && data[0] && typeof data[0] === 'object') {
      const item = data[0];
      const lat = Number(item.lat);
      const lon = Number(item.lon);
      if (Number.isFinite(lat) && Number.isFinite(lon) && lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180) {
        found = {
          lat,
          lon,
          name: String(item.display_name == null ? '' : item.display_name),
          type: String(item.type == null ? '' : item.type),
        };
      }
    }
    const body = { found };
    await cachePut(cache, key, body, ttl, nowFn());
    return json(200, body);
  }

  const { z, x, y } = parsed;
  const ttl = Number.isFinite(cfg.tileCacheSeconds) ? cfg.tileCacheSeconds : 604800;
  const key = `${CACHE_ORIGIN}/tile/${z}/${x}/${y}`;
  const cached = await cacheGet(cache, key, ttl, nowFn());
  if (cached) return json(200, cached);

  const tileBase = (cfg.tileUpstream || 'https://tile.openstreetmap.org').replace(/\/+$/, '');
  const tileUrl = `${tileBase}/${z}/${x}/${y}.png`;
  const headers = { 'user-agent': ua, 'accept': 'image/png' };
  let upstream;
  try {
    upstream = await fetchImpl(tileUrl, { method: 'GET', headers });
  } catch {
    return json(502, { error: 'upstream unreachable' });
  }
  if (upstream.status === 429) {
    const retry = upstream.headers && upstream.headers.get ? upstream.headers.get('retry-after') : '';
    return json(429, { error: 'rate limited' }, { 'retry-after': retry || '60' });
  }
  if (!upstream.ok) return json(502, { error: 'upstream failed' });
  const ctRaw = String((upstream.headers && upstream.headers.get && upstream.headers.get('content-type')) || '')
    .split(';')[0].trim().toLowerCase();
  if (ctRaw && !ctRaw.startsWith('image/')) return json(502, { error: 'upstream failed' });
  let bytes;
  try {
    bytes = new Uint8Array(await upstream.arrayBuffer());
  } catch {
    return json(502, { error: 'upstream failed' });
  }
  // The tile endpoint is always PNG (z/x/y.png); contract shape is data:image/png.
  const body = { data: `data:image/png;base64,${bytesToBase64(bytes)}` };
  await cachePut(cache, key, body, ttl, nowFn());
  return json(200, body);
}
