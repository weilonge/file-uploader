#!/usr/bin/env bash
# Shared helpers for API scripts. Source this file; do not run it directly.
set -euo pipefail

require_tools() {
  for tool in curl jq; do
    if ! command -v "$tool" >/dev/null 2>&1; then
      printf 'Missing required tool: %s\n' "$tool" >&2
      exit 1
    fi
  done
}

set_base_url() {
  if [[ -z "${1:-}" ]]; then
    printf 'Missing API base URL.\n' >&2
    exit 2
  fi
  BASE_URL="${1%/}"
  case "$BASE_URL" in
    http://*|https://*) ;;
    *) printf 'Base URL must start with http:// or https://\n' >&2; exit 2 ;;
  esac
}

request_json() {
  local body_file status
  body_file="$(mktemp)"
  status="$(curl --silent --show-error --output "$body_file" --write-out '%{http_code}' "$@")" || {
    rm -f "$body_file"
    return 1
  }
  if [[ "$status" -lt 200 || "$status" -ge 300 ]]; then
    printf 'HTTP %s\n' "$status" >&2
    cat "$body_file" >&2
    printf '\n' >&2
    rm -f "$body_file"
    return 1
  fi
  jq . "$body_file"
  rm -f "$body_file"
}
