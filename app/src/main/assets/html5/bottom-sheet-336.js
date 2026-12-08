/* Lucian UX/UI Prompt #336 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#336 */
(function () {
  var SHEET_IDS = ["fileActionModal", "toolboxModal"];
  var DETENTS = ["peek", "half", "full"];

  function closeSheet(backdrop) {
    backdrop.style.removeProperty("opacity");
    var panel = backdrop.querySelector(".ux-modal");
    if (panel) panel.style.removeProperty("--u336-drag-y");
    var closeBtn = backdrop.querySelector("#modalCancelBtn, #toolboxCloseBtn");
    if (closeBtn) closeBtn.click();
    else backdrop.classList.add("hidden");
  }

  function setDetent(backdrop, detent) {
    if (DETENTS.indexOf(detent) < 0) detent = "half";
    backdrop.setAttribute("data-detent", detent);
  }

  function enhanceSheet(backdrop) {
    if (!backdrop || backdrop.getAttribute("data-u336-ready") === "1") return;
    var panel = backdrop.querySelector(".ux-modal");
    if (!panel) return;
    backdrop.setAttribute("data-u336-ready", "1");
    backdrop.classList.add("u336-sheet");
    setDetent(backdrop, "half");

    var grabber = document.createElement("div");
    grabber.className = "u336-grabber";
    grabber.setAttribute("role", "button");
    grabber.tabIndex = 0;
    grabber.setAttribute("aria-label", "Kéo đổi kích thước hoặc đóng bảng");
    grabber.innerHTML = '<span class="u336-pill" aria-hidden="true"></span>';
    panel.insertBefore(grabber, panel.firstChild);

    // Tap grabber cycles half -> full -> peek -> half
    var moved = false;
    grabber.addEventListener("click", function () {
      if (moved) { moved = false; return; }
      var cur = backdrop.getAttribute("data-detent") || "half";
      var next = cur === "half" ? "full" : (cur === "full" ? "peek" : "half");
      setDetent(backdrop, next);
    });
    grabber.addEventListener("keydown", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        grabber.click();
      }
    });

    // Backdrop tap dismisses cleanly
    backdrop.addEventListener("click", function (e) {
      if (e.target === backdrop) closeSheet(backdrop);
    });

    // Drag gesture on grabber (or panel top when scrollTop === 0)
    var dragging = false;
    var startY = 0;
    var lastY = 0;
    var lastTs = 0;
    var velocity = 0;

    function beginDrag(clientY) {
      dragging = true;
      moved = false;
      startY = clientY;
      lastY = clientY;
      lastTs = performance.now();
      velocity = 0;
      backdrop.classList.add("is-dragging");
    }

    function moveDrag(clientY) {
      if (!dragging) return;
      var dy = clientY - startY;
      if (Math.abs(dy) > 6) moved = true;
      var now = performance.now();
      var dt = Math.max(1, now - lastTs);
      velocity = (clientY - lastY) / dt;
      lastY = clientY;
      lastTs = now;

      if (dy < 0) {
        // Pulling upward stretches gently toward full detent
        panel.style.setProperty("--u336-drag-y", (dy * 0.28).toFixed(1) + "px");
      } else {
        panel.style.setProperty("--u336-drag-y", dy.toFixed(1) + "px");
      }
    }

    function endDrag() {
      if (!dragging) return;
      dragging = false;
      backdrop.classList.remove("is-dragging");
      var dy = lastY - startY;
      panel.style.setProperty("--u336-drag-y", "0px");

      var cur = backdrop.getAttribute("data-detent") || "half";
      if (dy > 120 || (dy > 45 && velocity > 0.65)) {
        if (cur === "full" && dy < 200) {
          setDetent(backdrop, "half");
        } else {
          closeSheet(backdrop);
        }
      } else if (dy > 48) {
        setDetent(backdrop, cur === "full" ? "half" : "peek");
      } else if (dy < -42) {
        setDetent(backdrop, cur === "peek" ? "half" : "full");
      }
    }

    grabber.addEventListener("pointerdown", function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      if (grabber.setPointerCapture && e.pointerId !== undefined) {
        try { grabber.setPointerCapture(e.pointerId); } catch (_) {}
      }
      beginDrag(e.clientY);
    });
    grabber.addEventListener("pointermove", function (e) { moveDrag(e.clientY); });
    grabber.addEventListener("pointerup", endDrag);
    grabber.addEventListener("pointercancel", endDrag);

    // Reset detent to half whenever re-opened, and expand to full when inline sections open
    var obs = new MutationObserver(function () {
      if (!backdrop.classList.contains("hidden")) {
        panel.style.setProperty("--u336-drag-y", "0px");
        if (!backdrop.hasAttribute("data-detent-lock")) {
          setDetent(backdrop, "half");
          backdrop.setAttribute("data-detent-lock", "1");
        }
      } else {
        backdrop.removeAttribute("data-detent-lock");
      }
    });
    obs.observe(backdrop, { attributes: true, attributeFilter: ["class"] });

    if (backdrop.id === "fileActionModal") {
      ["fActRenameToggle", "fActDetailsToggle"].forEach(function (id) {
        var row = document.getElementById(id);
        if (row) {
          row.addEventListener("click", function () {
            setDetent(backdrop, "full");
          });
        }
      });
    }
  }

  function init() {
    SHEET_IDS.forEach(function (id) {
      enhanceSheet(document.getElementById(id));
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.NasBottomSheet336 = {
    setDetent: function (id, detent) {
      var el = document.getElementById(id);
      if (el) setDetent(el, detent);
    }
  };
})();
