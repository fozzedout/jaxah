import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const P = createRequire(import.meta.url)('./programs.js');
const all = [
  { key: 'session', title: 'Session' },
  { key: 'todo', title: 'To Do' },
  { key: 'desk', title: 'Desk' },
];
const setup = () => ({ folders: [], shortcuts: [], order: [] });

test('programsIn keeps unlisted programs at the top, last, in their given order', () => {
  const p = { ...setup(), order: [{ key: 'desk', folder: null }, { key: 'session', folder: null }] };
  assert.deepEqual(P.programsIn(p, all, null).map((i) => i.key), ['desk', 'session', 'todo']);
});

test('programsIn filters by folder and treats a missing folder as the top', () => {
  const p = {
    folders: [{ id: 'f1', name: 'One' }],
    shortcuts: [],
    order: [
      { key: 'session', folder: 'f1' },
      { key: 'todo', folder: 'gone' },
      { key: 'desk', folder: null },
    ],
  };
  assert.deepEqual(P.programsIn(p, all, 'f1').map((i) => i.key), ['session']);
  assert.deepEqual(P.programsIn(p, all, null).map((i) => i.key), ['todo', 'desk']);
});

test('moveProgram moves between folders and in front of another', () => {
  let p = { ...setup(), folders: [{ id: 'f1', name: 'One' }] };
  p = P.moveProgram(p, all, 'todo', 'f1');
  assert.deepEqual(P.programsIn(p, all, 'f1').map((i) => i.key), ['todo']);
  assert.deepEqual(P.programsIn(p, all, null).map((i) => i.key), ['session', 'desk']);

  p = {
    folders: [{ id: 'f1', name: 'One' }, { id: 'f2', name: 'Two' }],
    shortcuts: [],
    order: [
      { key: 'session', folder: 'f1' },
      { key: 'todo', folder: 'f1' },
      { key: 'desk', folder: 'f1' },
    ],
  };
  p = P.moveProgram(p, all, 'desk', 'f1', 'session');
  assert.deepEqual(P.programsIn(p, all, 'f1').map((i) => i.key), ['desk', 'session', 'todo']);

  p = P.moveProgram(p, all, 'session', null);
  assert.deepEqual(P.programsIn(p, all, null).map((i) => i.key), ['session']);
  assert.deepEqual(P.programsIn(p, all, 'f1').map((i) => i.key), ['desk', 'todo']);
  assert.equal(P.moveProgram(p, all, 'desk', 'f2', 'desk'), p);
});

test('addFolder, renameFolder and removeFolder keep names unique and return contents to the top', () => {
  let p = setup();
  const first = P.addFolder(p);
  assert.equal(first.setup.folders[0].name, 'New folder');
  p = first.setup;

  const second = P.addFolder(p);
  assert.equal(second.setup.folders[1].name, 'New folder 2');
  p = P.moveProgram(second.setup, all, 'todo', second.id);

  p = P.renameFolder(p, second.id, '  To   do  ');
  assert.equal(p.folders.find((f) => f.id === second.id).name, 'To do');
  p = P.renameFolder(p, first.id, 'to do');
  assert.equal(p.folders.find((f) => f.id === first.id).name, 'to do 2');
  p = P.renameFolder(p, second.id, 'to do');
  assert.equal(p.folders.find((f) => f.id === second.id).name, 'to do');

  p = P.removeFolder(p, second.id);
  assert.equal(p.folders.some((f) => f.id === second.id), false);
  assert.deepEqual(P.programsIn(p, all, null).map((i) => i.key), ['session', 'desk', 'todo']);
});

test('loadPrograms starts fresh and round-trips through localStorage', () => {
  const had = globalThis.localStorage;
  try {
    delete globalThis.localStorage;
    assert.deepEqual(P.loadPrograms(), { folders: [], shortcuts: [], order: [] });
    const store = new Map();
    globalThis.localStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
    };
    const p = P.moveProgram(P.addFolder(P.loadPrograms()).setup, all, 'todo', 'f1');
    P.savePrograms(p);
    assert.deepEqual(P.loadPrograms(), p);
    globalThis.localStorage.setItem('airis-os.programs.v1', '{bad');
    assert.deepEqual(P.loadPrograms(), { folders: [], shortcuts: [], order: [] });
  } finally {
    if (had === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = had;
  }
});
