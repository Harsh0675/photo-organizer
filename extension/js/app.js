// Photo & File Organizer: extension page controller.
// All file names come from the user's disk, so they are only ever written with textContent.
import * as core from "./core.js";
import { entriesFromFileList, entriesFromDrop } from "./files.js";

const $ = (id) => document.getElementById(id);

const OPTIONS_KEY = "photoFileOrganizer.options";
const ROW_LIMIT = 200;               // rows (and thumbnails) shown per folder before "Show all"
const ZIP_LIMIT = 2 * 1024 ** 3;     // JSZip keeps the archive in memory, so cap it
const THUMB_EXTS = new Set(["jpg", "jpeg", "png", "gif", "webp", "bmp"]); // formats browsers can draw

class Superseded extends Error {}    // a newer plan started; abandon the old one

let entries = [];       // everything the user picked (core entries)
let moves = [];         // the current plan
let rootLabel = "organized";
let runId = 0;
let blocks = [];        // one per folder in the tree
let thumbUrls = [];     // object URLs to revoke when the plan changes
let writeState = null;  // { cancelled } while copying into a folder

// ------------------------------------------------------------------ options

function loadOptions() {
  try {
    return { ...core.DEFAULT_OPTIONS, ...JSON.parse(localStorage.getItem(OPTIONS_KEY) || "{}") };
  } catch {
    return { ...core.DEFAULT_OPTIONS };
  }
}

const options = loadOptions();

function saveOptions() {
  try {
    localStorage.setItem(OPTIONS_KEY, JSON.stringify(options));
  } catch {
    // Storage can be unavailable; the options still apply for this session.
  }
}

function syncOptionControls() {
  $("layout").value = options.photoLayout;
  $("optDuplicates").checked = options.separateDuplicates;
  $("optSubfolders").checked = options.includeSubfolders;
}

function onOptionChange() {
  options.photoLayout = $("layout").value;
  options.separateDuplicates = $("optDuplicates").checked;
  options.includeSubfolders = $("optSubfolders").checked;
  saveOptions();
  if (entries.length) replan();
}

// ------------------------------------------------------------------ status

function setStatus(text, kind = "") {
  const el = $("status");
  el.textContent = text;
  el.className = `status ${kind}`.trim();
}

function setPlanProgress(fraction) {
  $("planBar").style.width = `${Math.round(Math.min(1, fraction) * 100)}%`;
}

function setWriteProgress(fraction) {
  $("writeBar").style.width = `${Math.round(Math.min(1, fraction) * 100)}%`;
}

// ------------------------------------------------------------------ loading

async function loadEntries(list, label) {
  entries = list;
  rootLabel = label || "organized";
  if (entries.length === 0) {
    setStatus("No files found there.", "error");
    return;
  }
  $("review").hidden = false;
  $("export").hidden = false;
  if (entries.length > 20000) {
    setStatus("That's a large folder. Planning can take a minute or two.", "warn");
  }
  await replan();
}

function folderNameFrom(fileList) {
  const first = fileList[0]?.webkitRelativePath?.split("/")[0];
  return first || "organized";
}

// ------------------------------------------------------------------ planning

async function replan() {
  const id = ++runId;
  $("planProgress").hidden = false;
  setPlanProgress(0);
  updateExportState(true);
  try {
    const result = await core.planMoves(entries, { ...options }, (stage, done, total) => {
      if (id !== runId) throw new Superseded();
      const label = stage === "hash" ? "Checking for duplicates" : "Reading dates";
      setPlanProgress(done / Math.max(total, 1));
      setStatus(`${label}… ${done.toLocaleString()} of ${total.toLocaleString()}`);
    });
    if (id !== runId) return;
    moves = result;
    render();
    setStatus(`Planned ${moves.length.toLocaleString()} files. Nothing has been changed yet.`);
  } catch (err) {
    if (err instanceof Superseded) return;
    console.error(err);
    setStatus(`Couldn't read the files: ${err.message}`, "error");
  } finally {
    if (id === runId) {
      $("planProgress").hidden = true;
      updateExportState(false);
    }
  }
}

// ------------------------------------------------------------------ review tree

