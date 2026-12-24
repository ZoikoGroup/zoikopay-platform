#!/usr/bin/env bash
# Creates the local webhook key-encryption key (OPEN_QUESTIONS Q45 45.12):
# 32 random bytes, base64, in a git-ignored *.key file readable only by you.
# Local development only. It never prints the key and never overwrites an
# existing file (a new key would make every sealed secret unreadable).
#
#   scripts/webhook-kek.sh [path]    default: deploy/compose/webhook-kek.key
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
path="${1:-$root/deploy/compose/webhook-kek.key}"

if [ -e "$path" ]; then
  echo "refusing to overwrite $path (delete it yourself if you really want a new key; existing webhook secrets will no longer open)" >&2
  exit 1
fi
case "$path" in
  *.key) ;;
  *) echo "the key file name must end in .key so git ignores it" >&2; exit 2 ;;
esac

umask 077
head -c 32 /dev/urandom | base64 | tr -d '\n' > "$path"
echo >> "$path"
chmod 600 "$path" 2>/dev/null || true
if git -C "$root" check-ignore -q "$path" 2>/dev/null || [ "${path#"$root"/}" = "$path" ]; then
  echo "created $path (contents not shown)"
else
  rm -f "$path"
  echo "refusing: $path would not be git-ignored" >&2
  exit 1
fi
