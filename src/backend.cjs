const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { registerWindowsCameras, validResolution } = require("./windows-camera.cjs");
const { DEFAULT_TEMPLATE, createPhotoArchive, validateTemplate } = require("./photo-archive.cjs");

const TOOL_NAME = "camera_context_capture";
const AGENTS = ["prober", "teacher", "practice"];
const CAPTURE_TIMEOUT = 25000;
const MAX_IMAGE_LENGTH = 4 * 1024 * 1024;
const MODES = new Set(["none", "manual", "single-shot", "continuous"]);
const CONTROL_NAMES = ["exposureCompensation", "exposureTime", "focusDistance", "sharpness"];

function defaultProfile() {
  return {
    id: "camera-1", name: "Camera 1", description: "", deviceId: "", deviceLabel: "", deviceOrigin: "", reconnectByLabel: false,
    rotation: 0,
    mirrorX: false, mirrorY: false, resolution: "auto", brightness: 100, contrast: 100, imageSharpness: 0, controls: {},
  };
}

function defaultSettings() {
  return {
    primaryId: "camera-1", profiles: [defaultProfile()], warmupEnabled: false, cropEnabled: true, archiveEnabled: false,
    archivePath: "", archiveFormat: "png", archiveTemplate: DEFAULT_TEMPLATE,
  };
}

function object(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object.");
  return value;
}

function text(value, maximum, label, required = false) {
  if (typeof value !== "string" || value.length > maximum || (required && !value.trim())) {
    throw new Error(`Invalid ${label}.`);
  }
  return value;
}

function number(value, min, max, label) {
  if (!Number.isFinite(value) || value < min || value > max) throw new Error(`Invalid ${label}.`);
  return value;
}

function boolean(value, label) {
  if (typeof value !== "boolean") throw new Error(`Invalid ${label}.`);
  return value;
}

function validateProfile(input) {
  const p = object(input);
  const id = text(p.id, 80, "profile ID", true);
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error("Invalid profile ID.");
  if (![0, 90, 180, 270].includes(p.rotation)) throw new Error("Invalid rotation.");
  if (!validResolution(p.resolution)) throw new Error("Invalid resolution.");
  const controlInput = object(p.controls ?? {});
  const controls = {};
  for (const key of CONTROL_NAMES) {
    if (controlInput[key] !== undefined) controls[key] = number(controlInput[key], -1e12, 1e12, key);
  }
  for (const key of ["exposureMode", "focusMode"]) {
    if (controlInput[key] !== undefined) {
      if (!MODES.has(controlInput[key])) throw new Error(`Invalid ${key}.`);
      controls[key] = controlInput[key];
    }
  }
  return {
    id, name: text(p.name, 100, "camera name", true).trim(),
    description: text(p.description, 1000, "camera description"),
    deviceId: text(p.deviceId, 512, "device ID"), deviceLabel: text(p.deviceLabel ?? "", 512, "device label"),
    deviceOrigin: text(p.deviceOrigin ?? "", 512, "device origin"),
    reconnectByLabel: boolean(p.reconnectByLabel ?? false, "device reconnection option"),
    rotation: p.rotation,
    mirrorX: boolean(p.mirrorX, "horizontal mirror"), mirrorY: boolean(p.mirrorY, "vertical mirror"),
    resolution: p.resolution, brightness: number(p.brightness ?? 100, 25, 200, "brightness"),
    contrast: number(p.contrast ?? 100, 25, 300, "contrast"), imageSharpness: number(p.imageSharpness ?? 0, 0, 100, "image sharpness"), controls,
  };
}

function validateSettings(input) {
  const value = object(input);
  if (!Array.isArray(value.profiles) || !value.profiles.length) throw new Error("At least one camera profile is required.");
  if (value.profiles.length > 50) throw new Error("Too many camera profiles.");
  const profiles = value.profiles.map(validateProfile);
  if (new Set(profiles.map(p => p.id)).size !== profiles.length) throw new Error("Duplicate profile ID.");
  if (new Set(profiles.map(p => p.name.toLowerCase())).size !== profiles.length) throw new Error("Camera names must be distinct.");
  if (!profiles.some(p => p.id === value.primaryId)) throw new Error("Select a primary camera.");
  const archivePath = text(value.archivePath, 4096, "archive folder").trim();
  if (archivePath && !path.isAbsolute(archivePath)) throw new Error("Enter an absolute archive folder path.");
  const archiveFormat = value.archiveFormat ?? "png";
  if (archiveFormat !== "png" && archiveFormat !== "jpeg") throw new Error("Select PNG or JPEG.");
  return {
    profiles, primaryId: value.primaryId, warmupEnabled: boolean(value.warmupEnabled ?? false, "camera warmup option"),
    cropEnabled: boolean(value.cropEnabled ?? true, "crop option"), archiveEnabled: boolean(value.archiveEnabled, "archive option"),
    archivePath, archiveFormat, archiveTemplate: validateTemplate(value.archiveTemplate ?? DEFAULT_TEMPLATE),
  };
}

function validateImage(input) {
  const image = object(input);
  if (image.type !== "image" || image.mimeType !== "image/jpeg" || typeof image.data !== "string" ||
      !image.data.length || image.data.length > MAX_IMAGE_LENGTH || !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) {
    throw new Error("Expected a JPEG photograph within the image size limit.");
  }
  const bytes = Buffer.from(image.data, "base64");
  if (bytes.toString("base64") !== image.data || bytes.length < 4 || bytes[0] !== 255 || bytes[1] !== 216 ||
      bytes.at(-2) !== 255 || bytes.at(-1) !== 217) throw new Error("Invalid JPEG data.");
  return { image: { type: "image", mimeType: "image/jpeg", data: image.data }, bytes };
}

