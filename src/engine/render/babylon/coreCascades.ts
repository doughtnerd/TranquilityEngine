/**
 * The render core draws the sun's cascades (ADR 0827, the proof's task P7b; rulings R48 to R51, R55): while
 * `Graphics.renderCore.cascades` is on and the scene's sun draws cascaded shadow maps, the core draws every thin-batch
 * caster it can draw as Babylon does into Babylon's own cascade map, around Babylon's shadow task, and the task draws
 * the rest. With the switch off this module is never loaded and nothing changes.
 *
 * **A frame**, switch on (the order the renderer and the frame graph run it in):
 * 1. The mesh feature lists the views (Babylon's casters pass, the expander's news of moved casters).
 * 2. The core's frame (`CoreHost.frame`). This feed's `prepare` has the cascaded task's frame done ahead
 *    (`prepareCascades`): where still casters changed, told to the cascade cache; the generator's fit, once (R50); each
 *    cascade's first draw decided by the cache, once (R49: all, still, or nothing). Then its `write` hands the core what
 *    it lacks (the device, the geometry, the map and the alpha textures) and writes a cascade view row a cascade (two
 *    when the still casters are culled without the camera's sides) and the pass rows: `all` for a cascade drawn whole,
 *    `still` and `moving` for one whose still casters are drawn again, `moving` alone for one kept. `plan` follows, and
 *    `apply` reads what the core listed: how many casters each batch has in the casters pass, and where the core's
 *    moving casters stand.
 * 3. The frame graph: seam 0 (a pass before the shadow task) runs `execute_seam(0)` when this frame can be the core's
 *    (below). On `Ok` the core has cleared each layer the decision clears and drawn its still (or all) casters; the
 *    cache skips Babylon's clears, and the expander holds every batch the core drew whole (`claimCascades`), so
 *    Babylon's task draws only the rest: still casters, then (saving, restoring) movers, where the core's movers count
 *    with Babylon's. Seam 1 (a pass after the task) runs `execute_seam(1)`: the core's movers over what the layers hold;
 *    in a frame whose core lists no mover it is not run at all, so Babylon's encoders are not flushed there.
 *
 * **The fallback rule, decided in one place** ({@link CoreCascades.before}): seam 0 runs only when this feed wrote the
 * frame's rows for this engine frame and this generator, the core planned the frame (not refused, no list cut short),
 * the map is the texture imported, and no batch the core would draw is one it can't draw as Babylon does. Otherwise,
 * and whenever the core answers anything but `Ok` (not ready: a pipeline, a mesh's bytes or a texture is missing; or a
 * device error), nothing is held and nothing skipped: Babylon clears and draws every caster, as with the switch off. A
 * frame never lacks a shadow. **By cascade** (ruling R59): a cascade whose decision is no longer the one the rows were
 * written for (the cache heard of a change late in the frame) is left to Babylon: the core neither clears nor draws
 * that layer in either seam (`execute_seam`'s mask), the cache lets Babylon's task clear it, and the expander gives the
 * task a held batch's casters there; the core draws the other cascades. Every cascade changed: the frame is Babylon's.
 *
 * **What the core does not draw** (Babylon's task keeps it): what isn't a thin batch (skinned and morphed meshes,
 * per-object draws, crowds, terrain, cluster meshes, particles), a blended surface's depth prepass and a material whose
 * shadow moves by itself (the core's pass leaves both out, so their batches are not held), and a batch whose
 * casters pass lists casters the core does not (a streamed cell's static rows, rows not written yet). A batch with a
 * material that draws its own shadow depth (`shadowDepthWrapper`) the core would draw wrongly: such a frame is Babylon's.
 *
 * Loaded with the core (`coreFeeds.ts`'s `offerCascadeFeed`): never in the product while the switch is off.
 */
