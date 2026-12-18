/**
 * The focus slope's rules, with no DOM in them: where each window is, what moves when another one
 * does, and how big each is drawn.
 *
 * The middle half of the pet's window is flat and holds windows at full size, as many as he likes.
 * The outer quarters fall away steeply: a window there is drawn smaller the further down it is, and
 * still works. Windows on a slope never overlap: each sits as far down as it was put, they stack top to
 * bottom, and all are made smaller together to fit. Only one with no room left becomes an icon at the
 * edge. One window at a time can be full screen.
 */
(function (root) {
  'use strict';

  const GAP = 12;
  /** An icon at the edge: its picture on top and its name under it, as in Program Manager. */
  const DOCK_WIDTH = 112;
  const DOCK_HEIGHT = 92;
  const SLOPE_HEAD = 34;
  /** Narrower than this, a quarter of the window is too thin to be a slope. */
  const SLOPE_MIN_WIDTH = 1400;
  const STEEP = 2.6;
  const FOOT = 0.16;
  const ICON_BELOW = 0.2;
  /** The smallest a window is drawn on a slope: smaller than this, it is an icon. */
  const SLOPE_MIN_SCALE = ICON_BELOW;
  const MIN_WIDTH = 340;
  const MIN_HEIGHT = 200;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const quarter = (d) => d.width / 4;
  const flatWidth = (d) => d.width / 2 - GAP;
  const flatHeight = (d) => d.height - GAP;
  const sizeOf = (r, d) => ({ width: r.w * flatWidth(d) - GAP, height: r.h * flatHeight(d) - GAP });
  /** The size a window is laid out at now: its own, or all there is. */
  const sizeNow = (s, id, d) => (s.full === id ? { ...d } : sizeOf(s.wins[id].r, d));

  /** Scale at a distance from the nearer edge of the screen. */
  function slopeScale(dist, q) {
    return dist >= q ? 1 : FOOT + (1 - FOOT) * Math.pow(Math.max(0, dist / q), STEEP);
  }
  /** Where a window's middle goes so that its inner side rests against `lip`. */
  function against(lip, width, q) {
    let lo = 0, hi = q;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (mid + (slopeScale(mid, q) * width) / 2 < lip) lo = mid;
      else hi = mid;
    }
    return (lo + hi) / 2;
  }
  /**
   * Scale of a window being carried, by where its middle is: full size on the flat, shrinking from the
   * moment its side crosses the lip, then following the slope.
   */
  function carriedScale(x, r, d) {
    const q = quarter(d);
    const { width } = sizeOf(r, d);
    const dist = Math.min(x, d.width - x);
    const on = Math.min(d.width / 2, q + GAP / 2 + (r.w * flatWidth(d)) / 2);
    if (dist >= on - 1) return 1;
    const rest = against(q - GAP, width, q);
    const s = slopeScale(rest, q);
    return dist > rest ? s + ((1 - s) * (dist - rest)) / (on - rest) : slopeScale(dist, q);
  }

  /** Every window's place. `held` is the one in his hand, which the rest settle without. */
  function layoutSlope(s, d, held = null) {
    const out = {};
    const q = quarter(d);
    const flat = flatIds(s);
    flat.forEach((id, i) => {
      if (id === s.full) {
        out[id] = { mode: 'flat', scale: 1, ...d, z: 17, x: d.width / 2, y: d.height / 2 };
        return;
      }
      const r = s.wins[id].r;
      out[id] = {
        mode: 'flat', scale: 1, ...sizeOf(r, d), z: 9 + i,
        x: q + GAP / 2 + (r.x + r.w / 2) * flatWidth(d),
        y: GAP / 2 + (r.y + r.h / 2) * flatHeight(d),
      };
    });
    const foot = DOCK_WIDTH + 2 * GAP;
    const fitHigh = (height) => (d.height - 2 * GAP) / height;
    for (const side of ['L', 'R']) {
      // Every open window on a slope shares it: each at its own depth (as far down as it was put),
      // stacked top to bottom in the order they sit, and all made smaller together so every one fits.
      // A window arriving rearranges the rest; it never pushes one into an icon. Only when even the
      // smallest will not fit do the ones there longest drop to icons (Paul, 17 Dec 2026).
      const lip = q - GAP;
      let col = s.sides[side].filter((id) => id !== held && s.wins[id].want > 0);
      const natural = (id) => {
        const win = s.wins[id];
        const { width, height } = sizeOf(win.r, d);
        let dist = Math.min(win.want * q, against(lip, width, q));
        let scale = Math.min(slopeScale(dist, q), fitHigh(height));
        // Clear of the icons' column: a wide window is drawn a little smaller instead of over it.
        if (dist - (scale * width) / 2 < foot) {
          scale = Math.min(scale, (Math.min(lip, dist + (scale * width) / 2) - foot) / width);
          dist = foot + (scale * width) / 2;
        }
        // Let go low on the slope, it stays a window, as small as can still be read.
        if (scale < ICON_BELOW) {
          scale = Math.min(ICON_BELOW, fitHigh(height));
          dist = foot + (scale * width) / 2;
        }
        return { id, width, height, scale, inner: dist + (scale * width) / 2 };
      };
      let fitted = col.map(natural).filter((f) => f.scale > 0 && f.inner <= lip + 0.5);
      col = fitted.map((f) => f.id);
      // Each shrinks by the same share, but none below the smallest that can be read: one that reaches
      // it stays there and the rest shrink further.
      const shrink = (all) => {
        const room = d.height - 2 * GAP - (all.length - 1) * GAP;
        const least = (f) => Math.min(f.scale, ICON_BELOW);
        if (all.reduce((t, f) => t + least(f) * f.height, 0) > room) return null;
        const floored = new Set();
        for (;;) {
          const fixed = all.reduce((t, f, i) => t + (floored.has(i) ? least(f) * f.height : 0), 0);
          const free = all.reduce((t, f, i) => t + (floored.has(i) ? 0 : f.scale * f.height), 0);
          const k = free ? Math.min(1, (room - fixed) / free) : 1;
          const low = all.findIndex((f, i) => !floored.has(i) && f.scale * k < least(f));
          if (low < 0) return all.map((f, i) => (floored.has(i) ? least(f) : f.scale * k));
          floored.add(low);
        }
      };
      let scales = shrink(fitted);
      // Nothing fits on a slope with no height (before the window is measured): then all are icons.
      while (!scales && fitted.length) {
        col = col.slice(0, -1);
        fitted = fitted.slice(0, -1);
        scales = shrink(fitted);
      }
      const sized = scales || [];
      const stood = fitted
        .map((f, i) => ({ ...f, scale: sized[i], h: sized[i] * f.height, aim: s.wins[f.id].v * d.height }))
        .sort((a, b) => a.aim - b.aim);
      let y = GAP;
      const ys = stood.map((f) => { const at = Math.max(f.aim, y + f.h / 2); y = at + f.h / 2 + GAP; return at; });
      let floor = d.height - GAP;
      for (let i = stood.length - 1; i >= 0; i--) { ys[i] = Math.min(ys[i], floor - stood[i].h / 2); floor = ys[i] - stood[i].h / 2 - GAP; }
      stood.forEach((f, i) => {
        // Made smaller, it keeps its inner side where it was and draws away from the icons.
        const dist = f.inner - (f.scale * f.width) / 2;
        out[f.id] = { mode: 'slope', scale: f.scale, width: f.width, height: f.height, z: i, x: side === 'L' ? dist : d.width - dist, y: ys[i] };
      });
      const icons = s.sides[side].filter((id) => id !== held && !col.includes(id));
      const stack = icons.filter((id) => !s.wins[id].pinned);
      // Below the window buttons and the pinned icon; more than fit overlap like cards, each still in reach.
      const head = 40 + (stack.length < icons.length ? DOCK_HEIGHT + GAP : 0);
      const step = Math.min(DOCK_HEIGHT + GAP, (d.height - head - DOCK_HEIGHT) / Math.max(1, stack.length - 1));
      const first = Math.max(head, (d.height - (stack.length - 1) * step - DOCK_HEIGHT) / 2) + DOCK_HEIGHT / 2;
      for (const id of icons) {
        const edge = GAP / 2 + DOCK_WIDTH / 2, i = stack.indexOf(id);
        out[id] = {
          mode: 'dock', scale: 1, ...sizeOf(s.wins[id].r, d), z: 8,
          x: side === 'L' ? edge : d.width - edge,
          y: i < 0 ? 40 + DOCK_HEIGHT / 2 : first + i * step,
        };
      }
    }
    return out;
  }

  const emptySlope = () => ({ wins: {}, sides: { L: [], R: [] }, top: 0, cleared: null, full: null });

  /** Windows on the flat, back to front. */
  function flatIds(s) {
    return Object.keys(s.wins).filter((id) => s.wins[id].where === 'flat').sort((a, b) => s.wins[a].z - s.wins[b].z);
  }

  const clone = (s) => (typeof structuredClone === 'function' ? structuredClone(s) : JSON.parse(JSON.stringify(s)));
  /** Every change works on a copy, so a render never sees half of one. */
  function change(s, fn) {
    const next = clone(s);
    fn(next);
    return next;
  }
  const unplace = (s, id) => {
    for (const side of ['L', 'R']) s.sides[side] = s.sides[side].filter((i) => i !== id);
  };
  const toFlat = (s, id) => {
    unplace(s, id);
    if (s.full !== id) s.full = null;
    s.wins[id].where = 'flat';
    s.wins[id].z = ++s.top;
  };
  const toSlope = (s, id, side, want = 1) => {
    const win = s.wins[id];
    if (s.full === id) s.full = null;
    const middle = win.r.x + win.r.w / 2;
    if (win.where === 'flat') win.v = win.r.y + win.r.h / 2;
    const busy = (k) => s.sides[k].filter((i) => i !== id && s.wins[i].want > 0).length;
    const to = side != null ? side : (win.pinned ? win.side : win.where !== 'flat' ? win.where : middle < 0.46 ? 'L' : middle > 0.54 ? 'R' : busy('L') <= busy('R') ? 'L' : 'R');
    unplace(s, id);
    s.sides[to].unshift(id);
    win.where = to;
    win.side = to;
    win.want = want;
  };

  /** A first size: a share of the flat, and on a smaller screen still enough to use. */
  const openingSize = (share, d) => ({
    w: Math.min(1, Math.max(share.w, 520 / flatWidth(d))),
    h: Math.min(1, Math.max(share.h, 480 / flatHeight(d))),
  });
  /** A room opened for the first time: centred, at a size that suits it. `pinned` starts as its icon, and "icon" as one among the rest, on the right. */
  function addWindow(s, id, size, where, pinned = false) {
    return change(s, (n) => {
      n.wins[id] = { r: { x: (1 - size.w) / 2, y: (1 - size.h) / 2, ...size }, was: null, where: 'flat', z: 0, v: 0.5, want: 1, side: 'L', pinned };
      if (where === 'flat') toFlat(n, id);
      else if (pinned) toSlope(n, id, 'L', 0);
      else if (where === 'icon') toSlope(n, id, 'R', 0);
      else toSlope(n, id);
    });
  }
  const bringWindow = (s, id) => change(s, (n) => toFlat(n, id));
  /** Down to its icon, on the side it was last on. */
  const minimise = (s, id) => change(s, (n) => toSlope(n, id, n.wins[id].side, 0));
  const sendWindow = (s, id, side, want = 1) => change(s, (n) => toSlope(n, id, side, want));

  const clearAround = (n, id) => {
    const others = flatIds(n).filter((i) => i !== id);
    if (!others.length) return false;
    n.cleared = { by: id, ids: others };
    for (const other of others) toSlope(n, other, undefined, n.wins[other].pinned ? 0 : 1);
    return true;
  };
  const putBack = (n, id) => {
    if (!n.cleared || n.cleared.by !== id) return;
    for (const other of n.cleared.ids) if (n.wins[other] && n.wins[other].where !== 'flat') toFlat(n, other);
    n.cleared = null;
  };
  /** A shake: everything else on the flat goes down the slopes, or comes back if it already went. */
  const shuntOthers = (s, id) => change(s, (n) => {
    if (!clearAround(n, id)) putBack(n, id);
    toFlat(n, id);
  });
  /** Maximise clears the flat and fills it; again puts its size back. What it sent down the slopes stays there (Paul, 17 Dec 2026). */
  const toggleMax = (s, id) => change(s, (n) => {
    const win = n.wins[id];
    const wasFull = n.full === id;
    n.full = null;
    // Out of full screen, a window that was maximised is maximised again.
    if (win.was && wasFull) return;
    if (win.was && win.where === 'flat') {
      win.r = win.was;
      win.was = null;
      if (n.cleared && n.cleared.by === id) n.cleared = null;
    } else {
      if (win.was == null) win.was = win.r;
      win.r = { x: 0, y: 0, w: 1, h: 1 };
      clearAround(n, id);
    }
    toFlat(n, id);
  });
  /** Full screen, over the slopes and every other window; again puts it back as it was. They stay where they are. */
  const toggleFull = (s, id) => change(s, (n) => {
    const full = n.full === id ? null : id;
    toFlat(n, id);
    n.full = full;
  });
  /** Gone from the slope. What a maximised one had sent away comes back. */
  const closeWindow = (s, id) => change(s, (n) => {
    const win = n.wins[id];
    if (!win) return;
    if (win.was && win.where === 'flat') putBack(n, id);
    unplace(n, id);
    delete n.wins[id];
    if (n.full === id) n.full = null;
    if (n.cleared) n.cleared.ids = n.cleared.ids.filter((i) => i !== id);
    if (n.cleared && (n.cleared.by === id || !n.cleared.ids.length)) n.cleared = null;
  });
  /** Top or bottom half. A maximised window already there gives up that half. */
  const takeHalf = (s, id, half) => change(s, (n) => {
    const y = half === 'top' ? 0 : 0.5;
    n.full = null;
    for (const other of flatIds(n)) {
      const win = n.wins[other];
      if (other !== id && win.was) { win.was = null; win.r = { x: 0, y: 0.5 - y, w: 1, h: 0.5 }; }
    }
    n.wins[id].was = null;
    n.wins[id].r = { x: 0, y, w: 1, h: 0.5 };
    toFlat(n, id);
  });
  /** Share the flat out between the windows on it: one fills it, two stack, three or more make a grid. */
  const tileFlat = (s) => change(s, (n) => {
    n.full = null;
    const ids = flatIds(n).reverse();
    const cols = ids.length < 3 ? 1 : 2;
    const odd = cols === 2 && ids.length % 2 === 1; // an odd one takes the whole first row
    const rows = Math.ceil(ids.length / cols);
    ids.forEach((id, i) => {
      const full = cols === 1 || (odd && i === 0);
      const cell = odd && i > 0 ? i + 1 : i;
      n.wins[id].was = null;
      n.wins[id].r = { x: full ? 0 : (cell % cols) / cols, y: Math.floor(cell / cols) / rows, w: full ? 1 : 1 / cols, h: 1 / rows };
    });
  });
  /** Picked up: out of the slope's queue, and back to its own size if it was maximised or full screen. */
  const liftWindow = (s, id) => change(s, (n) => {
    const win = n.wins[id];
    n.full = null;
    if (win.was) { win.r = win.was; win.was = null; }
    toFlat(n, id);
  });

  /** Put down with its middle at x, y. */
  function dropWindow(s, id, x, y, d, asIcon) {
    const q = quarter(d);
    const r = s.wins[id].r;
    const dist = Math.min(x, d.width - x);
    const lip = slopeScale(against(q - GAP, sizeOf(r, d).width, q), q);
    if (!asIcon && carriedScale(x, r, d) >= (1 + lip) / 2) {
      return change(s, (n) => {
        n.wins[id].r = {
          ...r,
          x: clamp((x - q - GAP / 2) / flatWidth(d) - r.w / 2, 0, 1 - r.w),
          y: clamp((y - GAP / 2) / flatHeight(d) - r.h / 2, 0, 1 - r.h),
        };
        toFlat(n, id);
      });
    }
    // On a slope it stays as far down as he let go; the windows there make room for it.
    const side = x < d.width / 2 ? 'L' : 'R';
    return change(s, (n) => {
      unplace(n, id);
      const win = n.wins[id];
      win.where = side;
      win.side = side;
      win.v = clamp(y / d.height, 0, 1);
      win.want = asIcon ? 0 : clamp(dist / q, 0.01, 1);
      // Newest first, as when sent: if the slope is too full, the ones there longest become icons, not this.
      if (asIcon) n.sides[side].push(id);
      else n.sides[side].unshift(id);
    });
  }

  const near = (a, b) => Math.abs(a - b) < 0.012;
  /**
   * Drag an edge by a distance in pixels, from how things were when he took hold (`s`). Windows
   * sharing that edge move with it, so a top and bottom pair stays a pair.
   */
  function resizeWindow(s, id, edge, dx, dy, d) {
    const a = s.wins[id].r;
    const others = flatIds(s).filter((i) => i !== id);
    const alongX = (b) => b.x < a.x + a.w - 0.01 && b.x + b.w > a.x + 0.01;
    const alongY = (b) => b.y < a.y + a.h - 0.01 && b.y + b.h > a.y + 0.01;
    const minW = Math.min(0.9, MIN_WIDTH / flatWidth(d)), minH = Math.min(0.45, MIN_HEIGHT / flatHeight(d));
    return change(s, (n) => {
      const win = n.wins[id];
      win.was = null;
      const snap = (v) => {
        const hit = [0, 0.5, 1].find((c) => near(v, c));
        return hit !== undefined ? hit : v;
      };
      if (edge.includes('n') || edge.includes('s')) {
        const north = edge.includes('n');
        const pals = others.filter((i) => { const b = s.wins[i].r; return alongX(b) && near(north ? b.y + b.h : b.y, north ? a.y : a.y + a.h); });
        let lo = north ? 0 : a.y + minH, hi = north ? a.y + a.h - minH : 1;
        for (const i of pals) { const b = s.wins[i].r; if (north) lo = Math.max(lo, b.y + minH); else hi = Math.min(hi, b.y + b.h - minH); }
        const at = clamp(snap((north ? a.y : a.y + a.h) + dy / flatHeight(d)), lo, Math.max(lo, hi));
        win.r = north ? { ...win.r, y: at, h: a.y + a.h - at } : { ...win.r, h: at - a.y };
        for (const i of pals) { const b = s.wins[i].r; n.wins[i].was = null; n.wins[i].r = north ? { ...n.wins[i].r, h: at - b.y } : { ...n.wins[i].r, y: at, h: b.y + b.h - at }; }
      }
      if (edge.includes('w') || edge.includes('e')) {
        const west = edge.includes('w');
        const pals = others.filter((i) => { const b = s.wins[i].r; return alongY(b) && near(west ? b.x + b.w : b.x, west ? a.x : a.x + a.w); });
        let lo = west ? 0 : a.x + minW, hi = west ? a.x + a.w - minW : 1;
        for (const i of pals) { const b = s.wins[i].r; if (west) lo = Math.max(lo, b.x + minW); else hi = Math.min(hi, b.x + b.w - minW); }
        const at = clamp(snap((west ? a.x : a.x + a.w) + dx / flatWidth(d)), lo, Math.max(lo, hi));
        win.r = west ? { ...win.r, x: at, w: a.x + a.w - at } : { ...win.r, w: at - a.x };
        for (const i of pals) { const b = s.wins[i].r; n.wins[i].was = null; n.wins[i].r = west ? { ...n.wins[i].r, w: at - b.x } : { ...n.wins[i].r, x: at, w: b.x + b.w - at }; }
      }
    });
  }
  /** Double-click an edge, or Airis presses it: out to the edge of the flat, or back in to the middle. */
  function stretchWindow(s, id, edge, d) {
    const r = s.wins[id].r;
    const at = { n: r.y, s: r.y + r.h, w: r.x, e: r.x + r.w }[edge];
    const full = edge === 'n' || edge === 'w' ? 0 : 1;
    const move = (near(at, full) ? 0.5 : full) - at;
    return resizeWindow(s, id, edge, move * flatWidth(d), move * flatHeight(d), d);
  }

  /** Who gets the keyboard when the window that had it goes: the front of the flat, else the top of a slope. */
  function nextActive(s, d) {
    const flat = flatIds(s);
    if (flat.length) return flat[flat.length - 1];
    const placed = layoutSlope(s, d);
    // The highest window on either slope, as he sees them.
    const open = [...s.sides.L, ...s.sides.R].filter((id) => placed[id] && placed[id].mode === 'slope');
    return open.sort((a, b) => placed[a].y - placed[b].y)[0] || null;
  }

  /** Clean a loaded state: drop malformed wins and stale side ids, keep every slope win listed. */
  function validSlope(obj) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return emptySlope();
    const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
    const fin = (v) => typeof v === 'number' && Number.isFinite(v);
    const rect = (v) => {
      if (!isObj(v)) return null;
      if (!fin(v.x) || !fin(v.y) || !fin(v.w) || !fin(v.h)) return null;
      if (v.w <= 0 || v.h <= 0) return null;
      const w = clamp(v.w, 0.001, 1);
      const h = clamp(v.h, 0.001, 1);
      return { x: clamp(v.x, 0, Math.max(0, 1 - w)), y: clamp(v.y, 0, Math.max(0, 1 - h)), w, h };
    };
    const wins = {};
    const rawWins = isObj(obj.wins) ? obj.wins : {};
    let maxZ = 0;
    for (const id of Object.keys(rawWins)) {
      const raw = rawWins[id];
      if (!isObj(raw)) continue;
      const r = rect(raw.r);
      if (!r) continue;
      const where = raw.where === 'L' || raw.where === 'R' ? raw.where : 'flat';
      const side = where === 'L' || where === 'R' ? where : raw.side === 'R' ? 'R' : 'L';
      const z = fin(raw.z) ? raw.z : 0;
      if (z > maxZ) maxZ = z;
      wins[id] = {
        r,
        was: rect(raw.was),
        where,
        z,
        v: fin(raw.v) ? clamp(raw.v, 0, 1) : 0.5,
        want: fin(raw.want) ? clamp(raw.want, 0, 1) : 1,
        side,
        pinned: raw.pinned === true,
      };
    }
    const sides = { L: [], R: [] };
    const rawSides = isObj(obj.sides) ? obj.sides : {};
    for (const side of ['L', 'R']) {
      const raw = Array.isArray(rawSides[side]) ? rawSides[side] : [];
      for (const id of raw) {
        if (typeof id !== 'string' || !wins[id]) continue;
        if (wins[id].where !== side) continue;
        if (sides[side].includes(id)) continue;
        sides[side].push(id);
      }
    }
    for (const id of Object.keys(wins)) {
      const win = wins[id];
      if (win.where === 'flat') continue;
      if (!sides[win.where].includes(id)) sides[win.where].push(id);
    }
    let top = fin(obj.top) ? obj.top : maxZ;
    if (top < maxZ) top = maxZ;
    let cleared = null;
    if (isObj(obj.cleared) && typeof obj.cleared.by === 'string' && wins[obj.cleared.by] && Array.isArray(obj.cleared.ids)) {
      const ids = obj.cleared.ids.filter((i, idx, arr) => typeof i === 'string' && wins[i] && arr.indexOf(i) === idx);
      if (ids.length) cleared = { by: obj.cleared.by, ids };
    }
    const full = typeof obj.full === 'string' && wins[obj.full] ? obj.full : null;
    return { wins, sides, top, cleared, full };
  }

  const api = {
    GAP,
    DOCK_WIDTH,
    DOCK_HEIGHT,
    SLOPE_MIN_SCALE,
    SLOPE_HEAD,
    SLOPE_MIN_WIDTH,
    sizeOf,
    sizeNow,
    slopeScale,
    carriedScale,
    layoutSlope,
    emptySlope,
    flatIds,
    openingSize,
    addWindow,
    bringWindow,
    minimise,
    sendWindow,
    shuntOthers,
    toggleMax,
    toggleFull,
    closeWindow,
    takeHalf,
    tileFlat,
    liftWindow,
    dropWindow,
    resizeWindow,
    stretchWindow,
    nextActive,
    validSlope,
  };
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.AirisSlope = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
