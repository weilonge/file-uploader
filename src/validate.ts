import sharp from 'sharp';
import { ApiError, type UploadFile } from './domain.js';

const MAX_IMAGE_PIXELS = 40_000_000;
const extensions: Record<string, string> = {
  '.txt': 'text/plain',
  '.csv': 'text/csv',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};
const imageFormats: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpeg',
  'image/gif': 'gif',
  'image/webp': 'webp',
};

export async function validateFile(
  name: string,
  data: Buffer,
): Promise<UploadFile> {
  const extension = /\.[^.]+$/.exec(name)?.[0]?.toLowerCase() ?? '';
  const contentType = extensions[extension];

  if (!contentType) {
    throw new ApiError(
      415,
      'UNSUPPORTED_FILE_TYPE',
      `File '${name}' is not an allowed type.`,
    );
  }

  if (data.length === 0) {
    throw new ApiError(415, 'INVALID_FILE_CONTENT', `File '${name}' is empty.`);
  }

  if (contentType.startsWith('text/')) {
    try {
      new TextDecoder('utf-8', { fatal: true }).decode(data);
    } catch {
      throw new ApiError(
        415,
        'INVALID_FILE_CONTENT',
        `File '${name}' is not valid UTF-8 text.`,
      );
    }

    if (data.includes(0)) {
      throw new ApiError(
        415,
        'INVALID_FILE_CONTENT',
        `File '${name}' contains binary content.`,
      );
    }
  } else {
    try {
      const image = sharp(data, {
        limitInputPixels: MAX_IMAGE_PIXELS,
        animated: true,
        failOn: 'error',
      });
      const metadata = await image.metadata();

      if (metadata.format !== imageFormats[contentType]) {
        throw new Error('Format mismatch');
      }

      // Force full decoding; metadata-only inspection does not detect all corrupt images.
      await image.stats();
    } catch {
      throw new ApiError(
        415,
        'INVALID_FILE_CONTENT',
        `File '${name}' does not contain a valid ${extension} image.`,
      );
    }
  }

  return { name, contentType, data };
}
