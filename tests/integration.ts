import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);

if (args.length !== 1 || !/^https?:\/\/[^/]+/.test(args[0]!)) {
  console.error('Usage: npm run test:integration -- https://YOUR_SERVICE_URL');
  process.exit(2);
}

const base = args[0]!.replace(/\/$/, '');
const isEmulator = process.env.INTEGRATION_TARGET === 'emulator';

if (
  isEmulator &&
  new URL(base).hostname !== 'localhost' &&
  new URL(base).hostname !== '127.0.0.1'
) {
  console.error('Emulator mode requires a localhost API target.');
  process.exit(2);
}

const dir = join(dirname(fileURLToPath(import.meta.url)), 'fixtures');
const MiB = 1024 * 1024;
type FileInput = {
  name: string;
  bytes: Uint8Array;
  type?: string;
  field?: string;
};
type Upload = {
  uploadId: string;
  createdAt: string;
  files: Array<{
    fileId: string;
    name: string;
    size: number;
    contentType: string;
  }>;
};
const text = (name: string, content = 'Hello, world!\n'): FileInput => ({
  name,
  bytes: Buffer.from(content),
});
const filled = (name: string, length: number): FileInput => ({
  name,
  bytes: Buffer.alloc(length, 65),
});
type FixtureManifestEntry = {
  filename: string;
  format: string;
  width: number;
  height: number;
  bytes: number;
  sha256: string;
};

async function loadFixtures(): Promise<{
  accepted: FileInput[];
  oversized: FileInput[];
}> {
  const manifest = JSON.parse(
    await readFile(join(dir, 'manifest.json'), 'utf8'),
  ) as FixtureManifestEntry[];
  const expected = ['png', 'jpg', 'gif', 'webp'];
  assert.equal(
    manifest.length,
    expected.length * 2,
    'Unexpected image fixture count',
  );
  const accepted: FileInput[] = [];
  const oversized: FileInput[] = [];

  for (const size of ['1m', '6m']) {
    for (const ext of expected) {
      const filename = `sample_image_${size}.${ext}`;
      const entry = manifest.find((item) => item.filename === filename);
      assert.ok(entry, `Missing manifest entry: ${filename}`);
      assert.equal(entry.format.toLowerCase(), ext === 'jpg' ? 'jpeg' : ext);
      assert.equal(entry.width, size === '1m' ? 1280 : 3840);
      assert.equal(entry.height, size === '1m' ? 720 : 2160);
      const bytes = await readFile(join(dir, filename));
      assert.equal(
        bytes.length,
        entry.bytes,
        `Fixture size mismatch: ${filename}`,
      );

      assert.equal(
        createHash('sha256').update(bytes).digest('hex'),
        entry.sha256,
        `Fixture hash mismatch: ${filename}`,
      );

      (size === '1m' ? accepted : oversized).push({
        name: filename,
        bytes,
        type: 'application/octet-stream',
      });
    }
  }

  return { accepted, oversized };
}

function form(
  files: FileInput[],
  fields: Record<string, string> = {},
): FormData {
  const data = new FormData();

  for (const [key, value] of Object.entries(fields)) {
    data.append(key, value);
  }

  for (const file of files) {
    data.append(
      file.field ?? 'files',
      new Blob([file.bytes], { type: file.type ?? 'application/octet-stream' }),
      file.name,
    );
  }

  return data;
}

async function request(path: string, init?: RequestInit) {
  const res = await fetch(`${base}${path}`, {
    ...init,
    redirect: 'manual',
    signal: AbortSignal.timeout(120_000),
  });
  const body = await res.text();
  let json: any;

  try {
    json = JSON.parse(body);
  } catch {
    throw new Error(`Non-JSON response (${res.status}): ${body.slice(0, 300)}`);
  }

  return { res, json };
}

async function upload(
  files: FileInput[],
  fields: Record<string, string> = {},
  declaredCount: string | null = String(files.length),
) {
  return request('/v1/uploads', {
    method: 'POST',
    headers: declaredCount === null ? {} : { 'X-File-Count': declaredCount },
    body: form(files, fields),
  });
}

async function success(
  files: FileInput[],
  fields: Record<string, string> = {},
) {
  const { res, json } = await upload(files, fields);
  assert.equal(res.status, 201, JSON.stringify(json));
  const result = json as Upload;
  assert.match(result.uploadId, /^[a-f\d-]{36}$/i);
  assert.ok(!Number.isNaN(Date.parse(result.createdAt)));
  assert.equal(result.files.length, files.length);

  for (let i = 0; i < files.length; i++) {
    assert.equal(result.files[i]!.name, files[i]!.name);
    assert.equal(result.files[i]!.size, files[i]!.bytes.length);
    assert.ok(result.files[i]!.fileId);
    assert.ok(!('objectName' in result.files[i]!));
  }

  return result;
}

