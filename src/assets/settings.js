import { applyCameraControls, capturePhoto, drawFrame, HARDWARE_CONTROLS, imageUrl, listCameras, newProfile, openCamera, photograph, supportedControls } from "./camera.js";

const message = error => error instanceof Error ? error.message : String(error);

function element(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attributes)) {
    if (key === "className") node.className = value;
    else if (key in node) node[key] = value;
    else node.setAttribute(key, value);
  }
  node.append(...children);
  return node;
}

function button(label, action, signal) {
  const control = element("button", { type: "button", className: "cc-button" }, label);
  control.addEventListener("click", action, { signal });
  return control;
}

function select(options, value, onChange, signal) {
  const control = element("select");
  for (const [key, label] of options) control.append(element("option", { value: key }, label));
  control.value = String(value);
  control.addEventListener("change", () => onChange(control.value), { signal });
  return control;
}

function field(label, control) {
  return element("label", { className: "cc-field" }, element("span", {}, label), control);
}

function textInput(label, value, onChange, signal, attributes = {}) {
  const control = element("input", { type: "text", value, ...attributes });
  control.addEventListener("input", () => onChange(control.value), { signal });
  return field(label, control);
}

function toggle(label, checked, onChange, signal) {
  const control = element("input", { type: "checkbox", checked });
  control.addEventListener("change", () => onChange(control.checked), { signal });
  return element("label", { className: "cc-toggle" }, control, label);
}

function range(label, value, min, max, step, onInput, signal, onChange) {
  const control = element("input", { type: "range", min, max, step, value });
  const current = element("output", {}, String(value));
  control.addEventListener("input", () => { current.textContent = control.value; onInput(Number(control.value)); }, { signal });
  if (onChange) control.addEventListener("change", onChange, { signal });
  return field(label, element("div", { className: "cc-range" }, control, current));
}

