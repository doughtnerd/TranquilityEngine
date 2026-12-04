/**
 * Replication (ADR 0033): which nodes the server sends to clients, and how. T11 implements
 * snapshots, spawning and interpolation (`replication/`); T13 adds prediction.
 *
 * A node is replicated when it has a `net.Replicated` component (`Replicated.ts`). What's sent:
 * its transform (unless `replicateTransform` is off), its data components' fields (opted in per
 * data component with `replicate` below) and its own behaviors' fields declared with
 * `@field(Number | Boolean, { replicate: true })`. Spawning sends the prefab path; scene-placed
 * nodes match by their scene node ids. The wire format and the rules are at the top of
 * `replication/server.ts`.
 */
import type { DataComponentDef } from "../core/data";
import { onceWarner } from "../core/onceWarnings";
import { worstCaseBits, type FieldEncoding } from "./codec";

/** How remote clients show a replicated node. */
export type ReplicationMode =
  /** Drawn slightly in the past, between received snapshots (the default for everything). */
  | "interpolated"
  /** On the owning client, simulated ahead and corrected by rollback (T13); interpolated elsewhere. */
  | "predicted";

/** The settings of the `net.Replicated` component (its declared fields). */
export interface ReplicatedSettings {
  /** Default `"interpolated"`. */
  mode: ReplicationMode;
  /**
   * The owning connection's id (`Connection.id`; 0: the server owns it). Owners can send inputs for
   * it. (Not `owner`: that's every component's owning node.)
   */
  ownerId: number;
  /** Relative send priority when a snapshot is full (1 = normal). */
  importance: number;
  /**
   * Replicate the node's local position, rotation and scale. Default true. (Not `transform`: that's
   * every component's Transform getter.)
   */
  replicateTransform: boolean;
  /** Interest management (ADR 0121): relevant only within this distance of a connection's viewpoint; 0: everywhere. */
  relevantDistance: number;
  /** Interest management (ADR 0121): relevant only to connections in this group (`Interest.join`); "": no group. */
  group: string;
}

/**
 * Replicate a data component's fields on replicated nodes. Fields are named by top-level name or by path through
 * nested objects (`"hull"` or `"hull.hp"`, ADR 0680); a name covers every leaf under it.
 */
export interface DataReplication {
  /** Fields to send. Default: all. */
  fields?: readonly string[];
  /** Fields the owning client predicts and rolls back (T13). */
  predicted?: readonly string[];
  /** Per-field encoding (quantization of `f32` leaves; a name's step applies to the `f32` leaves under it). */
  encoding?: Readonly<Record<string, FieldEncoding>>;
}

/** A replicated row over this many bytes is warned about (ADR 0680). */
const REPLICATED_WARN_BYTES = 64;
const warnOnce = onceWarner({ prefix: "[myco] " });

const replicatedData = new Map<DataComponentDef, DataReplication>();

/**
 * Mark a data component as replicated. Both ends must call it the same way (it's part of the
 * game's code, like the component itself).
 *
 * ```ts
 * export const Health = defineComponent("game.Health", { current: f32, max: f32 });
 * replicate(Health, { encoding: { current: { quantize: 0.1 } } });
 * ```
 */
export function replicate(def: DataComponentDef, options: DataReplication = {}): void {
  for (const f of options.fields ?? []) {
    if (!def.layout.node(f)) throw new Error(`replicate(${def.id}): "${f}" isn't a field of it (fields: ${def.fields.join(", ")}).`);
  }
  for (const f of Object.keys(options.encoding ?? {})) {
    if (!def.layout.node(f)) throw new Error(`replicate(${def.id}): encoding names "${f}", which isn't a field of it (fields: ${def.fields.join(", ")}).`);
  }
  // A reference travels as a ghost id (ADR 0683): there's no local value to simulate and compare it against.
  const predictedRefs = options.predicted?.length ? def.layout.slots(options.predicted).paths.filter((p, i, all) => /\.\$slot$/.test(p) && all.indexOf(p) === i) : [];
  if (predictedRefs.length) throw new Error(`replicate(${def.id}): references can't be predicted (${predictedRefs.map((p) => p.replace(/\.\$slot$/, "")).join(", ")}); take them out of \`predicted\`.`);
  replicatedData.set(def, options);
  warnSize(def, options);
}

/** ADR 0680: warn once when what a node sends of `def` is over 64 bytes a row, with the worst case per tick. */
function warnSize(def: DataComponentDef, options: DataReplication): void {
  const slots = def.layout.slots(options.fields);
  let bytes = 0;
  let bits = 0;
  for (let i = 0; i < slots.length; i++) {
    const leaf = def.layout.leaves[slots.leaves[i]!]!;
    bytes += leaf.kind === "str" ? 1 : leaf.elementBytes;
    const quantized = slots.kinds[i] === "f32" && Object.keys(options.encoding ?? {}).some((p) => slots.paths[i] === p || slots.paths[i]!.startsWith(`${p}.`));
    bits += 1 + worstCaseBits(slots.kinds[i]!, quantized);
  }
  if (bytes > REPLICATED_WARN_BYTES) {
    warnOnce(`${def.id}:replicated`, `replicate(${def.id}): a replicated row is ${bytes} bytes (over ${REPLICATED_WARN_BYTES}); at worst ${Math.ceil(bits / 8)} bytes per node per tick when every value changes (unchanged values cost a bit each).`);
  }
}

/** @internal How a data component replicates, or null if it doesn't. */
export function replicationOf(def: DataComponentDef): DataReplication | null {
  return replicatedData.get(def) ?? null;
}
