"""Preserve the exact working source before replacing the legacy AI engine."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


ROOT = Path(__file__).resolve().parents[2]
DESTINATION = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else None
if DESTINATION is None:
    raise SystemExit("usage: archive-legacy-source.py ABSOLUTE_DESTINATION")
if not DESTINATION.is_absolute():
    raise SystemExit("destination must be absolute")


def git(*args: str) -> bytes:
    return subprocess.check_output(["git", *args], cwd=ROOT)


def source_paths() -> list[Path]:
    entries = git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split(b"\0")
    selected: list[Path] = []
    for entry in entries:
        if not entry:
            continue
        relative = Path(os.fsdecode(entry))
        if any(part in {"node_modules", ".next", ".git", ".qa-artifacts"} for part in relative.parts):
            continue
        if any(part.startswith(".env") and not part.endswith(".example") for part in relative.parts):
            continue
        absolute = (ROOT / relative).resolve()
        if not absolute.is_relative_to(ROOT) or not absolute.is_file():
            continue
        selected.append(relative)
    return sorted(set(selected), key=lambda item: item.as_posix())


def main() -> None:
    if DESTINATION.exists() and any(DESTINATION.iterdir()):
        raise SystemExit(f"archive directory already contains files: {DESTINATION}")
    DESTINATION.mkdir(parents=True, exist_ok=True)
    paths = source_paths()
    manifest: dict[str, object] = {
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "sourceRoot": str(ROOT),
        "gitHead": git("rev-parse", "HEAD").decode().strip(),
        "includesUncommittedChanges": True,
        "scope": "All tracked and untracked nonignored workspace files, including the current AI and its dependencies; local env secrets and generated directories excluded.",
        "files": [],
    }
    archive_path = DESTINATION / "source.zip"
    with ZipFile(archive_path, "w", compression=ZIP_DEFLATED, compresslevel=6) as archive:
        for relative in paths:
            contents = (ROOT / relative).read_bytes()
            digest = hashlib.sha256(contents).hexdigest()
            name = relative.as_posix()
            archive.writestr(name, contents)
            manifest["files"].append({"path": name, "bytes": len(contents), "sha256": digest})
    manifest_path = DESTINATION / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    with ZipFile(archive_path) as archive:
        for item in manifest["files"]:
            if hashlib.sha256(archive.read(item["path"])).hexdigest() != item["sha256"]:
                raise SystemExit(f"archive verification failed: {item['path']}")
    (DESTINATION / "README.md").write_text(
        "# Altum AI legacy snapshot\n\n"
        "This preserves the working source before the AI engine rebuild. "
        "The source.zip entries retain their repository paths. "
        "manifest.json records each file's SHA-256 and the source commit. "
        "It includes uncommitted work, so this snapshot is distinct from git HEAD. "
        "Generated files, dependencies and local environment secrets are excluded.\n",
        encoding="utf-8",
    )
    print(json.dumps({"directory": str(DESTINATION), "files": len(paths),
                      "zipBytes": archive_path.stat().st_size,
                      "zipSha256": hashlib.sha256(archive_path.read_bytes()).hexdigest()}))


if __name__ == "__main__":
    main()
