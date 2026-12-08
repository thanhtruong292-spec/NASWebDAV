/* Lucian UX/UI Prompt #308 & #258 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#308 */
(function () {
  var MAX_FLIP_ITEMS = 24;

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function isInViewport(rect, vh) {
    return rect.width > 0 && rect.height > 0 && rect.bottom >= -40 && rect.top <= vh + 40;
  }

  function capture(container) {
    if (!container || prefersReducedMotion()) return null;
    var nodes = container.querySelectorAll("[data-fidx]");
    if (!nodes.length) return null;
    var vh = window.innerHeight || 800;
    var rects = {};
    var count = 0;
    for (var i = 0; i < nodes.length && count < MAX_FLIP_ITEMS; i++) {
      var el = nodes[i];
      var rect = el.getBoundingClientRect();
      if (!isInViewport(rect, vh)) continue;
      var key = el.getAttribute("data-fidx");
      if (key !== null) {
        rects[key] = rect;
        count++;
      }
    }
    return count > 0 ? rects : null;
  }

  function play(container, snapshot) {
    if (!container || !snapshot || prefersReducedMotion()) return;
    var nodes = container.querySelectorAll("[data-fidx]");
    if (!nodes.length) return;
    var vh = window.innerHeight || 800;
    var animated = [];

    for (var i = 0; i < nodes.length && animated.length < MAX_FLIP_ITEMS; i++) {
      var el = nodes[i];
      var key = el.getAttribute("data-fidx");
      var oldRect = snapshot[key];
      if (!oldRect) continue;
      var newRect = el.getBoundingClientRect();
      if (!isInViewport(newRect, vh)) continue;
      var dx = oldRect.left - newRect.left;
      var dy = oldRect.top - newRect.top;
      var sx = oldRect.width / Math.max(1, newRect.width);
      var sy = oldRect.height / Math.max(1, newRect.height);
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(sx - 1) < 0.02 && Math.abs(sy - 1) < 0.02) {
        continue;
      }
      el.classList.add("u308-morphing");
      el.style.transition = "none";
      el.style.transform = "translate3d(" + dx.toFixed(1) + "px, " + dy.toFixed(1) + "px, 0) scale(" + sx.toFixed(3) + ", " + sy.toFixed(3) + ")";
      animated.push(el);
    }

    if (!animated.length) return;
    void container.offsetWidth;

    animated.forEach(function (el) {
      el.style.transition = "transform 0.28s cubic-bezier(0.22, 1, 0.36, 1)";
      el.style.transform = "";
    });

    window.setTimeout(function () {
      animated.forEach(function (el) {
        el.style.transition = "";
        el.style.transform = "";
        el.classList.remove("u308-morphing");
      });
    }, 320);
  }

  function bindImages(container) {
    if (!container) return;
    var imgs = container.querySelectorAll("img.u258-img");
    for (var i = 0; i < imgs.length; i++) {
      (function (img) {
        if (img.complete && img.naturalWidth > 0) {
          img.classList.add("is-loaded");
          return;
        }
        img.addEventListener("load", function () {
          img.classList.add("is-loaded");
        }, { once: true });
      })(imgs[i]);
    }
  }

  window.NasFilesMotion = {
    capture: capture,
    play: play,
    bindImages: bindImages
  };
})();
