/* AirisCarry: shell-carried drags of text selections and links from any framed
   app, so a native HTML5 drag does not die at the frame edge.
   Self-contained: no bridge implementation of its own, just window.postMessage
   with string request ids that can never collide with an app's numeric ids.
   window.AirisCarry = { install(parentWindow, targetOrigin), open() } */
(function (root) {
  'use strict';

  var parentWin = null;
  var targetOrigin = '*';
  var zoneOpen = false;
  var seq = 0;
  var pending = {};
  var active = null;
  var lastPointer = { x: 0, y: 0 };
  var clickHandler = null, clickSuppressUntil = 0, clickSuppressTimer = 0;
  var CALL_TIMEOUT = 8000;

  function noop() {}

  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function call(op, args) {
    if (!parentWin) return Promise.reject(new Error('no parent window'));
    var id = 'airis-carry:' + (++seq);
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        if (!pending[id]) return;
        delete pending[id];
        reject(new Error('timed out'));
      }, CALL_TIMEOUT);
      pending[id] = { resolve: resolve, reject: reject, timer: timer };
      try {
        parentWin.postMessage({ airis: 1, id: id, op: op, args: args || {} }, targetOrigin);
      } catch (e) {
        clearTimeout(timer);
        delete pending[id];
        reject(e);
      }
    });
  }

  function onMessage(e) {
    if (!e || e.source !== parentWin) return;
    if (targetOrigin && targetOrigin !== '*' && e.origin !== targetOrigin) return;
    var d = e.data;
    if (!d || d.airis !== 1) return;
    if (d.event === 'dragzone') { zoneOpen = !!d.open; return; }
    if (d.event === 'drag') {
      if (d.phase === 'end' && active) finishActive(null, false, !!d.dropped);
      return;
    }
    if (typeof d.re !== 'string' || d.re.indexOf('airis-carry:') !== 0) return;
    var p = pending[d.re];
    if (!p) return;
    delete pending[d.re];
    clearTimeout(p.timer);
    if (d.ok) p.resolve(d.value);
    else p.reject(new Error(d.error || 'bridge error'));
  }

  function trackPointer(ev) {
    if (!ev) return;
    if (typeof ev.clientX === 'number' && typeof ev.clientY === 'number') {
      lastPointer.x = ev.clientX;
      lastPointer.y = ev.clientY;
    }
  }

  function eventPoint(ev) {
    if (ev && typeof ev.clientX === 'number' && typeof ev.clientY === 'number' &&
        (ev.clientX !== 0 || ev.clientY !== 0)) {
      return { x: ev.clientX, y: ev.clientY };
    }
    return { x: lastPointer.x, y: lastPointer.y };
  }

  function removeClickSuppress() {
    if (clickHandler) {
      try { window.removeEventListener('click', clickHandler, true); } catch (e) {}
      clickHandler = null;
    }
    clearTimeout(clickSuppressTimer);
    clickSuppressTimer = 0;
  }
  function installClickSuppress() {
    clickSuppressUntil = Date.now() + 700;
    if (!clickHandler) {
      clickHandler = function (ev) {
        if (Date.now() <= clickSuppressUntil) {
          if (ev.preventDefault) ev.preventDefault();
          if (ev.stopPropagation) ev.stopPropagation();
          if (ev.stopImmediatePropagation) ev.stopImmediatePropagation();
        }
        removeClickSuppress();
      };
      try { window.addEventListener('click', clickHandler, true); } catch (e) {}
    }
    clearTimeout(clickSuppressTimer);
    clickSuppressTimer = setTimeout(removeClickSuppress, 900);
  }

  function removeDragListeners(drag) {
    if (!drag || !drag.listenersAttached) return;
    drag.listenersAttached = false;
    try { window.removeEventListener('pointermove', drag.onMove, true); } catch (e) {}
    try { window.removeEventListener('pointerup', drag.onUp, true); } catch (e2) {}
    try { window.removeEventListener('pointercancel', drag.onCancel, true); } catch (e3) {}
    try { window.removeEventListener('keydown', drag.onKey, true); } catch (e4) {}
  }

  function cleanup(drag) {
    if (!drag) return;
    if (drag.raf) {
      try { cancelAnimationFrame(drag.raf); } catch (e) {}
      drag.raf = 0;
    }
    removeDragListeners(drag);
  }

  /* finishActive: point null means the shell already ended it (drag end event). */
  function finishActive(point, drop, droppedByShell) {
    var drag = active;
    if (!drag) return;
    if (point === null) {
      drag.ended = true;
      cleanup(drag);
      active = null;
      if (droppedByShell) installClickSuppress();
      return;
    }
    if (drag.ended) return;
    drag.ended = true;
    if (drop) installClickSuppress();
    cleanup(drag);
    if (!drag.ready) {
      drag.pendingEnd = { x: point.x, y: point.y, drop: !!drop };
      return;
    }
    call('drag.end', { x: point.x, y: point.y, drop: !!drop }).catch(noop);
    if (active === drag) active = null;
  }

  function startCarry(made, point) {
    if (active) return null;
    var drag = {
      data: made.data,
      label: String(made.label == null ? '' : made.label),
      ready: false,
      ended: false,
      pendingPoint: null,
      pendingEnd: null,
      raf: 0,
      latest: { x: point.x, y: point.y },
      listenersAttached: false,
      onMove: null, onUp: null, onCancel: null, onKey: null
    };
    active = drag;
    drag.onMove = function (ev) {
      if (active !== drag || drag.ended) return;
      if (!ev || typeof ev.clientX !== 'number' || typeof ev.clientY !== 'number') return;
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
      var x = ev && typeof ev.clientX === 'number' ? ev.clientX : drag.latest.x;
      var y = ev && typeof ev.clientY === 'number' ? ev.clientY : drag.latest.y;
      finishActive({ x: x, y: y }, true);
    };
    drag.onCancel = function () {
      if (active !== drag || drag.ended) return;
      finishActive({ x: drag.latest.x, y: drag.latest.y }, false);
    };
    drag.onKey = function (ev) {
      if (!ev || active !== drag || drag.ended) return;
      if (ev.key === 'Escape') {
        if (ev.preventDefault) ev.preventDefault();
        finishActive({ x: drag.latest.x, y: drag.latest.y }, false);
      }
    };
    drag.listenersAttached = true;
    try {
      window.addEventListener('pointermove', drag.onMove, true);
      window.addEventListener('pointerup', drag.onUp, true);
      window.addEventListener('pointercancel', drag.onCancel, true);
      window.addEventListener('keydown', drag.onKey, true);
    } catch (e) {}
    call('drag.start', { data: drag.data, label: drag.label, x: point.x, y: point.y }).then(function (ok) {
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
        cleanup(drag);
        if (active === drag) active = null;
      } else if (drag.ended) {
        cleanup(drag);
        if (active === drag) active = null;
      }
    }).catch(function () {
      if (active === drag) {
        cleanup(drag);
        active = null;
      }
    });
    return drag;
  }

  /* What the human is dragging: a text selection (document or input/textarea)
     or a link (including an image inside a link). A link drag carries the link
     unless the link is inside the current selection (then the selection wins).
     Elements the app made draggable itself and defaultPrevented drags are left alone. */
  function makeDrag(ev) {
    var target = ev && ev.target;
    if (target && target.nodeType === 3) target = target.parentElement;
    if (!target) return null;
    if (target.closest && target.closest('[draggable="true"]')) return null;

    var sel = null;
    try { sel = window.getSelection ? window.getSelection() : null; } catch (err2) {}

    var a = target.closest ? target.closest('a[href]') : null;
    if (a) {
      var linkInSelection = false;
      try {
        linkInSelection = !!(sel && sel.rangeCount > 0 && !sel.isCollapsed &&
          sel.containsNode && sel.containsNode(a, true));
      } catch (errLink) { linkInSelection = false; }
      if (!linkInSelection) {
        var url = '';
        try { url = String(a.href || ''); } catch (err5) { url = ''; }
        if (!url) {
          try { url = String(a.getAttribute('href') || ''); } catch (err6) { url = ''; }
        }
        if (url) {
          var txt = String(a.textContent || '').replace(/\s+/g, ' ').trim();
          if (!txt) {
            var img = null;
            try { img = a.querySelector('img[alt]'); } catch (err7) { img = null; }
            if (img) txt = String(img.getAttribute('alt') || '').trim();
          }
          if (!txt) txt = url;
          return {
            data: {
              'text/uri-list': url,
              'text/plain': url,
              'text/html': '<a href="' + escapeHtml(url) + '">' + escapeHtml(txt) + '</a>'
            },
            label: txt.slice(0, 40)
          };
        }
      }
    }

    if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') {
      try {
        var s = target.selectionStart, e = target.selectionEnd;
        if (typeof s === 'number' && typeof e === 'number' && e > s) {
          var ftext = String(target.value).slice(s, e);
          if (ftext && ftext.trim()) {
            return {
              data: {
                'text/plain': ftext,
                'text/html': escapeHtml(ftext).replace(/\r?\n/g, '<br>'),
                'application/x-airis-origin': JSON.stringify({ type: 'app' })
              },
              label: ftext.replace(/\s+/g, ' ').trim().slice(0, 40)
            };
          }
        }
      } catch (err) {}
    }

    if (sel && sel.rangeCount > 0 && !sel.isCollapsed) {
      var stext = '';
      try { stext = sel.toString(); } catch (err3) { stext = ''; }
      if (stext && stext.trim()) {
        var html = '';
        try {
          var range = sel.getRangeAt(0);
          var div = document.createElement('div');
          div.appendChild(range.cloneContents());
          html = div.innerHTML;
        } catch (err4) { html = ''; }
        if (!html) html = escapeHtml(stext).replace(/\r?\n/g, '<br>');
        return {
          data: {
            'text/plain': stext,
            'text/html': html,
            'application/x-airis-origin': JSON.stringify({ type: 'app' })
          },
          label: stext.replace(/\s+/g, ' ').trim().slice(0, 40)
        };
      }
    }

    return null;
  }

  function onDragStart(ev) {
    if (!zoneOpen || !ev || ev.defaultPrevented || active) return;
    var made = null;
    try { made = makeDrag(ev); } catch (e) { made = null; }
    if (!made || !made.data) return;
    if (ev.preventDefault) ev.preventDefault();
    startCarry(made, eventPoint(ev));
  }

  function install(parentWindow, origin) {
    if (!parentWindow || typeof parentWindow.postMessage !== 'function') return;
    parentWin = parentWindow;
    targetOrigin = typeof origin === 'string' && origin ? origin : '*';
    pending = {};
    zoneOpen = false;
    active = null;
    try { window.removeEventListener('message', onMessage, false); } catch (e) {}
    try { window.removeEventListener('dragstart', onDragStart, false); } catch (e2) {}
    try { window.removeEventListener('pointerdown', trackPointer, true); } catch (e3) {}
    try { window.removeEventListener('pointermove', trackPointer, true); } catch (e4) {}
    window.addEventListener('message', onMessage, false);
    window.addEventListener('dragstart', onDragStart, false);
    window.addEventListener('pointerdown', trackPointer, true);
    window.addEventListener('pointermove', trackPointer, true);
    call('drag.zone', {}).then(function (v) {
      zoneOpen = !!(v && v.open);
    }, noop);
  }

  function open() { return !!zoneOpen; }

  root.AirisCarry = { install: install, open: open };

  // Link apps self-install only when framed; the code-app runner loads this
  // with data-airis-manual and calls install(parent, shell) after document.open.
  var manual = false;
  try {
    var cs = document.currentScript;
    if (cs && cs.hasAttribute && cs.hasAttribute('data-airis-manual')) manual = true;
  } catch (e) {}
  if (!manual) {
    try { if (/\/run(?:\.html)?\/?$/.test(location.pathname)) manual = true; } catch (e2) {}
  }
  if (!manual && window.parent && window.parent !== window) {
    var origin = '';
    try { origin = new URL(location.href).origin; } catch (e3) { origin = ''; }
    if (origin && origin !== 'null') install(window.parent, origin);
  }
})(typeof globalThis !== 'undefined' ? globalThis : this);
