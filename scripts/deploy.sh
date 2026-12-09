#!/usr/bin/env bash
set -euo pipefail

# Always run from the repository root.
cd "$(dirname "$0")/.."

# Load production configuration.
if [[ ! -f .env.prod ]]; then
  echo "ERROR: .env.prod not found"
  exit 1
fi

source .env.prod

# Validate the target project.
EXPECTED_PROJECT_ID="project-37d9ffc8-58d1-4555-bdd"

if [[ "$PROJECT_ID" != "$EXPECTED_PROJECT_ID" ]]; then
  echo "ERROR: Unexpected GCP project: $PROJECT_ID"
  exit 1
fi

echo "Deploying $SERVICE"
echo "Project: $PROJECT_ID"
echo "Region: $REGION"

gcloud run deploy "$SERVICE" \
  --source . \
  --image "$REGION-docker.pkg.dev/$PROJECT_ID/file-uploader/$SERVICE" \
  --project="$PROJECT_ID" \
  --region="$REGION" \
  --service-account="$RUNTIME_SA" \
  --set-env-vars="GCP_PROJECT_ID=$PROJECT_ID,FIRESTORE_DATABASE_ID=$DATABASE,GCS_BUCKET=$BUCKET" \
  --min-instances="$MIN_INSTANCES" \
  --max-instances="$MAX_INSTANCES" \
  --allow-unauthenticated

echo "Deployment completed."