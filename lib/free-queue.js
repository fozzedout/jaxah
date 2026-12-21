// Free tier: one queued, coordinated chat lane (issue #15, rules in airis.contract.json -> worker.free).
// Pure fetch API, no runtime imports: the Worker runs it inside the FreeQueue Durable Object (one
// global instance, so every isolate shares one queue), and scripts/dev.mjs runs the same core
// in-process through localFreeNamespace().
//
// Two lanes: OpenRouter (when OPENROUTER_KEY is set) and our own hardware (when OWN_HARDWARE_BASE
// and OWN_HARDWARE_MODEL are set). With OPENROUTER_KEY set, each job tries OpenRouter first; a 429
// on THIS job sends THIS job to our own hardware, once. The next job probes OpenRouter fresh. A job
// that gets a 429 right after a fallback job is not itself fallen back (no chaining): it is refused
// with 429 and the job after it may fall back again. With no OPENROUTER_KEY, every job goes straight
// to our own hardware (route 'own-hardware', fallback false, no rateLimit). 503 only when neither
// lane is configured.
//
// Optional tier: 'fast' (default; OWN_HARDWARE_MODEL, max_tokens 400) or 'accurate' (thinking;
// OWN_HARDWARE_ACCURATE_MODEL, max_tokens 1536). There is no baked-in own-hardware model default:
// config is the source of truth. The client never supplies a model string.
//
// Optional task: 'chat' (default; SYSTEM_PROMPT, no temperature key) or 'tool' (TOOL_PROMPT,
// temperature 0) on both lanes.
//
// Internal results from runJob() keep route/model/tier/task/fallback/rateLimit for routing and
// counters. The browser never sees those fields: submit() passes the result through publicBody()
// just before responding. A 200 public body is only {reply, truncated? (true when finish_reason
// is 'length'), queuedAhead, usageRecorded}; a non-200 answer is only {error (generic,
// provider-free), queuedAhead, usageRecorded}. Request-validation refusals (unknown tier/task,
// tier not available, queue full, one queued message, not configured) are returned as-is with a
// generic not-configured detail.
//
// No usage endpoint is read: the inference key cannot (403, needs a management key).
// Nothing here loads a model in the browser; all inference is server-side behind this queue.

const OPENROUTER = 'https://openrouter.ai/api/v1/chat/completions';

export const FREE_TIERS = ['fast', 'accurate'];

export const FREE_TASKS = ['chat', 'tool'];

/**
 * Public JSON body for /api/free/chat: only the answer, truncation flag, queue position and
 * usage flag, or a generic provider-free error. Never route, model, tier, task, fallback,
 * rateLimit or upstream status.
 */
export function publicBody(status, body) {
  const b = body || {};
  if (status === 200) {
    const out = { reply: b.reply, queuedAhead: b.queuedAhead, usageRecorded: b.usageRecorded };
    if (b.truncated === true) out.truncated = true;
    return out;
  }
  let error = b.error;
  if (status === 429) error = 'free lane busy, try again shortly';
  else if (typeof error === 'string' && /^(openrouter|own hardware)\b/.test(error)) error = 'the model did not answer';
  return { error, queuedAhead: b.queuedAhead, usageRecorded: b.usageRecorded };
}

export const FREE_LIMITS = {
  maxQueue: 20,          // waiting + running jobs; more is 503 "queue full"
  perClient: 1,          // jobs one client IP may have waiting or running
  maxMessages: 12,
  maxMessageChars: 4000,
  maxTotalChars: 16000,
  maxTokens: 400,
  maxTokensThinking: 1536,
  toolTemperature: 0,
  upstreamTimeoutMs: 60000,
  retentionDays: 30,     // usage metadata older than this is deleted
  phrasingChars: 160,
};

export const SYSTEM_PROMPT =
  'You are Airis, the free taster of Airis OS at jaxah.com. Keep replies short and friendly. ' +
  'This free lane is queued and limited; when the user wants more (longer chats, faster replies, ' +
  'tools), say they can bring their own key in Session settings, or wait for paid plans.';

export const TOOL_PROMPT = 'You are a precise text-processing tool. Follow the instruction exactly and output only what it asks for.';

const json = (status, body, extra) =>
  new Response(JSON.stringify(body), {
    status,
    headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }, extra || {}),
  });