import type { Camera } from "@babylonjs/core/Cameras/camera.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import { Frustum } from "@babylonjs/core/Maths/math.frustum.js";
import { Plane } from "@babylonjs/core/Maths/math.plane.js";
import type { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import {
  BATCH,
  BATCH_FLAGS,
  CASCADE_FLAGS,
  CASCADE_VIEW,
  IMPORT_SLOT_ALPHA_FIRST,
  PASS,
  PASS_FLAGS,
  PASS_KIND_CASCADE,
  PASS_WHICH_ALL,
  PASS_WHICH_MOVING,
  PASS_WHICH_STILL,
  SEAM_CASCADES_AFTER,
  SEAM_CASCADES_BEFORE,
  STATUS_OK,
} from "../core/abi";
import type { CoreHost, FrameCapacities, FrameInputs, PlanResult } from "../core/CoreHost";
import type { CascadeFeed } from "../core/feeds";
import { cascadeNormalBias } from "../lights/lightRules";
import { meshBounds, transformAabb } from "../visibility/bounds";
import { CasterGeometry } from "./casterGeometry";
import type { CoreMeshRows } from "./coreMeshRows";
import type { CoreViewRows } from "./coreViewRows";
import { drawKey, type DrawKey, type MeshBatches } from "./meshBatches";
import { shadowMoves } from "./movingShadows";
import { surfaceOfMaterial } from "./queues";
import type { CascadeFrame, ShadowRequest } from "./shadowPasses";
import { shadowedSides } from "./shadowCulling";
import { runSeam, sharedDeviceOf, type SeamHost } from "./sharedDevice";

/** The import slot the cascade map is in (the slots below `IMPORT_SLOT_ALPHA_FIRST` are for maps). */
const MAP_SLOT = 0;
/** Every layer a node can be on, and the editor's: a cascade pass culls by none. */
const EVERY_LAYER = 0xffff;
/**
 * Ruling R59: the frames in a row a batch goes unheld before it is marked (`BATCH_FLAGS.HOST_CASTS`). A batch whose
 * count differs for a frame or two is drawn by both for those frames (the same picture) and never marked: a mark holds
 * a batch out of the core for at least two frames, which costs more draws than it saves for a passing difference.
 */
const MARK_AFTER = 30;

/** This frame's cascaded map, done ahead (`prepareCascades`), with the light's request and the camera it follows. */
export interface CascadeTarget {
  readonly frame: CascadeFrame;
  readonly request: ShadowRequest;
  readonly camera: Camera;
}

/** What the feed asks of the renderer. */
export interface CascadeSource {
  /** The renderer's Babylon engine: its frame number, its flush before a seam, the device it may share with the core. */
  readonly engine: AbstractEngine & SeamHost;
  /** The scene's thin batches (`claimCascades`) this frame, or null when the casters are not one feature's batches. */
  batches(): MeshBatches | null;
  /** The mesh feature's rows (`coreFeeds.ts`), or null while they have not loaded. */
  meshRows(): CoreMeshRows | null;
  viewRows(): CoreViewRows | null;
  /** This frame's cascaded map, done ahead (`prepareCascades`); null: no cascaded map is drawn this frame. */
  cascades(): CascadeTarget | null;
}

/** How a batch's casters stand with the core: drawn by it as Babylon draws them, left to Babylon, or drawn wrongly. */
const enum Kind {
  Core,
  Babylon,
  Wrong,
}

/** What a frame's rows were written for. */
interface Written {
  frame: number;
  frameOf: CascadeFrame;
  decisions: ("all" | "still" | "nothing")[];
  map: unknown;
  /** The pass rows of the moving casters, whose instances `apply` reads. */
  readonly moving: number[];
  planned: boolean;
  /**
   * The cascade layers (bit `n`: layer `n`) in which the core listed a moving caster to draw: seam 1 is run only when
   * one of them is a layer the core draws this frame, else it has nothing to draw.
   */
  movers: number;
}

/** A Babylon `Texture`'s GPU texture, as `clusterShadows.ts` reads a map's (Babylon 9.32 internals). */
function gpuTextureOf(internal: unknown): { readonly format?: string } | null {
  return ((internal as { _hardwareTexture?: { underlyingResource?: { format?: string } | null } } | null)?._hardwareTexture?.underlyingResource ?? null) as { format?: string } | null;
}

/** Block-compressed formats: their UVs Babylon corrects in the texture matrix, which a material row doesn't carry. */
const COMPRESSED = /^(bc|etc2|eac|astc)/;

/** A key's hash (FNV-1a over its UTF-16 units), as the rows' `key_hash`. */
function hashKey(key: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 0x01000193);
  return h >>> 0;
}

const PASS_KEYS: string[] = [];
function passKey(layer: number, which: number): string {
  return (PASS_KEYS[layer * 3 + which] ??= `cascade:${layer}:${which}`);
}

