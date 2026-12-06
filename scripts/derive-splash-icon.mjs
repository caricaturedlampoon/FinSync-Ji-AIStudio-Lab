import fs from 'node:fs';
import zlib from 'node:zlib';

const source = 'android/app/src/main/res/drawable/app_logo.png';
const target = 'android/app/src/main/res/drawable-nodpi/splash_wallet_system.png';
const png = fs.readFileSync(source);
const read32 = (offset) => png.readUInt32BE(offset);
let width, height, colorType, bitDepth;
const chunks = [];
for (let offset = 8; offset < png.length;) {
  const length = read32(offset);
  const type = png.toString('ascii', offset + 4, offset + 8);
  const body = png.subarray(offset + 8, offset + 8 + length);
  if (type === 'IHDR') { width = body.readUInt32BE(0); height = body.readUInt32BE(4); bitDepth = body[8]; colorType = body[9]; }
  if (type === 'IDAT') chunks.push(body);
  offset += 12 + length;
}
if (bitDepth !== 8 || ![2, 6].includes(colorType)) throw new Error('Expected an 8-bit RGB or RGBA source PNG.');
const sourceChannels = colorType === 6 ? 4 : 3, stride = width * sourceChannels;
const packed = zlib.inflateSync(Buffer.concat(chunks));
const decoded = Buffer.alloc(height * stride);
const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
for (let y = 0; y < height; y++) {
  const row = y * stride, sourceRow = y * (stride + 1), filter = packed[sourceRow];
  for (let x = 0; x < stride; x++) {
    const raw = packed[sourceRow + 1 + x], left = x >= sourceChannels ? decoded[row + x - sourceChannels] : 0;
    const above = y ? decoded[row + x - stride] : 0, upperLeft = y && x >= sourceChannels ? decoded[row + x - stride - sourceChannels] : 0;
    decoded[row + x] = (raw + (filter === 1 ? left : filter === 2 ? above : filter === 3 ? Math.floor((left + above) / 2) : filter === 4 ? paeth(left, above, upperLeft) : 0)) & 255;
  }
}
const pixels = Buffer.alloc(width * height * 4);
for (let i = 0, s = 0; i < pixels.length; i += 4, s += sourceChannels) { pixels[i] = decoded[s]; pixels[i + 1] = decoded[s + 1]; pixels[i + 2] = decoded[s + 2]; pixels[i + 3] = sourceChannels === 4 ? decoded[s + 3] : 255; }
const matchesBackground = (index) => {
  const r = pixels[index], g = pixels[index + 1], b = pixels[index + 2];
  return pixels[index + 3] > 0 && b > 140 && b - r > 30 && b - g > 10 && r < 170 && g < 190;
};
const visited = new Uint8Array(width * height), queue = new Int32Array(width * height);
let head = 0, tail = 0;
const enqueue = (x, y) => { const p = y * width + x; if (!visited[p] && matchesBackground(p * 4)) { visited[p] = 1; queue[tail++] = p; } };
for (let x = 0; x < width; x++) { enqueue(x, 0); enqueue(x, height - 1); }
for (let y = 0; y < height; y++) { enqueue(0, y); enqueue(width - 1, y); }
while (head < tail) {
  const p = queue[head++], x = p % width, y = Math.floor(p / width);
  pixels[p * 4 + 3] = 0;
  if (x) enqueue(x - 1, y); if (x + 1 < width) enqueue(x + 1, y);
  if (y) enqueue(x, y - 1); if (y + 1 < height) enqueue(x, y + 1);
}
// The wallet's internal blue counters are also cutouts to the matched blue
// launch surface; removing them avoids a visible textured square on API 31+.
for (let p = 0; p < width * height; p++) if (matchesBackground(p * 4)) pixels[p * 4 + 3] = 0;
let minX = width, minY = height, maxX = -1, maxY = -1;
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) if (pixels[(y * width + x) * 4 + 3]) {
  minX = Math.min(minX, x); minY = Math.min(minY, y); maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
}
if (maxX < minX) throw new Error('Background extraction removed all logo artwork.');
const outSize = 1024, logoWidth = maxX - minX + 1, logoHeight = maxY - minY + 1;
const scale = Math.min(outSize * 0.60 / logoWidth, outSize * 0.60 / logoHeight);
const drawWidth = Math.round(logoWidth * scale), drawHeight = Math.round(logoHeight * scale);
const x0 = Math.floor((outSize - drawWidth) / 2), y0 = Math.floor((outSize - drawHeight) / 2);
const output = Buffer.alloc(outSize * outSize * 4);
for (let y = 0; y < drawHeight; y++) for (let x = 0; x < drawWidth; x++) {
  const sx = minX + Math.min(logoWidth - 1, Math.floor(x / scale));
  const sy = minY + Math.min(logoHeight - 1, Math.floor(y / scale));
  pixels.copy(output, ((y0 + y) * outSize + x0 + x) * 4, (sy * width + sx) * 4, (sy * width + sx) * 4 + 4);
}
const crcTable = new Uint32Array(256);
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crcTable[n] = c >>> 0; }
const crc32 = (buffer) => { let c = 0xffffffff; for (const b of buffer) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, body) => { const typeBytes = Buffer.from(type), header = Buffer.alloc(4); header.writeUInt32BE(body.length); const payload = Buffer.concat([typeBytes, body]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(payload)); return Buffer.concat([header, payload, crc]); };
const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(outSize, 0); ihdr.writeUInt32BE(outSize, 4); ihdr[8] = 8; ihdr[9] = 6;
const rows = Buffer.alloc(outSize * (outSize * 4 + 1));
for (let y = 0; y < outSize; y++) output.copy(rows, y * (outSize * 4 + 1) + 1, y * outSize * 4, (y + 1) * outSize * 4);
fs.mkdirSync('android/app/src/main/res/drawable-nodpi', { recursive: true });
fs.writeFileSync(target, Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))]));
console.log(`Created transparent centered splash foreground ${outSize}x${outSize}; transparent outer background pixels: ${tail}.`);
