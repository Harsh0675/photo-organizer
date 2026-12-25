// Unit tests for js/core.js. Run with: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import * as core from "../js/core.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = (name) => {
  const b = fs.readFileSync(path.join(here, "fixtures", name));
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
};

// Same shape as the entries the browser adapter builds.
function entry(relPath, buffer, lastModified = Date.UTC(2026, 0, 15, 12)) {
  return {
    path: relPath,
    name: relPath.split("/").pop(),
    size: buffer.byteLength,
    lastModified,
    read: async (start, end) => buffer.slice(start, end),
  };
}

function withDifferentTail(buffer) {
  // Same header (so the same EXIF date) but different image data.
  const copy = buffer.slice(0);
  new Uint8Array(copy)[copy.byteLength - 4] ^= 0xff;
  return copy;
}

const byPath = (moves) => Object.fromEntries(moves.map((m) => [m.from, m]));

// ------------------------------------------------------------ classification

test("classifies photos, videos and other files, case-insensitively", () => {
  assert.equal(core.kindOf("IMG_1.JPG"), "photo");
  assert.equal(core.kindOf("clip.mp4"), "video");
  assert.equal(core.kindOf("report.pdf"), "other");
  assert.equal(core.kindOf("README"), "other");
});

test("ignores hidden files, system clutter and the output folder", () => {
  assert.equal(core.isIgnored(".hidden.jpg"), true);
  assert.equal(core.isIgnored("sub/.DS_Store"), true);
  assert.equal(core.isIgnored("sub/Thumbs.db"), true);
  assert.equal(core.isIgnored("Organized/Photos/a.jpg"), true);
  assert.equal(core.isIgnored("Organized.jpg"), false);
  assert.equal(core.isIgnored("sub/Organized/a.jpg"), false);
});

test("formats byte counts", () => {
  assert.equal(core.formatBytes(12), "12 B");
  assert.equal(core.formatBytes(2048), "2 KB");
  assert.equal(core.formatBytes(5 * 1024 ** 2), "5.0 MB");
  assert.equal(core.formatBytes(3 * 1024 ** 3), "3.00 GB");
});

// ------------------------------------------------------------ EXIF

test("reads DateTimeOriginal from a JPEG", () => {
  assert.deepEqual(core.exifDateFromJpeg(fixture("IMG_001.jpg")), { y: "2025", m: "07", d: "04" });
  assert.deepEqual(core.exifDateFromJpeg(fixture("IMG_003.jpg")), { y: "2025", m: "12", d: "25" });
});

test("returns null for images without EXIF and for non-images", () => {
  assert.equal(core.exifDateFromJpeg(fixture("beach.png")), null);
  assert.equal(core.exifDateFromJpeg(new TextEncoder().encode("hello").buffer), null);
  assert.equal(core.exifDateFromJpeg(new ArrayBuffer(0)), null);
});

test("survives truncated or corrupt JPEG data", () => {
  const cut = fixture("IMG_001.jpg").slice(0, 40);
  assert.doesNotThrow(() => core.exifDateFromJpeg(cut));
  const junk = new Uint8Array(500).fill(0xff);
  assert.equal(core.exifDateFromJpeg(junk.buffer), null);
});

// ------------------------------------------------------------ naming

test("uniqueName adds _1, _2 ... and compares case-insensitively", () => {
  const taken = new Set(["a.jpg", "a_1.jpg"]);
  assert.equal(core.uniqueName("b.jpg", taken), "b.jpg");
  assert.equal(core.uniqueName("a.jpg", taken), "a_2.jpg");
  assert.equal(core.uniqueName("A.JPG", new Set(["a.jpg"])), "A_1.JPG");
  assert.equal(core.uniqueName("noext", new Set(["noext"])), "noext_1");
});

// ------------------------------------------------------------ planning

