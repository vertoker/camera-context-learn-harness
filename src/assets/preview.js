import { openProfileCamera, photographCamera } from "./camera.js";
import { createPreviewRenderer } from "./preview-renderer.js";

const icon = path => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
export const previewIcon = icon('<rect x="2" y="6" width="14" height="12" rx="2"/><path d="m16 10 6-3v10l-6-3"/>');
const expandIcon = icon('<path d="M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5"/>');
const shrinkIcon = icon('<path d="M3 8h5V3m13 5h-5V3M8 21v-5H3m13 5v-5h5"/>');
export const previewButtonProps = { iconOnly: true, variant: "outline", size: "icon-sm" };

export function mountFullscreen(ctx, slot, viewport, signal) {
  let overlay;
  slot.classList.add("cc-icon-toggle");
  function update() {
    const expanded = !!overlay;
    const label = expanded ? "Exit full screen" : "Full screen";
    viewport.toggleAttribute("data-fullscreen", expanded);
    slot.toggleAttribute("data-active", expanded);
    button.update({ label, title: label, icon: expanded ? shrinkIcon : expandIcon });
  }
  function restore() {
    overlay.before(viewport);
    overlay.close();
    overlay.remove();
    overlay = undefined;
    if (!signal.aborted) {
      update();
      slot.querySelector("button")?.focus({ preventScroll: true });
    }
  }
  const button = ctx.ui.mountButton(slot, {
    ...previewButtonProps, label: "Full screen", title: "Full screen", icon: expandIcon,
    onClick: () => {
      if (overlay) { restore(); return; }
      if (signal.aborted || !viewport.isConnected) return;
      // Keep the portal inside the host's settings/capture dialog so its focus
      // owner stays intact. The top layer also escapes scroll and CSS containment.
      overlay = document.createElement("dialog");
      overlay.className = "cc-fullscreen-dialog";
      overlay.setAttribute("aria-label", "Full screen camera");
      overlay.addEventListener("keydown", event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) restore();
        } else if (event.key === "Tab" && !event.ctrlKey && !event.metaKey && !event.altKey) {
          // LearnHarness handles Tab itself; keep this top-layer dialog's
          // controls reachable while the rest of the settings modal is inert.
          event.preventDefault();
          event.stopPropagation();
          const buttons = [...overlay.querySelectorAll("button:not(:disabled)")].filter(button => button.getClientRects().length);
          const current = buttons.indexOf(document.activeElement);
          const next = current < 0 ? (event.shiftKey ? buttons.length - 1 : 0) :
            (current + (event.shiftKey ? -1 : 1) + buttons.length) % buttons.length;
          buttons[next]?.focus({ preventScroll: true });
        }
      });
      overlay.addEventListener("cancel", event => { event.preventDefault(); restore(); });
      viewport.before(overlay);
      overlay.append(viewport);
      overlay.showModal();
      update();
      slot.querySelector("button")?.focus({ preventScroll: true });
    },
  }, { signal });
  signal.addEventListener("abort", () => { if (overlay) restore(); }, { once: true });
}

/** A camera can be opened before a preview mounts and transferred to it once. */
export function preparePreviewCamera(profile, signal, ctx) {
  const controller = new AbortController();
  const scope = AbortSignal.any([signal, controller.signal]);
  const timeout = setTimeout(() => controller.abort(new Error("Camera preview timed out.")), 19000);
  const promise = (async () => {
    try {
      const camera = await openProfileCamera(profile, scope, ctx, 1280);
      return { camera, readyAt: performance.now() + 900 };
    } finally { clearTimeout(timeout); }
  })();
  // A speculative open may fail before the user chooses Camera.
  void promise.catch(() => {});
  return { promise, abort: () => controller.abort() };
}

