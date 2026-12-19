/**
 * social — image + file upload API (platform, 8888).
 *
 * The upload endpoints are on the AuthInterceptor allow-list (`/​*​/upload`), so
 * they need no accessToken. Local-source mode backs these requests with the
 * product's Warehouse S3 integration. Shapes are live-verified.
 *
 * Contract (live):
 *  - POST /image/upload  multipart `file` (+ isPermanent, thumbSize)
 *      -> Result<UploadImageVO {originUrl, thumbUrl, width, height}>
 *  - POST /file/upload   multipart `file`
 *      -> Result<String>  (data is a plain access URL)
 *
 * Note: image upload rejects malformed/undersized bitmaps ("图片上传失败"); we
 * upload a real, dimension-valid PNG built here with zlib so the thumbnail
 * pipeline succeeds.
 *
 * Env:
 *  - SOCIAL_BASE_URL      platform backend (8888). Tests skip when unset.
 */
import { localizedTitle } from '../../../shared/title';
import { test, expect, baseURLFor } from '../fixtures';
import { apiContext } from '../../../shared/api';
import { randomBytes } from 'node:crypto';
import { makePng } from '../helpers/media';
import type { Envelope } from '../helpers/auth';

const platformURL = () => baseURLFor('social');

function skipIfNoPlatform() {
  test.skip(!platformURL(), 'SOCIAL_BASE_URL not configured');
}

// SO-API-056 (P1) — image upload returns original + thumbnail URLs.
test(localizedTitle("【文件与媒体上传 / API】 SO-API-056 上传图片返回原图与缩略图", "SO-API-056 upload image returns original and thumbnail"), async () => {
  skipIfNoPlatform();
  const ctx = await apiContext(platformURL()!);
  const image = makePng(96, 96);
  try {
    const res = await ctx.post('/image/upload', {
      multipart: { file: { name: 'e2e.png', mimeType: 'image/png', buffer: image }, thumbSize: 8 },
    });
    const body = (await res.json()) as Envelope<{
      originUrl: string;
      thumbUrl: string;
      width: number;
      height: number;
    }>;
    expect(body.code).toBe(200);
    expect(body.data.originUrl).toMatch(/^https?:\/\//);
    expect(body.data.thumbUrl).toMatch(/^https?:\/\//);
    expect(body.data.width).toBe(96);
    expect(body.data.height).toBe(96);
    expect(body.data.thumbUrl).not.toBe(body.data.originUrl);
    const [original, thumbnail] = await Promise.all([ctx.get(body.data.originUrl), ctx.get(body.data.thumbUrl)]);
    expect(original.ok(), 'original image is downloadable').toBe(true);
    expect(await original.body()).toEqual(image);
    expect(thumbnail.ok(), 'thumbnail is downloadable').toBe(true);
    expect(thumbnail.headers()['content-type']).toMatch(/^image\//);
  } finally {
    await ctx.dispose();
  }
});

// SO-API-058 (P2) — an over-limit file upload is rejected (multipart max 50MB).
// Live: a 55MB body -> HTTP 200 envelope {code:500,"系统繁忙..."} (the multipart
// size guard trips before the upload succeeds), no URL returned.
test(localizedTitle("【文件与媒体上传 / API】 SO-API-058 超大文件上传被拒", "SO-API-058 oversized file upload is rejected"), async () => {
  skipIfNoPlatform();
  test.slow(); // building + sending a 55MB body takes a while
  const ctx = await apiContext(platformURL()!);
  try {
    const oversized = Buffer.alloc(55 * 1024 * 1024, 0x41); // 55MB > 50MB limit
    const res = await ctx.post('/file/upload', {
      multipart: {
        file: { name: 'huge.bin', mimeType: 'application/octet-stream', buffer: oversized },
      },
    });
    const body = (await res.json()) as Envelope<string | null>;
    expect(body.code).not.toBe(200);
    expect(body.data).toBeFalsy();
  } finally {
    await ctx.dispose();
  }
});
test(localizedTitle("【文件与媒体上传 / API】 SO-API-057 上传文件返回 URL", "SO-API-057 upload file returns a URL"), async () => {
  skipIfNoPlatform();
  const ctx = await apiContext(platformURL()!);
  const file = Buffer.from(`hello e2e file ${randomBytes(12).toString('hex')}`);
  try {
    const res = await ctx.post('/file/upload', {
      multipart: {
        file: { name: 'e2e.txt', mimeType: 'text/plain', buffer: file },
      },
    });
    const body = (await res.json()) as Envelope<string>;
    expect(body.code).toBe(200);
    expect(typeof body.data).toBe('string');
    expect(body.data).toMatch(/^https?:\/\//);
    const download = await ctx.get(body.data);
    expect(download.ok(), 'uploaded file is downloadable').toBe(true);
    expect(await download.body()).toEqual(file);
  } finally {
    await ctx.dispose();
  }
});
