// Browser adapters: turn files chosen in a picker, or dropped on the page, into the
// entries that js/core.js works with. Nothing here uploads or stores file contents.

export function entryFromFile(file, path) {
  return {
    path,
    name: file.name,
    size: file.size,
    lastModified: file.lastModified,
    file, // kept so exports can reuse the original File without copying it into memory
    read: (start, end) => file.slice(start, end).arrayBuffer(),
  };
}

// Files from <input type="file" webkitdirectory>. Paths are relative to the chosen folder.
export function entriesFromFileList(fileList) {
  return [...fileList].map((file) => {
    const rel = file.webkitRelativePath || file.name;
    const path = rel.split("/").slice(1).join("/") || file.name; // drop the chosen folder's own name
    return entryFromFile(file, path);
  });
}

// Items dropped on the page. One dropped folder becomes the root, so paths are relative to it.
// Several dropped items are kept side by side under their own names.
// Note: the drop's entries must be read synchronously, before the first await.
export async function entriesFromDrop(dataTransfer) {
  const handles = [...dataTransfer.items]
    .filter((item) => item.kind === "file")
    .map((item) => item.webkitGetAsEntry?.())
    .filter(Boolean);

  const out = [];
  if (handles.length === 1 && handles[0].isDirectory) {
    for (const child of await readAll(handles[0].createReader())) {
      await addEntry(child, "", out);
    }
  } else {
    for (const handle of handles) await addEntry(handle, "", out);
  }
  return out;
}

async function addEntry(handle, prefix, out) {
  if (handle.isFile) {
    const file = await new Promise((resolve, reject) => handle.file(resolve, reject));
    out.push(entryFromFile(file, prefix + handle.name));
  } else if (handle.isDirectory) {
    const dirPrefix = prefix + handle.name + "/";
    for (const child of await readAll(handle.createReader())) {
      await addEntry(child, dirPrefix, out);
    }
  }
}

// readEntries returns results in batches; keep reading until an empty batch.
async function readAll(reader) {
  const all = [];
  for (;;) {
    const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}
