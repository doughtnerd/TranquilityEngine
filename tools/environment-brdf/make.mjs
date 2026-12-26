// The core frame's environment BRDF table (ADR 0827, task F5; `native/render/shaders/colour.wgsl`, group 3 binding 1):
// Babylon's own table, decoded once here from the RGBD-encoded PNG `@babylonjs/core` ships, exactly as Babylon decodes
// it on the GPU, and written as the committed data file the render core includes (`render_shader::colour::brdf`).
//
//   node tools/environment-brdf/make.mjs           write native/render/data/environment_brdf.bin and its sidecar
//   node tools/environment-brdf/make.mjs --check   recompute; exit 1 if the committed files differ (a Babylon upgrade)
//
// Babylon's path, step by step (files under node_modules/@babylonjs/core, version 9.32.0):
//  1. The data: `_environmentBRDFBase64Texture` (Misc/brdfTextureTools.js 4), a 256 × 256 RGBA PNG, 8 bits a channel.
//  2. Loaded with no mip maps, invertY false, bilinear (brdfTextureTools.js 32: `CreateFromBase64String(…, true,
//     false, BILINEAR_SAMPLINGMODE)`; Materials/Textures/texture.pure.js 827-828: format 5, RGBA, unsigned bytes), so
//     the texture's row 0 is the PNG's first (top) row; WebGPU decodes it with `createImageBitmap(…, { premultiplyAlpha:
//     "none", colorSpaceConversion: "none" })` (Misc/fileTools.pure.js 175 and 222; Engines/webgpuEngine.pure.js 644
//     `forceBitmapOverHTMLImageElement: true`): no premultiplication, no gamma or colour profile applied. Each channel
//     reads as byte / 255 (rgba8unorm, not an sRGB format). This script refuses a PNG with a colour chunk (gAMA, sRGB,
//     iCCP, cHRM) or not 8-bit RGBA, so the decoder's colour handling cannot differ from Babylon's.
//  3. Clamped in u and v (brdfTextureTools.js 41-42), marked RGBD (40) and expanded (45: Misc/rgbdTextureTools.js
//     `ExpandRGBDTexture`): to half floats (rgbdTextureTools.js 25, type 2) where they can be rendered and filtered,
//     invertY false again (36), by one full-screen pass of `rgbdDecode` (50, 68) into an RGBA (59: format 5) target of
//     the same size with no mips (53-60), scale (1, 1) (66), so every output texel samples its own input texel's centre:
//     bilinear gives the texel itself.
//  4. The decode (ShadersWGSL/rgbdDecode.fragment.js 9): `vec4f(fromRGBD(sample), 1.0)`; `fromRGBD` (ShadersWGSL/
//     ShadersInclude/helperFunctions.js 77) is `toLinearSpaceVec3(rgbd.rgb) / rgbd.a`, and `toLinearSpaceVec3` (34-40) is
//     `pow(color, vec3f(2.2))` (LinearEncodePowerApprox, 5) as the engine never turns on `useExactSrgbConversions`
//     (Engines/abstractEngine.pure.js 1194, false by default; nothing under src/ sets it). Alpha is 1.
//  5. No flip: Babylon draws a render target Y-flipped so that sampling it later meets WebGL's texture-space convention
//     (Engines/webgpuEngine.pure.js 2888-2892), so the expanded table sampled at (u, v) is the PNG sampled at (u, v):
//     row 0 (v = 0) the PNG's top row. The lit fragment reads it at (NdotV, perceptual roughness)
//     (ShadersWGSL/ShadersInclude/pbrBRDFFunctions.js 27), so row 0 is roughness 0 and column 0 NdotV 0.
//
// The output: 256 × 256 texels, 4 channels (r, g, b, a = 1), IEEE half floats little-endian, rows from v = 0, columns
// from u = 0: the bytes of an rgba16float texture of one level, written as they are (256 × 8 bytes a row). Each value is
// computed as a GPU's f32 would (each step rounded to f32) and rounded to half by round-to-nearest-even. The sidecar
// (environment_brdf.json) records the source, its version and licence, the shape and the output's SHA-256.
//
// Babylon.js is Apache-2.0 (THIRD_PARTY_NOTICES.md, "Render core"). The PNG is decoded with sharp, a dev dependency of
// the repository.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import { isMainModule } from "../isMainModule.mjs";