/** Shared live viewport used by settings and the capture dialog. */
export function createPreview({ canvas, placeholder, detail, viewport, signal, ctx, onState = () => {} }) {
  let controller;
  let connection;
  let active;
  let profile;
  let renderer;
  let cancelFrame;
  let statsTimer;
  let ready = false;
  let error = "";
  const previewEdge = () => viewport.hasAttribute("data-fullscreen") ?
    Math.min(3840, Math.max(960, Math.ceil(Math.max(canvas.parentElement.clientWidth, canvas.parentElement.clientHeight) * devicePixelRatio))) : 960;

  function publish() {
    onState({ active, opening: !!controller && !active, ready, error });
  }

  function stop(message = "") {
    controller?.abort();
    controller = undefined;
    connection?.abort();
    connection = undefined;
    active?.close();
    active = undefined;
    cancelFrame?.();
    cancelFrame = undefined;
    clearInterval(statsTimer);
    ready = false;
    error = "";
    canvas.hidden = true;
    canvas.width = canvas.height = 1;
    renderer?.clear();
    placeholder.hidden = false;
    placeholder.textContent = message;
    detail.textContent = "";
    publish();
  }

  async function start(next, prepared) {
    stop();
    if (signal.aborted) { prepared?.abort(); return; }
    profile = next;
    const request = new AbortController();
    controller = request;
    const scope = AbortSignal.any([signal, request.signal]);
    placeholder.textContent = "Opening camera…";
    publish();
    try {
      let opened;
      if (prepared) {
        connection = prepared;
        opened = await prepared.promise.catch(() => undefined);
      }
      if (scope.aborted || controller !== request) return;
      if (!opened?.camera.live) {
        prepared?.abort();
        connection = preparePreviewCamera(next, scope, ctx);
        opened = await connection.promise;
      }
      const { camera, readyAt } = opened;
      if (scope.aborted || controller !== request) { camera.close(); return; }
      active = camera;
      let previous, rendered = 0, fps, sample = performance.now();
      function reportSize() {
        if (!camera.size || !rendered && fps === undefined) return;
        const [width, height] = camera.size;
        const sideways = profile.rotation === 90 || profile.rotation === 270;
        const size = sideways ? `${height} x ${width}` : `${width} x ${height}`;
        const feedback = `${size} · ${fps ?? "–"} FPS`;
        if (detail.textContent !== feedback) detail.textContent = feedback;
      }
      function schedule() {
        if (camera.video?.requestVideoFrameCallback) {
          const id = camera.video.requestVideoFrameCallback(frame);
          cancelFrame = () => camera.video.cancelVideoFrameCallback(id);
        } else {
          const id = requestAnimationFrame(frame);
          cancelFrame = () => cancelAnimationFrame(id);
        }
      }
      function frame() {
        if (scope.aborted || active !== camera) return;
        if (!camera.live) { fail(camera.error?.message || "Camera disconnected."); return; }
        const source = camera.frame;
        // The Windows reader replaces the image for each decoded frame. Never run the effects twice on it.
        if (source && (camera.video || source !== previous)) {
          try {
            renderer ??= createPreviewRenderer(canvas);
            renderer.draw(source, profile, previewEdge());
          }
          catch (cause) { fail(cause.message || String(cause)); return; }
          previous = source;
          rendered++;
          canvas.hidden = false;
          placeholder.hidden = true;
          reportSize();
          if (!ready && performance.now() >= readyAt) { ready = true; publish(); }
        }
        schedule();
      }
      camera.track?.addEventListener("ended", () => {
        if (active === camera) fail("Camera disconnected.");
      }, { signal: scope });
      statsTimer = setInterval(() => {
        const now = performance.now();
        fps = Math.round(rendered * 1000 / (now - sample));
        rendered = 0;
        sample = now;
        if (!canvas.hidden) reportSize();
      }, 1000);
      publish();
      schedule();
      return camera;
    } catch (cause) {
      if (controller === request && !signal.aborted) fail(cause.message || String(cause));
    }
  }

  function fail(message) {
    stop(message);
    error = message;
    publish();
  }

  signal.addEventListener("abort", () => stop(), { once: true });
  return {
    start, stop,
    get active() { return active; },
    get ready() { return ready; },
    get opening() { return !!controller && !active; },
    async capture(options) {
      if (!ready || !active?.live || !active.frame) throw new Error("Wait for the camera preview to become ready.");
      return photographCamera(active, profile, options);
    },
  };
}
