import { capturePhoto, imageUrl } from "./assets/camera.js";
import { attachPhotograph, composerAvailable, installCameraMenu, waitForPaperclipClose } from "./assets/attachment.js";
import { openCaptureDialog } from "./assets/capture-dialog.js";
import { mountSettings } from "./assets/settings.js";

const TOOL_NAME = "camera_context_capture";
const errorText = error => error instanceof Error ? error.message : String(error);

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
  let settingsSave = Promise.resolve();
  const agentRequests = new Map();
  const setPreviewStop = stop => { previewStop = stop; };

  function notice(message) {
    if (ctx.signal.aborted) return;
    ctx.ui.openDialog({ title: "Camera Context", content(container) {
      container.append(node("h2", "text-sm uppercase tracking-widest text-foreground", "Camera Context"), node("p", "cc-notice font-prose text-sm", message));
    } }, { signal: ctx.signal });
  }

  async function takePhoto(profile, signal) {
    if (busy) throw new Error("Another camera capture is in progress.");
    busy = true;
    try { previewStop?.(); return await capturePhoto(profile, AbortSignal.any([ctx.signal, signal])); }
    finally { busy = false; }
  }

  async function agentCapture(id) {
    if (typeof id !== "string" || agentRequests.has(id)) return;
    const controller = new AbortController();
    agentRequests.set(id, controller);
    let claim;
    try {
      claim = await ctx.call("claim-capture", { id });
      if (!claim || controller.signal.aborted || ctx.signal.aborted) return;
      const image = await takePhoto(claim.profile, controller.signal);
      if (controller.signal.aborted || ctx.signal.aborted) return;
      await ctx.call("complete-capture", { id, token: claim.token, image });
    } catch (error) {
      if (claim && !controller.signal.aborted && !ctx.signal.aborted) {
        await ctx.call("complete-capture", { id, token: claim.token, error: errorText(error) }).catch(() => {});
      }
    } finally { agentRequests.delete(id); }
  }

  async function finishPhoto(origin, image, profileName) {
    if (ctx.signal.aborted) return;
    const archived = ctx.call("record-photo", { image, profileName }).catch(error => ({ warning: errorText(error) }));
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

  async function openFromMenu(origin) {
    if (opening || captureDialog || ctx.signal.aborted) return;
    opening = true;
    try {
      if (!await waitForPaperclipClose(origin, ctx.signal)) return;
      if (busy) { notice("Another camera capture is in progress."); return; }
      await settingsSave;
      const { settings } = await ctx.call("get-settings");
      if (ctx.signal.aborted || !composerAvailable(origin)) return;
      origin.pathname = ctx.app.pathname?.();
      previewStop?.();
      origin.anchor.focus();
      captureDialog = openCaptureDialog(ctx, settings, {
        onPhoto: (image, name) => finishPhoto(origin, image, name),
        onClosed: () => { captureDialog = undefined; }, setPreviewStop,
      });
    } catch (error) { notice(errorText(error)); }
    finally { opening = false; }
  }

  ctx.onNotification(event => {
    if (event.topic === "capture-requested") void agentCapture(event.data?.id);
    if (event.topic === "capture-cancelled") agentRequests.get(event.data?.id)?.abort();
  });
  ctx.registerSettings(async (container, signal) => {
    await settingsSave;
    if (!signal.aborted) return mountSettings(container, signal, ctx, { setPreviewStop, trackSave: task => { settingsSave = task; } });
  });
  const removeMenu = installCameraMenu({ signal: ctx.signal, onOpen: origin => { void openFromMenu(origin); } });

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
    removeMenu(); captureDialog?.dispose(); previewStop?.();
    for (const controller of agentRequests.values()) controller.abort();
    agentRequests.clear();
  });
}
