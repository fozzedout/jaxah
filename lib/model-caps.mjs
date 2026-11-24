// Universal API translator (issue #12): one canonical layer for both directions.
//   SEND:    renderSend(canonical, row) -> provider wire body, or a refusal.
//   RECEIVE: reasoningCapture / thinkSplitter / normalizeReceive -> one canonical shape.
// Rules agreed 17 Nov 2026: no implicit defaults (reasoning, temperature, maxTokens and
// toolStrictness are required on every request); capability comes from MODEL_CAPS, never
// guessed at runtime; a model without a verified row is refused unless the run is explicitly
// test-only (admit); a behaviour the row cannot deliver is refused, never silently dropped.
// Rows are added only from a scripts/admit-model.mjs measurement or a hand-pin by Paul.

// REQUIREMENT (measured against the live router, 2026-11-14): deepseek-*, glm-*
// and beam-free send reasoning_content; kimi-* sends reasoning.
export const REASONING_FIELDS = ['reasoning_content', 'reasoning'];

// REQUIREMENT: these are candidate wire parameters, not verified switches. A row
// names one only after scripts/admit-model.mjs measures both on and off.
export const REASONING_MECHANISMS = {
  'chat-template-kwargs': { on: { chat_template_kwargs: { enable_thinking: true } }, off: { chat_template_kwargs: { enable_thinking: false } } },
  'reasoning-object': { on: { reasoning: { enabled: true } }, off: { reasoning: { enabled: false } } },
  'thinking-type': { on: { thinking: { type: 'enabled' } }, off: { thinking: { type: 'disabled' } } },
  'reasoning-effort': { on: { reasoning_effort: 'high' }, off: { reasoning_effort: 'none' } },
};

function freezeRow(row) {
  Object.freeze(row.prefixes);
  Object.freeze(row.reasoning.on);
  Object.freeze(row.reasoning.off);
  Object.freeze(row.reasoning);
  return Object.freeze(row);
}

// Rows: family, lowercase last-segment prefixes, verification metadata, dialect,
// reasoning on/off modes (default, wire, unsupported or unmeasured), thinkTags,
// and toolStrict (supported, unsupported or unmeasured). Each mode has a why.
export const MODEL_CAPS = Object.freeze([
  freezeRow({
    family: 'qwen', prefixes: ['qwen'], verified: true, verifiedAt: '2026-11-17', verifiedBy: 'hand-pin (Paul)',
    notes: 'Hand-pinned: reasoning defaults OFF. How to switch it on has not been measured.', dialect: 'openai',
    reasoning: {
      off: { how: 'default', why: 'hand-pinned 2026-11-17: Qwen fills unspecified reasoning with off' },
      on: { how: 'unmeasured', why: 'no wire mechanism for reasoning on has been measured for Qwen; run scripts/admit-model.mjs' },
    }, thinkTags: false, toolStrict: 'unmeasured',
  }),
  freezeRow({
    family: 'lfm3', prefixes: ['lfm3', 'lfm-3'], verified: true, verifiedAt: '2026-11-17', verifiedBy: 'hand-pin (Paul)',
    notes: 'Hand-pinned: reasoning defaults ON. chat_template_kwargs enable_thinking=false does NOT disable it: the template inserts an empty think block and the model opens a second one (~88 wasted tokens). Only the server flags --jinja --reasoning-budget 0 disable it. Parser takes what follows the last </think>.', dialect: 'openai',
    reasoning: {
      on: { how: 'default', why: 'hand-pinned 2026-11-17: LFM3 reasons unless the server disables it' },
      off: { how: 'unsupported', why: 'no wire parameter disables LFM3 thinking (enable_thinking=false still spends ~88 tokens in a second think block); only server flags --jinja --reasoning-budget 0 do' },
    }, thinkTags: true, toolStrict: 'unmeasured',
  }),
]);

export const UNVERIFIED = freezeRow({
  family: 'unverified', prefixes: [], verified: false, verifiedAt: null, verifiedBy: null,
  notes: 'Not measured. Run scripts/admit-model.mjs and add its row before relying on it.', dialect: 'openai',
  reasoning: { on: { how: 'unmeasured', why: 'model is unverified' }, off: { how: 'unmeasured', why: 'model is unverified' } },
  thinkTags: false, toolStrict: 'unmeasured',
});

