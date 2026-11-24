#!/usr/bin/env node
// Admission probe (issue #12): a model is not in the system until its behaviour is measured.
// Fires one fixed prompt with explicit sampling values: once with no reasoning parameter
// (what the model fills in by itself), then on and off through each candidate mechanism in
// lib/model-caps.mjs REASONING_MECHANISMS. A mechanism is accepted only if its on request
// reasoned AND its off request did not. Prints a proposed MODEL_CAPS row; it never edits the
// table: admitting a model is a reviewed commit. --record saves raw events; --fixture replays.
import { readFile, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { readSSE } from '../lib/airis-agent.js';
import { REASONING_FIELDS, REASONING_MECHANISMS, UNVERIFIED, normalizeReceive, thinkSplitter } from '../lib/model-caps.mjs';

const PROBE_PROMPT = 'A bat and a ball cost $1.10 in total. The bat costs $1.00 more than the ball. How much does the ball cost? Think it through, then answer with just the amount.';
const TEMPERATURE = 0;
const MAX_TOKENS = 2048;
const names = Object.keys(REASONING_MECHANISMS);
const keys = ['default', ...names.flatMap(name => [`${name}:on`, `${name}:off`])];

function usage(message) {
  throw Object.assign(new Error(message + '\nUsage: admit-model.mjs --fixture FILE | --url URL --model ID (--key-env NAME | --no-key) [--header "Name: value"]... [--record FILE]'), { usage: true });
}

function args(argv) {
  const result = { headers: [] };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    if (flag === '--no-key') {
      if (result.noKey) usage('duplicate --no-key');
      result.noKey = true;
    } else if (['--url', '--model', '--key-env', '--header', '--record', '--fixture'].includes(flag)) {
      const value = argv[++i];
      if (!value || value.startsWith('--')) usage(`missing value for ${flag}`);
      const prop = { '--key-env': 'keyEnv', '--header': 'headers' }[flag] || flag.slice(2);
      if (prop === 'headers') result.headers.push(value);
      else if (result[prop] !== undefined) usage(`duplicate ${flag}`);
      else result[prop] = value;
    } else usage(`unknown option: ${flag}`);
  }
  if (result.fixture) {
    if (result.url || result.model || result.keyEnv || result.noKey || result.record || result.headers.length) usage('--fixture cannot be combined with live options');
  } else {
    if (!result.url || !result.model || Boolean(result.keyEnv) === Boolean(result.noKey)) usage('live mode requires --url, --model and exactly one authentication choice');
    try { const url = new URL(result.url); if (!['http:', 'https:'].includes(url.protocol)) throw new Error(); } catch { usage('invalid --url'); }
    if (result.keyEnv && !process.env[result.keyEnv]) usage(`environment variable ${result.keyEnv} is empty or unset`);
    for (const header of result.headers) if (!/^[!#$%&'*+.^_`|~\w-]+:\s*[^\r\n]*$/.test(header)) usage('invalid --header');
  }
  return result;
}

function summarize(raw) {
  if (!raw || !Number.isInteger(raw.status)) throw new Error('fixture variant missing status');
  if (raw.status < 200 || raw.status >= 300) return { status: raw.status, text: (raw.text || '').slice(0, 300) };
  if (!Array.isArray(raw.events)) throw new Error('successful fixture variant missing events');
  let normalized;
  // A 2xx stream can still carry an { error } event (some routers reject an unknown
  // parameter that way): record it as this variant failing, not the whole probe.
  try { normalized = normalizeReceive(raw.events, { ...UNVERIFIED, thinkTags: true }); } catch (error) { return { status: raw.status, failed: true, text: `stream error: ${error.message}`.slice(0, 300) }; }
  let content = '', fieldChars = 0, field = null;
  for (const event of raw.events) {
    const delta = event.choices?.[0]?.delta || event.choices?.[0]?.message || {};
    if (typeof delta.content === 'string') content += delta.content;
    for (const name of REASONING_FIELDS) if (typeof delta[name] === 'string' && delta[name].length) {
      field ||= name;
      fieldChars += delta[name].length;
    }
  }
  const splitter = thinkSplitter();
  splitter.push(content);
  const tagChars = splitter.view({ final: true }).reasoning.length;
  const thinkBlocks = (content.match(/<\/think>/g) || []).length;
  const emptyThinkBlock = /<think>\s*<\/think>/.test(content);
  const completionTokens = normalized.usage?.completion_tokens ?? null;
  const reasoningTokens = normalized.usage?.completion_tokens_details?.reasoning_tokens ?? null;
  return { status: raw.status, fieldChars, field, tagChars, thinkBlocks, emptyThinkBlock, contentPreview: normalized.message.content.slice(0, 120), finish: normalized.finish, completionTokens, reasoningTokens, reasoned: fieldChars > 0 || tagChars > 0 || (reasoningTokens ?? 0) > 0 };
}

const ok = v => v.status >= 200 && v.status < 300 && !v.failed;

function evidence(name, variants) {
  return ['on', 'off'].map(mode => {
    const v = variants[`${name}:${mode}`];
    if (!ok(v)) return `${name}:${mode} HTTP ${v.status}${v.text ? ` ${v.text}` : ''}`;
    const details = [];
    if (v.reasoningTokens != null) details.push(`${v.reasoningTokens} reasoning tokens`);
    if (v.emptyThinkBlock) details.push('empty think block');
    if (v.thinkBlocks > 1) details.push(`${v.thinkBlocks} think blocks`);
    return `${name}:${mode} ${v.reasoned ? 'still reasoned' : 'did not reason'}${details.length ? ` (${details.join(', ')})` : ''}`;
  }).join('; ');
}

function classify(fixture) {
  const { model, measuredAt } = fixture;
  if (typeof model !== 'string' || !model || typeof measuredAt !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(measuredAt)) throw new Error('invalid fixture model or measuredAt');
  const variants = Object.fromEntries(keys.map(key => [key, summarize(fixture.variants?.[key])]));
  const gaps = [];
  const family = model.toLowerCase().split('/').pop();
  const reasoning = {};
  const base = variants.default;
  if (!ok(base)) {
    gaps.push('default request failed');
    for (const mode of ['on', 'off']) reasoning[mode] = { how: 'unmeasured', why: 'default request failed' };
  } else {
    const mode = base.reasoned ? 'on' : 'off';
    const other = mode === 'on' ? 'off' : 'on';
    reasoning[mode] = { how: 'default', why: `measured ${measuredAt}: no parameter -> ${mode}` };
    const controlling = names.find(name => {
      const on = variants[`${name}:on`], off = variants[`${name}:off`];
      return ok(on) && ok(off) && on.reasoned && !off.reasoned;
    });
    if (controlling) reasoning[other] = { how: 'wire', mechanism: controlling, why: `measured ${measuredAt}: ${controlling} switches on and off` };
    else {
      const why = names.map(name => evidence(name, variants)).join('; ');
      reasoning[other] = { how: 'unmeasured', why };
      gaps.push(`reasoning ${other} unmeasured: ${why}`);
    }
  }
  const verified = gaps.length === 0;
  const row = { family, prefixes: [family], verified, verifiedAt: measuredAt, verifiedBy: 'scripts/admit-model.mjs', notes: 'tool strictness not probed', dialect: 'openai', reasoning, thinkTags: Object.values(variants).some(v => v.thinkBlocks > 0), toolStrict: 'unmeasured' };
  return { model, measuredAt, prompt: PROBE_PROMPT, variants, row, verified, gaps };
}

async function live(options) {
  const key = options.keyEnv ? process.env[options.keyEnv] : null;
  const session = randomUUID();
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const line of options.headers) {
    const pos = line.indexOf(':');
    headers.append(line.slice(0, pos), line.slice(pos + 1).trim().replaceAll('{session}', session));
  }
  if (key) headers.set('authorization', `Bearer ${key}`);
  const variants = {};
  const base = { model: options.model, messages: [{ role: 'user', content: PROBE_PROMPT }], stream: true, stream_options: { include_usage: true }, temperature: TEMPERATURE, max_tokens: MAX_TOKENS };
  // Redact upstream echoes before storing or printing any response.
  const redact = value => {
    if (!key) return value;
    if (typeof value === 'string') return value.replaceAll(key, '[REDACTED]');
    if (Array.isArray(value)) return value.map(redact);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k.replaceAll(key, '[REDACTED]'), redact(v)]));
    return value;
  };
  for (const name of keys) {
    const [mechanism, mode] = name.split(':');
    const body = name === 'default' ? base : { ...base, ...structuredClone(REASONING_MECHANISMS[mechanism][mode]) };
    const response = await fetch(options.url, { method: 'POST', headers, body: JSON.stringify(body) });
    if (!response.ok) variants[name] = redact({ status: response.status, text: (await response.text()).slice(0, 300) });
    else {
      const events = [];
      await readSSE(response, event => events.push(event));
      variants[name] = redact({ status: response.status, events });
    }
  }
  return { model: options.model, measuredAt: new Date().toISOString().slice(0, 10), variants };
}

try {
  const options = args(process.argv.slice(2));
  const fixture = options.fixture ? JSON.parse(await readFile(options.fixture, 'utf8')) : await live(options);
  if (options.record) await writeFile(options.record, JSON.stringify(fixture, null, 2) + '\n');
  const result = classify(fixture);
  console.log(JSON.stringify(result, null, 2));
  if (!result.verified) process.exitCode = 3;
} catch (error) {
  console.error(error.usage ? error.message : `admission probe failed: ${error.message}`);
  process.exitCode = error.usage ? 2 : 1;
}
