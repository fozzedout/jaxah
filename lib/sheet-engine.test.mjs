import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ctx = {};
vm.runInNewContext(
  readFileSync(new URL('./sheet-engine.js', import.meta.url), 'utf8'),
  ctx
);
const E = ctx.SheetEngine;

const plain = (v) => JSON.parse(JSON.stringify(v));
const ev = (cells) => plain(E.evaluate(cells));
const one = (formula, extra = {}) => ev({ ...extra, Z1: formula }).Z1;
const val = (formula, extra = {}) => one(formula, extra).value;

test('exposes the SheetEngine API on the global object', () => {
  for (const name of [
    'colName', 'colIndex', 'parseRef', 'refName', 'evaluate', 'format',
    'usedRange', 'parseDoc', 'emptyDoc', 'rawCells',
  ]) {
    assert.equal(typeof E[name], 'function', name);
  }
});

test('column names and indexes', () => {
  assert.equal(E.colName(0), 'A');
  assert.equal(E.colName(25), 'Z');
  assert.equal(E.colName(26), 'AA');
  assert.equal(E.colName(701), 'ZZ');
  assert.equal(E.colIndex('A'), 0);
  assert.equal(E.colIndex('Z'), 25);
  assert.equal(E.colIndex('AA'), 26);
  assert.equal(E.colIndex('ZZ'), 701);
  assert.equal(E.colIndex('not a column'), -1);
});

test('parseRef and refName', () => {
  assert.deepEqual(plain(E.parseRef('$B$3')), { c: 1, r: 2, absC: true, absR: true });
  assert.deepEqual(plain(E.parseRef('A1')), { c: 0, r: 0, absC: false, absR: false });
  assert.deepEqual(plain(E.parseRef('$AA10')), { c: 26, r: 9, absC: true, absR: false });
  assert.equal(E.parseRef('A0'), null);
  assert.equal(E.parseRef('AAA1'), null);
  assert.equal(E.parseRef('A10000'), null);
  assert.equal(E.parseRef('nonsense'), null);
  assert.equal(E.parseRef(null), null);
  assert.equal(E.refName(1, 2), 'B3');
  assert.equal(E.refName(0, 0), 'A1');
  assert.equal(E.refName(26, 9), 'AA10');
});

test('literal cell inputs evaluate and empty inputs are absent', () => {
  const r = ev({
    A1: '12',
    A2: '-3.5',
    A3: '1e3',
    A4: '12%',
    B1: 'TRUE',
    B2: 'false',
    B3: "'0123",
    B4: 'hello',
    C1: '',
  });
  assert.deepEqual(r.A1, { value: 12, type: 'number' });
  assert.deepEqual(r.A2, { value: -3.5, type: 'number' });
  assert.deepEqual(r.A3, { value: 1000, type: 'number' });
  assert.deepEqual(r.A4, { value: 0.12, type: 'number' });
  assert.deepEqual(r.B1, { value: true, type: 'boolean' });
  assert.deepEqual(r.B2, { value: false, type: 'boolean' });
  assert.deepEqual(r.B3, { value: '0123', type: 'string' });
  assert.deepEqual(r.B4, { value: 'hello', type: 'string' });
  assert.equal('C1' in r, false);
});

test('formula literals include strings with doubled quotes, booleans and numbers', () => {
  assert.equal(val('="say ""hi"""'), 'say "hi"');
  assert.equal(val('=TRUE'), true);
  assert.equal(val('=false'), false);
  assert.equal(val('=1.5e2'), 150);
  assert.equal(val('=50%'), 0.5);
});

test('operator precedence and associativity', () => {
  assert.equal(val('=2+3*4^2'), 50);
  assert.equal(val('=-2^2'), 4);
  assert.equal(val('=10%*50'), 5);
  assert.equal(val('=(2+3)*4'), 20);
  assert.equal(val('=2^3^2'), 64);
  assert.equal(val('=1+2-3'), 0);
  assert.equal(val('=8/2/2'), 2);
  assert.equal(val('=--5'), 5);
  assert.equal(val('=+5'), 5);
  assert.equal(val('=-10%'), -0.1);
});

