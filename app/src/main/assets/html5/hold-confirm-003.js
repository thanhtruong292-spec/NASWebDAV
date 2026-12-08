/* Lucian UX/UI Prompt #003 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#003 */
(function () {
  function getHintEl(btn) {
    var host = btn.parentElement && btn.parentElement.parentElement;
    if (!host) return null;
    var hint = host.querySelector(":scope > .u003-hint");
    if (!hint) {
      hint = document.createElement("div");
      hint.className = "u003-hint";
      hint.setAttribute("role", "status");
      hint.setAttribute("aria-live", "polite");
      host.appendChild(hint);
    }
    return hint;
  }

  function bindButton(btn) {
    if (!btn || btn.getAttribute("data-u003-ready") === "1") return;
    btn.setAttribute("data-u003-ready", "1");
    var holdMs = Math.max(500, Number(btn.getAttribute("data-u003-hold") || 1200));
    var secTxt = (holdMs / 1000).toFixed(1).replace(/\.0$/, "");

    var holding = false;
    var startTs = 0;
    var rafId = 0;
    var hintTimer = null;

    function showHint(msg, autoHideMs) {
      var hint = getHintEl(btn);
      if (!hint) return;
      hint.textContent = msg;
      hint.classList.add("is-visible");
      if (hintTimer) clearTimeout(hintTimer);
      if (autoHideMs > 0) {
        hintTimer = setTimeout(function () {
          hint.classList.remove("is-visible");
        }, autoHideMs);
      }
    }

    function cancelHold(showWarn) {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      var wasHolding = holding;
      holding = false;
      btn.classList.remove("is-holding");
      btn.style.setProperty("--u003-p", "0");
      if (wasHolding && showWarn) {
        showHint("Nhấn và giữ " + secTxt + " giây để xác nhận", 1800);
      }
    }

    function completeHold() {
      cancelHold(false);
      var hint = getHintEl(btn);
      if (hint) hint.classList.remove("is-visible");
      if (navigator.vibrate) {
        try { navigator.vibrate(28); } catch (_) {}
      }
      btn.setAttribute("data-u003-confirmed", "1");
      btn.click();
      setTimeout(function () {
        btn.removeAttribute("data-u003-confirmed");
      }, 60);
    }

    function tick(now) {
      if (!holding) return;
      var p = Math.min(1, (now - startTs) / holdMs);
      btn.style.setProperty("--u003-p", p.toFixed(3));
      if (p >= 1) {
        completeHold();
        return;
      }
      rafId = requestAnimationFrame(tick);
    }

    function beginHold() {
      if (btn.disabled || holding) return;
      holding = true;
      startTs = performance.now();
      btn.classList.remove("is-nudge");
      btn.classList.add("is-holding");
      showHint("Tiếp tục giữ để thực thi...", 0);
      rafId = requestAnimationFrame(tick);
    }

    // Intercept accidental single click in capture phase
    btn.addEventListener("click", function (e) {
      if (btn.getAttribute("data-u003-confirmed") === "1") {
        return;
      }
      e.preventDefault();
      e.stopImmediatePropagation();
      btn.classList.remove("is-nudge");
      void btn.offsetWidth;
      btn.classList.add("is-nudge");
      showHint("Nhấn và giữ " + secTxt + " giây để tránh bấm nhầm", 2200);
    }, true);

    btn.addEventListener("pointerdown", function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      beginHold();
    });
    ["pointerup", "pointerleave", "pointercancel"].forEach(function (ev) {
      btn.addEventListener(ev, function () {
        if (holding) cancelHold(true);
      });
    });

    btn.addEventListener("keydown", function (e) {
      if ((e.key === "Enter" || e.key === " ") && !e.repeat) {
        e.preventDefault();
        beginHold();
      }
    });
    btn.addEventListener("keyup", function (e) {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        if (holding) cancelHold(true);
      }
    });
  }

  function init() {
    document.querySelectorAll("[data-u003-hold]").forEach(bindButton);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.NasHoldConfirm003 = {
    bindAll: init
  };
})();