/**
 * How a material slot's casters stand: Babylon's when the core leaves them out (a blended surface, which casts through
 * its depth prepass, and a shadow that moves by itself), wrong when the material draws its own shadow depth.
 */
function kindOfPart(material: BabylonMaterial | null): Kind {
  if (!material) return Kind.Core;
  const surface = surfaceOfMaterial(material);
  if (surface.kind === "transparent") return Kind.Babylon; // casts only through its prepass, if at all: the core leaves it out
  if (shadowMoves(material)) return Kind.Babylon;
  return material.shadowDepthWrapper ? Kind.Wrong : Kind.Core;
}

/** How a batch's draw stands (`Kind`): a slot drawn wrongly makes it wrong; one left to Babylon leaves it to Babylon. */
function casterKind(draw: Pick<DrawKey, "material">): Kind {
  const material = draw.material;
  const parts = material instanceof MultiMaterial ? material.subMaterials : [material];
  let kind = Kind.Core;
  for (let i = 0; i < parts.length; i++) {
    const k = kindOfPart(parts[i] ?? null);
    if (k === Kind.Wrong) return Kind.Wrong;
    if (k === Kind.Babylon) kind = Kind.Babylon;
  }
  return kind;
}

/** See the file's header. One per scene, for the host that loaded it. */
export class CoreCascades implements CascadeFeed {
  readonly part = "cascades" as const;

  private host: CoreHost | null = null;
  /** The thin batches of the last frame prepared, which hold the claims (`claimCascades`). */
  private batches: MeshBatches | null = null;
  /** The device: none asked for yet, being attached, attached, or none to have (the engine shares none, or it failed). */
  private device: "none" | "attaching" | "attached" | "absent" = "none";
  /** A number that changes with each device the core is given: what the geometry and the imports were handed to. */
  private deviceNumber = 0;
  private stopWatching: (() => void) | null = null;
  private readonly geometry = new CasterGeometry();
  /** By import slot: the GPU texture imported there, and on which device. */
  private readonly imported = new Map<number, { texture: unknown; device: number }>();
  /** Every alpha texture the material rows name is imported on this device. */
  private texturesComplete = false;

  /** This frame's target, from `prepare`, and what its rows say. */
  private target: CascadeTarget | null = null;
  private firstView = 0;
  private firstPass = 0;
  private readonly viewLayers: number[] = [];
  /** Per view row: whether it culls with the camera's sides (the moving and whole draws), or without (the still ones). */
  private readonly viewSided: boolean[] = [];
  private readonly passLayers: number[] = [];
  private readonly passWhich: number[] = [];
  private readonly passViews: number[] = [];
  private written: Written | null = null;
  /** A list the core cut short: the frames after ask this much more of the instance and range lists. */
  private extraInstances = 0;
  private extraRanges = 0;
  /** The casters each batch key has in the core's casters pass this frame. */
  private readonly counts = new Map<string, number>();
  /** By batch row: the row's key when its text was made, and the text (`drawKey`), kept while the key is the same object. */
  private readonly rowKeys: (DrawKey | undefined)[] = [];
  private readonly rowKeyTexts: (string | undefined)[] = [];
  /** The engine frame seam 0 drew in, and the cascade layers it left to Babylon's task then (ruling R59). */
  private drewAt = -1;
  private left = 0;
  private warned = false;

  private readonly planes = [0, 1, 2, 3, 4, 5].map(() => new Plane(0, 0, 0, 0));
  private readonly sides = [0, 1, 2, 3, 4, 5].map(() => new Plane(0, 0, 0, 0));
  private readonly tested: Plane[] = [];
  private readonly box = new Float32Array(6);

