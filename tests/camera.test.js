import test from "node:test";
import assert from "node:assert/strict";
import { applyCameraControls, sharpenPixels } from "../src/assets/camera.js";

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
