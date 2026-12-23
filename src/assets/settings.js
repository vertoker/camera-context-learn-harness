import { applyCameraControls, HARDWARE_CONTROLS, listCameras, newProfile, supportedControls } from "./camera.js";
import { createPreview } from "./preview.js";

const errorText = error => error instanceof Error ? error.message : String(error);

function node(tag, className = "", text = "") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function group(root, title) {
  const section = node("section", "cc-settings-group");
  const heading = node("h3", "text-xs uppercase tracking-widest text-muted-foreground", title);
  const slot = node("div");
  section.append(heading, slot);
  root.append(section);
  return { section, slot };
}

const options = entries => entries.map(([value, label]) => ({ value, label }));

export async function mountSettings(container, signal, ctx, { setPreviewStop, trackSave }) {
  const root = node("div", "cc-settings");
  container.append(root);
  let initial;
  try { initial = await ctx.call("get-settings"); }
  catch (error) { if (!signal.aborted) root.append(node("p", "text-xs text-destructive", errorText(error))); return; }
  if (signal.aborted) return;

  const settings = structuredClone(initial.settings);
  let selectedId = settings.primaryId;
  let sources = [];
  let revision = 0;
  let savedRevision = 0;
  let saving;
  let saveTimer;
  let hardwareTask;
  let hardwareQueued = false;
  let profileHandle, cameraHandle, storageHandle, previewButton, removeButton;
  const profile = () => settings.profiles.find(item => item.id === selectedId);

  const stage = node("div", "cc-preview-stage");
  const canvas = node("canvas", "cc-preview");
  canvas.hidden = true;
  const placeholder = node("p", "text-xs text-muted-foreground", "Select a video source to preview this camera.");
  stage.append(canvas, placeholder);
  const previewBar = node("div", "cc-row cc-preview-bar");
  const detail = node("span", "text-xs text-muted-foreground");
  const previewButtonSlot = node("div");
  previewBar.append(detail, previewButtonSlot);
  const status = node("p", "text-xs text-muted-foreground cc-save-status");
  status.hidden = true;
  const previewArea = node("div", "cc-settings-preview");
  previewArea.append(stage, previewBar, status);
  root.append(previewArea);

  const profileGroup = group(root, "Profile");
  const profileButtons = node("div", "cc-row cc-profile-buttons");
  const addSlot = node("div");
  const removeSlot = node("div");
  profileButtons.append(addSlot, removeSlot);
  profileGroup.section.append(profileButtons);
  const cameraGroup = group(root, "Camera");
  const resetSlot = node("div", "cc-profile-buttons");
  cameraGroup.section.append(resetSlot);
  const storageGroup = group(root, "Photo archive");

  const setStatus = (message, isError = false) => {
    if (signal.aborted) return;
    status.hidden = !message;
    status.textContent = message;
    status.classList.toggle("text-destructive", isError);
    status.classList.toggle("text-muted-foreground", !isError);
  };

  // Serialize autosave writes. A newer edit is never overwritten by an older response.
  function flush() {
    clearTimeout(saveTimer);
    if (saving) return saving;
    saving = (async () => {
      while (savedRevision < revision && !ctx.signal.aborted) {
        const version = revision;
        const snapshot = structuredClone(settings);
        await ctx.call("save-settings", snapshot);
        savedRevision = version;
      }
      setStatus("");
    })().catch(error => setStatus(`Could not save settings. ${errorText(error)}`, true)).finally(() => { saving = undefined; });
    trackSave(saving);
    return saving;
  }

  function changed({ immediate = false } = {}) {
    revision++;
    refreshRows();
    clearTimeout(saveTimer);
    if (immediate) void flush();
    else saveTimer = setTimeout(() => { void flush(); }, 180);
  }

  const preview = createPreview({ canvas, placeholder, detail, signal, onState: state => {
    if (signal.aborted) return;
    previewButton?.update({ label: state.active || state.opening ? "Stop preview" : profile().deviceId ? "Start preview" : "Enable camera access" });
    refreshRows();
  } });
  setPreviewStop(() => preview.stop("Preview stopped."));

  async function refreshSources() {
    try { sources = await listCameras(); if (!signal.aborted) refreshRows(); }
    catch (error) { setStatus(errorText(error), true); }
  }

  async function startPreview(allowUnselected = false) {
    const selected = profile();
    const active = await preview.start(selected, { allowUnselected });
    if (signal.aborted || !active || preview.active !== active || profile() !== selected) return;
    if (!selected.deviceId) {
      const id = active.track.getSettings?.().deviceId;
      if (id) { selected.deviceId = id; changed({ immediate: true }); }
    }
    await refreshSources();
  }

  function selectProfile(id) {
    if (!settings.profiles.some(item => item.id === id)) return;
    selectedId = id;
    refreshRows();
    void startPreview();
  }

  function updateProfile(key, value, { restart = false } = {}) {
    const selected = profile();
    selected[key] = value;
    if (key === "deviceId") selected.controls = {};
    changed();
    if (restart) void startPreview();
  }

  function updateHardware(key, value) {
    profile().controls[key] = value;
    changed();
    hardwareQueued = true;
    if (hardwareTask) return;
    hardwareTask = (async () => {
      while (hardwareQueued && preview.active) {
        hardwareQueued = false;
        const active = preview.active;
        const saved = structuredClone(profile().controls);
        try { await applyCameraControls(active.track, saved); }
        catch (error) { if (preview.active === active) setStatus(errorText(error), true); }
      }
    })().finally(() => { hardwareTask = undefined; });
  }

  function profileRows() {
    const selected = profile();
    const choices = settings.profiles.map(item => ({ value: item.id, label: item.name }));
    const rows = [
      { key: "profile", type: "dropdown", label: "Camera profile", value: selectedId, options: choices, onChange: selectProfile },
      { key: "name", type: "text", label: "Name", value: selected.name, validate: value => !value.trim() ? "Enter a name." : value.length > 100 ? "Name is too long." : settings.profiles.some(item => item.id !== selected.id && item.name.toLowerCase() === value.trim().toLowerCase()) ? "Camera names must be distinct." : undefined, onChange: value => updateProfile("name", value.trim()) },
      { key: "description", type: "text", label: "Description", description: "Helps the tutor select the right camera.", value: selected.description, validate: value => value.length > 1000 ? "Description is too long." : undefined, onChange: value => updateProfile("description", value) },
    ];
    if (choices.length > 1) rows.push({ key: "primary", type: "dropdown", label: "Default camera", value: settings.primaryId, options: choices, onChange: value => { settings.primaryId = value; changed(); } });
    return rows;
  }

  function cameraRows() {
    const selected = profile();
    const devices = [{ value: "", label: "Select camera" }, ...sources.filter(source => source.deviceId).map((source, i) => ({ value: source.deviceId, label: source.label || `Camera ${i + 1}` }))];
    if (selected.deviceId && !devices.some(item => item.value === selected.deviceId)) devices.push({ value: selected.deviceId, label: "Saved camera (unavailable)" });
    const rows = [
      { key: "source", type: "dropdown", label: "Video source", value: selected.deviceId, options: devices, onChange: value => updateProfile("deviceId", value, { restart: true }) },
      { key: "resolution", type: "dropdown", label: "Resolution", value: selected.resolution, options: options([["auto", "Auto"], ["720p", "720p"], ["1080p", "1080p"], ["2160p", "2160p"]]), onChange: value => updateProfile("resolution", value, { restart: true }) },
      { key: "rotation", type: "dropdown", label: "Rotation", value: String(selected.rotation), options: options([["0", "0°"], ["90", "90°"], ["180", "180°"], ["270", "270°"]]), onChange: value => updateProfile("rotation", Number(value)) },
      { key: "mirrorX", type: "toggle", label: "Mirror horizontally", value: selected.mirrorX, onChange: value => updateProfile("mirrorX", value) },
      { key: "mirrorY", type: "toggle", label: "Mirror vertically", value: selected.mirrorY, onChange: value => updateProfile("mirrorY", value) },
      { key: "brightness", type: "slider", label: "Brightness", min: 25, max: 200, step: 1, value: selected.brightness, onChange: value => updateProfile("brightness", value) },
      { key: "contrast", type: "slider", label: "Contrast", min: 25, max: 300, step: 1, value: selected.contrast, onChange: value => updateProfile("contrast", value) },
      { key: "textSharpness", type: "slider", label: "Text sharpness", min: 0, max: 100, step: 1, value: selected.imageSharpness ?? 0, onChange: value => updateProfile("imageSharpness", value) },
    ];
    if (preview.active) {
      const capabilities = supportedControls(preview.active.track);
      const actual = preview.active.track.getSettings?.() ?? {};
      for (const [key, label] of HARDWARE_CONTROLS) {
        const capability = capabilities[key];
        if (!capability) continue;
        if (Array.isArray(capability)) rows.push({ key, type: "dropdown", label, value: selected.controls[key] ?? actual[key] ?? capability[0], options: capability.map(value => ({ value, label: value })), onChange: value => updateHardware(key, value) });
        else rows.push({ key, type: "slider", label, min: capability.min, max: capability.max, step: capability.step || (capability.max - capability.min) / 100, value: Math.min(capability.max, Math.max(capability.min, selected.controls[key] ?? actual[key] ?? capability.min)), onChange: value => updateHardware(key, value) });
      }
    }
    return rows;
  }

  function storageRows() {
    const rows = [{ key: "archive", type: "toggle", label: "Save photographs locally", value: settings.archiveEnabled, onChange: value => { settings.archiveEnabled = value; changed({ immediate: true }); } }];
    if (settings.archiveEnabled) rows.push({ key: "archivePath", type: "text", label: "Photo folder", description: `Default: ${initial.defaultArchivePath}`, value: settings.archivePath, validate: value => value.trim() && !/^(?:[A-Za-z]:[\\/]|[\\/]{2}|\/)/.test(value.trim()) ? "Enter an absolute folder path." : undefined, onChange: value => { settings.archivePath = value.trim(); changed({ immediate: true }); } });
    return rows;
  }

  function refreshRows() {
    if (signal.aborted) return;
    profileHandle?.update({ rows: profileRows() });
    cameraHandle?.update({ rows: cameraRows() });
    storageHandle?.update({ rows: storageRows() });
    removeButton?.update({ disabled: settings.profiles.length === 1 });
  }

  profileHandle = ctx.ui.mountSettingsRows(profileGroup.slot, { rows: profileRows() }, { signal });
  cameraHandle = ctx.ui.mountSettingsRows(cameraGroup.slot, { rows: cameraRows() }, { signal });
  storageHandle = ctx.ui.mountSettingsRows(storageGroup.slot, { rows: storageRows() }, { signal });
  previewButton = ctx.ui.mountButton(previewButtonSlot, { label: profile().deviceId ? "Start preview" : "Enable camera access", variant: "outline", size: "xs", onClick: () => { if (preview.active || preview.opening) preview.stop("Preview stopped."); else void startPreview(!profile().deviceId); } }, { signal });
  ctx.ui.mountButton(addSlot, { label: "Add camera", variant: "outline", size: "xs", onClick: () => {
    let suffix = settings.profiles.length + 1;
    while (settings.profiles.some(item => item.name.toLowerCase() === `camera ${suffix}`)) suffix++;
    const next = newProfile(`Camera ${suffix}`);
    settings.profiles.push(next); selectedId = next.id;
    changed({ immediate: true }); void startPreview();
  } }, { signal });
  removeButton = ctx.ui.mountButton(removeSlot, { label: "Remove camera", variant: "ghost", size: "xs", disabled: settings.profiles.length === 1, onClick: () => {
    if (settings.profiles.length === 1) return;
    settings.profiles = settings.profiles.filter(item => item.id !== selectedId);
    if (settings.primaryId === selectedId) settings.primaryId = settings.profiles[0].id;
    selectedId = settings.primaryId; changed({ immediate: true }); void startPreview();
  } }, { signal });
  ctx.ui.mountButton(resetSlot, { label: "Reset image adjustments", variant: "ghost", size: "xs", onClick: () => {
    Object.assign(profile(), { brightness: 100, contrast: 100, imageSharpness: 0, controls: {} });
    changed(); if (preview.active || preview.opening) void startPreview();
  } }, { signal });

  navigator.mediaDevices?.addEventListener("devicechange", refreshSources, { signal });
  signal.addEventListener("abort", () => { clearTimeout(saveTimer); void flush(); setPreviewStop(null); }, { once: true });
  await refreshSources();
  if (!signal.aborted && profile().deviceId) void startPreview();
  return () => { preview.stop(); clearTimeout(saveTimer); void flush(); setPreviewStop(null); root.remove(); };
}
