/* AirisDrag: shell-carried drag for Airis OS apps.
   No bridge knowledge of its own: the app passes { call, framed }. */
(function (root) {
  'use strict';

  function noop() {}
  function cleanTypes(types) {
    if (!Array.isArray(types)) return [];
    var seen = {}, out = [];
    for (var i = 0; i < types.length; i++) {
      var t = types[i];
      if (typeof t === 'string' && t && !seen[t]) { seen[t] = true; out.push(t); }
    }
    return out;
  }
  function cleanData(data) {
    var out = {};
    if (!data || typeof data !== 'object' || Array.isArray(data)) return out;
    Object.keys(data).forEach(function (k) {
      if (typeof k === 'string' && k && typeof data[k] === 'string') out[k] = data[k];
    });
    return out;
  }

  function create(opts) {
    opts = opts || {};
    var call = typeof opts.call === 'function' ? opts.call : function () { return Promise.reject(new Error('no bridge')); };
    var framed = !!opts.framed;
    var handlers = {};
    var active = null;
    var lastPointer = { x: 0, y: 0 };
    var clickSuppressHandler = null, clickSuppressUntil = 0, clickSuppressTimer = 0;

    function trackPointer(ev) {
      if (!ev) return;
      if (typeof ev.clientX === 'number' && typeof ev.clientY === 'number') {
        lastPointer.x = ev.clientX;
        lastPointer.y = ev.clientY;
      }
    }
    try {
      document.addEventListener('pointerdown', trackPointer, true);
      document.addEventListener('pointermove', trackPointer, true);
    } catch (e) {}

    function removeClickSuppress() {
      if (clickSuppressHandler) {
        try { window.removeEventListener('click', clickSuppressHandler, true); } catch (e) {}
        clickSuppressHandler = null;
      }
      clearTimeout(clickSuppressTimer);
      clickSuppressTimer = 0;
    }
    function installClickSuppress() {
      if (!framed) return;
      clickSuppressUntil = Date.now() + 700;
      if (!clickSuppressHandler) {
        clickSuppressHandler = function (ev) {
          if (Date.now() <= clickSuppressUntil) {
            if (ev.preventDefault) ev.preventDefault();
            if (ev.stopPropagation) ev.stopPropagation();
            if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
          }
          removeClickSuppress();
        };
        try { window.addEventListener('click', clickSuppressHandler, true); } catch (e) {}
      }
      clearTimeout(clickSuppressTimer);
      clickSuppressTimer = setTimeout(removeClickSuppress, 900);
    }

    function eventPoint(ev) {
      if (ev && typeof ev.clientX === 'number' && typeof ev.clientY === 'number' &&
          (ev.clientX !== 0 || ev.clientY !== 0)) {
        return { x: ev.clientX, y: ev.clientY };
      }
      return { x: lastPointer.x, y: lastPointer.y };
    }

    function cleanupSource(drag) {
      if (!drag) return;
      if (drag.raf) {
        try { cancelAnimationFrame(drag.raf); } catch (e) {}
        drag.raf = 0;
      }
      if (drag.listenersAttached) {
        drag.listenersAttached = false;
        try { window.removeEventListener('pointermove', drag.onMove, true); } catch (e2) {}
        try { window.removeEventListener('pointerup', drag.onUp, true); } catch (e3) {}
        try { window.removeEventListener('pointercancel', drag.onCancel, true); } catch (e4) {}
        try { window.removeEventListener('keydown', drag.onKey, true); } catch (e5) {}
      }
      if (drag.onCleanup) {
        var fn = drag.onCleanup;
        drag.onCleanup = null;
        try { fn(); } catch (e6) {}
      }
    }

    function startDrag(made, point) {
      if (!framed || active) return null;
      if (!made || typeof made !== 'object') return null;
      var data = cleanData(made.data);
      var types = Object.keys(data);
      if (!types.length) return null;
      var pt = {
        x: point && typeof point.x === 'number' && isFinite(point.x) ? point.x : lastPointer.x,
        y: point && typeof point.y === 'number' && isFinite(point.y) ? point.y : lastPointer.y
      };
      var drag = {
        data: data,
        label: String(made.label == null ? '' : made.label),
        types: types,
        ready: false,
        ended: false,
        pendingPoint: null,
        pendingEnd: null,
        raf: 0,
        latest: { x: pt.x, y: pt.y },
        listenersAttached: false,
        onCleanup: null
      };
      active = drag;

      drag.onMove = function (ev) {
        if (active !== drag || drag.ended) return;
        if (typeof ev.clientX !== 'number' || typeof ev.clientY !== 'number') return;
        drag.latest = { x: ev.clientX, y: ev.clientY };
        if (!drag.ready) { drag.pendingPoint = { x: ev.clientX, y: ev.clientY }; return; }
        if (drag.raf) return;
        try {
          drag.raf = requestAnimationFrame(function () {
            drag.raf = 0;
            if (active !== drag || drag.ended || !drag.latest) return;
            call('drag.move', { x: drag.latest.x, y: drag.latest.y }).catch(noop);
          });
        } catch (e) {
          call('drag.move', { x: drag.latest.x, y: drag.latest.y }).catch(noop);
        }
      };
      drag.onUp = function (ev) {
        if (active !== drag || drag.ended) return;
        if (ev && ev.pointerType === 'mouse' && ev.button !== 0) return;
        finishSourceDrag(drag, true,
          ev && typeof ev.clientX === 'number' ? ev.clientX : drag.latest.x,
          ev && typeof ev.clientY === 'number' ? ev.clientY : drag.latest.y);
      };
      drag.onCancel = function () {
        if (active !== drag || drag.ended) return;
        finishSourceDrag(drag, false, drag.latest.x, drag.latest.y);
      };
      drag.onKey = function (ev) {
        if (!ev || active !== drag || drag.ended) return;
        if (ev.key === 'Escape') {
          if (ev.preventDefault) ev.preventDefault();
          finishSourceDrag(drag, false, drag.latest.x, drag.latest.y);
        }
      };
      drag.listenersAttached = true;
      try {
        window.addEventListener('pointermove', drag.onMove, true);
        window.addEventListener('pointerup', drag.onUp, true);
        window.addEventListener('pointercancel', drag.onCancel, true);
        window.addEventListener('keydown', drag.onKey, true);
      } catch (e) {}

      var p;
      try {
        p = call('drag.start', { data: data, label: drag.label, x: pt.x, y: pt.y });
      } catch (err) {
        p = Promise.reject(err);
      }
      Promise.resolve(p).then(function (ok) {
        if (ok === false) throw new Error('refused');
        if (active !== drag) return;
        drag.ready = true;
        if (drag.pendingPoint) {
          var q = drag.pendingPoint;
          drag.pendingPoint = null;
          call('drag.move', { x: q.x, y: q.y }).catch(noop);
        }
        if (drag.pendingEnd) {
          var end = drag.pendingEnd;
          drag.pendingEnd = null;
          call('drag.end', { x: end.x, y: end.y, drop: !!end.drop }).catch(noop);
          cleanupSource(drag);
          if (active === drag) active = null;
        } else if (drag.ended) {
          cleanupSource(drag);
          if (active === drag) active = null;
        }
      }).catch(function () {
        if (active === drag) {
          cleanupSource(drag);
          active = null;
        }
      });
      return drag;
    }

    function finishSourceDrag(drag, drop, x, y) {
      if (!drag || drag.ended) return;
      drag.ended = true;
      if (drop) installClickSuppress();
      cleanupSource(drag);
      if (!drag.ready) {
        drag.pendingEnd = { x: x, y: y, drop: !!drop };
        return;
      }
      call('drag.end', { x: x, y: y, drop: !!drop }).catch(noop);
      if (active === drag) active = null;
    }

    function accept(types) {
      if (!framed) return Promise.resolve(false);
      var list = cleanTypes(types);
      try {
        return Promise.resolve(call('drag.accept', { types: list })).catch(noop);
      } catch (e) {
        return Promise.resolve(false);
      }
    }

    function fromPointer(ev, el, make) {
      if (!framed || active) return;
      if (!ev || ev.button !== 0) return;
      if (!el) return;
      var target = ev.target;
      if (target && target !== el && target.closest) {
        var skip = target.closest('input,button,select,textarea,a');
        if (skip && skip !== el) return;
      }
      var startX = ev.clientX, startY = ev.clientY;
      var done = false;
      var body = document.body;
      var prevBody = body ? { us: body.style.userSelect, wus: body.style.webkitUserSelect } : null;
      var prevEl = el.style ? { us: el.style.userSelect, wus: el.style.webkitUserSelect } : null;
      var restored = false;
      function restoreSelect() {
        if (restored) return;
        restored = true;
        if (body && prevBody) {
          body.style.userSelect = prevBody.us || '';
          body.style.webkitUserSelect = prevBody.wus || '';
        }
        if (el.style && prevEl) {
          el.style.userSelect = prevEl.us || '';
          el.style.webkitUserSelect = prevEl.wus || '';
        }
      }
      if (body) {
        try { body.style.userSelect = 'none'; body.style.webkitUserSelect = 'none'; } catch (e) {}
      }
      if (el.style) {
        try { el.style.userSelect = 'none'; el.style.webkitUserSelect = 'none'; } catch (e2) {}
      }
      function cleanupPending(restore) {
        if (done) return;
        done = true;
        try { window.removeEventListener('pointermove', onMove, true); } catch (e3) {}
        try { window.removeEventListener('pointerup', onUp, true); } catch (e4) {}
        try { window.removeEventListener('pointercancel', onCancel, true); } catch (e5) {}
        if (restore !== false) restoreSelect();
      }
      function onMove(e) {
        if (done) return;
        if (active) { cleanupPending(); return; }
        var dx = e.clientX - startX, dy = e.clientY - startY;
        if (dx * dx + dy * dy < 25) return;
        var made = null;
        try { made = make ? make() : null; } catch (err) { made = null; }
        if (!made || !made.data) { cleanupPending(); return; }
        try {
          var sel = window.getSelection();
          if (sel && sel.removeAllRanges) sel.removeAllRanges();
        } catch (e6) {}
        var drag = startDrag(made, { x: e.clientX, y: e.clientY });
        if (drag) {
          installClickSuppress();
          drag.onCleanup = restoreSelect;
          cleanupPending(false);
        } else {
          cleanupPending();
        }
      }
      function onUp() { cleanupPending(); }
      function onCancel() { cleanupPending(); }
      try {
        window.addEventListener('pointermove', onMove, true);
        window.addEventListener('pointerup', onUp, true);
        window.addEventListener('pointercancel', onCancel, true);
      } catch (e7) {}
    }

    function fromNative(ev, make) {
      if (!framed || active) return;
      var made = null;
      try { made = make ? make() : null; } catch (e) { made = null; }
      if (!made || !made.data) return;
      if (ev && ev.preventDefault) ev.preventDefault();
      startDrag(made, eventPoint(ev));
    }

    function handle(msg) {
      if (!msg || typeof msg !== 'object') return false;
      if (msg.event && msg.event !== 'drag') return false;
      var phase = msg.phase;
      if (!phase) return false;
      if (phase === 'over') {
        if (handlers.over) handlers.over(msg.x, msg.y, cleanTypes(msg.types));
        return true;
      }
      if (phase === 'leave') {
        if (handlers.leave) handlers.leave();
        return true;
      }
      if (phase === 'drop') {
        if (active) {
          var cur = active;
          cur.ended = true;
          cleanupSource(cur);
          active = null;
        }
        var data = cleanData(msg.data);
        var get = function (mime) {
          return typeof data[mime] === 'string' ? data[mime] : '';
        };
        var meta = { from: msg.from == null ? '' : msg.from, self: !!msg.self };
        if (handlers.drop) handlers.drop(msg.x, msg.y, get, cleanTypes(msg.types), meta);
        return true;
      }
      if (phase === 'end') {
        if (active) {
          var d = active;
          d.ended = true;
          cleanupSource(d);
          active = null;
        }
        if (handlers.end) handlers.end(!!msg.dropped);
        return true;
      }
      return false;
    }

    function on(h) {
      handlers = h && typeof h === 'object' ? h : {};
    }

    return {
      accept: accept,
      fromPointer: fromPointer,
      fromNative: fromNative,
      handle: handle,
      on: on
    };
  }

  root.AirisDrag = { create: create };
})(typeof globalThis !== 'undefined' ? globalThis : this);
