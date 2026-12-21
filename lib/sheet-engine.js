(function (root) {
  'use strict';

  var MAX_COLS = 702;   // A..ZZ
  var MAX_ROWS = 9999;  // 1..9999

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
      if (n > 1000000) return -1;
    }
    return n - 1;
  }

  function parseRef(s) {
    if (typeof s !== 'string') return null;
    var m = /^(\$?)([A-Za-z]+)(\$?)(\d+)$/.exec(s);
    if (!m) return null;
    if (m[4].length > 1 && m[4].charAt(0) === '0') return null;
    var c = colIndex(m[2]);
    var row = parseInt(m[4], 10);
    if (c < 0 || c >= MAX_COLS) return null;
    if (!(row >= 1 && row <= MAX_ROWS)) return null;
    return { c: c, r: row - 1, absC: m[1] === '$', absR: m[3] === '$' };
  }

  function refName(c, r) {
    if (typeof c !== 'number' || typeof r !== 'number') return '';
    if (!isFinite(c) || !isFinite(r) || Math.floor(c) !== c || Math.floor(r) !== r) return '';
    if (c < 0 || r < 0) return '';
    return colName(c) + (r + 1);
  }

  /* ── values ─────────────────────────────────────────────────────────── */

  function num(v) {
    if (typeof v === 'number' && v === 0) v = 0;
    return { k: 'number', v: v };
  }
  function str(v) { return { k: 'string', v: v }; }
  function bool(v) { return { k: 'boolean', v: !!v }; }
  function err(code) { return { k: 'error', v: code }; }
  var EMPTY = { k: 'empty' };
  function rangeValue(start, end) {
    return { k: 'range', start: start, end: end };
  }

  var ERR_DIV0 = '#DIV/0!';
  var ERR_REF = '#REF!';
  var ERR_NAME = '#NAME?';
  var ERR_VALUE = '#VALUE!';
  var ERR_CIRC = '#CIRC!';
  var ERR_SYNTAX = '#ERROR!';

  var NUM_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
  var PCT_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?%$/;

  function toNumber(val) {
    if (val.k === 'error') return val;
    if (val.k === 'number') return val;
    if (val.k === 'empty') return num(0);
    if (val.k === 'boolean') return num(val.v ? 1 : 0);
    if (val.k === 'string') {
      var t = val.v.trim();
      if (t !== '' && NUM_RE.test(t)) {
        var n = Number(t);
        if (isFinite(n)) return num(n);
      }
      return err(ERR_VALUE);
    }
    return err(ERR_VALUE);
  }

  function numberToText(n) {
    if (n === 0) return '0';
    if (!isFinite(n)) return String(n);
    var p = Number(n.toPrecision(15));
    return String(p === 0 ? 0 : p);
  }

  function toText(val) {
    if (val.k === 'error') return val;
    if (val.k === 'string') return val;
    if (val.k === 'empty') return str('');
    if (val.k === 'number') return str(numberToText(val.v));
    if (val.k === 'boolean') return str(val.v ? 'TRUE' : 'FALSE');
    return err(ERR_VALUE);
  }

  function toBool(val) {
    if (val.k === 'error') return val;
    if (val.k === 'boolean') return val;
    if (val.k === 'number') return bool(val.v !== 0);
    if (val.k === 'empty') return bool(false);
    if (val.k === 'string') {
      var t = val.v.trim().toUpperCase();
      if (t === 'TRUE') return bool(true);
      if (t === 'FALSE') return bool(false);
    }
    return err(ERR_VALUE);
  }

  function cleanNumber(v) {
    if (typeof v !== 'number' || !isFinite(v)) return err(ERR_VALUE);
    if (v === 0) v = 0;
    return num(v);
  }

  /* ── formula parser ─────────────────────────────────────────────────── */

  function syntaxError() {
    return new Error('formula syntax');
  }

  function tokenize(src) {
    var tokens = [];
    var i = 0;
    var n = src.length;
    function isDigit(ch) { return ch >= '0' && ch <= '9'; }
    function isLetter(ch) { return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z'); }
    function isWordChar(ch) { return isLetter(ch) || isDigit(ch) || ch === '_' || ch === '$'; }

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
        if (!closed) throw syntaxError();
        tokens.push({ t: 'str', v: s });
        continue;
      }
      if (isDigit(ch) || (ch === '.' && isDigit(src.charAt(i + 1)))) {
        var m = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
        if (!m) throw syntaxError();
        tokens.push({ t: 'num', v: Number(m[0]) });
        i += m[0].length;
        continue;
      }
      if (isLetter(ch) || ch === '$' || ch === '_') {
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
      if ('+-*/^&%=<>:(),'.indexOf(ch) >= 0) {
        if (ch === '(') tokens.push({ t: 'lparen' });
        else if (ch === ')') tokens.push({ t: 'rparen' });
        else if (ch === ',') tokens.push({ t: 'comma' });
        else tokens.push({ t: 'op', v: ch });
        i++;
        continue;
      }
      throw syntaxError();
    }
    tokens.push({ t: 'eof' });
    return tokens;
  }

  function Parser(tokens) {
    this.tokens = tokens;
    this.i = 0;
  }
  Parser.prototype.peek = function () { return this.tokens[this.i]; };
  Parser.prototype.next = function () { return this.tokens[this.i++]; };
  Parser.prototype.isOp = function (v) {
    var t = this.peek();
    return t.t === 'op' && t.v === v;
  };
  Parser.prototype.parse = function () {
    if (this.peek().t === 'eof') throw syntaxError();
    var node = this.parseComparison();
    if (this.peek().t !== 'eof') throw syntaxError();
    return node;
  };
  Parser.prototype.parseComparison = function () {
    var node = this.parseConcat();
    for (;;) {
      var t = this.peek();
      if (t.t === 'op' && (t.v === '=' || t.v === '<>' || t.v === '<' || t.v === '>' || t.v === '<=' || t.v === '>=')) {
        this.next();
        node = { type: 'binary', op: t.v, left: node, right: this.parseConcat() };
      } else break;
    }
    return node;
  };
  Parser.prototype.parseConcat = function () {
    var node = this.parseAdd();
    while (this.isOp('&')) {
      this.next();
      node = { type: 'binary', op: '&', left: node, right: this.parseAdd() };
    }
    return node;
  };
  Parser.prototype.parseAdd = function () {
    var node = this.parseMul();
    while (this.isOp('+') || this.isOp('-')) {
      var op = this.next().v;
      node = { type: 'binary', op: op, left: node, right: this.parseMul() };
    }
    return node;
  };
  Parser.prototype.parseMul = function () {
    var node = this.parsePow();
    while (this.isOp('*') || this.isOp('/')) {
      var op = this.next().v;
      node = { type: 'binary', op: op, left: node, right: this.parsePow() };
    }
    return node;
  };
  Parser.prototype.parsePow = function () {
    var node = this.parsePercent();
    while (this.isOp('^')) {
      this.next();
      node = { type: 'binary', op: '^', left: node, right: this.parsePercent() };
    }
    return node;
  };
  Parser.prototype.parsePercent = function () {
    var node = this.parseUnary();
    while (this.isOp('%')) {
      this.next();
      node = { type: 'postfix', op: '%', arg: node };
    }
    return node;
  };
  Parser.prototype.parseUnary = function () {
    if (this.isOp('+') || this.isOp('-')) {
      var op = this.next().v;
      return { type: 'unary', op: op, arg: this.parseUnary() };
    }
    return this.parsePrimary();
  };
  Parser.prototype.parsePrimary = function () {
    var tok = this.peek();
    if (tok.t === 'lparen') {
      this.next();
      var e = this.parseComparison();
      if (this.peek().t !== 'rparen') throw syntaxError();
      this.next();
      return e;
    }
    if (tok.t === 'num') { this.next(); return { type: 'num', value: tok.v }; }
    if (tok.t === 'str') { this.next(); return { type: 'str', value: tok.v }; }
    if (tok.t === 'word') {
      this.next();
      if (this.peek().t === 'lparen') {
        this.next();
        var args = [];
        if (this.peek().t === 'rparen') {
          this.next();
          return { type: 'call', name: tok.v.toUpperCase(), args: args };
        }
        for (;;) {
          args.push(this.parseComparison());
          if (this.peek().t === 'comma') { this.next(); continue; }
          if (this.peek().t === 'rparen') { this.next(); break; }
          throw syntaxError();
        }
        return { type: 'call', name: tok.v.toUpperCase(), args: args };
      }
      var raw = tok.v;
      if (/^\$?[A-Za-z]+\$?\d+$/.test(raw)) {
        var ref = parseRef(raw);
        if (this.isOp(':')) {
          this.next();
          var rt = this.peek();
          if (rt.t !== 'word' || !/^\$?[A-Za-z]+\$?\d+$/.test(rt.v)) throw syntaxError();
          this.next();
          var ref2 = parseRef(rt.v);
          if (!ref || !ref2) return { type: 'range', invalid: true };
          return {
            type: 'range',
            start: { c: ref.c, r: ref.r },
            end: { c: ref2.c, r: ref2.r },
            invalid: false
          };
        }
        if (!ref) return { type: 'ref', invalid: true };
        return { type: 'ref', c: ref.c, r: ref.r, absC: ref.absC, absR: ref.absR, invalid: false };
      }
      if (raw.indexOf('$') >= 0) return { type: 'ref', invalid: true };
      if (/^(?:TRUE|FALSE)$/i.test(raw)) {
        return { type: 'bool', value: /^TRUE$/i.test(raw) };
      }
      return { type: 'name', name: raw };
    }
    throw syntaxError();
  };

  function parseFormula(body) {
    var parser = new Parser(tokenize(body));
    return parser.parse();
  }

  /* ── literal cell values ────────────────────────────────────────────── */

  function evalLiteral(raw) {
    if (raw.charAt(0) === "'") return str(raw.slice(1));
    var t = raw.trim();
    if (t === '') return str(raw);
    if (PCT_RE.test(t)) {
      var pn = Number(t.slice(0, -1));
      if (isFinite(pn)) return num(pn / 100);
    }
    if (NUM_RE.test(t)) {
      var n = Number(t);
      if (isFinite(n)) return num(n);
    }
    if (/^(?:true|false)$/i.test(t)) return bool(t.toLowerCase() === 'true');
    return str(raw);
  }

  /* ── evaluation ─────────────────────────────────────────────────────── */

  function compareValues(a, b) {
    if (a.k === 'empty' && b.k === 'empty') return 0;
    if (a.k === 'empty') {
      if (b.k === 'number') a = num(0);
      else if (b.k === 'string') a = str('');
      else if (b.k === 'boolean') a = bool(false);
      else return null;
    } else if (b.k === 'empty') {
      if (a.k === 'number') b = num(0);
      else if (a.k === 'string') b = str('');
      else if (a.k === 'boolean') b = bool(false);
      else return null;
    }
    if (a.k === 'number' && b.k === 'number') {
      return a.v < b.v ? -1 : a.v > b.v ? 1 : 0;
    }
    if (a.k === 'string' && b.k === 'string') {
      var al = a.v.toLowerCase();
      var bl = b.v.toLowerCase();
      return al < bl ? -1 : al > bl ? 1 : 0;
    }
    if (a.k === 'boolean' && b.k === 'boolean') {
      return a.v === b.v ? 0 : a.v ? 1 : -1;
    }
    var rank = function (v) { return v.k === 'number' ? 0 : v.k === 'string' ? 1 : v.k === 'boolean' ? 2 : 3; };
    var ra = rank(a);
    var rb = rank(b);
    return ra < rb ? -1 : ra > rb ? 1 : 0;
  }

  function roundTo(n, digits) {
    if (!isFinite(n)) return n;
    digits = Math.trunc(digits);
    if (!isFinite(digits)) return n;
    if (digits > 15) digits = 15;
    if (digits < -15) digits = -15;
    var sign = n < 0 ? -1 : 1;
    var ax = Math.abs(n);
    var factor = Math.pow(10, digits);
    var scaled = ax * factor;
    if (!isFinite(scaled)) return n;
    if (scaled === 0) return 0;
    scaled = Number(scaled.toPrecision(15));
    var rounded = Math.floor(scaled + 0.5);
    var out = rounded / factor;
    out = Number(out.toPrecision(15));
    return sign * out;
  }

  function evaluate(cells) {
    cells = cells || {};
    var inputs = {};
    var inputMeta = {};
    var keys = Object.keys(cells);
    for (var ki = 0; ki < keys.length; ki++) {
      var key = keys[ki];
      var raw = cells[key];
      if (raw == null) continue;
      if (typeof raw !== 'string') raw = String(raw);
      if (raw === '') continue;
      var p = parseRef(key);
      if (!p) continue;
      var norm = refName(p.c, p.r);
      inputs[norm] = raw;
      inputMeta[norm] = { c: p.c, r: p.r };
    }

    var cache = {};
    var visiting = {};
    var astCache = {};

    function getCell(refKey) {
      if (!Object.prototype.hasOwnProperty.call(inputs, refKey)) return EMPTY;
      if (Object.prototype.hasOwnProperty.call(cache, refKey)) return cache[refKey];
      if (visiting[refKey]) return err(ERR_CIRC);
      visiting[refKey] = true;
      var raw = inputs[refKey];
      var val;
      try {
        if (raw.charAt(0) === '=') {
          var body = raw.slice(1);
          var node;
          if (Object.prototype.hasOwnProperty.call(astCache, body)) {
            node = astCache[body];
          } else {
            try {
              node = parseFormula(body);
            } catch (parseErr) {
              node = { type: 'error', code: ERR_SYNTAX };
            }
            astCache[body] = node;
          }
          if (node.type === 'error') val = err(node.code);
          else val = evalNode(node);
        } else {
          val = evalLiteral(raw);
        }
        val = finalize(val);
      } catch (e) {
        val = err(ERR_SYNTAX);
      }
      cache[refKey] = val;
      delete visiting[refKey];
      return val;
    }

    function rangeValues(rv) {
      var minC = Math.min(rv.start.c, rv.end.c);
      var maxC = Math.max(rv.start.c, rv.end.c);
      var minR = Math.min(rv.start.r, rv.end.r);
      var maxR = Math.max(rv.start.r, rv.end.r);
      var list = [];
      var names = Object.keys(inputMeta);
      for (var i = 0; i < names.length; i++) {
        var nmKey = names[i];
        var meta = inputMeta[nmKey];
        if (meta.c >= minC && meta.c <= maxC && meta.r >= minR && meta.r <= maxR) {
          list.push({ key: nmKey, c: meta.c, r: meta.r });
        }
      }
      list.sort(function (a, b) { return a.r - b.r || a.c - b.c; });
      var out = [];
      for (var j = 0; j < list.length; j++) {
        var v = getCell(list[j].key);
        if (v.k === 'error') return { error: v };
        out.push(v);
      }
      return { values: out };
    }

    function evalArgsScalar(args) {
      var vals = [];
      for (var i = 0; i < args.length; i++) {
        var v = evalNode(args[i]);
        if (v.k === 'error') return { error: v };
        if (v.k === 'range') return { error: err(ERR_VALUE) };
        vals.push(v);
      }
      return { values: vals };
    }

    function collectNumbers(args) {
      var nums = [];
      for (var i = 0; i < args.length; i++) {
        var node = args[i];
        var v = evalNode(node);
        if (v.k === 'error') return { error: v };
        if (v.k === 'range') {
          var rv = rangeValues(v);
          if (rv.error) return rv;
          for (var j = 0; j < rv.values.length; j++) {
            var cell = rv.values[j];
            if (cell.k === 'number') nums.push(cell.v);
          }
        } else if (node.type === 'ref') {
          if (v.k === 'number') nums.push(v.v);
          // References to text, booleans and empty cells are skipped, like Excel.
        } else if (v.k === 'empty') {
          continue;
        } else if (v.k === 'number') {
          nums.push(v.v);
        } else if (v.k === 'boolean') {
          nums.push(v.v ? 1 : 0);
        } else if (v.k === 'string') {
          var nv = toNumber(v);
          if (nv.k === 'error') return { error: nv };
          nums.push(nv.v);
        } else {
          return { error: err(ERR_VALUE) };
        }
      }
      return { nums: nums };
    }

    function collectAllValues(args) {
      var vals = [];
      for (var i = 0; i < args.length; i++) {
        var v = evalNode(args[i]);
        if (v.k === 'error') return { error: v };
        if (v.k === 'range') {
          var rv = rangeValues(v);
          if (rv.error) return rv;
          for (var j = 0; j < rv.values.length; j++) vals.push(rv.values[j]);
        } else {
          vals.push(v);
        }
      }
      return { values: vals };
    }

    function evalCall(name, args) {
      switch (name) {
        case 'SUM': {
          if (args.length < 1) return err(ERR_VALUE);
          var sr = collectNumbers(args);
          if (sr.error) return sr.error;
          var sum = 0;
          for (var i = 0; i < sr.nums.length; i++) sum += sr.nums[i];
          return cleanNumber(sum);
        }
        case 'AVERAGE': {
          if (args.length < 1) return err(ERR_VALUE);
          var ar = collectNumbers(args);
          if (ar.error) return ar.error;
          if (ar.nums.length === 0) return err(ERR_DIV0);
          var total = 0;
          for (var j = 0; j < ar.nums.length; j++) total += ar.nums[j];
          return cleanNumber(total / ar.nums.length);
        }
        case 'MIN': {
          if (args.length < 1) return err(ERR_VALUE);
          var mr = collectNumbers(args);
          if (mr.error) return mr.error;
          if (mr.nums.length === 0) return num(0);
          var min = mr.nums[0];
          for (var k = 1; k < mr.nums.length; k++) if (mr.nums[k] < min) min = mr.nums[k];
          return num(min);
        }
        case 'MAX': {
          if (args.length < 1) return err(ERR_VALUE);
          var xr = collectNumbers(args);
          if (xr.error) return xr.error;
          if (xr.nums.length === 0) return num(0);
          var max = xr.nums[0];
          for (var l = 1; l < xr.nums.length; l++) if (xr.nums[l] > max) max = xr.nums[l];
          return num(max);
        }
        case 'COUNT': {
          if (args.length < 1) return err(ERR_VALUE);
          var cr = collectAllValues(args);
          if (cr.error) return cr.error;
          var count = 0;
          for (var ci = 0; ci < cr.values.length; ci++) {
            if (cr.values[ci].k === 'number') count++;
          }
          return num(count);
        }
        case 'COUNTA': {
          if (args.length < 1) return err(ERR_VALUE);
          var car = collectAllValues(args);
          if (car.error) return car.error;
          var caCount = 0;
          for (var cai = 0; cai < car.values.length; cai++) {
            if (car.values[cai].k !== 'empty') caCount++;
          }
          return num(caCount);
        }
        case 'IF': {
          if (args.length < 2 || args.length > 3) return err(ERR_VALUE);
          var cond = evalNode(args[0]);
          if (cond.k === 'error') return cond;
          var cb = toBool(cond);
          if (cb.k === 'error') return cb;
          if (cb.v) return evalNode(args[1]);
          if (args.length === 3) return evalNode(args[2]);
          return bool(false);
        }
        case 'ROUND': {
          if (args.length !== 2) return err(ERR_VALUE);
          var rx = evalNode(args[0]);
          if (rx.k === 'error') return rx;
          var rn = evalNode(args[1]);
          if (rn.k === 'error') return rn;
          if (rx.k === 'range' || rn.k === 'range') return err(ERR_VALUE);
          var rxn = toNumber(rx);
          if (rxn.k === 'error') return rxn;
          var rnn = toNumber(rn);
          if (rnn.k === 'error') return rnn;
          if (!isFinite(rnn.v)) return err(ERR_VALUE);
          return cleanNumber(roundTo(rxn.v, rnn.v));
        }
        case 'ABS': {
          if (args.length !== 1) return err(ERR_VALUE);
          var av = evalNode(args[0]);
          if (av.k === 'error') return av;
          if (av.k === 'range') return err(ERR_VALUE);
          var an = toNumber(av);
          if (an.k === 'error') return an;
          return cleanNumber(Math.abs(an.v));
        }
        case 'CONCAT':
        case 'CONCATENATE': {
          if (args.length < 1) return err(ERR_VALUE);
          var text = '';
          for (var ti = 0; ti < args.length; ti++) {
            var tv = evalNode(args[ti]);
            if (tv.k === 'error') return tv;
            if (tv.k === 'range') {
              var trv = rangeValues(tv);
              if (trv.error) return trv.error;
              for (var tj = 0; tj < trv.values.length; tj++) {
                var tt = toText(trv.values[tj]);
                if (tt.k === 'error') return tt;
                text += tt.v;
              }
            } else {
              var st = toText(tv);
              if (st.k === 'error') return st;
              text += st.v;
            }
          }
          return str(text);
        }
        case 'LEN': {
          if (args.length !== 1) return err(ERR_VALUE);
          var lv = evalNode(args[0]);
          if (lv.k === 'error') return lv;
          if (lv.k === 'range') return err(ERR_VALUE);
          var lt = toText(lv);
          if (lt.k === 'error') return lt;
          return num(lt.v.length);
        }
        case 'AND':
        case 'OR': {
          if (args.length < 1) return err(ERR_VALUE);
          var wantAll = name === 'AND';
          var seen = 0;
          var result = wantAll;
          for (var ai = 0; ai < args.length; ai++) {
            var argVal = evalNode(args[ai]);
            if (argVal.k === 'error') return argVal;
            if (argVal.k === 'range') {
              var arv = rangeValues(argVal);
              if (arv.error) return arv.error;
              for (var aj = 0; aj < arv.values.length; aj++) {
                var cv = arv.values[aj];
                if (cv.k === 'error') return cv;
                if (cv.k === 'boolean' || cv.k === 'number') {
                  var bv = cv.k === 'boolean' ? cv.v : cv.v !== 0;
                  seen++;
                  result = wantAll ? (result && bv) : (result || bv);
                }
                // text/empty in a range are skipped
              }
            } else {
              if (argVal.k === 'empty') continue;
              var ab = toBool(argVal);
              if (ab.k === 'error') return ab;
              seen++;
              result = wantAll ? (result && ab.v) : (result || ab.v);
            }
          }
          if (seen === 0) return err(ERR_VALUE);
          return bool(result);
        }
        case 'NOT': {
          if (args.length !== 1) return err(ERR_VALUE);
          var nv = evalNode(args[0]);
          if (nv.k === 'error') return nv;
          if (nv.k === 'range') return err(ERR_VALUE);
          var nb = toBool(nv);
          if (nb.k === 'error') return nb;
          return bool(!nb.v);
        }
        case 'UPPER':
        case 'LOWER': {
          if (args.length !== 1) return err(ERR_VALUE);
          var uv = evalNode(args[0]);
          if (uv.k === 'error') return uv;
          if (uv.k === 'range') return err(ERR_VALUE);
          var ut = toText(uv);
          if (ut.k === 'error') return ut;
          return str(name === 'UPPER' ? ut.v.toUpperCase() : ut.v.toLowerCase());
        }
        default:
          return err(ERR_NAME);
      }
    }

    function evalNode(node) {
      switch (node.type) {
        case 'num': return num(node.value);
        case 'str': return str(node.value);
        case 'bool': return bool(node.value);
        case 'error': return err(node.code);
        case 'ref':
          if (node.invalid) return err(ERR_REF);
          return getCell(refName(node.c, node.r));
        case 'range':
          if (node.invalid) return err(ERR_REF);
          return rangeValue(node.start, node.end);
        case 'name':
          return err(ERR_NAME);
        case 'call':
          return evalCall(node.name, node.args);
        case 'unary': {
          var uv = evalNode(node.arg);
          if (uv.k === 'error') return uv;
          var un = toNumber(uv);
          if (un.k === 'error') return un;
          return cleanNumber(node.op === '-' ? -un.v : un.v);
        }
        case 'postfix': {
          var pv = evalNode(node.arg);
          if (pv.k === 'error') return pv;
          var pn = toNumber(pv);
          if (pn.k === 'error') return pn;
          return cleanNumber(pn.v / 100);
        }
        case 'binary': {
          var lv = evalNode(node.left);
          if (lv.k === 'error') return lv;
          var rv = evalNode(node.right);
          if (rv.k === 'error') return rv;
          if (lv.k === 'range' || rv.k === 'range') return err(ERR_VALUE);
          var op = node.op;
          if (op === '&') {
            var tl = toText(lv);
            if (tl.k === 'error') return tl;
            var tr = toText(rv);
            if (tr.k === 'error') return tr;
            return str(tl.v + tr.v);
          }
          if (op === '=' || op === '<>' || op === '<' || op === '>' || op === '<=' || op === '>=') {
            var cmp = compareValues(lv, rv);
            if (cmp === null) return err(ERR_VALUE);
            if (op === '=') return bool(cmp === 0);
            if (op === '<>') return bool(cmp !== 0);
            if (op === '<') return bool(cmp < 0);
            if (op === '>') return bool(cmp > 0);
            if (op === '<=') return bool(cmp <= 0);
            return bool(cmp >= 0);
          }
          var ln = toNumber(lv);
          if (ln.k === 'error') return ln;
          var rn = toNumber(rv);
          if (rn.k === 'error') return rn;
          var a = ln.v;
          var b = rn.v;
          if (op === '+') return cleanNumber(a + b);
          if (op === '-') return cleanNumber(a - b);
          if (op === '*') return cleanNumber(a * b);
          if (op === '/') {
            if (b === 0) return err(ERR_DIV0);
            return cleanNumber(a / b);
          }
          if (op === '^') {
            if (a === 0 && b < 0) return err(ERR_DIV0);
            var pw = Math.pow(a, b);
            if (!isFinite(pw)) return err(ERR_VALUE);
            return cleanNumber(pw);
          }
          return err(ERR_SYNTAX);
        }
        default:
          return err(ERR_SYNTAX);
      }
    }

    function finalize(v) {
      if (v.k === 'error') return v;
      if (v.k === 'empty') return num(0);
      if (v.k === 'range') return err(ERR_VALUE);
      return v;
    }

    function toEntry(v) {
      var type = v.k;
      if (type === 'error') type = 'error';
      return { value: v.v, type: type };
    }

    var result = {};
    var outKeys = Object.keys(inputs).sort();
    for (var oi = 0; oi < outKeys.length; oi++) {
      result[outKeys[oi]] = toEntry(getCell(outKeys[oi]));
    }
    return result;
  }

  /* ── formatting ─────────────────────────────────────────────────────── */

  function groupThousands(digits) {
    return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  function fixedParts(absNumber, dp) {
    var rounded = roundTo(absNumber, dp);
    if (rounded === 0) rounded = 0;
    var fixed = rounded.toFixed(dp);
    var parts = fixed.split('.');
    return { int: groupThousands(parts[0]), frac: parts.length > 1 ? parts[1] : '' };
  }

  function format(result, fmt) {
    if (result == null) return '';
    if (result.type === 'error') return String(result.value);
    if (result.type === 'boolean') return result.value ? 'TRUE' : 'FALSE';
    if (result.type === 'string') return String(result.value);
    if (result.type !== 'number') return result.value == null ? '' : String(result.value);
    var n = result.value;
    if (typeof n !== 'number' || !isFinite(n)) return String(n);
    var f = fmt && typeof fmt === 'object' ? fmt : null;
    var type = f && f.type ? f.type : 'plain';
    if (type === 'plain') {
      if (n === 0) return '0';
      var p = Number(n.toPrecision(10));
      return String(p === 0 ? 0 : p);
    }
    var dp = f && typeof f.dp === 'number' && isFinite(f.dp) ? Math.max(0, Math.min(6, Math.trunc(f.dp))) : 2;
    if (type === 'percent') {
      var pv = n * 100;
      var negP = pv < 0;
      var pp = fixedParts(Math.abs(pv), dp);
      var ps = pp.int + (dp > 0 ? '.' + pp.frac : '');
      var pRoundedZero = roundTo(Math.abs(pv), dp) === 0;
      return (negP && !pRoundedZero ? '-' : '') + ps + '%';
    }
    var neg = n < 0;
    var fp = fixedParts(Math.abs(n), dp);
    var body = fp.int + (dp > 0 ? '.' + fp.frac : '');
    var roundedZero = roundTo(Math.abs(n), dp) === 0;
    var prefix = neg && !roundedZero ? '-' : '';
    if (type === 'currency') return prefix + '\u00a3' + body;
    return prefix + body;
  }

  /* ── ranges and documents ───────────────────────────────────────────── */

  function usedRange(cells) {
    if (!cells || typeof cells !== 'object') return null;
    var keys = Object.keys(cells);
    var minC = Infinity, minR = Infinity, maxC = -1, maxR = -1;
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var val = cells[key];
      var nonEmpty;
      if (val && typeof val === 'object') {
        nonEmpty = val.v != null && String(val.v) !== '';
      } else {
        nonEmpty = val != null && String(val) !== '';
      }
      if (!nonEmpty) continue;
      var p = parseRef(key);
      if (!p) continue;
      if (p.c < minC) minC = p.c;
      if (p.c > maxC) maxC = p.c;
      if (p.r < minR) minR = p.r;
      if (p.r > maxR) maxR = p.r;
    }
    if (maxC < 0) return null;
    return refName(minC, minR) + ':' + refName(maxC, maxR);
  }

  function emptyDoc() {
    return { v: 1, cols: 10, rows: 30, widths: {}, cells: {} };
  }

  function clampInt(value, min, max, fallback) {
    if (typeof value !== 'number' || !isFinite(value)) return fallback;
    var n = Math.round(value);
    if (n < min) return min;
    if (n > max) return max;
    return n;
  }

  function parseDoc(json) {
    var parsed;
    if (typeof json === 'string') {
      try {
        parsed = JSON.parse(json);
      } catch (e) {
        return emptyDoc();
      }
    } else if (json && typeof json === 'object' && !Array.isArray(json)) {
      parsed = json;
    } else {
      return emptyDoc();
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyDoc();
    var doc = emptyDoc();
    doc.v = 1;
    doc.cols = clampInt(parsed.cols, 1, 52, 10);
    doc.rows = clampInt(parsed.rows, 1, 500, 30);
    if (parsed.widths && typeof parsed.widths === 'object' && !Array.isArray(parsed.widths)) {
      var wkeys = Object.keys(parsed.widths);
      for (var wi = 0; wi < wkeys.length; wi++) {
        var wk = wkeys[wi];
        var wv = parsed.widths[wk];
        if (/^[A-Za-z]+$/.test(wk) && typeof wv === 'number' && isFinite(wv) && wv > 0) {
          doc.widths[wk.toUpperCase()] = wv;
        }
      }
    }
    if (parsed.cells && typeof parsed.cells === 'object' && !Array.isArray(parsed.cells)) {
      var ckeys = Object.keys(parsed.cells);
      for (var ci = 0; ci < ckeys.length; ci++) {
        var ck = ckeys[ci];
        var p = parseRef(ck);
        if (!p) continue;
        var rawCell = parsed.cells[ck];
        if (!rawCell || typeof rawCell !== 'object' || Array.isArray(rawCell)) continue;
        var cell = {};
        var props = Object.keys(rawCell);
        for (var pi = 0; pi < props.length; pi++) {
          var prop = props[pi];
          var pv = rawCell[prop];
          if (prop === 'v') {
            cell.v = pv == null ? '' : String(pv);
          } else if (prop === 'fmt' && pv && typeof pv === 'object' && !Array.isArray(pv)) {
            cell.fmt = {};
            var fkeys = Object.keys(pv);
            for (var fi = 0; fi < fkeys.length; fi++) cell.fmt[fkeys[fi]] = pv[fkeys[fi]];
          } else {
            cell[prop] = pv;
          }
        }
        if (!Object.prototype.hasOwnProperty.call(cell, 'v')) cell.v = '';
        doc.cells[refName(p.c, p.r)] = cell;
      }
    }
    return doc;
  }

  function rawCells(doc) {
    var out = {};
    if (!doc || typeof doc !== 'object' || !doc.cells || typeof doc.cells !== 'object') return out;
    var keys = Object.keys(doc.cells);
    for (var i = 0; i < keys.length; i++) {
      var key = keys[i];
      var cell = doc.cells[key];
      if (!cell || typeof cell !== 'object') continue;
      var p = parseRef(key);
      if (!p) continue;
      if (cell.v == null) continue;
      var v = typeof cell.v === 'string' ? cell.v : String(cell.v);
      if (v === '') continue;
      out[refName(p.c, p.r)] = v;
    }
    return out;
  }

  var SheetEngine = {
    colName: colName,
    colIndex: colIndex,
    parseRef: parseRef,
    refName: refName,
    evaluate: evaluate,
    format: format,
    usedRange: usedRange,
    parseDoc: parseDoc,
    emptyDoc: emptyDoc,
    rawCells: rawCells
  };
  root.SheetEngine = SheetEngine;
})(typeof globalThis !== 'undefined' ? globalThis : this);