test("plans dates, categories, duplicates, clashes and exclusions", async () => {
  const jpg1 = fixture("IMG_001.jpg");
  const entries = [
    entry("IMG_001 copy.jpg", jpg1),
    entry("IMG_001.jpg", jpg1),
    entry("IMG_002.jpg", fixture("IMG_002.jpg")),
    entry("sub/IMG_002.jpg", withDifferentTail(fixture("IMG_002.jpg"))),
    entry("beach.png", fixture("beach.png"), new Date(2026, 2, 2, 12).getTime()),
    entry("clip.mp4", new Uint8Array(100).buffer, new Date(2026, 2, 2, 12).getTime()),
    entry("notes.txt", new TextEncoder().encode("notes").buffer),
    entry("mystery.xyz", new Uint8Array(10).buffer),
    entry(".hidden.jpg", jpg1),
    entry("Organized/Photos/old.jpg", jpg1),
  ];
  const moves = byPath(await core.planMoves(entries));

  assert.equal(Object.keys(moves).length, 8, "hidden and Organized/ files are excluded");
  assert.equal(moves["IMG_001.jpg"].to, "Photos/2025/2025-07/IMG_001.jpg", "shortest path is kept");
  assert.equal(moves["IMG_001 copy.jpg"].to, "Duplicates/IMG_001 copy.jpg");
  assert.equal(moves["IMG_001 copy.jpg"].duplicateOf, "IMG_001.jpg");
  assert.equal(moves["IMG_002.jpg"].to, "Photos/2025/2025-07/IMG_002.jpg");
  assert.equal(moves["sub/IMG_002.jpg"].to, "Photos/2025/2025-07/IMG_002_1.jpg", "name clash renamed");
  assert.equal(moves["beach.png"].to, "Photos/2026/2026-03/beach.png", "no EXIF falls back to file date");
  assert.equal(moves["clip.mp4"].to, "Videos/2026/2026-03/clip.mp4");
  assert.equal(moves["notes.txt"].to, "Documents/notes.txt");
  assert.equal(moves["mystery.xyz"].to, "Other/mystery.xyz");
});

test("layouts: year only and flat", async () => {
  const jpg = [entry("a.jpg", fixture("IMG_001.jpg"))];
  const y = await core.planMoves(jpg, { photoLayout: "y" });
  const flat = await core.planMoves(jpg, { photoLayout: "flat" });
  assert.equal(y[0].to, "Photos/2025/a.jpg");
  assert.equal(flat[0].to, "Photos/a.jpg");
});

test("duplicates can be left in place, and subfolders can be excluded", async () => {
  const jpg = fixture("IMG_001.jpg");
  const entries = [entry("x.jpg", jpg), entry("sub/x.jpg", jpg), entry("sub/deep.txt", new Uint8Array(3).buffer)];
  const keep = byPath(await core.planMoves(entries, { separateDuplicates: false }));
  assert.equal(keep["sub/x.jpg"].to, "Photos/2025/2025-07/x_1.jpg");
  const flatOnly = await core.planMoves(entries, { includeSubfolders: false });
  assert.deepEqual(flatOnly.map((m) => m.from), ["x.jpg"]);
});

test("duplicate keeper is the shortest path, even when it sorts later", async () => {
  const data = new Uint8Array(50).fill(7).buffer;
  const moves = byPath(await core.planMoves([entry("a/very/deep/file.bin", data), entry("z.bin", data)]));
  assert.equal(moves["z.bin"].folder, "Other");
  assert.equal(moves["a/very/deep/file.bin"].folder, "Duplicates");
});

test("partial hash catches differences in the middle of large files", async () => {
  const size = 300 * 1024;
  const base = new Uint8Array(size);
  for (let i = 0; i < size; i++) base[i] = (i * 31) & 0xff;
  const same = base.slice(0);
  const middleDiff = base.slice(0);
  middleDiff[size >> 1] ^= 1; // only the middle byte differs; the sampled head and tail match
  const dups = await core.findDuplicates([
    entry("one.bin", base.buffer),
    entry("two.bin", same.buffer),
    entry("three.bin", middleDiff.buffer),
  ]);
  assert.equal(dups.size, 1);
  assert.equal([...dups.keys()][0].path, "two.bin");
});

test("progress is reported during planning", async () => {
  const events = [];
  await core.planMoves([entry("a.txt", new Uint8Array(1).buffer)], {}, (...args) => events.push(args));
  assert.ok(events.some(([stage]) => stage === "plan"));
});