test('string concatenation and comparisons', () => {
  assert.equal(val('="a"&"b"&1&TRUE'), 'ab1TRUE');
  assert.equal(val('=1&2'), '12');
  assert.equal(val('="3"+1'), 4);
  assert.equal(val('=1=1'), true);
  assert.equal(val('=1=2'), false);
  assert.equal(val('=1<>2'), true);
  assert.equal(val('=1<2'), true);
  assert.equal(val('=2<=2'), true);
  assert.equal(val('=3>2'), true);
  assert.equal(val('=3>=4'), false);
  assert.equal(val('="a"="A"'), true);
  assert.equal(val('="a"<"b"'), true);
  assert.equal(val('=1+2=3'), true);
});

test('cell references, chains and absolute references', () => {
  const r = ev({
    A1: '10', B1: '=A1*2', C1: '=B1+5',
    D1: '=$A$1+$B1',
  });
  assert.equal(r.B1.value, 20);
  assert.equal(r.C1.value, 25);
  assert.equal(r.D1.value, 30);
});

test('ranges across rows and columns, with absolute endpoints', () => {
  const cells = {
    A1: '1', B1: '2', A2: '3', B2: '4',
    C1: '=SUM(A1:B2)',
    C2: '=SUM($A$1:$B$2)',
    C3: '=AVERAGE(A1:B2)',
    C4: '=MIN(A1:B2)',
    C5: '=MAX(A1:B2)',
  };
  const r = ev(cells);
  assert.equal(r.C1.value, 10);
  assert.equal(r.C2.value, 10);
  assert.equal(r.C3.value, 2.5);
  assert.equal(r.C4.value, 1);
  assert.equal(r.C5.value, 4);
});

test('aggregate functions skip text and empty cells in ranges', () => {
  const cells = {
    A1: '2', A2: '4', A3: 'text', A4: '8',
    B1: '=SUM(A1:A5)',
    B2: '=AVERAGE(A1:A5)',
    B3: '=COUNT(A1:A5)',
    B4: '=COUNTA(A1:A5)',
    B5: '=MIN(A1:A5)',
    B6: '=MAX(A1:A5)',
  };
  const r = ev(cells);
  assert.equal(r.B1.value, 14);
  assert.equal(r.B2.value, 14 / 3);
  assert.equal(r.B3.value, 3);
  assert.equal(r.B4.value, 4);
  assert.equal(r.B5.value, 2);
  assert.equal(r.B6.value, 8);
});

test('COUNT vs COUNTA with mixed values and empty references', () => {
  const cells = {
    A1: '1', A2: 'TRUE', A3: 'hello', A4: '',
    B1: '=COUNT(A1:A4)',
    B2: '=COUNTA(A1:A4)',
    B3: '=COUNT(A1,A2,A3,A4)',
    B4: '=COUNTA(A1,A2,A3,A4)',
  };
  const r = ev(cells);
  assert.equal(r.B1.value, 1);
  assert.equal(r.B2.value, 3);
  assert.equal(r.B3.value, 1);
  assert.equal(r.B4.value, 3);
});

test('AVERAGE of no numbers is #DIV/0!', () => {
  assert.deepEqual(one('=AVERAGE(A1:A3)'), { value: '#DIV/0!', type: 'error' });
  assert.deepEqual(one('=AVERAGE(A1)', { A1: 'text' }), { value: '#DIV/0!', type: 'error' });
});

test('IF is lazy and supports two and three arguments', () => {
  assert.equal(val('=IF(TRUE,1,1/0)'), 1);
  assert.equal(val('=IF(FALSE,1/0,2)'), 2);
  assert.equal(val('=IF(0,1)'), false);
  assert.equal(val('=IF(1,1)'), 1);
  assert.equal(val('=IF(2>1,"yes","no")'), 'yes');
  assert.equal(val('=IF(1=2,"yes","no")'), 'no');
  assert.equal(val('=IF(FALSE,1,IF(TRUE,3,4))'), 3);
});

test('ROUND uses half away from zero and handles decimal epsilon', () => {
  assert.equal(val('=ROUND(2.5,0)'), 3);
  assert.equal(val('=ROUND(-2.5,0)'), -3);
  assert.equal(val('=ROUND(1.005,2)'), 1.01);
  assert.equal(val('=ROUND(2.675,2)'), 2.68);
  assert.equal(val('=ROUND(125,-1)'), 130);
  assert.equal(val('=ROUND(1.2345,2)'), 1.23);
  assert.equal(val('=ROUND(-1.005,2)'), -1.01);
});

