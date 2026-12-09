(function () {
  var state = null;
  var fileSnapshot = null;
  var fileRowsSignature = "";
  var fileRowsRevision = 0;
  var currentView = "dashboard";
  var chartTab = 0; // 0: Temp, 1: Resource, 2: Net
  var chartRange = 1;
  var zoomScale = 1.0;
  var panFraction = 1.0;
  var touchedIdx = -1;
  var fileFilter = "all";
  var filePageRequestId = 0;
  var pendingFilePage = 0;
  var fileViewMode = "grid3"; // grid3 | grid6 | list
  var activeModalFile = null;
  var procSortBy = "cpu"; // cpu | mem
  var smartTab = "summary"; // summary | raw
  var liveTab = "record"; // record | watch
  var liveQuality = "best";
  var activeSubUi = ""; // guest | social | performance | lanWhitelist | bandwidth | nasBackup | failedUploads | usbImport | sleepSchedule | download | duplicate | about
  var lastDupModalSig = "";
  var dupVisibleLimit = 25;
  var curPreviewGroup = null;
  var curPreviewFileIdx = 0;
  var curPreviewGroupIdx = 0;
  var pendingDeletePaths = [];

  function escHtml(val) {
    return String(val == null ? "" : val)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function isTrashPath(p) {
    var s = String(p || "");
    return /(^|\/)\.trash(\/|$)/i.test(s);
  }

  function isTrashView(fState) {
    if (fileFilter === "timeline") return false;
    var fs = fState || activeFileSnapshot() || {};
    return isTrashPath(fs.folder) || fs.title === "Thùng rác";
  }

  function isTextFile(name) {
    return /\.(txt|md|log|json|xml|csv|yml|yaml|ini|conf|cfg|py|sh|js|ts|css|html|kt|rs|toml|properties|env)$/i.test(name || "");
  }

  function thumbnailUrl(apiBase, path, item) {
    if (!apiBase || !path) return "";
    var url = apiBase + "/api/thumb?path=" + encodeURIComponent(path);
    return item && (item.mtime > 0 || item.size > 0)
      ? url + "&v=" + encodeURIComponent((item.mtime || 0) + ":" + (item.size || 0)) : url;
  }

  function openDupPreview(g, fIdx, gIdx) {
    curPreviewGroup = g;
    curPreviewFileIdx = fIdx;
    curPreviewGroupIdx = gIdx;
    var modal = document.getElementById("dupPreviewModal");
    if (!modal || !g || !g.files || !g.files[fIdx]) return;
    var f = g.files[fIdx];
    var isVid = f.isVideo || isVidFile(f.name);
    var isImg = f.isImage || isImgFile(f.name);
    var openPreview = document.getElementById("dupPrevExternalBtn");
    if (openPreview) openPreview.textContent = isVid ? "Phát video" : "Mở ngoài";
    var apiBase = (state && state.apiBase) ? state.apiBase.replace(/\/+$/, "") : "";
    var rel = f.relPath || "";
    if (!rel && f.path) {
      var p = f.path;
      var wIdx = p.indexOf("/webdav/");
      if (wIdx !== -1) {
        rel = decodeURIComponent(p.substring(wIdx + 8));
      } else {
        rel = p.replace(/^https?:\/\/[^\/]+/, "").replace(/^\/+/, "");
      }
    }
    var mediaUrl = apiBase ? (apiBase + "/api/media?path=" + encodeURIComponent(rel)) : f.path;
    var thumbUrl = thumbnailUrl(apiBase, rel, f);

    var tEl = document.getElementById("dupPrevTitle");
    if (tEl) tEl.textContent = f.name || "--";
    var fEl = document.getElementById("dupPrevFolder");
    if (fEl) fEl.textContent = "/" + (f.folder || "");
    var sEl = document.getElementById("dupPrevSizeBadge");
    if (sEl) sEl.textContent = fmtBytes(f.size || g.size || 0);

    var typeBadge = document.getElementById("dupPrevTypeBadge");
    if (typeBadge) {
      typeBadge.innerHTML = window.phosphorSvg(isVid ? "video" : (isImg ? "image" : "file")) + " " + (isVid ? "Video" : (isImg ? "Ảnh" : "Tệp"));
      typeBadge.style.color = isVid ? "var(--ux-orange)" : "var(--ux-cyan)";
      typeBadge.style.background = isVid ? "rgba(251,146,60,0.15)" : "rgba(34,211,238,0.15)";
    }

    var loadEl = document.getElementById("dupPrevLoading");
    var loadTxt = document.getElementById("dupPrevLoadingTxt");
    var imgEl = document.getElementById("dupPrevImg");
    var vidEl = document.getElementById("dupPrevVid");
    var fbEl = document.getElementById("dupPrevFallback");
    var fbIcon = document.getElementById("dupPrevFallbackIcon");
    var fbMsg = document.getElementById("dupPrevFallbackMsg");
    var fbSub = document.getElementById("dupPrevFallbackSub");
    var fbThumb = document.getElementById("dupPrevFallbackThumb");
    var fbBtn = document.getElementById("dupPrevFallbackActionBtn");

    function showFallback(icon, msg, sub, actionText) {
      if (loadEl) loadEl.classList.add("hidden");
      if (imgEl) { imgEl.classList.add("hidden"); }
      if (vidEl) { vidEl.pause(); vidEl.src = ""; vidEl.classList.add("hidden"); }
      if (fbEl) {
        if (fbIcon) fbIcon.innerHTML = window.phosphorSvg(icon, 'style="width:36px;height:36px;"');
        if (fbMsg) fbMsg.textContent = msg;
        if (fbSub) fbSub.textContent = sub;
        if (fbBtn) {
          fbBtn.textContent = actionText || "Mở ngoài";
          fbBtn.onclick = function () {
            if (isImg) { closeDupPreview(); openPhotoViewer(f, g.files); }
            else if (isVid) { closeDupPreview(); openVideoViewer(f, g.files); }
            else callBridge("openDuplicateMedia", f.path);
          };
        }
        if (fbThumb) {
          if (thumbUrl) {
            fbThumb.style.backgroundImage = "url('" + thumbUrl + "')";
            fbThumb.classList.remove("hidden");
          } else {
            fbThumb.classList.add("hidden");
          }
        }
        fbEl.classList.remove("hidden");
      }
    }

    if (fbEl) fbEl.classList.add("hidden");
    if (loadEl) {
      if (loadTxt) loadTxt.textContent = "Đang tải xem trước...";
      loadEl.classList.remove("hidden");
    }

    if (isVid) {
      if (imgEl) { imgEl.classList.add("hidden"); imgEl.src = ""; }
      var isInlineWebVid = typeof bridge()?.playVideoInApp !== "function" && /\.(mp4|webm)$/i.test(f.name || "");
      if (isInlineWebVid && vidEl) {
        vidEl.classList.remove("hidden");
        vidEl.src = mediaUrl;
        vidEl.onloadeddata = function () {
          if (loadEl) loadEl.classList.add("hidden");
        };
        vidEl.onerror = function () {
          var ext = (f.name || "").split(".").pop().toUpperCase();
          showFallback("video", "Không thể phát video " + ext + " trực tiếp", "Định dạng hoặc codec cần bộ giải mã phần cứng Native.", "Phát bằng ExoPlayer / VLC");
        };
        vidEl.load();
        vidEl.play().catch(function () {});
      } else {
        var ext = (f.name || "").split(".").pop().toUpperCase();
        showFallback("video", "Video " + (ext || "định dạng nâng cao"), "Định dạng " + ext + " phát mượt mà nhất qua Trình phát Native / VLC.", "Phát video ngay");
      }
    } else if (isImg) {
      if (vidEl) { vidEl.pause(); vidEl.src = ""; vidEl.classList.add("hidden"); }
      if (imgEl) {
        imgEl.classList.remove("hidden");
        imgEl.onclick = function () { closeDupPreview(); openPhotoViewer(f, g.files); };
        imgEl.style.cursor = "pointer";
        imgEl.onload = function () {
          if (loadEl) loadEl.classList.add("hidden");
        };
        imgEl.onerror = function () {
          if (thumbUrl && imgEl.src !== thumbUrl) {
            imgEl.src = thumbUrl;
          } else {
            showFallback("image", "Không thể nạp ảnh trong WebView", "Nhấn nút dưới để mở ảnh bằng trình xem ảnh chuyên dụng.", "Mở ảnh toàn màn hình");
          }
        };
        imgEl.src = mediaUrl;
      }
    } else {
      showFallback("file", f.name || "Tệp dữ liệu", "Kích thước: " + fmtBytes(f.size || g.size || 0), "Mở tệp ngoài");
    }

    var cmpBox = document.getElementById("dupPrevGroupFiles");
    if (cmpBox) {
      var chips = "";
      (g.files || []).forEach(function (cf, idx) {
        var active = (idx === fIdx);
        var lbl = (idx === 0) ? "Bản gốc" : ("Bản sao #" + idx);
        chips += '<button type="button" class="btn-pill' + (active ? ' primary' : '') + '" data-cidx="' + idx + '" style="font-size:11px;padding:4px 9px;white-space:nowrap;flex-shrink:0;">' +
          lbl + (active ? ' (Đang xem)' : '') +
        '</button>';
      });
      cmpBox.innerHTML = chips;
      cmpBox.querySelectorAll("button").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var nextIdx = Number(btn.getAttribute("data-cidx"));
          if (!isNaN(nextIdx) && nextIdx !== curPreviewFileIdx) {
            openDupPreview(curPreviewGroup, nextIdx, curPreviewGroupIdx);
          }
        });
      });
    }

    if (window.NasCompare060) {
      window.NasCompare060.setup(g, fIdx, function (fileObj, useThumbFallback) {
        if (!fileObj) return "";
        var r = fileObj.relPath || "";
        if (!r && fileObj.path) {
          var fp = fileObj.path;
          var wi = fp.indexOf("/webdav/");
          r = wi !== -1 ? decodeURIComponent(fp.substring(wi + 8)) : fp.replace(/^https?:\/\/[^\/]+/, "").replace(/^\/+/, "");
        }
        if (useThumbFallback) return thumbnailUrl(apiBase, r);
        return apiBase ? (apiBase + "/api/media?path=" + encodeURIComponent(r)) : (fileObj.path || "");
      });
    }

    var chkDel = document.getElementById("dupPrevCheckDel");
    if (chkDel) {
      var outChk = document.querySelector('.dup-file-chk[data-gidx="' + gIdx + '"][data-fidx="' + fIdx + '"]');
      chkDel.checked = outChk ? outChk.checked : (fIdx > 0);
      chkDel.onchange = function () {
        if (outChk) {
          outChk.checked = chkDel.checked;
          var subUi = document.getElementById("subUiModal");
          if (subUi) subUi.setAttribute("data-dirty", "1");
          var updateBtn = document.getElementById("dupDelSelBtn");
          if (updateBtn) {
            var cnt = document.querySelectorAll(".dup-file-chk:checked").length;
            updateBtn.textContent = cnt > 0 ? ("Xóa " + cnt + " mục đã chọn") : "Xóa mục đã chọn";
          }
        }
      };
    }

    modal.classList.remove("hidden");
  }

  function closeDupPreview() {
    var modal = document.getElementById("dupPreviewModal");
    if (modal) modal.classList.add("hidden");
    var vidEl = document.getElementById("dupPrevVid");
    if (vidEl) { vidEl.pause(); vidEl.src = ""; vidEl.classList.add("hidden"); }
    var imgEl = document.getElementById("dupPrevImg");
    if (imgEl) { imgEl.src = ""; imgEl.classList.add("hidden"); }
    var fbEl = document.getElementById("dupPrevFallback");
    if (fbEl) fbEl.classList.add("hidden");
    if (window.NasCompare060) window.NasCompare060.close();
    curPreviewGroup = null;
  }

  function openDupConfirmModal(paths, imgCount, vidCount, totalBytes) {
    var modal = document.getElementById("dupConfirmModal");
    var msgEl = document.getElementById("dupConfirmMsg");
    if (!modal || !msgEl) return;
    pendingDeletePaths = paths;
    var details = [];
    if (imgCount > 0) details.push('<b>' + imgCount + ' ảnh</b>');
    if (vidCount > 0) details.push('<b>' + vidCount + ' video</b>');
    var otherCount = paths.length - imgCount - vidCount;
    if (otherCount > 0) details.push('<b>' + otherCount + ' tệp khác</b>');

    msgEl.innerHTML = 'Bạn đang chọn xóa vĩnh viễn <b>' + paths.length + ' tệp</b> trùng lặp (' + details.join(', ') + ').<br>' +
      'Dung lượng dự kiến giải phóng: <b style="color:var(--ux-green);font-size:13.5px;">' + fmtBytes(totalBytes) + '</b>.<br>' +
      'Hành động này sẽ xóa các bản sao trên ổ cứng NAS và không thể hoàn tác.';
    modal.classList.remove("hidden");
  }

  function closeDupConfirmModal() {
    var modal = document.getElementById("dupConfirmModal");
    if (modal) modal.classList.add("hidden");
    pendingDeletePaths = [];
  }

  function openDupAutoCleanModal(totG, totVictims, imgVictims, vidVictims, totalWastedBytes, filterLabel) {
    var modal = document.getElementById("dupAutoCleanModal");
    var msgEl = document.getElementById("dupAutoCleanMsg");
    if (!modal || !msgEl) return;
    var html = '<div style="margin-bottom:8px;">Hệ thống sẽ duyệt qua <b>' + totG + ' nhóm</b> ' + (filterLabel || "tệp") + ' và tự động dọn sạch tất cả các bản sao thừa:</div>' +
      '<div style="background:rgba(255,255,255,0.04);border-radius:8px;padding:8px 10px;margin-bottom:8px;display:flex;flex-direction:column;gap:5px;">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;"><span>Số bản sao thừa sẽ xóa:</span><b style="color:var(--ux-red);font-size:13.5px;">' + totVictims.toLocaleString() + ' tệp</b></div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;color:var(--ux-green);"><span>Bản gốc an toàn giữ lại:</span><b style="font-size:12px;">' + totG.toLocaleString() + ' tệp gốc</b></div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;color:var(--ux-cyan);"><span>Sau khi xóa còn lại:</span><b style="font-size:12px;">0 tệp trùng</b></div>' +
        ((imgVictims > 0 || vidVictims > 0) ? ('<div style="font-size:11px;color:var(--ux-text-2);display:flex;gap:12px;border-top:1px dashed rgba(148,163,184,0.15);padding-top:4px;margin-top:2px;"><span>' + window.phosphorSvg("image") + ' Ảnh: <b>' + imgVictims + '</b></span><span>' + window.phosphorSvg("video") + ' Video: <b>' + vidVictims + '</b></span></div>') : '') +
        '<div style="display:flex;justify-content:space-between;align-items:center;border-top:1px dashed rgba(148,163,184,0.15);padding-top:4px;margin-top:2px;"><span>Dung lượng giải phóng:</span><b style="color:var(--ux-green);font-size:13.5px;">' + fmtBytes(totalWastedBytes) + '</b></div>' +
      '</div>';
    msgEl.innerHTML = html;
    modal.classList.remove("hidden");
  }

  function closeDupAutoCleanModal() {
    var modal = document.getElementById("dupAutoCleanModal");
    if (modal) modal.classList.add("hidden");
  }
  var bgTasksExpanded = false;
  var fanCustomExpanded = false;
  var selectMode = false;
  var selectedPaths = {};
  var timelineData = null;
  var timelineLoading = false;
  var lastChartSignature = "";
  var lastStorageSignature = "";
  var lastBgTasksSignature = "";

  var COLOR_GREEN = "#66bb6a";
  var COLOR_YELLOW = "#ffc400";
  var COLOR_RED = "#ef5350";
  var COLOR_BLUE = "#38bdf8";
  var COLOR_ORANGE = "#fb923c";
  var COLOR_PURPLE = "#a78bfa";
  var COLOR_PINK = "#f472b6";

  function bridge() {
    return window.NasBridge || null;
  }

  function callBridge(fn, arg, arg2, arg3, arg4, arg5) {
    var b = bridge();
    if (!b || typeof b[fn] !== "function") return;
    if (arg5 !== undefined) b[fn](arg, arg2, arg3, arg4, arg5);
    else if (arg4 !== undefined) b[fn](arg, arg2, arg3, arg4);
    else if (arg3 !== undefined) b[fn](arg, arg2, arg3);
    else if (arg2 !== undefined) b[fn](arg, arg2);
    else if (arg !== undefined) b[fn](arg);
    else b[fn]();
  }

  var toastTimer = null;
  var feedbackTimer = null;
  var toastStyles = {
    info: ["Thông tin", "M12 11v5 M12 8h.01 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0"],
    success: ["Thành công", "m5 12 4 4L19 6"],
    warning: ["Cảnh báo", "M12 9v4 M12 17h.01 M10.3 4.8 3 18a1 1 0 0 0 .9 1.5h16.2A1 1 0 0 0 21 18L13.7 4.8a2 2 0 0 0-3.4 0Z"],
    error: ["Lỗi", "m9 9 6 6m0-6-6 6 M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0"]
  };
  function showToast(msg, kind, options) {
    if (kind && kind !== "info") {
      showFeedback(msg, kind);
      return;
    }
    if (window.NasToastNotifications) {
      window.NasToastNotifications.post(msg, options);
      return;
    }
    var el = document.getElementById("uxToast");
    if (!el) return;
    el.textContent = msg;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      el.classList.remove("show");
      el.textContent = "";
    }, 4500);
  }

  function showFeedback(message, kind) {
    var dialog = document.getElementById("feedbackDialog");
    var style = toastStyles[kind];
    dialog.dataset.kind = kind;
    dialog.querySelector("path").setAttribute("d", style[1]);
    document.getElementById("feedbackTitle").textContent = style[0];
    document.getElementById("feedbackMessage").textContent = message;
    clearTimeout(feedbackTimer);
    dialog.classList.remove("is-gone");
    if (dialog.classList.contains("hidden")) {
      dialog.classList.add("is-pre");
      dialog.classList.remove("hidden");
      dialog.querySelector(".u436-d").getBoundingClientRect();
      dialog.classList.remove("is-pre");
    }
    syncDialogs();
  }

  function closeFeedback(immediate) {
    var dialog = document.getElementById("feedbackDialog");
    if (!immediate && dialog.classList.contains("is-gone")) return;
    clearTimeout(feedbackTimer);
    if (!immediate && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      dialog.classList.add("is-gone");
      feedbackTimer = setTimeout(function () { closeFeedback(true); }, 320);
      return;
    }
    dialog.classList.add("hidden");
    dialog.classList.remove("is-gone");
    syncDialogs();
  }

  function fmtBytes(bytes) {
    var n = Number(bytes || 0);
    if (n >= 1099511627776) return (n / 1099511627776).toFixed(2) + " TB";
    if (n >= 1073741824) return (n / 1073741824).toFixed(2) + " GB";
    if (n >= 1048576) return (n / 1048576).toFixed(1) + " MB";
    if (n >= 1024) return (n / 1024).toFixed(1) + " KB";
    return n + " B";
  }

  function fmtCount(n) {
    n = Number(n || 0);
    if (n >= 1000) return (n / 1000).toFixed(1) + "K";
    return String(n);
  }

  function cpuTempColor(v) {
    if (v >= 80) return COLOR_RED;
    if (v >= 60) return COLOR_YELLOW;
    return COLOR_GREEN;
  }

  function hddTempColor(v) {
    if (v >= 55) return COLOR_RED;
    if (v >= 45) return COLOR_YELLOW;
    return COLOR_GREEN;
  }

  function pctColor(v) {
    if (v >= 90) return COLOR_RED;
    if (v >= 70) return COLOR_YELLOW;
    return COLOR_GREEN;
  }

  function lerpHex(hexA, hexB, t) {
    var a = parseInt(hexA.slice(1), 16);
    var b = parseInt(hexB.slice(1), 16);
    var r = Math.round(((a >> 16) & 255) + (((b >> 16) & 255) - ((a >> 16) & 255)) * t);
    var g = Math.round(((a >> 8) & 255) + (((b >> 8) & 255) - ((a >> 8) & 255)) * t);
    var bl = Math.round((a & 255) + ((b & 255) - (a & 255)) * t);
    return "rgb(" + r + "," + g + "," + bl + ")";
  }

  function freshnessText(tsMs) {
    if (!tsMs || tsMs <= 0) return "Đang chờ dữ liệu";
    var ageSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
    if (ageSec < 10) return "Vừa cập nhật";
    if (ageSec < 60) return "Cập nhật " + ageSec + " giây trước";
    if (ageSec < 3600) return "Cập nhật " + Math.floor(ageSec / 60) + " phút trước";
    return "Dữ liệu trễ " + Math.floor(ageSec / 3600) + " giờ";
  }

  var modalCloseButtons = {
    fileActionModal: "modalCancelBtn", fileDeleteDialog: "fileDeleteCancel", processModal: "procCloseBtn",
    smartModal: "smartCloseBtn", toolboxModal: "toolboxCloseBtn",
    autoBackupModal: "abCloseBtn", smbModal: "smbCloseBtn",
    dockerModal: "dockerCloseBtn",
    livestreamModal: "liveCloseBtn", subUiModal: "subUiCloseBtn",
    dupPreviewModal: "dupPrevCloseBtn", dupConfirmModal: "dupConfirmCloseBtn",
    dupAutoCleanModal: "dupAutoCleanCloseBtn", feedbackDialog: "feedbackCloseBtn",
    fileUploadDialog: "fileUploadCloseBtn", shareModal: "shareCloseBtn",
    commandPaletteModal: "u046CloseBtn", archiveProgressModal: "arcCloseBtn",
    photoViewerModal: "pvCloseBtn", ipApprovalModal: "ipAppHiddenCloseBtn",
    createFolderModal: "cfCloseBtn", textViewerModal: "tvCloseBtn",
    videoViewerModal: "vvCloseBtn", biometricLockModal: "bioLockHiddenCloseBtn"
  };
  var activeDialog = null;
  var dialogOpeners = new WeakMap();

  function openDialogs() {
    return Array.from(document.querySelectorAll(".ux-modal-backdrop:not(.hidden)")).sort(function (a, b) {
      return Number(getComputedStyle(a).zIndex) - Number(getComputedStyle(b).zIndex);
    });
  }

  function syncAndroidModalVisibility() {
    var logsOpen = window.NasSystemLogNotifications && window.NasSystemLogNotifications.isOpen();
    var accountOpen = document.getElementById("accountTrigger").getAttribute("aria-expanded") === "true";
    var searchOpen = window.NasSearchAutocomplete && window.NasSearchAutocomplete.isOpen();
    var createMenuOpen = window.NasFileCreateMenu && window.NasFileCreateMenu.isOpen();
    var bnav = document.getElementById("nasBottomNav");
    if (bnav) bnav.classList.toggle("is-hidden", !!(activeDialog || logsOpen));
    callBridge("onModalVisibilityChanged", !!(activeDialog || logsOpen || accountOpen || searchOpen || createMenuOpen));
  }

  function syncDialogs() {
    var dialogs = openDialogs();
    var next = dialogs[dialogs.length - 1] || null;
    if (next === activeDialog) return;
    if (next && window.NasSystemLogNotifications) window.NasSystemLogNotifications.close(false);
    var previous = activeDialog;
    var restore = previous && dialogOpeners.get(previous);
    if (next && !dialogOpeners.has(next)) {
      dialogOpeners.set(next, previous && previous.classList.contains("hidden") ? restore : document.activeElement);
    }
    activeDialog = next;
    document.querySelectorAll(".topbar, section[id^='view-']").forEach(function (section) {
      section.inert = !!next;
    });
    document.querySelectorAll(".ux-modal-backdrop").forEach(function (dialog) {
      dialog.inert = dialog !== next;
      dialog.querySelector(".ux-modal").setAttribute("aria-modal", dialog === next ? "true" : "false");
      if (dialog.classList.contains("hidden")) dialogOpeners.delete(dialog);
    });
    if (restore && restore.isConnected && !restore.closest(".hidden, [inert]") &&
        (!next || next.contains(restore))) {
      restore.focus({preventScroll: true});
    } else if (next) {
      (document.getElementById(modalCloseButtons[next.id]) || next.querySelector(".ux-modal")).focus();
    }
    syncAndroidModalVisibility();
  }

  function closeTopModal(immediate) {
    var dialogs = openDialogs();
    var next = dialogs[dialogs.length - 1];
    if (!immediate && next && next.id === "videoViewerModal" && next.classList.contains("vv-is-full")) {
      setVideoFullscreen(false);
      return true;
    }
    if (!next) {
      if (window.NasFileCreateMenu && window.NasFileCreateMenu.close(!immediate)) return true;
      var logs = window.NasSystemLogNotifications;
      if (logs && (immediate ? logs.close(false) : logs.back())) return true;
      if (window.NasAccountMenu && window.NasAccountMenu.close(true)) return true;
      return !!(window.NasSearchAutocomplete && window.NasSearchAutocomplete.closeAll());
    }
    if (next.id === "feedbackDialog") {
      closeFeedback(immediate === true);
      return true;
    }
    if (next.id === "fileDeleteDialog") {
      if (immediate === true) closeFileDeleteConfirmation();
      else cancelFileDeleteConfirmation();
      return true;
    }
    var close = document.getElementById(modalCloseButtons[next.id]);
    if (close) close.click();
    else next.classList.add("hidden");
    syncDialogs();
    return true;
  }

  var fileDeleteAction = null;
  var fileDeleteConfirmed = false;
  var fileDeleteTimer = null;

  function openFileDeleteConfirmation(title, subject, containsFolder, opener, action, permanentMode) {
    var dialog = document.getElementById("fileDeleteDialog");
    if (!dialog.classList.contains("hidden")) return;
    var warning = containsFolder ? "Thao tác bao gồm toàn bộ nội dung trong thư mục. " : "";
    if (permanentMode || isTrashView()) {
      warning += "Mục đang nằm trong Thùng rác sẽ bị XÓA VĨNH VIỄN khỏi ổ đĩa NAS và không thể khôi phục.";
    } else {
      warning += "Mục sẽ được chuyển an toàn vào Thùng rác NAS để có thể khôi phục khi cần.";
    }
    document.getElementById("fileDeleteTitle").textContent = title;
    document.getElementById("fileDeleteSubject").textContent = subject;
    document.getElementById("fileDeleteWarning").textContent = warning;
    fileDeleteAction = action;
    dialogOpeners.set(dialog, opener);
    dialog.classList.add("is-pre");
    dialog.classList.remove("hidden");
    void dialog.offsetWidth;
    dialog.classList.remove("is-pre");
    syncDialogs();
  }

  function lockFileDeleteButtons(locked) {
    ["fileDeleteCancel", "fileDeleteConfirm"].forEach(function (id) {
      var button = document.getElementById(id);
      if (locked) button.setAttribute("aria-disabled", "true");
      else button.removeAttribute("aria-disabled");
    });
  }

  function exitFileDeleteConfirmation() {
    var dialog = document.getElementById("fileDeleteDialog");
    dialog.classList.add("is-gone");
    var reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    fileDeleteTimer = setTimeout(closeFileDeleteConfirmation, reducedMotion ? 300 : 900);
  }

  function cancelFileDeleteConfirmation() {
    if (!fileDeleteAction) return;
    fileDeleteAction = null;
    lockFileDeleteButtons(true);
    exitFileDeleteConfirmation();
  }

  function closeFileDeleteConfirmation() {
    var dialog = document.getElementById("fileDeleteDialog");
    clearTimeout(fileDeleteTimer);
    var actionModal = document.getElementById("fileActionModal");
    var returnTarget = fileDeleteConfirmed && dialogOpeners.get(actionModal);
    if (fileDeleteConfirmed) actionModal.classList.add("hidden");
    fileDeleteConfirmed = false;
    fileDeleteAction = null;
    dialog.classList.add("hidden");
    dialog.classList.remove("is-del", "is-gone", "is-pre");
    lockFileDeleteButtons(false);
    document.getElementById("fileDeleteStatus").textContent = "";
    syncDialogs();
    if (returnTarget && returnTarget.isConnected && !returnTarget.closest(".hidden, [inert]")) {
      returnTarget.focus({ preventScroll: true });
    }
  }

  function bindDialogNavigation() {
    var observer = new MutationObserver(syncDialogs);
    document.querySelectorAll(".ux-modal-backdrop").forEach(function (backdrop) {
      var dialog = backdrop.querySelector(".ux-modal");
      if (!dialog.hasAttribute("role")) dialog.setAttribute("role", "dialog");
      dialog.tabIndex = -1;
      var title = dialog.querySelector(".card-title, #modalFileName");
      if (title) {
        if (!title.id) title.id = backdrop.id + "Title";
        dialog.setAttribute("aria-labelledby", title.id);
      }
      var close = document.getElementById(modalCloseButtons[backdrop.id]);
      if (close && !close.hasAttribute("aria-label")) close.setAttribute("aria-label", "Đóng hộp thoại");
      observer.observe(backdrop, {attributes: true, attributeFilter: ["class"]});
      var noBackdropDismiss = {
        biometricLockModal: 1, ipApprovalModal: 1, fileDeleteDialog: 1,
        dupConfirmModal: 1, dupAutoCleanModal: 1, fileActionModal: 1, toolboxModal: 1
      };
      // Các Bottom Sheet #336 tự xử lý chạm nền/kéo để đóng → không gắn trùng handler.
      var isSheet336 = !!(window.NasBottomSheet336 && window.NasBottomSheet336.isSheet(backdrop.id));
      if (!noBackdropDismiss[backdrop.id] && !isSheet336) {
        backdrop.addEventListener("click", function (ev) {
          if (ev.target === backdrop) {
            var btn = document.getElementById(modalCloseButtons[backdrop.id]);
            if (btn) btn.click();
            else backdrop.classList.add("hidden");
          }
        });
      }
    });
    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && closeTopModal()) {
        event.preventDefault();
        return;
      }
      if (event.key === "Tab" && activeDialog) {
        var stops = Array.from(activeDialog.querySelectorAll("button, input, select, textarea, a[href], [tabindex]"))
          .filter(function (e) { return e.tabIndex >= 0 && !e.disabled && e.getClientRects().length; });
        var index = stops.indexOf(document.activeElement);
        if (!stops.length || index < 0 || (event.shiftKey ? index === 0 : index === stops.length - 1)) {
          event.preventDefault();
          (stops[event.shiftKey ? stops.length - 1 : 0] || activeDialog.querySelector(".ux-modal")).focus();
        }
      }
      var target = event.target.closest("[role='button']");
      if (target && (event.key === "Enter" || event.key === " ")) {
        event.preventDefault();
        if (!event.repeat) target.click();
      }
    });
  }

  function formatThumbBlockReason(raw) {
    var r = String(raw || "").trim().toLowerCase();
    if (!r) return "";
    if (r.indexOf("livestream") !== -1) return "đang ghi Livestream";
    if (r.indexOf("ytdlp") !== -1 || r.indexOf("social") !== -1) return "đang tải Video MXH";
    if (r.indexOf("usb") !== -1) return "đang nhập từ USB";
    if (r.indexOf("sync") !== -1 || r.indexOf("backup") !== -1 || r.indexOf("upload") !== -1) return "đang đồng bộ tệp";
    if (r.indexOf("hdd_hot") !== -1) return "chờ hạ nhiệt ổ cứng";
    if (r.indexOf("overload") !== -1 || r.indexOf("busy") !== -1) return "nhường tải hệ thống";
    return raw;
  }

  function thumbnailStatus(th) {
    var raw = String(th.actualStatus || "");
    var parts = raw.split(":");
    var code = parts[0];
    var reasonPart = parts.slice(1).join(":");
    var scanP = Number(th.scanProgress || 0);
    var scanT = Number(th.scanTotal || 0);
    if (code === "scanning_eco") return "Đang quét êm (Eco)";
    if (code === "scanning" || th.running) return "Đang quét";
    if (code === "complete" || (!th.running && !th.paused && th.workState === "complete" && scanT > 0 && scanP >= scanT)) {
      return "Đã hoàn tất 100%";
    }
    if (code === "paused" || th.paused) {
      var reasonLbl = formatThumbBlockReason(reasonPart || (th.blockReasons && th.blockReasons.join(",")) || "");
      return reasonLbl ? ("Tạm hoãn • " + reasonLbl) : "Đang tạm dừng";
    }
    if (code === "index_not_ready") {
      return scanT > 0 ? "Đang đồng bộ mục lục" : "Đang chờ danh mục tệp";
    }
    if (code === "idle" || !code) return (scanT > 0 && scanP >= scanT) ? "Đã hoàn tất 100%" : "Sẵn sàng";
    return "Sẵn sàng";
  }

  function renderView() {
    var views = ["dashboard", "apps", "files", "system", "more"];
    views.forEach(function (v) {
      var el = document.getElementById("view-" + v);
      if (el) el.classList.toggle("hidden", v !== currentView);
    });
    var titles = {
      dashboard: ["Trang chủ NAS", "Giám sát & Thống kê WebDAV"],
      apps: ["Ứng dụng NAS", "Công cụ thông minh & Tiện ích"],
      files: ["Quản lý Tệp", "Duyệt, xem ảnh & phát Video"],
      system: ["Hệ thống NAS", "Tiến trình nền & Dịch vụ"],
      more: ["Thêm", "Tài khoản & Thiết lập"]
    };
    var pair = titles[currentView] || titles.dashboard;
    document.getElementById("topTitle").textContent = pair[0];
    document.getElementById("topSub").textContent = pair[1];
    var navBar = document.getElementById("nasBottomNav");
    var navOrder = { dashboard: 0, apps: 1, files: 2, system: 3 };
    if (navBar) {
      var navIdx = Object.prototype.hasOwnProperty.call(navOrder, currentView) ? navOrder[currentView] : 0;
      navBar.style.setProperty("--nav-idx", String(navIdx));
    }
    document.querySelectorAll("#nasBottomNav [data-nav-tab]").forEach(function (btn) {
      var active = btn.getAttribute("data-nav-tab") === currentView;
      btn.classList.toggle("active", active);
      if (active) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });
  }

  function updateStatText(cell, value) {
    if (!cell) return;
    if (window.NasStatsMotion) window.NasStatsMotion.setText(cell, value);
    else cell.textContent = value;
  }

  function renderState() {
    if (!state) return;

    // Connection badge
    var connText = document.getElementById("connText");
    var connDot = document.getElementById("connDot");
    connText.textContent = state.connLabel || "NAS";
    connDot.className = "dot" + (state.connOk ? "" : " err");
    if (window.NasAccountMenu) window.NasAccountMenu.update(state);
    renderScreenRecBanner();
    renderBiometricLockModal();
    renderArchiveProgressModal();
    renderIpApprovalModal();

    // Sync smooth timer states & background tasks globally across all tabs
    var dupForTimer = (state && (state.duplicate || (state.bgTasks && state.bgTasks.dup))) || {};
    syncDupTimer(dupForTimer);
    var bakForTimer = (state && state.bgTasks && state.bgTasks.backup) || {};
    syncBakTimer(bakForTimer);
    var liveJobsForTimer = (state && state.livestream && state.livestream.jobs) || [];
    syncLiveJobTimers(liveJobsForTimer);
    renderBgTasks();
    if (window.NasSystemLogNotifications) window.NasSystemLogNotifications.update((state && state.logs) || []);

    // More tab fields
    document.getElementById("moreUser").textContent = state.user || "admin";
    document.getElementById("moreUrl").textContent = (state.baseUrl || "") + " (" + (state.connLabel || "") + ")";
    document.getElementById("moreVersion").textContent = "Phiên bản " + (state.versionName || "1.0");

    // Refresh any open modal even when viewing Files tab!
    if (!document.getElementById("processModal").classList.contains("hidden")) renderProcesses();
    if (!document.getElementById("smartModal").classList.contains("hidden")) renderSmartModal();
    if (!document.getElementById("toolboxModal").classList.contains("hidden")) renderToolboxModal();
    if (!document.getElementById("autoBackupModal").classList.contains("hidden")) renderAutoBackupModal();
    if (!document.getElementById("smbModal").classList.contains("hidden")) renderSmbModal();
    if (!document.getElementById("dockerModal").classList.contains("hidden")) renderDockerModal();
    if (!document.getElementById("livestreamModal").classList.contains("hidden")) renderLivestreamModal();
    if (!document.getElementById("subUiModal").classList.contains("hidden")) renderSubUiModal(true);

    if (currentView === "files") return;

    // Storage
    var st = state.storage || {};
    var freshEl = document.getElementById("storageFreshBadge");
    freshEl.textContent = (st.partial ? "Đang cập nhật • " : "") + freshnessText(st.updatedAtMs);
    updateStatText(document.getElementById("storageSummaryLine"), "Đã quét " + fmtCount(st.totalFiles) + " tệp • " + (st.totalDirs || 0) + " thư mục • " + fmtBytes(st.totalBytes));

    var stSig = JSON.stringify([st.updatedAtMs, st.totalFiles, st.totalDirs, st.totalBytes, st.byType, st.largest]);
    if (stSig !== lastStorageSignature) {
      lastStorageSignature = stSig;
      var catDefs = [
        ["image", "Ảnh", COLOR_BLUE],
        ["video", "Video", COLOR_ORANGE],
        ["doc", "Tài liệu", COLOR_GREEN],
        ["audio", "Nhạc", COLOR_PURPLE],
        ["archive", "Nén", COLOR_YELLOW],
        ["other", "Khác", "#94a3b8"]
      ];
      var categories = st.byType || {};
      var categoryBytes = catDefs.map(function (def) {
        var bytes = Number((categories[def[0]] || {}).bytes);
        return Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
      });
      var categoryCounts = catDefs.map(function (def) {
        var count = Number((categories[def[0]] || {}).files);
        return Number.isFinite(count) && count > 0 ? count : 0;
      });
      var categorizedFiles = categoryCounts.reduce(function (sum, count) { return sum + count; }, 0);
      window.NasStorageMeter.render(catDefs.map(function (def, index) {
        return {
          label: def[1], color: def[2], files: categoryCounts[index].toLocaleString("vi-VN"),
          size: fmtBytes(categoryBytes[index]),
          percent: categorizedFiles ? categoryCounts[index] / categorizedFiles * 100 : 0
        };
      }), Number(st.totalFiles || 0).toLocaleString("vi-VN") + " tệp trong catalogue");

      var largestHtml = "";
      (st.largest || []).slice(0, 5).forEach(function (f) {
        var name = String(f.path || "").split("/").pop();
        largestHtml += '<div class="file-row"><span class="file-name">' + name.replace(/&/g, "&amp;").replace(/</g, "&lt;") + '</span><span class="file-size">' + fmtBytes(f.bytes) + '</span></div>';
      });
      document.getElementById("storageLargest").innerHTML = largestHtml || '<div class="list-sub">Chưa có dữ liệu</div>';
      if (window.NasTreemap152) window.NasTreemap152.update(st);
    }

    // System Gauges
    var sys = state.system || {};
    var cpuPct = Number(sys.cpuPercent || 0);
    var cpuTemp = Number(sys.cpuTemp || 0);
    updateStatText(document.getElementById("cpuVal"), cpuPct.toFixed(1) + "%");
    updateStatText(document.getElementById("cpuSub"), (cpuTemp > 0 ? cpuTemp.toFixed(0) + "°C" : "--"));
    var cpuBar = document.getElementById("cpuBar");
    cpuBar.style.width = Math.min(100, Math.max(2, cpuPct)) + "%";
    cpuBar.style.background = cpuTemp > 0 ? cpuTempColor(cpuTemp) : pctColor(cpuPct);

    var ramPct = Number(sys.ramPercent || 0);
    updateStatText(document.getElementById("ramVal"), sys.ram || "--");
    updateStatText(document.getElementById("ramSub"), ramPct.toFixed(1) + "%");
    var ramBar = document.getElementById("ramBar");
    ramBar.style.width = Math.min(100, Math.max(2, ramPct)) + "%";
    ramBar.style.background = pctColor(ramPct);

    var diskPct = Number(sys.diskPercent || 0);
    updateStatText(document.getElementById("diskVal"), sys.diskCap || "--");
    updateStatText(document.getElementById("diskSub"), "Đã dùng " + diskPct.toFixed(1) + "%");
    var diskBar = document.getElementById("diskBar");
    diskBar.style.width = Math.min(100, Math.max(2, diskPct)) + "%";
    diskBar.style.background = pctColor(diskPct);

    var smartStatus = String(sys.smartStatus || "UNKNOWN").toUpperCase();
    var smartColor = COLOR_GREEN;
    var smartW = 100;
    if (smartStatus.indexOf("FAILED") >= 0) smartColor = COLOR_RED;
    else if (smartStatus.indexOf("EMMC") >= 0) smartColor = COLOR_BLUE;
    else if (smartStatus.indexOf("PASSED") < 0 && smartStatus !== "OK") { smartColor = "#64748b"; smartW = 0; }
    updateStatText(document.getElementById("smartVal"), smartStatus);
    updateStatText(document.getElementById("smartSub"), sys.hddTemp || "--");
    var smartBar = document.getElementById("smartBar");
    smartBar.style.width = smartW + "%";
    smartBar.style.background = smartColor;

    // Fan
    updateStatText(document.getElementById("fanStatusText"), sys.fanStatus || "--");
    var fanSvg = document.getElementById("fanSvgIco");
    if (fanSvg) {
      var fanRunning = sys.fanStatus && sys.fanStatus !== "Dừng" && sys.fanStatus.toLowerCase().indexOf("dừng") === -1 && sys.fanStatus !== "--" && sys.fanStatus !== "0%";
      fanSvg.classList.toggle("fan-spinning", !!fanRunning);
    }
    var isCustom = sys.fanMode === "custom";
    document.querySelectorAll("[data-fan]").forEach(function (btn) {
      var bMode = btn.getAttribute("data-fan");
      btn.classList.toggle("active", bMode === sys.fanMode);
      if (bMode === "custom") {
        btn.innerHTML = "Tùy chỉnh " + (isCustom ? window.phosphorSvg(fanCustomExpanded ? "caret-up" : "caret-down") : "");
      }
    });
    var onT = Math.round(Number(sys.fanOnTemp || 42));
    var offT = Math.round(Number(sys.fanOffTemp || 40));
    var ruleHint = document.getElementById("fanRuleHint");
    if (ruleHint) {
      if (sys.fanMode === "auto") {
        ruleHint.textContent = "Tự động (theo HDD): ≥42°C chạy 30% • ≥47°C 60% • ≥52°C 100% • ≤40°C dừng (CPU≥75°C / HDD≥60°C ép 100%)";
        ruleHint.style.cursor = "default";
      } else if (sys.fanMode === "custom") {
        ruleHint.textContent = "Tùy chỉnh (theo HDD): Bật ≥ " + onT + "°C • Tắt ≤ " + offT + "°C (+5°C/+10°C tăng tốc 60%/100%)";
        ruleHint.style.cursor = "pointer";
      } else {
        ruleHint.textContent = "Quạt đang tắt thủ công (chỉ ép chạy nếu quá nhiệt khẩn cấp).";
        ruleHint.style.cursor = "default";
      }
    }
    var customBox = document.getElementById("fanCustomBox");
    if (customBox) {
      if (!isCustom) {
        fanCustomExpanded = false;
        customBox.classList.add("hidden");
      } else {
        customBox.classList.toggle("hidden", !fanCustomExpanded);
        if (fanCustomExpanded && !customBox.getAttribute("data-dirty")) {
          var onSl = document.getElementById("fanOnSlider");
          var offSl = document.getElementById("fanOffSlider");
          if (onSl) { onSl.value = onT; document.getElementById("fanOnVal").textContent = onT + "°C"; }
          if (offSl) { offSl.value = offT; document.getElementById("fanOffVal").textContent = offT + "°C"; }
          if (window.NasSlider017) window.NasSlider017.sync();
        }
      }
    }

    // System tab
    var th = state.thumb || {};
    var bgTh = (state.bgTasks && state.bgTasks.thumb) || {};
    if (!th.blockReasons || !th.blockReasons.length) {
      if (bgTh.lastFile && String(bgTh.lastFile).indexOf("Tạm dừng:") === 0) {
        th = Object.assign({}, th, {
          blockReasons: [String(bgTh.lastFile).replace("Tạm dừng:", "").trim()]
        });
      }
    }
    var thBadgeEl = document.getElementById("thumbStatusBadge");
    var thStatusTxt = thumbnailStatus(th);
    updateStatText(thBadgeEl, thStatusTxt);
    if (thBadgeEl) {
      thBadgeEl.style.color = thStatusTxt.indexOf("100%") !== -1
        ? "var(--ux-green)"
        : (th.running ? "var(--ux-cyan)" : (th.paused ? "var(--ux-amber, #fbbf24)" : ""));
    }
    var scanP = Number(th.scanProgress || 0);
    var rawTotal = Number(th.scanTotal || 0);
    var scanT = Math.max(1, rawTotal || 1);
    var thPct = rawTotal > 0 ? Math.min(100, (scanP / scanT) * 100) : 0;
    var detailParts = [];
    if (rawTotal > 0 && scanP >= rawTotal && !th.running) {
      detailParts.push("Đã rà soát đủ " + scanP.toLocaleString() + " / " + rawTotal.toLocaleString() + " tệp ảnh & video (100%)");
    } else {
      detailParts.push("Đã rà soát " + scanP.toLocaleString() + " / " + rawTotal.toLocaleString() + " tệp ảnh & video (" + thPct.toFixed(1) + "%)");
    }
    if (th.running && th.lastFile && String(th.lastFile).indexOf("Tạm dừng:") !== 0) {
      detailParts.push(th.lastFile);
    }
    if (th.running && th.etaFmt && th.etaFmt !== "--:--") {
      detailParts.push("ETA " + th.etaFmt);
    }
    updateStatText(document.getElementById("thumbDetailText"), detailParts.join(" • "));
    var thBarEl = document.getElementById("thumbBar");
    if (thBarEl) {
      thBarEl.style.width = thPct.toFixed(1) + "%";
      thBarEl.style.background = (rawTotal > 0 && scanP >= rawTotal && !th.running) ? "var(--ux-green)" : "var(--ux-cyan)";
    }
    document.getElementById("backupStatusSub").textContent = state.backupSub || "Đồng bộ tự động ảnh & video lên NAS";
    updateStatText(document.getElementById("sysSmartLine"), smartStatus + " • " + (sys.hddTemp || "--"));
    document.getElementById("sysOmvLine").textContent = sys.omvInfo || "OpenMediaVault";
    var al = state.alerts || {};
    var alBox = document.getElementById("alertCard");
    if (alBox && !alBox.getAttribute("data-dirty")) {
      document.getElementById("alertEnabledChk").checked = al.enabled !== false;
      document.getElementById("alertHddInput").value = al.hddTemp || 50;
      document.getElementById("alertCpuInput").value = al.cpuTemp || 90;
      document.getElementById("alertDiskInput").value = al.diskPct || 90;
      document.getElementById("alertSmartChk").checked = al.smart !== false;
      if (window.NasStepper018) window.NasStepper018.sync();
    }
    if (window.NasStatusNet238) window.NasStatusNet238.updateSystem(state);

    // Range & tab UI
    if (state && typeof state.metricsHours === "number" && (state.metricsHours === 1 || state.metricsHours === 6 || state.metricsHours === 24)) {
      chartRange = state.metricsHours;
    }
    document.querySelectorAll("[data-range]").forEach(function (btn) {
      btn.classList.toggle("active", Number(btn.getAttribute("data-range")) === chartRange);
    });
    document.querySelectorAll("[data-chart-tab]").forEach(function (btn) {
      btn.classList.toggle("active", Number(btn.getAttribute("data-chart-tab")) === chartTab);
    });
    document.getElementById("zoomResetBtn").textContent = zoomScale.toFixed(1) + "x";

    drawChart();
  }

  function isImgFile(name) {
    return /\.(jpg|jpeg|png|webp|gif|bmp|heic|heif)$/i.test(name || "");
  }
  function isVidFile(name) {
    return /\.(mp4|mkv|avi|mov|mpg|mpeg|wmv|flv|ts|m4v|webm|3gp|m2ts|mts|vob|ogv|asf|m2v|3g2|rm|rmvb)$/i.test(name || "");
  }
  function isZipFile(name) {
    return /\.zip$/i.test(name || "");
  }

  function syncBatchBar(itemsMap) {
    var keys = Object.keys(selectedPaths);
    var bar = document.getElementById("batchActionBar");
    var selBtn = document.getElementById("fileSelectBtn");
    if (selectMode && window.NasFileCreateMenu) window.NasFileCreateMenu.close(false);
    document.getElementById("filesContainer").classList.toggle("file-selection-active", selectMode);
    document.getElementById("filesActionsBar").classList.toggle("hidden", selectMode);
    document.getElementById("filesSortBar").classList.toggle("hidden", selectMode || fileFilter === "timeline");
    if (selBtn) {
      selBtn.classList.toggle("active", selectMode);
      selBtn.setAttribute("aria-pressed", String(selectMode));
    }
    if (!bar) return;
    bar.classList.toggle("hidden", !selectMode);
    var all = document.getElementById("batchSelectAllBtn");
    all.disabled = currentRenderedFiles.length === 0;
    var allSelected = !all.disabled && currentRenderedFiles.every(function (item) {
      return selectedPaths[item.path];
    });
    all.setAttribute("aria-pressed", String(allSelected));
    all.setAttribute("aria-label", allSelected ? "Bỏ chọn tất cả" : "Chọn tất cả");
    all.title = allSelected ? "Bỏ chọn tất cả" : "Chọn tất cả các mục đang hiển thị";
    document.getElementById("batchDeleteBtn").disabled = keys.length === 0;
    document.getElementById("batchDownloadBtn").disabled = isTrashView() || !keys.some(function (path) {
      return itemsMap[path] && !itemsMap[path].isDir;
    });
    var count = document.getElementById("batchCountText");
    var countText = keys.length.toLocaleString("vi-VN") + " mục";
    if (count.textContent !== countText) count.textContent = countText;
    var restoreBtn = document.getElementById("batchRestoreBtn");
    if (restoreBtn) {
      restoreBtn.classList.toggle("hidden", !isTrashView());
      restoreBtn.disabled = keys.length === 0;
    }
    var shareBtn = document.getElementById("batchShareBtn");
    if (shareBtn) {
      var singleItem = keys.length === 1 ? itemsMap[keys[0]] : null;
      shareBtn.disabled = !(singleItem && !singleItem.isDir) || isTrashView();
    }
  }

  function setRenderedFiles(items) {
    currentRenderedFiles = items;
    var visible = new Set(items.map(function (item) { return item.path; }));
    Object.keys(selectedPaths).forEach(function (path) {
      if (!visible.has(path)) delete selectedPaths[path];
    });
  }

  function selectionAttributes(isSelected) {
    return selectMode ? ' tabindex="0" role="checkbox" aria-checked="' + isSelected + '"' : "";
  }

  function selectionBadge(isSelected) {
    return selectMode ? '<span class="file-selection-check" aria-hidden="true"><span class="sel-check">' +
      (isSelected ? window.phosphorSvg("check") : "") + '</span></span>' : "";
  }

  function updateFileSelection(container) {
    var itemsMap = Object.create(null);
    currentRenderedFiles.forEach(function (item) { itemsMap[item.path] = item; });
    container.querySelectorAll("[data-fidx]").forEach(function (row) {
      var item = currentRenderedFiles[Number(row.getAttribute("data-fidx"))];
      if (!item) return;
      var selected = !!selectedPaths[item.path];
      row.classList.toggle("selected", selected);
      row.setAttribute("aria-checked", String(selected));
      var check = row.querySelector(".sel-check");
      if (check) check.innerHTML = selected ? window.phosphorSvg("check") : "";
    });
    syncBatchBar(itemsMap);
  }

  function updateFilesCount(directories, files) {
    var labels = [];
    if (directories > 0) labels.push(directories.toLocaleString("vi-VN") + " thư mục");
    if (files > 0) labels.push(files.toLocaleString("vi-VN") + " tệp");
    document.getElementById("filesCountBadge").textContent = directories === null ? "…" : labels.join(" / ");
  }

  function renderTimeline(container, apiBase) {
    window.NasBreadcrumb.render("Dòng thời gian Ảnh", [], "");
    if (timelineLoading) {
      setRenderedFiles([]);
      syncBatchBar({});
      updateFilesCount(null);
      container.className = "files-center-state";
      container.innerHTML = '<div class="ux-spinner"></div><div style="font-size:13px;color:var(--ux-text-2);font-weight:600;">Đang tải dòng thời gian ảnh...</div>';
      return;
    }
    var items = (timelineData && timelineData.items) || [];
    updateFilesCount(0, Number((timelineData && timelineData.total) || items.length));
    if (items.length === 0) {
      setRenderedFiles([]);
      syncBatchBar({});
      container.className = "files-center-state";
      container.innerHTML =
        '<div class="u088-empty">' +
          '<div class="u088-art" aria-hidden="true">' +
            window.phosphorSvg("image") +
          '</div>' +
          '<div class="u088-title">Chưa có ảnh trong dòng thời gian</div>' +
          '<div class="u088-sub">Ảnh sẽ xuất hiện tại đây sau khi NAS hoàn tất lập chỉ mục.</div>' +
        '</div>';
      return;
    }
    var groups = {};
    var order = [];
    items.forEach(function (it) {
      var d = it.mtime ? new Date(it.mtime * 1000) : null;
      var label = (d && !isNaN(d.getTime()))
        ? ("Tháng " + String(d.getMonth() + 1).padStart(2, "0") + " / " + d.getFullYear())
        : "Khác";
      if (!groups[label]) { groups[label] = []; order.push(label); }
      groups[label].push(it);
    });
    container.className = "";
    var html = "";
    setRenderedFiles(items);
    order.forEach(function (label) {
      html += '<div class="timeline-group-title">' + label + ' (' + groups[label].length + ')</div><div class="files-grid">';
      groups[label].forEach(function (it) {
        var idx = items.indexOf(it);
        var isSel = !!selectedPaths[it.path];
        var selBadge = selectionBadge(isSel);
        var thumbUrl = thumbnailUrl(apiBase, it.relPath, it);
        var safeName = escHtml(it.name);
        html += '<div class="f-tile' + (isSel ? ' selected' : '') + '" data-fidx="' + idx + '"' + selectionAttributes(isSel) + '>' +
          selBadge +
          '<div class="f-thumb"><img class="u258-img" loading="lazy" decoding="async" draggable="false" style="pointer-events:none;-webkit-user-drag:none;" src="' + thumbUrl + '" /></div>' +
          '<div class="f-name">' + safeName + '</div>' +
        '</div>';
      });
      html += '</div>';
    });
    container.innerHTML = html;
    if (window.NasFilesMotion) window.NasFilesMotion.bindImages(container);
    var tlMap = {};
    items.forEach(function (f) { tlMap[f.path] = f; });
    syncBatchBar(tlMap);
  }

  var lastFilesRenderSig = "";
  var lastFilesViewMode = "grid3";
  var currentRenderedFiles = [];

  function updateViewToggleUI() {
    var ico = document.getElementById("fileViewToggleIco");
    var txt = document.getElementById("fileViewToggleText");
    if (!ico || !txt) return;
    if (fileViewMode === "grid3") {
      ico.innerHTML = '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/>';
      txt.textContent = "Lưới lớn";
    } else if (fileViewMode === "grid6") {
      ico.innerHTML = '<rect x="3" y="3" width="4" height="4"/><rect x="10" y="3" width="4" height="4"/><rect x="17" y="3" width="4" height="4"/><rect x="3" y="10" width="4" height="4"/><rect x="10" y="10" width="4" height="4"/><rect x="17" y="10" width="4" height="4"/><rect x="3" y="17" width="4" height="4"/><rect x="10" y="17" width="4" height="4"/><rect x="17" y="17" width="4" height="4"/>';
      txt.textContent = "Lưới nhỏ";
    } else {
      ico.innerHTML = '<line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>';
      txt.textContent = "Danh sách";
    }
  }

  function requestFilePage(page) {
    var b = bridge();
    if (!b || typeof b.filePage !== "function") {
      renderFiles();
      return;
    }
    pendingFilePage = ++filePageRequestId;
    selectedPaths = {};
    syncBatchBar({});
    var query = document.getElementById("fileSearchInput").value.trim();
    b.filePage(page, query, fileFilter, pendingFilePage);
    renderFiles();
  }

  function refreshFiles() {
    if (fileFilter === "timeline") {
      timelineLoading = true;
      renderFiles();
      callBridge("fetchTimeline", 0);
    } else {
      lastFilesRenderSig = "";
      callBridge("fileRefresh");
    }
    showToast("Đang làm mới danh sách tệp...");
  }

  function renderFiles() {
    updateViewToggleUI();
    var fState = activeFileSnapshot() || { loading: true };
    var container = document.getElementById("filesContainer");
    if (!container) return;
    bindFilesContainerDelegation(container);
    var apiBase = (state && state.apiBase) || "";
    var pager = document.getElementById("filesPager");
    pager.classList.add("hidden");
    var inTrash = isTrashView(fState);
    var trashBanner = document.getElementById("trashBanner");
    if (trashBanner) trashBanner.classList.toggle("hidden", !inTrash || fileFilter === "timeline");
    var newFolderBtn = document.getElementById("fileNewFolderBtn");
    if (newFolderBtn) newFolderBtn.disabled = inTrash || fileFilter === "timeline";
    var sortBar = document.getElementById("filesSortBar");
    if (sortBar) sortBar.classList.toggle("hidden", selectMode || fileFilter === "timeline");
    var activeSortRaw = String(fState.sort || "name");
    var activeSort = activeSortRaw === "date" ? "date" : (activeSortRaw === "size" ? "size" : "name");
    document.querySelectorAll("[data-fsort]").forEach(function (b) {
      b.classList.toggle("active", b.getAttribute("data-fsort") === activeSort);
    });
    if (fileFilter === "timeline") {
      lastFilesRenderSig = "";
      renderTimeline(container, apiBase);
      return;
    }
    window.NasBreadcrumb.render(fState.title || "/webdav/", fState.breadcrumbs || [], fState.folder, function (index, folder) {
      callBridge("openFileAncestor", index, folder);
    });
    var list = fState.items || [];
    var q = (document.getElementById("fileSearchInput").value || "").trim().toLowerCase();
    var hasFullCount = Number.isInteger(fState.totalMatches);
    var filtered = hasFullCount ? list : list.filter(function (f) {
      if (q && String(f.name || "").toLowerCase().indexOf(q) < 0) return false;
      if (fileFilter === "dir") return !!f.isDir;
      if (fileFilter === "image") return !f.isDir && isImgFile(f.name);
      if (fileFilter === "video") return !f.isDir && isVidFile(f.name);
      return true;
    });
    var waitingForPage = pendingFilePage !== 0 && fState.requestId !== pendingFilePage;
    var total = hasFullCount ? fState.totalMatches : filtered.length;
    var directories = hasFullCount && Number.isInteger(fState.directoryMatches)
      ? fState.directoryMatches
      : filtered.filter(function (item) { return item.isDir; }).length;
    if (fState.loading || waitingForPage) {
      updateFilesCount(null);
    } else {
      var countedTotal = Number.isInteger(fState.directoryMatches) ? total : filtered.length;
      updateFilesCount(directories, countedTotal - directories);
    }
    if (waitingForPage || (fState.loading && filtered.length === 0)) {
      setRenderedFiles([]);
      syncBatchBar({});
      lastFilesRenderSig = "";
      container.className = "files-center-state";
      container.innerHTML = '<div class="ux-spinner"></div><div>Đang tải danh sách tệp...</div>';
      return;
    }
    if (!fState.loading && hasFullCount && total > filtered.length && filtered.length) {
      var end = fState.offset + filtered.length;
      document.getElementById("filesPrevPageBtn").disabled = fState.page === 0;
      document.getElementById("filesNextPageBtn").disabled = end >= total;
      updateStatText(document.getElementById("filesPageRange"), (fState.offset + 1) + "–" + end + " / " + total);
      if (window.NasPagination043) {
        window.NasPagination043.render(fState.page || 0, total, Math.max(1, fState.pageSize || 300), function (targetPage) {
          requestFilePage(targetPage);
          window.scrollTo(0, 0);
        });
      }
      pager.classList.remove("hidden");
    }
    setRenderedFiles(filtered);
    if (filtered.length === 0) {
      lastFilesRenderSig = "";
      container.className = "files-center-state";
      var rawQuery = (document.getElementById("fileSearchInput").value || "").trim();
      var hasQuery = !!q;
      var hasTypeFilter = fileFilter !== "all";
      if (hasQuery || hasTypeFilter) {
        var filterLabel = fileFilter === "dir" ? "Thư mục" : (fileFilter === "image" ? "Ảnh" : (fileFilter === "video" ? "Video" : fileFilter));
        var safeQ = rawQuery.replace(/&/g, "&amp;").replace(/</g, "&lt;");
        var actHtml = "";
        if (hasQuery) {
          actHtml += '<button type="button" class="u092-chip" data-empty-act="clearQuery">' + window.phosphorSvg("x") + ' Bỏ từ khóa “' + safeQ + '”</button>';
        }
        if (hasTypeFilter) {
          actHtml += '<button type="button" class="u092-chip" data-empty-act="clearFilter">' + window.phosphorSvg("x") + ' Bỏ lọc ' + filterLabel + '</button>';
        }
        if (hasQuery && hasTypeFilter) {
          actHtml += '<button type="button" class="u092-chip is-secondary" data-empty-act="resetAll">Đặt lại tất cả</button>';
        }
        if (hasQuery) {
          actHtml += '<button type="button" class="u092-chip is-primary" data-empty-act="searchAllNas">Tìm trên toàn NAS</button>';
        }
        container.innerHTML =
          '<div class="u088-empty">' +
            '<div class="u088-art is-search" aria-hidden="true">' +
              window.phosphorSvg("magnifying-glass") +
            '</div>' +
            '<div class="u088-title files-empty-title">Không tìm thấy tệp phù hợp</div>' +
            '<div class="u088-sub">Chạm nhanh bên dưới để nới lỏng điều kiện lọc hoặc tìm trên toàn bộ máy chủ NAS.</div>' +
            '<div class="u092-actions">' + actHtml + '</div>' +
          '</div>';
      } else {
        container.innerHTML =
          '<div class="u088-empty">' +
            '<div class="u088-art" aria-hidden="true">' +
              window.phosphorSvg("folder-plus") +
            '</div>' +
            '<div class="u088-title files-empty-title">Thư mục này đang trống</div>' +
            '<div class="u088-sub">Tải tệp lên ngay hoặc kéo xuống để làm mới dữ liệu từ NAS.</div>' +
            '<div class="u092-actions">' +
              '<button type="button" class="u092-chip is-primary" data-empty-act="upload">Tải tệp lên</button>' +
              '<button type="button" class="u092-chip is-secondary" data-empty-act="refresh">Làm mới</button>' +
            '</div>' +
          '</div>';
      }
      container.querySelectorAll("[data-empty-act]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var act = btn.getAttribute("data-empty-act");
          var inputEl = document.getElementById("fileSearchInput");
          if (act === "clearQuery") {
            if (inputEl) {
              inputEl.value = "";
              inputEl.dispatchEvent(new Event("input", { bubbles: true }));
            } else {
              requestFilePage(0);
            }
          } else if (act === "clearFilter") {
            fileFilter = "all";
            document.querySelectorAll("[data-ffilter]").forEach(function (b) {
              b.classList.toggle("active", b.getAttribute("data-ffilter") === "all");
            });
            requestFilePage(0);
          } else if (act === "resetAll") {
            fileFilter = "all";
            document.querySelectorAll("[data-ffilter]").forEach(function (b) {
              b.classList.toggle("active", b.getAttribute("data-ffilter") === "all");
            });
            if (inputEl) {
              inputEl.value = "";
              inputEl.dispatchEvent(new Event("input", { bubbles: true }));
            } else {
              requestFilePage(0);
            }
          } else if (act === "searchAllNas") {
            if (rawQuery) callBridge("search", rawQuery);
          } else if (act === "upload") {
            var upBtn = document.getElementById("fileUploadBtn");
            if (upBtn) upBtn.click();
          } else if (act === "refresh") {
            refreshFiles();
          }
        });
      });
      syncBatchBar({});
      return;
    }

    var selKeys = Object.keys(selectedPaths).sort().join(",");
    var fSig = [apiBase, fileRowsRevision, fileFilter, fileViewMode, q, selectMode ? 1 : 0, selKeys].join("::");
    if (fSig === lastFilesRenderSig && container.children.length > 0) {
      return;
    }
    var flipSnap = (fileViewMode !== lastFilesViewMode && container.children.length > 0 && window.NasFilesMotion)
      ? window.NasFilesMotion.capture(container)
      : null;
    lastFilesRenderSig = fSig;

    var isList = fileViewMode === "list";
    container.className = isList ? "files-list" : ("files-grid" + (fileViewMode === "grid6" ? " cols-6" : ""));

    var itemsMap = {};
    var html = "";
    filtered.forEach(function (f, idx) {
      itemsMap[f.path] = f;
      var isSel = !!selectedPaths[f.path];
      var selBadge = selectionBadge(isSel);
      var thumbUrl = !f.isDir && (isImgFile(f.name) || isVidFile(f.name))
        ? thumbnailUrl(apiBase, f.relPath, f) : "";
      var icoSvg = f.isDir
        ? window.phosphorSvg("folder", 'class="svg-ico" style="width:36px;height:36px;color:var(--ux-cyan);"')
        : isVidFile(f.name)
          ? window.phosphorSvg("video", 'class="svg-ico" style="width:26px;height:26px;color:var(--ux-purple);"')
          : window.phosphorSvg("file-text", 'class="svg-ico" style="width:26px;height:26px;color:var(--ux-text-2);"');
      var firstRow = isList ? 1 : (fileViewMode === "grid6" ? 6 : 3);
      var thumbHtml = icoSvg + (thumbUrl ? ('<img class="u258-img" loading="' + (idx < firstRow ? 'eager' : 'lazy') + '" decoding="async" alt="" draggable="false" src="' + thumbUrl + '" onerror="this.remove()" />') : "");
      var safeName = String(f.name || "").replace(/</g, "&lt;");
      var sizeLabel = f.isDir ? "" : ('<span class="f-meta">' + fmtBytes(f.size) + '</span>');
      if (isList) {
        html += '<div class="f-row' + (isSel ? ' selected' : '') + '" data-fidx="' + idx + '"' + selectionAttributes(isSel) + '>' +
          '<div class="f-row-thumb">' + thumbHtml + '</div>' +
          '<div class="list-title f-row-name">' + safeName + '</div>' +
          sizeLabel +
          (selectMode ? selBadge : ('<button class="btn-icon" data-fmenu="' + idx + '">⋮</button>')) +
        '</div>';
      } else {
        html += '<div class="f-tile' + (isSel ? ' selected' : '') + '" data-fidx="' + idx + '"' + selectionAttributes(isSel) + '>' +
          selBadge +
          '<div class="f-thumb' + (f.isDir ? ' is-dir' : '') + '">' + thumbHtml +
          (fileViewMode === "grid3" ? sizeLabel : "") + '</div>' +
          '<div class="f-name">' + safeName + '</div>' +
        '</div>';
      }
    });
    container.innerHTML = html;
    lastFilesViewMode = fileViewMode;
    if (window.NasFilesMotion) {
      window.NasFilesMotion.bindImages(container);
      if (flipSnap) window.NasFilesMotion.play(container, flipSnap);
    }
    syncBatchBar(itemsMap);
  }

  function bindFilesContainerDelegation(container) {
    if (!container || container.getAttribute("data-files-delegated")) return;
    container.setAttribute("data-files-delegated", "1");
    var lpTimer = null;
    var lpStartX = 0;
    var lpStartY = 0;
    var lpFired = false;
    var drag = null;
    var suppressDragClick = false;

    container.addEventListener("pointerdown", function (ev) {
      suppressDragClick = false;
      if (!selectMode || !ev.isPrimary || ev.button !== 0) return;
      lpFired = false;
      var row = ev.target.closest("[data-fidx]");
      if (!row || (ev.pointerType !== "mouse" && !ev.target.closest(".file-selection-check"))) return;
      var rows = Array.from(container.querySelectorAll("[data-fidx]"));
      drag = {
        id: ev.pointerId, x: ev.clientX, y: ev.clientY, start: rows.indexOf(row),
        rows: rows, items: currentRenderedFiles, last: -1, moved: false
      };
    });

    container.addEventListener("pointermove", function (ev) {
      if (!drag || drag.id !== ev.pointerId || !selectMode || !container.contains(drag.rows[drag.start])) return;
      if (!drag.moved) {
        if (Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 8) return;
        drag.moved = true;
        suppressDragClick = true;
        container.setPointerCapture(ev.pointerId);
      }
      var hit = document.elementFromPoint(ev.clientX, ev.clientY);
      var end = hit ? drag.rows.indexOf(hit.closest("[data-fidx]")) : -1;
      if (end < 0 || end === drag.last) return;
      drag.last = end;
      var first = Math.min(drag.start, end);
      var last = Math.max(drag.start, end);
      for (var i = first; i <= last; i++) {
        var item = drag.items[Number(drag.rows[i].getAttribute("data-fidx"))];
        selectedPaths[item.path] = true;
      }
      updateFileSelection(container);
    });

    function finishDrag(ev) {
      if (drag && drag.id === ev.pointerId) drag = null;
    }
    container.addEventListener("pointerup", finishDrag);
    container.addEventListener("pointercancel", finishDrag);
    container.addEventListener("lostpointercapture", function (ev) {
      if (ev.target === container) finishDrag(ev);
    });

    container.addEventListener("keydown", function (ev) {
      if (!selectMode || ev.repeat || (ev.key !== " " && ev.key !== "Enter")) return;
      if (!ev.target.matches("[data-fidx]")) return;
      ev.preventDefault();
      ev.target.click();
    });

    container.addEventListener("touchstart", function (ev) {
      if (selectMode) return;
      if (!ev.touches || ev.touches.length !== 1) return;
      var row = ev.target && ev.target.closest ? ev.target.closest("[data-fidx]") : null;
      if (!row) return;
      lpFired = false;
      lpStartX = ev.touches[0].clientX;
      lpStartY = ev.touches[0].clientY;
      var idx = Number(row.getAttribute("data-fidx"));
      if (lpTimer) clearTimeout(lpTimer);
      lpTimer = setTimeout(function () {
        lpTimer = null;
        var item = currentRenderedFiles[idx];
        if (item) {
          lpFired = true;
          if (navigator.vibrate) try { navigator.vibrate(35); } catch (_) {}
          openFileModal(item);
        }
      }, 420);
    }, { passive: true });

    container.addEventListener("touchmove", function (ev) {
      if (!lpTimer || !ev.touches || !ev.touches[0]) return;
      var dx = Math.abs(ev.touches[0].clientX - lpStartX);
      var dy = Math.abs(ev.touches[0].clientY - lpStartY);
      if (dx > 28 || dy > 28) {
        clearTimeout(lpTimer);
        lpTimer = null;
      }
    }, { passive: true });

    var clearLp = function () {
      if (lpTimer) { clearTimeout(lpTimer); lpTimer = null; }
    };
    container.addEventListener("touchend", clearLp, { passive: true });
    container.addEventListener("touchcancel", clearLp, { passive: true });

    container.addEventListener("contextmenu", function (ev) {
      var row = ev.target && ev.target.closest ? ev.target.closest("[data-fidx]") : null;
      if (!row) return;
      ev.preventDefault();
      if (selectMode) return;
      clearLp();
      var item = currentRenderedFiles[Number(row.getAttribute("data-fidx"))];
      if (item) {
        lpFired = true;
        openFileModal(item);
      }
    });

    container.addEventListener("click", function (ev) {
      if (suppressDragClick && ev.detail !== 0) {
        suppressDragClick = false;
        ev.preventDefault();
        return;
      }
      if (lpFired) { lpFired = false; ev.preventDefault(); ev.stopPropagation(); return; }
      var menuBtn = ev.target && ev.target.closest ? ev.target.closest("[data-fmenu]") : null;
      if (menuBtn) {
        ev.stopPropagation();
        var mItem = currentRenderedFiles[Number(menuBtn.getAttribute("data-fmenu"))];
        if (mItem) openFileModal(mItem);
        return;
      }
      var row = ev.target && ev.target.closest ? ev.target.closest("[data-fidx]") : null;
      if (!row) return;
      var item = currentRenderedFiles[Number(row.getAttribute("data-fidx"))];
      if (!item) return;
      if (selectMode) {
        var nowSel = !selectedPaths[item.path];
        if (nowSel) selectedPaths[item.path] = true;
        else delete selectedPaths[item.path];
        updateFileSelection(container);
      } else if (isTrashView()) {
        openFileModal(item);
      } else if (item.isDir) {
        callBridge("openFile", item.path);
      } else if (isImgFile(item.name)) {
        openPhotoViewer(item, currentRenderedFiles);
      } else if (isVidFile(item.name)) {
        openVideoViewer(item, currentRenderedFiles);
      } else if (isTextFile(item.name)) {
        openTextViewer(item);
      } else {
        openFileModal(item);
      }
    });
  }

  function openSmartModal(tab) {
    smartTab = tab || "summary";
    renderSmartModal();
    document.getElementById("smartModal").classList.remove("hidden");
  }

  function parseSmartAttr(raw, attrName) {
    if (!raw) return null;
    var lines = String(raw).split(/\r?\n/);
    for (var i = 0; i < lines.length; i++) {
      if (lines[i].indexOf(attrName) >= 0) {
        var parts = lines[i].trim().split(/\s+/);
        var last = parts[parts.length - 1];
        if (/^\d+$/.test(last)) return Number(last);
      }
    }
    return null;
  }

  function parseSmartHeader(raw, key) {
    if (!raw) return "";
    var re = new RegExp(key + "\\s*:\\s*(.+)", "i");
    var m = String(raw).match(re);
    return m ? m[1].trim() : "";
  }

  function renderSmartModal() {
    var sumBtn = document.getElementById("smartTabSummaryBtn");
    var rawBtn = document.getElementById("smartTabRawBtn");
    var sumEl = document.getElementById("smartCleanSummary");
    var logEl = document.getElementById("smartModalLog");
    if (sumBtn) sumBtn.classList.toggle("active", smartTab === "summary");
    if (rawBtn) rawBtn.classList.toggle("active", smartTab === "raw");
    if (sumEl) sumEl.classList.toggle("hidden", smartTab !== "summary");
    if (logEl) logEl.classList.toggle("hidden", smartTab !== "raw");

    var sys = (state && state.system) || {};
    var raw = sys.smartRaw || "";
    var status = String(sys.smartStatus || "UNKNOWN").toUpperCase();
    var isOk = status.indexOf("PASSED") >= 0 || status === "OK";
    var isFail = status.indexOf("FAILED") >= 0;
    var statusBadgeColor = isFail ? COLOR_RED : (isOk ? COLOR_GREEN : COLOR_YELLOW);
    var statusLabel = isOk ? "Khỏe mạnh (PASSED)" : (isFail ? "Cảnh báo lỗi (FAILED)" : status);

    var model = parseSmartHeader(raw, "Device Model") || parseSmartHeader(raw, "Model Number") || "Ổ cứng NAS";
    var hours = parseSmartAttr(raw, "Power_On_Hours");
    var cycles = parseSmartAttr(raw, "Power_Cycle_Count");
    var realloc = parseSmartAttr(raw, "Reallocated_Sector_Ct");
    var pending = parseSmartAttr(raw, "Current_Pending_Sector");

    var rows = [
      ["Trạng thái", '<span style="color:' + statusBadgeColor + ';font-weight:800;">' + escHtml(statusLabel) + '</span>'],
      ["Ổ đĩa", escHtml(model)],
      ["Nhiệt độ hiện tại", escHtml(sys.hddTemp || "--")],
      ["Dung lượng đã dùng", escHtml((sys.diskCap || "--") + " (" + Number(sys.diskPercent || 0).toFixed(1) + "%)")]
    ];
    if (hours !== null) {
      rows.push(["Thời gian hoạt động", hours.toLocaleString() + " giờ (~" + Math.floor(hours / 24) + " ngày)"]);
    }
    if (cycles !== null) {
      rows.push(["Số lần khởi động", cycles.toLocaleString() + " lần"]);
    }
    if (realloc !== null || pending !== null) {
      var bad = Number(realloc || 0) + Number(pending || 0);
      var badTxt = bad === 0
        ? '<span style="color:' + COLOR_GREEN + ';font-weight:700;">0 lỗi (An toàn)</span>'
        : '<span style="color:' + COLOR_RED + ';font-weight:700;">' + bad + ' sector lỗi</span>';
      rows.push(["Sector bad / chờ xử lý", badTxt]);
    }

    var html = "";
    rows.forEach(function (r) {
      html += '<div class="list-item" style="padding:9px 0;">' +
        '<div style="flex:1;min-width:0;"><div class="list-title" style="font-size:12.5px;color:var(--ux-text-2);">' + r[0] + '</div></div>' +
        '<div style="font-size:12.5px;font-weight:700;text-align:right;font-variant-numeric:tabular-nums;">' + r[1] + '</div>' +
      '</div>';
    });
    if (sumEl) sumEl.innerHTML = html;

    if (logEl) {
      var attrHtml = "";
      String(raw).split(/\r?\n/).forEach(function (line) {
        var m = line.match(/^\s*(\d+)\s+(\S+)\s+0x[0-9a-fA-F]+\s+(\d+)\s+(\d+)\s+(\d+)\s+\S+\s+\S+\s+\S+\s+(.+)$/);
        if (m) {
          var attrName = escHtml(m[2].replace(/_/g, " "));
          attrHtml += '<div class="list-item" style="padding:8px 0;">' +
            '<div style="flex:1;min-width:0;">' +
              '<div class="list-title" style="font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
                attrName + ' <span style="color:var(--ux-text-3);font-size:10.5px;">#' + escHtml(m[1]) + '</span></div>' +
              '<div class="list-sub" style="font-variant-numeric:tabular-nums;">Giá trị: <b>' + escHtml(m[3]) + '</b> • Tệ nhất: <b>' + escHtml(m[4]) + '</b> • Ngưỡng: <b>' + escHtml(m[5]) + '</b></div>' +
            '</div>' +
            '<span class="badge" style="font-variant-numeric:tabular-nums;max-width:44%;overflow:hidden;text-overflow:ellipsis;">' + escHtml(m[6].trim()) + '</span>' +
          '</div>';
        }
      });
      if (attrHtml) {
        logEl.innerHTML = attrHtml;
      } else {
        logEl.innerHTML = '<pre style="margin:0;padding:8px 0;font-size:11px;line-height:1.5;color:var(--ux-text-2);white-space:pre-wrap;word-break:break-word;">' +
          String(raw || "Chưa có nhật ký S.M.A.R.T.").replace(/</g, "&lt;") + '</pre>';
      }
    }
  }

  function openToolboxModal() {
    renderToolboxModal();
    document.getElementById("toolboxModal").classList.remove("hidden");
  }
  function renderToolboxModal() {
    var tb = (state && state.toolbox) || {};
    var bio = document.getElementById("tbBioChk");
    if (bio) bio.checked = !!tb.biometric;
  }

  function backupModeLabel(mode) {
    if (mode === "image") return "Chỉ ảnh";
    if (mode === "video") return "Chỉ video";
    return "Ảnh & Video";
  }

  function fmtDurSec(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
    return h > 0 ? (h + "h " + (m < 10 ? "0" : "") + m + "m " + (s < 10 ? "0" : "") + s + "s") : (m + "m " + (s < 10 ? "0" : "") + s + "s");
  }

  function fmtEtaSec(sec) {
    if (sec === undefined || sec === null || sec < 0) return "Đang tính...";
    if (sec === 0) return "Hoàn tất";
    return "~" + fmtDurSec(sec);
  }

  // ═══ SMOOTH 1-SECOND CLIENT CLOCK LOOP (Chống giật cục thời gian) ═══
  var dupTimerState = {
    active: false,
    baseElapsedSec: 0,
    baseEtaSec: -1,
    syncedAtMs: 0
  };
  var bakTimerState = {
    active: false,
    baseElapsedSec: 0,
    baseEtaSec: -1,
    syncedAtMs: 0
  };

  function syncDupTimer(dup) {
    if (!dup) return;
    var isRunning = !!(dup.scanning || dup.running || dup.active);
    if (!isRunning) {
      dupTimerState.active = false;
      dupTimerState.baseElapsedSec = 0;
      dupTimerState.baseEtaSec = -1;
      dupTimerState.syncedAtMs = 0;
      return;
    }
    var sElapsed = Math.max(0, Math.floor((dup.elapsedMs || 0) / 1000));
    var sEta = (dup.etaMs && dup.etaMs > 0) ? Math.floor(dup.etaMs / 1000) : -1;
    var now = Date.now();
    if (!dupTimerState.active || dupTimerState.baseElapsedSec <= 0) {
      dupTimerState.active = true;
      dupTimerState.baseElapsedSec = sElapsed;
      dupTimerState.baseEtaSec = sEta;
      dupTimerState.syncedAtMs = now;
      return;
    }
    // STRICTLY MONOTONIC: Time can NEVER decrease
    var curDisplayed = getLiveDupTime().elapsedSec;
    dupTimerState.baseElapsedSec = Math.max(curDisplayed, sElapsed);
    dupTimerState.syncedAtMs = now;
    if (sEta > 0) {
      dupTimerState.baseEtaSec = dupTimerState.baseEtaSec <= 0 ? sEta : Math.round((dupTimerState.baseEtaSec * 3 + sEta) / 4);
    }
  }

  function getLiveDupTime() {
    if (!dupTimerState.active || !dupTimerState.syncedAtMs) {
      return { elapsedSec: 0, etaSec: -1 };
    }
    var deltaSec = Math.max(0, Math.floor((Date.now() - dupTimerState.syncedAtMs) / 1000));
    var curElapsed = dupTimerState.baseElapsedSec + deltaSec;
    var curEta = dupTimerState.baseEtaSec > 0 ? Math.max(0, dupTimerState.baseEtaSec - deltaSec) : dupTimerState.baseEtaSec;
    return { elapsedSec: curElapsed, etaSec: curEta };
  }

  function syncBakTimer(bak) {
    if (!bak) return;
    var isRunning = !!bak.active;
    if (!isRunning) {
      bakTimerState.active = false;
      bakTimerState.baseElapsedSec = 0;
      bakTimerState.baseEtaSec = -1;
      bakTimerState.syncedAtMs = 0;
      abClientStartMs = 0;
      return;
    }
    var now = Date.now();
    if (!abClientStartMs) abClientStartMs = now;
    var sEta = (bak.etaSeconds && bak.etaSeconds > 0) ? Math.floor(bak.etaSeconds) : -1;
    if (!bakTimerState.active || bakTimerState.baseElapsedSec <= 0) {
      bakTimerState.active = true;
      bakTimerState.baseElapsedSec = Math.max(0, Math.floor((now - abClientStartMs) / 1000));
      bakTimerState.baseEtaSec = sEta;
      bakTimerState.syncedAtMs = now;
      return;
    }
    var curDisplayed = getLiveBakTime().elapsedSec;
    var calcElapsed = Math.max(0, Math.floor((now - abClientStartMs) / 1000));
    bakTimerState.baseElapsedSec = Math.max(curDisplayed, calcElapsed);
    bakTimerState.syncedAtMs = now;
    if (sEta > 0) {
      bakTimerState.baseEtaSec = bakTimerState.baseEtaSec <= 0 ? sEta : Math.round((bakTimerState.baseEtaSec * 3 + sEta) / 4);
    }
  }

  function getLiveBakTime() {
    if (!bakTimerState.active || !bakTimerState.syncedAtMs) {
      return { elapsedSec: 0, etaSec: -1 };
    }
    var deltaSec = Math.max(0, Math.floor((Date.now() - bakTimerState.syncedAtMs) / 1000));
    var curElapsed = bakTimerState.baseElapsedSec + deltaSec;
    var curEta = bakTimerState.baseEtaSec > 0 ? Math.max(0, bakTimerState.baseEtaSec - deltaSec) : bakTimerState.baseEtaSec;
    return { elapsedSec: curElapsed, etaSec: curEta };
  }

  var liveTimerMap = {}; // jobId -> { baseDurationSec: number, syncedAtMs: number }
  var lastLiveModalJobSig = "";

  function syncLiveJobTimers(jobs) {
    if (!Array.isArray(jobs)) return;
    var activeIds = {};
    var now = Date.now();
    jobs.forEach(function (j) {
      if (!j || !j.jobId) return;
      var jId = String(j.jobId);
      activeIds[jId] = true;
      var curSec = Math.max(0, Math.floor(Number(j.duration || 0)));
      var prev = liveTimerMap[jId];
      if (!prev) {
        liveTimerMap[jId] = { baseDurationSec: curSec, syncedAtMs: now };
      } else {
        var clientSec = prev.baseDurationSec + Math.max(0, Math.floor((now - prev.syncedAtMs) / 1000));
        // STRICTLY MONOTONIC: Time can NEVER decrease
        liveTimerMap[jId] = {
          baseDurationSec: Math.max(clientSec, curSec),
          syncedAtMs: now
        };
      }
    });
    Object.keys(liveTimerMap).forEach(function (id) {
      if (!activeIds[id]) delete liveTimerMap[id];
    });
  }

  function getLiveJobDurationSec(jobId, fallbackSec) {
    var t = liveTimerMap[String(jobId)];
    if (!t) return Number(fallbackSec || 0);
    var delta = Math.max(0, Math.floor((Date.now() - t.syncedAtMs) / 1000));
    return t.baseDurationSec + delta;
  }

  function fmtLiveModalDur(s) {
    var sec = Math.max(0, Math.floor(s || 0));
    return Math.floor(sec / 3600) + "h" + String(Math.floor((sec % 3600) / 60)).padStart(2, "0") + "m" + String(sec % 60).padStart(2, "0") + "s";
  }

  function tickSmoothClocks() {
    if (dupTimerState.active) {
      var dt = getLiveDupTime();
      var elDupElap = document.getElementById("dupModalElapsed");
      var elDupEta = document.getElementById("dupModalEta");
      if (elDupElap) elDupElap.textContent = fmtDurSec(dt.elapsedSec);
      if (elDupEta) elDupEta.textContent = fmtEtaSec(dt.etaSec);

      var elBgDupTime = document.getElementById("bgDupTimeTxt");
      if (elBgDupTime) {
        elBgDupTime.innerHTML = ' • ' + window.phosphorSvg("timer") + ' ' + fmtDurSec(dt.elapsedSec) + ' / còn ' + fmtEtaSec(dt.etaSec);
      }
    }

    if (bakTimerState.active) {
      var bt = getLiveBakTime();
      var elAbElap = document.getElementById("abLiveElapsed");
      var elAbEta = document.getElementById("abLiveEta");
      if (elAbElap) elAbElap.textContent = fmtDurSec(bt.elapsedSec);
      if (elAbEta) elAbEta.textContent = fmtEtaSec(bt.etaSec);

      var elBgBakTime = document.getElementById("bgBakTimeTxt");
      if (elBgBakTime) {
        elBgBakTime.innerHTML = ' • ' + window.phosphorSvg("timer") + ' ' + fmtDurSec(bt.elapsedSec) + ' / còn ' + fmtEtaSec(bt.etaSec);
      }
    }

    // Smooth 1-second ticks for all active Livestream jobs
    document.querySelectorAll(".live-modal-time").forEach(function (el) {
      var jId = el.getAttribute("data-job-id");
      if (jId) el.textContent = fmtLiveModalDur(getLiveJobDurationSec(jId));
    });
    document.querySelectorAll(".bg-live-time").forEach(function (el) {
      var jId = el.getAttribute("data-job-id");
      if (jId) el.textContent = fmtDurSec(getLiveJobDurationSec(jId));
    });
  }

  var smoothClockIntervalId = null;
  function startSmoothClockLoop() {
    if (!smoothClockIntervalId) {
      smoothClockIntervalId = setInterval(tickSmoothClocks, 1000);
    }
  }

  function getSelectedBackupMode() {
    var m = document.getElementById("autoBackupModal");
    var v = m && m.getAttribute("data-mode");
    if (v === "image" || v === "video" || v === "both") return v;
    var tb = (state && state.toolbox) || {};
    return tb.backupMode || "both";
  }

  function applyBackupModeButtons(mode) {
    var m = document.getElementById("autoBackupModal");
    if (m) m.setAttribute("data-mode", mode);
    document.querySelectorAll("#abModeGroup .ab-mode-btn").forEach(function (btn) {
      btn.classList.toggle("active", btn.getAttribute("data-mode") === mode);
    });
  }

  function openAutoBackupModal() {
    var m = document.getElementById("autoBackupModal");
    if (m) m.removeAttribute("data-dirty");
    callBridge("refreshBackupInfo");
    renderAutoBackupModal();
    m.classList.remove("hidden");
  }
  var abClientStartMs = 0;

  function getAbElapsedSec(bak) {
    if (!bak || !bak.active) { abClientStartMs = 0; return 0; }
    if (!abClientStartMs) abClientStartMs = Date.now();
    return Math.max(0, Math.floor((Date.now() - abClientStartMs) / 1000));
  }

  function renderAutoBackupModal() {
    var tb = (state && state.toolbox) || {};
    var bak = (state && state.bgTasks && state.bgTasks.backup) || {};
    var running = !!(tb.autoBackupRunning || bak.active);
    var m = document.getElementById("autoBackupModal");
    var mode = (m && m.getAttribute("data-dirty")) ? getSelectedBackupMode() : (tb.backupMode || bak.backupMode || "both");
    applyBackupModeButtons(mode);
    if (m && !m.getAttribute("data-dirty")) {
      document.getElementById("abEnabledChk").checked = !!tb.autoBackup;
      document.getElementById("abDeleteChk").checked = !!tb.deleteAfter;
    }

    // Thông tin thiết bị & bộ nhớ điện thoại (2x1 Gauge Grid chuẩn HTML5)
    var devName = tb.deviceName || bak.deviceName || "Android";
    var devId = tb.deviceId || bak.deviceId || "";
    var shortId = devId ? (" • #" + String(devId).slice(0, 6)) : "";
    var pFree = tb.phoneFreeBytes || bak.phoneFreeBytes || 0;
    var pTotal = tb.phoneTotalBytes || bak.phoneTotalBytes || 0;
    var freedSess = bak.freedSessionBytes || tb.freedSessionBytes || 0;
    var freedTot = Math.max(bak.freedTotalBytes || 0, tb.freedTotalBytes || 0);
    var devEl = document.getElementById("abDeviceLine");
    var stgTxt = document.getElementById("abStorageText");
    var stgBar = document.getElementById("abStorageBar");
    var frSessEl = document.getElementById("abFreedSessionLine");
    var frTotEl = document.getElementById("abFreedTotalLine");
    var frBar = document.getElementById("abFreedBar");
    if (stgTxt) stgTxt.textContent = pTotal > 0 ? (fmtBytes(pFree) + " trống") : "--";
    if (devEl) devEl.textContent = (pTotal > 0 ? ("Tổng " + fmtBytes(pTotal) + " • ") : "") + devName + shortId;
    if (stgBar) {
      var usedPct = pTotal > 0 ? Math.min(100, Math.max(0, ((pTotal - pFree) * 100) / pTotal)) : 0;
      stgBar.style.width = usedPct.toFixed(1) + "%";
      stgBar.style.background = usedPct >= 90 ? "var(--ux-red)" : (usedPct >= 75 ? "var(--ux-yellow)" : "var(--ux-cyan)");
    }
    if (frTotEl) updateStatText(frTotEl, fmtBytes(freedTot));
    if (frSessEl) updateStatText(frSessEl, "Phiên này: " + fmtBytes(freedSess));
    if (frBar) {
      var frPct = freedTot > 0 ? Math.min(100, Math.max(8, (freedSess > 0 ? ((freedSess * 100) / freedTot) : 100))) : 0;
      frBar.style.width = frPct.toFixed(1) + "%";
    }

    var stDot = document.getElementById("abStatusDot");
    var stTxt = document.getElementById("abStatusText");
    var qPos = bak.queuePosition || 0;
    var outcome = bak.outcome || "";
    var stage = running ? (bak.isPaused || qPos > 0 ? "waiting" : "running") : outcome || "idle";
    var orbitTitles = {
      idle: "Sẵn sàng đồng bộ", running: "Đang đồng bộ lên NAS", waiting: bak.isPaused ? "Đã tạm dừng đồng bộ" : "Đang chờ lượt đồng bộ",
      done: "Đã hoàn tất đồng bộ", issues: "Đồng bộ còn tệp lỗi", failed: "Đồng bộ thất bại", cancelled: "Đã hủy đồng bộ"
    };
    var counts = running && bak.total > 0 ? fmtCount(bak.processed) + " / " + fmtCount(bak.total) + " tệp" : "";
    if (running && qPos > 0) counts = "Vị trí hàng chờ: " + qPos;
    window.NasBackupOrbit.render(stage, orbitTitles[stage] || "", counts);
    if (stDot) {
      stDot.classList.toggle("warn", !!(running && (bak.isPaused || qPos > 0)));
    }
    if (stTxt) {
      stTxt.textContent = running
        ? (bak.isPaused ? "Tạm dừng" : (qPos > 0 ? ("Xếp hàng #" + qPos) : ("Đang chạy • " + backupModeLabel(mode))))
        : (tb.autoBackup ? ("Định kỳ 12h • " + backupModeLabel(mode)) : ("Sẵn sàng • " + backupModeLabel(mode)));
    }

    var activeMode = mode || bak.backupMode || "both";
    var img = bak.images || {};
    var vid = bak.videos || {};
    var pBox = document.getElementById("abProgressBox");
    if (pBox) {
      pBox.classList.toggle("hidden", !running);
      if (running) {
        var fEl = document.getElementById("abFileLine");
        var sEl = document.getElementById("abSpeedBadge");
        var pathEl = document.getElementById("abPathLine");
        var fillEl = document.getElementById("abProgFill");
        var cntEl = document.getElementById("abCountLine");
        var pctEl = document.getElementById("abPctLine");
        var totBox = document.getElementById("abTotalSummaryBox");

        var modeFile = activeMode === "image"
          ? (img.currentFile || "Đang đồng bộ ảnh...")
          : (activeMode === "video"
            ? (vid.currentFile || "Đang đồng bộ video...")
            : (bak.currentFile || tb.autoBackupFile || "Đang quét tệp..."));
        var modeSpd = activeMode === "image"
          ? (img.speedBps || 0)
          : (activeMode === "video" ? (vid.speedBps || 0) : (bak.speedBps || 0));

        if (fEl) fEl.textContent = "Tệp: " + modeFile;
        if (sEl) sEl.textContent = modeSpd > 0 ? (fmtBytes(modeSpd) + "/s") : "Đang đối chiếu...";
        if (pathEl) {
          var src = (bak.sourcePath || "").split("0/").pop();
          var dst = (bak.destPath || "").split("/webdav/").pop();
          pathEl.textContent = (src ? ("Từ: /" + src.replace(/^\/+|\/+$/g, "")) : "") + (dst ? (" → /" + dst.replace(/^\/+|\/+$/g, "")) : "");
        }

        // Chỉ hiện thanh Tổng hợp khi chạy song song Cả hai (both)
        if (totBox) totBox.classList.toggle("hidden", activeMode !== "both");
        var totalProc = Math.min(bak.processed || 0, bak.total || 0);
        var pct = bak.total > 0 ? Math.min(100, (totalProc * 100) / bak.total) : Math.min(100, Math.max(0, (bak.progress || 0) * 100));
        if (fillEl) fillEl.style.width = pct.toFixed(1) + "%";
        var bt = getLiveBakTime();
        if (cntEl) cntEl.innerHTML = "Tổng: " + totalProc + " / " + (bak.total || 0) + ' tệp • ' + window.phosphorSvg("timer") + ' Đã chạy <b id="abLiveElapsed">' + fmtDurSec(bt.elapsedSec) + '</b> • Còn lại <b id="abLiveEta">' + fmtEtaSec(bt.etaSec) + '</b>';
        if (pctEl) pctEl.textContent = pct.toFixed(1) + "%";
        var totBytesEl = document.getElementById("abTotalBytesLine");
        if (totBytesEl) {
          var tUp = bak.bytesWritten || 0;
          var tTot = bak.bytesTotal || 0;
          var tRem = bak.bytesRemaining != null ? bak.bytesRemaining : Math.max(0, tTot - tUp);
          updateStatText(totBytesEl, "Đã tải: " + fmtBytes(tUp) + " • Còn lại: " + fmtBytes(tRem) + " / Tổng: " + fmtBytes(tTot));
        }

        // Cập nhật Pipeline Ảnh (Photo Stream)
        var imgEl = document.getElementById("abImageRow");
        if (imgEl) {
          imgEl.classList.toggle("hidden", activeMode === "video");
          var imgFileEl = document.getElementById("abImageFile");
          var imgSpdEl = document.getElementById("abImageSpeed");
          var imgFillEl = document.getElementById("abImageProgFill");
          var imgCntEl = document.getElementById("abImageCount");
          var imgPctEl = document.getElementById("abImagePct");
          var imgBytesEl = document.getElementById("abImageBytesLine");
          var imgProc = Math.min(img.processed || 0, img.total || 0);
          var imgPct = img.total > 0 ? Math.min(100, (imgProc * 100) / img.total) : Math.min(100, Math.max(0, (img.progress || 0) * 100));
          if (imgFileEl) imgFileEl.textContent = "Ảnh: " + (img.currentFile || "Đang đợi...");
          if (imgSpdEl) updateStatText(imgSpdEl, img.speedBps > 0 ? (fmtBytes(img.speedBps) + "/s") : "--");
          if (imgFillEl) imgFillEl.style.width = imgPct.toFixed(1) + "%";
          if (imgCntEl) updateStatText(imgCntEl, imgProc + " / " + (img.total || 0) + " ảnh • Còn " + fmtEtaSec(img.etaSeconds));
          if (imgPctEl) updateStatText(imgPctEl, imgPct.toFixed(1) + "%");
          if (imgBytesEl) {
            var iUp = img.bytesUploaded || 0;
            var iTot = img.bytesTotal || 0;
            var iRem = img.bytesRemaining != null ? img.bytesRemaining : Math.max(0, iTot - iUp);
            updateStatText(imgBytesEl, "Đã tải: " + fmtBytes(iUp) + " • Còn lại: " + fmtBytes(iRem) + " / Tổng: " + fmtBytes(iTot));
          }
        }

        // Cập nhật Pipeline Video (Video Direct)
        var vidEl = document.getElementById("abVideoRow");
        if (vidEl) {
          vidEl.classList.toggle("hidden", activeMode === "image");
          var vidFileEl = document.getElementById("abVideoFile");
          var vidSpdEl = document.getElementById("abVideoSpeed");
          var vidSizeEl = document.getElementById("abVideoFileSize");
          var vidFilePctEl = document.getElementById("abVideoFilePct");
          var vidFileFillEl = document.getElementById("abVideoFileProgFill");
          var vidFillEl = document.getElementById("abVideoProgFill");
          var vidCntEl = document.getElementById("abVideoCount");
          var vidPctEl = document.getElementById("abVideoPct");
          var vidBytesEl = document.getElementById("abVideoBytesLine");

          var vidProc = Math.min(vid.processed || 0, vid.total || 0);
          var vUp = vid.bytesUploaded || 0;
          var vTot = vid.bytesTotalPending || 0;
          var vidPct = vTot > 0
            ? Math.min(100, Math.max(0, (vUp * 100) / vTot))
            : (vid.total > 0 ? Math.min(100, (vidProc * 100) / vid.total) : Math.min(100, Math.max(0, (vid.progress || 0) * 100)));
          if (vidFileEl) vidFileEl.textContent = "Video: " + (vid.currentFile || "Đang đợi...");
          if (vidSpdEl) updateStatText(vidSpdEl, vid.speedBps > 0 ? (fmtBytes(vid.speedBps) + "/s") : "--");

          // Tiến trình file video đang tải
          var bTotal = vid.bytesTotal || 0;
          var bWritten = vid.bytesWritten || 0;
          if (bTotal > 0) {
            var fPct = Math.min(100, Math.max(0, (vid.fileProgress != null && vid.fileProgress > 0) ? (vid.fileProgress * 100) : ((bWritten * 100) / bTotal)));
            if (vidSizeEl) updateStatText(vidSizeEl, fmtBytes(bWritten) + " / " + fmtBytes(bTotal));
            if (vidFilePctEl) updateStatText(vidFilePctEl, fPct.toFixed(1) + "%");
            if (vidFileFillEl) vidFileFillEl.style.width = fPct.toFixed(1) + "%";
          } else {
            if (vidSizeEl) updateStatText(vidSizeEl, "-- / --");
            if (vidFilePctEl) updateStatText(vidFilePctEl, "--");
            if (vidFileFillEl) vidFileFillEl.style.width = "0%";
          }

          if (vidFillEl) vidFillEl.style.width = vidPct.toFixed(1) + "%";
          if (vidCntEl) updateStatText(vidCntEl, "Tổng tiến trình: " + vidProc + " / " + (vid.total || 0) + " video • Còn " + fmtEtaSec(vid.etaSeconds));
          if (vidPctEl) updateStatText(vidPctEl, vidPct.toFixed(1) + "%");
          if (vidBytesEl) {
            var vRem = vid.bytesRemaining != null ? vid.bytesRemaining : Math.max(0, vTot - vUp);
            updateStatText(vidBytesEl, "Đã tải: " + fmtBytes(vUp) + " • Còn lại: " + fmtBytes(vRem) + " / Tổng: " + fmtBytes(vTot));
          }
        }
      }
    }
    // Danh sách các điện thoại đang sao lưu đồng thời trên NAS
    var sessions = bak.sessions || [];
    var devBox = document.getElementById("abDevicesBox");
    var devList = document.getElementById("abDevicesList");
    var devBadge = document.getElementById("abDevicesCountBadge");
    if (devBox && devList) {
      devBox.classList.toggle("hidden", sessions.length === 0);
      if (devBadge) devBadge.textContent = sessions.length + " thiết bị";
      if (sessions.length > 0) {
        var dHtml = "";
        sessions.forEach(function (sItem) {
          var isMe = devId && sItem.deviceId === devId;
          var sPct = sItem.total > 0 ? Math.min(100, (sItem.processed * 100) / sItem.total) : 0;
          var stTxt = sItem.slotGranted ? (sItem.speedBps > 0 ? (fmtBytes(sItem.speedBps) + "/s") : "Đang đối chiếu") : ("Xếp hàng #" + (sItem.queuePosition || 1));
          var stCol = sItem.slotGranted ? "var(--ux-green)" : "var(--ux-yellow)";
          dHtml += '<div style="padding:6px 8px;border-radius:8px;background:rgba(30,41,59,0.55);border:1px solid ' + (isMe ? 'rgba(56,189,248,0.45)' : 'rgba(148,163,184,0.14)') + ';">' +
            '<div style="display:flex;justify-content:space-between;align-items:center;font-size:11.5px;">' +
              '<b style="color:var(--ux-text-1);">' + String(sItem.deviceName || "Android").replace(/</g, "&lt;") + (isMe ? ' <span style="color:var(--ux-cyan);">(Máy này)</span>' : '') + '</b>' +
              '<span style="color:' + stCol + ';font-weight:600;">' + stTxt + '</span>' +
            '</div>' +
            '<div style="display:flex;justify-content:space-between;font-size:10.5px;color:var(--ux-text-2);margin-top:2px;">' +
              '<span>' + backupModeLabel(sItem.backupMode) + ' • ' + (sItem.processed || 0) + '/' + (sItem.total || 0) + ' tệp</span>' +
              '<span>' + (sItem.freedBytes > 0 ? ('Giải phóng: ' + fmtBytes(sItem.freedBytes)) : (sPct.toFixed(0) + '%')) + '</span>' +
            '</div>' +
            '<div class="bar-track" style="margin-top:4px;height:4px;"><div class="bar-fill" style="width:' + sPct.toFixed(1) + '%;background:' + stCol + ';"></div></div>' +
          '</div>';
        });
        devList.innerHTML = dHtml;
      }
    }

    var pBtn = document.getElementById("abPauseBtn");
    if (pBtn) {
      pBtn.classList.toggle("hidden", !running);
      pBtn.textContent = bak.isPaused ? "Tiếp tục" : "Tạm dừng";
    }
    var cBtn = document.getElementById("abCancelBtn");
    if (cBtn) cBtn.classList.toggle("hidden", !running);
    var sBtn = document.getElementById("abSyncNowBtn");
    if (sBtn) sBtn.classList.toggle("hidden", running);
  }

  function openSmbModal() {
    callBridge("fetchSmb");
    renderSmbModal();
    document.getElementById("smbModal").classList.remove("hidden");
  }
  function renderSmbModal() {
    var tb = (state && state.toolbox) || {};
    var on = !!tb.smbEnabled;
    document.getElementById("smbBadge").textContent = tb.smbLoading ? "..." : (on ? "ĐANG BẬT" : "ĐANG TẮT");
    document.getElementById("smbBadge").style.color = on ? COLOR_GREEN : "var(--ux-text-2)";
    document.getElementById("smbSubText").textContent = on ? "Máy tính Windows, macOS và Smart TV có thể kết nối trực tiếp" : "Dịch vụ chia sẻ mạng nội bộ Samba đang tắt";
    document.getElementById("smbToggleBtn").textContent = on ? "Tắt Samba" : "Bật Samba";
    var pathsBox = document.getElementById("smbPathsBox");
    if (pathsBox) {
      var hostMatch = String((state && (state.baseUrl || state.apiBase)) || "").match(/\/\/([^:/]+)/);
      var hostIp = (hostMatch && hostMatch[1]) || "nas.local";
      var winPath = "\\\\" + hostIp + "\\";
      var macPath = "smb://" + hostIp + "/";
      var btnWin = window.NasShareQr ? window.NasShareQr.copyButtonMarkup("", "Chép", winPath) : "";
      var btnMac = window.NasShareQr ? window.NasShareQr.copyButtonMarkup("", "Chép", macPath) : "";
      pathsBox.innerHTML =
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:11.5px;">' +
          '<div style="min-width:0;"><span style="color:var(--ux-text-3);">Windows:</span> <b style="color:var(--ux-cyan);">' + escHtml(winPath) + '</b></div>' + btnWin +
        '</div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:11.5px;">' +
          '<div style="min-width:0;"><span style="color:var(--ux-text-3);">macOS / TV:</span> <b style="color:var(--ux-cyan);">' + escHtml(macPath) + '</b></div>' + btnMac +
        '</div>';
    }
  }

  function openDockerModal() {
    refreshDockerModal();
    document.getElementById("dockerModal").classList.remove("hidden");
  }
  var dockerRefreshSeenLoading = false;
  function refreshDockerModal() {
    var fetching = !!(bridge() && typeof bridge().fetchDocker === "function");
    var feedback = window.NasButtonFeedback;
    if (fetching && feedback) feedback.start("dockerRefreshBtn");
    dockerRefreshSeenLoading = false;
    renderDockerModal(fetching);
    callBridge("fetchDocker");
  }
  function renderDockerModal(fetching) {
    var c = document.getElementById("dockerListContainer");
    if (!c) return;
    var feedback = window.NasButtonFeedback;
    if (state && !fetching) {
      if (state.dockerLoading) dockerRefreshSeenLoading = true;
      else if (dockerRefreshSeenLoading) {
        dockerRefreshSeenLoading = false;
        if (feedback) feedback.finish("dockerRefreshBtn", !state.dockerLoadError);
      }
    }
    var list = (state && state.docker) || [];
    if (fetching || !state || state.dockerLoading || state.dockerLoadError || !list.length) {
      var msg = fetching || !state || state.dockerLoading ? "Đang tải danh sách container…" :
        state.dockerLoadError ? "Không tải được danh sách. Hãy bấm Làm mới để thử lại." :
        "Chưa có container Docker nào đang được cấu hình trên NAS.";
      c.innerHTML = '<div class="files-center-state" style="padding:20px 14px;font-size:12.5px;">' + escHtml(msg) + '</div>';
      return;
    }
    var html = "";
    list.forEach(function (d) {
      var up = String(d.status || "").toLowerCase().indexOf("running") >= 0 || String(d.status || "").toLowerCase().indexOf("up") >= 0;
      var safeName = escHtml(d.name || "");
      html += '<div class="list-item" style="padding:9px 0;">' +
        '<div style="flex:1;min-width:0;"><div class="list-title" style="font-size:12.5px;">' + safeName + '</div>' +
          '<div class="list-sub" style="color:' + (up ? COLOR_GREEN : COLOR_YELLOW) + ';">' + escHtml(d.status || "") + '</div></div>' +
        '<div style="display:flex;gap:5px;">' +
          (up ? ('<button class="zoom-btn" data-dact="stop" data-dname="' + safeName + '" data-u003-hold="800" style="color:var(--ux-orange);">Giữ dừng</button>') : ('<button class="zoom-btn" data-dact="start" data-dname="' + safeName + '" style="color:var(--ux-green);">Bật</button>')) +
          '<button class="zoom-btn icon-sq" data-dact="restart" data-dname="' + safeName + '" aria-label="Khởi động lại" title="Khởi động lại">' + window.phosphorSvg("arrows-counter-clockwise") + '</button>' +
        '</div></div>';
    });
    c.innerHTML = html;
    if (window.NasHoldConfirm003) window.NasHoldConfirm003.bindAll();
    c.querySelectorAll("[data-dact]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        callBridge("controlDocker", btn.getAttribute("data-dact"), btn.getAttribute("data-dname"));
        showToast("Đang gửi lệnh Docker...");
      });
    });
  }

  function openSystemLogNotifications() {
    if (window.NasSystemLogNotifications) window.NasSystemLogNotifications.open();
  }

  function openLivestreamModal() {
    callBridge("refreshLivestream");
    var urlEl = document.getElementById("liveUrlInput");
    if (urlEl && !urlEl.value) {
      var b = bridge();
      if (b && typeof b.getClipboardText === "function") {
        var clip = String(b.getClipboardText() || "").trim();
        if (/tiktok|facebook|fb\.watch|youtube|youtu\.be|shopee/i.test(clip)) {
          urlEl.value = clip.replace(/[\u200B\u200C\u200D\uFEFF\u200E\u200F\r\n]/g, "");
        }
      }
    }
    var wp = document.getElementById("liveWatchPane");
    if (wp) wp.removeAttribute("data-dirty");
    renderLivestreamModal();
    document.getElementById("livestreamModal").classList.remove("hidden");
  }

  function renderLivestreamModal() {
    document.getElementById("liveTabRecordBtn").classList.toggle("active", liveTab === "record");
    document.getElementById("liveTabWatchBtn").classList.toggle("active", liveTab === "watch");
    document.getElementById("liveRecordPane").classList.toggle("hidden", liveTab !== "record");
    document.getElementById("liveWatchPane").classList.toggle("hidden", liveTab !== "watch");

    var lv = (state && state.livestream) || {};
    var urlVal = (document.getElementById("liveUrlInput").value || "").trim();
    var detEl = document.getElementById("liveDetectedLine");
    if (urlVal) {
      var plat = /tiktok/i.test(urlVal) ? "TikTok Live" : (/facebook|fb\.watch/i.test(urlVal) ? "Facebook Live" : (/youtube|youtu\.be/i.test(urlVal) ? "YouTube Live" : (/shopee/i.test(urlVal) ? "Shopee Live" : "Livestream")));
      detEl.textContent = "Đã nhận diện: " + plat;
      detEl.classList.remove("hidden");
    } else {
      detEl.classList.add("hidden");
    }
    var startBtn = document.getElementById("liveStartBtn");
    startBtn.disabled = !urlVal || !!lv.starting;
    startBtn.textContent = lv.starting ? "ĐANG KẾT NỐI LUỒNG LIVE..." : "BẮT ĐẦU GHI";

    var msgBox = document.getElementById("liveMsgBox");
    if (lv.message) {
      msgBox.textContent = lv.message;
      msgBox.style.color = lv.isError ? COLOR_RED : "var(--ux-text-2)";
      msgBox.classList.remove("hidden");
    } else {
      msgBox.classList.add("hidden");
    }
    document.getElementById("liveMaxStreamActions").classList.toggle("hidden", !(lv.isError && ["NAS_BUSY", "MAX_STREAMS"].includes(lv.errorCode)));

    // Queue
    var qHtml = "";
    (lv.queue || []).forEach(function (q, i) {
      qHtml += '<div class="list-item" style="padding:6px 0;"><span class="list-sub" style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">#' + (q.position || (i + 1)) + ' ' + String(q.url || "").replace(/</g, "&lt;") + '</span>' +
        (q.queueId ? ('<button class="zoom-btn" data-lqcancel="' + String(q.queueId).replace(/"/g, "&quot;") + '" style="color:var(--ux-red);">Hủy</button>') : '') + '</div>';
    });
    var qCont = document.getElementById("liveQueueContainer");
    qCont.innerHTML = qHtml;
    qCont.querySelectorAll("[data-lqcancel]").forEach(function (btn) {
      btn.addEventListener("click", function () { callBridge("cancelLivestreamQueue", btn.getAttribute("data-lqcancel")); });
    });

    // Active jobs
    var jobs = lv.jobs || [];
    syncLiveJobTimers(jobs);
    var jobSig = jobs.map(function (j) { return j.jobId; }).join(",");
    var aCont = document.getElementById("liveActiveContainer");
    if (jobSig && jobSig === lastLiveModalJobSig && aCont && aCont.children.length > 0) {
      jobs.forEach(function (j) {
        var jId = String(j.jobId || "");
        var tEl = aCont.querySelector('.live-modal-time[data-job-id="' + jId + '"]');
        if (tEl) tEl.textContent = fmtLiveModalDur(getLiveJobDurationSec(jId, j.duration));
        var sEl = aCont.querySelector('.live-modal-sub[data-job-id="' + jId + '"]');
        if (sEl) sEl.textContent = (j.speed || "—") + ' • ' + (j.fileSize || "0 B") + (j.outputFile ? (' • ' + String(j.outputFile)) : '');
      });
    } else {
      lastLiveModalJobSig = jobSig;
      var aHtml = jobs.length ? ('<div class="card-title" style="margin-bottom:6px;color:' + COLOR_RED + ';">ĐANG GHI HÌNH (' + jobs.length + ')</div>') : "";
      jobs.forEach(function (j) {
        var jId = String(j.jobId || "");
        var dur = fmtLiveModalDur(getLiveJobDurationSec(jId, j.duration));
        aHtml += '<div class="list-item" style="padding:9px 0;align-items:center;">' +
          '<div style="flex:1;min-width:0;">' +
            '<div class="list-title" style="font-size:12.5px;color:' + COLOR_RED + ';">' + window.phosphorSvg("video-camera") + ' ' + escHtml(String(j.platform || "LIVE").toUpperCase()) + ' • <span class="live-modal-time" data-job-id="' + escHtml(jId) + '">' + dur + '</span></div>' +
            '<div class="list-sub live-modal-sub" data-job-id="' + escHtml(jId) + '">' + escHtml(j.speed || "—") + ' • ' + escHtml(j.fileSize || "0 B") + (j.outputFile ? (' • ' + escHtml(j.outputFile)) : '') + '</div>' +
          '</div>' +
          '<button class="btn-pill danger" data-lstop="' + escHtml(jId) + '" style="padding:5px 10px;font-size:11px;">Dừng</button>' +
        '</div>';
      });
      aCont.innerHTML = aHtml;
      aCont.querySelectorAll("[data-lstop]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          callBridge("stopLivestream", btn.getAttribute("data-lstop"));
          showToast("Đang dừng ghi hình...");
        });
      });
    }

    // Watch tab
    var wp = document.getElementById("liveWatchPane");
    if (wp && !wp.getAttribute("data-dirty")) {
      document.getElementById("liveExChk").checked = !!lv.excludeEnabled;
      document.getElementById("liveExStart").value = lv.excludeStart || "23:00";
      document.getElementById("liveExEnd").value = lv.excludeEnd || "07:00";
    }
    var rawCookieSt = String(lv.cookiesStatus || "").toLowerCase();
    var cookieLbl = rawCookieSt === "valid" || rawCookieSt === "ok" ? "Hợp lệ" : (rawCookieSt === "missing" || rawCookieSt === "none" ? "Chưa cấu hình" : "Mặc định");
    document.getElementById("liveWatchMeta").textContent = (lv.daemonRunning ? "Theo dõi tự động: Đang bật" : "Theo dõi tự động: Tạm dừng") + " • Phiên: " + cookieLbl;
    var users = lv.watchUsers || [];
    var wHtml = users.length ? "" : '<div class="list-sub" style="padding:10px 0;">Chưa theo dõi người dùng TikTok nào.</div>';
    users.forEach(function (u) {
      var st = String(u.status || "");
      var isLive = st.toLowerCase().indexOf("live") >= 0 || st.toLowerCase().indexOf("record") >= 0;
      wHtml += '<div class="list-item" style="padding:8px 0;">' +
        '<div style="flex:1;min-width:0;">' +
          '<div class="list-title" style="font-size:12.5px;">@' + escHtml(u.username || "") + ' <span class="badge" style="color:' + (isLive ? COLOR_RED : COLOR_GREEN) + ';">' + escHtml(st || "Chờ") + '</span></div>' +
          '<div class="list-sub">' + escHtml(u.lastCheck ? ("Kiểm tra: " + u.lastCheck) : (u.lastError || "")) + '</div>' +
        '</div>' +
        '<button class="zoom-btn" data-wdel="' + escHtml(u.username || "") + '" style="color:var(--ux-red);">' + window.phosphorSvg("x") + '</button>' +
      '</div>';
    });
    var wCont = document.getElementById("liveWatchListContainer");
    wCont.innerHTML = wHtml;
    wCont.querySelectorAll("[data-wdel]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        callBridge("removeTikTokWatch", btn.getAttribute("data-wdel"));
        showToast("Đã xóa @" + btn.getAttribute("data-wdel"));
      });
    });
  }

  function renderBgTasks() {
    var card = document.getElementById("bgTasksCard");
    var body = document.getElementById("bgTasksBody");
    var cntEl = document.getElementById("bgTasksCount");
    var chev = document.getElementById("bgTasksChevron");
    if (!card || !body) return;
    var s = state || {};
    var bg = s.bgTasks || {};
    var dup = bg.dup || {};
    var bak = bg.backup || {};
    var usb = s.usb || {};
    var liveArr = (s.livestream && s.livestream.jobs) || [];

    var bakSessions = bak.sessions || [];
    var hasBackupActivity = !!(bak.active || bakSessions.length > 0);
    var arc = s.archive || null;
    var arcRunning = !!(arc && !arc.finished);
    var count = (dup.active ? 1 : 0) + (hasBackupActivity ? 1 : 0) + (usb.running ? 1 : 0) + (liveArr.length ? 1 : 0) + (arcRunning ? 1 : 0);
    if (count === 0) {
      card.classList.add("hidden");
      return;
    }
    card.classList.remove("hidden");
    if (window.NasDynamicIsland459) window.NasDynamicIsland459.update(s, bgTasksExpanded);
    if (cntEl) updateStatText(cntEl, count + " đang thực thi");
    if (chev) chev.innerHTML = window.phosphorSvg(bgTasksExpanded ? "caret-up" : "caret-down");
    body.classList.toggle("hidden", !bgTasksExpanded);
    if (!bgTasksExpanded) return;

    var curBakMode = ((s.toolbox && s.toolbox.backupMode) || bak.backupMode || "both");
    var img = bak.images || {};
    var vid = bak.videos || {};
    var curF = curBakMode === "image" ? (img.currentFile || "...") : (curBakMode === "video" ? (vid.currentFile || "...") : (bak.currentFile || "..."));
    var bgTaskSig = [
      dup.active ? 1 : 0,
      dup.running ? 1 : 0,
      hasBackupActivity ? 1 : 0,
      bak.active ? 1 : 0,
      curBakMode || "",
      bakSessions.length,
      usb.running ? 1 : 0,
      liveArr.length,
      arcRunning ? (arc.kind + ":" + (arc.written || 0) + ":" + (arc.total || 0)) : ""
    ].join("|");

    if (bgTaskSig === lastBgTasksSignature && body.children.length > 0) {
      if (dup.active) {
        var dp = Math.min(100, Math.max(0, (dup.percent || 0) * 100));
        var dLbl = dup.resultCount > 0 ? (window.phosphorSvg("check-circle") + " Tìm thấy " + dup.resultCount + " tệp trùng") : (window.phosphorSvg("bug") + " Đang quét Rust — Tầng " + (dup.stageNum || 1) + "/" + (dup.totalStages || 3));
        var elBar = document.getElementById("bgDupBar");
        var elPct = document.getElementById("bgDupPct");
        var elScanned = document.getElementById("bgDupScanned");
        var elFound = document.getElementById("bgDupFound");
        var elLbl = document.getElementById("bgDupLbl");
        var elStage = document.getElementById("bgDupStage");
        var elTime = document.getElementById("bgDupTimeTxt");
        if (elBar) elBar.style.width = dp.toFixed(1) + "%";
        if (elPct) elPct.textContent = dp.toFixed(1) + "%";
        if (elScanned) elScanned.textContent = (dup.scanned || 0).toLocaleString();
        if (elFound) elFound.textContent = (dup.found || 0).toLocaleString();
        if (elLbl) elLbl.innerHTML = dLbl;
        if (elStage) elStage.textContent = String(dup.stage || "");
        if (elTime) {
          var dt = getLiveDupTime();
          elTime.innerHTML = dup.running ? (' • ' + window.phosphorSvg("timer") + ' ' + fmtDurSec(dt.elapsedSec) + ' / còn ' + fmtEtaSec(dt.etaSec)) : '';
        }
      }
      if (bak.active) {
        var bp = Math.min(100, Math.max(0, (bak.progress || 0) * 100));
        var elBakBar = document.getElementById("bgBakBar");
        var elBakPct = document.getElementById("bgBakPct");
        var elBakCur = document.getElementById("bgBakCurFile");
        var elBakSpd = document.getElementById("bgBakSpeed");
        var elBakTime = document.getElementById("bgBakTimeTxt");
        if (elBakBar) elBakBar.style.width = bp.toFixed(1) + "%";
        if (elBakPct) elBakPct.textContent = bp.toFixed(1) + "%";
        if (elBakCur) elBakCur.textContent = String(curF || "...");
        var curSpd = curBakMode === "image" ? (img.speedBps || 0) : (curBakMode === "video" ? (vid.speedBps || 0) : (bak.speedBps || 0));
        if (elBakSpd && curSpd > 0) elBakSpd.textContent = fmtBytes(curSpd) + "/s";
        if (elBakTime) {
          var bt = getLiveBakTime();
          elBakTime.innerHTML = ' • ' + window.phosphorSvg("timer") + ' ' + fmtDurSec(bt.elapsedSec) + ' / còn ' + fmtEtaSec(bt.etaSec);
        }
      }
      if (liveArr.length) {
        liveArr.forEach(function (j) {
          var jId = String(j.jobId || "");
          var elTime = document.querySelector('.bg-live-time[data-job-id="' + jId + '"]');
          if (elTime) elTime.textContent = fmtDurSec(getLiveJobDurationSec(jId, j.duration));
          var elSub = document.querySelector('.bg-live-sub[data-job-id="' + jId + '"]');
          if (elSub) elSub.textContent = (j.fileSize || "0 B") + (j.speed ? (" • " + j.speed) : "");
          var elFname = document.querySelector('.bg-live-fname[data-job-id="' + jId + '"]');
          var fName = (j.outputFile || "").split("/").pop() || "đang tạo file...";
          if (elFname) elFname.textContent = fName;
        });
      }
      return;
    }
    lastBgTasksSignature = bgTaskSig;

    var html = "";
    if (arcRunning) {
      var ap = arc.total > 0 ? Math.min(99, Math.max(0, (arc.written * 100) / arc.total)) : 0;
      var arcTitle = arc.kind === "zip" ? "Nén thư mục ZIP (Rust ZIP64)" : "Giải nén tại NAS (Rust ZIP64)";
      var arcSub = arc.total > 0
        ? (fmtBytes(arc.written || 0) + " / " + fmtBytes(arc.total) + (arc.speedBps > 0 ? (" • " + fmtBytes(arc.speedBps) + "/s") : ""))
        : (arc.message || "Đang xử lý trực tiếp trên NAS...");
      html += '<div id="bgArchiveOpen" style="padding:8px 0;border-bottom:1px solid rgba(148,163,184,0.12);cursor:pointer;">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
          '<div style="flex:1;min-width:0;"><div class="list-title">' + arcTitle + '</div>' +
          '<div class="list-sub" style="color:var(--ux-cyan);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + String(arc.fileName || "--").replace(/</g, "&lt;") + '</div></div>' +
          '<span class="badge" style="color:var(--ux-cyan);">' + (arc.total > 0 ? (ap.toFixed(0) + "%") : "Đang chạy") + '</span>' +
        '</div>' +
        '<div class="bar-track" style="margin:6px 0;"><div class="bar-fill" style="width:' + (arc.total > 0 ? ap.toFixed(1) : "45") + '%;background:var(--ux-cyan);"></div></div>' +
        '<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--ux-text-2);"><span>' + String(arcSub).replace(/</g, "&lt;") + '</span><b>Chạm để mở</b></div>' +
      '</div>';
    }
    if (dup.active) {
      var dp = Math.min(100, Math.max(0, (dup.percent || 0) * 100));
      var dLbl = dup.resultCount > 0 ? (window.phosphorSvg("check-circle") + " Tìm thấy " + dup.resultCount + " tệp trùng") : (window.phosphorSvg("bug") + " Đang quét Rust — Tầng " + (dup.stageNum || 1) + "/" + (dup.totalStages || 3));
      var dt = getLiveDupTime();
      var dTimeTxt = dup.running ? (' • ' + window.phosphorSvg("timer") + ' ' + fmtDurSec(dt.elapsedSec) + ' / còn ' + fmtEtaSec(dt.etaSec)) : '';
      html += '<div id="bgDupOpen" data-bg-open="duplicate" style="padding:8px 0;border-bottom:1px solid rgba(148,163,184,0.12);cursor:pointer;">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
          '<div style="flex:1;"><div class="list-title">Quét &amp; dọn trùng lặp</div><div id="bgDupLbl" class="list-sub" style="color:' + COLOR_BLUE + ';">' + dLbl + '</div></div>' +
          (dup.running ? '<div style="display:flex;gap:4px;"><button class="zoom-btn" id="bgDupCancelBtn" data-bg-cancel="duplicate" aria-label="Hủy quét trùng lặp" style="color:var(--ux-red);">' + window.phosphorSvg("x") + '</button></div>' : '') +
        '</div>' +
        (dup.stage ? '<div id="bgDupStage" class="list-sub" style="margin-top:3px;">' + String(dup.stage).replace(/</g, "&lt;") + '</div>' : '<div id="bgDupStage" class="list-sub hidden" style="margin-top:3px;"></div>') +
        '<div class="bar-track" style="margin:6px 0;"><div id="bgDupBar" class="bar-fill" style="width:' + dp.toFixed(1) + '%;background:var(--ux-purple);"></div></div>' +
        '<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--ux-text-2);"><span>Đã duyệt: <b id="bgDupScanned">' + (dup.scanned || 0).toLocaleString() + '</b> • Ứng viên: <b id="bgDupFound">' + (dup.found || 0).toLocaleString() + '</b><span id="bgDupTimeTxt">' + dTimeTxt + '</span></span><b id="bgDupPct">' + dp.toFixed(1) + '%</b></div>' +
      '</div>';
    }
    if (bak.active || bakSessions.length > 0) {
      var showImg = curBakMode !== "video" && (img.total > 0 || curBakMode === "image");
      var showVid = curBakMode !== "image" && (vid.total > 0 || curBakMode === "video");
      var bp = Math.min(100, Math.max(0, (bak.progress || 0) * 100));
      var curSpdVal = curBakMode === "image" ? (img.speedBps || 0) : (curBakMode === "video" ? (vid.speedBps || 0) : (bak.speedBps || 0));
      var bSpd = bak.active ? (curSpdVal > 0 ? (fmtBytes(curSpdVal) + "/s") : "Đang đối chiếu...") : (bakSessions.length + " máy trên NAS");
      var bModeLbl = backupModeLabel(curBakMode);
      var bt = getLiveBakTime();
      var bTimeTxt = bak.active ? (' • ' + window.phosphorSvg("timer") + ' ' + fmtDurSec(bt.elapsedSec) + ' / còn ' + fmtEtaSec(bt.etaSec)) : '';
      html += '<div id="bgBakOpen" style="padding:8px 0;border-bottom:1px solid rgba(148,163,184,0.12);cursor:pointer;">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;"><div class="list-title">Đồng bộ NAS • ' + bModeLbl + '</div><span class="badge" id="bgBakSpeed" style="color:var(--ux-green);">' + bSpd + '</span></div>';

      if (bak.active) {
        html += '<div id="bgBakCurFile" class="list-sub" style="margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + String(curF).replace(/</g, "&lt;") + '</div>';
        if (showImg || showVid) {
          var ip = img.total > 0 ? Math.min(100, (img.processed * 100) / img.total) : 0;
          var vp = vid.total > 0 ? Math.min(100, (vid.processed * 100) / vid.total) : 0;
          html += '<div style="display:flex;gap:8px;margin-top:5px;">' +
            (showImg ? '<div style="flex:1;"><div style="display:flex;justify-content:space-between;font-size:10.5px;color:var(--ux-cyan);"><span>Ảnh: ' + (img.processed || 0) + '/' + (img.total || 0) + ' • ' + fmtEtaSec(img.etaSeconds) + '</span><span>' + (img.speedBps > 0 ? (fmtBytes(img.speedBps) + "/s") : "--") + '</span></div><div class="bar-track" style="margin:2px 0;"><div class="bar-fill" style="width:' + ip.toFixed(1) + '%;background:var(--ux-cyan);"></div></div><div style="font-size:10px;color:var(--ux-text-3);">' + fmtBytes(img.bytesUploaded || 0) + ' / ' + fmtBytes(img.bytesTotal || 0) + ' (còn ' + fmtBytes(img.bytesRemaining || 0) + ')</div></div>' : '') +
            (showVid ? '<div style="flex:1;"><div style="display:flex;justify-content:space-between;font-size:10.5px;color:var(--ux-yellow);"><span>Video: ' + (vid.processed || 0) + '/' + (vid.total || 0) + ' • ' + fmtEtaSec(vid.etaSeconds) + '</span><span>' + (vid.speedBps > 0 ? (fmtBytes(vid.speedBps) + "/s") : "--") + '</span></div><div class="bar-track" style="margin:2px 0;"><div class="bar-fill" style="width:' + vp.toFixed(1) + '%;background:var(--ux-yellow);"></div></div><div style="font-size:10px;color:var(--ux-text-3);">' + fmtBytes(vid.bytesUploaded || 0) + ' / ' + fmtBytes(vid.bytesTotalPending || 0) + ' (còn ' + fmtBytes(vid.bytesRemaining || 0) + ')</div></div>' : '') +
          '</div>';
        }
        if (curBakMode === "both") {
          var tUpB = bak.bytesWritten || 0;
          var tTotB = bak.bytesTotal || 0;
          var tRemB = bak.bytesRemaining != null ? bak.bytesRemaining : Math.max(0, tTotB - tUpB);
          html += '<div class="bar-track" style="margin:6px 0;"><div id="bgBakBar" class="bar-fill" style="width:' + bp.toFixed(1) + '%;background:var(--ux-green);"></div></div>' +
            '<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--ux-text-2);"><span>Tổng: ' + (bak.processed || 0) + ' / ' + (bak.total || 0) + ' tệp<span id="bgBakTimeTxt">' + bTimeTxt + '</span></span><b id="bgBakPct">' + bp.toFixed(1) + '%</b></div>' +
            '<div style="font-size:10.5px;color:var(--ux-text-3);margin-top:2px;">Đã tải: ' + fmtBytes(tUpB) + ' • Còn lại: ' + fmtBytes(tRemB) + ' / Tổng: ' + fmtBytes(tTotB) + (bak.freedSessionBytes > 0 ? (' • Giải phóng ' + fmtBytes(bak.freedSessionBytes)) : '') + '</div>';
        } else {
          var modeEta = curBakMode === "image" ? img.etaSeconds : vid.etaSeconds;
          html += '<div style="font-size:10.5px;color:var(--ux-text-2);margin-top:4px;"><span id="bgBakTimeTxt">' + window.phosphorSvg("timer") + ' Đã chạy: ' + fmtDurSec(bt.elapsedSec) + ' • Còn lại: ' + fmtEtaSec(modeEta) + '</span></div>';
        }
      }

      if (bakSessions.length > 1 || (!bak.active && bakSessions.length > 0)) {
        html += '<div style="margin-top:6px;padding-top:5px;border-top:1px dashed rgba(148,163,184,0.18);font-size:11px;color:var(--ux-text-2);">';
        bakSessions.forEach(function (ms) {
          var mSt = ms.slotGranted ? (ms.speedBps > 0 ? (fmtBytes(ms.speedBps) + "/s") : "Đang chạy") : ("Xếp hàng #" + (ms.queuePosition || 1));
          html += '<div style="display:flex;justify-content:space-between;margin-top:2px;"><span>' + window.phosphorSvg("device-mobile") + ' ' + String(ms.deviceName || "Android").replace(/</g, "&lt;") + ' (' + backupModeLabel(ms.backupMode) + ' • ' + (ms.processed || 0) + '/' + (ms.total || 0) + ')</span><b style="color:' + (ms.slotGranted ? 'var(--ux-cyan)' : 'var(--ux-yellow)') + ';">' + mSt + '</b></div>';
        });
        html += '</div>';
      }
      html += '</div>';
    }
    if (usb.running) {
      var up = usb.bytesTotal > 0 ? Math.min(100, (usb.bytesProcessed * 100) / usb.bytesTotal) : (usb.filesTotal > 0 ? Math.min(100, (usb.filesDone * 100) / usb.filesTotal) : 0);
      html += '<div style="padding:8px 0;border-bottom:1px solid rgba(148,163,184,0.12);">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">' +
          '<div id="bgUsbOpen" style="flex:1;cursor:pointer;"><div class="list-title">Nhập dữ liệu USB</div><div class="list-sub" style="color:var(--ux-cyan);">' + escHtml(usb.phase === "cancelling" ? "Đang hủy..." : ("Đang chép từ " + (usb.device || "USB"))) + '</div></div>' +
          '<button class="zoom-btn" id="bgUsbCancelBtn" aria-label="Hủy nhập USB" style="color:var(--ux-red);">' + window.phosphorSvg("x") + '</button>' +
        '</div>' +
        (usb.currentFile ? '<div class="list-sub" style="margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Tệp: ' + String(usb.currentFile).replace(/</g, "&lt;") + '</div>' : '') +
        '<div class="bar-track" style="margin:6px 0;"><div class="bar-fill" style="width:' + up.toFixed(1) + '%;background:var(--ux-cyan);"></div></div>' +
        '<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--ux-text-2);"><span>' + (usb.filesDone || 0) + '/' + (usb.filesTotal || 0) + ' tệp • ' + fmtBytes(usb.bytesProcessed || 0) + '</span><b>' + fmtBytes(usb.speedBps || 0) + '/s</b></div>' +
      '</div>';
    }
    if (liveArr.length) {
      html += '<div id="bgLiveOpen" style="padding:8px 0;cursor:pointer;">' +
        '<div class="list-title">Ghi hình Livestream <span class="badge" style="color:var(--ux-orange);margin-left:4px;">' + window.phosphorSvg("circle", 'style="width:9px;height:9px;vertical-align:0;"') + ' ' + liveArr.length + ' kênh</span></div>';
      liveArr.forEach(function (j) {
        var plat = j.platform === "tiktok" ? "TikTok" : (j.platform === "facebook" ? "Facebook" : (j.platform === "youtube" ? "YouTube" : (j.platform === "shopee" ? "Shopee" : (j.platform || "Livestream"))));
        var lbl = j.watchUsername ? (plat + " • @" + j.watchUsername) : (plat + (j.jobId ? (" • " + String(j.jobId).slice(-6)) : ""));
        var fName = (j.outputFile || "").split("/").pop() || "đang tạo file...";
        var jId = String(j.jobId || "");
        html += '<div style="margin-top:6px;padding-left:8px;border-left:2px solid var(--ux-orange);">' +
          '<div style="display:flex;justify-content:space-between;font-size:12px;"><b>' + escHtml(lbl) + '</b><span class="bg-live-time" data-job-id="' + escHtml(jId) + '" style="color:var(--ux-orange);">' + fmtDurSec(getLiveJobDurationSec(jId, j.duration)) + '</span></div>' +
          '<div style="display:flex;justify-content:space-between;font-size:11px;color:var(--ux-text-2);"><span class="bg-live-fname" data-job-id="' + escHtml(jId) + '" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:65%;">' + escHtml(fName) + '</span><span class="bg-live-sub" data-job-id="' + escHtml(jId) + '">' + escHtml((j.fileSize || "0 B") + (j.speed ? (" • " + j.speed) : "")) + '</span></div>' +
        '</div>';
      });
      html += '</div>';
    }

    body.innerHTML = html;
    if (!body.getAttribute("data-bg-delegated")) {
      body.setAttribute("data-bg-delegated", "1");
      body.addEventListener("click", function (ev) {
        var target = ev.target;
        if (!target || !target.closest) return;
        if (target.closest("#bgDupCancelBtn")) { ev.stopPropagation(); callBridge("cancelDuplicateScan"); return; }
        if (target.closest("#bgUsbCancelBtn")) { ev.stopPropagation(); callBridge("cancelUsbImport"); return; }
        if (target.closest("#bgArchiveOpen")) { callBridge("restoreArchiveProgress"); return; }
        if (target.closest("#bgDupOpen")) { openSubUiModal("duplicate"); return; }
        if (target.closest("#bgBakOpen")) { openAutoBackupModal(); return; }
        if (target.closest("#bgUsbOpen")) { openSubUiModal("usbImport"); return; }
        if (target.closest("#bgLiveOpen")) { openLivestreamModal(); return; }
      });
    }
  }

  function openSubUiModal(kind) {
    activeSubUi = kind;
    var modal = document.getElementById("subUiModal");
    if (modal) modal.removeAttribute("data-dirty");
    if (kind === "lanWhitelist") callBridge("fetchLanWhitelist");
    else if (kind === "nasBackup") callBridge("fetchNasBackups");
    else if (kind === "failedUploads") callBridge("fetchFailedUploads");
    else if (kind === "usbImport") callBridge("fetchUsbImport");
    else if (kind === "sleepSchedule") callBridge("fetchSleepSchedule");
    else if (kind === "download") callBridge("refreshDashboard");
    else if (kind === "duplicate") {
      lastDupModalSig = "";
      dupVisibleLimit = 25;
      callBridge("refreshDuplicateSchedule");
    }
    modal.classList.remove("hidden");
    renderSubUiModal(false);
    syncDialogs();
  }

  function renderSubUiModal(fromUpdate) {
    var titleEl = document.getElementById("subUiTitle");
    var bodyEl = document.getElementById("subUiBody");
    var refBtn = document.getElementById("subUiRefreshBtn");
    var modal = document.getElementById("subUiModal");
    if (!titleEl || !bodyEl) return;
    if (fromUpdate) {
      var ae = document.activeElement;
      if (ae && bodyEl.contains(ae) && (ae.tagName === "INPUT" || ae.tagName === "SELECT" || ae.tagName === "TEXTAREA")) return;
      if (modal && modal.getAttribute("data-dirty") === "1") return;
    }
    var s = state || {};
    var html = "";
    refBtn.classList.toggle("hidden", activeSubUi === "guest" || activeSubUi === "social" || activeSubUi === "bandwidth");
    var subIcoEl = document.getElementById("subUiIco");
    if (subIcoEl && window.phosphorSvg && subIcoEl.getAttribute("data-kind") !== activeSubUi) {
      var subIcons = {
        guest: "key", social: "cloud-arrow-down", performance: "gauge", lanWhitelist: "shield",
        bandwidth: "chart-line", nasBackup: "floppy-disk", failedUploads: "warning", usbImport: "usb",
        sleepSchedule: "moon-stars", download: "magnet", duplicate: "copy", organizer: "magic-wand", about: "info"
      };
      subIcoEl.innerHTML = window.phosphorSvg(subIcons[activeSubUi] || "info", 'class="svg-ico" aria-hidden="true"');
      subIcoEl.setAttribute("data-kind", activeSubUi || "");
    }

    if (activeSubUi === "guest") {
      titleEl.textContent = "KHÁCH WEBDAV / FTP";
      var g = s.guest || {};
      html += '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px;">' +
        [15, 60, 180, 1440].map(function (m) {
          return '<button class="btn-pill primary" data-gmin="' + m + '">' + (m >= 60 ? (m / 60) + ' giờ' : m + ' phút') + '</button>';
        }).join("") + '</div>';
      if (g.loading) html += '<div class="list-sub" style="padding:8px 0;">Đang tạo tài khoản khách...</div>';
      if (g.error) html += '<div class="list-sub" style="color:' + COLOR_RED + ';padding:6px 0;">' + String(g.error).replace(/</g, "&lt;") + '</div>';
      if (g.username) {
        var hostMatch = String(s.baseUrl || s.apiBase || "").match(/\/\/([^:/]+)/);
        var hostIp = (hostMatch && hostMatch[1]) || "192.168.100.254";
        var ftpUrl = "ftp://" + encodeURIComponent(g.username) + ":" + encodeURIComponent(g.password || "") + "@" + hostIp + ":2121/";
        var qrMarkup = window.NasShareQr ? window.NasShareQr.renderQrSvg(ftpUrl) : "";
        var btnUser = window.NasShareQr ? window.NasShareQr.copyButtonMarkup("", "Chép User", g.username) : "";
        var btnPass = window.NasShareQr ? window.NasShareQr.copyButtonMarkup("", "Chép Pass", g.password || "") : "";
        var btnUrl = window.NasShareQr ? window.NasShareQr.copyButtonMarkup("", "Chép FTP", ftpUrl) : "";
        html += '<div class="u478-card" style="margin:6px 0 10px;">' +
          (qrMarkup ? ('<div class="u478-frame">' + qrMarkup + '</div>') : '') +
          '<div class="u478-hint">Quét mã QR để đăng nhập FTP tạm thời • Hết hạn: <b>' + String(g.expiresAt || "--").replace(/</g, "&lt;") + '</b></div>' +
          '<div class="u254-guest-creds">' +
            '<div class="u254-cred-row"><span>User: <b class="u254-cred-val">' + String(g.username).replace(/</g, "&lt;") + '</b></span>' + btnUser + '</div>' +
            '<div class="u254-cred-row"><span>Pass: <b class="u254-cred-val">' + String(g.password || "").replace(/</g, "&lt;") + '</b></span>' + btnPass + '</div>' +
            '<div class="u254-cred-row"><span class="u254-cred-val" style="font-size:11px;color:var(--ux-cyan);">' + ftpUrl.replace(/</g, "&lt;") + '</span>' + btnUrl + '</div>' +
          '</div>' +
        '</div>' +
        '<button class="btn-pill danger" id="gRevokeBtn" style="width:100%;">Thu hồi tài khoản khách</button>';
      } else {
        html += '<div class="list-sub">Chọn thời hạn phía trên để tạo tài khoản FTP tạm thời kèm mã QR cho khách.</div>';
      }
      bodyEl.innerHTML = html;
      bodyEl.querySelectorAll("[data-gmin]").forEach(function (b) {
        b.addEventListener("click", function () { callBridge("createGuestPass", Number(b.getAttribute("data-gmin"))); });
      });
      var rv = document.getElementById("gRevokeBtn");
      if (rv) rv.addEventListener("click", function () { callBridge("revokeGuestPass"); });
    } else if (activeSubUi === "social") {
      titleEl.textContent = "TẢI VIDEO MXH";
      var sc = s.social || {};
      var oldVal = (document.getElementById("socUrlInp") && document.getElementById("socUrlInp").value) || "";
      html += '<input class="ux-input" style="margin:0 0 8px;" id="socUrlInp" type="url" placeholder="Dán link TikTok, Douyin, YouTube, FB..." value="' + oldVal.replace(/"/g, "&quot;") + '" />' +
        '<div style="display:flex;gap:8px;margin-bottom:10px;">' +
          '<button class="btn-pill primary" style="flex:1;" id="socDlBtn">' + (sc.extracting ? "Đang tải..." : "Tải vào Downloads") + '</button>' +
          '<button class="btn-pill" id="socPasteBtn">Dán link</button>' +
        '</div>';
      if (sc.status) html += '<div class="list-sub" style="margin-bottom:8px;color:var(--ux-cyan);">' + String(sc.status).replace(/</g, "&lt;") + '</div>';
      (sc.history || []).forEach(function (h) {
        html += '<div class="list-item"><div style="flex:1;min-width:0;"><div class="list-title" style="font-size:12px;">' + escHtml(h.title || "") + '</div><div class="list-sub">' + escHtml(h.status || "") + ' • ' + escHtml(h.folder || "") + '</div></div></div>';
      });
      bodyEl.innerHTML = html;
      document.getElementById("socPasteBtn").addEventListener("click", function () {
        var b = bridge();
        if (b && typeof b.getClipboardText === "function") document.getElementById("socUrlInp").value = b.getClipboardText() || "";
      });
      document.getElementById("socDlBtn").addEventListener("click", function () {
        var u = (document.getElementById("socUrlInp").value || "").trim();
        if (u) { callBridge("downloadSocialVideo", u, "Downloads"); showToast("Đang gửi yêu cầu tải video..."); }
      });
    } else if (activeSubUi === "performance") {
      titleEl.textContent = "HIỆU NĂNG & MẠNG";
      if (!bodyEl.querySelector(".u277")) window.NasPerformanceGauge.mount(bodyEl, function () {
        if (!bridge() || typeof bridge().runSpeedTest !== "function") return false;
        callBridge("runSpeedTest");
        return true;
      });
      window.NasPerformanceGauge.render(bodyEl, s.perf || {}, s.connLabel);
      if (window.NasStatusNet238) window.NasStatusNet238.renderInPerfModal(bodyEl, s);
    } else if (activeSubUi === "lanWhitelist") {
      titleEl.textContent = "LAN WHITELIST";
      var wl = s.whitelist || {};
      var prevWlVal = (document.getElementById("wlInp") && document.getElementById("wlInp").value) || "";
      html += '<div style="display:flex;gap:6px;margin-bottom:8px;"><input class="ux-input" style="margin:0;flex:1;" id="wlInp" placeholder="192.168.1.50 hoặc 100.64.0.0/10" value="' + escHtml(prevWlVal) + '" /><button class="btn-pill primary" id="wlAddBtn">Thêm</button></div>';
      if (wl.error || wl.status || wl.loading) html += '<div id="wlMessage" class="list-sub" role="status"></div>';
      (wl.ips || []).forEach(function (ip) {
        var safeIp = escHtml(ip);
        html += '<div class="list-item"><div class="list-title">' + safeIp + '</div><button class="zoom-btn icon-sq" data-wldel="' + safeIp + '" data-wlsub="0" style="color:var(--ux-red);" aria-label="Xóa IP">' + window.phosphorSvg("x") + '</button></div>';
      });
      (wl.subnets || []).forEach(function (sb) {
        var safeSb = escHtml(sb);
        html += '<div class="list-item"><div class="list-title">' + safeSb + '</div><button class="zoom-btn icon-sq" data-wldel="' + safeSb + '" data-wlsub="1" style="color:var(--ux-red);" aria-label="Xóa subnet">' + window.phosphorSvg("x") + '</button></div>';
      });
      bodyEl.innerHTML = html;
      var wlInpEl = document.getElementById("wlInp");
      if (wlInpEl) wlInpEl.addEventListener("input", function () { if (modal) modal.setAttribute("data-dirty", "1"); });
      var wlMessage = document.getElementById("wlMessage");
      if (wlMessage) {
        wlMessage.textContent = wl.error || wl.status || "Đang cập nhật whitelist…";
        if (wl.error) wlMessage.style.color = "var(--ux-red)";
      }
      document.getElementById("wlAddBtn").disabled = !!wl.loading;
      document.getElementById("wlAddBtn").addEventListener("click", function () {
        var v = (document.getElementById("wlInp").value || "").trim();
        if (v) {
          if (modal) modal.removeAttribute("data-dirty");
          document.getElementById("wlInp").value = "";
          callBridge("addLanWhitelist", v);
        }
      });
      bodyEl.querySelectorAll("[data-wldel]").forEach(function (b) {
        b.disabled = !!wl.loading;
        b.addEventListener("click", function () { callBridge("removeLanWhitelist", b.getAttribute("data-wldel"), b.getAttribute("data-wlsub") === "1"); });
      });
    } else if (activeSubUi === "bandwidth") {
      titleEl.textContent = "GIỚI HẠN BĂNG THÔNG";
      var curBps = (s.perf && s.perf.bandwidthLimit) || 0;
      html += '<div class="list-sub" style="margin-bottom:10px;">Giới hạn tốc độ tải lên NAS để tránh nghẽn mạng gia đình.</div>' +
        [[0, "Không giới hạn"], [5 * 1024 * 1024, "5 MB/s"], [10 * 1024 * 1024, "10 MB/s"], [20 * 1024 * 1024, "20 MB/s"]].map(function (opt) {
          var act = curBps === opt[0];
          return '<div class="list-item" data-bw="' + opt[0] + '"><div class="list-title">' + opt[1] + '</div><span class="badge" style="color:' + (act ? COLOR_BLUE : "var(--ux-text-3)") + ';">' + (act ? "Đang chọn" : "Chọn") + '</span></div>';
        }).join("");
      bodyEl.innerHTML = html;
      bodyEl.querySelectorAll("[data-bw]").forEach(function (el) {
        el.addEventListener("click", function () { callBridge("setBandwidthLimit", Number(el.getAttribute("data-bw"))); });
      });
    } else if (activeSubUi === "nasBackup") {
      titleEl.textContent = "SAO LƯU CẤU HÌNH NAS";
      var nb = s.nasBackup || {};
      html += '<button class="btn-pill primary" id="nbCreateBtn" style="width:100%;margin-bottom:10px;">' + (nb.creating ? "Đang tạo..." : "+ Tạo bản sao lưu cấu hình") + '</button>';
      if (nb.message) html += '<div class="list-sub" style="margin-bottom:8px;">' + escHtml(nb.message) + '</div>';
      var nbItems = nb.items || [];
      if (!nbItems.length) {
        html += '<div class="files-center-state" style="padding:18px 12px;font-size:12px;">Chưa có bản sao lưu cấu hình nào trên NAS.</div>';
      }
      nbItems.forEach(function (it) {
        var safeFn = escHtml(it.filename || "");
        html += '<div class="list-item"><div style="flex:1;min-width:0;"><div class="list-title" style="font-size:12px;">' + safeFn + '</div><div class="list-sub">' + escHtml(it.size || "") + ' • ' + escHtml(it.date || "") + '</div></div>' +
          '<div style="display:flex;gap:5px;align-items:center;"><button class="zoom-btn" data-nbrest="' + safeFn + '" data-u003-hold="1000" style="color:var(--ux-cyan);">Giữ khôi phục</button><button class="zoom-btn icon-sq" data-nbdel="' + safeFn + '" style="color:var(--ux-red);" aria-label="Xóa bản sao lưu">' + window.phosphorSvg("x") + '</button></div></div>';
      });
      bodyEl.innerHTML = html;
      if (window.NasHoldConfirm003) window.NasHoldConfirm003.bindAll();
      document.getElementById("nbCreateBtn").addEventListener("click", function () { callBridge("createNasBackup"); showToast("Đang tạo bản sao lưu cấu hình..."); });
      bodyEl.querySelectorAll("[data-nbrest]").forEach(function (b) {
        b.addEventListener("click", function () {
          var fn = b.getAttribute("data-nbrest");
          if (fn) { callBridge("restoreNasBackup", fn); showToast("Đang khôi phục cấu hình: " + fn); }
        });
      });
      bodyEl.querySelectorAll("[data-nbdel]").forEach(function (b) {
        b.addEventListener("click", function () {
          var fn = b.getAttribute("data-nbdel");
          if (!fn) return;
          openFileDeleteConfirmation("Xóa bản sao lưu cấu hình?", fn, false, b, function () {
            callBridge("deleteNasBackup", fn);
          }, true);
        });
      });
    } else if (activeSubUi === "failedUploads") {
      titleEl.textContent = "TỆP TẢI LÊN LỖI";
      var fu = s.failedUploads || [];
      html += fu.length ? '<button class="btn-pill primary" id="fuRetryAllBtn" style="width:100%;margin-bottom:10px;">Thử lại tất cả (' + fu.length + ')</button>' : '<div class="list-sub">Không có tệp tải lên lỗi nào.</div>';
      fu.forEach(function (f) {
        html += '<div class="list-item"><div style="flex:1;min-width:0;"><div class="list-title" style="font-size:12px;">' + String(f.name || "").replace(/</g, "&lt;") + '</div><div class="list-sub">' + String(f.error || "").replace(/</g, "&lt;") + '</div></div>' +
          '<button class="zoom-btn" data-furetry="' + f.id + '">Thử lại</button></div>';
      });
      bodyEl.innerHTML = html;
      var ra = document.getElementById("fuRetryAllBtn");
      if (ra) ra.addEventListener("click", function () { callBridge("retryAllFailedUploads"); });
      bodyEl.querySelectorAll("[data-furetry]").forEach(function (b) { b.addEventListener("click", function () { callBridge("retryFailedUpload", Number(b.getAttribute("data-furetry"))); }); });
    } else if (activeSubUi === "usbImport") {
      titleEl.textContent = "NHẬP DỮ LIỆU TỪ USB";
      var usb = s.usb || {};
      var up = usb.bytesTotal > 0 ? Math.min(100, (usb.bytesProcessed * 100) / usb.bytesTotal) : (usb.filesTotal > 0 ? Math.min(100, (usb.filesDone * 100) / usb.filesTotal) : 0);
      var usbPhases = { idle: "Chờ thiết bị USB", copying: "Đang chép", cancelling: "Đang hủy",
        done: "Đã hoàn tất", cancelled: "Đã hủy", error: "Nhập USB gặp lỗi" };
      var usbStatus = usb.loading ? "Đang kiểm tra USB" : (usbPhases[usb.phase] || "Chờ thiết bị USB");
      var usbMessage = String(usb.message || "").trim();
      if (/^(?:lỗi:\s*)?null$/i.test(usbMessage)) usbMessage = "";
      html += '<div class="list-item"><div class="list-title">Trạng thái</div><span class="badge" style="color:' + (usb.running ? COLOR_BLUE : COLOR_GREEN) + ';">' + usbStatus + '</span></div>' +
        (usb.device ? '<div class="list-item"><div class="list-title">Thiết bị USB</div><span class="badge">' + String(usb.device).replace(/</g, "&lt;") + '</span></div>' : '') +
        (usb.running ? (
          '<div class="list-sub" style="padding:4px 0;">Tệp: ' + String(usb.currentFile || "...").replace(/</g, "&lt;") + '</div>' +
          '<div class="bar-track" style="margin:6px 0;"><div class="bar-fill" style="width:' + up.toFixed(1) + '%;background:var(--ux-cyan);"></div></div>' +
          '<div class="list-sub" style="margin-bottom:8px;">' + (usb.filesDone || 0) + '/' + (usb.filesTotal || 0) + ' tệp • ' + fmtBytes(usb.bytesProcessed || 0) + ' • ' + fmtBytes(usb.speedBps || 0) + '/s</div>'
        ) : '') +
        '<div class="list-sub" style="padding:8px 0;">' + (usbMessage || "Cắm USB vào cổng USB trên NAS để kiểm tra.").replace(/</g, "&lt;") + '</div>' +
        (usb.running
          ? '<button class="btn-pill danger" id="usbCancelBtn" style="width:100%;margin-top:8px;">Hủy nhập USB</button>'
          : '<button class="btn-pill primary" id="usbStartBtn" style="width:100%;margin-top:8px;">Bắt đầu nhập từ USB</button>');
      bodyEl.innerHTML = html;
      var uStart = document.getElementById("usbStartBtn");
      if (uStart) uStart.addEventListener("click", function () { callBridge("startUsbImport"); showToast("Đang gửi lệnh nhập USB..."); });
      var uCancel = document.getElementById("usbCancelBtn");
      if (uCancel) uCancel.addEventListener("click", function () { callBridge("cancelUsbImport"); showToast("Đang hủy nhập USB..."); });
    } else if (activeSubUi === "sleepSchedule") {
      titleEl.textContent = "LỊCH NGỦ TIẾT KIỆM ĐIỆN";
      var sl = s.sleep || {};
      var modal = document.getElementById("subUiModal");
      var dirty = modal && modal.getAttribute("data-dirty");
      var curMode = dirty ? ((document.getElementById("slModeVal") && document.getElementById("slModeVal").value) || "spindown") : (sl.mode || "spindown");
      var curEn = dirty ? (document.getElementById("slEnChk") && document.getElementById("slEnChk").checked) : !!sl.enabled;
      var curIdle = dirty ? (document.getElementById("slIdleChk") && document.getElementById("slIdleChk").checked) : (sl.idleOnly !== false);
      var curStart = dirty ? Number((document.getElementById("slStartInp") && document.getElementById("slStartInp").value) || 23) : (sl.startHour !== undefined ? sl.startHour : 23);
      var curEnd = dirty ? Number((document.getElementById("slEndInp") && document.getElementById("slEndInp").value) || 7) : (sl.endHour !== undefined ? sl.endHour : 7);
      var rawHddSt = String(sl.hddState || "").toLowerCase();
      var hddStLbl = rawHddSt.indexOf("standby") >= 0 || rawHddSt.indexOf("sleep") >= 0 ? "Đang nghỉ (Standby)" : (rawHddSt.indexOf("active") >= 0 || rawHddSt.indexOf("idle") >= 0 ? "Đang hoạt động" : "Đang giám sát");
      html += '<div class="list-item"><div class="list-title">Trạng thái ổ cứng</div><span class="badge" style="color:var(--ux-cyan);">' + escHtml(hddStLbl) + '</span></div>' +
        '<div class="list-item"><div class="list-title">Bật lịch ngủ tự động</div><input type="checkbox" role="switch" class="u013" id="slEnChk" ' + (curEn ? "checked" : "") + ' aria-label="Bật lịch ngủ tự động" /></div>' +
        '<div class="list-item" style="flex-direction:column;align-items:flex-start;gap:6px;">' +
          '<div class="list-title">Chế độ ngủ NAS</div>' +
          '<div class="seg-tabs" id="slModeGroup" style="width:100%;grid-template-columns:repeat(2,1fr);margin:0;">' +
            '<button type="button" class="seg-btn' + (curMode === "spindown" ? " active" : "") + '" data-slmode="spindown">Ngủ ổ cứng (Spindown)</button>' +
            '<button type="button" class="seg-btn' + (curMode === "suspend" ? " active" : "") + '" data-slmode="suspend">Ngủ toàn hệ thống</button>' +
          '</div>' +
          '<input type="hidden" id="slModeVal" value="' + escHtml(curMode) + '" />' +
        '</div>' +
        '<div class="list-item" style="flex-wrap:wrap;gap:8px;"><div class="list-title">Khung giờ nghỉ (0–23h)</div><div style="display:flex;gap:8px;align-items:center;"><input id="slStartInp" type="number" min="0" max="23" value="' + curStart + '" data-u018 data-u018-unit="h" aria-label="Giờ bắt đầu ngủ" class="ux-input alert-num" /><span style="color:var(--ux-text-3);">→</span><input id="slEndInp" type="number" min="0" max="23" value="' + curEnd + '" data-u018 data-u018-unit="h" aria-label="Giờ đánh thức" class="ux-input alert-num" /></div></div>' +
        '<div class="list-item"><div class="list-title">Chỉ ngủ khi NAS rảnh</div><input type="checkbox" role="switch" class="u013" id="slIdleChk" ' + (curIdle ? "checked" : "") + ' aria-label="Chỉ ngủ khi NAS rảnh" /></div>' +
        (sl.message ? ('<div class="list-sub" style="padding:6px 0;color:var(--ux-cyan);">' + escHtml(sl.message) + '</div>') : '') +
        '<button class="btn-pill primary" id="slSaveBtn" style="width:100%;margin-top:10px;">Lưu lịch ngủ NAS</button>';
      bodyEl.innerHTML = html;
      if (window.NasStepper018) window.NasStepper018.bindAll();
      if (window.NasSlidingTabs) window.NasSlidingTabs.sync(bodyEl, true);
      bodyEl.querySelectorAll("[data-slmode]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var m = btn.getAttribute("data-slmode") || "spindown";
          var hInp = document.getElementById("slModeVal");
          if (hInp) hInp.value = m;
          bodyEl.querySelectorAll("[data-slmode]").forEach(function (b) { b.classList.toggle("active", b === btn); });
          modal.setAttribute("data-dirty", "1");
        });
      });
      ["slEnChk", "slStartInp", "slEndInp", "slIdleChk"].forEach(function (id) {
        document.getElementById(id).addEventListener("change", function () { modal.setAttribute("data-dirty", "1"); });
      });
      document.getElementById("slSaveBtn").addEventListener("click", function () {
        modal.removeAttribute("data-dirty");
        var chosenMode = (document.getElementById("slModeVal") && document.getElementById("slModeVal").value) || "spindown";
        callBridge("saveSleepSchedule", !!document.getElementById("slEnChk").checked, chosenMode, Number(document.getElementById("slStartInp").value || 23), Number(document.getElementById("slEndInp").value || 7), !!document.getElementById("slIdleChk").checked);
        showToast("Đã gửi cấu hình lịch ngủ NAS");
      });
    } else if (activeSubUi === "download") {
      titleEl.textContent = "TẢI XUỐNG & QBITTORRENT";
      var oldDl = (document.getElementById("dlLinkInp") && document.getElementById("dlLinkInp").value) || "";
      var torrents = s.torrents || [];
      html += '<input class="ux-input" style="margin:0 0 8px;" id="dlLinkInp" placeholder="Dán link Magnet hoặc HTTP/HTTPS..." value="' + escHtml(oldDl) + '" />' +
        '<div style="display:flex;gap:8px;margin-bottom:10px;">' +
          '<button class="btn-pill" id="dlPickBtn" style="flex:1;">Chọn file .torrent</button>' +
          '<button class="btn-pill primary" id="dlSendBtn" style="flex:1;">+ Thêm tải về NAS</button>' +
        '</div>' +
        '<div class="card-header" style="margin:4px 0 6px;"><span class="card-title" style="font-size:11px;">DANH SÁCH TORRENT TRÊN NAS</span><span class="badge" style="color:var(--ux-cyan);">' + torrents.length + ' tác vụ</span></div>';
      if (!torrents.length) {
        html += '<div class="files-center-state" style="padding:18px 12px;font-size:12px;">Chưa có tiến trình tải qBittorrent nào đang hoạt động.</div>';
      } else {
        torrents.forEach(function (t) {
          var rawProg = Number(t.progress || 0);
          var pctT = rawProg <= 1.01 ? Math.min(100, Math.max(0, rawProg * 100)) : Math.min(100, Math.max(0, rawProg));
          var stLow = String(t.state || "").toLowerCase();
          var isPausedT = stLow.indexOf("pause") >= 0 || stLow.indexOf("stop") >= 0;
          var isDoneT = pctT >= 99.9 || stLow.indexOf("up") >= 0 || stLow.indexOf("seed") >= 0;
          var stLbl = isPausedT ? "Tạm dừng" : (isDoneT ? "Hoàn tất • Seeding" : (stLow.indexOf("check") >= 0 ? "Đang kiểm tra" : "Đang tải"));
          var stCol = isPausedT ? COLOR_YELLOW : (isDoneT ? COLOR_GREEN : COLOR_BLUE);
          var safeHash = escHtml(t.hash || "");
          html += '<div class="torrent-card">' +
            '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;">' +
              '<div style="font-size:12px;font-weight:700;color:var(--ux-text);word-break:break-word;flex:1;">' + escHtml(t.name || "Torrent") + '</div>' +
              '<span class="badge" style="color:' + stCol + ';flex-shrink:0;">' + stLbl + '</span>' +
            '</div>' +
            '<div class="bar-track" style="margin:6px 0;"><div class="bar-fill" style="width:' + pctT.toFixed(1) + '%;background:' + stCol + ';"></div></div>' +
            '<div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--ux-text-2);font-variant-numeric:tabular-nums;">' +
              '<span><b>' + pctT.toFixed(1) + '%</b> • ' + escHtml(t.speed || "0 B/s") + '</span>' +
              (safeHash ? ('<div style="display:flex;gap:5px;">' +
                (isPausedT
                  ? ('<button type="button" class="zoom-btn" data-tact="resume" data-thash="' + safeHash + '" style="color:var(--ux-green);">Tiếp tục</button>')
                  : ('<button type="button" class="zoom-btn" data-tact="pause" data-thash="' + safeHash + '">Tạm dừng</button>')) +
                '<button type="button" class="zoom-btn icon-sq" data-tact="delete" data-thash="' + safeHash + '" data-tname="' + escHtml(t.name || "Torrent") + '" style="color:var(--ux-red);" aria-label="Xóa torrent">' + window.phosphorSvg("x") + '</button>' +
              '</div>') : '') +
            '</div>' +
          '</div>';
        });
      }
      bodyEl.innerHTML = html;
      var dlInp = document.getElementById("dlLinkInp");
      if (dlInp) dlInp.addEventListener("input", function () { if (modal) modal.setAttribute("data-dirty", "1"); });
      document.getElementById("dlPickBtn").addEventListener("click", function () { callBridge("pickTorrentFile"); });
      document.getElementById("dlSendBtn").addEventListener("click", function () {
        var u = (document.getElementById("dlLinkInp").value || "").trim();
        if (u) {
          if (modal) modal.removeAttribute("data-dirty");
          document.getElementById("dlLinkInp").value = "";
          callBridge("sendDownloadLink", u);
        }
      });
      bodyEl.querySelectorAll("[data-tact]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var act = btn.getAttribute("data-tact");
          var h = btn.getAttribute("data-thash");
          if (!act || !h) return;
          if (act === "delete") {
            openFileDeleteConfirmation("Xóa tác vụ Torrent?", btn.getAttribute("data-tname") || h, false, btn, function () {
              callBridge("controlTorrent", "delete", h);
            }, true);
          } else {
            callBridge("controlTorrent", act, h);
            showToast(act === "pause" ? "Đã tạm dừng Torrent" : "Đã tiếp tục tải Torrent");
          }
        });
      });
    } else if (activeSubUi === "duplicate") {
      titleEl.textContent = "QUÉT & DỌN TRÙNG LẶP";
      var dup = s.duplicate || {};
      var groups = dup.groups || [];
      var apiBase = s.apiBase || "";
      var dsch = dup.schedule || {};
      var curDupFilter = (modal && modal.getAttribute("data-dup-filter")) || "all";
      var firstKey = groups.length > 0 && groups[0].files && groups[0].files[0] ? groups[0].files[0].path : "";
      var lastKey = groups.length > 0 && groups[groups.length - 1].files && groups[groups.length - 1].files[0] ? groups[groups.length - 1].files[0].path : "";
      var dupSig = [dup.serverStatus || "", dup.nasCleanupActive,
        curDupFilter,
        dup.scanning ? 1 : 0,
        dup.paused ? 1 : 0,
        groups.length,
        dup.count || 0,
        dup.totalGroups || 0,
        dup.wastedBytes || 0,
        dup.imageGroups || 0,
        dup.videoGroups || 0,
        dup.deleting ? 1 : 0,
        dup.redundantFiles || 0,
        dup.originalFiles || 0,
        dup.sessionDeletedCount || 0,
        dup.sessionFreedBytes || 0,
        dsch.enabled !== false ? 1 : 0,
        dsch.autoClean ? 1 : 0,
        dsch.hour,
        dsch.intervalDays,
        dsch.lastRunAt || 0,
        dupVisibleLimit,
        firstKey,
        lastKey
      ].join("|");
      if (fromUpdate && dup.scanning) {
        var existingScanBox = document.getElementById("dupScanBox");
        if (existingScanBox) {
          var dpVal = Math.min(100, Math.max(0, Number(dup.percent || 0)));
          var elStage = document.getElementById("dupModalStage");
          var elPct = document.getElementById("dupModalPct");
          var elFolder = document.getElementById("dupModalFolder");
          var elFile = document.getElementById("dupModalFile");
          var elBar = document.getElementById("dupModalBar");
          var elCounts = document.getElementById("dupModalCounts");
          var elStatus = document.getElementById("dupModalStatusBadge");

          if (elStatus) {
            elStatus.style.color = COLOR_YELLOW;
            elStatus.innerHTML = '<span class="dot warn"></span>' + (dup.paused ? 'Đã tạm dừng' : 'Đang quét...');
          }
          if (elStage) elStage.textContent = String(dup.stage || "Đang phân tích...");
          if (elPct) elPct.textContent = dpVal.toFixed(1) + "%";
          if (elBar) elBar.style.width = dpVal.toFixed(1) + "%";
          if (elFolder) {
            if (dup.currentFolder) {
              elFolder.textContent = "Thư mục: " + dup.currentFolder;
              elFolder.classList.remove("hidden");
            } else {
              elFolder.classList.add("hidden");
            }
          }
          if (elFile) {
            if (dup.currentFile) {
              elFile.textContent = "Tệp: " + dup.currentFile;
              elFile.classList.remove("hidden");
            } else {
              elFile.classList.add("hidden");
            }
          }
          if (elCounts) elCounts.textContent = "Đã duyệt: " + (dup.scanned || 0).toLocaleString() + " • Ứng viên: " + (dup.found || 0).toLocaleString();

          var dt = getLiveDupTime();
          var elElap = document.getElementById("dupModalElapsed");
          var elEta = document.getElementById("dupModalEta");
          if (elElap) elElap.textContent = fmtDurSec(dt.elapsedSec);
          if (elEta) elEta.textContent = fmtEtaSec(dt.etaSec);

          lastDupModalSig = dupSig;
          return;
        }
      }
      if (fromUpdate && dup.deleting) {
        var existingDelBox = document.getElementById("dupDelBox");
        if (existingDelBox) {
          var dt = Math.max(1, Number(dup.delTotal || 0));
          var dp2 = Math.min(dt, Number(dup.delProcessed || 0));
          var dd = Number(dup.delDone || 0);
          var dr = Math.max(0, Number(dup.delRemaining != null ? dup.delRemaining : (dt - dp2)));
          var pct2 = Math.min(100, Math.max(0, (dp2 / dt) * 100));
          var elPct = document.getElementById("dupDelPct");
          var elCur = document.getElementById("dupDelCur");
          var elBar = document.getElementById("dupDelBar");
          var elStats = document.getElementById("dupDelStats");
          if (elPct) elPct.textContent = pct2.toFixed(1) + "%";
          if (elCur) elCur.innerHTML = "Đang xóa: <b>" + String(dup.delCurrentFile || "...").replace(/</g, "&lt;") + "</b>";
          if (elBar) elBar.style.width = pct2.toFixed(1) + "%";
          if (elStats) elStats.innerHTML = 'Đã chọn: <b>' + dt + '</b> • Đã xóa: <b style="color:var(--ux-green);">' + dd + '</b> • Còn lại: <b>' + dr + '</b>' + (dup.delBytesFreed > 0 ? (' • Giải phóng: <b style="color:var(--ux-green);">' + fmtBytes(dup.delBytesFreed) + '</b>') : '');

          var curRed = Number(dup.redundantFiles || 0);
          var curSessDel = Number(dup.sessionDeletedCount || 0) + dd;
          var curSessFreed = Number(dup.sessionFreedBytes || 0) + Number(dup.delBytesFreed || 0);
          var curRem = Math.max(0, curRed - dd);
          var curTotClean = curRed + Number(dup.sessionDeletedCount || 0);
          var curProgPct = curTotClean > 0 ? Math.min(100, Math.max(0, (curSessDel / curTotClean) * 100)) : 0;

          var elScoreDel = document.getElementById("dupScoreDeleted");
          var elScoreRem = document.getElementById("dupScoreRemaining");
          var elScoreDelSub = document.getElementById("dupScoreDeletedSub");
          var elCleanBar = document.getElementById("dupCleanProgBar");
          var elCleanPct = document.getElementById("dupCleanProgPct");
          var elCleanSub = document.getElementById("dupCleanProgSub");
          var elPillCleaned = document.getElementById("dupPillCleaned");
          var elPillRedundant = document.getElementById("dupPillRedundant");

          if (elPillCleaned) elPillCleaned.textContent = curSessDel.toLocaleString() + " tệp (" + fmtBytes(curSessFreed) + ")";
          if (elPillRedundant) elPillRedundant.textContent = curRem.toLocaleString() + " tệp";
          if (elScoreDel) elScoreDel.innerHTML = curSessDel.toLocaleString() + ' <span class="dup-score-unit">tệp</span>';
          if (elScoreDelSub) elScoreDelSub.textContent = "Giải phóng: " + fmtBytes(curSessFreed);
          if (elScoreRem) elScoreRem.innerHTML = curRem.toLocaleString() + ' <span class="dup-score-unit">tệp</span>';
          if (elCleanBar) elCleanBar.style.width = curProgPct.toFixed(1) + "%";
          if (elCleanPct) elCleanPct.textContent = curProgPct.toFixed(1) + "%";
          if (elCleanSub) elCleanSub.innerHTML = 'Đã dọn: <b style="color:var(--ux-green);">' + curSessDel.toLocaleString() + '</b> / ' + curTotClean.toLocaleString() + ' bản sao • Còn lại: <b style="color:var(--ux-cyan);">' + curRem.toLocaleString() + '</b> tệp thừa';

          lastDupModalSig = dupSig;
          return;
        }
      }
      if (fromUpdate && dupSig === lastDupModalSig && bodyEl.children.length > 0) {
        return;
      }
      var settingsOpen = !!document.getElementById("dupScanSettings")?.open;
      var prevDupScroll = 0;
      var prevDupListEl = document.getElementById("dupGroupsList");
      if (prevDupListEl) prevDupScroll = prevDupListEl.scrollTop || 0;
      lastDupModalSig = dupSig;

      var totG = dup.totalGroups || groups.length;
      var redundantFiles = dup.redundantFiles != null ? Number(dup.redundantFiles) : Math.max(0, (dup.count || 0) - totG);
      var originalFiles = dup.originalFiles != null ? Number(dup.originalFiles) : totG;
      var sessionDeleted = Number(dup.sessionDeletedCount || 0) + (dup.deleting ? Number(dup.delDone || 0) : 0);
      var sessionFreed = Number(dup.sessionFreedBytes || 0) + (dup.deleting ? Number(dup.delBytesFreed || 0) : 0);
      var remainingFiles = Math.max(0, redundantFiles - (dup.deleting ? Number(dup.delDone || 0) : 0));
      var totalToClean = redundantFiles + Number(dup.sessionDeletedCount || 0);
      var cleanProgressPct = totalToClean > 0 ? Math.min(100, Math.max(0, (sessionDeleted / totalToClean) * 100)) : (redundantFiles === 0 && sessionDeleted > 0 ? 100 : 0);

      var statusTxt = "";
      if (dup.scanning) {
        statusTxt = dup.paused ? "Đã tạm dừng" : "Đang quét...";
      } else if (dup.serverStatus) {
        statusTxt = String(dup.serverStatus).replace(/&/g, "&amp;").replace(/</g, "&lt;");
      } else if (groups.length === 0) {
        statusTxt = dup.delSkipped > 0 ? "Dọn chưa hết • bỏ qua " + Number(dup.delSkipped) + " tệp" : "Danh sách hiện tại trống";
      } else {
        statusTxt = totG.toLocaleString() + " nhóm • " + redundantFiles.toLocaleString() + " bản sao thừa (giữ " + originalFiles.toLocaleString() + " gốc)";
      }
      html += '<div class="list-item dup-status-row"><div class="list-title">Trạng thái</div><span class="badge" id="dupModalStatusBadge" style="color:' + (dup.scanning ? COLOR_YELLOW : COLOR_GREEN) + ';"><span class="dot' + (dup.scanning ? ' warn' : '') + '"></span>' + statusTxt + '</span></div>';

      var settingsStart;
      var settingsHtml = "";
      if (dup.scanning) {
        var dp = Math.min(100, Math.max(0, Number(dup.percent || 0)));
        var dt = getLiveDupTime();
        html += '<div id="dupScanBox" style="background:rgba(9,14,28,0.72);border:1px solid rgba(148,163,184,0.11);border-radius:var(--ux-radius-inner);padding:10px 11px;margin:8px 0;">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:700;color:var(--ux-cyan);"><span id="dupModalStage">' + String(dup.stage || "Đang phân tích...").replace(/</g, "&lt;") + '</span><span id="dupModalPct">' + dp.toFixed(1) + '%</span></div>' +
          '<div id="dupModalFolder" class="list-sub' + (dup.currentFolder ? '' : ' hidden') + '" style="margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + (dup.currentFolder ? ('Thư mục: ' + String(dup.currentFolder).replace(/</g, "&lt;")) : '') + '</div>' +
          '<div id="dupModalFile" class="list-sub' + (dup.currentFile ? '' : ' hidden') + '" style="margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' + (dup.currentFile ? ('Tệp: ' + String(dup.currentFile).replace(/</g, "&lt;")) : '') + '</div>' +
          '<div class="bar-track" style="margin:6px 0;"><div id="dupModalBar" class="bar-fill" style="width:' + dp.toFixed(1) + '%;background:var(--ux-purple);"></div></div>' +
          '<div style="font-size:11px;color:var(--ux-text-2);margin-bottom:5px;">' + window.phosphorSvg("timer") + ' Đã chạy: <b id="dupModalElapsed">' + fmtDurSec(dt.elapsedSec) + '</b> • Còn lại: <b id="dupModalEta">' + fmtEtaSec(dt.etaSec) + '</b></div>' +
          '<div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--ux-text-2);"><span id="dupModalCounts">Đã duyệt: ' + (dup.scanned || 0).toLocaleString() + ' • Ứng viên: ' + (dup.found || 0).toLocaleString() + '</span>' +
          '<div style="display:flex;gap:6px;"><button class="btn-pill danger" id="dupModalCancelBtn" style="padding:4px 10px;font-size:11px;">Hủy quét</button></div></div>' +
        '</div>';
      } else {
        settingsStart = html.length;
        html += '<div class="list-item"><div class="list-title">Chế độ quét</div><span class="badge" style="color:var(--ux-cyan);">Đối chiếu 3 tầng trực tiếp trên NAS</span></div>' +
          '<div class="list-item"><div class="list-title">Quét lại từ đầu</div><input type="checkbox" role="switch" class="u013" id="dupForceChk" aria-label="Quét lại từ đầu" /></div>' +
          '<button class="btn-pill primary" data-dup-start style="width:100%;margin-top:6px;">Bắt đầu quét trùng lặp</button>';
      }

      if (dup.scanning) settingsStart = html.length;
      var schEn = dsch.enabled !== false;
      var schHr = (typeof dsch.hour === "number") ? dsch.hour : 3;
      var schDays = (typeof dsch.intervalDays === "number") ? dsch.intervalDays : 7;
      var lastRunTxt = dsch.lastRunAt > 0 ? ("Lần gần nhất: " + new Date(dsch.lastRunAt).toLocaleString("vi-VN") + " (" + (dsch.lastGroups || 0) + " nhóm)") : "Chưa chạy tự động";
      html += '<div style="background:rgba(9,14,28,0.65);border:1px solid rgba(148,163,184,0.12);border-radius:var(--ux-radius-inner);padding:8px 10px;margin:8px 0;">' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;">' +
          '<div><div class="list-title" style="font-size:12.5px;">Tự động quét ngầm trên NAS</div><div class="list-sub" style="font-size:10.5px;">' + lastRunTxt + '</div></div>' +
          '<input type="checkbox" role="switch" class="u013 u013-green" id="dupSchedEnChk" ' + (schEn ? 'checked' : '') + ' aria-label="Tự động quét ngầm trên NAS" />' +
        '</div>' +
        '<div style="margin-top:8px;">' +
          '<div style="font-size:11px;font-weight:700;color:var(--ux-text-2);margin-bottom:5px;">Chu kỳ tự quét:</div>' +
          '<div class="seg-tabs" id="dupSchedDaysGroup" style="grid-template-columns:repeat(4,1fr);margin-bottom:8px;">' +
            [[1, "Mỗi ngày"], [3, "3 ngày"], [7, "Hàng tuần"], [14, "2 tuần"]].map(function(opt){
              return '<button type="button" class="seg-btn' + (schDays === opt[0] ? ' active' : '') + '" data-dup-days="' + opt[0] + '" style="padding:6px 2px;font-size:11px;">' + opt[1] + '</button>';
            }).join('') +
          '</div>' +
          '<input type="hidden" id="dupSchedDaysVal" value="' + schDays + '" />' +
          '<div style="font-size:11px;font-weight:700;color:var(--ux-text-2);margin-bottom:5px;">Giờ tự quét ban đêm:</div>' +
          '<div class="chip-row" id="dupSchedHourGroup" style="flex-wrap:wrap;gap:6px;padding-bottom:2px;margin-bottom:4px;overflow-x:visible;">' +
            [0,1,2,3,4,5,6,12,22,23].map(function(h){
              return '<button type="button" class="chip' + (schHr === h ? ' active' : '') + '" data-dup-hour="' + h + '" style="height:28px;font-size:11px;padding:0 10px;flex-shrink:0;">' + (h < 10 ? '0' + h : h) + ':00</button>';
            }).join('') +
          '</div>' +
          '<input type="hidden" id="dupSchedHourVal" value="' + schHr + '" />' +
        '</div>' +
        '<div style="display:flex;justify-content:space-between;align-items:center;gap:10px;margin-top:8px;padding-top:8px;border-top:1px solid rgba(148,163,184,0.12);">' +
          '<div><div class="list-title" style="font-size:11.5px;color:var(--ux-cyan);">Tự động dọn dẹp sau khi quét</div><div class="list-sub" style="font-size:10px;">Giữ 1 bản gốc an toàn nhất, tự dọn các bản sao thừa</div></div>' +
          '<input type="checkbox" role="switch" class="u013" id="dupSchedAutoCleanChk" ' + (dsch.autoClean ? 'checked' : '') + ' aria-label="Tự động dọn dẹp sau khi quét" />' +
        '</div>' +
      '</div>';

      if (groups.length) {
        settingsHtml = html.slice(settingsStart);
        html = html.slice(0, settingsStart);
      }

      if (dup.deleting) {
        var delTot = Math.max(1, Number(dup.delTotal || 0));
        var delProc = Math.min(delTot, Number(dup.delProcessed || 0));
        var delDone = Number(dup.delDone || 0);
        var delRem = Math.max(0, Number(dup.delRemaining != null ? dup.delRemaining : (delTot - delProc)));
        var delPct = Math.min(100, Math.max(0, (delProc / delTot) * 100));
        html += '<div id="dupDelBox" style="background:rgba(239,68,68,0.12);border:1px solid rgba(239,68,68,0.35);border-radius:var(--ux-radius-inner);padding:10px 11px;margin:8px 0;">' +
          '<div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:700;color:var(--ux-red);"><span>Đang dọn bản sao trùng lặp an toàn</span><span id="dupDelPct">' + delPct.toFixed(1) + '%</span></div>' +
          '<div id="dupDelCur" class="list-sub" style="margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Đang xóa: <b>' + String(dup.delCurrentFile || "...").replace(/</g, "&lt;") + '</b></div>' +
          '<div class="bar-track" style="margin:6px 0;"><div id="dupDelBar" class="bar-fill" style="width:' + delPct.toFixed(1) + '%;background:var(--ux-red);"></div></div>' +
          '<div style="display:flex;justify-content:space-between;align-items:center;font-size:11px;color:var(--ux-text-2);flex-wrap:wrap;gap:6px;">' +
            '<span id="dupDelStats">Đã chọn: <b>' + delTot + '</b> • Đã xóa: <b style="color:var(--ux-green);">' + delDone + '</b> • Còn lại: <b>' + delRem + '</b>' + (dup.delBytesFreed > 0 ? (' • Giải phóng: <b style="color:var(--ux-green);">' + fmtBytes(dup.delBytesFreed) + '</b>') : '') + '</span>' +
            '<button class="btn-pill danger" id="dupDelCancelBtn" style="padding:4px 10px;font-size:11px;">Dừng xóa</button>' +
          '</div>' +
        '</div>';
      }

      if (groups.length > 0 || sessionDeleted > 0) {
        var catTotal = (s.storage && s.storage.totalFiles) || 0;
        var scannedTxt = dup.scanned ? fmtCount(dup.scanned) : (catTotal > 0 ? fmtCount(catTotal) : "--");
        html += '<div class="dup-hero-card">' +
          '<div class="dup-hero-title-row">' +
            '<div class="dup-hero-wasted-box">' +
              '<span class="dup-hero-wasted-val" id="dupHeroWasted">' + fmtBytes(dup.wastedBytes || 0) + '</span>' +
              '<span class="dup-hero-wasted-lbl">Lãng phí</span>' +
            '</div>' +
            '<button type="button" class="btn-pill" data-dup-start style="padding:5px 10px;font-size:11px;font-weight:700;display:flex;align-items:center;gap:4px;">' +
              '<span>' + window.phosphorSvg("arrows-counter-clockwise") + '</span> Quét lại' +
            '</button>' +
          '</div>' +
          '<div class="dup-hero-sub" id="dupHeroSub">' +
            'Phát hiện <b>' + (groups.length).toLocaleString() + ' nhóm trùng</b> • Giữ <b>' + originalFiles.toLocaleString() + '</b> tệp gốc' +
          '</div>' +
          '<div class="dup-hero-pills">' +
            '<div class="dup-hero-pill red">' +
              '<span class="dup-pill-dot"></span>' +
              '<span>Cần dọn: <b id="dupPillRedundant">' + redundantFiles.toLocaleString() + '</b> tệp</span>' +
            '</div>' +
            (sessionDeleted > 0 ? ('<div class="dup-hero-pill green">' +
              '<span class="dup-pill-dot"></span>' +
              '<span>Đã dọn: <b id="dupPillCleaned">' + sessionDeleted.toLocaleString() + '</b> tệp (' + fmtBytes(sessionFreed) + ')</span>' +
            '</div>') : '') +
            '<div class="dup-hero-pill cyan">' +
              '<span class="dup-pill-dot"></span>' +
              '<span>Đã quét: <b id="dupPillScanned">' + scannedTxt + '</b> tệp</span>' +
            '</div>' +
          '</div>' +
        '</div>';
      }

      if (groups.length > 0) {
        var imgGCount = dup.imageGroups != null ? dup.imageGroups : groups.filter(function (g) { return g.type === "image" || (!g.type && isImgFile(g.files && g.files[0] && g.files[0].name)); }).length;
        var vidGCount = dup.videoGroups != null ? dup.videoGroups : groups.filter(function (g) { return g.type === "video" || (!g.type && isVidFile(g.files && g.files[0] && g.files[0].name)); }).length;
        var imgFiles = Number(dup.imageFiles || 0);
        var vidFiles = Number(dup.videoFiles || 0);
        var otherFiles = Number(dup.otherFiles || 0);
        var totFiles = Number(dup.count || (imgFiles + vidFiles + otherFiles) || 1);
        if (imgFiles === 0 && vidFiles === 0 && groups.length > 0) {
          groups.forEach(function (g) {
            var isGImg = g.type === "image" || (!g.type && isImgFile(g.files && g.files[0] && g.files[0].name));
            var isGVid = g.type === "video" || (!g.type && isVidFile(g.files && g.files[0] && g.files[0].name));
            if (isGImg) imgFiles += g.count;
            else if (isGVid) vidFiles += g.count;
            else otherFiles += g.count;
          });
          totFiles = imgFiles + vidFiles + otherFiles;
        }
        var imgWasted = dup.imageWasted || 0;
        var vidWasted = dup.videoWasted || 0;
        var imgRedundant = dup.redundantImgFiles != null ? Number(dup.redundantImgFiles) : Math.max(0, imgFiles - imgGCount);
        var vidRedundant = dup.redundantVidFiles != null ? Number(dup.redundantVidFiles) : Math.max(0, vidFiles - vidGCount);

        // Bộ lọc phân loại tab gọn gàng (hiển thị rõ số bản sao thừa cần dọn)
        html += '<div class="seg-tabs" id="dupFilterTabs" style="margin:4px 0 8px;">' +
          '<button type="button" class="seg-btn' + (curDupFilter === "all" ? " active" : "") + '" data-dupf="all">Tất cả (' + redundantFiles.toLocaleString() + ')</button>' +
          '<button type="button" class="seg-btn' + (curDupFilter === "image" ? " active" : "") + '" data-dupf="image">' + window.phosphorSvg("image") + ' Ảnh (' + imgRedundant.toLocaleString() + ')</button>' +
          '<button type="button" class="seg-btn' + (curDupFilter === "video" ? " active" : "") + '" data-dupf="video">' + window.phosphorSvg("video") + ' Video (' + vidRedundant.toLocaleString() + ')</button>' +
        '</div>';

        // Lọc danh sách nhóm hiển thị theo tab
        var filteredGroups = groups.filter(function (g) {
          var isImgG = g.type === "image" || (!g.type && isImgFile(g.files && g.files[0] && g.files[0].name));
          var isVidG = g.type === "video" || (!g.type && isVidFile(g.files && g.files[0] && g.files[0].name));
          if (curDupFilter === "image") return isImgG;
          if (curDupFilter === "video") return isVidG;
          return true;
        });

        var curFilterRedundant = curDupFilter === "image" ? imgRedundant : (curDupFilter === "video" ? vidRedundant : redundantFiles);
        var curFilterWasted = curDupFilter === "image" ? imgWasted : (curDupFilter === "video" ? vidWasted : (dup.wastedBytes || 0));

        var visibleGroups = filteredGroups.slice(0, dupVisibleLimit);
        var wastedTxt = curFilterWasted > 0 ? (' • Lãng phí <b style="color:var(--ux-green);">' + fmtBytes(curFilterWasted) + '</b>') : '';
        html += '<div class="list-sub" style="margin:4px 0 6px;">Đang xem <b>' + visibleGroups.length + '/' + filteredGroups.length + '</b> nhóm • Cần dọn: <b style="color:var(--ux-red);">' + curFilterRedundant.toLocaleString() + '</b> bản sao' + wastedTxt + '</div>' +
        '<div id="dupGroupsList" aria-label="Nhóm trùng lặp">';

        visibleGroups.forEach(function (g, gIdx) {
          var isImgG = g.type === "image" || (!g.type && isImgFile(g.files && g.files[0] && g.files[0].name));
          var isVidG = g.type === "video" || (!g.type && isVidFile(g.files && g.files[0] && g.files[0].name));
          var badgeType = isImgG ? '<span class="badge" style="background:rgba(34,211,238,0.18);color:var(--ux-cyan);border:1px solid rgba(34,211,238,0.3);margin-right:6px;font-size:10px;font-weight:700;">' + window.phosphorSvg("image") + ' Ảnh</span>' : (isVidG ? '<span class="badge" style="background:rgba(251,146,60,0.18);color:var(--ux-orange);border:1px solid rgba(251,146,60,0.3);margin-right:6px;font-size:10px;font-weight:700;">' + window.phosphorSvg("video") + ' Video</span>' : '<span class="badge" style="margin-right:6px;font-size:10px;">' + window.phosphorSvg("folder") + ' Khác</span>');
          html += '<div class="dup-group-box">' +
            '<div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">' +
              '<div style="font-size:12px;font-weight:800;color:var(--ux-text);display:flex;align-items:center;">' + badgeType + 'Nhóm #' + (gIdx + 1) + ' • ' + g.count + ' tệp (' + fmtBytes(g.size || 0) + ' / tệp)</div>' +
              (g.wastedBytes > 0 ? ('<span style="font-size:10.5px;color:var(--ux-text-2);">Thừa: <b style="color:var(--ux-green);">' + fmtBytes(g.wastedBytes) + '</b></span>') : '') +
            '</div>';
          (g.files || []).forEach(function (f, fIdx) {
            var isFImg = f.isImage || isImgFile(f.name);
            var isFVid = f.isVideo || isVidFile(f.name);
            var thumbUrl = (isFImg || isFVid) ? thumbnailUrl(apiBase, f.relPath, f) : "";
            html += '<div style="display:flex;align-items:center;gap:8px;padding:6px 0;border-top:1px solid rgba(148,163,184,0.1);">' +
              '<input type="checkbox" class="dup-file-chk nas-chk" data-gidx="' + gIdx + '" data-fidx="' + fIdx + '" data-isvid="' + (isFVid ? '1' : '0') + '" data-isimg="' + (isFImg ? '1' : '0') + '" data-size="' + (f.size || g.size || 0) + '" value="' + escHtml(f.path || "") + '" ' + (fIdx > 0 ? "checked" : "") + ' />' +
              '<div class="dup-preview-trigger" data-gidx="' + gIdx + '" data-fidx="' + fIdx + '" style="display:flex;align-items:center;gap:8px;flex:1;min-width:0;cursor:pointer;padding:3px 4px;border-radius:8px;transition:background 0.15s;">' +
                '<div style="position:relative;width:38px;height:38px;flex-shrink:0;">' +
                  (thumbUrl ? ('<img loading="lazy" decoding="async" src="' + thumbUrl + '" style="width:38px;height:38px;border-radius:7px;object-fit:cover;background:var(--ux-surface-elevated);box-shadow:0 2px 6px rgba(0,0,0,0.3);" onerror="this.style.display=\'none\'" />') : ('<div style="width:38px;height:38px;border-radius:7px;background:rgba(255,255,255,0.06);display:flex;align-items:center;justify-content:center;">' + window.phosphorSvg(isFVid ? "video" : "image", 'style="width:20px;height:20px;"') + '</div>')) +
                  (isFVid ? '<span style="position:absolute;bottom:2px;right:2px;background:rgba(0,0,0,0.8);color:#fff;font-size:8px;padding:0 3px;border-radius:3px;box-shadow:0 1px 3px rgba(0,0,0,0.5);">' + window.phosphorSvg("play", 'style="width:8px;height:8px;"') + '</span>' : '') +
                '</div>' +
                '<div style="flex:1;min-width:0;">' +
                  '<div style="font-size:12px;font-weight:700;color:var(--ux-text);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
                    String(f.name || "").replace(/</g, "&lt;") + (fIdx === 0 ? ' <span style="color:var(--ux-green);font-size:10px;font-weight:700;">(Bản gốc)</span>' : '') +
                  '</div>' +
                  '<div style="font-size:10.5px;color:var(--ux-text-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
                    '/' + String(f.folder || "").replace(/</g, "&lt;") + ' • <span style="color:var(--ux-cyan);font-weight:700;">' + fmtBytes(f.size || g.size || 0) + '</span>' +
                  '</div>' +
                '</div>' +
                '<button type="button" class="neon-chip-view">Xem trước</button>' +
              '</div>' +
            '</div>';
          });
          html += '</div>';
        });

        if (filteredGroups.length > dupVisibleLimit) {
          html += '<button class="btn-pill" id="dupLoadMoreBtn" style="width:100%;margin-top:4px;">Xem thêm ' + Math.min(25, filteredGroups.length - dupVisibleLimit) + ' nhóm (còn ' + (filteredGroups.length - dupVisibleLimit) + ' nhóm)</button>';
        }
        html += '</div>' +
          '<div style="display:flex;gap:6px;margin:6px 0 10px;">' +
          '<button type="button" class="btn-pill primary" id="dupAutoCleanAllBtn" style="flex:1.2;padding:8px 6px;font-size:11.5px;font-weight:800;background:linear-gradient(135deg,#059669,#10b981);box-shadow:0 0 14px rgba(16,185,129,0.35);border:none;">' + window.phosphorSvg("lightning", 'style="width:14px;height:14px;vertical-align:-2px;margin-right:4px;"') + 'Tự động dọn tất cả (' + curFilterRedundant.toLocaleString() + ' tệp)</button>' +
          '<button type="button" class="btn-pill" id="dupSmartSelBtn" style="flex:1;padding:8px 6px;font-size:11.5px;font-weight:700;">Chọn thông minh</button>' +
          '<button type="button" class="btn-pill danger" id="dupDelSelBtn" style="flex:0.9;padding:8px 6px;font-size:11.5px;font-weight:700;">Xóa đã chọn</button>' +
        '</div>';
        html += '<details id="dupScanSettings" class="dup-acc"><summary>Cài đặt quét &amp; lịch tự động' + window.phosphorSvg("caret-down") + '</summary><div class="dup-acc-body">' + settingsHtml + '</div></details>';
      }

      bodyEl.innerHTML = html;
      if (window.NasSlidingTabs) window.NasSlidingTabs.sync(bodyEl, true);
      var settingsPanel = document.getElementById("dupScanSettings");
      if (dup.nasCleanupActive) {
        bodyEl.querySelectorAll("[data-dup-start], #dupAutoCleanAllBtn, #dupDelSelBtn").forEach(function (button) {
          button.disabled = true;
        });
      }
      if (settingsPanel) settingsPanel.open = settingsOpen;
      var newDupListEl = document.getElementById("dupGroupsList");
      if (newDupListEl && prevDupScroll > 0) newDupListEl.scrollTop = prevDupScroll;

      // Event listeners cho các tab bộ lọc
      var filterTabs = document.getElementById("dupFilterTabs");
      if (filterTabs) {
        filterTabs.querySelectorAll("button").forEach(function (btn) {
          btn.addEventListener("click", function () {
            var targetFilter = btn.getAttribute("data-dupf") || "all";
            if (modal) modal.setAttribute("data-dup-filter", targetFilter);
            dupVisibleLimit = 25;
            lastDupModalSig = "";
            renderSubUiModal(false);
          });
        });
      }

      // Event listener cho xem trước (preview media)
      bodyEl.querySelectorAll(".dup-preview-trigger").forEach(function (trigger) {
        trigger.addEventListener("click", function (e) {
          e.stopPropagation();
          var gIdx = Number(trigger.getAttribute("data-gidx"));
          var fIdx = Number(trigger.getAttribute("data-fidx"));
          if (!isNaN(gIdx) && !isNaN(fIdx) && filteredGroups[gIdx]) {
            openDupPreview(filteredGroups[gIdx], fIdx, gIdx);
          }
        });
      });

      var dDelCancel = document.getElementById("dupDelCancelBtn");
      if (dDelCancel) dDelCancel.addEventListener("click", function () {
        lastDupModalSig = "";
        callBridge("cancelDuplicateDeletion");
        showToast("Đang dừng tiến trình xóa...");
      });

      var dMore = document.getElementById("dupLoadMoreBtn");
      if (dMore) dMore.addEventListener("click", function () {
        dupVisibleLimit += 25;
        lastDupModalSig = "";
        renderSubUiModal(false);
      });

      var dupForceEl = document.getElementById("dupForceChk");
      if (dupForceEl) dupForceEl.addEventListener("change", function () { if (modal) modal.setAttribute("data-dirty", "1"); });

      var saveDupSched = function () {
        var en = !!(document.getElementById("dupSchedEnChk") && document.getElementById("dupSchedEnChk").checked);
        var autoClean = !!(document.getElementById("dupSchedAutoCleanChk") && document.getElementById("dupSchedAutoCleanChk").checked);
        var days = Number((document.getElementById("dupSchedDaysVal") && document.getElementById("dupSchedDaysVal").value) || 7);
        var hr = Number((document.getElementById("dupSchedHourVal") && document.getElementById("dupSchedHourVal").value) || 3);
        callBridge("saveDuplicateSchedule", en, hr, days, autoClean);
        showToast(en ? ("Đã lưu lịch tự quét NAS: " + (days === 1 ? "Mỗi ngày" : (days + " ngày")) + " lúc " + (hr < 10 ? "0" + hr : hr) + ":00" + (autoClean ? " (Tự dọn bản sao)" : "")) : "Đã tắt lịch tự quét trùng lặp trên NAS");
      };
      ["dupSchedEnChk", "dupSchedAutoCleanChk"].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.addEventListener("change", saveDupSched);
      });
      bodyEl.querySelectorAll("[data-dup-days]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var d = Number(btn.getAttribute("data-dup-days") || 7);
          var hiddenInp = document.getElementById("dupSchedDaysVal");
          if (hiddenInp) hiddenInp.value = d;
          bodyEl.querySelectorAll("[data-dup-days]").forEach(function (b) { b.classList.toggle("active", b === btn); });
          saveDupSched();
        });
      });
      bodyEl.querySelectorAll("[data-dup-hour]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          var h = Number(btn.getAttribute("data-dup-hour") || 3);
          var hiddenInp = document.getElementById("dupSchedHourVal");
          if (hiddenInp) hiddenInp.value = h;
          bodyEl.querySelectorAll("[data-dup-hour]").forEach(function (b) { b.classList.toggle("active", b === btn); });
          saveDupSched();
        });
      });

      bodyEl.querySelectorAll("[data-dup-start]").forEach(function (dStart) { dStart.addEventListener("click", function () {
        if (modal) modal.removeAttribute("data-dirty");
        lastDupModalSig = "";
        var forceEl = document.getElementById("dupForceChk");
        callBridge("startDuplicateScan", !!(forceEl && forceEl.checked), false);
        showToast("Đã gửi lệnh quét trùng lặp Rust tới NAS...");
      }); });

      var dPause = document.getElementById("dupModalPauseBtn");
      if (dPause) dPause.addEventListener("click", function () { callBridge("togglePauseDuplicateScan"); });
      var dCancel = document.getElementById("dupModalCancelBtn");
      if (dCancel) dCancel.addEventListener("click", function () {
        lastDupModalSig = "";
        dupTimerState.active = false;
        callBridge("cancelDuplicateScan");
      });

      var updateDupDelBtn = function () {
        var btn = document.getElementById("dupDelSelBtn");
        if (!btn) return;
        var checkedBoxes = bodyEl.querySelectorAll(".dup-file-chk:checked");
        var cnt = checkedBoxes.length;
        var bytes = 0;
        var vidCount = 0;
        var imgCount = 0;
        checkedBoxes.forEach(function (chk) {
          bytes += Number(chk.getAttribute("data-size") || 0);
          if (chk.getAttribute("data-isvid") === "1") vidCount++;
          else if (chk.getAttribute("data-isimg") === "1") imgCount++;
        });
        if (cnt === 0) {
          btn.textContent = "Xóa mục đã chọn";
        } else {
          var label = "Xóa " + cnt + " mục";
          if (curDupFilter === "video" || (vidCount === cnt && cnt > 0)) label = "Xóa " + cnt + " video";
          else if (curDupFilter === "image" || (imgCount === cnt && cnt > 0)) label = "Xóa " + cnt + " ảnh";
          if (bytes > 0) label += " (" + fmtBytes(bytes) + ")";
          btn.textContent = label;
        }
      };
      updateDupDelBtn();

      // Nút Tự động dọn tất cả (1-chạm): duyệt qua toàn bộ các nhóm tệp trùng
      var dAutoClean = document.getElementById("dupAutoCleanAllBtn");
      if (dAutoClean) dAutoClean.addEventListener("click", function () {
        var totG = filteredGroups.length;
        var totVictims = 0;
        var imgVictims = 0;
        var vidVictims = 0;
        var totalWasted = 0;
        filteredGroups.forEach(function (g) {
          if (g.count > 1) {
            var vCount = g.count - 1;
            totVictims += vCount;
            totalWasted += (g.wastedBytes || (vCount * (g.size || 0)));
            var isGImg = g.type === "image" || (!g.type && isImgFile(g.files && g.files[0] && g.files[0].name));
            var isGVid = g.type === "video" || (!g.type && isVidFile(g.files && g.files[0] && g.files[0].name));
            if (isGImg) imgVictims += vCount;
            else if (isGVid) vidVictims += vCount;
          }
        });
        if (totVictims <= 0) {
          showToast("Không có tệp trùng lặp nào để tự động dọn dẹp");
          return;
        }
        var filterLabel = curDupFilter === "image" ? "ảnh" : (curDupFilter === "video" ? "video" : "tệp");
        openDupAutoCleanModal(totG, totVictims, imgVictims, vidVictims, totalWasted, filterLabel);
      });

      // Nút Chọn thông minh: thông minh theo tab hiện tại!
      var dSmart = document.getElementById("dupSmartSelBtn");
      if (dSmart) dSmart.addEventListener("click", function () {
        bodyEl.querySelectorAll(".dup-file-chk").forEach(function (chk) {
          chk.checked = Number(chk.getAttribute("data-fidx")) > 0;
        });
        if (modal) modal.setAttribute("data-dirty", "1");
        updateDupDelBtn();
        var filterMsg = curDupFilter === "image" ? "ảnh" : (curDupFilter === "video" ? "video" : "");
        showToast("Đã chọn các bản sao " + filterMsg + ", giữ lại 1 bản gốc mỗi nhóm");
      });

      // Nút Xóa mục đã chọn: mở hộp thoại xác nhận chi tiết an toàn
      var dDel = document.getElementById("dupDelSelBtn");
      if (dDel) dDel.addEventListener("click", function () {
        if (dDel.disabled) return;
        var paths = [];
        var imgCount = 0;
        var vidCount = 0;
        var totalBytes = 0;
        bodyEl.querySelectorAll(".dup-file-chk:checked").forEach(function (chk) {
          paths.push(chk.value);
          totalBytes += Number(chk.getAttribute("data-size") || 0);
          if (chk.getAttribute("data-isvid") === "1") vidCount++;
          else if (chk.getAttribute("data-isimg") === "1") imgCount++;
        });
        if (!paths.length) { showToast("Chưa chọn tệp trùng nào để xóa", "warning"); return; }
        openDupConfirmModal(paths, imgCount, vidCount, totalBytes);
      });

      bodyEl.querySelectorAll(".dup-file-chk").forEach(function (chk) {
        chk.addEventListener("change", function () {
          if (modal) modal.setAttribute("data-dirty", "1");
          updateDupDelBtn();
        });
      });
    } else if (activeSubUi === "organizer") {
      titleEl.textContent = "PHÂN LOẠI TỆP AI";
      var org = s.organizer || {};
      var curFilter = (modal && modal.getAttribute("data-org-filter")) || "all";
      var curPath = (document.getElementById("orgPathInp") && document.getElementById("orgPathInp").value) || "";
      html += '<div class="seg-tabs" id="orgFilterTabs" style="margin-bottom:8px;">' +
        '<button type="button" class="seg-btn' + (curFilter === "all" ? " active" : "") + '" data-orgf="all">Tất cả</button>' +
        '<button type="button" class="seg-btn' + (curFilter === "image" ? " active" : "") + '" data-orgf="image">Chỉ ảnh</button>' +
        '<button type="button" class="seg-btn' + (curFilter === "video" ? " active" : "") + '" data-orgf="video">Chỉ video</button>' +
      '</div>' +
      '<div class="chip-row" style="margin-bottom:6px;">' +
        [["", "Toàn bộ NAS"], ["Uploads", "/Uploads"], ["Camera", "/Camera"], ["Downloads", "/Downloads"]].map(function (p) {
          return '<button type="button" class="chip' + (curPath === p[0] ? ' active' : '') + '" data-orgpath="' + escHtml(p[0]) + '" style="font-size:11px;padding:4px 9px;">' + escHtml(p[1]) + '</button>';
        }).join("") +
      '</div>' +
      '<input class="ux-input" style="margin:0 0 8px;" id="orgPathInp" placeholder="Thư mục nguồn (để trống = toàn bộ NAS)..." value="' + escHtml(curPath) + '" />' +
      '<div style="display:flex;gap:8px;margin-bottom:10px;">' +
        '<button class="btn-pill primary" id="orgScanBtn" style="flex:1;">' + (org.scanning ? "Đang phân tích..." : "Phân tích & Xem trước") + '</button>' +
        ((org.groups && org.groups.length > 0) ? ('<button class="btn-pill" id="orgExecBtn" data-u003-hold="1000" style="flex:1;background:rgba(102,187,106,0.18);color:var(--ux-green);border-color:rgba(102,187,106,0.35);">' + (org.executing ? "Đang sắp xếp..." : "Giữ để sắp xếp") + '</button>') : '') +
      '</div>';
      if (org.error) html += '<div class="list-sub" style="color:var(--ux-red);margin-bottom:8px;">' + escHtml(org.error) + '</div>';
      if (org.result) html += '<div class="list-sub" style="color:var(--ux-green);margin-bottom:8px;font-weight:700;">' + escHtml(org.result) + '</div>';
      if (org.groups && org.groups.length > 0) {
        html += '<div class="list-sub" style="margin-bottom:6px;">Tổng cộng: <b>' + (org.totalFiles || 0) + ' tệp</b> trong ' + org.groups.length + ' nhóm Năm/Tháng:</div>' +
          '<div style="max-height:260px;overflow-y:auto;display:flex;flex-direction:column;gap:6px;">';
        org.groups.forEach(function (g) {
          html += '<div style="background:rgba(9,14,28,0.72);border:1px solid rgba(148,163,184,0.11);border-radius:var(--ux-radius-inner);padding:8px 10px;">' +
            '<div style="display:flex;justify-content:space-between;font-size:12px;font-weight:700;"><span style="color:var(--ux-cyan);">' + escHtml(g.label || "") + '</span><span>' + (g.count || 0) + ' tệp • ' + fmtBytes(g.size || 0) + '</span></div>' +
            ((g.samples && g.samples.length) ? ('<div class="list-sub" style="margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">Mẫu: ' + g.samples.map(escHtml).join(", ") + '</div>') : '') +
          '</div>';
        });
        html += '</div>';
      }
      bodyEl.innerHTML = html;
      if (window.NasSlidingTabs) window.NasSlidingTabs.sync(bodyEl, true);
      if (window.NasHoldConfirm003) window.NasHoldConfirm003.bindAll();
      var orgInp = document.getElementById("orgPathInp");
      if (orgInp) orgInp.addEventListener("input", function () { if (modal) modal.setAttribute("data-dirty", "1"); });
      bodyEl.querySelectorAll("[data-orgpath]").forEach(function (chip) {
        chip.addEventListener("click", function () {
          if (orgInp) orgInp.value = chip.getAttribute("data-orgpath") || "";
          bodyEl.querySelectorAll("[data-orgpath]").forEach(function (c) { c.classList.toggle("active", c === chip); });
        });
      });
      bodyEl.querySelectorAll("[data-orgf]").forEach(function (btn) {
        btn.addEventListener("click", function () {
          if (modal) modal.setAttribute("data-org-filter", btn.getAttribute("data-orgf") || "all");
          renderSubUiModal(false);
        });
      });
      var oScan = document.getElementById("orgScanBtn");
      if (oScan) oScan.addEventListener("click", function () {
        if (modal) modal.removeAttribute("data-dirty");
        var f = (modal && modal.getAttribute("data-org-filter")) || "all";
        var p = (document.getElementById("orgPathInp").value || "").trim();
        callBridge("smartOrganizeScan", f, p);
        showToast("Đang phân tích cấu trúc tệp trên NAS...");
      });
      var oExec = document.getElementById("orgExecBtn");
      if (oExec) oExec.addEventListener("click", function () {
        if (modal) modal.removeAttribute("data-dirty");
        var f = (modal && modal.getAttribute("data-org-filter")) || "all";
        var p = (document.getElementById("orgPathInp").value || "").trim();
        callBridge("smartOrganizeExecute", f, p);
        showToast("Đang sắp xếp tệp tự động trên NAS...");
      });
    } else if (activeSubUi === "about") {
      titleEl.textContent = "GIỚI THIỆU ỨNG DỤNG";
      html += '<div class="list-item"><div class="list-title">Ứng dụng</div><span class="badge">NAS WebDAV</span></div>' +
        '<div class="list-item"><div class="list-title">Phiên bản</div><span class="badge" style="color:var(--ux-cyan);">' + escHtml(s.versionName || "1.0") + '</span></div>' +
        '<div class="list-item"><div class="list-title">Kết nối hiện tại</div><span class="badge">' + escHtml(s.connLabel || "NAS") + '</span></div>' +
        '<div class="list-sub" style="padding:10px 0;line-height:1.5;">Ứng dụng quản trị NAS Chainedbox L1 Pro toàn diện với giao diện HTML5 Clean Slate Glass đồng nhất và động cơ lập chỉ mục tốc độ cao.</div>';
      bodyEl.innerHTML = html;
    }
  }

  function openProcessModal(sortMode) {
    procSortBy = sortMode || "cpu";
    callBridge("fetchProcesses");
    renderProcesses();
    document.getElementById("processModal").classList.remove("hidden");
  }

  function renderProcesses() {
    var container = document.getElementById("procListContainer");
    if (!container) return;
    document.getElementById("procSortCpuBtn").classList.toggle("active", procSortBy === "cpu");
    document.getElementById("procSortMemBtn").classList.toggle("active", procSortBy === "mem");
    var procs = ((state && state.processes) || []).slice();
    procs.sort(function (a, b) {
      return procSortBy === "mem" ? (b.mem - a.mem) : (b.cpu - a.cpu);
    });
    if (procs.length === 0) {
      container.innerHTML = '<div class="list-sub" style="padding:12px 0;">Đang tải danh sách tiến trình từ NAS...</div>';
      return;
    }
    var html = "";
    procs.slice(0, 40).forEach(function (p) {
      var val = procSortBy === "mem" ? p.mem : p.cpu;
      var c = pctColor(val);
      html += '<div class="list-item" style="padding:8px 0;">' +
        '<div style="flex:1;min-width:0;">' +
          '<div class="list-title" style="font-size:12.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">' +
            escHtml(p.name || "?") +
            ' <span style="color:var(--ux-text-3);font-size:10.5px;">#' + Number(p.pid || 0) + ' (' + escHtml(p.user || '') + ')</span></div>' +
          '<div class="list-sub" style="font-variant-numeric:tabular-nums;">CPU: <b style="color:' + pctColor(p.cpu) + '">' + Number(p.cpu || 0).toFixed(1) + '%</b> • RAM: <b style="color:' + pctColor(p.mem) + '">' + Number(p.mem || 0).toFixed(1) + '%</b></div>' +
        '</div>' +
        (!p.isSystem ? ('<button class="btn-pill danger" data-killpid="' + Number(p.pid || 0) + '" data-u003-hold="900" style="padding:4px 9px;font-size:11px;">Giữ dừng</button>') : '<span class="badge">Hệ thống</span>') +
      '</div>';
    });
    container.innerHTML = html;
    if (window.NasHoldConfirm003) window.NasHoldConfirm003.bindAll();
    container.querySelectorAll("[data-killpid]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var pid = Number(btn.getAttribute("data-killpid"));
        callBridge("killProcess", pid);
        showToast("Đã gửi lệnh dừng PID " + pid);
      });
    });
  }

  function downloadFiles(items) {
    var paths = items.filter(function (item) { return !item.isDir && item.path; })
      .map(function (item) { return item.path; });
    if (!paths.length) return;
    var b = bridge();
    if (!b || typeof b.fileDownloadBatch !== "function") {
      showToast("Không thể kết nối chức năng tải xuống", "error");
      return;
    }
    b.fileDownloadBatch(JSON.stringify(paths));
  }

  function openFileModal(item) {
    if (!item) return;
    activeModalFile = item;
    document.getElementById("modalDownloadBtn").classList.toggle("hidden", item.isDir || isTrashView());
    var apiBase = (state && state.apiBase) ? state.apiBase.replace(/\/+$/, "") : "";
    var thumbEl = document.getElementById("modalFileThumb");
    var nameEl = document.getElementById("modalFileName");
    var metaEl = document.getElementById("modalFileMeta");
    var inputEl = document.getElementById("modalRenameInput");

    if (nameEl) nameEl.textContent = item.name;
    var dateStr = item.mtime ? new Date(item.mtime * 1000).toLocaleString("vi-VN") : "";
    var metaStr = item.isDir ? "Thư mục" : (fmtBytes(item.size) + (dateStr ? " • " + dateStr : ""));
    if (metaEl) metaEl.textContent = metaStr;
    if (inputEl) inputEl.value = item.name;

    // Reset collapsible containers
    var rBox = document.getElementById("modalRenameContainer");
    if (rBox) rBox.classList.add("hidden");
    var dBox = document.getElementById("modalDetailsContainer");
    if (dBox) dBox.classList.add("hidden");

    // Populate details
    var dfName = document.getElementById("detFileName");
    if (dfName) dfName.textContent = item.name;
    var dfPath = document.getElementById("detFilePath");
    if (dfPath) dfPath.textContent = item.path || item.relPath || "--";
    var dfSize = document.getElementById("detFileSize");
    if (dfSize) dfSize.textContent = item.isDir ? "Thư mục" : (fmtBytes(item.size) + " (" + (item.size || 0).toLocaleString() + " bytes)");
    var dfDate = document.getElementById("detFileDate");
    if (dfDate) dfDate.textContent = dateStr || "Không rõ";

    // Set thumbnail or SVG icon
    if (thumbEl) {
      var relP = item.relPath || (item.path && item.path.indexOf("/webdav/") >= 0 ? item.path.substring(item.path.indexOf("/webdav/")) : "");
      var thumbUrl = (!item.isDir && (isImgFile(item.name) || isVidFile(item.name)))
        ? thumbnailUrl(apiBase, relP, item) : "";
      if (thumbUrl) {
        thumbEl.innerHTML = '<img src="' + thumbUrl + '" style="width:100%;height:100%;object-fit:cover;pointer-events:none;" onerror="this.style.display=\'none\'" />';
      } else if (item.isDir) {
        thumbEl.innerHTML = window.phosphorSvg("folder", 'class="svg-ico" style="width:24px;height:24px;color:var(--ux-cyan);"');
      } else if (isVidFile(item.name)) {
        thumbEl.innerHTML = window.phosphorSvg("video", 'class="svg-ico" style="width:22px;height:22px;color:var(--ux-purple);"');
      } else {
        thumbEl.innerHTML = window.phosphorSvg("file-text", 'class="svg-ico" style="width:22px;height:22px;color:var(--ux-text-2);"');
      }
    }

    var inTrash = isTrashView();
    var openLbl = document.getElementById("modalOpenLbl");
    if (openLbl) {
      openLbl.textContent = item.isDir ? "Mở thư mục" : (isImgFile(item.name) ? "Xem ảnh" : (isVidFile(item.name) ? "Phát video" : (isTextFile(item.name) ? "Xem nội dung" : "Mở app ngoài")));
    }
    var restoreRow = document.getElementById("fActRestoreRow");
    if (restoreRow) restoreRow.classList.toggle("hidden", !inTrash);
    var unzipRow = document.getElementById("fActUnzipRow");
    if (unzipRow) unzipRow.classList.toggle("hidden", inTrash || !(!item.isDir && isZipFile(item.name)));
    var zipRow = document.getElementById("fActZipRow");
    if (zipRow) zipRow.classList.toggle("hidden", inTrash || !item.isDir);
    var renameRow = document.getElementById("fActRenameToggle");
    if (renameRow) renameRow.classList.toggle("hidden", inTrash);

    document.getElementById("fileActionModal").classList.remove("hidden");
  }

  function drawChart() {
    var canvas = document.getElementById("metricsCanvas");
    if (!canvas || !state) return;
    var history = state.metrics || [];
    var dpr = window.devicePixelRatio || 1;
    var rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    var lastPointTs = history.length > 0 ? (history[history.length - 1].ts || "") : "";
    var chartSig = [
      chartTab, chartRange, zoomScale.toFixed(2), panFraction.toFixed(2), touchedIdx,
      Math.round(rect.width), Math.round(rect.height), history.length, lastPointTs,
      chartTab === 0 ? JSON.stringify(state.fanEvents || []) : "",
      state.metricsLoading ? "L" : (state.metricsError || "OK")
    ].join("|");
    if (chartSig === lastChartSignature) return;
    lastChartSignature = chartSig;

    canvas.width = Math.round(rect.width * dpr);
    canvas.height = Math.round(rect.height * dpr);
    var ctx = canvas.getContext("2d");
    ctx.scale(dpr, dpr);

    var w = rect.width;
    var h = rect.height;
    ctx.clearRect(0, 0, w, h);

    if (history.length < 2) {
      ctx.fillStyle = (state && state.metricsLoading) ? "#38bdf8" : "#64748b";
      ctx.font = "12px sans-serif";
      ctx.textAlign = "center";
      var msg = (state && state.metricsLoading)
        ? "Đang tải dữ liệu biểu đồ (" + chartRange + "h)..."
        : ((state && state.metricsError) ? ("Lỗi tải biểu đồ: " + state.metricsError) : "Chưa đủ dữ liệu biểu đồ");
      ctx.fillText(msg, w / 2, h / 2);
      return;
    }

    var visibleCount = Math.max(Math.min(history.length, 8), Math.floor(history.length / zoomScale));
    var maxStart = Math.max(0, history.length - visibleCount);
    var startIdx = Math.max(0, Math.min(maxStart, Math.floor(panFraction * maxStart)));
    var endIdx = Math.min(history.length - 1, startIdx + visibleCount - 1);
    var vis = history.slice(startIdx, endIdx + 1);

    var series;
    var minVal = 0;
    var maxVal = 100;
    if (chartTab === 0) {
      minVal = 20; maxVal = 80;
      series = [
        { label: "CPU", unit: "°C", dashed: false, vals: vis.map(function (x) { return x.cpuTemp; }), colorFn: cpuTempColor, fallback: COLOR_GREEN },
        { label: "HDD", unit: "°C", dashed: true, vals: vis.map(function (x) { return typeof x.hddTemp === "number" && isFinite(x.hddTemp) && x.hddTemp !== 0 ? x.hddTemp : null; }), colorFn: hddTempColor, fallback: COLOR_GREEN }
      ];
    } else if (chartTab === 1) {
      minVal = 0; maxVal = 100;
      series = [
        { label: "CPU", unit: "%", dashed: false, vals: vis.map(function (x) { return x.cpuPct; }), colorFn: pctColor, fallback: COLOR_ORANGE },
        { label: "RAM", unit: "%", dashed: true, vals: vis.map(function (x) { return x.ramPct; }), colorFn: pctColor, fallback: COLOR_BLUE }
      ];
    } else {
      minVal = 0;
      var rx = vis.map(function (x) { return Math.max(0, (x.netRx || 0) / 1024); });
      var tx = vis.map(function (x) { return Math.max(0, (x.netTx || 0) / 1024); });
      maxVal = Math.max(0.2, Math.max.apply(null, rx.concat(tx)));
      series = [
        { label: "Tải về", unit: " MB/s", dashed: false, vals: rx, colorFn: null, fallback: COLOR_GREEN },
        { label: "Tải lên", unit: " MB/s", dashed: true, vals: tx, colorFn: null, fallback: COLOR_PINK }
      ];
    }

    // Update legend
    var legIdx = (touchedIdx >= startIdx && touchedIdx <= endIdx) ? (touchedIdx - startIdx) : (vis.length - 1);
    var legHtml = "";
    series.forEach(function (s) {
      var v = s.vals[legIdx];
      var c = v != null && s.colorFn ? s.colorFn(v) : s.fallback;
      var lineStyle = s.dashed ? "- - " : "━━ ";
      var txt = v == null ? "—" : (chartTab === 2 ? v.toFixed(2) : v.toFixed(1)) + s.unit;
      legHtml += '<span style="color:' + c + ';font-weight:700;">' + lineStyle + s.label + ': ' + txt + '</span>';
    });
    var fanEvents = chartTab === 0 ? (state.fanEvents || []) : [];
    var times = chartTab === 0 ? vis.map(function (pt) { return Date.parse(pt.ts); }) : [];
    var fanColor = "#c084fc";
    if (chartTab === 0) {
      legHtml += '<span style="color:' + fanColor + '">⌁ Quạt</span>';
    }
    document.getElementById("chartLegend").innerHTML = legHtml;

    var leftPad = 38, rightPad = 10, topPad = 10, bottomPad = 20;
    var usableW = Math.max(10, w - leftPad - rightPad);
    var usableH = Math.max(10, h - topPad - bottomPad - (chartTab === 0 ? 25 : 0));
    var range = Math.max(0.1, maxVal - minVal);

    function xOf(i) { return leftPad + (i / (vis.length - 1)) * usableW; }
    function yOf(v) {
      var clamped = Math.max(minVal, Math.min(maxVal, v));
      return (topPad + usableH) - ((clamped - minVal) / range) * usableH;
    }

    if (chartTab === 0) {
      var fanY = function (on) { return topPad + usableH + (on ? 6 : 18); };
      var active = null, cursor = 0;
      ctx.save();
      ctx.strokeStyle = fanColor;
      ctx.beginPath();
      fanEvents.forEach(function (event) {
        var at = Date.parse(event.ts);
        if (at <= times[0]) {
          active = event.on;
          ctx.moveTo(xOf(0), fanY(active));
          return;
        }
        if (at > times[times.length - 1] || !isFinite(at)) return;
        while (cursor < times.length - 2 && times[cursor + 1] < at) cursor++;
        var x = xOf(cursor + (at - times[cursor]) / Math.max(1, times[cursor + 1] - times[cursor]));
        if (active !== null) ctx.lineTo(x, fanY(active));
        if (active === null || !event.changed) ctx.moveTo(x, fanY(event.on));
        else ctx.lineTo(x, fanY(event.on));
        active = event.on;
      });
      if (active !== null) ctx.lineTo(xOf(vis.length - 1), fanY(active));
      ctx.stroke();
      ctx.restore();
    }

    // Grid horizontal
    ctx.strokeStyle = "rgba(241, 245, 249, 0.12)";
    ctx.lineWidth = 0.7;
    ctx.fillStyle = "rgba(160, 175, 200, 0.85)";
    ctx.font = "bold 10px sans-serif";
    ctx.textAlign = "left";
    for (var gi = 0; gi < 4; gi++) {
      var frac = gi / 3;
      var gy = topPad + frac * usableH;
      var gVal = maxVal - frac * (maxVal - minVal);
      ctx.beginPath();
      ctx.moveTo(leftPad, gy);
      ctx.lineTo(w - rightPad, gy);
      ctx.stroke();
      var gLabel = chartTab === 0 ? Math.round(gVal) + "°C" : (chartTab === 1 ? Math.round(gVal) + "%" : gVal.toFixed(1));
      ctx.fillText(gLabel, 2, gy + 3);
    }

    // Grid vertical + timestamps
    ctx.textAlign = "center";
    var vCount = Math.min(4, vis.length);
    for (var vi = 0; vi < vCount; vi++) {
      var pIdx = Math.round((vi / Math.max(1, vCount - 1)) * (vis.length - 1));
      var vx = xOf(pIdx);
      ctx.save();
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(vx, topPad);
      ctx.lineTo(vx, topPad + usableH);
      ctx.stroke();
      ctx.restore();
      var ts = String(vis[pIdx].ts || "");
      var hhmm = ts.length >= 16 ? ts.substring(11, 16) : ts;
      var halfLabel = ctx.measureText(hhmm).width / 2;
      var labelX = Math.max(halfLabel + 2, Math.min(vx, w - halfLabel - 2));
      ctx.fillText(hhmm, labelX, h - 5);
    }

    // Series fill + colored segments + small threshold dots
    series.forEach(function (s) {
      var pts = s.vals;
      if (pts.length < 2) return;

      // Subtle threshold gradient fill
      ctx.save();
      ctx.beginPath();
      for (var i = 0; i < pts.length; i++) {
        if (pts[i] == null) continue;
        if (i === 0 || pts[i - 1] == null) ctx.moveTo(xOf(i), topPad + usableH);
        ctx.lineTo(xOf(i), yOf(pts[i]));
        if (pts[i + 1] == null) {
          ctx.lineTo(xOf(i), topPad + usableH);
          ctx.closePath();
        }
      }
      if (s.colorFn) {
        var grad = ctx.createLinearGradient(0, topPad, 0, topPad + usableH);
        grad.addColorStop(0, "rgba(239, 83, 80, 0.08)");
        grad.addColorStop(0.45, "rgba(255, 196, 0, 0.06)");
        grad.addColorStop(1, "rgba(102, 187, 106, 0.04)");
        ctx.fillStyle = grad;
      } else {
        ctx.fillStyle = "rgba(102, 187, 106, 0.05)";
      }
      ctx.fill();
      ctx.restore();

      ctx.lineWidth = 1.6;
      ctx.lineCap = "round";
      ctx.lineJoin = "round";
      if (s.dashed) ctx.setLineDash([4, 3]);
      else ctx.setLineDash([]);
      for (var i = 0; i < pts.length - 1; i++) {
        if (pts[i] == null || pts[i + 1] == null) continue;
        var c1 = s.colorFn ? s.colorFn(pts[i]) : s.fallback;
        var c2 = s.colorFn ? s.colorFn(pts[i + 1]) : s.fallback;
        ctx.strokeStyle = lerpHex(c1, c2, 0.5);
        ctx.beginPath();
        ctx.moveTo(xOf(i), yOf(pts[i]));
        ctx.lineTo(xOf(i + 1), yOf(pts[i + 1]));
        ctx.stroke();
      }
      if (s.dashed) ctx.setLineDash([]);

      if (s.colorFn) {
        var dotR = zoomScale > 2 ? 1.6 : 1.1;
        for (var i = 0; i < pts.length; i++) {
          if (pts[i] == null) continue;
          ctx.fillStyle = s.colorFn(pts[i]);
          ctx.beginPath();
          ctx.arc(xOf(i), yOf(pts[i]), dotR, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    });

    // Active scrub or last marker
    if (touchedIdx >= startIdx && touchedIdx <= endIdx) {
      var li = touchedIdx - startIdx;
      var cx = xOf(li);
      ctx.save();
      ctx.strokeStyle = "rgba(241,245,249,0.7)";
      ctx.setLineDash([5, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, topPad);
      ctx.lineTo(cx, topPad + usableH);
      ctx.stroke();
      ctx.restore();
      series.forEach(function (s) {
        var v = s.vals[li];
        if (v == null) return;
        var c = s.colorFn ? s.colorFn(v) : s.fallback;
        var cy = yOf(v);
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = "#fff";
        ctx.beginPath();
        ctx.arc(cx, cy, 2, 0, Math.PI * 2);
        ctx.fill();
      });

      // Lucian-style floating scrub tooltip pill
      var tipParts = series.map(function (s) {
        var v = s.vals[li];
        if (v == null) return s.label + ": —";
        return s.label + ": " + (chartTab === 2 ? v.toFixed(2) : v.toFixed(1)) + s.unit;
      });
      var tipText = tipParts.join("  •  ");
      ctx.save();
      ctx.font = "bold 10.5px sans-serif";
      var tw = ctx.measureText(tipText).width + 16;
      var tx = Math.max(leftPad + tw / 2, Math.min(w - rightPad - tw / 2, cx));
      var ty = topPad + 12;
      ctx.fillStyle = "rgba(8, 13, 26, 0.92)";
      ctx.strokeStyle = "rgba(34, 211, 238, 0.45)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      if (ctx.roundRect) {
        ctx.roundRect(tx - tw / 2, ty - 11, tw, 20, 7);
      } else {
        ctx.rect(tx - tw / 2, ty - 11, tw, 20);
      }
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#f1f5f9";
      ctx.textAlign = "center";
      ctx.fillText(tipText, tx, ty + 3);
      ctx.restore();
    }

    var footTs = vis[legIdx].ts || "";
    document.getElementById("chartTimeFoot").textContent =
      (touchedIdx >= startIdx && touchedIdx <= endIdx ? "Mốc chọn: " : "Cập nhật lúc: ") + footTs;
  }

  // Event wiring
  document.addEventListener("DOMContentLoaded", function () {
    document.getElementById("feedbackCloseBtn").addEventListener("click", function () { closeFeedback(false); });
    bindDialogNavigation();
    startSmoothClockLoop();
    document.getElementById("searchBtn").addEventListener("click", function () {
      var q = document.getElementById("searchInput").value.trim();
      if (q) callBridge("search", q);
    });
    document.getElementById("searchInput").addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        var q = e.target.value.trim();
        if (q) callBridge("search", q);
      }
    });
    document.getElementById("refreshStorageBtn").addEventListener("click", function () {
      callBridge("refreshStorage");
      showToast("Đang làm mới thống kê lưu trữ...");
    });
    var bgHdr = document.getElementById("bgTasksHeader");
    if (bgHdr) {
      bgHdr.addEventListener("click", function () {
        bgTasksExpanded = !bgTasksExpanded;
        renderBgTasks();
      });
    }

    document.addEventListener("nas:system-logs:visibility", function () {
      var open = window.NasSystemLogNotifications.isOpen();
      if (open && window.NasAccountMenu) window.NasAccountMenu.close(false);
      callBridge("onSystemLogVisibilityChanged", open);
      syncAndroidModalVisibility();
    });
    document.addEventListener("nas:system-logs:open", function () {
      callBridge("fetchLogs");
    });
    document.addEventListener("nas:system-logs:refresh", function () {
      callBridge("fetchLogs");
      showToast("Đang tải nhật ký...");
    });
    document.addEventListener("nas:system-logs:clear", function () {
      callBridge("clearLogs");
      showToast("Đã xóa nhật ký hệ thống");
    });
    document.addEventListener("nas:search-autocomplete:visibility", syncAndroidModalVisibility);
    document.addEventListener("nas:account-menu:visibility", syncAndroidModalVisibility);
    document.addEventListener("nas:file-create:visibility", syncAndroidModalVisibility);

    function switchSpaTab(tab, notifyKotlin) {
      var target = tab || "dashboard";
      if (target === "files" && !activeFileSnapshot()) {
        callBridge("openFilesMode", "files");
      } else if (notifyKotlin !== false) {
        callBridge("onTabChanged", target);
      }
      window.NasUI.setView(target);
      window.scrollTo(0, 0);
    }

    document.querySelectorAll("#nasBottomNav [data-nav-tab]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var tab = btn.getAttribute("data-nav-tab") || "dashboard";
        if (tab === currentView) {
          window.scrollTo({ top: 0, behavior: "smooth" });
          return;
        }
        switchSpaTab(tab, true);
      });
    });

    function dispatchHtml5OrNativeAction(act) {
      if (act === "procCpu") openProcessModal("cpu");
      else if (act === "procMem") openProcessModal("mem");
      else if (act === "smartDetails" || act === "diskProfile") openSmartModal();
      else if (act === "toolbox") openToolboxModal();
      else if (act === "backup" || act === "sync") openAutoBackupModal();
      else if (act === "smb") openSmbModal();
      else if (act === "docker") openDockerModal();
      else if (act === "logs") openSystemLogNotifications();
      else if (act === "livestream" || act === "stream") openLivestreamModal();
      else if (act === "files" || act === "photos" || act === "videos" || act === "trash") {
        window.NasUI.resetFileSearch();
        callBridge("openFilesMode", act);
        window.NasUI.setView("files");
        window.scrollTo(0, 0);
      }
      else if (act === "guest" || act === "social" || act === "performance" || act === "lanWhitelist" || act === "bandwidth" || act === "nasBackup" || act === "failedUploads" || act === "usbImport" || act === "sleepSchedule" || act === "download" || act === "duplicate" || act === "organizer" || act === "about") openSubUiModal(act);
      else callBridge("action", act);
    }
    window.__nasDispatchAction = dispatchHtml5OrNativeAction;

    if (window.NasCommandPalette046) {
      window.NasCommandPalette046.onSelect(dispatchHtml5OrNativeAction);
    }

    document.querySelectorAll("[data-action]").forEach(function (el) {
      el.addEventListener("click", function () {
        dispatchHtml5OrNativeAction(el.getAttribute("data-action"));
      });
    });

    document.getElementById("toolboxCloseBtn").addEventListener("click", function () { document.getElementById("toolboxModal").classList.add("hidden"); });
    document.getElementById("tbBioChk").addEventListener("change", function (e) {
      callBridge("setBiometric", !!e.target.checked);
      showToast(e.target.checked ? "Đã bật khóa vân tay" : "Đã tắt khóa vân tay");
    });
    document.querySelectorAll("[data-tbact]").forEach(function (el) {
      el.addEventListener("click", function () {
        document.getElementById("toolboxModal").classList.add("hidden");
        dispatchHtml5OrNativeAction(el.getAttribute("data-tbact"));
      });
    });
    document.getElementById("abCloseBtn").addEventListener("click", function () { document.getElementById("autoBackupModal").classList.add("hidden"); });
    document.getElementById("abEnabledChk").addEventListener("change", function () { document.getElementById("autoBackupModal").setAttribute("data-dirty", "1"); });
    document.getElementById("abDeleteChk").addEventListener("change", function () {
      document.getElementById("autoBackupModal").setAttribute("data-dirty", "1");
      callBridge("setDeleteAfterBackup", !!document.getElementById("abDeleteChk").checked);
    });
    document.querySelectorAll("#abModeGroup .ab-mode-btn").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var mode = btn.getAttribute("data-mode") || "both";
        document.getElementById("autoBackupModal").setAttribute("data-dirty", "1");
        if (state && state.toolbox) state.toolbox.backupMode = mode;
        if (state && state.bgTasks && state.bgTasks.backup) state.bgTasks.backup.backupMode = mode;
        applyBackupModeButtons(mode);
        callBridge("setBackupMode", mode);
        renderAutoBackupModal();
        renderBgTasks();
      });
    });
    document.getElementById("abSaveBtn").addEventListener("click", function () {
      var mode = getSelectedBackupMode();
      document.getElementById("autoBackupModal").removeAttribute("data-dirty");
      callBridge("saveAutoBackup", !!document.getElementById("abEnabledChk").checked, !!document.getElementById("abDeleteChk").checked, mode);
      document.getElementById("autoBackupModal").classList.add("hidden");
    });
    document.getElementById("abSyncNowBtn").addEventListener("click", function () {
      callBridge("setBackupMode", getSelectedBackupMode());
      callBridge("triggerAutoBackup");
      showToast("Đang bắt đầu đồng bộ lên NAS...");
    });
    document.getElementById("abPauseBtn").addEventListener("click", function () {
      callBridge("toggleAutoBackupPause");
    });
    document.getElementById("abCancelBtn").addEventListener("click", function () {
      callBridge("cancelAutoBackup");
      showToast("Đang hủy tiến trình đồng bộ...");
    });
    document.getElementById("smbCloseBtn").addEventListener("click", function () { document.getElementById("smbModal").classList.add("hidden"); });
    document.getElementById("smbToggleBtn").addEventListener("click", function () {
      var tb = (state && state.toolbox) || {};
      callBridge("toggleSmb", !tb.smbEnabled);
      showToast("Đang chuyển trạng thái Samba...");
    });
    document.getElementById("dockerCloseBtn").addEventListener("click", function () {
      document.getElementById("dockerModal").classList.add("hidden");
      if (window.NasButtonFeedback) window.NasButtonFeedback.reset("dockerRefreshBtn");
    });
    document.getElementById("dockerRefreshBtn").addEventListener("click", refreshDockerModal);
    document.getElementById("liveCloseBtn").addEventListener("click", function () { document.getElementById("livestreamModal").classList.add("hidden"); });
    document.getElementById("subUiCloseBtn").addEventListener("click", function () { document.getElementById("subUiModal").classList.add("hidden"); });
    document.getElementById("subUiRefreshBtn").addEventListener("click", function () { openSubUiModal(activeSubUi); showToast("Đang cập nhật..."); });

    var prevCloseBtn = document.getElementById("dupPrevCloseBtn");
    if (prevCloseBtn) prevCloseBtn.addEventListener("click", closeDupPreview);
    var prevOkBtn = document.getElementById("dupPrevOkBtn");
    if (prevOkBtn) prevOkBtn.addEventListener("click", closeDupPreview);
    var prevExtBtn = document.getElementById("dupPrevExternalBtn");
    if (prevExtBtn) prevExtBtn.addEventListener("click", function () {
      if (curPreviewGroup && curPreviewGroup.files && curPreviewGroup.files[curPreviewFileIdx]) {
        var file = curPreviewGroup.files[curPreviewFileIdx];
        if ((file.isVideo || isVidFile(file.name)) && playVideoInApp(file, false, 0)) return;
        callBridge("openDuplicateMedia", file.path);
      }
    });

    var confCloseBtn = document.getElementById("dupConfirmCloseBtn");
    if (confCloseBtn) confCloseBtn.addEventListener("click", closeDupConfirmModal);
    var confCancelBtn = document.getElementById("dupConfirmCancelBtn");
    if (confCancelBtn) confCancelBtn.addEventListener("click", closeDupConfirmModal);
    var confExecBtn = document.getElementById("dupConfirmExecBtn");
    if (confExecBtn) confExecBtn.addEventListener("click", function () {
      if (!pendingDeletePaths || !pendingDeletePaths.length) {
        closeDupConfirmModal();
        return;
      }
      var paths = pendingDeletePaths.slice();
      closeDupConfirmModal();
      var dDel = document.getElementById("dupDelSelBtn");
      if (dDel) {
        dDel.disabled = true;
        dDel.textContent = "Đang xóa " + paths.length + " tệp...";
      }
      var modal = document.getElementById("subUiModal");
      if (modal) modal.removeAttribute("data-dirty");
      lastDupModalSig = "";
      callBridge("deleteDuplicateFiles", JSON.stringify(paths));
      showToast("Đang xóa " + paths.length + " tệp trùng theo lô trên NAS...");
    });

    var autoCleanCloseBtn = document.getElementById("dupAutoCleanCloseBtn");
    if (autoCleanCloseBtn) autoCleanCloseBtn.addEventListener("click", closeDupAutoCleanModal);
    var autoCleanCancelBtn = document.getElementById("dupAutoCleanCancelBtn");
    if (autoCleanCancelBtn) autoCleanCancelBtn.addEventListener("click", closeDupAutoCleanModal);
    var autoCleanExecBtn = document.getElementById("dupAutoCleanExecBtn");
    if (autoCleanExecBtn) autoCleanExecBtn.addEventListener("click", function () {
      closeDupAutoCleanModal();
      var modal = document.getElementById("subUiModal");
      if (modal) modal.removeAttribute("data-dirty");
      lastDupModalSig = "";
      var curFilter = (modal && modal.getAttribute("data-dup-filter")) || "all";
      callBridge("autoCleanAllDuplicates", curFilter);
      showToast("Đang bắt đầu tự động dọn dẹp toàn bộ tệp trùng...");
    });
    document.getElementById("liveRefreshBtn").addEventListener("click", function () { callBridge("refreshLivestream"); showToast("Đang cập nhật Livestream..."); });
    document.getElementById("liveTabRecordBtn").addEventListener("click", function () { liveTab = "record"; renderLivestreamModal(); });
    document.getElementById("liveTabWatchBtn").addEventListener("click", function () { liveTab = "watch"; renderLivestreamModal(); });
    document.getElementById("liveUrlInput").addEventListener("input", function () { callBridge("clearLivestreamMessage"); renderLivestreamModal(); });
    document.querySelectorAll("[data-lqual]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        liveQuality = btn.getAttribute("data-lqual");
        document.querySelectorAll("[data-lqual]").forEach(function (b) { b.classList.toggle("active", b === btn); });
      });
    });
    document.getElementById("liveStartBtn").addEventListener("click", function () {
      var u = (document.getElementById("liveUrlInput").value || "").trim();
      if (u) callBridge("startLivestream", u, liveQuality);
    });
    document.getElementById("liveQueueBtn").addEventListener("click", function () {
      var u = (document.getElementById("liveUrlInput").value || "").trim();
      if (u) callBridge("enqueueLivestream", u, liveQuality, "");
    });
    document.getElementById("liveTry720Btn").addEventListener("click", function () {
      var u = (document.getElementById("liveUrlInput").value || "").trim();
      liveQuality = "720p";
      if (u) callBridge("startLivestream", u, "720p");
    });
    document.getElementById("liveWatchAddBtn").addEventListener("click", function () {
      var inp = document.getElementById("liveWatchInput");
      var u = (inp.value || "").trim().replace(/^@+/, "");
      if (u) { callBridge("addTikTokWatch", u); inp.value = ""; showToast("Đã thêm @" + u); }
    });
    ["liveExChk", "liveExStart", "liveExEnd"].forEach(function (id) {
      document.getElementById(id).addEventListener("change", function () { document.getElementById("liveWatchPane").setAttribute("data-dirty", "1"); });
    });
    document.getElementById("liveExSaveBtn").addEventListener("click", function () {
      document.getElementById("liveWatchPane").removeAttribute("data-dirty");
      callBridge("saveTikTokWatchSchedule", !!document.getElementById("liveExChk").checked, document.getElementById("liveExStart").value || "23:00", document.getElementById("liveExEnd").value || "07:00");
      showToast("Đã lưu lịch nghỉ theo dõi TikTok");
    });

    document.getElementById("procSortCpuBtn").addEventListener("click", function () { procSortBy = "cpu"; renderProcesses(); });
    document.getElementById("procSortMemBtn").addEventListener("click", function () { procSortBy = "mem"; renderProcesses(); });
    document.getElementById("procRefreshBtn").addEventListener("click", function () { callBridge("fetchProcesses"); showToast("Đang cập nhật tiến trình..."); });
    document.getElementById("procCloseBtn").addEventListener("click", function () { document.getElementById("processModal").classList.add("hidden"); });
    document.getElementById("smartTabSummaryBtn").addEventListener("click", function () { smartTab = "summary"; renderSmartModal(); });
    document.getElementById("smartTabRawBtn").addEventListener("click", function () { smartTab = "raw"; renderSmartModal(); });
    document.getElementById("smartRefreshBtn").addEventListener("click", function () { callBridge("refreshStorage"); showToast("Đang cập nhật S.M.A.R.T..."); });
    document.getElementById("smartCloseBtn").addEventListener("click", function () { document.getElementById("smartModal").classList.add("hidden"); });
    document.querySelectorAll("[data-fan]").forEach(function (el) {
      el.addEventListener("click", function () {
        var mode = el.getAttribute("data-fan");
        var customBox = document.getElementById("fanCustomBox");
        var customBtn = document.querySelector('[data-fan="custom"]');
        var curMode = (state && state.system && state.system.fanMode) || "";

        if (mode === "custom") {
          if (curMode !== "custom") {
            fanCustomExpanded = true;
            if (customBox) {
              customBox.removeAttribute("data-dirty");
              customBox.classList.remove("hidden");
            }
            if (customBtn) customBtn.innerHTML = "Tùy chỉnh " + window.phosphorSvg("caret-up");
            callBridge("setFanMode", "custom");
            showToast("Đã chuyển chế độ quạt: Tùy chỉnh (chạm lại để ẩn/hiện)");
          } else {
            // Đã ở chế độ Tùy chỉnh: chạm vào nút để ẩn/hiện bảng cài đặt ngưỡng
            fanCustomExpanded = !fanCustomExpanded;
            if (customBox) {
              customBox.removeAttribute("data-dirty");
              customBox.classList.toggle("hidden", !fanCustomExpanded);
            }
            if (customBtn) {
              customBtn.innerHTML = "Tùy chỉnh " + window.phosphorSvg(fanCustomExpanded ? "caret-up" : "caret-down");
            }
            showToast(fanCustomExpanded ? "Đã mở cài đặt ngưỡng quạt" : "Đã thu gọn cài đặt ngưỡng quạt");
          }
        } else {
          fanCustomExpanded = false;
          if (customBox) {
            customBox.removeAttribute("data-dirty");
            customBox.classList.add("hidden");
          }
          if (customBtn) customBtn.textContent = "Tùy chỉnh";
          callBridge("setFanMode", mode);
          showToast("Đã chuyển chế độ quạt: " + (mode === "auto" ? "Tự động" : "Dừng"));
        }
      });
    });
    var ruleHintEl = document.getElementById("fanRuleHint");
    if (ruleHintEl) {
      ruleHintEl.addEventListener("click", function () {
        var curMode = (state && state.system && state.system.fanMode) || "";
        if (curMode === "custom") {
          fanCustomExpanded = !fanCustomExpanded;
          var customBox = document.getElementById("fanCustomBox");
          if (customBox) {
            customBox.removeAttribute("data-dirty");
            customBox.classList.toggle("hidden", !fanCustomExpanded);
          }
          var customBtn = document.querySelector('[data-fan="custom"]');
          if (customBtn) {
              customBtn.innerHTML = "Tùy chỉnh " + window.phosphorSvg(fanCustomExpanded ? "caret-up" : "caret-down");
          }
        }
      });
    }
    var fanOnSl = document.getElementById("fanOnSlider");
    var fanOffSl = document.getElementById("fanOffSlider");
    if (fanOnSl && fanOffSl) {
      fanOnSl.addEventListener("input", function () {
        document.getElementById("fanCustomBox").setAttribute("data-dirty", "1");
        var v = Number(fanOnSl.value);
        if (Number(fanOffSl.value) >= v) {
          fanOffSl.value = Math.max(28, v - 2);
          document.getElementById("fanOffVal").textContent = fanOffSl.value + "°C";
        }
        document.getElementById("fanOnVal").textContent = v + "°C";
      });
      fanOffSl.addEventListener("input", function () {
        document.getElementById("fanCustomBox").setAttribute("data-dirty", "1");
        var v = Number(fanOffSl.value);
        if (v >= Number(fanOnSl.value)) {
          fanOnSl.value = Math.min(58, v + 2);
          document.getElementById("fanOnVal").textContent = fanOnSl.value + "°C";
        }
        document.getElementById("fanOffVal").textContent = v + "°C";
      });
    }
    var applyFanBtn = document.getElementById("fanApplyCustomBtn");
    if (applyFanBtn && fanOnSl && fanOffSl) {
      applyFanBtn.addEventListener("click", function () {
        var onV = Number(fanOnSl.value);
        var offV = Number(fanOffSl.value);
        var customBox = document.getElementById("fanCustomBox");
        if (customBox) {
          customBox.removeAttribute("data-dirty");
          // Tự động thu gọn sau khi lưu để tránh chạm kéo nhầm khi cuộn
          fanCustomExpanded = false;
          customBox.classList.add("hidden");
        }
        var customBtn = document.querySelector('[data-fan="custom"]');
        if (customBtn) {
          customBtn.innerHTML = "Tùy chỉnh " + window.phosphorSvg("caret-down");
        }
        callBridge("setFanCustom", onV, offV);
        showToast("Đã lưu ngưỡng quạt: Bật ≥ " + onV + "°C • Tắt ≤ " + offV + "°C");
      });
    }
    var closeFanBtn = document.getElementById("fanCloseCustomBtn");
    if (closeFanBtn) {
      closeFanBtn.addEventListener("click", function () {
        fanCustomExpanded = false;
        var customBox = document.getElementById("fanCustomBox");
        if (customBox) {
          customBox.removeAttribute("data-dirty");
          customBox.classList.add("hidden");
        }
        var customBtn = document.querySelector('[data-fan="custom"]');
        if (customBtn) {
          customBtn.innerHTML = "Tùy chỉnh " + window.phosphorSvg("caret-down");
        }
      });
    }
    document.querySelectorAll("[data-thumb]").forEach(function (el) {
      el.addEventListener("click", function () {
        var act = el.getAttribute("data-thumb");
        callBridge("thumbControl", act);
        var msg = act === "scan"
          ? "Đã gửi lệnh quét Thumbnail ngay"
          : (act === "pause" ? "Đã gửi lệnh tạm dừng Thumbnail" : "Đã gửi lệnh tiếp tục Thumbnail");
        showToast(msg);
      });
    });
    document.querySelectorAll("[data-range]").forEach(function (el) {
      el.addEventListener("click", function () {
        var newRange = Number(el.getAttribute("data-range"));
        chartRange = newRange;
        touchedIdx = -1;
        document.querySelectorAll("[data-range]").forEach(function (btn) {
          btn.classList.toggle("active", Number(btn.getAttribute("data-range")) === chartRange);
        });
        callBridge("setMetricsRange", chartRange);
        showToast("Đang tải biểu đồ " + chartRange + "h...");
        renderState();
      });
    });
    document.querySelectorAll("[data-chart-tab]").forEach(function (el) {
      el.addEventListener("click", function () {
        chartTab = Number(el.getAttribute("data-chart-tab"));
        touchedIdx = -1;
        renderState();
      });
    });
    document.getElementById("zoomInBtn").addEventListener("click", function () {
      zoomScale = Math.min(8, zoomScale * 2);
      touchedIdx = -1;
      renderState();
    });
    document.getElementById("zoomOutBtn").addEventListener("click", function () {
      zoomScale = Math.max(1, zoomScale / 2);
      touchedIdx = -1;
      renderState();
    });
    document.getElementById("zoomResetBtn").addEventListener("click", function () {
      zoomScale = 1.0;
      panFraction = 1.0;
      touchedIdx = -1;
      renderState();
    });

    // File Manager controls
    document.getElementById("fileUploadBtn").addEventListener("click", function () {
      document.getElementById("fileUploadDialog").classList.remove("hidden");
      syncDialogs();
    });
    document.getElementById("fileUploadCloseBtn").addEventListener("click", function () {
      document.getElementById("fileUploadDialog").classList.add("hidden");
      syncDialogs();
    });
    document.getElementById("fileSelectBtn").addEventListener("click", function () {
      selectMode = !selectMode;
      selectedPaths = {};
      renderFiles();
    });
    document.getElementById("batchCancelBtn").addEventListener("click", function () {
      selectMode = false;
      selectedPaths = {};
      renderFiles();
    });
    document.getElementById("batchSelectAllBtn").addEventListener("click", function () {
      var allSelected = currentRenderedFiles.every(function (item) { return selectedPaths[item.path]; });
      selectedPaths = {};
      if (!allSelected) currentRenderedFiles.forEach(function (item) { selectedPaths[item.path] = true; });
      updateFileSelection(document.getElementById("filesContainer"));
    });
    document.getElementById("batchDeleteBtn").addEventListener("click", function () {
      var paths = Object.keys(selectedPaths);
      if (!paths.length) return;
      var selection = new Set(paths);
      var containsFolder = currentRenderedFiles.some(function (item) {
        return item.isDir && selection.has(item.path);
      });
      var inTrash = isTrashView();
      openFileDeleteConfirmation(inTrash ? "Xóa vĩnh viễn các mục đã chọn?" : "Xóa các mục đã chọn?", paths.length + " mục", containsFolder, this, function () {
        callBridge("fileDeleteBatch", JSON.stringify(paths));
        selectMode = false;
        selectedPaths = {};
        renderFiles();
      }, inTrash);
    });
    var batchRestoreBtn = document.getElementById("batchRestoreBtn");
    if (batchRestoreBtn) {
      batchRestoreBtn.addEventListener("click", function () {
        var paths = Object.keys(selectedPaths);
        if (!paths.length) return;
        callBridge("fileRestoreBatch", JSON.stringify(paths));
        selectMode = false;
        selectedPaths = {};
        renderFiles();
        showToast("Đang khôi phục " + paths.length + " mục về vị trí gốc...");
      });
    }
    var emptyTrashBtn = document.getElementById("emptyTrashBtn");
    if (emptyTrashBtn) {
      emptyTrashBtn.addEventListener("click", function () {
        openFileDeleteConfirmation("Dọn sạch Thùng rác NAS?", "Toàn bộ tệp trong Thùng rác", true, this, function () {
          callBridge("emptyTrash");
        }, true);
      });
    }
    var newFolderBtn = document.getElementById("fileNewFolderBtn");
    if (newFolderBtn) {
      newFolderBtn.addEventListener("click", function () {
        if (isTrashView() || fileFilter === "timeline") return;
        var modal = document.getElementById("createFolderModal");
        var inp = document.getElementById("cfNameInput");
        var hint = document.getElementById("cfLocationHint");
        var fs = activeFileSnapshot() || {};
        if (hint) hint.textContent = "Vị trí: " + (fs.title || "/webdav/");
        if (inp) inp.value = "";
        if (modal) {
          modal.classList.remove("hidden");
          syncDialogs();
          if (inp) setTimeout(function () { inp.focus(); }, 40);
        }
      });
    }
    var closeCfModal = function () {
      var m = document.getElementById("createFolderModal");
      if (m) m.classList.add("hidden");
      syncDialogs();
    };
    var cfClose = document.getElementById("cfCloseBtn");
    var cfCancel = document.getElementById("cfCancelBtn");
    var cfConfirm = document.getElementById("cfConfirmBtn");
    var cfInp = document.getElementById("cfNameInput");
    if (cfClose) cfClose.addEventListener("click", closeCfModal);
    if (cfCancel) cfCancel.addEventListener("click", closeCfModal);
    var submitNewFolder = function () {
      var name = (cfInp && cfInp.value || "").trim();
      if (!name) { showToast("Vui lòng nhập tên thư mục"); return; }
      if (/[\/\\]/.test(name) || name === "." || name === "..") {
        showToast("Tên thư mục không được chứa ký tự / hoặc \\", "warning");
        return;
      }
      closeCfModal();
      callBridge("createFolder", name);
      showToast("Đang tạo thư mục: " + name);
    };
    if (cfConfirm) cfConfirm.addEventListener("click", submitNewFolder);
    if (cfInp) cfInp.addEventListener("keydown", function (e) { if (e.key === "Enter") submitNewFolder(); });
    document.getElementById("batchDownloadBtn").addEventListener("click", function () {
      if (isTrashView()) return;
      downloadFiles(currentRenderedFiles.filter(function (item) { return selectedPaths[item.path]; }));
    });
    document.getElementById("batchShareBtn").addEventListener("click", function () {
      var keys = Object.keys(selectedPaths);
      if (keys.length !== 1) return;
      var list = (activeFileSnapshot() || {}).items || [];
      var item = list.find(function (f) { return f.path === keys[0]; }) || currentRenderedFiles.find(function (f) { return f.path === keys[0]; });
      if (!item) return;
      if (window.NasShareQr) window.NasShareQr.open(item);
      else if (item.relPath) callBridge("createShareLink", item.relPath);
    });
    document.getElementById("filesHeaderToggle").addEventListener("click", function (event) {
      var button = event.currentTarget;
      var expanded = button.getAttribute("aria-expanded") !== "true";
      var label = expanded ? "Thu gọn phần đầu" : "Hiện phần đầu";
      button.setAttribute("aria-expanded", String(expanded));
      button.setAttribute("aria-label", label);
      button.title = label;
      document.getElementById("filesHeaderTools").classList.toggle("hidden", !expanded);
    });
    document.getElementById("fileViewToggleBtn").addEventListener("click", function () {
      fileViewMode = fileViewMode === "grid3" ? "grid6" : (fileViewMode === "grid6" ? "list" : "grid3");
      updateViewToggleUI();
      var label = fileViewMode === "grid3" ? "Lưới lớn (3 cột)" : (fileViewMode === "grid6" ? "Lưới nhỏ (6 cột)" : "Danh sách chi tiết");
      showToast("Chế độ xem: " + label);
      renderFiles();
    });
    var fileSearchDebounce = null;
    document.getElementById("fileSearchInput").addEventListener("input", function () {
      if (fileSearchDebounce) clearTimeout(fileSearchDebounce);
      fileSearchDebounce = setTimeout(function () {
        if (fileFilter === "timeline") renderFiles();
        else requestFilePage(0);
      }, 150);
    });
    document.getElementById("filesPrevPageBtn").addEventListener("click", function () {
      var snapshot = activeFileSnapshot();
      if (snapshot && snapshot.page > 0) {
        requestFilePage(snapshot.page - 1);
        window.scrollTo(0, 0);
      }
    });
    document.getElementById("filesNextPageBtn").addEventListener("click", function () {
      var snapshot = activeFileSnapshot();
      if (snapshot && snapshot.offset + snapshot.items.length < snapshot.totalMatches) {
        requestFilePage(snapshot.page + 1);
        window.scrollTo(0, 0);
      }
    });
    document.getElementById("fileSearchInput").addEventListener("keydown", function (e) {
      if (e.key === "Enter") {
        var kw = e.target.value.trim();
        if (kw) callBridge("search", kw);
      }
    });
    document.querySelectorAll("[data-ffilter]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        fileFilter = btn.getAttribute("data-ffilter");
        document.querySelectorAll("[data-ffilter]").forEach(function (b) { b.classList.toggle("active", b === btn); });
        if (fileFilter === "timeline") {
          timelineLoading = true;
          callBridge("fetchTimeline", 0);
          renderFiles();
        } else {
          requestFilePage(0);
        }
      });
    });
    document.querySelectorAll("[data-fsort]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        var mode = btn.getAttribute("data-fsort");
        document.querySelectorAll("[data-fsort]").forEach(function (b) { b.classList.toggle("active", b === btn); });
        callBridge("fileSort", mode);
        var sortLabels = { name: "Tên A–Z", date: "Mới nhất", size: "Dung lượng lớn nhất" };
        showToast("Đã sắp xếp: " + (sortLabels[mode] || mode));
      });
    });
    var mCancel = document.getElementById("modalCancelBtn");
    if (mCancel) {
      mCancel.addEventListener("click", function () {
        document.getElementById("fileActionModal").classList.add("hidden");
      });
    }

    var mOpen = document.getElementById("modalOpenBtn");
    if (mOpen) {
      mOpen.addEventListener("click", function () {
        if (!activeModalFile) return;
        var target = activeModalFile;
        document.getElementById("fileActionModal").classList.add("hidden");
        if (target.isDir) callBridge("openFile", target.path);
        else if (isImgFile(target.name)) openPhotoViewer(target, currentRenderedFiles);
        else if (isVidFile(target.name)) openVideoViewer(target, currentRenderedFiles);
        else if (isTextFile(target.name)) openTextViewer(target);
        else callBridge("openFileExternal", target.path);
      });
    }

    var restoreRow = document.getElementById("fActRestoreRow");
    if (restoreRow) {
      restoreRow.addEventListener("click", function () {
        if (!activeModalFile) return;
        var target = activeModalFile;
        document.getElementById("fileActionModal").classList.add("hidden");
        callBridge("fileRestore", target.path);
        showToast("Đang khôi phục: " + target.name);
      });
    }

    var unzipRow = document.getElementById("fActUnzipRow");
    if (unzipRow) {
      unzipRow.addEventListener("click", function () {
        if (!activeModalFile) return;
        var target = activeModalFile;
        document.getElementById("fileActionModal").classList.add("hidden");
        callBridge("unzipFile", target.path);
      });
    }

    var zipRow = document.getElementById("fActZipRow");
    if (zipRow) {
      zipRow.addEventListener("click", function () {
        if (!activeModalFile) return;
        var target = activeModalFile;
        document.getElementById("fileActionModal").classList.add("hidden");
        callBridge("zipFolder", target.path);
      });
    }

    var mDownload = document.getElementById("modalDownloadBtn");
    if (mDownload) {
      mDownload.addEventListener("click", function () {
        if (!activeModalFile) return;
        document.getElementById("fileActionModal").classList.add("hidden");
        downloadFiles([activeModalFile]);
      });
    }

    var mShare = document.getElementById("modalShareBtn");
    if (mShare) {
      mShare.addEventListener("click", function () {
        var item = activeModalFile;
        document.getElementById("fileActionModal").classList.add("hidden");
        if (!item) return;
        if (window.NasShareQr) window.NasShareQr.open(item);
        else if (item.relPath) callBridge("createShareLink", item.relPath);
      });
    }

    document.getElementById("modalDeleteBtn").addEventListener("click", function () {
      var item = activeModalFile;
      if (!item) return;
      openFileDeleteConfirmation(item.isDir ? "Xóa thư mục?" : "Xóa tệp?", item.name, item.isDir, this, function () {
        callBridge("fileDelete", item.path);
      });
    });

    document.getElementById("fileDeleteCancel").addEventListener("click", cancelFileDeleteConfirmation);
    document.getElementById("fileDeleteConfirm").addEventListener("click", function () {
      var action = fileDeleteAction;
      if (!action) return;
      fileDeleteAction = null;
      fileDeleteConfirmed = true;
      var dialog = document.getElementById("fileDeleteDialog");
      var reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      dialog.classList.add("is-del");
      lockFileDeleteButtons(true);
      document.getElementById("fileDeleteStatus").textContent = "Đang gửi yêu cầu xóa";
      action();
      fileDeleteTimer = setTimeout(exitFileDeleteConfirmation, reducedMotion ? 200 : 1350);
    });

    var rToggle = document.getElementById("fActRenameToggle");
    if (rToggle) {
      rToggle.addEventListener("click", function () {
        var rBox = document.getElementById("modalRenameContainer");
        if (rBox) {
          rBox.classList.toggle("hidden");
          if (!rBox.classList.contains("hidden")) {
            var inp = document.getElementById("modalRenameInput");
            if (inp) { inp.focus(); inp.select(); }
          }
        }
      });
    }

    var rCancel = document.getElementById("modalRenameCancelBtn");
    if (rCancel) {
      rCancel.addEventListener("click", function () {
        var rBox = document.getElementById("modalRenameContainer");
        if (rBox) rBox.classList.add("hidden");
      });
    }

    var rBtn = document.getElementById("modalRenameBtn");
    if (rBtn) {
      rBtn.addEventListener("click", function () {
        if (!activeModalFile) return;
        var nn = document.getElementById("modalRenameInput").value.trim();
        if (nn && nn !== activeModalFile.name) {
          callBridge("fileRename", JSON.stringify({ path: activeModalFile.path, name: nn }));
          showToast("Đang đổi tên...");
        }
        document.getElementById("fileActionModal").classList.add("hidden");
      });
    }

    var sRow = document.getElementById("fActSelectRow");
    if (sRow) {
      sRow.addEventListener("click", function () {
        if (!activeModalFile) return;
        selectMode = true;
        selectedPaths[activeModalFile.path] = true;
        document.getElementById("fileActionModal").classList.add("hidden");
        renderFiles();
        showToast("Đã chọn: " + activeModalFile.name);
      });
    }

    var cRow = document.getElementById("fActCopyLinkRow");
    if (cRow) {
      cRow.addEventListener("click", async function () {
        if (!activeModalFile) return;
        var p = activeModalFile.path || activeModalFile.relPath || "";
        if (!p) { showToast("Tệp này chưa có đường dẫn để sao chép", "warning"); return; }
        var badgeBtn = document.getElementById("fActCopyBadge");
        if (window.NasShareQr && badgeBtn) {
          var ok = await window.NasShareQr.copyWithCheck(badgeBtn, p, "Đã chép");
          var reduced = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          setTimeout(function () {
            closeTopModal();
            showToast(ok ? "Đã sao chép liên kết" : "Không thể sao chép liên kết", ok ? "success" : "error");
          }, reduced ? 40 : 380);
          return;
        }
        closeTopModal();
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            await navigator.clipboard.writeText(p);
          } else {
            var ta = document.createElement("textarea");
            ta.value = p;
            document.body.appendChild(ta);
            var opener = document.activeElement;
            try {
              ta.select();
              if (!document.execCommand("copy")) throw new Error("Clipboard unavailable");
            } finally {
              ta.remove();
              if (opener) opener.focus({ preventScroll: true });
            }
          }
          showToast("Đã sao chép liên kết", "success");
        } catch (_) {
          showToast("Không thể sao chép liên kết", "error");
        }
      });
    }

    var dToggle = document.getElementById("fActDetailsToggle");
    if (dToggle) {
      dToggle.addEventListener("click", function () {
        var dBox = document.getElementById("modalDetailsContainer");
        if (dBox) dBox.classList.toggle("hidden");
      });
    }
    var alertCard = document.getElementById("alertCard");
    if (alertCard) {
      alertCard.querySelectorAll("input").forEach(function (inp) {
        inp.addEventListener("input", function () { alertCard.setAttribute("data-dirty", "1"); });
        inp.addEventListener("change", function () { alertCard.setAttribute("data-dirty", "1"); });
      });
      document.getElementById("saveAlertsBtn").addEventListener("click", function () {
        alertCard.removeAttribute("data-dirty");
        callBridge("saveAlertRules", JSON.stringify({
          enabled: document.getElementById("alertEnabledChk").checked,
          hddTemp: Number(document.getElementById("alertHddInput").value || 50),
          cpuTemp: Number(document.getElementById("alertCpuInput").value || 90),
          diskPct: Number(document.getElementById("alertDiskInput").value || 90),
          smart: document.getElementById("alertSmartChk").checked
        }));
        showToast("Đã lưu cài đặt cảnh báo thông minh");
      });
    }

    // Touch pinch-zoom + pan + scrub on Canvas
    var canvas = document.getElementById("metricsCanvas");
    var lastDist = 0;
    var lastMidX = 0;
    canvas.addEventListener("touchstart", function (e) {
      if (e.touches.length === 2) {
        var dx = e.touches[0].clientX - e.touches[1].clientX;
        var dy = e.touches[0].clientY - e.touches[1].clientY;
        lastDist = Math.hypot(dx, dy);
        lastMidX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        touchedIdx = -1;
      } else if (e.touches.length === 1) {
        updateScrub(e.touches[0].clientX);
      }
    }, { passive: true });
    canvas.addEventListener("touchmove", function (e) {
      if (e.touches.length === 2) {
        var dx = e.touches[0].clientX - e.touches[1].clientX;
        var dy = e.touches[0].clientY - e.touches[1].clientY;
        var dist = Math.hypot(dx, dy);
        var midX = (e.touches[0].clientX + e.touches[1].clientX) / 2;
        if (lastDist > 0) {
          zoomScale = Math.max(1, Math.min(8, zoomScale * (dist / lastDist)));
        }
        var rect = canvas.getBoundingClientRect();
        if (zoomScale > 1 && rect.width > 0) {
          panFraction = Math.max(0, Math.min(1, panFraction - (midX - lastMidX) / rect.width));
        }
        lastDist = dist;
        lastMidX = midX;
        touchedIdx = -1;
        drawChart();
      } else if (e.touches.length === 1) {
        updateScrub(e.touches[0].clientX);
      }
    }, { passive: true });
    canvas.addEventListener("touchend", function (e) {
      if (e.touches.length < 2) lastDist = 0;
      if (e.touches.length === 0) {
        touchedIdx = -1;
        drawChart();
      }
    });

    function updateScrub(clientX) {
      if (!state || !state.metrics || state.metrics.length < 2) return;
      var rect = canvas.getBoundingClientRect();
      var usableW = Math.max(10, rect.width - 48);
      var rel = Math.max(0, Math.min(1, (clientX - rect.left - 38) / usableW));
      var visibleCount = Math.max(Math.min(state.metrics.length, 8), Math.floor(state.metrics.length / zoomScale));
      var maxStart = Math.max(0, state.metrics.length - visibleCount);
      var startIdx = Math.max(0, Math.min(maxStart, Math.floor(panFraction * maxStart)));
      touchedIdx = Math.min(state.metrics.length - 1, startIdx + Math.round(rel * (visibleCount - 1)));
      drawChart();
    }

    if (window.NasPullRefresh) {
      window.NasPullRefresh.onRefresh(function (view) {
        if (view === "files") {
          refreshFiles();
        } else if (view === "dashboard") {
          var b = bridge();
          if (b && typeof b.refreshDashboard === "function") {
            b.refreshDashboard();
          } else {
            callBridge("refreshStorage");
          }
          showToast("Đang làm mới trạng thái NAS...");
        }
      });
    }

    window.addEventListener("resize", function () {
      drawChart();
    });

    bindArchiveAndSecurityModals();
    bindPhotoViewerModal();
    bindVideoAndTextViewerModals();
  });

  var lastArchiveWasRunning = false;

  function renderArchiveProgressModal() {
    var modal = document.getElementById("archiveProgressModal");
    if (!modal) return;
    var arc = state && state.archive;
    if (!arc) {
      lastArchiveWasRunning = false;
      if (!modal.classList.contains("hidden")) {
        modal.classList.add("hidden");
        syncDialogs();
      }
      return;
    }
    if (!arc.finished) {
      lastArchiveWasRunning = true;
    } else if (lastArchiveWasRunning) {
      lastArchiveWasRunning = false;
      if (arc.succeeded && currentView === "files") {
        lastFilesRenderSig = "";
        callBridge("fileRefresh");
      }
    }

    var isZip = arc.kind === "zip";
    var badgeEl = document.getElementById("arcKindBadge");
    if (badgeEl) badgeEl.textContent = isZip ? "NÉN THƯ MỤC ZIP" : "GIẢI NÉN TẠI NAS";

    var orbEl = document.getElementById("arcHeroOrb");
    var orbState = !arc.finished ? "running" : (arc.succeeded ? "done" : "error");
    if (orbEl) orbEl.setAttribute("data-state", orbState);

    var fnEl = document.getElementById("arcFileName");
    if (fnEl) fnEl.textContent = arc.fileName || "--";

    var msgEl = document.getElementById("arcStatusMsg");
    if (msgEl) msgEl.textContent = arc.message || (isZip ? "Đang đóng gói ZIP trực tiếp trên NAS..." : "Đang giải nén trực tiếp trên NAS...");

    var hasBytes = Number(arc.total || 0) > 0;
    var pct = arc.succeeded ? 100 : (hasBytes ? Math.min(99, Math.max(0, (Number(arc.written || 0) * 100) / Number(arc.total))) : 0);
    var pctEl = document.getElementById("arcPctVal");
    if (pctEl) {
      pctEl.textContent = arc.succeeded ? "100%" : (arc.finished ? "Lỗi" : (hasBytes ? (Math.floor(pct) + "%") : "NAS"));
      pctEl.style.color = arc.finished ? (arc.succeeded ? "var(--ux-green)" : "var(--ux-red)") : "var(--ux-cyan)";
    }

    var fillEl = document.getElementById("arcProgFill");
    if (fillEl) {
      fillEl.classList.toggle("is-indeterminate", !arc.finished && !hasBytes);
      fillEl.classList.toggle("is-active", !arc.finished && hasBytes);
      fillEl.classList.toggle("is-done", !!(arc.finished && arc.succeeded));
      fillEl.classList.toggle("is-error", !!(arc.finished && !arc.succeeded));
      if (arc.finished || hasBytes) {
        fillEl.style.width = (arc.finished ? 100 : Math.max(3, pct)).toFixed(1) + "%";
      }
    }

    var bytesEl = document.getElementById("arcBytesText");
    if (bytesEl) {
      if (hasBytes) {
        var shownWritten = arc.succeeded ? arc.total : (arc.written || 0);
        bytesEl.textContent = fmtBytes(shownWritten) + " / " + fmtBytes(arc.total);
      } else if (arc.finished) {
        bytesEl.textContent = arc.succeeded ? "Đã đồng bộ mục lục tệp trên NAS" : "Tác vụ dừng do lỗi";
      } else {
        bytesEl.textContent = "Đang xử lý luồng I/O trực tiếp trên ổ cứng NAS";
      }
    }

    var spdEl = document.getElementById("arcSpeedText");
    if (spdEl) {
      if (!arc.finished && Number(arc.speedBps || 0) > 0) {
        spdEl.textContent = fmtBytes(arc.speedBps) + "/s";
      } else if (arc.finished) {
        spdEl.textContent = arc.succeeded ? "Hoàn tất" : "Thất bại";
      } else {
        var elapsedSec = arc.startedAtMs > 0 ? Math.max(0, Math.floor((Date.now() - arc.startedAtMs) / 1000)) : 0;
        spdEl.innerHTML = elapsedSec > 0 ? (window.phosphorSvg("timer") + " " + fmtDurSec(elapsedSec)) : "Đang chạy";
      }
    }

    var minBtn = document.getElementById("arcMinimizeBtn");
    var bgBtn = document.getElementById("arcBgBtn");
    var doneBtn = document.getElementById("arcDoneBtn");
    if (minBtn) minBtn.classList.toggle("hidden", !!arc.finished);
    if (bgBtn) bgBtn.classList.toggle("hidden", !!arc.finished);
    if (doneBtn) doneBtn.classList.toggle("hidden", !arc.finished);

    var shouldShow = !arc.minimized;
    var isHidden = modal.classList.contains("hidden");
    if (shouldShow && isHidden) {
      modal.classList.remove("hidden");
      syncDialogs();
    } else if (!shouldShow && !isHidden) {
      modal.classList.add("hidden");
      syncDialogs();
    }
  }

  var ipCountdownTimer = null;

  function renderIpApprovalModal() {
    var modal = document.getElementById("ipApprovalModal");
    if (!modal) return;
    var ipObj = state && state.ipApproval;
    if (!ipObj || !ipObj.visible) {
      if (ipCountdownTimer) { clearInterval(ipCountdownTimer); ipCountdownTimer = null; }
      if (!modal.classList.contains("hidden")) {
        modal.classList.add("hidden");
        syncDialogs();
      }
      return;
    }
    var ip = String(ipObj.ip || "");
    var isLocal = /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(ip);
    var addrEl = document.getElementById("ipAppAddress");
    if (addrEl) addrEl.textContent = ip || "Không xác định";
    var badge = document.getElementById("ipAppRiskBadge");
    if (badge) {
      badge.textContent = isLocal ? "Mạng nội bộ (LAN)" : ("IP ngoài (" + (ipObj.country || "UNKNOWN") + ")");
      badge.style.color = isLocal ? "var(--ux-orange)" : "var(--ux-red)";
    }
    var msgEl = document.getElementById("ipAppMessage");
    if (msgEl) {
      msgEl.textContent = ipObj.message || "Phát hiện thiết bị mới yêu cầu kết nối vào NAS. Bạn có muốn phê duyệt địa chỉ IP này không?";
    }
    function tickCountdown() {
      var cdEl = document.getElementById("ipAppCountdown");
      if (!cdEl) return;
      var deadline = Number(ipObj.deadlineMs || 0);
      if (deadline > 0) {
        var left = Math.max(0, Math.floor((deadline - Date.now()) / 1000));
        var extra = Number(ipObj.pendingCount || 0) > 1 ? (" • còn " + ipObj.pendingCount + " IP chờ") : "";
        cdEl.textContent = "Tự đóng sau " + left + "s" + extra;
      } else {
        cdEl.textContent = "Phát hiện thiết bị mới yêu cầu truy cập NAS";
      }
    }
    tickCountdown();
    if (!ipCountdownTimer) {
      ipCountdownTimer = setInterval(tickCountdown, 1000);
    }
    if (modal.classList.contains("hidden")) {
      modal.classList.remove("hidden");
      syncDialogs();
    }
  }

  function bindArchiveAndSecurityModals() {
    var minBtn = document.getElementById("arcMinimizeBtn");
    var bgBtn = document.getElementById("arcBgBtn");
    var closeBtn = document.getElementById("arcCloseBtn");
    var doneBtn = document.getElementById("arcDoneBtn");
    var onMinimizeOrDismiss = function () {
      var arc = state && state.archive;
      var modal = document.getElementById("archiveProgressModal");
      if (modal) modal.classList.add("hidden");
      syncDialogs();
      if (arc && !arc.finished) {
        arc.minimized = true;
        callBridge("minimizeArchiveProgress");
        showToast("Đã thu gọn xuống thanh tác vụ nền");
      } else {
        if (state) state.archive = null;
        callBridge("dismissArchiveProgress");
      }
    };
    if (minBtn) minBtn.addEventListener("click", onMinimizeOrDismiss);
    if (bgBtn) bgBtn.addEventListener("click", onMinimizeOrDismiss);
    if (closeBtn) closeBtn.addEventListener("click", onMinimizeOrDismiss);
    if (doneBtn) doneBtn.addEventListener("click", function () {
      var modal = document.getElementById("archiveProgressModal");
      if (modal) modal.classList.add("hidden");
      if (state) state.archive = null;
      syncDialogs();
      callBridge("dismissArchiveProgress");
    });

    var ipApprove = document.getElementById("ipAppApproveBtn");
    var ipDeny = document.getElementById("ipAppDenyBtn");
    var ipHiddenClose = document.getElementById("ipAppHiddenCloseBtn");
    if (ipApprove) ipApprove.addEventListener("click", function () {
      var ip = (state && state.ipApproval && state.ipApproval.ip) || "";
      if (state && state.ipApproval) state.ipApproval.visible = false;
      renderIpApprovalModal();
      if (ip) callBridge("approvePendingIp", ip);
    });
    if (ipDeny) ipDeny.addEventListener("click", function () {
      var ip = (state && state.ipApproval && state.ipApproval.ip) || "";
      if (state && state.ipApproval) state.ipApproval.visible = false;
      renderIpApprovalModal();
      if (ip) callBridge("denyPendingIp", ip);
    });
    if (ipHiddenClose) ipHiddenClose.addEventListener("click", function () {
      if (state && state.ipApproval) state.ipApproval.visible = false;
      renderIpApprovalModal();
    });
  }

  var pvPhotos = [];
  var pvIndex = 0;
  var pvZoomed = false;
  var pvExifVisible = false;

  function resolveMediaRelativePath(item) {
    if (!item) return "";
    var rel = item.relPath || "";
    if (!rel && item.path) {
      var wi = item.path.indexOf("/webdav/");
      rel = wi >= 0 ? decodeURIComponent(item.path.substring(wi + 8)) : item.path.replace(/^https?:\/\/[^\/]+/, "").replace(/^\/+/, "");
    }
    return rel.replace(/^\/?webdav\/+/i, "");
  }

  function renderPhotoViewerSlide() {
    var item = pvPhotos[pvIndex];
    if (!item) return;
    var apiBase = (state && state.apiBase) ? state.apiBase.replace(/\/+$/, "") : "";
    var rel = resolveMediaRelativePath(item);
    var thumb = thumbnailUrl(apiBase, item.relPath || rel, item);
    var fullUrl = apiBase && rel ? (apiBase + "/api/media?path=" + encodeURIComponent(rel)) : (item.path || thumb);

    var nameEl = document.getElementById("pvFileName");
    var subEl = document.getElementById("pvFileSub");
    var cntEl = document.getElementById("pvCountBadge");
    if (nameEl) nameEl.textContent = item.name || "--";
    var dateStr = item.mtime ? new Date(item.mtime * 1000).toLocaleString("vi-VN") : "";
    if (subEl) subEl.textContent = fmtBytes(item.size || 0) + (dateStr ? (" • " + dateStr) : "");
    if (cntEl) cntEl.textContent = (pvIndex + 1) + " / " + pvPhotos.length;

    var prevBtn = document.getElementById("pvPrevBtn");
    var nextBtn = document.getElementById("pvNextBtn");
    if (prevBtn) prevBtn.classList.toggle("hidden", pvPhotos.length <= 1);
    if (nextBtn) nextBtn.classList.toggle("hidden", pvPhotos.length <= 1);

    pvZoomed = false;
    var fullImg = document.getElementById("pvFullImg");
    var blurImg = document.getElementById("pvBlurImg");
    var loadEl = document.getElementById("pvLoading");
    if (blurImg) blurImg.src = thumb || "";
    if (loadEl) loadEl.classList.remove("hidden");
    if (fullImg) {
      fullImg.style.transform = "scale(1)";
      fullImg.onload = function () {
        if (loadEl) loadEl.classList.add("hidden");
      };
      fullImg.onerror = function () {
        if (loadEl) loadEl.classList.add("hidden");
        if (thumb && fullImg.src !== thumb) fullImg.src = thumb;
      };
      fullImg.src = fullUrl;
    }

    if (pvExifVisible) {
      var grid = document.getElementById("pvExifGrid");
      if (grid) grid.innerHTML = '<div>Đang đọc EXIF từ NAS...</div>';
      callBridge("fetchPhotoExif", item.path || rel);
    }
  }

  function openPhotoViewer(item, sourceList) {
    if (!item) return;
    var candidates = Array.isArray(sourceList) ? sourceList.filter(function (x) {
      return x && !x.isDir && isImgFile(x.name);
    }) : [];
    if (!candidates.length) candidates = [item];
    var idx = candidates.findIndex(function (x) { return x.path === item.path; });
    pvPhotos = candidates;
    pvIndex = idx >= 0 ? idx : 0;
    var modal = document.getElementById("photoViewerModal");
    if (!modal) return;
    renderPhotoViewerSlide();
    modal.classList.remove("hidden");
    syncDialogs();
  }

  function closePhotoViewer() {
    var modal = document.getElementById("photoViewerModal");
    if (modal) modal.classList.add("hidden");
    var fullImg = document.getElementById("pvFullImg");
    if (fullImg) fullImg.src = "";
    pvZoomed = false;
    pvExifVisible = false;
    var exifBox = document.getElementById("pvExifBox");
    if (exifBox) exifBox.classList.add("hidden");
    var infoBtn = document.getElementById("pvInfoBtn");
    if (infoBtn) infoBtn.classList.remove("is-active");
    syncDialogs();
  }

  var vvVideos = [];
  var vvIndex = 0;
  var vvSpeed = 1;
  var activeTextFile = null;

  function setVideoFullscreen(enabled) {
    document.getElementById("videoViewerModal").classList.toggle("vv-is-full", enabled);
    var button = document.getElementById("vvFullscreenBtn");
    var label = enabled ? "Thoát toàn màn hình" : "Toàn màn hình";
    button.setAttribute("aria-pressed", String(enabled));
    button.setAttribute("aria-label", label);
    button.title = label;
  }

  function playVideoInApp(item, pictureInPicture, startPositionMs) {
    var nativeBridge = bridge();
    if (!item || !nativeBridge || typeof nativeBridge.playVideoInApp !== "function") return false;
    var positionMs = startPositionMs == null
      ? Math.round((document.getElementById("vvVideo")?.currentTime || 0) * 1000)
      : startPositionMs;
    closeVideoViewer();
    if (document.querySelector("#dupPreviewModal:not(.hidden)")) closeDupPreview();
    nativeBridge.playVideoInApp(item.path, positionMs, pictureInPicture);
    return true;
  }

  function renderVideoViewerSlide() {
    var item = vvVideos[vvIndex];
    if (!item) return;
    var apiBase = (state && state.apiBase) ? state.apiBase.replace(/\/+$/, "") : "";
    var rel = resolveMediaRelativePath(item);
    var thumb = thumbnailUrl(apiBase, item.relPath || rel, item);
    var mediaUrl = apiBase && rel ? (apiBase + "/api/media?path=" + encodeURIComponent(rel)) : (item.path || "");

    var nameEl = document.getElementById("vvFileName");
    var subEl = document.getElementById("vvFileSub");
    var cntEl = document.getElementById("vvCountBadge");
    if (nameEl) nameEl.textContent = item.name || "--";
    var dateStr = item.mtime ? new Date(item.mtime * 1000).toLocaleString("vi-VN") : "";
    if (subEl) subEl.textContent = fmtBytes(item.size || 0) + (dateStr ? (" • " + dateStr) : "");
    if (cntEl) cntEl.textContent = (vvIndex + 1) + " / " + vvVideos.length;

    var prevBtn = document.getElementById("vvPrevBtn");
    var nextBtn = document.getElementById("vvNextBtn");
    if (prevBtn) prevBtn.classList.toggle("hidden", vvVideos.length <= 1);
    if (nextBtn) nextBtn.classList.toggle("hidden", vvVideos.length <= 1);

    var blurImg = document.getElementById("vvBlurImg");
    if (blurImg) blurImg.src = thumb || "";
    var fbBox = document.getElementById("vvFallbackBox");
    if (fbBox) fbBox.classList.add("hidden");

    var vid = document.getElementById("vvVideo");
    if (vid) {
      vid.classList.remove("hidden");
      vid.poster = thumb || "";
      vid.onerror = function () {
        if (vvVideos[vvIndex] !== item || !vid.hasAttribute("src")) return;
        var code = vid.error && vid.error.code;
        if ((code === 3 || code === 4) && playVideoInApp(item, false)) return;
        var title = document.getElementById("vvFallbackTitle");
        if (title) title.textContent = code === 2 ? "Không đọc được luồng video từ NAS" : "Không thể phát video";
        vid.classList.add("hidden");
        if (fbBox) fbBox.classList.remove("hidden");
      };
      vid.src = mediaUrl;
      vid.playbackRate = vvSpeed;
      vid.load();
      vid.play().catch(function () {});
    }
  }

  function openVideoViewer(item, sourceList) {
    if (!item || playVideoInApp(item, false, 0)) return;
    var candidates = Array.isArray(sourceList) ? sourceList.filter(function (x) {
      return x && !x.isDir && isVidFile(x.name);
    }) : [];
    if (!candidates.length) candidates = [item];
    var idx = candidates.findIndex(function (x) { return x.path === item.path; });
    vvVideos = candidates;
    vvIndex = idx >= 0 ? idx : 0;
    var modal = document.getElementById("videoViewerModal");
    if (!modal) return;
    renderVideoViewerSlide();
    modal.classList.remove("hidden");
    syncDialogs();
  }

  function closeVideoViewer() {
    setVideoFullscreen(false);
    var vid = document.getElementById("vvVideo");
    if (vid) {
      vid.onerror = null;
      try { vid.pause(); } catch (_) {}
      vid.removeAttribute("src");
      vid.load();
    }
    var modal = document.getElementById("videoViewerModal");
    if (modal) modal.classList.add("hidden");
    syncDialogs();
  }

  function openTextViewer(item) {
    if (!item) return;
    activeTextFile = item;
    var nameEl = document.getElementById("tvFileName");
    var metaEl = document.getElementById("tvFileMeta");
    var box = document.getElementById("tvContentBox");
    if (nameEl) nameEl.textContent = item.name || "--";
    if (metaEl) metaEl.textContent = fmtBytes(item.size || 0);
    if (box) box.textContent = "Đang đọc nội dung tệp từ NAS...";
    var modal = document.getElementById("textViewerModal");
    if (modal) {
      modal.classList.remove("hidden");
      syncDialogs();
    }
    callBridge("fetchTextPreview", item.path);
  }

  function renderScreenRecBanner() {
    var banner = document.getElementById("screenRecBanner");
    if (!banner) return;
    var rec = state && state.screenRec;
    if (!rec || !rec.active) {
      banner.classList.add("hidden");
      return;
    }
    var sec = Math.max(0, Number(rec.elapsedSec || 0));
    var mm = String(Math.floor(sec / 60)).padStart(2, "0");
    var ss = String(sec % 60).padStart(2, "0");
    var tEl = document.getElementById("srecTimeLine");
    var sEl = document.getElementById("srecSegLine");
    if (tEl) tEl.textContent = "Đang quay màn hình: " + mm + ":" + ss;
    if (sEl) {
      sEl.textContent = (rec.networkMode || "NAS") + " • Đoạn " + (Number(rec.segmentIdx || 0) + 1) + " • Đã gửi " + Number(rec.uploaded || 0) + (rec.pending > 0 ? (" • Chờ " + rec.pending) : "");
    }
    banner.classList.remove("hidden");
  }

  function renderBiometricLockModal() {
    var modal = document.getElementById("biometricLockModal");
    if (!modal) return;
    var bio = state && state.biometricLock;
    var locked = !!(bio && bio.locked);
    var errEl = document.getElementById("bioLockErr");
    if (errEl) {
      var errMsg = (bio && bio.error) || "";
      errEl.textContent = errMsg;
      errEl.classList.toggle("hidden", !errMsg);
    }
    if (locked && modal.classList.contains("hidden")) {
      modal.classList.remove("hidden");
      syncDialogs();
    } else if (!locked && !modal.classList.contains("hidden")) {
      modal.classList.add("hidden");
      syncDialogs();
    }
  }

  function bindVideoAndTextViewerModals() {
    var vvClose = document.getElementById("vvCloseBtn");
    var vvPrev = document.getElementById("vvPrevBtn");
    var vvNext = document.getElementById("vvNextBtn");
    var vvDl = document.getElementById("vvDownloadBtn");
    var vvSh = document.getElementById("vvShareBtn");
    var vvPip = document.getElementById("vvPipBtn");
    var vvFullscreen = document.getElementById("vvFullscreenBtn");
    var vvExt = document.getElementById("vvExternalBtn");
    var vvFbExt = document.getElementById("vvFallbackExtBtn");
    var vvDel = document.getElementById("vvDeleteBtn");

    if (vvClose) vvClose.addEventListener("click", function () {
      if (document.getElementById("videoViewerModal").classList.contains("vv-is-full")) setVideoFullscreen(false);
      else closeVideoViewer();
    });
    var stepVid = function (d) {
      if (vvVideos.length <= 1) return;
      vvIndex = (vvIndex + d + vvVideos.length) % vvVideos.length;
      renderVideoViewerSlide();
    };
    if (vvPrev) vvPrev.addEventListener("click", function (e) { e.stopPropagation(); stepVid(-1); });
    if (vvNext) vvNext.addEventListener("click", function (e) { e.stopPropagation(); stepVid(1); });

    document.querySelectorAll("[data-vvspd]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        vvSpeed = Number(btn.getAttribute("data-vvspd") || 1);
        document.querySelectorAll("[data-vvspd]").forEach(function (b) { b.classList.toggle("active", b === btn); });
        var vid = document.getElementById("vvVideo");
        if (vid) vid.playbackRate = vvSpeed;
      });
    });

    if (vvDl) vvDl.addEventListener("click", function () {
      var cur = vvVideos[vvIndex];
      if (!cur) return;
      downloadFiles([cur]);
    });
    if (vvSh) vvSh.addEventListener("click", function () {
      var cur = vvVideos[vvIndex];
      if (!cur) return;
      if (window.NasShareQr) window.NasShareQr.open(cur);
      else if (cur.relPath) callBridge("createShareLink", cur.relPath);
    });
    if (vvPip) vvPip.addEventListener("click", function () {
      if (!playVideoInApp(vvVideos[vvIndex], true)) showToast("Cửa sổ thu nhỏ chỉ có trong ứng dụng Android");
    });
    if (vvFullscreen) vvFullscreen.addEventListener("click", function () {
      setVideoFullscreen(vvFullscreen.getAttribute("aria-pressed") !== "true");
    });
    var launchExternalVid = function () {
      var cur = vvVideos[vvIndex];
      if (!cur) return;
      closeVideoViewer();
      callBridge("openVideoExternal", cur.path);
    };
    if (vvExt) vvExt.addEventListener("click", launchExternalVid);
    if (vvFbExt) vvFbExt.addEventListener("click", function () {
      if (!playVideoInApp(vvVideos[vvIndex], false)) launchExternalVid();
    });
    if (vvDel) vvDel.addEventListener("click", function () {
      var cur = vvVideos[vvIndex];
      if (!cur) return;
      openFileDeleteConfirmation("Xóa video này?", cur.name, false, this, function () {
        callBridge("fileDelete", cur.path);
        vvVideos.splice(vvIndex, 1);
        if (!vvVideos.length) closeVideoViewer();
        else {
          if (vvIndex >= vvVideos.length) vvIndex = vvVideos.length - 1;
          renderVideoViewerSlide();
        }
      });
    });

    var tvClose = document.getElementById("tvCloseBtn");
    var tvCopy = document.getElementById("tvCopyBtn");
    var tvDl = document.getElementById("tvDownloadBtn");
    var tvExt = document.getElementById("tvExternalBtn");
    if (tvClose) tvClose.addEventListener("click", function () {
      document.getElementById("textViewerModal").classList.add("hidden");
      syncDialogs();
    });
    if (tvCopy) tvCopy.addEventListener("click", async function () {
      var txt = (document.getElementById("tvContentBox") && document.getElementById("tvContentBox").textContent) || "";
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) await navigator.clipboard.writeText(txt);
        showToast("Đã sao chép nội dung văn bản");
      } catch (_) {
        showToast("Không thể sao chép nội dung", "error");
      }
    });
    if (tvDl) tvDl.addEventListener("click", function () {
      if (!activeTextFile) return;
      downloadFiles([activeTextFile]);
    });
    if (tvExt) tvExt.addEventListener("click", function () {
      if (!activeTextFile) return;
      document.getElementById("textViewerModal").classList.add("hidden");
      syncDialogs();
      callBridge("openFileExternal", activeTextFile.path);
    });

    var srecStop = document.getElementById("srecStopBtn");
    if (srecStop) srecStop.addEventListener("click", function () {
      callBridge("stopScreenRecording");
      showToast("Đang dừng quay màn hình...");
    });

    var bioOrb = document.getElementById("bioLockOrb");
    var bioAuth = document.getElementById("bioLockAuthBtn");
    var bioFb = document.getElementById("bioLockFallbackBtn");
    if (bioOrb) bioOrb.addEventListener("click", function () { callBridge("unlockBiometric"); });
    if (bioAuth) bioAuth.addEventListener("click", function () { callBridge("unlockBiometric"); });
    if (bioFb) bioFb.addEventListener("click", function () { callBridge("fallbackBiometricToLogin"); });
  }

  function bindPhotoViewerModal() {
    var closeBtn = document.getElementById("pvCloseBtn");
    var prevBtn = document.getElementById("pvPrevBtn");
    var nextBtn = document.getElementById("pvNextBtn");
    var stage = document.getElementById("pvStage");
    var dlBtn = document.getElementById("pvDownloadBtn");
    var shBtn = document.getElementById("pvShareBtn");
    var infoBtn = document.getElementById("pvInfoBtn");
    var extBtn = document.getElementById("pvExternalBtn");
    var delBtn = document.getElementById("pvDeleteBtn");

    if (closeBtn) closeBtn.addEventListener("click", closePhotoViewer);
    var stepSlide = function (delta) {
      if (pvPhotos.length <= 1) return;
      pvIndex = (pvIndex + delta + pvPhotos.length) % pvPhotos.length;
      renderPhotoViewerSlide();
    };
    if (prevBtn) prevBtn.addEventListener("click", function (e) { e.stopPropagation(); stepSlide(-1); });
    if (nextBtn) nextBtn.addEventListener("click", function (e) { e.stopPropagation(); stepSlide(1); });

    if (stage) {
      var sx = 0;
      var sy = 0;
      var lastTap = 0;
      stage.addEventListener("touchstart", function (e) {
        if (!e.touches || e.touches.length !== 1) return;
        sx = e.touches[0].clientX;
        sy = e.touches[0].clientY;
      }, { passive: true });
      stage.addEventListener("touchend", function (e) {
        if (!e.changedTouches || e.changedTouches.length !== 1) return;
        var dx = e.changedTouches[0].clientX - sx;
        var dy = e.changedTouches[0].clientY - sy;
        if (!pvZoomed && Math.abs(dx) > 54 && Math.abs(dx) > Math.abs(dy) * 1.3) {
          stepSlide(dx < 0 ? 1 : -1);
          return;
        }
        if (Math.abs(dx) < 12 && Math.abs(dy) < 12) {
          var now = Date.now();
          if (now - lastTap < 280) {
            pvZoomed = !pvZoomed;
            var fullImg = document.getElementById("pvFullImg");
            if (fullImg) fullImg.style.transform = pvZoomed ? "scale(2.25)" : "scale(1)";
            lastTap = 0;
          } else {
            lastTap = now;
          }
        }
      }, { passive: true });
    }

    if (dlBtn) dlBtn.addEventListener("click", function () {
      var cur = pvPhotos[pvIndex];
      if (!cur) return;
      downloadFiles([cur]);
    });
    if (shBtn) shBtn.addEventListener("click", function () {
      var cur = pvPhotos[pvIndex];
      if (!cur) return;
      if (window.NasShareQr) window.NasShareQr.open(cur);
      else if (cur.relPath) callBridge("createShareLink", cur.relPath);
    });
    if (infoBtn) infoBtn.addEventListener("click", function () {
      pvExifVisible = !pvExifVisible;
      infoBtn.classList.toggle("is-active", pvExifVisible);
      var box = document.getElementById("pvExifBox");
      if (box) box.classList.toggle("hidden", !pvExifVisible);
      if (pvExifVisible) {
        var cur = pvPhotos[pvIndex];
        if (cur) callBridge("fetchPhotoExif", cur.path || resolveMediaRelativePath(cur));
      }
    });
    if (extBtn) extBtn.addEventListener("click", function () {
      var cur = pvPhotos[pvIndex];
      if (!cur) return;
      callBridge("openFileExternal", cur.path);
    });
    if (delBtn) delBtn.addEventListener("click", function () {
      var cur = pvPhotos[pvIndex];
      if (!cur) return;
      openFileDeleteConfirmation("Xóa ảnh này?", cur.name, false, this, function () {
        callBridge("fileDelete", cur.path);
        pvPhotos.splice(pvIndex, 1);
        if (!pvPhotos.length) {
          closePhotoViewer();
        } else {
          if (pvIndex >= pvPhotos.length) pvIndex = pvPhotos.length - 1;
          renderPhotoViewerSlide();
        }
      });
    });
  }

  function activeFileSnapshot() {
    return state && fileSnapshot && state.baseUrl === fileSnapshot.baseUrl && state.user === fileSnapshot.user
      ? fileSnapshot : null;
  }

  window.NasUI = {
    closeTopModal: closeTopModal,
    notifyToast: function (msg, kind) {
      if (msg) showToast(String(msg), kind || "info");
    },
    notifyFeedback: function (kind, msg) {
      if (msg) showFeedback(String(msg), kind || "info");
    },
    openAction: function (act) {
      if (window.__nasDispatchAction && act) window.__nasDispatchAction(act);
    },
    handleBack: function () {
      var bioModal = document.getElementById("biometricLockModal");
      if (bioModal && !bioModal.classList.contains("hidden")) return "bio_locked";
      if (closeTopModal()) return "handled";
      if (currentView === "files") {
        if (selectMode) {
          selectMode = false;
          selectedPaths = {};
          renderFiles();
          return "handled";
        }
        if (fileFilter === "timeline") {
          fileFilter = "all";
          document.querySelectorAll("[data-ffilter]").forEach(function (b) {
            b.classList.toggle("active", b.getAttribute("data-ffilter") === "all");
          });
          renderFiles();
          return "handled";
        }
        return "files_back";
      }
      if (currentView !== "dashboard") {
        window.NasUI.setView("dashboard");
        callBridge("onTabChanged", "dashboard");
        window.scrollTo(0, 0);
        return "handled";
      }
      return "root";
    },
    onTextPreviewLoaded: function (payload) {
      var box = document.getElementById("tvContentBox");
      if (!box) return;
      var d = payload || {};
      box.textContent = d.error ? ("Không thể đọc tệp: " + d.error) : String(d.text || "(Tệp rỗng)");
    },
    onPhotoExifLoaded: function (data) {
      var grid = document.getElementById("pvExifGrid");
      if (!grid) return;
      var d = data || {};
      var cur = pvPhotos[pvIndex] || {};
      var cells = [];
      if (d.width && d.height) cells.push(["Kích thước", d.width + " × " + d.height + " px"]);
      if (cur.size) cells.push(["Dung lượng", fmtBytes(cur.size)]);
      if (d.make || d.model) cells.push(["Thiết bị", ((d.make || "") + " " + (d.model || "")).trim()]);
      if (d.dateTime) cells.push(["Ngày chụp", d.dateTime]);
      if (d.fNumber || d.exposureTime || d.iso) {
        var exp = [d.fNumber ? ("f/" + d.fNumber) : "", d.exposureTime || "", d.iso ? ("ISO " + d.iso) : ""].filter(Boolean).join(" • ");
        if (exp) cells.push(["Thông số", exp]);
      }
      if (d.focalLength) cells.push(["Tiêu cự", d.focalLength]);
      if (!cells.length) {
        cells.push(["Tên tệp", cur.name || "--"]);
        cells.push(["Đường dẫn", "/" + resolveMediaRelativePath(cur)]);
      }
      grid.innerHTML = cells.map(function (pair) {
        return '<div><span>' + String(pair[0]).replace(/</g, "&lt;") + ':</span> <b>' + String(pair[1]).replace(/</g, "&lt;") + '</b></div>';
      }).join("");
    },
    setView: function (view) {
      var requested = view || "dashboard";
      if (requested !== currentView) {
        while (closeTopModal(true)) {}
      }
      currentView = requested;
      renderView();
      renderState();
      if (currentView === "files") renderFiles();
    },
    updateState: function (newState) {
      var connectionChanged = !state || state.baseUrl !== newState.baseUrl || state.user !== newState.user || state.apiBase !== newState.apiBase;
      state = newState;
      renderState();
      if (currentView === "files" && connectionChanged) renderFiles();
      if (window.NasPullRefresh) window.NasPullRefresh.done();
    },
    resetFileSearch: function () {
      document.getElementById("fileSearchInput").value = "";
      pendingFilePage = 0;
      selectedPaths = {};
      fileFilter = "all";
      document.querySelectorAll("[data-ffilter]").forEach(function (button) {
        button.classList.toggle("active", button.getAttribute("data-ffilter") === fileFilter);
      });
      if (window.NasSearchAutocomplete) window.NasSearchAutocomplete.closeAll();
    },
    updateFiles: function (files) {
      if (fileSnapshot && (files.baseUrl !== fileSnapshot.baseUrl || files.user !== fileSnapshot.user ||
          files.folder !== fileSnapshot.folder || files.page !== fileSnapshot.page)) selectedPaths = {};
      fileSnapshot = files;
      if (files.requestId === pendingFilePage) pendingFilePage = 0;
      var sig = JSON.stringify([files.baseUrl, files.user, files.title, files.page, files.items]);
      if (sig !== fileRowsSignature) {
        fileRowsSignature = sig;
        fileRowsRevision++;
      }
      if (currentView === "files" && fileFilter !== "timeline") renderFiles();
      if (window.NasPullRefresh) window.NasPullRefresh.done();
    },
    onTimelineLoaded: function (data) {
      timelineData = data || { total: 0, items: [] };
      timelineLoading = false;
      if (currentView === "files" && fileFilter === "timeline") {
        renderFiles();
      }
      if (window.NasPullRefresh) window.NasPullRefresh.done();
    }
  };

  startSmoothClockLoop();
})();
