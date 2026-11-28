#!/usr/bin/env bash
# install-org-clipper.sh: install the Org Web Clipper receiver for one user.
#
# Copies server/ + emacs/ to PREFIX, installs pandoc if missing, creates the
# bearer token (mode 600, never printed), installs a service (system unit when
# run as root under systemd, user unit otherwise, or a nohup launcher when
# there is no systemd), and builds the extension zips.
#
# Usage: install-org-clipper.sh [options]
#   --user NAME            target user (default: $SUDO_USER or $USER)
#   --port N               listen port on 127.0.0.1 (default 14580)
#   --prefix DIR           install dir (default ~/.local/share/org-clipper)
#   --allow-origin ORIGIN  extra allowed Origin, e.g. moz-extension://UUID (repeatable)
#   --allow-any-extension-origin   accept any chrome-/moz-extension origin (token still required)
#   --no-service           do not install or start a service
#   --skip-apt             never apt-get install (fail if pandoc is missing)
#   --uninstall            stop and remove the service and PREFIX (keeps the token and ~/org)
#   --dry-run              print what would happen
#   -h, --help
set -euo pipefail

SRC="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TARGET_USER="${SUDO_USER:-${USER:-$(id -un)}}"
PORT=14580
PREFIX=""
NO_SERVICE=0
SKIP_APT=0
UNINSTALL=0
DRY_RUN=0
ANY_EXT=0
declare -a ORIGINS=()

