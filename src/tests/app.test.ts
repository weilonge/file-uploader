import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { UploadService } from '../service.js';
import type { UploadRecord, UploadRepository, UploadStore } from '../domain.js';

function setup() {
  const objects = new Map<string, Buffer>();
  const uploads = new Map<string, UploadRecord>();
  const downloadAttempts = new Map<string, number>();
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
    async recordDownloadAttempt(uploadId, fileId) {
      const key = `${uploadId}/${fileId}`;
      downloadAttempts.set(key, (downloadAttempts.get(key) ?? 0) + 1);
    },
  };
  const app = buildApp(new UploadService(store, repository));

  return { app, objects, uploads, downloadAttempts };
}

function multipart(files: { name: string; data: string; field?: string }[]) {
  const boundary = 'test-boundary-123';
  const parts = files.map(
    ({ name, data, field = 'files' }) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n${data}\r\n`,
  );

  return {
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'x-file-count': String(files.length || 1),
    },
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
    expect(get.json().files[0].stableDownloadUrl).toBe(
      `/v1/uploads/${upload.uploadId}/files/${upload.files[0].fileId}/download`,
    );
    await app.close();
  });

  it('redirects to GCS and counts attempts per file', async () => {
    const { app, downloadAttempts } = setup();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      ...multipart([{ name: 'hello.txt', data: 'hello' }]),
    });
    const upload = response.json();
    const path = `/v1/uploads/${upload.uploadId}/files/${upload.files[0].fileId}/download`;
    const redirect = await app.inject({ method: 'GET', url: path });
    expect(redirect.statusCode).toBe(302);
    expect(redirect.headers.location).toContain('https://example.invalid/');
    expect(redirect.headers['cache-control']).toBe('no-store');
    expect(
      downloadAttempts.get(`${upload.uploadId}/${upload.files[0].fileId}`),
    ).toBe(1);
    await app.inject({ method: 'GET', url: path });
    expect(
      downloadAttempts.get(`${upload.uploadId}/${upload.files[0].fileId}`),
    ).toBe(2);
    await app.close();
  });

  it('returns a redirect even when analytics recording fails', async () => {
    const uploads = new Map<string, UploadRecord>();
    const store: UploadStore = {
      async put() {},
      async remove() {},
      async sign() {
        return 'https://example.invalid/download';
      },
    };
    const repository: UploadRepository = {
      async create(upload) {
        uploads.set(upload.uploadId, upload);
      },
      async get(id) {
        return uploads.get(id) ?? null;
      },
      async recordDownloadAttempt() {
        throw new Error('analytics unavailable');
      },
    };
    const app = buildApp(new UploadService(store, repository));
    const response = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      ...multipart([{ name: 'hello.txt', data: 'hello' }]),
    });
    const upload = response.json();
    const redirect = await app.inject({
      method: 'GET',
      url: `/v1/uploads/${upload.uploadId}/files/${upload.files[0].fileId}/download`,
    });
    expect(redirect.statusCode).toBe(302);
    expect(redirect.headers.location).toBe('https://example.invalid/download');
    await app.close();
  });

  it('rejects unknown files without counting attempts', async () => {
    const { app, downloadAttempts } = setup();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      ...multipart([{ name: 'hello.txt', data: 'hello' }]),
    });
    const upload = response.json();
    const result = await app.inject({
      method: 'GET',
      url: `/v1/uploads/${upload.uploadId}/files/00000000-0000-4000-8000-000000000000/download`,
    });
    expect(result.statusCode).toBe(404);
    expect(result.json().error.code).toBe('FILE_NOT_FOUND');
    expect(downloadAttempts.size).toBe(0);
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
    expect(response.json().error.code).toBe('FILE_COUNT_MISMATCH');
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

  it('accepts a matching X-File-Count header', async () => {
    const { app, objects } = setup();
    const form = multipart([
      { name: 'a.txt', data: 'first' },
      { name: 'b.txt', data: 'second' },
    ]);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      ...form,
      headers: { ...form.headers, 'x-file-count': '2' },
    });
    expect(response.statusCode).toBe(201);
    expect(objects.size).toBe(2);
    await app.close();
  });

  it.each(['0', '-1', 'abc', '1.5', '9007199254740992', ''])(
    'rejects invalid X-File-Count %j',
    async (value) => {
      const { app, objects } = setup();
      const form = multipart([{ name: 'a.txt', data: 'hello' }]);
      const response = await app.inject({
        method: 'POST',
        url: '/v1/uploads',
        ...form,
        headers: { ...form.headers, 'x-file-count': value },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('INVALID_FILE_COUNT');
      expect(objects.size).toBe(0);
      await app.close();
    },
  );

  it('rejects an excessive declared count before parsing the body', async () => {
    const { app, objects } = setup();
    const response = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      headers: {
        'content-type': 'multipart/form-data; boundary=bad',
        'x-file-count': '12',
      },
      payload: Buffer.from('not a valid multipart body'),
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('TOO_MANY_FILES');
    expect(objects.size).toBe(0);
    await app.close();
  });

  it('rejects a mismatch between declared and actual file counts', async () => {
    const { app, objects } = setup();
    const form = multipart([{ name: 'a.txt', data: 'hello' }]);
    const response = await app.inject({
      method: 'POST',
      url: '/v1/uploads',
      ...form,
      headers: { ...form.headers, 'x-file-count': '2' },
    });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('FILE_COUNT_MISMATCH');
    expect(objects.size).toBe(0);
    await app.close();
  });

  it.each([11, 12])(
    'rejects %i actual files despite a declared count of 10',
    async (fileCount) => {
      const { app, objects } = setup();
      const form = multipart(
        Array.from({ length: fileCount }, (_, i) => ({
          name: `file-${i}.txt`,
          data: 'hello',
        })),
      );
      const response = await app.inject({
        method: 'POST',
        url: '/v1/uploads',
        ...form,
        headers: { ...form.headers, 'x-file-count': '10' },
      });
      expect(response.statusCode).toBe(400);
      expect(response.json().error.code).toBe('TOO_MANY_FILES');
      expect(objects.size).toBe(0);
      await app.close();
    },
  );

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
      async recordDownloadAttempt() {},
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
