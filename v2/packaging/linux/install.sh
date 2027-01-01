#!/usr/bin/env bash
# Install an unpacked Linux build into the current user's XDG directories.
# No root access is needed. Run again to update, or pass --uninstall.
set -euo pipefail

SOURCE="${BASH_SOURCE[0]}"
while [[ -L "$SOURCE" ]]; do
  SOURCE_DIR="$(cd -P "$(dirname "$SOURCE")" && pwd)"
  SOURCE_TARGET="$(readlink "$SOURCE")"
  if [[ "$SOURCE_TARGET" = /* ]]; then
    SOURCE="$SOURCE_TARGET"
  else
    SOURCE="$SOURCE_DIR/$SOURCE_TARGET"
  fi
done
HERE="$(cd -P "$(dirname "$SOURCE")" && pwd)"

usage() {
  cat <<'EOF'
Usage:
  install.sh [PATH]            Install the unpacked Linux build (default: this build or release/HQ Bot-linux-<arch>)
  install.sh --uninstall       Remove the app, launcher, desktop entry and icons; keep ~/.config/HQ Bot
  install.sh --uninstall --purge
                               Also delete ~/.config/HQ Bot (saved gateways and drafts)
  install.sh --help            Show this help
EOF
}

action="install"
purge=0
root_arg=""
for arg in "$@"; do
  case "$arg" in
    --uninstall) action="uninstall" ;;
    --purge) purge=1 ;;
    -h|--help) usage; exit 0 ;;
    -*) printf 'Unknown option: %s\n' "$arg" >&2; usage >&2; exit 2 ;;
    *)
      if [[ -n "$root_arg" ]]; then
        printf 'Only one build path can be installed at a time.\n' >&2
        exit 2
      fi
      root_arg="$arg"
      ;;
  esac
done

if [[ "$purge" -eq 1 && "$action" != "uninstall" ]]; then
  printf '%s\n' '--purge is only valid together with --uninstall.' >&2
  exit 2
fi

CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/HQ Bot"
DATA_ROOT="${XDG_DATA_HOME:-$HOME/.local/share}"
DEST="$DATA_ROOT/hq-bot"
BIN="$HOME/.local/bin"
APPS="$DATA_ROOT/applications"
ICONS="$DATA_ROOT/icons/hicolor"
LOCK="$DATA_ROOT/hq-bot.lock"

STAGE=""
BACKUP=""
DESKTOP_TMP=""
LAUNCHER_TMP=""
COMMITTED=0
DEST_PLACED=0
LOCK_OWNED=0

# Remove interrupted staging copies left by a crash. Every installer,
# uninstaller and purge takes LOCK first, so this never touches a running
# installation. Never remove hq-bot.old.*: it may be the only copy left after
# a failed update.
clean_stale_stages() {
  local stale
  for stale in "$DATA_ROOT"/hq-bot.install.*; do
    [[ -d "$stale" && ! -L "$stale" ]] || continue
    rm -rf -- "$stale" || true
  done
}

backup_has_entries() {
  local entry
  for entry in "$1"/* "$1"/.[!.]* "$1"/..?*; do
    if [[ -e "$entry" || -L "$entry" ]]; then return 0; fi
  done
  return 1
}

cleanup() {
  status=$?
  trap '' INT TERM HUP
  trap - EXIT
  local restore_failed=0
  if [[ "$COMMITTED" -ne 1 && -n "$BACKUP" && ( -e "$BACKUP/old" || -L "$BACKUP/old" ) ]]; then
    if [[ -e "$DEST" || -L "$DEST" ]]; then
      if ! rm -rf -- "$DEST"; then
        restore_failed=1
      fi
    fi
    if [[ "$restore_failed" -eq 0 ]]; then
      if ! mv -- "$BACKUP/old" "$DEST"; then
        restore_failed=1
      fi
    fi
    if [[ "$restore_failed" -eq 1 ]]; then
      printf 'Could not restore the previous HQ Bot installation.\n' >&2
      printf 'The previous copy is kept at %s\n' "$BACKUP/old" >&2
      if [[ "$status" -eq 0 ]]; then status=1; fi
    fi
  fi
  if [[ "$COMMITTED" -eq 1 && -n "$BACKUP" && -d "$BACKUP" && ! -L "$BACKUP" ]]; then
    rm -rf -- "$BACKUP" || true
  fi
  if [[ "$COMMITTED" -ne 1 && -n "$BACKUP" && -d "$BACKUP" && ! -L "$BACKUP" && ! -e "$BACKUP/old" && ! -L "$BACKUP/old" ]]; then
    rm -rf -- "$BACKUP" || true
  fi
  if [[ "$COMMITTED" -ne 1 && "$DEST_PLACED" -eq 1 && -z "$BACKUP" ]]; then
    rm -rf -- "$DEST" || true
  fi
  if [[ -n "$DESKTOP_TMP" && ( -e "$DESKTOP_TMP" || -L "$DESKTOP_TMP" ) ]]; then
    rm -f -- "$DESKTOP_TMP" || true
  fi
  if [[ -n "$LAUNCHER_TMP" && -e "$LAUNCHER_TMP" ]]; then
    rm -f -- "$LAUNCHER_TMP" || true
  fi
  if [[ -n "$STAGE" && -d "$STAGE" && ! -L "$STAGE" ]]; then
    rm -rf -- "$STAGE" || true
  fi
  if [[ "$LOCK_OWNED" -eq 1 ]]; then
    rmdir "$LOCK" 2>/dev/null || true
    LOCK_OWNED=0
  fi
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

if ! mkdir -p "$DATA_ROOT" 2>/dev/null; then
  printf 'The HQ Bot data folder is not writable or cannot be created:\n  %s\n' "$DATA_ROOT" >&2
  printf 'Check the folder and its parent permissions and try again.\n' >&2
  exit 1
fi
if ! mkdir "$LOCK" 2>/dev/null; then
  if [[ -d "$LOCK" && ! -L "$LOCK" ]]; then
    printf 'Another HQ Bot install or removal is running.\n' >&2
    valid_backups=()
    named_backups=()
    dest_missing=0
    if [[ ! -e "$DEST" && ! -L "$DEST" ]]; then dest_missing=1; fi
    for backup in "$DATA_ROOT"/hq-bot.old.*; do
      [[ -d "$backup" && ! -L "$backup" ]] || continue
      backup_has_entries "$backup" || continue
      saved="$backup/old"
      if [[ ! -e "$saved" && ! -L "$saved" ]]; then saved="$backup"; fi
      if [[ "$dest_missing" -eq 1 && -f "$backup/old/hq-bot" && ! -L "$backup/old/hq-bot" && -x "$backup/old/hq-bot" ]]; then
        valid_backups+=("$backup")
      else
        named_backups+=("$saved")
      fi
    done
    if [[ "${#valid_backups[@]}" -eq 1 && "${#named_backups[@]}" -eq 0 ]]; then
      saved="${valid_backups[0]}/old"
      printf '\nA previous HQ Bot copy is saved at:\n  ' >&2
      printf '%q\n' "$saved" >&2
      printf 'To restore it, first make sure no installer is running, then run:\n' >&2
      printf '  rmdir %q\n' "$LOCK" >&2
      printf '  mv -- %q %q\n' "$saved" "$DEST" >&2
      printf '  rmdir %q\n' "${valid_backups[0]}" >&2
    else
      if [[ "${#valid_backups[@]}" -gt 1 ]]; then
        printf 'If no installer is running, remove the lock folder and try again.\n' >&2
        printf 'The lock folder is:\n  ' >&2
        printf '%q\n' "$LOCK" >&2
      else
        printf 'If no installer is running, remove the lock folder and try again:\n' >&2
        printf '  rmdir %q\n' "$LOCK" >&2
      fi
      if [[ "${#valid_backups[@]}" -gt 0 || "${#named_backups[@]}" -gt 0 ]]; then
        printf '\nPrevious HQ Bot copies:\n' >&2
        if [[ "${#valid_backups[@]}" -gt 0 ]]; then
          for backup in "${valid_backups[@]}"; do
            printf '  ' >&2
            printf '%q\n' "$backup/old" >&2
          done
        fi
        if [[ "${#named_backups[@]}" -gt 0 ]]; then
          for saved in "${named_backups[@]}"; do
            printf '  ' >&2
            printf '%q\n' "$saved" >&2
          done
        fi
      fi
    fi
    exit 1
  fi
  printf 'The HQ Bot data folder is not writable:\n  %s\n' "$DATA_ROOT" >&2
  printf 'Check its permissions and try again.\n' >&2
  exit 1
fi
LOCK_OWNED=1
clean_stale_stages

if [[ "$action" == "uninstall" ]]; then
  rm -rf "$DEST"
  rm -f "${HOME}/.local/bin/hq-bot"
  rm -f "$APPS/hq-bot.desktop"
  rm -f "$APPS/com.hqbot.linux.desktop"
  rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/autostart/com.hqbot.linux.bots.desktop"
  rm -f "$ICONS/512x512/apps/hq-bot.png"
  for size in 256x256 128x128 64x64 32x32; do
    rm -f "$ICONS/${size}/apps/hq-bot.png"
  done
  if command -v update-desktop-database >/dev/null 2>&1; then
    update-desktop-database "$APPS" >/dev/null 2>&1 || true
  fi
  if [[ "$purge" -eq 1 ]]; then
    rm -rf "$CONFIG_DIR"
    printf 'Removed HQ Bot from the user installation and deleted %s.\n' "$CONFIG_DIR"
  else
    printf 'Removed HQ Bot from the user installation.\n'
    if [[ -d "$CONFIG_DIR" ]]; then
      printf 'Kept your data in %s (saved gateways and drafts).\n' "$CONFIG_DIR"
      printf 'Run install.sh --uninstall --purge to delete it too.\n'
    fi
  fi
  exit 0
fi

if [[ -n "$root_arg" ]]; then
  ROOT="$(cd -P "$root_arg" && pwd)"
elif [[ -x "$HERE/hq-bot" ]]; then
  ROOT="$HERE"
else
  case "$(uname -m)" in
    x86_64|amd64) default_arch=x64 ;;
    aarch64|arm64) default_arch=arm64 ;;
    *) default_arch="$(uname -m)" ;;
  esac
  ROOT="$(cd -P "$HERE/../.." && pwd)/release/HQ Bot-linux-$default_arch"
fi

if [[ ! -x "$ROOT/hq-bot" ]]; then
  printf 'No Linux build found at %s\n' "$ROOT" >&2
  printf 'Build it first with: cd v2 && npm run install:linux\n' >&2
  exit 1
fi

case "$BIN/hq-bot" in
  *%*)
    printf 'HQ Bot cannot create a desktop launcher because the home path contains "%%":\n' >&2
    printf '  %s\n' "$BIN/hq-bot" >&2
    printf 'Move the home or XDG data path to one without "%%" and try again.\n' >&2
    exit 1
    ;;
esac

mkdir -p "$BIN" "$APPS" "$ICONS/512x512/apps" "$ICONS/256x256/apps" "$ICONS/128x128/apps" "$ICONS/64x64/apps" "$ICONS/32x32/apps"

# The packaged tree includes this script, so a later run can use the installed
# copy as both source and destination. Copy aside first, then replace. Keep the
# old app in a sibling backup until the whole install succeeds, and restore it
# if anything fails midway.
same_tree=0
if [[ -d "$DEST" && "$ROOT" -ef "$DEST" ]]; then
  same_tree=1
fi
if [[ "$same_tree" -eq 0 ]]; then
  STAGE="$(mktemp -d "$DATA_ROOT/hq-bot.install.XXXXXX")"
  cp -R -p -P "$ROOT/." "$STAGE/"
  if [[ -e "$DEST" || -L "$DEST" ]]; then
    BACKUP="$(mktemp -d "$DATA_ROOT/hq-bot.old.XXXXXX")"
    mv "$DEST" "$BACKUP/old"
  fi
  mv "$STAGE" "$DEST"
  STAGE=""
  DEST_PLACED=1
fi
# The command is a launcher, not a link. Chromium moves only its main process
# to a scope of its own, so the zygote and GPU processes would stay in the
# caller's scope and die with it (a terminal, an agent session), after which
# HQ Bot aborts with "GPU process isn't usable". Start all of it in one scope.
# Replace by rename: writing through an older link would overwrite the binary.
LAUNCHER_TMP="$(mktemp "$BIN/hq-bot.XXXXXX")"
{
  printf '#!/usr/bin/env bash\napp=%q\n' "$DEST/hq-bot"
  cat <<'EOF'
scope=(systemd-run --user --scope --quiet --collect --slice=app.slice --expand-environment=no)
if "${scope[@]}" -- true >/dev/null 2>&1; then
  exec "${scope[@]}" --unit="app-hqbot-$$-$RANDOM.scope" -- "$app" "$@"
fi
exec "$app" "$@"
EOF
} > "$LAUNCHER_TMP"
chmod 755 "$LAUNCHER_TMP"
mv -f "$LAUNCHER_TMP" "$BIN/hq-bot"
LAUNCHER_TMP=""

ICON_ROOT="$DEST/share/icons/hicolor"
if [[ ! -d "$ICON_ROOT" ]]; then
  ICON_ROOT="$ROOT/share/icons/hicolor"
fi
if [[ -d "$ICON_ROOT" ]]; then
  for size in 512x512 256x256 128x128 64x64 32x32; do
    mkdir -p "$ICONS/$size/apps"
    if [[ -f "$ICON_ROOT/$size/apps/hq-bot.png" ]]; then
      cp "$ICON_ROOT/$size/apps/hq-bot.png" "$ICONS/$size/apps/hq-bot.png"
    fi
  done
elif [[ -f "$HERE/icons/hq-bot.png" ]]; then
  cp "$HERE/icons/hq-bot.png" "$ICONS/512x512/apps/hq-bot.png"
  for size in 256x256 128x128 64x64 32x32; do
    cp "$HERE/icons/$size/hq-bot.png" "$ICONS/$size/apps/hq-bot.png"
  done
elif [[ ! -f "$ICONS/512x512/apps/hq-bot.png" ]]; then
  printf 'No HQ Bot icons found for this build.\n' >&2
  exit 1
fi

# Desktop Entry Exec quoting: field codes use %%, then quote escaping for
# double quote, backquote, dollar and backslash, then general string escaping
# of every backslash (so a literal backslash becomes four backslashes).
desktop_exec_quote() {
  local input="$1" output="" i ch
  for ((i = 0; i < ${#input}; i++)); do
    ch="${input:i:1}"
    case "$ch" in
      '%') output+='%%' ;;
      '\') output+='\\\\' ;;
      '"') output+='\\"' ;;
      '`') output+='\\`' ;;
      '$') output+='\\$' ;;
      *) output+="$ch" ;;
    esac
  done
  printf '"%s"' "$output"
}
# A Desktop Entry string (TryExec) escapes every literal backslash once.
desktop_string_escape() {
  local input="$1" output="" i ch
  for ((i = 0; i < ${#input}; i++)); do
    ch="${input:i:1}"
    case "$ch" in
      '\') output+='\\' ;;
      *) output+="$ch" ;;
    esac
  done
  printf '%s' "$output"
}
DESKTOP_SRC="$DEST/hq-bot.desktop"
[[ -f "$DESKTOP_SRC" ]] || DESKTOP_SRC="$ROOT/hq-bot.desktop"
[[ -f "$DESKTOP_SRC" ]] || DESKTOP_SRC="$(cd "$HERE/.." && pwd)/hq-bot.desktop"
DESKTOP_EXEC_BIN="$(desktop_exec_quote "$BIN/hq-bot")"
DESKTOP_TRYEXEC_BIN="$(desktop_string_escape "$BIN/hq-bot")"
DESKTOP_TMP="$(mktemp "$APPS/com.hqbot.linux.desktop.XXXXXX")"
while IFS= read -r line || [[ -n "$line" ]]; do
  case "$line" in
    Exec=*) printf 'Exec=%s %%U\n' "$DESKTOP_EXEC_BIN" ;;
    TryExec=*) printf 'TryExec=%s\n' "$DESKTOP_TRYEXEC_BIN" ;;
    *) printf '%s\n' "$line" ;;
  esac
done < "$DESKTOP_SRC" > "$DESKTOP_TMP"
mv "$DESKTOP_TMP" "$APPS/com.hqbot.linux.desktop"
DESKTOP_TMP=""
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "$APPS" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "$ICONS" >/dev/null 2>&1 || true
fi
COMMITTED=1

printf 'Installed HQ Bot to %s\n' "$DEST"
printf 'Run hq-bot or launch HQ Bot from your application launcher.\n'
