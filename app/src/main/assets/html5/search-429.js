/* Lucian UX/UI Prompt #429 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#429 */
(function () {
  "use strict";

  var inputIds = ["searchInput", "fileSearchInput"];
  var optionIcons = {
    file: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/></svg>',
    search: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/></svg>'
  };
  var instances = [];

  function textOf(node) {
    return (node && node.textContent || "").replace(/\s+/g, " ").trim();
  }

  function currentFiles() {
    var nodes = document.querySelectorAll("#filesContainer .f-name, #filesContainer .list-title, #storageLargest .file-name");
    var seen = Object.create(null);
    var files = [];
    Array.prototype.forEach.call(nodes, function (node) {
      var name = textOf(node);
      var key = name.toLocaleLowerCase();
      if (!name || seen[key]) return;
      seen[key] = true;
      var row = node.closest("[data-fidx], .file-row");
      var meta = row && row.querySelector(".f-meta, .list-sub, .file-size");
      files.push({ name: name, meta: textOf(meta) || "Tệp NAS" });
    });
    return files;
  }

  function makeHighlighted(label, query) {
    var fragment = document.createDocumentFragment();
    var lower = label.toLocaleLowerCase();
    var needle = query.toLocaleLowerCase();
    var start = needle ? lower.indexOf(needle) : -1;
    if (start < 0) {
      fragment.appendChild(document.createTextNode(label));
      return fragment;
    }
    fragment.appendChild(document.createTextNode(label.slice(0, start)));
    var mark = document.createElement("mark");
    mark.textContent = label.slice(start, start + query.length);
    fragment.appendChild(mark);
    fragment.appendChild(document.createTextNode(label.slice(start + query.length)));
    return fragment;
  }

  function bind(input, index) {
    if (!input) return;
    var root = input.closest(".search-wrap");
    if (!root) return;
    root.classList.add("u429");
    input.classList.add("u429-input");
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-expanded", "false");
    input.setAttribute("autocomplete", "off");
    input.setAttribute("spellcheck", "false");

    var uid = "u429-" + input.id;
    var hint = document.createElement("kbd");
    hint.className = "u429-kbd";
    hint.setAttribute("aria-hidden", "true");
    hint.textContent = "⌘";
    hint.title = "Mở bảng lệnh nhanh";
    root.insertBefore(hint, input.nextSibling);

    var panel = document.createElement("div");
    panel.className = "u429-dd";
    panel.id = uid + "-panel";
    panel.setAttribute("role", "listbox");
    panel.setAttribute("aria-label", "Gợi ý tìm kiếm");
    var list = document.createElement("div");
    list.className = "u429-list";
    var pill = document.createElement("i");
    pill.className = "u429-pill";
    pill.setAttribute("aria-hidden", "true");
    list.appendChild(pill);
    panel.appendChild(list);
    root.appendChild(panel);

    var live = document.createElement("span");
    live.className = "u429-live";
    live.setAttribute("role", "status");
    root.appendChild(live);
    input.setAttribute("aria-controls", list.id || (list.id = uid + "-list"));

    var entries = [];
    var active = -1;
    var suppressRender = false;

    function syncBounds() {
      var vp = window.visualViewport;
      var vh = (vp && vp.height) || window.innerHeight || 640;
      var rect = root.getBoundingClientRect();
      var avail = Math.max(132, Math.min(240, Math.floor(vh - rect.bottom - 12)));
      panel.style.setProperty("--u429-max-h", avail + "px");
    }

    function close() {
      root.classList.remove("is-open", "has-active");
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      active = -1;
    }

    function paint(animate) {
      Array.prototype.forEach.call(list.querySelectorAll('[role="option"]'), function (option, i) {
        option.setAttribute("aria-selected", i === active ? "true" : "false");
      });
      root.classList.toggle("has-active", active >= 0);
      pill.style.transition = animate ? "none" : "";
      pill.style.setProperty("--u429-pill-y", (Math.max(0, active) * 46) + "px");
      if (animate) {
        void pill.offsetWidth;
        pill.style.transition = "";
      }
      if (active >= 0) input.setAttribute("aria-activedescendant", uid + "-option-" + active);
      else input.removeAttribute("aria-activedescendant");
    }

    function matches(query) {
      var q = query.toLocaleLowerCase();
      return currentFiles().filter(function (file) {
        return file.name.toLocaleLowerCase().indexOf(q) >= 0;
      }).sort(function (a, b) {
        return (a.name.toLocaleLowerCase().indexOf(q) === 0 ? 0 : 1) -
          (b.name.toLocaleLowerCase().indexOf(q) === 0 ? 0 : 1);
      }).slice(0, 4);
    }

    function render() {
      if (suppressRender) return;
      var query = input.value.trim();
      if (!query) {
        entries = [];
        close();
        return;
      }

      entries = matches(query).map(function (file) {
        return { value: file.name, label: file.name, meta: file.meta, kind: "file" };
      });
      if (!entries.length) {
        entries.push({ value: query, label: "Tìm trên NAS: “" + query + "”", meta: "Nhấn Enter để tìm", kind: "search" });
      }

      list.querySelectorAll('[role="option"], .u429-empty').forEach(function (node) { node.remove(); });
      entries.forEach(function (entry, i) {
        var option = document.createElement("div");
        option.className = "u429-option";
        option.id = uid + "-option-" + i;
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        option.style.setProperty("--u429-i", String(i));

        var icon = document.createElement("span");
        icon.className = "u429-ic";
        icon.setAttribute("aria-hidden", "true");
        icon.innerHTML = optionIcons[entry.kind];
        var label = document.createElement("span");
        label.className = "u429-label";
        label.appendChild(makeHighlighted(entry.label, query));
        var meta = document.createElement("span");
        meta.className = "u429-meta";
        meta.textContent = entry.meta;
        var enter = document.createElement("span");
        enter.className = "u429-enter";
        enter.setAttribute("aria-hidden", "true");
        enter.textContent = "↵";
        option.appendChild(icon);
        option.appendChild(label);
        option.appendChild(meta);
        option.appendChild(enter);
        list.appendChild(option);
      });

      active = -1;
      syncBounds();
      root.classList.add("is-open");
      input.setAttribute("aria-expanded", "true");
      paint(true);
      document.dispatchEvent(new CustomEvent("nas:search-autocomplete:visibility"));
      live.textContent = entries.length === 1 && entries[0].kind === "search"
        ? "Không có tệp khớp trong danh sách hiện tại. Có thể tìm toàn NAS."
        : entries.length + " gợi ý";
    }

    function submitGlobalSearch() {
      if (submitButton) submitButton.click();
      else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    }

    function choose(index) {
      var entry = entries[index];
      if (!entry) return;
      suppressRender = true;
      input.value = entry.value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      suppressRender = false;
      close();
      document.dispatchEvent(new CustomEvent("nas:search-autocomplete:visibility"));
      input.focus({ preventScroll: true });
      live.textContent = entry.value;
      if (entry.kind === "search") submitGlobalSearch();
    }

    input.addEventListener("input", render);
    input.addEventListener("focus", render);
    var submitButton = root.querySelector("#searchBtn");
    if (submitButton) submitButton.addEventListener("click", function () {
      close();
      document.dispatchEvent(new CustomEvent("nas:search-autocomplete:visibility"));
    });
    input.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && event.isComposing) return;
      var open = root.classList.contains("is-open");
      if ((event.key === "ArrowDown" || event.key === "ArrowUp") && entries.length) {
        event.preventDefault();
        if (!open) render();
        if (active < 0) {
          active = event.key === "ArrowDown" ? 0 : entries.length - 1;
        } else {
          active = (active + (event.key === "ArrowDown" ? 1 : -1) + entries.length) % entries.length;
        }
        paint(false);
      } else if (event.key === "Enter" && open && active >= 0) {
        event.preventDefault();
        event.stopImmediatePropagation();
        choose(active);
      } else if (event.key === "Enter" && open) {
        close();
        document.dispatchEvent(new CustomEvent("nas:search-autocomplete:visibility"));
      } else if (event.key === "Escape" && open) {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
        document.dispatchEvent(new CustomEvent("nas:search-autocomplete:visibility"));
      }
    });
    panel.addEventListener("pointermove", function (event) {
      var option = event.target.closest('[role="option"]');
      if (!option) return;
      var next = Array.prototype.indexOf.call(list.querySelectorAll('[role="option"]'), option);
      if (next >= 0 && next !== active) { active = next; paint(false); }
    });
    panel.addEventListener("pointerdown", function (event) {
      if (event.button !== 0 && event.pointerType === "mouse") return;
      var option = event.target.closest('[role="option"]');
      if (!option) return;
      event.preventDefault();
      choose(Array.prototype.indexOf.call(list.querySelectorAll('[role="option"]'), option));
    });
    root.addEventListener("focusout", function (event) {
      if (!event.relatedTarget || !root.contains(event.relatedTarget)) {
        close();
        document.dispatchEvent(new CustomEvent("nas:search-autocomplete:visibility"));
      }
    });

    instances.push({
      input: input,
      root: root,
      isOpen: function () { return root.classList.contains("is-open"); },
      close: close,
      syncBounds: syncBounds
    });
  }

  inputIds.forEach(function (id, index) { bind(document.getElementById(id), index); });

  function syncOpenBounds() {
    instances.forEach(function (item) { if (item.isOpen()) item.syncBounds(); });
  }
  window.addEventListener("resize", syncOpenBounds);
  if (window.visualViewport) window.visualViewport.addEventListener("resize", syncOpenBounds);

  window.NasSearchAutocomplete = {
    isOpen: function () {
      return instances.some(function (item) { return item.isOpen(); });
    },
    closeAll: function () {
      var closed = false;
      instances.forEach(function (item) {
        if (item.isOpen()) {
          item.close();
          closed = true;
        }
      });
      if (closed) document.dispatchEvent(new CustomEvent("nas:search-autocomplete:visibility"));
      return closed;
    }
  };
})();
