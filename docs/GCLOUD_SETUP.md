# Google Cloud setup

## 1. Overview

The file uploader runs a Fastify API on **Cloud Run** in `australia-southeast1`. It stores uploaded bytes in a **private Cloud Storage bucket**, upload metadata in a named **Firestore Native-mode database**, and produces short-lived **GCS V4 signed download URLs**. A source deployment uses **Cloud Build** to build a container and **Artifact Registry** to store the image.

| Service / resource                                    | Purpose                                                                    |
| ----------------------------------------------------- | -------------------------------------------------------------------------- |
| Cloud Run                                             | Host the HTTP API                                                          |
| Cloud Storage (application bucket)                    | Store private uploaded objects                                             |
| Firestore (Native mode, database `file-uploader`)     | Store upload metadata                                                      |
| IAM Credentials API                                   | Sign V4 download URLs without a service-account key file                   |
| Cloud Build                                           | Build from source                                                          |
| Cloud Storage (Cloud Run source-staging bucket)       | Hold source archives for Cloud Build; distinct from the application bucket |
| Artifact Registry (Docker repository `file-uploader`) | Store built container images                                               |

The **deployment operator** needs permissions to enable APIs, create these resources, manage their IAM policies, and deploy Cloud Run services (including permission to act as the runtime service account). The following are the **service identity** permissions used in the successful setup:

| Identity                                    | IAM role                               | Scope                           | Why                                      |
| ------------------------------------------- | -------------------------------------- | ------------------------------- | ---------------------------------------- |
| Dedicated Cloud Run runtime service account | `roles/datastore.user`                 | Project                         | Read/write Firestore metadata            |
| Same runtime account                        | `roles/storage.objectAdmin`            | Application bucket              | Upload and clean up objects              |
| Same runtime account, granted on **itself** | `roles/iam.serviceAccountTokenCreator` | Runtime service account         | Call IAM signing APIs for V4 signed URLs |
| Cloud Build identity                        | `roles/storage.objectViewer`           | Cloud Run source-staging bucket | Read source archive during builds        |
| Same build identity                         | `roles/artifactregistry.writer`        | Artifact Registry repository    | Push built images                        |

**Build and runtime identities are different.** The recorded deployment used the project's Compute Engine default service account as its build identity; verify the actual build identity in any new project before granting roles. The application bucket stays private even though the demonstration API was deployed with `--allow-unauthenticated`.

## 2. Setup commands

