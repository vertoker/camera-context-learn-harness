const { execFile, spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const { EventEmitter, once } = require("node:events");
const { promisify } = require("node:util");

const run = promisify(execFile);
const MAX_FRAME = 3 * 1024 * 1024;
const formats = new Map([["720p", "1280x720"], ["1080p", "1920x1080"], ["2160p", "3840x2160"]]);

function validResolution(value) {
  if (value === "auto" || formats.has(value)) return true;
  if (typeof value !== "string" || !/^\d{3,4}x\d{3,4}$/.test(value)) return false;
  return value.split("x").every(side => Number(side) >= 120 && Number(side) <= 3840);
}

function resolutionSizes(resolution) {
  const preset = formats.get(resolution);
  return preset ? [preset, preset.split("x").reverse().join("x")] : [resolution];
}

function parseDevices(output) {
  const devices = new Map();
  let label;
  let videoSection = false;
  for (const line of output.split(/\r?\n/)) {
    if (/\[dshow @ [^\]]+\] DirectShow (video|audio) devices/.test(line)) videoSection = line.includes("video devices");
    const name = /^\[dshow @ [^\]]+\]\s+"(.*)"(?:\s+\((video|audio|none)\))?\s*$/.exec(line);
    const alternative = /^\[dshow @ [^\]]+\]\s+Alternative name "(@device_.+)"\s*$/.exec(line);
    if (name) label = name[2] === "video" || (!name[2] && videoSection) ? name[1] : undefined;
    if (alternative && label) {
      const deviceId = alternative[1];
      devices.set(deviceId, { deviceId, label });
      label = undefined;
    }
  }
  return Array.from(devices.values());
}

function parseModes(output) {
  const modes = new Map();
  for (const match of output.matchAll(/(vcodec|pixel_format)=(\w+)\s+min s=(\d+x\d+) fps=([\d.]+)\s+max s=(\d+x\d+) fps=([\d.]+)/g)) {
    const [, format, value, minSize, minRate, maxSize, maxRate] = match;
    const low = Number(minRate);
    const high = Number(maxRate);
    if (!(low > 0 && high >= low)) continue;
    for (const size of new Set([minSize, maxSize])) {
      if (!validResolution(size)) continue;
      const rate = Math.max(low, Math.min(high, 30));
      const option = format === "vcodec" ? "-vcodec" : "-pixel_format";
      modes.set(`${size}/${value}/${rate}`, { size, option, value, rate });
    }
  }
  return [...modes.values()];
}

function isOsmoPocket3(device) {
  return /vid_2ca3&pid_0023/i.test(device.deviceId);
}

function captureModes(device, resolution, advertised, recentH264Size) {
  const automatic = resolution === "auto";
  const isPocket3 = isOsmoPocket3(device);
  const automaticSizes = [
    ...(advertised.length || isPocket3 ? resolutionSizes("2160p") : []),
    ...resolutionSizes("1080p"), ...resolutionSizes("720p"),
  ];
  const preferred = automatic ? automaticSizes : resolutionSizes(resolution);
  function osmoCodecs(size) {
    return size === recentH264Size ? ["mjpeg", "h264"] : ["h264", "mjpeg"];
  }
  function prioritized(mode) {
    const formats = isPocket3 && resolutionSizes("2160p").includes(mode.size) ?
      [...osmoCodecs(mode.size), "nv12", "yuyv422"] : ["mjpeg", "nv12", "yuyv422"];
    return [Math.abs(mode.rate - 30), formats.indexOf(mode.value) + 1 || formats.length + 1];
  }
  function byFormat(a, b) {
    const [aRate, aFormat] = prioritized(a);
    const [bRate, bFormat] = prioritized(b);
    return aRate - bRate || aFormat - bFormat;
  }
  if (advertised.length) {
    const sizes = automatic ? [...new Set([...preferred, ...advertised.map(mode => mode.size)])] : preferred;
    const modes = sizes.flatMap(size => advertised.filter(mode => mode.size === size).sort(byFormat).map(mode => ({
      args: ["-video_size", size, "-framerate", String(mode.rate), mode.option, mode.value],
      size, rate: mode.rate,
    })));
    return automatic ? [...modes, { args: [] }] : modes;
  }
  // Some virtual drivers do not enumerate their formats. A preset still stays exact.
  const modes = preferred.flatMap(size => {
    const dimensions = ["-video_size", size];
    const at30 = [...dimensions, "-framerate", "30"];
    const raw = [{ args: at30, size, rate: 30 }, { args: dimensions, size }];
    if (isPocket3 && resolutionSizes("2160p").includes(size)) {
      return osmoCodecs(size).map(codec => ({ args: [...at30, "-vcodec", codec], size, rate: 30 }));
    }
    return device.deviceId.startsWith("@device_sw_") ? raw : [{ args: [...at30, "-vcodec", "mjpeg"], size, rate: 30 }, ...raw];
  });
  return automatic ? [...modes, { args: [] }] : modes;
}

