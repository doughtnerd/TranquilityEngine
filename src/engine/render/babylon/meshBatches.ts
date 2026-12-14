/**
 * GPU instancing for MeshRenderers (ADR 0108). Each renderer mesh is a *drawable* in a batch keyed by
 * its geometry, the material it draws and its shadow settings:
 *
 * - `auto` (the default): a Babylon `InstancedMesh` of a hidden source mesh shared by the batch. Babylon
 *   draws a source's visible instances in one call; each instance keeps its own culling, picking and
 *   bounds. A lone renderer is an instance too, so the shader variant (`INSTANCES`) doesn't change when
 *   a second copy appears.
 * - `thin`: a slot in one thin-instance matrix buffer per batch, culled and drawn as one mesh. No
 *   per-renderer Babylon object at all: for many small things that rarely move.
 * - `off`: a mesh of its own (the material needs per-mesh state).
 *
 * Batches are made on first use. A batch whose last drawable goes is disposed at once, or, when the drawable was
 * given back with `retain` (a level no view drew for a while, ADR 0542 §3), kept a few seconds first, so a moving
 * camera doesn't make and dispose Babylon meshes.
 *
 * **Per-pass thin sources (ADR 0542 §3).** With levels applied per view, a thin batch draws through one source mesh
 * per pass: each view, the shadow casters, each cascade of a cascaded shadow map, each probe capture. They share
 * the batch's vertex buffers (`meshOf`, §1), each with its own `Geometry`, index buffer and matrix buffer holding
 * only what that pass draws (`beginPasses`, `add`, `endPasses`; cascades fill on demand through `expandCascade`).
 * The batch's own source then draws nothing (it keeps its slots for when levels stop being applied).
 *
 * **Fade batches (ADR 0542 §4).** A key with `fade` names a batch of its own whose sources compile the crossfade
 * variant (`lodFade.ts`): fading instances draw there, so steady ones never pay for a shader `discard`. Each drawable
 * carries a fade value (`setFade`), as an instanced buffer (auto) or a second thin-instance buffer beside each pass's
 * matrices (thin). `reserve` makes a fade batch ahead of its first fade and keeps it while reserved.
 *
 * **Lightmapped batches (ADR 0690 §7).** A key with a `lightmap` atlas names a batch of its own (the atlas joins the
 * key), whose sources compile the lightmapped variant (`lightmapPlugin.ts`). Each drawable carries its scale-offset into
 * the atlas (`setLightmapST`), as an instanced buffer (auto, and a mesh of its own for `off`, which Babylon then draws
 * as one instance) or a thin-instance buffer beside each pass's matrices (thin).
 */
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { Plane } from "@babylonjs/core/Maths/math.plane.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import "@babylonjs/core/Meshes/instancedMesh.js"; // Mesh.createInstance
import "@babylonjs/core/Meshes/thinInstanceMesh.js"; // Mesh.thinInstance*
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { MaterialInstancing } from "../../scene/material";
import type { ModelMesh } from "../../scene/models";
import { meshBounds, transformAabb } from "../visibility/bounds";
import { addLodFade, LOD_FADE_ATTRIBUTE, markFadeSource } from "./lodFade";
import type { LightmapAtlas } from "../lightmaps/worldLightmaps";
import { LIGHTMAP_ST_ATTRIBUTE, markLightmapSource, setLightmapST } from "./lightmapPlugin";
import { meshOf, modelSubMeshes } from "./modelVertices";
import { CasterScene, type CasterAnswer, type CasterSize } from "../visibility/casterCulling";
import type { CascadeExpander } from "./shadowCulling";
import { setMeshLayer } from "./layerMasks";
import { markThinInstancesChanged } from "./localShadows";
import { setThinInstanceMatrices } from "./thinInstanceMatrices";

/** What a drawable is drawn with: the batch it joins. */
export interface DrawKey {
  src: ModelMesh;
  material: BabylonMaterial;
  receiveShadows: boolean;
  /** Thin batches cast shadows as one mesh, so casting is part of their key. */
  castShadows: boolean;
  mode: MaterialInstancing;
  applyFog: boolean;
  /** A fade batch (ADR 0542 §4): its sources draw the crossfade variant. Absent: steady. Not for `off`. */
  fade?: boolean;
  /** The lightmap atlas its meshes sample (ADR 0690 §7); absent or null: not lightmapped. */
  lightmap?: LightmapAtlas | null;
  /** Its node's layer (ADR 0696): its meshes' Babylon layer mask is that bit. Absent: 0, Default. */
  layer?: number;
}

