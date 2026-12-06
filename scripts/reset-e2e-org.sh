#!/usr/bin/env bash
# Move the files the e2e tests write in ORG_DIR (default ~/org) aside to
# $BACKUP_ROOT/<stamp> (default ~/apps/org-clipper-runs/<stamp>) and drop their
# buffers in Emacs, so a run starts clean.
set -euo pipefail

org_dir="${ORG_DIR:-$HOME/org}"
backup_root="${BACKUP_ROOT:-$HOME/apps/org-clipper-runs}"
allow_reset="${OCL_E2E_ALLOW_ORG_RESET:-0}"
dry_run=0
force=0

while [ "$#" -gt 0 ]; do
  case "$1" in
    --org-dir)
      if [ "$#" -lt 2 ]; then
        echo "Error: --org-dir requires a path argument" >&2
        exit 2
      fi
      org_dir="$2"
      shift 2
      ;;
    --org-dir=*)
      org_dir="${1#--org-dir=}"
      shift
      ;;
    --dry-run)
      dry_run=1
      shift
      ;;
    --yes)
      allow_reset=1
      shift
      ;;
    --force)
      force=1
      shift
      ;;
    -h|--help)
      cat <<'EOF'
Usage: reset-e2e-org.sh [--org-dir PATH] [--dry-run] [--yes] [--force]

Moves e2e output files (clips.org, reading.org, worldbuilding.org, notes, clips)
from ORG_DIR (default ~/org) into $BACKUP_ROOT/<timestamp> and kills matching
Emacs buffers.

Safety gate:
  Refuses unless ORG_DIR/.org-clipper-e2e-sandbox exists, --yes is passed, or
  OCL_E2E_ALLOW_ORG_RESET=1 is set.
EOF
      exit 0
      ;;
    *)
      echo "Error: unknown argument: $1" >&2
      exit 2
      ;;
  esac
done

org_dir="${org_dir%/}"
targets=(clips.org reading.org worldbuilding.org notes clips)

existing_targets=()
for f in "${targets[@]}"; do
  if [ -e "$org_dir/$f" ]; then
    existing_targets+=("$f")
  fi
done

elisp_escape() {
  local s="$1"
  s="${s//\\/\\\\}"
  s="${s//\"/\\\"}"
  printf '%s' "$s"
}

org_dir_el="$(elisp_escape "$org_dir")"
match_expr="(and f (let* ((ft (file-truename f)) (dt (directory-file-name (file-truename dir))) (hit nil)) (dolist (d (if (equal dir dt) (list dir) (list dir dt))) (when (or (member f (list (concat d \"/clips.org\") (concat d \"/reading.org\") (concat d \"/worldbuilding.org\"))) (member ft (list (concat d \"/clips.org\") (concat d \"/reading.org\") (concat d \"/worldbuilding.org\"))) (string-prefix-p (concat d \"/notes/\") f) (string-prefix-p (concat d \"/notes/\") ft) (string-prefix-p (concat d \"/clips/\") f) (string-prefix-p (concat d \"/clips/\") ft)) (setq hit t))) hit))"

query_buffers() {
  local extra_cond="$1"
  local expr="(let ((dir \"$org_dir_el\") (res nil)) (dolist (b (buffer-list)) (let ((f (buffer-file-name b))) (when (and $match_expr $extra_cond) (push b res)))) (mapconcat #'buffer-name (nreverse res) \", \"))"
  local out=""
  if command -v emacsclient >/dev/null 2>&1; then
    out="$(emacsclient --eval "$expr" 2>/dev/null || true)"
    out="${out#\"}"
    out="${out%\"}"
  fi
  printf '%s' "$out"
}

if [ "$dry_run" -eq 1 ]; then
  matching_buffers="$(query_buffers "t")"
  echo "Dry run (no files moved, no buffers killed)"
  echo "Target directory: $org_dir"
  if [ "${#existing_targets[@]}" -gt 0 ]; then
    echo "Affected files/directories: ${existing_targets[*]}"
  else
    echo "Affected files/directories: (none)"
  fi
  if [ -n "$matching_buffers" ]; then
    echo "Matching Emacs buffers: $matching_buffers"
  else
    echo "Matching Emacs buffers: (none)"
  fi
  exit 0
fi

if [ ! -e "$org_dir/.org-clipper-e2e-sandbox" ] && [ "$allow_reset" != "1" ]; then
  {
    echo "Refusing to reset Org directory: $org_dir"
    echo "No sandbox marker ($org_dir/.org-clipper-e2e-sandbox) or explicit opt-in found."
    if [ "${#existing_targets[@]}" -gt 0 ]; then
      echo "Affected files/directories that would be moved: ${existing_targets[*]}"
    else
      echo "Target files/directories that would be checked: ${targets[*]}"
    fi
    echo "To proceed, create $org_dir/.org-clipper-e2e-sandbox, pass --yes, or set OCL_E2E_ALLOW_ORG_RESET=1."
  } >&2
  exit 1
fi

if [ "$force" -ne 1 ]; then
  modified_buffers="$(query_buffers "(buffer-modified-p b)")"
  if [ -n "$modified_buffers" ]; then
    {
      echo "Refusing to discard unsaved Emacs buffer modifications: $modified_buffers"
      echo "Save or revert those buffers first, or pass --force to discard them."
    } >&2
    exit 1
  fi
fi

dest="$backup_root/$(date +%Y%m%d-%H%M%S)"
mkdir -p "$dest"
moved=()
for f in "${targets[@]}"; do
  if [ -e "$org_dir/$f" ]; then
    mv "$org_dir/$f" "$dest/"
    moved+=("$f")
  fi
done
if command -v emacsclient >/dev/null 2>&1; then
  emacsclient --eval "(let ((dir \"$org_dir_el\")) (dolist (b (buffer-list)) (let ((f (buffer-file-name b))) (when $match_expr (with-current-buffer b (set-buffer-modified-p nil)) (kill-buffer b)))))" >/dev/null 2>&1 || true
fi
if [ "${#moved[@]}" -gt 0 ]; then
  echo "Moved (${moved[*]}) -> $dest"
else
  echo "No target files found in $org_dir (backup dir: $dest)"
fi
