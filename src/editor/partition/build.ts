/**
 * The partition build (ADR 0786 §1.2, §1.3, §1.8; wave 2, T12): cuts a scene into the cells of its `partition` settings
 * and writes what the player streams: `partition.json` (the manifest), `cells.mycocells` (every cell's entry, one
 * archive) and `persistent.scene.json` (the scene without what went into cells: the part that loads with the scene).
 * It reads the resolved scene (prefab instances expanded, overrides applied: `scene/resolvedScene.ts`), gathers each
 * node's facts (world matrix, bounds, references, what a static row can't carry), lets the classifier decide
 * (`scene/partition/classify.ts`), then writes each cell's rows and sections (`cellFile.ts`, `cellSections.ts`).
 *
 * The same module runs in the editor (Build, the cache under `.myco/partition/<hash>/`) and headless
 * (`tools/partition.mjs`, `npm run partition`), so the two agree by construction. It never instantiates the scene.
 * Internal: not public API.
 */
import { fnv1aUtf16, fnv1aWord, hex32 } from "../../engine/core/hash";
import { formatJson } from "../../engine/core/jsonText";
import { Mat4 } from "../../engine/core/math";
import { loadMeshes } from "../../engine/scene/models";
import { Assets } from "../../engine/scene/Assets";
import { normalizeAssetPath } from "../../engine/scene/assetPath";
import { fieldNodeRefs } from "../../engine/scene/nodeReferences";
import type { ResolvedNode, ResolvedScene } from "../../engine/scene/resolvedScene";
import { CURRENT_FORMAT_VERSION, rotationFromFile, SCENE_FORMAT, type NodeEntry, type SceneFile } from "../../engine/scene/SceneLoader";
import { classifyScene, type Classification, type ClassifyNode, type PartitionProblem } from "../../engine/scene/partition/classify";
import { COLLIDER_FLAGS, COLLIDER_ROW, DRAW_FLAGS, DRAW_ROW, NO_INDEX, OCCLUSION_ROLES, writeCellArchive, writeCellEntry, type CellSection, type LayerRun } from "../../engine/scene/partition/cellFile";
import type { CellActorGroup, CellActorsSection, CellLodGroup, CellShape, CellShapesSection, CellStaticEntry, CellStaticsSection } from "../../engine/scene/partition/cellSections";
import { cellKeyText, cellLevel, cellX, cellZ, cellY, levelCellSize } from "../../engine/scene/partition/grid";
import { PARTITION_FORMAT, type Bounds6, type CellKey, type CellRecord, type PartitionManifest, type PartitionSettings, type StreamingMode } from "../../engine/scene/partition/types";

/** The build's own version: part of the hash, so a new build rebuilds every cache. */
export const PARTITION_BUILD_VERSION = 1;

// The build's file names and folders are the player's too (`scene/partition/files.ts`).
export { PARTITION_FILES, partitionCacheFolder, partitionFolderOf } from "../../engine/scene/partition/files";
import { PARTITION_FILES } from "../../engine/scene/partition/files";

/** What the build reads. */
export interface PartitionBuildInput {
  readonly scenePath: string;
  readonly scene: ResolvedScene;
  readonly settings: PartitionSettings;
  /** A mesh reference's bounds in its own space (`builtin:` or a model's `asset:` reference), or null when unknown. Default: `modelMeshBounds`. */
  readonly meshBounds?: (mesh: string) => Promise<Bounds6 | null>;
  /** The project's script sources: a node whose name one of them looks up (`find("Lamp 12")`) is an actor. */
  readonly scripts?: readonly string[];
  /** Deflate cell entries (default true). */
  readonly deflate?: boolean;
}

/** One line of the build's report (§1.8: problems, and what went static). */
export interface PartitionReportLine {
  readonly node: string;
  readonly name: string;
  readonly message: string;
}

/**
 * A static mesh that went into a cell's rows, as the HLOD build reads it (`hlodBuild.ts`): its mesh reference, the
 * material each of its surfaces draws (a material asset, or "" for the model's own), and its world matrix. Members of an
 * LOD group count at their first level only.
 */
export interface PartitionStaticMesh {
  readonly mesh: string;
  /** Per surface slot: a material asset reference, or "" (the model's own material). Shorter than the surfaces: "" after. */
  readonly materials: readonly string[];
  /** Column-major 4 × 4, world space, double precision. */
  readonly matrix: Float64Array;
}

