// The reference harness's image-based light fixtures (task H8, milestone CM4; task LE's oracle): a grid of balls, metal
// by roughness, under an equirectangular map alone, turned about Y, with the map as the sky. A World has one Environment,
// so the two file formats are two fixtures of the same scene: environment3d reads the map from a Radiance .hdr,
// environmentexr3d from an OpenEXR .exr that holds the same texels (each RGBE value is a half float exactly).
//
// Every file under fixtures/environment3d/ and fixtures/environmentexr3d/ but their README.md is this script's:
//   node tools/render-core-frame/fixtures/environment3d.mjs
// writes them, `--check` compares them and exits 1 on a difference; environment3d.test.mjs reads both files back with
// Babylon's own readers and works out what the balls show.
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cameraNode, clamp01, command, deg, differencesOf, dot, filesOf, meshNode, noDefaultLights, node, outOfFrame, projectFile, r3, readScene } from "./lighting.mjs";

/** The two fixtures: the folder, and the map its Environment names. */
export const VARIANTS = Object.freeze({
  environment3d: { dir: fileURLToPath(new URL("environment3d/", import.meta.url)), map: "env/room.hdr" },
  environmentexr3d: { dir: fileURLToPath(new URL("environmentexr3d/", import.meta.url)), map: "env/room.exr" },
});

export const MAP = Object.freeze({ width: 192, height: 96 });
/** The Environment's turn about Y, in degrees: no multiple of 90, so a turn the wrong way is not the same picture. */
export const ROTATION = 70;
/** The balls: a row a metallic value (bottom first), a column a roughness. */
export const METALLIC = [0, 0.5, 1];
export const ROUGHNESS = [0, 0.2, 0.4, 0.7, 1];

/** The map's lamp: a round blob, 40 at its middle, so its reflection is far over 1 and its light is most of a side. */
export const LAMP = Object.freeze({ azimuth: 40, elevation: 35, radiance: 40, width: 9 });
/** The colours round the horizon, one every 90 degrees of azimuth (from the image's left edge). */
const WALLS = [[0.9, 0.35, 0.1], [0.15, 0.75, 0.2], [0.55, 0.2, 0.9], [0.9, 0.9, 0.85]];

/**
 * The map's linear radiance at `azimuth` (degrees from the image's left edge) and `elevation` (90 at its top row): a
 * blue sky, a brown floor, four coloured walls that fade into each other round the horizon, and the lamp. Smooth, so
 * reading the nearest texel (Babylon) and filtering them (the core, ruling R158) stay close.
 */
export function mapRadiance(azimuth, elevation) {
  const y = Math.sin(deg(elevation)), wall = Math.exp(-((elevation / 28) ** 2)), at = (((azimuth % 360) + 360) % 360) / 90;
  const a = WALLS[Math.floor(at) % 4], b = WALLS[(Math.floor(at) + 1) % 4], f = (1 - Math.cos(Math.PI * (at % 1))) / 2;
  const ends = y > 0 ? [0.25, 0.45, 0.9] : [0.12, 0.08, 0.05];
  const way = (az, el) => [Math.cos(deg(el)) * Math.sin(deg(az)), Math.sin(deg(el)), Math.cos(deg(el)) * Math.cos(deg(az))];
  const off = (Math.acos(clamp01(dot(way(azimuth, elevation), way(LAMP.azimuth, LAMP.elevation)))) * 180) / Math.PI;
  const lamp = LAMP.radiance * Math.exp(-((off / LAMP.width) ** 2));
  return [0, 1, 2].map((c) => ends[c] * (1 - wall) + (a[c] * (1 - f) + b[c] * f) * wall + lamp * [1, 0.92, 0.8][c]);
}

/** The map's texels as Radiance's RGBE bytes, rows top first. */
export function rgbe({ width, height } = MAP) {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0, i = 0; y < height; y++) {
    for (let x = 0; x < width; x++, i += 4) {
      const c = mapRadiance(((x + 0.5) / width) * 360, 90 - ((y + 0.5) / height) * 180), e = Math.floor(Math.log2(Math.max(...c))) + 1;
      for (let k = 0; k < 3; k++) out[i + k] = Math.min(255, Math.floor((c[k] * 256) / 2 ** e));
      out[i + 3] = e + 128;
    }
  }
  return out;
}

/** A Radiance .hdr file of `texels`: scan lines from the top, each channel of a line packed by runs. */
export function hdrFile(texels, { width, height } = MAP) {
  const parts = [Buffer.from(`#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`, "latin1")];
  for (let y = 0; y < height; y++) {
    parts.push(Buffer.from([2, 2, width >> 8, width & 255]));
    for (let c = 0; c < 4; c++) {
      const line = Array.from({ length: width }, (_, x) => texels[(y * width + x) * 4 + c]), out = [];
      for (let x = 0; x < width; ) {
        const run = (from) => { let n = 1; while (n < 127 && line[from + n] === line[from]) n++; return n; };
        let n = run(x);
        if (n >= 4) out.push(128 + n, line[x]);
        else {
          n = 0;
          while (n < 128 && x + n < width && run(x + n) < 4) n++;
          out.push(n, ...line.slice(x, x + n));
        }
        x += n;
      }
      parts.push(Buffer.from(out));
    }
  }
  return Buffer.concat(parts);
}

