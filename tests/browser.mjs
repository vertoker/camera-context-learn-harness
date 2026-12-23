import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../dist/", import.meta.url));
const browser = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"].find(p => p && existsSync(p));
assert.ok(browser, "Set CHROME_PATH to a Chromium or Chrome executable.");
const profile = await mkdtemp(join(tmpdir(), "camera-context-chromium-"));
const server = createServer(async (req, res) => {
  if (req.url === "/") { res.setHeader("Content-Type", "text/html"); res.end('<!doctype html><meta charset="utf-8"><div id="settings"></div><div id="toolbar"></div>'); return; }
  const filename = req.url.slice(1);
  if (!["main.js", "assets/camera.js", "assets/settings.js", "assets/drafts.js"].includes(filename)) { res.writeHead(404).end(); return; }
  res.setHeader("Content-Type", "text/javascript");
  res.end(await readFile(join(root, filename)));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const chrome = spawn(browser, ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--remote-debugging-port=0", `--user-data-dir=${profile}`, url], { windowsHide: true, stdio: "ignore" });
const exited = new Promise(resolve => chrome.once("exit", resolve));
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let socket;
try {
  let port;
  for (let attempt = 0; attempt < 100; attempt++) {
    try { port = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8")).split("\n")[0]); break; }
    catch { await wait(100); }
  }
  assert.ok(port, "Chromium did not start its debugging endpoint.");
  let page;
  for (let attempt = 0; attempt < 100; attempt++) {
    page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.type === "page" && p.url === url);
    if (page) break;
    await wait(100);
  }
  assert.ok(page, "Chromium did not load the test page.");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  const report = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Browser test timed out.")), 60000);
    socket.addEventListener("message", event => {
      const response = JSON.parse(event.data);
      if (response.id !== 1) return;
      clearTimeout(timer);
      if (response.error || response.result.exceptionDetails) reject(new Error(response.result?.exceptionDetails?.exception?.description ?? JSON.stringify(response.error)));
      else resolve(response.result.result.value);
    });
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { awaitPromise: true, returnByValue: true, expression: `(${async function browserTest() {
      const assert = (condition, label) => { if (!condition) throw new Error(label); };
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const until = async (condition, label) => {
        for (let i = 0; i < 150; i++) { if (condition()) return; await wait(100); }
        throw new Error(label);
      };
      const { openCamera, newProfile, photograph, capturePhoto, imageUrl } = await import("/assets/camera.js");
      const streams = [];
      const originalGetUserMedia = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async constraints => {
        assert(constraints.audio === false, "Only video should be requested");
        const stream = await originalGetUserMedia(constraints); streams.push(stream); return stream;
      };
      const controller = new AbortController();
      const profile = newProfile("Notebook"); profile.resolution = "720p";
      const preview = await openCamera(profile, controller.signal, { allowUnselected: true });
      profile.deviceId = preview.track.getSettings().deviceId;
      await wait(200);
      const width = preview.video.videoWidth, height = preview.video.videoHeight;
      assert(width > 0 && height > 0 && profile.deviceId, "Fake camera should have a frame and a device ID");
      const rotated = photograph(preview.video, { ...profile, rotation: 90, brightness: 110, contrast: 130, imageSharpness: 35 });
      const bitmap = await createImageBitmap(await (await fetch(imageUrl(rotated))).blob());
      assert(bitmap.width === height && bitmap.height === width, "Rotation must swap image dimensions");
      bitmap.close(); preview.close();
      assert(preview.track.readyState === "ended", "Closing preview must stop video tracks");
      const image = await capturePhoto(profile, controller.signal);
      assert(image.mimeType === "image/jpeg" && image.data.length > 100, "Capture returns native JPEG content");

      const settings = { primaryId: profile.id, profiles: [profile, { ...profile, id: "board", name: "Whiteboard" }], archiveEnabled: false, archivePath: "" };
      const captures = [], calls = [], completed = [];
      const contextController = new AbortController();
      let mountSettings, toolbar, interceptor, notification, menuItems;
      const ctx = {
        signal: contextController.signal,
        call: async (name, value) => {
          calls.push(name);
          if (name === "get-settings") return { settings, defaultArchivePath: "C:/test/photos" };
          if (name === "record-photo") { captures.push(value); return {}; }
          if (name === "claim-capture") return { token: "token", profile: settings.profiles[1] };
          if (name === "complete-capture") { completed.push(value); return true; }
          if (name === "save-settings") return { settings: value };
          throw new Error(name);
        },
        registerSettings(value) { mountSettings = value; }, registerTopBarItem(value) { toolbar = value; },
        registerSubmissionInterceptor(value) { interceptor = value; }, onNotification(value) { notification = value; },
        registerToolRenderer() {}, onResync() {}, cleanup() {}, refreshSubmissions() {},
        ui: { openMenu(anchor, props) { menuItems = props.items; return { dispose() {} }; }, openPopover() { return { dispose() {} }; } },
        app: { openSettings() {} },
      };
      const { activate } = await import("/main.js");
      const prior = streams.length;
      activate(ctx);
      await wait(50);
      assert(streams.length === prior, "Activation does not open a camera");
      const settingsController = new AbortController();
      await mountSettings(document.getElementById("settings"), settingsController.signal);
      assert(streams.length === prior, "Settings do not open a camera until requested");
      const findButton = label => Array.from(document.querySelectorAll("#settings button")).find(button => button.textContent === label);
      findButton("Start preview").click();
      await until(() => !document.querySelector("#settings canvas").hidden, "Settings preview did not start");
      assert(document.querySelector("#settings canvas").width > 1, "Preview displays a frame");
      findButton("Test photograph").click();
      await until(() => captures.length === 1, "Settings test photograph did not produce image");
      assert(document.querySelector("#settings .cc-test-photo img"), "Test photo is shown");
      settingsController.abort();

      const mountController = new AbortController();
      toolbar.mount(document.getElementById("toolbar"), { signal: mountController.signal, readContext: () => ({ surface: "session", sessionId: "chat" }) });
      const button = document.querySelector("#toolbar .cc-icon-button");
      button.click();
      await until(() => captures.length === 2, "Manual button did not capture");
      assert(captures[1].profileName === "Notebook", "Short click uses primary camera");
      assert(!document.querySelector("#toolbar .cc-pending-button").hidden, "Pending photograph is visible");
      let accepted;
      const result = interceptor.intercept({ type: "text", content: { text: "My answer", images: [] } }, { sessionId: "chat", onAccepted(callback) { accepted = callback; } });
      assert(result.content.images.length === 1 && result.content.images[0].mimeType === "image/jpeg", "Manual capture attaches a native image");
      accepted();
      assert(document.querySelector("#toolbar .cc-pending-button").hidden, "Acknowledgement removes captured draft");
      button.dispatchEvent(new PointerEvent("pointerdown", { button: 0, isPrimary: true }));
      await until(() => menuItems, "Long press did not open camera menu");
      button.dispatchEvent(new PointerEvent("pointerup")); button.click();
      assert(captures.length === 2, "Long press should not trigger primary capture");
      menuItems[1].onSelect();
      await until(() => captures.length === 3, "Profile selection did not capture");
      assert(captures[2].profileName === "Whiteboard", "Selected camera profile should be used");
      notification({ topic: "capture-requested", data: { id: "request" } });
      await until(() => completed.length === 1, "Agent request did not complete");
      assert(completed[0].image?.mimeType === "image/jpeg" && completed[0].token === "token", "Agent receives image from selected camera");
      assert(streams.every(stream => stream.getTracks().every(track => track.readyState === "ended")), "Every camera stream must be released");
      mountController.abort(); contextController.abort(); controller.abort();
      return { fakeWebcam: width + "x" + height, captures: captures.length + completed.length, passed: true };
    }.toString()})()` } }));
  });
  assert.equal(report.passed, true);
  console.log("Chromium camera and session workflow passed:", report);
} finally {
  socket?.close();
  chrome.kill();
  await Promise.race([exited, wait(3000)]);
  server.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