/** One renderer mesh in a batch. */
export interface Drawable {
  readonly mode: MaterialInstancing;
  /** The renderer's own Babylon mesh (its `InstancedMesh`, or a whole mesh for `off`); null in a thin batch. */
  readonly mesh: AbstractMesh | null;
  /** The mesh Babylon draws the batch with (the instances' hidden source, or the thin-instance mesh). */
  readonly source: Mesh;
  readonly key: string;
  /** What it was acquired for: `sameDraw` compares a frame's wanted key with it without building a string. */
  readonly draw: DrawKey;
  /** The world matrix, column-major as Babylon keeps it; written into the batch when it changed. */
  setMatrix(m: Matrix): void;
  setEnabled(on: boolean): void;
  readonly enabled: boolean;
  /** In a fade batch: its fade value (ADR 0542 §4 sign convention); ignored elsewhere. */
  setFade(value: number): void;
  /** In a lightmapped batch: its `[sx, sy, ox, oy]` into the atlas (ADR 0690 §7); ignored elsewhere. */
  setLightmapST(st: ArrayLike<number>): void;
}

/** A pass a thin batch draws in (ADR 0542 §3): a view's key, `CASTERS_PASS`, a probe capture's key. */
export type PassKey = string;

/** The pass shadow casters draw in: every shadow map's, before cascades compact it. */
export const CASTERS_PASS: PassKey = "casters";

/** Seconds an empty batch given back with `retain` is kept before it's disposed. */
export const BATCH_RETAIN_SECONDS = 3;
/** Frames a batch keeps an instance given back with `retain` for another renderer to take before disposing it. */
export const FREE_FRAMES = 30;
/** Seconds a pass's source is kept after it last drew. */
const PASS_RETAIN_SECONDS = 3;
/** Seconds between looks for pass sources to dispose. */
const SWEEP_SECONDS = 0.5;

const ids = new WeakMap<object, number>();
let nextId = 1;
const idOf = (o: object): number => {
  let id = ids.get(o);
  if (id === undefined) ids.set(o, (id = nextId++));
  return id;
};

/** Whether two keys name the same batch (as `drawKey` would, without allocating). */
export const sameDraw = (a: DrawKey, b: DrawKey): boolean =>
  a.mode === b.mode && a.src.data === b.src.data && a.material === b.material && a.receiveShadows === b.receiveShadows && a.applyFog === b.applyFog && (a.mode !== "thin" || a.castShadows === b.castShadows) && !a.fade === !b.fade && (a.lightmap ?? null) === (b.lightmap ?? null) && (a.layer ?? 0) === (b.layer ?? 0);

/** A drawable's batch key. */
export const drawKey = (k: DrawKey): string => `${k.mode}|${idOf(k.src.data)}|${k.material.uniqueId}|${k.receiveShadows ? 1 : 0}|${k.mode === "thin" && k.castShadows ? 1 : 0}|${k.applyFog ? 1 : 0}${k.fade ? "|fade" : ""}${k.lightmap ? `|lm${idOf(k.lightmap)}` : ""}${k.layer ? `|L${k.layer}` : ""}`;

interface InstanceBatch {
  kind: "auto";
  key: string;
  source: Mesh;
  /**
   * Instances given back with `retain`, disabled, for the next `acquire` in this batch to take (the most recent first),
   * each with the frame it was given back in (`freedAt`): a level switch moves an instance from one renderer to
   * another instead of disposing one and making another. Ones unused for `FREE_FRAMES` are disposed by `flush`.
   */
  free: AbstractMesh[];
  freedAt: number[];
  members: number;
  /** `reserve` calls not yet undone: a reserved batch isn't disposed while empty. */
  reserved: number;
  /** When its last drawable went with `retain` (seconds), or -1 while it has drawables. */
  emptySince: number;
}

/** One pass's source mesh of a thin batch. */
interface ThinPass {
  readonly source: Mesh;
  buffer: Float32Array;
  /** Last frame's matrices, once something draws motion vectors (`scene.needsPreviousWorldMatrices`); else null. */
  previous: Float32Array | null;
  /** What `buffer` and the rest hold, an instance each: `ThinDrawable.contents` when it was written. */
  held: Float64Array;
  /** Its fade values, one per instance, in a fade batch (ADR 0542 §4); else null. */
  fades: Float32Array | null;
  /** Its lightmap scale-offsets, four per instance, in a lightmapped batch (ADR 0690 §7); else null. */
  sts: Float32Array | null;
  /** What it draws, by `ThinDrawable.id`: kept from frame to frame, changed by `add` and `leave`. */
  readonly list: ThinDrawable[];
  /** Instances uploaded. */
  count: number;
  /** When it last drew (seconds). */
  used: number;
  /** Filled on demand (a cascade), not by `endPasses`. */
  readonly deferred: boolean;
  /** A cascade's: what it was filled from, `ThinBatch.casters` and its version in the cascade's answer. */
  filled: number;
  answered: number;
}