/** The half float of a value 11 bits hold (every RGBE texel is one): 0, or 2^-14 to 65504. */
export function half(v) {
  if (v === 0) return 0;
  const e = Math.floor(Math.log2(v)), m = (v / 2 ** e - 1) * 1024;
  if (e < -14 || e > 15 || m !== Math.round(m)) throw new Error(`${v} is no half float`);
  return ((e + 15) << 10) | m;
}

/** An OpenEXR file of the same texels: scan lines, half floats, channels B, G and R, uncompressed. */
export function exrFile(texels, { width, height } = MAP) {
  const text = (s) => Buffer.from(`${s}\0`, "latin1"), i32 = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((v, i) => b.writeInt32LE(v, 4 * i)); return b; };
  const f32 = (...n) => { const b = Buffer.alloc(4 * n.length); n.forEach((v, i) => b.writeFloatLE(v, 4 * i)); return b; };
  const attribute = (name, type, value) => Buffer.concat([text(name), text(type), i32(value.length), value]);
  const channel = (name) => Buffer.concat([text(name), i32(1, 0, 1, 1)]); // half; pLinear and its reserved bytes; sampling
  const box = i32(0, 0, width - 1, height - 1);
  const head = Buffer.concat([
    i32(20000630, 2),
    attribute("channels", "chlist", Buffer.concat([channel("B"), channel("G"), channel("R"), Buffer.from([0])])),
    attribute("compression", "compression", Buffer.from([0])),
    attribute("dataWindow", "box2i", box),
    attribute("displayWindow", "box2i", box),
    attribute("lineOrder", "lineOrder", Buffer.from([0])),
    attribute("pixelAspectRatio", "float", f32(1)),
    attribute("screenWindowCenter", "v2f", f32(0, 0)),
    attribute("screenWindowWidth", "float", f32(1)),
    Buffer.from([0]),
  ]);
  const line = width * 6, table = Buffer.alloc(8 * height), lines = [];
  for (let y = 0; y < height; y++) {
    table.writeBigUInt64LE(BigInt(head.length + table.length + y * (8 + line)), 8 * y);
    const out = Buffer.alloc(8 + line);
    out.writeInt32LE(y, 0);
    out.writeInt32LE(line, 4);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4, unit = 2 ** (texels[i + 3] - 136);
      [2, 1, 0].forEach((c, k) => out.writeUInt16LE(half(texels[i + c] * unit), 8 + (k * width + x) * 2));
    }
    lines.push(out);
  }
  return Buffer.concat([head, table, ...lines]);
}

/** The material of the ball at a row and a column. */
const ballMaterial = (m, r) => `ball-m${METALLIC[m] * 100}-r${ROUGHNESS[r] * 100}`;

export const files = (variant) => {
  const { map } = VARIANTS[variant], texels = rgbe();
  const balls = METALLIC.flatMap((_, m) => ROUGHNESS.map((_, r) => ({ name: ballMaterial(m, r), mesh: "sphere", material: ballMaterial(m, r), position: [r3(-2.3 + r * 1.15), r3(0.65 + m * 1.15), 0] })));
  return filesOf({
    project: projectFile(variant),
    nodes: [
      cameraNode(),
      noDefaultLights(),
      node("environment", [{ type: "engine.Environment", data: { map: `asset:${map}`, intensity: 1, skybox: true, skyboxIntensity: 1, skyboxBlur: 0, rotation: ROTATION } }]),
      ...balls.map(meshNode),
      meshNode({ name: "floor", mesh: "plane", material: "floor", position: [0, 0, 1.5], scale: [0.9, 1, 0.45] }),
    ],
    materials: Object.fromEntries([["floor", { color: "#a0a0a0", roughness: 1, metalness: 0 }], ...METALLIC.flatMap((metalness, m) => ROUGHNESS.map((roughness, r) => [ballMaterial(m, r), { color: "#d8b070", roughness, metalness }]))]),
    more: { [map]: map.endsWith(".hdr") ? hdrFile(texels) : exrFile(texels) },
  });
};

export const layoutProblems = (variant) => {
  const scene = readScene(files(variant));
  return outOfFrame(scene, scene.objects.filter((o) => o.shape === "sphere").map((o) => o.name));
};

export const differences = async (variant) => differencesOf(files(variant), VARIANTS[variant].dir);

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const name of Object.keys(VARIANTS)) process.exitCode ||= await command(name, { dir: VARIANTS[name].dir, files: () => files(name), problems: () => layoutProblems(name) }, process.argv.slice(2));
}
