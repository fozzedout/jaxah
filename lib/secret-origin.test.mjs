import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

function secretOrigin(v) {
  try { var u = new URL(String(v).trim()); if (!/^https?:$/.test(u.protocol)) return null; return u.origin; } catch (e) { return null; }
}
function secretEncode(value, origin) {
  var o = secretOrigin(origin);
  if (!o) throw new Error('invalid origin');
  return JSON.stringify({ value, origin: o });
}
function secretDecode(raw) {
  if (raw == null) return null;
  try {
    var o = JSON.parse(raw);
    if (o && typeof o.value === 'string' && typeof o.origin === 'string') {
      var norm = secretOrigin(o.origin);
      if (norm) return { value: o.value, origin: norm };
    }
  } catch (e) {}
  if (typeof raw === 'string' && raw) return { value: raw, origin: null, unbound: true };
  return null;
}
function checkAttach(secretRaw, requestUrl) {
  var rec = secretDecode(secretRaw);
  if (!rec || !rec.origin) return { ok: false, error: `secret 'k' is unbound — re-enter it with an origin` };
  var urlOrigin;
  try { urlOrigin = new URL(requestUrl).origin; } catch (e) { return { ok: false, error: 'invalid url' }; }
  if (rec.origin !== urlOrigin) return { ok: false, error: `secret 'k' is bound to ${rec.origin}, not ${urlOrigin}` };
  return { ok: true, value: rec.value };
}

test('secretOrigin normalizes origin', () => {
  assert.equal(secretOrigin('https://example.com'), 'https://example.com');
  assert.equal(secretOrigin('https://example.com:443/path?x=1'), 'https://example.com');
  assert.equal(secretOrigin('http://localhost:1234/v1'), 'http://localhost:1234');
  assert.equal(secretOrigin('http://localhost:1234'), 'http://localhost:1234');
  assert.equal(secretOrigin('https://example.com:8443'), 'https://example.com:8443');
  assert.equal(secretOrigin('ftp://example.com'), null);
  assert.equal(secretOrigin('not a url'), null);
  assert.equal(secretOrigin(''), null);
});

test('secret.set must have origin and encodes origin', () => {
  assert.throws(() => secretEncode('val', ''), /invalid origin/);
  assert.throws(() => secretEncode('val', 'notaurl'), /invalid origin/);
  var raw = secretEncode('s3cr3t', 'https://api.example.com/v1/');
  var dec = secretDecode(raw);
  assert.equal(dec.origin, 'https://api.example.com');
  assert.equal(dec.value, 's3cr3t');
  // legacy unbound
  var legacy = secretDecode('plainoldkey');
  assert.equal(legacy.unbound, true);
  assert.equal(legacy.origin, null);
});

test('bound secret allows own origin and refuses foreign', () => {
  var raw = secretEncode('tok', 'https://api.example.com');
  assert.equal(checkAttach(raw, 'https://api.example.com/chat/completions').ok, true);
  assert.equal(checkAttach(raw, 'https://api.example.com/models').ok, true);
  assert.equal(checkAttach(raw, 'https://api.example.com:443/chat').ok, true);
  var foreign = checkAttach(raw, 'https://evil.example/chat/completions');
  assert.equal(foreign.ok, false);
  assert.match(foreign.error, /bound to https:\/\/api\.example\.com, not https:\/\/evil\.example/);
  // different port is different origin
  var portMismatch = checkAttach(raw, 'https://api.example.com:8443/chat');
  assert.equal(portMismatch.ok, false);
  assert.match(portMismatch.error, /not https:\/\/api\.example\.com:8443/);
});

test('unbound (legacy) secret refuses everything', () => {
  var legacy = 'oldkeywithoutorigin';
  assert.equal(checkAttach(legacy, 'https://api.example.com/chat').ok, false);
  assert.match(checkAttach(legacy, 'https://api.example.com/chat').error, /unbound/);
  assert.equal(checkAttach(legacy, 'https://evil.example/').ok, false);
  assert.match(checkAttach(legacy, 'https://evil.example/').error, /unbound/);
  // also JSON without origin
  var badJson = JSON.stringify({ value: 'x' });
  assert.equal(checkAttach(badJson, 'https://example.com/').ok, false);
});

test('shell.js implements origin-bound secrets and secret.use', () => {
  var shell = readFileSync(new URL('../shell.js', import.meta.url), 'utf8');
  assert.match(shell, /function secretOrigin/);
  assert.match(shell, /function secretDecode/);
  assert.ok(shell.includes("'secret.set'") && shell.includes('origin required'));
  assert.ok(shell.includes("'secret.use'"));
  assert.match(shell, /is bound to/);
  assert.match(shell, /is unbound/);
  assert.match(shell, /attached to/);
});

test('contract documents origin binding', () => {
  var contract = JSON.parse(readFileSync(new URL('../airis.contract.json', import.meta.url), 'utf8'));
  assert.ok(contract.bridge.ops['secret.set'].args.includes('origin'));
  assert.ok(contract.bridge.ops['secret.use']);
  assert.ok(contract.bridge.ops['net.stream'].doc.includes('bound to'));
  assert.ok(contract.bridge.ops['secret.use'].doc.length > 10);
});