function render() {
  revokeThumbs();
  blocks = [];
  renderStats(core.summarize(moves));

  const tree = $("tree");
  tree.replaceChildren();

  const groups = new Map();
  for (const m of moves) {
    if (!groups.has(m.folder)) groups.set(m.folder, []);
    groups.get(m.folder).push(m);
  }

  for (const folder of [...groups.keys()].sort()) {
    const items = groups.get(folder);
    const bytes = items.reduce((sum, m) => sum + m.size, 0);

    const el = document.createElement("details");
    el.className = "folder";
    const head = document.createElement("summary");
    const name = document.createElement("span");
    name.className = "name";
    name.textContent = folder;
    const count = document.createElement("span");
    count.className = "count";
    const n = items.length;
    count.textContent = `${n.toLocaleString()} ${n === 1 ? "file" : "files"} · ${core.formatBytes(bytes)}`;
    head.append(name, count);
    const body = document.createElement("div");
    body.className = "rows";
    el.append(head, body);

    const block = { el, items, body, limit: ROW_LIMIT };
    el.addEventListener("toggle", () => {
      if (el.open) renderBlockBody(block);
    });
    blocks.push(block);
    tree.append(el);
  }

  if (moves.length === 0) {
    const none = document.createElement("p");
    none.className = "muted";
    none.textContent = "Nothing to organize.";
    tree.append(none);
  }
  applyFilter();
}

function renderStats(s) {
  const box = $("stats");
  box.replaceChildren();
  const cells = [
    [s.files, "files"],
    [core.formatBytes(s.bytes), "total size"],
    [s.photos, "photos"],
    [s.videos, "videos"],
    [s.duplicates, "duplicates"],
    [s.folders, "folders"],
  ];
  for (const [value, label] of cells) {
    const cell = document.createElement("div");
    cell.className = "stat";
    const b = document.createElement("b");
    b.textContent = typeof value === "number" ? value.toLocaleString() : value;
    const span = document.createElement("span");
    span.textContent = label;
    cell.append(b, span);
    box.append(cell);
  }
}

function currentFilter() {
  return $("filter").value.trim().toLowerCase();
}

function matches(m, q) {
  return m.from.toLowerCase().includes(q) || m.to.toLowerCase().includes(q);
}

function applyFilter() {
  const q = currentFilter();
  for (const block of blocks) {
    const visible = !q || block.items.some((m) => matches(m, q));
    block.el.hidden = !visible;
    if (visible && block.el.open) renderBlockBody(block);
  }
}

function renderBlockBody(block) {
  const q = currentFilter();
  const list = q ? block.items.filter((m) => matches(m, q)) : block.items;
  block.body.replaceChildren();
  list.slice(0, block.limit).forEach((m, i) => {
    block.body.append(rowFor(m, i < ROW_LIMIT));
  });
  if (list.length > block.limit) {
    const more = document.createElement("button");
    more.type = "button";
    more.className = "more";
    more.textContent = `Show all ${list.length.toLocaleString()} files`;
    more.addEventListener("click", () => {
      block.limit = Infinity;
      renderBlockBody(block);
    });
    block.body.append(more);
  }
}

function rowFor(m, withThumb) {
  const ext = core.extOf(m.name);
  const row = document.createElement("div");
  row.className = "row";

  let thumb;
  if (withThumb && m.kind === "photo" && THUMB_EXTS.has(ext) && m.entry.file) {
    thumb = document.createElement("img");
    thumb.className = "thumb";
    thumb.alt = "";
    thumb.loading = "lazy";
    thumb.decoding = "async";
    const url = URL.createObjectURL(m.entry.file);
    thumbUrls.push(url);
    thumb.src = url;
    thumb.addEventListener("error", () => thumb.replaceWith(placeholder(ext)));
  } else {
    thumb = placeholder(ext);
  }

  const names = document.createElement("div");
  names.className = "names";
  const from = document.createElement("span");
  from.className = "from";
  from.textContent = m.from;
  const to = document.createElement("span");
  to.className = "to";
  to.textContent = m.to;
  names.append(from, document.createTextNode("  →  "), to);
  if (m.duplicateOf) {
    const tag = document.createElement("span");
    tag.className = "tag";
    tag.textContent = `duplicate of ${m.duplicateOf}`;
    names.append(tag);
  }

  const size = document.createElement("span");
  size.className = "meta";
  size.textContent = core.formatBytes(m.size);

  row.append(thumb, names, size);
  return row;
}

