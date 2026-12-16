#!/usr/bin/env python3
"""Photo & File Organizer.

Sorts files from a source folder into a tidy tree:
  photos/videos -> Photos/YYYY/YYYY-MM/   (date from EXIF, else file mtime)
  everything else -> Documents|Audio|Archives|Code|Other/

Safe by default: DRY RUN unless --apply is given. Never overwrites; exact
duplicates (same content hash) go to Duplicates/, name clashes get _1, _2...
Every applied run writes an undo log; use --undo LOGFILE to reverse it.

Usage:
  organize.py SOURCE [-d DEST] [--apply] [--copy] [--recursive]
  organize.py --undo DEST/.organizer-log-XXXX.json
"""
import argparse, hashlib, json, os, shutil, sys, time
from datetime import datetime
from pathlib import Path

PHOTO = {".jpg", ".jpeg", ".png", ".heic", ".heif", ".gif", ".bmp", ".tiff", ".tif", ".webp", ".raw", ".cr2", ".nef", ".arw", ".dng"}
VIDEO = {".mp4", ".mov", ".avi", ".mkv", ".m4v", ".wmv", ".3gp"}
CATEGORIES = {
    "Documents": {".pdf", ".doc", ".docx", ".txt", ".md", ".rtf", ".odt", ".xls", ".xlsx", ".csv", ".ppt", ".pptx", ".epub"},
    "Audio": {".mp3", ".wav", ".flac", ".aac", ".m4a", ".ogg"},
    "Archives": {".zip", ".tar", ".gz", ".7z", ".rar", ".bz2"},
    "Code": {".py", ".js", ".ts", ".html", ".css", ".json", ".sh", ".c", ".cpp", ".java", ".go", ".rs"},
}


def exif_date(path):
    """Return EXIF DateTimeOriginal as datetime, or None (Pillow optional)."""
    try:
        from PIL import Image
        with Image.open(path) as im:
            ex = im.getexif()
            raw = ex.get_ifd(0x8769).get(36867) or ex.get(306)
            if raw:
                return datetime.strptime(str(raw)[:19], "%Y:%m:%d %H:%M:%S")
    except Exception:
        pass
    return None


def target_dir(path):
    ext = path.suffix.lower()
    if ext in PHOTO or ext in VIDEO:
        d = (exif_date(path) if ext in PHOTO else None) or datetime.fromtimestamp(path.stat().st_mtime)
        return Path("Photos" if ext in PHOTO else "Videos") / f"{d:%Y}" / f"{d:%Y-%m}"
    for name, exts in CATEGORIES.items():
        if ext in exts:
            return Path(name)
    return Path("Other")


def file_hash(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def unique(path):
    if not path.exists():
        return path
    i = 1
    while True:
        p = path.with_name(f"{path.stem}_{i}{path.suffix}")
        if not p.exists():
            return p
        i += 1


def collect(src, dest, recursive):
    it = src.rglob("*") if recursive else src.iterdir()
    for p in it:
        if p.is_file() and not p.name.startswith(".") and dest not in p.parents:
            yield p


def undo(logfile):
    log = json.loads(Path(logfile).read_text())
    n = 0
    for e in reversed(log["moves"]):
        new, old = Path(e["to"]), Path(e["from"])
        if new.exists() and not old.exists():
            old.parent.mkdir(parents=True, exist_ok=True)
            if e["mode"] == "copy":
                new.unlink()
            else:
                shutil.move(str(new), str(old))
            n += 1
    print(f"Undid {n} of {len(log['moves'])} operations.")


def main():
    ap = argparse.ArgumentParser(description="Photo & File Organizer (dry run by default)")
    ap.add_argument("source", nargs="?")
    ap.add_argument("-d", "--dest", help="destination (default: SOURCE/Organized)")
    ap.add_argument("--apply", action="store_true", help="actually move/copy files")
    ap.add_argument("--copy", action="store_true", help="copy instead of move")
    ap.add_argument("-r", "--recursive", action="store_true", help="include subfolders")
    ap.add_argument("--undo", metavar="LOGFILE", help="reverse a previous run")
    a = ap.parse_args()

    if a.undo:
        return undo(a.undo)
    if not a.source:
        ap.error("SOURCE is required")
    src = Path(a.source).expanduser().resolve()
    if not src.is_dir():
        sys.exit(f"Not a folder: {src}")
    dest = Path(a.dest).expanduser().resolve() if a.dest else src / "Organized"
    mode = "copy" if a.copy else "move"

    seen, moves, counts = {}, [], {}
    # index existing destination files so reruns still detect duplicates
    if dest.exists():
        for p in dest.rglob("*"):
            if p.is_file() and not p.name.startswith("."):
                seen.setdefault((p.stat().st_size, file_hash(p)), p)

    for f in sorted(collect(src, dest, a.recursive)):
        key = (f.stat().st_size, file_hash(f))
        if key in seen:
            folder = Path("Duplicates")
        else:
            folder = target_dir(f)
        out = unique(dest / folder / f.name)
        if key not in seen:
            seen[key] = out
        counts[str(folder.parts[0])] = counts.get(str(folder.parts[0]), 0) + 1
        moves.append({"from": str(f), "to": str(out), "mode": mode})
        print(f"{'->' if a.apply else '(dry)'} {f.name}  =>  {out.relative_to(dest)}")
        if a.apply:
            out.parent.mkdir(parents=True, exist_ok=True)
            (shutil.copy2 if a.copy else shutil.move)(str(f), str(out))

    print("\nSummary:", ", ".join(f"{k}: {v}" for k, v in sorted(counts.items())) or "nothing to do")
    if a.apply and moves:
        log = dest / f".organizer-log-{time.strftime('%Y%m%d-%H%M%S')}.json"
        log.write_text(json.dumps({"moves": moves}, indent=1))
        print(f"Undo with: organize.py --undo {log}")
    elif moves:
        print("Dry run only. Re-run with --apply to do it.")


if __name__ == "__main__":
    main()