// ------------------------------------------------------------ scripts

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("the shell script really moves files, quoting awkward names", async () => {
  const root = tempDir("organizer-sh-");
  const scriptDir = tempDir("organizer-script-");
  const files = { "Mom's photo.jpg": fixture("IMG_001.jpg"), "notes.txt": new TextEncoder().encode("hi").buffer };
  for (const [name, buf] of Object.entries(files)) fs.writeFileSync(path.join(root, name), Buffer.from(buf));

  const entries = Object.keys(files).map((n) => entry(n, files[n]));
  const moves = await core.planMoves(entries);
  const script = path.join(scriptDir, "organize.sh");
  fs.writeFileSync(script, core.shellScript(moves));

  execFileSync("sh", [script], { cwd: root });
  assert.ok(fs.existsSync(path.join(root, "Organized/Photos/2025/2025-07/Mom's photo.jpg")));
  assert.ok(fs.existsSync(path.join(root, "Organized/Documents/notes.txt")));
  assert.ok(!fs.existsSync(path.join(root, "Mom's photo.jpg")), "original moved");
});

test("the shell script refuses to run from the wrong folder", async () => {
  const root = tempDir("organizer-wrong-");
  const moves = await core.planMoves([entry("missing.txt", new Uint8Array(1).buffer)]);
  const script = path.join(tempDir("organizer-script-"), "organize.sh");
  fs.writeFileSync(script, core.shellScript(moves));
  assert.throws(() => execFileSync("sh", [script], { cwd: root, stdio: "pipe" }));
});

test("the shell script never overwrites an existing file", async () => {
  const root = tempDir("organizer-noclobber-");
  const scriptDir = tempDir("organizer-script-");
  fs.writeFileSync(path.join(root, "a.txt"), "new");
  fs.mkdirSync(path.join(root, "Organized/Documents"), { recursive: true });
  fs.writeFileSync(path.join(root, "Organized/Documents/a.txt"), "existing");
  const moves = await core.planMoves([entry("a.txt", new TextEncoder().encode("new").buffer)]);
  const script = path.join(scriptDir, "organize.sh");
  fs.writeFileSync(script, core.shellScript(moves));
  execFileSync("sh", [script], { cwd: root });
  assert.equal(fs.readFileSync(path.join(root, "Organized/Documents/a.txt"), "utf8"), "existing");
  assert.equal(fs.readFileSync(path.join(root, "a.txt"), "utf8"), "new", "source left in place");
});

test("the PowerShell script escapes single quotes and checks its location", async () => {
  const moves = await core.planMoves([entry("Mom's.jpg", fixture("IMG_001.jpg"))]);
  const ps = core.powerShellScript(moves);
  assert.match(ps, /-LiteralPath 'Mom''s\.jpg'/);
  assert.match(ps, /Test-Path -LiteralPath 'Mom''s\.jpg'/);
  assert.match(ps, /Move-Item -LiteralPath/);
  assert.match(ps, /\r\n$/, "CRLF line endings for Windows");
});

test("empty plans produce harmless scripts", async () => {
  assert.match(core.shellScript([]), /Nothing to organize/);
  assert.match(core.powerShellScript([]), /Nothing to organize/);
});

// ------------------------------------------------------------ report

test("CSV report quotes commas, quotes and newlines", async () => {
  const moves = await core.planMoves([entry('a,"b".txt', new Uint8Array(4).buffer)]);
  const csv = core.planCsv(moves);
  const [header, row] = csv.trim().split("\r\n");
  assert.equal(header, "from,to,folder,kind,bytes,duplicate_of");
  assert.equal(row, '"a,""b"".txt","Documents/a,""b"".txt",Documents,other,4,',
    "from and to are quoted; duplicate_of is empty");
});

test("summarize counts files, duplicates and folders", async () => {
  const jpg = fixture("IMG_001.jpg");
  const moves = await core.planMoves([entry("a.jpg", jpg), entry("b.jpg", jpg), entry("c.pdf", new Uint8Array(9).buffer)]);
  const s = core.summarize(moves);
  assert.equal(s.files, 3);
  assert.equal(s.photos, 1);
  assert.equal(s.duplicates, 1);
  assert.equal(s.bytes, jpg.byteLength * 2 + 9);
});
