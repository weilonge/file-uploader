import Fastify from 'fastify';
import multipart from '@fastify/multipart';
import { ApiError } from './domain.js';
import { UploadService } from './service.js';
import { validateFile } from './validate.js';

const MB = 1024 * 1024;
const MAX_FILE_BYTES = 5 * MB;
const MAX_TOTAL_BYTES = 25 * MB;
const MAX_FILES = 10;

export function buildApp(
  service: UploadService,
  options: { maxConcurrentUploads?: number } = {},
) {
  const maxConcurrentUploads = options.maxConcurrentUploads ?? 4;

  if (!Number.isSafeInteger(maxConcurrentUploads) || maxConcurrentUploads < 1) {
    throw new Error('maxConcurrentUploads must be a positive integer');
  }

  let activeUploads = 0;
  const app = Fastify({ logger: true });
  app.register(multipart, {
    limits: {
      fileSize: MAX_FILE_BYTES,
      // Allow the 11th file through so our handler returns TOO_MANY_FILES.
      files: MAX_FILES + 1,
      fields: 100,
      parts: 200,
    },
    throwFileSizeLimit: true,
  });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Request-ID', request.id);
  });

  app.get('/health', async () => ({ status: 'ok' }));
  app.post('/v1/uploads', async (request, reply) => {
    if (activeUploads >= maxConcurrentUploads) {
      return reply
        .header('Retry-After', '1')
        .code(429)
        .send({
          error: {
            code: 'TOO_MANY_REQUESTS',
            message: 'Too many concurrent uploads. Try again shortly.',
          },
        });
    }

    activeUploads++;

    try {
      if (!request.isMultipart()) {
        throw new ApiError(
          400,
          'INVALID_MULTIPART',
          'Expected multipart/form-data.',
        );
      }

      const files = [];
      let totalBytes = 0;
      let count = 0;

      for await (const part of request.parts()) {
        if (part.type !== 'file') {
          continue;
        }

        // Always consume file streams, including ignored file fields.
        if (part.fieldname !== 'files') {
          part.file.resume();
          continue;
        }

        count++;

        if (count > MAX_FILES) {
          throw new ApiError(
            400,
            'TOO_MANY_FILES',
            'Maximum 10 files per upload.',
          );
        }

        const chunks: Buffer[] = [];

        for await (const chunk of part.file) {
          const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          totalBytes += bytes.length;

          if (totalBytes > MAX_TOTAL_BYTES) {
            throw new ApiError(
              413,
              'REQUEST_TOO_LARGE',
              'Maximum total file size is 25 MB.',
            );
          }

          chunks.push(bytes);
        }

        if (part.file.truncated) {
          throw new ApiError(
            413,
            'FILE_TOO_LARGE',
            'Maximum file size is 5 MB.',
          );
        }

        files.push(await validateFile(part.filename, Buffer.concat(chunks)));
      }

      if (files.length === 0) {
        throw new ApiError(400, 'NO_FILES', 'At least one file is required.');
      }

      return reply.code(201).send(await service.create(files, request.log));
    } finally {
      activeUploads--;
    }
  });

  app.get<{ Params: { uploadId: string } }>(
    '/v1/uploads/:uploadId',
    async (request) => {
      return service.get(request.params.uploadId);
    },
  );

  app.get<{ Params: { uploadId: string; fileId: string } }>(
    '/v1/uploads/:uploadId/files/:fileId/download',
    async (request, reply) => {
      const { uploadId, fileId } = request.params;
      const url = await service.download(uploadId, fileId, request.log);

      return reply.header('Cache-Control', 'no-store').redirect(url, 302);
    },
  );

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof ApiError) {
      if (error.statusCode === 413) {
        request.log.warn(
          {
            event: 'upload_rejected',
            errorCode: error.code,
            limitBytes:
              error.code === 'FILE_TOO_LARGE'
                ? MAX_FILE_BYTES
                : MAX_TOTAL_BYTES,
          },
          'Upload rejected due to size limit',
        );
      }

      return reply
        .code(error.statusCode)
        .send({ error: { code: error.code, message: error.message } });
    }

    if (error instanceof app.multipartErrors.RequestFileTooLargeError) {
      request.log.warn(
        {
          event: 'upload_rejected',
          errorCode: 'FILE_TOO_LARGE',
          limitBytes: MAX_FILE_BYTES,
        },
        'Upload rejected due to file size limit',
      );

      return reply.code(413).send({
        error: {
          code: 'FILE_TOO_LARGE',
          message: 'Maximum file size is 5 MB.',
        },
      });
    }

    if (error instanceof app.multipartErrors.FilesLimitError) {
      return reply.code(400).send({
        error: {
          code: 'TOO_MANY_FILES',
          message: 'Maximum 10 files per upload.',
        },
      });
    }

    if (
      error instanceof app.multipartErrors.FieldsLimitError ||
      error instanceof app.multipartErrors.PartsLimitError ||
      error instanceof app.multipartErrors.InvalidMultipartContentTypeError ||
      (error instanceof Error &&
        (error.message === 'Unexpected end of form' ||
          error.message === 'Malformed part header'))
    ) {
      return reply.code(400).send({
        error: {
          code: 'INVALID_MULTIPART',
          message: 'Invalid multipart request.',
        },
      });
    }

    request.log.error({ err: error }, 'Request failed');

    return reply.code(503).send({
      error: {
        code: 'SERVICE_UNAVAILABLE',
        message: 'Service temporarily unavailable.',
      },
    });
  });

  return app;
}
