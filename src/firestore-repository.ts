import { FieldValue, Firestore } from '@google-cloud/firestore';
import type { UploadRecord, UploadRepository } from './domain.js';

export class FirestoreRepository implements UploadRepository {
  private readonly collection;

  constructor(projectId: string, databaseId: string) {
    const firestore = new Firestore({ projectId, databaseId });
    this.collection = firestore.collection('uploads');
  }

  async create(upload: UploadRecord): Promise<void> {
    await this.collection.doc(upload.uploadId).create(upload);
  }

  async get(uploadId: string): Promise<UploadRecord | null> {
    const snapshot = await this.collection.doc(uploadId).get();

    return snapshot.exists ? (snapshot.data() as UploadRecord) : null;
  }

  async recordDownloadAttempt(
    uploadId: string,
    fileId: string,
    sizeBytes: number,
  ): Promise<void> {
    const doc = this.collection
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
  }
}