export function getCaps(modelId) {
  if (typeof modelId !== 'string') return UNVERIFIED;
  const name = modelId.toLowerCase().split('/').pop();
  return MODEL_CAPS.find(row => row.prefixes.some(prefix => name.startsWith(prefix))) || UNVERIFIED;
}

export function admit(modelId, { testOnly = false } = {}) {
  const row = getCaps(modelId);
  if (!row.verified && testOnly !== true) throw new Error(`refusing to send: model '${modelId}' is UNVERIFIED: its behaviour has not been measured. Run scripts/admit-model.mjs and add its row to lib/model-caps.mjs, or mark the run test-only.`);
  return row;
}

export function renderSend(canonical, row) {
  if (!canonical || typeof canonical !== 'object' || Array.isArray(canonical)) throw new Error('refusing to send: canonical request must be an object');
  for (const field of ['model', 'messages', 'reasoning', 'temperature', 'maxTokens', 'toolStrictness']) {
    if (canonical[field] === undefined) throw new Error(`refusing to send: canonical request is missing required field '${field}' (no implicit defaults)`);
  }
  const { model, messages, reasoning, temperature, maxTokens, toolStrictness, tools } = canonical;
  if (typeof model !== 'string' || !model.trim()) throw new Error('refusing to send: model must be a non-empty string');
  if (!Array.isArray(messages) || !messages.length) throw new Error('refusing to send: messages must be a non-empty array');
  if (reasoning !== 'on' && reasoning !== 'off') throw new Error("refusing to send: reasoning must be 'on' or 'off'");
  if (typeof temperature !== 'number' || !Number.isFinite(temperature)) throw new Error('refusing to send: temperature must be a finite number');
  if (!Number.isInteger(maxTokens) || maxTokens <= 0) throw new Error('refusing to send: maxTokens must be a positive integer');
  if (typeof toolStrictness !== 'boolean') throw new Error('refusing to send: toolStrictness must be a boolean');
  if ('tools' in canonical && !Array.isArray(tools)) throw new Error('refusing to send: tools must be an array');
  if (!row || typeof row !== 'object' || (row.verified === false && row !== UNVERIFIED)) throw new TypeError('row must be a capability row or UNVERIFIED');
  const body = { model, messages, stream: true, stream_options: { include_usage: true }, temperature, max_tokens: maxTokens };
  const notices = [];
  const mode = row.reasoning[reasoning];
  if (mode.how === 'wire') {
    if (!Object.hasOwn(REASONING_MECHANISMS, mode.mechanism)) throw new TypeError(`unknown reasoning mechanism: ${mode.mechanism}`);
    Object.assign(body, structuredClone(REASONING_MECHANISMS[mode.mechanism][reasoning]));
  } else if (mode.how === 'unsupported') {
    throw new Error(`refusing to send: ${row.family} cannot do reasoning '${reasoning}': ${mode.why}`);
  } else if (mode.how === 'unmeasured') {
    if (row.verified) throw new Error(`refusing to send: reasoning '${reasoning}' has not been measured for ${row.family}: ${mode.why}`);
    notices.push(`reasoning '${reasoning}' was requested but is not enforced: model '${model}' is unverified (test-only run), so the model decides`);
  } else if (mode.how !== 'default') throw new TypeError(`unknown reasoning mode: ${mode.how}`);
  if (tools?.length) {
    if (toolStrictness && row.toolStrict !== 'supported') {
      if (row.verified) throw new Error(`refusing to send: strict tool schemas are ${row.toolStrict} for ${row.family}`);
      notices.push(`strict tool schemas were requested but are not enforced: model '${model}' is unverified (test-only run)`);
    }
    body.tools = tools.map(t => {
      if (!t.function) return { ...t };
      const { strict, ...fn } = t.function;
      // REQUIREMENT: OpenAI defines absent strict as non-strict, not a model default.
      return { ...t, function: toolStrictness && row.toolStrict === 'supported' ? { ...fn, strict: true } : fn };
    });
  }
  return { body, notices };
}