async function listDeviceModes(device) {
  try {
    const { stderr } = await run("ffmpeg", ["-hide_banner", "-list_options", "true", "-f", "dshow", "-i", `video=${device.deviceId}`],
      { timeout: 5000, windowsHide: true, maxBuffer: 256 * 1024 });
    return parseModes(stderr);
  } catch (error) {
    // The DirectShow command normally exits with code 1 after reporting its options.
    return typeof error.stderr === "string" ? parseModes(error.stderr) : [];
  }
}

async function listWindowsCameras() {
  if (process.platform !== "win32") return null;
  try {
    const { stderr } = await run("ffmpeg", ["-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"],
      { timeout: 5000, windowsHide: true, maxBuffer: 256 * 1024 });
    return parseDevices(stderr);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    // DirectShow's listing intentionally ends with a nonzero exit; "dummy" is not an input.
    if (error.code === 1 && /\[dshow @ /.test(error.stderr)) return parseDevices(error.stderr);
    throw new Error("Could not list Windows cameras. Check that FFmpeg supports DirectShow.");
  }
}

/** FFmpeg's multipart JPEG muxer supplies a length before each frame. */
function readFrames(stream, onFrame, onError) {
  let buffered = Buffer.alloc(0);
  let length = 0;
  stream.on("data", chunk => {
    buffered = buffered.length ? Buffer.concat([buffered, chunk]) : chunk;
    for (;;) {
      if (!length) {
        const end = buffered.indexOf("\r\n\r\n");
        if (end < 0 && buffered.length <= 512) return;
        const header = end < 0 ? "" : buffered.toString("ascii", 0, end);
        length = Number(/^Content-length: (\d+)\s*$/im.exec(header)?.[1]);
        if (!Number.isSafeInteger(length) || length <= 0 || length > MAX_FRAME) {
          onError(new Error("Windows camera returned an invalid or oversized frame."));
          return;
        }
        buffered = buffered.subarray(end + 4);
      }
      if (buffered.length < length) return;
      onFrame(buffered.subarray(0, length));
      buffered = buffered.subarray(length);
      length = 0;
    }
  });
}

function jpegSize(frame) {
  for (let offset = 2; offset + 4 <= frame.length && frame[offset] === 0xff;) {
    const marker = frame[offset + 1];
    if (marker === 0xda) break;
    const length = frame.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > frame.length) break;
    // FFmpeg's MJPEG encoder emits baseline JPEG frames.
    if (marker === 0xc0 && length >= 8) {
      return { width: frame.readUInt16BE(offset + 7), height: frame.readUInt16BE(offset + 5) };
    }
    offset += 2 + length;
  }
}

