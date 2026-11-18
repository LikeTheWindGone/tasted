import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'media', 'icon.png');

const SIZE = 128;
const SAMPLES = 4;

const BACKGROUND = [14, 99, 156, 255];
const LIP = [255, 255, 255, 255];
const MOUTH = [14, 99, 156, 255];
const TONGUE = [255, 107, 129, 255];
const CREASE = [201, 61, 87, 255];

function insideRoundedRect(x, y, left, top, right, bottom, radius) {
  if (x < left || x > right || y < top || y > bottom) {
    return false;
  }
  const dx = Math.max(left + radius - x, 0, x - (right - radius));
  const dy = Math.max(top + radius - y, 0, y - (bottom - radius));
  return dx * dx + dy * dy <= radius * radius;
}

function insideEllipse(x, y, cx, cy, rx, ry) {
  const dx = (x - cx) / rx;
  const dy = (y - cy) / ry;
  return dx * dx + dy * dy <= 1;
}

function colorAt(x, y) {
  if (!insideRoundedRect(x, y, 4, 4, 124, 124, 28)) {
    return [0, 0, 0, 0];
  }
  let color = BACKGROUND;
  if (insideEllipse(x, y, 64, 54, 44, 25)) {
    color = LIP;
  }
  if (insideEllipse(x, y, 64, 52, 34, 16.5)) {
    color = MOUTH;
  }
  if (insideEllipse(x, y, 64, 79, 16, 21)) {
    color = TONGUE;
  }
  if (insideRoundedRect(x, y, 62.2, 70, 65.8, 94, 1.8)) {
    color = CREASE;
  }
  return color;
}

const raw = Buffer.alloc(SIZE * (1 + SIZE * 4));
for (let y = 0; y < SIZE; y += 1) {
  const row = y * (1 + SIZE * 4);
  raw[row] = 0;
  for (let x = 0; x < SIZE; x += 1) {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 0;
    for (let sy = 0; sy < SAMPLES; sy += 1) {
      for (let sx = 0; sx < SAMPLES; sx += 1) {
        const [sr, sg, sb, sa] = colorAt(
          x + (sx + 0.5) / SAMPLES,
          y + (sy + 0.5) / SAMPLES,
        );
        const alpha = sa / 255;
        r += sr * alpha;
        g += sg * alpha;
        b += sb * alpha;
        a += alpha;
      }
    }
    const offset = row + 1 + x * 4;
    if (a > 0) {
      raw[offset] = Math.round(Math.min(255, r / a));
      raw[offset + 1] = Math.round(Math.min(255, g / a));
      raw[offset + 2] = Math.round(Math.min(255, b / a));
      raw[offset + 3] = Math.round((a / (SAMPLES * SAMPLES)) * 255);
    }
  }
}

const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let c = n;
  for (let k = 0; k < 8; k += 1) {
    c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  crcTable[n] = c >>> 0;
}

function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) {
    c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const name = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([name, data])), 0);
  return Buffer.concat([length, name, data, checksum]);
}

const header = Buffer.alloc(13);
header.writeUInt32BE(SIZE, 0);
header.writeUInt32BE(SIZE, 4);
header[8] = 8;
header[9] = 6;
header[10] = 0;
header[11] = 0;
header[12] = 0;

const png = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(raw, { level: 9 })),
  chunk('IEND', Buffer.alloc(0)),
]);

mkdirSync(path.dirname(output), { recursive: true });
writeFileSync(output, png);
console.log(`[make-icon] wrote ${output}`);
