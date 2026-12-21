import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FreeQueueCore, memoryStore, stripThink, rateLimitKind, classifyIntent, usageRecord, localFreeNamespace } from './free-queue.js';
import { handleApi } from './router.js';

const contract = JSON.parse(readFileSync(new URL('../airis.contract.json', import.meta.url), 'utf8'));
const ok = (text) => new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
const r429 = (h) => new Response('{}', { status: 429, headers: h || {} });
const env = { OPENROUTER_KEY: 'k', OWN_HARDWARE_BASE: 'http://own/v1', OWN_HARDWARE_MODEL: 'LFM2.5-1.2B' };
const ask = (q, text = 'hi', consent) => q.submit({ messages: [{ role: 'user', content: text }], consent }, 'c' + Math.random());
const chat = (q, extra = {}) => q.submit(Object.assign({ messages: [{ role: 'user', content: 'hi' }] }, extra), 'c' + Math.random());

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
  assert.equal(b.reply, 'cloud');
  assert.equal(q.served.openrouter, 1);
  assert.equal(q.served.ownHardware, 0);
  assert.deepEqual(calls, ['or']);
});

test('429 falls back per job; the next job re-probes OpenRouter fresh', async () => {
  const { q, calls } = rig([429, 200]);
  const a = await (await ask(q)).json();
  assert.equal(a.reply, 'local', 'reply is stripped up to the last </think>');
  const b = await (await ask(q)).json();
  assert.equal(b.reply, 'cloud');
  assert.equal(q.served.ownHardware, 1);
  assert.equal(q.served.openrouter, 1);
  assert.deepEqual(calls, ['or', 'own', 'or']);
});

test('no chaining: a 429 right after a fallback is refused, and the job after may fall back again', async () => {
  const { q, calls } = rig([429, 429, 429]);
  const a = await ask(q);
  assert.equal((await a.json()).reply, 'local');
  const b = await ask(q);
  assert.equal(b.status, 429);
  const bb = await b.json();
  assert.equal(bb.error, 'free lane busy, try again shortly');
  assert.equal('reason' in bb, false);
  const c = await ask(q);
  assert.equal((await c.json()).reply, 'local');
  assert.equal(q.served.ownHardware, 2);
  assert.equal(q.served.refused429, 1);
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

test('own-hardware-only env answers without OpenRouter', async () => {
  const calls = [];
  const ownEnv = { OWN_HARDWARE_BASE: 'http://own/v1/', OWN_HARDWARE_MODEL: 'fast-model', OWN_HARDWARE_KEY: 'own-secret' };
  const q = new FreeQueueCore({ env: ownEnv, store: memoryStore(), fetchImpl: async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ choices: [{ message: { content: '<think>plan</think>hello' } }] }), { status: 200 });
  } });
  assert.deepEqual(q.status().configured, { openrouter: false, ownHardware: true });
  const r = await chat(q);
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.reply, 'hello');
  assert.equal('route' in b, false);
  assert.equal('model' in b, false);
  assert.equal(q.lastWasFallback, false);
  assert.equal(q.served.ownHardware, 1);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://own/v1/chat/completions');
  assert.equal(calls[0].init.headers.authorization, 'Bearer own-secret');
  assert.equal(calls[0].body.model, 'fast-model');
  assert.equal(calls[0].body.max_tokens, 400);
  const internal = await q.runJob([{ role: 'user', content: 'hi' }], 'fast', 'chat');
  assert.equal(internal.status, 200);
  assert.equal(internal.body.route, 'own-hardware');
  assert.equal(internal.body.fallback, false);
  assert.equal(internal.body.model, 'fast-model');
  assert.equal(internal.body.tier, 'fast');
  assert.equal('rateLimit' in internal.body, false);
  assert.equal(q.served.ownHardware, 2);
});