/** Strip reasoning: everything up to and including the LAST </think>, plus any unclosed <think>. */
export function stripThink(text) {
  let s = String(text || '');
  const end = s.lastIndexOf('</think>');
  if (end !== -1) s = s.slice(end + '</think>'.length);
  const open = s.indexOf('<think>');
  if (open !== -1) s = s.slice(0, open);
  return s.trim();
}

/**
 * Classify an OpenRouter 429 from its headers. 'daily' when the reset is more than an hour out or
 * the limit looks like a daily cap (50 / 1000); 'burst' when it resets within the hour;
 * 'unknown' otherwise. Any 429 triggers the fallback regardless (Paul's ruling); this is reported.
 */
export function rateLimitKind(headers, now = Date.now()) {
  const get = (h) => (headers && headers.get ? headers.get(h) : null);
  const limit = Number(get('x-ratelimit-limit'));
  const resetRaw = get('x-ratelimit-reset');
  const retryAfter = Number(get('retry-after'));
  if (resetRaw !== null && resetRaw !== '' && Number.isFinite(Number(resetRaw))) {
    let reset = Number(resetRaw);
    if (reset < 1e11) reset *= 1000; // seconds epoch -> ms
    const wait = reset - now;
    if (wait > 3600e3) return 'daily';
    if (wait >= 0) return 'burst';
  }
  if (limit === 50 || limit === 1000) return 'daily';
  if (Number.isFinite(retryAfter) && retryAfter > 0) return retryAfter > 3600 ? 'daily' : 'burst';
  return 'unknown';
}

// ---- usage capture (spec amendment 1, criterion 8) ----

const APPS = ['session', 'desk', 'house', 'persona', 'store', 'todo', 'bench', 'browse', 'settings', 'terminal'];
const THEMES = ['dark', 'light', 'pink', 'blue', 'green', 'purple', 'red', 'orange', 'night', 'day'];
// Intents whose text is the user's own note/diary/todo content: phrasing is never kept for these.
const PRIVATE = new Set(['note', 'diary', 'todo_add']);
const RULES = [
  { intent: 'diary', re: /\b(diary|journal|dear diary)\b/i, w: 0.9 },
  { intent: 'note', re: /\b(note|remember|jot|write down)\b/i, w: 0.8 },
  { intent: 'todo_add', re: /\b(todo|to-do|to do|remind me|add .* (?:list|task)|task)\b/i, w: 0.8 },
  { intent: 'open_app', re: /\b(open|launch|start|show|run)\b/i, w: 0.5, needs: 'app' },
  { intent: 'theme', re: /\b(theme|wallpaper|colou?r|dark mode|light mode|background)\b/i, w: 0.8 },
  { intent: 'search', re: /\b(search|look up|google|find out|duckduckgo|web)\b/i, w: 0.7 },
  { intent: 'byok_or_pricing', re: /\b(key|api key|byok|price|pricing|pay|paid|subscribe|plan)\b/i, w: 0.6 },
  { intent: 'about_airis', re: /\b(what (?:is|are) (?:you|airis|this)|who are you|what can you do|help)\b/i, w: 0.7 },
  { intent: 'greeting', re: /^\s*(hi|hello|hey|yo|hiya|good (?:morning|afternoon|evening))\b/i, w: 0.9 },
  { intent: 'question', re: /\?\s*$|^\s*(what|why|how|when|where|who|which|can|could|is|are|do|does)\b/i, w: 0.4 },
];
export const LOW_CONFIDENCE = 0.5;

/** Deterministic intent + slot detection for the usage corpus. Not used to answer. */
export function classifyIntent(text) {
  const s = String(text || '');
  const lower = s.toLowerCase();
  const slots = {};
  const app = APPS.find((a) => new RegExp('\\b' + a + '\\b').test(lower));
  if (app) slots.app = app;
  const theme = THEMES.find((t) => new RegExp('\\b' + t + '\\b').test(lower));
  if (theme) slots.theme = theme;
  let best = { intent: 'unknown', confidence: 0 };
  for (const r of RULES) {
    if (!r.re.test(s)) continue;
    let c = r.w;
    if (r.needs === 'app') c = slots.app ? 0.9 : 0.3;
    if (r.intent === 'theme' && slots.theme) c = 0.9;
    if (c > best.confidence) best = { intent: r.intent, confidence: c };
  }
  return { intent: best.intent, confidence: best.confidence, slots, miss: best.confidence < LOW_CONFIDENCE };
}