const ROOT = new URL("../../", import.meta.url);
/** The committed table and its sidecar. */
export const OUT_BIN = new URL("native/render/data/environment_brdf.bin", ROOT);
export const OUT_JSON = new URL("native/render/data/environment_brdf.json", ROOT);
const BABYLON = new URL("node_modules/@babylonjs/core/", ROOT);
/** The file and constant that hold the PNG. */
export const SOURCE_FILE = "Misc/brdfTextureTools.js";
const CONSTANT = "_environmentBRDFBase64Texture";
/** Babylon's `LinearEncodePowerApprox`. */
const LINEAR = 2.2;
export const SIZE = 256;
export const CHANNELS = 4;

/** The PNG's bytes, from the source text of `brdfTextureTools.js`. */
export function extractPng(source) {
  const match = new RegExp(`const ${CONSTANT} = "data:image/png;base64,([A-Za-z0-9+/=]+)"`).exec(source);
  if (!match) throw new Error(`${SOURCE_FILE}: no ${CONSTANT}`);
  return Buffer.from(match[1], "base64");
}

/** The PNG's chunk types and its header (width, height, bit depth, colour type). */
export function pngChunks(png) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (!signature.every((b, i) => png[i] === b)) throw new Error("not a PNG");
  const types = [];
  let header = null;
  for (let o = 8; o + 8 <= png.length; ) {
    const length = png.readUInt32BE(o);
    const type = png.toString("latin1", o + 4, o + 8);
    types.push(type);
    if (type === "IHDR") {
      header = {
        width: png.readUInt32BE(o + 8),
        height: png.readUInt32BE(o + 12),
        bitDepth: png[o + 16],
        colourType: png[o + 17],
      };
    }
    o += 12 + length;
  }
  return { types, header };
}

/** f32 rounding of a double (a GPU's arithmetic). */
const f32 = Math.fround;

/** The IEEE half nearest `value` (round to nearest, ties to even), as its 16 bits. Finite, non-negative inputs here. */
export function toHalf(value) {
  const buffer = new DataView(new ArrayBuffer(4));
  buffer.setFloat32(0, value);
  const bits = buffer.getUint32(0);
  const sign = (bits >>> 16) & 0x8000;
  const exponent = (bits >>> 23) & 0xff;
  let mantissa = bits & 0x7fffff;
  if (exponent === 0xff) return sign | 0x7c00 | (mantissa ? 0x200 : 0);
  let e = exponent - 127 + 15;
  if (e >= 0x1f) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    mantissa |= 0x800000;
    const shift = 14 - e;
    let half = mantissa >>> shift;
    const rest = mantissa & ((1 << shift) - 1);
    const halfway = 1 << (shift - 1);
    if (rest > halfway || (rest === halfway && half & 1)) half++;
    return sign | half;
  }
  let half = (e << 10) | (mantissa >>> 13);
  const rest = mantissa & 0x1fff;
  if (rest > 0x1000 || (rest === 0x1000 && half & 1)) half++;
  return sign | half;
}

/** The value of half bits `h`. */
export function fromHalf(h) {
  const sign = h & 0x8000 ? -1 : 1;
  const e = (h >>> 10) & 0x1f;
  const m = h & 0x3ff;
  if (e === 0) return sign * m * 2 ** -24;
  if (e === 0x1f) return m ? NaN : sign * Infinity;
  return sign * (1 + m / 1024) * 2 ** (e - 15);
}

/** One RGBD texel's decoded rgb (`fromRGBD` of the bytes read as unorm), each step in f32. */
export function decodeTexel(r, g, b, a) {
  const d = f32(a / 255);
  return [r, g, b].map((c) => f32(f32(Math.pow(f32(c / 255), LINEAR)) / d));
}