test('own hardware needs BASE and MODEL; neither lane is 503', async () => {
  const { q, calls } = rig([], { OWN_HARDWARE_BASE: 'http://own/v1' });
  assert.deepEqual(q.status().configured, { openrouter: false, ownHardware: false });
  let r = await chat(q);
  assert.equal(r.status, 503);
  let b = await r.json();
  assert.equal(b.error, 'free tier not configured');
  assert.equal(b.detail, 'the free lane is not set up on this server');
  assert.deepEqual(calls, []);

  const neither = rig([], {});
  r = await chat(neither.q);
  assert.equal(r.status, 503);
  assert.equal((await r.json()).error, 'free tier not configured');
  assert.deepEqual(neither.calls, []);
});

test('accurate tier uses ACCURATE model, maxTokensThinking, ignores reasoning_content and strips think', async () => {
  const calls = [];
  const ownEnv = { OWN_HARDWARE_BASE: 'http://own/v1', OWN_HARDWARE_MODEL: 'fast-model', OWN_HARDWARE_ACCURATE_MODEL: 'accurate-model' };
  const q = new FreeQueueCore({ env: ownEnv, store: memoryStore(), fetchImpl: async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ choices: [{ message: { reasoning_content: 'secret thoughts', content: '<think>draft</think>final answer' } }] }), { status: 200 });
  } });
  const r = await chat(q, { tier: 'accurate' });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.reply, 'final answer');
  assert.equal('model' in b, false);
  assert.equal('tier' in b, false);
  assert.equal(calls[0].body.model, 'accurate-model');
  assert.equal(calls[0].body.max_tokens, 1536);
});

test('unknown tier (string or non-string) is 400 with no upstream call', async () => {
  for (const bad of ['turbo', 5]) {
    const { q, calls } = rig([]);
    const r = await chat(q, { tier: bad });
    assert.equal(r.status, 400);
    const b = await r.json();
    assert.equal(b.error, 'unknown tier');
    assert.deepEqual(b.allowed, ['fast', 'accurate']);
    assert.deepEqual(calls, []);
  }
});

test('client-supplied model is ignored', async () => {
  const calls = [];
  const ownEnv = { OWN_HARDWARE_BASE: 'http://own/v1', OWN_HARDWARE_MODEL: 'fast-model' };
  const q = new FreeQueueCore({ env: ownEnv, store: memoryStore(), fetchImpl: async (url, init) => {
    calls.push(JSON.parse(init.body));
    return ok('hi');
  } });
  const r = await chat(q, { model: 'evil/model' });
  assert.equal(r.status, 200);
  assert.equal('model' in (await r.json()), false);
  assert.equal(calls[0].model, 'fast-model');
});

test('accurate tier unavailable without OWN_HARDWARE_ACCURATE_MODEL or own hardware', async () => {
  const { q, calls } = rig([]);
  let r = await chat(q, { tier: 'accurate' });
  assert.equal(r.status, 400);
  let b = await r.json();
  assert.equal(b.error, 'tier not available');
  assert.equal(b.tier, 'accurate');
  assert.deepEqual(calls, []);

  const noOwn = rig([], { OPENROUTER_KEY: 'k' });
  r = await chat(noOwn.q, { tier: 'accurate' });
  assert.equal(r.status, 400);
  assert.equal((await r.json()).error, 'tier not available');
  assert.deepEqual(noOwn.calls, []);
});

test('empty own-hardware reply after stripping think is 502', async () => {
  const ownEnv = { OWN_HARDWARE_BASE: 'http://own/v1', OWN_HARDWARE_MODEL: 'fast-model' };
  for (const content of ['', '<think>only thinking</think>']) {
    const q = new FreeQueueCore({ env: ownEnv, store: memoryStore(), fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { reasoning_content: 'ran out of tokens', content } }] }), { status: 200 }) });
    const r = await chat(q);
    assert.equal(r.status, 502);
    assert.equal((await r.json()).error, 'the model did not answer');
  }
});

