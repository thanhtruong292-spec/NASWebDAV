/* Lucian UX/UI Prompt #017 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#017 */
(function () {
  var items = [];

  function syncItem(entry, withTilt) {
    var input = entry.input;
    var min = Number(input.min || 0);
    var max = Number(input.max || 100);
    var val = Number(input.value || min);
    var span = Math.max(1, max - min);
    var ratio = Math.max(0, Math.min(1, (val - min) / span));
    entry.wrap.style.setProperty("--u017-ratio", ratio.toFixed(4));
    entry.wrap.style.setProperty("--u017-pct", (ratio * 100).toFixed(2) + "%");
    entry.bubble.textContent = val + entry.unit;

    if (withTilt && !(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) {
      var delta = val - entry.lastVal;
      if (delta !== 0) {
        var deg = Math.max(-18, Math.min(18, delta * 5.5));
        entry.wrap.style.setProperty("--u017-tilt", deg.toFixed(1) + "deg");
        clearTimeout(entry.tiltTimer);
        entry.tiltTimer = setTimeout(function () {
          entry.wrap.style.setProperty("--u017-tilt", "0deg");
        }, 130);
      }
    }
    entry.lastVal = val;
  }

  function enhanceSlider(input) {
    if (!input || input.getAttribute("data-u017-ready") === "1") return;
    input.setAttribute("data-u017-ready", "1");
    var unit = input.getAttribute("data-u017-unit") || "°C";
    var variant = input.getAttribute("data-u017-variant") || "";

    var wrap = document.createElement("div");
    wrap.className = "u017-wrap" + (variant === "green" ? " is-green" : "");

    var bubble = document.createElement("span");
    bubble.className = "u017-bubble";
    bubble.setAttribute("aria-hidden", "true");

    var track = document.createElement("div");
    track.className = "u017-track";
    track.setAttribute("aria-hidden", "true");
    var fill = document.createElement("div");
    fill.className = "u017-fill";
    track.appendChild(fill);

    input.parentNode.insertBefore(wrap, input);
    wrap.appendChild(bubble);
    wrap.appendChild(track);
    wrap.appendChild(input);

    var entry = {
      input: input,
      wrap: wrap,
      bubble: bubble,
      unit: unit,
      lastVal: Number(input.value || 0),
      tiltTimer: null
    };
    items.push(entry);
    syncItem(entry, false);

    function startDrag() {
      entry.lastVal = Number(input.value || 0);
      wrap.classList.add("is-dragging");
      syncItem(entry, false);
    }

    function endDrag() {
      wrap.classList.remove("is-dragging");
      clearTimeout(entry.tiltTimer);
      wrap.style.setProperty("--u017-tilt", "0deg");
    }

    input.addEventListener("pointerdown", startDrag, { passive: true });
    input.addEventListener("touchstart", startDrag, { passive: true });
    window.addEventListener("pointerup", endDrag, { passive: true });
    window.addEventListener("touchend", endDrag, { passive: true });
    window.addEventListener("touchcancel", endDrag, { passive: true });

    input.addEventListener("input", function () {
      // Sync all sliders because fanOnSlider & fanOffSlider push each other's bounds
      items.forEach(function (it) {
        syncItem(it, it === entry);
      });
    });
    input.addEventListener("change", function () {
      items.forEach(function (it) { syncItem(it, false); });
    });
  }

  function syncAll() {
    items.forEach(function (it) { syncItem(it, false); });
  }

  function init() {
    document.querySelectorAll("input[type='range'][data-u017]").forEach(enhanceSlider);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.NasSlider017 = {
    sync: syncAll
  };
})();
