import type { UploadStore } from './domain.js';

export class EmulatorStore implements UploadStore {
  private readonly base: string;
  private readonly bucketName: string;

  constructor(endpoint: string, bucket: string) {
    this.base = endpoint.replace(/\/$/, '');
    this.bucketName = encodeURIComponent(bucket);
  }

  private objectUrl(objectName: string): string {
    return `${this.base}/storage/v1/b/${this.bucketName}/o/${encodeURIComponent(objectName)}`;
  }

  async put(
    objectName: string,
    data: Buffer,
    contentType: string,
  ): Promise<void> {
    const url = new URL(
      `${this.base}/upload/storage/v1/b/${this.bucketName}/o`,
    );
    url.searchParams.set('uploadType', 'media');
    url.searchParams.set('name', objectName);

    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': contentType },
      body: new Uint8Array(data),
    });

    if (!response.ok) {
      throw new Error(
        `GCS emulator upload failed: ${response.status} ${await response.text()}`,
      );
    }
  }

  async remove(objectName: string): Promise<void> {
    const response = await fetch(this.objectUrl(objectName), {
      method: 'DELETE',
    });

    if (!response.ok && response.status !== 404) {
      throw new Error(`GCS emulator delete failed: ${response.status}`);
    }
  }

  async sign(objectName: string, _expiresAt: number): Promise<string> {
    return `${this.objectUrl(objectName)}?alt=media`;
  }
}
