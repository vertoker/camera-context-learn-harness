const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_TEMPLATE = "screenshot_{n}";
const MAX_PNG_BYTES = 64 * 1024 * 1024;
const CHUNK_LENGTH = 4 * 1024 * 1024;
const TOKEN = /\{([^{}]+)\}/g;
const NUMBER_TOKEN = /^n(?::0([1-9]))?$/;
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/;
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const PNG_END = Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]);
const EXTENSIONS = ["png", "jpg", "jpeg"];

function validateTemplate(input) {
  if (typeof input !== "string" || input.length > 150) throw new Error("Use a file name pattern up to 150 characters.");
  const template = input.trim().replace(/\.(?:png|jpe?g)$/i, "") || DEFAULT_TEMPLATE;
  const literal = template.replace(TOKEN, "");
  if (FORBIDDEN.test(literal) || /[{}]/.test(literal) || /^\.+$/.test(template)) {
    throw new Error("Use a file name without folder separators or reserved characters.");
  }
  for (const [, token] of template.matchAll(TOKEN)) {
    if (!["date", "time", "datetime", "name"].includes(token) && !NUMBER_TOKEN.test(token)) {
      throw new Error(`Unknown file name field: {${token}}.`);
    }
  }
  return template;
}

function fileStem(template, name, number, now) {
  const pad = value => String(value).padStart(2, "0");
  const date = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join("-");
  const time = [now.getHours(), now.getMinutes(), now.getSeconds()].map(pad).join("-");
  const values = { date, time, datetime: `${date}_${time}`, name: name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_") };
  const stem = template.replace(TOKEN, (_field, token) =>
    values[token] ?? String(number).padStart(Number(NUMBER_TOKEN.exec(token)?.[1]) || 1, "0")
  ).trim().replace(/[. ]+$/, "");
  // Keep the generated name portable, including Windows reserved device names.
  const safe = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem) ? `_${stem}` : stem;
  return safe || "screenshot";
}

function writeNew(filename, bytes) {
  let fd;
  try { fd = fs.openSync(filename, "wx"); }
  catch (error) {
    if (error.code === "EEXIST") return false;
    throw error;
  }
  try { fs.writeFileSync(fd, bytes); }
  catch (error) {
    fs.closeSync(fd);
    fs.rmSync(filename, { force: true });
    throw error;
  }
  fs.closeSync(fd);
  return true;
}

function createPhotoArchive(dataDirectory, writeJson) {
  const defaultPath = path.join(dataDirectory, "photos");
  const numbersPath = path.join(dataDirectory, "photo-numbers.json");
  const uploads = new Map();

  function discard(uploadId) {
    clearTimeout(uploads.get(uploadId)?.timer);
    uploads.delete(uploadId);
  }

  function upload(input) {
    const { id, index, data } = input ?? {};
    if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id) || !Number.isInteger(index) ||
        typeof data !== "string" || !data.length || data.length > CHUNK_LENGTH) {
      throw new Error("Invalid PNG upload.");
    }
    let entry = uploads.get(id);
    if (!entry) {
      if (index !== 0 || uploads.size >= 4) throw new Error("Could not start PNG upload.");
      entry = { parts: [], size: 0 };
    }
    const bytes = Buffer.from(data, "base64");
    if (index !== entry.parts.length || bytes.toString("base64") !== data || entry.size + bytes.length > MAX_PNG_BYTES) {
      discard(id);
      throw new Error("Invalid or oversized PNG upload.");
    }
    entry.parts.push(bytes);
    entry.size += bytes.length;
    clearTimeout(entry.timer);
    entry.timer = setTimeout(() => discard(id), 45000);
    entry.timer.unref();
    uploads.set(id, entry);
    return true;
  }

  function save(settings, jpeg, profileName, pngUploadId) {
    const png = uploads.get(pngUploadId);
    discard(pngUploadId);
    if (!settings.archiveEnabled) return {};
    try {
      const extension = settings.archiveFormat === "png" ? "png" : "jpg";
      let bytes = jpeg;
      if (extension === "png") {
        if (!png) throw new Error("The PNG image was not available.");
        bytes = Buffer.concat(png.parts, png.size);
        if (bytes.length < 45 || !bytes.subarray(0, 16).equals(PNG_HEADER) ||
            bytes.readUInt32BE(16) === 0 || bytes.readUInt32BE(20) === 0 ||
            !bytes.subarray(-12).equals(PNG_END)) throw new Error("Incomplete or invalid PNG image.");
      }
      const directory = settings.archivePath || defaultPath;
      fs.mkdirSync(directory, { recursive: true });
      const resolved = fs.realpathSync(directory);
      const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
      let counters = {};
      try { counters = JSON.parse(fs.readFileSync(numbersPath, "utf8")); }
      catch (error) { if (error.code !== "ENOENT") throw error; }
      let number = counters[key];
      if (!Number.isSafeInteger(number) || number < 1) number = 1;
      const template = settings.archiveTemplate;
      const hasNumber = [...template.matchAll(TOKEN)].some(([, token]) => NUMBER_TOKEN.test(token));
      const now = new Date();
      for (let suffix = 1; ; suffix++) {
        const stem = fileStem(template, profileName, number, now);
        const named = hasNumber || suffix === 1 ? stem : `${stem}_${suffix}`;
        if (Buffer.byteLength(named) > 240) throw new Error("The generated photo name is too long.");
        if (!EXTENSIONS.some(ext => fs.existsSync(path.join(resolved, `${named}.${ext}`))) &&
            writeNew(path.join(resolved, `${named}.${extension}`), bytes)) break;
        if (hasNumber) number++;
      }
      counters[key] = number + 1;
      try { writeJson(numbersPath, counters); }
      catch (error) { return { archived: true, warning: `Photo was saved, but its number could not be recorded: ${error.message}` }; }
      return { archived: true };
    } catch (error) {
      return { warning: `Photo was taken, but could not be saved locally: ${error.message}` };
    }
  }

  return { defaultPath, upload, discard, save, cleanup() { for (const id of uploads.keys()) discard(id); } };
}

module.exports = { DEFAULT_TEMPLATE, validateTemplate, createPhotoArchive };
