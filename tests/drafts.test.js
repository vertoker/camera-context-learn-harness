import test from "node:test";
import assert from "node:assert/strict";
import { createDrafts, bindCaptureButton } from "../src/assets/drafts.js";
import { applyCameraControls, sharpenPixels } from "../src/assets/camera.js";

const image = value => ({ type: "image", mimeType: "image/jpeg", data: value });

test("manual photographs stay in their session until acknowledgement and preserve existing attachments", () => {
  const drafts = createDrafts(() => {});
  drafts.add("a", image("photo-1"), "Desk");
  drafts.add("b", image("unrelated"), "Board");
  const accepted = [];
  const input = { type: "text", content: { text: "My calculation", images: [image("existing")] } };
  const result = drafts.interceptor.intercept(input, { sessionId: "a", onAccepted: callback => accepted.push(callback) });
  assert.equal(result.content.text, "My calculation");
  assert.deepEqual(result.content.images, [image("existing"), image("photo-1")]);
  assert.equal(drafts.list("a").length, 1);
  drafts.add("a", image("newer"), "Desk");
  accepted[0]();
  assert.deepEqual(drafts.list("a").map(p => p.image.data), ["newer"]);
  assert.deepEqual(drafts.list("b").map(p => p.image.data), ["unrelated"]);
  drafts.remove("a", drafts.list("a")[0].id);
  assert.equal(drafts.interceptor.hasPendingInput({ sessionId: "a" }), false);
});

test("attaches photographs to supported answer, thinking and practice channels", () => {
  const drafts = createDrafts(() => {});
  const photo = image("notebook");
  drafts.add("chat", photo, "Desk");
  const context = { sessionId: "chat", onAccepted() {} };
  const text = { text: "working", images: [] };
  const examples = [
    [{ type: "thinking", content: text }, result => result.content.images],
    [{ type: "answer", answer: { text: "answer", images: [] }, thinking: text, readingThinking: text }, result => result.answer.images],
    [{ type: "plugin-question-answer", answer: { answer: 42 }, answerImages: [], thinking: text, readingThinking: text }, result => result.answerImages],
    [{ type: "plugin-problem-submission", submission: { answer: 42 }, submissionImages: [], thinking: text }, result => result.submissionImages],
  ];
  for (const [input, channel] of examples) assert.deepEqual(channel(drafts.interceptor.intercept(input, context)), [photo]);
});

test("short press captures and long press opens camera menu without a second capture", async () => {
  const button = new EventTarget();
  const controller = new AbortController();
  let captures = 0;
  let choices = 0;
  bindCaptureButton(button, () => captures++, () => choices++, controller.signal, 20);
  const down = () => Object.assign(new Event("pointerdown"), { button: 0, isPrimary: true });
  button.dispatchEvent(down());
  button.dispatchEvent(new Event("pointerup"));
  button.dispatchEvent(new Event("click"));
  assert.equal(captures, 1);
  button.dispatchEvent(down());
  await new Promise(resolve => setTimeout(resolve, 40));
  button.dispatchEvent(new Event("pointerup"));
  button.dispatchEvent(new Event("click"));
  assert.equal(choices, 1);
  assert.equal(captures, 1);
  controller.abort();
});

test("applies supported camera controls while preserving base device constraints", async () => {
  let applied;
  const track = {
    getCapabilities: () => ({ focusMode: ["continuous", "manual"], focusDistance: { min: 0, max: 10, step: 1 } }),
    getConstraints: () => ({ deviceId: { exact: "device" } }),
    applyConstraints: value => { applied = value; },
  };
  await applyCameraControls(track, { focusMode: "manual", focusDistance: 19, sharpness: 5 });
  assert.deepEqual(applied, { deviceId: { exact: "device" }, advanced: [{ focusMode: "manual", focusDistance: 10 }] });
});

test("software sharpening keeps neutral pixels and strengthens a dark text edge", () => {
  const gray = value => [value, value, value, 255];
  const data = new Uint8ClampedArray(Array.from({ length: 9 }, (_, i) => gray(i === 4 ? 100 : 180)).flat());
  const original = new Uint8ClampedArray(data);
  const frame = { width: 3, height: 3, data };
  sharpenPixels(frame, 0);
  assert.deepEqual(data, original);
  sharpenPixels(frame, 100);
  assert.equal(data[4 * 4], 20);
  assert.equal(data[4 * 4 + 3], 255);
});
