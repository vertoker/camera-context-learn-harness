import { isSystemCameraId, profileChoices } from "./camera.js";
import { mountCrop } from "./crop.js";
import { createPreview, mountFullscreen } from "./preview.js";

const errorText = error => error instanceof Error ? error.message : String(error);

function node(tag, className = "", text = "") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

/** The native dialog owns focus, Escape and the overlay lifetime. */
export function openCaptureDialog(ctx, settings, { onPhoto, onClosed, setPreviewStop, warmCamera }) {
  let dialog;
  let closed = false;
  let prepared = warmCamera;
  const finish = () => {
    if (closed) return;
    closed = true;
    prepared?.abort();
    onClosed();
  };
  const close = () => { if (!closed) { finish(); dialog?.dispose(); } };
  dialog = ctx.ui.openDialog({ title: "Camera", onClose: finish, content(container, signal) {
    const root = node("div", "cc-capture-dialog");
    const heading = node("h2", "text-sm uppercase tracking-widest text-foreground", "Attach from camera");
    const picker = node("div");
    const source = node("p", "cc-status text-xs text-muted-foreground");
    const stage = node("div", "cc-preview-stage");
    const canvas = node("canvas", "cc-preview");
    canvas.hidden = true;
    const placeholder = node("p", "text-xs text-muted-foreground");
    placeholder.setAttribute("aria-live", "polite");
    stage.append(canvas, placeholder);
    const crop = settings.cropEnabled !== false ? mountCrop(stage, canvas, signal) : undefined;
    const footer = node("div", "cc-row cc-capture-footer");
    const detail = node("span", "text-xs text-muted-foreground");
    const retrySlot = node("div");
    const settingsSlot = node("div");
    const fullscreenSlot = node("div");
    const captureSlot = node("div");
    const notice = node("p", "text-xs text-destructive");
    notice.hidden = true;
    footer.append(detail, retrySlot, settingsSlot, fullscreenSlot, captureSlot);
    const viewport = node("div", "cc-stack cc-viewport");
    viewport.append(stage, footer, notice);
    root.append(heading, picker, source, viewport);
    container.append(root);

    let activeId = settings.primaryId;
    let captureButton, profileHandle;
    let capturing = false;
    const selected = () => settings.profiles.find(profile => profile.id === activeId);
    const pickerRows = () => [{
      key: "captureProfile", type: "dropdown", label: "Virtual camera", value: activeId,
      options: profileChoices(settings),
      onChange: choose,
    }];
    const preview = createPreview({ canvas, placeholder, detail, viewport, signal, ctx, onState: state => {
      if (signal.aborted) return;
      captureButton?.update({ disabled: !state.ready || capturing });
      retrySlot.hidden = !!state.active || state.opening || !isSystemCameraId(selected()?.deviceId);
      settingsSlot.hidden = !!state.active || state.opening;
      placeholder.classList.toggle("text-destructive", !!state.error);
      placeholder.classList.toggle("text-muted-foreground", !state.error);
    } });
    const unregisterPreview = setPreviewStop(() => preview.stop("Preview stopped."));

    function choose(id) {
      if (capturing) return;
      crop?.reset();
      activeId = id;
      const profile = selected();
      notice.hidden = true;
      profileHandle?.update({ rows: pickerRows() });
      if (!isSystemCameraId(profile.deviceId)) {
        source.hidden = true;
        preview.stop("Choose a system camera for this profile in Camera Context settings.");
        return;
      }
      source.hidden = !profile.deviceLabel;
      source.textContent = profile.deviceLabel;
      const camera = prepared;
      prepared = undefined;
      void preview.start(profile, camera).then(active => {
        if (active && preview.active === active && !signal.aborted && active.label && !profile.deviceLabel) {
          source.textContent = active.label;
          source.hidden = false;
        }
      });
    }

    profileHandle = ctx.ui.mountSettingsRows(picker, { rows: pickerRows() }, { signal });
    ctx.ui.mountButton(retrySlot, { label: "Retry preview", variant: "ghost", size: "xs", onClick: () => choose(activeId) }, { signal });
    ctx.ui.mountButton(settingsSlot, { label: "Camera Settings", variant: "ghost", size: "xs", onClick: () => { close(); setTimeout(() => { if (!ctx.signal.aborted) ctx.app.openSettings(); }, 0); } }, { signal });
    mountFullscreen(ctx, fullscreenSlot, viewport, signal);
    captureButton = ctx.ui.mountButton(captureSlot, { label: "Attach photo", size: "sm", disabled: true, onClick: async () => {
      if (!preview.ready || capturing) return;
      capturing = true;
      captureButton.update({ disabled: true });
      crop?.setLocked(true);
      try {
        const photo = await preview.capture({ crop: crop?.selection, png: settings.archiveEnabled && settings.archiveFormat === "png" });
        if (signal.aborted) return;
        const profileName = selected().name;
        close();
        void onPhoto(photo, profileName);
      } catch (error) {
        if (signal.aborted) return;
        capturing = false;
        notice.hidden = false;
        notice.textContent = errorText(error);
        captureButton.update({ disabled: !preview.ready });
        crop?.setLocked(false);
      }
    } }, { signal });
    choose(activeId);
    return () => { preview.stop(); unregisterPreview(); root.remove(); };
  } }, { signal: ctx.signal });
  return { dispose: close };
}
