import { buildApp } from './app.js';
import { GcsStore } from './gcs-store.js';
import { EmulatorStore } from './emulator-store.js';
import { FirestoreRepository } from './firestore-repository.js';
import { UploadService } from './service.js';

const projectId =
  process.env.GCP_PROJECT_ID ?? process.env.GOOGLE_CLOUD_PROJECT;
const bucket = process.env.GCS_BUCKET;
const databaseId = process.env.FIRESTORE_DATABASE_ID;

if (!projectId || !bucket || !databaseId) {
  console.error(
    'Missing GCP_PROJECT_ID, GCS_BUCKET, or FIRESTORE_DATABASE_ID configuration.',
  );
  process.exit(1);
}

const repository = new FirestoreRepository(projectId, databaseId);
const emulatorEndpoint = process.env.GCS_EMULATOR_HOST;
const store = emulatorEndpoint
  ? new EmulatorStore(emulatorEndpoint, bucket)
  : new GcsStore(projectId, bucket);
const app = buildApp(new UploadService(store, repository));
const port = Number(process.env.PORT ?? 8080);

try {
  await app.listen({ port, host: '0.0.0.0' });
} catch (error) {
  app.log.error(error);
  process.exit(1);
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    void app.close().then(() => process.exit(0));
  });
}