/** What the build made. */
export interface PartitionBuild {
  readonly manifest: PartitionManifest;
  /** `cells.mycocells`. */
  readonly archive: Uint8Array;
  /** `hlod.mycocells` once HLODs are built into it (`hlodBuild.ts`'s `withHlods`), else absent. */
  readonly hlodArchive?: Uint8Array;
  /** Each cell's static meshes (index for index with `manifest.cells`), for the HLOD build. */
  readonly staticMeshes: readonly (readonly PartitionStaticMesh[])[];
  /** The scene without its cells' content. */
  readonly persistent: SceneFile;
  readonly classification: Classification;
  readonly report: {
    readonly problems: readonly PartitionReportLine[];
    /** Nodes that became static rows (a script's `find` can't reach them at run time). */
    readonly staticNodes: readonly string[];
    readonly cells: number;
    readonly drawRows: number;
    readonly colliderRows: number;
    readonly actorNodes: number;
    readonly persistentNodes: number;
  };
}

// --- hashing --------------------------------------------------------------------------------------------------------

/** A 64-bit FNV-1a of `text` as 16 hex digits (two 32-bit lanes with different seeds; not cryptographic). */
export function textHash(text: string): string {
  // The first lane is FNV-1a over UTF-16 code units; the second, differently seeded, mixes its high bits back in.
  let b = 0x01000193 ^ 0x5bd1e995;
  for (let i = 0; i < text.length; i++) b = fnv1aWord(b, text.charCodeAt(i)) ^ (b >>> 15);
  return hex32(fnv1aUtf16(text)) + hex32(b);
}

/**
 * The hash a build is of (§1.3: the cache is rebuilt when the scene, a prefab it uses, the settings, the HLOD
 * description or the scripts change): every file the resolved scene read, the settings, the HLOD description the settings
 * name (as `Assets` holds it), the scripts and the build's version.
 */
export function partitionHash(scene: ResolvedScene, settings: PartitionSettings, scripts: readonly string[] = []): string {
  const hlod = settings.hlod ? normalizeAssetPath(settings.hlod) : null;
  const description = hlod && Assets.has(hlod) ? JSON.stringify(Assets.json(hlod)) : "";
  const parts = [`v${PARTITION_BUILD_VERSION}`, JSON.stringify(settings), description, ...scene.files.map((f) => `${f}\n${JSON.stringify(scene.raw.get(f) ?? null)}`), ...scripts];
  return textHash(parts.join("\u0000"));
}

/** Whether a build on disk is of this scene as it is now. */
export function partitionStale(manifest: Pick<PartitionManifest, "sceneHash"> | null, hash: string): boolean {
  return !manifest || manifest.sceneHash !== hash;
}

// --- per-node facts ---------------------------------------------------------------------------------------------------

/** A mesh reference's bounds in its own space, from its model's vertices (built-in meshes too). */
export async function modelMeshBounds(mesh: string): Promise<Bounds6 | null> {
  const meshes = await loadMeshes(mesh).catch(() => []);
  let b: number[] | null = null;
  for (const m of meshes) {
    const p = m.data.positions;
    for (let i = 0; i + 2 < p.length; i += 3) {
      if (!b) b = [p[i]!, p[i + 1]!, p[i + 2]!, p[i]!, p[i + 1]!, p[i + 2]!];
      for (let k = 0; k < 3; k++) {
        b[k] = Math.min(b[k]!, p[i + k]!);
        b[k + 3] = Math.max(b[k + 3]!, p[i + k]!);
      }
    }
  }
  return b ? (b as unknown as Bounds6) : null;
}

type Data = Readonly<Record<string, unknown>>;
const isObject = (v: unknown): v is Data => !!v && typeof v === "object" && !Array.isArray(v);
const dataOf = (c: { data?: unknown }): Data => (isObject(c.data) ? c.data : {});
const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);
const vec3 = (v: unknown, fallback: readonly [number, number, number]): [number, number, number] =>
  Array.isArray(v) && v.length >= 3 && v.every((x) => typeof x === "number") ? [v[0], v[1], v[2]] : [...fallback];

/** A box in a node's space through its world matrix `m` (centre and extents, Arvo 1990). */
function worldBox(m: Float64Array, o: number, b: Bounds6): Bounds6 {
  const cx = (b[0] + b[3]) / 2, cy = (b[1] + b[4]) / 2, cz = (b[2] + b[5]) / 2;
  const ex = (b[3] - b[0]) / 2, ey = (b[4] - b[1]) / 2, ez = (b[5] - b[2]) / 2;
  const out: number[] = [];
  for (let r = 0; r < 3; r++) {
    const c = m[o + r]! * cx + m[o + 4 + r]! * cy + m[o + 8 + r]! * cz + m[o + 12 + r]!;
    const e = Math.abs(m[o + r]!) * ex + Math.abs(m[o + 4 + r]!) * ey + Math.abs(m[o + 8 + r]!) * ez;
    out[r] = c - e;
    out[r + 3] = c + e;
  }
  return out as unknown as Bounds6;
}