test('maths, logic and text functions', () => {
  assert.equal(val('=ABS(-4.5)'), 4.5);
  assert.equal(val('=CONCAT("a",1,TRUE)'), 'a1TRUE');
  assert.equal(val('=CONCATENATE("x","y")'), 'xy');
  assert.equal(val('=CONCAT(A1:B1)', { A1: '1', B1: '2' }), '12');
  assert.equal(val('=LEN("hello")'), 5);
  assert.equal(val('=LEN(123)'), 3);
  assert.equal(val('=AND(TRUE,1=1,2)'), true);
  assert.equal(val('=AND(TRUE,FALSE)'), false);
  assert.equal(val('=OR(FALSE,0,TRUE)'), true);
  assert.equal(val('=OR(FALSE,0)'), false);
  assert.equal(val('=NOT(TRUE)'), false);
  assert.equal(val('=NOT(0)'), true);
  assert.equal(val('=UPPER("MiXeD")'), 'MIXED');
  assert.equal(val('=LOWER("MiXeD")'), 'mixed');
  assert.equal(val('=sum(1,2,3)'), 6);
  assert.equal(val('=if(true,"yes","no")'), 'yes');
});

test('logical functions work over ranges and ignore text/empty', () => {
  assert.equal(val('=AND(A1:A3)', { A1: 'TRUE', A2: '1', A3: 'text' }), true);
  assert.equal(val('=OR(A1:A3)', { A1: '0', A2: 'text' }), false);
  assert.deepEqual(one('=AND(A1:A2)', { A1: 'text' }), { value: '#VALUE!', type: 'error' });
});

test('empty referenced cells are 0 in arithmetic and "" in text contexts', () => {
  const r = ev({
    A1: '=B1+5',
    A2: '=B1&"x"',
    A3: '=B1',
    A4: '=SUM(B1:B3)',
  });
  assert.equal(r.A1.value, 5);
  assert.equal(r.A2.value, 'x');
  assert.equal(r.A3.value, 0);
  assert.equal(r.A4.value, 0);
});

test('errors: DIV/0, REF, NAME, VALUE, CIRC, ERROR', () => {
  assert.deepEqual(one('=1/0'), { value: '#DIV/0!', type: 'error' });
  assert.deepEqual(one('=0/0'), { value: '#DIV/0!', type: 'error' });
  assert.deepEqual(one('=ZZZ1'), { value: '#REF!', type: 'error' });
  assert.deepEqual(one('=A10000'), { value: '#REF!', type: 'error' });
  assert.deepEqual(one('=SUM(A1:B0)'), { value: '#REF!', type: 'error' });
  assert.deepEqual(one('=NOPE(1)'), { value: '#NAME?', type: 'error' });
  assert.deepEqual(one('=hello'), { value: '#NAME?', type: 'error' });
  assert.deepEqual(one('="a"+1'), { value: '#VALUE!', type: 'error' });
  assert.deepEqual(one('=ROUND(1)'), { value: '#VALUE!', type: 'error' });
  assert.deepEqual(one('=LEN(1,2)'), { value: '#VALUE!', type: 'error' });
  assert.deepEqual(one('=ABS(A1:B2)'), { value: '#VALUE!', type: 'error' });
  assert.deepEqual(one('=1+'), { value: '#ERROR!', type: 'error' });
  assert.deepEqual(one('='), { value: '#ERROR!', type: 'error' });
  assert.deepEqual(one('="unterminated'), { value: '#ERROR!', type: 'error' });
});

test('errors propagate through arithmetic and functions', () => {
  const r = ev({
    A1: '=1/0',
    A2: '=A1+1',
    A3: '=SUM(A1, 2)',
    A4: '=UPPER(A1)',
    A5: '=NOT(A1)',
    A6: '=IF(TRUE, A1, 1)',
  });
  for (const key of ['A2', 'A3', 'A4', 'A5', 'A6']) {
    assert.deepEqual(r[key], { value: '#DIV/0!', type: 'error' }, key);
  }
});

