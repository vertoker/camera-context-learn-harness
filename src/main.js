import { capturePhoto, imageUrl } from "./assets/camera.js";
import { bindCaptureButton, createDrafts } from "./assets/drafts.js";
import { mountSettings } from "./assets/settings.js";

const TOOL_NAME = "camera_context_capture";
const errorText = error => error instanceof Error ? error.message : String(error);

function node(tag, className, text) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (text) element.textContent = text;
  return element;
}

function cameraIcon() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 24 24", width: "18", height: "18", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(key, value);
  const outline = document.createElementNS(svg.namespaceURI, "path");
  outline.setAttribute("d", "M3 7h3l2-3h8l2 3h3a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V8a1 1 0 0 1 1-1Z");
  const lens = document.createElementNS(svg.namespaceURI, "circle");
  for (const [key, value] of Object.entries({ cx: "12", cy: "13", r: "4" })) lens.setAttribute(key, value);
  svg.append(outline, lens);
  return svg;
}

export function activate(ctx) {
  let settings;
  let previewStop;
  let busy = false;
  const mounts = new Set();
  const agentRequests = new Map();
  const refreshMounts = () => { for (const update of mounts) update(); };
  const drafts = createDrafts(() => { ctx.refreshSubmissions(); refreshMounts(); });
  const updateSettings = next => { settings = next; refreshMounts(); };

  async function getSettings() {
    const result = await ctx.call("get-settings");
    if (!ctx.signal.aborted) updateSettings(result.settings);
    return result.settings;
  }
  void getSettings().catch(() => { /* An explicit capture or settings open will report the error. */ });

  async function takePhoto(profile, signal) {
    if (busy) throw new Error("Another camera capture is in progress.");
    busy = true;
    refreshMounts();
    try { previewStop?.(); return await capturePhoto(profile, AbortSignal.any([ctx.signal, signal])); }
    finally { busy = false; refreshMounts(); }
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

  ctx.onNotification(event => {
    if (event.topic === "settings-changed") void getSettings().catch(() => {});
    if (event.topic === "capture-requested") void agentCapture(event.data?.id);
    if (event.topic === "capture-cancelled") agentRequests.get(event.data?.id)?.abort();
  });
  ctx.onResync(() => { void getSettings().catch(() => {}); });
  ctx.registerSettings((container, signal) => mountSettings(container, signal, ctx, { onSaved: updateSettings, setPreviewStop: stop => { previewStop = stop; } }));
  ctx.registerSubmissionInterceptor(drafts.interceptor);

  ctx.registerTopBarItem({
    id: "capture", label: "Camera Context", sessions: ["teaching", "practice"], width: 82,
    mount(container, mount) {
      const { signal } = mount;
      const root = node("div", "cc-toolbar");
      const capture = node("button", "cc-icon-button");
      capture.type = "button";
      capture.setAttribute("aria-label", "Take photograph; hold or press Down Arrow to choose camera");
      capture.title = "Take photograph · Hold to choose camera";
      capture.append(cameraIcon());
      const attached = node("button", "cc-pending-button");
      attached.type = "button";
      attached.hidden = true;
      root.append(capture, attached);
      container.append(root);
      let menu;
      let popover;
      let galleryRefresh;

      const currentSession = () => {
        const context = mount.readContext();
        return context?.surface === "session" ? context : undefined;
      };
      const disposePopover = () => { popover?.dispose(); popover = undefined; galleryRefresh = undefined; };
      const update = () => {
        if (signal.aborted) return;
        const session = currentSession();
        capture.disabled = busy || !session;
        capture.classList.toggle("cc-capturing", busy);
        const photos = session ? drafts.list(session.sessionId) : [];
        attached.hidden = !photos.length;
        attached.replaceChildren();
        if (photos.length) {
          const thumbnail = node("img");
          thumbnail.src = imageUrl(photos.at(-1).image);
          thumbnail.alt = "";
          attached.append(thumbnail, node("span", "cc-pending-count", String(photos.length)));
          attached.setAttribute("aria-label", `${photos.length} photographs ready to attach`);
          attached.title = `${photos.length} photographs ready to attach`;
        }
        galleryRefresh?.();
      };
      mounts.add(update);
      update();

      function showNotice(message, offerSettings = false) {
        if (signal.aborted) return;
        disposePopover();
        popover = ctx.ui.openPopover(capture, { title: "Camera Context", content(content, scope) {
          const card = node("div", "cc-notice");
          card.append(node("p", "", message));
          if (offerSettings) {
            const button = node("button", "cc-button", "Camera settings");
            button.type = "button";
            button.addEventListener("click", () => { disposePopover(); ctx.app.openSettings(); }, { signal: scope });
            card.append(button);
          }
          content.append(card);
        } }, { signal });
      }

      async function manualCapture(profileId) {
        const context = currentSession();
        if (!context || signal.aborted) return;
        try {
          const config = settings ?? await getSettings();
          const profile = config.profiles.find(item => item.id === (profileId ?? config.primaryId));
          if (!profile) throw new Error("The selected camera profile was removed.");
          if (!profile.deviceId) { showNotice(`Choose a video source for ${profile.name}.`, true); return; }
          if (signal.aborted) return;
          disposePopover();
          const image = await takePhoto(structuredClone(profile), signal);
          if (signal.aborted) return;
          drafts.add(context.sessionId, image, profile.name);
          const result = await ctx.call("record-photo", { image, profileName: profile.name });
          if (result.warning) showNotice(result.warning);
        } catch (error) { if (!signal.aborted) showNotice(errorText(error), true); }
      }

      async function chooseCamera() {
        if (signal.aborted || busy) return;
        try {
          const config = settings ?? await getSettings();
          if (signal.aborted) return;
          disposePopover();
          menu?.dispose();
          menu = ctx.ui.openMenu(capture, { label: "Choose camera", items: config.profiles.map(p => ({
            key: p.id, label: p.name + (p.id === config.primaryId ? " (primary)" : ""),
            onSelect: () => { void manualCapture(p.id); },
          })) }, { signal });
        } catch (error) { showNotice(errorText(error)); }
      }

      bindCaptureButton(capture, () => { void manualCapture(); }, () => { void chooseCamera(); }, signal);

      attached.addEventListener("click", () => {
        const context = currentSession();
        if (!context) return;
        disposePopover();
        popover = ctx.ui.openPopover(attached, { title: "Photographs to attach", content(content, scope) {
          const gallery = node("div", "cc-gallery");
          content.append(gallery);
          const render = () => {
            if (scope.aborted) return;
            gallery.replaceChildren(node("h4", "", "Photographs to attach"));
            const photos = drafts.list(context.sessionId);
            if (!photos.length) gallery.append(node("p", "cc-muted", "No pending photographs."));
            for (const photo of photos) {
              const figure = node("figure", "cc-gallery-photo");
              const img = node("img");
              img.src = imageUrl(photo.image); img.alt = `Photograph from ${photo.profileName}`;
              const remove = node("button", "cc-button", "Remove");
              remove.type = "button";
              remove.addEventListener("click", () => drafts.remove(context.sessionId, photo.id), { signal: scope });
              figure.append(img, node("figcaption", "", photo.profileName), remove);
              gallery.append(figure);
            }
          };
          galleryRefresh = render;
          render();
          return () => { if (galleryRefresh === render) galleryRefresh = undefined; };
        } }, { signal });
      }, { signal });

      return () => { mounts.delete(update); menu?.dispose(); disposePopover(); root.remove(); };
    },
  });

  ctx.registerToolRenderer({ toolName: TOOL_NAME, mount(container, tool) {
    const card = node("div", "cc-tool-card");
    if (tool.state === "output-error" || tool.result?.isError) {
      card.append(node("p", "cc-error", tool.errorText || tool.result?.content?.find(part => part.type === "text")?.text || "Camera capture failed."));
    } else if (tool.state === "output-available") {
      const name = typeof tool.output?.profileName === "string" ? tool.output.profileName : "Camera";
      card.append(node("p", "cc-muted", name));
      for (const part of tool.result?.content ?? []) {
        if (part.type !== "image" || part.mimeType !== "image/jpeg") continue;
        const image = node("img"); image.src = imageUrl(part); image.alt = `Photograph from ${name}`; card.append(image);
      }
      if (tool.output?.warning) card.append(node("p", "cc-error", String(tool.output.warning)));
    } else card.append(node("p", "cc-muted", "Taking a photograph…"));
    container.append(card);
    return () => card.remove();
  } });

  ctx.cleanup(() => {
    previewStop?.();
    for (const controller of agentRequests.values()) controller.abort();
    agentRequests.clear(); drafts.clear(); mounts.clear();
  });
}
