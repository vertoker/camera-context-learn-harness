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
  if (req.url === "/") { res.setHeader("Content-Type", "text/html"); res.end('<!doctype html><meta charset="utf-8"><div id="settings"></div><div data-attachment-composer><form data-testid="composer"><div role="textbox" contenteditable="true">My working</div><button type="button" data-testid="attach-files" aria-expanded="false">Attach files</button></form></div>'); return; }
  const filename = req.url.slice(1);
  if (!["main.js", "assets/camera.js", "assets/settings.js", "assets/preview.js", "assets/preview-renderer.js", "assets/attachment.js", "assets/capture-dialog.js", "assets/crop.js"].includes(filename)) { res.writeHead(404).end(); return; }
  res.setHeader("Content-Type", "text/javascript");
  res.end(await readFile(join(root, filename)));
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const url = `http://127.0.0.1:${server.address().port}/`;
const testWebGL = process.env.CC_TEST_WEBGL === "1";
const graphics = testWebGL ? ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] : ["--disable-gpu"];
const chrome = spawn(browser, ["--headless=new", ...graphics, "--no-first-run", "--no-default-browser-check", "--use-fake-device-for-media-stream=device-count=2", "--use-fake-ui-for-media-stream", "--remote-debugging-port=0", `--user-data-dir=${profile}`, url], { windowsHide: true, stdio: "ignore" });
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
  // The DevTools target can advertise the URL before its renderer commits the navigation.
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Browser test page did not finish loading.")), 10000);
    const check = () => socket.send(JSON.stringify({ id: 2, method: "Runtime.evaluate", params: {
      expression: "document.readyState === 'complete' && !!document.querySelector('#settings')",
      returnByValue: true,
    } }));
    const receive = async event => {
      const response = JSON.parse(event.data);
      if (response.id !== 2) return;
      if (!response.result?.result?.value) {
        await wait(100);
        if (socket.readyState === WebSocket.OPEN) check();
        return;
      }
      clearTimeout(timer);
      socket.removeEventListener("message", receive);
      resolve();
    };
    socket.addEventListener("message", receive);
    check();
  });
  const report = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Browser test timed out.")), 60000);
    socket.addEventListener("message", event => {
      const response = JSON.parse(event.data);
      if (response.id !== 1) return;
      clearTimeout(timer);
      if (response.error || response.result.exceptionDetails) reject(new Error(response.result?.exceptionDetails?.exception?.description ?? JSON.stringify(response.error)));
      else resolve(response.result.result.value);
    });
    socket.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { awaitPromise: true, returnByValue: true, expression: `(${async function browserTest(testWebGL) {
      const assert = (condition, label) => { if (!condition) throw new Error(label); };
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
      const until = async (condition, label) => {
        for (let i = 0; i < 150; i++) { if (condition()) return; await wait(100); }
        throw new Error(label);
      };
      const { openCamera, newProfile, photograph, drawFrame, capturePhoto, imageUrl, requestCameraAccess, resolvedDeviceId } = await import("/assets/camera.js");
      if (testWebGL) {
        const { createPreviewRenderer } = await import("/assets/preview-renderer.js");
        const pattern = document.createElement("canvas");
        pattern.width = 5;
        pattern.height = 4;
        const paint = pattern.getContext("2d");
        paint.fillStyle = "#686358"; paint.fillRect(0, 0, 5, 4);
        paint.fillStyle = "#ba8139"; paint.fillRect(0, 0, 3, 2);
        paint.fillStyle = "#302a70"; paint.fillRect(0, 0, 2, 1);
        const frame = new Image();
        frame.src = pattern.toDataURL();
        await frame.decode();
        const adjustments = { ...newProfile(), rotation: 90, mirrorX: true, brightness: 83, contrast: 128, imageSharpness: 50 };
        const reference = document.createElement("canvas");
        drawFrame(reference, frame, adjustments);
        const expected = reference.getContext("2d").getImageData(0, 0, reference.width, reference.height).data;
        const target = document.createElement("canvas");
        const context = target.getContext.bind(target);
        target.getContext = (type, options) => context(type, { ...options, failIfMajorPerformanceCaveat: false });
        createPreviewRenderer(target).draw(frame, adjustments, 960);
        const gl = context("webgl");
        assert(gl && target.width === 4 && target.height === 5, "Accelerated preview should rotate its output");
        const actual = new Uint8Array(expected.length);
        gl.readPixels(0, 0, target.width, target.height, gl.RGBA, gl.UNSIGNED_BYTE, actual);
        const rowSize = target.width * 4;
        for (let y = 0; y < target.height; y++) {
          for (let x = 0; x < rowSize; x++) {
            assert(Math.abs(expected[y * rowSize + x] - actual[(target.height - 1 - y) * rowSize + x]) <= 3, "Accelerated preview must match the photograph effects");
          }
        }
      }
      const streams = [], requests = [];
      const media = navigator.mediaDevices;
      const originalGetUserMedia = media.getUserMedia.bind(media);
      const originalEnumerate = media.enumerateDevices.bind(media);
      let hideCameras = false;
      media.enumerateDevices = () => hideCameras ? Promise.resolve([{ kind: "videoinput", deviceId: "", label: "" }]) : originalEnumerate();
      media.getUserMedia = async constraints => {
        assert(constraints.audio === false, "Only video should be requested");
        requests.push(constraints);
        if (constraints.video === true) hideCameras = false;
        const stream = await originalGetUserMedia(constraints); streams.push(stream); return stream;
      };
      const controller = new AbortController();
      const sources = await requestCameraAccess(controller.signal);
      assert(sources.length === 2 && sources.every(source => source.label), "Chromium must expose two named system cameras");
      const [notebook, whiteboard] = sources;
      const enumerate = media.enumerateDevices;
      media.enumerateDevices = async () => [{ kind: "videoinput", deviceId: "", label: "" }];
      const limitedSources = await requestCameraAccess(controller.signal);
      media.enumerateDevices = enumerate;
      assert(limitedSources.length === 1 && limitedSources[0].detected && limitedSources[0].deviceId === notebook.deviceId, "A host hiding its device list must still expose the exact ID of the detected source");
      const profile = { ...newProfile("Notebook"), resolution: "720p", deviceId: notebook.deviceId };
      const preview = await openCamera(profile, controller.signal);
      await wait(200);
      const width = preview.video.videoWidth, height = preview.video.videoHeight;
      assert(width > 0 && height > 0 && profile.deviceId, "Fake camera should have a frame and a device ID");
      const rotated = photograph(preview.video, { ...profile, rotation: 90, brightness: 110, contrast: 130, imageSharpness: 35 });
      const bitmap = await createImageBitmap(await (await fetch(imageUrl(rotated))).blob());
      assert(bitmap.width === height && bitmap.height === width, "Rotation must swap image dimensions");
      bitmap.close(); preview.close();
      const pattern = document.createElement("canvas");
      pattern.width = 128;
      pattern.height = 80;
      const paint = pattern.getContext("2d");
      paint.fillStyle = "#210040";
      paint.fillRect(0, 0, 128, 80);
      paint.fillStyle = "#22d030";
      paint.fillRect(0, 40, 64, 40);
      const photographed = new Image();
      photographed.src = pattern.toDataURL();
      await photographed.decode();
      const cropped = photograph(photographed, { ...newProfile(), rotation: 90, mirrorX: true }, { left: 0.6, top: 0.125, right: 0.9, bottom: 0.375 });
      const cropImage = new Image();
      cropImage.src = imageUrl(cropped);
      await cropImage.decode();
      assert(cropImage.width === 24 && cropImage.height === 32, "Crop coordinates must use the rotated photograph's dimensions");
      paint.drawImage(cropImage, 0, 0);
      const [red, green, blue] = paint.getImageData(12, 16, 1, 1).data;
      assert(green > 180 && red < 60 && blue < 70, "The crop must retain the selected pixels after mirroring and rotation");
      assert(preview.track.readyState === "ended", "Closing preview must stop video tracks");
      const { image } = await capturePhoto(profile, controller.signal);
      assert(image.mimeType === "image/jpeg" && image.data.length > 100, "Capture returns native JPEG content");
      const oldBinding = { ...profile, deviceId: "previous-id", deviceLabel: notebook.label, deviceOrigin: "http://127.0.0.1:1", reconnectByLabel: true };
      assert(resolvedDeviceId(oldBinding, [{ deviceId: whiteboard.deviceId, label: notebook.label }, notebook]) === "previous-id", "A duplicate label must not rebind a camera");
      const recovered = await openCamera(oldBinding, controller.signal);
      assert(recovered.track.getSettings().deviceId === notebook.deviceId, "A unique binding must survive a new desktop port");
      recovered.close();
      const beforeMissing = requests.length;
      const missing = await openCamera({ ...profile, deviceId: "missing-camera" }, controller.signal).catch(error => error);
      assert(missing instanceof Error && missing.message.includes("unavailable"), "A missing camera reports its error");
      assert(requests.length === beforeMissing + 1 && requests.at(-1).video.deviceId.exact === "missing-camera", "A missing camera must never open another input");

      let settings = { primaryId: profile.id, profiles: [{ ...profile, deviceId: "" }, { ...newProfile("Whiteboard"), id: "board" }],
        cropEnabled: true, archiveEnabled: false, archivePath: "", archiveFormat: "png", archiveTemplate: "screenshot_{n}" };
      const captures = [], calls = [], completed = [], rows = new Map(), attachments = [];
      const contextController = new AbortController();
      let mountSettings, notification;
      const editor = document.querySelector('[role="textbox"]');
      const composer = editor.closest('form');
      const paperclip = composer.querySelector('[data-testid="attach-files"]');
      paperclip.onclick = () => {
        const previous = document.querySelector('[data-testid="attachment-popup"]');
        if (previous) { previous.remove(); paperclip.setAttribute("aria-expanded", "false"); return; }
        const popup = document.createElement("div");
        popup.setAttribute("data-testid", "attachment-popup"); popup.setAttribute("role", "menu");
        for (const label of ["Files", "Folder"]) { const button = document.createElement("button"); button.setAttribute("role", "menuitem"); button.textContent = label; popup.append(button); }
        paperclip.setAttribute("aria-expanded", "true"); document.body.append(popup);
      };
      editor.addEventListener("paste", event => {
        for (const file of event.clipboardData.files) {
          attachments.push(file);
          let list = composer.querySelector('[data-testid="pending-images"]');
          if (!list) { list = document.createElement("ul"); list.setAttribute("data-testid", "pending-images"); composer.prepend(list); }
          const item = document.createElement("li"); item.textContent = file.name; list.append(item);
        }
        event.preventDefault();
      });
      const ctx = {
        signal: contextController.signal,
        call: async (name, value) => {
          calls.push(name);
          if (name === "get-settings") return { settings, defaultArchivePath: "C:/test/photos" };
          if (name === "record-photo") { captures.push(value); return {}; }
          if (name === "claim-capture") return { token: "token", profile: settings.profiles[1] };
          if (name === "complete-capture") { completed.push(value); return true; }
          if (name === "save-settings") { settings = structuredClone(value); return { settings }; }
          throw new Error(name);
        },
        registerSettings(value) { mountSettings = value; }, onNotification(value) { notification = value; },
        registerToolRenderer() {}, cleanup() {},
        ui: {
          mountSettingsRows(slot, props) {
            const update = value => { for (const row of value.rows) rows.set(row.key, row); };
            update(props); return { update, dispose() {} };
          },
          mountButton(slot, props, { signal }) {
            const button = document.createElement("button"); button.type = "button"; slot.append(button);
            let current = props;
            const update = patch => { current = { ...current, ...patch }; button.textContent = current.label; button.disabled = !!current.disabled; };
            update(props);
            button.addEventListener("click", () => current.onClick(), { signal });
            return { update, dispose() { button.remove(); } };
          },
          openDialog(props) {
            const controller = new AbortController();
            const modal = document.createElement("div"); modal.setAttribute("data-plugin-ui-dialog", ""); document.body.append(modal);
            const cleanup = props.content(modal, controller.signal);
            const close = document.createElement("button"); close.textContent = "Close dialog"; modal.append(close);
            const dispose = () => { controller.abort(); cleanup?.(); modal.remove(); };
            close.onclick = () => { props.onClose?.(); dispose(); };
            return { dispose };
          },
        },
        app: { openSettings() {} },
      };
      const { activate } = await import("/main.js");
      hideCameras = true;
      const prior = streams.length;
      activate(ctx);
      await wait(50);
      assert(streams.length === prior, "Activation does not open a camera");
      const settingsController = new AbortController();
      const unmountSettings = await mountSettings(document.getElementById("settings"), settingsController.signal);
      const settingsButton = label => [...document.querySelectorAll("#settings button")].find(button => button.textContent === label && !button.closest("[hidden]"));
      settingsButton("Enable camera access").click();
      await until(() => rows.get("source").options.some(option => option.value === whiteboard.deviceId), "Permission must reveal both cameras");
      assert(settings.profiles.every(item => !item.deviceId) && rows.get("source").value === "", "Granting permission must not assign a camera");
      assert(streams.at(-1).getTracks().every(track => track.readyState === "ended"), "Permission check releases the temporary stream");
      rows.get("source").onChange(notebook.deviceId);
      await until(() => !document.querySelector("#settings canvas").hidden, "Settings preview did not start");
      assert(document.querySelector("#settings canvas").width > 1, "Preview displays a frame");
      await until(() => /^1280 x 720 · \d+ FPS$/.test(document.querySelector(".cc-preview-bar span").textContent), "Settings must show actual dimensions and processed FPS");
      assert(requests.at(-1).video.deviceId.exact === notebook.deviceId, "Settings preview opens the assigned camera exactly");
      assert(document.querySelector(".cc-workspace .cc-preview-stage"), "Preview is beside the profile controls");
      assert(rows.has("profile") && rows.has("resolution") && rows.has("imageSharpness"), "Native settings rows are used");
      rows.get("contrast").onChange(135); rows.get("brightness").onChange(110);
      rows.get("profile").onChange("board");
      assert(rows.get("source").value === "" && rows.get("brightness").value === 100, "A different profile keeps its own source and adjustments");
      assert(document.querySelector("#settings canvas").hidden, "The new profile does not show frames from the previous camera");
      rows.get("source").onChange(whiteboard.deviceId);
      rows.get("rotation").onChange("90");
      settingsButton("Make default").click();
      await until(() => settings.primaryId === "board" && settings.profiles[1].rotation === 90, "New default, source, and rotation must autosave");
      await until(() => settings.profiles[0].contrast === 135 && settings.profiles[0].brightness === 110, "Settings must autosave");
      assert(settings.profiles[0].deviceId === notebook.deviceId && settings.profiles[1].deviceId === whiteboard.deviceId, "Each system camera binding must be saved on its own profile");
      settingsController.abort(); unmountSettings?.();

      async function openMenu() {
        paperclip.click();
        await until(() => document.querySelector("[data-camera-context-menu-item]"), "Camera menu item missing");
        assert(document.querySelectorAll('[data-testid="attachment-popup"] button').length === 3, "Native menu contains Files, Folder and Camera");
      }
      async function openPicker() {
        document.querySelector("[data-camera-context-menu-item]").click();
        await until(() => document.querySelector(".cc-capture-dialog canvas"), "Camera dialog missing");
        const button = label => Array.from(document.querySelectorAll(".cc-capture-dialog button")).find(item => item.textContent === label);
        await until(() => !button("Attach photo").disabled, "Preview never became ready");
        return button;
      }
      await openMenu();
      const beforeCold = requests.length;
      await wait(150);
      assert(requests.length === beforeCold, "The menu must not start a camera when warmup is off");
      let button = await openPicker();
      assert(document.querySelectorAll(".cc-crop-layer:not([hidden]) .cc-crop-handle").length === 4, "Crop must be active without a button");
      await until(() => {
        const size = /^(\d+) x (\d+) · \d+ FPS$/.exec(document.querySelector(".cc-capture-footer span").textContent);
        return size && Number(size[1]) < Number(size[2]);
      }, "Capture preview reports portrait dimensions and processed FPS");
      button("Attach photo").click();
      await until(() => attachments.length === 1 && captures.length === 1, "Native image paste did not occur");
      assert(captures[0].profileName === "Whiteboard" && attachments[0].type === "image/jpeg", "Primary profile supplies a JPEG attachment");
      assert(requests.at(-1).video.deviceId.exact === whiteboard.deviceId, "Manual capture uses the default profile's source");
      const portrait = await createImageBitmap(attachments[0]);
      assert(portrait.height > portrait.width, "Manual capture applies the selected profile's rotation");
      portrait.close();
      assert(editor.textContent === "My working", "Native attachment preserves editor text");
      rows.get("warmup").onChange(true);
      rows.get("crop").onChange(false);
      await until(() => settings.warmupEnabled, "Warmup setting must autosave");
      const beforeWarm = streams.length;
      await openMenu();
      await until(() => streams.length === beforeWarm + 1, "Opening the menu must preload the default camera");
      assert(requests.at(-1).video.deviceId.exact === whiteboard.deviceId, "Warmup must use the primary profile");
      paperclip.click();
      await until(() => streams.at(-1).getTracks().every(track => track.readyState === "ended"), "Dismissing the menu must stop warmup");
      await openMenu();
      await until(() => streams.length === beforeWarm + 2, "Reopening the menu must warm a fresh stream");
      const beforePicker = requests.length;
      button = await openPicker();
      assert(requests.length === beforePicker, "Choosing Camera must reuse the preloaded stream");
      assert(!document.querySelector(".cc-crop-layer"), "Disabling crop must hide its controls in the next dialog");
      rows.get("captureProfile").onChange(profile.id);
      await until(() => !button("Attach photo").disabled, "Selected camera did not become ready");
      button("Attach photo").click();
      await until(() => attachments.length === 2 && captures.length === 2, "Second native attachment missing");
      assert(captures[1].profileName === "Notebook" && requests.at(-1).video.deviceId.exact === notebook.deviceId, "Manual switching uses the selected profile and its source");
      notification({ topic: "capture-requested", data: { id: "request" } });
      await until(() => completed.length === 1, "Agent request did not complete");
      assert(completed[0].image?.mimeType === "image/jpeg" && completed[0].token === "token" && requests.at(-1).video.deviceId.exact === whiteboard.deviceId, "Agent receives image from the selected profile's source");
      assert(streams.every(stream => stream.getTracks().every(track => track.readyState === "ended")), "Every camera stream must be released");
      contextController.abort(); controller.abort();
      return { fakeWebcam: width + "x" + height, captures: captures.length + completed.length, passed: true };
    }.toString()})(${testWebGL})` } }));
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