async function failure(
  files: FileInput[],
  status: number,
  code: string,
  declaredCount: string | null = String(files.length),
) {
  const { res, json } = await upload(files, {}, declaredCount);
  assert.equal(res.status, status, JSON.stringify(json));
  assert.equal(json?.error?.code, code, JSON.stringify(json));
  assert.equal(typeof json?.error?.message, 'string');
  assert.ok(!/stack|gs:\/\/|at .*\.ts:\d+/i.test(json.error.message));
}

async function verifyDownload(record: Upload, files: FileInput[]) {
  const { res, json } = await request(`/v1/uploads/${record.uploadId}`);
  assert.equal(res.status, 200, JSON.stringify(json));
  assert.equal(json.uploadId, record.uploadId);
  assert.equal(json.files.length, files.length);

  for (let i = 0; i < files.length; i++) {
    const item = json.files[i];
    assert.equal(item.name, files[i]!.name);
    assert.equal(item.size, files[i]!.bytes.length);
    assert.ok(Date.parse(item.downloadUrlExpiresAt) > Date.now());
    assert.ok(
      Date.parse(item.downloadUrlExpiresAt) <= Date.now() + 16 * 60_000,
    );
    const url = new URL(item.downloadUrl);
    assert.equal(url.protocol, isEmulator ? 'http:' : 'https:');
    const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
    assert.equal(response.status, 200, `signed download: ${response.status}`);
    assert.deepEqual(
      Buffer.from(await response.arrayBuffer()),
      Buffer.from(files[i]!.bytes),
    );
  }
}

const cases: Array<[string, () => Promise<void>]> = [];

function test(name: string, fn: () => Promise<void>) {
  cases.push([name, fn]);
}

const { accepted: images, oversized: oversizedImages } = await loadFixtures();
test('health endpoint', async () => {
  const { res, json } = await request('/health');
  assert.equal(res.status, 200);
  assert.equal(json.status, 'ok');
});

for (const file of [
  text('sample.txt', 'Café 🧪\n'),
  text('sample.csv', 'id,name\n1,Zoë\n'),
  ...images,
]) {
  test(`allowed type ${file.name}: upload, metadata, signed URL and exact download bytes`, async () =>
    verifyDownload(await success([file]), [file]));
}

test('JPEG .jpeg extension', async () => {
  const f = {
    ...images.find((f) => f.name.endsWith('.jpg'))!,
    name: 'sample.jpeg',
  };
  await verifyDownload(await success([f]), [f]);
});

test('all six allowed types in one upload', async () => {
  const files = [
    text('sample.txt'),
    text('sample.csv', 'a,b\n1,2\n'),
    ...images,
  ];
  await verifyDownload(await success(files), files);
});

test('one file minimum', async () => {
  await success([text('one.txt')]);
});

test('ignored non-files-only fields => 400 FILE_COUNT_MISMATCH', async () => {
  const { res, json } = await request('/v1/uploads', {
    method: 'POST',
    headers: { 'X-File-Count': '1' },
    body: form([], { note: 'ignored' }),
  });
  assert.equal(res.status, 400);
  assert.equal(json.error.code, 'FILE_COUNT_MISMATCH');
});

test('ten files maximum', async () => {
  await success(Array.from({ length: 10 }, (_, i) => text(`${i}.txt`)));
});

test('exactly 5 MiB per file accepted', async () => {
  await success([filled('exact.txt', 5 * MiB)]);
});

test('exactly 25 MiB total accepted (5 × 5 MiB)', async () => {
  await success(
    Array.from({ length: 5 }, (_, i) => filled(`exact-${i}.txt`, 5 * MiB)),
  );
});

test('non-file form fields ignored', async () => {
  await success([text('ok.txt')], { description: 'ignored' });
});

test('no files => 400 FILE_COUNT_MISMATCH', async () =>
  failure([], 400, 'FILE_COUNT_MISMATCH', '1'));

test('missing X-File-Count => 400 MISSING_FILE_COUNT', async () =>
  failure([text('ok.txt')], 400, 'MISSING_FILE_COUNT', null));

for (const value of ['0', '-1', 'abc', '1.5', '9007199254740992', '']) {
  test(`invalid X-File-Count ${JSON.stringify(value)} => 400 INVALID_FILE_COUNT`, async () =>
    failure([text('ok.txt')], 400, 'INVALID_FILE_COUNT', value));
}

test('declared 11 files => 400 TOO_MANY_FILES before parsing', async () =>
  failure([text('ok.txt')], 400, 'TOO_MANY_FILES', '11'));

test('declared 2, actual 1 => 400 FILE_COUNT_MISMATCH', async () =>
  failure([text('ok.txt')], 400, 'FILE_COUNT_MISMATCH', '2'));

test('declared 1, actual 2 => 400 FILE_COUNT_MISMATCH', async () =>
  failure([text('one.txt'), text('two.txt')], 400, 'FILE_COUNT_MISMATCH', '1'));