/** Scrub obvious personal identifiers from phrasing before it is kept. */
export function scrubPhrasing(text, max = FREE_LIMITS.phrasingChars) {
  return String(text || '')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, '[email]')
    .replace(/https?:\/\/\S+/g, '[url]')
    .replace(/\+?\d[\d\s().-]{6,}\d/g, '[number]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** The metadata record for one turn. Note/diary/todo text is never included. */
export function usageRecord(text, now = Date.now()) {
  const c = classifyIntent(text);
  return {
    ts: now,
    intent: c.intent,
    confidence: c.confidence,
    miss: c.miss,
    slots: c.slots,
    phrasing: PRIVATE.has(c.intent) ? null : scrubPhrasing(text),
  };
}

/** In-memory store (dev server and tests). The Durable Object uses SQLite with the same shape. */
export function memoryStore() {
  const rows = [];
  return {
    rows,
    add(r) { rows.push(r); },
    prune(before) { for (let i = rows.length - 1; i >= 0; i--) if (rows[i].ts < before) rows.splice(i, 1); },
    count() { return rows.length; },
  };
}

// ---- request validation ----

export function cleanMessages(body) {
  if (!body || !Array.isArray(body.messages)) return { error: 'messages must be an array' };
  const msgs = body.messages
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
    .slice(-FREE_LIMITS.maxMessages)
    .map((m) => ({ role: m.role, content: m.content.slice(0, FREE_LIMITS.maxMessageChars) }));
  if (!msgs.length || msgs[msgs.length - 1].role !== 'user') return { error: 'last message must be from the user' };
  let total = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    total += msgs[i].content.length;
    if (total > FREE_LIMITS.maxTotalChars) { msgs.splice(0, i + 1); break; }
  }
  if (!msgs.length) return { error: 'message too long' };
  return { messages: msgs };
}

// ---- the queue ----

export class FreeQueueCore {
  constructor({ env, fetchImpl, now, store, limits } = {}) {
    this.env = env || {};
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.now = now || (() => Date.now());
    this.store = store || memoryStore();
    this.limits = Object.assign({}, FREE_LIMITS, limits || {});
    this.tail = Promise.resolve();
    this.depth = 0;
    this.perClient = new Map();
    this.lastWasFallback = false;
    this.served = { openrouter: 0, ownHardware: 0, refused429: 0, errors: 0 };
  }

  configured() {
    return {
      openrouter: !!this.env.OPENROUTER_KEY,
      ownHardware: !!(this.env.OWN_HARDWARE_BASE && this.env.OWN_HARDWARE_MODEL),
    };
  }

  status() {
    return {
      queued: this.depth,
      maxQueue: this.limits.maxQueue,
      configured: this.configured(),
      lastWasFallback: this.lastWasFallback,
      served: this.served,
      usageRecords: this.store.count ? this.store.count() : undefined,
      retentionDays: this.limits.retentionDays,
    };
  }

  /** Enqueue one chat job; resolves with a Response when it has run. */
  async submit(body, client = 'local') {
    const configured = this.configured();
    if (!configured.openrouter && !configured.ownHardware) {
      return json(503, { error: 'free tier not configured', detail: 'the free lane is not set up on this server' });
    }
    const rawTier = body == null ? undefined : body.tier;
    const tier = rawTier === undefined ? 'fast' : rawTier;
    if (typeof tier !== 'string' || !FREE_TIERS.includes(tier)) {
      return json(400, { error: 'unknown tier', allowed: FREE_TIERS });
    }
    if (tier === 'accurate' && (!configured.ownHardware || !this.env.OWN_HARDWARE_ACCURATE_MODEL)) {
      return json(400, { error: 'tier not available', tier });
    }
    const rawTask = body == null ? undefined : body.task;
    const task = rawTask === undefined ? 'chat' : rawTask;
    if (typeof task !== 'string' || !FREE_TASKS.includes(task)) {
      return json(400, { error: 'unknown task', allowed: FREE_TASKS });
    }
    const clean = cleanMessages(body);
    if (clean.error) return json(400, { error: clean.error });
    if (this.depth >= this.limits.maxQueue) return json(503, { error: 'queue full', queued: this.depth }, { 'retry-after': '30' });
    const mine = this.perClient.get(client) || 0;
    if (mine >= this.limits.perClient) return json(429, { error: 'one queued message at a time' }, { 'retry-after': '5' });

    const ahead = this.depth;
    this.depth++;
    this.perClient.set(client, mine + 1);
    const run = this.tail.then(() => this.runJob(clean.messages, tier, task));
    this.tail = run.catch(() => {});
    let out;
    try {
      out = await run;
    } catch (e) {
      this.served.errors++;
      out = { status: 502, body: { error: 'free tier failed' } };
    } finally {
      this.depth--;
      const n = (this.perClient.get(client) || 1) - 1;
      if (n > 0) this.perClient.set(client, n); else this.perClient.delete(client);
    }

    let recorded = false;
    if (body.consent === true) {
      const last = clean.messages[clean.messages.length - 1].content;
      try {
        this.store.prune(this.now() - this.limits.retentionDays * 86400e3);
        this.store.add(usageRecord(last, this.now()));
        recorded = true;
      } catch (e) { recorded = false; }
    }
    out.body.queuedAhead = ahead;
    out.body.usageRecorded = recorded;
    return json(out.status, publicBody(out.status, out.body), out.headers);
  }

