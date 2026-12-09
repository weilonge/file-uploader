#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/common.sh"

if [[ "$#" -ne 2 ]]; then
  printf 'Usage: bash metadata.sh BASE_URL UPLOAD_ID\n' >&2
  exit 2
fi
require_tools
set_base_url "$1"
upload_id="$2"
if [[ ! "$upload_id" =~ ^[a-zA-Z0-9-]+$ ]]; then
  printf 'Invalid upload ID\n' >&2
  exit 2
fi
# By default, do not print bearer-style signed URLs.
request_json "$BASE_URL/v1/uploads/$upload_id" | jq 'del(.files[].downloadUrl)'
