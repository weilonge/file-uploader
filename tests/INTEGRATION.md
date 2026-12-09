# Live integration tests

Run against a deployed **test** instance using Node.js 20+:

```sh
npm ci
npm run test:integration -- https://YOUR_SERVICE_URL
```

The **only parameter** is the service base URL (no path). The script does not embed any deployment URL, project ID, credentials or bucket names. It uploads real files to the target service and downloads them through signed URLs. It generates ~60 MiB of test uploads across boundary cases; **test uploads persist** because the API has no delete endpoint. Use a disposable deployment/bucket, not production. This test does not validate internal cleanup of orphaned GCS objects or simulate Firestore failures; those need controlled fault-injection tests.

Coverage: text, CSV, PNG, JPEG (.jpg/.jpeg), GIF, WebP; file count 1/10/11; per-file 5 MiB and 5 MiB + 1 byte; total 25 MiB and 25 MiB + 1 byte; unsupported types, invalid/empty/binary text, fake/mismatched images, multipart errors, missing uploads/files; signed URL downloads with byte-for-byte comparison; metadata shape and error codes. Failures set exit code 1.

The 25 MiB limit is on accepted file bytes, not multipart overhead. Tests run sequentially to limit concurrent memory usage. The service must permit network access from the machine running the script. Tests do not require a local GCP login.
