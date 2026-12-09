/* Lucian UX/UI Prompt #238 & #198 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#238 */
(function () {
  var BAR_COUNT = 24;

  function bridge() { return window.NasBridge || null; }

  function buildHistorySlots(metrics, evalFn, currentState) {
    var slots = [];
    var hist = Array.isArray(metrics) ? metrics : [];
    if (hist.length === 0) {
      for (var i = 0; i < BAR_COUNT; i++) {
        slots.push({
          status: i >= BAR_COUNT - 3 ? currentState : "ok",
          tip: "Mẫu #" + (i + 1) + " • Ổn định"
        });
      }
      return slots;
    }
    for (var b = 0; b < BAR_COUNT; b++) {
      var idx = Math.min(hist.length - 1, Math.floor((b / BAR_COUNT) * hist.length));
      var pt = hist[idx] || {};
      slots.push(evalFn(pt, b === BAR_COUNT - 1 ? currentState : null));
    }
    return slots;
  }

  function renderUptimeCard(state) {
    var host = document.getElementById("u238StatusHost");
    if (!host || !state) return;
    var sys = state.system || {};
    var tb = state.toolbox || {};
    var th = state.thumb || {};
    var metrics = state.metrics || [];
    var connOk = state.connOk !== false;
    var smartUp = String(sys.smartStatus || "PASSED").toUpperCase();
    var smartBad = smartUp.indexOf("FAIL") >= 0;

    var bannerEl = host.querySelector(".u238-banner");
    var listEl = host.querySelector(".u238-list");
    var tipEl = host.querySelector(".u238-tip");
    if (!bannerEl || !listEl) return;

    bannerEl.classList.remove("is-warn", "is-down");
    var uptimeStr = String(sys.omvInfo || "").replace(/^OpenMediaVault\s*•\s*/i, "") || "Đang hoạt động";
    if (!connOk || smartBad) {
      bannerEl.classList.add("is-down");
      bannerEl.innerHTML = '<span>' + window.phosphorSvg("warning", 'style="width:14px;height:14px;vertical-align:-2px;margin-right:5px;"') + 'Phát hiện gián đoạn dịch vụ</span><span style="font-size:11px;">' + uptimeStr.replace(/</g, "&lt;") + '</span>';
    } else if (Number(sys.cpuPercent || 0) >= 88 || Number(sys.diskPercent || 0) >= 90) {
      bannerEl.classList.add("is-warn");
      bannerEl.innerHTML = '<span>' + window.phosphorSvg("lightning", 'style="width:14px;height:14px;vertical-align:-2px;margin-right:5px;"') + 'Tải tài nguyên cao</span><span style="font-size:11px;">' + uptimeStr.replace(/</g, "&lt;") + '</span>';
    } else {
      bannerEl.innerHTML = '<span>' + window.phosphorSvg("check-circle", 'style="width:14px;height:14px;vertical-align:-2px;margin-right:5px;"') + 'Tất cả dịch vụ ổn định</span><span style="font-size:11px;color:var(--ux-text-2);">' + uptimeStr.replace(/</g, "&lt;") + '</span>';
    }

    var services = [
      {
        name: "WebDAV & NAS API",
        label: connOk ? "Trực tuyến" : "Mất kết nối",
        cls: connOk ? "" : "is-down",
        bars: buildHistorySlots(metrics, function (pt, lastOverride) {
          var cpu = Number(pt.cpuPct || 0);
          var st = lastOverride && lastOverride === "down" ? "down" : (cpu >= 92 ? "warn" : "ok");
          return { status: st, tip: (pt.ts || "Gần đây") + " • CPU " + cpu.toFixed(0) + "% • API " + (st === "ok" ? "OK" : "Tải cao") };
        }, connOk ? "ok" : "down")
      },
      {
        name: "Ổ cứng & S.M.A.R.T",
        label: smartBad ? "Cảnh báo lỗi" : (sys.hddTemp ? ("Khỏe mạnh • " + sys.hddTemp) : "PASSED"),
        cls: smartBad ? "is-down" : "",
        bars: buildHistorySlots(metrics, function (pt, lastOverride) {
          var hdd = Number(pt.hddTemp || 0);
          var st = lastOverride === "down" ? "down" : (hdd >= 52 ? "warn" : "ok");
          return { status: st, tip: (pt.ts || "Gần đây") + " • HDD " + (hdd > 0 ? hdd.toFixed(0) + "°C" : "OK") };
        }, smartBad ? "down" : "ok")
      },
      {
        name: "Chỉ mục Rust & Thumbnail",
        label: th.paused ? "Tạm dừng" : (th.running ? "Đang quét" : "Sẵn sàng"),
        cls: th.paused ? "is-warn" : "",
        bars: buildHistorySlots(metrics, function (pt, lastOverride) {
          var st = lastOverride === "warn" ? "warn" : "ok";
          return { status: st, tip: (pt.ts || "Gần đây") + " • Catalogue sẵn sàng" };
        }, th.paused ? "warn" : "ok")
      },
      {
        name: "Samba SMB & Docker",
        label: (tb.smbEnabled === true ? "SMB Bật" : (tb.smbEnabled === false ? "SMB Tắt" : "SMB --")) + " • " + ((state.docker && state.docker.length) || 0) + " container",
        cls: tb.smbEnabled === false ? "is-warn" : "",
        bars: buildHistorySlots(metrics, function (pt) {
          var rx = Number(pt.netRx || 0) / 1024;
          return { status: "ok", tip: (pt.ts || "Gần đây") + " • Lưu lượng " + rx.toFixed(2) + " MB/s" };
        }, "ok")
      }
    ];

    listEl.textContent = "";
    services.forEach(function (svc) {
      var row = document.createElement("div");
      row.className = "u238-row";
      row.innerHTML =
        '<div class="u238-meta">' +
          '<span class="u238-name">' + svc.name + '</span>' +
          '<span class="u238-pct ' + svc.cls + '">' + svc.label.replace(/</g, "&lt;") + '</span>' +
        '</div>';
      var barsWrap = document.createElement("div");
      barsWrap.className = "u238-bars";
      svc.bars.forEach(function (slot) {
        var bEl = document.createElement("i");
        bEl.className = "u238-bar" + (slot.status === "warn" ? " is-warn" : (slot.status === "down" ? " is-down" : ""));
        bEl.title = slot.tip;
        bEl.addEventListener("click", function () {
          if (tipEl) tipEl.textContent = svc.name + ": " + slot.tip;
        });
        barsWrap.appendChild(bEl);
      });
      row.appendChild(barsWrap);
      listEl.appendChild(row);
    });
  }

  function buildNetPathMarkup(state, compactIdPrefix) {
    var s = state || {};
    var perf = s.perf || {};
    var connOk = s.connOk !== false;
    var connLbl = String(s.connLabel || "LAN");
    var isTailscale = /tailscale/i.test(connLbl) || /^https?:\/\/100\./i.test(String(s.baseUrl || ""));
    var hostMatch = String(s.baseUrl || s.apiBase || "").match(/\/\/([^:/]+)/);
    var hostIp = (hostMatch && hostMatch[1]) || "--";
    var rtt = Number(perf.latencyMs || 0);
    var rttTxt = rtt > 0 ? (rtt + " ms") : (connOk ? "Sẵn sàng" : "Mất kết nối");
    var grade = !connOk ? "Mất kết nối" : (rtt > 120 ? "Độ trễ cao" : (isTailscale ? "VPN mã hóa" : "LAN tốc độ cao"));
    var bwCap = Number(perf.bandwidthLimit || 0);
    var bwTxt = bwCap > 0 ? ("Giới hạn UL: " + Math.round(bwCap / (1024 * 1024)) + " MB/s") : "Băng thông: Không giới hạn";
    var devName = (s.toolbox && s.toolbox.deviceName) || "Điện thoại";

    return '<div class="u198-card">' +
      '<div class="u198-head">' +
        '<span class="u198-title">CHẨN ĐOÁN TUYẾN MẠNG</span>' +
        '<button type="button" class="zoom-btn" data-u198-ping="' + compactIdPrefix + '" style="color:var(--ux-cyan);">' + window.phosphorSvg('arrows-counter-clockwise') + ' Kiểm tra tuyến</button>' +
      '</div>' +
      '<div class="u198-nodes">' +
        '<div class="u198-node">' +
          '<div class="u198-orb">' + window.phosphorSvg('device-mobile') + '</div>' +
          '<span class="u198-nlbl">' + String(devName).replace(/</g, "&lt;") + '</span>' +
          '<span class="u198-nsub">Client WebDAV</span>' +
        '</div>' +
        '<div class="u198-link' + (connOk ? '' : ' is-offline') + '"></div>' +
        '<div class="u198-node">' +
          '<div class="u198-orb' + (isTailscale ? ' is-tailscale' : '') + '">' + window.phosphorSvg(isTailscale ? 'shield' : 'lightning') + '</div>' +
          '<span class="u198-nlbl">' + (isTailscale ? 'Tailscale' : 'Mạng LAN') + '</span>' +
          '<span class="u198-nsub">RTT: ' + rttTxt + '</span>' +
        '</div>' +
        '<div class="u198-link' + (connOk ? '' : ' is-offline') + '"></div>' +
        '<div class="u198-node">' +
          '<div class="u198-orb ' + (connOk ? 'is-nas' : 'is-offline') + '">' + window.phosphorSvg('hard-drives') + '</div>' +
          '<span class="u198-nlbl">NAS L1 Pro</span>' +
          '<span class="u198-nsub">' + hostIp.replace(/</g, "&lt;") + '</span>' +
        '</div>' +
      '</div>' +
      '<div class="u198-stats">' +
        '<span>Trạng thái: <b style="color:' + (connOk ? 'var(--ux-green)' : 'var(--ux-red)') + ';">' + grade + '</b></span>' +
        '<span>' + bwTxt + '</span>' +
      '</div>' +
    '</div>';
  }

  function renderSystemNetPath(state) {
    var host = document.getElementById("u198SystemHost");
    if (!host || !state) return;
    host.innerHTML = buildNetPathMarkup(state, "sys");
  }

  function renderPerfNetPath(container, state) {
    if (!container || !state) return;
    var wrap = container.querySelector(".u198-perf-slot");
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.className = "u198-perf-slot";
      container.appendChild(wrap);
    }
    wrap.innerHTML = buildNetPathMarkup(state, "perf");
  }

  document.addEventListener("click", function (e) {
    var btn = e.target && e.target.closest ? e.target.closest("[data-u198-ping]") : null;
    if (!btn) return;
    var b = bridge();
    if (b && typeof b.refreshDashboard === "function") b.refreshDashboard();
    else if (b && typeof b.refreshStorage === "function") b.refreshStorage();
    btn.innerHTML = window.phosphorSvg("check") + " Đã làm mới";
    setTimeout(function () {
      if (btn.isConnected) btn.innerHTML = window.phosphorSvg("arrows-counter-clockwise") + " Kiểm tra tuyến";
    }, 1200);
  });

  window.NasStatusNet238 = {
    updateSystem: function (state) {
      renderUptimeCard(state);
      renderSystemNetPath(state);
    },
    renderInPerfModal: renderPerfNetPath
  };
})();
