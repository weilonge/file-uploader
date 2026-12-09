#!/usr/bin/env bash
set -euo pipefail

# Defaults work with emulators running on the same machine. Override either
# endpoint when Docker Compose is running on a different trusted LAN host.
export GCP_PROJECT_ID="${GCP_PROJECT_ID:-demo-file-uploader}"
export FIRESTORE_DATABASE_ID="${FIRESTORE_DATABASE_ID:-file-uploader}"
export GCS_BUCKET="${GCS_BUCKET:-file-uploader-local}"
export FIRESTORE_EMULATOR_HOST="${FIRESTORE_EMULATOR_HOST:-127.0.0.1:8085}"
export GCS_EMULATOR_HOST="${GCS_EMULATOR_HOST:-http://127.0.0.1:4443}"

exec npm run dev
