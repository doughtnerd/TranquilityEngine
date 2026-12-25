/**
 * Decal drawing (ADR 0395), renderer-neutral: `DecalProjector`s and pooled 3D decals become instances of decal
 * batches (one per look and order) through the renderer core's `DecalHost`; `Decal2D`s and pooled 2D decals become
 * layered quads through its `QuadBatchHost` (one batch per texture and draw order, or one per decal that clips itself
 * to a sprite). The renderer knows boxes and quads; this module knows decals. It is the Decals plugin's render feature
 * (ADR 0130, 0418), loaded by the renderer from the loader the plugin registers, so it stays out of the `myco` module.
 * No Babylon here (ADR 0075): it's unit-tested against fake hosts.
 */
import type { Component } from "../../../engine/core/Component";
import { Mat4 } from "../../../engine/core/math";
import { ReusedFloats } from "../../../engine/core/reusedFloats";
import type { World } from "../../../engine/core/World";
import { defineRenderFeature, type DrawnNode, type FeatureSyncContext, type RenderFeature, type RenderFeatureFactory, type WarmItem } from "../../../engine/render/feature";
import { type Camera, SpriteRenderer } from "../../../engine/render/components";
import { DECAL_AFFECTS_ALL, type DecalBatch, type DecalHost, type DecalLook } from "../../../engine/render/decals";
import type { QuadBatch, QuadBatchHost, QuadMask } from "../../../engine/render/quadBatches";
import { spriteFrame } from "../../../engine/render/spriteFrame";
import { Assets } from "../../../engine/scene/Assets";
import type { WarmContent, WarmDecal } from "../../../engine/scene/warmUp";
import type { GameObject } from "../../../engine/core/GameObject";
import { splitSpriteRef, type ImportSettings } from "../../../engine/scene/importSettings";
import { wholeOrder } from "../../../engine/core/wholeOrder";
import { Decal2D, DecalProjector } from "./components";
import { decalPoolOf, type PooledDecal } from "./Decals";
import { renderSpace } from "../../../engine/render/renderOrigin";

/** What the decal drawing borrows from the renderer. */
export interface DecalsHost {
  readonly decals: DecalHost;
  readonly quads: QuadBatchHost;
  /** The project's pixels per unit (a sprite's default scale). */
  pixelsPerUnit(): number;
  /** The main view camera when the sync context has none yet (distance fades are measured from it), or null: no fades. */
  viewCamera(): Camera | null;
}

/** Where the warmer asks a decal's warm batch to sit: just past the view camera's near plane (it passes the backend's `position`). */
type WarmPosition = { readonly x: number; readonly y: number; readonly z: number };

/**
 * What a warm item's `build` hands the backend's warmer (ADR 0080): no meshes of its own (a decal batch is drawn by the
 * renderer's passes), whether its look has loaded, and how to free it. The warmer's own parts type has the same members.
 */
interface WarmParts {
  readonly meshes: readonly never[];
  ready(): boolean;
  dispose(): void;
}

/** A placed decal drawn now (ADR 0276): a projector's box (column-major unit-cube-to-world), or a 2D decal's quad batch (which reports its place). */
type DrawnDecal =
  | { readonly component: DecalProjector; readonly kind: "box"; readonly matrix: Float32Array }
  | { readonly component: Decal2D; readonly kind: "quads"; readonly batch: QuadBatch };

/**
 * The decals of one look and order: a batch and its instances, kept between syncs and filled from the start in each
 * (ADR 0821 gap 22). The arrays handed to the batch are the same ones while its decal count holds.
 */
interface Boxes {
  readonly batch: DecalBatch;
  order: number;
  /** The sync that last had a decal (or a projector, ADR 0815) of it. */
  seen: number;
  count: number;
  readonly matrices: ReusedFloats;
  readonly colors: ReusedFloats;
  readonly uvs: ReusedFloats;
  readonly angles: ReusedFloats;
  readonly edges: ReusedFloats;
}

/** What is kept for a placed projector: its look and batch key (made again when a field of them changes) and what `drawn` reports. */
interface Placed {
  seen: number;
  /** The projector's look fields and order when `look` and `key` were made. */
  readonly from: { -readonly [K in keyof LookFields]: LookFields[K] };
  order: number;
  look: DecalLook;
  key: string;
  readonly drawn: { readonly component: DecalProjector; readonly kind: "box"; readonly matrix: Float32Array };
}

/** The 2D decals of one batch, kept between syncs and filled from the start in each. */
interface Quads {
  batch: QuadBatch | null;
  seen: number;
  texture: string;
  sortingLayer: string;
  orderInLayer: number;
  /** Its sort point's world height (ADR 0440: counts in a y-sorted layer, where only quads at one height share a batch). */
  y: number;
  /** Its 2D material asset (ADR 0399: "" the default, Sprite Lit). */
  material: string;
  mask: QuadMask | null;
  /** How many quads it holds this sync. */
  count: number;
  /** A vertex written this sync differs from what was there; with `handedCount` and `handedTexture`, whether the batch is handed its triangles again. */
  changed: boolean;
  handedCount: number;
  handedTexture: string;
  readonly positions: ReusedFloats;
  readonly uvs: ReusedFloats;
  readonly colors: ReusedFloats;
  /** The Decal2D Components it holds this sync (for `drawn`), `ownerCount` of them, and what `drawn` reports for each. */
  ownerCount: number;
  readonly owners: Decal2D[];
  readonly drawn: Extract<DrawnDecal, { kind: "quads" }>[];
}