  /** A batch the core lists would be drawn unlike Babylon (set by `claim`). */
  private wrong = false;
  /** The batch row each batch key of the casters pass has this frame (with `counts`). */
  private readonly keyRows = new Map<string, number>();
  /**
   * Ruling R58, the batches Babylon keeps: by batch row, whether this frame's rows mark it (`BATCH_FLAGS.HOST_CASTS`:
   * the core's cascade passes leave it out), and the key it was marked for; the rows marked; and the rows `claim`
   * marks for the next frame's rows (`claimedAt`: the engine frame it last ran in).
   */
  private readonly marked: boolean[] = [];
  private readonly markedKeys: (DrawKey | undefined)[] = [];
  private marks: number[] = [];
  private nextMarks: number[] = [];
  private claimedAt = -1;
  /** The `claimedAt` the rows' marks were chosen from. */
  private marksFrom = -1;
  /**
   * Ruling R59, by batch row: how many claims in a row found the batch unheld (`MARK_AFTER` once marked), the claim it
   * was last asked in (`claims` counts them), and the key it was asked for: a row that holds another batch starts again.
   */
  private readonly unheld: number[] = [];
  private readonly unheldAt: number[] = [];
  private readonly unheldKeys: (string | undefined)[] = [];
  private claims = 0;
  /**
   * Whether the core holds a batch this frame (`claimCascades`): every caster its casters pass lists is the core's
   * (the counts match: a streamed cell's static rows or a row not yet written leave it Babylon's), and the core draws
   * each of its material slots as Babylon does. A batch it has not held for `MARK_AFTER` frames in a row is marked in
   * the next frame's rows (R58 as narrowed by R59), so the core's cascades stop drawing what Babylon's task draws too;
   * one unheld for fewer is drawn by both, the same picture. A batch marked in this frame's rows the core did not draw,
   * so it is Babylon's whatever it says now; its mark comes off as soon as the counts agree, and it is held from the
   * first frame whose rows carry no mark.
   */
  private readonly claim = (key: string, listed: number, draw: DrawKey): boolean => {
    const count = this.counts.get(key);
    if (count === undefined) return false;
    const row = this.keyRows.get(key)!;
    const kind = casterKind(draw);
    const holds = kind === Kind.Core && count === listed;
    if (this.marked[row] === true) {
      // Ruling R59: marked until the counts agree; then held from the frame whose rows carry no mark.
      if (!holds) this.nextMarks.push(row);
      this.unheld[row] = holds ? 0 : MARK_AFTER;
      this.unheldAt[row] = this.claims;
      this.unheldKeys[row] = key;
      return false;
    }
    if (kind === Kind.Wrong) this.wrong = true;
    // Ruling R59: marked only once unheld for `MARK_AFTER` claims in a row; until then drawn by both (the same picture).
    const same = this.unheldAt[row] === this.claims - 1 && this.unheldKeys[row] === key;
    const run = holds ? 0 : same ? (this.unheld[row] ?? 0) + 1 : 1;
    this.unheld[row] = run;
    this.unheldAt[row] = this.claims;
    this.unheldKeys[row] = key;
    if (run >= MARK_AFTER) this.nextMarks.push(row);
    return holds;
  };

  constructor(private readonly source: CascadeSource) {}

  prepare(host: CoreHost, capacities: FrameCapacities, settings: FrameInputs): void {
    if (host !== this.host) this.adopt(host);
    this.target = null;
    this.passLayers.length = this.passWhich.length = this.passViews.length = this.viewLayers.length = this.viewSided.length = 0;
    this.ensureDevice(host);
    if (this.device !== "attached") return;
    const meshes = this.source.meshRows(), views = this.source.viewRows();
    if (!meshes || !views || views.castersPass < 0) return;
    const batches = this.source.batches();
    if (batches !== this.batches) {
      this.batches?.claimCascades(null);
      this.batches = batches;
    }
    if (!batches) return;
    const target = this.source.cascades();
    if (!target || !target.request.drawn) return;
    const { frame } = target;
    this.firstView = settings.cascadeCount;
    this.firstPass = settings.passCount;
    const sided = frame.view !== null;
    const decisions = frame.decisions;
    for (let layer = 0; layer < decisions.length; layer++) {
      const decision = decisions[layer]!;
      // The view a cascade's whole and moving draws cull by (with the camera's sides when one camera reads the map).
      const main = this.viewLayers.length;
      this.viewLayers.push(layer);
      this.viewSided.push(sided);
      if (decision === "all") this.pass(layer, PASS_WHICH_ALL, main);
      else {
        if (decision === "still") {
          // Still casters are kept while the camera turns: all are drawn, wherever it looks (`cascadeCasterList`).
          let still = main;
          if (sided) {
            still = this.viewLayers.length;
            this.viewLayers.push(layer);
            this.viewSided.push(false);
          }
          this.pass(layer, PASS_WHICH_STILL, still);
        }
        this.pass(layer, PASS_WHICH_MOVING, main);
      }
    }
    this.target = target;
    settings.cascadeCount += this.viewLayers.length;
    settings.passCount += this.passLayers.length;
    capacities.cascades = Math.max(capacities.cascades, settings.cascadeCount);
    capacities.passes = Math.max(capacities.passes, settings.passCount);
    // A cascade pass lists what the casters pass lists, at most.
    const passes = this.passLayers.length;
    capacities.instances += passes * (meshes.drawables + meshes.fading) + this.extraInstances;
    capacities.ranges += passes * meshes.batchCount + this.extraRanges;
  }

