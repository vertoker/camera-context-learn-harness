import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import net from "node:net";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const project = fileURLToPath(new URL("../", import.meta.url));
const hostRoot = process.env.LEARNHARNESS_SERVER ?? path.join(process.env.LOCALAPPDATA ?? "", "Programs/learnharness/resources/server/standalone");
const chromePath = process.env.CHROME_PATH ?? "C:/Program Files/Google/Chrome/Application/chrome.exe";
await fs.access(path.join(hostRoot, "server.js"));
await fs.access(chromePath);
const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "cc-host-smoke-"));
const data = path.join(temporary, "data");
const browserProfile = path.join(temporary, "browser");
const screenshots = process.env.CC_SCREENSHOT_DIR ?? path.join(project, "release");
const windowsCameras = process.env.CC_USE_WINDOWS_CAMERAS === "1";
const cameraLabel = process.env.CC_WINDOWS_CAMERA_LABEL;
const expectedDimensions = process.env.CC_EXPECT_CAMERA_DIMENSIONS;
const archive = path.join(temporary, "chosen-photo-folder");
const wait = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const reservation = net.createServer();
await new Promise(resolve => reservation.listen(0, "127.0.0.1", resolve));
const port = reservation.address().port;
await new Promise(resolve => reservation.close(resolve));
const url = `http://127.0.0.1:${port}`;
let server, chrome, socket;
let logs = "";

