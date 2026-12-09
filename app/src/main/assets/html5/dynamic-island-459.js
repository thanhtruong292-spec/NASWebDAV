/* Lucian UX/UI Prompt #459 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#459 */
(function () {
  var CIRC = 2 * Math.PI * 7.5; // r = 7.5 => ~47.12

  function ensureStructure() {
    var card = document.getElementById("bgTasksCard");
    var header = document.getElementById("bgTasksHeader");
    if (!card || !header) return null;
    if (!card.classList.contains("u459-island")) {
      card.classList.add("u459-island");
      var left = document.createElement("div");
      left.className = "u459-pill-left";
      left.innerHTML =
        '<span class="u459-eq" aria-hidden="true"><i></i><i></i><i></i></span>' +
        '<span class="u459-ticker" id="u459Ticker">Đang chạy tác vụ nền...</span>';
      header.insertBefore(left, header.firstChild);

      var rightWrap = header.lastElementChild;
      if (rightWrap) {
        var ring = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        ring.setAttribute("class", "u459-ring");
        ring.setAttribute("viewBox", "0 0 20 20");
        ring.setAttribute("aria-hidden", "true");
        ring.innerHTML =
          '<circle class="u459-ring-bg" cx="10" cy="10" r="7.5"></circle>' +
          '<circle class="u459-ring-fg" id="u459RingFg" cx="10" cy="10" r="7.5" stroke-dasharray="' + CIRC.toFixed(2) + '" stroke-dashoffset="' + CIRC.toFixed(2) + '"></circle>';
        rightWrap.insertBefore(ring, rightWrap.firstChild);
      }
    }
    return card;
  }

  function updateIsland(stateObj, expanded) {
    var card = ensureStructure();
    if (!card) return;
    card.classList.toggle("is-collapsed", !expanded);
    card.classList.toggle("is-expanded", !!expanded);

    var s = stateObj || {};
    var bg = s.bgTasks || {};
    var dup = bg.dup || {};
    var bak = bg.backup || {};
    var usb = s.usb || {};
    var arc = s.archive || null;
    var liveArr = (s.livestream && s.livestream.jobs) || [];
    var bakSessions = bak.sessions || [];

    var parts = [];
    var pctSum = 0;
    var pctCount = 0;

    if (arc && !arc.finished) {
      var ap = arc.total > 0 ? Math.min(99, Math.max(0, (arc.written * 100) / arc.total)) : 0;
      var arcLbl = arc.kind === "zip" ? window.phosphorSvg("archive") + " Nén ZIP" : window.phosphorSvg("archive") + " Giải nén";
      parts.push(arc.total > 0 ? (arcLbl + " " + ap.toFixed(0) + "%") : (arcLbl + "..."));
      pctSum += arc.total > 0 ? ap : 45;
      pctCount++;
    }

    if (bak.active || bakSessions.length > 0) {
      var bp = Math.min(100, Math.max(0, Number(bak.progress || 0) * 100));
      if (bak.active) {
        parts.push(window.phosphorSvg("cloud-arrow-up") + " Đồng bộ " + bp.toFixed(0) + "%");
        pctSum += bp;
        pctCount++;
      } else {
        parts.push(window.phosphorSvg("cloud-arrow-up") + " " + bakSessions.length + " máy đồng bộ");
      }
    }
    if (dup.active) {
      var dp = Math.min(100, Math.max(0, Number(dup.percent || 0) * 100));
      parts.push(window.phosphorSvg("copy") + " Quét trùng " + dp.toFixed(0) + "%");
      pctSum += dp;
      pctCount++;
    }
    if (usb.running) {
      var up = usb.bytesTotal > 0 ? Math.min(100, (usb.bytesProcessed * 100) / usb.bytesTotal) : 0;
      parts.push(window.phosphorSvg("usb") + " USB " + up.toFixed(0) + "%");
      pctSum += up;
      pctCount++;
    }
    if (liveArr.length > 0) {
      parts.push(window.phosphorSvg("video-camera") + " Live " + liveArr.length + " kênh");
      if (pctCount === 0) { pctSum = 65; pctCount = 1; }
    }

    var ticker = document.getElementById("u459Ticker");
    if (ticker) {
      ticker.innerHTML = parts.join(" • ") || "Tác vụ nền đang chạy";
    }
    var ringFg = document.getElementById("u459RingFg");
    if (ringFg) {
      var avg = pctCount > 0 ? (pctSum / pctCount) : 25;
      var offset = CIRC * (1 - Math.max(0.08, Math.min(1, avg / 100)));
      ringFg.setAttribute("stroke-dashoffset", offset.toFixed(2));
    }
  }

  window.NasDynamicIsland459 = {
    update: updateIsland
  };
})();
