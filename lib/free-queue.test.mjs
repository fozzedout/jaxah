import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FreeQueueCore, memoryStore, stripThink, rateLimitKind, classifyIntent, usageRecord, localFreeNamespace } from './free-queue.js';
import { handleApi } from './router.js';

const contract = JSON.parse(readFileSync(new URL('../airis.contract.json', import.meta.url), 'utf8'));
const ok = (text) => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
const r429 = (h) => new Response('{}', { status: 429, headers: h || {} });
const env = { OPENROUTER_KEY: 'k', OWN_HARDWARE_BASE: 'http://own/v1' };
const ask = (q, text = 'hi', consent) => q.submit({ messages: [{ role: 'user', content: text }], consent }, 'c' + Math.random());

// Scripted upstream: OpenRouter answers from `plan` in order; own hardware always answers.
function rig(plan, e = env) {
  const calls = [];
  const fetchImpl = async (url) => {
    const who = url.startsWith('https://openrouter.ai') ? 'or' : 'own';
    calls.push(who);
    if (who === 'own') return ok('<think>x</think>local');
    const next = plan.shift();
    return next === 429 ? r429() : ok('cloud');
  };
  return { q: new FreeQueueCore({ env: e, fetchImpl, store: memoryStore() }), calls };
}

test('job tries OpenRouter first and answers from it', async () => {
  const { q, calls } = rig([200]);
  const b = await (await ask(q)).json();
  assert.equal(b.route, 'openrouter');
  assert.equal(b.reply, 'cloud');
  assert.deepEqual(calls, ['or']);
});

test('429 falls back per job; the next job re-probes OpenRouter fresh', async () => {
  const { q, calls } = rig([429, 200]);
  const a = await (await ask(q)).json();
  assert.equal(a.route, 'own-hardware');
  assert.equal(a.reply, 'local', 'reply is stripped up to the last </think>');
  const b = await (await ask(q)).json();
  assert.equal(b.route, 'openrouter');
  assert.deepEqual(calls, ['or', 'own', 'or']);
});

test('no chaining: a 429 right after a fallback is refused, and the job after may fall back again', async () => {
  const { q, calls } = rig([429, 429, 429]);
  const a = await ask(q);
  assert.equal((await a.json()).route, 'own-hardware');
  const b = await ask(q);
  assert.equal(b.status, 429);
  assert.equal((await b.json()).reason, 'no chained fallback');
  const c = await ask(q);
  assert.equal((await c.json()).route, 'own-hardware');
  assert.deepEqual(calls, ['or', 'own', 'or', 'or', 'own']);
});

test('unconfigured server is a 503 error, never a stub reply', async () => {
  const { q, calls } = rig([], {});
  const r = await ask(q);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).reply, undefined);
  assert.deepEqual(calls, []);
});

test('jobs run one at a time in arrival order (the queue is the rate limiter)', async () => {
  let running = 0, peak = 0;
  const order = [];
  const q = new FreeQueueCore({ env, store: memoryStore(), fetchImpl: async (url, init) => {
    running++; peak = Math.max(peak, running);
    await new Promise((r) => setTimeout(r, 5));
    running--;
    order.push(JSON.parse(init.body).messages.at(-1).content);
    return ok('x');
  } });
  const rs = await Promise.all(['1', '2', '3'].map((t) => ask(q, t)));
  assert.equal(peak, 1);
  assert.deepEqual(order, ['1', '2', '3']);
  assert.deepEqual((await Promise.all(rs.map((r) => r.json()))).map((b) => b.queuedAhead), [0, 1, 2]);
});

test('one job per client and a bounded queue', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  const q = new FreeQueueCore({ env, store: memoryStore(), limits: { maxQueue: 2 }, fetchImpl: async () => { await gate; return ok('x'); } });
  const first = q.submit({ messages: [{ role: 'user', content: 'a' }] }, 'same');
  assert.equal((await q.submit({ messages: [{ role: 'user', content: 'b' }] }, 'same')).status, 429);
  const second = q.submit({ messages: [{ role: 'user', content: 'c' }] }, 'other');
  assert.equal((await q.submit({ messages: [{ role: 'user', content: 'd' }] }, 'third')).status, 503);
  release();
  assert.equal((await first).status, 200);
  assert.equal((await second).status, 200);
});

test('rate-limit headers distinguish burst from daily caps', () => {
  const now = 1_800_000_000_000;
  assert.equal(rateLimitKind(new Headers({ 'x-ratelimit-reset': String(now + 30e3) }), now), 'burst');
  assert.equal(rateLimitKind(new Headers({ 'x-ratelimit-reset': String(now + 8 * 3600e3) }), now), 'daily');
  assert.equal(rateLimitKind(new Headers({ 'x-ratelimit-limit': '50' }), now), 'daily');
  assert.equal(rateLimitKind(new Headers({}), now), 'unknown');
});

test('stripThink cuts to the last </think> and drops an unclosed tail', () => {
  assert.equal(stripThink('<think>a</think>b<think>c</think> done'), 'done');
  assert.equal(stripThink('answer <think>still going'), 'answer');
});

test('usage capture: only with consent; note/diary text never kept; misses flagged; retention pruned', async () => {
  let t = 1_800_000_000_000;
  const store = memoryStore();
  const q = new FreeQueueCore({ env, store, now: () => t, fetchImpl: async () => ok('x') });
  assert.equal((await (await ask(q, 'open todo')).json()).usageRecorded, false);
  assert.equal(store.count(), 0);
  await ask(q, 'open the desk app', true);
  await ask(q, 'dear diary, today I felt sad about Sam', true);
  await ask(q, 'flibber the wotsit', true);
  assert.equal(store.rows[0].intent, 'open_app');
  assert.equal(store.rows[0].slots.app, 'desk');
  assert.equal(store.rows[1].intent, 'diary');
  assert.equal(store.rows[1].phrasing, null);
  assert.equal(store.rows[2].miss, true);
  t += 31 * 86400e3;
  await ask(q, 'hello', true);
  assert.equal(store.count(), 1, 'rows older than 30 days are deleted');
});

test('phrasing is scrubbed of emails, links and numbers', () => {
  const r = usageRecord('search for bob@example.com https://x.y and 07700 900123');
  assert.equal(r.phrasing, 'search for [email] [url] and [number]');
  assert.equal(classifyIntent('make it dark theme').slots.theme, 'dark');
});

test('router: /api/free goes to the bound queue; unbound is 503; refusals follow the contract', async () => {
  const envB = Object.assign({}, env, { FREE_QUEUE: localFreeNamespace({}) });
  const st = await handleApi(contract.worker, new Request('http://x/api/free/status'), envB);
  assert.equal(st.status, 200);
  const chat = await handleApi(contract.worker, new Request('http://x/api/free/chat', { method: 'POST', headers: { origin: 'null' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'hi' }] }) }), envB);
  assert.equal(chat.status, 503, 'queue bound without OPENROUTER_KEY is an error');
  assert.equal((await handleApi(contract.worker, new Request('http://x/api/free/status'), {})).status, 503);
  for (const t of contract.tests.apiMustRefuse.filter((t) => t.path.startsWith('/api/free'))) {
    const headers = t.origin ? { origin: t.origin } : {};
    const r = await handleApi(contract.worker, new Request('http://x' + t.path, { method: t.method, headers, body: t.method === 'POST' ? '{}' : undefined }), envB);
    assert.equal(r.status, t.status, t.method + ' ' + t.path);
  }
});