/** A size as a Decal2D holds it (a Vector2) or a spawned decal's, kept in this shape. */
interface Size2 {
  readonly x: number;
  readonly y: number;
}

/**
 * A sprite's frame as a decal draws it (its size, pivot and UVs), worked out again only when what it comes from
 * changes (ADR 0821 gap 22): the sprite, the image's import settings and pixel size, the pixels per unit, a size.
 */
class KeptFrame {
  private parts: object | null = null;
  private settings: ImportSettings | null = null;
  private pixelsWide = -1;
  private pixelsHigh = -1;
  private componentPpu = -1;
  private projectPpu = -1;
  private sized = false;
  private sizeX = 0;
  private sizeY = 0;
  w = 1;
  h = 1;
  pivotX = 0.5;
  pivotY = 0.5;
  u0 = 0;
  v0 = 0;
  u1 = 1;
  v1 = 1;

  /** The frame of sprite `parts` (a `splitSpriteRef`) of an image `pixelsWide` × `pixelsHigh` with `settings`; `size`, when given, replaces its size. */
  of(parts: { readonly slice: string | null }, settings: ImportSettings, pixelsWide: number, pixelsHigh: number, componentPpu: number, projectPpu: number, size: Size2 | null): void {
    const sized = size !== null, sizeX = size ? size.x : 0, sizeY = size ? size.y : 0;
    if (
      this.parts === parts && this.settings === settings && this.pixelsWide === pixelsWide && this.pixelsHigh === pixelsHigh &&
      this.componentPpu === componentPpu && this.projectPpu === projectPpu && this.sized === sized && this.sizeX === sizeX && this.sizeY === sizeY
    ) return;
    this.parts = parts;
    this.settings = settings;
    this.pixelsWide = pixelsWide;
    this.pixelsHigh = pixelsHigh;
    this.componentPpu = componentPpu;
    this.projectPpu = projectPpu;
    this.sized = sized;
    this.sizeX = sizeX;
    this.sizeY = sizeY;
    const frame = spriteFrame(settings, parts.slice, pixelsWide, pixelsHigh, { component: componentPpu, project: projectPpu }, size);
    this.w = frame.size[0];
    this.h = frame.size[1];
    this.pivotX = frame.pivot[0];
    this.pivotY = frame.pivot[1];
    this.u0 = frame.uv ? frame.uv[0] : 0;
    this.v0 = frame.uv ? frame.uv[1] : 0;
    this.u1 = frame.uv ? frame.uv[2] : 1;
    this.v1 = frame.uv ? frame.uv[3] : 1;
  }

  /** No image: `size` or a unit square, about its centre, with the whole texture's UVs. */
  plain(size: Size2 | null): void {
    this.parts = null;
    this.w = size ? size.x : 1;
    this.h = size ? size.y : 1;
    this.pivotX = this.pivotY = 0.5;
    this.u0 = this.v0 = 0;
    this.u1 = this.v1 = 1;
  }
}

/**
 * What is kept for one 2D decal, placed or spawned (ADR 0821 gap 22): its frame, its batch key with what the key was
 * made from, and its mask, each made again only when it would differ.
 */
interface Stamp {
  seen: number;
  /** A placed Decal2D's own batch key (`c` and its node's entity); null for a spawned decal, which shares batches. */
  readonly own: string | null;
  readonly entity: number;
  /** A spawned decal's explicit size. */
  readonly size: Size2 | null;
  readonly frame: KeptFrame;
  /** Its receiver's sprite's frame, once it has been clipped by one. */
  clipFrame: KeptFrame | null;
  mask: QuadMask | null;
  key: string;
  keyImage: string;
  keyLayer: string;
  keyOrder: number;
  keyY: number;
  keyYSorted: boolean;
  /** The entity of the receiver that masks it, or -1. */
  keyReceiver: number;
  keyMaterial: string;
}

const newStamp = (own: string | null, entity: number, size: Size2 | null): Stamp => ({
  seen: 0, own, entity, size, frame: new KeptFrame(), clipFrame: null, mask: null,
  key: "", keyImage: "", keyLayer: "", keyOrder: 0, keyY: 0, keyYSorted: false, keyReceiver: -1, keyMaterial: "",
});

/** Passed where a host wants to be told of a texture's arrival and the decals ask again each sync anyway. */
const NOTHING = (): void => {};

/** Write `v` at `a[i]`; whether that changed what it held (as stored: a float). */
function put(a: Float32Array, i: number, v: number): boolean {
  const was = a[i]!;
  a[i] = v;
  return a[i] !== was;
}

