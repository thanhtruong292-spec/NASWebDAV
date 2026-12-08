/* Lucian UX/UI Prompt #060 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#060 */
(function () {
  var layer = null;
  var imgA = null;
  var imgB = null;
  var tagA = null;
  var tagB = null;
  var divider = null;
  var activeCompare = false;
  var pos = 50;

  function ensureLayer() {
    var box = document.getElementById("dupPrevMediaBox");
    if (!box) return null;
    if (!layer) {
      layer = document.createElement("div");
      layer.className = "u060-layer hidden";
      layer.innerHTML =
        '<img class="u060-img-a" alt="Bản gốc" draggable="false" />' +
        '<img class="u060-img-b" alt="Bản sao so sánh" draggable="false" />' +
        '<span class="u060-tag is-left">Bản gốc</span>' +
        '<span class="u060-tag is-right">Bản sao</span>' +
        '<div class="u060-divider" role="slider" tabindex="0" aria-label="Thanh trượt đối chiếu hai ảnh" aria-valuemin="5" aria-valuemax="95" aria-valuenow="50">' +
          '<span class="u060-knob" aria-hidden="true">⇔</span>' +
        '</div>';
      box.appendChild(layer);
      imgA = layer.querySelector(".u060-img-a");
      imgB = layer.querySelector(".u060-img-b");
      tagA = layer.querySelector(".u060-tag.is-left");
      tagB = layer.querySelector(".u060-tag.is-right");
      divider = layer.querySelector(".u060-divider");

      var dragging = false;
      function updateFromClientX(clientX) {
        var rect = layer.getBoundingClientRect();
        if (rect.width <= 0) return;
        var pct = ((clientX - rect.left) / rect.width) * 100;
        setPos(pct);
      }

      layer.addEventListener("pointerdown", function (e) {
        if (e.button !== undefined && e.button !== 0) return;
        dragging = true;
        layer.classList.add("is-dragging");
        if (layer.setPointerCapture && e.pointerId !== undefined) {
          try { layer.setPointerCapture(e.pointerId); } catch (_) {}
        }
        updateFromClientX(e.clientX);
      });
      layer.addEventListener("pointermove", function (e) {
        if (!dragging) return;
        updateFromClientX(e.clientX);
      });
      ["pointerup", "pointercancel"].forEach(function (ev) {
        layer.addEventListener(ev, function () {
          dragging = false;
          layer.classList.remove("is-dragging");
        });
      });

      divider.addEventListener("keydown", function (e) {
        if (e.key === "ArrowLeft") { e.preventDefault(); setPos(pos - 5); }
        else if (e.key === "ArrowRight") { e.preventDefault(); setPos(pos + 5); }
      });
    }
    return layer;
  }

  function setPos(nextPct) {
    pos = Math.max(5, Math.min(95, Number(nextPct || 50)));
    if (layer) layer.style.setProperty("--u060-pos", pos.toFixed(1) + "%");
    if (divider) divider.setAttribute("aria-valuenow", String(Math.round(pos)));
  }

  function closeCompare() {
    activeCompare = false;
    if (layer) {
      layer.classList.add("hidden");
      if (imgA) imgA.removeAttribute("src");
      if (imgB) imgB.removeAttribute("src");
    }
    var toggleBtn = document.getElementById("u060ToggleBtn");
    if (toggleBtn) toggleBtn.classList.remove("active");
  }

  function setupForGroup(group, currentIdx, resolveUrlFn) {
    ensureLayer();
    var cmpHeader = document.querySelector("#dupPrevCompareBox > div:first-child");
    if (!cmpHeader) return;

    var toggleBtn = document.getElementById("u060ToggleBtn");
    if (!toggleBtn) {
      cmpHeader.style.display = "flex";
      cmpHeader.style.alignItems = "center";
      cmpHeader.style.justifyContent = "space-between";
      cmpHeader.style.gap = "8px";
      toggleBtn = document.createElement("button");
      toggleBtn.type = "button";
      toggleBtn.id = "u060ToggleBtn";
      toggleBtn.className = "zoom-btn u060-toggle-btn";
      toggleBtn.textContent = "⇔ Kéo so sánh A/B";
      cmpHeader.appendChild(toggleBtn);
    }

    var files = (group && group.files) || [];
    var isComparable = files.length >= 2 && files.every(function (f) {
      return f.isImage || /\.(jpg|jpeg|png|webp|gif|bmp|heic|heif)$/i.test(f.name || "");
    });
    toggleBtn.classList.toggle("hidden", !isComparable);
    if (!isComparable) {
      closeCompare();
      return;
    }

    var peerIdx = currentIdx === 0 ? 1 : currentIdx;
    var origFile = files[0];
    var peerFile = files[peerIdx];
    var urlA = resolveUrlFn(origFile);
    var urlB = resolveUrlFn(peerFile);

    function applyUrls() {
      if (!layer) return;
      if (imgA) {
        imgA.onerror = function () {
          var fb = resolveUrlFn(origFile, true);
          if (fb && imgA.src !== fb) imgA.src = fb;
        };
        imgA.src = urlA;
      }
      if (imgB) {
        imgB.onerror = function () {
          var fb = resolveUrlFn(peerFile, true);
          if (fb && imgB.src !== fb) imgB.src = fb;
        };
        imgB.src = urlB;
      }
      if (tagA) tagA.textContent = "Bản gốc";
      if (tagB) tagB.textContent = "Bản sao #" + peerIdx;
      setPos(pos);
    }

    if (activeCompare) {
      layer.classList.remove("hidden");
      toggleBtn.classList.add("active");
      applyUrls();
    } else {
      layer.classList.add("hidden");
      toggleBtn.classList.remove("active");
    }

    toggleBtn.onclick = function () {
      activeCompare = !activeCompare;
      toggleBtn.classList.toggle("active", activeCompare);
      if (activeCompare) {
        setPos(50);
        applyUrls();
        layer.classList.remove("hidden");
      } else {
        layer.classList.add("hidden");
      }
    };
  }

  window.NasCompare060 = {
    setup: setupForGroup,
    close: closeCompare
  };
})();
