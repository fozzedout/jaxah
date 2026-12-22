(function (root) {
  'use strict';

  /* Tiny dependency-free .xlsx/.xlsm reader for Airis OS.
     Browser (sandbox frame) and Node 22: ZIP central directory + deflate-raw
     via DecompressionStream, a small streaming XML tokenizer, and output in
     the .sheet document format. */

  var MAX_INFLATED = 20 * 1024 * 1024;
  var MAX_COLS = 52;
  var MAX_ROWS = 500;
  var MAX_SHEET_COLS = 702;
  var MAX_SHEET_ROWS = 9999;

  var NUM_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
  var PCT_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?%$/;

  function xlsxError(message) {
    return new Error('xlsx: ' + message);
  }

  function hasOwn(obj, key) {
    return Object.prototype.hasOwnProperty.call(obj, key);
  }

  function pad2(n) {
    n = Math.floor(Number(n)) || 0;
    return (n < 10 ? '0' : '') + n;
  }

  function pad4(n) {
    n = Math.floor(Number(n)) || 0;
    var s = String(n);
    while (s.length < 4) s = '0' + s;
    return s;
  }

  function colName(i) {
    if (typeof i !== 'number' || !isFinite(i) || Math.floor(i) !== i || i < 0) return '';
    var n = i + 1;
    var out = '';
    while (n > 0) {
      var rem = (n - 1) % 26;
      out = String.fromCharCode(65 + rem) + out;
      n = Math.floor((n - 1) / 26);
    }
    return out;
  }

  function colIndex(s) {
    if (typeof s !== 'string' || !/^[A-Za-z]+$/.test(s)) return -1;
    s = s.toUpperCase();
    var n = 0;
    for (var i = 0; i < s.length; i++) {
      n = n * 26 + (s.charCodeAt(i) - 64);
      if (n > 16384) return -1;
    }
    return n - 1;
  }

  function parseCellRef(ref) {
    var m = /^([A-Za-z]+)(\d+)$/.exec(String(ref == null ? '' : ref));
    if (!m) return null;
    var c = colIndex(m[1]);
    if (c < 0) return null;
    var r = parseInt(m[2], 10);
    if (!(r >= 1 && r <= 1048576)) return null;
    return { c: c, r: r };
  }

  /* ── ZIP ─────────────────────────────────────────────────────────────── */

  function toBytes(input) {
    if (input && typeof input === 'object' && typeof input.byteLength === 'number') {
      if (input.buffer && typeof input.byteOffset === 'number') {
        return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
      }
      return new Uint8Array(input);
    }
    throw xlsxError('expected an ArrayBuffer of .xlsx bytes');
  }

  function readU16(dv, off) {
    if (off < 0 || off + 2 > dv.byteLength) throw xlsxError('truncated ZIP archive');
    return dv.getUint16(off, true);
  }

  function readU32(dv, off) {
    if (off < 0 || off + 4 > dv.byteLength) throw xlsxError('truncated ZIP archive');
    return dv.getUint32(off, true);
  }

  function findEocd(dv, len) {
    if (len < 22) throw xlsxError('not a ZIP archive');
    var min = Math.max(0, len - 22 - 65535);
    for (var i = len - 22; i >= min; i--) {
      if (dv.getUint8(i) === 0x50 && dv.getUint8(i + 1) === 0x4b &&
          dv.getUint8(i + 2) === 0x05 && dv.getUint8(i + 3) === 0x06) {
        var commentLen = dv.getUint16(i + 20, true);
        if (i + 22 + commentLen === len) return i;
      }
    }
    throw xlsxError('not a ZIP archive (missing end of central directory)');
  }

  function decodeUtf8(bytes) {
    if (typeof TextDecoder !== 'function') {
      var out = '';
      for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
      return out;
    }
    try {
      return new TextDecoder('utf-8').decode(bytes);
    } catch (e) {
      return new TextDecoder().decode(bytes);
    }
  }

  function readZip(bytes) {
    var dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    var len = bytes.byteLength;
    if (len < 22) throw xlsxError('not a ZIP archive');
    var eocd = findEocd(dv, len);
    if (eocd >= 20 && readU32(dv, eocd - 20) === 0x07064b50) {
      throw xlsxError('ZIP64 archives are not supported');
    }
    var diskNo = readU16(dv, eocd + 4);
    var cdDisk = readU16(dv, eocd + 6);
    var diskEntries = readU16(dv, eocd + 8);
    var totalEntries = readU16(dv, eocd + 10);
    var cdSize = readU32(dv, eocd + 12);
    var cdOffset = readU32(dv, eocd + 16);
    if (diskEntries === 0xffff || totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      throw xlsxError('ZIP64 archives are not supported');
    }
    if (diskNo !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) {
      throw xlsxError('multi-disk ZIP archives are not supported');
    }
    if (cdOffset + cdSize > len) throw xlsxError('bad ZIP central directory');
    var entries = {};
    var lower = {};
    var p = cdOffset;
    var count = 0;
    var declaredTotal = 0;
    var end = cdOffset + cdSize;
    while (p < end) {
      if (p + 46 > len) throw xlsxError('truncated ZIP central directory');
      if (readU32(dv, p) !== 0x02014b50) throw xlsxError('bad ZIP central directory entry');
      var flags = readU16(dv, p + 8);
      var method = readU16(dv, p + 10);
      var compSize = readU32(dv, p + 20);
      var uncompSize = readU32(dv, p + 24);
      var nameLen = readU16(dv, p + 28);
      var extraLen = readU16(dv, p + 30);
      var commentLen = readU16(dv, p + 32);
      var diskStart = readU16(dv, p + 34);
      var localOff = readU32(dv, p + 42);
      var next = p + 46 + nameLen + extraLen + commentLen;
      if (next > len) throw xlsxError('truncated ZIP central directory entry');
      if (flags & 0x0001 || flags & 0x0040) throw xlsxError('encrypted ZIP entries are not supported');
      if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOff === 0xffffffff || diskStart === 0xffff) {
        throw xlsxError('ZIP64 archives are not supported');
      }
      var extraStart = p + 46 + nameLen;
      var extraEnd = extraStart + extraLen;
      var ep = extraStart;
      while (ep + 4 <= extraEnd) {
        var extraId = readU16(dv, ep);
        var extraSize = readU16(dv, ep + 2);
        if (ep + 4 + extraSize > extraEnd) throw xlsxError('bad ZIP extra field');
        if (extraId === 0x0001) throw xlsxError('ZIP64 archives are not supported');
        if (extraId === 0x9901) throw xlsxError('encrypted ZIP entries are not supported');
        ep += 4 + extraSize;
      }
      if (method !== 0 && method !== 8) {
        throw xlsxError('unsupported ZIP compression method (' + method + ')');
      }
      if (diskStart !== 0) throw xlsxError('multi-disk ZIP archives are not supported');
      declaredTotal += uncompSize;
      if (declaredTotal > MAX_INFLATED) throw xlsxError('inflated content exceeds 20 MB');
      var nameBytes = bytes.subarray(p + 46, p + 46 + nameLen);
      var name = decodeUtf8(nameBytes).replace(/\\/g, '/');
      entries[name] = {
        name: name,
        flags: flags,
        method: method,
        compSize: compSize,
        uncompSize: uncompSize,
        localOff: localOff
      };
      if (!hasOwn(lower, name.toLowerCase())) lower[name.toLowerCase()] = name;
      p = next;
      count++;
    }
    if (count !== totalEntries) throw xlsxError('bad ZIP entry count');
    return { bytes: bytes, dv: dv, entries: entries, lower: lower };
  }

  function lookupEntry(zip, path) {
    if (hasOwn(zip.entries, path)) return zip.entries[path];
    var orig = zip.lower[String(path).toLowerCase()];
    return orig ? zip.entries[orig] : null;
  }

  function inflateEntry(zip, entry, state) {
    var bytes = zip.bytes;
    var dv = zip.dv;
    var localOff = entry.localOff;
    if (localOff < 0 || localOff + 30 > bytes.byteLength) {
      throw xlsxError('truncated ZIP local header for ' + entry.name);
    }
    if (readU32(dv, localOff) !== 0x04034b50) {
      throw xlsxError('bad ZIP local header for ' + entry.name);
    }
    var lflags = readU16(dv, localOff + 6);
    if (lflags & 0x0001 || lflags & 0x0040) {
      throw xlsxError('encrypted ZIP entries are not supported');
    }
    var nameLen = readU16(dv, localOff + 26);
    var extraLen = readU16(dv, localOff + 28);
    var dataStart = localOff + 30 + nameLen + extraLen;
    if (dataStart + entry.compSize > bytes.byteLength) {
      throw xlsxError('truncated ZIP entry: ' + entry.name);
    }
    var comp = bytes.subarray(dataStart, dataStart + entry.compSize);
    if (entry.method === 0) {
      if (entry.uncompSize !== entry.compSize) {
        throw xlsxError('bad stored size for ' + entry.name);
      }
      if (state.inflated + comp.length > MAX_INFLATED) {
        throw xlsxError('inflated content exceeds 20 MB');
      }
      state.inflated += comp.length;
      return Promise.resolve(new Uint8Array(comp));
    }
    if (entry.method !== 8) {
      throw xlsxError('unsupported ZIP compression method (' + entry.method + ') for ' + entry.name);
    }
    if (typeof DecompressionStream !== 'function') {
      throw xlsxError('DecompressionStream is not available');
    }
    if (entry.uncompSize > MAX_INFLATED - state.inflated) {
      throw xlsxError('inflated content exceeds 20 MB');
    }
    var stream;
    try {
      stream = new Blob([comp]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    } catch (e) {
      throw xlsxError('could not inflate ' + entry.name);
    }
    var reader = stream.getReader();
    var chunks = [];
    var total = 0;
    function pump() {
      return reader.read().then(function (res) {
        if (res.done) return;
        var chunk = res.value;
        total += chunk.length;
        if (state.inflated + total > MAX_INFLATED) {
          try { reader.cancel(); } catch (e) {}
          throw xlsxError('inflated content exceeds 20 MB');
        }
        chunks.push(chunk);
        return pump();
      }, function () {
        throw xlsxError('corrupt compressed data in ' + entry.name);
      });
    }
    return pump().then(function () {
      if (entry.uncompSize > 0 && total !== entry.uncompSize) {
        throw xlsxError('bad uncompressed size for ' + entry.name);
      }
      state.inflated += total;
      var out = new Uint8Array(total);
      var off = 0;
      for (var i = 0; i < chunks.length; i++) {
        out.set(chunks[i], off);
        off += chunks[i].length;
      }
      return out;
    });
  }

  function readEntryBytes(zip, path, state) {
    var entry = lookupEntry(zip, path);
    if (!entry) return Promise.resolve(null);
    if (hasOwn(state.cache, entry.name)) return Promise.resolve(state.cache[entry.name]);
    var p;
    try {
      p = inflateEntry(zip, entry, state);
    } catch (e) {
      return Promise.reject(e);
    }
    return p.then(function (out) {
      state.cache[entry.name] = out;
      return out;
    });
  }

  function readText(zip, path, state) {
    return readEntryBytes(zip, path, state).then(function (bytes) {
      return bytes ? decodeUtf8(bytes) : null;
    });
  }

  function readAllText(zip, paths, state) {
    var out = {};
    var chain = Promise.resolve();
    var list = paths.filter(function (p, i) { return p && paths.indexOf(p) === i; });
    list.forEach(function (p) {
      chain = chain.then(function () {
        return readText(zip, p, state).then(function (text) { out[p] = text; });
      });
    });
    return chain.then(function () { return out; });
  }

  /* ── tiny safe XML tokenizer ────────────────────────────────────────── */

  function localName(name) {
    var k = String(name).indexOf(':');
    return k >= 0 ? String(name).slice(k + 1) : String(name);
  }

  function attrVal(attrs, name) {
    if (hasOwn(attrs, name)) return attrs[name];
    return '';
  }

  function decodeEntities(s) {
    if (s.indexOf('&') < 0) return s;
    return s.replace(/&(#x[0-9A-Fa-f]+|#[0-9]+|amp|lt|gt|quot|apos);/g, function (m, ent) {
      if (ent === 'amp') return '&';
      if (ent === 'lt') return '<';
      if (ent === 'gt') return '>';
      if (ent === 'quot') return '"';
      if (ent === 'apos') return "'";
      if (ent.charAt(0) === '#') {
        var code = (ent.charAt(1) === 'x' || ent.charAt(1) === 'X') ?
          parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10);
        if (!isFinite(code) || code < 0 || code > 0x10ffff) return m;
        if (code >= 0xd800 && code <= 0xdfff) return m;
        if (code <= 0xffff) return String.fromCharCode(code);
        code -= 0x10000;
        return String.fromCharCode(0xd800 + (code >> 10), 0xdc00 + (code & 0x3ff));
      }
      return m;
    });
  }

  function parseXml(xml, handlers) {
    var i = 0;
    var n = xml.length;
    var stack = [];
    function emitText(s) {
      if (!s) return;
      var txt = decodeEntities(s);
      if (txt && handlers.text) handlers.text(txt);
    }
    while (i < n) {
      var lt = xml.indexOf('<', i);
      if (lt < 0) { emitText(xml.slice(i)); break; }
      if (lt > i) emitText(xml.slice(i, lt));
      if (xml.substr(lt, 4) === '<!--') {
        var ce = xml.indexOf('-->', lt + 4);
        if (ce < 0) throw xlsxError('malformed XML comment');
        i = ce + 3;
        continue;
      }
      if (xml.substr(lt, 9) === '<![CDATA[') {
        var cd = xml.indexOf(']]>', lt + 9);
        if (cd < 0) throw xlsxError('malformed XML CDATA');
        if (handlers.text) handlers.text(xml.slice(lt + 9, cd));
        i = cd + 3;
        continue;
      }
      if (xml.charAt(lt + 1) === '?') {
        var pe = xml.indexOf('?>', lt + 2);
        if (pe < 0) throw xlsxError('malformed XML declaration');
        i = pe + 2;
        continue;
      }
      if (xml.substr(lt, 2) === '<!') {
        throw xlsxError('XML DOCTYPE is not supported');
      }
      if (xml.charAt(lt + 1) === '/') {
        var gt = xml.indexOf('>', lt + 2);
        if (gt < 0) throw xlsxError('malformed XML close tag');
        var rawClose = xml.slice(lt + 2, gt).trim();
        var sp = rawClose.search(/\s/);
        if (sp >= 0) rawClose = rawClose.slice(0, sp);
        var closeName = localName(rawClose);
        if (!stack.length || stack[stack.length - 1] !== closeName) {
          throw xlsxError('malformed XML: unexpected </' + rawClose + '>');
        }
        stack.pop();
        if (handlers.close) handlers.close(closeName);
        i = gt + 1;
        continue;
      }
      var j = lt + 1;
      var nameStart = j;
      while (j < n && !/[\s\/>]/.test(xml.charAt(j))) j++;
      var rawName = xml.slice(nameStart, j);
      if (!rawName) throw xlsxError('malformed XML open tag');
      var name = localName(rawName);
      var attrs = {};
      var selfClose = false;
      var closed = false;
      while (j < n) {
        var ch = xml.charAt(j);
        if (/\s/.test(ch)) { j++; continue; }
        if (ch === '>') { j++; closed = true; break; }
        if (ch === '/') {
          if (xml.charAt(j + 1) === '>') { selfClose = true; closed = true; j += 2; break; }
          throw xlsxError('malformed XML tag <' + rawName + '>');
        }
        var aStart = j;
        while (j < n && !/[\s=\/>]/.test(xml.charAt(j))) j++;
        var aName = xml.slice(aStart, j);
        if (!aName) throw xlsxError('malformed XML attribute in <' + rawName + '>');
        while (j < n && /\s/.test(xml.charAt(j))) j++;
        if (xml.charAt(j) !== '=') throw xlsxError('malformed XML attribute ' + aName);
        j++;
        while (j < n && /\s/.test(xml.charAt(j))) j++;
        var q = xml.charAt(j);
        if (q !== '"' && q !== "'") throw xlsxError('malformed XML attribute value');
        j++;
        var vEnd = xml.indexOf(q, j);
        if (vEnd < 0) throw xlsxError('unterminated XML attribute value');
        var aVal = decodeEntities(xml.slice(j, vEnd));
        j = vEnd + 1;
        var aLocal = localName(aName);
        attrs[aName] = aVal;
        if (!hasOwn(attrs, aLocal)) attrs[aLocal] = aVal;
      }
      if (!closed) throw xlsxError('malformed XML tag <' + rawName + '>');
      if (handlers.open) handlers.open(name, attrs, selfClose);
      if (selfClose) {
        if (handlers.close) handlers.close(name);
      } else {
        stack.push(name);
      }
      i = j;
    }
    if (stack.length) throw xlsxError('malformed XML: unclosed <' + stack[stack.length - 1] + '>');
  }

  /* ── formula support check (matches lib/sheet-engine.js) ────────────── */

  var SUPPORTED_FUNCS = {
    SUM: 1, AVERAGE: 1, MIN: 1, MAX: 1, COUNT: 1, COUNTA: 1, IF: 1,
    ROUND: 1, ABS: 1, CONCAT: 1, CONCATENATE: 1, LEN: 1,
    AND: 1, OR: 1, NOT: 1, UPPER: 1, LOWER: 1
  };

  function isDigitCh(ch) { return ch >= '0' && ch <= '9'; }
  function isLetterCh(ch) { return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z'); }

  function tokenizeFormula(src) {
    var tokens = [];
    var i = 0;
    var n = src.length;
    function isWordChar(ch) {
      return isLetterCh(ch) || isDigitCh(ch) || ch === '_' || ch === '$';
    }
    while (i < n) {
      var ch = src.charAt(i);
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '"') {
        i++;
        var s = '';
        var closed = false;
        while (i < n) {
          var c = src.charAt(i);
          if (c === '"') {
            if (src.charAt(i + 1) === '"') { s += '"'; i += 2; continue; }
            i++;
            closed = true;
            break;
          }
          s += c;
          i++;
        }
        if (!closed) throw new Error('bad string');
        tokens.push({ t: 'str', v: s });
        continue;
      }
      if (isDigitCh(ch) || (ch === '.' && isDigitCh(src.charAt(i + 1)))) {
        var m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
        if (!m) throw new Error('bad number');
        tokens.push({ t: 'num', v: Number(m[0]) });
        i += m[0].length;
        continue;
      }
      if (isLetterCh(ch) || ch === '$' || ch === '_') {
        var j = i;
        while (j < n && isWordChar(src.charAt(j))) j++;
        tokens.push({ t: 'word', v: src.slice(i, j) });
        i = j;
        continue;
      }
      var two = src.slice(i, i + 2);
      if (two === '<=' || two === '>=' || two === '<>') {
        tokens.push({ t: 'op', v: two });
        i += 2;
        continue;
      }
      if (ch === '(') { tokens.push({ t: 'lparen' }); i++; continue; }
      if (ch === ')') { tokens.push({ t: 'rparen' }); i++; continue; }
      if (ch === ',') { tokens.push({ t: 'comma' }); i++; continue; }
      if ('+-*/^&%=<>:'.indexOf(ch) >= 0) {
        tokens.push({ t: 'op', v: ch });
        i++;
        continue;
      }
      throw new Error('bad char');
    }
    tokens.push({ t: 'eof' });
    return tokens;
  }

  function FormulaParser(tokens) {
    this.tokens = tokens;
    this.i = 0;
  }
  FormulaParser.prototype.peek = function () { return this.tokens[this.i]; };
  FormulaParser.prototype.next = function () { return this.tokens[this.i++]; };
  FormulaParser.prototype.isOp = function (v) {
    var t = this.peek();
    return t.t === 'op' && t.v === v;
  };
  FormulaParser.prototype.parse = function () {
    if (this.peek().t === 'eof') throw new Error('empty formula');
    this.parseComparison();
    if (this.peek().t !== 'eof') throw new Error('trailing token');
  };
  FormulaParser.prototype.parseComparison = function () {
    this.parseConcat();
    for (;;) {
      var t = this.peek();
      if (t.t === 'op' && (t.v === '=' || t.v === '<>' || t.v === '<' || t.v === '>' || t.v === '<=' || t.v === '>=')) {
        this.next();
        this.parseConcat();
      } else break;
    }
  };
  FormulaParser.prototype.parseConcat = function () {
    this.parseAdd();
    while (this.isOp('&')) { this.next(); this.parseAdd(); }
  };
  FormulaParser.prototype.parseAdd = function () {
    this.parseMul();
    while (this.isOp('+') || this.isOp('-')) { this.next(); this.parseMul(); }
  };
  FormulaParser.prototype.parseMul = function () {
    this.parsePow();
    while (this.isOp('*') || this.isOp('/')) { this.next(); this.parsePow(); }
  };
  FormulaParser.prototype.parsePow = function () {
    this.parsePercent();
    while (this.isOp('^')) { this.next(); this.parsePercent(); }
  };
  FormulaParser.prototype.parsePercent = function () {
    this.parseUnary();
    while (this.isOp('%')) { this.next(); }
  };
  FormulaParser.prototype.parseUnary = function () {
    if (this.isOp('+') || this.isOp('-')) { this.next(); this.parseUnary(); return; }
    this.parsePrimary();
  };
  FormulaParser.prototype.parsePrimary = function () {
    var tok = this.peek();
    if (tok.t === 'lparen') {
      this.next();
      this.parseComparison();
      if (this.peek().t !== 'rparen') throw new Error('missing )');
      this.next();
      return;
    }
    if (tok.t === 'num' || tok.t === 'str') { this.next(); return; }
    if (tok.t === 'word') {
      this.next();
      if (this.peek().t === 'lparen') {
        this.next();
        var name = tok.v.toUpperCase();
        if (!hasOwn(SUPPORTED_FUNCS, name)) throw new Error('unsupported function');
        if (this.peek().t === 'rparen') { this.next(); return; }
        for (;;) {
          this.parseComparison();
          if (this.peek().t === 'comma') { this.next(); continue; }
          if (this.peek().t === 'rparen') { this.next(); break; }
          throw new Error('bad arguments');
        }
        return;
      }
      var raw = tok.v;
      if (/^\$?[A-Za-z]+\$?\d+$/.test(raw)) {
        if (this.isOp(':')) {
          this.next();
          var rt = this.peek();
          if (rt.t !== 'word' || !/^\$?[A-Za-z]+\$?\d+$/.test(rt.v)) throw new Error('bad range');
          this.next();
        }
        return;
      }
      if (/^(?:TRUE|FALSE)$/i.test(raw)) return;
      throw new Error('unsupported name');
    }
    throw new Error('bad primary');
  };

  function canEvalFormula(body) {
    try {
      var parser = new FormulaParser(tokenizeFormula(body));
      parser.parse();
    } catch (e) {
      return false;
    }
    if (root.SheetEngine && typeof root.SheetEngine.evaluate === 'function') {
      try {
        var res = root.SheetEngine.evaluate({ ZZ9999: '=' + body });
        var cell = res && res.ZZ9999;
        if (cell && cell.type === 'error' && (cell.value === '#ERROR!' || cell.value === '#NAME?')) return false;
      } catch (e2) {
        return false;
      }
    }
    return true;
  }

  function normalizeFormulaText(text) {
    text = String(text == null ? '' : text).trim();
    if (text.charAt(0) === '=') text = text.slice(1);
    return text;
  }

  function shiftFormula(formula, dC, dR) {
    if (!dC && !dR) return formula;
    var out = '';
    var i = 0;
    var n = formula.length;
    while (i < n) {
      var ch = formula.charAt(i);
      if (ch === '"') {
        out += ch;
        i++;
        while (i < n) {
          var c = formula.charAt(i);
          out += c;
          i++;
          if (c === '"') {
            if (formula.charAt(i) === '"') { out += '"'; i++; continue; }
            break;
          }
        }
        continue;
      }
      if (ch === '!' || ch === "'" || ch === '[') return null;
      if (/[A-Za-z$]/.test(ch)) {
        var prev = i > 0 ? formula.charAt(i - 1) : '';
        var m = /^(\$?)([A-Za-z]{1,3})(\$?)([0-9]+)/.exec(formula.slice(i));
        if (m && !/[A-Za-z0-9_$]/.test(prev)) {
          var after = formula.charAt(i + m[0].length);
          if (!/[A-Za-z0-9_($]/.test(after)) {
            var cidx = colIndex(m[2]);
            var rowNum = parseInt(m[4], 10);
            if (cidx < 0 || cidx > MAX_SHEET_COLS - 1 || rowNum < 1 || (m[4].length > 1 && m[4].charAt(0) === '0')) return null;
            var nc = m[1] === '$' ? cidx : cidx + dC;
            var nr = m[3] === '$' ? rowNum : rowNum + dR;
            if (nc < 0 || nc > MAX_SHEET_COLS - 1 || nr < 1 || nr > MAX_SHEET_ROWS) return null;
            out += m[1] + colName(nc) + m[3] + String(nr);
            i += m[0].length;
            continue;
          }
        }
      }
      out += ch;
      i++;
    }
    return out;
  }

  function resolveCellFormula(cell, sharedFormulas) {
    if (!cell.hasF) return null;
    var fa = cell.fAttrs || {};
    var fType = String(fa.t == null ? '' : fa.t).toLowerCase();
    var text = normalizeFormulaText(cell.fText);
    if (fType === 'shared') {
      var si = fa.si == null ? '' : String(fa.si);
      if (text !== '') {
        sharedFormulas[si] = { c: cell.c, r: cell.r, text: text };
        return text;
      }
      if (!hasOwn(sharedFormulas, si)) return null;
      var master = sharedFormulas[si];
      return shiftFormula(master.text, cell.c - master.c, cell.r - master.r);
    }
    if (fType === '' || fType === 'normal') return text !== '' ? text : null;
    return null;
  }

  /* ── workbook parts ─────────────────────────────────────────────────── */

  function parseSharedStrings(xml) {
    var items = [];
    if (!xml) return items;
    var cur = null;
    var inT = false;
    var buf = '';
    var rPhDepth = 0;
    parseXml(xml, {
      open: function (name) {
        if (name === 'si') { cur = ''; return; }
        if (cur === null) return;
        if (name === 'rPh') { rPhDepth++; return; }
        if (name === 't' && rPhDepth === 0) { inT = true; buf = ''; }
      },
      text: function (t) { if (inT) buf += t; },
      close: function (name) {
        if (name === 't' && inT) {
          if (cur !== null) cur += buf;
          inT = false;
          buf = '';
          return;
        }
        if (name === 'rPh') { if (rPhDepth > 0) rPhDepth--; return; }
        if (name === 'si') { items.push(cur === null ? '' : cur); cur = null; }
      }
    });
    return items;
  }

  function parseWorkbook(xml) {
    var workbook = { sheets: [], date1904: false };
    parseXml(xml, {
      open: function (name, attrs) {
        if (name === 'workbookPr') {
          var v = String(attrs.date1904 == null ? '' : attrs.date1904).toLowerCase();
          if (v === '1' || v === 'true') workbook.date1904 = true;
        } else if (name === 'sheet') {
          workbook.sheets.push({
            name: attrs.name == null ? '' : String(attrs.name),
            sheetId: attrs.sheetId == null ? '' : String(attrs.sheetId),
            state: attrs.state == null ? 'visible' : String(attrs.state),
            rId: attrVal(attrs, 'r:id') || attrVal(attrs, 'id')
          });
        }
      }
    });
    return workbook;
  }

  function parseRels(xml) {
    var map = {};
    if (!xml) return map;
    parseXml(xml, {
      open: function (name, attrs) {
        if (name !== 'Relationship') return;
        var id = attrs.Id != null ? String(attrs.Id) : (attrs.id != null ? String(attrs.id) : '');
        if (!id) return;
        map[id] = {
          type: attrs.Type != null ? String(attrs.Type) : '',
          target: attrs.Target != null ? String(attrs.Target) : '',
          mode: attrs.TargetMode != null ? String(attrs.TargetMode) : ''
        };
      }
    });
    return map;
  }

  function resolveTarget(baseDir, target) {
    target = String(target == null ? '' : target).replace(/\\/g, '/');
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return '';
    var parts = target.charAt(0) === '/' ? [] : String(baseDir || '').split('/');
    var tparts = target.split('/');
    for (var i = 0; i < tparts.length; i++) {
      var part = tparts[i];
      if (!part || part === '.') continue;
      if (part === '..') { if (parts.length) parts.pop(); continue; }
      parts.push(part);
    }
    return parts.join('/');
  }

  function relTargetFor(rels, suffix, baseDir) {
    var ids = Object.keys(rels);
    for (var i = 0; i < ids.length; i++) {
      var rel = rels[ids[i]];
      if (!rel || !rel.target) continue;
      if (rel.mode && rel.mode.toLowerCase() === 'external') continue;
      var type = String(rel.type || '');
      if (type === suffix || type.slice(-(suffix.length + 1)) === '/' + suffix) {
        return resolveTarget(baseDir, rel.target);
      }
    }
    return '';
  }

  var BUILTIN_FORMATS = {
    0: 'General',
    1: '0',
    2: '0.00',
    3: '#,##0',
    4: '#,##0.00',
    5: '$#,##0_);($#,##0)',
    6: '$#,##0_);[Red]($#,##0)',
    7: '$#,##0.00_);($#,##0.00)',
    8: '$#,##0.00_);[Red]($#,##0.00)',
    9: '0%',
    10: '0.00%',
    11: '0.00E+00',
    12: '# ?/?',
    13: '# ??/??',
    14: 'm/d/yyyy',
    15: 'd-mmm-yy',
    16: 'd-mmm',
    17: 'mmm-yy',
    18: 'h:mm AM/PM',
    19: 'h:mm:ss AM/PM',
    20: 'h:mm',
    21: 'h:mm:ss',
    22: 'm/d/yyyy h:mm',
    37: '#,##0 ;(#,##0)',
    38: '#,##0 ;[Red](#,##0)',
    39: '#,##0.00;(#,##0.00)',
    40: '#,##0.00;[Red](#,##0.00)',
    45: 'mm:ss',
    46: '[h]:mm:ss',
    47: 'mmss.0',
    48: '##0.0E+0',
    49: '@'
  };

  function cleanFormatCode(code) {
    var out = '';
    var i = 0;
    var n = code.length;
    while (i < n) {
      var ch = code.charAt(i);
      if (ch === '"') {
        i++;
        while (i < n) {
          if (code.charAt(i) === '"') {
            if (code.charAt(i + 1) === '"') { i += 2; continue; }
            i++;
            break;
          }
          i++;
        }
        continue;
      }
      if (ch === '\\' || ch === '_' || ch === '*') { i += 2; continue; }
      if (ch === '[') {
        var end = code.indexOf(']', i + 1);
        if (end < 0) break;
        var inner = code.slice(i + 1, end);
        if (/^[hms]+$/i.test(inner)) out += inner;
        i = end + 1;
        continue;
      }
      out += ch;
      i++;
    }
    return out;
  }

  function decimalPlaces(cleaned) {
    var section = cleaned.split(';')[0] || '';
    var m = /\.([0#?]+)/.exec(section);
    return m ? m[1].length : 0;
  }

  function classifyNumFmt(id, code) {
    var hasCode = code != null && String(code) !== '';
    if (!hasCode && ((id >= 27 && id <= 36) || (id >= 50 && id <= 58))) {
      return { kind: 'date', fmt: null, hasDate: true, hasTime: false, hasSeconds: false };
    }
    var raw = hasCode ? String(code) : (BUILTIN_FORMATS[id] || '');
    var cleaned = cleanFormatCode(raw);
    var hasDateLetters = /[yd]/i.test(cleaned);
    var hasTimeLetters = /[hs]/i.test(cleaned) || /:/.test(cleaned);
    var hasM = /m/i.test(cleaned);
    var hasDate = hasDateLetters || (!hasTimeLetters && hasM);
    var hasTime = hasTimeLetters;
    if (hasDate || hasTime) {
      return {
        kind: hasDate && hasTime ? 'datetime' : (hasDate ? 'date' : 'time'),
        fmt: null,
        hasDate: hasDate,
        hasTime: hasTime,
        hasSeconds: /s/i.test(cleaned)
      };
    }
    var dp = decimalPlaces(cleaned);
    if (cleaned.indexOf('%') >= 0) {
      if (dp >= 0 && dp <= 6) return { kind: 'percent', fmt: { type: 'percent', dp: dp }, hasDate: false, hasTime: false, hasSeconds: false };
      return { kind: 'plain', fmt: null, hasDate: false, hasTime: false, hasSeconds: false };
    }
    var symbols = '';
    var bracketRe = /\[\$([^\]]*)\]/g;
    var bm;
    while ((bm = bracketRe.exec(raw)) !== null) {
      var sym = String(bm[1] || '');
      var dash = sym.indexOf('-');
      if (dash >= 0) sym = sym.slice(0, dash);
      symbols += sym;
    }
    var bare = raw.replace(/\[\$[^\]]*\]/g, '');
    var symbolRe = /[£$€¥₹₽₩]/g;
    var sm;
    while ((sm = symbolRe.exec(bare)) !== null) symbols += sm[0];
    if (symbols) {
      if (dp < 0 || dp > 6) return { kind: 'plain', fmt: null, hasDate: false, hasTime: false, hasSeconds: false };
      if (symbols.indexOf('£') >= 0) return { kind: 'currency', fmt: { type: 'currency', dp: dp }, hasDate: false, hasTime: false, hasSeconds: false };
      var hasDigitsCur = /[0#?]/.test(cleaned);
      if (hasDigitsCur && cleaned.indexOf('/') < 0 && !/[eE][+-]/.test(cleaned)) {
        return { kind: 'number', fmt: { type: 'number', dp: dp }, hasDate: false, hasTime: false, hasSeconds: false };
      }
      return { kind: 'plain', fmt: null, hasDate: false, hasTime: false, hasSeconds: false };
    }
    var hasDigits = /[0#?]/.test(cleaned);
    if (hasDigits && cleaned.indexOf('/') < 0 && !/[eE][+-]/.test(cleaned)) {
      if (dp >= 0 && dp <= 6) return { kind: 'number', fmt: { type: 'number', dp: dp }, hasDate: false, hasTime: false, hasSeconds: false };
    }
    return { kind: 'plain', fmt: null, hasDate: false, hasTime: false, hasSeconds: false };
  }

  function parseStyles(xml) {
    var styles = { numFmts: {}, fonts: [], cellXfs: [] };
    if (!xml) return styles;
    var mode = '';
    var curFont = null;
    var curXf = null;
    function boolAttr(attrs) {
      if (!hasOwn(attrs, 'val')) return true;
      var v = String(attrs.val == null ? '' : attrs.val).trim().toLowerCase();
      return v === '' || v === '1' || v === 'true';
    }
    parseXml(xml, {
      open: function (name, attrs) {
        if (name === 'numFmts') { mode = 'numFmts'; return; }
        if (name === 'fonts') { mode = 'fonts'; return; }
        if (name === 'cellXfs') { mode = 'cellXfs'; return; }
        if (mode === 'fonts') {
          if (name === 'font') { curFont = { b: false, i: false }; return; }
          if (!curFont) return;
          if (name === 'b') { curFont.b = boolAttr(attrs); return; }
          if (name === 'i') { curFont.i = boolAttr(attrs); return; }
          return;
        }
        if (mode === 'numFmts') {
          if (name === 'numFmt') {
            var nid = parseInt(attrs.numFmtId, 10);
            if (isFinite(nid)) styles.numFmts[String(nid)] = attrs.formatCode == null ? '' : String(attrs.formatCode);
          }
          return;
        }
        if (mode === 'cellXfs') {
          if (name === 'xf') {
            curXf = {
              numFmtId: parseInt(attrs.numFmtId, 10) || 0,
              fontId: parseInt(attrs.fontId, 10) || 0,
              align: ''
            };
            return;
          }
          if (name === 'alignment' && curXf) {
            var h = attrs.horizontal == null ? '' : String(attrs.horizontal).toLowerCase();
            if (h === 'left' || h === 'center' || h === 'right') curXf.align = h;
          }
        }
      },
      close: function (name) {
        if (name === 'numFmts' || name === 'fonts' || name === 'cellXfs') { mode = ''; return; }
        if (mode === 'fonts' && name === 'font') {
          if (curFont) styles.fonts.push(curFont);
          curFont = null;
          return;
        }
        if (mode === 'cellXfs' && name === 'xf') {
          if (curXf) styles.cellXfs.push(curXf);
          curXf = null;
        }
      }
    });
    return styles;
  }

  /* ── cell values and dates ──────────────────────────────────────────── */

  function stringCellValue(s) {
    s = s == null ? '' : String(s);
    if (s === '') return '';
    var t = s.trim();
    if (s.charAt(0) === '=' || s.charAt(0) === "'" ||
        NUM_RE.test(t) || PCT_RE.test(t) || /^(?:true|false)$/i.test(t)) {
      return "'" + s;
    }
    return s;
  }

  function formatTimeParts(h, m, s, withSeconds) {
    var out = pad2(h) + ':' + pad2(m);
    if (withSeconds) out += ':' + pad2(s);
    return out;
  }

  function excelSerialToDateText(serial, style, date1904) {
    if (!isFinite(serial)) return String(serial);
    var days = Math.floor(serial);
    var frac = serial - days;
    var base = date1904 ? Date.UTC(1904, 0, 1) :
      (days < 60 ? Date.UTC(1899, 11, 31) : Date.UTC(1899, 11, 30));
    if (style && style.kind === 'time') {
      var f = serial - Math.floor(serial);
      var secOfDay = style.hasSeconds ? Math.round(f * 86400) : Math.round(f * 1440) * 60;
      secOfDay = ((secOfDay % 86400) + 86400) % 86400;
      return formatTimeParts(Math.floor(secOfDay / 3600), Math.floor((secOfDay % 3600) / 60), secOfDay % 60, style.hasSeconds);
    }
    var d = new Date(base + days * 86400000);
    var out = pad4(d.getUTCFullYear()) + '-' + pad2(d.getUTCMonth() + 1) + '-' + pad2(d.getUTCDate());
    if (style && style.hasTime) {
      var sec = style.hasSeconds ? Math.round(frac * 86400) : Math.round(frac * 1440) * 60;
      if (sec >= 86400) {
        var d2 = new Date(base + (days + 1) * 86400000);
        out = pad4(d2.getUTCFullYear()) + '-' + pad2(d2.getUTCMonth() + 1) + '-' + pad2(d2.getUTCDate());
        sec = 0;
      }
      out += 'T' + formatTimeParts(Math.floor(sec / 3600), Math.floor((sec % 3600) / 60), sec % 60, style.hasSeconds);
    }
    return out;
  }

  var DEFAULT_STYLE = {
    b: false, i: false, align: '', fmt: null,
    kind: 'plain', hasDate: false, hasTime: false, hasSeconds: false
  };

  function styleFor(styles, sAttr) {
    if (!styles) return DEFAULT_STYLE;
    var idx = (sAttr == null || sAttr === '') ? 0 : parseInt(sAttr, 10);
    if (!isFinite(idx) || idx < 0 || idx >= styles.cellXfs.length) idx = 0;
    if (!styles._cache) styles._cache = {};
    if (styles._cache[idx]) return styles._cache[idx];
    var xf = styles.cellXfs[idx] || { numFmtId: 0, fontId: 0, align: '' };
    var font = styles.fonts[xf.fontId] || {};
    var nfId = xf.numFmtId || 0;
    var info = classifyNumFmt(nfId, styles.numFmts[String(nfId)]);
    var out = {
      b: !!font.b,
      i: !!font.i,
      align: xf.align || '',
      fmt: info.fmt,
      kind: info.kind,
      hasDate: !!info.hasDate,
      hasTime: !!info.hasTime,
      hasSeconds: !!info.hasSeconds
    };
    styles._cache[idx] = out;
    return out;
  }

  function cachedCellValue(cell, style, sharedStrings, date1904) {
    var t = String(cell.t == null ? 'n' : cell.t);
    var raw = cell.vText == null ? '' : String(cell.vText);
    if (t === 's') {
      var idx = parseInt(raw.trim(), 10);
      var s = (isFinite(idx) && idx >= 0 && idx < sharedStrings.length) ? sharedStrings[idx] : '';
      return { v: stringCellValue(s), numeric: false };
    }
    if (t === 'inlineStr') {
      var inline = cell.hasIs ? cell.isText : raw;
      return { v: stringCellValue(inline), numeric: false };
    }
    if (t === 'str') return { v: stringCellValue(raw), numeric: false };
    if (t === 'b') {
      var bv = raw.trim().toLowerCase();
      if (bv === '1' || bv === 'true') return { v: 'TRUE', numeric: false };
      if (bv === '0' || bv === 'false') return { v: 'FALSE', numeric: false };
      return { v: raw, numeric: false };
    }
    if (t === 'e' || t === 'd') return { v: raw, numeric: false };
    if (raw === '') return { v: '', numeric: false };
    var num = Number(raw);
    if (isFinite(num)) {
      if (style && style.hasDate) {
        return { v: excelSerialToDateText(num, style, date1904), numeric: false };
      }
      return { v: raw, numeric: true };
    }
    return { v: stringCellValue(raw), numeric: false };
  }

  function applyCell(cell, state, sharedStrings, styles, date1904, sharedFormulas, formulaCache) {
    var style = styleFor(styles, cell.s);
    var ref = colName(cell.c) + String(cell.r + 1);
    var value = '';
    var useFmt = null;
    var hasFormula = false;
    if (cell.hasF) {
      var formulaBody = resolveCellFormula(cell, sharedFormulas);
      if (formulaBody !== null && formulaBody !== '') {
        var supported;
        if (hasOwn(formulaCache, formulaBody)) supported = formulaCache[formulaBody];
        else {
          supported = canEvalFormula(formulaBody);
          formulaCache[formulaBody] = supported;
        }
        if (supported) {
          value = '=' + formulaBody;
          hasFormula = true;
          if (style && style.fmt && style.kind !== 'date' && style.kind !== 'datetime' && style.kind !== 'time') {
            useFmt = style.fmt;
          }
        }
      }
    }
    if (!hasFormula) {
      var cached = cachedCellValue(cell, style, sharedStrings, date1904);
      value = cached.v;
      if (cached.numeric && style && style.fmt) useFmt = style.fmt;
    }
    var out = { v: value };
    if (style) {
      if (style.b) out.b = true;
      if (style.i) out.i = true;
      if (style.align) out.align = style.align;
      if (useFmt) out.fmt = useFmt;
    }
    if (out.v === '' && !out.b && !out.i && !out.align && !out.fmt) return;
    state.cells[ref] = out;
    if (cell.c > state.maxC) state.maxC = cell.c;
    if (cell.r > state.maxR) state.maxR = cell.r;
  }

  function parseWorksheet(xml, opts) {
    var state = {
      cells: {},
      widths: {},
      maxC: -1,
      maxR: -1,
      rowsDropped: false,
      colsDropped: false,
      hasMerges: false,
      hasDrawing: false
    };
    var sharedStrings = opts.sharedStrings || [];
    var styles = opts.styles || null;
    var date1904 = !!opts.date1904;
    var formulaCache = opts.formulaCache || {};
    var sharedFormulas = {};
    var inSheetData = false;
    var rowIndex = -1;
    var nextCol = 0;
    var currentCell = null;
    var inV = false;
    var inF = false;
    var inIs = false;
    var inT = false;
    var inRPh = 0;
    var vBuf = '';
    var fBuf = '';
    var tBuf = '';
    parseXml(xml, {
      open: function (name, attrs) {
        if (name === 'sheetData') { inSheetData = true; return; }
        if (!inSheetData) {
          if (name === 'mergeCell') { state.hasMerges = true; return; }
          if (name === 'drawing') { state.hasDrawing = true; return; }
          if (name === 'col') {
            var min = parseInt(attrs.min, 10);
            var max = parseInt(attrs.max, 10);
            var w = parseFloat(attrs.width);
            if (isFinite(min) && min >= 1 && isFinite(w) && w > 0) {
              if (!isFinite(max) || max < min) max = min;
              var last = Math.min(max, MAX_COLS);
              for (var ci = min; ci <= last; ci++) {
                var px = Math.round(w * 7 + 5);
                if (px < 20) px = 20;
                if (px > 1000) px = 1000;
                state.widths[colName(ci - 1)] = px;
              }
            }
            return;
          }
          return;
        }
        if (name === 'row') {
          var r = parseInt(attrs.r, 10);
          rowIndex = (isFinite(r) && r >= 1) ? r - 1 : rowIndex + 1;
          nextCol = 0;
          if (rowIndex >= MAX_ROWS) state.rowsDropped = true;
          return;
        }
        if (name === 'c') {
          var parsed = parseCellRef(attrs.r);
          var c, row;
          if (parsed) { c = parsed.c; row = parsed.r - 1; rowIndex = row; }
          else { c = nextCol; row = rowIndex >= 0 ? rowIndex : 0; }
          nextCol = c + 1;
          if (row >= MAX_ROWS) state.rowsDropped = true;
          if (c >= MAX_COLS) state.colsDropped = true;
          currentCell = {
            c: c,
            r: row,
            keep: row >= 0 && row < MAX_ROWS && c >= 0 && c < MAX_COLS,
            t: attrs.t == null ? 'n' : String(attrs.t),
            s: attrs.s,
            fAttrs: null,
            fText: '',
            vText: '',
            isText: '',
            hasIs: false,
            hasF: false
          };
          return;
        }
        if (!currentCell) return;
        if (name === 'f') {
          currentCell.hasF = true;
          currentCell.fAttrs = {
            t: attrs.t == null ? '' : String(attrs.t),
            si: attrs.si == null ? '' : String(attrs.si),
            ref: attrs.ref == null ? '' : String(attrs.ref)
          };
          if (currentCell.keep) { inF = true; fBuf = ''; }
          return;
        }
        if (name === 'v') {
          if (currentCell.keep) { inV = true; vBuf = ''; }
          return;
        }
        if (name === 'is') {
          inIs = true;
          if (currentCell.keep) { currentCell.isText = ''; currentCell.hasIs = true; }
          return;
        }
        if (name === 'rPh') { inRPh++; return; }
        if (name === 't' && inIs && inRPh === 0) {
          if (currentCell.keep) { inT = true; tBuf = ''; }
        }
      },
      text: function (txt) {
        if (!currentCell || !currentCell.keep) return;
        if (inF) fBuf += txt;
        else if (inV) vBuf += txt;
        else if (inT) tBuf += txt;
      },
      close: function (name) {
        if (name === 'sheetData') { inSheetData = false; return; }
        if (!inSheetData) return;
        if (name === 'f') {
          if (inF && currentCell && currentCell.keep) currentCell.fText = fBuf;
          inF = false;
          return;
        }
        if (name === 'v') {
          if (inV && currentCell && currentCell.keep) currentCell.vText = vBuf;
          inV = false;
          return;
        }
        if (name === 't') {
          if (inT) {
            if (currentCell && currentCell.keep) currentCell.isText += tBuf;
            inT = false;
            tBuf = '';
          }
          return;
        }
        if (name === 'rPh') { if (inRPh > 0) inRPh--; return; }
        if (name === 'is') { inIs = false; return; }
        if (name === 'c' && currentCell) {
          var cell = currentCell;
          currentCell = null;
          inV = false;
          inF = false;
          inT = false;
          inIs = false;
          inRPh = 0;
          if (cell.keep) applyCell(cell, state, sharedStrings, styles, date1904, sharedFormulas, formulaCache);
        }
      }
    });
    return state;
  }

  function zipFeatures(zip) {
    var out = { charts: false, images: false, comments: false };
    var names = Object.keys(zip.entries);
    for (var i = 0; i < names.length; i++) {
      var n = names[i].toLowerCase();
      if (/^xl\/charts\//.test(n) || /^xl\/chartsheets\//.test(n)) out.charts = true;
      else if (/^xl\/media\//.test(n)) out.images = true;
      else if (/^xl\/comments/.test(n) || /^xl\/threadedcomments\//.test(n)) out.comments = true;
    }
    return out;
  }

  function read(input) {
    return Promise.resolve().then(function () {
      var bytes = toBytes(input);
      var zip = readZip(bytes);
      var state = { inflated: 0, cache: {} };
      return readAllText(zip, ['xl/workbook.xml', 'xl/_rels/workbook.xml.rels'], state).then(function (texts) {
        var workbookXml = texts['xl/workbook.xml'];
        if (!workbookXml) throw xlsxError('missing xl/workbook.xml (not a workbook)');
        var wb = parseWorkbook(workbookXml);
        if (!wb.sheets.length) throw xlsxError('workbook has no sheets');
        var rels = parseRels(texts['xl/_rels/workbook.xml.rels'] || null);

        var sharedPath = relTargetFor(rels, 'sharedStrings', 'xl');
        if (!sharedPath && lookupEntry(zip, 'xl/sharedStrings.xml')) sharedPath = 'xl/sharedStrings.xml';
        var stylesPath = relTargetFor(rels, 'styles', 'xl');
        if (!stylesPath && lookupEntry(zip, 'xl/styles.xml')) stylesPath = 'xl/styles.xml';

        var worksheetInfos = [];
        var chartSheetCount = 0;
        for (var i = 0; i < wb.sheets.length; i++) {
          var sh = wb.sheets[i];
          var rel = rels[sh.rId] || null;
          var type = rel ? String(rel.type || '') : '';
          var target = rel && rel.target ? resolveTarget('xl', rel.target) : '';
          var isChart = /chartsheet$/i.test(type) || /chartsheets\//i.test(target);
          if (!target && !isChart) {
            var guess = 'xl/worksheets/sheet' + (i + 1) + '.xml';
            if (lookupEntry(zip, guess)) target = guess;
          }
          if (isChart) { chartSheetCount++; continue; }
          if (target && lookupEntry(zip, target)) {
            worksheetInfos.push({ name: sh.name, target: target, state: sh.state });
          }
        }
        if (!worksheetInfos.length) throw xlsxError('workbook has no worksheets');
        var chosen = null;
        for (var wi = 0; wi < worksheetInfos.length; wi++) {
          if (worksheetInfos[wi].state === 'visible') { chosen = worksheetInfos[wi]; break; }
        }
        if (!chosen) throw xlsxError('workbook has no visible worksheet');

        var paths = [sharedPath || '', stylesPath || '', chosen.target];
        return readAllText(zip, paths, state).then(function (parts) {
          var shared = parseSharedStrings(sharedPath ? parts[sharedPath] : null);
          var styles = parseStyles(stylesPath ? parts[stylesPath] : null);
          var ws = parseWorksheet(parts[chosen.target], {
            sharedStrings: shared,
            styles: styles,
            date1904: wb.date1904,
            formulaCache: {}
          });
          var skipped = [];
          var others = worksheetInfos.length - 1;
          if (others > 0) skipped.push(others + ' other sheet' + (others === 1 ? '' : 's'));
          if (ws.rowsDropped) skipped.push('rows after 500');
          if (ws.colsDropped) skipped.push('columns after 52');
          var features = zipFeatures(zip);
          if (features.charts || chartSheetCount > 0) skipped.push('charts');
          if (features.images) skipped.push('images');
          if (features.comments) skipped.push('comments');
          if (ws.hasMerges) skipped.push('merged cells');

          var cols = ws.maxC >= 0 ? ws.maxC + 1 : 10;
          var rows = ws.maxR >= 0 ? ws.maxR + 1 : 30;
          cols = Math.max(10, Math.min(MAX_COLS, cols));
          rows = Math.max(30, Math.min(MAX_ROWS, rows));
          var doc = {
            v: 1,
            cols: cols,
            rows: rows,
            widths: ws.widths,
            cells: ws.cells
          };
          return {
            content: JSON.stringify(doc),
            sheets: worksheetInfos.map(function (info) { return info.name; }),
            sheet: chosen.name,
            skipped: skipped
          };
        });
      });
    }).catch(function (err) {
      if (err && /^xlsx:/.test(String(err.message))) throw err;
      throw xlsxError(err && err.message ? err.message : String(err));
    });
  }

  var XlsxRead = { read: read };
  root.XlsxRead = XlsxRead;
})(typeof globalThis !== 'undefined' ? globalThis : this);