const quadIndexCache = new Map<number, Uint32Array>();
function quadIndices(quads: number): Uint32Array {
  let idx = quadIndexCache.get(quads);
  if (idx) return idx;
  idx = new Uint32Array(quads * 6);
  for (let q = 0; q < quads; q++) idx.set([q * 4, q * 4 + 1, q * 4 + 2, q * 4, q * 4 + 2, q * 4 + 3], q * 6);
  if (quadIndexCache.size > 256) quadIndexCache.clear();
  quadIndexCache.set(quads, idx);
  return idx;
}

const box = new Float64Array(16);
const tmp = new Float64Array(16);
const inv = new Float64Array(16);
// A projector's pivot and size, and the eye, for one sync.
const pivot = [0, 0, 0];
const size = [0, 0, 0];
const NO_ROTATION = [0, 0, 0, 1];
const eyeAt: [number, number, number] = [0, 0, 0];
const SORT = { y: 0 };
/**
 * One decal's numbers on their way into a batch (`addInstance`): its alpha, UV scale and offset, angle fade cosines
 * and edge fade. Written and read within one step of a sync: a number passed as an argument is made on the heap.
 */
const one = new Float64Array(10);
const ALPHA = 0, UV = 1, ANGLES = 5, EDGES = 7;

/** @internal Decals: the Decals plugin's render feature. Syncs in `effects`, after the content and the lighting rig. */
export class DecalRenderer implements RenderFeature {
  private readonly boxes = new Map<string, Boxes>();
  private readonly quads = new Map<string, Quads>();
  private readonly placed = new Map<DecalProjector, Placed>();
  private readonly stamps = new Map<Decal2D, Stamp>();
  private readonly spawnedStamps = new WeakMap<PooledDecal, Stamp>();
  /** A spawned 3D decal's look and batch key, by the look object it was spawned with (which never changes). */
  private readonly spawned = new WeakMap<PooledDecal["look"], { readonly look: DecalLook; readonly key: string }>();
  /**
   * What `drawn` reports, filled from the start each sync to `drawnCount`. Neither this list nor a batch's owners is
   * emptied first: an array set to no length gives up its room, and the next push makes it again.
   */
  private readonly drawnNow: DrawnDecal[] = [];
  private drawnCount = 0;
  private ready = true;
  private readonly counts = { projectors: 0, decals2D: 0, pooled: 0, batches: 0 };
  /** Counts the syncs: what this one didn't find is dropped at its end. */
  private pass = 0;

  constructor(private readonly host: DecalsHost) {}

