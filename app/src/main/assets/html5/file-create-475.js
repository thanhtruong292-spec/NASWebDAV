/* Lucian UX/UI Prompt #475 · MIT License (c) 2026 Seokwoooo · https://lucianlabs.dev/uxui-prompt/#475 */
(function () {
  var root = document.getElementById("fileCreatePopover");
  var shell = root.querySelector(".u475-sh");
  var trigger = root.querySelector(".u475-tg");
  var menu = root.querySelector(".u475-mn");

  function isOpen() { return trigger.getAttribute("aria-expanded") === "true"; }
  function mark(item) {
    menu.classList.toggle("is-hl", !!item);
    if (item) menu.style.setProperty("--u475-y", item.offsetTop + "px");
  }
  function setOpen(open, restoreFocus) {
    if (open === isOpen()) return false;
    if (restoreFocus) trigger.focus({ preventScroll: true });
    shell.classList.toggle("is-open", open);
    trigger.setAttribute("aria-expanded", String(open));
    menu.inert = !open;
    mark(null);
    root.dispatchEvent(new Event("nas:file-create:visibility", { bubbles: true }));
    return true;
  }

  trigger.addEventListener("click", function () { setOpen(!isOpen()); });
  root.addEventListener("focusout", function (event) {
    if (!root.contains(event.relatedTarget)) setOpen(false);
  });
  menu.addEventListener("focusin", function (event) { mark(event.target.closest(".u475-it")); });
  menu.addEventListener("pointerover", function (event) { mark(event.target.closest(".u475-it:not(:disabled)")); });
  menu.addEventListener("pointerleave", function () { mark(menu.contains(document.activeElement) ? document.activeElement : null); });
  menu.addEventListener("click", function (event) {
    if (event.target.closest(".u475-it:not(:disabled)") && isOpen()) setOpen(false, true);
  }, true);
  root.addEventListener("keydown", function (event) {
    var key = event.key;
    if (key === "Escape" && isOpen()) {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false, true);
      return;
    }
    if (event.target === trigger && (key === "Enter" || key === " ") && !isOpen()) {
      event.preventDefault();
      setOpen(true);
      menu.querySelector(".u475-it:not(:disabled)")?.focus({ preventScroll: true });
      return;
    }
    if (["ArrowDown", "ArrowUp", "Home", "End"].indexOf(key) < 0) return;
    if (!isOpen() && (key === "Home" || key === "End")) return;
    event.preventDefault();
    setOpen(true);
    var items = Array.from(menu.querySelectorAll(".u475-it:not(:disabled)"));
    if (!items.length) return;
    var index = items.indexOf(document.activeElement);
    if (key === "Home") index = 0;
    else if (key === "End" || (key === "ArrowUp" && index < 0)) index = items.length - 1;
    else index = (index + (key === "ArrowUp" ? -1 : 1) + items.length) % items.length;
    items[index].focus({ preventScroll: true });
  });
  document.addEventListener("pointerdown", function (event) {
    if (!root.contains(event.target)) setOpen(false);
  }, true);
  window.NasFileCreateMenu = {
    isOpen: isOpen,
    close: function (restoreFocus) { return setOpen(false, restoreFocus); }
  };
})();
