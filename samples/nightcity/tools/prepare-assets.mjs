// Fetches and prepares the night city's third-party art. Run by hand, never by the build, before generate.mjs (its
// output is committed, so generate.mjs and the sample need no network):
//
//   node samples/nightcity/tools/prepare-assets.mjs [--src DIR]
//
// - ambientCG (CC0): an asphalt and a concrete set, 1K-JPG zips kept in --src (default: a folder in the system temp
//   dir), unzipped with `unzip`, resized to 1024² with sharp. The asphalt is made wet here: a seeded, tiling puddle
//   mask lowers its roughness to a mirror, darkens its colour and flattens its normal map in the puddles; the rest of
//   the street is damp (rougher than a puddle, smoother than dry asphalt). The concrete (sidewalks) is damp only.
// - Khronos glTF Sample Assets (CC BY 4.0): the Rigged Figure, copied from the tech demo (which fetched it), and the
//   tech demo's own walk and idle clips authored for it (generated, CC0).
// - The street's models (hifi.mjs): Poly Haven glTFs at 2k (CC0) and Khronos's Car Concept (CC BY 4.0), each in its own
//   folder under models/hifi/, unchanged; files already there are kept.
//
// When ambientCG can't be reached, it falls back to procedural asphalt and concrete (seeded noise) and says so.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, sep } from "node:path";
import sharp from "sharp";
import { HIFI } from "./hifi.mjs";
import { REPO, SAMPLE, tileNoise } from "./lib.mjs";

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
};
const SRC = arg("src", join(tmpdir(), "myco-nightcity-assets"));
const SIZE = 1024;
const OUT = join(SAMPLE, "textures");
mkdirSync(OUT, { recursive: true });

/** The ambientCG sets: road asphalt and sidewalk concrete. */
export const AMBIENTCG = [
  { id: "Asphalt026C", out: "asphalt_wet", puddles: true },
  { id: "Concrete034", out: "concrete_damp", puddles: false },
];

function fetchAmbientCg(id) {
  const dir = join(SRC, id);
  if (existsSync(dir) && readdirSync(dir).some((f) => f.endsWith("_Color.jpg"))) return dir;
  mkdirSync(dir, { recursive: true });
  const api = JSON.parse(execFileSync("curl", ["-sSfL", "--retry", "3", `https://ambientcg.com/api/v2/full_json?id=${id}&include=downloadData`], { encoding: "utf8" }));
  const zip = api.foundAssets[0].downloadFolders.default.downloadFiletypeCategories.zip.downloads.find((d) => d.attribute === "1K-JPG");
  const zipPath = join(SRC, `${id}_1K-JPG.zip`);
  if (!existsSync(zipPath) || statSync(zipPath).size === 0) execFileSync("curl", ["-sSfL", "--retry", "3", "-o", zipPath, zip.fullDownloadPath], { stdio: "inherit" });
  execFileSync("unzip", ["-oq", zipPath, "-d", dir], { stdio: "inherit" });
  return dir;
}

/** A tiling fractal noise over a SIZE² texture, [0, 1]. */
function fbm(seed, cells, octaves) {
  const layers = Array.from({ length: octaves }, (_, o) => tileNoise(seed + o * 101, cells << o));
  return (x, y) => {
    let sum = 0, amp = 0.5, norm = 0;
    for (let o = 0; o < octaves; o++) {
      const f = (cells << o) / SIZE;
      sum += amp * layers[o](x * f, y * f);
      norm += amp;
      amp *= 0.5;
    }
    return sum / norm;
  };
}
const smoothstep = (a, b, x) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

