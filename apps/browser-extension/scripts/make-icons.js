import * as NodeFS from "node:fs";
import * as NodeZlib from "node:zlib";

const SIZES = [16, 32, 48, 128];
const SAMPLES = 4;
const outDir = new URL("../icons/", import.meta.url);

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(bytes) {
  let c = 0xffffffff;
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

function png(size, pixel) {
  const rows = [];
  for (let y = 0; y < size; y++) {
    const row = Buffer.alloc(1 + size * 4);
    for (let x = 0; x < size; x++) row.set(pixel(x, y), 1 + x * 4);
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 6, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", NodeZlib.deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function insideRoundedSquare(u, v, radius) {
  const dx = Math.max(Math.abs(u - 0.5) - (0.5 - radius), 0);
  const dy = Math.max(Math.abs(v - 0.5) - (0.5 - radius), 0);
  return dx * dx + dy * dy <= radius * radius;
}

// A white "T" on a near-black rounded square, in unit coordinates.
function shade(u, v) {
  if (!insideRoundedSquare(u, v, 0.22)) return null;
  const bar = v >= 0.24 && v <= 0.38 && u >= 0.24 && u <= 0.76;
  const stem = u >= 0.43 && u <= 0.57 && v >= 0.24 && v <= 0.78;
  return bar || stem ? [250, 250, 250] : [24, 24, 27];
}

function pixel(size) {
  return (x, y) => {
    const sum = [0, 0, 0];
    let hits = 0;
    for (let i = 0; i < SAMPLES; i++) {
      for (let j = 0; j < SAMPLES; j++) {
        const color = shade((x + (i + 0.5) / SAMPLES) / size, (y + (j + 0.5) / SAMPLES) / size);
        if (!color) continue;
        hits++;
        color.forEach((channel, k) => (sum[k] += channel));
      }
    }
    if (hits === 0) return [0, 0, 0, 0];
    const alpha = Math.round((255 * hits) / (SAMPLES * SAMPLES));
    return [...sum.map((channel) => Math.round(channel / hits)), alpha];
  };
}

NodeFS.mkdirSync(outDir, { recursive: true });
for (const size of SIZES)
  NodeFS.writeFileSync(new URL(`icon-${size}.png`, outDir), png(size, pixel(size)));