function placeholder(ext) {
  const el = document.createElement("div");
  el.className = "thumb";
  el.textContent = (ext || "file").slice(0, 4).toUpperCase();
  return el;
}

function revokeThumbs() {
  for (const url of thumbUrls) URL.revokeObjectURL(url);
  thumbUrls = [];
}

// ------------------------------------------------------------------ export state

function updateExportState(busy) {
  const has = moves.length > 0;
  const bytes = moves.reduce((sum, m) => sum + m.size, 0);
  const tooBigForZip = bytes > ZIP_LIMIT;
  const canWrite = typeof window.showDirectoryPicker === "function";

  $("zipBtn").disabled = busy || !has || tooBigForZip;
  $("writeBtn").disabled = busy || !has || !canWrite;
  for (const id of ["shBtn", "psBtn", "csvBtn"]) $(id).disabled = busy || !has;

  const hints = [];
  if (canWrite) hints.push("To copy, pick an empty folder for the organized copies. Originals are never changed.");
  else hints.push("This browser can't copy into a folder. Use ZIP or a script instead.");
  if (tooBigForZip) hints.push("ZIP is limited to 2 GB of files. Use Copy into a folder or a script.");
  hints.push("For a script, move the downloaded file into the folder you organized, then run it there.");
  $("exportHint").textContent = hints.join(" ");
}

// ------------------------------------------------------------------ exports

