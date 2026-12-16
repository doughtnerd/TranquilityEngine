/**
 * A model's baked impostor (ADR 0770 §3–4), attached as it loads: `<model>.impostor.json` beside the model says where
 * the card sits and how its atlases are laid out; the atlases are `<model>.impostor.color.png` and `.normal.png`. The
 * impostor goes on every mesh's LOD data (`ModelLods.impostor`), a mesh without generated levels getting LOD0 as its
 * only mesh level, so the impostor is the level after the last. Renderer-neutral: the card is a `ModelMesh`.
 */
import { Assets } from "../scene/Assets";
import type { ImportSettings } from "../scene/importSettings";
import type { ModelData, ModelMesh } from "../scene/models";
import { IMPOSTOR_SUFFIX, impostorColorPath, impostorNormalPath, type Bounds6, type ImpostorDescription, type ImpostorSettings, type ModelImpostor, type ModelLods } from "../scene/lod/types";

/**
 * The card for a sphere: four corners whose UVs say which corner (the material turns it to the camera) at the sphere's
 * facing quad, and two vertices no triangle uses, in front of and behind the centre, so its bounds are the sphere's box.
 */
export function impostorCard(center: readonly [number, number, number], radius: number): ModelMesh {
  const [x, y, z] = center;
  const r = radius;
  const positions = new Float32Array([x - r, y - r, z, x + r, y - r, z, x + r, y + r, z, x - r, y + r, z, x, y, z - r, x, y, z + r]);
  const normals = new Float32Array([0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1]);
  const uvs = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 0.5, 0.5, 0.5, 0.5]);
  // One side: the impostor material draws both (it turns the card to the camera anyway).
  const indices = new Uint32Array([0, 1, 2, 0, 2, 3]);
  return { name: "Impostor", data: { positions, normals, uvs, indices, groups: [] }, surfaces: [] };
}

/** Whether a description was baked with `settings`. */
export function impostorMatches(description: ImpostorDescription, settings: ImpostorSettings): boolean {
  return description.layout === settings.layout && description.frames === settings.frames && description.resolution === settings.resolution;
}

/** A description read from JSON, or null when it isn't one. */
export function parseImpostorDescription(raw: unknown): ImpostorDescription | null {
  if (typeof raw !== "object" || raw === null) return null;
  const o = raw as Record<string, unknown>;
  const num = (v: unknown) => typeof v === "number" && Number.isFinite(v);
  const c = o.center;
  if ((o.layout !== "sphere" && o.layout !== "hemisphere") || !num(o.frames) || !num(o.resolution) || !num(o.radius) || !(Array.isArray(c) && c.length === 3 && c.every(num))) return null;
  return {
    layout: o.layout,
    frames: o.frames as number,
    resolution: o.resolution as number,
    center: [c[0], c[1], c[2]],
    radius: o.radius as number,
    roughness: num(o.roughness) ? (o.roughness as number) : 0.8,
    metallic: num(o.metallic) ? (o.metallic as number) : 0,
    key: typeof o.key === "string" ? o.key : "",
  };
}

/** The impostor of `model` from its description. */
export function modelImpostor(model: string, description: ImpostorDescription, level: number): ModelImpostor {
  return { ...description, color: impostorColorPath(model), normal: impostorNormalPath(model), card: impostorCard(description.center, description.radius), level };
}

/** `mesh` with `impostor` as its last level (LOD0 its only mesh level when it has no generated ones). */
export function meshWithImpostor(mesh: ModelMesh, impostor: ModelImpostor): ModelMesh {
  const out = { ...mesh } as { -readonly [K in keyof ModelMesh]: ModelMesh[K] };
  const lods: ModelLods = mesh.lods
    ? { ...mesh.lods, impostor }
    : { levels: [{ mesh: out, error: 0, drawError: 0, triangles: mesh.data.indices.length / 3 }], occluder: null, bounds: boundsOf(mesh.data.positions), pixelError: 1, impostor };
  // A level-0 entry that is the mesh itself must be this copy, which carries the new LOD data.
  out.lods = mesh.lods ? { ...lods, levels: [{ ...lods.levels[0], mesh: out }, ...lods.levels.slice(1)] } : lods;
  return out;
}

function boundsOf(p: Float32Array): Bounds6 {
  const b = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      b[k] = Math.min(b[k], p[i + k]);
      b[k + 3] = Math.max(b[k + 3], p[i + k]);
    }
  }
  return b.length && Number.isFinite(b[0]) ? (b as unknown as Bounds6) : [0, 0, 0, 0, 0, 0];
}

/**
 * `data` with its baked impostor when its settings ask for one (ADR 0770 §3): read from `<model>.impostor.json`; one
 * that is missing, unreadable or baked with other settings leaves the model without it, saying so once.
 */
export async function withImpostor(path: string, data: ModelData, settings: ImportSettings, fetchBytes: (url: string) => Promise<ArrayBuffer>, warn: (message: string) => void): Promise<ModelData> {
  const wanted = settings.impostor;
  if (!wanted || !data.meshes.length) return data;
  const jsonPath = path + IMPOSTOR_SUFFIX;
  if (!Assets.has(jsonPath)) {
    warn(`${path} asks for an impostor that hasn't been baked; bake it in the model's import settings. It draws without one.`);
    return data;
  }
  let description: ImpostorDescription | null = null;
  try {
    description = parseImpostorDescription(JSON.parse(new TextDecoder().decode(await fetchBytes(Assets.url(jsonPath)))));
  } catch {
    description = null;
  }
  if (!description) {
    warn(`Couldn't read ${jsonPath}; ${path} draws without an impostor.`);
    return data;
  }
  if (!impostorMatches(description, wanted)) {
    warn(`${path}'s impostor was baked with other settings; bake it again in the model's import settings. It draws without one.`);
    return data;
  }
  const level = data.meshes.reduce((n, m) => Math.max(n, m.lods?.levels.length ?? 1), 1);
  const impostor = modelImpostor(path, description, level);
  return { ...data, meshes: data.meshes.map((m) => (m.data.indices.length < 3 ? m : meshWithImpostor(m, impostor))) };
}