/** The RGBD bytes (4 a texel, rows top first) decoded to the table's half floats, little-endian, alpha 1. */
export function decodeRgbd(rgba, width, height) {
  const out = Buffer.alloc(width * height * CHANNELS * 2);
  const one = toHalf(1);
  for (let t = 0; t < width * height; t++) {
    const i = t * 4;
    if (rgba[i + 3] === 0) throw new Error(`texel ${t}: D is 0`);
    const rgb = decodeTexel(rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]);
    for (let c = 0; c < 3; c++) out.writeUInt16LE(toHalf(rgb[c]), t * 8 + c * 2);
    out.writeUInt16LE(one, t * 8 + 6);
  }
  return out;
}

/** The PNG decoded to RGBA bytes, after checking it is the 8-bit RGBA PNG with no colour chunk Babylon's path assumes. */
export async function decodePng(png) {
  const { types, header } = pngChunks(png);
  if (!header || header.bitDepth !== 8 || header.colourType !== 6) {
    throw new Error(`expected an 8-bit RGBA PNG: ${JSON.stringify(header)}`);
  }
  const colour = types.filter((t) => ["gAMA", "sRGB", "iCCP", "cHRM"].includes(t));
  if (colour.length) throw new Error(`the PNG has colour chunks Babylon ignores: ${colour.join(", ")}`);
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  if (info.width !== header.width || info.height !== header.height || info.channels !== 4) {
    throw new Error(`sharp gave ${JSON.stringify(info)}`);
  }
  return { rgba: data, width: info.width, height: info.height };
}

/** The table and its sidecar from the installed package. */
export async function makeTable() {
  const version = JSON.parse(readFileSync(new URL("package.json", BABYLON), "utf8")).version;
  const png = extractPng(readFileSync(new URL(SOURCE_FILE, BABYLON), "utf8"));
  const { rgba, width, height } = await decodePng(png);
  if (width !== SIZE || height !== SIZE) throw new Error(`expected ${SIZE} × ${SIZE}, got ${width} × ${height}`);
  const bin = decodeRgbd(rgba, width, height);
  const sidecar = {
    what: "Babylon.js's environment BRDF table (the scene's environmentBRDFTexture), decoded from RGBD as Babylon expands it",
    source: `@babylonjs/core ${SOURCE_FILE} (${CONSTANT})`,
    sourceVersion: version,
    sourcePngSha256: createHash("sha256").update(png).digest("hex"),
    licence: "Apache-2.0, copyright The Babylon.js contributors (THIRD_PARTY_NOTICES.md)",
    madeBy: "tools/environment-brdf/make.mjs",
    width,
    height,
    format: "rgba16float",
    channels: "r the split-sum scale, g the bias (MS: the directional albedo), b the sheen term, a 1",
    rows: "row 0 at v = 0 (roughness 0), column 0 at u = 0 (NdotV 0); half floats little-endian, no header",
    bytes: bin.length,
    sha256: createHash("sha256").update(bin).digest("hex"),
  };
  return { bin, json: `${JSON.stringify(sidecar, null, 2)}\n` };
}

/** Write the table, or with `--check` compare it with the committed files: the exit code. */
export async function main(args) {
  const { bin, json } = await makeTable();
  if (args.includes("--check")) {
    let same = true;
    // The sidecar is text: a checkout with core.autocrlf may hold it with CRLF endings.
    const text = (bytes) => Buffer.from(bytes.toString("utf8").replace(/\r\n/g, "\n"));
    for (const [url, bytes, read] of [
      [OUT_BIN, bin, (b) => b],
      [OUT_JSON, Buffer.from(json), text],
    ]) {
      let committed = null;
      try {
        committed = read(readFileSync(url));
      } catch {
        // missing: different
      }
      if (!committed || !committed.equals(bytes)) {
        console.error(`${fileURLToPath(url)} differs from what Babylon's installed package gives: run make.mjs`);
        same = false;
      }
    }
    if (same) console.log("environment BRDF table: matches the installed @babylonjs/core");
    return same ? 0 : 1;
  }
  writeFileSync(OUT_BIN, bin);
  writeFileSync(OUT_JSON, json);
  console.log(`wrote ${fileURLToPath(OUT_BIN)} (${bin.length} bytes) and its sidecar`);
  return 0;
}

if (isMainModule(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
