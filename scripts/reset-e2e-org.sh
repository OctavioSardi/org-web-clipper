#!/usr/bin/env bash
# Move the files the e2e tests write in ~/org aside (to ~/apps/org-clipper-runs/<stamp>) and
# drop their buffers in Emacs, so a run starts clean. Box/test helper, not for a real ~/org.
set -euo pipefail
dest=~/apps/org-clipper-runs/$(date +%Y%m%d-%H%M%S)
mkdir -p "$dest"
for f in clips.org reading.org worldbuilding.org notes clips; do
  [ -e ~/org/$f ] && mv ~/org/$f "$dest/"
done
emacsclient --eval '(dolist (b (buffer-list)) (when (and (buffer-file-name b) (string-match-p "/org/\\(clips\\|reading\\|worldbuilding\\|notes/\\)" (buffer-file-name b))) (with-current-buffer b (set-buffer-modified-p nil)) (kill-buffer b)))' >/dev/null
echo "$dest"
