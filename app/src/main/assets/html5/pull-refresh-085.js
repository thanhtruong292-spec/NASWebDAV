/* Lucian UX/UI Prompt #085 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#085 */
(function () {
  var THRESHOLD = 62;
  var MAX_PULL = 96;
  var el = null;
  var icon = null;
  var label = null;
  var onRefreshCb = null;

  var tracking = false;
  var activePull = false;
  var refreshing = false;
  var crossed = false;
  var startX = 0;
  var startY = 0;
  var pullDist = 0;
  var finishTimer = null;

  function isViewSupported() {
    var dash = document.getElementById("view-dashboard");
    var files = document.getElementById("view-files");
    if (dash && !dash.classList.contains("hidden")) return "dashboard";
    if (files && !files.classList.contains("hidden")) return "files";
    return null;
  }

  function hasOverlayOpen() {
    if (document.querySelector(".ux-modal-backdrop:not(.hidden)")) return true;
    if (document.querySelector("dialog[open]")) return true;
    if (document.querySelector(".u429.is-open, .u408.is-open")) return true;
    return false;
  }

  function isIgnoredTarget(target) {
    if (!target || !target.closest) return false;
    return !!target.closest("#metricsCanvas, .chip-row, .u415-bc, .file-selection-check, input, textarea, select, [contenteditable]");
  }

  function ensureIndicator() {
    if (el) return;
    el = document.createElement("div");
    el.className = "u085-ptr";
    el.setAttribute("role", "status");
    el.setAttribute("aria-live", "polite");
    el.innerHTML =
      '<span class="u085-orb" aria-hidden="true">' +
        '<svg viewBox="0 0 24 24"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>' +
      '</span>' +
      '<span class="u085-lbl">Kéo để làm mới</span>';
    document.body.appendChild(el);
    icon = el.querySelector(".u085-orb svg");
    label = el.querySelector(".u085-lbl");
  }

  function resetIndicator() {
    if (!el) return;
    el.classList.remove("is-pulling", "is-ready", "is-loading");
    el.style.opacity = "";
    el.style.transform = "";
    if (icon) icon.style.transform = "";
    if (label) label.textContent = "Kéo để làm mới";
  }

  function finishRefresh() {
    if (finishTimer) {
      clearTimeout(finishTimer);
      finishTimer = null;
    }
    if (!refreshing) return;
    refreshing = false;
    resetIndicator();
  }

  function init() {
    ensureIndicator();

    document.addEventListener("touchstart", function (e) {
      if (refreshing || !e.touches || e.touches.length !== 1) return;
      if ((window.scrollY || document.documentElement.scrollTop || 0) > 1) return;
      if (!isViewSupported() || hasOverlayOpen() || isIgnoredTarget(e.target)) return;
      tracking = true;
      activePull = false;
      crossed = false;
      pullDist = 0;
      startX = e.touches[0].clientX;
      startY = e.touches[0].clientY;
    }, { passive: true });

    document.addEventListener("touchmove", function (e) {
      if (!tracking || refreshing || !e.touches || e.touches.length !== 1) return;
      if ((window.scrollY || document.documentElement.scrollTop || 0) > 1) {
        tracking = false;
        activePull = false;
        resetIndicator();
        return;
      }
      var dx = e.touches[0].clientX - startX;
      var dy = e.touches[0].clientY - startY;

      if (!activePull) {
        if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > 10) {
          tracking = false;
          return;
        }
        if (dy < 12) return;
        activePull = true;
        el.classList.add("is-pulling");
      }

      if (dy <= 0) {
        pullDist = 0;
        resetIndicator();
        return;
      }

      pullDist = Math.min(MAX_PULL, dy * 0.48);
      var ratio = Math.min(1, pullDist / THRESHOLD);
      var yOffset = -20 + pullDist * 0.56;
      var scale = 0.88 + ratio * 0.14;
      el.style.opacity = String(Math.min(1, ratio * 1.15));
      el.style.transform = "translate3d(-50%, " + yOffset.toFixed(1) + "px, 0) scale(" + scale.toFixed(3) + ")";
      if (icon) {
        icon.style.transform = "rotate(" + Math.round(ratio * 220) + "deg)";
      }
      var isReady = pullDist >= THRESHOLD;
      if (isReady !== crossed) {
        crossed = isReady;
        el.classList.toggle("is-ready", isReady);
        if (label) label.textContent = isReady ? "Thả để làm mới" : "Kéo để làm mới";
        if (isReady && navigator.vibrate) {
          try { navigator.vibrate(14); } catch (_) {}
        }
      }
    }, { passive: true });

    function onTouchEnd() {
      if (!tracking) return;
      tracking = false;
      if (!activePull) return;
      activePull = false;

      if (pullDist >= THRESHOLD) {
        var view = isViewSupported();
        refreshing = true;
        el.classList.remove("is-pulling", "is-ready");
        el.style.opacity = "";
        el.style.transform = "";
        if (icon) icon.style.transform = "";
        if (label) label.textContent = "Đang làm mới...";
        el.classList.add("is-loading");
        if (typeof onRefreshCb === "function" && view) {
          try { onRefreshCb(view); } catch (_) {}
        }
        if (finishTimer) clearTimeout(finishTimer);
        finishTimer = setTimeout(finishRefresh, 1500);
      } else {
        resetIndicator();
      }
      pullDist = 0;
      crossed = false;
    }

    document.addEventListener("touchend", onTouchEnd, { passive: true });
    document.addEventListener("touchcancel", onTouchEnd, { passive: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.NasPullRefresh = {
    onRefresh: function (cb) { onRefreshCb = cb; },
    done: function () {
      if (refreshing) {
        setTimeout(finishRefresh, 320);
      }
    }
  };
})();
