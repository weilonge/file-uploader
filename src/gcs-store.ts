import { Storage } from '@google-cloud/storage';
import type { UploadStore } from './domain.js';

export class GcsStore implements UploadStore {
  private readonly bucket;

  constructor(projectId: string, bucketName: string) {
    const storage = new Storage({ projectId });
    this.bucket = storage.bucket(bucketName);
  }

  async put(
    objectName: string,
    data: Buffer,
    contentType: string,
  ): Promise<void> {
    await this.bucket.file(objectName).save(data, {
      resumable: false,
      validation: 'crc32c',
      metadata: { contentType },
      preconditionOpts: { ifGenerationMatch: 0 },
    });
  }

  async remove(objectName: string): Promise<void> {
    await this.bucket.file(objectName).delete({ ignoreNotFound: true });
  }

  async sign(objectName: string, expiresAt: number): Promise<string> {
    const [url] = await this.bucket.file(objectName).getSignedUrl({
      version: 'v4',
      action: 'read',
      expires: expiresAt,
    });

    return url;
  }
}