log()  { printf '==> %s\n' "$*"; }
info() { printf '    %s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
die()  { printf 'error: %s\n' "$*" >&2; exit 1; }

usage() { sed -n '2,21p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --user) [[ $# -ge 2 ]] || die "$1 needs a value"; TARGET_USER="$2"; shift 2 ;;
    --port) [[ $# -ge 2 ]] || die "$1 needs a value"; PORT="$2"; shift 2 ;;
    --prefix) [[ $# -ge 2 ]] || die "$1 needs a value"; PREFIX="$2"; shift 2 ;;
    --allow-origin) [[ $# -ge 2 ]] || die "$1 needs a value"; ORIGINS+=("$2"); shift 2 ;;
    --allow-any-extension-origin) ANY_EXT=1; shift ;;
    --no-service) NO_SERVICE=1; shift ;;
    --skip-apt) SKIP_APT=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown option: $1 (see --help)" ;;
  esac
done

[[ "$PORT" =~ ^[0-9]+$ && "$PORT" -ge 1024 && "$PORT" -le 65535 ]] || die "--port must be 1024-65535"
for o in "${ORIGINS[@]}"; do
  [[ "$o" =~ ^(chrome|moz)-extension://[A-Za-z0-9-]+$|^https?://[A-Za-z0-9.:-]+$ ]] || die "bad --allow-origin: $o"
done

getent passwd "$TARGET_USER" >/dev/null || die "no such user: $TARGET_USER"
TARGET_HOME="$(getent passwd "$TARGET_USER" | cut -d: -f6)"
TARGET_UID="$(id -u "$TARGET_USER")"
TARGET_GID="$(id -g "$TARGET_USER")"
PREFIX="${PREFIX:-${TARGET_HOME}/.local/share/org-clipper}"
CONF_DIR="${TARGET_HOME}/.config/org-clipper"
TOKEN_FILE="${CONF_DIR}/token"
LAUNCHER="${TARGET_HOME}/.local/bin/org-clipper-server"
SYSTEM_UNIT="/etc/systemd/system/doom-org-clipper.service"
USER_UNIT="${TARGET_HOME}/.config/systemd/user/org-clipper.service"
IS_ROOT=0; [[ "$(id -u)" -eq 0 ]] && IS_ROOT=1

run() {
  if [[ "$DRY_RUN" -eq 1 ]]; then printf 'DRY: '; printf '%q ' "$@"; printf '\n'; return 0; fi
  "$@"
}
as_user() {
  if [[ "$IS_ROOT" -eq 1 && "$TARGET_USER" != root ]]; then
    run sudo -u "$TARGET_USER" -H env HOME="$TARGET_HOME" XDG_RUNTIME_DIR="/run/user/${TARGET_UID}" "$@"
  else
    run "$@"
  fi
}
sudo_cmd() {
  if [[ "$IS_ROOT" -eq 1 ]]; then run "$@"
  elif command -v sudo >/dev/null 2>&1; then run sudo "$@"
  else die "need root or sudo for: $*"; fi
}
systemd_running() { [[ -d /run/systemd/system ]] && [[ "$(ps -p 1 -o comm= 2>/dev/null)" == systemd ]]; }

server_args() {
  local a="--host 127.0.0.1 --port ${PORT}"
  local o
  for o in "${ORIGINS[@]}"; do a+=" --allow-origin ${o}"; done
  [[ "$ANY_EXT" -eq 1 ]] && a+=" --allow-any-extension-origin"
  printf '%s' "$a"
}

uninstall() {
  log "removing Org Web Clipper for ${TARGET_USER}"
  if [[ -f "$SYSTEM_UNIT" ]]; then
    sudo_cmd systemctl disable --now doom-org-clipper.service || true
    sudo_cmd rm -f "$SYSTEM_UNIT"; sudo_cmd systemctl daemon-reload || true
    info "removed doom-org-clipper.service"
  fi
  if [[ -f "$USER_UNIT" ]]; then
    as_user systemctl --user disable --now org-clipper.service || true
    as_user rm -f "$USER_UNIT"
    info "removed user unit org-clipper.service"
  fi
  if [[ -x "$LAUNCHER" ]]; then as_user "$LAUNCHER" stop || true; as_user rm -f "$LAUNCHER"; fi
  if [[ -d "$PREFIX" && -f "$PREFIX/server/org_clipper_server.py" ]]; then
    as_user rm -rf "$PREFIX"; info "removed ${PREFIX}"
  fi
  info "kept ${TOKEN_FILE} and your Org files; delete the token by hand if you want it gone"
}

if [[ "$UNINSTALL" -eq 1 ]]; then uninstall; exit 0; fi

log "Org Web Clipper receiver for ${TARGET_USER} on 127.0.0.1:${PORT}"

# -- dependencies
command -v python3 >/dev/null 2>&1 || NEED_PY=1
if ! command -v pandoc >/dev/null 2>&1 || [[ "${NEED_PY:-0}" -eq 1 ]]; then
  [[ "$SKIP_APT" -eq 0 ]] || die "pandoc/python3 missing and --skip-apt given"
  command -v apt-get >/dev/null 2>&1 || die "install pandoc and python3 with your package manager"
  log "installing pandoc / python3"
  sudo_cmd apt-get update -qq
  sudo_cmd env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq pandoc python3
fi
python3 -c 'import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)' || die "python3 >= 3.9 needed"
command -v emacsclient >/dev/null 2>&1 || warn "emacsclient not on PATH yet (install Emacs first)"

# -- files
log "installing files to ${PREFIX}"
as_user mkdir -p "$PREFIX" "${TARGET_HOME}/.local/bin" "${TARGET_HOME}/.local/state/org-clipper"
as_user install -d -m 700 "$CONF_DIR"
same_dir=0
if [[ -d "$PREFIX" && "$(cd "$SRC" && pwd -P)" == "$(cd "$PREFIX" && pwd -P)" ]]; then same_dir=1; fi
if [[ "$same_dir" -eq 0 ]]; then
  for d in server emacs extension scripts; do
    as_user rm -rf "${PREFIX:?}/${d}"
    if [[ "$DRY_RUN" -eq 1 ]]; then info "DRY: copy ${SRC}/${d} -> ${PREFIX}/${d}"; continue; fi
    tar -C "$SRC" --exclude='__pycache__' --exclude='*.elc' -cf - "$d" | as_user tar -C "$PREFIX" -xf -
  done
  for f in README.md LICENSE; do [[ -f "$SRC/$f" ]] && as_user cp "$SRC/$f" "$PREFIX/$f"; done
fi

# -- token (created by the server itself, mode 600, never printed)
if [[ "$DRY_RUN" -eq 0 ]]; then
  as_user python3 "${PREFIX}/server/org_clipper_server.py" --token-file "$TOKEN_FILE" --print-token-path >/dev/null
  as_user chmod 600 "$TOKEN_FILE"
fi
info "token file: ${TOKEN_FILE} (mode 600; paste its contents into the extension options)"

# -- launcher (start/stop/status/run), used directly when there is no systemd
if [[ "$DRY_RUN" -eq 1 ]]; then
  info "DRY: write ${LAUNCHER}"
else
  as_user tee "$LAUNCHER" >/dev/null <<EOF
#!/usr/bin/env bash
# org-clipper-server launcher (generated by install-org-clipper.sh)
set -euo pipefail
SERVER="${PREFIX}/server/org_clipper_server.py"
ARGS="$(server_args)"
STATE="\${HOME}/.local/state/org-clipper"
PID="\${STATE}/server.pid"
LOG="\${STATE}/server.log"
mkdir -p "\$STATE"
running() { [[ -f "\$PID" ]] && kill -0 "\$(cat "\$PID")" 2>/dev/null; }
case "\${1:-status}" in
  run)    exec python3 "\$SERVER" \$ARGS ;;
  start)  if running; then echo "already running (pid \$(cat "\$PID"))"; exit 0; fi
          # shellcheck disable=SC2086
          nohup python3 "\$SERVER" \$ARGS >>"\$LOG" 2>&1 & echo \$! > "\$PID"; sleep 0.5
          running && echo "started (pid \$(cat "\$PID")), log \$LOG" || { echo "failed, see \$LOG"; exit 1; } ;;
  stop)   if running; then kill "\$(cat "\$PID")"; rm -f "\$PID"; echo stopped; else echo "not running"; fi ;;
  restart) "\$0" stop || true; "\$0" start ;;
  status) if running; then echo "running (pid \$(cat "\$PID"))"; else echo "not running"; fi
          curl -fsS "http://127.0.0.1:${PORT}/health" 2>/dev/null && echo || true ;;
  *) echo "usage: \$0 run|start|stop|restart|status"; exit 2 ;;