export async function mountSettings(container, signal, ctx, { onSaved, setPreviewStop }) {
  const root = element("div", { className: "cc-settings" });
  container.append(root);
  let initial;
  try { initial = await ctx.call("get-settings"); }
  catch (error) { if (!signal.aborted) root.textContent = message(error); return; }
  if (signal.aborted) return;
  let draft = structuredClone(initial.settings);
  let selectedId = draft.primaryId;
  let cameraList = [];
  let camera;
  let previewController;
  let animation;
  let renderController;
  let previewEpoch = 0;
  let hardwareSection;
  let previewCanvas;
  let previewButton;
  let actualSize;
  let status;
  let sourceSelect;
  let testButton;
  let testPreview;
  let saving = false;
  let testing = false;

  const profile = () => draft.profiles.find(item => item.id === selectedId);
  const setStatus = (text, error = false) => {
    if (signal.aborted || !status) return;
    status.textContent = text;
    status.classList.toggle("cc-error", error);
  };

  function stopPreview() {
    previewEpoch++;
    previewController?.abort();
    previewController = undefined;
    camera?.close();
    camera = undefined;
    cancelAnimationFrame(animation);
    if (previewButton) previewButton.textContent = "Start preview";
    if (actualSize) actualSize.textContent = "";
    if (hardwareSection) hardwareSection.textContent = "Start preview to see the controls supported by this camera.";
    if (previewCanvas) {
      previewCanvas.width = 1;
      previewCanvas.height = 1;
      previewCanvas.hidden = true;
    }
  }
  setPreviewStop(stopPreview);
  signal.addEventListener("abort", () => { stopPreview(); renderController?.abort(); setPreviewStop(null); }, { once: true });

  function populateSources() {
    if (!sourceSelect) return;
    const selected = profile().deviceId;
    sourceSelect.replaceChildren(element("option", { value: "" }, "Choose a video source"));
    for (const [index, device] of cameraList.entries()) {
      if (device.deviceId) sourceSelect.append(element("option", { value: device.deviceId }, device.label || `Camera ${index + 1}`));
    }
    if (selected && !cameraList.some(device => device.deviceId === selected)) {
      sourceSelect.append(element("option", { value: selected }, "Saved camera (currently unavailable)"));
    }
    sourceSelect.value = selected;
  }

  async function refreshSources() {
    try { cameraList = await listCameras(); if (!signal.aborted) populateSources(); }
    catch (error) { setStatus(message(error), true); }
  }
  navigator.mediaDevices?.addEventListener("devicechange", refreshSources, { signal });

  async function renderHardware(active) {
    if (camera !== active || !hardwareSection) return;
    const scope = AbortSignal.any([renderController.signal, previewController.signal]);
    hardwareSection.replaceChildren();
    const caps = supportedControls(active.track);
    const settings = active.track.getSettings?.() ?? {};
    const configured = profile();
    if (!Object.keys(caps).length) {
      hardwareSection.textContent = "This camera does not expose adjustable exposure, focus or sharpness controls.";
      return;
    }
    let applying = false;
    let queued = false;
    async function apply() {
      queued = true;
      if (applying) return;
      applying = true;
      try {
        while (queued && camera === active) {
          queued = false;
          await applyCameraControls(active.track, configured.controls);
        }
        if (camera === active) {
          const current = active.track.getSettings?.() ?? {};
          const mismatches = Object.entries(configured.controls).filter(([key, value]) => caps[key] && current[key] !== undefined && (typeof value === "number" ? Math.abs(current[key] - value) > Math.max(0.0001, caps[key].step || 0) : current[key] !== value));
          setStatus(mismatches.length ? `Camera driver did not apply: ${mismatches.map(([key]) => HARDWARE_CONTROLS.find(([control]) => control === key)[1]).join(", ")}.` : "Preview running");
        }
      } catch (error) { if (camera === active) setStatus(message(error), true); }
      finally { applying = false; }
    }
    for (const [key, label] of HARDWARE_CONTROLS) {
      const capability = caps[key];
      if (!capability) continue;
      if (Array.isArray(capability)) {
        const value = configured.controls[key] ?? settings[key] ?? capability[0];
        hardwareSection.append(field(label, select(capability.map(mode => [mode, mode]), value, value => { configured.controls[key] = value; void apply(); }, scope)));
      } else {
        const value = configured.controls[key] ?? settings[key] ?? capability.min;
        hardwareSection.append(range(label, value, capability.min, capability.max, capability.step || (capability.max - capability.min) / 100, value => { configured.controls[key] = value; }, scope, apply));
      }
    }
  }

  async function startPreview() {
    stopPreview();
    const currentProfile = profile();
    const epoch = previewEpoch;
    const controller = new AbortController();
    previewController = controller;
    const scope = AbortSignal.any([signal, controller.signal]);
    const timeout = setTimeout(() => controller.abort(new Error("Camera preview timed out.")), 19000);
    previewButton.textContent = "Stop preview";
    setStatus("Opening camera…");
    try {
      const active = await openCamera(currentProfile, scope, { allowUnselected: true });
      if (scope.aborted || epoch !== previewEpoch) { active.close(); return; }
      camera = active;
      if (!currentProfile.deviceId) currentProfile.deviceId = active.track.getSettings?.().deviceId || "";
      await refreshSources();
      if (scope.aborted || epoch !== previewEpoch) return;
      previewCanvas.hidden = false;
      setStatus("Preview running");
      const frame = () => {
        if (scope.aborted || camera !== active) return;
        if (active.track.readyState !== "live") { stopPreview(); setStatus("Camera disconnected.", true); return; }
        if (active.video.videoWidth) {
          drawFrame(previewCanvas, active.video, currentProfile, 900);
          actualSize.textContent = `${active.video.videoWidth} × ${active.video.videoHeight}`;
        }
        animation = requestAnimationFrame(frame);
      };
      frame();
      await renderHardware(active);
    } catch (error) {
      if (epoch === previewEpoch && !signal.aborted) { stopPreview(); setStatus(message(error), true); }
    } finally { clearTimeout(timeout); }
  }

  async function takeTestPhoto() {
    if (testing) return;
    testing = true;
    testButton.disabled = true;
    const currentProfile = structuredClone(profile());
    const scope = AbortSignal.any([signal, renderController.signal]);
    setStatus("Taking photograph…");
    try {
      const photo = camera ? photograph(camera.video, currentProfile) : await capturePhoto(currentProfile, scope);
      if (scope.aborted) return;
      const archive = await ctx.call("record-photo", { image: photo, profileName: currentProfile.name });
      if (scope.aborted) return;
      testPreview.replaceChildren(element("img", { src: imageUrl(photo), alt: "Test photograph" }));
      setStatus(archive.warning || "Test photograph captured.", !!archive.warning);
    } catch (error) { if (!scope.aborted) setStatus(message(error), true); }
    finally { testing = false; if (testButton) testButton.disabled = false; }
  }

  function render() {
    stopPreview();
    renderController?.abort();
    renderController = new AbortController();
    const scope = AbortSignal.any([signal, renderController.signal]);
    const selected = profile();
    root.replaceChildren();
    const profileOptions = draft.profiles.map(item => [item.id, item.name]);
    const profileSelect = select(profileOptions, selected.id, id => { selectedId = id; render(); }, scope);
    const add = button("Add camera", () => {
      let suffix = draft.profiles.length + 1;
      while (draft.profiles.some(item => item.name === `Camera ${suffix}`)) suffix++;
      const next = newProfile(`Camera ${suffix}`);
      draft.profiles.push(next); selectedId = next.id; render();
    }, scope);
    const remove = button("Remove", () => {
      if (draft.profiles.length === 1) return;
      draft.profiles = draft.profiles.filter(item => item.id !== selectedId);
      if (draft.primaryId === selectedId) draft.primaryId = draft.profiles[0].id;
      selectedId = draft.primaryId; render();
    }, scope);
    remove.disabled = draft.profiles.length === 1;
    const primarySelect = select(profileOptions, draft.primaryId, id => { draft.primaryId = id; }, scope);
    const name = textInput("Name", selected.name, value => {
      selected.name = value;
      for (const control of [profileSelect, primarySelect]) {
        const option = Array.from(control.options).find(item => item.value === selected.id);
        if (option) option.textContent = value || "Unnamed camera";
      }
    }, scope, { maxLength: 100 });
    sourceSelect = select([], selected.deviceId, value => {
      selected.deviceId = value; selected.controls = {};
      if (previewController) void startPreview();
    }, scope);
    populateSources();
    previewCanvas = element("canvas", { className: "cc-preview", width: 1, height: 1, hidden: true, ariaLabel: "Live camera preview" });
    actualSize = element("span", { className: "cc-muted" });
    previewButton = button("Start preview", () => { if (previewController) { stopPreview(); setStatus(""); } else void startPreview(); }, scope);
    testButton = button("Test photograph", () => void takeTestPhoto(), scope);
    testPreview = element("div", { className: "cc-test-photo" });
    hardwareSection = element("div", { className: "cc-hardware" }, "Start preview to see the controls supported by this camera.");
    const reset = button("Reset image adjustments", () => {
      selected.brightness = 100; selected.contrast = 100; selected.imageSharpness = 0; selected.controls = {};
      const wasPreviewing = !!previewController; render(); if (wasPreviewing) void startPreview();
    }, scope);
    const resolution = select([["auto", "Automatic (prefer high resolution)"], ["720p", "720p"], ["1080p", "1080p"], ["2160p", "2160p"]], selected.resolution, value => {
      selected.resolution = value; if (previewController) void startPreview();
    }, scope);
    const archivePath = textInput("Photo folder (optional)", draft.archivePath, value => { draft.archivePath = value; }, scope, { placeholder: initial.defaultArchivePath, maxLength: 4096 });
    archivePath.hidden = !draft.archiveEnabled;
    const save = button("Save settings", async () => {
      if (saving) return;
      saving = true; save.disabled = true;
      try {
        const result = await ctx.call("save-settings", structuredClone(draft));
        if (!signal.aborted) { onSaved(result.settings); setStatus("Settings saved."); }
      } catch (error) { setStatus(message(error), true); }
      finally { saving = false; save.disabled = false; }
    }, scope);
    save.classList.add("cc-primary");
    status = element("p", { role: "status", className: "cc-status" });
    root.append(
      element("section", { className: "cc-section" },
        element("h3", {}, "Camera profiles"),
        element("div", { className: "cc-row" }, profileSelect, add, remove), field("Primary camera", primarySelect),
        name, textInput("Description for the tutor", selected.description, value => { selected.description = value; }, scope, { maxLength: 1000, placeholder: "Notebook on the desk, whiteboard…" }),
        field("Video source", sourceSelect), field("Resolution", resolution),
        field("Rotation", select([["0", "0°"], ["90", "90°"], ["180", "180°"], ["270", "270°"]], selected.rotation, value => { selected.rotation = Number(value); }, scope)),
        element("div", { className: "cc-row" }, toggle("Mirror horizontally", selected.mirrorX, value => { selected.mirrorX = value; }, scope), toggle("Mirror vertically", selected.mirrorY, value => { selected.mirrorY = value; }, scope)),
      ),
      element("section", { className: "cc-section" },
        element("h3", {}, "Preview & readability"), element("div", { className: "cc-row" }, previewButton, testButton, actualSize),
        previewCanvas, range("Brightness", selected.brightness, 25, 200, 1, value => { selected.brightness = value; }, scope),
        range("Contrast", selected.contrast, 25, 300, 1, value => { selected.contrast = value; }, scope),
        range("Text sharpness", selected.imageSharpness ?? 0, 0, 100, 1, value => { selected.imageSharpness = value; }, scope), hardwareSection, reset, testPreview,
      ),
      element("section", { className: "cc-section" }, element("h3", {}, "Photo archive"),
        toggle("Save every photograph locally", draft.archiveEnabled, value => { draft.archiveEnabled = value; archivePath.hidden = !value; }, scope), archivePath),
      element("div", { className: "cc-row" }, save, status),
    );
  }
  render();
  await refreshSources();
  return () => { stopPreview(); renderController?.abort(); root.remove(); setPreviewStop(null); };
}
