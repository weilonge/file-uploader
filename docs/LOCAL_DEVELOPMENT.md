# Local development

This guide runs the Fastify API on a developer machine and uses **Firestore Emulator** and **fake-gcs-server** for storage. No GCP account, deployed Cloud Run service, or real GCS bucket is required.

## Prerequisites

- Node.js 20+ and npm on the API host (macOS, Linux, or another supported platform).
- Docker Engine with the Compose plugin on the emulator host (Docker Desktop is also suitable).
- `curl` and `jq` for the smoke test.
- When running across machines: a trusted LAN connection between the API host and emulator host. Do not expose emulator ports publicly.

The Firestore container includes Java and Firebase CLI; you do not need to install either on the API host.

## Option A: API and emulators on the same machine

From the repository root, start the emulators:

```sh
mkdir -p emulators/gcs/file-uploader-local
docker compose -f emulators/compose.yaml up -d --build
docker compose -f emulators/compose.yaml ps
```

In another terminal at the repository root, start Fastify:

```sh
npm ci
bash scripts/dev-emulators.sh
```

The API defaults to `http://localhost:8080`, Firestore to `127.0.0.1:8085`, and fake GCS to `http://127.0.0.1:4443`.

## Option B: macOS API + Ubuntu emulator host

On **Ubuntu**, clone the same repository and run from its root:

```sh
mkdir -p emulators/gcs/file-uploader-local
export GCS_PUBLIC_HOST="UBUNTU_LAN_IP:4443"
docker compose -f emulators/compose.yaml up -d --build
docker compose -f emulators/compose.yaml ps
```

Replace `UBUNTU_LAN_IP` with the actual reachable LAN address. `GCS_PUBLIC_HOST` controls the hostname embedded in URLs returned by fake GCS; it must be reachable from the macOS machine. If you change it later, recreate the storage container with `docker compose -f emulators/compose.yaml up -d --force-recreate storage`.

On **macOS**, from the repository root:

```sh
npm ci
export FIRESTORE_EMULATOR_HOST="UBUNTU_LAN_IP:8085"
export GCS_EMULATOR_HOST="http://UBUNTU_LAN_IP:4443"
bash scripts/dev-emulators.sh
```

The script supplies defaults for `GCP_PROJECT_ID=demo-file-uploader`, `FIRESTORE_DATABASE_ID=file-uploader`, and `GCS_BUCKET=file-uploader-local`. You can override them with environment variables, but the emulator project and bucket names must remain consistent with the Docker configuration. The API process uses `GCS_EMULATOR_HOST`; `GCS_PUBLIC_HOST` is used by Docker Compose, not by Fastify.

If your host firewall is enabled, allow TCP ports **8085** and **4443** only from trusted LAN clients. Do not port-forward these services to the internet.

## Smoke test: upload → metadata → stable redirect → download

Run this from the **API host** while Fastify is running. It creates emulator data, not production cloud data:

```sh
set -euo pipefail
export BASE_URL="http://localhost:8080"

curl -fsS "$BASE_URL/health" | jq -e '.status == "ok"'
printf 'Hello from local development\n' > /tmp/file-uploader-test.txt

UPLOAD_ID=$(curl -fsS -F "files=@/tmp/file-uploader-test.txt" \
  "$BASE_URL/v1/uploads" | jq -er '.uploadId')

METADATA=$(curl -fsS "$BASE_URL/v1/uploads/$UPLOAD_ID")
DOWNLOAD_PATH=$(printf '%s' "$METADATA" | jq -er '.files[0].stableDownloadUrl')

# The stable API endpoint must redirect; do not follow yet.
REDIRECT_STATUS=$(curl -sS -o /dev/null -w '%{http_code}' \
  "$BASE_URL$DOWNLOAD_PATH")
test "$REDIRECT_STATUS" = "302"

# Then follow the redirect and verify every downloaded byte.
curl -fSL "$BASE_URL$DOWNLOAD_PATH" -o /tmp/file-uploader-downloaded.txt
cmp /tmp/file-uploader-test.txt /tmp/file-uploader-downloaded.txt
echo "PASS: local upload, metadata, redirect and download"
```

For an emulator run, the final download URL is **unsigned HTTP**, not a 15-minute signed HTTPS URL. The stable API endpoint still returns HTTP 302.

## Test commands

```sh
npm run verify
```

`npm run verify` runs formatting, linting, type checking, unit tests, and build. It does not need the emulators.

The separate [live integration suite](../tests/INTEGRATION.md) currently checks HTTPS signed URLs, so run it **only against an isolated deployed test service**; it does not support fake GCS as-is. Its uploads persist and should never target a production bucket.

## Troubleshooting

| Symptom                                          | What to check                                                                                                                                    |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ECONNREFUSED` on port 8085                      | Firestore container status/logs: `docker compose -f emulators/compose.yaml logs firestore`; confirm API host can reach the emulator LAN IP.      |
| GCS upload fails on port 4443                    | Check `docker compose -f emulators/compose.yaml logs storage`, the bucket directory, and `GCS_EMULATOR_HOST`.                                    |
| Redirect works but download fails                | Confirm `GCS_PUBLIC_HOST` uses a host reachable by the API client, not `localhost` on a different machine. Check the redirect `Location` header. |
| Metadata lookup fails after restarting emulators | Emulator metadata may be ephemeral; restart or reset local test data as appropriate.                                                             |
| Unexpected real GCP requests                     | Check both `FIRESTORE_EMULATOR_HOST` and `GCS_EMULATOR_HOST` are set in the **API process** before starting.                                     |
| Port already in use                              | Check listeners on ports 8080, 8085, and 4443; stop the conflicting process or container.                                                        |

Inspect the containers with `docker compose -f emulators/compose.yaml ps` and `docker compose -f emulators/compose.yaml logs --tail=100`. Stop them with `docker compose -f emulators/compose.yaml down`. Avoid `down -v` unless you intend to delete named emulator volumes.

## Safety and limitations

- The emulators have no production authentication or IAM guarantees; keep them on a trusted machine/network.
- Do not set emulator environment variables in Cloud Run.
- This setup is for local functional testing, not a substitute for testing GCP IAM, signed URL expiry, persistence durability, or production failure recovery.
