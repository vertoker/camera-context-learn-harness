import { copyFile, cp, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const dist = join(root, "dist");
await mkdir(dist, { recursive: true });
for (const name of ["manifest.json", "LICENSE", "README.md", "CHANGELOG.md"]) {
  await copyFile(join(root, name), join(dist, name));
}
await cp(join(root, "docs", "showcase"), join(dist, "docs", "showcase"), { recursive: true });
for (const name of ["backend.cjs", "photo-archive.cjs", "windows-camera.cjs", "main.js", "styles.css"]) {
  await copyFile(join(root, "src", name), join(dist, name));
}
await mkdir(join(dist, "assets"), { recursive: true });
await rm(join(dist, "assets", "drafts.js"), { force: true });
for (const name of ["camera.js", "preview.js", "preview-renderer.js", "settings.js", "attachment.js", "capture-dialog.js", "crop.js"]) {
  await copyFile(join(root, "src", "assets", name), join(dist, "assets", name));
}