  /** Draw the World's decals as seen from the main view camera (distance fades), or without fades when there's none. */
  sync(world: World, ctx?: FeatureSyncContext): void {
    this.pass++;
    const view = ctx?.view ?? this.host.viewCamera();
    let eye: readonly [number, number, number] | null = null;
    if (view?.node.transform) {
      const m = renderSpace(world).matrix(world, view.node.entity), o = view.node.entity * 16;
      eyeAt[0] = m[o + 12]!;
      eyeAt[1] = m[o + 13]!;
      eyeAt[2] = m[o + 14]!;
      eye = eyeAt;
    }
    this.ready = true;
    this.drawnCount = 0;
    const pool = decalPoolOf(world, false);
    let projectors = 0, decals2D = 0;

    // --- 3D -----------------------------------------------------------------------------------------
    const placed = world._componentsOfType(DecalProjector);
    for (let i = 0; i < placed.length; i++) {
      const p = placed[i]!;
      if (!p.isActiveAndEnabled || !p.node.transform) continue;
      const e = p.node.entity, m = renderSpace(world).matrix(world, e);
      pivot[0] = p.pivot.x;
      pivot[1] = p.pivot.y;
      pivot[2] = p.pivot.z;
      size[0] = p.size.x;
      size[1] = p.size.y;
      size[2] = p.size.z;
      Mat4.compose(tmp, 0, pivot, 0, NO_ROTATION, 0, size, 0);
      Mat4.multiply(box, 0, m as unknown as Float64Array, e * 16, tmp, 0);
      const fade = distanceFade(box, eye, p);
      const alpha = p.color.a * clamp01(p.opacity) * fade;
      const kept = this.placedOf(p);
      kept.drawn.matrix.set(box);
      this.drawnNow[this.drawnCount++] = kept.drawn;
      projectors++;
      // ADR 0815: its batch stays while the projector is there, empty when it shows nothing (out of range, faded out),
      // so the passes and targets its look needs follow the scene and not the view.
      const boxes = this.boxesOf(kept.key, kept.look, kept.order);
      if (alpha <= 0) continue;
      one[ALPHA] = alpha;
      one[UV] = p.uvScale.x;
      one[UV + 1] = p.uvScale.y;
      one[UV + 2] = p.uvOffset.x;
      one[UV + 3] = p.uvOffset.y;
      one[ANGLES] = Math.cos(p.angleFade.x);
      one[ANGLES + 1] = Math.cos(p.angleFade.y);
      one[EDGES] = p.edgeFade.x;
      one[EDGES + 1] = p.edgeFade.y;
      one[EDGES + 2] = p.edgeFade.z;
      addInstance(boxes, box, p.color);
    }
    const decals3D = pool?.decals3D;
    for (let i = 0; decals3D && i < decals3D.length; i++) {
      const d = decals3D[i]!;
      if (!d.alive) continue;
      if (!placeOf(world, d, box)) continue;
      const alpha = d.color.a * clamp01(d.opacity) * d.fade();
      if (alpha <= 0) continue;
      // A flat box (a scale of 0) has no inverse for the shader to project through: nothing to draw, and no batch for it.
      if (!Mat4.invert(inv, 0, box, 0)) continue;
      let look = this.spawned.get(d.look);
      if (!look) {
        const made: DecalLook = { material: d.look.material, texture: d.look.texture, blend: d.look.blend };
        this.spawned.set(d.look, (look = { look: made, key: `${lookKey(made)}|${d.look.order}` }));
      }
      one[ALPHA] = alpha;
      one.set(d.uv, UV);
      one.set(d.angles, ANGLES);
      one.set(d.edges, EDGES);
      addInstance(this.boxesOf(look.key, look.look, d.look.order), box, d.color);
    }

    // --- 2D -----------------------------------------------------------------------------------------
    const stamps = world._componentsOfType(Decal2D);
    for (let i = 0; i < stamps.length; i++) {
      const c = stamps[i]!;
      if (!c.isActiveAndEnabled || !c.node.transform) continue;
      const e = c.node.entity, m = renderSpace(world).matrix(world, e);
      const receiver = c.clip === "parentSprite" ? c.node.parent : null;
      let stamp = this.stamps.get(c);
      if (!stamp || stamp.entity !== e) this.stamps.set(c, (stamp = newStamp(`c${e}`, e, null)));
      stamp.seen = this.pass;
      one[ALPHA] = clamp01(c.opacity);
      const quads = this.addQuad(stamp, c.sprite, c.sortingLayer, c.orderInLayer, m, e * 16, c.size || null, c.color, receiver, c.material);
      if (quads) {
        quads.owners[quads.ownerCount++] = c;
        decals2D++;
      }
    }
    const decals2 = pool?.decals2D;
    for (let i = 0; decals2 && i < decals2.length; i++) {
      const d = decals2[i]!;
      if (!d.alive || d.anchorGone()) continue; // its clip node was destroyed since the pool last aged it
      Mat4.copy(box, 0, d.matrix, 0);
      let stamp = this.spawnedStamps.get(d);
      if (!stamp) this.spawnedStamps.set(d, (stamp = newStamp(null, -1, d.size2D ? { x: d.size2D[0], y: d.size2D[1] } : null)));
      one[ALPHA] = clamp01(d.opacity) * d.fade();
      this.addQuad(stamp, d.look.sprite, d.look.sortingLayer, d.look.orderInLayer, box, 0, stamp.size, d.color, d.clip);
    }

    // --- hand the batches over ----------------------------------------------------------------------
    this.boxes.forEach(this.handBoxes);
    this.quads.forEach(this.handQuads);
    this.placed.forEach(this.dropUnseen);
    this.stamps.forEach(this.dropUnseenStamp);
    if (this.drawnNow.length > this.drawnCount) this.drawnNow.length = this.drawnCount;
    const counts = this.counts;
    counts.projectors = projectors;
    counts.decals2D = decals2D;
    counts.pooled = pool?.count ?? 0;
    counts.batches = this.boxes.size + this.quads.size;
  }

  /** What is kept for projector `p`, its look and batch key made again when a field of them changed. */
  private placedOf(p: DecalProjector): Placed {
    let kept = this.placed.get(p);
    if (!kept) {
      const look = projectorLook(p);
      const from = {} as Placed["from"];
      copyLookFields(from, p);
      this.placed.set(p, (kept = { seen: 0, from, order: p.order, look, key: `${lookKey(look)}|${p.order}`, drawn: { component: p, kind: "box", matrix: new Float32Array(16) } }));
    } else if (kept.order !== p.order || !sameLookFields(kept.from, p)) {
      copyLookFields(kept.from, p);
      kept.order = p.order;
      kept.look = projectorLook(p);
      kept.key = `${lookKey(kept.look)}|${p.order}`;
    }
    kept.seen = this.pass;
    return kept;
  }

  /** The decals of `look` at `order` (batch key `key`) gathered so far this sync: empty on the first ask of a sync, their batch made on the first ask of all (it is kept while asked for, ADR 0815). */
  private boxesOf(key: string, look: DecalLook, order: number): Boxes {
    let b = this.boxes.get(key);
    if (!b) {
      b = { batch: this.host.decals.createBatch(key, look), order, seen: 0, count: 0, matrices: new ReusedFloats(), colors: new ReusedFloats(), uvs: new ReusedFloats(), angles: new ReusedFloats(), edges: new ReusedFloats() };
      this.boxes.set(key, b);
    }
    if (b.seen !== this.pass) {
      b.seen = this.pass;
      b.count = 0;
      b.order = order;
    }
    return b;
  }

