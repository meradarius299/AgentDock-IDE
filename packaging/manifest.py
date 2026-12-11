"""Write the release manifest and checksums from the packaged files."""

import hashlib
import json
from pathlib import Path
import re
import sys


def main():
    version = sys.argv[1]
    if not re.fullmatch(r"(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)", version):
        raise SystemExit("Expected a stable version number")
    dist = Path("dist")
    formats = {".exe", ".msi", ".AppImage", ".deb", ".rpm"}
    paths = sorted(path for path in dist.iterdir() if path.suffix in formats)
    if len(paths) != len(formats) or {path.suffix for path in paths} != formats:
        raise SystemExit("Expected one package of each release format")
    packages = []
    for path in paths:
        digest = hashlib.sha256(path.read_bytes()).hexdigest()
        packages.append({"name": path.name, "size": path.stat().st_size, "sha256": digest})
    manifest = {"schema": 1, "version": version, "packages": packages}
    (dist / "latest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    (dist / "SHA256SUMS.txt").write_text(
        "".join(f"{package['sha256']}  {package['name']}\n" for package in packages), encoding="utf-8"
    )


if __name__ == "__main__":
    main()
