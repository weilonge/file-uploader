import { FieldValue, Firestore } from '@google-cloud/firestore';
import { Storage } from '@google-cloud/storage';
import type { UploadRecord, UploadRepository, UploadStore } from './domain.js';

export function createGcpAdapters(
  projectId: string,
  bucketName: string,
  databaseId: string,
): {
  store: UploadStore;
  repository: UploadRepository;
} {
  const storage = new Storage({ projectId });
  const bucket = storage.bucket(bucketName);
  const firestore = new Firestore({ projectId, databaseId });
  const collection = firestore.collection('uploads');

  return {
    store: {
      async put(objectName, data, contentType) {
        await bucket.file(objectName).save(data, {
          resumable: false,
          validation: 'crc32c',
          metadata: { contentType },
          preconditionOpts: { ifGenerationMatch: 0 },
        });
      },
      async remove(objectName) {
        await bucket.file(objectName).delete({ ignoreNotFound: true });
      },
      async sign(objectName, expiresAt) {
        const [url] = await bucket.file(objectName).getSignedUrl({
          version: 'v4',
          action: 'read',
          expires: expiresAt,
        });

        return url;
      },
    },
    repository: {
      async create(upload) {
        await collection.doc(upload.uploadId).create(upload);
      },
      async get(uploadId) {
        const snapshot = await collection.doc(uploadId).get();

        return snapshot.exists ? (snapshot.data() as UploadRecord) : null;
      },
      async recordDownloadAttempt(uploadId, fileId, sizeBytes) {
        const doc = collection
          .doc(uploadId)
          .collection('downloadAttempts')
          .doc(fileId);
        await doc.set(
          {
            fileId,
            sizeBytes,
            attempts: FieldValue.increment(1),
            lastAttemptAt: FieldValue.serverTimestamp(),
          },
          { merge: true },
        );
      },
    },
  };
}
