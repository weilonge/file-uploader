# Reliability testing

Phase 5 adds deterministic fault-injection tests in [`src/tests/reliability.test.ts`](../src/tests/reliability.test.ts). They use Fastify's in-process HTTP injection and controlled in-memory storage/repository adapters. **No cloud resources or running emulators are required.**

## Run

```sh
npm ci
npm test
npm run verify
```

To run only the reliability suite:

```sh
npx vitest run src/tests/reliability.test.ts
```

## Scenarios

| Scenario                                                  | Expected behavior                                                                                  |
| --------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| First GCS object write fails                              | HTTP 503, no published metadata; cleanup attempted for failed object                               |
| Second GCS object write fails                             | HTTP 503, prior object removed; no metadata                                                        |
| Second GCS write persists bytes but acknowledgement fails | HTTP 503; both attempted objects removed                                                           |
| Firestore metadata creation fails                         | HTTP 503; all uploaded objects removed; no committed metadata                                      |
| Cleanup deletion also fails                               | HTTP 503 with sanitized response; no metadata, but orphaned objects remain (documented limitation) |
| 12 concurrent independent uploads                         | Each succeeds with a distinct upload ID, object and retrievable metadata                           |

The suite checks that internal failure details do not leak through API error responses. It does **not** assert the exact server logs or provide a real network-level load test.

## Important limitations

These tests model adapter failures, not real GCS/Firestore behavior. They do not simulate process termination during writes, partial Firestore commit ambiguity, network partitions, retry races, emulator-specific failures, or real Cloud Run concurrency/memory pressure.

The current implementation cannot guarantee cleanup after a crash or a failed rollback. Reconciliation of unreferenced GCS objects, object retention, and monitoring remain production-hardening work.

The existing [live integration suite](INTEGRATION.md) verifies the deployed HTTP API and signed downloads. Do **not** deliberately inject infrastructure failures against production.