test('with OPENROUTER_KEY, accurate tier still calls OpenRouter first and 429 falls back to accurate model', async () => {
  const calls = [];
  const e = { OPENROUTER_KEY: 'k', OWN_HARDWARE_BASE: 'http://own/v1', OWN_HARDWARE_MODEL: 'fast-model', OWN_HARDWARE_ACCURATE_MODEL: 'accurate-model' };
  const q = new FreeQueueCore({ env: e, store: memoryStore(), fetchImpl: async (url, init) => {
    const body = JSON.parse(init.body);
    const who = url.startsWith('https://openrouter.ai') ? 'or' : 'own';
    calls.push({ who, body });
    if (who === 'or') return r429();
    return ok('accurate local');
  } });
  const r = await chat(q, { tier: 'accurate' });
  assert.equal(r.status, 200);
  const b = await r.json();
  assert.equal(b.reply, 'accurate local');
  assert.equal(q.served.openrouter, 0);
  assert.equal(q.served.ownHardware, 1);
  assert.equal(q.lastWasFallback, true);
  assert.deepEqual(calls.map((c) => c.who), ['or', 'own']);
  assert.equal(calls[0].body.max_tokens, 400);
  assert.equal(calls[0].body.model, 'google/gemma-4-26b-a4b-it:free');
  assert.equal(calls[1].body.model, 'accurate-model');
  assert.equal(calls[1].body.max_tokens, 1536);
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

// ---- stage C1: task option ----

test('default task chat sends SYSTEM_PROMPT and no temperature on both lanes', async () => {
  const bodies = [];
  const capture = (who) => async (url, init) => {
    bodies.push({ who, url, body: JSON.parse(init.body) });
    return ok(who === 'or' ? 'cloud' : 'local');
  };
  const q = new FreeQueueCore({ env, store: memoryStore(), fetchImpl: capture('or') });
  const ownEnv = { OWN_HARDWARE_BASE: 'http://own/v1', OWN_HARDWARE_MODEL: 'fast-model' };
  const own = new FreeQueueCore({ env: ownEnv, store: memoryStore(), fetchImpl: capture('own') });
  const b1 = await (await chat(q)).json();
  assert.equal(b1.reply, 'cloud');
  const b2 = await (await chat(own)).json();
  assert.equal(b2.reply, 'local');
  assert.deepEqual(bodies.map((x) => x.who), ['or', 'own']);
  const system = (body) => body.messages.find((m) => m.role === 'system').content;
  for (const x of bodies) {
    assert.equal(system(x.body), 'You are Airis, the free taster of Airis OS at jaxah.com. Keep replies short and friendly. This free lane is queued and limited; when the user wants more (longer chats, faster replies, tools), say they can bring their own key in Session settings, or wait for paid plans.');
    assert.equal('temperature' in x.body, false);
  }
});

test('task tool sends TOOL_PROMPT and temperature 0 on own-hardware-only and OpenRouter paths', async () => {
  const ownEnv = { OWN_HARDWARE_BASE: 'http://own/v1', OWN_HARDWARE_MODEL: 'fast-model' };
  const seen = [];
  const own = new FreeQueueCore({ env: ownEnv, store: memoryStore(), fetchImpl: async (url, init) => {
    const body = JSON.parse(init.body);
    seen.push({ who: 'own', body });
    return ok('tool local');
  } });
  const ownRes = await chat(own, { task: 'tool' });
  assert.equal(ownRes.status, 200);
  assert.equal('task' in (await ownRes.json()), false);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].who, 'own');

  const orSeen = [];
  const or = new FreeQueueCore({ env, store: memoryStore(), fetchImpl: async (url, init) => {
    const body = JSON.parse(init.body);
    orSeen.push({ who: url.startsWith('https://openrouter.ai') ? 'or' : 'own', body });
    if (url.startsWith('https://openrouter.ai')) return ok('tool cloud');
    return ok('tool local');
  } });
  const orRes = await chat(or, { task: 'tool' });
  assert.equal(orRes.status, 200);
  assert.equal('task' in (await orRes.json()), false);
  assert.deepEqual(orSeen.map((x) => x.who), ['or']);

  for (const x of [seen[0], orSeen[0]]) {
    assert.equal(x.body.temperature, 0);
    assert.equal(x.body.messages[0].role, 'system');
    assert.equal(x.body.messages[0].content, 'You are a precise text-processing tool. Follow the instruction exactly and output only what it asks for.');
  }

  // 429 fallback also carries task tool settings to own hardware.
  const fbSeen = [];
  const fb = new FreeQueueCore({ env, store: memoryStore(), fetchImpl: async (url, init) => {
    const body = JSON.parse(init.body);
    const who = url.startsWith('https://openrouter.ai') ? 'or' : 'own';
    fbSeen.push({ who, body });
    if (who === 'or') return r429();
    return ok('tool fallback');
  } });
  const fbRes = await chat(fb, { task: 'tool' });
  assert.equal(fbRes.status, 200);
  assert.equal('task' in (await fbRes.json()), false);
  assert.deepEqual(fbSeen.map((x) => x.who), ['or', 'own']);
  for (const x of fbSeen) {
    assert.equal(x.body.temperature, 0);
    assert.equal(x.body.messages[0].content, 'You are a precise text-processing tool. Follow the instruction exactly and output only what it asks for.');
  }
});

