/* Lucian UX/UI Prompt #018 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#018 */
(function () {
  var entries = [];

  function clampVal(input, raw) {
    var min = input.min !== "" ? Number(input.min) : -Infinity;
    var max = input.max !== "" ? Number(input.max) : Infinity;
    var num = Math.round(Number(raw));
    if (!Number.isFinite(num)) num = Number.isFinite(min) ? min : 0;
    return Math.max(min, Math.min(max, num));
  }

  function syncEntry(entry, dir) {
    var val = clampVal(entry.input, entry.input.value);
    var min = entry.input.min !== "" ? Number(entry.input.min) : -Infinity;
    var max = entry.input.max !== "" ? Number(entry.input.max) : Infinity;
    entry.numSpan.textContent = String(val);
    entry.decBtn.disabled = val <= min;
    entry.incBtn.disabled = val >= max;
    entry.stage.setAttribute("aria-valuenow", String(val));

    if (dir && !(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches)) {
      entry.valWrap.classList.remove("is-roll-up", "is-roll-down");
      void entry.valWrap.offsetWidth;
      entry.valWrap.classList.add(dir > 0 ? "is-roll-up" : "is-roll-down");
    }
    entry.lastShown = val;
  }

  function stepBy(entry, delta) {
    var cur = clampVal(entry.input, entry.input.value);
    var next = clampVal(entry.input, cur + delta);
    if (next === cur) return;
    entry.input.value = String(next);
    syncEntry(entry, delta);
    entry.input.dispatchEvent(new Event("input", { bubbles: true }));
    entry.input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function bindHoldRepeat(btn, fn) {
    var holdDelay = null;
    var holdInterval = null;
    var firedRepeat = false;

    function clearTimers() {
      if (holdDelay) { clearTimeout(holdDelay); holdDelay = null; }
      if (holdInterval) { clearInterval(holdInterval); holdInterval = null; }
    }

    btn.addEventListener("pointerdown", function (e) {
      if (btn.disabled || (e.button !== undefined && e.button !== 0)) return;
      firedRepeat = false;
      clearTimers();
      holdDelay = setTimeout(function () {
        firedRepeat = true;
        fn();
        holdInterval = setInterval(fn, 95);
      }, 380);
    });

    ["pointerup", "pointerleave", "pointercancel"].forEach(function (ev) {
      btn.addEventListener(ev, clearTimers);
    });

    btn.addEventListener("click", function (e) {
      e.preventDefault();
      if (firedRepeat) {
        firedRepeat = false;
        return;
      }
      fn();
    });
  }

  function enhanceInput(input) {
    if (!input || input.getAttribute("data-u018-ready") === "1") return;
    input.setAttribute("data-u018-ready", "1");
    var unit = input.getAttribute("data-u018-unit") || "";
    var labelText = input.getAttribute("aria-label") || (input.parentElement && input.parentElement.querySelector("span") && input.parentElement.querySelector("span").textContent) || "Giá trị";

    // Prevent label clicks from triggering double activation on nested buttons
    var parentLabel = input.closest("label");
    if (parentLabel) {
      parentLabel.addEventListener("click", function (ev) {
        if (ev.target !== input && !ev.target.closest(".u018-btn")) {
          ev.preventDefault();
        }
      });
    }

    var box = document.createElement("div");
    box.className = "u018-stepper";

    var decBtn = document.createElement("button");
    decBtn.type = "button";
    decBtn.className = "u018-btn";
    decBtn.textContent = "−";
    decBtn.setAttribute("aria-label", "Giảm " + labelText);

    var stage = document.createElement("div");
    stage.className = "u018-stage";
    stage.tabIndex = 0;
    stage.setAttribute("role", "spinbutton");
    stage.setAttribute("aria-label", labelText);
    if (input.min !== "") stage.setAttribute("aria-valuemin", input.min);
    if (input.max !== "") stage.setAttribute("aria-valuemax", input.max);

    var valWrap = document.createElement("span");
    valWrap.className = "u018-val";
    var numSpan = document.createElement("b");
    valWrap.appendChild(numSpan);
    if (unit) {
      var unitSpan = document.createElement("span");
      unitSpan.className = "u018-unit";
      unitSpan.textContent = unit;
      valWrap.appendChild(unitSpan);
    }
    stage.appendChild(valWrap);

    var incBtn = document.createElement("button");
    incBtn.type = "button";
    incBtn.className = "u018-btn";
    incBtn.textContent = "+";
    incBtn.setAttribute("aria-label", "Tăng " + labelText);

    box.appendChild(decBtn);
    box.appendChild(stage);
    box.appendChild(incBtn);

    input.classList.add("u018-native-hidden");
    input.tabIndex = -1;
    input.parentNode.insertBefore(box, input);

    var entry = {
      input: input,
      decBtn: decBtn,
      incBtn: incBtn,
      stage: stage,
      valWrap: valWrap,
      numSpan: numSpan,
      lastShown: null
    };
    entries.push(entry);
    syncEntry(entry, 0);

    var step = Number(input.step || 1) || 1;
    bindHoldRepeat(decBtn, function () { stepBy(entry, -step); });
    bindHoldRepeat(incBtn, function () { stepBy(entry, step); });

    stage.addEventListener("keydown", function (e) {
      if (e.key === "ArrowUp" || e.key === "ArrowRight") {
        e.preventDefault();
        stepBy(entry, step);
      } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
        e.preventDefault();
        stepBy(entry, -step);
      }
    });
  }

  function syncAll() {
    entries.forEach(function (entry) {
      var cur = clampVal(entry.input, entry.input.value);
      if (cur !== entry.lastShown) {
        syncEntry(entry, 0);
      }
    });
  }

  function init() {
    document.querySelectorAll("input[type='number'][data-u018]").forEach(enhanceInput);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.NasStepper018 = {
    sync: syncAll,
    bindAll: init
  };
})();
