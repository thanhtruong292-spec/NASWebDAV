/* Lucian UX/UI Prompt #043 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#043 */
(function () {
  var MAX_DOTS = 5;

  function computeWindow(currentPage, totalPages) {
    if (totalPages <= MAX_DOTS) {
      var all = [];
      for (var i = 0; i < totalPages; i++) all.push(i);
      return all;
    }
    var half = Math.floor(MAX_DOTS / 2);
    var start = Math.max(0, currentPage - half);
    var end = start + MAX_DOTS - 1;
    if (end >= totalPages) {
      end = totalPages - 1;
      start = Math.max(0, end - MAX_DOTS + 1);
    }
    var pages = [];
    for (var p = start; p <= end; p++) pages.push(p);
    return pages;
  }

  window.NasPagination043 = {
    render: function (currentPage, totalItems, pageSize, onSelectPage) {
      var host = document.getElementById("filesPagerDots");
      if (!host) return;
      var size = Math.max(1, Number(pageSize || 300));
      var total = Math.max(1, Math.ceil(Number(totalItems || 0) / size));
      var cur = Math.max(0, Math.min(total - 1, Number(currentPage || 0)));
      var pages = computeWindow(cur, total);

      host.textContent = "";
      pages.forEach(function (p) {
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "u043-dot" + (p === cur ? " is-active" : "");
        btn.setAttribute("aria-label", "Trang " + (p + 1) + " / " + total);
        if (p === cur) btn.setAttribute("aria-current", "page");
        btn.addEventListener("click", function () {
          if (p !== cur && typeof onSelectPage === "function") {
            onSelectPage(p);
          }
        });
        host.appendChild(btn);
      });
    }
  };
})();