const union = (a: Bounds6 | null, b: Bounds6 | null): Bounds6 | null =>
  !a ? b : !b ? a : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2]), Math.max(a[3], b[3]), Math.max(a[4], b[4]), Math.max(a[5], b[5])];

const cube = (h: number): Bounds6 => [-h, -h, -h, h, h, h];
const boxOf = (size: readonly number[], centre: readonly number[] = [0, 0, 0]): Bounds6 => [centre[0]! - size[0]! / 2, centre[1]! - size[1]! / 2, centre[2]! - size[2]! / 2, centre[0]! + size[0]! / 2, centre[1]! + size[1]! / 2, centre[2]! + size[2]! / 2];

/** MeshRenderer fields a static row can't carry, with the value that is fine. */
const ROWLESS_FIELDS: readonly (readonly [string, (v: unknown) => boolean])[] = [
  ["variant", (v) => v === undefined || v === ""],
  ["contributeGI", (v) => v !== true],
  ["sortingOffset", (v) => v === undefined || v === 0],
];

const COLLIDERS = new Set(["engine.BoxCollider", "engine.SphereCollider", "engine.CapsuleCollider", "engine.MeshCollider", "engine.TerrainCollider"]);
const STATIC_ENTRIES = new Set(["engine.Light", "engine.DecalProjector", "engine.ReflectionProbe", "engine.FogVolume"]);

/** The bounds a component's content has in its node's space, or null (none, or not known). */
async function componentBounds(type: string, data: Data, meshBounds: (mesh: string) => Promise<Bounds6 | null>): Promise<Bounds6 | null> {
  switch (type) {
    case "engine.MeshRenderer":
      return meshBounds(typeof data.mesh === "string" ? data.mesh : "builtin:cube");
    case "engine.BoxCollider":
      return boxOf(vec3(data.size, [1, 1, 1]), vec3(data.center, [0, 0, 0]));
    case "engine.SphereCollider": {
      const r = num(data.radius, 0.5), c = vec3(data.center, [0, 0, 0]);
      return boxOf([2 * r, 2 * r, 2 * r], c);
    }
    case "engine.CapsuleCollider": {
      const r = num(data.radius, 0.5), h = Math.max(num(data.height, 2), 2 * r), c = vec3(data.center, [0, 0, 0]);
      const axis = data.direction === "x" ? 0 : data.direction === "z" ? 2 : 1;
      const size: [number, number, number] = [2 * r, 2 * r, 2 * r];
      size[axis] = h;
      return boxOf(size, c);
    }
    case "engine.MeshCollider":
      return typeof data.mesh === "string" && data.mesh ? meshBounds(data.mesh) : null;
    case "engine.Light": {
      const kind = data.type ?? "directional";
      if (kind === "directional" || kind === "ambient") return null; // lights everything: no bounds
      return cube(num(data.range, 10));
    }
    case "engine.DecalProjector":
      return boxOf(vec3(data.size, [1, 1, 1]));
    case "engine.ReflectionProbe":
      return boxOf(vec3(data.size, [10, 10, 10]));
    case "engine.FogVolume":
      return cube(num(data.radius, 10));
  }
  return null;
}

/** Each node's world matrix (column-major, f64) from its and its ancestors' Transform data. */
function worldMatrices(nodes: readonly ResolvedNode[], parentOf: Int32Array): Float64Array {
  const out = new Float64Array(nodes.length * 16);
  const local = new Float64Array(16);
  const p = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1];
  nodes.forEach((node, i) => {
    const t = node.components.find((c) => c.type === "engine.Transform");
    const d = t ? dataOf(t) : {};
    const pos = vec3(d.position, [0, 0, 0]), scl = vec3(d.scale, [1, 1, 1]);
    const rot = d.rotation !== undefined ? rotationFromFile(d.rotation) : null;
    p.splice(0, 3, ...pos);
    s.splice(0, 3, ...scl);
    q.splice(0, 4, rot?.x ?? 0, rot?.y ?? 0, rot?.z ?? 0, rot?.w ?? 1);
    Mat4.compose(local, 0, p, 0, q, 0, s, 0);
    const parent = parentOf[i]!;
    if (parent < 0) out.set(local, i * 16);
    else Mat4.multiplyAffine(out, i * 16, out, parent * 16, local, 0);
  });
  return out;
}

