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
 * 3. The frame graph, one of two ways, decided once a frame in `prepare` (task C2):
 *    - **A frame whose every cascade is drawn whole** (`all`) is the depth group's: its rows carry `group`
 *      `GROUP_DEPTH`, each layer's one row a chain on the map's layer. One task before the first shadow task
 *      (`coreDepthGroup.ts`) runs `execute_group(GROUP_DEPTH)` when this frame can be the core's (below), its one
 *      hand-over ({@link CoreCascades.group}). On `Ok` or `Partial` the core has cleared and drawn the layers whose row
 *      is `done`; the cache skips Babylon's clears there, and the expander holds every batch the core drew whole
 *      (`claimCascades`, from the seam before Babylon's task), so Babylon's task draws only the rest, and draws whole
 *      every layer left or refused. The seams run nothing in such a frame.
 *    - **A frame with a cached cascade** (still casters drawn again, or kept) is the proof's, until task C17 (the
 *      cache's copies are its rows): rows in no group, and seam 0 (a pass before the shadow task) runs
 *      `execute_seam(0)`. On `Ok` the core has cleared each layer the decision clears and drawn its still (or all)
 *      casters; the cache skips Babylon's clears, and the expander holds every batch the core drew whole, so Babylon's
 *      task draws only the rest: still casters, then (saving, restoring) movers, where the core's movers count with
 *      Babylon's. Seam 1 (a pass after the task) runs `execute_seam(1)`: the core's movers over what the layers hold; in
 *      a frame whose core lists no mover it is not run at all, so Babylon's encoders are not flushed there. The group
 *      task makes no call in such a frame.
 *    With two cascaded lights each task has its seams; those of the light this feed did not write leave its task
 *    Babylon's.
 *
 * **A steady frame allocates nothing**, and walks neither the meshes nor the alpha textures: they are gone through when
 * the mesh rows' versions say a mesh row or a texture id changed, or the device did.
 *
 * **Import slots** (layout revision 6, task B20). The map and every alpha texture get their slot from the host's table
 * (`CoreHost.textureSlot`, `ImportSlots.ts`), asked again each frame with the `GPUTexture` Babylon holds then: that
 * counts as the frame's use, so a texture the rows stop naming is released before the next frame, and one Babylon made
 * again (a reload; the old `GPUTexture` destroyed) takes another slot in the same frame, before the seams. A material
 * row's `alpha_slot` is that slot. The mesh rows (`coreMeshRows.ts`) write their own number for the texture there (an
 * id: `alphaTexture(id)`), so this feed, in its `write`, after theirs and before `plan`, puts the slot in its place: in
 * the rows the material log says were written this frame (all the written rows when the log overflowed), in every row
 * naming an id whose slot changed, and, after a frame whose rows it did not see (a feed before it threw, a refused
 * frame), in every row whose value or version is not what it last wrote. A texture without a slot is named by
 * `NO_IMPORT`, so its frame is Babylon's.
 *
 * **The fallback rule, decided in one place** (`decide`, for the group call and for seam 0 alike): the core draws only
 * when this feed wrote the frame's rows for this engine frame and this generator, the core planned the frame (not
 * refused, no list cut short), every renderer's rows said what it draws (`CoreMeshRows.settled`: else the core's passes
 * may list a caster as it was), the core has not failed on this device (`groupFailed`, seam 1's failure), the map is
 * the texture imported, and no batch the core would draw is one it can't draw as Babylon does. Otherwise, and whenever
 * the core answers anything but `Ok` (or the group's `Partial`: not ready, a pipeline, a mesh's bytes or a texture is
 * missing; or a device error), nothing is held and nothing skipped: Babylon clears and draws every caster, as with the
 * switch off. A frame never lacks a shadow, but for one whose device fails in seam 1 after seam 0 drew: it lacks the
 * core's movers' shadows (`after`). The group decides before it encodes anything.
 * **By cascade** (ruling R59): a cascade whose decision is no longer the one the rows were
 * written for (the cache heard of a change late in the frame) is left to Babylon: the core neither clears nor draws
 * that layer (the seams' mask, or the group's `leave`), the cache lets Babylon's task clear it, and the expander gives the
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
  MATERIAL,
  GROUP_DEPTH,
  PASS,
  PASS_FLAGS,
  PASS_KIND_CASCADE,
  PASS_WHICH_ALL,
  PASS_WHICH_MOVING,
  PASS_WHICH_STILL,
  SEAM_CASCADES_AFTER,
  SEAM_CASCADES_BEFORE,
  STATUS_DEVICE,
  STATUS_OK,
  STATUS_PARTIAL,
} from "../core/abi";
import type { CoreHost, FrameCapacities, FrameInputs, PlanResult } from "../core/CoreHost";
import type { RowTableId } from "../core/CoreMemory";
import type { CascadeFeed } from "../core/feeds";
import { cascadeNormalBias } from "../lights/lightRules";
import { meshBounds, transformAabb } from "../visibility/bounds";
import { CasterGeometry } from "./casterGeometry";
import type { CoreMeshRows } from "./coreMeshRows";
import { fnv1aUtf16 } from "../../core/hash";
import { bindDepthGroup, DepthGroupCall } from "./coreDepthGroup";
import type { CoreViewRows } from "./coreViewRows";
import { drawKey, type DrawKey, type MeshBatches } from "./meshBatches";
import { shadowMoves } from "./movingShadows";
import { surfaceOfMaterial } from "./queues";
import { seamTimeOf, type CascadeFrame, type SeamTime, type ShadowRequest } from "./shadowPasses";
import { shadowedSides } from "./shadowCulling";
import { runSeam, sharedDeviceOf, type SeamHost } from "./sharedDevice";

