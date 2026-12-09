#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/common.sh"

if [[ "$#" -ne 4 ]]; then
  printf 'Usage: bash download.sh BASE_URL UPLOAD_ID FILE_ID OUTPUT_PATH\n' >&2
  exit 2
fi
require_tools
set_base_url "$1"
upload_id="$2"
file_id="$3"
output_path="$4"
for id in "$upload_id" "$file_id"; do
  if [[ ! "$id" =~ ^[a-zA-Z0-9-]+$ ]]; then
    printf 'Invalid upload or file ID\n' >&2
    exit 2
  fi
done
if [[ -e "$output_path" ]]; then
  printf 'Output already exists (will not overwrite): %s\n' "$output_path" >&2
  exit 2
fi
# Follow the API's stable redirect to a short-lived signed URL.
# Do not print the redirect URL or the downloaded file contents.
curl --fail --silent --show-error --location \
  --output "$output_path" \
  "$BASE_URL/v1/uploads/$upload_id/files/$file_id/download" || {
    rm -f "$output_path"
    exit 1
  }
printf 'Downloaded to: %s\n' "$output_path"