Run from the repository root after installing the [Google Cloud CLI](https://cloud.google.com/sdk/docs/install). Replace `YOUR_PROJECT_ID` with a **billing-enabled project you control**. The example preserves the names and region used in our deployment.

### Configure project and variables

```bash
gcloud auth login
export PROJECT_ID="YOUR_PROJECT_ID"
export REGION="australia-southeast1"
export SERVICE="file-uploader"
export DATABASE="file-uploader"
export BUCKET="${PROJECT_ID}-file-uploader"
export RUNTIME_SA="file-uploader-run@${PROJECT_ID}.iam.gserviceaccount.com"
export BUILD_SA="$(gcloud projects describe "$PROJECT_ID" --format='value(projectNumber)')-compute@developer.gserviceaccount.com"
export SOURCE_BUCKET="run-sources-${PROJECT_ID}-${REGION}"

gcloud config set project "$PROJECT_ID"
```

### Preflight checks before creating resources

These checks are **read-only**. Confirm the project and existing resources before running any `create` or IAM command above:

```bash
gcloud config get-value project
gcloud billing projects describe "$PROJECT_ID"
gcloud services list --enabled --project="$PROJECT_ID"
gcloud firestore databases list --project="$PROJECT_ID"
gcloud storage buckets describe "gs://$BUCKET" --project="$PROJECT_ID"
gcloud iam service-accounts describe "$RUNTIME_SA" --project="$PROJECT_ID"
gcloud artifacts repositories describe file-uploader --project="$PROJECT_ID" --location="$REGION"
gcloud builds get-default-service-account --project="$PROJECT_ID"
```

Some `describe` commands will return `NOT_FOUND` before first creation; this is expected. **Skip creation when the intended resource already exists**, and inspect its configuration before reusing it. The build identity returned by `gcloud builds get-default-service-account` takes precedence over the example `BUILD_SA` variable; update `BUILD_SA` to the actual identity before applying build IAM. IAM grants are security-sensitive even when repeated.

### Enable required APIs

```bash
gcloud services enable \
  run.googleapis.com \
  cloudbuild.googleapis.com \
  artifactregistry.googleapis.com \
  firestore.googleapis.com \
  iamcredentials.googleapis.com \
  --project="$PROJECT_ID"
```

Cloud Storage is used for both uploaded files and build source staging. Its API must also be available in the project (typically enabled already); if necessary, run `gcloud services enable storage.googleapis.com --project="$PROJECT_ID"`.

### Create Firestore, private bucket and runtime identity

```bash
gcloud firestore databases create \
  --project="$PROJECT_ID" \
  --database="$DATABASE" \
  --location="$REGION" \
  --type=firestore-native

gcloud storage buckets create "gs://$BUCKET" \
  --project="$PROJECT_ID" \
  --location="$REGION" \
  --default-storage-class=STANDARD \
  --uniform-bucket-level-access \
  --public-access-prevention

gcloud iam service-accounts create file-uploader-run \
  --project="$PROJECT_ID" \
  --display-name="File Uploader Cloud Run Runtime"
```

**Why these bucket flags?** Uniform bucket-level access makes IAM the access-control mechanism; public access prevention blocks public grants. Signed URLs provide temporary access to individual private objects.

### Grant runtime permissions

```bash
gcloud projects add-iam-policy-binding "$PROJECT_ID" \
  --member="serviceAccount:$RUNTIME_SA" \
  --role="roles/datastore.user"

gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member="serviceAccount:$RUNTIME_SA" \
  --role="roles/storage.objectAdmin"

gcloud iam service-accounts add-iam-policy-binding "$RUNTIME_SA" \
  --project="$PROJECT_ID" \
  --member="serviceAccount:$RUNTIME_SA" \
  --role="roles/iam.serviceAccountTokenCreator"
```

**Why grant Token Creator to the runtime account on itself?** The application signs GCS V4 URLs through IAM Credentials using its attached identity, without exporting a private key. The grant is scoped to that service account rather than the entire project.

### Create the container repository and grant build permissions

```bash
gcloud artifacts repositories create file-uploader \
  --project="$PROJECT_ID" \
  --location="$REGION" \
  --repository-format=docker \
  --description="Docker images for File Uploader"

gcloud storage buckets add-iam-policy-binding "gs://$SOURCE_BUCKET" \
  --member="serviceAccount:$BUILD_SA" \
  --role="roles/storage.objectViewer"

gcloud artifacts repositories add-iam-policy-binding file-uploader \
  --project="$PROJECT_ID" \
  --location="$REGION" \
  --member="serviceAccount:$BUILD_SA" \
  --role="roles/artifactregistry.writer"
```

**Why two build grants?** Cloud Build needs to **read the staged source archive** from the `run-sources-…` bucket and **push the finished image** to Artifact Registry. These are separate permissions and resources. The source-staging bucket is normally created by the deployment workflow; if it does not yet exist, perform the initial deploy attempt, then apply its bucket IAM binding and retry. Confirm `$BUILD_SA` is the identity actually selected by Cloud Build; it is not necessarily the Compute Engine default account in every project.

### Deploy from source

```bash
gcloud run deploy "$SERVICE" \
  --source . \
  --image "$REGION-docker.pkg.dev/$PROJECT_ID/file-uploader/$SERVICE" \
  --project="$PROJECT_ID" \
  --region="$REGION" \
  --service-account="$RUNTIME_SA" \
  --set-env-vars="GCP_PROJECT_ID=$PROJECT_ID,FIRESTORE_DATABASE_ID=$DATABASE,GCS_BUCKET=$BUCKET" \
  --min-instances=0 \
  --max-instances=1 \
  --allow-unauthenticated
```

`--source .` builds the application remotely. `--service-account` selects the **runtime** identity, not the build identity. `--allow-unauthenticated` matches the public demo deployment; it exposes the upload API to anyone and is **not** a production security recommendation.

### Verify deployed service permissions

Run the [read-only IAM verification script](../scripts/verify-gcp-permissions.sh) after deployment:

```bash
PROJECT_ID="YOUR_PROJECT_ID" bash scripts/verify-gcp-permissions.sh
```

It inspects Cloud Run, project and bucket IAM, the runtime service account, Cloud Build, Artifact Registry, and bucket access protections. It **does not change permissions** or automatically certify least privilege. Review the output before sharing it because project identities and service URLs may be included.

### Repeat deployment and rollback

For subsequent application changes, keep the existing Firestore database, bucket, service account and repository. From the repository root, rerun the **Deploy from source** command above; there is no need to repeat resource creation or IAM grants unless requirements change.

Inspect revisions before changing traffic:

```bash
gcloud run revisions list --service="$SERVICE" --region="$REGION" --project="$PROJECT_ID"
gcloud run services describe "$SERVICE" --region="$REGION" --project="$PROJECT_ID"
```

To roll back, choose a **previously healthy revision** from the list and explicitly direct traffic to it:

```bash
export PREVIOUS_REVISION="YOUR_PREVIOUS_HEALTHY_REVISION"
gcloud run services update-traffic "$SERVICE" \
  --to-revisions="$PREVIOUS_REVISION=100" \
  --region="$REGION" \
  --project="$PROJECT_ID"
```

This changes serving traffic; it does **not** roll back Firestore records, uploaded objects or IAM changes. Verify compatibility with existing data before switching revisions. Do not delete cloud resources as a deployment rollback.