  private readonly handBoxes = (b: Boxes, key: string): void => {
    if (b.seen !== this.pass) {
      b.batch.dispose();
      this.boxes.delete(key);
      return;
    }
    const n = b.count;
    b.batch.setOrder(b.order);
    b.batch.setInstances(n, b.matrices.sized(n * 16), b.colors.sized(n * 4), b.uvs.sized(n * 4), b.angles.sized(n * 2), b.edges.sized(n * 3));
    b.batch.setVisible(true);
    if (!b.batch.loaded()) this.ready = false;
  };

  private readonly handQuads = (q: Quads, key: string): void => {
    if (q.seen !== this.pass) {
      q.batch?.dispose();
      this.quads.delete(key);
      return;
    }
    let batch = q.batch;
    if (!batch) {
      q.batch = batch = this.host.quads.createBatch(`decal2d:${key}`);
      q.changed = true;
    }
    SORT.y = q.y;
    batch.setOrder(q.sortingLayer, q.orderInLayer, SORT);
    batch.setMaterial(q.material);
    // Its triangles only when a vertex, their number or the texture changed: the arrays are the same ones while the number holds.
    if (q.changed || q.count !== q.handedCount || q.texture !== q.handedTexture) {
      batch.setTriangles(q.texture, q.positions.sized(q.count * 12), q.uvs.sized(q.count * 8), quadIndices(q.count), q.colors.sized(q.count * 16));
      q.changed = false;
      q.handedCount = q.count;
      q.handedTexture = q.texture;
    }
    batch.setTint("#ffffff", 1);
    batch.setMask(q.mask);
    batch.setMatrix(IDENTITY);
    batch.setVisible(true);
    if (q.owners.length > q.ownerCount) q.owners.length = q.ownerCount;
    if (q.drawn.length > q.ownerCount) q.drawn.length = q.ownerCount;
    for (let i = 0; i < q.ownerCount; i++) {
      const owner = q.owners[i]!;
      let drawn = q.drawn[i];
      if (!drawn || drawn.component !== owner || drawn.batch !== batch) q.drawn[i] = drawn = { component: owner, kind: "quads", batch };
      this.drawnNow[this.drawnCount++] = drawn;
    }
  };

  private readonly dropUnseen = (kept: Placed, p: DecalProjector): void => {
    if (kept.seen !== this.pass) this.placed.delete(p);
  };

  private readonly dropUnseenStamp = (stamp: Stamp, c: Decal2D): void => {
    if (stamp.seen !== this.pass) this.stamps.delete(c);
  };

  /**
   * Add a 2D decal's quad (its pivot frame `m` at `mo`, column-major; its opacity in `one`) to the batch it belongs to:
   * its own (a placed Decal2D's `stamp.own`), else the one for its texture, draw order and receiver. Null while its
   * texture loads.
   */
  private addQuad(
    stamp: Stamp,
    sprite: string,
    layer: string,
    orderInLayer: number,
    m: ArrayLike<number>,
    mo: number,
    size: Size2 | null,
    color: { r: number; g: number; b: number; a: number },
    receiver: GameObject | null,
    material = "",
  ): Quads | null {
    const parts = splitSpriteRef(sprite);
    const image = parts.path;
    const frame = stamp.frame;
    if (image) {
      const px = this.host.quads.textureSize(image, NOTHING);
      if (!px) {
        this.ready = false;
        return null;
      }
      frame.of(parts, Assets.importSettings(image), px[0], px[1], 0, this.host.pixelsPerUnit(), size);
    } else frame.plain(size);
    const w = frame.w, h = frame.h, pvx = frame.pivotX, pvy = frame.pivotY;
    // In a y-sorted layer (ADR 0440) its sort point is its pivot's world height, so only decals at one height share a batch.
    const y = m[mo + 13]!;
    // Keyed by the whole order it draws at (ADR 0657, 0662): orders 1.2 and 1.4 draw at one place, so they share a batch.
    const order = wholeOrder(orderInLayer);
    let mask: QuadMask | null = null;
    if (receiver) {
      const given = this.maskOf(stamp, receiver, m[mo + 14]!);
      if (given === undefined) return null; // the receiver's texture is loading
      mask = given;
    }
    // A placed Decal2D draws in a batch of its own (picked and framed by itself); spawned ones share by texture, order and receiver.
    let key = stamp.own;
    if (key === null) {
      const ySorted = this.host.quads.ySorted(layer);
      const masker = mask && receiver ? receiver.entity : -1;
      if (
        stamp.key === "" || stamp.keyImage !== image || stamp.keyLayer !== layer || stamp.keyOrder !== order || stamp.keyYSorted !== ySorted ||
        (ySorted && stamp.keyY !== y) || stamp.keyReceiver !== masker || stamp.keyMaterial !== material
      ) {
        const sortKey = `${layer}|${order}` + (ySorted ? `|y${y}` : "");
        stamp.key = (masker >= 0 ? `${image}|${sortKey}|r${masker}` : `${image}|${sortKey}`) + (material ? `|${material}` : "");
        stamp.keyImage = image;
        stamp.keyLayer = layer;
        stamp.keyOrder = order;
        stamp.keyYSorted = ySorted;
        stamp.keyY = y;
        stamp.keyReceiver = masker;
        stamp.keyMaterial = material;
      }
      key = stamp.key;
    }
    let q = this.quads.get(key);
    if (!q) {
      q = {
        batch: null, seen: 0, texture: image, sortingLayer: layer, orderInLayer: order, y, material, mask: null, count: 0, changed: true, handedCount: -1, handedTexture: "",
        positions: new ReusedFloats(), uvs: new ReusedFloats(), colors: new ReusedFloats(), ownerCount: 0, owners: [], drawn: [],
      };
      this.quads.set(key, q);
    }
    if (q.seen !== this.pass) {
      // The first quad of this sync decides what the batch is drawn with.
      q.seen = this.pass;
      q.count = 0;
      q.ownerCount = 0;
      q.texture = image;
      q.sortingLayer = layer;
      q.orderInLayer = order;
      q.y = y;
      q.material = material;
      q.mask = mask;
    }
    const at = q.count++;
    const positions = q.positions.room(q.count * 12), uvs = q.uvs.room(q.count * 8), colors = q.colors.room(q.count * 16);
    const a = color.a * one[ALPHA]!;
    let changed = false;
    for (let corner = 0; corner < 4; corner++) {
      const right = corner === 1 || corner === 2, top = corner >= 2;
      const lx = (right ? 1 - pvx : -pvx) * w, ly = (top ? 1 - pvy : -pvy) * h;
      const v = at * 4 + corner;
      if (put(positions, v * 3, m[mo]! * lx + m[mo + 4]! * ly + m[mo + 12]!)) changed = true;
      if (put(positions, v * 3 + 1, m[mo + 1]! * lx + m[mo + 5]! * ly + m[mo + 13]!)) changed = true;
      if (put(positions, v * 3 + 2, m[mo + 2]! * lx + m[mo + 6]! * ly + m[mo + 14]!)) changed = true;
      if (put(uvs, v * 2, right ? frame.u1 : frame.u0)) changed = true;
      if (put(uvs, v * 2 + 1, top ? frame.v1 : frame.v0)) changed = true;
      if (put(colors, v * 4, color.r)) changed = true;
      if (put(colors, v * 4 + 1, color.g)) changed = true;
      if (put(colors, v * 4 + 2, color.b)) changed = true;
      if (put(colors, v * 4 + 3, a)) changed = true;
    }
    if (changed) q.changed = true;
    return q;
  }