test('circular references mark every cell in the cycle', () => {
  const r = ev({
    A1: '=B1+1',
    B1: '=A1+1',
    C1: '=A1+1',
  });
  assert.deepEqual(r.A1, { value: '#CIRC!', type: 'error' });
  assert.deepEqual(r.B1, { value: '#CIRC!', type: 'error' });
  assert.deepEqual(r.C1, { value: '#CIRC!', type: 'error' });

  const self = ev({ D1: '=D1' });
  assert.deepEqual(self.D1, { value: '#CIRC!', type: 'error' });

  const lazy = ev({ E1: '=IF(TRUE, 5, E1)' });
  assert.deepEqual(lazy.E1, { value: 5, type: 'number' });
});

test('format() covers plain, number, currency, percent and non-numbers', () => {
  assert.equal(E.format(undefined), '');
  assert.equal(E.format({ value: 0.1 + 0.2, type: 'number' }), '0.3');
  assert.equal(E.format({ value: 1234.5000, type: 'number' }, { type: 'plain' }), '1234.5');
  assert.equal(E.format({ value: 1234.5, type: 'number' }, { type: 'number', dp: 2 }), '1,234.50');
  assert.equal(E.format({ value: -1234.5, type: 'number' }, { type: 'number', dp: 2 }), '-1,234.50');
  assert.equal(E.format({ value: 1234.5, type: 'number' }, { type: 'currency', dp: 2 }), '\u00a31,234.50');
  assert.equal(E.format({ value: -3, type: 'number' }, { type: 'currency', dp: 2 }), '-\u00a33.00');
  assert.equal(E.format({ value: 0.125, type: 'number' }, { type: 'percent', dp: 1 }), '12.5%');
  assert.equal(E.format({ value: 1, type: 'number' }, { type: 'number', dp: 0 }), '1');
  assert.equal(E.format({ value: true, type: 'boolean' }), 'TRUE');
  assert.equal(E.format({ value: false, type: 'boolean' }), 'FALSE');
  assert.equal(E.format({ value: '#DIV/0!', type: 'error' }), '#DIV/0!');
  assert.equal(E.format({ value: 'hello', type: 'string' }), 'hello');
});

test('usedRange covers all non-empty cells or returns null', () => {
  assert.equal(E.usedRange({ A1: 'x', H8: 'y', C3: 'z' }), 'A1:H8');
  assert.equal(E.usedRange({ B2: 'only' }), 'B2:B2');
  assert.equal(E.usedRange({ A1: '', H8: '' }), null);
  assert.equal(E.usedRange({}), null);
  assert.equal(E.usedRange(null), null);
});

test('emptyDoc, parseDoc and rawCells', () => {
  const blank = plain(E.emptyDoc());
  assert.equal(blank.v, 1);
  assert.equal(blank.cols, 10);
  assert.equal(blank.rows, 30);
  assert.deepEqual(blank.widths, {});
  assert.deepEqual(blank.cells, {});

  assert.deepEqual(plain(E.parseDoc('not json')), blank);
  assert.deepEqual(plain(E.parseDoc('null')), blank);
  assert.deepEqual(plain(E.parseDoc('[]')), blank);

  const content = JSON.stringify({
    v: 1,
    cols: 10,
    rows: 30,
    widths: { A: 190, F: 90 },
    cells: {
      A1: { v: 'Section', b: true },
      F2: { v: '=D2+E2/80', fmt: { type: 'number', dp: 2 }, align: 'right', i: false },
    },
  });
  const doc = plain(E.parseDoc(content));
  assert.equal(doc.v, 1);
  assert.equal(doc.cols, 10);
  assert.equal(doc.rows, 30);
  assert.equal(doc.widths.A, 190);
  assert.equal(doc.widths.F, 90);
  assert.equal(doc.cells.A1.v, 'Section');
  assert.equal(doc.cells.A1.b, true);
  assert.equal(doc.cells.F2.v, '=D2+E2/80');
  assert.deepEqual(doc.cells.F2.fmt, { type: 'number', dp: 2 });
  assert.equal(doc.cells.F2.align, 'right');
  assert.equal(doc.cells.F2.i, false);
  assert.deepEqual(plain(E.rawCells(doc)), {
    A1: 'Section',
    F2: '=D2+E2/80',
  });
  assert.deepEqual(plain(E.rawCells({})), {});
});
