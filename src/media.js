import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const VIDEO_EXTS = new Set([".mp4", ".mov", ".webm", ".m4v", ".ogv"]);
export const IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".avif"]);
export const CAMERA_ROLL_EXTS = new Set([...IMAGE_EXTS, ...VIDEO_EXTS]);
export const VALID_MODES = new Set(["docs", "video", "photo"]);

export const MEDIA_MIME = {
  ".mp4": "video/mp4",
  ".mov": "video/quicktime",
  ".webm": "video/webm",
  ".m4v": "video/x-m4v",
  ".ogv": "video/ogg",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".avif": "image/avif",
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/**
 * Fast, dependency-free image dimension reader (PNG, GIF, JPEG, WebP).
 * Reads at most the first 64KB of the file so large camera rolls stay instant.
 */
export function readImageDimensions(filePath, ext) {
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(65536);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    if (bytesRead < 16) return null;
    const view = buf.subarray(0, bytesRead);

    // PNG: 8-byte signature + IHDR chunk (width @ 16, height @ 20)
    if (
      ext === ".png" &&
      bytesRead >= 24 &&
      view[0] === 0x89 &&
      view[1] === 0x50 &&
      view[2] === 0x4e &&
      view[3] === 0x47
    ) {
      const width = view.readUInt32BE(16);
      const height = view.readUInt32BE(20);
      return width > 0 && height > 0 ? { width, height } : null;
    }

    // GIF: GIF87a / GIF89a (width @ 6, height @ 8 LE)
    if (ext === ".gif" && bytesRead >= 10 && view.toString("ascii", 0, 3) === "GIF") {
      const width = view.readUInt16LE(6);
      const height = view.readUInt16LE(8);
      return width > 0 && height > 0 ? { width, height } : null;
    }

    // WebP: RIFF....WEBP (VP8, VP8L, VP8X)
    if (
      ext === ".webp" &&
      bytesRead >= 30 &&
      view.toString("ascii", 0, 4) === "RIFF" &&
      view.toString("ascii", 8, 12) === "WEBP"
    ) {
      const chunk = view.toString("ascii", 12, 16);
      if (chunk === "VP8X" && bytesRead >= 30) {
        const width = 1 + (view[24] | (view[25] << 8) | (view[26] << 16));
        const height = 1 + (view[27] | (view[28] << 8) | (view[29] << 16));
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === "VP8 " && bytesRead >= 30 && view[23] === 0x9d && view[24] === 0x01 && view[25] === 0x2a) {
        const width = view.readUInt16LE(26) & 0x3fff;
        const height = view.readUInt16LE(28) & 0x3fff;
        return width > 0 && height > 0 ? { width, height } : null;
      }
      if (chunk === "VP8L" && bytesRead >= 25 && view[20] === 0x2f) {
        const bits = view.readUInt32LE(21);
        const width = (bits & 0x3fff) + 1;
        const height = ((bits >> 14) & 0x3fff) + 1;
        return width > 0 && height > 0 ? { width, height } : null;
      }
    }

    // JPEG: scan SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15 markers
    if ((ext === ".jpg" || ext === ".jpeg") && view[0] === 0xff && view[1] === 0xd8) {
      let offset = 2;
      while (offset + 9 < bytesRead) {
        if (view[offset] !== 0xff) {
          offset += 1;
          continue;
        }
        while (offset < bytesRead && view[offset] === 0xff) offset += 1;
        if (offset >= bytesRead) break;
        const marker = view[offset];
        offset += 1;
        if (marker === 0xd9 || marker === 0xda) break;
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
        if (offset + 2 > bytesRead) break;
        const len = view.readUInt16BE(offset);
        if (len < 2 || offset + len > bytesRead) break;
        const isSof =
          (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof && len >= 7) {
          const height = view.readUInt16BE(offset + 3);
          const width = view.readUInt16BE(offset + 5);
          return width > 0 && height > 0 ? { width, height } : null;
        }
        offset += len;
      }
    }
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
  return null;
}

/**
 * Determine which review stage owns a target:
 * - localhost URLs -> "docs"
 * - video files (.mp4, .mov, .webm, .m4v, .ogv) -> "video"
 * - image files (.png, .jpg, .jpeg, .webp, .gif, .avif) or directories -> "photo"
 * - everything else (.html, .md, etc.) -> "docs"
 */
export function detectMode(target, explicitMode = "") {
  const mode = String(explicitMode || "").trim().toLowerCase();
  if (mode && !VALID_MODES.has(mode)) {
    throw new Error(`Unsupported review mode "${mode}". Use docs, video, or photo.`);
  }
  if (target.kind === "url") {
    if (mode && mode !== "docs") throw new Error("Localhost URLs only support docs mode.");
    return "docs";
  }
  const stat = fs.statSync(target.value);
  if (stat.isDirectory()) {
    if (mode && mode !== "photo") {
      throw new Error("Directories can only be reviewed in photo camera-roll mode.");
    }
    return "photo";
  }
  if (mode) return mode;
  const ext = path.extname(target.value).toLowerCase();
  if (VIDEO_EXTS.has(ext)) return "video";
  if (IMAGE_EXTS.has(ext)) return "photo";
  return "docs";
}

function isContained(candidate, root) {
  const rel = path.relative(root, candidate);
  return !rel.startsWith("..") && !path.isAbsolute(rel);
}

function buildPhotoItem(filePath, name, fileStat, extra = {}) {
  const ext = path.extname(name).toLowerCase();
  const kind = VIDEO_EXTS.has(ext) ? "video" : "image";
  const dims = kind === "image" ? readImageDimensions(filePath, ext) : null;
  return {
    name,
    kind,
    ext: ext.replace(/^\./, "").toUpperCase(),
    size: fileStat.size,
    mtimeMs: fileStat.mtimeMs,
    ...(dims ? { width: dims.width, height: dims.height } : {}),
    ...extra,
  };
}

/**
 * List reviewable media items for a Photo Stage target (either a single media
 * file or a camera-roll directory containing photos and/or videos). Symlinks
 * escaping the directory are skipped.
 */
export function listPhotoItems(targetPath) {
  let stat;
  try {
    stat = fs.statSync(targetPath);
  } catch {
    return [];
  }
  if (stat.isFile()) {
    const ext = path.extname(targetPath).toLowerCase();
    if (!CAMERA_ROLL_EXTS.has(ext)) return [];
    return [buildPhotoItem(targetPath, path.basename(targetPath), stat, { single: true })];
  }
  if (!stat.isDirectory()) return [];

  let realRoot = targetPath;
  try {
    realRoot = fs.realpathSync(targetPath);
  } catch {}

  let entries = [];
  try {
    entries = fs.readdirSync(targetPath, { withFileTypes: true });
  } catch {
    return [];
  }

  const items = [];
  for (const entry of entries) {
    if (entry.name.startsWith(".")) continue;
    const ext = path.extname(entry.name).toLowerCase();
    if (!CAMERA_ROLL_EXTS.has(ext)) continue;
    const full = path.join(targetPath, entry.name);
    let real;
    let fileStat;
    try {
      real = fs.realpathSync(full);
      if (!isContained(real, realRoot)) continue;
      fileStat = fs.statSync(real);
    } catch {
      continue;
    }
    if (!fileStat.isFile()) continue;
    items.push(buildPhotoItem(real, entry.name, fileStat));
  }
  items.sort((a, b) => collator.compare(a.name, b.name));
  return items;
}

/**
 * Resolve a photo or video asset safely inside a single-file or camera-roll
 * directory target. Rejects path traversal, nested paths, unsupported
 * extensions, and escaping symlinks.
 */
export function resolvePhotoAsset(rootPath, filename) {
  let decoded;
  try {
    decoded = decodeURIComponent(String(filename || ""));
  } catch {
    return null;
  }
  if (!decoded || decoded.includes("/") || decoded.includes("\\") || decoded === "." || decoded === "..") {
    return null;
  }
  const ext = path.extname(decoded).toLowerCase();
  if (!CAMERA_ROLL_EXTS.has(ext)) return null;

  let stat;
  try {
    stat = fs.statSync(rootPath);
  } catch {
    return null;
  }

  if (stat.isFile()) {
    return path.basename(rootPath) === decoded ? rootPath : null;
  }
  if (!stat.isDirectory()) return null;

  const candidate = path.resolve(rootPath, decoded);
  if (!isContained(candidate, rootPath)) return null;
  let realRoot = rootPath;
  let realCandidate;
  try {
    realRoot = fs.realpathSync(rootPath);
    realCandidate = fs.realpathSync(candidate);
  } catch {
    return null;
  }
  if (!isContained(realCandidate, realRoot)) return null;
  try {
    if (!fs.statSync(realCandidate).isFile()) return null;
  } catch {
    return null;
  }
  return realCandidate;
}

/**
 * Stream a local media file with HTTP Range support (206 Partial Content)
 * so video scrubbing and seeking work smoothly in all browsers.
 */
export function serveRangeFile(req, res, filePath, contentType) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
      return;
    }
    const size = stat.size;
    const type = contentType || MEDIA_MIME[path.extname(filePath).toLowerCase()] || "application/octet-stream";
    const baseHeaders = {
      "content-type": type,
      "accept-ranges": "bytes",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    };

    const range = req.headers.range;
    if (!range) {
      res.writeHead(200, { ...baseHeaders, "content-length": String(size) });
      if (req.method === "HEAD") return res.end();
      const stream = fs.createReadStream(filePath);
      stream.on("error", () => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
      stream.pipe(res);
      return;
    }

    const match = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
    if (!match || (!match[1] && !match[2]) || size === 0) {
      res.writeHead(416, { ...baseHeaders, "content-range": `bytes */${size}`, "content-length": "0" });
      res.end();
      return;
    }

    let start;
    let end;
    if (!match[1]) {
      const suffix = Number(match[2]);
      if (!Number.isFinite(suffix) || suffix <= 0) {
        res.writeHead(416, { ...baseHeaders, "content-range": `bytes */${size}`, "content-length": "0" });
        res.end();
        return;
      }
      start = Math.max(0, size - suffix);
      end = size - 1;
    } else {
      start = Number(match[1]);
      end = match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    }

    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start < 0 || start >= size) {
      res.writeHead(416, { ...baseHeaders, "content-range": `bytes */${size}`, "content-length": "0" });
      res.end();
      return;
    }

    res.writeHead(206, {
      ...baseHeaders,
      "content-range": `bytes ${start}-${end}/${size}`,
      "content-length": String(end - start + 1),
    });
    if (req.method === "HEAD") return res.end();
    const stream = fs.createReadStream(filePath, { start, end });
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });
}

