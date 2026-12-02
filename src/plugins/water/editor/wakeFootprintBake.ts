// "Bake footprint" on a WaterWake (ADR 0665): the meshes on the wake's node and under it, projected straight down in
// the node's frame (without its yaw) into a grayscale PNG beside the scene, which an artist may then paint over. It
// returns the image's placement (size, offset) and the hull's depth, which the section writes into the WaterWake's
// fields in one undo step.
import type { GameObject } from "../../../engine/core/GameObject";
import type { World } from "../../../engine/core/World";
import { MeshRenderer } from "../../../engine/render/components";
import { bakeFootprintImage, type FootprintImage, type FootprintMesh } from "../../../engine/render/water/footprintBake";
import { normalizeAssetPath } from "../../../engine/scene/Assets";
import { meshesIfLoaded } from "../../../engine/scene/models";

/** What the bake needs of the open project. */
export interface FootprintProject {
  readonly canSave: boolean;
  readonly name: string;
  writeBinary(path: string, bytes: Uint8Array): Promise<void>;
}

/**
 * The meshes on `node` and under it, each with the matrix into `node`'s frame without its yaw (x across, y up, z along
 * its forward, origin at the node). Null while one is still loading.
 */
export function footprintMeshes(world: World, node: GameObject): FootprintMesh[] | null {
  const e = node.entity, m = world.worldMatrix(e), o = e * 16;
  const fx = m[o + 8]!, fz = m[o + 10]!, len = Math.hypot(fx, fz);
  const [hx, hz] = len > 1e-6 ? [fx / len, fz / len] : [0, 1];
  const px = m[o + 12]!, py = m[o + 13]!, pz = m[o + 14]!;
  const out: FootprintMesh[] = [];
  const visit = (n: GameObject): boolean => {
    const renderer = n.transform ? n.getBehavior(MeshRenderer) : null;
    if (renderer?.isActiveAndEnabled && renderer.mesh) {
      const found = meshesIfLoaded(renderer.mesh);
      if (!found) return false;
      const w = world.worldMatrix(n.entity), q = n.entity * 16;
      // World, less the node's position, turned back by its yaw: x' = x·hz − z·hx, z' = x·hx + z·hz.
      const rel = new Float64Array(16);
      for (let c = 0; c < 4; c++) {
        const t = c === 3 ? 1 : 0;
        const x = w[q + c * 4]! - t * px, y = w[q + c * 4 + 1]! - t * py, z = w[q + c * 4 + 2]! - t * pz;
        rel[c * 4] = x * hz - z * hx;
        rel[c * 4 + 1] = y;
        rel[c * 4 + 2] = x * hx + z * hz;
        rel[c * 4 + 3] = w[q + c * 4 + 3]!;
      }
      for (const mesh of found) out.push({ positions: mesh.data.positions, indices: mesh.data.indices, matrix: rel });
    }
    for (const child of n.children) if (!visit(child)) return false;
    return true;
  };
  return visit(node) ? out : null;
}

const safe = (s: string) => s.replace(/[\\/:*?"<>|#]+/g, "-").trim() || "wake";
const sceneStem = (scenePath: string) => scenePath.replace(/\.(scene|prefab)\.json$/i, "").replace(/\.[^./]*$/, "");

/** Where the footprint goes: the wake's current footprint when it's a PNG, else `<scene>.water/<node>.footprint.png`. */
export function footprintPath(scenePath: string, node: GameObject, current: unknown): string {
  const named = typeof current === "string" ? normalizeAssetPath(current).split("#")[0]! : "";
  if (/\.png$/i.test(named)) return named;
  return `${sceneStem(scenePath)}.water/${safe(node.id || node.name)}.footprint.png`;
}

/** The image as an 8-bit grayscale PNG (opaque), through an OffscreenCanvas. */
export async function encodeFootprintPng(img: FootprintImage): Promise<Uint8Array> {
  const canvas = new OffscreenCanvas(img.width, img.height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("this browser can't draw on an OffscreenCanvas");
  const data = ctx.createImageData(img.width, img.height);
  for (let k = 0; k < img.pixels.length; k++) {
    const v = Math.round(Math.min(1, Math.max(0, img.pixels[k]!)) * 255);
    data.data.set([v, v, v, 255], k * 4);
  }
  ctx.putImageData(data, 0, 0);
  const blob = await canvas.convertToBlob({ type: "image/png" });
  return new Uint8Array(await blob.arrayBuffer());
}

export interface WakeFootprintBake {
  /** The file written, its asset reference, and the image. */
  readonly path: string;
  readonly ref: string;
  readonly image: FootprintImage;
}

/** Bakes `node`'s footprint and writes it into `project`; the caller sets the WaterWake's fields from the result. */
export async function bakeWakeFootprint(options: { project: FootprintProject; scenePath: string; world: World; node: GameObject; current: unknown }): Promise<WakeFootprintBake> {
  const { project, node } = options;
  if (!project.canSave) throw new Error(`${project.name} is read-only: open a project folder to bake.`);
  const meshes = footprintMeshes(options.world, node);
  if (!meshes) throw new Error("its meshes are still loading: try again in a moment.");
  if (!meshes.length) throw new Error("there are no meshes on it or under it to bake.");
  const image = bakeFootprintImage(meshes);
  if (!image) throw new Error("none of its meshes reach below the node's origin (the waterline).");
  const path = footprintPath(options.scenePath, node, options.current);
  await project.writeBinary(path, await encodeFootprintPng(image));
  return { path, ref: `asset:${path}`, image };
}