  /**
   * The mask a receiver node's sprite gives (ADR 0395): its texture, and the map from world XY (at height `z`) to its
   * UV, through the node's inverse world matrix and the sprite's size, pivot, flips and slice. Null when the node has
   * no sprite (the decal draws unclipped); undefined while the sprite's texture loads. The decal's last mask again
   * while it would be the same.
   */
  private maskOf(stamp: Stamp, node: GameObject, z: number): QuadMask | null | undefined {
    const s = node.getComponent(SpriteRenderer);
    if (!s || !s.isActiveAndEnabled || !s.sprite || !node.transform) return null;
    const parts = splitSpriteRef(s.sprite);
    const image = parts.path;
    if (!image) return null;
    const px = this.host.quads.textureSize(image, NOTHING);
    if (!px) {
      this.ready = false;
      return undefined;
    }
    const frame = (stamp.clipFrame ??= new KeptFrame());
    frame.of(parts, Assets.importSettings(image), px[0], px[1], s.pixelsPerUnit, this.host.pixelsPerUnit(), s.size);
    const world = node.world, e = node.entity;
    if (!Mat4.invert(inv, 0, renderSpace(world).matrix(world, e) as unknown as Float64Array, e * 16)) return null;
    const W = (s.flipX ? -1 : 1) * frame.w, H = (s.flipY ? -1 : 1) * frame.h;
    const du = frame.u1 - frame.u0, dv = frame.v1 - frame.v0;
    const cx = inv[8]! * z + inv[12]!, cy = inv[9]! * z + inv[13]!;
    const u0 = (du * inv[0]!) / W, u1 = (du * inv[4]!) / W, u2 = du * (cx / W + frame.pivotX) + frame.u0;
    const v0 = (dv * inv[1]!) / H, v1 = (dv * inv[5]!) / H, v2 = dv * (cy / H + frame.pivotY) + frame.v0;
    const kept = stamp.mask;
    if (kept && kept.texture === image) {
      const uv = kept.uv;
      if (uv[0] === u0 && uv[1] === u1 && uv[2] === u2 && uv[3] === v0 && uv[4] === v1 && uv[5] === v2) return kept;
    }
    return (stamp.mask = { texture: image, uv: [u0, u1, u2, v0, v1, v2] });
  }

  /**
   * ADR 0276: each placed projector as its box (not picked: a click on a wall selects the wall) and each placed 2D decal
   * as its quad batch, picked at the place it reports (ADR 0445). Spawned decals have no node and aren't reported.
   */
  *drawn(): Iterable<DrawnNode> {
    for (let i = 0; i < this.drawnCount; i++) {
      const d = this.drawnNow[i]!;
      if (d.kind === "box") yield { component: d.component, shape: { kind: "box", matrix: d.matrix }, order: 0, pickable: false };
      else yield { component: d.component, shape: { kind: "quads", batches: [d.batch] } };
    }
  }