  write(host: CoreHost): void {
    const target = this.target;
    this.written = null;
    if (!target) return;
    const meshes = this.source.meshRows()!;
    this.writeMarks(host, meshes);
    // What the core lacks on this device: the geometry of the rows made so far (this frame's included), the textures.
    this.geometry.sync(host, meshes.geometryRows(), this.deviceNumber);
    this.importTextures(host, meshes);
    const map = gpuTextureOf((target.frame.generator.getShadowMap() as unknown as { depthStencilTexture?: unknown } | null)?.depthStencilTexture);
    if (!map || !this.importAt(host, MAP_SLOT, map)) return;
    this.writeRows(host, target);
    const frame = this.source.engine.frameId;
    const moving: number[] = [];
    for (let p = 0; p < this.passWhich.length; p++) if (this.passWhich[p] === PASS_WHICH_MOVING) moving.push(this.firstPass + p);
    this.written = { frame, frameOf: target.frame, decisions: [...target.frame.decisions], map, moving, planned: false, movers: 0 };
  }

  apply(host: CoreHost, summary: PlanResult): void {
    const w = this.written;
    if (!w || w.frame !== this.source.engine.frameId || summary.refused) return;
    const sent = host.sent;
    if (summary.rangeCount >= sent.ranges || summary.instanceCount >= sent.instances) {
      // A list was cut short: this frame is Babylon's, and the next asks for more.
      this.extraInstances = Math.max(1024, this.extraInstances * 2);
      this.extraRanges = Math.max(256, this.extraRanges * 2);
      return;
    }
    const meshes = this.source.meshRows(), views = this.source.viewRows();
    if (!meshes || !views) return;
    const counts = this.counts, movers = w.frameOf.cache.coreMovers, box = this.box;
    counts.clear();
    this.keyRows.clear();
    movers.length = 0;
    const castersPass = views.castersPass;
    const ranges = host.batchRanges(), streams = host.instanceStreams();
    const { pass, batch, first, count } = ranges.columns;
    const world = streams.columns.instWorld;
    const { firstPass, passWhich } = this;
    const keys = this.rowKeys, texts = this.rowKeyTexts;
    let movingLayers = 0;
    for (let r = 0; r < ranges.count; r++) {
      const p = pass[r]!;
      if (p !== castersPass && passWhich[p - firstPass] !== PASS_WHICH_MOVING) continue;
      if (p !== castersPass && count[r]! > 0) movingLayers |= 1 << this.passLayers[p - firstPass]!; // seam 1 draws it, whatever its key
      const row = batch[r]!;
      const key = meshes.batchKey(row);
      if (!key) continue;
      if (p === castersPass) {
        // The batch's key as `MeshBatches` names it, made again only when the row's key is another object.
        if (keys[row] !== key) {
          keys[row] = key;
          texts[row] = drawKey(key);
        }
        const k = texts[row]!;
        counts.set(k, (counts.get(k) ?? 0) + count[r]!);
        this.keyRows.set(k, row);
        continue;
      }
      // The core's movers: where each stands, so the cache takes it away next frame (R49; extra boxes are safe).
      const local = meshBounds(key.src);
      for (let i = first[r]!, end = i + count[r]!; i < end; i++) {
        transformAabb(local, world, i * 16, box);
        for (let a = 0; a < 6; a++) movers.push(box[a]!);
      }
    }
    w.movers = movingLayers;
    w.planned = true;
  }

  detach(host: CoreHost | null): void {
    if (host !== null && host !== this.host) return;
    this.batches?.claimCascades(null);
    this.stopWatching?.();
    this.stopWatching = null;
    this.host = null;
    this.device = "none";
    this.geometry.forget();
    this.imported.clear();
    this.written = null;
    this.target = null;
    // Another host's rows: nothing is marked in them.
    this.marks.length = this.nextMarks.length = this.marked.length = this.markedKeys.length = 0;
    this.unheld.length = this.unheldAt.length = this.unheldKeys.length = 0;
    this.claimedAt = this.marksFrom = -1;
  }