export function formatTimecode(seconds) {
  const safe = Math.max(0, Number(seconds) || 0);
  const mins = Math.floor(safe / 60);
  const secs = (safe % 60).toFixed(2).padStart(5, "0");
  return `${mins}:${secs}`;
}

/** The part of a photo to keep, as fractions of its width and height. */
export function normalizeCrop(c) {
  const at = (v, max) => Math.min(max, Math.max(0, Number(Number(v).toFixed(4))));
  const [x, y] = [at(c?.x, 1), at(c?.y, 1)];
  const [w, h] = [at(c?.w, 1 - x), at(c?.h, 1 - y)].map((v) => Number(v.toFixed(4)));
  return w > 0 && h > 0 && Number.isFinite(x + y) ? { x, y, w, h } : null;
}

export function normalizeMediaMeta(raw = {}) {
  const out = {};
  if (typeof raw.title === "string" && raw.title.trim()) out.title = raw.title.trim();
  if (Number.isFinite(Number(raw.fps)) && Number(raw.fps) > 0) out.fps = Math.round(Number(raw.fps));

  if (Array.isArray(raw.scenes)) {
    const scenes = raw.scenes
      .filter((s) => s && typeof s === "object" && Number.isFinite(Number(s.start)) && Number.isFinite(Number(s.end)))
      .map((s, idx) => ({
        id: String(s.id || `s${idx + 1}`),
        start: Math.max(0, Number(s.start)),
        end: Math.max(0, Number(s.end)),
        ...(s.label ? { label: String(s.label) } : {}),
        ...(s.layout ? { layout: String(s.layout) } : {}),
        ...(s.visual ? { visual: String(s.visual) } : {}),
        ...(s.spoken ? { spoken: String(s.spoken) } : {}),
      }))
      .sort((a, b) => a.start - b.start);
    if (scenes.length) out.scenes = scenes;
  }

  if (Array.isArray(raw.checks)) {
    const names = (list) => (Array.isArray(list) ? list : []).map((f) => path.basename(String(f))).filter(Boolean);
    const checks = raw.checks
      .filter((c) => c && typeof c === "object" && typeof c.label === "string" && c.label.trim())
      .map((c) => {
        const [keep, remove] = [names(c.keep), names(c.remove)];
        const files = [...new Set([...keep, ...names(c.files), ...remove])];
        const crop = files.length === 1 && normalizeCrop(c.crop);
        return {
          ...(files.length ? { files, ...(keep.length ? { keep } : {}), ...(remove.length ? { remove } : {}) } : { t: Math.max(0, Number(Number(c.t).toFixed(3))) }),
          ...(crop ? { crop } : {}),
          label: c.label.trim(),
          ...(c.note ? { note: String(c.note) } : {}),
        };
      })
      .filter((c) => c.files || Number.isFinite(c.t))
      .sort((a, b) => (a.t || 0) - (b.t || 0))
      // Named by content, so an answer never carries over to a different suggestion.
      .map((c) => ({ id: `k_${createHash("sha256").update(JSON.stringify(c)).digest("hex").slice(0, 10)}`, ...c }));
    if (checks.length) out.checks = checks;
  }

  return out;
}
