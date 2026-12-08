/* Lucian UX/UI Prompt #178 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#178 */
(function () {
  var lastCount = -1;

  function pulseCount(count) {
    var badge = document.getElementById("batchCountBadge");
    if (!badge) return;
    if (count === lastCount || count <= 0) {
      lastCount = count;
      return;
    }
    lastCount = count;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    badge.classList.remove("u178-pop");
    void badge.offsetWidth;
    badge.classList.add("u178-pop");
  }

  window.NasBulkDock = {
    updateCount: function (count) {
      pulseCount(Number(count || 0));
    }
  };
})();