  /**
   * Seam 0, before Babylon's shadow task for `generator` (a pass of the frame graph). The fallback rule (the file's
   * header) is decided here and only here: true when the core drew, and the task then draws only what the core left.
   */
  before(generator: object): boolean {
    const batches = this.batches;
    batches?.claimCascades(null);
    const engine = this.source.engine, frame = engine.frameId;
    const w = this.written, host = this.host;
    if (!host || !batches || !w || w.frame !== frame || !w.planned || w.frameOf.generator !== generator || this.device !== "attached") return false;
    const cache = w.frameOf.cache;
    // Ruling R59: a cascade whose decision changed since the rows were written (the cache heard of a change late in the
    // frame) is left to Babylon's task, which draws it whole; the core draws the others. All of them changed: Babylon's.
    const now = cache.decide(); // the same array, unchanged, when decided ahead in this frame
    const cascades = w.decisions.length;
    if (now.length !== cascades) return false;
    let leave = 0;
    for (let i = 0; i < cascades; i++) if (now[i] !== w.decisions[i]) leave |= 1 << i;
    if (leave === (1 << cascades) - 1) return false;
    const map = gpuTextureOf((w.frameOf.generator.getShadowMap() as unknown as { depthStencilTexture?: unknown } | null)?.depthStencilTexture);
    if (map !== w.map) return false;
    // A batch the core would draw unlike Babylon: the frame is Babylon's.
    this.wrong = false;
    this.nextMarks.length = 0;
    this.claimedAt = frame;
    this.claims++;
    batches.claimCascades(this.claim, leave);
    if (this.wrong) {
      batches.claimCascades(null);
      return false;
    }
    // Always after a flush. Ruling R57 (no flush where nothing Babylon holds unsubmitted touches what the core uses) was
    // built and measured in task P7e: the cost moved to the core's own pass, which then starts its own submission
    // ahead of Babylon's (cascades/casters 0.49 to 0.81 ms against 0.37 to 0.42 after a flush), so it was taken out.
    const status = runSeam(engine, () => host.executeSeam(SEAM_CASCADES_BEFORE, leave));
    if (status !== STATUS_OK) {
      batches.claimCascades(null);
      return false;
    }
    cache.coreDrew(leave);
    this.drewAt = frame;
    this.left = leave;
    return true;
  }

  /**
   * Seam 1, after Babylon's shadow task: the core's movers over the layers, in a frame seam 0 drew. Run only when the
   * core listed a moving caster in a layer it draws: a seam flushes Babylon's encoders, and the pass after a flush costs
   * the GPU about 0.3 ms more (check 2, a seam that flushes and draws nothing), which a seam with nothing to draw would
   * pay for no draw.
   */
  after(): void {
    const host = this.host, frame = this.source.engine.frameId, w = this.written, left = this.left;
    if (host && this.drewAt === frame && w && w.frame === frame && (w.movers & ~left) !== 0) {
      const status = runSeam(this.source.engine, () => host.executeSeam(SEAM_CASCADES_AFTER, left));
      if (status !== STATUS_OK && !this.warned) {
        this.warned = true;
        console.warn(`[myco] the render core's cascade movers were not drawn this frame (status ${status}).`);
      }
    }
    this.batches?.claimCascades(null);
  }

  /**
   * Ruling R58: marks in this frame's batch rows the batches `claim` found Babylon keeps when it last ran (and takes the
   * mark off the rest), and marks again those already marked (a batch row the mesh feed wrote again this frame lost
   * its mark). A row that holds another batch than the one it was marked for is not marked.
   */
  private writeMarks(host: CoreHost, meshes: CoreMeshRows): void {
    const flags = host.table(BATCH).flags;
    const { marked, markedKeys } = this;
    if (this.claimedAt !== this.marksFrom) {
      this.marksFrom = this.claimedAt;
      const old = this.marks;
      for (let i = 0; i < old.length; i++) {
        const row = old[i]!;
        marked[row] = false;
        if (row < flags.length) flags[row]! &= ~BATCH_FLAGS.HOST_CASTS;
      }
      this.marks = this.nextMarks;
      this.nextMarks = old;
      old.length = 0;
      for (let i = 0; i < this.marks.length; i++) markedKeys[this.marks[i]!] = meshes.batchKey(this.marks[i]!) ?? undefined;
    }
    const marks = this.marks;
    let kept = 0;
    for (let i = 0; i < marks.length; i++) {
      const row = marks[i]!;
      const key = meshes.batchKey(row);
      if (key === null || key !== markedKeys[row] || row >= flags.length) {
        marked[row] = false;
        continue;
      }
      flags[row]! |= BATCH_FLAGS.HOST_CASTS;
      marked[row] = true;
      marks[kept++] = row;
    }
    marks.length = kept;
  }

