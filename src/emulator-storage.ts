
export function createEmulatorStore(endpoint: string, bucket: string) {
  const base = endpoint.replace(/\/$/, '');
  const bucketName = encodeURIComponent(bucket);

  function objectUrl(objectName: string): string {
    return `${base}/storage/v1/b/${bucketName}/o/${encodeURIComponent(objectName)}`;
  }

  return {
    async put(
      objectName: string,
      data: Buffer,
      contentType: string,
    ): Promise<void> {
      const url = new URL(
        `${base}/upload/storage/v1/b/${bucketName}/o`,
      );

      url.searchParams.set('uploadType', 'media');
      url.searchParams.set('name', objectName);

      const response = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': contentType,
        },
        body: new Uint8Array(data),
      });

      if (!response.ok) {
        throw new Error(
          `GCS emulator upload failed: ${response.status} ${await response.text()}`,
        );
      }
    },

    async remove(objectName: string): Promise<void> {
      const response = await fetch(objectUrl(objectName), {
        method: 'DELETE',
      });

      if (!response.ok && response.status !== 404) {
        throw new Error(
          `GCS emulator delete failed: ${response.status}`,
        );
      }
    },

    async sign(
      objectName: string,
      _expiresAt: number,
    ): Promise<string> {
      return `${objectUrl(objectName)}?alt=media`;
    },
  };
}
