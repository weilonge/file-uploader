# File Upload Service (initial implementation)

Fastify + TypeScript, Google Cloud Storage (private objects), Firestore (Native mode). Docker is **not** required for local development.

## Requirements

Node.js 20+, npm, and (for real cloud tests) Google Cloud CLI, a GCP project with billing enabled, Firestore Native mode and a private GCS bucket.

## Local development

```sh
npm install
npm test
npm run typecheck
export GCP_PROJECT_ID='your-project-id'
export GCS_BUCKET='your-private-bucket'
export FIRESTORE_DATABASE_ID='file-uploader'
gcloud auth application-default login
npm run dev
```

`FIRESTORE_DATABASE_ID` is required; the service does not fall back to `(default)` to avoid accessing an unrelated database.

Tests use in-memory adapters and do not contact GCP. `npm run dev` requires environment configuration but will not access cloud services until requests require them. For cloud integration tests, use a dedicated test bucket and project and clean up uploaded objects/documents.

## API

```sh
curl -F 'files=@example.txt' http://localhost:8080/v1/uploads
curl http://localhost:8080/v1/uploads/UPLOAD_ID
curl -X POST -H 'Content-Type: application/json' -d '{}' http://localhost:8080/v1/uploads
curl -F 'files=@example.bmp' http://localhost:8080/v1/uploads
curl http://localhost:8080/v1/uploads/not-a-valid-id
```

Upload response: `201 {uploadId, createdAt, files:[{fileId,name,contentType,size}]}`. Retrieval response includes a new 15-minute GCS V4 signed URL and its expiration for each file. `GET /health` is a liveness-only endpoint.

## Data model

Firestore: `uploads/{uploadId}` with `{uploadId, createdAt, files:[{fileId,name,contentType,size,objectName}]}`. A Firestore document is created **only after** all objects are uploaded. Its existence acts as the completion marker.

GCS objects: `uploads/{uploadId}/{fileId}`. All objects remain private; access is via short-lived signed URLs. Identifiers use random UUIDs.

## Failure handling

All files are validated in memory before cloud writes. If an object write or Firestore commit fails, the service attempts to delete all objects it attempted to write. An incomplete upload has no committed Firestore document and is not retrievable via the API. Abrupt process crashes may leave orphaned private objects; a production version needs a cleanup/reconciliation process. Firestore commit outcome can be ambiguous after a network timeout; production reconciliation should resolve this before cleanup to avoid a completed record referencing deleted objects.

## GCP setup / deployment (to complete during integration phase)

- Enable Cloud Run, Cloud Build, Artifact Registry, Firestore, Cloud Storage and IAM Credentials APIs.
- Create Firestore Native database, a **private** bucket with public access prevention, and a dedicated runtime service account.
- Scope bucket permissions to the runtime account (for example `roles/storage.objectUser`); use `roles/datastore.user` for Firestore access. V4 signing using attached service account identity requires `iam.serviceAccounts.signBlob` (typically `roles/iam.serviceAccountTokenCreator` on the signer identity) and the IAM Credentials API.
- Deploy from source using `gcloud run deploy SERVICE --source . --region REGION --service-account SERVICE_ACCOUNT_EMAIL --set-env-vars GCP_PROJECT_ID=PROJECT,GCS_BUCKET=BUCKET,FIRESTORE_DATABASE_ID=DATABASE`. Cloud Build builds the Linux image remotely. A production-ready Dockerfile/build configuration and exact IAM commands will be added before deployment.

## Before production

Add upload authentication/authorization, rate limiting and abuse protection, retention/cleanup of abandoned objects, malware scanning, structured audit logging, cloud integration tests, and monitoring. Public unauthenticated upload endpoints can be abused and incur cloud charges. Validate total HTTP request body bytes at ingress if the 25 MB limit is interpreted to include multipart overhead, rather than just aggregate file bytes. Add robust handling of interrupted multipart requests and ambiguous Firestore commit results.

## Scope status

This is a **first iteration**, not a final submission. It intentionally implements the two required endpoints before deployment tooling, additional failure tests and the optional stable redirect download endpoint.