  /** A new host: nothing of the one before is on its device. */
  private adopt(host: CoreHost): void {
    this.detach(this.host);
    this.host = host;
  }

  private pass(layer: number, which: number, view: number): void {
    this.passLayers.push(layer);
    this.passWhich.push(which);
    this.passViews.push(view);
  }

  /** Gives the core the engine's device, once, and again after a loss once there is another (`sharedDevice.ts`). */
  private ensureDevice(host: CoreHost): void {
    if (this.device !== "none") return;
    const shared = sharedDeviceOf(this.source.engine);
    if (!shared) {
      this.device = "absent";
      console.warn("[myco] Graphics.renderCore.cascades is on, and this engine does not share its GPU device with the render core (the switch was off when it was made): Babylon draws the cascades.");
      return;
    }
    this.stopWatching ??= shared.onStateChange((state) => {
      if (state === "ready" && this.device !== "absent") this.device = "none"; // a new device: attached again next frame
      else if (state !== "ready") this.device = state === "lost" ? "none" : "absent";
    });
    if (shared.state !== "ready") return;
    this.device = "attaching";
    shared.attachCore((device, queue) => host.attachDevice(device, queue)).then(
      (status) => {
        if (host !== this.host || this.device !== "attaching") return;
        if (status === STATUS_OK) {
          this.device = "attached";
          this.deviceNumber++;
        } else {
          this.device = "absent";
          console.warn(`[myco] the render core refused the GPU device (status ${status}): Babylon draws the cascades.`);
        }
      },
      () => {
        if (host === this.host && this.device === "attaching") this.device = "none";
      },
    );
  }

  /** Imports `texture` into `slot` unless it is there on this device already. False when the core refused it. */
  private importAt(host: CoreHost, slot: number, texture: unknown): boolean {
    const had = this.imported.get(slot);
    if (had && had.texture === texture && had.device === this.deviceNumber) return true;
    if (host.importSeamTexture(slot, texture) !== STATUS_OK) {
      this.imported.delete(slot);
      return false;
    }
    this.imported.set(slot, { texture, device: this.deviceNumber });
    return true;
  }

  /**
   * The alpha textures the material rows name, each into its slot. One the core can't read as Babylon does (block
   * compressed, turned, not ready) is not imported: a frame that draws it is then not ready, and Babylon's.
   */
  private importTextures(host: CoreHost, meshes: CoreMeshRows): void {
    let complete = true;
    for (let id = 1; id <= meshes.textureCount; id++) {
      const texture = meshes.alphaTexture(id);
      if (!texture) continue;
      const t = texture as { isReady(): boolean; getInternalTexture(): unknown; uAng?: number; vAng?: number; wAng?: number };
      const gpu = t.isReady() ? gpuTextureOf(t.getInternalTexture()) : null;
      if (!gpu || COMPRESSED.test(gpu.format ?? "") || t.uAng || t.vAng || t.wAng || !this.importAt(host, IMPORT_SLOT_ALPHA_FIRST + id - 1, gpu)) complete = false;
    }
    this.texturesComplete = complete;
  }

