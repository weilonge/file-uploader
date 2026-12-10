import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { UploadService } from '../service.js';
import type { UploadRecord, UploadRepository, UploadStore } from '../domain.js';

type FailureMode =
  | 'none'
  | 'first-put'
  | 'second-put'
  | 'ambiguous-second-put'
  | 'firestore-create'
  | 'cleanup-failure';

function harness(mode: FailureMode = 'none') {
  const objects = new Map<string, Buffer>();
  const uploads = new Map<string, UploadRecord>();
  const removed: string[] = [];
  let puts = 0;
  let creates = 0;

  const store: UploadStore = {
    async put(name, bytes) {
      puts++;

      if (mode === 'first-put' && puts === 1) {
        throw new Error('private GCS failure');
      }

      if (mode === 'second-put' && puts === 2) {
        throw new Error('private GCS failure');
      }

      objects.set(name, Buffer.from(bytes));

      if (mode === 'ambiguous-second-put' && puts === 2) {
        throw new Error('write succeeded but acknowledgement was lost');
      }
    },
    async remove(name) {
      removed.push(name);

      if (mode === 'cleanup-failure') {
        throw new Error('private delete failure');
      }

      objects.delete(name);
    },
    async sign(name) {
      return `https://example.invalid/${name}`;
    },
  };
  const repository: UploadRepository = {
    async create(upload) {
      creates++;

      if (mode === 'firestore-create' || mode === 'cleanup-failure') {
        throw new Error('private Firestore failure');
      }

      uploads.set(upload.uploadId, upload);
    },
    async get(id) {
      return uploads.get(id) ?? null;
    },
    async recordDownloadAttempt() {},
  };
  const app = buildApp(new UploadService(store, repository));

  return { app, objects, uploads, removed, stats: () => ({ puts, creates }) };
}

function multipart(names: string[]) {
  const boundary = 'reliability-test-boundary';
  const payload =
    names
      .map(
        (name) =>
          `--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${name}"\r\nContent-Type: text/plain\r\n\r\nhello-${name}\r\n`,
      )
      .join('') + `--${boundary}--\r\n`;

  return {
    headers: {
      'content-type': `multipart/form-data; boundary=${boundary}`,
      'x-file-count': String(names.length),
    },
    payload: Buffer.from(payload),
  };
}

async function submit(
  app: ReturnType<typeof buildApp>,
  names = ['one.txt', 'two.txt'],
) {
  return app.inject({
    method: 'POST',
    url: '/v1/uploads',
    ...multipart(names),
  });
}

describe('upload reliability under injected storage failures', () => {
  for (const mode of [
    'first-put',
    'second-put',
    'ambiguous-second-put',
    'firestore-create',
  ] as const) {
    it(`cleans attempted objects and does not publish metadata on ${mode}`, async () => {
      const h = harness(mode);

      try {
        const response = await submit(h.app);
        expect(response.statusCode).toBe(503);
        expect(response.json().error.code).toBe('SERVICE_UNAVAILABLE');
        expect(response.body).not.toMatch(
          /private GCS|private Firestore|acknowledgement/,
        );
        expect(h.objects.size).toBe(0);
        expect(h.uploads.size).toBe(0);
        const { puts, creates } = h.stats();
        expect(h.removed).toHaveLength(puts);
        expect(creates).toBe(mode === 'firestore-create' ? 1 : 0);
      } finally {
        await h.app.close();
      }
    });
  }

  it('returns a safe error when rollback also fails; an orphan may remain', async () => {
    const h = harness('cleanup-failure');

    try {
      const response = await submit(h.app);
      expect(response.statusCode).toBe(503);
      expect(response.json().error.code).toBe('SERVICE_UNAVAILABLE');
      expect(response.body).not.toContain('private');
      expect(h.uploads.size).toBe(0);
      expect(h.objects.size).toBe(2);
      expect(h.removed).toHaveLength(2);
    } finally {
      await h.app.close();
    }
  });

  it('keeps concurrent successful uploads isolated', async () => {
    const h = harness();

    try {
      const responses = await Promise.all(
        Array.from({ length: 12 }, (_, i) =>
          submit(h.app, [`concurrent-${i}.txt`]),
        ),
      );
      expect(responses.every((r) => r.statusCode === 201)).toBe(true);
      const ids = responses.map((r) => r.json().uploadId as string);
      expect(new Set(ids).size).toBe(12);
      expect(h.objects.size).toBe(12);
      expect(h.uploads.size).toBe(12);

      for (const id of ids) {
        const result = await h.app.inject({
          method: 'GET',
          url: `/v1/uploads/${id}`,
        });
        expect(result.statusCode).toBe(200);
        expect(result.json().files).toHaveLength(1);
      }
    } finally {
      await h.app.close();
    }
  });
});
