import type { FastifyBaseLogger } from 'fastify';
import { randomUUID } from 'node:crypto';
import {
  ApiError,
  type UploadFile,
  type UploadRecord,
  type UploadRepository,
  type UploadStore,
} from './domain.js';

export class UploadService {
  constructor(
    private readonly store: UploadStore,
    private readonly repository: UploadRepository,
  ) {}

  async create(files: UploadFile[], logger?: FastifyBaseLogger) {
    const uploadId = randomUUID();
    const createdAt = new Date().toISOString();
    const records = files.map((file) => {
      const fileId = randomUUID();

      return {
        fileId,
        name: file.name,
        contentType: file.contentType,
        size: file.data.length,
        objectName: `uploads/${uploadId}/${fileId}`,
      };
    });
    const upload: UploadRecord = { uploadId, createdAt, files: records };
    const attempted: string[] = [];

    try {
      for (const [index, file] of files.entries()) {
        const record = records[index]!;
        attempted.push(record.objectName); // Include failed/ambiguous writes in cleanup.
        await this.store.put(record.objectName, file.data, record.contentType);
      }

      // Firestore document is the completion marker: GET only sees committed uploads.
      await this.repository.create(upload);
    } catch (error) {
      const cleanup = await Promise.allSettled(
        attempted.map((objectName) => this.store.remove(objectName)),
      );

      for (const [index, result] of cleanup.entries()) {
        if (result.status === 'rejected') {
          logger?.error(
            {
              err: result.reason,
              event: 'upload_cleanup_failed',
              uploadId,
              objectName: attempted[index],
            },
            'Failed to clean up an attempted upload object',
          );
        }
      }

      throw error;
    }

    return {
      uploadId,
      createdAt,
      files: records.map(({ objectName: _, ...publicFile }) => publicFile),
    };
  }

  async get(uploadId: string) {
    if (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        uploadId,
      )
    ) {
      throw new ApiError(404, 'UPLOAD_NOT_FOUND', 'Upload not found.');
    }

    const upload = await this.repository.get(uploadId);

    if (!upload) {
      throw new ApiError(404, 'UPLOAD_NOT_FOUND', 'Upload not found.');
    }

    const expiresAt = Date.now() + 15 * 60 * 1000;
    const files = await Promise.all(
      upload.files.map(async ({ objectName, ...file }) => ({
        ...file,
        downloadUrl: await this.store.sign(objectName, expiresAt),
        downloadUrlExpiresAt: new Date(expiresAt).toISOString(),
      })),
    );

    return { uploadId: upload.uploadId, createdAt: upload.createdAt, files };
  }
}
