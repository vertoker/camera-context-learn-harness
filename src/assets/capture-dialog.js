import { createPreview } from "./preview.js";

const errorText = error => error instanceof Error ? error.message : String(error);

function node(tag, className = "", text = "") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

/** The native dialog owns focus, Escape and the overlay lifetime. */
export function openCaptureDialog(ctx, settings, { onPhoto, onClosed, setPreviewStop }) {
  let dialog;
  let closed = false;
  const close = () => { if (!closed) { closed = true; dialog?.dispose(); onClosed(); } };
  dialog = ctx.ui.openDialog({ title: "Camera", onClose: () => { closed = true; onClosed(); }, content(container, signal) {
    const root = node("div", "cc-capture-dialog");
    const heading = node("h2", "text-sm uppercase tracking-widest text-foreground", "Camera");
    const layout = node("div", "cc-capture-layout");
    const sidebar = node("nav", "cc-camera-list");
    sidebar.setAttribute("aria-label", "Camera profiles");
    const body = node("div", "cc-capture-body");
    const stage = node("div", "cc-preview-stage");
    const canvas = node("canvas", "cc-preview");
    canvas.hidden = true;
    const placeholder = node("p", "text-xs text-muted-foreground");
    stage.append(canvas, placeholder);
    const footer = node("div", "cc-row cc-capture-footer");
    const detail = node("span", "text-xs text-muted-foreground");
    const retrySlot = node("div");
    const settingsSlot = node("div");
    const captureSlot = node("div");
    const notice = node("p", "text-xs text-destructive");
    notice.hidden = true;
    footer.append(detail, retrySlot, settingsSlot, captureSlot);
    body.append(stage, footer, notice);
    layout.append(sidebar, body);
    root.append(heading, layout);
    container.append(root);

    let activeId = settings.primaryId;
    let captureButton;
    let capturing = false;
    const profiles = new Map();
    const selected = () => settings.profiles.find(profile => profile.id === activeId);
    const preview = createPreview({ canvas, placeholder, detail, signal, onState: state => {
      if (signal.aborted) return;
      captureButton?.update({ disabled: !state.ready || capturing });
      retrySlot.hidden = !!state.active || state.opening || !selected()?.deviceId;
      settingsSlot.hidden = !!state.active || state.opening;
    } });
    setPreviewStop(() => preview.stop("Preview stopped."));

    function choose(id) {
      if (capturing) return;
      activeId = id;
      notice.hidden = true;
      for (const [profileId, entry] of profiles) {
        entry.slot.dataset.selected = String(profileId === id);
        entry.handle.update({ variant: profileId === id ? "secondary" : "ghost" });
      }
      void preview.start(selected());
    }

    for (const profile of settings.profiles) {
      const slot = node("div", "cc-camera-profile");
      sidebar.append(slot);
      profiles.set(profile.id, { slot, handle: ctx.ui.mountButton(slot, { label: profile.name, title: profile.description || profile.name, variant: profile.id === activeId ? "secondary" : "ghost", size: "sm", onClick: () => choose(profile.id) }, { signal }) });
    }
    ctx.ui.mountButton(retrySlot, { label: "Retry preview", variant: "ghost", size: "xs", onClick: () => choose(activeId) }, { signal });
    ctx.ui.mountButton(settingsSlot, { label: "Camera settings", variant: "ghost", size: "xs", onClick: () => { close(); setTimeout(() => { if (!ctx.signal.aborted) ctx.app.openSettings(); }, 0); } }, { signal });
    captureButton = ctx.ui.mountButton(captureSlot, { label: "Attach photo", size: "sm", disabled: true, onClick: () => {
      if (!preview.ready || capturing) return;
      capturing = true;
      captureButton.update({ disabled: true });
      try {
        const image = preview.capture();
        const profileName = selected().name;
        close();
        void onPhoto(image, profileName);
      } catch (error) {
        capturing = false;
        notice.hidden = false;
        notice.textContent = errorText(error);
        captureButton.update({ disabled: !preview.ready });
      }
    } }, { signal });
    choose(activeId);
    return () => { preview.stop(); setPreviewStop(null); root.remove(); };
  } }, { signal: ctx.signal });
  return { dispose: close };
}