try {
  await fs.mkdir(path.join(data, "plugins", "camera-context"), { recursive: true });
  await fs.cp(path.join(project, "dist"), path.join(data, "plugins", "camera-context", "dist"), { recursive: true });
  if (!windowsCameras) await fs.mkdir(screenshots, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:LH_DESKTOP_|.*API_KEY$)/i.test(key)));
  if (process.platform === "win32" && !windowsCameras) {
    const pathKey = Object.keys(env).find(key => key.toLowerCase() === "path");
    if (pathKey) env[pathKey] = path.join(process.env.SystemRoot, "System32");
  }
  server = spawn(process.execPath, [path.join(hostRoot, "server.js")], {
    cwd: hostRoot, windowsHide: true,
    env: { ...env, PORT: String(port), HOSTNAME: "127.0.0.1", LH_DATA_DIR: data, LH_AUTH_FILE: path.join(temporary, "auth.json"), NODE_ENV: "production" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [server.stdout, server.stderr]) stream.on("data", chunk => { logs = (logs + chunk).slice(-6000); });
  let online = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(url + "/api/plugins")).ok) { online = true; break; } } catch { /* Waiting for host startup. */ }
    await wait(250);
  }
  assert.ok(online, "LearnHarness server did not start");
  async function put(endpoint, body) {
    const response = await fetch(url + endpoint, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    assert.ok(response.ok, `${endpoint} returned ${response.status}`);
  }
  await put("/api/plugins", { enabled: true });
  await put("/api/plugins/camera-context", { enabled: true });
  const info = await (await fetch(url + "/api/plugins")).json();
  assert.equal(info.plugins.find(item => item.id === "camera-context")?.status, "active");
  console.log("Host plugin status: active");

  chrome = spawn(chromePath, ["--headless=new", "--disable-gpu", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", "--remote-debugging-port=0", `--user-data-dir=${browserProfile}`, "--window-size=1100,760", "about:blank"], { windowsHide: true, stdio: "ignore" });
  let debugPort;
  for (let i = 0; i < 100; i++) {
    try { debugPort = Number((await fs.readFile(path.join(browserProfile, "DevToolsActivePort"), "utf8")).split("\n")[0]); break; } catch { await wait(100); }
  }
  assert.ok(debugPort, "Chromium did not start");
  const page = (await (await fetch(`http://127.0.0.1:${debugPort}/json/list`)).json()).find(item => item.type === "page");
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { socket.addEventListener("open", resolve, { once: true }); socket.addEventListener("error", reject, { once: true }); });
  let sequence = 0;
  const pending = new Map();
  const browserErrors = [];
  socket.addEventListener("message", event => {
    const message = JSON.parse(event.data);
    if (message.method === "Runtime.exceptionThrown") browserErrors.push(message.params.exceptionDetails.exception?.description ?? message.params.exceptionDetails.text);
    if (!pending.has(message.id)) return;
    const { resolve, reject, timer } = pending.get(message.id);
    clearTimeout(timer);
    pending.delete(message.id);
    if (message.error) reject(new Error(JSON.stringify(message.error))); else resolve(message.result);
  });
  function command(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out`)); }, 15000);
      pending.set(id, { resolve, reject, timer });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await command("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || "Browser evaluation failed");
    return result.result.value;
  }
  async function until(expression, label) {
    for (let i = 0; i < 100; i++) {
      const result = await evaluate(expression);
      if (result) return result;
      await wait(200);
    }
    throw new Error(`${label}: ${await evaluate("document.body.innerText.slice(0, 1000)")}${browserErrors.length ? ` ${browserErrors.slice(-3).join(" | ")}` : ""}`);
  }
  async function screenshot(name) {
    if (windowsCameras) return;
    const result = await command("Page.captureScreenshot", { format: "png" });
    await fs.writeFile(path.join(screenshots, name), Buffer.from(result.data, "base64"));
  }
  async function click(selector) {
    const point = await evaluate(`(() => { const element=document.querySelector(${JSON.stringify(selector)}); if (!element) return null; const rect=element.getBoundingClientRect(); return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}; })()`);
    assert.ok(point, `Missing click target ${selector}`);
    await command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
    await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
  }
  async function escape() {
    await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  }
  async function dragCorner(corner, xFraction, yFraction) {
    const { start, end } = await until(`(() => {
      const layer = document.querySelector(".cc-crop-layer");
      const canvas = layer.parentElement.querySelector("canvas");
      const image = layer.getBoundingClientRect();
      const scale = Math.min(canvas.clientWidth / canvas.width, canvas.clientHeight / canvas.height);
      if (Math.abs(image.width - canvas.width * scale) > 1 || Math.abs(image.height - canvas.height * scale) > 1) return false;
      const handle = layer.querySelector('[data-corner="${corner}"]');
      const rect = handle.getBoundingClientRect();
      const start = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
      if (document.elementFromPoint(start.x,start.y) !== handle) return false;
      return { start,
        end: { x: image.x + image.width * ${xFraction}, y: image.y + image.height * ${yFraction} } };
    })()`, `Crop handle ${corner} is not over the live image`);
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...start });
    await command("Input.dispatchMouseEvent", { type: "mousePressed", ...start, button: "left", buttons: 1, clickCount: 1 });
    await command("Input.dispatchMouseEvent", { type: "mouseMoved", ...end, button: "left", buttons: 1 });
    await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...end, button: "left", clickCount: 1 });
  }

  // The host's paperclip is desktop-only; stub just the bridge detection in the isolated browser.
  await command("Runtime.enable");
  await command("Page.addScriptToEvaluateOnNewDocument", { source: `window.lh={getPathForFile:()=>"", getAppVersion:()=>"0.9.3", chooseAttachmentFolder:async()=>${JSON.stringify(archive)}};` });
  await command("Emulation.setDeviceMetricsOverride", { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
  await command("Page.navigate", { url });
  await until('!!document.querySelector(\'[data-testid="attach-files"]\')', "Home composer did not load");
  await wait(1500);
  await evaluate(`window.lh={...window.lh,chooseAttachmentFolder:async()=>${JSON.stringify(archive)}}; true`);
  await evaluate('window.dispatchEvent(new CustomEvent("lh:open-plugin-settings",{detail:"camera-context"}));true');
  await until('!!document.querySelector(".cc-settings .cc-preview-stage") && !!document.querySelector(\'[data-plugin-setting="profile"]\')', "Native settings failed to mount");
  await until('Array.from(document.querySelectorAll(".cc-settings button")).some(b=>!b.disabled && !b.closest("[hidden]") && (b.textContent.trim()==="Enable camera access" || b.getAttribute("aria-label")==="Reload cameras")) || !!document.querySelector(\'[data-plugin-setting="source"] [aria-haspopup="menu"]:not(:disabled)\')', "Camera discovery did not initialize");
  if (windowsCameras) assert.ok(await evaluate('!!document.querySelector(\'.cc-field-with-action:has([data-plugin-setting="source"]) button[aria-label="Reload cameras"] svg\')'));
  await evaluate('Array.from(document.querySelectorAll(".cc-settings button")).find(b=>!b.disabled&&!b.closest("[hidden]")&&b.textContent.trim()==="Enable camera access")?.click();true');
  await until('!!document.querySelector(\'[data-plugin-setting="source"] [aria-haspopup="menu"]:not(:disabled)\')', "System camera picker did not become available");
  await click('[data-plugin-setting="source"] [aria-haspopup="menu"]');
  await until('!!document.querySelector(\'[role="menuitemradio"][value]:not([value=""])\')', "System camera option missing");
  if (cameraLabel) {
    await evaluate(`Array.from(document.querySelectorAll('[role="menuitemradio"][value]')).find(option=>option.querySelector('span')?.textContent.trim()===${JSON.stringify(cameraLabel)}).click();true`);
  } else await click('[role="menuitemradio"][value]:not([value=""])');
  await until('!!document.querySelector(".cc-settings canvas:not([hidden])") && document.querySelector(".cc-settings canvas").width>1', "Live settings preview failed");
  await until('/^\\d+ x \\d+ · [1-9]\\d* FPS$/.test(document.querySelector(".cc-preview-bar span")?.textContent)', "Settings resolution and FPS are missing");
  console.log("Settings preview:", await evaluate('document.querySelector(".cc-preview-bar span").textContent'));
  if (expectedDimensions) {
    assert.ok(await evaluate(`document.querySelector(".cc-preview-bar span").textContent.startsWith(${JSON.stringify(expectedDimensions + " ·")})`), "Auto must deliver the expected dimensions");
  }
  assert.ok(await evaluate('!!document.querySelector(\'.cc-preview-bar .cc-icon-toggle[data-active] button[aria-label="Stop preview"] svg\')'), "The live preview icon must indicate its active state");
  await click('.cc-preview-bar > div:last-child button');
  await until('document.querySelector(".cc-settings .cc-viewport[data-fullscreen]")?.getBoundingClientRect().width >= innerWidth - 4', "Settings preview did not fill the window");
  assert.ok(await evaluate('!!document.querySelector(\'.cc-preview-bar .cc-icon-toggle[data-active] button[aria-label="Exit full screen"] svg\')'), "The fullscreen icon must indicate its active state");
  await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
  assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'), "Stop preview", "Tab must reach the other fullscreen control");
  await escape();
  await until('!document.querySelector(".cc-viewport[data-fullscreen]")', "Settings preview did not exit fullscreen");
  assert.ok(await evaluate('!!document.querySelector(".cc-settings canvas:not([hidden])")'), "Escape must leave the settings and preview open");
  await screenshot("settings-preview.png");
  console.log("Native settings rows:", await evaluate('document.querySelectorAll(".cc-settings [data-plugin-setting]").length'));
  await evaluate('(() => {const slider=document.querySelector(\'[data-plugin-setting="brightness"] input[type="range"]\'); slider.closest("details").open=true; slider.scrollIntoView({block:"center"}); slider.focus(); return true;})()');
  assert.deepEqual(await evaluate('Array.from(document.querySelector(".cc-camera-columns > :first-child").querySelectorAll("[data-plugin-setting]")).slice(0,3).map(row=>row.dataset.pluginSetting)'), ["rotation", "mirrorX", "mirrorY"]);
  assert.ok(await evaluate('!!document.querySelector(\'.cc-camera-columns > :last-child [data-plugin-setting="brightness"]\')'));
  await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  await evaluate('(() => {document.querySelector(\'[data-plugin-setting="imageSharpness"] input[type="range"]\').focus(); return true;})()');
  await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "End", code: "End", windowsVirtualKeyCode: 35 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "End", code: "End", windowsVirtualKeyCode: 35 });
  await wait(1250);
  const saved = await (await fetch(url + "/api/plugins/camera-context/call", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "get-settings" }) })).json();
  assert.equal(saved.result.settings.profiles[0].brightness, 101, "The native slider must autosave");
  assert.equal(saved.result.settings.profiles[0].imageSharpness, 100, "Text sharpening must be enabled");
  await until('/^\\d+ x \\d+ · [1-9]\\d* FPS$/.test(document.querySelector(".cc-preview-bar span")?.textContent)', "Preview stopped after image adjustments");
  console.log("Preview after brightness and sharpening:", await evaluate('document.querySelector(".cc-preview-bar span").textContent'));
  assert.ok(saved.result.settings.profiles[0].deviceId && saved.result.settings.profiles[0].deviceLabel, "Selecting a camera stores its device ID and label");
  if (windowsCameras) assert.match(saved.result.settings.profiles[0].deviceId, /^@device_/, "The profile must bind a DirectShow device");
  await screenshot("settings-controls.png");
  await evaluate(`(() => {
    const warmup = document.querySelector('[data-plugin-setting="warmup"] button');
    warmup.closest("details").open = true;
    warmup.click();
    document.querySelector('[data-plugin-setting="archive"] button').click();
    return true;
  })()`);
  await until('!!document.querySelector(\'.cc-settings button[aria-label="Choose photo folder"]\')', "Folder picker button is missing");
  await evaluate('document.querySelector(\'.cc-settings button[aria-label="Choose photo folder"]\').click();true');
  await until(`document.querySelector('[data-plugin-setting="archivePath"] input').value === ${JSON.stringify(archive)}`, "Folder picker result was not applied");
  await escape();
  await until('!document.querySelector(".cc-settings")', "Settings did not close");
  await wait(300);
  // Browser-only mode may clear the preload stub during navigation. Restore
  // it in this isolated page and rerender the home composer by changing mode.
  await evaluate('window.lh={getPathForFile:()=>"", getAppVersion:()=>"0.9.3"}; true');
  await click('[data-testid="home-mode-practice"]');
  await click('[data-testid="home-mode-teach"]');
  await until('document.querySelector(\'[data-testid="attach-files"]\')?.getAttribute("aria-disabled")==="false"', "Desktop attachment bridge stub not active");
  console.log("Paperclip state:", await evaluate('(() => {const button=document.querySelector(\'[data-testid="attach-files"]\');return {disabled:button.getAttribute("aria-disabled"),expanded:button.getAttribute("aria-expanded"),bridge:typeof window.lh?.getPathForFile,editor:!!button.closest(\'[data-testid="composer"]\')?.querySelector(\'[role="textbox"][contenteditable="true"]\')};})()'));
  await click('[data-testid="attach-files"]');
  await wait(250);
  console.log("Paperclip after click:", await evaluate('({expanded:document.querySelector(\'[data-testid="attach-files"]\').getAttribute("aria-expanded"),menu:!!document.querySelector(\'[data-testid="attachment-popup"]\')})'));
  await until('!!document.querySelector("[data-camera-context-menu-item]")', "Native Camera menu item missing");
  console.log("Paperclip menu:", await evaluate('Array.from(document.querySelectorAll(\'[data-testid="attachment-popup"] button\')).map(b=>b.textContent)'));
  await click('[data-camera-context-menu-item]');
  await until('!!document.querySelector(".cc-capture-dialog canvas:not([hidden])") && Array.from(document.querySelectorAll(".cc-capture-dialog button")).some(b=>b.textContent.trim()==="Attach photo"&&!b.disabled)', "Native capture dialog failed");
  await until('document.querySelector(".cc-crop-layer:not([hidden])")?.querySelectorAll("button").length === 4', "Crop handles did not appear without a button");
  const cropFractions = () => evaluate(`["left", "top", "right", "bottom"].map(edge => parseFloat(document.querySelector(".cc-crop-layer").style.getPropertyValue("--crop-" + edge)) / 100)`);
  assert.deepEqual(await cropFractions(), [0, 0, 1, 1], "Crop must begin at the image edges");
  const checkCrop = (actual, expected) => actual.forEach((value, index) => {
    assert.ok(Math.abs(value - expected[index]) < 0.01, `Crop corner must track the pointer (${value} vs ${expected[index]})`);
  });
  await dragCorner("top-left", 0.1, 0.15);
  await dragCorner("bottom-right", 0.9, 0.85);
  const normalCrop = await cropFractions();
  checkCrop(normalCrop, [0.1, 0.15, 0.9, 0.85]);
  await click('.cc-capture-footer > div:nth-last-child(2) button');
  await until('document.querySelector(".cc-capture-dialog .cc-viewport[data-fullscreen]")?.getBoundingClientRect().width >= innerWidth - 4', "Capture preview did not fill the window");
  assert.deepEqual(await cropFractions(), normalCrop, "Crop must survive entering fullscreen");
  const uncropped = await evaluate('document.querySelector(".cc-capture-footer span").textContent.split(" · ")[0].split(" x ").map(Number)');
  if (expectedDimensions) assert.equal(uncropped.join(" x "), expectedDimensions);
  await dragCorner("top-left", 0.2, 0.25);
  await dragCorner("bottom-right", 0.8, 0.75);
  const [left, top, right, bottom] = await cropFractions();
  checkCrop([left, top, right, bottom], [0.2, 0.25, 0.8, 0.75]);
  await screenshot("capture-dialog.png");
  await click('.cc-capture-footer button[aria-label="Exit full screen"]');
  assert.deepEqual(await cropFractions(), [left, top, right, bottom], "Crop must survive leaving fullscreen");
  await evaluate('Array.from(document.querySelectorAll(".cc-capture-dialog button")).find(b=>b.textContent.trim()==="Attach photo").click();true');
  await until('document.querySelectorAll(\'[data-testid="pending-images"] li\').length===1', "Native attachment failed");
  const [width, height] = uncropped;
  const croppedWidth = Math.round(right * width) - Math.round(left * width);
  const croppedHeight = Math.round(bottom * height) - Math.round(top * height);
  await until(`(() => { const img=document.querySelector('[data-testid="pending-images"] img'); return Math.abs(img?.naturalWidth-${croppedWidth})<=1 && Math.abs(img?.naturalHeight-${croppedHeight})<=1; })()`, "Attached crop did not use the source resolution");
  const archiveFile = path.join(archive, "screenshot_1.png");
  let archived;
  for (let i = 0; i < 50; i++) {
    try {
      const bytes = await fs.readFile(archiveFile);
      if (bytes.toString("ascii", bytes.length - 8, bytes.length - 4) === "IEND") { archived = bytes; break; }
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    await wait(100);
  }
  assert.ok(archived, "The PNG archive must use the chosen folder and numbering");
  assert.equal(archived.toString("ascii", 12, 16), "IHDR");
  assert.ok(Math.abs(archived.readUInt32BE(16) - croppedWidth) <= 1 && Math.abs(archived.readUInt32BE(20) - croppedHeight) <= 1, "The PNG must preserve the full-resolution crop");
  await until('!document.querySelector(".cc-viewport[data-fullscreen]") && !document.fullscreenElement', "Attaching a photo did not exit fullscreen");
  console.log(`Actual LearnHarness settings, fullscreen, and native cropped draft/archive passed (${croppedWidth} x ${croppedHeight}).`);
} catch (error) {
  console.error(error.message);
  console.error(logs.slice(-3000));
  process.exitCode = 1;
} finally {
  socket?.close();
  chrome?.kill();
  server?.kill();
  await wait(1000);
  if (path.dirname(path.resolve(temporary)) === path.resolve(os.tmpdir()) && path.basename(temporary).startsWith("cc-host-smoke-")) {
    await fs.rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() => {});
  }
}
