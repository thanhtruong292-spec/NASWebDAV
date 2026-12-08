/* Lucian UX/UI Prompt #152 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#152 */
(function () {
  var PALETTE = [
    "linear-gradient(145deg, rgba(14,116,144,0.88), rgba(8,51,68,0.92))",
    "linear-gradient(145deg, rgba(194,65,12,0.86), rgba(124,45,18,0.92))",
    "linear-gradient(145deg, rgba(21,128,61,0.86), rgba(20,83,45,0.92))",
    "linear-gradient(145deg, rgba(109,40,217,0.84), rgba(59,7,100,0.92))",
    "linear-gradient(145deg, rgba(180,83,9,0.86), rgba(120,53,15,0.92))",
    "linear-gradient(145deg, rgba(29,78,216,0.84), rgba(30,58,138,0.92))",
    "linear-gradient(145deg, rgba(190,24,93,0.82), rgba(131,24,67,0.92))",
    "linear-gradient(145deg, rgba(51,65,85,0.88), rgba(15,23,42,0.94))"
  ];

  var mode = "folders"; // folders | types
  var stack = []; // [{ title, relPath, nodes }]
  var lastStorage = null;
  var folderCache = Object.create(null);
  var loadingPath = "";

  function bridge() { return window.NasBridge || null; }

  function fmtBytes(b) {
    b = Number(b || 0);
    if (b <= 0) return "0 B";
    var units = ["B", "KB", "MB", "GB", "TB"];
    var idx = Math.min(units.length - 1, Math.floor(Math.log(b) / Math.log(1024)));
    var val = b / Math.pow(1024, idx);
    return (idx >= 2 ? val.toFixed(1) : Math.round(val)) + " " + units[idx];
  }

  // Binary partition treemap layout (balanced aspect ratios on mobile & desktop)
  function layoutBinary(items, x, y, w, h, out) {
    if (!items.length || w <= 0 || h <= 0) return;
    if (items.length === 1) {
      out.push({ item: items[0], x: x, y: y, w: w, h: h });
      return;
    }
    var total = 0;
    for (var i = 0; i < items.length; i++) total += items[i].weight;
    if (total <= 0) return;

    var half = total / 2;
    var acc = 0;
    var split = 1;
    for (var j = 0; j < items.length - 1; j++) {
      acc += items[j].weight;
      split = j + 1;
      if (acc >= half) break;
    }

    var ratio = Math.max(0.12, Math.min(0.88, acc / total));
    var left = items.slice(0, split);
    var right = items.slice(split);

    if (w >= h) {
      var w1 = w * ratio;
      layoutBinary(left, x, y, w1, h, out);
      layoutBinary(right, x + w1, y, w - w1, h, out);
    } else {
      var h1 = h * ratio;
      layoutBinary(left, x, y, w, h1, out);
      layoutBinary(right, x, y + h1, w, h - h1, out);
    }
  }

  function deriveRootFolderNodes(st) {
    if (folderCache[""]) return folderCache[""];
    var largest = (st && st.largest) || [];
    var map = Object.create(null);
    var sumKnown = 0;

    largest.forEach(function (f) {
      var p = String(f.path || "").replace(/^\/+/, "");
      if (!p) return;
      var parts = p.split("/");
      var top = parts.length > 1 ? parts[0] : "(Thư mục gốc)";
      var b = Math.max(0, Number(f.bytes || 0));
      if (!map[top]) {
        map[top] = {
          name: parts.length > 1 ? ("📁 " + top) : "📄 Tệp ở gốc /",
          relPath: parts.length > 1 ? top : "",
          isDir: parts.length > 1,
          bytes: 0,
          children: []
        };
      }
      map[top].bytes += b;
      sumKnown += b;
      if (parts.length > 1) {
        map[top].children.push({
          name: "📄 " + parts.slice(1).join("/"),
          relPath: p,
          isDir: false,
          bytes: b
        });
      }
    });

    var nodes = Object.keys(map).map(function (k) { return map[k]; });
    var totalBytes = Math.max(sumKnown, Number((st && st.totalBytes) || 0));
    if (totalBytes > sumKnown && nodes.length > 0) {
      var rem = totalBytes - sumKnown;
      if (rem > totalBytes * 0.04) {
        nodes.push({
          name: "🗂️ Các thư mục khác",
          relPath: "",
          isDir: true,
          isOtherBucket: true,
          bytes: rem
        });
      }
    }
    nodes.sort(function (a, b) { return b.bytes - a.bytes; });
    return nodes.slice(0, 8);
  }

  function deriveTypeNodes(st) {
    var byType = (st && st.byType) || {};
    var defs = [
      ["video", "🎬 Video"],
      ["image", "📷 Ảnh"],
      ["archive", "📦 Tệp nén"],
      ["doc", "📄 Tài liệu"],
      ["audio", "🎵 Âm thanh"],
      ["other", "📁 Khác"]
    ];
    var nodes = [];
    defs.forEach(function (d) {
      var info = byType[d[0]] || {};
      var bytes = Number(info.bytes || 0);
      var files = Number(info.files || 0);
      if (bytes > 0 || files > 0) {
        nodes.push({
          name: d[1],
          bytes: Math.max(bytes, files),
          displayBytes: bytes,
          files: files,
          typeKey: d[0],
          isType: true
        });
      }
    });
    nodes.sort(function (a, b) { return b.bytes - a.bytes; });
    return nodes;
  }

  function render() {
    var stage = document.getElementById("u152Stage");
    var crumbsEl = document.getElementById("u152Crumbs");
    var footEl = document.getElementById("u152Foot");
    if (!stage || !crumbsEl) return;

    var curNodes = [];
    if (mode === "types" && stack.length === 0) {
      curNodes = deriveTypeNodes(lastStorage);
    } else if (stack.length === 0) {
      curNodes = deriveRootFolderNodes(lastStorage);
      if (!curNodes.length) curNodes = deriveTypeNodes(lastStorage);
    } else {
      curNodes = stack[stack.length - 1].nodes || [];
    }

    // Render breadcrumbs
    crumbsEl.textContent = "";
    var rootBtn = document.createElement("button");
    rootBtn.type = "button";
    rootBtn.className = "u152-crumb";
    rootBtn.textContent = mode === "types" && stack.length === 0 ? "Phân loại" : "NAS /";
    rootBtn.addEventListener("click", function () {
      stack = [];
      loadingPath = "";
      render();
    });
    crumbsEl.appendChild(rootBtn);

    stack.forEach(function (entry, idx) {
      var sep = document.createElement("span");
      sep.className = "u152-sep";
      sep.textContent = "›";
      crumbsEl.appendChild(sep);

      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "u152-crumb";
      btn.textContent = entry.title;
      btn.addEventListener("click", function () {
        stack = stack.slice(0, idx + 1);
        loadingPath = "";
        render();
      });
      crumbsEl.appendChild(btn);
    });

    if (loadingPath) {
      stage.innerHTML = '<div style="height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;color:var(--ux-text-2);font-size:12px;"><div class="ux-spinner" style="width:24px;height:24px;"></div><span>Đang quét dung lượng /' + loadingPath.replace(/</g, "&lt;") + '...</span></div>';
      return;
    }

    if (!curNodes.length) {
      stage.innerHTML = '<div style="height:100%;display:grid;place-items:center;color:var(--ux-text-3);font-size:12px;padding:12px;text-align:center;">Chưa có dữ liệu bản đồ dung lượng</div>';
      if (footEl) footEl.textContent = "Nhấn làm mới để cập nhật catalogue";
      return;
    }

    var rect = stage.getBoundingClientRect();
    var W = Math.max(240, rect.width || 320);
    var H = Math.max(150, rect.height || 186);

    var weighted = curNodes.slice(0, 8).map(function (n, idx) {
      var raw = Math.max(1, Number(n.bytes || 1));
      // Mild log-damped floor so tiny folders remain tappable while preserving clear area hierarchy
      return {
        raw: n,
        color: PALETTE[idx % PALETTE.length],
        weight: Math.pow(raw, 0.72)
      };
    });

    var boxes = [];
    layoutBinary(weighted, 0, 0, W, H, boxes);

    stage.textContent = "";
    boxes.forEach(function (box) {
      var n = box.item.raw;
      var tile = document.createElement("button");
      tile.type = "button";
      tile.className = "u152-tile";
      if (box.w < 46 || box.h < 28) tile.classList.add("is-tiny");
      else if (box.w < 74 || box.h < 42) tile.classList.add("is-compact");

      tile.style.left = (box.x / W * 100).toFixed(2) + "%";
      tile.style.top = (box.y / H * 100).toFixed(2) + "%";
      tile.style.width = (box.w / W * 100).toFixed(2) + "%";
      tile.style.height = (box.h / H * 100).toFixed(2) + "%";
      tile.style.setProperty("--u152-bg", box.item.color);

      var valStr = fmtBytes(n.displayBytes !== undefined ? n.displayBytes : n.bytes);
      if (n.files) valStr += " • " + Number(n.files).toLocaleString("vi-VN") + " tệp";
      tile.title = n.name + " (" + valStr + ")";
      tile.setAttribute("aria-label", n.name + " " + valStr);
      tile.innerHTML =
        '<span class="u152-lbl">' + String(n.name || "").replace(/</g, "&lt;") + '</span>' +
        '<span class="u152-val">' + valStr + '</span>';

      tile.addEventListener("click", function () {
        onTileClick(n);
      });
      stage.appendChild(tile);
    });

    if (footEl) {
      var curRel = stack.length ? stack[stack.length - 1].relPath : "";
      footEl.innerHTML = stack.length
        ? ('<span>Đang soi: <b>/' + String(curRel).replace(/</g, "&lt;") + '</b></span>' +
           (curRel ? '<button type="button" class="zoom-btn" id="u152OpenFilesBtn" style="color:var(--ux-cyan);">Mở trong Tệp ▸</button>' : ''))
        : '<span>Chạm vào ô bất kỳ để soi sâu dung lượng thư mục</span>';
      var openBtn = document.getElementById("u152OpenFilesBtn");
      if (openBtn && curRel) {
        openBtn.addEventListener("click", function () {
          var b = bridge();
          if (b && typeof b.openTreemapFolder === "function") {
            b.openTreemapFolder(curRel);
          }
        });
      }
    }
  }

  function onTileClick(node) {
    if (!node) return;
    if (node.isType) {
      // Filter largest files matching type or switch to folder drill-down
      var allLargest = (lastStorage && lastStorage.largest) || [];
      var filtered = allLargest.filter(function (f) {
        var name = String(f.path || "").toLowerCase();
        if (node.typeKey === "image") return /\.(jpg|jpeg|png|webp|gif|bmp|heic|heif)$/.test(name);
        if (node.typeKey === "video") return /\.(mp4|mkv|avi|mov|mpg|mpeg|wmv|flv|ts|m4v|webm)$/.test(name);
        if (node.typeKey === "audio") return /\.(mp3|flac|wav|aac|m4a|ogg)$/.test(name);
        if (node.typeKey === "archive") return /\.(zip|rar|7z|tar|gz|bz2|xz)$/.test(name);
        if (node.typeKey === "doc") return /\.(pdf|doc|docx|xls|xlsx|ppt|pptx|txt|md|csv)$/.test(name);
        return true;
      }).map(function (f) {
        var p = String(f.path || "");
        return { name: "📄 " + p.split("/").pop(), relPath: p, isDir: false, bytes: Number(f.bytes || 0) };
      });
      if (filtered.length) {
        stack.push({ title: node.name, relPath: "", nodes: filtered });
        render();
      }
      return;
    }

    if (node.isOtherBucket) {
      var b0 = bridge();
      if (b0 && typeof b0.fetchTreemapFolder === "function") {
        loadingPath = "";
        b0.fetchTreemapFolder("");
      }
      return;
    }

    if (node.isDir && node.relPath !== undefined) {
      var rel = node.relPath;
      if (folderCache[rel]) {
        stack.push({ title: node.name.replace(/^📁\s*/, ""), relPath: rel, nodes: folderCache[rel] });
        render();
        return;
      }
      var b = bridge();
      if (b && typeof b.fetchTreemapFolder === "function") {
        loadingPath = rel;
        render();
        b.fetchTreemapFolder(rel);
        return;
      }
      if (node.children && node.children.length) {
        stack.push({ title: node.name.replace(/^📁\s*/, ""), relPath: rel, nodes: node.children });
        render();
      }
      return;
    }

    // Leaf file: open parent folder in Files tab if bridge available
    if (node.relPath) {
      var parentRel = node.relPath.indexOf("/") >= 0 ? node.relPath.substring(0, node.relPath.lastIndexOf("/")) : "";
      var b2 = bridge();
      if (b2 && typeof b2.openTreemapFolder === "function") {
        b2.openTreemapFolder(parentRel);
      }
    }
  }

  function init() {
    document.querySelectorAll("[data-u152-mode]").forEach(function (btn) {
      btn.addEventListener("click", function () {
        mode = btn.getAttribute("data-u152-mode") || "folders";
        stack = [];
        loadingPath = "";
        document.querySelectorAll("[data-u152-mode]").forEach(function (b) {
          b.classList.toggle("active", b === btn);
        });
        render();
      });
    });
    window.addEventListener("resize", function () {
      if (lastStorage) render();
    }, { passive: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }

  window.NasTreemap152 = {
    update: function (storageObj) {
      lastStorage = storageObj || {};
      if (!loadingPath) render();
    },
    onFolderData: function (payload) {
      if (!payload) return;
      var rel = String(payload.relPath || "");
      var items = (payload.items || []).map(function (it) {
        return {
          name: (it.isDir ? "📁 " : "📄 ") + it.name,
          relPath: it.relPath || (rel ? (rel + "/" + it.name) : it.name),
          isDir: !!it.isDir,
          bytes: Math.max(1, Number(it.bytes || 0)),
          displayBytes: Number(it.bytes || 0),
          files: it.files || 0
        };
      });
      items.sort(function (a, b) { return b.bytes - a.bytes; });
      folderCache[rel] = items;
      var wasLoading = loadingPath;
      loadingPath = "";
      if (rel === "") {
        stack = [];
      } else if (wasLoading === rel) {
        var segName = rel.split("/").pop() || rel;
        stack.push({ title: segName, relPath: rel, nodes: items });
      }
      render();
    }
  };
})();
