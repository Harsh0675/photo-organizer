// End-to-end test: loads the unpacked extension into Chromium and drives its page.
//
//   npm run test:e2e
//
// Needs Playwright and a Chromium build that can load extensions (the regular Chromium
// build, not the headless shell). Set CHROMIUM_PATH and/or PLAYWRIGHT_MODULE if they are not
// found automatically. Writes a store screenshot to store/screenshot-1280x800.png.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import assert from "node:assert/strict";

const here = path.dirname(fileURLToPath(import.meta.url));
const extDir = process.env.EXTENSION_DIR ? path.resolve(process.env.EXTENSION_DIR) : path.resolve(here, "..");
const fixtures = path.join(here, "fixtures");
const require = createRequire(import.meta.url);

async function loadPlaywright() {
  const candidates = [process.env.PLAYWRIGHT_MODULE, "playwright"].filter(Boolean);
  for (const spec of candidates) {
    try {
      const target = spec.startsWith("/") ? pathToFileURL(spec).href : spec;
      return await import(target);
    } catch {
      // try the next candidate
    }
  }
  throw new Error("Playwright not found. Install it (npm i -D playwright) or set PLAYWRIGHT_MODULE.");
}

function findChromium() {
  if (process.env.CHROMIUM_PATH) return process.env.CHROMIUM_PATH;
  const root = "/opt/pw-browsers";
  if (fs.existsSync(root)) {
    for (const dir of fs.readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort().reverse()) {
      for (const rel of ["chrome-linux64/chrome", "chrome-linux/chrome"]) {
        const p = path.join(root, dir, rel);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  return undefined; // Playwright's own browser
}

// ------------------------------------------------------------------ sample folder

function makeSampleFolder() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "organizer-e2e-"));
  const img = (name) => fs.readFileSync(path.join(fixtures, name));
  const jpg1 = img("IMG_001.jpg");
  const jpg2 = img("IMG_002.jpg");
  const jpg2Other = Buffer.from(jpg2);
  jpg2Other[jpg2Other.length - 4] ^= 0xff; // same EXIF date, different image data
  const write = (rel, data) => {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), data);
  };
  write("IMG_001.jpg", jpg1);
  write("IMG_001 copy.jpg", jpg1);          // exact duplicate, longer name
  write("IMG_002.jpg", jpg2);
  write("sub/IMG_002.jpg", jpg2Other);      // name clash in the same date folder
  write("IMG_003.jpg", img("IMG_003.jpg"));
  write("beach.png", img("beach.png"));     // no EXIF: uses the modified date
  write("notes.txt", "Trip notes\n");
  write("report.pdf", "%PDF-1.4 sample\n");
  write("song.mp3", Buffer.alloc(2048, 3));
  write("clip.mp4", Buffer.alloc(4096, 5));
  write("mystery.xyz", Buffer.alloc(512, 9));
  write(".hidden.jpg", jpg1);                // hidden: must be ignored
  const march = new Date(2026, 2, 2, 12).getTime() / 1000;
  for (const f of ["beach.png", "clip.mp4"]) fs.utimesSync(path.join(dir, f), march, march);
  return dir;
}

const EXPECTED_FILES = 11;
const EXPECTED_FOLDERS = [
  "Audio",
  "Documents",
  "Duplicates",
  "Other",
  "Photos/2025/2025-07",
  "Photos/2025/2025-12",
  "Photos/2026/2026-03",
  "Videos/2026/2026-03",
];

// ------------------------------------------------------------------ in-page fake folder picker

// Replaces window.showDirectoryPicker with an in-memory folder so the copy path can run headless.
const FAKE_FS_INIT = `
(() => {
  const files = new Map();            // path -> Blob
  const dirs = new Set([""]);
  const notFound = () => Object.assign(new Error("not found"), { name: "NotFoundError" });
  const dirHandle = (p, name) => ({
    kind: "directory", name,
    async getDirectoryHandle(n, opts = {}) {
      const q = p ? p + "/" + n : n;
      if (!dirs.has(q)) { if (!opts.create) throw notFound(); dirs.add(q); }
      return dirHandle(q, n);
    },
    async getFileHandle(n, opts = {}) {
      const q = p ? p + "/" + n : n;
      if (!files.has(q) && !opts.create) throw notFound();
      if (!files.has(q)) files.set(q, new Blob([]));
      return {
        kind: "file", name: n,
        async createWritable() {
          const parts = [];
          return {
            async write(data) { parts.push(data); },
            async close() { files.set(q, new Blob(parts)); },
          };
        },
      };
    },
  });
  window.__fakeFiles = files;
  window.showDirectoryPicker = async () => dirHandle("", "copies");
})();`;

