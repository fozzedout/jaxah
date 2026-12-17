/**
 * Program Manager's arrangement, with no DOM in it: folders, and the order its icons are shown in.
 *
 * The setup lives on this machine. A program not listed in `order` yet goes at the top, last; a folder
 * that no longer exists is treated as the top. Shortcuts stay in the shape though jaxah has no places
 * to make them from.
 */
(function (root) {
  'use strict';

  const STORE = 'airis-os.programs.v1';
  const FRESH = { folders: [], shortcuts: [], order: [] };

  function loadPrograms() {
    try {
      const raw = JSON.parse(root.localStorage.getItem(STORE) ?? 'null');
      if (raw && Array.isArray(raw.folders) && Array.isArray(raw.shortcuts) && Array.isArray(raw.order)) return raw;
    } catch { /* unreadable: start again from the plain set */ }
    return FRESH;
  }
  function savePrograms(p) {
    try { root.localStorage.setItem(STORE, JSON.stringify(p)); } catch { /* it stays arranged until the shell closes */ }
  }

  const targetKey = (room, t) => `${room}:${'id' in t ? t.id : `${t.desk}/${t.thread ?? ''}`}`;
  const folderOf = (p, key) => {
    const folder = p.order.find((o) => o.key === key)?.folder ?? null;
    return p.folders.some((f) => f.id === folder) ? folder : null;
  };
  /** The icons in a folder, or at the top, in his order. */
  function programsIn(p, all, folder) {
    const at = (key) => { const i = p.order.findIndex((o) => o.key === key); return i < 0 ? p.order.length : i; };
    return all.filter((item) => folderOf(p, item.key) === folder).sort((a, b) => at(a.key) - at(b.key));
  }

  /** Every key listed once, in the order shown, so a move has a place to count from. */
  const listed = (p, all) =>
    [null, ...p.folders.map((f) => f.id)].flatMap((folder) => programsIn(p, all, folder).map((i) => ({ key: i.key, folder })));
  /** Into a folder or back to the top: in front of `before`, or last. */
  function moveProgram(p, all, key, folder, before = null) {
    if (before === key) return p;
    // Program keys this view does not show keep their place in the list.
    const shown = new Set(all.map((i) => i.key));
    const order = [...listed(p, all), ...p.order.filter((o) => !shown.has(o.key))].filter((o) => o.key !== key);
    const i = before ? order.findIndex((o) => o.key === before) : -1;
    order.splice(i < 0 ? order.length : i, 0, { key, folder });
    return { ...p, order };
  }

  /** Names are what Airis opens a folder by, so no two are the same. */
  function freeName(p, name, self) {
    const base = name.replace(/\s+/g, ' ').trim().slice(0, 40) || 'New folder';
    const taken = new Set(p.folders.filter((f) => f.id !== self).map((f) => f.name.toLowerCase()));
    for (let n = 1; ; n++) {
      const tried = n === 1 ? base : `${base} ${n}`;
      if (!taken.has(tried.toLowerCase())) return tried;
    }
  }
  function addFolder(p) {
    const base = `f${Date.now().toString(36)}`;
    let id = base;
    for (let n = 2; p.folders.some((f) => f.id === id); n++) id = `${base}-${n}`;
    return { id, setup: { ...p, folders: [...p.folders, { id, name: freeName(p, 'New folder') }] } };
  }
  const renameFolder = (p, id, name) =>
    ({ ...p, folders: p.folders.map((f) => (f.id === id ? { ...f, name: freeName(p, name, id) } : f)) });
  /** What was in it goes back to the top. */
  const removeFolder = (p, id) => ({
    ...p,
    folders: p.folders.filter((f) => f.id !== id),
    order: p.order.map((o) => (o.folder === id ? { ...o, folder: null } : o)),
  });
  function addShortcut(p, room, place, folder) {
    const key = targetKey(room, place.target);
    if (p.shortcuts.some((s) => s.key === key)) return p;
    return {
      ...p,
      shortcuts: [...p.shortcuts, { key, room, title: place.text, target: place.target }],
      order: [...p.order, { key, folder }],
    };
  }
  const removeShortcut = (p, key) => ({
    ...p,
    shortcuts: p.shortcuts.filter((s) => s.key !== key),
    order: p.order.filter((o) => o.key !== key),
  });

  const api = {
    loadPrograms,
    savePrograms,
    targetKey,
    programsIn,
    moveProgram,
    addFolder,
    renameFolder,
    removeFolder,
    addShortcut,
    removeShortcut,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.AirisPrograms = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
