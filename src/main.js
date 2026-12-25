import { capturePhoto, imageUrl, isSystemCameraId } from "./assets/camera.js";
import { attachPhotograph, composerAvailable, installCameraMenu, waitForPaperclipClose } from "./assets/attachment.js";
import { openCaptureDialog } from "./assets/capture-dialog.js";
import { preparePreviewCamera } from "./assets/preview.js";
import { mountSettings } from "./assets/settings.js";

const TOOL_NAME = "camera_context_capture";
const errorText = error => error instanceof Error ? error.message : String(error);
const PNG_CHUNK_BYTES = 3 * 1024 * 1024;

function base64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

function node(tag, className = "", text = "") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

export function activate(ctx) {
  let previewStop;
  let busy = false;
  let opening = false;
  let captureDialog;
  let warmup;
  let settingsSave = Promise.resolve();
  const agentRequests = new Map();
  const setPreviewStop = stop => {
    previewStop = stop;
    return () => { if (previewStop === stop) previewStop = undefined; };
  };

  function notice(message) {
    if (ctx.signal.aborted) return;
    ctx.ui.openDialog({ title: "Camera Context", content(container) {
      container.append(node("h2", "text-sm uppercase tracking-widest text-foreground", "Camera Context"), node("p", "cc-notice font-prose text-sm", message));
    } }, { signal: ctx.signal });
  }

  async function takePhoto(profile, signal, png) {
    if (busy) throw new Error("Another camera capture is in progress.");
    busy = true;
    try {
      cancelWarmup();
      previewStop?.();
      return await capturePhoto(profile, AbortSignal.any([ctx.signal, signal]), ctx, { png });
    }
    finally { busy = false; }
  }

  async function uploadPng(png, signal) {
    const blob = await png?.catch(() => undefined);
    if (!blob?.size || signal.aborted) return;
    const id = crypto.randomUUID();
    try {
      for (let offset = 0; offset < blob.size; offset += PNG_CHUNK_BYTES) {
        const data = await base64(blob.slice(offset, offset + PNG_CHUNK_BYTES, blob.type));
        if (signal.aborted) throw signal.reason;
        await ctx.call("upload-photo-png", { id, index: offset / PNG_CHUNK_BYTES, data });
      }
      return id;
    } catch {
      void ctx.call("discard-photo-png", { id }).catch(() => {});
      // Completion still delivers the JPEG; the backend reports an archive warning.
    }
  }

  async function agentCapture(id) {
    if (typeof id !== "string" || agentRequests.has(id)) return;
    const controller = new AbortController();
    agentRequests.set(id, controller);
    let claim;
    try {
      claim = await ctx.call("claim-capture", { id });
      if (!claim || controller.signal.aborted || ctx.signal.aborted) return;
      const signal = AbortSignal.any([controller.signal, ctx.signal]);
      const { image, archivePng } = await takePhoto(claim.profile, signal, claim.png);
      const pngUploadId = await uploadPng(archivePng, signal);
      if (signal.aborted) {
        if (pngUploadId) void ctx.call("discard-photo-png", { id: pngUploadId }).catch(() => {});
        return;
      }
      await ctx.call("complete-capture", { id, token: claim.token, image, pngUploadId });
    } catch (error) {
      if (claim && !controller.signal.aborted && !ctx.signal.aborted) {
        await ctx.call("complete-capture", { id, token: claim.token, error: errorText(error) }).catch(() => {});
      }
    } finally { agentRequests.delete(id); }
  }

  async function finishPhoto(origin, { image, archivePng }, profileName) {
    if (ctx.signal.aborted) return;
    const archived = uploadPng(archivePng, ctx.signal)
      .then(pngUploadId => ctx.call("record-photo", { image, profileName, pngUploadId }))
      .catch(error => ({ warning: errorText(error) }));
    try {
      // The native modal must release its interaction layer before clipboard paste.
      for (let attempt = 0; attempt < 30; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 25));
        if (ctx.signal.aborted) return;
        if (composerAvailable(origin) && !document.querySelector(".cc-capture-dialog")) break;
      }
      if (origin.pathname !== ctx.app.pathname?.()) throw new Error("The original learning session is no longer open.");
      await attachPhotograph(origin, image, ctx.signal);
      const result = await archived;
      if (result.warning) notice(result.warning);
    } catch (error) {
      const result = await archived;
      notice(`${errorText(error)}${result.warning ? ` ${result.warning}` : ""}`);
    }
  }

  async function loadSettings() {
    await settingsSave;
    return (await ctx.call("get-settings")).settings;
  }

  function cancelWarmup(entry = warmup) {
    if (!entry || warmup !== entry) return;
    warmup = undefined;
    clearTimeout(entry.timer);
    entry.camera?.abort();
  }

  function beginWarmup(origin) {
    if (busy || opening || captureDialog || previewStop || ctx.signal.aborted) return;
    cancelWarmup();
    const entry = { origin, settings: loadSettings() };
    warmup = entry;
    entry.timer = setTimeout(() => cancelWarmup(entry), 10000);
    void entry.settings.then(settings => {
      if (warmup !== entry || ctx.signal.aborted || !settings.warmupEnabled) return;
      const profile = settings.profiles.find(profile => profile.id === settings.primaryId);
      if (isSystemCameraId(profile?.deviceId)) entry.camera = preparePreviewCamera(profile, ctx.signal, ctx);
    }).catch(() => {});
  }

  async function openFromMenu(origin) {
    if (opening || captureDialog || ctx.signal.aborted) return;
    opening = true;
    const entry = warmup?.origin === origin ? warmup : undefined;
    if (entry) {
      entry.selected = true;
      clearTimeout(entry.timer);
    }
    try {
      if (!await waitForPaperclipClose(origin, ctx.signal)) return;
      const settings = await (entry?.settings ?? loadSettings());
      if (busy) { notice("Another camera capture is in progress."); return; }
      if (ctx.signal.aborted || !composerAvailable(origin)) return;
      origin.pathname = ctx.app.pathname?.();
      previewStop?.();
      origin.anchor.focus();
      captureDialog = openCaptureDialog(ctx, settings, {
        onPhoto: (image, name) => finishPhoto(origin, image, name),
        warmCamera: entry && warmup === entry ? entry.camera : undefined,
        onClosed: () => { captureDialog = undefined; }, setPreviewStop,
      });
      if (warmup === entry) warmup = undefined;
    } catch (error) { notice(errorText(error)); }
    finally {
      if (entry) cancelWarmup(entry);
      opening = false;
    }
  }

  ctx.onNotification(event => {
    if (event.topic === "capture-requested") void agentCapture(event.data?.id);
    if (event.topic === "capture-cancelled") agentRequests.get(event.data?.id)?.abort();
  });
  ctx.registerSettings(async (container, signal) => {
    cancelWarmup();
    await settingsSave;
    if (!signal.aborted) return mountSettings(container, signal, ctx, { setPreviewStop, trackSave: task => { settingsSave = task; } });
  });
  const removeMenu = installCameraMenu({
    signal: ctx.signal,
    onMenuOpen: beginWarmup,
    onMenuClose: origin => { if (warmup?.origin === origin && !warmup.selected) cancelWarmup(); },
    onOpen: origin => { void openFromMenu(origin); },
  });

  ctx.registerToolRenderer({ toolName: TOOL_NAME, mount(container, tool) {
    const card = node("div", "cc-tool-card");
    if (tool.state === "output-error" || tool.result?.isError) {
      card.append(node("p", "text-xs text-destructive", tool.errorText || tool.result?.content?.find(part => part.type === "text")?.text || "Camera capture failed."));
    } else if (tool.state === "output-available") {
      const name = typeof tool.output?.profileName === "string" ? tool.output.profileName : "Camera";
      card.append(node("p", "text-xs text-muted-foreground", name));
      for (const part of tool.result?.content ?? []) {
        if (part.type !== "image" || part.mimeType !== "image/jpeg") continue;
        const image = node("img"); image.src = imageUrl(part); image.alt = `Photograph from ${name}`; card.append(image);
      }
      if (tool.output?.warning) card.append(node("p", "text-xs text-destructive", String(tool.output.warning)));
    } else card.append(node("p", "text-xs text-muted-foreground", "Taking a photograph…"));
    container.append(card);
    return () => card.remove();
  } });

  ctx.cleanup(() => {
    removeMenu(); cancelWarmup(); captureDialog?.dispose(); previewStop?.();
    for (const controller of agentRequests.values()) controller.abort();
    agentRequests.clear();
  });
}
