import { applyCameraControls, HARDWARE_CONTROLS, isSystemCameraId, isWindowsCameraId, listCameras, newProfile, profileChoices, requestCameraAccess, resolvedDeviceId, supportedControls } from "./camera.js";
import { createPreview, mountFullscreen, previewButtonProps, previewIcon } from "./preview.js";

const errorText = error => error instanceof Error ? error.message : String(error);

function node(tag, className = "", text = "") {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function disclosure(root, title) {
  const details = node("details", "cc-disclosure");
  const body = node("div", "cc-disclosure-body");
  details.append(node("summary", "text-sm", title), body);
  root.append(details);
  return body;
}

const options = entries => entries.map(([value, label]) => ({ value, label }));
const buttonProps = { variant: "outline", size: "xs" };
const reloadIcon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 7v5h-5M4 17v-5h5m11-2a8 8 0 0 0-13-4m-3 8a8 8 0 0 0 13 4"/></svg>';
const folderIcon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v2H7l-4 8V7Zm0 12h16l3-8"/></svg>';
const resolutions = new Map([["auto", "Auto"], ["720p", "720p"], ["1080p", "1080p"], ["2160p", "2160p (4K)"]]);
const presets = new Map([["720p", ["1280x720", "720x1280"]], ["1080p", ["1920x1080", "1080x1920"]], ["2160p", ["3840x2160", "2160x3840"]]]);
const sizeLabel = size => `${size.replace("x", " x ")}${presets.get("2160p").includes(size) ? " (4K)" : ""}`;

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
  let detectedSource;
  let windowsSources = initial.windows ? undefined : false;
  let modeList;
  let modeRequest;
  let revision = 0;
  let savedRevision = 0;
  let saving;
  let saveTimer;
  let sourceRequest = 0;
  let discovery;
  let wantsPreview = true;
  let profileHandle, fieldsHandle, sourceHandle, resolutionHandle, choicesHandle, slidersHandle, generalHandle, folderHandle, archiveHandle;
  let previewButton, accessButton, defaultButton, addButton, removeButton;
  const hardwareUpdates = new WeakMap();
  const profile = () => settings.profiles.find(item => item.id === selectedId);

  const heading = node("div", "cc-row cc-settings-heading");
  const addSlot = node("div");
  const pickerSlot = node("div");
  const actions = node("div", "cc-row");
  const defaultSlot = node("div");
  const removeSlot = node("div");
  actions.append(defaultSlot, removeSlot, addSlot);
  heading.append(node("h3", "text-xs uppercase tracking-widest text-muted-foreground", "Virtual cameras"), actions);

  const workspace = node("div", "cc-workspace");
  const inputs = node("div", "cc-profile-inputs cc-stack");
  const sourceLine = node("div", "cc-field-with-action");
  const sourceSlot = node("div");
  const accessSlot = node("div");
  sourceLine.append(sourceSlot, accessSlot);
  const resolutionSlot = node("div");
  const sourceStatus = node("p", "cc-status text-xs text-muted-foreground");
  sourceStatus.setAttribute("aria-live", "polite");
  sourceStatus.hidden = true;
  const fieldsSlot = node("div");
  inputs.append(sourceLine, resolutionSlot, sourceStatus, fieldsSlot);

  const stage = node("div", "cc-preview-stage");
  const canvas = node("canvas", "cc-preview");
  canvas.hidden = true;
  const placeholder = node("p", "text-xs text-muted-foreground");
  placeholder.setAttribute("aria-live", "polite");
  stage.append(canvas, placeholder);
  const previewBar = node("div", "cc-row cc-preview-bar");
  const detail = node("span", "text-xs text-muted-foreground");
  const fullscreenSlot = node("div");
  const previewButtonSlot = node("div", "cc-icon-toggle");
  previewBar.append(detail, previewButtonSlot, fullscreenSlot);
  const previewArea = node("div", "cc-stack cc-viewport");
  previewArea.append(stage, previewBar);
  workspace.append(inputs, previewArea);

  const saveStatus = node("p", "cc-status text-xs text-destructive");
  saveStatus.setAttribute("role", "alert");
  saveStatus.hidden = true;
  root.append(heading, pickerSlot, workspace, saveStatus);

  const cameraSettings = disclosure(root, "Camera Settings");
  const cameraColumns = node("div", "cc-camera-columns");
  const choicesSlot = node("div");
  const slidersSlot = node("div");
  cameraColumns.append(choicesSlot, slidersSlot);
  const resetSlot = node("div", "cc-reset");
  const hardwareStatus = node("p", "cc-status text-xs text-muted-foreground");
  hardwareStatus.setAttribute("aria-live", "polite");
  cameraSettings.append(cameraColumns, hardwareStatus, resetSlot);
  const general = disclosure(root, "General settings");
  const generalSlot = node("div");
  const archiveOptions = node("div", "cc-stack");
  const folderLine = node("div", "cc-field-with-action");
  const folderSlot = node("div");
  const browseSlot = node("div");
  browseSlot.hidden = typeof window.lh?.chooseAttachmentFolder !== "function";
  folderLine.append(folderSlot, browseSlot);
  const archiveSlot = node("div");
  const folderStatus = node("p", "cc-status text-xs text-destructive");
  folderStatus.hidden = true;
  folderStatus.setAttribute("role", "alert");
  archiveOptions.append(folderLine, folderStatus, archiveSlot);
  general.append(generalSlot, archiveOptions);

  function showSourceStatus(message, isError = false) {
    sourceStatus.hidden = !message;
    sourceStatus.textContent = message;
    sourceStatus.classList.toggle("text-destructive", isError);
    sourceStatus.classList.toggle("text-muted-foreground", !isError);
  }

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
      saveStatus.hidden = true;
    })().catch(error => {
      saveStatus.textContent = `Could not save settings. ${errorText(error)}`;
      saveStatus.hidden = false;
    }).finally(() => { saving = undefined; });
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

  const preview = createPreview({ canvas, placeholder, detail, viewport: previewArea, signal, ctx, onState: state => {
    if (signal.aborted) return;
    placeholder.classList.toggle("text-destructive", !!state.error);
    placeholder.classList.toggle("text-muted-foreground", !state.error);
    refreshPreview();
  } });

  function stopPreview() {
    wantsPreview = false;
    discovery?.abort();
    preview.stop(isSystemCameraId(profile().deviceId) ? "Preview stopped." : "Choose a system camera to preview this profile.");
  }
  const unregisterPreview = setPreviewStop(stopPreview);

  async function refreshSources(load) {
    const request = ++sourceRequest;
    try {
      const windows = initial.windows && !load ? await ctx.call("list-windows-cameras") : null;
      const next = windows ?? await (load ?? listCameras)();
      if (signal.aborted || request !== sourceRequest) return;
      windowsSources = windows !== null;
      if (windowsSources) {
        sources = next;
        showSourceStatus(sources.length ? "" : "No Windows cameras are connected.");
      } else {
        if (next[0]?.detected) detectedSource = next[0];
        sources = next.length ? next : detectedSource ? [detectedSource] : [];
      }
      if (!refreshBindings()) refreshSourcesRow();
      return next;
    } catch (error) {
      if (signal.aborted || request !== sourceRequest) return;
      if (error.name !== "AbortError") {
        if (windowsSources === undefined) windowsSources = true;
        showSourceStatus(errorText(error), true);
        refreshSourcesRow();
      }
    }
  }

  async function enableAccess() {
    if (discovery) return;
    preview.stop("Choose a system camera to preview this profile.");
    const controller = new AbortController();
    discovery = controller;
    showSourceStatus("Checking system cameras…");
    refreshSourcesRow();
    const list = await refreshSources(() => requestCameraAccess(AbortSignal.any([signal, controller.signal])));
    discovery = undefined;
    if (signal.aborted) return;
    if (list) {
      if (list[0]?.detected) showSourceStatus("LearnHarness exposes only the active system camera. Detect again after changing the active camera in the system.");
      else showSourceStatus(list.length ? "" : "No selectable system cameras were found.");
      void showPreview();
    }
    else if (controller.signal.aborted) showSourceStatus("");
    refreshSourcesRow();
  }

  async function showPreview() {
    if (discovery) return;
    const selected = profile();
    if (!isSystemCameraId(selected.deviceId) || !wantsPreview) {
      preview.stop(isSystemCameraId(selected.deviceId) ? "Preview stopped." : "Choose a system camera to preview this profile.");
      void refreshModes(selected.deviceId);
      return;
    }
    const deviceId = selected.deviceId;
    const active = await preview.start(selected);
    if (profile() === selected && selected.deviceId === deviceId) void refreshModes(deviceId);
    if (active && preview.active === active && !signal.aborted && !windowsSources) await refreshSources();
  }

  async function refreshModes(deviceId, refresh = false) {
    if (signal.aborted || !isWindowsCameraId(deviceId)) return;
    if (!refresh && (modeList?.deviceId === deviceId || modeRequest?.deviceId === deviceId)) return;
    const request = { deviceId };
    modeRequest = request;
    try {
      const sizes = await ctx.call("list-windows-camera-modes", { deviceId, refresh });
      if (!signal.aborted && modeRequest === request && profile().deviceId === deviceId) {
        modeList = { deviceId, sizes };
        refreshSourcesRow();
      }
    } catch (error) {
      if (!signal.aborted && modeRequest === request && profile().deviceId === deviceId) showSourceStatus(errorText(error), true);
    } finally {
      if (modeRequest === request) modeRequest = undefined;
    }
  }

  function selectProfile(id) {
    if (id === selectedId || !settings.profiles.some(item => item.id === id)) return;
    preview.stop();
    selectedId = id;
    showSourceStatus("");
    // Native text inputs retain rejected drafts until unmounted.
    fieldsHandle.dispose();
    fieldsHandle = mountRows(fieldsSlot, fieldRows());
    refreshRows();
    void showPreview();
  }

  function updateProfile(selected, key, value, restart = false) {
    if (profile() !== selected || selected[key] === value) return;
    selected[key] = value;
    changed({ immediate: restart });
    if (restart) void showPreview();
  }

  function bindSource(selected, id) {
    const source = sources.find(item => item.deviceId === id);
    const label = source?.label ?? "";
    selected.deviceId = id;
    const native = isWindowsCameraId(id);
    selected.deviceLabel = (native && source ? sourceLabel(source) : label).slice(0, 512);
    selected.deviceOrigin = id && !native ? location.origin : "";
    selected.reconnectByLabel = !native && !!label && label.length <= 512 && sources.every(item => item.label && !item.detected) &&
      sources.filter(item => item.label === label).length === 1;
  }

  function refreshBindings() {
    if (windowsSources) return false;
    let updated = false;
    for (const item of settings.profiles) {
      if (!isSystemCameraId(item.deviceId)) continue;
      const id = resolvedDeviceId(item, sources);
      const source = sources.find(source => source.deviceId === id);
      if (!source?.label || (item.deviceOrigin === location.origin && item.deviceId === id && item.deviceLabel)) continue;
      bindSource(item, id);
      updated = true;
    }
    if (updated) changed({ immediate: true });
    return updated;
  }

  function fieldRows() {
    const selected = profile();
    return [
      { key: "name", type: "text", label: "Name", value: selected.name, validate: value => !value.trim() ? "Enter a name." : value.length > 100 ? "Name is too long." : settings.profiles.some(item => item.id !== selected.id && item.name.toLowerCase() === value.trim().toLowerCase()) ? "Camera names must be distinct." : undefined, onChange: value => updateProfile(selected, "name", value.trim()) },
      { key: "description", type: "text", label: "Description", value: selected.description, validate: value => value.length > 1000 ? "Description is too long." : undefined, onChange: value => updateProfile(selected, "description", value) },
    ];
  }

  function sourceLabel(source) {
    if (!source.label) return `System camera ${sources.indexOf(source) + 1}`;
    const matching = sources.filter(item => item.label === source.label);
    return matching.length > 1 ? `${source.label} (${matching.indexOf(source) + 1})` : source.label;
  }

  function sourceRows() {
    const selected = profile();
    const choices = sources.map(source => ({ value: source.deviceId, label: sourceLabel(source) }));
    const current = isSystemCameraId(selected.deviceId) ? selected.deviceId : "";
    if (current && !choices.some(item => item.value === current)) {
      choices.push({ value: current, label: `${selected.deviceLabel || "Saved camera"} (not listed)` });
    }
    choices.unshift({ value: "", label: "No source selected" });
    const sourceRow = { key: "source", type: "dropdown", label: "System camera", value: current, options: choices, disabled: !!discovery || choices.length === 1, onChange: value => {
      if (profile() !== selected || value === current) return;
      bindSource(selected, value);
      selected.controls = {};
      changed({ immediate: true });
      void showPreview();
    } };
    const sizes = modeList?.deviceId === current ? modeList.sizes : [];
    const value = selected.resolution;
    const resolutionChoices = sizes.length ? [["auto", "Auto"]] : [...resolutions];
    const preset = presets.get(value);
    const inherited = preset?.find(size => sizes.includes(size));
    for (const size of sizes) {
      resolutionChoices.push([size === inherited ? value : size, sizeLabel(size)]);
    }
    if (!resolutionChoices.some(([option]) => option === value)) {
      const label = resolutions.get(value) ?? sizeLabel(value);
      resolutionChoices.push([value, sizes.length ? `${label} (unavailable)` : label]);
    }
    return [sourceRow, { key: "resolution", type: "dropdown", label: "Resolution", value,
      options: options(resolutionChoices), onChange: next => updateProfile(selected, "resolution", next, true) }];
  }

  function imageRows() {
    const selected = profile();
    const rows = [
      { key: "rotation", type: "dropdown", label: "Rotation", value: String(selected.rotation), options: options([["0", "0°"], ["90", "90°"], ["180", "180°"], ["270", "270°"]]), onChange: value => updateProfile(selected, "rotation", Number(value)) },
      { key: "mirrorX", type: "toggle", label: "Mirror horizontally", value: selected.mirrorX, onChange: value => updateProfile(selected, "mirrorX", value) },
      { key: "mirrorY", type: "toggle", label: "Mirror vertically", value: selected.mirrorY, onChange: value => updateProfile(selected, "mirrorY", value) },
      { key: "brightness", type: "slider", label: "Brightness", min: 25, max: 200, step: 1, value: selected.brightness, onChange: value => updateProfile(selected, "brightness", value) },
      { key: "contrast", type: "slider", label: "Contrast", min: 25, max: 300, step: 1, value: selected.contrast, onChange: value => updateProfile(selected, "contrast", value) },
      { key: "imageSharpness", type: "slider", label: "Text sharpness", min: 0, max: 100, step: 1, value: selected.imageSharpness ?? 0, onChange: value => updateProfile(selected, "imageSharpness", value) },
    ];
    return rows;
  }

  function hardwareRows() {
    const active = preview.active;
    if (!active?.track) return [];
    const selected = profile();
    const capabilities = supportedControls(active.track);
    const actual = active.track.getSettings?.() ?? {};
    const rows = [];
    for (const [key, label] of HARDWARE_CONTROLS) {
      const capability = capabilities[key];
      if (!capability) continue;
      const value = selected.controls[key] ?? actual[key];
      const onChange = next => {
        if (preview.active !== active || profile() !== selected) return;
        selected.controls[key] = next;
        changed();
        let update = hardwareUpdates.get(active);
        if (update) { update.pending = true; return; }
        update = { pending: true };
        hardwareUpdates.set(active, update);
        void (async () => {
          while (update.pending && preview.active === active) {
            update.pending = false;
            try { await applyCameraControls(active.track, selected.controls); }
            catch (error) {
              if (preview.active === active) {
                hardwareStatus.textContent = errorText(error);
                hardwareStatus.hidden = false;
              }
            }
          }
          hardwareUpdates.delete(active);
        })();
      };
      if (Array.isArray(capability)) rows.push({ key, type: "dropdown", label, value: capability.includes(value) ? value : capability[0], options: capability.map(mode => ({ value: mode, label: mode })), onChange });
      else rows.push({ key, type: "slider", label, min: capability.min, max: capability.max, step: capability.step || (capability.max - capability.min) / 100, value: Math.min(capability.max, Math.max(capability.min, value ?? capability.min)), onChange });
    }
    return rows;
  }

  function generalRows() {
    return [
      { key: "warmup", type: "toggle", label: "Preload camera from attachment menu", value: settings.warmupEnabled ?? false,
        description: "Start the default camera while Files / Folder / Camera is open. If you don’t pick Camera, the preview stops when the menu closes or after 10 seconds.",
        onChange: value => { settings.warmupEnabled = value; changed({ immediate: true }); } },
      { key: "crop", type: "toggle", label: "Crop camera photos", description: "Show crop corners on the live image when attaching from camera.",
        value: settings.cropEnabled !== false, onChange: value => { settings.cropEnabled = value; changed({ immediate: true }); } },
      { key: "archive", type: "toggle", label: "Save photos locally", value: settings.archiveEnabled,
        description: "Save a local copy with any crop applied.",
        onChange: value => { settings.archiveEnabled = value; changed({ immediate: true }); } },
    ];
  }

  function setArchivePath(value) {
    settings.archivePath = value.trim();
    folderStatus.hidden = true;
    changed({ immediate: true });
  }

  function folderRows() {
    return [{ key: "archivePath", type: "text", label: "Photo folder", description: `Default: ${initial.defaultArchivePath}`, value: settings.archivePath,
      validate: value => value.trim() && !/^(?:[A-Za-z]:[\\/]|[\\/]{2}|\/)/.test(value.trim()) ? "Enter an absolute folder path." : undefined,
      onChange: setArchivePath }];
  }

  function archiveRows() {
    return [
      { key: "archiveTemplate", type: "text", label: "File name pattern", value: settings.archiveTemplate,
        description: "Fields: {date}, {time}, {datetime}, {name}, {n}, {n:03}. Example: screenshot_{n}. The extension is added automatically.",
        onChange: async value => {
          const template = await ctx.call("validate-photo-template", { template: value });
          if (!signal.aborted) { settings.archiveTemplate = template; changed({ immediate: true }); }
        } },
      { key: "archiveFormat", type: "dropdown", label: "Photo format", value: settings.archiveFormat,
        options: options([["png", "PNG"], ["jpeg", "JPEG"]]),
        onChange: value => { settings.archiveFormat = value; changed({ immediate: true }); } },
    ];
  }

  function refreshSourcesRow() {
    if (signal.aborted) return;
    const [source, resolution] = sourceRows();
    sourceHandle?.update({ rows: [source] });
    resolutionHandle?.update({ rows: [resolution] });
    const limited = sources.some(source => source.detected);
    accessSlot.hidden = windowsSources === false && !discovery && !limited && sources.some(source => source.label);
    const reload = windowsSources !== false;
    const label = reload ? "Reload cameras" : limited ? "Detect camera again" : "Enable camera access";
    accessButton?.update({ disabled: !!discovery || windowsSources === undefined, label, title: label,
      iconOnly: reload, icon: reload ? reloadIcon : undefined, size: reload ? "icon-sm" : "xs" });
    previewButton?.update({ disabled: !!discovery || !isSystemCameraId(profile().deviceId) });
  }

  function refreshPreview() {
    const hardware = hardwareRows();
    const rows = [...imageRows(), ...hardware];
    choicesHandle?.update({ rows: rows.filter(row => row.type !== "slider") });
    slidersHandle?.update({ rows: rows.filter(row => row.type === "slider") });
    hardwareStatus.hidden = hardware.length > 0;
    hardwareStatus.textContent = isWindowsCameraId(profile().deviceId) ? "Windows manages this camera’s hardware controls through its driver." :
      preview.active ? "This camera exposes no adjustable hardware controls." : "Start the preview to see what this camera supports.";
    const label = preview.active || preview.opening ? "Stop preview" : "Start preview";
    previewButtonSlot.toggleAttribute("data-active", !!preview.active);
    previewButton?.update({ label, title: label });
  }

  const pickerRows = () => [{ key: "profile", type: "dropdown", label: "Editing profile", value: selectedId, options: profileChoices(settings), onChange: selectProfile }];
  const mountRows = (target, rows) => ctx.ui.mountSettingsRows(target, { rows }, { signal });
  function refreshRows() {
    if (signal.aborted) return;
    profileHandle?.update({ rows: pickerRows() });
    fieldsHandle?.update({ rows: fieldRows() });
    generalHandle?.update({ rows: generalRows() });
    folderHandle?.update({ rows: folderRows() });
    archiveHandle?.update({ rows: archiveRows() });
    archiveOptions.hidden = !settings.archiveEnabled;
    defaultSlot.hidden = selectedId === settings.primaryId;
    defaultButton?.update({ disabled: !isSystemCameraId(profile().deviceId) });
    addButton?.update({ disabled: settings.profiles.length >= 50 });
    removeSlot.hidden = settings.profiles.length === 1;
    removeButton?.update({ disabled: removeSlot.hidden });
    refreshSourcesRow();
    refreshPreview();
  }

  profileHandle = mountRows(pickerSlot, pickerRows());
  const [source, resolution] = sourceRows();
  sourceHandle = mountRows(sourceSlot, [source]);
  resolutionHandle = mountRows(resolutionSlot, [resolution]);
  fieldsHandle = mountRows(fieldsSlot, fieldRows());
  choicesHandle = mountRows(choicesSlot, []);
  slidersHandle = mountRows(slidersSlot, []);
  generalHandle = mountRows(generalSlot, generalRows());
  folderHandle = mountRows(folderSlot, folderRows());
  archiveHandle = mountRows(archiveSlot, archiveRows());
  if (!browseSlot.hidden) {
    const browse = ctx.ui.mountButton(browseSlot, { ...previewButtonProps, icon: folderIcon, label: "Choose photo folder", title: "Choose photo folder",
      onClick: async () => {
        browse.update({ disabled: true });
        try {
          const directory = await window.lh.chooseAttachmentFolder();
          if (!signal.aborted && typeof directory === "string") setArchivePath(directory);
        } catch (error) {
          if (!signal.aborted) {
            folderStatus.textContent = errorText(error);
            folderStatus.hidden = false;
          }
        } finally {
          if (!signal.aborted) browse.update({ disabled: false });
        }
      } }, { signal });
  }
  accessButton = ctx.ui.mountButton(accessSlot, { ...buttonProps, label: "Enable camera access", onClick: () => {
    if (windowsSources) {
      void refreshSources().then(() => refreshModes(profile().deviceId, true));
    }
    else void enableAccess();
  } }, { signal });
  previewButton = ctx.ui.mountButton(previewButtonSlot, { ...previewButtonProps, label: "Start preview", title: "Start preview", icon: previewIcon, onClick: () => {
    if (preview.active || preview.opening) stopPreview();
    else { wantsPreview = true; void showPreview(); }
  } }, { signal });
  mountFullscreen(ctx, fullscreenSlot, previewArea, signal);
  defaultButton = ctx.ui.mountButton(defaultSlot, { ...buttonProps, label: "Make default", onClick: () => {
    settings.primaryId = selectedId;
    changed({ immediate: true });
  } }, { signal });
  addButton = ctx.ui.mountButton(addSlot, { ...buttonProps, label: "Add profile", onClick: () => {
    let suffix = settings.profiles.length + 1;
    while (settings.profiles.some(item => item.name.toLowerCase() === `camera ${suffix}`)) suffix++;
    const next = newProfile(`Camera ${suffix}`);
    settings.profiles.push(next);
    selectProfile(next.id);
    changed({ immediate: true });
  } }, { signal });
  removeButton = ctx.ui.mountButton(removeSlot, { label: "Remove profile", variant: "ghost", size: "xs", onClick: () => {
    if (settings.profiles.length === 1) return;
    settings.profiles = settings.profiles.filter(item => item.id !== selectedId);
    if (settings.primaryId === selectedId) settings.primaryId = (settings.profiles.find(item => isSystemCameraId(item.deviceId)) ?? settings.profiles[0]).id;
    selectProfile(settings.primaryId);
    changed({ immediate: true });
  } }, { signal });
  ctx.ui.mountButton(resetSlot, { label: "Reset adjustments", variant: "ghost", size: "xs", onClick: () => {
    Object.assign(profile(), { brightness: 100, contrast: 100, imageSharpness: 0, controls: {} });
    changed();
    if (preview.active || preview.opening) void showPreview();
  } }, { signal });

  navigator.mediaDevices?.addEventListener("devicechange", () => { if (!discovery) void refreshSources(); }, { signal });
  signal.addEventListener("abort", () => { void flush(); unregisterPreview(); }, { once: true });
  refreshRows();
  void refreshSources();
  void showPreview();
  return () => { discovery?.abort(); preview.stop(); void flush(); unregisterPreview(); root.remove(); };
}
