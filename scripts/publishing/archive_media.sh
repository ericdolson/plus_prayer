#!/usr/bin/env bash
# Archive list N's media after it is published, then free the disk space.
#
#   scripts/publishing/archive_media.sh N
#
# 1. publish/N.mp4 and publish/N_thumbnail.png: already uploaded by publish-list
#    step 0. Delete each local copy ONLY if its md5 matches the object in
#    gs://…/publishing_videos/. A missing object or a mismatch keeps the file.
# 2. raw/N.mov and raw/"N *" (normally "N Audio Extracted.wav" / ".pkf"):
#    upload each to gs://…/raw_videos/<same filename> with a download token
#    (as earlier lists were). If an object already exists there, it is not
#    overwritten: a matching md5 counts as uploaded; a mismatch is an error.
# 3. Delete each raw file ONLY after its uploaded md5 matches the local md5.
#
# RAW_ONLY=1 skips step 1 (for backfilling raw files of older lists).
#
# Exits non-zero if anything was kept back. Files that verified are still
# deleted, and each kept file is named with the reason.
set -uo pipefail

N="${1:?usage: archive_media.sh N}"
[[ "$N" =~ ^[0-9]+$ ]] || { echo "N must be a number: $N" >&2; exit 2; }

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PUB="$ROOT/publishing/videos/publish"
RAW="$ROOT/publishing/videos/raw"
BUCKET="gs://plusprayer.firebasestorage.app"
FAIL=0

local_md5()  { gcloud storage hash "$1" --skip-crc32c --format="value(md5_hash)"; }
remote_md5() { gcloud storage objects describe "$1" --format="value(md5_hash)" 2>/dev/null; }

content_type() {
  case "${1##*.}" in
    mov) echo video/quicktime ;;
    wav) echo audio/wav ;;
    mp4) echo video/mp4 ;;
    png) echo image/png ;;
    *)   echo application/octet-stream ;;
  esac
}

# Delete $1 only if its md5 matches object $2.
delete_if_matches() {
  local f="$1" obj="$2" r l
  r="$(remote_md5 "$obj")"
  if [[ -z "$r" ]]; then echo "KEPT   $f — no object at $obj"; FAIL=1; return; fi
  l="$(local_md5 "$f")"
  if [[ "$l" == "$r" ]]; then rm -- "$f" && echo "DELETED $f (md5 matches $obj)"
  else echo "KEPT   $f — md5 $l ≠ $obj $r"; FAIL=1; fi
}

echo "== publish media for list $N"
[[ "${RAW_ONLY:-}" == 1 ]] && echo "skipped (RAW_ONLY=1)" || for name in "$N.mp4" "${N}_thumbnail.png"; do
  f="$PUB/$name"
  if [[ -f "$f" ]]; then delete_if_matches "$f" "$BUCKET/publishing_videos/$name"
  else echo "absent $f (already removed?)"; fi
done

echo "== raw media for list $N"
shopt -s nullglob
raws=("$RAW/$N".* "$RAW/$N "*)
shopt -u nullglob
if (( ${#raws[@]} == 0 )); then
  echo "no raw files for list $N in $RAW"; FAIL=1
else
  (( ${#raws[@]} == 3 )) || echo "note: ${#raws[@]} raw files (usually 3)"
  for f in "${raws[@]}"; do
    name="$(basename "$f")"
    obj="$BUCKET/raw_videos/$name"
    if [[ -n "$(remote_md5 "$obj")" ]]; then
      echo "exists $obj — not overwriting; checking md5"
    else
      token="$(uuidgen | tr 'A-Z' 'a-z')"
      if ! gcloud storage cp "$f" "$obj" --content-type="$(content_type "$f")" \
           --custom-metadata="firebaseStorageDownloadTokens=$token" --quiet; then
        echo "KEPT   $f — upload failed"; FAIL=1; continue
      fi
      echo "UPLOADED $obj"
    fi
    delete_if_matches "$f" "$obj"
  done
fi

exit $FAIL
