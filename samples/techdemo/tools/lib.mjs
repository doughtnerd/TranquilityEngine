// Helpers shared by the tech demo's asset tools (run by hand, never by the build): paths, downloads through plain
// `curl`, a small PNG writer (16-bit greyscale heightmaps, RGBA8 splat maps) and a seeded value noise.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

/** The sample folder (samples/techdemo/). */
export const SAMPLE = fileURLToPath(new URL("../", import.meta.url));
/** The repository root. */
export const REPO = fileURLToPath(new URL("../../../", import.meta.url));

/** `--name value` from the command line, or `fallback`. */
export function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : fallback;
}

/** Where downloads are kept between runs: `--src DIR`, else `$TECHDEMO_ASSETS`, else a folder in the system temp dir. */
export function sourceDir() {
  return arg("src", process.env.TECHDEMO_ASSETS ?? join(tmpdir(), "myco-techdemo-assets"));
}

/** Download `url` to `path` with plain curl (kept if already there). */
export function download(url, path) {
  if (existsSync(path) && statSync(path).size > 0) return path;
  mkdirSync(dirname(path), { recursive: true });
  console.log(`  download ${url}`);
  execFileSync("curl", ["-sSfL", "--retry", "3", "-o", path, url], { stdio: "inherit" });
  return path;
}

/** GET a JSON document with curl. */
export function fetchJson(url) {
  return JSON.parse(execFileSync("curl", ["-sSfL", "--retry", "3", url], { encoding: "utf8", maxBuffer: 64 << 20 }));
}

// --- PNG ------------------------------------------------------------------------------------------------------------

const CRC = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "ascii");
  Buffer.from(data).copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/**
 * A PNG file: `channels` 1 (grey) or 4 (RGBA), `depth` 8 or 16; `data` row-major samples (a Uint16Array at 16 bits).
 * Rows use the Up filter, which suits smooth heightmaps and splat maps.
 */
export function encodePng(width, height, channels, depth, data) {
  const bytesPerSample = depth / 8;
  const rowBytes = width * channels * bytesPerSample;
  const raw = Buffer.alloc((rowBytes + 1) * height);
  const row = Buffer.alloc(rowBytes);
  const prev = Buffer.alloc(rowBytes);
  for (let y = 0; y < height; y++) {
    for (let i = 0; i < width * channels; i++) {
      const v = data[y * width * channels + i];
      if (depth === 16) row.writeUInt16BE(v, i * 2);
      else row[i] = v;
    }
    const o = y * (rowBytes + 1);
    raw[o] = 2; // Up
    for (let i = 0; i < rowBytes; i++) raw[o + 1 + i] = (row[i] - prev[i]) & 0xff;
    row.copy(prev);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = depth;
  ihdr[9] = channels === 1 ? 0 : 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 9 })), chunk("IEND", Buffer.alloc(0))]);
}

// --- Noise ----------------------------------------------------------------------------------------------------------

/** A seeded 2D value noise in [-1, 1] and its fractal sum. */
export function valueNoise(seed) {
  const hash = (x, y) => {
    let h = (x * 374761393 + y * 668265263 + seed * 2147483647) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };
  const smooth = (t) => t * t * (3 - 2 * t);
  const noise = (x, y) => {
    const ix = Math.floor(x), iy = Math.floor(y);
    const fx = smooth(x - ix), fy = smooth(y - iy);
    const a = hash(ix, iy), b = hash(ix + 1, iy), c = hash(ix, iy + 1), d = hash(ix + 1, iy + 1);
    return (a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy) * 2 - 1;
  };
  const fbm = (x, y, octaves = 5) => {
    let sum = 0, amp = 0.5, f = 1, norm = 0;
    for (let o = 0; o < octaves; o++) {
      sum += amp * noise(x * f, y * f);
      norm += amp;
      amp *= 0.5;
      f *= 2.03;
    }
    return sum / norm;
  };
  return { noise, fbm };
}

export const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
export const lerp = (a, b, t) => a + (b - a) * t;