test('declared 10, actual 11 => 400 TOO_MANY_FILES from parser', async () =>
  failure(
    Array.from({ length: 11 }, (_, i) => text(`${i}.txt`)),
    400,
    'TOO_MANY_FILES',
    '10',
  ));

test('eleven files => 400 TOO_MANY_FILES', async () =>
  failure(
    Array.from({ length: 11 }, (_, i) => text(`${i}.txt`)),
    400,
    'TOO_MANY_FILES',
  ));

test('file > 5 MiB => 413 FILE_TOO_LARGE', async () =>
  failure([filled('large.txt', 5 * MiB + 1)], 413, 'FILE_TOO_LARGE'));

test('total > 25 MiB => 413 REQUEST_TOO_LARGE', async () =>
  failure(
    [
      ...Array.from({ length: 5 }, (_, i) => filled(`part-${i}.txt`, 5 * MiB)),
      text('extra.txt', 'X'),
    ],
    413,
    'REQUEST_TOO_LARGE',
  ));

test('unsupported extension => 415 UNSUPPORTED_FILE_TYPE', async () =>
  failure([text('bad.bmp')], 415, 'UNSUPPORTED_FILE_TYPE'));

test('invalid UTF-8 => 415 INVALID_FILE_CONTENT', async () =>
  failure(
    [{ name: 'bad.txt', bytes: Uint8Array.of(0xff, 0xfe) }],
    415,
    'INVALID_FILE_CONTENT',
  ));

test('binary NUL in text => 415 INVALID_FILE_CONTENT', async () =>
  failure(
    [{ name: 'bad.csv', bytes: Uint8Array.of(65, 0, 66) }],
    415,
    'INVALID_FILE_CONTENT',
  ));

test('empty file => 415 INVALID_FILE_CONTENT', async () =>
  failure([text('empty.txt', '')], 415, 'INVALID_FILE_CONTENT'));

for (const ext of ['png', 'jpg', 'gif', 'webp']) {
  test(`fake .${ext} => 415 INVALID_FILE_CONTENT`, async () =>
    failure(
      [text(`fake.${ext}`, 'not an image')],
      415,
      'INVALID_FILE_CONTENT',
    ));
}

for (const file of images) {
  const ext = file.name.split('.').pop()!;
  const wrongExtension = ext === 'jpg' ? 'png' : 'jpg';
  test(`image format mismatch ${ext} as ${wrongExtension} => 415 INVALID_FILE_CONTENT`, async () =>
    failure(
      [{ ...file, name: `mismatch.${wrongExtension}` }],
      415,
      'INVALID_FILE_CONTENT',
    ));

  test(`truncated ${ext} image => 415 INVALID_FILE_CONTENT`, async () =>
    failure(
      [{ ...file, bytes: file.bytes.slice(0, 32) }],
      415,
      'INVALID_FILE_CONTENT',
    ));
}

for (const file of oversizedImages) {
  test(`oversized image ${file.name} => 413 FILE_TOO_LARGE`, async () =>
    failure([file], 413, 'FILE_TOO_LARGE'));
}

test('invalid content after valid file rejects entire upload', async () =>
  failure(
    [text('valid.txt'), text('bad.png', 'fake')],
    415,
    'INVALID_FILE_CONTENT',
  ));

test('non-multipart => 400 INVALID_MULTIPART', async () => {
  const { res, json } = await request('/v1/uploads', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-File-Count': '1' },
    body: '{}',
  });
  assert.equal(res.status, 400);
  assert.equal(json.error.code, 'INVALID_MULTIPART');
});

test('unknown upload => 404 UPLOAD_NOT_FOUND', async () => {
  const { res, json } = await request(
    '/v1/uploads/00000000-0000-4000-8000-000000000000',
  );
  assert.equal(res.status, 404);
  assert.equal(json.error.code, 'UPLOAD_NOT_FOUND');
});

test('malformed upload ID => 404 UPLOAD_NOT_FOUND', async () => {
  const { res, json } = await request('/v1/uploads/not-a-valid-id');
  assert.equal(res.status, 404);
  assert.equal(json.error.code, 'UPLOAD_NOT_FOUND');
});

test('unknown file in valid upload => 404 FILE_NOT_FOUND', async () => {
  const item = await success([text('ok.txt')]);
  const { res, json } = await request(
    `/v1/uploads/${item.uploadId}/files/00000000-0000-4000-8000-000000000000/download`,
  );
  assert.equal(res.status, 404);
  assert.equal(json.error.code, 'FILE_NOT_FOUND');
});
let passed = 0;

for (const [name, fn] of cases) {
  try {
    await fn();
    console.log(`PASS ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL ${name}:`, err);
  }
}

console.log(`\n${passed}/${cases.length} integration tests passed`);

if (passed !== cases.length) {
  process.exitCode = 1;
}
