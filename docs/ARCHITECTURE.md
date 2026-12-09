# File Uploader Architecture

This document describes the current application architecture, including the class-based storage and repository adapters. All diagrams use Mermaid syntax for rendering on GitHub.

## 1. System overview

The service accepts multipart file uploads, validates content, writes private file objects to Google Cloud Storage (GCS), and records completed uploads in Firestore. Metadata retrieval returns fresh 15-minute GCS V4 signed URLs. A stable API download endpoint issues an HTTP 302 redirect to a fresh signed URL.

**Current trust model:** the demonstration Cloud Run API is publicly callable. GCS objects are private, but the API does **not** authenticate callers or enforce ownership of upload IDs. Do not upload sensitive files.

### Production deployment

```mermaid
flowchart TB
    Client["API client (unauthenticated demo)"]
    subgraph GCP["Google Cloud project"]
        Run["Cloud Run: Fastify / TypeScript API"]
        GCS[("Private Cloud Storage bucket<br/>file objects")]
        FS[("Firestore Native<br/>upload metadata and download attempts")]
        IAM["IAM Credentials API<br/>keyless V4 URL signing"]
    end
    Client -->|"HTTPS: upload / metadata / stable download"| Run
    Run -->|"GCS SDK: put / delete"| GCS
    Run -->|"Firestore SDK: create / get / analytics"| FS
    Run -->|"GCS signed-URL generation via runtime identity"| IAM
    Run -->|"HTTP 302: signed URL"| Client
    Client -->|"HTTPS: GET signed object URL"| GCS
```

The runtime service account has scoped permissions for GCS object operations, Firestore access, and signing through IAM Credentials. Cloud Build and Artifact Registry are deployment/build dependencies, not part of the per-request data path. See [GCP setup](GCLOUD_SETUP.md) for actual deployment and IAM configuration.

### Local development

```mermaid
flowchart LR
    Client["curl / API client"] -->|"HTTP localhost:8080"| API["Fastify on developer machine"]
    subgraph Docker["Docker Compose (local or trusted Ubuntu LAN host)"]
        Fake["fake-gcs-server<br/>port 4443"]
        Fire["Firestore Emulator<br/>port 8085"]
    end
    API -->|"HTTP GCS_EMULATOR_HOST"| Fake
    API -->|"Firestore SDK FIRESTORE_EMULATOR_HOST"| Fire
    Client -->|"HTTP redirected object download"| Fake
```

The emulator uses unsigned, non-expiring HTTP object URLs instead of production V4 signed URLs. The Fastify API runs separately from Docker Compose. See [local development](LOCAL_DEVELOPMENT.md) for configuration, especially `GCS_PUBLIC_HOST` when emulators run on a remote machine.

## 2. Internal component diagram

```mermaid
flowchart TD
    Main["main.ts<br/>configuration and dependency wiring"]
    App["app.ts<br/>Fastify routes, multipart limits, error handling"]
    Validate["validate.ts<br/>file content validation"]
    Service["service.ts<br/>UploadService orchestration"]
    Domain["domain.ts<br/>UploadStore and UploadRepository interfaces"]
    GCS["gcs-store.ts<br/>GcsStore"]
    Emu["emulator-store.ts<br/>EmulatorStore"]
    FS["firestore-repository.ts<br/>FirestoreRepository"]
    Main --> App
    Main --> Service
    Main --> FS
    Main -->|"production GCS"| GCS
    Main -->|"GCS_EMULATOR_HOST set"| Emu
    App --> Validate
    App --> Service
    Service -. "depends on interfaces" .-> Domain
    GCS -. "implements UploadStore" .-> Domain
    Emu -. "implements UploadStore" .-> Domain
    FS -. "implements UploadRepository" .-> Domain
```

`main.ts` always constructs `FirestoreRepository` from `firestore-repository.ts`. The Firestore SDK connects to the emulator when `FIRESTORE_EMULATOR_HOST` is set. For object storage, `main.ts` selects `EmulatorStore` from `emulator-store.ts` when `GCS_EMULATOR_HOST` is set, or `GcsStore` from `gcs-store.ts` otherwise. The production GCS client is not constructed in emulator mode. Both storage classes explicitly implement `UploadStore`, while `FirestoreRepository` implements `UploadRepository`.

| Module                    | Responsibility                                                                                        |
| ------------------------- | ----------------------------------------------------------------------------------------------------- |
| `main.ts`                 | Read configuration, select implementations, start and stop Fastify                                    |
| `app.ts`                  | Routes, multipart parsing, file count/size limits, safe error responses                               |
| `validate.ts`             | Validate actual file content and supported formats                                                    |
| `service.ts`              | Write orchestration, rollback attempts, metadata lookup, signing, analytics                           |
| `domain.ts`               | `UploadStore`, `UploadRepository`, domain records, `ApiError`                                         |
| `gcs-store.ts`            | `GcsStore implements UploadStore`; private GCS object operations and V4 signed URLs                   |
| `emulator-store.ts`       | `EmulatorStore implements UploadStore`; fake GCS REST operations and unsigned object URLs             |
| `firestore-repository.ts` | `FirestoreRepository implements UploadRepository`; Firestore metadata and download-attempt operations |