  async callUpstream(url, key, model, messages, maxTokens, task = 'chat') {
    const headers = { 'content-type': 'application/json' };
    if (key) headers.authorization = 'Bearer ' + key;
    if (url === OPENROUTER) { headers['http-referer'] = 'https://jaxah.com'; headers['x-title'] = 'Airis OS free tier'; }
    const ctl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), this.limits.upstreamTimeoutMs) : null;
    const system = task === 'tool' ? TOOL_PROMPT : SYSTEM_PROMPT;
    const payload = { model, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, ...messages] };
    if (task === 'tool') payload.temperature = this.limits.toolTemperature;
    try {
      return await this.fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: ctl ? ctl.signal : undefined,
      });
    } finally { if (timer) clearTimeout(timer); }
  }

  async replyFrom(res) {
    const data = await res.json().catch(() => null);
    const choice = data && data.choices && data.choices[0];
    const text = choice && choice.message && choice.message.content;
    return typeof text === 'string' ? { text: stripThink(text), finish: choice.finish_reason } : null;
  }

  ownHardwareSpec(tier) {
    if (tier === 'accurate') {
      return { model: this.env.OWN_HARDWARE_ACCURATE_MODEL, maxTokens: this.limits.maxTokensThinking };
    }
    return { model: this.env.OWN_HARDWARE_MODEL, maxTokens: this.limits.maxTokens };
  }

  /** One own-hardware call, shared by the fallback path and the own-hardware-only path. */
  async callOwnHardware(messages, tier, task = 'chat') {
    const spec = this.ownHardwareSpec(tier);
    const url = this.env.OWN_HARDWARE_BASE.replace(/\/+$/, '') + '/chat/completions';
    let own;
    try {
      own = await this.callUpstream(url, this.env.OWN_HARDWARE_KEY, spec.model, messages, spec.maxTokens, task);
    } catch (e) {
      return { ok: false, error: 'unreachable', model: spec.model, maxTokens: spec.maxTokens };
    }
    if (!own.ok) return { ok: false, error: 'refused', status: own.status, model: spec.model, maxTokens: spec.maxTokens };
    const reply = await this.replyFrom(own);
    if (reply === null || reply.text === '') return { ok: false, error: 'empty', model: spec.model, maxTokens: spec.maxTokens };
    return { ok: true, reply: reply.text, truncated: reply.finish === 'length', model: spec.model, maxTokens: spec.maxTokens };
  }

  async runJob(messages, tier = 'fast', task = 'chat') {
    const env = this.env;
    const configured = this.configured();

    // No OpenRouter key: every job goes straight to our own hardware.
    if (!env.OPENROUTER_KEY) {
      this.lastWasFallback = false;
      const own = await this.callOwnHardware(messages, tier, task);
      if (!own.ok) {
        this.served.errors++;
        if (own.error === 'unreachable') return { status: 502, body: { error: 'own hardware unreachable', fallback: false } };
        if (own.error === 'refused') return { status: 502, body: { error: 'own hardware refused', status: own.status, fallback: false } };
        return { status: 502, body: { error: 'own hardware sent no reply', fallback: false } };
      }
      this.served.ownHardware++;
      const body = { reply: own.reply, route: 'own-hardware', model: own.model, tier, task, fallback: false };
      if (own.truncated) body.truncated = true;
      return { status: 200, body };
    }

    const model = env.FREE_MODEL || 'google/gemma-4-26b-a4b-it:free';
    let res;
    try {
      res = await this.callUpstream(OPENROUTER, env.OPENROUTER_KEY, model, messages, this.limits.maxTokens, task);
    } catch (e) {
      this.lastWasFallback = false;
      this.served.errors++;
      return { status: 502, body: { error: 'openrouter unreachable' } };
    }
    if (res.ok) {
      const reply = await this.replyFrom(res);
      this.lastWasFallback = false;
      if (reply === null) { this.served.errors++; return { status: 502, body: { error: 'openrouter sent no reply' } }; }
      this.served.openrouter++;
      return { status: 200, body: { reply: reply.text, route: 'openrouter', model, task, fallback: false } };
    }
    if (res.status !== 429) {
      this.lastWasFallback = false;
      this.served.errors++;
      return { status: 502, body: { error: 'openrouter refused', status: res.status } };
    }

    const kind = rateLimitKind(res.headers, this.now());
    const retry = res.headers.get('retry-after');
    // No chaining: the previous job was already a fallback, so this one is refused, not fallen back.
    if (this.lastWasFallback || !configured.ownHardware) {
      this.lastWasFallback = false;
      this.served.refused429++;
      return {
        status: 429,
        body: { error: 'free lane busy, try again shortly', rateLimit: kind, fallback: false, reason: configured.ownHardware ? 'no chained fallback' : 'own hardware not configured' },
        headers: { 'retry-after': retry && /^\d+$/.test(retry) ? retry : '20' },
      };
    }

    this.lastWasFallback = true;
    const own = await this.callOwnHardware(messages, tier, task);
    if (!own.ok) {
      this.served.errors++;
      if (own.error === 'unreachable') return { status: 502, body: { error: 'own hardware unreachable', rateLimit: kind, fallback: true } };
      if (own.error === 'refused') return { status: 502, body: { error: 'own hardware refused', status: own.status, rateLimit: kind, fallback: true } };
      return { status: 502, body: { error: 'own hardware sent no reply', rateLimit: kind, fallback: true } };
    }
    this.served.ownHardware++;
    const body = { reply: own.reply, route: 'own-hardware', model: own.model, tier, task, fallback: true, rateLimit: kind };
    if (own.truncated) body.truncated = true;
    return { status: 200, body };
  }

  /** Internal routes behind /api/free: status and chat. */
  async handle(request) {
    const path = new URL(request.url).pathname.replace(/^\/+/, '');
    if (path === 'status' && request.method === 'GET') return json(200, this.status());
    if (path === 'chat' && request.method === 'POST') {
      let body;
      try { body = await request.json(); } catch (e) { return json(400, { error: 'body must be JSON' }); }
      return this.submit(body, request.headers.get('x-airis-client') || 'local');
    }
    return json(404, { error: 'not found' });
  }
}