/**
 * What a material row's `alpha_slot` holds while its texture has no import slot (not ready, a format the core can't
 * read as Babylon does, no device yet): a slot no texture is ever imported into, so a frame that draws the material
 * is not ready and Babylon's, as before revision 6. (0 would mean "no texture": the core would draw the cutout solid.)
 */
const NO_IMPORT = 0xffffffff;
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

/** What a frame's rows were written for: one record, written again each frame (a steady frame allocates nothing). */
interface Written {
  frame: number;
  frameOf: CascadeFrame | null;
  readonly decisions: ("all" | "still" | "nothing")[];
  map: unknown;
  planned: boolean;
  /**
   * Whether every renderer's rows said what it draws when the core planned (`CoreMeshRows.settled`): else a caster's
   * rows may be as they were (a full table left its change pending), the core's passes would list it so, and the
   * frame is Babylon's.
   */
  settled: boolean;
  /**
   * The cascade layers (bit `n`: layer `n`) in which the core listed a moving caster to draw: seam 1 is run only when
   * one of them is a layer the core draws this frame, else it has nothing to draw.
   */
  movers: number;
  /**
   * Task C2: every layer drawn whole (`all`), so the rows are the depth group's and the group task draws them
   * (`group`); else the rows are in no group, and the proof's seams draw them (`before`, `after`) until task C17.
   */
  whole: boolean;
}

/** A Babylon `Texture`'s GPU texture, as `clusterShadows.ts` reads a map's (Babylon 9.32 internals). */
function gpuTextureOf(internal: unknown): { readonly format?: string } | null {
  return ((internal as { _hardwareTexture?: { underlyingResource?: { format?: string } | null } } | null)?._hardwareTexture?.underlyingResource ?? null) as { format?: string } | null;
}

/** Block-compressed formats: their UVs Babylon corrects in the texture matrix, which a material row doesn't carry. */
const COMPRESSED = /^(bc|etc2|eac|astc)/;

/** A key's hash, as the rows' `key_hash`: over its UTF-16 units, because that reads the string in place (the UTF-8 hash encodes it first, an allocation a frame; the value is never stored). */
const hashKey = fnv1aUtf16;

/**
 * By `layer * 3 + which`: the hash of the pass's key (`cascade:<layer>:<which>`), made once and read in place
 * (`writeRows`); in the depth group it is the row's `PassTime` name (task C2). 0: not made yet (a key whose hash is 0
 * is hashed again each frame, which is still right). A typed list,
 * because a hash is a 32-bit number past V8's small integers: one handed back by a call, or kept in a plain list, is a
 * heap number made each frame in the mid tier (Maglev); one read from a `Uint32Array` and written to a table is not.
 */
