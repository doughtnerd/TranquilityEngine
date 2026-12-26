// The reference harness (task F6): its pictures. A PNG encoder (8-bit RGBA, no filter, zlib from Node) and the
// difference image of two decoded targets, so the report needs no image package. Pure.
import { deflateSync } from "node:zlib";

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

/** The CRC-32 PNG's chunks carry (ISO 3309, as zlib's `crc32`). */
export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** A PNG file's bytes for `rgba` (width × height × 4 bytes, rows top first). */
export function encodePng(width, height, rgba) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) throw new Error(`a PNG is at least 1x1 pixels, not ${width}x${height}`);
  if (rgba.length !== width * height * 4) throw new Error(`${rgba.length} bytes are not ${width} x ${height} RGBA pixels`);
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // filter: none
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // bits a channel
  header[9] = 6; // RGBA
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", new Uint8Array(0))]);
}

/**
 * The difference image of two decoded images of one target (lib.mjs `decodeTexels`' shape, same size): each texel's
 * largest difference over its channels (non-finite against finite counts as the most), as grey from black (equal) to
 * white (the largest difference in the image), red where it is over `tolerance`. RGBA bytes; `{ width, height, rgba }`.
 */
export function diffImage(a, b, tolerance) {
  if (a.width !== b.width || a.height !== b.height || a.channels !== b.channels) throw new Error(`a ${a.width}x${a.height}x${a.channels} image and a ${b.width}x${b.height}x${b.channels} one have no difference image`);
  const n = a.width * a.height, c = a.channels;
  const worst = new Float64Array(n);
  let top = 0;
  for (let t = 0; t < n; t++) {
    let w = 0;
    for (let k = 0; k < c; k++) {
      const x = a.data[t * c + k], y = b.data[t * c + k];
      const d = Number.isFinite(x) && Number.isFinite(y) ? Math.abs(x - y) : Object.is(x, y) || (Number.isNaN(x) && Number.isNaN(y)) ? 0 : Infinity;
      if (d > w) w = d;
    }
    worst[t] = w;
    if (Number.isFinite(w) && w > top) top = w;
  }
  const rgba = new Uint8Array(n * 4);
  for (let t = 0; t < n; t++) {
    const w = worst[t];
    const grey = w === Infinity ? 255 : top > 0 ? Math.round((255 * w) / top) : 0;
    const over = w > tolerance;
    rgba[t * 4] = over ? 255 : grey;
    rgba[t * 4 + 1] = over ? Math.round(grey * 0.35) : grey;
    rgba[t * 4 + 2] = over ? Math.round(grey * 0.35) : grey;
    rgba[t * 4 + 3] = 255;
  }
  return { width: a.width, height: a.height, rgba };
}
