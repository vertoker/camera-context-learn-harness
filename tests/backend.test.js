import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import backend from "../src/backend.cjs";

const jpeg = { type: "image", mimeType: "image/jpeg", data: Buffer.from([255, 216, 1, 2, 255, 217]).toString("base64") };

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "camera-context-test-"));
  const handlers = new Map();
  const notifications = [];
  const cleanup = [];
  const controller = new AbortController();
  let tools;
  let instructions;
  backend.activate({
    dataDirectory: directory, signal: controller.signal,
    handle(name, handler) { handlers.set(name, handler); },
    registerInstructions(value) { instructions = value; },
    registerTools(value) { tools = value; },
    cleanup(callback) { cleanup.push(callback); },
    events: { emit(topic, data) { notifications.push({ topic, data }); } },
  });
  t.after(() => { controller.abort(); cleanup.forEach(callback => callback()); rmSync(directory, { recursive: true, force: true }); });
  const call = (name, value) => handlers.get(name)(value);
  return { directory, notifications, call, tool: () => tools.create({ chatId: "chat", agent: "teacher" })[0], instructions };
}

function configure(f, archiveEnabled = false, archivePath = "") {
  const settings = f.call("get-settings").settings;
  settings.profiles[0] = { ...settings.profiles[0], name: "Notebook", deviceId: "notebook-device" };
  settings.profiles.push({ ...backend.defaultProfile(), id: "board", name: "Whiteboard", description: "Large formulas", deviceId: "board-device" });
  settings.archiveEnabled = archiveEnabled;
  settings.archivePath = archivePath;
  return f.call("save-settings", settings).settings;
}

test("starts with one primary camera, neutral corrections and disabled archiving", t => {
  const f = fixture(t);
  const { settings } = f.call("get-settings");
  assert.equal(settings.profiles.length, 1);
  assert.equal(settings.primaryId, settings.profiles[0].id);
  assert.equal(settings.profiles[0].brightness, 100);
  assert.equal(settings.profiles[0].contrast, 100);
  assert.equal(settings.profiles[0].imageSharpness, 0);
  assert.equal(settings.archiveEnabled, false);
  assert.match(f.instructions.text, /only use it when the learner explicitly asks/i);
  assert.deepEqual(f.call("record-photo", { image: jpeg, profileName: "Camera 1" }), {});
  assert.equal(existsSync(join(f.directory, "photos")), false);
});

test("stores valid camera profiles and rejects inconsistent settings", t => {
  const f = fixture(t);
  const settings = configure(f);
  assert.deepEqual(JSON.parse(readFileSync(join(f.directory, "settings.json"))), settings);
  assert.throws(() => f.call("save-settings", { ...settings, primaryId: "missing" }), /primary camera/);
  assert.throws(() => f.call("save-settings", { ...settings, archivePath: "relative" }), /absolute/);
  assert.equal(f.call("get-settings").settings.primaryId, settings.primaryId);
});

test("agent uses primary or named profile and returns native image, with one claiming window", async t => {
  const f = fixture(t);
  configure(f);
  assert.match(f.tool().description, /Whiteboard \(Large formulas\)/);
  for (const [input, name] of [[{}, "Notebook"], [{ camera: "board" }, "Whiteboard"]]) {
    const result = f.tool().execute("call", input, new AbortController().signal);
    const requested = f.notifications.at(-1);
    assert.equal(requested.topic, "capture-requested");
    const { id } = requested.data;
    const claim = f.call("claim-capture", { id });
    assert.equal(claim.profile.name, name);
    assert.equal(f.call("claim-capture", { id }), null);
    assert.equal(f.call("complete-capture", { id, token: "wrong", image: jpeg }), false);
    assert.equal(f.call("complete-capture", { id, token: claim.token, image: jpeg }), true);
    const output = await result;
    assert.deepEqual(output.content[1], jpeg);
    assert.equal(output.details.profileName, name);
  }
});

test("does not substitute an unconfigured camera, and cancels in-flight requests", async t => {
  const f = fixture(t);
  await assert.rejects(f.tool().execute("call", {}, new AbortController().signal), /Choose a video source/);
  configure(f);
  const controller = new AbortController();
  const result = f.tool().execute("call", {}, controller.signal);
  const { id } = f.notifications.at(-1).data;
  const claim = f.call("claim-capture", { id });
  controller.abort();
  await assert.rejects(result, /cancelled/);
  assert.equal(f.notifications.at(-1).topic, "capture-cancelled");
  assert.equal(f.call("complete-capture", { id, token: claim.token, image: jpeg }), false);
  assert.equal(f.call("claim-capture", { id }), null);
});

test("archives manual and agent photos to the chosen folder only after enabling the archive", async t => {
  const f = fixture(t);
  const archivePath = join(f.directory, "custom-photos");
  configure(f, true, archivePath);
  assert.deepEqual(f.call("record-photo", { image: jpeg, profileName: "Notebook" }), { archived: true });
  const result = f.tool().execute("call", { camera: "board" }, new AbortController().signal);
  const { id } = f.notifications.at(-1).data;
  const claim = f.call("claim-capture", { id });
  f.call("complete-capture", { id, token: claim.token, image: jpeg });
  assert.equal((await result).details.archived, true);
  const files = readdirSync(archivePath);
  assert.equal(files.length, 2);
  for (const file of files) assert.equal(readFileSync(join(archivePath, file)).toString("base64"), jpeg.data);
  assert.throws(() => f.call("record-photo", { image: { ...jpeg, data: "AAAA" }, profileName: "Notebook" }), /Invalid JPEG/);
});
