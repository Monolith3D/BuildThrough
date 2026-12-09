import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { test } from 'node:test';
import { numAt } from '../../server/checked.ts';
import { decodePng, encodePng, thumbnail, thumbnailSize, toRgb } from '../../server/frames/raster_image.ts';
import type { Raster } from '../../server/frames/raster_image.ts';

function formula(width: number, height: number, channels: 1 | 3 | 4): Raster {
  const data = new Uint8Array(width * height * channels);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const values = [(x * 7 + y * 3) % 256, (x * x + y * 5) % 256, (x * y + 11) % 256, (x * 13 + y * 17) % 256];
      for (let c = 0; c < channels; c++) data[(y * width + x) * channels + c] = numAt(values, c);
    }
  }
  return { width, height, channels, data };
}

const sha = (data: Uint8Array): string => crypto.createHash('sha256').update(data).digest('hex');

const GOLDEN = [
  { name: 'rgb', w: 123, h: 77, ch: 3 as const,
    half: [61, 38, 'bbe650cd6dcb98463c415f524b9ce9c43227383dca84c6fe121e99c49e7635f9'],
    small: [26, 16, '43349cd582bf87c2b2c49c3644eaee90d8b8cd64bf0978ecc580feb1aecb5f01'] },
  { name: 'rgba', w: 90, h: 61, ch: 4 as const,
    half: [44, 30, '77a7720ac87c5fc868049384325859d46508410369eefd3f701482d0f9f006a5'],
    small: [19, 13, '532fef3c5b22f4a59342661aadeff694c7c1ea7fb8e292090044ce497ba87ab7'] },
  { name: 'l', w: 45, h: 99, ch: 1 as const,
    half: [22, 48, 'db0e58ca5316e7b48ad13781ddd11d3eb8083328a99a4719954230443e0deb85'],
    small: [9, 20, '7dcbd168ecbc283c940894801b12687276a6c0ee9112afd4491508ccacbfbd9d'] },
] as const;

for (const g of GOLDEN) {
  test(`${g.name}: thumbnails are pixel-identical to Pillow`, () => {
    const im = formula(g.w, g.h, g.ch);
    const half = thumbnail(im, Math.floor(g.w / 2), Math.floor(g.h / 2));
    assert.deepEqual([half.width, half.height, sha(half.data)], [...g.half]);
    const small = thumbnail(im, Math.floor(g.w / 3) + 1, Math.floor(g.h / 5) + 1);
    assert.deepEqual([small.width, small.height, sha(small.data)], [...g.small]);
  });

  test(`${g.name}: PNG round trip and toRgb`, () => {
    const im = formula(g.w, g.h, g.ch);
    const png = encodePng(im);
    const back = decodePng(png);
    assert.deepEqual([back.width, back.height, back.channels], [g.w, g.h, g.ch]);
    assert.equal(sha(back.data), sha(im.data));
    const rgb = toRgb(im);
    assert.equal(rgb.channels, 3);
    assert.equal(rgb.data.length, g.w * g.h * 3);
  });
}

test('thumbnail sizes follow Pillow aspect rounding', () => {
  assert.deepEqual(thumbnailSize(1500, 900, 750, 450), [750, 450]);
  assert.deepEqual(thumbnailSize(885, 792, 760, 760), [760, 680]);
  assert.deepEqual(thumbnailSize(1501, 899, 750, 449), [750, 449]);
  assert.equal(thumbnailSize(35, 36, 760, 760), null);
});