// ------------------------------------------------------------------ run

async function main() {
  const { chromium } = await loadPlaywright();
  const sample = makeSampleFolder();
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "organizer-profile-"));
  const context = await chromium.launchPersistentContext(profile, {
    headless: true,
    executablePath: findChromium(),
    args: [
      `--disable-extensions-except=${extDir}`,
      `--load-extension=${extDir}`,
      "--no-sandbox",
    ],
    acceptDownloads: true,
    viewport: { width: 1280, height: 800 },
  });

  const results = [];
  const check = (name, fn) => results.push({ name, fn });
  try {
    let [worker] = context.serviceWorkers();
    if (!worker) worker = await context.waitForEvent("serviceworker", { timeout: 20000 });
    const extId = worker.url().split("/")[2];
    console.log(`Loaded extension ${extId}`);

    await context.addInitScript(FAKE_FS_INIT);
    const page = await context.newPage();
    const pageErrors = [];
    page.on("pageerror", (e) => pageErrors.push(e.message));
    // Content-Security-Policy violations and other failures show up as console errors.
    page.on("console", (m) => { if (m.type() === "error") pageErrors.push(m.text()); });
    await page.goto(`chrome-extension://${extId}/app.html`);

    // Choose the folder through the real input.
    await page.setInputFiles("#folderInput", sample);
    await page.waitForFunction(() => document.querySelectorAll("#stats .stat").length === 6, null, { timeout: 30000 });
    await page.waitForFunction(() => !document.getElementById("zipBtn").disabled, null, { timeout: 30000 });

    const stats = await page.$$eval("#stats .stat b", (els) => els.map((e) => e.textContent));
    const folders = await page.$$eval("#tree .folder .name", (els) => els.map((e) => e.textContent));

    check("statistics match the sample folder", () => {
      assert.equal(stats[0], String(EXPECTED_FILES), "files");
      assert.equal(stats[2], "5", "photos (duplicate excluded)");
      assert.equal(stats[3], "1", "videos");
      assert.equal(stats[4], "1", "duplicates");
      assert.equal(stats[5], String(EXPECTED_FOLDERS.length), "folders");
    });
    check("folders are the expected date and type folders", () => {
      assert.deepEqual([...folders].sort(), EXPECTED_FOLDERS);
    });

    // Open a folder and check the planned names (clash renamed, duplicate tagged).
    await page.click('#tree .folder summary:has-text("Photos/2025/2025-07")');
    await page.waitForSelector('#tree .folder[open] .row');
    const rowText = await page.$$eval('#tree .folder[open] .row', (rows) => rows.map((r) => r.textContent));
    check("clashes are renamed in the review", () => {
      assert.ok(rowText.some((t) => t.includes("sub/IMG_002.jpg") && t.includes("IMG_002_1.jpg")), rowText.join("\n"));
    });
    await page.click('#tree .folder[open] summary');
    await page.click('#tree .folder:has(summary:has-text("Duplicates")) summary');
    await page.waitForSelector('#tree .folder[open] .tag');
    const tagText = await page.$eval("#tree .folder[open] .tag", (e) => e.textContent);
    check("duplicates are tagged with the copy they match", () => {
      assert.equal(tagText, "duplicate of IMG_001.jpg");
    });

    // Filtering narrows the tree.
    await page.fill("#filter", "beach");
    await page.waitForTimeout(250);
    const visibleAfterFilter = await page.$$eval("#tree .folder", (els) => els.filter((e) => !e.hidden).map((e) => e.querySelector(".name").textContent));
    check("filter hides folders without matches", () => {
      assert.deepEqual(visibleAfterFilter, ["Photos/2026/2026-03"]);
    });
    await page.fill("#filter", "");
    await page.waitForTimeout(250);

    // Layout option re-plans and persists.
    await page.selectOption("#layout", "y");
    await page.waitForTimeout(500);
    const yearFolders = await page.$$eval("#tree .folder .name", (els) => els.map((e) => e.textContent));
    check("year-only layout re-plans", () => {
      assert.ok(yearFolders.includes("Photos/2025"), yearFolders.join(", "));
      assert.ok(!yearFolders.includes("Photos/2025/2025-07"));
    });
    await page.selectOption("#layout", "ym");
    await page.waitForFunction(() => [...document.querySelectorAll("#tree .folder .name")].some((e) => e.textContent === "Photos/2025/2025-07"));

    // Screenshot for the store listing (1280x800, the size the store asks for).
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.click('#tree .folder summary:has-text("Photos/2025/2025-07")');
    await page.waitForSelector('#tree .folder[open] .row');
    await page.evaluate(() => window.scrollTo(0, 0));
    const shot = path.resolve(here, "../store/screenshot-1280x800.png");
    await page.screenshot({ path: shot, fullPage: false });
    console.log(`Store screenshot: ${shot}`);

    // ZIP export: contents must match the plan.
    const [zipDl] = await Promise.all([page.waitForEvent("download"), page.click("#zipBtn")]);
    const zipPath = path.join(profile, "out.zip");
    await zipDl.saveAs(zipPath);
    const JSZip = require("jszip");
    const zip = await JSZip.loadAsync(fs.readFileSync(zipPath));
    const zipFiles = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort();
    check("ZIP holds every planned file", () => {
      assert.equal(zipFiles.length, EXPECTED_FILES);
      assert.ok(zipFiles.includes("Duplicates/IMG_001 copy.jpg"));
      assert.ok(zipFiles.includes("Photos/2025/2025-07/IMG_002_1.jpg"));
    });

    // Shell script export: run it for real on a copy of the sample folder.
    const [shDl] = await Promise.all([page.waitForEvent("download"), page.click("#shBtn")]);
    const shPath = path.join(profile, "organize.sh");
    await shDl.saveAs(shPath);
    const runDir = fs.mkdtempSync(path.join(os.tmpdir(), "organizer-run-"));
    fs.cpSync(sample, runDir, { recursive: true });
    execFileSync("sh", [shPath], { cwd: runDir });
    const organized = execFileSync("find", ["Organized", "-type", "f"], { cwd: runDir, encoding: "utf8" })
      .trim().split("\n").filter(Boolean);
    check("the downloaded shell script organizes the folder", () => {
      assert.equal(organized.length, EXPECTED_FILES);
      assert.ok(fs.existsSync(path.join(runDir, "Organized/Duplicates/IMG_001 copy.jpg")));
      assert.ok(fs.existsSync(path.join(runDir, ".hidden.jpg")), "hidden file left alone");
    });

    // PowerShell export: content checks (no PowerShell here).
    const [psDl] = await Promise.all([page.waitForEvent("download"), page.click("#psBtn")]);
    const ps = fs.readFileSync(await psDl.path(), "utf8");
    check("the PowerShell script has a UTF-8 BOM and one move per file", () => {
      assert.equal(ps.charCodeAt(0), 0xfeff);
      assert.equal(ps.split("\n").filter((l) => l.includes("Move-Item -LiteralPath")).length, EXPECTED_FILES);
    });

    // CSV export.
    const [csvDl] = await Promise.all([page.waitForEvent("download"), page.click("#csvBtn")]);
    const csv = fs.readFileSync(await csvDl.path(), "utf8").trim().split("\r\n");
    check("the CSV plan has a header and one row per file", () => {
      assert.equal(csv[0], "from,to,folder,kind,bytes,duplicate_of");
      assert.equal(csv.length, EXPECTED_FILES + 1);
    });

    // Copy into a folder (fake picker): writes every file, then never overwrites.
    await page.click("#writeBtn");
    await page.waitForFunction(() => document.getElementById("status").textContent.includes("Copied"), null, { timeout: 30000 });
    const firstRun = await page.evaluate(() => [...window.__fakeFiles.keys()].sort());
    check("copy writes every planned file into the chosen folder", () => {
      assert.equal(firstRun.length, EXPECTED_FILES);
      assert.ok(firstRun.includes("Photos/2025/2025-07/IMG_002_1.jpg"));
    });
    await page.click("#writeBtn");
    await page.waitForFunction(() => window.__fakeFiles.size >= 22, null, { timeout: 30000 });
    const secondRun = await page.evaluate(() => [...window.__fakeFiles.keys()]);
    check("a second copy adds _1 names instead of overwriting", () => {
      assert.equal(secondRun.length, EXPECTED_FILES * 2);
      assert.ok(secondRun.includes("Photos/2025/2025-07/IMG_001_1.jpg"));
    });

    check("the page raised no errors", () => {
      assert.deepEqual(pageErrors, []);
    });

    // Run the checks.
    let failed = 0;
    for (const { name, fn } of results) {
      try {
        await fn();
        console.log(`  ok    ${name}`);
      } catch (err) {
        failed++;
        console.log(`  FAIL  ${name}\n        ${String(err.message).split("\n").join("\n        ")}`);
      }
    }
    console.log(failed ? `\n${failed} check(s) failed` : `\nAll ${results.length} end-to-end checks passed`);
    process.exitCode = failed ? 1 : 0;
  } finally {
    await context.close();
    fs.rmSync(sample, { recursive: true, force: true });
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error("E2E setup failed:", err);
  process.exit(1);
});