/** SQLite-backed usage store for the Durable Object (ctx.storage.sql). */
export function sqlStore(sql) {
  sql.exec('CREATE TABLE IF NOT EXISTS usage (ts INTEGER NOT NULL, intent TEXT, confidence REAL, miss INTEGER, slots TEXT, phrasing TEXT)');
  return {
    add(r) { sql.exec('INSERT INTO usage VALUES (?, ?, ?, ?, ?, ?)', r.ts, r.intent, r.confidence, r.miss ? 1 : 0, JSON.stringify(r.slots), r.phrasing); },
    prune(before) { sql.exec('DELETE FROM usage WHERE ts < ?', before); },
    count() { return sql.exec('SELECT COUNT(*) AS n FROM usage').one().n; },
  };
}

/**
 * The Durable Object. One instance ("global") serves every isolate, so the queue, the
 * per-client cap and the no-chaining memory are shared. Daily alarm enforces retention.
 */
export class FreeQueue {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.store = sqlStore(ctx.storage.sql);
    this.core = new FreeQueueCore({ env, store: this.store });
  }
  async fetch(request) {
    if ((await this.ctx.storage.getAlarm()) === null) await this.ctx.storage.setAlarm(Date.now() + 86400e3);
    return this.core.handle(request);
  }
  async alarm() {
    this.store.prune(Date.now() - FREE_LIMITS.retentionDays * 86400e3);
    await this.ctx.storage.setAlarm(Date.now() + 86400e3);
  }
}

/** Dev-server stand-in for the FREE_QUEUE namespace: one in-process core, same handle(). */
export function localFreeNamespace(env) {
  const core = new FreeQueueCore({ env });
  const stub = { fetch: (req) => core.handle(req) };
  return { idFromName: () => 'global', get: () => stub, core };
}
