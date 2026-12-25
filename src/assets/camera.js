export const MAX_IMAGE_LENGTH = 4 * 1024 * 1024;
export const HARDWARE_CONTROLS = [
  ["exposureMode", "Exposure mode"], ["exposureCompensation", "Exposure compensation"],
  ["exposureTime", "Exposure time"], ["focusMode", "Focus mode"],
  ["focusDistance", "Focus distance"], ["sharpness", "Sharpness"],
];

const dimensions = { auto: [1920, 1080], "720p": [1280, 720], "1080p": [1920, 1080], "2160p": [3840, 2160] };
const desktopOrigin = /^http:\/\/127\.0\.0\.1:\d+$/;
const resolvedDevices = new Map();

export function newProfile(name = "Camera 1") {
  return {
    id: crypto.randomUUID(), name, description: "", deviceId: "", deviceLabel: "", deviceOrigin: "", reconnectByLabel: false,
    rotation: 0,
    mirrorX: false, mirrorY: false, resolution: "auto", brightness: 100, contrast: 100, imageSharpness: 0, controls: {},
  };
}

function devices() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera access is unavailable in this LearnHarness window.");
  return navigator.mediaDevices;
}

export function isSystemCameraId(id) {
  return !!id && id !== "default";
}

export function isWindowsCameraId(id) {
  return typeof id === "string" && id.startsWith("@device_");
}

export function profileChoices(settings) {
  return settings.profiles.map(profile => ({
    value: profile.id,
    label: [
      profile.name,
      profile.id === settings.primaryId ? "Default" : "",
      isSystemCameraId(profile.deviceId) ? "" : "No source",
    ].filter(Boolean).join(" · "),
  }));
}

export async function listCameras() {
  const inputs = (await devices().enumerateDevices()).filter(device => device.kind === "videoinput" && isSystemCameraId(device.deviceId));
  return [...new Map(inputs.map(device => [device.deviceId, device])).values()];
}

function canReconnect(profile) {
  return profile.reconnectByLabel && profile.deviceLabel && profile.deviceOrigin !== location.origin &&
    desktopOrigin.test(profile.deviceOrigin) && desktopOrigin.test(location.origin);
}

export function resolvedDeviceId(profile, sources) {
  if (!canReconnect(profile)) return profile.deviceId;
  if (sources.some(source => source.deviceId === profile.deviceId)) return profile.deviceId;
  // LearnHarness Desktop uses a new loopback port on launch. Browser device IDs are origin-specific.
  // Once matched, keep using this exact ID for the rest of this window's lifetime.
  const key = `${profile.deviceOrigin}/${profile.deviceId}`;
  if (resolvedDevices.has(key)) return resolvedDevices.get(key);
  const matching = sources.filter(source => source.label === profile.deviceLabel);
  if (matching.length !== 1) return profile.deviceId;
  const id = matching[0].deviceId;
  resolvedDevices.set(key, id);
  return id;
}

function unavailableCamera(profile) {
  return new Error(`The system camera for ${profile.name} is unavailable. Reconnect it or reselect it in Camera Context settings.`);
}

export async function requestCameraAccess(signal) {
  const scope = AbortSignal.any([signal, AbortSignal.timeout(19000)]);
  if (scope.aborted) throw abortError(scope);
  try {
    const stream = await abortable(devices().getUserMedia({ audio: false, video: true }), scope, release);
    try {
      const list = await abortable(listCameras(), scope);
      if (list.length) return list;
      // Some Electron hosts hide the complete device list even while camera access is granted.
      const track = stream.getVideoTracks()[0];
      const id = track?.getSettings?.().deviceId;
      return isSystemCameraId(id) ? [{ deviceId: id, label: track.label, detected: true }] : [];
    } finally { release(stream); }
  } catch (error) {
    if (error.name === "NotAllowedError") throw new Error("Camera access was denied. Allow it in LearnHarness or your system settings, then try again.");
    if (error.name === "NotFoundError") throw new Error("No system cameras were found.");
    throw error;
  }
}

function abortError(signal) {
  return signal.reason ?? new DOMException("Camera capture cancelled", "AbortError");
}

function abortable(promise, signal, onLateValue) {
  return new Promise((resolve, reject) => {
    const abort = () => reject(abortError(signal));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
    promise.then(value => {
      signal.removeEventListener("abort", abort);
      if (signal.aborted) onLateValue?.(value);
      else resolve(value);
    }, error => {
      signal.removeEventListener("abort", abort);
      reject(error);
    });
  });
}

function release(stream) {
  for (const track of stream.getTracks()) track.stop();
}

function delay(milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(abortError(signal)); return; }
    const abort = () => { clearTimeout(timer); reject(abortError(signal)); };
    const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, milliseconds);
    signal.addEventListener("abort", abort, { once: true });
  });
}

export function supportedControls(track) {
  const capabilities = track.getCapabilities?.() ?? {};
  const supported = {};
  for (const [key] of HARDWARE_CONTROLS) {
    const value = capabilities[key];
    if (Array.isArray(value) && value.length > 1) supported[key] = value;
    else if (value && Number.isFinite(value.min) && Number.isFinite(value.max) && value.max > value.min) supported[key] = value;
  }
  return supported;
}

