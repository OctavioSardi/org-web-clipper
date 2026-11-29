#!/usr/bin/env python3
"""Build the Chrome and Firefox packages from extension/ into dist/ (rebuildable output only).

  dist/chrome/                               unpacked Chrome build ("Load unpacked")
  dist/firefox/                              unpacked Firefox build (about:debugging, web-ext)
  dist/org-web-clipper-chrome-VERSION.zip    Chrome package
  dist/org-web-clipper-firefox-VERSION.xpi   Firefox package, UNSIGNED (see README)
  dist/SHA256SUMS

The Chrome build keeps the manifest "key", so an unpacked install gets the pinned
extension ID the server allows by default. The Firefox build replaces the service
worker with background scripts and adds browser_specific_settings.gecko.
"""
import hashlib
import json
import shutil
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
EXT = ROOT / "extension"
DIST = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "dist"
GECKO_ID = "org-web-clipper@octaviosardi.dev"


def files():
    for p in sorted(EXT.rglob("*")):
        if p.is_file() and p.name != "manifest.json" and not p.name.startswith("."):
            yield p


def firefox_manifest(m: dict) -> dict:
    ff = dict(m)
    ff.pop("key", None)
    ff["background"] = {"scripts": ["common.js", "queue.js", "org-convert.js", "local-templates.js", "local.js", "background.js"]}
    ff["browser_specific_settings"] = {"gecko": {
        "id": GECKO_ID,
        "strict_min_version": "140.0",
        "data_collection_permissions": {"required": ["none"]},
    }, "gecko_android": {"strict_min_version": "142.0"}}
    return ff


def build(flavor: str, manifest: dict, archive: str) -> Path:
    unpacked = DIST / flavor
    if unpacked.exists():
        shutil.rmtree(unpacked)
    unpacked.mkdir(parents=True)
    out = DIST / archive
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        text = json.dumps(manifest, indent=2) + "\n"
        z.writestr("manifest.json", text)
        (unpacked / "manifest.json").write_text(text)
        for p in files():
            rel = p.relative_to(EXT).as_posix()
            z.write(p, rel)
            dst = unpacked / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(p, dst)
    return out


def main():
    m = json.loads((EXT / "manifest.json").read_text())
    v = m["version"]
    DIST.mkdir(parents=True, exist_ok=True)
    for old in DIST.glob("org-web-clipper-*"):
        old.unlink()
    outs = [build("chrome", m, f"org-web-clipper-chrome-{v}.zip"),
            build("firefox", firefox_manifest(m), f"org-web-clipper-firefox-{v}.xpi")]
    sums = "".join(f"{hashlib.sha256(o.read_bytes()).hexdigest()}  {o.name}\n" for o in outs)
    (DIST / "SHA256SUMS").write_text(sums)
    for o in outs:
        print(o)


if __name__ == "__main__":
    main()
