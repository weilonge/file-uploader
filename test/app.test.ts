import { describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { UploadService } from '../src/service.js';
import type {
  UploadRecord,
  UploadRepository,
  UploadStore,
} from '../src/domain.js';

function setup() {
  const objects = new Map<string, Buffer>();
  const uploads = new Map<string, UploadRecord>();
  const store: UploadStore = {
    async put(name, data) {
      objects.set(name, data);
    },
    async remove(name) {
      objects.delete(name);
    },
    async sign(name) {
      return `https://example.invalid/${name}`;
    },
  };
  const repository: UploadRepository = {
    async create(upload) {
      uploads.set(upload.uploadId, upload);
    },
    async get(id) {
      return uploads.get(id) ?? null;
    },
  };
  const app = buildApp(new UploadService(store, repository));

  return { app, objects, uploads };
}

function multipart(files: { name: string; data: string; field?: string }[]) {
  const boundary = 'test-boundary-123';
  const parts = files.map(
    ({ name, data, field = 'files' }) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n${data}\r\n`,
  );

  return {
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.from(parts.join('') + `--${boundary}--\r\n`),
  };
}

describe('file upload API', () => {
  it('rejects non-multipart requests', async () => {
    const { app } = setup();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      payload: {},
    });
    expect(response.statusCode).toBe(400);
    await app.close();
  });

  it('uploads and retrieves completed metadata', async () => {
    const { app, objects } = setup();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      ...multipart([{ name: 'hello.txt', data: 'hello' }]),
    });
    expect(response.statusCode).toBe(201);
    const upload = response.json();
    expect(upload.files[0].contentType).toBe('text/plain');
    expect(objects.size).toBe(1);
    const get = await app.inject({
      method: 'GET',
      url: `/v1/uploads/${upload.uploadId}`,
    });
    expect(get.statusCode).toBe(200);
    expect(get.json().files[0].downloadUrl).toContain('https://');
    await app.close();
  });

  it('rejects invalid UTF-8 without storing files', async () => {
    const { app, objects } = setup();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      ...multipart([
        { name: 'good.txt', data: 'hello' },
        { name: 'bad.png', data: 'not an image' },
      ]),
    });
    expect(response.statusCode).toBe(415);
    expect(objects.size).toBe(0);
    await app.close();
  });

  it('returns 404 for unknown uploads', async () => {
    const { app } = setup();
    const response = await app.inject({
      method: 'GET',
      url: '/v1/uploads/123',
    });
    expect(response.statusCode).toBe(404);
    await app.close();
  });
});