export async function applyCameraControls(track, controls) {
  const capabilities = supportedControls(track);
  const advanced = {};
  for (const [key, capability] of Object.entries(capabilities)) {
    const value = controls[key];
    if (Array.isArray(capability)) {
      if (capability.includes(value)) advanced[key] = value;
    } else if (Number.isFinite(value)) {
      const bounded = Math.min(capability.max, Math.max(capability.min, value));
      const stepped = capability.step > 0 ? capability.min + Math.round((bounded - capability.min) / capability.step) * capability.step : bounded;
      advanced[key] = Math.min(capability.max, Math.max(capability.min, stepped));
    }
  }
  if (Object.keys(advanced).length) {
    const existing = track.getConstraints?.() ?? {};
    await track.applyConstraints({ ...existing, advanced: [advanced] });
  }
}

export async function openCamera(profile, signal) {
  if (signal.aborted) throw abortError(signal);
  if (!isSystemCameraId(profile.deviceId)) throw new Error(`Choose a system camera for ${profile.name} in Camera Context settings.`);
  const explicitSize = /^\d+x\d+$/.test(profile.resolution);
  const [width, height] = explicitSize ? profile.resolution.split("x").map(Number) : dimensions[profile.resolution] ?? dimensions.auto;
  const sizeConstraint = explicitSize ? "exact" : "ideal";
  const id = canReconnect(profile) ? resolvedDeviceId(profile, await abortable(listCameras(), signal)) : profile.deviceId;
  if (signal.aborted) throw abortError(signal);
  const constraints = { audio: false, video: { width: { [sizeConstraint]: width }, height: { [sizeConstraint]: height }, frameRate: { ideal: 30, max: 30 }, deviceId: { exact: id } } };
  let stream;
  try { stream = await abortable(devices().getUserMedia(constraints), signal, release); }
  catch (error) {
    if (error.name === "OverconstrainedError" && ["width", "height"].includes(error.constraint)) {
      throw new Error(`The system camera for ${profile.name} does not support ${width} x ${height}.`);
    }
    if (error.name === "NotFoundError" || error.name === "OverconstrainedError") {
      throw unavailableCamera(profile);
    }
    if (error.name === "NotAllowedError") throw new Error("Camera access was denied. Check the camera permissions for LearnHarness.");
    throw error;
  }
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  const track = stream.getVideoTracks()[0];
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    signal.removeEventListener("abort", close);
    video.pause();
    video.srcObject = null;
    release(stream);
  };
  signal.addEventListener("abort", close, { once: true });
  try {
    if (!track) throw new Error("The selected device did not provide a video track.");
    if (signal.aborted) throw abortError(signal);
    await abortable(applyCameraControls(track, profile.controls ?? {}), signal);
    await abortable(video.play(), signal);
    if (signal.aborted) throw abortError(signal);
    return {
      video, track, label: track.label, close,
      get live() { return track.readyState === "live"; },
      get frame() { return video.readyState >= 2 && video.videoWidth ? video : undefined; },
      get size() { return frameSize(video); },
    };
  } catch (error) { close(); throw error; }
}

async function openWindowsCamera(profile, signal, ctx, edge) {
  const { id, label } = await abortable(
    ctx.call("open-windows-camera", { deviceId: profile.deviceId, resolution: profile.resolution, edge }),
    signal,
    session => { void ctx.call("close-windows-camera", { id: session.id }).catch(() => {}); },
  );
  let live = true;
  let frame, error, size;
  let after = 0;
  function close() {
    if (!live) return;
    live = false;
    signal.removeEventListener("abort", close);
    void ctx.call("close-windows-camera", { id }).catch(() => {});
  }
  signal.addEventListener("abort", close, { once: true });
  async function decodeFrame(data) {
    const image = new Image();
    image.src = `data:image/jpeg;base64,${data}`;
    await abortable(image.decode(), signal);
    return image;
  }
  async function readFrame() {
    const next = await abortable(ctx.call("read-windows-camera", { id, after }), signal);
    if (!live || !next) return;
    const image = await decodeFrame(next.data);
    if (live) {
      after = next.sequence;
      size = [next.width, next.height];
      frame = image;
    }
  }
  try {
    if (signal.aborted) throw abortError(signal);
    while (!frame) await readFrame();
  } catch (cause) { close(); throw cause; }
  void (async () => {
    try { while (live) await readFrame(); }
    catch (cause) { error = cause; close(); }
  })();
  return {
    label, close,
    get live() { return live; },
    get frame() { return frame; },
    get size() { return size; },
    get error() { return error; },
    async photoFrame() {
      const data = await abortable(ctx.call("photo-windows-camera", { id }), signal);
      return decodeFrame(data);
    },
  };
}

export function openProfileCamera(profile, signal, ctx, edge) {
  if (signal.aborted) throw abortError(signal);
  return isWindowsCameraId(profile.deviceId) ? openWindowsCamera(profile, signal, ctx, edge) : openCamera(profile, signal);
}

