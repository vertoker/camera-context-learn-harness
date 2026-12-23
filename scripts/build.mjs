import { copyFile, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = join(root, "dist");
await mkdir(dist, { recursive: true });
await copyFile(join(root, "manifest.json"), join(dist, "manifest.json"));
await copyFile(join(root, "LICENSE"), join(dist, "LICENSE"));
for (const name of ["backend.cjs", "main.js", "styles.css"]) {
  await copyFile(join(root, "src", name), join(dist, name));
}
await mkdir(join(dist, "assets"), { recursive: true });
await rm(join(dist, "assets", "drafts.js"), { force: true });
for (const name of ["camera.js", "preview.js", "settings.js", "attachment.js", "capture-dialog.js"]) {
  await copyFile(join(root, "src", "assets", name), join(dist, "assets", name));
}
