import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { UploadService } from '../service.js';
import type { UploadRecord, UploadRepository, UploadStore } from '../domain.js';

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

  it('rejects invalid image content without storing files', async () => {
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

  it('rejects multipart uploads without files', async () => {
    const { app, uploads } = setup();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      ...multipart([]),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('NO_FILES');
    expect(uploads.size).toBe(0);
    await app.close();
  });

  it('rejects more than ten files', async () => {
    const { app, uploads } = setup();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      ...multipart(
        Array.from({ length: 11 }, (_, i) => ({
          name: `file-${i}.txt`,
          data: 'hello',
        })),
      ),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('TOO_MANY_FILES');
    expect(uploads.size).toBe(0);
    await app.close();
  });

  it('rejects a file larger than 5 MB', async () => {
    const { app, uploads } = setup();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      ...multipart([
        { name: 'big.txt', data: 'x'.repeat(5 * 1024 * 1024 + 1) },
      ]),
    });
    expect(response.statusCode).toBe(413);
    expect(response.json().error.code).toBe('FILE_TOO_LARGE');
    expect(response.headers['x-request-id']).toBeTruthy();
    expect(uploads.size).toBe(0);
    await app.close();
  });

  it('rejects unsupported file extensions', async () => {
    const { app, objects } = setup();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      ...multipart([{ name: 'program.exe', data: 'hello' }]),
    });
    expect(response.statusCode).toBe(415);
    expect(response.json().error.code).toBe('UNSUPPORTED_FILE_TYPE');
    expect(objects.size).toBe(0);
    await app.close();
  });

  it('returns 503 without leaking storage failures', async () => {
    const { objects, uploads } = setup();
    // Simulate an unavailable repository by constructing a separate service.
    const store: UploadStore = {
      async put(name, data) {
        objects.set(name, data);
      },
      async remove(name) {
        objects.delete(name);
      },
      async sign() {
        throw new Error('secret cloud details');
      },
    };
    const repository: UploadRepository = {
      async create() {
        throw new Error('secret cloud details');
      },
      async get() {
        return null;
      },
    };
    const failingApp = buildApp(new UploadService(store, repository));
    const response = await failingApp.inject({
      method: 'POST',
      url: '/v1/uploads',
      ...multipart([{ name: 'hello.txt', data: 'hello' }]),
    });
    expect(response.statusCode).toBe(503);
    expect(response.json().error.code).toBe('SERVICE_UNAVAILABLE');
    expect(response.headers['x-request-id']).toBeTruthy();
    expect(response.body).not.toContain('secret cloud details');
    expect(objects.size).toBe(0);
    expect(uploads.size).toBe(0);
    await failingApp.close();
  });
});
