# Changelog

## 1.0.0

First release.

- Preview how a folder will be sorted before anything changes.
- Photos and videos are sorted by date (EXIF date for JPEG photos, otherwise the modified date). Choose year and month, year only, or no date folders.
- Other files are sorted into Documents, Audio, Archives, Code and Other.
- Exact duplicates are detected by content and placed in Duplicates. The copy with the shortest path is kept.
- Name clashes are renamed (`name_1.jpg`) so nothing is overwritten.
- Export as a ZIP, as a shell script (macOS and Linux), as a PowerShell script (Windows), as a CSV report, or by copying into a folder you choose.
- Everything runs in the browser. No permissions and no network access for your files.
