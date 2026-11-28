#!/usr/bin/env python3
"""Regenerate the golden Org files for extension/org-convert.js with the receiver's real
pipeline (cleaner + pandoc + tidy_org, and the hl-marks.lua filter for *.hl.html).

  python3 scripts/gen-golden.py [DIR]      # default extension-tests/golden

Each DIR/NAME.html gets DIR/NAME.org; DIR/highlights.json (a list of HTML fragments)
gets DIR/highlights.expected.json. Needs pandoc on PATH (tested with 3.1.11).
"""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "server"))
import org_clipper_server as s  # noqa: E402

BASE = "https://example.com/post/page.html"


def main():
    d = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "extension-tests" / "golden"
    for p in sorted(d.glob("*.html")):
        mark = "org" if ".hl." in p.name else "unwrap"
        p.with_suffix(".org").write_text(s.html_to_org(p.read_text(), BASE, mark_as=mark) + "\n")
        print(p.with_suffix(".org"))
    hl = d / "highlights.json"
    if hl.exists():
        frags = json.loads(hl.read_text())
        out = s.html_list_to_org(frags, BASE, wrap="none")
        (d / "highlights.expected.json").write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n")
        print(d / "highlights.expected.json")


if __name__ == "__main__":
    main()
