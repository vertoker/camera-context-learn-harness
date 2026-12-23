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
const release = path.join(project, "release");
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
  await fs.mkdir(release, { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:LH_DESKTOP_|.*API_KEY$)/i.test(key)));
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
    for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await wait(200); }
    throw new Error(`${label}: ${await evaluate("document.body.innerText.slice(0, 1000)")}${browserErrors.length ? ` ${browserErrors.slice(-3).join(" | ")}` : ""}`);
  }
  async function screenshot(name) {
    const result = await command("Page.captureScreenshot", { format: "png" });
    await fs.writeFile(path.join(release, name), Buffer.from(result.data, "base64"));
  }
  async function click(selector) {
    const point = await evaluate(`(() => { const element=document.querySelector(${JSON.stringify(selector)}); if (!element) return null; const rect=element.getBoundingClientRect(); return {x:rect.x+rect.width/2,y:rect.y+rect.height/2}; })()`);
    assert.ok(point, `Missing click target ${selector}`);
    await command("Input.dispatchMouseEvent", { type: "mousePressed", ...point, button: "left", clickCount: 1 });
    await command("Input.dispatchMouseEvent", { type: "mouseReleased", ...point, button: "left", clickCount: 1 });
  }

  // The host's paperclip is desktop-only; stub just the bridge detection in the isolated browser.
  await command("Runtime.enable");
  await command("Page.addScriptToEvaluateOnNewDocument", { source: 'window.lh={getPathForFile:()=>"", getAppVersion:()=>"0.9.3"};' });
  await command("Emulation.setDeviceMetricsOverride", { width: 1100, height: 760, deviceScaleFactor: 1, mobile: false });
  await command("Page.navigate", { url });
  await until('!!document.querySelector(\'[data-testid="attach-files"]\')', "Home composer did not load");
  await wait(1500);
  await evaluate('window.dispatchEvent(new CustomEvent("lh:open-plugin-settings",{detail:"camera-context"}));true');
  await until('!!document.querySelector(".cc-settings .cc-preview-stage") && !!document.querySelector(\'[data-plugin-setting="profile"]\')', "Native settings failed to mount");
  await evaluate('Array.from(document.querySelectorAll(".cc-settings button")).find(b=>b.textContent.trim()==="Enable camera access").click();true');
  await until('!!document.querySelector(".cc-settings canvas:not([hidden])") && document.querySelector(".cc-settings canvas").width>1', "Live settings preview failed");
  await wait(1000);
  await screenshot("settings-preview.png");
  console.log("Native settings rows:", await evaluate('document.querySelectorAll(".cc-settings [data-plugin-setting]").length'));
  await evaluate('(() => {const slider=document.querySelector(\'[data-plugin-setting="brightness"] input[type="range"]\'); slider.scrollIntoView({block:"center"}); slider.focus(); return true;})()');
  await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowRight", code: "ArrowRight", windowsVirtualKeyCode: 39 });
  await wait(600);
  const saved = await (await fetch(url + "/api/plugins/camera-context/call", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ operation: "get-settings" }) })).json();
  assert.equal(saved.result.settings.profiles[0].brightness, 101, "The native slider must autosave");
  await screenshot("settings-controls.png");
  await command("Input.dispatchKeyEvent", { type: "rawKeyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
  await command("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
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
  await screenshot("capture-dialog.png");
  await evaluate('Array.from(document.querySelectorAll(".cc-capture-dialog button")).find(b=>b.textContent.trim()==="Attach photo").click();true');
  await until('document.querySelectorAll(\'[data-testid="pending-images"] li\').length===1', "Native attachment failed");
  console.log("Actual LearnHarness settings, dialog, and native draft image passed.");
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
