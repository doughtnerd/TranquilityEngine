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
import type { BabylonFeature, BabylonFeatureFactory, DrawnNode, FeatureSyncContext } from "../../../engine/render/babylon/feature";
import type { WarmItem, WarmParts } from "../../../engine/render/babylon/warmUp";
import { type Camera, SpriteRenderer } from "../../../engine/render/components";
import { DECAL_AFFECTS_ALL, type DecalBatch, type DecalHost, type DecalLook } from "../../../engine/render/decals";
import type { QuadBatch, QuadBatchHost, QuadMask } from "../../../engine/render/quadBatches";
import { spriteFrame, type SpriteFrame } from "../../../engine/render/spriteFrame";
import { Assets } from "../../../engine/scene/Assets";
import type { WarmContent, WarmDecal } from "../../../engine/scene/warmUp";
import type { GameObject } from "../../../engine/core/GameObject";
import { splitSpriteRef } from "../../../engine/scene/importSettings";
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
  readonly positions: ReusedFloats;
  readonly uvs: ReusedFloats;
  readonly colors: ReusedFloats;
  /** The Decal2D Components it holds (for `drawn`), and what `drawn` reports for each. */
  readonly owners: Decal2D[];
  readonly drawn: Extract<DrawnDecal, { kind: "quads" }>[];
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
export class DecalRenderer implements BabylonFeature {
  private readonly boxes = new Map<string, Boxes>();
  private readonly quads = new Map<string, Quads>();
  private readonly placed = new Map<DecalProjector, Placed>();
  /** A spawned 3D decal's look and batch key, by the look object it was spawned with (which never changes). */
  private readonly spawned = new WeakMap<PooledDecal["look"], { readonly look: DecalLook; readonly key: string }>();
  private readonly drawnNow: DrawnDecal[] = [];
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
    this.drawnNow.length = 0;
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
      this.drawnNow.push(kept.drawn);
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
      const quads = this.addQuad(`c${e}`, c.sprite, c.sortingLayer, c.orderInLayer, m, e * 16, c.size ? [c.size.x, c.size.y] : null, c.color, clamp01(c.opacity), receiver, c.material);
      if (quads) {
        quads.owners.push(c);
        decals2D++;
      }
    }
    const decals2 = pool?.decals2D;
    for (let i = 0; decals2 && i < decals2.length; i++) {
      const d = decals2[i]!;
      if (!d.alive || d.anchorGone()) continue; // its clip node was destroyed since the pool last aged it
      Mat4.copy(box, 0, d.matrix, 0);
      this.addQuad(null, d.look.sprite, d.look.sortingLayer, d.look.orderInLayer, box, 0, d.size2D, d.color, clamp01(d.opacity) * d.fade(), d.clip);
    }

    // --- hand the batches over ----------------------------------------------------------------------
    this.boxes.forEach(this.handBoxes);
    this.quads.forEach(this.handQuads);
    this.placed.forEach(this.dropUnseen);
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
    const batch = (q.batch ??= this.host.quads.createBatch(`decal2d:${key}`));
    SORT.y = q.y;
    batch.setOrder(q.sortingLayer, q.orderInLayer, SORT);
    batch.setMaterial(q.material);
    batch.setTriangles(q.texture, q.positions.sized(q.count * 12), q.uvs.sized(q.count * 8), quadIndices(q.count), q.colors.sized(q.count * 16));
    batch.setTint("#ffffff", 1);
    batch.setMask(q.mask);
    batch.setMatrix(IDENTITY);
    batch.setVisible(true);
    q.drawn.length = Math.min(q.drawn.length, q.owners.length);
    for (let i = 0; i < q.owners.length; i++) {
      const owner = q.owners[i]!;
      let drawn = q.drawn[i];
      if (!drawn || drawn.component !== owner || drawn.batch !== batch) q.drawn[i] = drawn = { component: owner, kind: "quads", batch };
      this.drawnNow.push(drawn);
    }
  };

  private readonly dropUnseen = (kept: Placed, p: DecalProjector): void => {
    if (kept.seen !== this.pass) this.placed.delete(p);
  };

  /**
   * Add a 2D decal's quad (its pivot frame `m` at `mo`, column-major) to the batch it belongs to: its own (`own` key, a
   * placed Decal2D), else the one for its texture, draw order and receiver. Null while its texture loads.
   */
  private addQuad(
    own: string | null,
    sprite: string,
    layer: string,
    orderInLayer: number,
    m: ArrayLike<number>,
    mo: number,
    size: readonly [number, number] | null,
    color: { r: number; g: number; b: number; a: number },
    opacity: number,
    receiver: GameObject | null,
    material = "",
  ): Quads | null {
    const { path: image, slice } = splitSpriteRef(sprite);
    let frame: SpriteFrame | null = null;
    if (image) {
      const px = this.host.quads.textureSize(image, () => {});
      if (!px) {
        this.ready = false;
        return null;
      }
      frame = spriteFrame(Assets.importSettings(image), slice, px[0], px[1], { component: 0, project: this.host.pixelsPerUnit() }, size ? { x: size[0], y: size[1] } : null);
    }
    const [w, h] = frame?.size ?? size ?? [1, 1];
    const [pvx, pvy] = frame?.pivot ?? [0.5, 0.5];
    const [u0, v0, u1, v1] = frame?.uv ?? [0, 0, 1, 1];
    // In a y-sorted layer (ADR 0440) its sort point is its pivot's world height, so only decals at one height share a batch.
    const y = m[mo + 13]!;
    // Keyed by the whole order it draws at (ADR 0657, 0662): orders 1.2 and 1.4 draw at one place, so they share a batch.
    const order = wholeOrder(orderInLayer);
    const sortKey = `${layer}|${order}` + (this.host.quads.ySorted(layer) ? `|y${y}` : "");
    const mask = receiver ? this.maskOf(receiver, m[mo + 14]!) : null;
    if (receiver && mask === undefined) return null; // the receiver's texture is loading
    // A placed Decal2D draws in a batch of its own (picked and framed by itself); spawned ones share by texture, order and receiver.
    const key = own ?? (mask && receiver ? `${image}|${sortKey}|r${receiver.entity}` : `${image}|${sortKey}`) + (material ? `|${material}` : "");
    let q = this.quads.get(key);
    if (!q) {
      q = { batch: null, seen: 0, texture: image, sortingLayer: layer, orderInLayer: order, y, material, mask: null, count: 0, positions: new ReusedFloats(), uvs: new ReusedFloats(), colors: new ReusedFloats(), owners: [], drawn: [] };
      this.quads.set(key, q);
    }
    if (q.seen !== this.pass) {
      // The first quad of this sync decides what the batch is drawn with.
      q.seen = this.pass;
      q.count = 0;
      q.owners.length = 0;
      q.texture = image;
      q.sortingLayer = layer;
      q.orderInLayer = order;
      q.y = y;
      q.material = material;
      q.mask = mask ?? null;
    }
    const at = q.count++;
    const positions = q.positions.room(q.count * 12), uvs = q.uvs.room(q.count * 8), colors = q.colors.room(q.count * 16);
    const a = color.a * opacity;
    for (let corner = 0; corner < 4; corner++) {
      const right = corner === 1 || corner === 2, top = corner >= 2;
      const lx = (right ? 1 - pvx : -pvx) * w, ly = (top ? 1 - pvy : -pvy) * h;
      const v = at * 4 + corner;
      positions[v * 3] = m[mo]! * lx + m[mo + 4]! * ly + m[mo + 12]!;
      positions[v * 3 + 1] = m[mo + 1]! * lx + m[mo + 5]! * ly + m[mo + 13]!;
      positions[v * 3 + 2] = m[mo + 2]! * lx + m[mo + 6]! * ly + m[mo + 14]!;
      uvs[v * 2] = right ? u1 : u0;
      uvs[v * 2 + 1] = top ? v1 : v0;
      colors[v * 4] = color.r;
      colors[v * 4 + 1] = color.g;
      colors[v * 4 + 2] = color.b;
      colors[v * 4 + 3] = a;
    }
    return q;
  }

  /**
   * The mask a receiver node's sprite gives (ADR 0395): its texture, and the map from world XY (at height `z`) to its
   * UV, through the node's inverse world matrix and the sprite's size, pivot, flips and slice. Null when the node has
   * no sprite (the decal draws unclipped); undefined while the sprite's texture loads.
   */
  private maskOf(node: GameObject, z: number): QuadMask | null | undefined {
    const s = node.getComponent(SpriteRenderer);
    if (!s || !s.isActiveAndEnabled || !s.sprite || !node.transform) return null;
    const { path: image, slice } = splitSpriteRef(s.sprite);
    if (!image) return null;
    const px = this.host.quads.textureSize(image, () => {});
    if (!px) {
      this.ready = false;
      return undefined;
    }
    const frame = spriteFrame(Assets.importSettings(image), slice, px[0], px[1], { component: s.pixelsPerUnit, project: this.host.pixelsPerUnit() }, s.size);
    const world = node.world, e = node.entity;
    if (!Mat4.invert(inv, 0, renderSpace(world).matrix(world, e) as unknown as Float64Array, e * 16)) return null;
    const W = (s.flipX ? -1 : 1) * frame.size[0], H = (s.flipY ? -1 : 1) * frame.size[1];
    const [u0, v0, u1, v1] = frame.uv ?? [0, 0, 1, 1];
    const du = u1 - u0, dv = v1 - v0;
    const cx = inv[8]! * z + inv[12]!, cy = inv[9]! * z + inv[13]!;
    return {
      texture: image,
      uv: [(du * inv[0]!) / W, (du * inv[4]!) / W, du * (cx / W + frame.pivot[0]) + u0, (dv * inv[1]!) / H, (dv * inv[5]!) / H, dv * (cy / H + frame.pivot[1]) + v0],
    };
  }

  /**
   * ADR 0276: each placed projector as its box (not picked: a click on a wall selects the wall) and each placed 2D decal
   * as its quad batch, picked at the place it reports (ADR 0445). Spawned decals have no node and aren't reported.
   */
  *drawn(): Iterable<DrawnNode> {
    for (const d of this.drawnNow) {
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
      items.push({ key, build: (_at, position) => this.warmBatch(key, look, position) });
    }
    return items;
  }

  /**
   * A batch of `look` holding one decal: a box of `WARM_DECAL_SIZE` at `position` (just past the camera's near plane),
   * with no opacity, so the DBuffer pass (or the decal queue) draws it and makes its pipeline while nothing shows.
   * Handed over again until its look has loaded: an alpha graph decal's emissive copy is made once its graph is found
   * to emit (`BabylonDecals`), and is drawn from then on.
   */
  private warmBatch(key: string, look: DecalLook, position: { readonly x: number; readonly y: number; readonly z: number }): WarmParts {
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
  }

  dispose(): void {
    for (const b of this.boxes.values()) b.batch.dispose();
    for (const q of this.quads.values()) q.batch?.dispose();
    this.boxes.clear();
    this.quads.clear();
    this.placed.clear();
    this.drawnNow.length = 0;
  }
}

declare module "../../../engine/render/RenderSurface" {
  interface RenderFeatureDiagnostics {
    /** The Decals plugin's (ADR 0395): placed projectors and 2D decals drawn, spawned decals in the pool, and batches. */
    decals?: { projectors: number; decals2D: number; pooled: number; batches: number };
  }
}

/** @internal Builds the feature from the renderer's shared services: the decal volumes, the quad batches, the project's pixels per unit and the view camera. */
export const createDecalsFeature: BabylonFeatureFactory = (host) =>
  new DecalRenderer({ decals: host.decals, quads: host.quads, pixelsPerUnit: () => host.settings.render.pixelsPerUnit, viewCamera: () => host.viewCamera() });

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
