// Tests for js/files.js with fake File and FileSystem entries (no browser needed).
import { test } from "node:test";
import assert from "node:assert/strict";
import { entriesFromFileList, entriesFromDrop } from "../js/files.js";

const fakeFile = (name, text = "x", lastModified = 1000) => {
  const file = new File([text], name, { lastModified });
  return file;
};

test("file picker paths are relative to the chosen folder", () => {
  const a = fakeFile("a.jpg");
  Object.defineProperty(a, "webkitRelativePath", { value: "Trip/a.jpg" });
  const b = fakeFile("b.txt");
  Object.defineProperty(b, "webkitRelativePath", { value: "Trip/day1/b.txt" });
  const list = entriesFromFileList([a, b]);
  assert.deepEqual(list.map((e) => e.path), ["a.jpg", "day1/b.txt"]);
  assert.equal(list[1].name, "b.txt");
  assert.equal(list[1].size, 1);
});

test("entries read byte ranges from the file", async () => {
  const f = fakeFile("c.bin", "0123456789");
  const [e] = entriesFromFileList([Object.assign(f, { webkitRelativePath: "Root/c.bin" })]);
  const bytes = new Uint8Array(await e.read(2, 5));
  assert.equal(new TextDecoder().decode(bytes), "234");
});

// Minimal stand-ins for FileSystemFileEntry / FileSystemDirectoryEntry.
function fileEntry(name, text = "x") {
  return {
    isFile: true,
    isDirectory: false,
    name,
    file: (ok) => ok(fakeFile(name, text)),
  };
}
function dirEntry(name, children) {
  let delivered = false;
  return {
    isFile: false,
    isDirectory: true,
    name,
    createReader: () => ({
      readEntries: (ok) => {
        // Real readers return batches, then an empty batch. Deliver everything once.
        if (delivered) return ok([]);
        delivered = true;
        ok(children);
      },
    }),
  };
}
const dt = (roots) => ({
  items: roots.map((entry) => ({ kind: "file", webkitGetAsEntry: () => entry })),
});

test("dropping one folder makes it the root", async () => {
  const tree = dirEntry("Trip", [
    fileEntry("a.jpg"),
    dirEntry("day1", [fileEntry("b.txt"), dirEntry("deeper", [fileEntry("c.pdf")])]),
  ]);
  const list = await entriesFromDrop(dt([tree]));
  assert.deepEqual(list.map((e) => e.path).sort(), ["a.jpg", "day1/b.txt", "day1/deeper/c.pdf"]);
});

test("dropping loose files keeps their names", async () => {
  const list = await entriesFromDrop(dt([fileEntry("one.png"), fileEntry("two.mp3")]));
  assert.deepEqual(list.map((e) => e.path).sort(), ["one.png", "two.mp3"]);
});

test("dropping several folders keeps each folder's name", async () => {
  const list = await entriesFromDrop(dt([dirEntry("A", [fileEntry("x.txt")]), dirEntry("B", [fileEntry("y.txt")])]));
  assert.deepEqual(list.map((e) => e.path).sort(), ["A/x.txt", "B/y.txt"]);
});

test("empty folders produce no entries", async () => {
  const list = await entriesFromDrop(dt([dirEntry("Empty", [])]));
  assert.deepEqual(list, []);
});
