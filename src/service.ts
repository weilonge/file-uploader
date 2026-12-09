import type { FastifyBaseLogger } from 'fastify';
import { randomUUID } from 'node:crypto';
import {
  ApiError,
  type UploadFile,
  type UploadRecord,
  type UploadRepository,
  type UploadStore,
} from './domain.js';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SIGNED_URL_LIFETIME_MS = 15 * 60 * 1000;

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

  private async findUpload(uploadId: string) {
    if (!UUID_PATTERN.test(uploadId)) {
      throw new ApiError(404, 'UPLOAD_NOT_FOUND', 'Upload not found.');
    }

    const upload = await this.repository.get(uploadId);

    if (!upload) {
      throw new ApiError(404, 'UPLOAD_NOT_FOUND', 'Upload not found.');
    }

    return upload;
  }

  async get(uploadId: string) {
    const upload = await this.findUpload(uploadId);
    const expiresAt = Date.now() + SIGNED_URL_LIFETIME_MS;
    const files = await Promise.all(
      upload.files.map(async ({ objectName, ...file }) => ({
        ...file,
        downloadUrl: await this.store.sign(objectName, expiresAt),
        downloadUrlExpiresAt: new Date(expiresAt).toISOString(),
        stableDownloadUrl: `/v1/uploads/${uploadId}/files/${file.fileId}/download`,
      })),
    );

    return { uploadId: upload.uploadId, createdAt: upload.createdAt, files };
  }

  async download(uploadId: string, fileId: string, logger?: FastifyBaseLogger) {
    const upload = await this.findUpload(uploadId);
    const file = UUID_PATTERN.test(fileId)
      ? upload.files.find((item) => item.fileId === fileId)
      : undefined;

    if (!file) {
      throw new ApiError(404, 'FILE_NOT_FOUND', 'File not found.');
    }

    const signedUrl = await this.store.sign(
      file.objectName,
      Date.now() + SIGNED_URL_LIFETIME_MS,
    );
    // Analytics is best-effort: don't delay or fail downloads for a Firestore write.
    // Cloud Run may stop work after the response, so this counter is approximate.
    void this.repository
      .recordDownloadAttempt(uploadId, fileId, file.size)
      .catch((error: unknown) => {
        logger?.warn(
          { err: error, uploadId, fileId },
          'Failed to record download attempt',
        );
      });

    return signedUrl;
  }
}
