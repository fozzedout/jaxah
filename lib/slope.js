/**
 * The focus slope's rules, with no DOM in them: where each window is, what moves when another one
 * does, and how big each is drawn. Used on the wide desktop and, through `phonePlane`, on the
 * phone's portrait plane.
 *
 * The middle half of the pet's window is flat and holds windows at full size, as many as he likes.
 * The outer quarters fall away steeply: a window there is drawn smaller the further down it is, and
 * still works. Windows on a slope never overlap. The most recently attended window sits nearest the
 * flat and is the biggest; each older one is pushed further down the slope (outwards, deeper and
 * smaller by the slope curve), using its persisted `seen` recency. Different depths can sit beside
 * each other horizontally as well as stack vertically, and a window he dropped low is never pulled
 * back up above where he put it. Only when no arrangement fits at the minimum readable scale do the
 * least recently attended become icons at the edge. One window at a time can be full screen.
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
  /** Px of slope surface visible at each screen edge at rest on a phone. */
  // ?strip=N is an experiment override for trying strip widths.
  const STRIP = (() => {
    try {
      const raw = new URLSearchParams(root.location && root.location.search).get('strip');
      if (raw == null || !/^\d+$/.test(raw)) return 20;
      const n = Number(raw);
      return n >= 0 && n <= 120 ? n : 20;
    } catch (_) {
      return 20;
    }
  })();
  /** Px of each edge where the slope shows at rest on a phone: the strip plus one gap. */
  const PEEK = GAP + STRIP;
  /** Px from a phone screen edge where a carried item rolls the view. */
  const EDGE_ZONE = 56;
  /** How long the rocker holds after release before springing back. */
  const SNAP_HOLD_MS = 1200;
  /** Pan speed in px/s at full edge depth. */
  const ROLL_SPEED = 900;

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  /** Width of one slope: its own share when given, else the outer quarter of the screen. */
  const quarter = (d) => (d.slope > 0 ? d.slope : d.width / 4);
  /** Where a plane's lip sits: its slope width less its lip gap (one gap by default). */
  const lipOf = (d) => quarter(d) - (d.lipGap != null ? d.lipGap : GAP);
  /** Width of the flat middle, between the slopes and their gaps. */
  const flatWidth = (d) => d.width - 2 * quarter(d) - GAP;
  const flatHeight = (d) => d.height - GAP;
  const sizeOf = (r, d) => ({ width: r.w * flatWidth(d) - GAP, height: r.h * flatHeight(d) - GAP });
  /** The size a window is laid out at now: its own, or all there is. */
  const sizeNow = (s, id, d) => (s.full === id ? { ...d } : sizeOf(s.wins[id].r, d));

  /**
   * The phone plane: a screen-wide window onto a wider surface. Each slope is three quarters of the
   * screen; a side with something to show reserves `PEEK` (a slope strip plus a gap), an empty one
   * only `GAP`, so the flat grows towards it. The rocker pans the stage over it; `snapBackDue` says
   * when the view should spring back.
   */
  function phonePlane(screenW, height, sides) {
    const show = sides || { L: true, R: true };
    const slope = Math.round(screenW * 0.75);
    const peekL = show.L ? PEEK : GAP;
    const peekR = show.R ? PEEK : GAP;
    const centre = slope + GAP - peekL;
    const centreR = slope + GAP - peekR;
    const width = screenW + centre + centreR;
    const span = centre + centreR;
    return { width, height, slope, lipGap: 0, peek: peekL, peekL, peekR, screen: screenW, centre, centreR, span };
  }
  /** Which slopes have a window that lays out there (not only an edge icon). */
  function slopeOccupied(s) {
    return {
      L: s.sides.L.some((id) => s.wins[id] && s.wins[id].want > 0),
      R: s.sides.R.some((id) => s.wins[id] && s.wins[id].want > 0),
    };
  }
  /**
   * Every window parked on one side, in the order its edge strip lists them: most recently
   * attended first, the side's own newest-first order breaking a tie (the rule `layoutSlope` uses
   * to rank who sits nearest the flat). Edge icons are parked too, so they are listed.
   */
  function stripOrder(s, side) {
    return (s.sides[side] || []).filter((id) => s.wins[id])
      .map((id, i) => ({ id, i }))
      .sort((a, b) => ((s.wins[b.id].seen || 0) - (s.wins[a.id].seen || 0)) || (a.i - b.i))
      .map((x) => x.id);
  }
  /** Whether the rocker is off centre with nothing (gesture, drag or held pointer) keeping it there. */
  const snapBackDue = (t, busy) => Math.abs(t) > 0.0001 && !busy;
  /** Largest view offset for a plane: its span, or twice centre for the old shape. */
  const viewSpan = (plane) => (plane.span != null ? plane.span : plane.centre + (plane.centreR != null ? plane.centreR : plane.centre));
  /** View offset for a rocker position in [-1, 1]: -1 is 0, 0 is rest, +1 is span. */
  function rockerView(t, plane) {
    const v = clamp(t, -1, 1);
    const c = plane.centre;
    return v <= 0 ? c * (1 + v) : c + v * (viewSpan(plane) - c);
  }
  /** Rocker position for a view offset in px, clamped to [-1, 1]. */
  function viewToRocker(x, plane) {
    const c = plane.centre;
    if (x === c) return 0;
    if (x < c) return c > 0 ? clamp(x / c - 1, -1, 1) : -1;
    const right = viewSpan(plane) - c;
    return right > 0 ? clamp((x - c) / right, -1, 1) : 1;
  }
  /**
   * |t| below which a released rocker goes straight to centre: the thumb still covers the track's
   * centre point. 1 when the track is no wider than the thumb.
   */
  function rockerDeadZone(trackW, thumbW) {
    if (trackW <= thumbW) return 1;
    return clamp(thumbW / (trackW - thumbW), 0, 1);
  }
  /** How hard a carry near a screen edge rolls the view: -1 left, 0 middle, +1 right. */
  function edgeRoll(screenX, screenW, zone = EDGE_ZONE) {
    if (screenX <= 0) return -1;
    if (screenX >= screenW) return 1;
    if (screenX < zone) return screenX / zone - 1;
    if (screenX > screenW - zone) return 1 + (screenX - screenW) / zone;
    return 0;
  }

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
    const on = d.slope > 0 ? q : Math.min(d.width / 2, q + GAP / 2 + (r.w * flatWidth(d)) / 2);
    if (dist >= on - 1) return 1;
    const rest = against(lipOf(d), width, q);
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
        out[id] = { mode: 'flat', scale: 1, width: d.width, height: d.height, z: 17, x: d.width / 2, y: d.height / 2 };
        return;
      }
      const r = s.wins[id].r;
      out[id] = {
        mode: 'flat', scale: 1, ...sizeOf(r, d), z: 9 + i,
        x: q + GAP / 2 + (r.x + r.w / 2) * flatWidth(d),
        y: GAP / 2 + (r.y + r.h / 2) * flatHeight(d),
      };
    });
    const lip = lipOf(d);
    const foot = DOCK_WIDTH + 2 * GAP;
    const fitHigh = (height) => (d.height - 2 * GAP) / height;
    const MIN = SLOPE_MIN_SCALE;
    /** Each older window's rank depth is this share of the one above it, down the slope. */
    const DEEPEN = 0.8;
    const SAMPLES = 20;
    for (const side of ['L', 'R']) {
      const open = s.sides[side].filter((id) => id !== held && s.wins[id].want > 0);
      // Most recently attended first; the side's own newest-first order breaks a tie.
      const order = open.map((id, i) => ({ id, i }))
        .sort((a, b) => ((s.wins[b.id].seen || 0) - (s.wins[a.id].seen || 0)) || (a.i - b.i))
        .map((x) => x.id);
      const specs = [];
      let prevRaw = null;
      for (const id of order) {
        const win = s.wins[id];
        const { width, height } = sizeOf(win.r, d);
        const fit = fitHigh(height);
        const lo = foot + (MIN * width) / 2;
        const fits = fit >= MIN && lo <= lip - (MIN * width) / 2 + 1e-7;
        const dropDist = clamp(win.want * q, 0, q);
        const hiAbs = Math.max(lo, Math.min(dropDist, lip - (MIN * width) / 2));
        let raw = Math.min(hiAbs, against(lip, width, q));
        if (prevRaw != null) raw = Math.min(raw, prevRaw * DEEPEN);
        const maxScale = raw >= lo - 1e-9 ? Math.max(MIN, Math.min(slopeScale(raw, q), fit)) : MIN;
        specs.push({
          id, width, height, fit, lo, hiAbs, raw, maxScale,
          aim: clamp(win.v * d.height, GAP, d.height - GAP), ok: fits,
        });
        prevRaw = raw;
      }
      const ordersFor = new Map();
      const orders = (n) => {
        let list = ordersFor.get(n);
        if (!list) {
          const idxs = specs.slice(0, n).map((_, i) => i);
          list = [
            idxs,
            idxs.slice().reverse(),
            idxs.slice().sort((a, b) => specs[b].width * specs[b].height - specs[a].width * specs[a].height),
            idxs.slice().sort((a, b) => specs[a].lo - specs[b].lo),
          ];
          ordersFor.set(n, list);
        }
        return list;
      };
      const packWith = (c, idxs) => {
        const placed = [];
        let ok = true;
        for (const idx of idxs) {
          const sp = specs[idx];
          if (!sp.ok) { ok = false; break; }
          const target = MIN + c * (sp.maxScale - MIN);
          const maxDist = Math.min(sp.hiAbs, Math.max(sp.lo, sp.raw));
          const cands = [sp.lo, maxDist];
          if (maxDist > sp.lo) for (let i = 1; i < SAMPLES; i++) cands.push(sp.lo + ((maxDist - sp.lo) * i) / SAMPLES);
          let best = null, bestScore = Infinity;
          for (const dist of cands) {
            const sMaxOuter = ((dist - foot) * 2) / sp.width;
            const sMaxInner = ((lip - dist) * 2) / sp.width;
            const scale = Math.max(MIN, Math.min(target, slopeScale(dist, q), sp.fit, sMaxOuter, sMaxInner));
            if (scale < MIN - 1e-9) continue;
            const w = scale * sp.width, h = scale * sp.height;
            const x0 = dist - w / 2, x1 = dist + w / 2;
            if (x0 < foot - 1e-7 || x1 > lip + 1e-7) continue;
            const yMin = GAP + h / 2, yMax = d.height - GAP - h / 2;
            if (yMin > yMax + 1e-7) continue;
            let segs = [[yMin, yMax]];
            for (const p of placed) {
              if (!(x0 < p.x1 + GAP && p.x0 < x1 + GAP)) continue;
              const a = p.y - p.h / 2 - h / 2 - GAP;
              const b = p.y + p.h / 2 + h / 2 + GAP;
              const next = [];
              for (const seg of segs) {
                const s0 = seg[0], s1 = seg[1];
                if (b <= s0 || a >= s1) { next.push(seg); continue; }
                if (a > s0) next.push([s0, a]);
                if (b < s1) next.push([b, s1]);
              }
              segs = next;
            }
            if (!segs.length) continue;
            let y = 0, yErr = Infinity;
            for (const seg of segs) {
              const yy = clamp(sp.aim, seg[0], seg[1]), dd = Math.abs(yy - sp.aim);
              if (dd < yErr) { yErr = dd; y = yy; }
            }
            const score = (target - scale) * 100 + (Math.abs(dist - maxDist) / q) * 0.5 + (yErr / d.height);
            if (score < bestScore - 1e-9) {
              bestScore = score;
              best = { id: sp.id, dist, scale, width: sp.width, height: sp.height, w, h, x0, x1, y, target };
            }
          }
          if (!best) { ok = false; break; }
          placed.push(best);
        }
        if (!ok || placed.some((p) => p.scale < p.target - 1e-6)) return null;
        return placed;
      };
      const pack = (n, c) => {
        for (const idxs of orders(n)) {
          const res = packWith(c, idxs);
          if (res) return res;
        }
        return null;
      };
      let n = specs.length;
      let packed = [];
      while (n > 0) {
        if (!pack(n, 0)) { n--; continue; }
        const full = pack(n, 1);
        if (full) { packed = full; break; }
        let lo = 0, hi = 1;
        let best = pack(n, 0);
        for (let i = 0; i < 8; i++) {
          const mid = (lo + hi) / 2;
          const p = pack(n, mid);
          if (p) { best = p; lo = mid; } else hi = mid;
        }
        packed = best;
        break;
      }
      if (d.lipGap === 0 && packed.length) {
        let nearest = null;
        for (const id of order) {
          nearest = packed.find((p) => p.id === id) || null;
          if (nearest) break;
        }
        const delta = nearest ? lip - nearest.x1 : 0;
        if (nearest && delta > 0) {
          const others = packed.filter((p) => p !== nearest);
          const blocksAt = (s, p) => Math.abs(nearest.y - p.y) < (nearest.h + p.h) / 2 + GAP &&
            nearest.x0 + s < p.x1 + GAP && p.x0 < nearest.x1 + s + GAP;
          const clear = (s) => !others.some((p) => blocksAt(s, p));
          let slide = delta;
          if (!clear(slide)) {
            // Safe slides end at the near edge (minus GAP) of a window in the way.
            const edges = others
              .filter((p) => Math.abs(nearest.y - p.y) < (nearest.h + p.h) / 2 + GAP)
              .map((p) => p.x0 - nearest.x1 - GAP)
              .filter((s) => s > 0 && s < delta)
              .sort((a, b) => b - a);
            slide = 0;
            for (const s of edges) if (clear(s)) { slide = s; break; }
          }
          if (slide > 0) {
            nearest.dist += slide;
            nearest.x0 += slide;
            nearest.x1 += slide;
          }
        }
      }
      const kept = new Set(packed.map((p) => p.id));
      const byY = packed.slice().sort((a, b) => a.y - b.y);
      byY.forEach((p, i) => {
        out[p.id] = {
          mode: 'slope', scale: p.scale, width: p.width, height: p.height, z: i,
          x: side === 'L' ? p.dist : d.width - p.dist, y: p.y,
        };
      });
      const icons = s.sides[side].filter((id) => id !== held && !kept.has(id));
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
  const emptySlope = () => ({ wins: {}, sides: { L: [], R: [] }, top: 0, seenTop: 0, cleared: null, full: null });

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
  /** Record attention to a window: the monotonic counter only ever grows, so saved states keep rank. */
  const noteSeen = (n, id) => {
    const win = n.wins[id];
    if (win) win.seen = (n.seenTop || 0) + 1, n.seenTop = win.seen;
  };
  /** Give a window attention; the same state when it is not open. */
  const seeWindow = (s, id) => {
    if (!s.wins[id]) return s;
    return change(s, (n) => noteSeen(n, id));
  };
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
      n.wins[id] = { r: { x: (1 - size.w) / 2, y: (1 - size.h) / 2, ...size }, was: null, where: 'flat', z: 0, v: 0.5, want: 1, side: 'L', pinned, seen: 0 };
      noteSeen(n, id);
      if (where === 'flat') toFlat(n, id);
      else if (pinned) toSlope(n, id, 'L', 0);
      else if (where === 'icon') toSlope(n, id, 'R', 0);
      else toSlope(n, id);
    });
  }
  const bringWindow = (s, id) => change(s, (n) => { toFlat(n, id); noteSeen(n, id); });
  /** Down to its icon, on the side it was last on. */
  const minimise = (s, id) => change(s, (n) => { toSlope(n, id, n.wins[id].side, 0); noteSeen(n, id); });
  const sendWindow = (s, id, side, want = 1) => change(s, (n) => { toSlope(n, id, side, want); noteSeen(n, id); });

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
    noteSeen(n, id);
  });
  /** Maximise clears the flat and fills it; again puts its size back. What it sent down the slopes stays there (Paul, 17 Dec 2026). */
  const toggleMax = (s, id) => change(s, (n) => {
    noteSeen(n, id);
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
    noteSeen(n, id);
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
    noteSeen(n, id);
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
    noteSeen(n, id);
    const win = n.wins[id];
    n.full = null;
    if (win.was) { win.r = win.was; win.was = null; }
    toFlat(n, id);
  });
  /**
   * On a phone, bring `id` to the flat as the only window there. Other flat windows slide to the
   * slopes, towards `displacedSide` when given, and full/cleared state is forgotten.
   */
  function phoneFocus(s, id, displacedSide) {
    return change(s, (n) => {
      if (!n.wins[id]) return;
      noteSeen(n, id);
      n.full = null;
      n.cleared = null;
      for (const other of flatIds(n)) {
        if (other !== id) toSlope(n, other, displacedSide, 1);
      }
      n.wins[id].r = { x: 0, y: 0, w: 1, h: 1 };
      n.wins[id].was = null;
      toFlat(n, id);
    });
  }

  /** Put down with its middle at x, y. */
  function dropWindow(s, id, x, y, d, asIcon) {
    const q = quarter(d);
    const r = s.wins[id].r;
    const dist = Math.min(x, d.width - x);
    const lip = slopeScale(against(lipOf(d), sizeOf(r, d).width, q), q);
    if (!asIcon && carriedScale(x, r, d) >= (1 + lip) / 2) {
      return change(s, (n) => {
        noteSeen(n, id);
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
      noteSeen(n, id);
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
      noteSeen(n, id);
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
    // The most recently attended window on either slope; when a slope empties, its highest.
    const open = [...s.sides.L, ...s.sides.R].filter((id) => placed[id] && placed[id].mode === 'slope');
    return open.sort((a, b) => ((s.wins[b].seen || 0) - (s.wins[a].seen || 0)) || (placed[a].y - placed[b].y))[0] || null;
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
    let maxZ = 0, maxSeen = 0, missingSeen = false;
    for (const id of Object.keys(rawWins)) {
      const raw = rawWins[id];
      if (!isObj(raw)) continue;
      const r = rect(raw.r);
      if (!r) continue;
      const where = raw.where === 'L' || raw.where === 'R' ? raw.where : 'flat';
      const side = where === 'L' || where === 'R' ? where : raw.side === 'R' ? 'R' : 'L';
      const z = fin(raw.z) ? raw.z : 0;
      if (z > maxZ) maxZ = z;
      const seen = fin(raw.seen) ? Math.max(0, raw.seen) : null;
      if (seen === null) missingSeen = true;
      else if (seen > maxSeen) maxSeen = seen;
      wins[id] = {
        r,
        was: rect(raw.was),
        where,
        z,
        v: fin(raw.v) ? clamp(raw.v, 0, 1) : 0.5,
        want: fin(raw.want) ? clamp(raw.want, 0, 1) : 1,
        side,
        pinned: raw.pinned === true,
        seen: seen === null ? 0 : seen,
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
    if (missingSeen) {
      // Saved before attention ranked the slope: keep its own order (oldest first, newest last).
      const ids = Object.keys(wins);
      const flats = ids.filter((id) => wins[id].where === 'flat').sort((a, b) => wins[a].z - wins[b].z);
      const ordered = flats.slice();
      for (const side of ['L', 'R']) for (let i = sides[side].length - 1; i >= 0; i--) ordered.push(sides[side][i]);
      for (const id of ids) if (!ordered.includes(id)) ordered.push(id);
      let seq = 0;
      for (const id of ordered) { wins[id].seen = ++seq; if (seq > maxSeen) maxSeen = seq; }
    }
    let seenTop = fin(obj.seenTop) ? Math.max(0, obj.seenTop) : maxSeen;
    if (seenTop < maxSeen) seenTop = maxSeen;
    let cleared = null;
    if (isObj(obj.cleared) && typeof obj.cleared.by === 'string' && wins[obj.cleared.by] && Array.isArray(obj.cleared.ids)) {
      const ids = obj.cleared.ids.filter((i, idx, arr) => typeof i === 'string' && wins[i] && arr.indexOf(i) === idx);
      if (ids.length) cleared = { by: obj.cleared.by, ids };
    }
    const full = typeof obj.full === 'string' && wins[obj.full] ? obj.full : null;
    return { wins, sides, top, seenTop, cleared, full };
  }

  const api = {
    GAP,
    DOCK_WIDTH,
    DOCK_HEIGHT,
    SLOPE_MIN_SCALE,
    SLOPE_HEAD,
    SLOPE_MIN_WIDTH,
    STRIP,
    PEEK,
    EDGE_ZONE,
    SNAP_HOLD_MS,
    ROLL_SPEED,
    snapBackDue,
    quarter,
    flatWidth,
    phonePlane,
    slopeOccupied,
    stripOrder,
    rockerView,
    viewToRocker,
    rockerDeadZone,
    edgeRoll,
    phoneFocus,
    sizeOf,
    sizeNow,
    slopeScale,
    carriedScale,
    layoutSlope,
    seeWindow,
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
