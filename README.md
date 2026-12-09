# File Upload Service

A Node.js/TypeScript API for uploading 1–10 files, validating their actual content, storing them privately, and retrieving metadata with **15-minute signed download URLs**. Uploads are all-or-nothing from the API's perspective: metadata is published only after all object writes succeed.

## Overview

- **Google Cloud services:** Cloud Run (hosting), Cloud Storage (private file objects), Firestore Native mode (metadata), IAM Credentials API (keyless signed-URL generation). Cloud Build and Artifact Registry support source deployments.
- **Framework and libraries:** Fastify 5 with `@fastify/multipart` for HTTP/multipart handling; Sharp for image decoding/content checks; `@google-cloud/storage` and `@google-cloud/firestore` for persistence. TypeScript, Vitest, ESLint and Prettier support development.
- **Constraints:** 1–10 files, up to **5 MiB per file** and **25 MiB aggregate accepted file content** per upload. Supported types: UTF-8 `.txt`/`.csv`, PNG, JPEG, GIF and WebP. Non-file form fields are ignored. The multipart wire body (including fields/headers) is not subject to the same aggregate byte counter.

## Run and test locally

Requires Node.js 20+ and npm. Run the automated tests with in-memory storage and repository adapters; **no GCP credentials or emulators are needed**:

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

The API listens on `http://localhost:8080` by default. `FIRESTORE_DATABASE_ID` is required; the service does not silently use the default database. With the variables above, the local server uses **real GCP services** and requests may incur charges. For the separate emulator workflow, see below. Automated tests use in-memory adapters; end-to-end testing can also target a deployed service.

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

**Firestore Native mode** stores one document per completed upload. The `files` array is embedded because each request contains at most ten files; no separate file collection or joins are needed for retrieval.

```text
uploads/{uploadId}
  uploadId: UUID
  createdAt: ISO-8601 timestamp string
  files:
    - fileId: UUID
      name: original filename
      contentType: validated MIME type
      size: byte count
      objectName: uploads/{uploadId}/{fileId}

uploads/{uploadId}/downloadAttempts/{fileId}
  fileId: UUID
  sizeBytes: number
  attempts: incrementing count
  lastAttemptAt: Firestore server timestamp
```

The `downloadAttempts` subcollection is **best-effort analytics** for the stable download redirect; it is not required for retrieving an upload.

**Cloud Storage layout** (one private application bucket):

```text
gs://YOUR_PRIVATE_BUCKET/
  uploads/
    {uploadId}/
      {fileId-1}
      {fileId-2}
      ...
```

UUID-based object names avoid using untrusted filenames as paths. File bytes live in GCS, not Firestore; original filenames and validated MIME types live in metadata. Objects are not public. The API returns 15-minute V4 signed URLs for download.

**Completion and cleanup:** the service validates all files before cloud writes, uploads the objects, then creates the Firestore document. Only committed documents are retrievable via the API. On write/commit failure it attempts to delete all objects it tried to write. GCS and Firestore are not a single transaction: crashes or ambiguous remote failures can leave orphaned objects, so production would need reconciliation and retention policies.

## Local development with emulators (experimental)

The API can use a **Firestore emulator** for upload metadata and [fsouza/fake-gcs-server](https://github.com/fsouza/fake-gcs-server) for file objects. This is an optional development path; **end-to-end emulator testing is not yet verified**. The automated `npm run verify` suite remains independent of both emulators.

In this setup the Fastify API runs on a developer machine, while the emulators can run on the same machine or another trusted host on the LAN. The repository includes `docker-compose.emulators.yml` for GCS only, `firebase.json` for Firestore emulator settings, and `scripts/dev-emulators.sh` with localhost defaults. If the emulators run on another host, override the endpoint variables rather than using the localhost script.

1. Start a GCS emulator with a bucket named `file-uploader-local`. For the repository's local Docker setup, create `emulators/gcs/file-uploader-local/` and run `docker compose -f docker-compose.emulators.yml up -d`. The fake GCS server uses port `4443`.
2. Start the Firestore emulator using Firebase CLI and `firebase.json` (port `8085`); its runtime requires Java. For example, after installing Firebase CLI and a compatible Java runtime: `firebase emulators:start --only firestore --project demo-file-uploader`. When hosted remotely, configure Firestore to listen on a reachable interface and restrict access to the trusted LAN.
3. On the machine running Fastify, set the following variables (replace `EMULATOR_HOST` with the hostname/IP of the machine hosting the emulators):

```sh
export GCP_PROJECT_ID="demo-file-uploader"
export FIRESTORE_DATABASE_ID="file-uploader"
export GCS_BUCKET="file-uploader-local"
export FIRESTORE_EMULATOR_HOST="EMULATOR_HOST:8085"
export GCS_EMULATOR_HOST="http://EMULATOR_HOST:4443"
npm ci
npm run dev
```

For emulators running on the same machine, use `127.0.0.1` as `EMULATOR_HOST`; alternatively, `bash scripts/dev-emulators.sh` supplies the localhost environment. Check `curl http://EMULATOR_HOST:4443/storage/v1/b` and the Firestore endpoint before uploading.

`src/main.ts` selects the HTTP-based GCS emulator adapter when `GCS_EMULATOR_HOST` is set. The Firestore SDK selects its emulator when `FIRESTORE_EMULATOR_HOST` is set. The emulator adapter returns **unsigned, non-expiring local download URLs** rather than production V4 signed URLs; it is not intended to model IAM or expiry enforcement. Do not enable emulator variables in Cloud Run or expose emulator ports to the public internet.

## Deployment and IAM

See **[Google Cloud setup and deployment](docs/GCLOUD_SETUP.md)** for resource creation, exact deployment commands, IAM scopes and the [read-only permissions verification script](scripts/verify-gcp-permissions.sh).

The deployed service uses a dedicated **keyless Cloud Run runtime service account** with `roles/datastore.user` (project scope), `roles/storage.objectAdmin` (application-bucket scope), and `roles/iam.serviceAccountTokenCreator` (on itself, for V4 signing). The build identity has source-bucket `roles/storage.objectViewer` and Artifact Registry repository `roles/artifactregistry.writer`. The application bucket enforces public access prevention and uniform bucket-level access; the **demo API itself is unauthenticated**.

## Trade-offs and production follow-ups

The service prioritizes a small, understandable implementation and safe error responses over production-scale throughput. Files are buffered in memory before writes, and the 25 MiB counter measures accepted file data rather than full multipart wire bytes. Public uploads lack authentication and application-level rate limiting, so abuse and cost exposure remain. Before production: add authentication/authorization and abuse controls, tune concurrency and memory use, introduce retention/orphan reconciliation and monitoring, test cloud failure paths, and consider malware scanning. Download-attempt analytics are best-effort. Authentication, malware scanning, deletion/retention and resumable uploads are outside the assignment's required scope.
