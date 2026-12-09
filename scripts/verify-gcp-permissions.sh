#!/usr/bin/env bash
# Read-only audit of the file-uploader service identities and bucket settings.
set -euo pipefail

: "${PROJECT_ID:?Set PROJECT_ID, e.g. PROJECT_ID=my-project bash scripts/verify-gcp-permissions.sh}"
REGION="${REGION:-australia-southeast1}"
SERVICE="${SERVICE:-file-uploader}"
REPOSITORY="${REPOSITORY:-file-uploader}"
BUCKET="${BUCKET:-${PROJECT_ID}-file-uploader}"
SOURCE_BUCKET="${SOURCE_BUCKET:-run-sources-${PROJECT_ID}-${REGION}}"
RUNTIME_SA="${RUNTIME_SA:-file-uploader-run@${PROJECT_ID}.iam.gserviceaccount.com}"

command -v gcloud >/dev/null || { echo "gcloud CLI is required" >&2; exit 1; }

printf 'Read-only IAM audit: project=%s region=%s service=%s\n' "$PROJECT_ID" "$REGION" "$SERVICE"
printf 'Confirm this is the intended project before proceeding.\n\n'

section() { printf '\n=== %s ===\n' "$1"; }

section "Cloud Run runtime identity and service URL"
gcloud run services describe "$SERVICE" --project="$PROJECT_ID" --region="$REGION" \
  --format="yaml(spec.template.spec.serviceAccountName,status.url)"

section "Project IAM policy (including Firestore access)"
gcloud projects get-iam-policy "$PROJECT_ID" --format="yaml(bindings)"

section "Application bucket IAM"
gcloud storage buckets get-iam-policy "gs://$BUCKET"

section "Runtime service account IAM (signed URL signing)"
gcloud iam service-accounts get-iam-policy "$RUNTIME_SA" --project="$PROJECT_ID"

section "Cloud Build default identity"
gcloud builds get-default-service-account --project="$PROJECT_ID"

section "Artifact Registry repository IAM"
gcloud artifacts repositories get-iam-policy "$REPOSITORY" \
  --project="$PROJECT_ID" --location="$REGION"

section "Cloud Run source-staging bucket IAM"
gcloud storage buckets get-iam-policy "gs://$SOURCE_BUCKET"

section "Application bucket access protections"
gcloud storage buckets describe "gs://$BUCKET" \
  --format="yaml(public_access_prevention,uniform_bucket_level_access,soft_delete_policy)"

printf '\nAudit commands completed. Review principals, role scopes, and bucket protections manually.\n'
