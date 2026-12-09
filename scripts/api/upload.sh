#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/common.sh"

if [[ "$#" -lt 2 ]]; then
  printf 'Usage: bash upload.sh BASE_URL FILE [FILE ...]\n' >&2
  exit 2
fi
require_tools
set_base_url "$1"
shift

args=()
for file in "$@"; do
  if [[ ! -f "$file" ]]; then
    printf 'File not found: %s\n' "$file" >&2
    exit 2
  fi
  args+=(-F "files=@${file}")
done
request_json -X POST "${args[@]}" "$BASE_URL/v1/uploads"
