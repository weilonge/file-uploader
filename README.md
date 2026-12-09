# File Upload Service

A Node.js/TypeScript API for uploading 1–10 files, validating their actual content, storing them privately, and retrieving metadata with **15-minute signed download URLs**. Uploads are all-or-nothing from the API's perspective: metadata is published only after all object writes succeed.

## Overview

- **Google Cloud services:** Cloud Run (hosting), Cloud Storage (private file objects), Firestore Native mode (metadata), IAM Credentials API (keyless signed-URL generation). Cloud Build and Artifact Registry support source deployments.
- **Framework and libraries:** Fastify 5 with `@fastify/multipart` for HTTP/multipart handling; Sharp for image decoding/content checks; `@google-cloud/storage` and `@google-cloud/firestore` for persistence. TypeScript, Vitest, ESLint and Prettier support development.
- **Constraints:** 1–10 files, up to **5 MiB per file** and **25 MiB aggregate accepted file content** per upload. Supported types: UTF-8 `.txt`/`.csv`, PNG, JPEG, GIF and WebP. Non-file form fields are ignored. The multipart wire body (including fields/headers) is not subject to the same aggregate byte counter.

## Run and test locally

Requires Node.js 20+ and npm. Tests use in-memory adapters and **do not need GCP credentials**:

```sh
npm ci
npm run verify
```

To run the API against your own GCP resources (Firestore Native database, private GCS bucket and an identity with the required permissions):

```sh
export GCP_PROJECT_ID="YOUR_PROJECT_ID"
export FIRESTORE_DATABASE_ID="file-uploader"
export GCS_BUCKET="YOUR_PRIVATE_BUCKET"
gcloud auth application-default login
npm run dev
```

The API listens on `http://localhost:8080` by default. `FIRESTORE_DATABASE_ID` is required; the service does not silently use the default database. Local cloud-backed requests use real GCP resources and may incur charges.

## API examples

Set `BASE_URL` to the live deployment (or `http://localhost:8080`) and create a small example file:

```sh
export BASE_URL="https://file-uploader-<########>-ts.a.run.app"
printf 'hello\n' > /tmp/file-uploader-example.txt

# Successful upload: 201; copy uploadId from the JSON response.
curl -i -F "files=@/tmp/file-uploader-example.txt" "$BASE_URL/v1/uploads"

# Retrieve metadata and fresh 15-minute signed URLs: 200.
curl -i "$BASE_URL/v1/uploads/UPLOAD_ID"

# Optional stable download route (redirects to a fresh signed URL).
curl -fSL "$BASE_URL/v1/uploads/UPLOAD_ID/files/FILE_ID/download" -o /tmp/file-uploader-download.txt

# Failure examples: 400, 415, 404 respectively.
curl -i -H "Content-Type: application/json" -d '{}' "$BASE_URL/v1/uploads"
printf 'not an image\n' > /tmp/file-uploader-invalid.png
curl -i -F "files=@/tmp/file-uploader-invalid.png" "$BASE_URL/v1/uploads"
curl -i "$BASE_URL/v1/uploads/not-a-valid-id"
```

`POST /v1/uploads` accepts `multipart/form-data` parts named `files` and returns `{uploadId, createdAt, files:[{fileId,name,contentType,size}]}`. `GET /v1/uploads/:uploadId` returns the same metadata plus `downloadUrl`, `downloadUrlExpiresAt` and `stableDownloadUrl` for each file. Errors use `{ "error": { "code": "...", "message": "..." } }`; invalid requests return 400, oversized uploads 413, invalid types/content 415, unknown uploads 404, and unexpected service failures 503. `GET /health` returns a liveness response.

## Storage model and failure handling

- **Firestore:** `uploads/{uploadId}` stores `uploadId`, `createdAt`, and file records (`fileId`, `name`, `contentType`, `size`, `objectName`).
- **Cloud Storage:** private objects at `uploads/{uploadId}/{fileId}`, addressed by random UUIDs. A completed Firestore document is the API's visibility marker; downloads use short-lived GCS V4 signed URLs.
- **Failure handling:** all files are content-validated before cloud writes. If a GCS write or Firestore creation fails, the service attempts compensating deletion of attempted objects. This is not an atomic transaction across services: crashes and ambiguous remote failures can leave orphaned objects or require reconciliation.

## Deployment and IAM

See **[Google Cloud setup and deployment](docs/GCLOUD_SETUP.md)** for resource creation, exact deployment commands, IAM scopes and the [read-only permissions verification script](scripts/verify-gcp-permissions.sh).

The deployed service uses a dedicated **keyless Cloud Run runtime service account** with `roles/datastore.user` (project scope), `roles/storage.objectAdmin` (application-bucket scope), and `roles/iam.serviceAccountTokenCreator` (on itself, for V4 signing). The build identity has source-bucket `roles/storage.objectViewer` and Artifact Registry repository `roles/artifactregistry.writer`. The application bucket enforces public access prevention and uniform bucket-level access; the **demo API itself is unauthenticated**.

## Trade-offs and production follow-ups

The service prioritizes a small, understandable implementation and safe error responses over production-scale throughput. Files are buffered in memory before writes, and the 25 MiB counter measures accepted file data rather than full multipart wire bytes. Public uploads lack authentication and application-level rate limiting, so abuse and cost exposure remain. Before production: add authentication/authorization and abuse controls, tune concurrency and memory use, introduce retention/orphan reconciliation and monitoring, test cloud failure paths, and consider malware scanning. Download-attempt analytics are best-effort. Authentication, malware scanning, deletion/retention and resumable uploads are outside the assignment's required scope.