/** Colour, normal and roughness as raw RGB buffers: from the ambientCG zip, or procedural when there is none. */
async function sourceMaps(set) {
  try {
    const dir = fetchAmbientCg(set.id);
    const files = readdirSync(dir);
    const pick = (suffix) => files.find((f) => f.endsWith(`_${suffix}.jpg`));
    const fit = (file) => sharp(join(dir, file)).resize(SIZE, SIZE, { fit: "fill" }).removeAlpha();
    return {
      source: "ambientCG",
      color: await fit(pick("Color")).raw().toBuffer(),
      normal: await fit(pick("NormalGL")).raw().toBuffer(),
      rough: await fit(pick("Roughness")).greyscale().raw().toBuffer(),
    };
  } catch (e) {
    console.warn(`  ${set.id}: ambientCG unreachable (${e.message.split("\n")[0]}); procedural fallback`);
    const n = fbm(set.puddles ? 11 : 23, 32, 5);
    const color = Buffer.alloc(SIZE * SIZE * 3), normal = Buffer.alloc(SIZE * SIZE * 3), rough = Buffer.alloc(SIZE * SIZE);
    for (let y = 0; y < SIZE; y++)
      for (let x = 0; x < SIZE; x++) {
        const i = y * SIZE + x, v = n(x, y);
        const g = set.puddles ? 40 + 50 * v : 110 + 60 * v;
        color[i * 3] = g, color[i * 3 + 1] = g, color[i * 3 + 2] = g * 1.02;
        const dx = n(x + 1, y) - n(x - 1, y), dy = n(x, y + 1) - n(x, y - 1);
        normal[i * 3] = 128 - dx * 400, normal[i * 3 + 1] = 128 + dy * 400, normal[i * 3 + 2] = 250;
        rough[i] = 200 + 40 * v;
      }
    return { source: "procedural", color, normal, rough };
  }
}

async function prepareSurface(set) {
  const maps = await sourceMaps(set);
  const puddle = set.puddles ? fbm(77, 4, 4) : null;
  const color = Buffer.alloc(SIZE * SIZE * 3), normal = Buffer.alloc(SIZE * SIZE * 3), arm = Buffer.alloc(SIZE * SIZE * 3);
  for (let y = 0; y < SIZE; y++)
    for (let x = 0; x < SIZE; x++) {
      const i = y * SIZE + x;
      // Puddles: where the low-frequency noise is high; a soft rim of wet darkening round them.
      const m = puddle ? smoothstep(0.56, 0.6, puddle(x, y)) : 0;
      const rim = puddle ? smoothstep(0.5, 0.58, puddle(x, y)) : 0;
      const damp = set.puddles ? 0.55 : 0.75; // roughness scale of the damp surface
      const darken = (1 - 0.25 * rim) * (1 - 0.25 * m) * (set.puddles ? 0.85 : 0.9);
      for (let k = 0; k < 3; k++) color[i * 3 + k] = Math.round(maps.color[i * 3 + k] * darken);
      // Flatten the normal in a puddle (still water), keep it outside.
      normal[i * 3] = Math.round(maps.normal[i * 3] * (1 - m) + 128 * m);
      normal[i * 3 + 1] = Math.round(maps.normal[i * 3 + 1] * (1 - m) + 128 * m);
      normal[i * 3 + 2] = Math.round(maps.normal[i * 3 + 2] * (1 - m) + 255 * m);
      arm[i * 3] = 255; // occlusion
      arm[i * 3 + 1] = Math.round(maps.rough[i] * damp * (1 - m) + 8 * m); // roughness: a puddle is a mirror
      arm[i * 3 + 2] = 0; // metalness
    }
  const raw = (buf) => sharp(buf, { raw: { width: SIZE, height: SIZE, channels: 3 } });
  await raw(color).jpeg({ quality: 82, mozjpeg: true }).toFile(join(OUT, `${set.out}_color.jpg`));
  await raw(normal).jpeg({ quality: 88, mozjpeg: true }).toFile(join(OUT, `${set.out}_normal.jpg`));
  await raw(arm).jpeg({ quality: 88, mozjpeg: true }).toFile(join(OUT, `${set.out}_arm.jpg`));
  console.log(`  textures/${set.out}_{color,normal,arm}.jpg (${maps.source})`);
  return maps.source;
}

const sources = {};
for (const set of AMBIENTCG) sources[set.id] = await prepareSurface(set);

// The crowd: the tech demo's Rigged Figure and its walk and idle clips.
const TECHDEMO = join(REPO, "samples", "techdemo");
for (const [from, to] of [
  ["models/RiggedFigure.glb", "models/RiggedFigure.glb"],
  ["models/RiggedFigure.glb.meta.json", "models/RiggedFigure.glb.meta.json"],
  ["clips/townsfolk_walk.anim.json", "clips/walk.anim.json"],
  ["clips/townsfolk_idle.anim.json", "clips/idle.anim.json"],
]) {
  mkdirSync(join(SAMPLE, to, ".."), { recursive: true });
  copyFileSync(join(TECHDEMO, from), join(SAMPLE, to));
  console.log(`  ${to} (from samples/techdemo/${from})`);
}
console.log(JSON.stringify(sources));
