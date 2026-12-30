/**
 * @internal An Environment's map from its asset path to what the core takes ({@link LightImage}; task D13a), every kind
 * today's engine takes (`babylon/environmentRig.ts`, `environmentKind`; ADR 0053, 0113): a Radiance or OpenEXR panorama,
 * a PNG or JPEG one, a filtered `.env` or `.dds` cube, and the six images of a `*.cubemap.json`. No Babylon, and no code
 * loaded for a format when a map is of it.
 *
 * A PNG or JPEG is light by the sRGB curve (ruling R131; Babylon raises to 2.2), and its transparency is ignored. The
 * six images are filtered by GGX as every map is (ruling R164).
 */
import { srgbToLinear } from "../../../core/colorSpace";
import { Assets, fetchAssetBytes } from "../../../scene/Assets";
import { parseCubemap, type CubeFace } from "../../../sky/cubemapFormat";
import { isSkyPath } from "../../../sky/skyFormat";
import type { DecodedImage } from "../frame/materialTextures";
import { readDds, readEnv } from "./cubeFiles";
import { FACE_SIDE, LightRows, panorama, panoramaRows, type LightImage } from "./lightImage";
import { readOpenExr } from "./openExr";
import { readRadianceHdr } from "./radianceHdr";

/** Decodes an image asset to 8 bits a channel, rows bottom first (`frame/materialTextures.ts`' `decodeOnPage`). */
export type EnvironmentImageDecoder = (path: string) => Promise<DecodedImage>;

/** What an Environment's map is, by its file's name; null: a file no map is read from. */
export type EnvironmentMapKind = "hdr" | "exr" | "ldr" | "env" | "dds" | "faces" | "sky";

export function environmentMapKind(path: string): EnvironmentMapKind | null {
  if (isSkyPath(path)) return "sky";
  const p = path.split(/[?#]/)[0]!.toLowerCase();
  if (p.endsWith(".cubemap.json")) return "faces";
  if (/\.(png|jpe?g)$/.test(p)) return "ldr";
  return (/\.(hdr|exr|env|dds)$/.exec(p)?.[1] as EnvironmentMapKind | undefined) ?? null;
}

/** The core's order of a cube's faces: +X, -X, +Y, -Y, +Z, -Z. */
const FACES: readonly CubeFace[] = ["px", "nx", "py", "ny", "pz", "nz"];

const LINEAR = Float64Array.from({ length: 256 }, (_, v) => srgbToLinear(v / 255));

/** An sRGB image's rows, which come bottom first, given to `rows` top first. */
function pushImage(image: DecodedImage, rows: LightRows): LightRows {
  const { width, height, data } = image, row = new Float64Array(width * 3);
  for (let y = height - 1; y >= 0; y--) {
    for (let x = 0, i = y * width * 4, o = 0; x < width; x++, i += 4, o += 3) {
      row[o] = LINEAR[data[i]!]!;
      row[o + 1] = LINEAR[data[i + 1]!]!;
      row[o + 2] = LINEAR[data[i + 2]!]!;
    }
    rows.push(row);
  }
  return rows;
}

async function readFaces(path: string, decode: EnvironmentImageDecoder): Promise<LightImage> {
  const files = parseCubemap(Assets.json(path), path);
  const images = await Promise.all(FACES.map((face) => decode(files[face])));
  const side = images[0]!.width;
  for (let i = 0; i < 6; i++) {
    const { width, height } = images[i]!;
    if (width !== side || height !== side) throw new Error(`its images are not six squares of one size (${files[FACES[i]!]} is ${width} × ${height}, ${files.px} ${side} wide)`);
  }
  const rows = images.map((image) => pushImage(image, new LightRows(side, side, FACE_SIDE, FACE_SIDE)));
  return { width: rows[0]!.width, height: rows[0]!.height, levels: [rows.map((r) => r.finish())] };
}

/** The files the map at `path` is read from: its own, and a cubemap asset's six images (none while it can't be read). */
export function environmentMapFiles(path: string): readonly string[] {
  if (environmentMapKind(path) !== "faces") return [path];
  try {
    const files = parseCubemap(Assets.json(path), path);
    return [path, ...FACES.map((face) => files[face])];
  } catch {
    return [path];
  }
}

/** Reads the project's map at `path`; rejects with why when it can't. */
export async function readEnvironmentMap(path: string, decode: EnvironmentImageDecoder): Promise<LightImage> {
  const kind = environmentMapKind(path);
  if (kind === "faces") return readFaces(path, decode);
  if (kind === "ldr") {
    const image = await decode(path);
    return panorama(pushImage(image, panoramaRows(image.width, image.height)));
  }
  const bytes = await fetchAssetBytes(Assets.url(path));
  switch (kind) {
    case "hdr":
      return readRadianceHdr(bytes);
    case "exr":
      return readOpenExr(bytes);
    case "env":
      return readEnv(bytes);
    case "dds":
      return readDds(bytes);
    default:
      throw new Error("it isn't an image of an environment");
  }
}