## 3. Upload sequence (successful)

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant API as Fastify app.ts
    participant Validator as validate.ts
    participant Service as UploadService
    participant GCS as Cloud Storage
    participant FS as Firestore
    Client->>API: POST /v1/uploads (multipart files)
    loop Each accepted file
        API->>API: Stream into memory and enforce size/count limits
        API->>Validator: validateFile(filename, bytes)
        Validator-->>API: Validated file
    end
    API->>Service: create(validated files)
    Service->>Service: Generate uploadId/fileIds and object names
    loop Each file, sequentially
        Service->>GCS: put(uploads/{uploadId}/{fileId}, bytes)
        GCS-->>Service: Write acknowledged
    end
    Service->>FS: create uploads/{uploadId}
    FS-->>Service: Metadata committed
    Service-->>API: Upload summary (no objectName)
    API-->>Client: HTTP 201 + uploadId and file metadata
```

Firestore document creation is the **completion marker**: an upload is retrievable through the API only after its metadata is committed. File objects are written before the Firestore document; the two stores do not share a transaction.

## 4. Metadata and download sequences

### Retrieve metadata and fresh URLs

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant API as Fastify
    participant Service as UploadService
    participant FS as Firestore
    participant Signer as GCS signing / IAM Credentials
    Client->>API: GET /v1/uploads/{uploadId}
    API->>Service: get(uploadId)
    Service->>FS: get(uploadId)
    FS-->>Service: Upload record or not found
    loop Each stored file
        Service->>Signer: sign(objectName, now + 15 min)
        Signer-->>Service: V4 signed URL
    end
    Service-->>API: Metadata + downloadUrl + expiry + stableDownloadUrl
    API-->>Client: HTTP 200
```

### Stable download redirect

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant API as Fastify
    participant Service as UploadService
    participant FS as Firestore
    participant Signer as GCS signing / IAM Credentials
    participant GCS as Cloud Storage
    Client->>API: GET /v1/uploads/{uploadId}/files/{fileId}/download
    API->>Service: download(uploadId, fileId)
    Service->>FS: get(uploadId)
    FS-->>Service: Upload record
    Service->>Service: Find fileId and objectName
    Service->>Signer: sign(objectName, now + 15 min)
    Signer-->>Service: Fresh signed URL
    opt Best-effort, asynchronous
        Service-->>FS: recordDownloadAttempt(uploadId, fileId, size)
    end
    Service-->>API: Signed URL
    API-->>Client: HTTP 302 + Location + Cache-Control: no-store
    Client->>GCS: GET signed URL (direct)
    GCS-->>Client: File bytes
```

The stable route remains the same across requests, while the signed URL changes and expires. The analytics write is **best-effort** and is not guaranteed to finish after the HTTP response; it is not a confirmed download count. A successful redirect does not prove the client fetched the bytes.

## 5. Failure and rollback sequence

```mermaid
sequenceDiagram
    autonumber
    actor Client
    participant API as Fastify
    participant Service as UploadService
    participant GCS as Cloud Storage
    participant FS as Firestore
    Client->>API: POST /v1/uploads
    API->>Service: create(validated files)
    loop Attempt each object write
        Service->>Service: Record object name before write
        Service->>GCS: put(objectName, bytes)
        GCS-->>Service: Success or error
    end
    alt All object writes succeeded
        Service->>FS: create(upload metadata)
        alt Commit succeeds
            FS-->>Service: Success
            Service-->>API: Completed upload
            API-->>Client: HTTP 201
        else Commit fails
            FS-->>Service: Error
            Service->>GCS: remove(all attempted object names)
            Note over Service,GCS: Promise.allSettled and log deletion failures
            Service-->>API: Throw original error
            API-->>Client: HTTP 503 (sanitized)
        end
    else Any object write fails
        Service->>GCS: remove(all attempted object names)
        Note over Service,GCS: Includes failed/ambiguous write
        Service-->>API: Throw original error
        API-->>Client: HTTP 503 (sanitized)
    end
```

Cleanup is best-effort. If deletion fails or the process terminates, orphaned GCS objects can remain. An ambiguous Firestore commit can also complicate recovery; there is no scheduled reconciliation or retention cleanup in this baseline. See [reliability tests](../tests/RELIABILITY.md).

## 6. Data model

```text
Firestore:
  uploads/{uploadId}
    uploadId, createdAt
    files: [{ fileId, name, contentType, size, objectName }]
  uploads/{uploadId}/downloadAttempts/{fileId}
    fileId, sizeBytes, attempts, lastAttemptAt

Cloud Storage:
  gs://APPLICATION_BUCKET/uploads/{uploadId}/{fileId}
```

Object names use generated UUIDs, not user-provided filenames. The API does not return internal `objectName` fields.

## 7. Architecture decisions and limitations

- **Separation of concerns:** `UploadService` depends on storage/repository interfaces, allowing in-memory adapters in unit and reliability tests.
- **Completion semantics:** only Firestore-committed uploads are discoverable through metadata APIs.
- **Private storage:** GCS objects are private; clients download using time-limited signed URLs. However, the API itself is unauthenticated and upload IDs are not an ownership mechanism.
- **Stable download route:** HTTP 302 to a newly signed URL; `Cache-Control: no-store`.
- **In-memory buffering:** accepted file content is buffered before persistence; 5 MiB per file, 25 MiB accepted bytes total, maximum 10 files. Concurrent requests increase memory demand.
- **Best-effort recovery:** cleanup cannot guarantee no orphans after crashes, failed deletion, or ambiguous remote outcomes.
- **Not yet implemented in this baseline:** application authentication, distributed rate limiting, retention policies, orphan reconciliation, malware scanning, and operational alerting. Some of these are being considered separately in the `production_hardening` branch.

## 8. Further reading

- [README](../README.md)
- [Local development](LOCAL_DEVELOPMENT.md)
- [Google Cloud setup](GCLOUD_SETUP.md)
- [Integration tests](../tests/INTEGRATION.md)
- [Reliability tests](../tests/RELIABILITY.md)