export function frameSize(frame) {
  return [frame.videoWidth ?? frame.naturalWidth, frame.videoHeight ?? frame.naturalHeight];
}

export function frameGeometry(frame, rotation, maxEdge) {
  const [sourceWidth, sourceHeight] = frameSize(frame);
  if (!sourceWidth || !sourceHeight) throw new Error("The camera has not produced a video frame yet.");
  const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const sideways = rotation === 90 || rotation === 270;
  return { width, height, outputWidth: sideways ? height : width, outputHeight: sideways ? width : height };
}

export function drawFrame(canvas, frame, profile, maxEdge = Infinity) {
  const { width, height, outputWidth, outputHeight } = frameGeometry(frame, profile.rotation, maxEdge);
  if (canvas.width !== outputWidth) canvas.width = outputWidth;
  if (canvas.height !== outputHeight) canvas.height = outputHeight;
  const context = canvas.getContext("2d", { alpha: false, willReadFrequently: maxEdge !== Infinity });
  if (!context) throw new Error("Could not create an image canvas.");
  context.save();
  context.translate(canvas.width / 2, canvas.height / 2);
  context.scale(profile.mirrorX ? -1 : 1, profile.mirrorY ? -1 : 1);
  context.rotate(profile.rotation * Math.PI / 180);
  context.filter = `brightness(${profile.brightness ?? 100}%) contrast(${profile.contrast ?? 100}%)`;
  context.imageSmoothingQuality = "high";
  context.drawImage(frame, -width / 2, -height / 2, width, height);
  context.restore();
  if (profile.imageSharpness > 0) {
    const image = context.getImageData(0, 0, canvas.width, canvas.height);
    sharpenPixels(image, profile.imageSharpness);
    context.putImageData(image, 0, 0);
  }
}

/** A conservative local edge enhancement for text; the neutral setting leaves pixels untouched. */
export function sharpenPixels(image, strength) {
  if (strength <= 0) return;
  const { width, height, data } = image;
  const original = new Uint8ClampedArray(data);
  const amount = strength / 100;
  const stride = width * 4;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const index = y * stride + x * 4;
      for (let channel = 0; channel < 3; channel++) {
        const i = index + channel;
        const center = original[i];
        const neighbors = (original[i - 4] + original[i + 4] + original[i - stride] + original[i + stride]) / 4;
        data[i] = center + amount * (center - neighbors);
      }
    }
  }
}

function encodePhotograph(frame, profile, { crop, png = false } = {}) {
  const canvas = document.createElement("canvas");
  const output = crop ? document.createElement("canvas") : canvas;
  let archivePng;
  function render(maxEdge) {
    drawFrame(canvas, frame, profile, maxEdge);
    if (crop) {
      // Crop in the same oriented and mirrored coordinates as the live preview.
      const x = Math.min(canvas.width - 1, Math.round(canvas.width * crop.left));
      const y = Math.min(canvas.height - 1, Math.round(canvas.height * crop.top));
      output.width = Math.max(1, Math.round(canvas.width * crop.right) - x);
      output.height = Math.max(1, Math.round(canvas.height * crop.bottom) - y);
      output.getContext("2d", { alpha: false }).drawImage(
        canvas, x, y, output.width, output.height, 0, 0, output.width, output.height,
      );
    }
    // Snapshot the full-size crop before any downscaling for the JPEG transport.
    if (png && !archivePng) archivePng = new Promise(resolve => output.toBlob(resolve, "image/png"));
  }
  function encode(quality) {
    const data = output.toDataURL("image/jpeg", quality).split(",")[1];
    if (data && data.length <= MAX_IMAGE_LENGTH) return { image: { type: "image", mimeType: "image/jpeg", data }, archivePng };
  }
  let maxEdge = Math.max(...frameSize(frame));
  while (maxEdge >= 640) {
    render(maxEdge);
    for (const quality of [0.96, 0.9, 0.8]) {
      const photo = encode(quality);
      if (photo) return photo;
    }
    maxEdge = Math.floor(maxEdge * 0.8);
  }
  render(Infinity);
  const photo = encode(0.9);
  if (!photo) throw new Error("Could not encode the photograph within the image limit.");
  return photo;
}

export function photograph(frame, profile, crop) {
  return encodePhotograph(frame, profile, { crop }).image;
}

export async function photographCamera(camera, profile, options) {
  if (!camera.live) throw camera.error ?? new Error("The camera disconnected before a photograph could be taken.");
  const frame = camera.photoFrame ? await camera.photoFrame() : camera.frame;
  if (!frame) throw new Error("The camera did not produce a usable frame.");
  return encodePhotograph(frame, profile, options);
}

export async function capturePhoto(profile, signal, ctx, options) {
  const captureSignal = AbortSignal.any([signal, AbortSignal.timeout(19000)]);
  const camera = await openProfileCamera(profile, captureSignal, ctx);
  try {
    // Let automatic exposure and focus settle after opening a fresh stream.
    await delay(900, captureSignal);
    return await photographCamera(camera, profile, options);
  } finally { camera.close(); }
}

export function imageUrl(image) {
  return `data:${image.mimeType};base64,${image.data}`;
}
