import { buildApp } from './app.js';
import { createGcpAdapters } from './gcp.js';
import { createEmulatorStore } from './emulator-storage.js';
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

const { store: productionStore, repository } = createGcpAdapters(
  projectId,
  bucket,
  databaseId,
);
const emulatorEndpoint = process.env.GCS_EMULATOR_HOST;
const store = emulatorEndpoint
  ? createEmulatorStore(emulatorEndpoint, bucket)
  : productionStore;
const maxConcurrentUploads = Number(process.env.MAX_CONCURRENT_UPLOADS ?? 4);
const app = buildApp(new UploadService(store, repository), {
  maxConcurrentUploads,
});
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
