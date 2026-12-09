# Live integration tests

The live integration suite exercises the Fastify API over HTTP against a **deployed, disposable test service**. It verifies real uploads, metadata retrieval, V4 signed download URLs, and byte-for-byte file integrity. It is separate from `npm run verify`, which runs the local in-memory tests and static checks.

## Run

Requires Node.js 20+ and network access to the test deployment:

```sh
npm ci
npm run test:integration -- https://YOUR_TEST_SERVICE_URL
```

The sole argument is the service base URL, without an API path. The runner does not embed credentials, project IDs, bucket names, or a deployment URL. A local GCP login is not required if the service and generated download URLs are accessible.

**Use a disposable deployment and bucket, not production.** Successful tests write real GCS objects and Firestore metadata, and the API has no delete endpoint. Test data persists after execution and repeated runs add more data and potential cloud costs. The suite runs sequentially to limit simultaneous resource use and sets exit code 1 if any test fails.

## Image fixtures

The eight checked-in images live in [`fixtures/`](fixtures/) and are described by [`fixtures/manifest.json`](fixtures/manifest.json).

| Format | Accepted fixture       | Oversized fixture      |
| ------ | ---------------------- | ---------------------- |
| PNG    | `sample_image_1m.png`  | `sample_image_6m.png`  |
| JPEG   | `sample_image_1m.jpg`  | `sample_image_6m.jpg`  |
| GIF    | `sample_image_1m.gif`  | `sample_image_6m.gif`  |
| WebP   | `sample_image_1m.webp` | `sample_image_6m.webp` |

The 1 MB images are 1280 × 720 and the 6 MB images are 3840 × 2160 (decimal MB: 1,000,000 and 6,000,000 bytes). Before sending any requests, the runner checks fixture filenames, sizes, expected format/dimensions **as declared in the manifest**, and SHA-256 hashes of the actual bytes. It does not independently decode images to verify dimensions; the API validates image content.

The 1 MB fixtures exercise successful uploads and downloads; 6 MB fixtures verify rejection above the 5 MiB per-file limit. The JPEG fixture is also tested under a `.jpeg` filename. Corrupt/truncated and extension/content mismatch cases reuse these real images.

## Coverage

The current runner defines **44 cases**:

- Health endpoint; successful uploads for UTF-8 TXT and CSV, PNG, JPEG, GIF, and WebP; mixed-format uploads; JPEG `.jpeg` extension.
- File-count boundaries (1, 10, 11), size boundaries (5 MiB, 5 MiB + 1 byte, 25 MiB total, 25 MiB + 1 byte), and oversized real image fixtures.
- Unsupported extensions, invalid UTF-8, NUL-containing text, empty files, fake images, truncated images, and image-format/extension mismatches.
- Non-file fields, missing files, invalid multipart content type, unknown uploads, malformed upload IDs, and unknown file IDs.
- Metadata shape, signed URL expiry window, HTTPS download URL, and byte-for-byte comparison of downloaded content for successful full-download cases.

The 25 MiB aggregate limit measures accepted file bytes, not multipart envelope overhead. Some success cases check the upload response only; the full download assertions are performed in the format and mixed-file cases.

**Reported result:** 44/44 passed against a Cloud Run deployment on December 9, 2026. This records a manually supplied run result, not an independently reproduced CI execution.

## Scope and limitations

- This runner assumes **production-style HTTPS V4 signed download URLs** with roughly 15-minute expiry. It is **not compatible as-is** with the fake GCS emulator's unsigned HTTP URLs. See [the repository README](../README.md#local-development-with-emulators) for emulator setup and manual verification.
- It does not inspect Firestore documents or GCS objects directly, prove absence of orphaned objects, inject Firestore/GCS failures, or verify rollback after partial cloud writes.
- It does not test concurrent uploads, authentication, rate limiting, or load/performance behavior.
- It does not automatically clean up test data. Use isolated test infrastructure and manage retention separately.