  /**
   * ADR 0698, ADR 0785 §6: one warm item per decal look the content's DecalProjectors draw (their saved data), so a
   * DBuffer decal's, a graph decal's and an emissive graph's copy's pipelines are made before play draws them.
   */
  warm(content: WarmContent): WarmItem[] {
    const items: WarmItem[] = [];
    const keys = new Set<string>();
    for (const data of content.decals ?? []) {
      const look = savedLook(data);
      const key = `decal|${lookKey(look)}`;
      if (keys.has(key)) continue;
      keys.add(key);
      items.push({ key, build: (_at: unknown, position: WarmPosition): WarmParts => this.warmBatch(key, look, position) });
    }
    return items;
  }

  /**
   * A batch of `look` holding one decal: a box of `WARM_DECAL_SIZE` at `position` (just past the camera's near plane),
   * with no opacity, so the DBuffer pass (or the decal queue) draws it and makes its pipeline while nothing shows.
   * Handed over again until its look has loaded: an alpha graph decal's emissive copy is made once its graph is found
   * to emit (`BabylonDecals`), and is drawn from then on.
   */
  private warmBatch(key: string, look: DecalLook, position: WarmPosition): WarmParts {
    const batch = this.host.decals.createBatch(`warm:${key}`, look);
    const s = WARM_DECAL_SIZE;
    const matrix = new Float32Array([s, 0, 0, 0, 0, s, 0, 0, 0, 0, s, 0, position.x, position.y, position.z, 1]);
    const place = () => batch.setInstances(1, matrix, WARM_COLOR, WARM_UV, WARM_ANGLES);
    batch.setVisible(true);
    place();
    return {
      meshes: [],
      ready: () => {
        place();
        return batch.loaded();
      },
      dispose: () => batch.dispose(),
    };
  }

  loaded(): boolean {
    return this.ready;
  }

  diagnostics(): { projectors: number; decals2D: number; pooled: number; batches: number } {
    return { ...this.counts };
  }

  /** A placed decal went: what is kept for a projector goes now; batches are per look, so the next sync drops it from them. */
  release(c: Component): void {
    this.placed.delete(c as DecalProjector);
    this.stamps.delete(c as Decal2D);
  }

  dispose(): void {
    for (const b of this.boxes.values()) b.batch.dispose();
    for (const q of this.quads.values()) q.batch?.dispose();
    this.boxes.clear();
    this.quads.clear();
    this.placed.clear();
    this.stamps.clear();
    this.drawnNow.length = this.drawnCount = 0;
  }
}

declare module "../../../engine/render/RenderSurface" {
  interface RenderFeatureDiagnostics {
    /** The Decals plugin's (ADR 0395): placed projectors and 2D decals drawn, spawned decals in the pool, and batches. */
    decals?: { projectors: number; decals2D: number; pooled: number; batches: number };
  }
}

/** @internal Builds the feature from the renderer's shared services: the decal volumes, the quad batches, the project's pixels per unit and the view camera. */
export const createDecalsFeature: RenderFeatureFactory = defineRenderFeature((host) =>
  new DecalRenderer({ decals: host.decals, quads: host.quads, pixelsPerUnit: () => host.settings.render.pixelsPerUnit, viewCamera: () => host.viewCamera() }),
);

const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
/** A warm decal's box, in metres: small enough to cover next to nothing, with an inverse the shader can project through. */
const WARM_DECAL_SIZE = 1e-3;
/** A warm decal's colour: no opacity, so whatever it covers is unchanged (the pipeline doesn't depend on the value). */
const WARM_COLOR = new Float32Array([1, 1, 1, 0]);
const WARM_UV = new Float32Array([1, 1, 0, 0]);
const WARM_ANGLES = new Float32Array([Math.cos(Math.PI / 3), Math.cos(Math.PI / 2)]);
const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** A pooled decal's box (or pivot frame) in world space into `out`: through its parent's world matrix when it has one. False when the parent is gone. */
function placeOf(world: World, d: PooledDecal, out: Float64Array): boolean {
  if (!d.parent) {
    Mat4.copy(out, 0, d.matrix, 0);
    return true;
  }
  if (!d.parent.isValid || !d.parent.transform) return false;
  const e = d.parent.entity;
  Mat4.multiply(out, 0, renderSpace(world).matrix(world, e) as unknown as Float64Array, e * 16, d.matrix, 0);
  return true;
}

/** How much a projector's box shows from `eye`: 1 near, fading over its `fadeRange` metres before its `drawDistance`, 0 beyond. 1 without an eye. */
function distanceFade(m: Float64Array, eye: readonly [number, number, number] | null, p: DecalProjector): number {
  if (!eye) return 1;
  const far = p.drawDistance, range = p.fadeRange;
  const x = m[12]! - eye[0], y = m[13]! - eye[1], z = m[14]! - eye[2];
  const d = Math.sqrt(x * x + y * y + z * z); // not `Math.hypot`, which allocates
  if (d >= far) return 0;
  return range > 0 ? Math.min(1, (far - d) / range) : 1;
}

