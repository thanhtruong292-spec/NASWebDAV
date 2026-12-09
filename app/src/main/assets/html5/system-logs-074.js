// Lucian UX/UI Prompt #074 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#074
(function () {
  var root = document.getElementById("systemLogNotifications");
  if (!root) return;

  var bell = document.getElementById("systemLogBell");
  var badge = document.getElementById("systemLogBadge");
  var panel = document.getElementById("systemLogPanel");
  var expandButton = document.getElementById("systemLogExpand");
  var toast = document.getElementById("uxToast");
  var listElement = document.getElementById("systemLogList");
  var summary = document.getElementById("systemLogSummary");
  var foot = document.getElementById("systemLogFoot");
  var logs = [];
  var filter = "all";
  var lastLogKey = "";
  var pendingNewLogKey = "";
  var renderedSignature = "";

  function logKey(log) {
    if (!log) return "";
    return JSON.stringify([log.type || "INFO", log.module || "System", log.time || "", log.message || ""]);
  }

  function normalizedType(log) {
    var type = String(log.type || "INFO").trim().toLowerCase();
    return type === "warn" ? "warning" : type;
  }

  function severity(log) {
    var type = normalizedType(log);
    if (type === "error" || type === "crash" || type === "fatal") return "error";
    if (type === "warning") return "warning";
    if (type === "success") return "success";
    return "info";
  }

  function iconForSeverity(level) {
    if (level === "success") return "check-circle";
    if (level === "error") return "x-circle";
    if (level === "warning") return "warning-circle";
    return "info";
  }

  function matchesFilter(log) {
    var level = severity(log);
    return filter === "all" || (filter === "error" && level === "error") ||
      (filter === "warning" && level === "warning") ||
      (filter === "info" && (level === "info" || level === "success"));
  }

  function escapeText(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;");
  }

  function formatLogMessage(raw) {
    var s = String(raw == null ? "" : raw).trim();
    if (s.charAt(0) === "{" && s.charAt(s.length - 1) === "}") {
      try {
        var obj = JSON.parse(s);
        if (obj && typeof obj === "object") {
          var ev = String(obj.event || "").toUpperCase();
          var parts = [];
          if (ev === "WEBDAV_SUCCESS") parts.push("Truy cập WebDAV");
          else if (ev === "WEBDAV_FAIL") parts.push("WebDAV lỗi xác thực");
          else if (ev === "SSH_SUCCESS") parts.push("Đăng nhập SSH");
          else if (ev === "SSH_FAIL") parts.push("SSH thất bại");
          else if (obj.event) parts.push(String(obj.event));
          if (obj.user) parts.push("Tài khoản " + obj.user);
          if (obj.device) parts.push(String(obj.device));
          if (obj.ip) parts.push("IP " + obj.ip);
          if (obj.method) parts.push(String(obj.method));
          if (obj.mac) parts.push("MAC " + obj.mac);
          if (obj.message) parts.push(String(obj.message));
          if (parts.length) return parts.join(" · ");
        }
      } catch (_) {}
    }
    return s;
  }

  function rowMarkup(log, entering) {
    var level = severity(log);
    var type = normalizedType(log).toUpperCase();
    var icon = iconForSeverity(level);
    return '<div class="u074-it' + (entering ? " is-entering" : "") + '" role="listitem"><div>' +
      '<article class="u074-row u074-' + level + '">' +
        '<span class="u074-av" aria-hidden="true">' + window.phosphorSvg(icon) + '</span>' +
        '<span class="u074-tx"><span class="u074-meta"><span class="u074-type">' + escapeText(type) + '</span>' +
          '<span class="u074-module">' + escapeText(log.module || "System") + '</span>' +
          '<time class="u074-time">' + escapeText(log.time || "") + '</time></span>' +
          '<span class="u074-message">' + escapeText(formatLogMessage(log.message || "")) + '</span></span>' +
        '<span class="u074-dot" aria-hidden="true"></span>' +
      '</article></div></div>';
  }

  function animate(element, className) {
    if (!element) return;
    element.classList.remove(className);
    void element.offsetWidth;
    element.classList.add(className);
  }

  function renderRows(force) {
    var newest = logs.length ? logKey(logs[0]) : "";
    var signature = filter + "|" + logs.length + "|" + newest;
    if (!force && signature === renderedSignature) return;
    renderedSignature = signature;

    var filtered = logs.filter(matchesFilter);
    if (!filtered.length) {
      listElement.innerHTML = '<div class="u074-empty">' +
        (logs.length ? "Không có nhật ký khớp với bộ lọc." : "Chưa có nhật ký hệ thống...") +
        '</div>';
      foot.textContent = logs.length ? "0 mục phù hợp · " + logs.length + " log" : "Chưa có nhật ký";
      return;
    }

    var animateNewest = root.classList.contains("is-open") && !!pendingNewLogKey &&
      logKey(filtered[0]) === pendingNewLogKey;
    listElement.innerHTML = filtered.map(function (log, index) {
      return rowMarkup(log, animateNewest && index === 0);
    }).join("");
    foot.textContent = "Hiển thị " + filtered.length + "/" + logs.length + " log";

    if (animateNewest) {
      pendingNewLogKey = "";
      requestAnimationFrame(function () {
        var newestRow = listElement.querySelector(".u074-it.is-entering");
        if (newestRow) newestRow.classList.remove("is-entering");
      });
    }
  }

  function updateBadge() {
    var count = logs.length;
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.classList.toggle("zero", count === 0);
    bell.setAttribute("aria-label", "Nhật ký hệ thống, " + count + " mục");

    var errors = 0;
    var warnings = 0;
    logs.forEach(function (log) {
      var level = severity(log);
      if (level === "error") errors++;
      else if (level === "warning") warnings++;
    });
    summary.textContent = count + " log" + (errors ? " · " + errors + " lỗi" : "") +
      (warnings ? " · " + warnings + " cảnh báo" : "");
  }

  function isOpen() {
    return panel.open;
  }

  function updatePanelBounds() {
    // Some Android WebViews resolve CSS viewport height units to zero.
    var viewport = window.visualViewport;
    var height = (viewport && viewport.height) || window.innerHeight;
    var width = (viewport && viewport.width) || window.innerWidth;
    var button = bell.getBoundingClientRect();
    var edge = root.parentElement.getBoundingClientRect().right;
    var panelWidth = Math.min(360, width - 16);
    var left = Math.max(8, Math.min(width - 8, edge) - panelWidth);
    var anchored = button.bottom > 0 && button.bottom < height / 2;
    var top = anchored ? button.bottom + 9 : 8;
    panel.classList.toggle("no-anchor", !anchored);
    panel.style.setProperty("--u074-arrow-left", (button.left + button.width / 2 - left - 7) + "px");
    panel.style.setProperty("--u074-left", left + "px");
    panel.style.setProperty("--u074-top", top + "px");
    panel.style.setProperty("--u074-width", panelWidth + "px");
    panel.style.setProperty("--u074-viewport-limit", Math.min(520, height * 0.72, height - top - 8) + "px");
    panel.style.setProperty("--u074-screen-height", height + "px");
    panel.style.setProperty("--u074-screen-width", width + "px");
  }

  function setExpanded(expanded) {
    panel.classList.toggle("is-expanded", expanded);
    expandButton.setAttribute("aria-pressed", String(expanded));
    expandButton.querySelector("span").textContent = expanded ? "Thu nhỏ" : "Toàn màn hình";
  }

  function syncVisibility() {
    var open = isOpen();
    document.documentElement.classList.toggle("u074-modal-open", open);
    root.classList.toggle("is-open", open);
    root.classList.toggle("is-closed", !open);
    bell.setAttribute("aria-expanded", String(open));
    (open ? panel : document.body).appendChild(toast);
    emitAction("visibility");
  }

  function emitAction(name) {
    document.dispatchEvent(new CustomEvent("nas:system-logs:" + name));
  }

  function open() {
    if (isOpen()) return;
    updatePanelBounds();
    panel.showModal();
    syncVisibility();
    renderRows(true);
    emitAction("open");
  }

  function close(restoreFocus) {
    if (!isOpen()) return false;
    panel.close();
    setExpanded(false);
    syncVisibility();
    var ae = document.activeElement;
    if (restoreFocus && (!ae || !ae.closest || !ae.closest("button, [role=button]"))) {
      bell.focus({ preventScroll: true });
    }
    return true;
  }

  function back() {
    if (!panel.classList.contains("is-expanded")) return close(true);
    setExpanded(false);
    expandButton.focus({ preventScroll: true });
    return true;
  }

  panel.addEventListener("cancel", function (event) {
    event.preventDefault();
    back();
  });
  // A backdrop click is retargeted to the dialog. Ignore gestures starting inside.
  function outsidePanel(event) {
    var box = panel.getBoundingClientRect();
    return event.target === panel && (event.clientX < box.left || event.clientX >= box.right ||
      event.clientY < box.top || event.clientY >= box.bottom);
  }
  var pressedBackdrop = false;
  panel.addEventListener("pointerdown", function (event) { pressedBackdrop = outsidePanel(event); });
  panel.addEventListener("click", function (event) {
    if (pressedBackdrop && outsidePanel(event)) close(true);
    pressedBackdrop = false;
  });

  root.addEventListener("click", function (event) {
    if (event.target.closest("#systemLogExpand")) {
      setExpanded(!panel.classList.contains("is-expanded"));
      return;
    }
    if (event.target.closest("#systemLogClose")) {
      close(true);
      return;
    }
    var filterButton = event.target.closest("[data-log-filter]");
    if (filterButton) {
      filter = filterButton.getAttribute("data-log-filter") || "all";
      root.querySelectorAll("[data-log-filter]").forEach(function (button) {
        button.setAttribute("aria-pressed", String(button === filterButton));
      });
      renderRows(true);
      return;
    }

    if (event.target.closest("#systemLogRefresh")) {
      emitAction("refresh");
      return;
    }
    if (event.target.closest("#systemLogExport")) {
      var bridge = window.NasBridge;
      if (bridge && typeof bridge.exportCrashLogs === "function") bridge.exportCrashLogs();
      return;
    }
    if (event.target.closest("#systemLogClear")) {
      emitAction("clear");
      return;
    }
    if (event.target.closest("#systemLogBell")) {
      if (!close(false)) open();
    }
  });

  function resizeOpenPanel() { if (isOpen()) updatePanelBounds(); }
  window.addEventListener("resize", resizeOpenPanel);
  if (window.visualViewport) window.visualViewport.addEventListener("resize", resizeOpenPanel);

  window.NasSystemLogNotifications = {
    open: open,
    close: close,
    back: back,
    isOpen: isOpen,
    update: function (nextLogs) {
      logs = Array.isArray(nextLogs) ? nextLogs : [];
      var newest = logs.length ? logKey(logs[0]) : "";
      var isNew = !!lastLogKey && !!newest && newest !== lastLogKey;
      lastLogKey = newest;
      if (isNew) {
        pendingNewLogKey = newest;
        if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
          animate(bell, "ring");
          animate(badge, "pop");
        }
      } else if (!newest) {
        pendingNewLogKey = "";
      }
      updateBadge();
      renderRows(false);
    }
  };
})();
