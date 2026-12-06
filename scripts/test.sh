#!/usr/bin/env bash
# Unit tests + Firefox lint. The e2e runs (scripts/e2e.mjs, scripts/e2e_firefox.py) need a live
# server and Emacs and are run separately (see README "Development").
set -euo pipefail
cd "$(dirname "$0")/.."
echo "== server (python unittest)";   python3 -m unittest discover -s server/tests -q
echo "== emacs (ERT)";                emacs -Q --batch -L emacs -l emacs/test/org-clipper-test.el -f ert-run-tests-batch-and-exit 2>&1 | grep -E "^Ran|unexpected"
echo "== extension (node --test)";    node --test extension-tests/*.test.mjs 2>&1 | grep -E "^(ℹ|#) (pass|fail)"
echo "== local mode vs emacs";      python3 scripts/parity-local.py | tail -1
echo "== build";                      python3 scripts/build-extension.py
if command -v npx >/dev/null && [ -n "${WEB_EXT_DIR:-}" ]; then
  echo "== web-ext lint (firefox)"; (cd "$WEB_EXT_DIR" && npx web-ext lint -s "$OLDPWD/dist/firefox" --output json) |
    python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["summary"]); [print(" ", m["code"], m.get("file")) for m in d["warnings"]+d["errors"]]; sys.exit(1 if d["summary"]["errors"] else 0)'
fi