function registerWindowsCameras(ctx) {
  let current;
  let pendingList;
  let recentList;
  let recentOsmoH264;
  const modes = new Map();
  let generation = 0;
  let stopping = Promise.resolve();

  function list(refresh = false) {
    if (!refresh && !pendingList && recentList?.expires > Date.now()) return recentList.devices;
    pendingList ??= listWindowsCameras().then(devices => {
      recentList = { devices, expires: Date.now() + 10000 };
      return devices;
    }).finally(() => { pendingList = undefined; });
    return pendingList;
  }

  function modesFor(device) {
    const cached = modes.get(device.deviceId);
    if (cached && cached.expires > Date.now()) return cached.result;
    const result = listDeviceModes(device);
    modes.set(device.deviceId, { result, expires: Date.now() + 30000 });
    return result;
  }

  function close(session) {
    if (current !== session) return;
    current = undefined;
    if (session.osmoH264Size && !session.error) {
      recentOsmoH264 = { deviceId: session.deviceId, size: session.osmoH264Size, expires: Date.now() + 5000 };
    } else if (recentOsmoH264?.deviceId === session.deviceId) recentOsmoH264 = undefined;
    clearTimeout(session.lease);
    session.events.emit("update");
    if (session.child) {
      stopping = session.exited;
      session.child.kill();
    }
  }

  function keepAlive(session) {
    clearTimeout(session.lease);
    session.lease = setTimeout(() => close(session), 12000);
    session.lease.unref();
  }

  function capture(session, device, [mode, ...alternatives]) {
    // Cap fast sources without synthesizing frames for slower cameras.
    const capRate = "select='isnan(prev_selected_t)+gt(round(t*30),round(prev_selected_t*30))'";
    const scale = `scale=w='min(iw,${session.edge})':h='min(ih,${session.edge})':force_original_aspect_ratio=decrease:force_divisible_by=2:flags=fast_bilinear`;
    const rateLimit = mode.rate > 0 && mode.rate <= 30 ? "" : `${capRate},`;
    // DirectShow can send equal timestamps on distinct frames. Keep preview packets monotonic without interpolating frames.
    const previewFilter = `${rateLimit}${scale},setpts=N/(30*TB)`;
    const photoFilter = mode.rate ? `setpts=N/(${mode.rate}*TB),fps=4` : "fps=4";
    // Frame-threaded H.264 decoding queued about half a second of Osmo 4K
    // video on a 16-thread CPU. Slice threading avoids that decoder queue.
    const osmo4kH264 = isOsmoPocket3(device) && resolutionSizes("2160p").includes(mode.size) && mode.args.includes("h264");
    session.osmoH264Size = osmo4kH264 ? mode.size : undefined;
    const decoding = osmo4kH264 ? ["-threads:v", "2", "-thread_type:v", "slice"] : [];
    const child = spawn("ffmpeg", [
      "-hide_banner", "-loglevel", "error", "-nostdin", "-f", "dshow",
      ...mode.args, ...decoding, "-i", `video=${device.deviceId}`,
      "-an", "-vf", previewFilter,
      "-fps_mode", "passthrough", "-enc_time_base", "1:30", "-c:v", "mjpeg", "-q:v", "5", "-threads", "1",
      "-flush_packets", "1", "-f", "mpjpeg", "pipe:1",
      "-an", "-vf", photoFilter, "-c:v", "mjpeg", "-q:v", "3", "-threads", "1",
      "-flush_packets", "1", "-f", "mpjpeg", "pipe:3",
    ], { windowsHide: true, stdio: ["ignore", "pipe", "pipe", "pipe"] });
    session.child = child;
    session.exited = new Promise(resolve => child.once("close", resolve));
    let stderr = "";
    child.stderr.on("data", chunk => { stderr = (stderr + chunk.toString()).slice(-4096); });
    const startup = setTimeout(() => child.kill(), 4000);
    // On some Osmo reopens, H.264 keeps arriving without usable parameter sets.
    // Switch to the alternate 4K format sooner only when this stall is visible.
    const stalledH264 = osmo4kH264 ? setTimeout(() => {
      if (!session.frame && !session.photo && stderr.includes("non-existing PPS")) child.kill();
    }, 2500) : undefined;
    function failed(error) {
      if (current !== session || session.error) return;
      session.error = error;
      session.events.emit("update");
      child.kill();
    }
    readFrames(child.stdout, data => {
      if (current !== session || session.error) return;
      session.frame = { sequence: (session.frame?.sequence ?? 0) + 1, data };
      if (session.photo) clearTimeout(startup);
      session.events.emit("update");
    }, failed);
    readFrames(child.stdio[3], frame => {
      if (current !== session || session.error) return;
      if (!session.size) {
        const size = jpegSize(frame);
        if (!size) return;
        if (mode.size && `${size.width}x${size.height}` !== mode.size) {
          const expected = mode.size.replace("x", " x ");
          session.modeError = new Error(`${device.label} delivered ${size.width} x ${size.height} instead of ${expected}. Choose a resolution the camera supports.`);
          child.kill();
          return;
        }
        session.size = size;
        session.modeError = undefined;
      }
      session.photo = frame;
      if (session.frame) clearTimeout(startup);
      session.events.emit("photo");
    }, failed);
    child.on("error", () => failed(new Error("Could not start FFmpeg for the Windows camera.")));
    child.on("close", () => {
      clearTimeout(startup);
      clearTimeout(stalledH264);
      if (current !== session || session.error) return;
      const graphFailed = !session.frame && !session.photo && stderr.includes("Could not run graph");
      session.graphFailures = graphFailed ? session.graphFailures + 1 : 0;
      // A different format can still work, but don't reopen every advertised
      // mode when Windows refuses to start the graph for two formats in a row.
      if ((!session.frame || !session.photo) && alternatives.length && session.graphFailures < 2) {
        session.frame = undefined;
        session.photo = undefined;
        session.size = undefined;
        capture(session, device, alternatives);
      }
      else {
        const obsHint = /^OBS Virtual Camera$/i.test(device.label) ? " Start Virtual Camera in OBS." : "";
        const message = graphFailed ?
          `Windows could not start ${device.label}. Close other apps or previews using it. If it is free, reconnect it and try again.` :
          `Could not read ${device.label} in the selected mode. Check that it is connected and not in use.`;
        const modeError = !graphFailed && session.modeError;
        failed(modeError || new Error(message + obsHint));
      }
    });
  }

  ctx.handle("list-windows-cameras", () => list(true));
  ctx.handle("list-windows-camera-modes", async input => {
    const device = (await list())?.find(item => item.deviceId === input?.deviceId);
    if (!device) return [];
    if (input.refresh && !current) modes.delete(device.deviceId);
    return [...new Set((await modesFor(device)).map(mode => mode.size))];
  });
  ctx.handle("open-windows-camera", async input => {
    const { deviceId, resolution, edge = 1280 } = input ?? {};
    if (!validResolution(resolution)) throw new Error("Invalid camera resolution.");
    if (!Number.isInteger(edge) || edge < 640 || edge > 3840) throw new Error("Invalid camera preview size.");
    const request = ++generation;
    let devices = await list();
    if (!devices) throw new Error("Windows camera access requires FFmpeg with DirectShow on PATH.");
    let device = devices.find(item => item.deviceId === deviceId);
    if (!device) {
      devices = await list(true);
      device = devices?.find(item => item.deviceId === deviceId);
    }
    if (!device) throw new Error("The selected Windows camera is unavailable. Reconnect it or refresh the camera list.");
    if (ctx.signal.aborted || request !== generation) throw new Error("Camera opening was cancelled.");
    if (current) close(current);
    await stopping;
    const supported = await modesFor(device);
    if (ctx.signal.aborted || request !== generation) throw new Error("Camera opening was cancelled.");
    // The Pocket 3 can reopen H.264 without the parameter sets it needs to
    // decode. On an immediate reopen, try the other codec at the same size.
    const recentSize = recentOsmoH264?.deviceId === deviceId && recentOsmoH264.expires > Date.now() ? recentOsmoH264.size : undefined;
    const attempts = captureModes(device, resolution, supported, recentSize);
    if (!attempts.length) {
      const label = resolutionSizes(resolution)[0].replace("x", " x ");
      throw new Error(`${device.label} does not report a ${label} mode. Choose an available resolution in Camera Context settings.`);
    }
    const session = { id: randomUUID(), deviceId, edge, events: new EventEmitter(), graphFailures: 0 };
    current = session;
    keepAlive(session);
    capture(session, device, attempts);
    return { id: session.id, label: device.label };
  });
  ctx.handle("read-windows-camera", async input => {
    const session = current;
    if (!session || input?.id !== session.id) throw new Error("Windows camera preview closed.");
    keepAlive(session);
    if (!session.error && (!session.size || !(session.frame?.sequence > input.after))) {
      try { await once(session.events, "update", { signal: AbortSignal.timeout(1000) }); }
      catch (error) { if (error.name !== "AbortError") throw error; }
    }
    if (current !== session) throw new Error("Windows camera preview closed.");
    if (session.error) throw session.error;
    if (!session.size || !(session.frame?.sequence > input.after)) return null;
    return { sequence: session.frame.sequence, data: session.frame.data.toString("base64"), ...session.size };
  });
  ctx.handle("photo-windows-camera", async input => {
    const session = current;
    if (!session || input?.id !== session.id) throw new Error("Windows camera preview closed.");
    keepAlive(session);
    const photo = session.photo;
    if (!session.error) {
      try { await once(session.events, "photo", { signal: AbortSignal.timeout(1000) }); }
      catch (error) { if (error.name !== "AbortError") throw error; }
    }
    if (current !== session) throw new Error("Windows camera preview closed.");
    if (session.error) throw session.error;
    if (!session.photo || session.photo === photo) throw new Error("The Windows camera did not produce a new photograph.");
    return session.photo.toString("base64");
  });
  ctx.handle("close-windows-camera", input => {
    if (current && input?.id === current.id) close(current);
  });
  ctx.cleanup(() => { if (current) close(current); });
}

module.exports = { captureModes, parseDevices, parseModes, readFrames, registerWindowsCameras, validResolution };
