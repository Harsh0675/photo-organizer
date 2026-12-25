# Photo & File Organizer

A Chrome extension that sorts photos and files into date and type folders. You see the full plan first, and nothing changes until you export.

- Photos and videos go into `Photos/2025/2025-07/` by the date they were taken (EXIF for JPEG photos, otherwise the file's modified date).
- Other files go into `Documents/`, `Audio/`, `Archives/`, `Code/` or `Other/`.
- Exact duplicates go into `Duplicates/`. The copy with the shortest path is kept in its date folder.
- Name clashes are renamed (`IMG_002_1.jpg`). Nothing is overwritten.
- Hidden files and system clutter (`.DS_Store`, `Thumbs.db`, `desktop.ini`) are skipped.

Your files never leave your computer. The extension requests no permissions and makes no network requests. See [PRIVACY.md](PRIVACY.md).

## Install

**From the Chrome Web Store:** coming soon.

**From source (developer mode):**

1. Download or clone this repository and run `npm install`.
2. Open `chrome://extensions`, turn on **Developer mode**, and click **Load unpacked**.
3. Select the `extension` folder (the one containing `manifest.json`).
4. Click the extension's toolbar icon to open the organizer in a new tab.

## Use

1. **Choose a folder**, or drag it onto the page.
2. **Review the plan.** Expand folders to see each file's old and new location. Use the filter to find files, and change the layout or duplicate options. Each change re-plans immediately.
3. **Export:**
   - **Copy into a folder…** writes the sorted copies into an empty folder you pick. Originals are untouched.
   - **Download ZIP** creates a ZIP of the sorted tree (up to 2 GB).
   - **Script for Mac / Linux** (`organize.sh`) and **Script for Windows** (`organize.ps1`) move the files inside the folder you organized. Move the script into that folder and run it there. Scripts never overwrite an existing file.
   - **Plan as CSV** lists every planned move.

## Limits

- **Dates:** EXIF dates are read from JPEG photos only. PNG, HEIC and RAW files, and videos, use the modified date.
- **Copying into a folder** needs a Chromium browser with the File System Access API (Chrome 86 or later).
- **Very large folders** (tens of thousands of files, or many gigabytes) take longer to plan, since duplicate detection reads file contents.
- **Undo:** the scripts and copies don't keep an undo log. Keep your originals until you have checked the result.

## Development

```sh
npm install
npm test          # unit tests (Node 20+)
npm run test:e2e  # loads the extension in Chromium and drives the page
npm run package   # builds dist/photo-file-organizer-<version>.zip for the Chrome Web Store
```

`test:e2e` needs Playwright and a Chromium build that can load extensions. If it doesn't find them, set `PLAYWRIGHT_MODULE` to the Playwright module path and `CHROMIUM_PATH` to the Chromium executable.

### Layout

| Path | What it is |
| --- | --- |
| `manifest.json`, `background.js` | Manifest V3 entry points |
| `app.html`, `css/app.css`, `js/app.js` | The organizer page |
| `js/core.js` | Planning, duplicate detection, EXIF reading and script generation. No browser APIs, so it is unit-tested in Node |
| `js/files.js` | Adapters from file pickers and drag-and-drop to core entries |
| `lib/jszip.min.js` | Vendored JSZip 3.10.1 (MIT), used for ZIP export |
| `tests/` | Unit tests, end-to-end test and fixtures |
| `scripts/package.mjs` | Builds the store upload ZIP |
| `store/` | Chrome Web Store listing text and screenshots |

## License

MIT. See [LICENSE](LICENSE).
