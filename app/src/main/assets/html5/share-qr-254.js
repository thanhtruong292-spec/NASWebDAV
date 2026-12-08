/* Lucian UX/UI Prompt #254, #478 & #008 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#254 */
(function () {
  // ═══ Offline ISO/IEC 18004 QR Code SVG Encoder (Versions 1..10, ECC Level L, Byte Mode) ═══
  var V_SPEC = [
    null,
    { total: 26, ec: 7, blocks: [19], align: [] },
    { total: 44, ec: 10, blocks: [34], align: [6, 18] },
    { total: 70, ec: 15, blocks: [55], align: [6, 22] },
    { total: 100, ec: 20, blocks: [80], align: [6, 26] },
    { total: 134, ec: 26, blocks: [108], align: [6, 30] },
    { total: 172, ec: 18, blocks: [68, 68], align: [6, 34] },
    { total: 196, ec: 20, blocks: [78, 78], align: [6, 22, 38] },
    { total: 242, ec: 24, blocks: [97, 97], align: [6, 24, 42] },
    { total: 292, ec: 30, blocks: [116, 116], align: [6, 26, 46] },
    { total: 346, ec: 18, blocks: [68, 68, 69, 69], align: [6, 28, 50] }
  ];

  var GF_EXP = new Array(512);
  var GF_LOG = new Array(256);
  (function initGf() {
    var x = 1;
    for (var i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (var j = 255; j < 512; j++) GF_EXP[j] = GF_EXP[j - 255];
  })();

  function gfMul(a, b) {
    return (a === 0 || b === 0) ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGenerator(degree) {
    var poly = [1];
    for (var i = 0; i < degree; i++) {
      var next = new Array(poly.length + 1).fill(0);
      var root = GF_EXP[i];
      for (var j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], root);
      }
      poly = next;
    }
    return poly;
  }

  function rsEncode(data, ecLen) {
    var gen = rsGenerator(ecLen);
    var rem = new Array(ecLen).fill(0);
    for (var i = 0; i < data.length; i++) {
      var factor = data[i] ^ rem[0];
      rem.shift();
      rem.push(0);
      if (factor !== 0) {
        for (var j = 0; j < ecLen; j++) {
          rem[j] ^= gfMul(gen[j + 1], factor);
        }
      }
    }
    return rem;
  }

  function utf8Bytes(str) {
    if (typeof TextEncoder === "function") {
      return Array.from(new TextEncoder().encode(str));
    }
    var out = [];
    var escaped = unescape(encodeURIComponent(str));
    for (var i = 0; i < escaped.length; i++) out.push(escaped.charCodeAt(i));
    return out;
  }

  function buildQrMatrix(text) {
    var bytes = utf8Bytes(String(text || ""));
    var ver = 0;
    for (var v = 1; v <= 10; v++) {
      var capBits = V_SPEC[v].blocks.reduce(function (a, b) { return a + b; }, 0) * 8;
      var hdrBits = 4 + (v < 10 ? 8 : 16);
      if (bytes.length * 8 + hdrBits <= capBits) {
        ver = v;
        break;
      }
    }
    if (!ver) return null;

    var spec = V_SPEC[ver];
    var dataCap = spec.blocks.reduce(function (a, b) { return a + b; }, 0);
    var bits = [];
    function pushBits(val, len) {
      for (var i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    }

    pushBits(0x4, 4); // Byte mode
    pushBits(bytes.length, ver < 10 ? 8 : 16);
    for (var bIdx = 0; bIdx < bytes.length; bIdx++) pushBits(bytes[bIdx], 8);

    var maxBits = dataCap * 8;
    var term = Math.min(4, maxBits - bits.length);
    pushBits(0, term);
    while (bits.length % 8 !== 0) bits.push(0);

    var dataWords = [];
    for (var k = 0; k < bits.length; k += 8) {
      var byteVal = 0;
      for (var m = 0; m < 8; m++) byteVal = (byteVal << 1) | bits[k + m];
      dataWords.push(byteVal);
    }
    var padToggle = 0;
    while (dataWords.length < dataCap) {
      dataWords.push(padToggle % 2 === 0 ? 0xec : 0x11);
      padToggle++;
    }

    // Split into blocks & interleave
    var dataBlocks = [];
    var ecBlocks = [];
    var offset = 0;
    var maxBlockLen = 0;
    spec.blocks.forEach(function (bLen) {
      var slice = dataWords.slice(offset, offset + bLen);
      offset += bLen;
      if (bLen > maxBlockLen) maxBlockLen = bLen;
      dataBlocks.push(slice);
      ecBlocks.push(rsEncode(slice, spec.ec));
    });

    var codewords = [];
    for (var c = 0; c < maxBlockLen; c++) {
      for (var db = 0; db < dataBlocks.length; db++) {
        if (c < dataBlocks[db].length) codewords.push(dataBlocks[db][c]);
      }
    }
    for (var e = 0; e < spec.ec; e++) {
      for (var eb = 0; eb < ecBlocks.length; eb++) {
        codewords.push(ecBlocks[eb][e]);
      }
    }

    var size = 17 + ver * 4;
    var modules = Array.from({ length: size }, function () { return new Array(size).fill(false); });
    var isFunc = Array.from({ length: size }, function () { return new Array(size).fill(false); });

    function setFunc(r, c, dark) {
      if (r < 0 || r >= size || c < 0 || c >= size) return;
      modules[r][c] = !!dark;
      isFunc[r][c] = true;
    }

    function drawFinder(r0, c0) {
      for (var dr = -1; dr <= 7; dr++) {
        for (var dc = -1; dc <= 7; dc++) {
          var dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
          var dark = dist !== 2 && dist !== 4;
          setFunc(r0 + dr, c0 + dc, dark);
        }
      }
    }

    drawFinder(0, 0);
    drawFinder(0, size - 7);
    drawFinder(size - 7, 0);

    for (var t = 8; t < size - 8; t++) {
      setFunc(6, t, t % 2 === 0);
      setFunc(t, 6, t % 2 === 0);
    }

    var al = spec.align;
    for (var ai = 0; ai < al.length; ai++) {
      for (var aj = 0; aj < al.length; aj++) {
        if ((ai === 0 && aj === 0) || (ai === 0 && aj === al.length - 1) || (ai === al.length - 1 && aj === 0)) continue;
        var cr = al[ai], cc = al[aj];
        for (var ar = -2; ar <= 2; ar++) {
          for (var ac = -2; ac <= 2; ac++) {
            setFunc(cr + ar, cc + ac, Math.max(Math.abs(ar), Math.abs(ac)) !== 1);
          }
        }
      }
    }

    // Reserve format bits & dark module
    for (var fi = 0; fi <= 8; fi++) {
      if (fi !== 6) {
        setFunc(8, fi, false);
        setFunc(fi, 8, false);
      }
    }
    for (var fj = 0; fj < 8; fj++) {
      setFunc(8, size - 1 - fj, false);
      setFunc(size - 1 - fj, 8, false);
    }
    setFunc(size - 8, 8, true);

    // Version info for ver >= 7
    if (ver >= 7) {
      var vRem = ver;
      for (var vi = 0; vi < 12; vi++) vRem = (vRem << 1) ^ ((vRem >>> 11) * 0x1f25);
      var vBits = (ver << 12) | vRem;
      for (var vb = 0; vb < 18; vb++) {
        var vBit = ((vBits >>> vb) & 1) !== 0;
        var va = Math.floor(vb / 3);
        var vc = vb % 3;
        setFunc(size - 11 + vc, va, vBit);
        setFunc(va, size - 11 + vc, vBit);
      }
    }

    // Place data bits zigzag
    var bitIdx = 0;
    var totalBits = codewords.length * 8;
    for (var right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (var vert = 0; vert < size; vert++) {
        for (var jCol = 0; jCol < 2; jCol++) {
          var col = right - jCol;
          var upward = ((right + 1) & 2) === 0;
          var row = upward ? (size - 1 - vert) : vert;
          if (!isFunc[row][col] && bitIdx < totalBits) {
            var cw = codewords[bitIdx >>> 3];
            modules[row][col] = ((cw >>> (7 - (bitIdx & 7))) & 1) !== 0;
            bitIdx++;
          }
        }
      }
    }

    // Apply Mask 0 ((row + col) % 2 === 0) & write Format bits for ECC Level L (01) + Mask 0 (000) => data = 0b01000 = 8
    var maskId = 0;
    for (var mr = 0; mr < size; mr++) {
      for (var mc = 0; mc < size; mc++) {
        if (!isFunc[mr][mc] && (mr + mc) % 2 === 0) {
          modules[mr][mc] = !modules[mr][mc];
        }
      }
    }

    var fmtData = (1 << 3) | maskId; // ECC L = 01
    var fmtRem = fmtData;
    for (var fb = 0; fb < 10; fb++) fmtRem = (fmtRem << 1) ^ ((fmtRem >>> 9) * 0x537);
    var fmtBits = ((fmtData << 10) | fmtRem) ^ 0x5412;

    function bitAt(n, idx) { return ((n >>> idx) & 1) !== 0; }
    for (var idx0 = 0; idx0 <= 5; idx0++) setFunc(8, idx0, bitAt(fmtBits, 14 - idx0));
    setFunc(8, 7, bitAt(fmtBits, 8));
    setFunc(8, 8, bitAt(fmtBits, 7));
    setFunc(7, 8, bitAt(fmtBits, 6));
    for (var idx1 = 9; idx1 < 15; idx1++) setFunc(14 - idx1, 8, bitAt(fmtBits, 14 - idx1));

    for (var idx2 = 0; idx2 < 8; idx2++) setFunc(8, size - 1 - idx2, bitAt(fmtBits, idx2));
    for (var idx3 = 8; idx3 < 15; idx3++) setFunc(size - 15 + idx3, 8, bitAt(fmtBits, idx3));
    setFunc(size - 8, 8, true);

    return { size: size, modules: modules };
  }

  function renderQrSvg(text) {
    var qr = buildQrMatrix(text);
    if (!qr) {
      return '<div style="font-size:11px;color:#0f172a;text-align:center;padding:12px;">Liên kết quá dài để tạo mã QR offline</div>';
    }
    var quiet = 2;
    var dim = qr.size + quiet * 2;
    var d = "";
    for (var r = 0; r < qr.size; r++) {
      for (var c = 0; c < qr.size; c++) {
        if (qr.modules[r][c]) {
          d += "M" + (c + quiet) + "," + (r + quiet) + "h1v1h-1z";
        }
      }
    }
    return '<svg viewBox="0 0 ' + dim + ' ' + dim + '" role="img" aria-label="Mã QR chia sẻ">' +
      '<rect width="' + dim + '" height="' + dim + '" fill="#ffffff"/>' +
      '<path d="' + d + '" fill="#080d1a"/>' +
    '</svg>';
  }

  // ═══ #008 Copy-to-Check Helper ═══
  function copyButtonMarkup(id, label, copyVal) {
    var attr = copyVal !== undefined ? (' data-u008-copy="' + String(copyVal).replace(/&/g, "&amp;").replace(/"/g, "&quot;") + '"') : '';
    var idAttr = id ? (' id="' + String(id).replace(/"/g, "&quot;") + '"') : '';
    var safeLbl = String(label || "Sao chép").replace(/&/g, "&amp;").replace(/</g, "&lt;");
    return '<button type="button" class="u008-btn"' + idAttr + attr + '>' +
      '<svg class="u008-ico-copy" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>' +
      '<svg class="u008-ico-check" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.5 4.5 4.5 9.5-9.5"/></svg>' +
      '<span class="u008-lbl">' + safeLbl + '</span>' +
    '</button>';
  }

  function writeClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () {
        return fallbackCopy(text);
      });
    }
    return fallbackCopy(text);
  }

  function fallbackCopy(text) {
    return new Promise(function (resolve, reject) {
      var ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      var prev = document.activeElement;
      try {
        ta.select();
        if (!document.execCommand("copy")) throw new Error("copy failed");
        resolve();
      } catch (e) {
        reject(e);
      } finally {
        ta.remove();
        if (prev && prev.focus) prev.focus({ preventScroll: true });
      }
    });
  }

  function triggerCopyCheck(btn, text, copiedLabel) {
    if (!btn || !text) return Promise.resolve(false);
    return writeClipboard(text).then(function () {
      var lbl = btn.querySelector(".u008-lbl");
      if (lbl && !btn.getAttribute("data-orig-lbl")) {
        btn.setAttribute("data-orig-lbl", lbl.textContent);
      }
      if (lbl) lbl.textContent = copiedLabel || "Đã chép";
      btn.classList.add("is-copied");
      if (btn._u008Timer) clearTimeout(btn._u008Timer);
      btn._u008Timer = setTimeout(function () {
        btn.classList.remove("is-copied");
        if (lbl && btn.getAttribute("data-orig-lbl")) {
          lbl.textContent = btn.getAttribute("data-orig-lbl");
        }
      }, 1800);
      return true;
    }).catch(function () {
      return false;
    });
  }

  // ═══ #254 Share Dialog Controller ═══
  var currentShareItem = null;
  var currentShareHours = 24;
  var currentShareUrl = "";

  function bridge() { return window.NasBridge || null; }

  function updateShareQrAndUrl(url, statusText) {
    currentShareUrl = url || "";
    var inp = document.getElementById("shareUrlInput");
    var qrHost = document.getElementById("shareQrBox");
    var hint = document.getElementById("shareStatusHint");
    if (inp) inp.value = currentShareUrl || "Đang tạo liên kết chia sẻ...";
    if (qrHost) {
      qrHost.innerHTML = currentShareUrl
        ? renderQrSvg(currentShareUrl)
        : '<div class="ux-spinner" style="width:28px;height:28px;"></div>';
    }
    if (hint && statusText) hint.textContent = statusText;
  }

  function requestTokenLink() {
    if (!currentShareItem) return;
    var relPath = currentShareItem.relPath || "";
    var fallbackUrl = currentShareItem.path || "";
    var b = bridge();
    if (b && typeof b.requestShareLink === "function" && relPath) {
      updateShareQrAndUrl(currentShareUrl, "Đang tạo liên kết tạm thời (" + (currentShareHours >= 24 ? (currentShareHours / 24) + " ngày" : currentShareHours + " giờ") + ")...");
      b.requestShareLink(relPath, currentShareHours);
    } else if (b && typeof b.createShareLink === "function" && relPath) {
      updateShareQrAndUrl(fallbackUrl, "Đã gửi yêu cầu tạo liên kết chia sẻ 24h...");
      b.createShareLink(relPath);
    } else {
      updateShareQrAndUrl(fallbackUrl, "Quét mã QR bằng điện thoại hoặc Smart TV cùng mạng để mở nhanh.");
    }
  }

  function openShareDialog(item) {
    if (!item) return;
    currentShareItem = item;
    currentShareHours = 24;
    var modal = document.getElementById("shareModal");
    if (!modal) return;
    var nameEl = document.getElementById("shareFileName");
    if (nameEl) nameEl.textContent = item.name || item.relPath || "Tệp NAS";
    modal.querySelectorAll("[data-share-hours]").forEach(function (btn) {
      btn.classList.toggle("active", Number(btn.getAttribute("data-share-hours")) === 24);
    });
    var directUrl = item.path || "";
    updateShareQrAndUrl(directUrl, "Đang khởi tạo liên kết chia sẻ...");
    modal.classList.remove("hidden");
    if (window.NasSlidingTabs) window.NasSlidingTabs.sync(modal, true);
    requestTokenLink();
  }

  function init() {
    document.addEventListener("click", function (e) {
      var copyBtn = e.target && e.target.closest ? e.target.closest("[data-u008-copy]") : null;
      if (copyBtn) {
        var val = copyBtn.getAttribute("data-u008-copy") || "";
        triggerCopyCheck(copyBtn, val);
      }
    });

    var modal = document.getElementById("shareModal");
    if (!modal) return;

    var closeBtn = document.getElementById("shareCloseBtn");
    if (closeBtn) {
      closeBtn.addEventListener("click", function () {
        modal.classList.add("hidden");
      });
    }
    modal.addEventListener("click", function (e) {
      if (e.target === modal) modal.classList.add("hidden");
    });

    modal.querySelectorAll("[data-share-hours]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        currentShareHours = Number(btn.getAttribute("data-share-hours") || 24);
        modal.querySelectorAll("[data-share-hours]").forEach(function (b) {
          b.classList.toggle("active", b === btn);
        });
        requestTokenLink();
      });
    });

    var shareCopyBtn = document.getElementById("shareCopyBtn");
    if (shareCopyBtn) {
      shareCopyBtn.addEventListener("click", function () {
        if (!currentShareUrl) return;
        triggerCopyCheck(shareCopyBtn, currentShareUrl, "Đã chép");
      });
    }

    var sysShareBtn = document.getElementById("shareNativeBtn");
    if (sysShareBtn) {
      sysShareBtn.addEventListener("click", function () {
        if (!currentShareUrl) return;
        var b = bridge();
        if (b && typeof b.nativeShareText === "function") {
          b.nativeShareText(currentShareUrl);
        } else if (navigator.share) {
          navigator.share({ title: (currentShareItem && currentShareItem.name) || "NAS Share", url: currentShareUrl }).catch(function () {});
        } else {
          triggerCopyCheck(shareCopyBtn, currentShareUrl, "Đã chép");
        }
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.NasShareQr = {
    open: openShareDialog,
    renderQrSvg: renderQrSvg,
    copyButtonMarkup: copyButtonMarkup,
    copyWithCheck: triggerCopyCheck,
    onShareCreated: function (payload) {
      if (!payload) return;
      if (payload.ok && payload.url) {
        var expTxt = payload.hours >= 24 ? ((payload.hours / 24) + " ngày") : ((payload.hours || 24) + " giờ");
        updateShareQrAndUrl(payload.url, "Liên kết có hiệu lực trong " + expTxt + " • Quét mã QR để tải ngay.");
      } else if (payload.error) {
        var hint = document.getElementById("shareStatusHint");
        if (hint) hint.textContent = payload.error;
      }
    }
  };
})();
