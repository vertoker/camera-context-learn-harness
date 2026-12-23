export const MAX_IMAGE_LENGTH = 4 * 1024 * 1024;
export const HARDWARE_CONTROLS = [
  ["exposureMode", "Exposure mode"], ["exposureCompensation", "Exposure compensation"],
  ["exposureTime", "Exposure time"], ["focusMode", "Focus mode"],
  ["focusDistance", "Focus distance"], ["sharpness", "Sharpness"],
];

const dimensions = { auto: [3840, 2160], "720p": [1280, 720], "1080p": [1920, 1080], "2160p": [3840, 2160] };

export function newProfile(name = "Camera 1") {
  return {
    id: crypto.randomUUID(), name, description: "", deviceId: "", rotation: 0,
    mirrorX: false, mirrorY: false, resolution: "auto", brightness: 100, contrast: 100, imageSharpness: 0, controls: {},
  };
}

function devices() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("Camera access is unavailable in this LearnHarness window.");
  return navigator.mediaDevices;
}

export async function listCameras() {
  return (await devices().enumerateDevices()).filter(device => device.kind === "videoinput");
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

/** A selected physical camera is opened exactly; only explicit setup preview may choose an unspecified device. */
export async function openCamera(profile, signal, { allowUnselected = false } = {}) {
  if (signal.aborted) throw abortError(signal);
  if (!profile.deviceId && !allowUnselected) throw new Error(`Choose a video source for ${profile.name} in Camera Context settings.`);
  const [width, height] = dimensions[profile.resolution] ?? dimensions.auto;
  const constraints = { audio: false, video: { width: { ideal: width }, height: { ideal: height }, ...(profile.deviceId ? { deviceId: { exact: profile.deviceId } } : {}) } };
  const stream = await abortable(devices().getUserMedia(constraints), signal, release);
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
    return { video, track, close };
  } catch (error) { close(); throw error; }
}

export function drawFrame(canvas, video, profile, maxEdge = Infinity) {
  const sourceWidth = video.videoWidth;
  const sourceHeight = video.videoHeight;
  if (!sourceWidth || !sourceHeight) throw new Error("The camera has not produced a video frame yet.");
  const scale = Math.min(1, maxEdge / Math.max(sourceWidth, sourceHeight));
  const width = Math.max(1, Math.round(sourceWidth * scale));
  const height = Math.max(1, Math.round(sourceHeight * scale));
  const sideways = profile.rotation === 90 || profile.rotation === 270;
  const outputWidth = sideways ? height : width;
  const outputHeight = sideways ? width : height;
  if (canvas.width !== outputWidth) canvas.width = outputWidth;
  if (canvas.height !== outputHeight) canvas.height = outputHeight;
  const context = canvas.getContext("2d", { alpha: false });
  if (!context) throw new Error("Could not create an image canvas.");
  context.save();
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.translate(canvas.width / 2, canvas.height / 2);
  context.scale(profile.mirrorX ? -1 : 1, profile.mirrorY ? -1 : 1);
  context.rotate(profile.rotation * Math.PI / 180);
  context.filter = `brightness(${profile.brightness ?? 100}%) contrast(${profile.contrast ?? 100}%)`;
  context.imageSmoothingQuality = "high";
  context.drawImage(video, -width / 2, -height / 2, width, height);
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

export function photograph(video, profile) {
  const canvas = document.createElement("canvas");
  let maxEdge = Math.max(video.videoWidth, video.videoHeight);
  while (maxEdge >= 640) {
    drawFrame(canvas, video, profile, maxEdge);
    for (const quality of [0.96, 0.9, 0.8]) {
      const data = canvas.toDataURL("image/jpeg", quality).split(",")[1];
      if (data && data.length <= MAX_IMAGE_LENGTH) return { type: "image", mimeType: "image/jpeg", data };
    }
    maxEdge = Math.floor(maxEdge * 0.8);
  }
  drawFrame(canvas, video, profile);
  const data = canvas.toDataURL("image/jpeg", 0.9).split(",")[1];
  if (!data || data.length > MAX_IMAGE_LENGTH) throw new Error("Could not encode the photograph within the image limit.");
  return { type: "image", mimeType: "image/jpeg", data };
}

export async function capturePhoto(profile, signal) {
  const captureSignal = AbortSignal.any([signal, AbortSignal.timeout(19000)]);
  const camera = await openCamera(profile, captureSignal);
  try {
    // Let automatic exposure and focus settle after opening a fresh stream.
    await delay(900, captureSignal);
    if (camera.track.readyState !== "live") throw new Error("The camera disconnected before a photograph could be taken.");
    if (camera.video.readyState < 2) throw new Error("The camera did not produce a usable frame.");
    return photograph(camera.video, profile);
  } finally { camera.close(); }
}

export function imageUrl(image) {
  return `data:${image.mimeType};base64,${image.data}`;
}
