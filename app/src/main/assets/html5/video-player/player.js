(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const body = document.body;
  const seek = $("seek");
  const panel = $("panel");
  let state = {};
  let timer;
  let previousTap;
  let feedbackTimer;
  let scrubbing = false;
  let drag;
  let viewportHeight = -1;
  const syncViewport = () => {
    if (state.inPip) return;
    const height = window.innerHeight;
    // A WebView can report a visible viewport before resolving CSS viewport units.
    if (height > 0 && height !== viewportHeight) {
      viewportHeight = height;
      document.documentElement.style.setProperty("--player-width", window.innerWidth + "px");
      document.documentElement.style.setProperty("--player-height", height + "px");
    }
  };
  window.addEventListener("resize", syncViewport);
  syncViewport();
  window.syncNativeViewport = (width, height) => {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return;
    document.documentElement.style.setProperty("--player-width", width + "px");
    document.documentElement.style.setProperty("--player-height", height + "px");
  };
  const send = (name, value = 0) => window.Player?.command(name, Number(value));
  const time = ms => {
    const s = Math.max(0, Math.floor(ms / 1000));
    const pad = n => String(n).padStart(2, "0");
    return s >= 3600 ? Math.floor(s / 3600) + ":" + pad(Math.floor(s / 60) % 60) + ":" + pad(s % 60)
      : Math.floor(s / 60) + ":" + pad(s % 60);
  };
  const reveal = () => {
    body.classList.remove("quiet");
    clearTimeout(timer);
    if (state.inPip) return;
    if (state.playing && !state.buffering && panel.hidden && !scrubbing && !drag) {
      timer = setTimeout(() => body.classList.add("quiet"), 3600);
    }
  };
  const announce = text => {
    $("feedback").textContent = text;
    $("feedback").hidden = false;
    clearTimeout(feedbackTimer);
    feedbackTimer = setTimeout(() => { $("feedback").hidden = true; }, 1000);
  };
  const setProgress = value => {
    seek.value = value;
    seek.style.setProperty("--progress", (value / 10) + "%");
  };
  const closePanel = () => { panel.hidden = true; reveal(); };

  window.syncPlayer = next => {
    syncViewport();
    const changed = ["playing","buffering","failed","floating","inPip"].some(key => next[key] !== state[key]);
    if (next.floating !== state.floating) panel.hidden = true;
    state = next;
    body.classList.toggle("floating", !!state.floating);
    body.classList.toggle("pip", !!state.inPip);
    $("title").textContent = state.title || "";
    $("size").innerHTML = window.phosphorSvg(state.floating ? "arrows-in" : "arrows-out");
    const sizeLabel = state.floating ? "Mở rộng video" : "Thu nhỏ trong app";
    $("size").hidden = !!state.inPip;
    $("size").setAttribute("aria-label", sizeLabel);
    $("size").title = sizeLabel;
    $("pip").hidden = !state.pip || !!state.inPip;
    $("options").innerHTML = window.phosphorSvg(state.floating ? "repeat" : "dots-three");
    const optionsLabel = state.floating ? "Lặp video" : "Tùy chọn phát";
    $("options").setAttribute("aria-label", optionsLabel);
    $("options").title = optionsLabel;
    $("options").classList.toggle("loop-active", !!state.loopActive);
    const muteLabel = state.muted ? "Bật tiếng" : "Tắt tiếng";
    $("mute").setAttribute("aria-label", muteLabel);
    $("mute").setAttribute("aria-pressed", String(!!state.muted));
    $("mute").title = muteLabel;
    $("mute").innerHTML = window.phosphorSvg(state.muted ? "speaker-slash" : "speaker-high");
    $("loading").hidden = !state.buffering || state.failed;
    $("error").hidden = !state.failed;
    $("play").classList.toggle("playing", !!state.playing);
    $("play").setAttribute("aria-label", state.playing ? "Tạm dừng" : "Phát");
    $("play").innerHTML = window.phosphorSvg(state.playing ? "pause" : "play");
    seek.disabled = $("back").disabled = $("forward").disabled = !state.seekable;
    if (!scrubbing) {
      setProgress(state.duration ? Math.round(1000 * state.position / state.duration) : 0);
      $("elapsed").textContent = time(state.position || 0);
    }
    $("duration").textContent = time(state.duration || 0);
    if (changed) reveal();
  };

  window.showPlayerPanel = (kind, items) => {
    $("panel-title").textContent = kind === "tracks" ? "Âm thanh và phụ đề" : kind === "repeat" ? "Lặp phát" : "Tùy chọn phát";
    panel.dataset.kind = kind;
    const host = $("panel-items");
    host.replaceChildren();
    let group = "";
    for (const item of items) {
      if (item.group && item.group !== group) {
        group = item.group;
        const title = document.createElement("h2");
        title.textContent = group;
        host.append(title);
      }
      const button = document.createElement("button");
      button.textContent = item.label;
      button.dataset.command = item.action;
      button.disabled = !!item.disabled;
      if (item.active) button.setAttribute("aria-pressed", "true");
      button.addEventListener("click", () => {
        send(item.action, item.value);
        if (!item.keepOpen) closePanel();
      });
      host.append(button);
    }
    if (!items.length) {
      const empty = document.createElement("p");
      empty.textContent = "Video này không có lựa chọn âm thanh hoặc phụ đề.";
      host.append(empty);
    }
    panel.hidden = false;
    reveal();
  };
  $("panel-close").addEventListener("click", closePanel);
  document.querySelectorAll("[data-action]").forEach(button => {
    button.addEventListener("click", () => {
      const action = button.dataset.action;
      send(action === "options" && state.floating ? "repeat" : action);
      if (action === "back" || action === "forward") announce(action === "back" ? "−10 giây" : "+10 giây");
      reveal();
    });
  });
  seek.addEventListener("input", () => {
    scrubbing = true;
    setProgress(Number(seek.value));
    $("elapsed").textContent = time((state.duration || 0) * Number(seek.value) / 1000);
    reveal();
  });
  seek.addEventListener("change", () => {
    send("seek", seek.value);
    scrubbing = false;
    reveal();
  });
  seek.addEventListener("pointercancel", () => { scrubbing = false; reveal(); });
  $("gesture").addEventListener("click", event => {
    if (!panel.hidden) {
      previousTap = undefined;
      closePanel();
      return;
    }
    reveal();
    const now = performance.now();
    const forward = event.clientX > innerWidth / 2;
    if (previousTap && now - previousTap.time <= 250 && previousTap.forward === forward) {
      previousTap = undefined;
      if (state.seekable) {
        send(forward ? "forward" : "back");
        announce(forward ? "+10 giây" : "−10 giây");
      }
    } else {
      previousTap = {time: now, forward};
    }
  });
  const handle = $("handle");
  handle.addEventListener("pointerdown", event => {
    if (!state.floating) return;
    handle.setPointerCapture(event.pointerId);
    drag = {x: event.screenX, y: event.screenY};
    window.Player?.startDrag();
    reveal();
  });
  handle.addEventListener("pointermove", event => {
    if (drag) window.Player?.drag(event.screenX - drag.x, event.screenY - drag.y);
  });
  for (const name of ["pointerup", "pointercancel", "lostpointercapture"]) {
    handle.addEventListener(name, () => { if (drag) { drag = undefined; reveal(); } });
  }
  window.Player?.ready();
})();
