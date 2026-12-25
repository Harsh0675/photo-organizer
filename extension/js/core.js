// Photo & File Organizer: core logic.
//
// Pure functions only (no DOM, no extension APIs), so the same code runs in the
// extension page and under Node's test runner.
//
// An "entry" is any object with:
//   path          "sub/IMG_1.jpg" relative to the folder the user picked
//   name          "IMG_1.jpg"
//   size          bytes
//   lastModified  milliseconds since the epoch
//   read(start, end) -> Promise<ArrayBuffer>   bytes in [start, end)

export const OUTPUT_DIR = "Organized";
export const DUPLICATES_DIR = "Duplicates";
export const OTHER_DIR = "Other";

export const PHOTO_EXTS = ["jpg", "jpeg", "png", "heic", "heif", "gif", "bmp", "tif", "tiff", "webp", "raw", "cr2", "nef", "arw", "dng"];
export const VIDEO_EXTS = ["mp4", "mov", "avi", "mkv", "m4v", "wmv", "3gp"];

export const CATEGORY_EXTS = {
  Documents: ["pdf", "doc", "docx", "txt", "md", "rtf", "odt", "xls", "xlsx", "csv", "ppt", "pptx", "epub"],
  Audio: ["mp3", "wav", "flac", "aac", "m4a", "ogg"],
  Archives: ["zip", "tar", "gz", "7z", "rar", "bz2"],
  Code: ["py", "js", "ts", "html", "css", "json", "sh", "c", "cpp", "java", "go", "rs"],
};

const CATEGORY_OF_EXT = new Map();
for (const [category, exts] of Object.entries(CATEGORY_EXTS)) {
  for (const ext of exts) CATEGORY_OF_EXT.set(ext, category);
}

// System clutter that should never be moved.
const IGNORED_NAMES = new Set(["thumbs.db", "desktop.ini", ".ds_store"]);

// Bytes read from the start of a file when looking for EXIF. APP1 is limited to 64 KB.
const EXIF_READ_BYTES = 65536;
// Files up to twice this size are compared in full by the partial hash.
const SAMPLE_BYTES = 64 * 1024;

export const DEFAULT_OPTIONS = Object.freeze({
  photoLayout: "ym",           // "ym" -> Photos/2025/2025-07, "y" -> Photos/2025, "flat" -> Photos
  separateDuplicates: true,
  includeSubfolders: true,
});

export function extOf(name) {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : "";
}

export function kindOf(name) {
  const ext = extOf(name);
  if (PHOTO_EXTS.includes(ext)) return "photo";
  if (VIDEO_EXTS.includes(ext)) return "video";
  return "other";
}

// Hidden files, system clutter, and anything inside our own output folder are never moved.
export function isIgnored(relPath) {
  const parts = relPath.split("/");
  if (parts.some((p) => p.startsWith("."))) return true;
  if (IGNORED_NAMES.has(parts[parts.length - 1].toLowerCase())) return true;
  return parts.length > 1 && parts[0] === OUTPUT_DIR;
}

export function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

// ---------------------------------------------------------------- EXIF dates

// Returns { y, m, d } strings for DateTimeOriginal (falling back to DateTime), or null.
// Only JPEG is parsed. Other formats fall back to the file's modified date.
export function exifDateFromJpeg(buffer) {
  try {
    const v = new DataView(buffer);
    if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return null;
    let off = 2;
    while (off + 4 <= v.byteLength) {
      const marker = v.getUint16(off);
      if ((marker & 0xff00) !== 0xff00) return null;
      if (marker === 0xffda) return null; // start of image data: metadata is over
      if (marker === 0xffe1 && off + 10 <= v.byteLength && v.getUint32(off + 4) === 0x45786966) {
        return parseTiffDate(v, off + 10); // "Exif\0\0" header is 6 bytes
      }
      off += 2 + v.getUint16(off + 2);
    }
    return null;
  } catch {
    return null;
  }
}

function parseTiffDate(v, t) {
  const order = v.getUint16(t);
  const le = order === 0x4949;
  if (!le && order !== 0x4d4d) return null;
  const u16 = (p) => v.getUint16(p, le);
  const u32 = (p) => v.getUint32(p, le);

  // Map of tag -> position of its 12-byte directory entry.
  const entries = (ifd) => {
    const map = new Map();
    const n = u16(ifd);
    for (let i = 0; i < n; i++) map.set(u16(ifd + 2 + i * 12), ifd + 2 + i * 12);
    return map;
  };

  const ifd0 = t + u32(t + 4);
  const top = entries(ifd0);
  let date = null;

  const exifPtr = top.get(0x8769);
  if (exifPtr !== undefined) {
    const sub = entries(t + u32(exifPtr + 8));
    const dto = sub.get(0x9003); // DateTimeOriginal
    if (dto !== undefined) date = readAscii(v, t, dto, le);
  }
  if (!date && top.get(0x0132) !== undefined) date = readAscii(v, t, top.get(0x0132), le); // DateTime

  const m = date && date.match(/^(\d{4}):(\d{2}):(\d{2}) \d{2}:\d{2}:\d{2}/);
  if (!m || +m[1] < 1900 || m[1] === "0000") return null;
  return { y: m[1], m: m[2], d: m[3] };
}

