/**
 * The JSON sections of a cell entry (ADR 0786 §1.3; `cellFile.ts` holds the binary rows): what the editor build writes
 * (`editor/partition/build.ts`, T12), the cell loader worker parses (T13) and activation reads (T15). Types only, and the
 * one reader that checks a parsed section's shape. Renderer-free. Internal: not public API.
 */
import type { NodeEntry } from "../SceneLoader";
import type { Bounds6 } from "./types";

/**
 * A static collider's shape (`shapes` section), in its row's frame. Rows' matrices are rigid (rotation and translation):
 * the node's scale is baked into the shape here. Capsules lie along y; a capsule along x or z has the turn in its row.
 */
export type CellShape =
  | { readonly kind: "box"; readonly halfExtents: readonly [number, number, number] }
  | { readonly kind: "sphere"; readonly radius: number }
  | { readonly kind: "capsule"; readonly radius: number; readonly halfHeight: number }
  /** A model's triangles (or their hull when `convex`), scaled by `scale`; activation loads them through its port. */
  | { readonly kind: "mesh"; readonly mesh: string; readonly convex: boolean; readonly scale: readonly [number, number, number] };

/** The `shapes` section: the shapes `COLLIDER_ROW.SHAPE` indexes, and the tables its `LAYER` and `MATERIAL` index. */
export interface CellShapesSection {
  readonly shapes: readonly CellShape[];
  /** Physics layer names (`Collider.layer`). */
  readonly layers: readonly string[];
  /** Physics materials (`Collider.material`). */
  readonly materials: readonly { readonly friction: number; readonly bounciness: number }[];
}

/** One static light, decal projector, reflection probe or fog volume (`statics` section). */
export interface CellStaticEntry {
  /** The node's id in the scene (for the panel and debugging). */
  readonly node: string;
  /** The component's type id and its data as the scene format writes it. */
  readonly type: string;
  readonly data: Readonly<Record<string, unknown>>;
  /** Its node's world matrix relative to the cell's origin, rows 0–2 row-major (as `DRAW_ROW.MATRIX`). */
  readonly matrix: readonly number[];
  /** Index into `PartitionManifest.layers`. */
  readonly layer: number;
}

/** The `statics` section. */
export interface CellStaticsSection {
  readonly entries: readonly CellStaticEntry[];
  /** Material sets (a renderer's `materials` slots), indexed by a row with `DRAW_FLAGS.MATERIAL_SET`: per slot an index into the cell's asset table, or `NO_INDEX` (the model's own). */
  readonly materialSets: readonly (readonly number[])[];
}

/** One `LODGroup` of static rows (`lodGroups` section, 0542's fields); its rows carry its index + 1 in `DRAW_FLAGS`' LOD bits. */
export interface CellLodGroup {
  readonly node: string;
  readonly levels: readonly number[];
  readonly fade: "none" | "crossfade";
  readonly fadeDuration: number;
  readonly size: number;
  readonly forceLevel: number;
  /** The group's world bounds relative to the cell's origin (what its screen height is measured on). */
  readonly bounds: Bounds6;
}

/** One actor group (`actors` section): scene entries instantiated together, in one activation slice. */
export interface CellActorGroup {
  /** Index into `PartitionManifest.layers`. */
  readonly layer: number;
  /** Nodes it makes, prefab instances expanded (what the slice budget counts). */
  readonly count: number;
  readonly bounds: Bounds6;
  /** Scene file entries: roots have no parent and hold their world pose; prefab references are intact. */
  readonly nodes: readonly NodeEntry[];
}

/** The `actors` section: a scene fragment per group. */
export interface CellActorsSection {
  /** The scene format the entries are written in (`myco.scene@N`). */
  readonly format: string;
  readonly groups: readonly CellActorGroup[];
}

/** What every JSON section of a cell holds, by kind. */
export interface CellJsonSections {
  readonly shapes: CellShapesSection | null;
  readonly statics: CellStaticsSection | null;
  readonly lodGroups: readonly CellLodGroup[] | null;
  readonly actors: CellActorsSection | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Checks a parsed JSON section's outer shape (a cell written by another build version fails here, not deep in activation). Throws. */
export function checkJsonSection(kind: "shapes" | "statics" | "lodGroups" | "actors", value: unknown): void {
  const ok =
    kind === "lodGroups"
      ? Array.isArray(value)
      : isObject(value) &&
        (kind === "shapes"
          ? Array.isArray(value.shapes) && Array.isArray(value.layers) && Array.isArray(value.materials)
          : kind === "statics"
            ? Array.isArray(value.entries) && Array.isArray(value.materialSets)
            : typeof value.format === "string" && Array.isArray(value.groups));
  if (!ok) throw new Error(`partition cell file: the "${kind}" section isn't one this engine reads`);
}
