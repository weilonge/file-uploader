export type FileRecord = {
  fileId: string;
  name: string;
  contentType: string;
  size: number;
  objectName: string;
};
export type UploadRecord = {
  uploadId: string;
  createdAt: string;
  files: FileRecord[];
};
export type UploadFile = {
  name: string;
  contentType: string;
  data: Buffer;
};
export interface UploadStore {
  put(objectName: string, data: Buffer, contentType: string): Promise<void>;
  remove(objectName: string): Promise<void>;
  sign(objectName: string, expiresAt: number): Promise<string>;
}
export interface UploadRepository {
  create(upload: UploadRecord): Promise<void>;
  get(uploadId: string): Promise<UploadRecord | null>;
  recordDownloadAttempt(
    uploadId: string,
    fileId: string,
    sizeBytes: number,
  ): Promise<void>;
}
export class ApiError extends Error {
  constructor(
    public statusCode: number,
    public code: string,
    message: string,
  ) {
    super(message);
  }
}