function readAscii(v, t, entry, le) {
  const count = v.getUint32(entry + 4, le);
  const valueAt = count <= 4 ? entry + 8 : t + v.getUint32(entry + 8, le);
  let s = "";
  for (let i = 0; i < Math.min(count, 32) - 1; i++) s += String.fromCharCode(v.getUint8(valueAt + i));
  return s;
}

async function exifDate(entry) {
  if (entry.size < 4) return null;
  return exifDateFromJpeg(await entry.read(0, Math.min(entry.size, EXIF_READ_BYTES)));
}

function dateFromMs(ms) {
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return { y: String(d.getFullYear()), m: pad(d.getMonth() + 1), d: pad(d.getDate()) };
}

// ---------------------------------------------------------------- duplicates

async function sha256Hex(buffer) {
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// Hash of the first and last SAMPLE_BYTES (the whole file when it is small).
async function partialHash(entry) {
  if (entry.size <= SAMPLE_BYTES * 2) return sha256Hex(await entry.read(0, entry.size));
  const head = new Uint8Array(await entry.read(0, SAMPLE_BYTES));
  const tail = new Uint8Array(await entry.read(entry.size - SAMPLE_BYTES, entry.size));
  const joined = new Uint8Array(head.length + tail.length);
  joined.set(head, 0);
  joined.set(tail, head.length);
  return sha256Hex(joined.buffer);
}

async function fullHash(entry) {
  return sha256Hex(await entry.read(0, entry.size));
}

// Keeper rule: the copy with the shortest path wins; ties go to the alphabetically first path.
export function preferKeeper(a, b) {
  return a.path.length - b.path.length || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

// Returns a Map from each duplicate entry to the entry that is kept.
// Three stages (size, partial hash, full hash) so large unrelated files are rarely read in full.
export async function findDuplicates(entries, onProgress = () => {}) {
  const result = new Map();
  const bySize = groupBy(entries, (e) => e.size);
  let done = 0;

  for (const sameSize of bySize.values()) {
    if (sameSize.length < 2) continue;
    const byPartial = new Map();
    for (const e of sameSize) {
      push(byPartial, await partialHash(e), e);
      onProgress("hash", ++done, entries.length);
    }
    for (const candidates of byPartial.values()) {
      if (candidates.length < 2) continue;
      // Small files: the partial hash already covers the whole file.
      const groups = candidates[0].size <= SAMPLE_BYTES * 2
        ? [candidates]
        : [...(await groupByAsync(candidates, fullHash)).values()];
      for (const group of groups) {
        if (group.length < 2) continue;
        const sorted = [...group].sort(preferKeeper);
        for (const dup of sorted.slice(1)) result.set(dup, sorted[0]);
      }
    }
  }
  return result;
}

// Groups items by an async key (e.g. a full-file hash).
async function groupByAsync(items, keyFn) {
  const map = new Map();
  for (const item of items) push(map, await keyFn(item), item);
  return map;
}

// ---------------------------------------------------------------- planning

export function uniqueName(name, taken) {
  if (!taken.has(name.toLowerCase())) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 1; ; n++) {
    const candidate = `${stem}_${n}${ext}`;
    if (!taken.has(candidate.toLowerCase())) return candidate;
  }
}

function dateFolder(base, date, layout) {
  if (layout === "flat") return base;
  if (layout === "y") return `${base}/${date.y}`;
  return `${base}/${date.y}/${date.y}-${date.m}`;
}

// Builds the full move plan. Nothing is moved here.
// Each move: { entry, from, folder, name, to, size, kind, duplicateOf }
export async function planMoves(entries, options = {}, onProgress = () => {}) {
  const opts = { ...DEFAULT_OPTIONS, ...options };
  // Top-level files are planned first, so they keep their names when two files clash.
  const depth = (p) => p.split("/").length;
  const files = entries
    .filter((e) => !isIgnored(e.path))
    .filter((e) => opts.includeSubfolders || !e.path.includes("/"))
    .sort((a, b) => depth(a.path) - depth(b.path) || (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const dups = opts.separateDuplicates ? await findDuplicates(files, onProgress) : new Map();

  const takenByFolder = new Map();
  const moves = [];
  let n = 0;
  for (const entry of files) {
    onProgress("plan", ++n, files.length);
    const kind = kindOf(entry.name);
    const keeper = dups.get(entry);
    let folder;
    if (keeper) {
      folder = DUPLICATES_DIR;
    } else if (kind === "photo" || kind === "video") {
      const date = (kind === "photo" && (await exifDate(entry))) || dateFromMs(entry.lastModified);
      folder = dateFolder(kind === "photo" ? "Photos" : "Videos", date, opts.photoLayout);
    } else {
      folder = CATEGORY_OF_EXT.get(extOf(entry.name)) ?? OTHER_DIR;
    }
    const taken = takenByFolder.get(folder) ?? new Set();
    const name = uniqueName(entry.name, taken);
    taken.add(name.toLowerCase());
    takenByFolder.set(folder, taken);

    moves.push({
      entry,
      from: entry.path,
      folder,
      name,
      to: `${folder}/${name}`,
      size: entry.size,
      kind,
      duplicateOf: keeper ? keeper.path : null,
    });
  }
  return moves;
}

export function summarize(moves) {
  const folders = new Map();
  let bytes = 0;
  let duplicates = 0;
  for (const m of moves) {
    bytes += m.size;
    if (m.duplicateOf) duplicates++;
    folders.set(m.folder, (folders.get(m.folder) ?? 0) + 1);
  }
  return {
    files: moves.length,
    bytes,
    photos: moves.filter((m) => m.kind === "photo" && !m.duplicateOf).length,
    videos: moves.filter((m) => m.kind === "video" && !m.duplicateOf).length,
    duplicates,
    folders: folders.size,
    folderCounts: folders,
  };
}

// ---------------------------------------------------------------- scripts

const shQuote = (s) => `'${s.replace(/'/g, `'\\''`)}'`;
const psQuote = (s) => `'${s.replace(/'/g, "''")}'`;

// POSIX shell script (macOS, Linux). Run it from inside the folder that was organized.
export function shellScript(moves) {
  const lines = [
    "#!/bin/sh",
    "# Photo & File Organizer: moves files into ./Organized.",
    "# Run it from INSIDE the folder you organized:   sh organize.sh",
    "# It never overwrites: a file that already exists at the destination is skipped.",
    "set -eu",
  ];
  if (moves.length === 0) {
    lines.push('echo "Nothing to organize."');
    return lines.join("\n") + "\n";
  }
  lines.push(`[ -e ${shQuote(moves[0].from)} ] || { echo "Run this from inside the folder you organized." >&2; exit 1; }`);
  const folders = [...new Set(moves.map((m) => m.folder))].sort();
  lines.push(`mkdir -p ${["Organized", ...folders.map((f) => `Organized/${f}`)].map(shQuote).join(" ")}`);
  for (const m of moves) {
    const dst = shQuote(`Organized/${m.to}`);
    // Checked explicitly (not with mv -n, whose exit status varies) so one existing file never stops the run.
    lines.push(`if [ -e ${dst} ]; then echo ${shQuote("Skipped (exists): Organized/" + m.to)}; else mv ${shQuote(m.from)} ${dst}; fi`);
  }
  lines.push(`echo "Done: ${moves.length} files organized into ./Organized."`);
  return lines.join("\n") + "\n";
}

// Windows PowerShell script. Run it from inside the folder that was organized:
//   powershell -ExecutionPolicy Bypass -File organize.ps1
export function powerShellScript(moves) {
  const lines = [
    "# Photo & File Organizer: moves files into .\\Organized.",
    "# Run it from INSIDE the folder you organized:",
    "#   powershell -ExecutionPolicy Bypass -File organize.ps1",
    "# It never overwrites: existing destination files are skipped.",
    "$ErrorActionPreference = 'Stop'",
  ];
  if (moves.length === 0) {
    lines.push("Write-Host 'Nothing to organize.'");
    return lines.join("\r\n") + "\r\n";
  }
  lines.push(`if (-not (Test-Path -LiteralPath ${psQuote(moves[0].from)})) { Write-Error 'Run this from inside the folder you organized.'; exit 1 }`);
  const folders = [...new Set(moves.map((m) => m.folder))].sort();
  lines.push(`New-Item -ItemType Directory -Force -Path ${psQuote("Organized")} | Out-Null`);
  for (const f of folders) {
    lines.push(`New-Item -ItemType Directory -Force -Path ${psQuote(`Organized/${f}`)} | Out-Null`);
  }
  for (const m of moves) {
    const dst = `Organized/${m.to}`;
    lines.push(
      `if (-not (Test-Path -LiteralPath ${psQuote(dst)})) { Move-Item -LiteralPath ${psQuote(m.from)} -Destination ${psQuote(dst)} } else { Write-Host ${psQuote("Skipped (exists): " + dst)} }`
    );
  }
  lines.push(`Write-Host ${psQuote(`Done: ${moves.length} files organized into .\\Organized.`)}`);
  return lines.join("\r\n") + "\r\n";
}

// CSV report of the plan (RFC 4180 quoting).
export function planCsv(moves) {
  const esc = (v) => {
    const s = String(v ?? "");
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = [["from", "to", "folder", "kind", "bytes", "duplicate_of"]];
  for (const m of moves) rows.push([m.from, m.to, m.folder, m.kind, m.size, m.duplicateOf ?? ""]);
  return rows.map((r) => r.map(esc).join(",")).join("\r\n") + "\r\n";
}

// ---------------------------------------------------------------- helpers

function groupBy(items, keyFn) {
  const map = new Map();
  for (const item of items) push(map, keyFn(item), item);
  return map;
}

function push(map, key, value) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}