interface ThinBatch {
  kind: "thin";
  key: string;
  draw: DrawKey;
  source: Mesh;
  members: number;
  reserved: number;
  emptySince: number;
  /** Enabled slots, packed at the front of `buffer` in this order. */
  slots: ThinDrawable[];
  buffer: Float32Array;
  /** The slots' lightmap scale-offsets, four each in the same order, in a lightmapped batch; else null. */
  sts: Float32Array | null;
  dirty: boolean;
  castShadows: boolean;
  /** Its number among the casters' owners, or -1; and a number that grows when its casters, or anything in one, change. */
  owner: number;
  casters: number;
  /** Its per-pass sources (ADR 0542 §3). */
  passes: Map<PassKey, ThinPass>;
}

/** Numbers the contents of thin drawables: no two drawables, nor one before and after a change, share one. */
let contentsMade = 0;
let drawablesMade = 0;

/** Where `id` is, or would go, in a pass's list. */
function placeOf(list: readonly ThinDrawable[], id: number): number {
  let lo = 0, hi = list.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (list[mid]!.id < id) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

class ThinDrawable implements Drawable {
  readonly mode = "thin" as const;
  readonly mesh = null;
  /** Passes list drawables in this order, so blended instances don't swap places as others come and go. */
  readonly id = ++drawablesMade;
  /** The passes that list it. */
  readonly passes: ThinPass[] = [];
  index = -1;
  /** Its number among the shadow casters (ADR 0739) while `CASTERS_PASS` lists it, else -1. */
  caster = -1;
  /** Names its matrix, fade and lightmap scale-offset: a new number each time one changes. */
  contents = ++contentsMade;
  /** Its matrix before it last moved, and the frame that was (`MeshBatches.frame`): motion vectors read them. */
  readonly before = new Float32Array(16);
  movedAt = -1;
  private placed = false;
  readonly matrix = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  /** Its world AABB, for per-cascade compaction. */
  readonly box = new Float32Array(6);
  /** Its fade value in a fade batch (written into each pass's fade buffer). */
  fade = 0;
  /** Its lightmap scale-offset in a lightmapped batch. */
  readonly st = new Float32Array([1, 1, 0, 0]);
  constructor(
    readonly key: string,
    readonly draw: DrawKey,
    readonly batch: ThinBatch,
    private readonly owner: { readonly frame: number; readonly touched: Set<ThinPass>; readonly casters: CasterScene },
  ) {
    transformAabb(meshBounds(draw.src), this.matrix, 0, this.box);
  }
  get source(): Mesh {
    return this.batch.source;
  }
  get enabled(): boolean {
    return this.index >= 0;
  }
  setFade(value: number): void {
    if (value === this.fade) return;
    this.fade = value;
    this.changed();
  }
  setLightmapST(st: ArrayLike<number>): void {
    for (let i = 0; i < 4; i++) this.st[i] = st[i]!;
    this.changed();
    const b = this.batch;
    if (this.index >= 0 && b.sts) {
      b.sts.set(this.st, this.index * 4);
      b.dirty = true;
    }
  }
  setMatrix(m: Matrix): void {
    // Where it starts isn't a move; nor does a second one in a frame change where it was last frame.
    if (this.placed && this.movedAt !== this.owner.frame) {
      this.before.set(this.matrix);
      this.movedAt = this.owner.frame;
    }
    this.placed = true;
    this.changed();
    m.copyToArray(this.matrix);
    transformAabb(meshBounds(this.draw.src), this.matrix, 0, this.box);
    if (this.caster >= 0) this.owner.casters.setBox(this.caster, this.box);
    if (this.index >= 0) {
      this.batch.buffer.set(this.matrix, this.index * 16);
      this.batch.dirty = true;
    }
  }
  private changed(): void {
    this.contents = ++contentsMade;
    for (const p of this.passes) this.owner.touched.add(p);
  }
  /** Into the shadow casters, or out of them. */
  cast(on: boolean): void {
    if (on === this.caster >= 0) return;
    const { casters } = this.owner, b = this.batch;
    if (on) {
      if (b.owner < 0) b.owner = casters.addOwner();
      this.caster = casters.add(b.owner, this.box);
    } else {
      casters.remove(this.caster);
      this.caster = -1;
    }
  }
  /** Out of every pass that lists it. */
  leave(): void {
    this.cast(false);
    for (const p of this.passes) {
      p.list.splice(placeOf(p.list, this.id), 1);
      this.owner.touched.add(p);
    }
    this.passes.length = 0;
  }
  setEnabled(on: boolean): void {
    const b = this.batch;
    if (!on) this.leave();
    if (on === this.index >= 0) return;
    if (on) {
      if ((b.slots.length + 1) * 16 > b.buffer.length) {
        const grown = new Float32Array(Math.max(16 * 16, b.buffer.length * 2));
        grown.set(b.buffer);
        b.buffer = grown;
        setThinInstanceMatrices(b.source, b.buffer);
        if (b.sts) {
          const sts = new Float32Array(grown.length / 4);
          sts.set(b.sts);
          b.sts = sts;
          b.source.thinInstanceSetBuffer(LIGHTMAP_ST_ATTRIBUTE, sts, 4, false);
        }
      }
      this.index = b.slots.length;
      b.slots.push(this);
      b.buffer.set(this.matrix, this.index * 16);
      b.sts?.set(this.st, this.index * 4);
    } else {
      // Swap-remove: the last slot moves into this one.
      const last = b.slots.pop()!;
      if (last !== this) {
        last.index = this.index;
        b.slots[this.index] = last;
        b.buffer.set(last.matrix, this.index * 16);
        b.sts?.set(last.st, this.index * 4);
      }
      this.index = -1;
    }
    b.dirty = true;
  }
}

class MeshDrawable implements Drawable {
  private on = true;
  constructor(
    readonly mode: "auto" | "off",
    readonly key: string,
    readonly draw: DrawKey,
    readonly mesh: AbstractMesh,
    readonly source: Mesh,
    private readonly matrix = new Matrix(),
  ) {
    if (draw.fade && mode === "auto") mesh.instancedBuffers[LOD_FADE_ATTRIBUTE] = 0;
    if (draw.lightmap) setLightmapST(mesh, NO_SCALE_OFFSET); // a value until the renderer sets its own
  }
  get enabled(): boolean {
    return this.on;
  }
  setFade(value: number): void {
    if (this.draw.fade && this.mode === "auto") this.mesh.instancedBuffers[LOD_FADE_ATTRIBUTE] = value;
  }
  setLightmapST(st: ArrayLike<number>): void {
    if (this.draw.lightmap) setLightmapST(this.mesh, st);
  }
  setMatrix(m: Matrix): void {
    // Babylon keeps the matrix it's given: each drawable keeps one, refilled when the node moves.
    this.matrix.copyFrom(m);
    this.mesh.freezeWorldMatrix(this.matrix);
  }
  setEnabled(on: boolean): void {
    if (on === this.on) return;
    this.on = on;
    this.mesh.setEnabled(on);
  }
}

const IDENTITY = Matrix.Identity();
/** The scale-offset a lightmapped drawable starts with: UV2 as it is. */
const NO_SCALE_OFFSET = [1, 1, 0, 0] as const;

export class MeshBatches implements CascadeExpander {
  private readonly batches = new Map<string, InstanceBatch | ThinBatch>();
  /** Every Babylon mesh made here (sources, instances, `off` meshes, pass sources): what per-view lists place themselves. */
  private readonly made = new WeakSet<AbstractMesh>();
  /** Each pass source's batch, and each casters pass source's (for `expandCascade`). */
  private readonly passOwner = new WeakMap<AbstractMesh, ThinBatch>();
  private readonly casterOwner = new WeakMap<AbstractMesh, ThinBatch>();
  private now = 0;
  /** Frames so far (`setTime` starts one). */
  frame = 0;
  /** `flush` calls so far: what free instances' ages count in. */
  private frames = 0;
  /** The boxes of everything `CASTERS_PASS` lists, for `begin` (ADR 0739). */
  readonly casters = new CasterScene(() => {
    for (const b of this.batches.values()) if (b.kind === "thin") b.casters++;
  });
  /** Each cascade's number among the casters' queries, by its pass, and when it last drew. */
  private readonly queries = new Map<PassKey, { readonly query: number; used: number }>();
  /** What `expand` fills now (`begin`). */
  private readonly planes: number[] = [];
  private cascade: { readonly pass: PassKey; readonly answer: CasterAnswer } | null = null;
  private sweptAt = -Infinity;
  private passMode = false;
  /** Passes whose list, or something in it, changed since they were last uploaded. */
  readonly touched = new Set<ThinPass>();
  /** Passes that drew something moving: the frame after, last frame's matrices catch up. */
  private readonly moving = new Set<ThinPass>();
  /** Whether passes carry last frame's matrices. */
  private velocity = false;
  /** The sources that draw something, by pass; null: to be found again. */
  private drawing: Map<PassKey, AbstractMesh[]> | null = null;

  constructor(private readonly scene: Scene) {}

  /** A frame starts, at `now` seconds (the feature's frame clock): retention is measured against it. */
  setTime(now: number): void {
    this.frame++;
    this.now = now;
  }

  /**
   * Whether thin batches draw through per-pass sources (levels applied per view, ADR 0542 §3). Turning it off
   * disposes every pass source, so the batches' own sources draw again for every view and shadow map.
   */
  setPassMode(on: boolean): void {
    if (on === this.passMode) return;
    this.passMode = on;
    for (const b of this.batches.values()) {
      if (b.kind !== "thin") continue;
      b.dirty = true;
      if (!on) this.disposePasses(b);
    }
  }

  /** Whether a Babylon mesh is one made here (drawables, batch and pass sources). */
  owns(mesh: AbstractMesh): boolean {
    return this.made.has(mesh);
  }

  /** The batch key of a mesh made here for a batch (its source, or a pass source), or null. */
  keyOf(mesh: AbstractMesh): string | null {
    const pass = this.passOwner.get(mesh);
    if (pass) return pass.key;
    for (const b of this.batches.values()) if (b.source === mesh) return b.key;
    return null;
  }

  /**
   * A drawable for one renderer mesh in the batch `key` describes (made on first use). Starts enabled, at `matrix`
   * (the identity when not given).
   */
  acquire(k: DrawKey, name: string, matrix?: Matrix): Drawable {
    const key = drawKey(k);
    if (k.mode === "off") {
      const mesh = this.makeSource({ ...k, fade: false }, `mesh:${name}`);
      // Drawn alone, it reads its scale-offset from its own instanced buffer value.
      if (k.lightmap) markLightmapSource(mesh, k.lightmap);
      const d = new MeshDrawable("off", key, { ...k, fade: false }, mesh, mesh);
      if (matrix) d.setMatrix(matrix);
      return d;
    }
    const batch = this.batchFor(k, key);
    batch.members++;
    batch.emptySince = -1;
    if (batch.kind === "thin") {
      const d = new ThinDrawable(key, { ...k }, batch, this);
      if (matrix) d.setMatrix(matrix);
      d.setEnabled(true);
      return d;
    }
    const reused = batch.kind === "auto" ? batch.free.pop() : undefined;
    let instance: AbstractMesh;
    if (reused) {
      (batch as InstanceBatch).freedAt.pop();
      reused.name = `mesh:${name}`;
      reused.setEnabled(true);
      instance = reused;
    } else {
      instance = batch.source.createInstance(`mesh:${name}`);
      this.made.add(instance);
    }
    setMeshLayer(instance, k.layer ?? 0); // ADR 0696: each instance is culled by its own mask
    const d = new MeshDrawable("auto", key, { ...k }, instance, batch.source);
    // A taken instance still stands where its last renderer did.
    if (matrix || reused) d.setMatrix(matrix ?? IDENTITY);
    return d;
  }

  /**
   * Make the batch `k` names now, before anything draws in it, and keep it while reserved (ADR 0542 §3: fade batches
   * exist before a first fade, so it doesn't make Babylon meshes). Undo with `unreserve`; `off` keys have no batch.
   */
  reserve(k: DrawKey): void {
    if (k.mode === "off") return;
    const b = this.batchFor(k, drawKey(k));
    b.reserved++;
    b.emptySince = -1;
  }

  /** Undo one `reserve` of `k`: an empty batch is then kept `BATCH_RETAIN_SECONDS` before it goes. */
  unreserve(k: DrawKey): void {
    const b = k.mode === "off" ? undefined : this.batches.get(drawKey(k));
    if (!b || b.reserved <= 0) return;
    if (--b.reserved === 0 && b.members === 0) b.emptySince = this.now;
  }

  /** The batch for `key`, made empty on first use. */
  private batchFor(k: DrawKey, key: string): InstanceBatch | ThinBatch {
    let batch = this.batches.get(key);
    if (!batch) {
      const source = this.makeSource(k, `batch:${k.src.name}`);
      if (k.mode === "thin") {
        source.freezeWorldMatrix(IDENTITY.clone());
        source.alwaysSelectAsActiveMesh = false;
        const buffer = new Float32Array(16 * 16);
        setThinInstanceMatrices(source, buffer);
        const sts = k.lightmap ? new Float32Array(16 * 4) : null;
        if (sts) markLightmapSource(source, k.lightmap!, sts);
        source.thinInstanceCount = 0;
        source.setEnabled(false);
        batch = { kind: "thin", key, draw: { ...k }, source, members: 0, reserved: 0, emptySince: -1, slots: [], buffer, sts, dirty: true, castShadows: k.castShadows, owner: -1, casters: 0, passes: new Map() };
      } else {
        source.isVisible = false; // only its instances draw
        source.isPickable = false;
        if (k.fade) markFadeSource(source);
        if (k.lightmap) markLightmapSource(source, k.lightmap);
        batch = { kind: "auto", key, source, free: [], freedAt: [], members: 0, reserved: 0, emptySince: -1 };
      }
      this.batches.set(key, batch);
    }
    return batch;
  }

  /**
   * Give a drawable back. Its batch goes with its last drawable: at once, or with `retain` after
   * `BATCH_RETAIN_SECONDS` (checked by `flush`), unless a drawable joins it again first.
   */
  release(d: Drawable, retain = false): void {
    if (d.mode === "off") {
      d.source.dispose();
      return;
    }
    const batch = this.batches.get(d.key);
    if (d instanceof ThinDrawable) d.setEnabled(false);
    else if (d.mesh) {
      if (retain && batch?.kind === "auto" && !d.mesh.isDisposed()) {
        // Kept for the batch's next drawable (a level switch elsewhere), disabled meanwhile.
        d.setEnabled(false);
        batch.free.push(d.mesh);
        batch.freedAt.push(this.frames);
      } else d.mesh.dispose();
    }
    if (!batch) return;
    if (--batch.members > 0) return;
    if (retain || batch.reserved > 0) {
      batch.emptySince = this.now;
      return;
    }
    this.disposeBatch(batch);
  }

  /** After syncing: dispose batches empty past their time, upload changed thin-instance buffers and refresh their bounds. */
  flush(): void {
    this.frames++;
    for (const b of this.batches.values()) {
      if (b.kind !== "auto" || !b.free.length) continue;
      // The oldest are at the front.
      let n = 0;
      while (n < b.free.length && this.frames - b.freedAt[n] > FREE_FRAMES) b.free[n++].dispose();
      if (n) {
        b.free.splice(0, n);
        b.freedAt.splice(0, n);
      }
    }
    for (const b of [...this.batches.values()]) {
      if (b.members === 0 && b.reserved === 0 && b.emptySince >= 0 && this.now - b.emptySince > BATCH_RETAIN_SECONDS) this.disposeBatch(b);
    }
    for (const b of this.batches.values()) {
      if (b.kind !== "thin" || !b.dirty) continue;
      b.dirty = false;
      const n = b.slots.length;
      // With per-pass sources the batch's own draws nothing; its slots are kept for when they stop.
      // A fade batch draws only through its pass sources, which carry the fade values.
      b.source.setEnabled(n > 0 && !this.passMode && !b.draw.fade);
      b.source.thinInstanceCount = n;
      if (n === 0 || this.passMode) continue; // `setPassMode` has it uploaded when it draws again
      b.source.thinInstanceBufferUpdated("matrix");
      markThinInstancesChanged(b.source); // ADR 0702: point and spot shadow maps that draw it draw again
      if (b.sts) b.source.thinInstanceBufferUpdated(LIGHTMAP_ST_ATTRIBUTE);
      b.source.thinInstanceRefreshBoundingInfo(false);
    }
  }

  /** Thin batches whose meshes cast shadows (the casters list takes their meshes), without per-pass sources. */
  *thinCasters(): Iterable<Mesh> {
    for (const b of this.batches.values()) if (b.kind === "thin" && b.castShadows && !b.draw.fade && b.slots.length) yield b.source;
  }

  // --- Per-pass thin sources (ADR 0542 §3) ----------------------------------------------------------------------

  /** Empty every pass: each draws nothing until `add` puts drawables in it. A pass not emptied draws on what it lists. */
  beginPasses(): void {
    for (const b of this.batches.values()) {
      if (b.kind !== "thin") continue;
      for (const p of b.passes.values()) {
        if (p.deferred) continue;
        for (const d of p.list) {
          d.passes.length = 0;
          d.cast(false);
        }
        p.list.length = 0;
        this.touched.add(p);
      }
    }
  }

  /**
   * Draw `d` in pass `pass`: a thin drawable goes into its batch's source for the pass, a mesh drawable's own mesh
   * into `meshes` (what the caller lists for the pass).
   */
  add(d: Drawable, pass: PassKey, meshes: AbstractMesh[]): void {
    if (!(d instanceof ThinDrawable)) {
      if (d.mesh) meshes.push(d.mesh);
      return;
    }
    if (pass === CASTERS_PASS && !d.batch.castShadows) return;
    const p = this.pass(d.batch, pass, false);
    if (d.passes.includes(p)) return;
    p.list.splice(placeOf(p.list, d.id), 0, d);
    d.passes.push(p);
    if (pass === CASTERS_PASS) d.cast(true);
    this.touched.add(p);
  }

  /** Take `d` out of every pass. */
  leave(d: Drawable): void {
    if (d instanceof ThinDrawable) d.leave();
  }

  /** Upload the instances of every pass that changed; sources of passes that drew nothing for a while are disposed. */
  endPasses(): void {
    const { touched, moving } = this;
    const velocity = this.scene.needsPreviousWorldMatrices;
    if (velocity !== this.velocity) {
      this.velocity = velocity;
      for (const b of this.batches.values()) if (b.kind === "thin") for (const p of b.passes.values()) if (!p.deferred) touched.add(p);
    }
    for (const p of moving) touched.add(p);
    moving.clear();
    for (const p of touched) {
      const drew = p.count > 0;
      if (this.upload(p, p.list)) moving.add(p);
      const casters = this.casterOwner.get(p.source);
      if (casters) casters.casters++;
      if (drew !== p.count > 0) {
        this.drawing = null;
        p.used = this.now;
      }
    }
    touched.clear();
    if (this.now - this.sweptAt < SWEEP_SECONDS) return;
    this.sweptAt = this.now;
    for (const b of this.batches.values()) {
      if (b.kind !== "thin") continue;
      for (const [key, p] of b.passes) {
        // A cascade's source is filled while its shadow map draws (`expand`), which marks it used.
        if ((!p.deferred && p.count > 0) || this.now - p.used <= PASS_RETAIN_SECONDS) continue;
        this.disposePass(p);
        b.passes.delete(key);
      }
    }
    for (const [key, q] of this.queries) if (this.now - q.used > PASS_RETAIN_SECONDS) this.queries.delete(key);
  }

  /** Append the source meshes that draw something in `pass` (after `endPasses`). */
  passMeshes(pass: PassKey, out: AbstractMesh[]): void {
    if (!this.drawing) {
      this.drawing = new Map();
      for (const b of this.batches.values()) {
        if (b.kind !== "thin") continue;
        for (const [key, p] of b.passes) {
          if (p.deferred || p.count === 0) continue;
          const list = this.drawing.get(key);
          if (list) list.push(p.source);
          else this.drawing.set(key, [p.source]);
        }
      }
    }
    for (const m of this.drawing.get(pass) ?? []) out.push(m);
  }

  /**
   * `CascadeExpander`: find, for every batch at once, the casters whose world AABB reaches cascade `layer` of caster list
   * `list` (`planes`) and is big enough for `size` (ADR 0710, 0739).
   */
  begin(list: number, layer: number, planes: readonly Plane[], size: CasterSize | null): void {
    const pass: PassKey = `cascade:${list}:${layer}`;
    let q = this.queries.get(pass);
    if (!q) {
      const taken = new Set([...this.queries.values()].map((o) => o.query));
      let query = 0;
      while (taken.has(query)) query++;
      this.queries.set(pass, (q = { query, used: 0 }));
    }
    q.used = this.now;
    this.planes.length = 0;
    for (const p of planes) this.planes.push(p.normal.x, p.normal.y, p.normal.z, p.d);
    this.cascade = { pass, answer: this.casters.cull(q.query, this.planes, size) };
  }

  /**
   * A thin batch's casters source becomes its source for the cascade `begin` named, holding only the casters that reach
   * it; nothing when none does. One whose casters are as they were, and the same ones reach the cascade, draws what it holds.
   */
  expand(mesh: AbstractMesh, out: AbstractMesh[]): boolean {
    const b = this.casterOwner.get(mesh);
    if (!b || !this.cascade) return false;
    const { pass, answer } = this.cascade;
    const p = this.pass(b, pass, true);
    const answered = answer.versions[b.owner] ?? 0;
    if (p.filled !== b.casters || p.answered !== answered) {
      p.filled = b.casters;
      p.answered = answered;
      p.list.length = 0;
      for (const d of b.passes.get(CASTERS_PASS)?.list ?? []) if (answer.inside[d.caster]) p.list.push(d);
      this.upload(p, p.list);
    }
    p.used = this.now;
    if (p.count > 0) out.push(p.source);
    return true;
  }

  dispose(): void {
    for (const b of this.batches.values()) {
      if (b.kind === "thin") this.disposePasses(b);
      b.source.dispose();
    }
    this.batches.clear();
    this.casters.dispose();
  }

  private pass(b: ThinBatch, key: PassKey, deferred: boolean): ThinPass {
    let p = b.passes.get(key);
    if (p) return p;
    const source = this.makeSource(b.draw, `batch:${b.draw.src.name}:${key}`);
    source.freezeWorldMatrix(IDENTITY.clone());
    // Its instances are chosen for the pass already (frustum, level, cascade): no culling of the whole.
    source.alwaysSelectAsActiveMesh = true;
    source.isPickable = false;
    const buffer = new Float32Array(16 * 16);
    setThinInstanceMatrices(source, buffer);
    // A fade batch's pass sources draw the crossfade variant, each instance's value beside its matrix.
    const fades = b.draw.fade ? new Float32Array(16) : null;
    if (fades) markFadeSource(source, fades);
    // A lightmapped batch's pass sources read each instance's scale-offset beside its matrix.
    const sts = b.draw.lightmap ? new Float32Array(16 * 4) : null;
    if (sts) markLightmapSource(source, b.draw.lightmap!, sts);
    source.thinInstanceCount = 0;
    source.setEnabled(false);
    p = { source, buffer, previous: null, held: new Float64Array(16), fades, sts, list: [], count: 0, used: this.now, deferred, filled: -1, answered: -1 };
    b.passes.set(key, p);
    this.passOwner.set(source, b);
    if (key === CASTERS_PASS) this.casterOwner.set(source, b);
    return p;
  }

  /**
   * Have a pass's buffers hold `list`: what they hold already stays, so nothing is uploaded for a pass that draws the
   * same. Returns whether something in it moved this frame.
   */
  private upload(p: ThinPass, list: readonly ThinDrawable[]): boolean {
    const n = list.length;
    if (n === 0) {
      if (p.count !== 0) {
        p.count = 0;
        p.source.thinInstanceCount = 0;
        p.source.setEnabled(false);
      }
      return false;
    }
    const velocity = this.scene.needsPreviousWorldMatrices;
    const regrown = n * 16 > p.buffer.length;
    if (regrown) {
      let size = p.buffer.length;
      while (size < n * 16) size *= 2;
      p.buffer = new Float32Array(size);
      p.held = new Float64Array(size / 16);
      if (p.fades) p.fades = new Float32Array(size / 16);
      if (p.sts) p.sts = new Float32Array(size / 4);
    }
    const newPrevious = velocity !== !!p.previous || (velocity && regrown);
    if (newPrevious) {
      p.previous = velocity ? new Float32Array(p.buffer.length) : null;
      p.held.fill(0);
    }
    const { buffer, previous, held, fades, sts } = p;
    let changed = p.count !== n, moved = false;
    for (let i = 0; i < n; i++) {
      const d = list[i]!;
      const moving = previous !== null && d.movedAt === this.frame;
      if (moving) moved = true;
      // The frame after a move writes it again: last frame's matrix is this one's then.
      const contents = moving ? -d.contents : d.contents;
      if (held[i] === contents) continue;
      held[i] = contents;
      changed = true;
      buffer.set(d.matrix, i * 16);
      previous?.set(moving ? d.before : d.matrix, i * 16);
      if (fades) fades[i] = d.fade;
      sts?.set(d.st, i * 4);
    }
    if (!changed) return moved;
    if (regrown) {
      setThinInstanceMatrices(p.source, buffer);
      if (fades) p.source.thinInstanceSetBuffer(LOD_FADE_ATTRIBUTE, fades, 1, false);
      if (sts) p.source.thinInstanceSetBuffer(LIGHTMAP_ST_ATTRIBUTE, sts, 4, false);
    }
    // Given the previous matrices, Babylon doesn't copy this frame's over them before the GPU has drawn with them.
    if (newPrevious || regrown) p.source.thinInstanceSetBuffer("previousMatrix", previous, 16, false);
    p.source.thinInstanceCount = n;
    markThinInstancesChanged(p.source); // ADR 0702
    if (!regrown) {
      p.source.thinInstanceBufferUpdated("matrix");
      if (previous && !newPrevious) p.source.thinInstanceBufferUpdated("previousMatrix");
      if (fades) p.source.thinInstanceBufferUpdated(LOD_FADE_ATTRIBUTE);
      if (sts) p.source.thinInstanceBufferUpdated(LIGHTMAP_ST_ATTRIBUTE);
    }
    if (p.count === 0) p.source.setEnabled(true);
    p.count = n;
    return moved;
  }

  private disposePass(p: ThinPass): void {
    const casters = this.casterOwner.has(p.source);
    if (!p.deferred) {
      for (const d of p.list) {
        d.passes.splice(d.passes.indexOf(p), 1);
        if (casters) d.cast(false);
      }
    }
    this.touched.delete(p);
    this.moving.delete(p);
    this.drawing = null;
    p.source.dispose();
  }

  private disposePasses(b: ThinBatch): void {
    for (const p of b.passes.values()) this.disposePass(p);
    b.passes.clear();
  }

  private disposeBatch(b: InstanceBatch | ThinBatch): void {
    if (b.kind === "thin") {
      this.disposePasses(b);
      if (b.owner >= 0) this.casters.removeOwner(b.owner);
    }
    b.source.dispose();
    this.batches.delete(b.key);
  }

  private makeSource(k: DrawKey, name: string): Mesh {
    const mesh = meshOf(this.scene, name, k.src);
    // The first fade batch drawing a material gives it the crossfade plugin (ADR 0542 §4).
    if (k.fade) addLodFade(k.material);
    mesh.material = k.material;
    if (k.material instanceof MultiMaterial) modelSubMeshes(k.src, mesh);
    mesh.receiveShadows = k.receiveShadows;
    mesh.applyFog = k.applyFog;
    setMeshLayer(mesh, k.layer ?? 0); // ADR 0696: the batch's layer
    this.made.add(mesh);
    return mesh;
  }
}
