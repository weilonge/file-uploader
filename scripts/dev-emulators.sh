#!/usr/bin/env bash
set -euo pipefail

export GCP_PROJECT_ID="demo-file-uploader"
export FIRESTORE_DATABASE_ID="file-uploader"
export GCS_BUCKET="file-uploader-local"
export FIRESTORE_EMULATOR_HOST="127.0.0.1:8085"
export GCS_EMULATOR_HOST="http://127.0.0.1:4443"
export GCS_EMULATOR_PUBLIC_HOST="http://127.0.0.1:4443"

exec npm run dev