esac
EOF
  as_user chmod 755 "$LAUNCHER"
fi

# -- service
SERVICE_KIND="none"
if [[ "$NO_SERVICE" -eq 0 ]]; then
  if systemd_running && [[ "$IS_ROOT" -eq 1 ]]; then
    log "installing system unit doom-org-clipper.service"
    if [[ "$DRY_RUN" -eq 1 ]]; then info "DRY: write ${SYSTEM_UNIT}"; else
      tee "$SYSTEM_UNIT" >/dev/null <<EOF
[Unit]
Description=Org Web Clipper receiver for ${TARGET_USER}
After=network.target doom-xpra.service
Wants=doom-xpra.service

[Service]
Type=simple
User=${TARGET_USER}
Group=${TARGET_GID}
Environment=HOME=${TARGET_HOME}
# same runtime dir as doom-xpra.service, so emacsclient finds Emacs' socket
Environment=XDG_RUNTIME_DIR=/run/user/${TARGET_UID}
Environment=PATH=${TARGET_HOME}/.config/emacs/bin:${TARGET_HOME}/.local/bin:/snap/bin:/usr/local/bin:/usr/bin:/bin
ExecStart=/usr/bin/env python3 ${PREFIX}/server/org_clipper_server.py $(server_args)
Restart=on-failure
RestartSec=3
NoNewPrivileges=yes
ProtectSystem=full
ProtectKernelTunables=yes
ProtectControlGroups=yes
RestrictSUIDSGID=yes

[Install]
WantedBy=multi-user.target
EOF
    fi
    sudo_cmd systemctl daemon-reload
    sudo_cmd systemctl enable doom-org-clipper.service
    sudo_cmd systemctl restart doom-org-clipper.service
    SERVICE_KIND="system unit doom-org-clipper.service"
  elif systemd_running && as_user systemctl --user show-environment >/dev/null 2>&1; then
    log "installing user unit org-clipper.service"
    as_user mkdir -p "$(dirname "$USER_UNIT")"
    if [[ "$DRY_RUN" -eq 1 ]]; then info "DRY: write ${USER_UNIT}"; else
      as_user tee "$USER_UNIT" >/dev/null <<EOF
[Unit]
Description=Org Web Clipper receiver

[Service]
ExecStart=/usr/bin/env python3 ${PREFIX}/server/org_clipper_server.py $(server_args)
Restart=on-failure

[Install]
WantedBy=default.target
EOF
    fi
    as_user systemctl --user daemon-reload
    as_user systemctl --user enable --now org-clipper.service
    SERVICE_KIND="user unit org-clipper.service (run 'loginctl enable-linger ${TARGET_USER}' to keep it running after logout)"
  else
    log "no systemd: starting with ${LAUNCHER}"
    as_user "$LAUNCHER" restart
    SERVICE_KIND="launcher ${LAUNCHER} (re-run '${LAUNCHER} start' after a reboot)"
  fi
fi

# -- extension zips
if [[ "$DRY_RUN" -eq 0 ]]; then
  as_user python3 "${PREFIX}/scripts/build-extension.py" "${PREFIX}/dist" >/dev/null
fi

cat <<EOF

Org Web Clipper installed.
  receiver:   http://127.0.0.1:${PORT}  (${SERVICE_KIND})
  token:      ${TOKEN_FILE}  (never printed; copy it into the extension options)
  elisp:      ${PREFIX}/emacs/org-clipper.el
  extension:  ${PREFIX}/extension  (Chrome: Load unpacked)  or  ${PREFIX}/dist/*.zip

Doom config (yours, not changed by this script):
  ;; config.el
  (use-package! org-clipper
    :load-path "${PREFIX}/emacs"
    :commands (org-clipper-server-call org-clipper org-clipper-add-template)
    :config (org-clipper-use-example-templates))   ; or your own templates

Remote (VPS): expose it through Caddy at https://YOUR-DOMAIN/clip (deploy-doom-xpra.sh --org-clipper does this)
or tunnel it: ssh -L ${PORT}:127.0.0.1:${PORT} ${TARGET_USER}@HOST
EOF
