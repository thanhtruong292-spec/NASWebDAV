/* Lucian UX/UI Prompt #039 & #047 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#039 */
(function () {
  var SELECTOR = ".seg-tabs, .u047-seg";
  var ITEM_SELECTOR = ".seg-btn, .zoom-btn";
  var rafId = 0;
  var resizeObs = null;

  function ensurePill(group) {
    var pill = group.querySelector(":scope > .u039-pill");
    if (!pill) {
      pill = document.createElement("span");
      pill.className = "u039-pill";
      pill.setAttribute("aria-hidden", "true");
      group.insertBefore(pill, group.firstChild);
    }
    group.classList.add("u039-ready");
    if (resizeObs && !group.getAttribute("data-u039-observed")) {
      group.setAttribute("data-u039-observed", "1");
      resizeObs.observe(group);
    }
    return pill;
  }

  function updateGroup(group, forceInstant) {
    if (!group || !group.isConnected) return;
    var pill = ensurePill(group);
    var active = group.querySelector(":scope > .active");
    if (!active || active.offsetWidth === 0 || active.offsetHeight === 0) {
      pill.classList.remove("is-visible");
      group.setAttribute("data-u039-laid", "0");
      return;
    }

    var x = active.offsetLeft;
    var y = active.offsetTop;
    var w = active.offsetWidth;
    var h = active.offsetHeight;
    var wasLaid = group.getAttribute("data-u039-laid") === "1";
    var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    var instant = forceInstant || !wasLaid || reduced;

    if (instant) {
      pill.classList.add("is-instant");
    } else {
      pill.classList.remove("is-instant");
    }

    pill.classList.toggle("is-orange", active.getAttribute("data-dupf") === "video");
    pill.style.width = w + "px";
    pill.style.height = h + "px";
    pill.style.transform = "translate3d(" + x + "px, " + y + "px, 0)";
    pill.classList.add("is-visible");
    group.setAttribute("data-u039-laid", "1");

    if (instant) {
      void pill.offsetWidth;
      pill.classList.remove("is-instant");
    }
  }

  function syncAll(root, forceInstant) {
    var scope = root && root.querySelectorAll ? root : document;
    var groups = scope.querySelectorAll(SELECTOR);
    for (var i = 0; i < groups.length; i++) {
      updateGroup(groups[i], forceInstant);
    }
  }

  function scheduleSync(forceInstant) {
    if (rafId) return;
    rafId = window.requestAnimationFrame(function () {
      rafId = 0;
      syncAll(document, forceInstant);
    });
  }

  function init() {
    if (typeof ResizeObserver === "function") {
      resizeObs = new ResizeObserver(function (entries) {
        for (var i = 0; i < entries.length; i++) {
          updateGroup(entries[i].target, true);
        }
      });
    }

    syncAll(document, true);

    var observer = new MutationObserver(function (mutations) {
      var needsSync = false;
      for (var i = 0; i < mutations.length; i++) {
        var m = mutations[i];
        if (m.type === "attributes" && m.attributeName === "class") {
          var t = m.target;
          if (t && t.matches && (t.matches(ITEM_SELECTOR) || t.matches(".ux-modal-backdrop") || t.matches("section"))) {
            needsSync = true;
            break;
          }
        } else if (m.type === "childList" && m.addedNodes && m.addedNodes.length > 0) {
          for (var j = 0; j < m.addedNodes.length; j++) {
            var n = m.addedNodes[j];
            if (n.nodeType === 1 && !n.classList.contains("u039-pill")) {
              if ((n.matches && n.matches(SELECTOR)) || (n.querySelector && n.querySelector(SELECTOR))) {
                needsSync = true;
                break;
              }
            }
          }
          if (needsSync) break;
        }
      }
      if (needsSync) scheduleSync(false);
    });

    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["class"]
    });

    window.addEventListener("resize", function () {
      scheduleSync(true);
    }, { passive: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.NasSlidingTabs = {
    sync: syncAll,
    updateGroup: updateGroup
  };
})();
