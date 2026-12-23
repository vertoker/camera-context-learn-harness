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
  if (!["main.js", "assets/camera.js", "assets/settings.js", "assets/preview.js", "assets/attachment.js", "assets/capture-dialog.js"].includes(filename)) { res.writeHead(404).end(); return; }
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

      let settings = { primaryId: profile.id, profiles: [profile, { ...profile, id: "board", name: "Whiteboard" }], archiveEnabled: false, archivePath: "" };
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
      const prior = streams.length;
      activate(ctx);
      await wait(50);
      assert(streams.length === prior, "Activation does not open a camera");
      const settingsController = new AbortController();
      const unmountSettings = await mountSettings(document.getElementById("settings"), settingsController.signal);
      await until(() => !document.querySelector("#settings canvas").hidden, "Settings preview did not start");
      assert(document.querySelector("#settings canvas").width > 1, "Preview displays a frame");
      assert(document.querySelector(".cc-settings").firstElementChild.querySelector(".cc-preview-stage"), "Preview must be above settings");
      assert(rows.has("profile") && rows.has("resolution") && rows.has("textSharpness"), "Native settings rows are used");
      rows.get("contrast").onChange(135); rows.get("brightness").onChange(110);
      await until(() => settings.profiles[0].contrast === 135 && settings.profiles[0].brightness === 110, "Settings must autosave");
      settingsController.abort(); unmountSettings?.();

      async function openPicker() {
        paperclip.click();
        await until(() => document.querySelector("[data-camera-context-menu-item]"), "Camera menu item missing");
        assert(document.querySelectorAll('[data-testid="attachment-popup"] button').length === 3, "Native menu contains Files, Folder and Camera");
        document.querySelector("[data-camera-context-menu-item]").click();
        await until(() => document.querySelector(".cc-capture-dialog canvas"), "Camera dialog missing");
        const button = label => Array.from(document.querySelectorAll(".cc-capture-dialog button")).find(item => item.textContent === label);
        await until(() => !button("Attach photo").disabled, "Preview never became ready");
        return button;
      }
      let button = await openPicker();
      button("Attach photo").click();
      await until(() => attachments.length === 1 && captures.length === 1, "Native image paste did not occur");
      assert(captures[0].profileName === "Notebook" && attachments[0].type === "image/jpeg", "Primary profile supplies a JPEG attachment");
      assert(editor.textContent === "My working", "Native attachment preserves editor text");
      button = await openPicker(); button("Whiteboard").click();
      await until(() => !button("Attach photo").disabled, "Selected camera did not become ready");
      button("Attach photo").click();
      await until(() => attachments.length === 2 && captures.length === 2, "Second native attachment missing");
      assert(captures[1].profileName === "Whiteboard", "Selected camera profile should be used");
      notification({ topic: "capture-requested", data: { id: "request" } });
      await until(() => completed.length === 1, "Agent request did not complete");
      assert(completed[0].image?.mimeType === "image/jpeg" && completed[0].token === "token", "Agent receives image from selected camera");
      assert(streams.every(stream => stream.getTracks().every(track => track.readyState === "ended")), "Every camera stream must be released");
      contextController.abort(); controller.abort();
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