export function reasoningCapture() {
  let field;
  return {
    push(delta) {
      if (!field) field = REASONING_FIELDS.find(k => typeof delta[k] === 'string' && delta[k]);
      const key = field && [field, ...REASONING_FIELDS.filter(k => k !== field)].find(k => typeof delta[k] === 'string' && delta[k]);
      return key ? delta[key] : '';
    },
    get field() { return field; },
  };
}

export function thinkSplitter() {
  let raw = '';
  const clean = text => text.replace(/<\/?think>/g, '').trim();
  return {
    push(text) { raw += text; },
    view({ final = false } = {}) {
      const close = raw.lastIndexOf('</think>');
      let content = '', reasoning = '';
      if (close >= 0) {
        reasoning = clean(raw.slice(0, close));
        const tail = raw.slice(close + 8);
        const open = tail.indexOf('<think>');
        if (open >= 0) {
          content = tail.slice(0, open);
          reasoning = [reasoning, clean(tail.slice(open + 7))].filter(Boolean).join('\n');
        } else content = tail;
        content = content.trimStart();
      } else if (final && !raw.trimStart().startsWith('<think>')) {
        content = raw;
      } else reasoning = clean(raw);
      if (!final) {
        for (const tag of ['<think>', '</think>']) {
          for (let n = tag.length - 1; n > 0; n--) {
            if (content.endsWith(tag.slice(0, n))) { content = content.slice(0, -n); break; }
          }
        }
      }
      return { content, reasoning };
    },
  };
}

export function canonicalToolCall(provider, call) {
  if (provider === 'anthropic') return { id: call.id, name: call.name, arguments: typeof call.input === 'string' ? call.input : JSON.stringify(call.input ?? {}) };
  if (provider === 'openai') {
    const args = call.function?.arguments;
    return { id: call.id, name: call.function?.name, arguments: args == null ? '' : typeof args === 'string' ? args : JSON.stringify(args) };
  }
  throw new TypeError(`unknown provider: ${provider}`);
}

export function normalizeReceive(events, row) {
  if (!row || typeof row !== 'object') throw new TypeError('row is required');
  const capture = reasoningCapture();
  const splitter = row.thinkTags ? thinkSplitter() : null;
  let content = '', fieldReasoning = '', otherReasoning = '', finish = null, usage = null;
  const calls = [];
  const anthropicCalls = [];
  for (const event of Array.isArray(events) ? events : [events]) {
    if (event.error) throw new Error((event.error.type ? event.error.type + ': ' : '') + (event.error.message || JSON.stringify(event.error)));
    if (event.usage != null) usage = event.usage;
    const choice = event.choices?.[0];
    if (choice) {
      if (choice.finish_reason != null) finish = choice.finish_reason;
      const delta = choice.delta || choice.message || {};
      if (typeof delta.content === 'string') { if (splitter) splitter.push(delta.content); else content += delta.content; }
      fieldReasoning += capture.push(delta);
      (delta.tool_calls || []).forEach((t, index) => {
        const i = t.index ?? (choice.message ? index : 0);
        const call = calls[i] ||= { id: '', function: { name: '', arguments: '' } };
        if (t.id) call.id = t.id;
        if (t.function?.name) call.function.name += t.function.name;
        const args = t.function?.arguments;
        if (args != null) call.function.arguments += typeof args === 'string' ? args : JSON.stringify(args);
      });
    }
    if (Array.isArray(event.content)) {
      if (event.stop_reason != null) finish = event.stop_reason;
      for (const block of event.content) {
        if (block.type === 'text' && typeof block.text === 'string') { if (splitter) splitter.push(block.text); else content += block.text; }
        if (block.type === 'thinking' && typeof block.thinking === 'string') otherReasoning += block.thinking;
        if (block.type === 'tool_use') anthropicCalls.push(canonicalToolCall('anthropic', block));
      }
    }
  }
  const split = splitter?.view({ final: true });
  if (split) content = split.content;
  const reasoning = [fieldReasoning, otherReasoning, split?.reasoning].filter(Boolean).join('\n');
  const message = { role: 'assistant', content };
  if (reasoning) message.reasoning = reasoning;
  if (capture.field) message.reasoningField = capture.field;
  const toolCalls = [...calls.filter(Boolean).map(call => canonicalToolCall('openai', call)), ...anthropicCalls];
  if (toolCalls.length) message.toolCalls = toolCalls;
  return { message, finish, usage };
}
