import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { ApiError } from '../domain.js';
import { validateFile } from '../validate.js';

const imageSource = Buffer.from(
  '<svg width="2" height="2" xmlns="http://www.w3.org/2000/svg"><rect width="2" height="2" fill="red"/></svg>',
);

async function imageBytes(format: 'png' | 'jpeg' | 'gif' | 'webp') {
  return sharp(imageSource).toFormat(format).toBuffer();
}

async function expectValidationError(name: string, data: Buffer, code: string) {
  try {
    await validateFile(name, data);
    throw new Error('Expected validateFile to reject the input');
  } catch (error) {
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ statusCode: 415, code });
  }
}

describe('validateFile', () => {
  it('accepts valid UTF-8 text and preserves the original buffer', async () => {
    const data = Buffer.from('Hello, 世界\n');

    const result = await validateFile('notes.txt', data);

    expect(result).toEqual({
      name: 'notes.txt',
      contentType: 'text/plain',
      data,
    });
    expect(result.data).toBe(data);
  });

  it('accepts CSV and case-insensitive file extensions', async () => {
    const data = Buffer.from('name,value\nalpha,1\n');

    await expect(validateFile('report.CSV', data)).resolves.toEqual({
      name: 'report.CSV',
      contentType: 'text/csv',
      data,
    });
  });

  it.each([
    ['image.png', 'png', 'image/png'],
    ['image.jpg', 'jpeg', 'image/jpeg'],
    ['image.jpeg', 'jpeg', 'image/jpeg'],
    ['image.gif', 'gif', 'image/gif'],
    ['image.webp', 'webp', 'image/webp'],
  ] as const)('accepts a valid %s image', async (name, format, contentType) => {
    const data = await imageBytes(format);

    await expect(validateFile(name, data)).resolves.toEqual({
      name,
      contentType,
      data,
    });
  });

  it('rejects unsupported extensions and filenames without extensions', async () => {
    const data = Buffer.from('hello');

    await expectValidationError('program.exe', data, 'UNSUPPORTED_FILE_TYPE');
    await expectValidationError('README', data, 'UNSUPPORTED_FILE_TYPE');
  });

  it('rejects empty text and image files', async () => {
    await expectValidationError(
      'empty.txt',
      Buffer.alloc(0),
      'INVALID_FILE_CONTENT',
    );

    await expectValidationError(
      'empty.png',
      Buffer.alloc(0),
      'INVALID_FILE_CONTENT',
    );
  });

  it('rejects malformed UTF-8 text', async () => {
    await expectValidationError(
      'broken.txt',
      Buffer.from([0xc3, 0x28]),
      'INVALID_FILE_CONTENT',
    );
  });

  it('rejects NUL bytes in otherwise valid UTF-8 text', async () => {
    await expectValidationError(
      'binary.csv',
      Buffer.from([0x61, 0x00, 0x62]),
      'INVALID_FILE_CONTENT',
    );
  });

  it('rejects arbitrary bytes with an image extension', async () => {
    await expectValidationError(
      'fake.png',
      Buffer.from('not an image'),
      'INVALID_FILE_CONTENT',
    );
  });

  it('rejects image data whose actual format disagrees with its extension', async () => {
    const png = await imageBytes('png');

    await expectValidationError('wrong.jpg', png, 'INVALID_FILE_CONTENT');
  });

  it('rejects truncated image data even when the header identifies the format', async () => {
    const png = await imageBytes('png');
    const truncated = png.subarray(0, 32);

    await expectValidationError(
      'truncated.png',
      truncated,
      'INVALID_FILE_CONTENT',
    );
  });
});