test('unknown task (string or non-string) is 400 with zero upstream calls', async () => {
  for (const bad of ['x', 7]) {
    const { q, calls } = rig([]);
    const r = await chat(q, { task: bad });
    assert.equal(r.status, 400);
    const b = await r.json();
    assert.equal(b.error, 'unknown task');
    assert.deepEqual(b.allowed, ['chat', 'tool']);
    assert.deepEqual(calls, []);
  }
});

test('own-hardware truncated is true only when finish_reason is length', async () => {
  const ownEnv = { OWN_HARDWARE_BASE: 'http://own/v1', OWN_HARDWARE_MODEL: 'fast-model' };
  const make = (finish) => new FreeQueueCore({ env: ownEnv, store: memoryStore(), fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'partial' }, finish_reason: finish }] }), { status: 200 }) });
  const cut = await (await chat(make('length'))).json();
  assert.equal(cut.truncated, true);
  assert.equal(cut.reply, 'partial');
  assert.equal('task' in cut, false);
  for (const finish of ['stop', null, undefined]) {
    const b = await (await chat(make(finish))).json();
    assert.equal('truncated' in b, false);
  }
  const openrouter = new FreeQueueCore({ env, store: memoryStore(), fetchImpl: async () => new Response(JSON.stringify({ choices: [{ message: { content: 'full' }, finish_reason: 'stop' }] }), { status: 200 }) });
  const orb = await (await chat(openrouter)).json();
  assert.equal(orb.reply, 'full');
  assert.equal('truncated' in orb, false);
});

test('public response bodies never expose model, route, tier, task, fallback or rateLimit', async () => {
  const allowed = new Set(['reply', 'truncated', 'queuedAhead', 'usageRecorded', 'error']);
  const forbidden = ['openrouter', 'own', 'gemma', 'fast-model', 'accurate-model', 'fallback', 'route', 'tier', 'model'];
  const ownEnv = { OWN_HARDWARE_BASE: 'http://own/v1', OWN_HARDWARE_MODEL: 'fast-model' };
  const own = new FreeQueueCore({ env: ownEnv, store: memoryStore(), fetchImpl: async () => ok('hello') });
  const or = rig([200]).q;
  const fb = rig([429]).q;
  const busy = rig([429], { OPENROUTER_KEY: 'k' }).q;
  const broken = new FreeQueueCore({ env: ownEnv, store: memoryStore(), fetchImpl: async () => ok('') });
  const bodies = [];
  for (const q of [own, or, fb, busy, broken]) {
    const r = await chat(q);
    const body = await r.json();
    bodies.push(body);
    assert.ok(Object.keys(body).every((k) => allowed.has(k)), JSON.stringify(body));
  }
  for (const body of bodies.slice(0, 4)) {
    const s = JSON.stringify(body).toLowerCase();
    for (const word of forbidden) assert.equal(s.includes(word), false, word + ' in ' + s);
  }
  // The required generic 502 error contains the word 'model'; nothing else may.
  assert.equal(bodies[4].error, 'the model did not answer');
  const s502 = JSON.stringify(bodies[4]).toLowerCase().replace('the model did not answer', '');
  for (const word of forbidden) assert.equal(s502.includes(word), false, word + ' in ' + s502);
});
