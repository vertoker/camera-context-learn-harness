import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import windowsCamera from "../src/windows-camera.cjs";

test("DirectShow keeps distinct video devices with the same name, including OBS", () => {
  const output = [
    '[dshow @ ab] "Integrated Webcam" (video)',
    '[dshow @ ab]   Alternative name "@device_pnp_camera-a"',
    '[dshow @ ab] "Integrated Webcam" (video)',
    '[dshow @ ab]   Alternative name "@device_pnp_camera-b"',
    '[dshow @ ab] "OBS Virtual Camera" (video)',
    '[dshow @ ab]   Alternative name "@device_sw_obs"',
    '[dshow @ ab] "Microphone" (audio)',
    '[dshow @ ab]   Alternative name "@device_cm_audio"',
  ].join("\r\n");
  assert.deepEqual(windowsCamera.parseDevices(output), [
    { deviceId: "@device_pnp_camera-a", label: "Integrated Webcam" },
    { deviceId: "@device_pnp_camera-b", label: "Integrated Webcam" },
    { deviceId: "@device_sw_obs", label: "OBS Virtual Camera" },
  ]);
});

test("multipart frames are reconstructed across stdout chunks", () => {
  const stream = new EventEmitter();
  const frames = [];
  const first = Buffer.from([255, 216, 1, 2, 255, 217]);
  const next = Buffer.from([255, 216, 3, 4, 255, 217]);
  const header = Buffer.from("--ffmpeg\r\nContent-type: image/jpeg\r\nContent-length: 6\r\n\r\n");
  const data = Buffer.concat([header, first, Buffer.from("\r\n"), header, next]);
  windowsCamera.readFrames(stream, frame => frames.push(frame), assert.fail);
  for (let i = 0; i < data.length; i += 7) stream.emit("data", data.subarray(i, i + 7));
  assert.deepEqual(frames, [first, next]);
});

test("Auto prioritizes native 4K with the advertised input format and a 30 FPS request", () => {
  const osmo = { deviceId: "@device_pnp_vid_2ca3&pid_0023" };
  const modes = windowsCamera.parseModes([
    "[dshow @ ab] vcodec=mjpeg min s=1920x1080 fps=24 max s=1920x1080 fps=30",
    "[dshow @ ab] vcodec=mjpeg min s=3840x2160 fps=24 max s=3840x2160 fps=30",
    "[dshow @ ab] vcodec=h264 min s=3840x2160 fps=24 max s=3840x2160 fps=59.9999",
  ].join("\n"));
  assert.deepEqual(windowsCamera.captureModes(osmo, "auto", modes).slice(0, 2), [
    { size: "3840x2160", rate: 30, args: ["-video_size", "3840x2160", "-framerate", "30", "-vcodec", "h264"] },
    { size: "3840x2160", rate: 30, args: ["-video_size", "3840x2160", "-framerate", "30", "-vcodec", "mjpeg"] },
  ]);
  assert.deepEqual(windowsCamera.captureModes(osmo, "auto", []).slice(0, 1)[0].size, "3840x2160");
  const reopened = windowsCamera.captureModes(osmo, "auto", modes, "3840x2160");
  assert.deepEqual(reopened.slice(0, 2).map(mode => [mode.size, mode.args.at(-1)]), [
    ["3840x2160", "mjpeg"], ["3840x2160", "h264"],
  ]);
  assert.equal(windowsCamera.captureModes(osmo, "2160p", [], "3840x2160")[0].args.at(-1), "mjpeg");
});

test("an explicit 4K request does not select a differently sized native mode", () => {
  const camera = { deviceId: "@device_pnp_camera" };
  const modes = windowsCamera.parseModes([
    "[dshow @ ab] pixel_format=nv12 min s=1920x2160 fps=25 max s=1920x2160 fps=30",
    "[dshow @ ab] vcodec=mjpeg min s=2160x3840 fps=29.97 max s=2160x3840 fps=29.97",
  ].join("\n"));
  assert.deepEqual(windowsCamera.captureModes(camera, "2160p", modes).map(mode => mode.size), ["2160x3840"]);
  assert.deepEqual(windowsCamera.captureModes(camera, "3840x2160", modes), []);
  assert.equal(windowsCamera.validResolution("1920x2160"), true);
});