async function guarded(task) {
  updateExportState(true);
  try {
    await task();
  } catch (err) {
    console.error(err);
    setStatus(`Something went wrong: ${err.message}`, "error");
  } finally {
    updateExportState(false);
  }
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

async function exportZip() {
  setStatus("Building ZIP. This can take a while for large folders…");
  const zip = new JSZip();
  for (const m of moves) zip.file(m.to, m.entry.file);
  const blob = await zip.generateAsync({ type: "blob", compression: "STORE" });
  downloadBlob(blob, `${rootLabel}-organized.zip`);
  setStatus(`ZIP downloaded with ${moves.length.toLocaleString()} files. Your originals are untouched.`);
}

function exportScript(kind) {
  if (kind === "sh") {
    downloadBlob(new Blob([core.shellScript(moves)], { type: "text/x-shellscript" }), "organize.sh");
    setStatus("Saved organize.sh. Move it into the folder you organized, open a terminal there, and run: sh organize.sh");
  } else {
    // The BOM makes Windows PowerShell read non-ASCII file names correctly.
    downloadBlob(new Blob(["\uFEFF" + core.powerShellScript(moves)], { type: "text/plain" }), "organize.ps1");
    setStatus("Saved organize.ps1. Move it into the folder you organized, then run: powershell -ExecutionPolicy Bypass -File organize.ps1");
  }
}

function exportCsv() {
  downloadBlob(new Blob([core.planCsv(moves)], { type: "text/csv" }), "organizer-plan.csv");
  setStatus("Saved organizer-plan.csv with every planned move.");
}

async function childDir(root, folder, cache) {
  if (cache.has(folder)) return cache.get(folder);
  let dir = root;
  for (const part of folder.split("/")) {
    dir = await dir.getDirectoryHandle(part, { create: true });
  }
  cache.set(folder, dir);
  return dir;
}

// Returns a name that does not exist in dir yet (never overwrites).
async function freeName(dir, name) {
  const exists = async (candidate) => {
    try {
      await dir.getFileHandle(candidate);
      return true;
    } catch (err) {
      if (err.name === "NotFoundError") return false;
      throw err;
    }
  };
  if (!(await exists(name))) return name;
  const dot = name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  for (let n = 1; ; n++) {
    const candidate = `${stem}_${n}${ext}`;
    if (!(await exists(candidate))) return candidate;
  }
}

async function copyIntoFolder() {
  let root;
  try {
    root = await window.showDirectoryPicker({ mode: "readwrite", id: "organizer-output" });
  } catch (err) {
    if (err.name === "AbortError") {
      setStatus("Copy cancelled. Nothing was written.");
      return;
    }
    throw err;
  }

  const state = { cancelled: false };
  writeState = state;
  $("writeProgress").hidden = false;
  $("cancelBtn").hidden = false;
  setWriteProgress(0);

  const dirs = new Map();
  const failures = [];
  let copied = 0;
  try {
    for (let i = 0; i < moves.length; i++) {
      if (state.cancelled) break;
      const m = moves[i];
      try {
        const dir = await childDir(root, m.folder, dirs);
        const name = await freeName(dir, m.name);
        const handle = await dir.getFileHandle(name, { create: true });
        const writable = await handle.createWritable();
        await writable.write(m.entry.file);
        await writable.close();
        copied++;
      } catch (err) {
        failures.push(`${m.to} (${err.message})`);
      }
      setWriteProgress((i + 1) / moves.length);
      setStatus(`Copying… ${(i + 1).toLocaleString()} of ${moves.length.toLocaleString()}`);
    }
  } finally {
    writeState = null;
    $("writeProgress").hidden = true;
    $("cancelBtn").hidden = true;
  }

  let text = `Copied ${copied.toLocaleString()} of ${moves.length.toLocaleString()} files into “${root.name}”.`;
  if (state.cancelled) text += " Stopped early at your request.";
  if (failures.length) text += ` ${failures.length} could not be copied, for example ${failures[0]}.`;
  text += " Your originals are untouched.";
  setStatus(text, failures.length || state.cancelled ? "warn" : "");
}

// ------------------------------------------------------------------ wiring

function reset() {
  if (writeState) writeState.cancelled = true;
  runId++;
  entries = [];
  moves = [];
  revokeThumbs();
  blocks = [];
  $("tree").replaceChildren();
  $("stats").replaceChildren();
  $("filter").value = "";
  $("review").hidden = true;
  $("export").hidden = true;
  $("planProgress").hidden = true;
  $("folderInput").value = "";
  setStatus("");
}

function wire() {
  syncOptionControls();
  updateExportState(false);

  $("chooseBtn").addEventListener("click", () => $("folderInput").click());
  $("folderInput").addEventListener("change", (e) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    const list = entriesFromFileList(files);
    const label = folderNameFrom(files);
    e.target.value = "";
    loadEntries(list, label);
  });

  // Drag and drop anywhere on the page.
  const zone = $("dropzone");
  document.addEventListener("dragover", (e) => {
    e.preventDefault();
    zone.classList.add("over");
  });
  document.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget) zone.classList.remove("over");
  });
  document.addEventListener("drop", async (e) => {
    e.preventDefault();
    zone.classList.remove("over");
    setStatus("Reading the dropped items…");
    try {
      const list = await entriesFromDrop(e.dataTransfer);
      await loadEntries(list, "organized");
    } catch (err) {
      console.error(err);
      setStatus(`Couldn't read the dropped items: ${err.message}`, "error");
    }
  });

  $("layout").addEventListener("change", onOptionChange);
  $("optDuplicates").addEventListener("change", onOptionChange);
  $("optSubfolders").addEventListener("change", onOptionChange);

  let filterTimer = 0;
  $("filter").addEventListener("input", () => {
    clearTimeout(filterTimer);
    filterTimer = setTimeout(applyFilter, 120);
  });
  $("expandBtn").addEventListener("click", () => {
    for (const block of blocks) {
      if (block.el.hidden) continue;
      block.el.open = true;
      renderBlockBody(block);
    }
  });
  $("collapseBtn").addEventListener("click", () => {
    for (const block of blocks) block.el.open = false;
  });

  $("resetBtn").addEventListener("click", reset);

  $("zipBtn").addEventListener("click", () => guarded(exportZip));
  $("shBtn").addEventListener("click", () => guarded(async () => exportScript("sh")));
  $("psBtn").addEventListener("click", () => guarded(async () => exportScript("ps")));
  $("csvBtn").addEventListener("click", () => guarded(async () => exportCsv()));
  // showDirectoryPicker needs the click's user activation, so this handler starts with no await.
  $("writeBtn").addEventListener("click", () => guarded(copyIntoFolder));
  $("cancelBtn").addEventListener("click", () => {
    if (writeState) {
      writeState.cancelled = true;
      setStatus("Stopping after the file in progress…");
    }
  });

  window.addEventListener("error", (e) => setStatus(`Unexpected error: ${e.message}`, "error"));
  window.addEventListener("unhandledrejection", (e) => setStatus(`Unexpected error: ${e.reason?.message ?? e.reason}`, "error"));
}

wire();