function saveSettings(filename, value) {
  fs.mkdirSync(path.dirname(filename), { recursive: true });
  const temporary = `${filename}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + "\n", { flag: "wx" });
    fs.renameSync(temporary, filename);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

function loadSettings(filename) {
  try { return validateSettings(JSON.parse(fs.readFileSync(filename, "utf8"))); }
  catch (error) {
    if (error.code === "ENOENT") return defaultSettings();
    throw new Error(`Could not load camera settings: ${error.message}`);
  }
}

function activate(ctx) {
  registerWindowsCameras(ctx);
  const filename = path.join(ctx.dataDirectory, "settings.json");
  const archive = createPhotoArchive(ctx.dataDirectory, saveSettings);
  let settings = loadSettings(filename);
  let pending = null;

  const snapshot = () => ({ settings: structuredClone(settings), defaultArchivePath: archive.defaultPath, windows: process.platform === "win32" });

  function settle(request, error, result) {
    if (pending !== request) return;
    pending = null;
    clearTimeout(request.timer);
    request.signal?.removeEventListener("abort", request.cancel);
    if (error) {
      ctx.events.emit("capture-cancelled", { id: request.id });
      request.reject(error);
    } else request.resolve(result);
  }

  function requestCapture(profile, signal) {
    if (ctx.signal.aborted || signal?.aborted) throw new Error("Capture cancelled.");
    if (pending) throw new Error("Another camera capture is in progress.");
    if (!profile.deviceId || profile.deviceId === "default") throw new Error(`Choose a system camera for ${profile.name} in Camera Context settings.`);
    return new Promise((resolve, reject) => {
      const request = { id: randomUUID(), profile: structuredClone(profile), resolve, reject, signal, token: null };
      request.cancel = () => settle(request, new Error("Capture cancelled."));
      pending = request;
      request.timer = setTimeout(() => settle(request, new Error("Camera capture timed out. Keep LearnHarness open and check the camera connection.")), CAPTURE_TIMEOUT);
      signal?.addEventListener("abort", request.cancel, { once: true });
      ctx.events.emit("capture-requested", { id: request.id });
    });
  }

  ctx.handle("get-settings", snapshot);
  ctx.handle("save-settings", input => {
    const next = validateSettings(input);
    saveSettings(filename, next);
    settings = next;
    ctx.events.emit("settings-changed");
    return snapshot();
  });
  ctx.handle("record-photo", input => {
    const value = object(input);
    return archive.save(settings, validateImage(value.image).bytes, text(value.profileName, 100, "profile name", true), value.pngUploadId);
  });
  ctx.handle("validate-photo-template", input => validateTemplate(input?.template));
  ctx.handle("upload-photo-png", archive.upload);
  ctx.handle("discard-photo-png", input => archive.discard(input?.id));
  ctx.handle("claim-capture", input => {
    if (!pending || pending.id !== input?.id || pending.token) return null;
    pending.token = randomUUID();
    return { token: pending.token, profile: structuredClone(pending.profile), png: settings.archiveEnabled && settings.archiveFormat === "png" };
  });
  ctx.handle("complete-capture", input => {
    const request = pending;
    if (!request || request.id !== input?.id || request.token !== input?.token || !request.token) return false;
    if (typeof input.error === "string") {
      settle(request, new Error(input.error.slice(0, 500)));
      return true;
    }
    try {
      const photo = validateImage(input.image);
      const archived = archive.save(settings, photo.bytes, request.profile.name, input.pngUploadId);
      settle(request, null, { image: photo.image, profile: request.profile, ...archived });
    } catch (error) { settle(request, error); }
    return true;
  });

  ctx.registerInstructions({ agents: AGENTS, text: "Camera Context provides camera_context_capture for photographs of real-world learning materials, such as a notebook or whiteboard. Only use it when the learner explicitly asks for a photograph or asks you to look at physical materials through their camera. An explicit request authorizes taking the requested photograph; otherwise never activate the camera on your own. Select the profile using its name/description if the learner specifies a source; omit camera for the primary camera. Review the returned image as visual evidence and distinguish legible text from uncertain or unreadable text." });
  ctx.registerTools({ agents: AGENTS, create: () => [{
    name: TOOL_NAME,
    label: "Camera Context photograph",
    executionMode: "sequential",
    replay: "never",
    description: "Take one new photograph on the learner's explicit request. Camera profiles: " + settings.profiles.map(p => `${p.id} = ${p.name}${p.description ? ` (${p.description})` : ""}`).join("; ") + `. Omit camera to use ${settings.profiles.find(p => p.id === settings.primaryId).name}.`,
    parameters: { type: "object", properties: { camera: { type: "string", enum: settings.profiles.map(p => p.id), description: "Camera profile ID; omit for the primary camera." } }, additionalProperties: false },
    execute: async (_callId, input, signal) => {
      const profile = settings.profiles.find(p => p.id === (input?.camera ?? settings.primaryId));
      if (!profile) throw new Error("That camera profile no longer exists.");
      const result = await requestCapture(profile, signal);
      const message = `Photo captured using ${profile.name}.${result.warning ? ` ${result.warning}` : ""}`;
      return { content: [{ type: "text", text: message }, result.image], details: { profileName: profile.name, archived: result.archived ?? false, warning: result.warning } };
    },
  }] });
  ctx.cleanup(() => { archive.cleanup(); if (pending) settle(pending, new Error("Camera Context was disabled.")); });
}

module.exports = { activate, defaultProfile, defaultSettings, validateSettings, validateImage };
