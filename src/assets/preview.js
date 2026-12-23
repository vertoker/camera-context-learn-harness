import { drawFrame, openCamera, photograph } from "./camera.js";

/** Shared live viewport used by settings and the capture dialog. */
export function createPreview({ canvas, placeholder, detail, signal, onState = () => {} }) {
  let controller;
  let active;
  let profile;
  let animation;
  let ready = false;
  let error = "";

  function publish() {
    onState({ active, opening: !!controller && !active, ready, error });
  }

  function stop(message = "") {
    controller?.abort();
    controller = undefined;
    active?.close();
    active = undefined;
    cancelAnimationFrame(animation);
    ready = false;
    error = "";
    canvas.hidden = true;
    canvas.width = canvas.height = 1;
    placeholder.hidden = false;
    placeholder.textContent = message;
    detail.textContent = "";
    publish();
  }

  async function start(next, { allowUnselected = false } = {}) {
    stop();
    if (signal.aborted) return;
    if (!next.deviceId && !allowUnselected) { stop("Select a video source to preview this camera."); return; }
    profile = next;
    const request = new AbortController();
    controller = request;
    const scope = AbortSignal.any([signal, request.signal]);
    const timeout = setTimeout(() => request.abort(new Error("Camera preview timed out.")), 19000);
    placeholder.textContent = "Opening camera…";
    publish();
    try {
      const camera = await openCamera(next, scope, { allowUnselected });
      if (scope.aborted || controller !== request) { camera.close(); return; }
      active = camera;
      const opened = performance.now();
      const frame = () => {
        if (scope.aborted || active !== camera) return;
        if (camera.track.readyState !== "live") { fail("Camera disconnected."); return; }
        if (camera.video.videoWidth && camera.video.readyState >= 2) {
          try { drawFrame(canvas, camera.video, profile, 960); }
          catch (cause) { fail(cause.message || String(cause)); return; }
          canvas.hidden = false;
          placeholder.hidden = true;
          detail.textContent = `${camera.video.videoWidth} × ${camera.video.videoHeight}`;
          if (!ready && performance.now() - opened >= 900) { ready = true; publish(); }
        }
        animation = requestAnimationFrame(frame);
      };
      publish();
      frame();
      return camera;
    } catch (cause) {
      if (controller === request && !signal.aborted) fail(cause.message || String(cause));
    } finally { clearTimeout(timeout); }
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
    capture() {
      if (!ready || !active) throw new Error("Wait for the camera preview to become ready.");
      return photograph(active.video, profile);
    },
  };
}
