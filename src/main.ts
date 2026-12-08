import { buildApp } from './app.js';
import { createGcpAdapters } from './gcp.js';
import { UploadService } from './service.js';

const projectId =
  process.env.GCP_PROJECT_ID ?? process.env.GOOGLE_CLOUD_PROJECT;
const bucket = process.env.GCS_BUCKET;

if (!projectId || !bucket) {
  console.error('Missing GCP_PROJECT_ID or GCS_BUCKET configuration.');
  process.exit(1);
}

const { store, repository } = createGcpAdapters(projectId, bucket);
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