  /** The frame's cascade view rows and pass rows. */
  private writeRows(host: CoreHost, target: CascadeTarget): void {
    const { frame, request, camera } = target;
    const generator = frame.generator as unknown as {
      bias: number;
      depthClamp: boolean;
      filter: number;
      _cachedDirection: { x: number; y: number; z: number };
      getCascadeTransformMatrix(i: number): Matrix | null;
      getCascadeProjectionMatrix(i: number): { m: ArrayLike<number> } | null;
      getLight(): { getDepthMinZ(camera: Camera): number; getDepthMaxZ(camera: Camera): number };
    };
    const views = host.table(CASCADE_VIEW), passes = host.table(PASS);
    const pcss = generator.filter === ShadowGenerator.FILTER_PCSS;
    let flags = CASCADE_FLAGS.FLIP_Y | CASCADE_FLAGS.CACHED; // Babylon draws every render target upside down on WebGPU
    if (generator.depthClamp && !pcss) flags |= CASCADE_FLAGS.DEPTH_CLAMP; // Babylon's SM_DEPTHCLAMP
    if (this.source.engine.useReverseDepthBuffer) flags |= CASCADE_FLAGS.REVERSE_Z;
    const kernel = pcss ? "medium" : request.kernel;
    const light = generator.getLight(), minZ = light.getDepthMinZ(camera), maxZ = light.getDepthMaxZ(camera);
    const direction = generator._cachedDirection, size = frame.size, seen = frame.view;
    const { planes, sides, tested } = this;
    for (let v = 0; v < this.viewLayers.length; v++) {
      const row = this.firstView + v, layer = this.viewLayers[v]!;
      if (row >= views.layer.length) break;
      const matrix = generator.getCascadeTransformMatrix(layer)!, transform = matrix.m;
      // The planes the caster lists cull by (`cascadeCasterList`): the cascade's box, its near side replaced by one
      // every point is in front of (depth clamping draws a caster between the light and the box), and the camera's
      // sides the light doesn't shine in through (ADR 0733) for the whole and moving draws.
      Frustum.GetPlanesToRef(matrix, planes);
      planes[0]!.normal.set(0, 0, 0);
      planes[0]!.d = 1;
      tested.length = 0;
      for (let i = 0; i < 6; i++) tested.push(planes[i]!);
      if (this.viewSided[v] && seen) shadowedSides(seen, sides, tested);
      views.light[row] = 0;
      views.layer[row] = layer;
      views.planeCount[row] = tested.length;
      views.flags[row] = flags;
      views.mapSize[row] = request.mapSize;
      views.textureSlot[row] = MAP_SLOT;
      views.viewProjection.set(transform, row * 16);
      for (let i = 0; i < 16; i++) {
        const p = tested[i];
        const at = row * 64 + i * 4;
        views.planes[at] = p ? p.normal.x : 0;
        views.planes[at + 1] = p ? p.normal.y : 0;
        views.planes[at + 2] = p ? p.normal.z : 0;
        views.planes[at + 3] = p ? p.d : 0;
      }
      views.casterSize[row * 4] = size ? size.x : 0;
      views.casterSize[row * 4 + 1] = size ? size.y : 0;
      views.casterSize[row * 4 + 2] = size ? size.z : 0;
      views.casterSize[row * 4 + 3] = size ? size.threshold : 0;
      views.depthBias[row] = generator.bias;
      // Each cascade's normal bias grows with its texel, as `cascadeBias.ts` sets it as the layer renders.
      const projection = generator.getCascadeProjectionMatrix(layer);
      views.normalBias[row] = cascadeNormalBias(request.normalBias, projection ? projection.m[0]! : 0, request.mapSize, kernel);
      views.minZ[row] = minZ;
      views.maxZ[row] = maxZ;
      views.lightDir[row * 4] = direction.x;
      views.lightDir[row * 4 + 1] = direction.y;
      views.lightDir[row * 4 + 2] = direction.z;
      views.lightDir[row * 4 + 3] = 0;
    }
    const passFlags = frame.clustered ? PASS_FLAGS.CLUSTERS : 0;
    for (let p = 0; p < this.passLayers.length; p++) {
      const row = this.firstPass + p;
      if (row >= passes.kind.length) break;
      passes.kind[row] = PASS_KIND_CASCADE;
      passes.which[row] = this.passWhich[p]!;
      passes.flags[row] = passFlags;
      passes.view[row] = this.firstView + this.passViews[p]!;
      passes.layerMaskLo[row] = EVERY_LAYER;
      passes.layerMaskHi[row] = EVERY_LAYER;
      passes.keyHash[row] = hashKey(passKey(this.passLayers[p]!, this.passWhich[p]!));
    }
  }

  /** Whether every alpha texture the rows name is imported (for whoever reports why a frame was Babylon's). */
  get complete(): boolean {
    return this.texturesComplete && this.geometry.complete;
  }
}
