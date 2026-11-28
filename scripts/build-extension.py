#!/usr/bin/env python3
"""Package the extension: dist/org-web-clipper-chrome.zip and -firefox.zip.

The Chrome zip keeps the manifest "key", so an unpacked install gets the
pinned extension ID the server allows by default. The Firefox build swaps the
service worker for background scripts and adds a gecko id.
"""
import json
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXT = ROOT / "extension"
DIST = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "dist"


def files():
    for p in sorted(EXT.rglob("*")):
        if p.is_file() and p.name != "manifest.json" and not p.name.startswith("."):
            yield p


def build(name, manifest):
    DIST.mkdir(parents=True, exist_ok=True)
    out = DIST / name
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr("manifest.json", json.dumps(manifest, indent=2) + "\n")
        for p in files():
            z.write(p, p.relative_to(EXT).as_posix())
    return out


def main():
    m = json.loads((EXT / "manifest.json").read_text())
    print(build("org-web-clipper-chrome.zip", m))
    ff = dict(m)
    ff.pop("key", None)
    ff["background"] = {"scripts": ["common.js", "background.js"]}
    ff["browser_specific_settings"] = {"gecko": {"id": "org-web-clipper@octavio.local", "strict_min_version": "121.0"}}
    print(build("org-web-clipper-firefox.zip", ff))


if __name__ == "__main__":
    main()