/**
 * The node names a script looks up: each part of a path it passes to `find` (`node.find("Weapon/Muzzle")`,
 * `GameObject.find`), as a string literal. Computed paths aren't seen: a node a script finds by a built name must be
 * forced to stay an actor (`Streaming.mode: actor`), as the report of static nodes shows.
 */
function scriptNames(scripts: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (const text of scripts) {
    for (const m of text.matchAll(/\bfind\(\s*(["'`])((?:(?!\1)[^\\\n]|\\.){1,200})\1/g)) for (const part of m[2]!.split("/")) if (part) out.add(part);
  }
  return out;
}

// --- the build ----------------------------------------------------------------------------------------------------------

/** Builds a scene's partition (see the module's head). */
export async function buildPartition(input: PartitionBuildInput): Promise<PartitionBuild> {
  const { scene, settings } = input;
  const meshBounds = input.meshBounds ?? modelMeshBounds;
  const nodes = scene.nodes;
  const indexOf = new Map(nodes.map((n, i) => [n.id, i]));
  const parentOf = new Int32Array(nodes.length).map((_, i) => (nodes[i]!.parent !== undefined ? (indexOf.get(nodes[i]!.parent!) ?? -1) : -1));
  const worlds = worldMatrices(nodes, parentOf);
  const named = scriptNames(input.scripts ?? []);

  // References: a component field naming a node (its id inside the same instance first, then the scene's).
  const refs: number[][] = nodes.map(() => []);
  const referenced = new Uint8Array(nodes.length);
  nodes.forEach((node, i) => {
    const prefix = node.id.includes("/") ? node.id.slice(0, node.id.lastIndexOf("/") + 1) : "";
    for (const c of node.components) {
      for (const value of Object.values(dataOf(c))) {
        for (const ref of fieldNodeRefs(value)) {
          const j = indexOf.get(prefix + ref.to) ?? indexOf.get(ref.to) ?? nodes.findIndex((n) => n.path.length === 1 && n.path[0] === ref.to);
          if (j === undefined || j < 0 || j === i) continue;
          refs[i]!.push(j);
          referenced[j] = 1;
        }
      }
    }
    if (node.name && named.has(node.name)) referenced[i] = 1;
  });

  // Each node's facts.
  const facts: ClassifyNode[] = [];
  const lodOf = new Int32Array(nodes.length).fill(-1); // the static LODGroup node a renderer is under
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i]!;
    const components = node.components.map((c) => c.type);
    const blockers: string[] = [];
    if (!node.activeInHierarchy) blockers.push("an inactive node");
    let bounds: Bounds6 | null = null;
    for (const c of node.components) {
      const data = dataOf(c);
      if (c.enabled === false && c.type !== "engine.Transform") blockers.push(`a disabled ${c.type.replace(/^engine\./, "")}`);
      if (c.worlds?.length) blockers.push(`${c.type.replace(/^engine\./, "")} limited to some Worlds`);
      if (c.type === "engine.MeshRenderer") for (const [field, fine] of ROWLESS_FIELDS) if (!fine(data[field])) blockers.push(`MeshRenderer.${field}`);
      if (c.type === "engine.LODGroup") continue;
      const local = await componentBounds(c.type, data, meshBounds);
      if (local) bounds = union(bounds, worldBox(worlds, i * 16, local));
    }
    const s = node.components.find((c) => c.type === "engine.Streaming");
    const sd = s ? dataOf(s) : null;
    const parent = parentOf[i]!;
    if (parent >= 0) lodOf[i] = components.includes("engine.LODGroup") ? -1 : nodes[parent]!.components.some((c) => c.type === "engine.LODGroup") ? parent : lodOf[parent]!;
    if (components.includes("engine.LODGroup")) lodOf[i] = -1;
    facts.push({
      id: node.id,
      name: node.name ?? "",
      parent,
      components,
      streaming: sd ? { mode: (typeof sd.mode === "string" ? sd.mode : "auto") as StreamingMode, layers: Array.isArray(sd.layers) ? sd.layers.filter((l): l is string => typeof l === "string") : [] } : null,
      bounds,
      instance: node.prefab !== undefined || node.sceneInstance === true,
      referenced: referenced[i] === 1,
      refs: refs[i]!,
      blockers,
      ...(lodOf[i]! >= 0 ? { placeWith: lodOf[i]! } : {}),
    });
  }
  // Whether a node under an LOD group is in its first level (the subtree of the group's first child).
  const firstChild = new Map<number, number>();
  for (let k = nodes.length - 1; k >= 0; k--) if (parentOf[k]! >= 0) firstChild.set(parentOf[k]!, k);
  const firstLevel = (i: number): boolean => {
    const g = lodOf[i]!;
    if (g < 0) return true;
    let c = i;
    while (parentOf[c]! !== g) c = parentOf[c]!;
    return firstChild.get(g) === c;
  };
  // An LODGroup's bounds are its members' together (it has none of its own).
  for (let i = nodes.length - 1; i >= 0; i--) {
    const g = lodOf[i]!;
    if (g >= 0 && facts[i]!.bounds) facts[g] = { ...facts[g]!, bounds: union(facts[g]!.bounds, facts[i]!.bounds) };
  }

  const classification = classifyScene(facts, settings);
  const { kinds } = classification;

  // The cells.
  const assets: string[] = [];
  const assetIndex = new Map<string, number>();
  const globalAsset = (path: string): number => {
    let a = assetIndex.get(path);
    if (a === undefined) assetIndex.set(path, (a = assets.length)), assets.push(path);
    return a;
  };
  const rawFile = scene.raw.get(input.scenePath);
  const entries = (Array.isArray(rawFile?.nodes) ? rawFile!.nodes : []) as NodeEntry[];
  const entryOfNode = new Map<number, NodeEntry>();
  for (const e of entries) {
    const i = nodes.findIndex((n) => n.path.length === 1 && n.path[0] === e.id);
    if (i >= 0) entryOfNode.set(i, e);
  }

  const encoded: { key: CellKey; bytes: Uint8Array }[] = [];
  const records: CellRecord[] = [];
  const staticMeshes: PartitionStaticMesh[][] = [];
  let drawRows = 0, colliderRows = 0, actorNodes = 0;
  for (const cell of classification.cells) {
    const size = levelCellSize(settings, cellLevel(cell.key));
    const origin: [number, number, number] = [cellX(cell.key) * size, settings.is2D ? 0 : cellY(cell.key) * size, cellZ(cell.key) * size];
    const cellAssets: number[] = [];
    const cellAsset = (path: string): number => {
      const g = globalAsset(path);
      let a = cellAssets.indexOf(g);
      if (a < 0) a = cellAssets.push(g) - 1;
      return a;
    };
    // Statics by layer, then node order.
    const statics = [...cell.statics].sort((a, b) => classification.layerOf[a]! - classification.layerOf[b]! || a - b);
    const draws: number[] = [];
    const colliders: number[] = [];
    const shapes: CellShape[] = [];
    const physicsLayers: string[] = [];
    const materials: { friction: number; bounciness: number }[] = [];
    const entriesOut: CellStaticEntry[] = [];
    const materialSets: number[][] = [];
    const lodGroups: CellLodGroup[] = [];
    const lodIndex = new Map<number, number>();
    const runs: LayerRun[] = [];
    const meshes: PartitionStaticMesh[] = [];
    staticMeshes.push(meshes);
    const run = (layer: number): { layer: number; draws: number; colliders: number } => {
      let r = runs[runs.length - 1] as { layer: number; draws: number; colliders: number } | undefined;
      if (!r || r.layer !== layer) runs.push((r = { layer, draws: 0, colliders: 0 }));
      return r;
    };
    const rel = (m: Float64Array, o: number): number[] => {
      const out: number[] = [];
      for (let r = 0; r < 3; r++) out.push(m[o + r]!, m[o + 4 + r]!, m[o + 8 + r]!, m[o + 12 + r]! - origin[r]!);
      return out;
    };
    for (const i of statics) {
      const node = nodes[i]!;
      const layer = classification.layerOf[i]!;
      const renderLayer = (node.layer ?? 0) & 0xff;
      for (const c of node.components) {
        const data = dataOf(c);
        if (c.type === "engine.LODGroup") {
          const b = facts[i]!.bounds ?? [0, 0, 0, 0, 0, 0];
          lodIndex.set(i, lodGroups.length);
          lodGroups.push({
            node: node.id,
            levels: Array.isArray(data.levels) ? data.levels.filter((v): v is number => typeof v === "number") : [],
            fade: data.fade === "none" ? "none" : "crossfade",
            fadeDuration: num(data.fadeDuration, 0.3),
            size: num(data.size, 0),
            forceLevel: num(data.forceLevel, -1),
            bounds: [b[0] - origin[0], b[1] - origin[1], b[2] - origin[2], b[3] - origin[0], b[4] - origin[1], b[5] - origin[2]],
          });
        } else if (c.type === "engine.MeshRenderer") {
          const words = new Array<number>(DRAW_ROW.WORDS).fill(0);
          words[DRAW_ROW.ASSET] = cellAsset(typeof data.mesh === "string" ? data.mesh : "builtin:cube");
          words[DRAW_ROW.MESH] = NO_INDEX;
          let flags = (data.castShadows === false ? 0 : DRAW_FLAGS.CASTS) | (data.receiveShadows === false ? 0 : DRAW_FLAGS.RECEIVES);
          if (data.receiveDecals === false) flags |= DRAW_FLAGS.NO_DECALS;
          if (data.distanceField === false) flags |= DRAW_FLAGS.NO_DISTANCE_FIELD;
          flags |= Math.max(0, (OCCLUSION_ROLES as readonly unknown[]).indexOf(data.occlusion)) << DRAW_FLAGS.OCCLUSION_SHIFT;
          const slots = Array.isArray(data.materials) ? data.materials.filter((m): m is string => typeof m === "string") : [];
          const material = typeof data.material === "string" ? data.material : "";
          if (slots.some((s) => s)) {
            flags |= DRAW_FLAGS.MATERIAL_SET;
            words[DRAW_ROW.MATERIAL] = materialSets.push(slots.map((s) => (s || material ? cellAsset(s || material) : NO_INDEX))) - 1;
          } else words[DRAW_ROW.MATERIAL] = material ? cellAsset(material) : NO_INDEX;
          const lod = lodOf[i]! >= 0 ? lodIndex.get(lodOf[i]!) : undefined;
          words[DRAW_ROW.FLAGS] = (flags | (renderLayer << DRAW_FLAGS.LAYER_SHIFT) | (lod !== undefined ? (lod + 1) << DRAW_FLAGS.LOD_SHIFT : 0)) >>> 0;
          draws.push(...words.slice(0, DRAW_ROW.MATRIX), ...rel(worlds, i * 16));
          run(layer).draws++;
          if (firstLevel(i)) meshes.push({ mesh: typeof data.mesh === "string" ? data.mesh : "builtin:cube", materials: slots.some((s) => s) ? slots.map((s) => s || material) : [material], matrix: worlds.slice(i * 16, i * 16 + 16) });
        } else if (COLLIDERS.has(c.type)) {
          const shape = colliderShape(c.type, data, worlds, i * 16);
          if (!shape) continue;
          const words = new Array<number>(DRAW_ROW.MATRIX).fill(0);
          words[COLLIDER_ROW.SHAPE] = shapes.push(shape.shape) - 1;
          const layerName = typeof data.layer === "string" ? data.layer : "Default";
          let l = physicsLayers.indexOf(layerName);
          if (l < 0) l = physicsLayers.push(layerName) - 1;
          words[COLLIDER_ROW.LAYER] = l;
          const mat = isObject(data.material) ? { friction: num(data.material.friction, 0.5), bounciness: num(data.material.bounciness, 0) } : { friction: 0.5, bounciness: 0 };
          let mi = materials.findIndex((m) => m.friction === mat.friction && m.bounciness === mat.bounciness);
          if (mi < 0) mi = materials.push(mat) - 1;
          words[COLLIDER_ROW.MATERIAL] = mi;
          words[COLLIDER_ROW.FLAGS] = data.isTrigger === true ? COLLIDER_FLAGS.TRIGGER : 0;
          colliders.push(...words, ...rel(shape.matrix, 0));
          run(layer).colliders++;
        } else if (STATIC_ENTRIES.has(c.type)) {
          entriesOut.push({ node: node.id, type: c.type, data, matrix: rel(worlds, i * 16), layer });
        }
      }
    }
    // Actor groups.
    const groups: CellActorGroup[] = [];
    for (const g of cell.groups) {
      const group = classification.groups[g]!;
      groups.push({ layer: group.layer, count: group.members.length, bounds: group.bounds, nodes: fragmentEntries(group.members, group.roots, nodes, entryOfNode, worlds) });
      actorNodes += group.members.length;
    }

    const sections: CellSection[] = [];
    const bytesOfRows = (rows: number[]): Uint8Array => {
      const buffer = new ArrayBuffer(rows.length * 4);
      const u = new Uint32Array(buffer), f = new Float32Array(buffer);
      // Words 0–3 are u32, the 12 after them f32 (both row layouts).
      rows.forEach((v, k) => (k % 16 < 4 ? (u[k] = v >>> 0) : (f[k] = v)));
      return new Uint8Array(buffer);
    };
    const json = (v: unknown): Uint8Array => new TextEncoder().encode(JSON.stringify(v));
    if (draws.length) sections.push({ kind: "draws", bytes: bytesOfRows(draws) });
    if (lodGroups.length) sections.push({ kind: "lodGroups", bytes: json(lodGroups) });
    if (colliders.length) {
      sections.push({ kind: "colliders", bytes: bytesOfRows(colliders) });
      sections.push({ kind: "shapes", bytes: json({ shapes, layers: physicsLayers, materials } satisfies CellShapesSection) });
    }
    if (entriesOut.length || materialSets.length) sections.push({ kind: "statics", bytes: json({ entries: entriesOut, materialSets } satisfies CellStaticsSection) });
    if (groups.length) sections.push({ kind: "actors", bytes: json({ format: `${SCENE_FORMAT}@${CURRENT_FORMAT_VERSION}`, groups } satisfies CellActorsSection) });
    const text = cellKeyText(cell.key, settings.is2D);
    const bytes = writeCellEntry(
      {
        key: text,
        origin,
        counts: { draws: draws.length / DRAW_ROW.WORDS, lodGroups: lodGroups.length, colliders: colliders.length / COLLIDER_ROW.WORDS, shapes: shapes.length, actors: groups.length },
        assets: cellAssets,
        ...(runs.some((r) => r.layer !== 0) || groups.some((g) => g.layer !== 0) || entriesOut.some((e) => e.layer !== 0) ? { layerRuns: runs } : {}),
      },
      sections,
    );
    drawRows += draws.length / DRAW_ROW.WORDS;
    colliderRows += colliders.length / COLLIDER_ROW.WORDS;
    encoded.push({ key: cell.key, bytes });
    records.push({ key: text, bounds: cell.bounds, offset: 0, length: 0, assets: [...cellAssets].sort((a, b) => a - b), layers: cell.layers });
  }

  const archive = await writeCellArchive(encoded, input.deflate ?? true);
  // The records' byte ranges, from the archive's TOC (entries are written in key order).
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const byKey = new Map<CellKey, { offset: number; length: number }>();
  for (let k = 0; k < encoded.length; k++) {
    const t = 16 + k * 32;
    byKey.set(view.getFloat64(t, true), { offset: view.getFloat64(t + 8, true), length: view.getUint32(t + 16, true) });
  }
  const cells = records.map((r, k) => ({ ...r, ...byKey.get(classification.cells[k]!.key)! }));

  const sceneHash = partitionHash(scene, settings, input.scripts ?? []);
  const manifest: PartitionManifest = { format: PARTITION_FORMAT, settings, layers: classification.layers, assets, cells, hlodCells: [], sceneHash };
  const persistent = persistentScene(entries, kinds, entryOfNode, worlds, rawFile?.settings);

  const line = (p: PartitionProblem): PartitionReportLine => ({ node: nodes[p.node]!.id, name: nodes[p.node]!.name ?? "", message: p.message });
  return {
    manifest,
    archive,
    staticMeshes,
    persistent,
    classification,
    report: {
      problems: classification.problems.map(line),
      staticNodes: nodes.filter((_, i) => kinds[i] === "static").map((n) => n.id),
      cells: cells.length,
      drawRows,
      colliderRows,
      actorNodes,
      persistentNodes: kinds.filter((k) => k === "persistent").length,
    },
  };
}

/** A collider's shape with the node's scale baked in, and its rigid world matrix (the turn of an x or z capsule in it). */
function colliderShape(type: string, data: Data, worlds: Float64Array, o: number): { shape: CellShape; matrix: Float64Array } | null {
  const p = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1];
  Mat4.decompose(worlds, o, p, 0, q, 0, s, 0);
  const scale = s.map(Math.abs) as [number, number, number];
  const centre = vec3(data.center, [0, 0, 0]);
  // The centre is in the node's space: through the full matrix.
  const at = Mat4.transformPoint(worlds, o, centre[0], centre[1], centre[2]);
  const matrix = new Float64Array(16);
  Mat4.compose(matrix, 0, at, 0, q, 0, [1, 1, 1], 0);
  switch (type) {
    case "engine.BoxCollider": {
      const size = vec3(data.size, [1, 1, 1]);
      return { shape: { kind: "box", halfExtents: [(size[0] * scale[0]) / 2, (size[1] * scale[1]) / 2, (size[2] * scale[2]) / 2] }, matrix };
    }
    case "engine.SphereCollider":
      return { shape: { kind: "sphere", radius: num(data.radius, 0.5) * Math.max(...scale) }, matrix };
    case "engine.CapsuleCollider": {
      const axis = data.direction === "x" ? 0 : data.direction === "z" ? 2 : 1;
      const others = [0, 1, 2].filter((k) => k !== axis).map((k) => scale[k]!);
      const radius = num(data.radius, 0.5) * Math.max(...others);
      const height = Math.max(num(data.height, 2) * scale[axis]!, 2 * radius);
      if (axis !== 1) {
        // Capsules lie along y: turn y onto the axis (x: -90° about z; z: +90° about x), after the node's rotation.
        const turn = new Float64Array(16);
        const h = Math.SQRT1_2;
        Mat4.compose(turn, 0, [0, 0, 0], 0, axis === 0 ? [0, 0, -h, h] : [h, 0, 0, h], 0, [1, 1, 1], 0);
        const turned = new Float64Array(16);
        Mat4.multiplyAffine(turned, 0, matrix, 0, turn, 0);
        return { shape: { kind: "capsule", radius, halfHeight: height / 2 - radius }, matrix: turned };
      }
      return { shape: { kind: "capsule", radius, halfHeight: height / 2 - radius }, matrix };
    }
    case "engine.MeshCollider":
      return typeof data.mesh === "string" && data.mesh ? { shape: { kind: "mesh", mesh: data.mesh, convex: data.convex === true, scale }, matrix } : null;
  }
  return null; // a terrain collider streams with its terrain tile (§1.9, wave 4)
}

/** A world pose as Transform data: position, rotation (a quaternion) and scale. */
function worldPose(worlds: Float64Array, i: number): { position: number[]; rotation: number[]; scale: number[] } {
  const p = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1];
  Mat4.decompose(worlds, i * 16, p, 0, q, 0, s, 0);
  return { position: p, rotation: q, scale: s };
}

/** `entry` placed at node `i`'s world pose, with no parent (a fragment's root, or a persistent node whose parent left). */
function asRoot(entry: NodeEntry, i: number, worlds: Float64Array): NodeEntry {
  const pose = worldPose(worlds, i);
  const { parent: _parent, ...rest } = entry;
  if (entry.prefab !== undefined) {
    const overrides = (entry.overrides ?? []).filter((o) => !(o.component === "engine.Transform" && !o.target?.length && o.field !== undefined && o.field in pose));
    return { ...rest, overrides: [...overrides, ...Object.entries(pose).map(([field, value]) => ({ component: "engine.Transform", field, value }))] };
  }
  if (entry.transform === false) return rest;
  const components = (entry.components ?? []).filter((c) => c.type !== "engine.Transform");
  return { ...rest, components: [{ type: "engine.Transform", data: pose }, ...components] };
}

/** A group's scene entries: the scene file's own entries of its members (instances stand for their members); roots placed at their world pose. */
function fragmentEntries(members: readonly number[], roots: readonly number[], nodes: readonly ResolvedNode[], entryOfNode: ReadonlyMap<number, NodeEntry>, worlds: Float64Array): NodeEntry[] {
  const out: NodeEntry[] = [];
  const rootSet = new Set(roots);
  for (const i of members) {
    const entry = entryOfNode.get(i);
    if (!entry) continue; // inside an instance: its instance entry brings it
    out.push(rootSet.has(i) ? asRoot(entry, i, worlds) : entry);
  }
  if (!out.length) throw new Error(`partition build: actor group of ${nodes[members[0]!]!.id} has no scene entries`);
  return out;
}

/** The scene without the entries that went into cells; an entry whose parent left becomes a root at its world pose. */
function persistentScene(entries: readonly NodeEntry[], kinds: Classification["kinds"], entryOfNode: ReadonlyMap<number, NodeEntry>, worlds: Float64Array, settings: unknown): SceneFile {
  const kept = new Set<string>();
  const indexOfEntry = new Map<NodeEntry, number>();
  for (const [i, e] of entryOfNode) {
    indexOfEntry.set(e, i);
    if (kinds[i] === "persistent") kept.add(e.id);
  }
  const out: NodeEntry[] = [];
  for (const e of entries) {
    const i = indexOfEntry.get(e);
    if (i === undefined || !kept.has(e.id)) continue;
    out.push(e.parent && !kept.has(e.parent) ? asRoot(e, i, worlds) : e);
  }
  return { format: `${SCENE_FORMAT}@${CURRENT_FORMAT_VERSION}`, ...(isObject(settings) ? { settings: settings as SceneFile["settings"] } : {}), nodes: out };
}

/** The files a build writes, by name (`PARTITION_FILES`): `hlod.mycocells` too once HLODs are built. */
export function partitionFiles(build: PartitionBuild): { readonly path: string; readonly bytes: Uint8Array }[] {
  const text = (v: unknown): Uint8Array => new TextEncoder().encode(formatJson(v, { inlineArrays: "numbers" }));
  return [
    { path: PARTITION_FILES.manifest, bytes: text(build.manifest) },
    { path: PARTITION_FILES.cells, bytes: build.archive },
    { path: PARTITION_FILES.persistent, bytes: text(build.persistent) },
    ...(build.hlodArchive ? [{ path: PARTITION_FILES.hlod, bytes: build.hlodArchive }] : []),
  ];
}