/** What of a projector makes its look. */
type LookFields = Pick<
  DecalProjector,
  "material" | "texture" | "blend" | "affectsAlbedo" | "affectsNormal" | "affectsMask" | "normalBlend" | "normalMap" | "maskMap" | "roughness" | "metallic"
>;
const LOOK_FIELDS: readonly (keyof LookFields)[] = ["material", "texture", "blend", "affectsAlbedo", "affectsNormal", "affectsMask", "normalBlend", "normalMap", "maskMap", "roughness", "metallic"];
const BLENDS: readonly string[] = ["alpha", "multiply", "additive"];
let defaults: DecalProjector | null = null;

function sameLookFields(a: LookFields, b: LookFields): boolean {
  for (let i = 0; i < LOOK_FIELDS.length; i++) if (a[LOOK_FIELDS[i]!] !== b[LOOK_FIELDS[i]!]) return false;
  return true;
}

function copyLookFields(into: { -readonly [K in keyof LookFields]: LookFields[K] }, from: LookFields): void {
  const out = into as Record<string, unknown>;
  for (let i = 0; i < LOOK_FIELDS.length; i++) out[LOOK_FIELDS[i]!] = from[LOOK_FIELDS[i]!];
}

/** The look a projector with this saved data draws (a warm set's `WarmDecal`): a field missing or of another type has its default. */
function savedLook(data: WarmDecal): DecalLook {
  const d = (defaults ??= new DecalProjector());
  const fields: Record<string, unknown> = {};
  for (const name of LOOK_FIELDS) {
    const value = data[name];
    fields[name] = typeof value === typeof d[name] && (name !== "blend" || BLENDS.includes(value as string)) ? value : d[name];
  }
  return projectorLook(fields as LookFields);
}

/**
 * A projector's look (ADR 0785 §6.7). Only alpha decals change the surface's channels in the DBuffer, so the channel
 * fields join the look (and split batches) for alpha decals alone; a multiply or additive decal's look is as before.
 */
function projectorLook(p: LookFields): DecalLook {
  if (p.blend !== "alpha") return { material: p.material, texture: p.texture, blend: p.blend };
  return {
    material: p.material,
    texture: p.texture,
    blend: p.blend,
    affects: { albedo: p.affectsAlbedo, normal: p.affectsNormal, mask: p.affectsMask },
    normalBlend: clamp01(p.normalBlend),
    normalMap: p.normalMap,
    maskMap: p.maskMap,
    roughness: clamp01(p.roughness),
    metallic: clamp01(p.metallic),
  };
}

/** Everything that makes two looks draw differently, as text: decals with one key (and order) share a batch. */
function lookKey(look: DecalLook): string {
  const base = `${look.material}|${look.texture}|${look.blend}`;
  if (look.blend !== "alpha" || (!look.affects && look.normalBlend === undefined && !look.normalMap && !look.maskMap && look.roughness === undefined && look.metallic === undefined)) return base;
  const a = look.affects ?? DECAL_AFFECTS_ALL;
  return `${base}|${a.albedo ? "a" : ""}${a.normal ? "n" : ""}${a.mask ? "m" : ""}|${look.normalBlend ?? 1}|${look.normalMap ?? ""}|${look.maskMap ?? ""}|${look.roughness ?? 1}|${look.metallic ?? 0}`;
}

/** Add a decal to `into`: its box `m`, its colour, and the numbers in `one`. */
function addInstance(into: Boxes, m: Float64Array, color: { r: number; g: number; b: number }): void {
  // A flat box (a size or scale of 0, a zero rotation) has no inverse for the shader to project through: nothing to draw.
  if (!Mat4.invert(inv, 0, m, 0)) return;
  const i = into.count++;
  const matrices = into.matrices.room(into.count * 16), colors = into.colors.room(into.count * 4), uvs = into.uvs.room(into.count * 4);
  const angles = into.angles.room(into.count * 2), edges = into.edges.room(into.count * 3);
  for (let k = 0; k < 16; k++) matrices[i * 16 + k] = m[k]!;
  colors[i * 4] = color.r;
  colors[i * 4 + 1] = color.g;
  colors[i * 4 + 2] = color.b;
  colors[i * 4 + 3] = one[ALPHA]!;
  uvs[i * 4] = one[UV]!;
  uvs[i * 4 + 1] = one[UV + 1]!;
  uvs[i * 4 + 2] = one[UV + 2]!;
  uvs[i * 4 + 3] = one[UV + 3]!;
  angles[i * 2] = one[ANGLES]!;
  angles[i * 2 + 1] = one[ANGLES + 1]!;
  // The edge fade (ADR 0775): a side's band is at most half the width, the bottom's and top's at most the height.
  edges[i * 3] = Math.min(0.5, Math.max(0, one[EDGES]!));
  edges[i * 3 + 1] = clamp01(one[EDGES + 1]!);
  edges[i * 3 + 2] = clamp01(one[EDGES + 2]!);
}