let passHashes = new Uint32Array(12);
function passHashAt(index: number, layer: number, which: number): void {
  if (index >= passHashes.length) {
    const grown = new Uint32Array(Math.max(index + 1, passHashes.length * 2));
    grown.set(passHashes);
    passHashes = grown;
  }
  passHashes[index] = hashKey(`cascade:${layer}:${which}`);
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
  // One slot read as itself, never wrapped in a list: a list made per claim is an allocation a frame in V8's mid tier
  // (Maglev), which keeps it on the heap where the top tier's escape analysis removes it only when it inlines this.
  if (!(material instanceof MultiMaterial)) return kindOfPart(material ?? null);
  const parts = material.subMaterials;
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
  /** The mesh rows' geometry version and the device the geometry was last synced for (`write`). */
  private geometryAt = -1;
  private geometryDevice = -1;
  private geometryKept = -1;
  /** By texture id (the mesh rows' number): the value its material rows' `alpha_slot` holds (`NO_IMPORT`: no slot). */
  private slotOfId = new Uint32Array(16);
  /** By texture id: the `translations` count of the write in which its slot last changed. */
  private changedAt = new Uint32Array(16);
  /** Counts the writes that put slots in the material rows; whether an id's slot changed in this one. */
  private translations = 0;
  private slotsChanged = false;
  /** By material row: the texture id the mesh rows wrote there, and the `alpha_slot` and `version` this feed left. */
  private rowId = new Uint32Array(16);
  private rowWrote = new Uint32Array(16);
  private rowVersion = new Uint32Array(16);
  /** A frame was prepared whose `write` did not run (or none has run with this host): every row is looked at again. */
  private rescan = true;
  private unwritten = false;
  /** The mesh rows' texture version and the device the alpha textures were listed for; the ids the rows name then. */
  private texturesAt = -1;
  private texturesDevice = -1;
  private readonly namedTextures: number[] = [];
  /** The device (`deviceNumber`) whose seam 1 failed after its seam 0 drew: Babylon draws the cascades while it is the core's. */
  private failedOn = 0;

  /** This frame's target, from `prepare`, and what its rows say. */
  private target: CascadeTarget | null = null;
  private firstView = 0;
  private firstPass = 0;
  /**
   * This frame's view rows and pass rows: the first `viewCount` and `passCount` entries of the lists below, which keep
   * their length from frame to frame (an array cut to no length lets go of its store, and the next frame's first entry
   * allocates another).
   */
  private viewCount = 0;
  private passCount = 0;
  private readonly viewLayers: number[] = [];
  /** Per view row: whether it culls with the camera's sides (the moving and whole draws), or without (the still ones). */
  private readonly viewSided: boolean[] = [];
  private readonly passLayers: number[] = [];
  private readonly passWhich: number[] = [];
  private readonly passViews: number[] = [];
  /** The pass row after the last this feed wrote with `group` set (`writeRows`). */
  private groupEnd = 0;
  /** Task C2: the depth group's call (`coreDepthGroup.ts`), for a frame drawn whole (`group`). */
  private readonly groupCall = new DepthGroupCall();
  /** This frame's record (`record`, written again each frame), or null when no rows were written this frame. */
  private written: Written | null = null;
  /** The summary of the frame `apply` last took (the host's own record): a feed after this one may still refuse it. */
  private summary: PlanResult | null = null;
  private readonly record: Written = { frame: -1, frameOf: null, decisions: [], map: null, planned: false, settled: false, movers: 0, whole: false };
  /** This frame's mode, decided in `prepare` (`Written.whole`). */
  private whole = false;
  /** A list the core cut short: the frames after ask this much more of the instance and range lists. */
  private extraInstances = 0;
  private extraRanges = 0;
  /**
   * By batch row: the casters it has in the core's casters pass, counted in the `apply` stamped `countedAt` (`counting`
   * numbers them): a count stamped with another is no count this frame.
   */
  private readonly counted: number[] = [];
  private readonly countedAt: number[] = [];
  private counting = 0;
  /** By batch row: the row's key when its text was made, and the text (`drawKey`), kept while the key is the same object. */
  private readonly rowKeys: (DrawKey | undefined)[] = [];
  private readonly rowKeyTexts: (string | undefined)[] = [];
  /** The engine frame seam 0 drew in, and the cascade layers it (or the group) left to Babylon's task then (ruling R59). */
  private drewAt = -1;
  private left = 0;
  /** The engine frame the depth group drew in (task C2, `group`). */
  private groupAt = -1;
  /** By batch row: what `claim` answered in the claim stamped `unheldAt` (a second ask in one claim answers the same). */
  private readonly answered: boolean[] = [];
  /** Whether the device's failure was said (once a device). */
  private failureSaid = 0;

  private readonly planes = [0, 1, 2, 3, 4, 5].map(() => new Plane(0, 0, 0, 0));
  private readonly sides = [0, 1, 2, 3, 4, 5].map(() => new Plane(0, 0, 0, 0));
  private readonly tested: Plane[] = [];
  private readonly box = new Float32Array(6);

  /** A batch the core lists would be drawn unlike Babylon (set by `claim`). */
  private wrong = false;
  /** The batch row each batch key of the casters pass had when last listed (a row's count is this frame's by its stamp). */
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
    // Listed in this frame's casters pass, with this key (a row that held another batch since is not this one).
    const row = this.keyRows.get(key);
    if (row === undefined || this.countedAt[row] !== this.counting || this.rowKeyTexts[row] !== key) return false;
    // Asked again in the same claim (the group left more layers than asked, or the seam before Babylon's task holds
    // what the group drew: `group`, `before`): the same answer, counted once.
    if (this.unheldAt[row] === this.claims && this.unheldKeys[row] === key) return this.answered[row] === true;
    const holds = this.holds(row, key, listed, draw);
    this.answered[row] = holds;
    return holds;
  };

  /** `claim`'s answer for batch row `row`, the first time a claim asks (it counts the runs and marks, R58 and R59). */
  private holds(row: number, key: string, listed: number, draw: DrawKey): boolean {
    const count = this.counted[row]!;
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
  }

  constructor(private readonly source: CascadeSource) {
    // The engine's depth group task finds this feed by the engine (task C2, `coreDepthGroup.ts`).
    bindDepthGroup(source.engine, this);
  }

  prepare(host: CoreHost, capacities: FrameCapacities, settings: FrameInputs): void {
    if (host !== this.host) this.adopt(host);
    // The frame before was prepared and never written (a feed threw, the frame was refused): rows the mesh rows wrote
    // then were not given their slots, and the log that named them is gone.
    if (this.unwritten) this.rescan = true;
    this.unwritten = true;
    // The batches the core drew last frame are Babylon's again until this frame's group call or seam holds them.
    this.batches?.claimCascades(null);
    this.target = null;
    this.viewCount = this.passCount = 0;
    if (this.device === "none") this.ensureDevice(host);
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
    // Task C2: decided once a frame, here: a frame whose every layer is drawn whole goes through the depth group; one
    // with a cached layer through the proof's two seams, until task C17 (the cache's copies are its rows).
    let whole = decisions.length > 0;
    for (let layer = 0; layer < decisions.length; layer++) {
      const decision = decisions[layer]!;
      // The view a cascade's whole and moving draws cull by (with the camera's sides when one camera reads the map).
      const main = this.view(layer, sided);
      if (decision === "all") this.pass(layer, PASS_WHICH_ALL, main);
      else {
        whole = false;
        if (decision === "still") {
          // Still casters are kept while the camera turns: all are drawn, wherever it looks (`cascadeCasterList`).
          this.pass(layer, PASS_WHICH_STILL, sided ? this.view(layer, false) : main);
        }
        this.pass(layer, PASS_WHICH_MOVING, main);
      }
    }
    this.whole = whole;
    this.target = target;
    settings.cascadeCount += this.viewCount;
    settings.passCount += this.passCount;
    capacities.cascades = Math.max(capacities.cascades, settings.cascadeCount);
    capacities.passes = Math.max(capacities.passes, settings.passCount);
    // A cascade pass lists what the casters pass lists, at most.
    const passes = this.passCount;
    capacities.instances += passes * (meshes.drawables + meshes.fading) + this.extraInstances;
    capacities.ranges += passes * meshes.batchCount + this.extraRanges;
  }

  write(host: CoreHost): void {
    const target = this.target;
    this.written = null;
    this.unwritten = false;
    const rows = this.source.meshRows();
    // The material rows name slots, every frame, whatever else the frame draws (task B20).
    if (rows && host === this.host) {
      this.importTextures(host, rows);
      this.slotRows(host);
    }
    if (!target) return this.ungroup(host);
    const meshes = rows!;
    this.writeMarks(host, meshes);
    // What the core lacks on this device: the geometry of the rows made so far (this frame's included), gone through
    // only when a mesh row was made or freed (the rows' version), the device changed, or a row was refused room.
    const version = meshes.geometryVersion;
    // The core keeps a mesh's copy for queries, or not, at its commit: when what is kept changed (the editor's picking
    // began after these meshes went up), every mesh is committed again.
    const kept = meshes.keptVersion;
    if (kept !== this.geometryKept && this.geometryKept !== -1) this.geometry.forget();
    if (version !== this.geometryAt || this.geometryDevice !== this.deviceNumber || kept !== this.geometryKept || !this.geometry.complete) {
      this.geometry.sync(host, meshes.geometryRows(), this.deviceNumber);
      this.geometryAt = version;
      this.geometryDevice = this.deviceNumber;
      this.geometryKept = kept;
    }
    const map = gpuTextureOf((target.frame.generator.getShadowMap() as unknown as { depthStencilTexture?: unknown } | null)?.depthStencilTexture);
    const mapSlot = map ? host.textureSlot(map) : 0;
    if (mapSlot === 0) return this.ungroup(host);
    this.writeRows(host, target, mapSlot);
    const w = this.record, decisions = target.frame.decisions;
    w.frame = this.source.engine.frameId;
    w.frameOf = target.frame;
    w.decisions.length = decisions.length;
    for (let i = 0; i < decisions.length; i++) w.decisions[i] = decisions[i]!;
    w.map = map;
    w.planned = false;
    w.settled = false;
    w.movers = 0;
    w.whole = this.whole;
    this.written = w;
  }

  apply(host: CoreHost, summary: PlanResult): void {
    const w = this.written;
    if (!w || w.frame !== this.source.engine.frameId || summary.refused) return;
    this.summary = summary;
    const sent = host.sent;
    if (summary.rangeCount >= sent.ranges || summary.instanceCount >= sent.instances) {
      // A list was cut short: this frame is Babylon's, and the next asks for more.
      this.extraInstances = Math.max(1024, this.extraInstances * 2);
      this.extraRanges = Math.max(256, this.extraRanges * 2);
      return;
    }
    const meshes = this.source.meshRows(), views = this.source.viewRows();
    if (!meshes || !views) return;
    const movers = w.frameOf!.cache.coreMovers, box = this.box;
    // This frame's counts are those stamped with it (`countedAt`): nothing is cleared, so nothing is allocated again.
    const stamp = ++this.counting;
    const { counted, countedAt, keyRows } = this;
    if (keyRows.size > 2 * meshes.batchCount + 64) keyRows.clear(); // keys of batches long gone
    const castersPass = views.castersPass;
    const ranges = host.batchRanges(), streams = host.instanceStreams();
    const { pass, batch, first, count } = ranges.columns;
    const world = streams.columns.instWorld;
    const { firstPass, passWhich, passCount } = this;
    const keys = this.rowKeys, texts = this.rowKeyTexts;
    let movingLayers = 0, boxes = 0;
    for (let r = 0; r < ranges.count; r++) {
      const p = pass[r]!;
      if (p !== castersPass && (p - firstPass >= passCount || passWhich[p - firstPass] !== PASS_WHICH_MOVING)) continue;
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
        if (countedAt[row] !== stamp) {
          countedAt[row] = stamp;
          counted[row] = 0;
        }
        counted[row]! += count[r]!;
        const k = texts[row]!;
        if (keyRows.get(k) !== row) keyRows.set(k, row);
        continue;
      }
      // The core's movers: where each stands, so the cache takes it away next frame (R49; extra boxes are safe).
      const local = meshBounds(key.src);
      for (let i = first[r]!, end = i + count[r]!; i < end; i++) {
        transformAabb(local, world, i * 16, box);
        for (let a = 0; a < 6; a++) movers[boxes++] = box[a]!;
      }
    }
    // Written in place and cut to this frame's length: the same length each steady frame keeps the list's store.
    movers.length = boxes;
    w.movers = movingLayers;
    w.settled = meshes.settled;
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
    this.geometryAt = this.geometryDevice = this.geometryKept = this.texturesAt = this.texturesDevice = -1;
    this.namedTextures.length = 0;
    // Another host's rows and slots: nothing this feed wrote is in them.
    this.slotOfId.fill(0);
    this.rowId.fill(0);
    this.rowWrote.fill(0);
    this.rowVersion.fill(0);
    this.rescan = true;
    this.unwritten = false;
    this.failedOn = 0;
    this.written = null;
    this.target = null;
    this.groupEnd = 0;
    this.groupAt = this.drewAt = -1;
    // Another host's rows: nothing is marked in them.
    this.marks.length = this.nextMarks.length = this.marked.length = this.markedKeys.length = 0;
    this.unheld.length = this.unheldAt.length = this.unheldKeys.length = 0;
    this.claimedAt = this.marksFrom = -1;
  }

  /**
   * The fallback rule (the file's header), decided here and only here for both ways a frame is drawn: the cascade
   * layers the core leaves to Babylon (ruling R59), with the batches it holds claimed for the others; or -1 when the
   * frame is Babylon's whole (nothing claimed).
   */
  private decide(generator: object): number {
    const batches = this.batches;
    batches?.claimCascades(null);
    const frame = this.source.engine.frameId;
    const w = this.written, host = this.host;
    if (!host || !batches || !w || w.frame !== frame || !w.planned || w.frameOf!.generator !== generator || this.device !== "attached") return -1;
    // Rows a renderer's change still waits on: the core's passes may list a caster as it was (a ghost shadow, or the
    // wrong casters for a batch it holds). And a device the core failed on: Babylon draws until the core has another.
    if (!w.settled || this.failedOn === this.deviceNumber) return -1;
    // A feed that threw after this one applied the frame: the host took the frame as refused, and the renderer draws
    // it whole without the core (`CoreHost.frame`).
    if (this.summary !== null && this.summary.refused) return -1;
    // Ruling R59: a cascade whose decision changed since the rows were written (the cache heard of a change late in the
    // frame) is left to Babylon's task, which draws it whole; the core draws the others. All of them changed: Babylon's.
    const now = w.frameOf!.cache.decide(); // the same array, unchanged, when decided ahead in this frame
    const cascades = w.decisions.length;
    if (now.length !== cascades) return -1;
    let leave = 0;
    for (let i = 0; i < cascades; i++) if (now[i] !== w.decisions[i]) leave |= 1 << i;
    if (leave === (1 << cascades) - 1) return -1;
    const map = gpuTextureOf((w.frameOf!.generator.getShadowMap() as unknown as { depthStencilTexture?: unknown } | null)?.depthStencilTexture);
    if (map !== w.map) return -1;
    // A batch the core would draw unlike Babylon: the frame is Babylon's.
    this.wrong = false;
    this.nextMarks.length = 0;
    this.claimedAt = frame;
    this.claims++;
    batches.claimCascades(this.claim, leave);
    if (this.wrong) {
      batches.claimCascades(null);
      return -1;
    }
    return leave;
  }

  /**
   * The depth group's call (task C2), from the one frame-graph task before Babylon's first shadow task
   * (`coreDepthGroup.ts`), for the cascaded task of `generator`, in a frame whose every layer is drawn whole
   * (`Written.whole`): one hand-over (R63), Babylon's flush, then the core's one submit. The core decides which chains
   * it encodes before it encodes any (R62): a layer it refused, or one left, is Babylon's whole. True when the core drew;
   * the seam before Babylon's task then holds the batches it drew (`before`). A frame with a cached layer makes no call:
   * the seams draw it.
   */
  group(generator: object): boolean {
    const w = this.written, engine = this.source.engine, frame = engine.frameId;
    if (!w || !w.whole || w.frame !== frame) return false;
    const began = performance.now(); // ADR 0831: a hand-over's time starts with its decision (added only when it ran)
    const leave = this.decide(generator);
    if (leave < 0) return false;
    const batches = this.batches!, cache = w.frameOf!.cache;
    // Always after a flush (ruling R57 was measured in task P7e and taken out, `before`).
    const status = this.groupCall.run(engine, this.host!, 0, this.passLayers, this.passCount, leave);
    if (status !== STATUS_OK && status !== STATUS_PARTIAL) {
      batches.claimCascades(null);
      if (status === STATUS_DEVICE) this.groupFailed(status);
      this.spent(began);
      return false;
    }
    const left = this.groupCall.left;
    this.groupAt = frame;
    this.left = left;
    // The expander gives Babylon's task a held batch's casters in every layer it draws whole (the same answers).
    if (left !== leave) batches.claimCascades(this.claim, left);
    cache.coreDrew(left);
    this.spent(began);
    return true;
  }

  /**
   * Seam 0, before Babylon's shadow task for `generator` (a pass of the frame graph). In a frame with a cached layer it
   * is the proof's: the fallback rule (`decide`), then `execute_seam(0)`; true when the core drew, and the task then
   * draws only what the core left. In a frame drawn whole the group call has drawn (`group`): this only holds the
   * batches the core drew while the task of `generator` draws (another light's task holds none).
   */
  before(generator: object): boolean {
    const w = this.written, frame = this.source.engine.frameId;
    if (w && w.whole && w.frame === frame) {
      const drew = this.groupAt === frame && w.frameOf!.generator === generator;
      this.batches?.claimCascades(drew ? this.claim : null, this.left); // the same answers as the group's claim
      return drew;
    }
    const began = performance.now(); // ADR 0831: a seam's time starts with its decision (added only when it ran)
    this.drewAt = -1; // the seam 1 after this task is this task's: another light's task is Babylon's whole
    const leave = this.decide(generator);
    if (leave < 0) return false;
    const batches = this.batches!;
    // Always after a flush. Ruling R57 (no flush where nothing Babylon holds unsubmitted touches what the core uses) was
    // built and measured in task P7e: the cost moved to the core's own pass, which then starts its own submission
    // ahead of Babylon's (cascades/casters 0.49 to 0.81 ms against 0.37 to 0.42 after a flush), so it was taken out.
    const status = this.seam(SEAM_CASCADES_BEFORE, leave);
    if (status !== STATUS_OK) {
      batches.claimCascades(null);
      this.spent(began);
      return false;
    }
    w!.frameOf!.cache.coreDrew(leave);
    this.drewAt = frame;
    this.left = leave;
    this.spent(began);
    return true;
  }

  /**
   * Seam 1, after Babylon's shadow task: the core's movers over the layers, in a frame seam 0 drew, right after the
   * task seam 0 drew before. A tier may draw more than one cascaded light (`lighting.ts`), each task between seams of
   * its own: seam 0 before another light's task answers false and forgets the draw, so that task's seam 1 does nothing
   * (`drewAt`), and seam 1 acts once a frame. Run only when the core listed a moving caster in a layer it draws: a seam
   * flushes Babylon's encoders, and the pass after a flush costs the GPU about 0.3 ms more (check 2, a seam that flushes
   * and draws nothing), which a seam with nothing to draw would pay for no draw. In a frame drawn whole (the group's)
   * it only lets the batches go.
   *
   * **When it fails.** The core decides once, at the frame's first seam, whether every draw of the frame's cascades can
   * be made (`passes/cascades.rs`, "ready, or nothing"), and nothing the host does between the seams changes a table,
   * a mesh, a texture or the device; so seam 1 after a seam 0 that drew answers anything but `Ok` only when the device
   * refused a call. Babylon's task has drawn by then without the core's movers, so their shadows are missing this
   * frame. From the next frame Babylon draws the cascades, the cache redraws every layer from a cleared one (its copy
   * included), and nothing is held while the core has this device (`failedOn`): a lost device given back, or a new host,
   * tries the core again.
   */
  after(): void {
    const host = this.host, frame = this.source.engine.frameId, w = this.written, left = this.left;
    const drew = this.drewAt === frame;
    this.drewAt = -1;
    if (host && drew && w && w.frame === frame && !w.whole && (w.movers & ~left) !== 0) {
      const began = performance.now(); // ADR 0831
      const status = this.seam(SEAM_CASCADES_AFTER, left);
      if (status !== STATUS_OK) {
        this.failedOn = this.deviceNumber;
        w.frameOf!.cache.redraw();
        console.warn(`[myco] the render core's cascade movers were not drawn this frame (status ${status}): Babylon draws the cascades until the core is given another device.`);
      }
      this.batches?.claimCascades(null);
      this.spent(began);
      return;
    }
    this.batches?.claimCascades(null);
  }

  /** The seam's call (`execute_seam`) after Babylon's flush, with a callback made once (a seam allocates nothing). */
  private seam(which: number, leave: number): number {
    this.seamWhich = which;
    this.seamLeave = leave;
    return runSeam(this.source.engine, this.runSeamCall);
  }

  private seamWhich = 0;
  private seamLeave = 0;
  private readonly runSeamCall = (): number => this.host!.executeSeam(this.seamWhich, this.seamLeave);

  /**
   * **When the core fails on the device** (task C2: the group's `STATUS_DEVICE`, the device refused a call; or the
   * device's owner told of a failure, `DeviceProvider.onFailure`: an error no scope caught, whoever's call it was, or the
   * device lost). The core may have drawn part of the frame's cascades; Babylon draws them all this frame (nothing held,
   * no clear skipped), the cache redraws every layer from a cleared one from the next frame (its copy included), and
   * neither the group nor the seams run while the core has this device (`failedOn`, read by `decide`): a lost device
   * given back, or a new host, tries the core again. The owner counts the failures (`DeviceProvider.failures`, the
   * host's `groupFailures`).
   */
  private groupFailed(status: number): void {
    this.failedOn = this.deviceNumber;
    this.written?.frameOf?.cache.redraw();
    if (this.failureSaid === this.deviceNumber) return;
    this.failureSaid = this.deviceNumber;
    console.warn(`[myco] the render core's cascades failed on the GPU device (status ${status}): Babylon draws the cascades until the core is given another device.`);
  }

  /**
   * ADR 0831 (`FrameStats.coreSeamMs`): adds a seam that ran, from `began` to now, to the engine's seam time. A seam's
   * time is all it adds to the frame on this thread: seam 0's fallback decision and the batches it holds, Babylon's
   * flush, the core's call (`execute_seam`: it encodes and submits its passes), and what the host does to hand the frame
   * back (the cache told what the core drew, the batches let go). Not in it: the core's lists for those passes (`prepare`,
   * `write`, `plan`, `apply`; `drawListsMs`), and a seam decided against (no seam ran: the frame is Babylon's).
   */
  private spent(began: number): void {
    (this.seamTime ??= seamTimeOf(this.source.engine)).ms += performance.now() - began;
  }

  private seamTime: SeamTime | null = null;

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

  /** A frame this feed writes no pass row in: the rows it set `group` in before are in none (`writeRows`). */
  private ungroup(host: CoreHost): void {
    if (this.groupEnd === 0 || host !== this.host) return;
    const group = host.table(PASS).group;
    for (let row = 0; row < this.groupEnd && row < group.length; row++) group[row] = 0;
    this.groupEnd = 0;
  }

  /** A view row of this frame's (its index among them). */
  private view(layer: number, sided: boolean): number {
    const v = this.viewCount++;
    this.viewLayers[v] = layer;
    this.viewSided[v] = sided;
    return v;
  }

  private pass(layer: number, which: number, view: number): void {
    const p = this.passCount++;
    this.passLayers[p] = layer;
    this.passWhich[p] = which;
    this.passViews[p] = view;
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
    if (!this.stopWatching) {
      // Task C2: a failure on the device (an error no scope caught, or its loss; the owner counts it) turns the group
      // off on it, and the seams with it. Told before the state listeners, so a loss turns off the device the core drew on.
      const stopFailures = shared.onFailure(() => {
        if (this.host !== null && this.device === "attached") this.groupFailed(STATUS_DEVICE);
      });
      const stopStates = shared.onStateChange((state) => {
        if (state === "ready" && this.device !== "absent") this.device = "none"; // a new device: attached again next frame
        else if (state !== "ready") this.device = state === "lost" ? "none" : "absent";
      });
      this.stopWatching = () => {
        stopFailures();
        stopStates();
      };
    }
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

  /**
   * The alpha textures the material rows name, each given its slot (`CoreHost.textureSlot`, which imports it on its
   * first use and counts the frame's use). One the core can't read as Babylon does (block compressed, turned, not
   * ready), or any while the core has no device, has none: its rows name `NO_IMPORT`, so a frame that draws it is not
   * ready, and Babylon's.
   *
   * The ids the rows name are listed again only when the rows named or let go of a texture (their version) or the
   * device changed. Each frame goes through the ids named now (the rows give a freed id out again, so these are at most
   * as many as the textures named at once): a texture still loading gets its slot when ready, and one whose GPU texture
   * Babylon made again (a reload) another slot. A texture that has its slot costs an identity lookup in the table.
   */
  private importTextures(host: CoreHost, meshes: CoreMeshRows): void {
    const named = this.namedTextures;
    const version = meshes.textureVersion;
    if (version !== this.texturesAt || this.texturesDevice !== this.deviceNumber) {
      this.texturesAt = version;
      this.texturesDevice = this.deviceNumber;
      named.length = 0;
      for (let id = 1; id <= meshes.textureCount; id++) if (meshes.alphaTexture(id)) named.push(id);
      this.fitIds(meshes.textureCount + 1);
    }
    const attached = this.device === "attached";
    const translation = ++this.translations;
    const slotOfId = this.slotOfId;
    this.slotsChanged = false;
    for (let i = 0; i < named.length; i++) {
      const id = named[i]!;
      const t = attached ? (meshes.alphaTexture(id) as { isReady(): boolean; getInternalTexture(): unknown; uAng?: number; vAng?: number; wAng?: number } | null) : null;
      const gpu = t && t.isReady() ? gpuTextureOf(t.getInternalTexture()) : null;
      const slot = gpu && !COMPRESSED.test(gpu.format ?? "") && !t!.uAng && !t!.vAng && !t!.wAng ? host.textureSlot(gpu) : 0;
      const value = slot === 0 ? NO_IMPORT : slot;
      if (slotOfId[id] !== value) {
        slotOfId[id] = value;
        this.changedAt[id] = translation;
        this.slotsChanged = true;
      }
    }
  }

  /**
   * Puts each material row's slot in its `alpha_slot` (the file's header, "Import slots"): in the rows the mesh rows
   * wrote this frame, which hold their texture id, and in the rows naming an id whose slot changed. After every
   * `textureSlot` call of the frame, since one may grow the memory. A row this feed wrote and nobody since keeps its
   * value: a steady frame reads an empty log and writes nothing.
   */
  private slotRows(host: CoreHost): void {
    const table = host.table(MATERIAL);
    const alpha = table.alphaSlot, version = table.version, rows = alpha.length;
    if (rows === 0) return;
    this.fitRows(rows);
    const { rowWrote, rowVersion } = this;
    const log = host.memory.log(MATERIAL.id as RowTableId);
    const logged = log.length > 0 ? log[0]! : 0;
    if (this.rescan) {
      // Rows written while this feed did not look: any whose value or version is not what it left holds an id.
      this.rescan = false;
      for (let r = 1; r < rows; r++) if (alpha[r] !== rowWrote[r] || version[r] !== rowVersion[r]) this.readRow(r, alpha, version);
    } else if (logged > host.memory.logRows) {
      // The log overflowed (the writer only counted past it): the rows written this frame are those marked dirty.
      const dirty = table.dirty;
      for (let r = 1; r < rows; r++) if (dirty[r] !== 0) this.readRow(r, alpha, version);
    } else {
      for (let i = 1; i <= logged; i++) {
        const r = log[i]!;
        if (r > 0 && r < rows) this.readRow(r, alpha, version);
      }
    }
    if (!this.slotsChanged) return;
    const { rowId, changedAt } = this, translation = this.translations;
    for (let r = 1; r < rows; r++) {
      const id = rowId[r]!;
      if (id !== 0 && id < changedAt.length && changedAt[id] === translation) this.writeRow(r, alpha, version);
    }
  }

  /** Row `r` was written by the mesh rows: it holds their texture id, which it is to name by slot. */
  private readRow(r: number, alpha: Uint32Array, version: Uint32Array): void {
    this.rowId[r] = alpha[r]!;
    this.writeRow(r, alpha, version);
  }

  private writeRow(r: number, alpha: Uint32Array, version: Uint32Array): void {
    const id = this.rowId[r]!;
    const value = id === 0 ? 0 : id < this.slotOfId.length && this.slotOfId[id] !== 0 ? this.slotOfId[id]! : NO_IMPORT;
    alpha[r] = value;
    this.rowWrote[r] = value;
    this.rowVersion[r] = version[r]!;
  }

  /** The by-id arrays hold ids below `ids` (grown by doubling: an allocation only when more ids are named). */
  private fitIds(ids: number): void {
    if (ids <= this.slotOfId.length) return;
    let size = this.slotOfId.length;
    while (size < ids) size *= 2;
    this.slotOfId = grown(this.slotOfId, size);
    this.changedAt = grown(this.changedAt, size);
  }

  /** The by-row arrays hold the material table's rows (grown with the table). */
  private fitRows(rows: number): void {
    if (rows <= this.rowId.length) return;
    let size = this.rowId.length;
    while (size < rows) size *= 2;
    this.rowId = grown(this.rowId, size);
    this.rowWrote = grown(this.rowWrote, size);
    this.rowVersion = grown(this.rowVersion, size);
  }

  /** The frame's cascade view rows and pass rows. */
  private writeRows(host: CoreHost, target: CascadeTarget, mapSlot: number): void {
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
    for (let v = 0; v < this.viewCount; v++) {
      const row = this.firstView + v, layer = this.viewLayers[v]!;
      if (row >= views.layer.length) break;
      const matrix = generator.getCascadeTransformMatrix(layer)!, transform = matrix.m;
      // The planes the caster lists cull by (`cascadeCasterList`): the cascade's box, its near side replaced by one
      // every point is in front of (depth clamping draws a caster between the light and the box), and the camera's
      // sides the light doesn't shine in through (ADR 0733) for the whole and moving draws.
      Frustum.GetPlanesToRef(matrix, planes);
      planes[0]!.normal.set(0, 0, 0);
      planes[0]!.d = 1;
      // Cut to the box's six, never to none (an array cut to no length lets go of its store): the camera's sides follow.
      tested.length = 6;
      for (let i = 0; i < 6; i++) tested[i] = planes[i]!;
      if (this.viewSided[v] && seen) shadowedSides(seen, sides, tested);
      views.light[row] = 0;
      views.layer[row] = layer;
      views.planeCount[row] = tested.length;
      views.flags[row] = flags;
      views.mapSize[row] = request.mapSize;
      views.textureSlot[row] = mapSlot;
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
    // The rows before this feed's are the views' and the casters pass (kinds 0 and 1), which write no group: in none,
    // whatever a row of that number was last frame (a row keeps its group value until written again). So this feed's
    // first row is the group's bit 0 (`group`).
    const group = passes.group, end = this.firstPass + this.passCount;
    for (let row = 0; row < this.firstPass && row < group.length; row++) group[row] = 0;
    // And rows this feed wrote last frame past this frame's last: another feed's now, or none.
    for (let row = end; row < this.groupEnd && row < group.length; row++) group[row] = 0;
    this.groupEnd = end;
    // Task C2: a frame drawn whole is the depth group's, each layer's one row a chain on the map's layer, cleared first;
    // a frame with a cached layer is in no group, and the proof's seams draw it (`Written.whole`).
    const whole = this.whole;
    for (let p = 0; p < this.passCount; p++) {
      const row = this.firstPass + p;
      if (row >= passes.kind.length) break;
      const layer = this.passLayers[p]!, which = this.passWhich[p]!, at = layer * 3 + which;
      passes.kind[row] = PASS_KIND_CASCADE;
      passes.which[row] = which;
      passes.flags[row] = passFlags;
      passes.view[row] = this.firstView + this.passViews[p]!;
      passes.layerMaskLo[row] = EVERY_LAYER;
      passes.layerMaskHi[row] = EVERY_LAYER;
      if (at >= passHashes.length || passHashes[at] === 0) passHashAt(at, layer, which);
      passes.keyHash[row] = passHashes[at]!;
      passes.group[row] = whole ? GROUP_DEPTH : 0;
      passes.targetSlot[row] = whole ? mapSlot : 0;
      passes.targetLayer[row] = whole ? layer : 0;
      passes.sourceSlot[row] = 0;
      passes.sourceLayer[row] = 0;
      passes.loadMask[row] = 0;
    }
  }
}

/** `from`'s values in a new array of `size` (the rest 0). */
function grown(from: Uint32Array, size: number): Uint32Array<ArrayBuffer> {
  const to = new Uint32Array(size);
  to.set(from);
  return to;
}
