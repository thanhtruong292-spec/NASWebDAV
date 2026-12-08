/* Lucian UX/UI Prompt #435 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#435 */
(function () {
  "use strict";

  var host = document.getElementById("uxToast");
  if (!host) return;

  var LIFETIME_MS = 4500;
  var UNDONE_MS = 2000;
  var MAX_ITEMS = 3;
  var items = [];
  var seq = 0;
  var hovered = false;
  var focused = false;
  var touchExpanded = false;
  var rafId = 0;
  var lastTick = 0;

  var checkSvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4.5 4.5L19 7"/></svg>';
  var replaySvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>';
  var closeSvg = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';

  function reducedMotion() {
    return window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }

  function isExpanded() {
    return items.length > 0 && (hovered || focused || (touchExpanded && items.length > 1));
  }

  function syncDepths() {
    if (!items.length) touchExpanded = false;
    host.classList.toggle("has-items", items.length > 0);
    host.classList.toggle("is-expanded", isExpanded());
    items.forEach(function (item, idx) {
      var depth = items.length - 1 - idx;
      item.el.style.setProperty("--u435-depth", String(depth));
      item.el.style.zIndex = String(idx + 1);
    });
  }

  function ensureLoop() {
    if (rafId || !items.length) return;
    lastTick = performance.now();
    rafId = requestAnimationFrame(tick);
  }

  function tick(now) {
    rafId = 0;
    if (!items.length) return;
    var dt = Math.min(100, Math.max(0, now - lastTick));
    lastTick = now;
    if (!isExpanded()) {
      var expired = [];
      items.forEach(function (item) {
        item.remaining = Math.max(0, item.remaining - dt);
        var p = item.duration > 0 ? item.remaining / item.duration : 0;
        item.fill.style.setProperty("--u435-p", p.toFixed(4));
        if (item.remaining <= 0) expired.push(item.id);
      });
      expired.forEach(function (id) { dismiss(id, 0); });
    }
    if (items.length) ensureLoop();
  }

  function removeItemNow(id) {
    var idx = items.findIndex(function (it) { return it.id === id; });
    if (idx < 0) return;
    var removed = items.splice(idx, 1)[0];
    if (removed.el.parentNode) removed.el.parentNode.removeChild(removed.el);
    syncDepths();
  }

  function dismiss(id, exitDir) {
    var item = items.find(function (it) { return it.id === id; });
    if (!item || item.leaving) return;
    item.leaving = true;
    if (reducedMotion()) {
      removeItemNow(id);
      return;
    }
    item.el.style.setProperty("--u435-exit-x", (exitDir ? exitDir * 120 : 0) + "px");
    item.el.classList.add("is-leaving");
    setTimeout(function () { removeItemNow(id); }, 170);
  }

  function undo(id) {
    var item = items.find(function (it) { return it.id === id; });
    if (!item || item.undone || typeof item.onUndo !== "function") return;
    var fn = item.onUndo;
    item.onUndo = null;
    try {
      fn();
    } catch (_) {
      return;
    }
    item.undone = true;
    item.duration = UNDONE_MS;
    item.remaining = UNDONE_MS;
    item.el.classList.add("is-undone");
    item.ico.innerHTML = replaySvg;
    item.msg.textContent = "Đã hoàn tác";
    if (item.undoBtn && item.undoBtn.parentNode) {
      item.undoBtn.parentNode.removeChild(item.undoBtn);
    }
    item.fill.style.setProperty("--u435-p", "1");
    ensureLoop();
  }

  function bindSwipe(item) {
    var startX = 0;
    var dx = 0;
    var dragging = false;
    var pointerId = null;

    item.el.addEventListener("pointerdown", function (e) {
      if (e.target.closest("button")) return;
      if (e.pointerType === "mouse" && e.button !== 0) return;
      startX = e.clientX;
      dx = 0;
      dragging = true;
      pointerId = e.pointerId;
    });
    item.el.addEventListener("pointermove", function (e) {
      if (!dragging || e.pointerId !== pointerId) return;
      dx = e.clientX - startX;
      if (Math.abs(dx) > 6) {
        item.el.classList.add("is-dragging");
        item.el.style.setProperty("--u435-dx", dx + "px");
      }
    });
    function finishGesture() {
      if (!dragging) return;
      dragging = false;
      item.el.classList.remove("is-dragging");
      if (Math.abs(dx) > 72) {
        dismiss(item.id, dx > 0 ? 1 : -1);
      } else {
        item.el.style.setProperty("--u435-dx", "0px");
        if (Math.abs(dx) < 6 && items.length > 1) {
          touchExpanded = !touchExpanded;
          syncDepths();
          ensureLoop();
        }
      }
      dx = 0;
    }
    item.el.addEventListener("pointerup", finishGesture);
    item.el.addEventListener("pointercancel", finishGesture);
  }

  function post(message, options) {
    var text = String(message == null ? "" : message).trim();
    if (!text) return null;
    var opts = options && typeof options === "object" ? options : {};
    var onUndo = typeof opts.onUndo === "function" ? opts.onUndo : null;

    while (items.length >= MAX_ITEMS) {
      removeItemNow(items[0].id);
    }

    var id = ++seq;
    var card = document.createElement("div");
    card.className = "u435-card" + (reducedMotion() ? "" : " is-entering");
    card.setAttribute("role", "status");

    var row = document.createElement("div");
    row.className = "u435-row";

    var ico = document.createElement("span");
    ico.className = "u435-ico";
    ico.innerHTML = checkSvg;

    var msg = document.createElement("span");
    msg.className = "u435-msg";
    msg.textContent = text;

    row.appendChild(ico);
    row.appendChild(msg);

    var undoBtn = null;
    if (onUndo) {
      undoBtn = document.createElement("button");
      undoBtn.type = "button";
      undoBtn.className = "u435-undo";
      undoBtn.textContent = opts.undoLabel || "Hoàn tác";
      undoBtn.addEventListener("click", function () { undo(id); });
      row.appendChild(undoBtn);
    }

    var closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "u435-close";
    closeBtn.setAttribute("aria-label", "Đóng thông báo");
    closeBtn.innerHTML = closeSvg;
    closeBtn.addEventListener("click", function () { dismiss(id, 0); });
    row.appendChild(closeBtn);

    var bar = document.createElement("div");
    bar.className = "u435-bar";
    var fill = document.createElement("div");
    fill.className = "u435-bar-fill";
    bar.appendChild(fill);

    card.appendChild(row);
    card.appendChild(bar);
    host.appendChild(card);

    var item = {
      id: id,
      el: card,
      ico: ico,
      msg: msg,
      undoBtn: undoBtn,
      fill: fill,
      onUndo: onUndo,
      undone: false,
      leaving: false,
      duration: LIFETIME_MS,
      remaining: LIFETIME_MS
    };
    bindSwipe(item);
    items.push(item);
    syncDepths();

    if (!reducedMotion()) {
      requestAnimationFrame(function () {
        card.classList.remove("is-entering");
      });
    }
    ensureLoop();
    return id;
  }

  host.addEventListener("pointerenter", function (e) {
    if (e.pointerType === "mouse") {
      hovered = true;
      syncDepths();
    }
  });
  host.addEventListener("pointerleave", function (e) {
    if (e.pointerType === "mouse") {
      hovered = false;
      syncDepths();
      ensureLoop();
    }
  });
  host.addEventListener("focusin", function () {
    focused = true;
    syncDepths();
  });
  host.addEventListener("focusout", function (e) {
    if (!e.relatedTarget || !host.contains(e.relatedTarget)) {
      focused = false;
      syncDepths();
      ensureLoop();
    }
  });
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && items.length && (hovered || focused || host.contains(document.activeElement))) {
      e.preventDefault();
      e.stopPropagation();
      dismiss(items[items.length - 1].id, 0);
    }
  });
  document.addEventListener("pointerdown", function (e) {
    if (touchExpanded && !host.contains(e.target)) {
      touchExpanded = false;
      syncDepths();
      ensureLoop();
    }
  });

  window.NasToastNotifications = {
    post: post,
    dismiss: function (id) { dismiss(id, 0); },
    clear: function () { items.slice().forEach(function (it) { removeItemNow(it.id); }); },
    count: function () { return items.length; }
  };
})();
