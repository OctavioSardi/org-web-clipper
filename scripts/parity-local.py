#!/usr/bin/env python3
"""Local mode vs Emacs: file the same clips through the example templates both ways and diff.

  python3 scripts/parity-local.py            # exit 0 when every file matches

Emacs side: server.build_payload (cleaner + pandoc) -> org-clipper-server-call in a batch
Emacs with (org-clipper-use-example-templates) and a temp org-directory.
Local side: extension-tests/parity-local.mjs (org-convert.js + local-templates.js, the
built-in local templates, which mirror the examples). Timestamps are masked.
Needs emacs and pandoc on PATH.
"""
import json
import re
import subprocess
import sys
import tempfile
from pathlib import Path
from types import SimpleNamespace

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import org_clipper_server as s  # noqa: E402

CLIPS = json.loads((ROOT / "extension-tests" / "parity-clips.json").read_text())


def emacs_side(tmp: Path) -> dict:
    cfg = SimpleNamespace(wrap="auto", columns=80)
    reqs = []
    for i, c in enumerate(CLIPS):
        payload = s.build_payload(c, cfg)
        req = tmp / f"req{i}.json"
        req.write_text(json.dumps({"op": "clip", "template": c["template"], "data": payload}))
        reqs.append((req, tmp / f"resp{i}.json"))
    org = tmp / "org"
    org.mkdir()
    calls = " ".join(f'(org-clipper-server-call "{a}" "{b}")' for a, b in reqs)
    form = (f'(progn (require (quote org)) (load "{ROOT / "emacs" / "org-clipper.el"}" nil t) '
            f'(setq org-directory "{org}" org-capture-templates nil org-clipper-templates nil) '
            f'(org-clipper-use-example-templates) {calls} (save-some-buffers t))')
    subprocess.run(["emacs", "-Q", "--batch", "--eval", form], check=True, capture_output=True, timeout=300)
    for _, b in reqs:
        r = json.loads(b.read_text())
        if not r.get("ok"):
            raise SystemExit(f"emacs refused a clip: {r}")
    return {str(p.relative_to(org)): p.read_text() for p in sorted(org.rglob("*.org"))}


def local_side() -> dict:
    out = subprocess.run(["node", str(ROOT / "extension-tests" / "parity-local.mjs")], check=True, capture_output=True, text=True)
    return json.loads(out.stdout)


STAMP = re.compile(r"[\[<]\d{4}-\d\d-\d\d [A-Z][a-z]{2}( \d\d:\d\d)?[\]>]")
DATE = re.compile(r"\d{4}-\d\d-\d\d|\d{8}|20\d\d")
WEEKDAY = re.compile(r"\b(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|January|February|March|April|May|June|July|August|September|October|November|December)\b")


def mask(t: str) -> str:
    return WEEKDAY.sub("W", DATE.sub("D", STAMP.sub("[TS]", t)))


def main():
    with tempfile.TemporaryDirectory() as td:
        em = emacs_side(Path(td))
    lo = local_side()
    em = {mask(k): mask(v) for k, v in em.items()}
    lo = {mask(k): mask(v) for k, v in lo.items()}
    bad = 0
    for name in sorted(set(em) | set(lo)):
        if em.get(name) == lo.get(name):
            print(f"ok    {name}")
            continue
        bad += 1
        print(f"DIFF  {name}")
        import difflib
        sys.stdout.writelines(difflib.unified_diff((em.get(name) or "").splitlines(True), (lo.get(name) or "").splitlines(True), "emacs", "local"))
    print(f"{len(set(em) | set(lo)) - bad}/{len(set(em) | set(lo))} files match")
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
