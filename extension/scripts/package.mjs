// Builds dist/photo-file-organizer-<version>.zip: the files the extension needs, nothing else.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import JSZip from "jszip";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "manifest.json"), "utf8"));
const include = ["manifest.json", "background.js", "app.html", "css", "js", "lib", "icons"];

const zip = new JSZip();
function add(rel) {
  const abs = path.join(root, rel);
  if (fs.statSync(abs).isDirectory()) {
    for (const child of fs.readdirSync(abs).sort()) add(path.join(rel, child));
  } else {
    zip.file(rel.split(path.sep).join("/"), fs.readFileSync(abs));
  }
}
for (const rel of include) add(rel);

const out = path.join(root, "dist", `photo-file-organizer-${manifest.version}.zip`);
fs.mkdirSync(path.dirname(out), { recursive: true });
const data = await zip.generateAsync({ type: "nodebuffer", compression: "DEFLATE", compressionOptions: { level: 9 } });
fs.writeFileSync(out, data);
console.log(`Wrote ${path.relative(root, out)} (${(data.length / 1024).toFixed(1)} KB)`);
