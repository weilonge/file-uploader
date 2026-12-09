# Production hardening plan

Status: **public demo hardening in progress, not production-ready**. The user has chosen to keep the API public. Prioritize abuse controls and retention rather than introducing authentication at this stage. This service currently accepts anonymous uploads. Do not deploy it as a public production service without choosing and implementing access control, abuse limits, and operational ownership.

## Current architecture and risks

- Cloud Run hosts an unauthenticated Fastify API; the deployment example explicitly uses `--allow-unauthenticated`.
- GCS objects are private and exposed through 15-minute V4 signed download URLs. Anyone who knows a valid upload ID can request fresh URLs from the unauthenticated metadata and stable-download endpoints.
- Files are fully buffered in application memory. Each accepted request can contain up to 25 MiB of file bytes, with additional multipart/processing overhead.
- Firestore stores metadata and best-effort download counters. There is no delete endpoint, object retention policy, or reconciliation job.
- A failed write triggers best-effort cleanup, but crashes and failed cleanup can leave orphaned objects.
- The health endpoint is public; there is no per-user identity, quota, or rate limiting.

## Implemented first safeguard

The upload route now limits simultaneous in-flight uploads **per Node.js process** (default 4, configurable with `MAX_CONCURRENT_UPLOADS`). Excess requests receive HTTP 429 with `Retry-After: 1`; the counter is released even on errors. This reduces memory spikes but **is not rate limiting**: it does not limit requests per minute, bytes per day, or traffic across Cloud Run instances. The safeguard is committed but has not yet been executed in the user environment.

## Decisions required before implementation

| Decision         | Recommended default                                                                                         | Rationale                                                             |
| ---------------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Intended clients | Decide browser/mobile, server-to-server, or both                                                            | Determines token format, CORS, and trust boundary                     |
| Authentication   | Keep anonymous access for this demo; revisit before any sensitive or multi-user use                         | Explicit demo decision; upload IDs are not an authorization boundary  |
| Authorization    | Bind upload ownership to a verified principal; check ownership on metadata and download routes              | Prevent upload-ID possession from granting unlimited access           |
| Public access    | Retain anonymous Cloud Run access for the demo, with gateway-level abuse protection and spending safeguards | Explicit demo decision; this remains inappropriate for sensitive data |
| Rate limiting    | Managed edge rate limits and quotas for anonymous traffic; IP-based policies have NAT/shared-IP trade-offs  | Per-process concurrency caps are not distributed rate limiting        |
| Retention        | Explicit product retention period and GCS lifecycle rules, paired with Firestore metadata expiry/deletion   | Lifecycle alone can leave dangling Firestore references               |
| Orphan cleanup   | Scheduled reconciliation of GCS objects against committed Firestore records with a safety grace period      | Recover from crashes and failed rollback                              |
| Monitoring       | Cloud Run 5xx/latency, request count, GCS bytes, Firestore errors, cleanup failures, and billing alerts     | Detect failures and abuse early                                       |

Do **not** enable authentication by changing the existing public Cloud Run service before clients are migrated. Treat the deployment and access policy as an explicit rollout decision.

## Security implementation checklist

- [ ] Revisit the caller identity model before handling sensitive data; for this public demo, avoid claiming user isolation. If authentication is introduced, document and document how tokens are validated (issuer, audience, signature, expiry, revocation requirements).
- [ ] For any future authenticated deployment, require authorization on `POST /v1/uploads`, `GET /v1/uploads/:uploadId`, and stable download routes; define the `/health` policy separately.
- [ ] Add owner/tenant fields to new metadata and plan a safe migration for existing unowned records.
- [ ] Configure managed rate limits and per-principal quotas. Include limits on request rate, concurrent uploads, and daily bytes.
- [ ] Bound Cloud Run instance concurrency and memory; measure worst-case memory under concurrent 25 MiB requests.
- [ ] Set explicit request timeouts, consider streaming/staging uploads, and verify that oversized or interrupted requests release resources.
- [ ] Review allowed MIME types, filename handling, malware scanning requirements, and content-disposition on downloads.
- [ ] Ensure signed URLs and credentials are not logged or exposed through analytics; keep HTTPS enforced.
- [ ] Configure GCS lifecycle, Firestore retention strategy, and an orphan-reconciliation job with dry-run and audit logs.
- [ ] Configure alerts for 5xx rate, latency, cleanup failures, storage growth, and unexpected spend.
- [ ] Review IAM and remove unnecessary privileges; keep public access prevention and uniform bucket-level access.
- [ ] Test authorization denials, quotas, expiry, ownership isolation, cleanup and concurrent load before release.

## Safe rollout sequence

1. **Inventory:** confirm client types, current Cloud Run ingress/auth settings, object counts, retention requirements, and traffic patterns.
2. **Protect:** introduce identity and authorization behind a staging deployment; test existing clients and ownership migration.
3. **Limit:** enforce gateway quotas, Cloud Run concurrency/memory settings, and billing alerts.
4. **Retain:** implement lifecycle and orphan reconciliation in dry-run mode, then enable deletion with observability.
5. **Validate:** run fault-injection tests, load tests, access-control tests, and a staged rollout; only then remove demo/public access.

## Operational commands (read-only)

```sh
gcloud run services describe file-uploader \
  --project=YOUR_PROJECT_ID --region=australia-southeast1

gcloud run services get-iam-policy file-uploader \
  --project=YOUR_PROJECT_ID --region=australia-southeast1

gcloud storage buckets describe gs://YOUR_APPLICATION_BUCKET \
  --project=YOUR_PROJECT_ID

gcloud logging read \
  'resource.type="cloud_run_revision" AND severity>=ERROR' \
  --project=YOUR_PROJECT_ID --limit=50
```

Review actual configuration before modifying any cloud resources. These commands inspect configuration/logs only; they do not enable security controls.

## Explicit non-goals of this initial phase

This baseline does not claim that the service is production-secure. It does not introduce a new auth scheme, delete user data, modify IAM, change Cloud Run traffic, or automatically apply lifecycle policies. Those actions require client/retention decisions and controlled rollout.
