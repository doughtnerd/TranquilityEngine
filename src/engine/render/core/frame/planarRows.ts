/**
 * @internal The World's planar mirrors as rows of the core's probe table and as views of its frame (ADR 0785, 0834; task
 * D13c of milestone CM4), without Babylon. How a mirror is drawn, kept and read is `render-core/src/passes/planar`; what
 * is done with the same component on Babylon's backend, `babylon/planarReflections.ts`.
 *
 * **A mirror** has a row while it is on and the tier has mirrors: its middle and turn (not its node's scale: `size` is in
 * metres), its numbers, and the mirror that leads it. Mirrors in one plane whose views would be the same share one, the
 * first of them in the World leading.
 *
 * **A picture** is of a mirror for one camera, in one of the core's {@link PICTURES} places, which is given out here. Of
 * the mirrors a camera faces and sees, the tier's number have one, the largest on its screen first. Past eight, over all
 * cameras, the smallest on their screens have none, and it is said.
 *
 * **What a frame draws** is at most {@link VIEWS_MOST} views, fewer where cameras lie over one another (each takes a
 * target set of the core's, as a mirror does):
 *
 * - *`everyFrame`*: each, every frame; those past the frame's room have no picture, always the same ones. On a tier of
 *   more than {@link PLANAR_EVERY_FRAME} mirrors a camera (Ultra) that is so of the two most seen, as far as the room goes,
 *   and the others take turns, half of them a frame. Only there does a surface read a mirror a frame old, never an older
 *   one: `Pass.source_layer` tells the core for how many more frames a picture may be read.
 * - *`onEnable`, `onDemand`*: when it has none, was turned on or asked for one, or its camera's size changed; one place of
 *   the frame's room is theirs while there is such a mirror. Kept until then, as it was taken. One taken while the World
 *   was still arriving ({@link worldReady}, its models, the core's pipelines) is taken again until it is there.
 *
 * A camera that is not drawn, a mirror that is off or gone and a replaced device have no picture: the core lets go of it
 * by the same rules.
 *
 * **The mirrored view.** The camera's, mirrored in the plane, `V M`. That turns every triangle's winding round; the
 * picture is turned left for right as well (`diag(-1, 1, 1) V M`, a rigid turn again), so that the core draws it with
 * the pipelines it has. Unreal turns the culling round instead (`bReverseCulling`). It is read by the matrix it was drawn
 * with, so which way round it lies makes no difference to the reader. Its near plane is the mirror's, lowered by
 * `clipOffset` (Lengyel's oblique projection, plain depth: 0 on the plane), its far plane the mirror's `far`. It is culled
 * by the four sides, the far plane and the mirror itself: what lies wholly in or under the plane, the floor that carries
 * the mirror too, is not drawn. Its LOD groups show a level coarser than their height in it asks for.
 *
 * **Cost.** A steady frame allocates nothing.
 */
import { LAYER_BITS } from "../../../core/layers";
import { basisToQuaternion } from "../../../core/mat4";
import { onceWarner } from "../../../core/onceWarnings";
import type { World } from "../../../core/World";
import type { Camera } from "../../camera";
import { PlanarReflectionProbe } from "../../components";
import { Graphics } from "../../Graphics";
import { obliqueProjectionFor, PLANAR_EVERY_FRAME, PLANAR_RESOLUTION_SCALE, planarViewSize } from "../../planarReflection";
import { renderSpace } from "../../renderOrigin";
import { viewportRectInto, type ViewportRect } from "../../viewportRect";
import type { VisibilityView } from "../../visibility/types";
import { cameraView } from "../../visibility/views";
import { ENVIRONMENT_FLAGS, GEOMETRY_TARGETS, PASS, PASS_FLAGS, PASS_KIND_GEOMETRY, PROBE, PROBE_FLAGS, PROBE_KIND_PLANAR, TONE_CURVE_NONE, VIEW, VIEW_KIND_TEXTURE, VIEW_PARAMS } from "../abi";
import type { CoreHost, FrameCapacities, FrameInputs } from "../CoreHost";
import type { EnvironmentInputs } from "../environment/environmentInputs";
import { frameCameras, viewRowOf } from "./frameCameras";
import type { CoreFrameContext, RowWriter, RowWriterFactory } from "./hooks";
import { listRoom } from "./listRoom";
import { viewPixelSize, type PixelSize } from "./viewPixels";
import { ModelsReady, worldReady } from "./worldReady";

/** The places for pictures the core has (`passes/planar`'s `PICTURES_MOST`). */
const PICTURES = 8;
/** The mirrored views a frame draws at most. */
const VIEWS_MOST = 4;
/**
 * The target sets of their own a frame's views have in the core (`passes/scene.rs`, `MAX_OWN`), less the one a reflection
 * probe's face takes: the cameras that lie over another's take theirs first.
 */
const OWN_SETS = 6 - 1;
/** Frames after its own a picture may be read: for good, and until its next turn. */
const KEPT = 0xffff, A_TURN = 1;
/** Mirrors share a view when no part of their normals differs by more, and their planes lie no further apart, metres. */
const SAME_NORMAL = 1e-4, SAME_PLANE = 1e-3;
/** How far over the mirror, metres, a thing must reach to be drawn. */
const OVER = 1e-3;
/** A camera nearer to the plane than this, metres, sees nothing in it. */
const LEAST_DISTANCE = 1e-3;
/** LOD levels a mirrored view shows coarser than their height asks (ADR 0785 section 1.2, as today's and HDRP's own bias). */
const LEVELS_COARSER = 1;
/** What a view's geometry pass writes: what every camera's does (`viewRows.ts`). */
const TARGETS = GEOMETRY_TARGETS.VIEW_DEPTH | GEOMETRY_TARGETS.NORMAL | GEOMETRY_TARGETS.VELOCITY | GEOMETRY_TARGETS.REFLECTIVITY | GEOMETRY_TARGETS.ALBEDO;
/** The names of the views and their passes, one a picture given out (from `KEY` on). */
const KEY = 0xd13c0000;

const finite = (v: number, or = 0): number => (Number.isFinite(v) ? v : or);

/** The numbers a row is written from: centre, half size, rotation, depth, strength, roughest, blurred. */
const NUMBERS = 13;

interface Mirror {
  readonly of: PlanarReflectionProbe;
  handle: number;
  row: number;
  /** The writer's pass that last saw its component. */
  seen: number;
  live: boolean;
  /** The times it turned on. */
  enables: number;
  /** What its row was last written with, and what it names its picture by. */
  readonly numbers: Float32Array;
  names: number;
  /** Its middle, its axes (the third the normal) and its plane's distance, from the render origin. */
  readonly place: Float64Array;
  halfWidth: number;
  halfHeight: number;
  /** The mirror whose view it shows; itself for one that leads. */
  leader: Mirror;
  /** Of one that leads: how often its mirrors turned on and asked, together. */
  turnedOn: number;
  asked: number;
  /** Of one that leads: the largest of its mirrors' {@link AREA} on the camera looked at. */
  readonly area: Float64Array;
}

/** One of the core's places for a picture, and what is in it. */
interface Slot {
  readonly index: number;
  /** The leading mirror and the camera it is of; null: empty. */
  mirror: Mirror | null;
  camera: Camera | null;
  key: number;
  width: number;
  height: number;
  /** The frame it was last drawn in, and the one it was last wanted in. */
  drawn: number;
  wanted: number;
  /** Its mirror's counts then. */
  turnedOn: number;
  asked: number;
  /** It was drawn with the World there as far as known then; and that was so. */
  hoped: boolean;
  whole: boolean;
  /** This frame's: the camera's place in the list, and its view's and pass's rows. */
  from: number;
  view: number;
  pass: number;
  keep: number;
}

/** A mirror a camera is to have a picture of. */
interface Want {
  mirror: Mirror;
  camera: number;
  /** Its share of the camera's screen, and its place among the camera's. */
  readonly area: Float64Array;
  rank: number;
  width: number;
  height: number;
  slot: Slot | null;
  /** It is kept until something asks for another. */
  once: boolean;
  chosen: boolean;
}

// Scratch, filled and read within one call.
const SIZE: PixelSize = { width: 0, height: 0 };
const EDGE: ViewportRect = { x: 0, y: 0, width: 0, height: 1 };
const PICTURE_SIZE = [0, 0], SHARE = new Float64Array(1);
/** A polygon's corners (x, y, w), and the next one's: a rectangle cut by five planes has nine at most. */
let corners = new Float64Array(27), cut = new Float64Array(27);
/** The mirrored view, its plain projection and its oblique one, the plane in its space, and their product. */
const VIEW_MATRIX = new Float32Array(16), PLAIN = new Float32Array(16), OBLIQUE = new Float32Array(16);
const CLIP: [number, number, number, number] = [0, 0, 1, 0];

/** The edge in pixels of the fraction `at` of a side of `size`, as the core rounds it. */
function edge(at: number, size: number): number {
  EDGE.width = at;
  return viewPixelSize(SIZE, EDGE, size, 1).width;
}

/** What {@link areaOn} answers (a number a function returns may be made anew each time). */
const AREA = new Float64Array(1);

/** The share of the screen of `clip` that `m`'s rectangle covers, cut at its edges, 0 to 1, into {@link AREA}. */
function areaOn(m: Mirror, clip: ArrayLike<number>): void {
  const p = m.place;
  AREA[0] = 0;
  let count = 4;
  for (let i = 0; i < 4; i++) {
    const a = i === 1 || i === 2 ? m.halfWidth : -m.halfWidth, b = i > 1 ? m.halfHeight : -m.halfHeight;
    const x = p[0]! + a * p[3]! + b * p[6]!, y = p[1]! + a * p[4]! + b * p[7]!, z = p[2]! + a * p[5]! + b * p[8]!;
    corners[3 * i] = clip[0]! * x + clip[4]! * y + clip[8]! * z + clip[12]!;
    corners[3 * i + 1] = clip[1]! * x + clip[5]! * y + clip[9]! * z + clip[13]!;
    corners[3 * i + 2] = clip[3]! * x + clip[7]! * y + clip[11]! * z + clip[15]!;
  }
  // in front of the eye, then inside left, right, bottom and top (Sutherland and Hodgman)
  for (let side = 0; side < 5; side++) {
    const kx = side === 1 ? 1 : side === 2 ? -1 : 0, ky = side === 3 ? 1 : side === 4 ? -1 : 0, off = side === 0 ? 1e-6 : 0;
    let n = 0;
    for (let i = 0; i < count; i++) {
      const a = 3 * i, b = 3 * ((i + 1) % count);
      const da = corners[a + 2]! + kx * corners[a]! + ky * corners[a + 1]! - off, db = corners[b + 2]! + kx * corners[b]! + ky * corners[b + 1]! - off;
      if (da >= 0) {
        for (let k = 0; k < 3; k++) cut[3 * n + k] = corners[a + k]!;
        n++;
      }
      if (da >= 0 !== db >= 0) {
        const t = da / (da - db);
        for (let k = 0; k < 3; k++) cut[3 * n + k] = corners[a + k]! + t * (corners[b + k]! - corners[a + k]!);
        n++;
      }
    }
    if (n < 3) return;
    const held = corners;
    corners = cut;
    cut = held;
    count = n;
  }
  let twice = 0;
  for (let i = 0; i < count; i++) {
    const a = 3 * i, b = 3 * ((i + 1) % count), wa = corners[a + 2]!, wb = corners[b + 2]!;
    twice += (corners[a]! / wa) * (corners[b + 1]! / wb) - (corners[b]! / wb) * (corners[a + 1]! / wa);
  }
  AREA[0] = Math.min(1, Math.abs(twice) / 8);
}

/** Whether the views of `a` and `b` from one camera would be the same. */
function sharesView(a: Mirror, b: Mirror): boolean {
  const p = a.place, q = b.place, x = a.of, y = b.of;
  for (let k = 9; k < 12; k++) if (!(Math.abs(p[k]! - q[k]!) <= SAME_NORMAL)) return false;
  // (how far the one's middle is off the other's plane: their distances from the render origin say less far from it)
  const off = (p[0]! - q[0]!) * q[9]! + (p[1]! - q[1]!) * q[10]! + (p[2]! - q[2]!) * q[11]!;
  return Math.abs(off) <= SAME_PLANE && x.far === y.far && x.cullingMask === y.cullingMask && x.clipOffset === y.clipOffset && x.resolution === y.resolution && x.refresh === y.refresh;
}

class PlanarRows implements RowWriter {
  private readonly host: CoreHost;
  private readonly warn = onceWarner({ prefix: "[myco] " });
  private readonly models = new ModelsReady();

  private world: World | null = null;
  private stamp = 0;
  private readonly mirrors = new Map<PlanarReflectionProbe, Mirror>();
  /** The mirrors that are on, in the World's order; and those of them that lead. */
  private readonly live: Mirror[] = [];
  private readonly leaders: Mirror[] = [];

  private readonly cameras: Camera[] = [];
  private readonly views: VisibilityView[] = [];
  /** The cameras' rectangles in pixels: left, bottom, right, top. */
  private readonly rects: number[] = [];
  private readonly rect: ViewportRect = { x: 0, y: 0, width: 1, height: 1 };

  private readonly slots: Slot[] = Array.from({ length: PICTURES }, (_, index) => ({ index, mirror: null, camera: null, key: 0, width: 0, height: 0, drawn: -1, wanted: -1, turnedOn: 0, asked: 0, hoped: false, whole: false, from: 0, view: 0, pass: 0, keep: 0 }));
  /** The frame's wants, most seen first: the first `wantCount` of the list. */
  private readonly wants: Want[] = [];
  private wantCount = 0;
  /** What the frame draws: the first `drawCount` of the list. */
  private readonly drawing: Slot[] = [];
  private drawCount = 0;
  private frame = 0;
  private given = 0;
  /** The device the pictures are on. */
  private device = -1;
  /** The core planned the frame before. */
  private applied = false;
  /** A mirror that keeps its picture is still to have the one it keeps. */
  private waiting = false;
  private background = true;
  private readonly wanted = new Float32Array(NUMBERS);
  private readonly quaternion = new Float32Array(4);
  private readonly dropUnseen = (m: Mirror, of: PlanarReflectionProbe): void => {
    if (m.seen === this.stamp) return;
    m.live = false;
    this.freeRow(m);
    this.mirrors.delete(of);
  };

  constructor(private readonly context: CoreFrameContext) {
    this.host = context.host;
  }

  sync(world: World): void {
    this.world = world;
    const stamp = ++this.stamp, live = this.live, on = Graphics.tier.planarReflections > 0;
    const all = world._componentsOfType(PlanarReflectionProbe);
    let count = 0;
    for (let i = 0; i < all.length; i++) {
      const p = all[i]!;
      let m = this.mirrors.get(p);
      if (m === undefined) {
        m = { of: p, handle: 0, row: 0, seen: 0, live: false, enables: 0, numbers: new Float32Array(NUMBERS).fill(NaN), names: 0, place: new Float64Array(13), halfWidth: 0, halfHeight: 0, leader: null!, turnedOn: 0, asked: 0, area: new Float64Array(1) };
        m.leader = m;
        this.mirrors.set(p, m);
      }
      m.seen = stamp;
      const lit = on && p.isActiveAndEnabled && p.size.x > 0 && p.size.y > 0;
      if (lit && !m.live) m.enables++;
      m.live = lit;
      if (!lit) {
        this.freeRow(m);
        continue;
      }
      if (count < live.length) live[count] = m;
      else live.push(m);
      count++;
    }
    if (live.length !== count) live.length = count;
    if (this.mirrors.size !== all.length) this.mirrors.forEach(this.dropUnseen);
  }

  // --- What the frame draws -----------------------------------------------------------------------------------------

  prepare(capacities: FrameCapacities, settings: FrameInputs & EnvironmentInputs): void {
    const { host, live, slots } = this, world = this.world;
    this.frame++;
    this.drawCount = this.wantCount = 0;
    this.waiting = false;
    const applied = this.applied;
    this.applied = false;
    if (world === null || live.length === 0) {
      for (let k = 0; k < PICTURES; k++) this.empty(slots[k]!);
      return;
    }
    // room for the rows still to be made, beside the other probes'
    let rowless = 0;
    for (let i = 0; i < live.length; i++) if (live[i]!.handle === 0) rowless++;
    if (rowless > 0) host.reserve(PROBE.id, rowless);
    capacities.probes = (capacities.probes ?? 0) + live.length;

    frameCameras(world, this.cameras);
    this.placeAll(world);
    this.group();
    const there = this.keep(applied, world);
    const stacked = this.look();
    this.choose(Math.max(0, Math.min(VIEWS_MOST, OWN_SETS - stacked)), there);
    if (this.drawCount === 0) return;
    this.background = ((settings.environmentFlags ?? 0) & ENVIRONMENT_FLAGS.SKYBOX) === 0;
    const room = listRoom(host);
    for (let k = 0; k < this.drawCount; k++) {
      const slot = this.drawing[k]!;
      slot.view = settings.viewCount++;
      slot.pass = settings.passCount++;
      capacities.instances += room.instances;
      capacities.ranges += room.draws;
    }
    // (the rows of the core's own passes come after the host's)
    capacities.views = Math.max(capacities.views + this.drawCount, settings.viewCount);
    capacities.passes = Math.max(capacities.passes + this.drawCount, settings.passCount);
  }

  /** Where each mirror is, from the render origin. */
  private placeAll(world: World): void {
    const space = renderSpace(world);
    for (let i = 0; i < this.live.length; i++) {
      const m = this.live[i]!, p = m.of, e = p.node.entity, at = m.place;
      at.fill(0);
      at[3] = at[7] = at[11] = 1;
      if (p.node.transform) {
        const w = space.matrix(world, e), o = e * 16;
        for (let axis = 0; axis < 3; axis++) {
          const x = w[o + 4 * axis]!, y = w[o + 4 * axis + 1]!, z = w[o + 4 * axis + 2]!, long = Math.sqrt(x * x + y * y + z * z);
          at[axis] = w[o + 12 + axis]!;
          if (!(long > 1e-12)) continue; // (a node scaled to nothing: along the World's)
          at[3 + 3 * axis] = x / long;
          at[4 + 3 * axis] = y / long;
          at[5 + 3 * axis] = z / long;
        }
      }
      at[12] = -(at[9]! * at[0]! + at[10]! * at[1]! + at[11]! * at[2]!);
      m.halfWidth = finite(p.size.x) / 2;
      m.halfHeight = finite(p.size.y) / 2;
    }
  }

  /** Which mirror leads each. */
  private group(): void {
    const { live, leaders } = this;
    let count = 0;
    for (let i = 0; i < live.length; i++) {
      const m = live[i]!;
      m.leader = m;
      for (let k = 0; k < count; k++) {
        if (!sharesView(leaders[k]!, m)) continue;
        m.leader = leaders[k]!;
        break;
      }
      const leader = m.leader;
      if (leader === m) {
        m.turnedOn = m.asked = 0;
        if (count < leaders.length) leaders[count] = m;
        else leaders.push(m);
        count++;
      }
      leader.turnedOn += m.enables;
      leader.asked += m.of._captureRequests;
    }
    if (leaders.length !== count) leaders.length = count;
  }

  /** Empties the places the core has emptied, and hears how the pictures to be kept came out. Whether the World is there. */
  private keep(applied: boolean, world: World): boolean {
    const { host, slots, cameras } = this;
    const there = worldReady(host) && this.models.ready(world) && host.diagnostics().pipelinesPending === 0;
    const replaced = this.device !== host.deviceAttaches;
    this.device = host.deviceAttaches;
    for (let k = 0; k < PICTURES; k++) {
      const slot = slots[k]!, m = slot.mirror;
      if (m === null) continue;
      if (replaced || !m.live || m.leader !== m || cameras.indexOf(slot.camera!) < 0) {
        this.empty(slot);
        continue;
      }
      // (what it was drawn with may have been asked for in that very frame: only the next one tells)
      if (slot.hoped) slot.whole = applied && there;
      slot.hoped = false;
    }
    return there;
  }

  private empty(slot: Slot): void {
    slot.mirror = slot.camera = null;
    slot.drawn = -1;
    slot.hoped = slot.whole = false;
  }

  /** The mirrors each camera is to have, into {@link wants}, most seen first. How many cameras lie over another. */
  private look(): number {
    const { cameras, rects, leaders, live } = this, tier = Graphics.tier, grid = this.context.pixelGrid();
    const width = Math.min(0xffff, Math.max(1, Math.round(grid.width * grid.pixelRatio))), height = Math.min(0xffff, Math.max(1, Math.round(grid.height * grid.pixelRatio)));
    let stacked = 0;
    for (let i = 0; i < cameras.length; i++) {
      const c = cameras[i]!, r = viewportRectInto(this.rect, c.viewportPosition, c.viewportSize), o = 4 * i;
      viewPixelSize(SIZE, r, width, height);
      const across = SIZE.width, high = SIZE.height;
      while (rects.length < o + 4) rects.push(0);
      rects[o] = edge(r.x, width);
      rects[o + 1] = edge(r.y, height);
      rects[o + 2] = rects[o]! + across;
      rects[o + 3] = rects[o + 1]! + high;
      if (across === 0 || high === 0) continue;
      for (let k = 0; k < i; k++) {
        const q = 4 * k;
        if (rects[o]! >= rects[q + 2]! || rects[q]! >= rects[o + 2]! || rects[o + 1]! >= rects[q + 3]! || rects[q + 1]! >= rects[o + 3]!) continue;
        stacked++;
        break;
      }
      const v = (this.views[i] = cameraView(c, across, high, undefined, this.views[i] ?? null)), eye = v.position;
      for (let k = 0; k < leaders.length; k++) leaders[k]!.area[0] = 0;
      for (let k = 0; k < live.length; k++) {
        const m = live[k]!, p = m.place;
        if (p[9]! * eye[0] + p[10]! * eye[1] + p[11]! * eye[2] + p[12]! <= LEAST_DISTANCE) continue;
        areaOn(m, v.viewProjection);
        if (AREA[0]! > m.leader.area[0]!) m.leader.area[0] = AREA[0]!;
      }
      for (let rank = 0; rank < tier.planarReflections; rank++) {
        let best: Mirror | null = null;
        for (let k = 0; k < leaders.length; k++) {
          const { area } = leaders[k]!;
          if (area[0]! > 0 && (best === null || area[0]! > best.area[0]!)) best = leaders[k]!;
        }
        if (best === null) break;
        const { resolution, refresh } = best.of;
        // (through an array: a fraction read off a record and handed on is made anew each time)
        SHARE[0] = tier.planarResolution;
        if (resolution !== "tier") SHARE[0] = PLANAR_RESOLUTION_SCALE[resolution];
        if (SHARE[0] > 0) {
          planarViewSize(across, high, "tier", SHARE[0], PICTURE_SIZE);
          this.want(best, i, rank, refresh !== "everyFrame");
        }
        best.area[0] = 0;
      }
    }
    if (this.views.length > cameras.length) this.views.length = cameras.length;
    return stacked;
  }

  /** Puts a want in its place: after those as much seen. */
  private want(mirror: Mirror, camera: number, rank: number, once: boolean): void {
    const { wants } = this, area = mirror.area[0]!;
    if (this.wantCount === wants.length) wants.push({ mirror, camera, area: new Float64Array(1), rank, width: 0, height: 0, slot: null, once, chosen: false });
    let at = this.wantCount++;
    const w = wants[at]!;
    for (; at > 0 && wants[at - 1]!.area[0]! < area; at--) wants[at] = wants[at - 1]!;
    wants[at] = w;
    w.mirror = mirror;
    w.camera = camera;
    w.area[0] = area;
    w.rank = rank;
    w.width = PICTURE_SIZE[0]!;
    w.height = PICTURE_SIZE[1]!;
    w.once = once;
    w.chosen = false;
    w.slot = null;
    for (let k = 0; k < PICTURES; k++) {
      const slot = this.slots[k]!;
      if (slot.mirror === mirror && slot.camera === this.cameras[camera]) w.slot = slot;
    }
  }

  /** Chooses which wants the frame draws, `room` at most, and gives them their places. */
  private choose(room: number, there: boolean): void {
    const { wants } = this, turns = Graphics.tier.planarReflections > PLANAR_EVERY_FRAME;
    if (this.wantCount > PICTURES) {
      this.warn("pictures", `the core frame keeps ${PICTURES} mirrors' pictures over all cameras: the planar reflection probes that are smallest on their cameras' screens show none.`);
      this.wantCount = PICTURES;
    }
    let every = 0, often = 0;
    for (let i = 0; i < this.wantCount; i++) {
      const w = wants[i]!;
      if (w.slot !== null) w.slot.wanted = this.frame;
      if (w.once) continue;
      every++;
      if (w.rank < PLANAR_EVERY_FRAME) often++;
    }
    const own = every < this.wantCount && room > 1 ? room - 1 : room, most = turns ? 2 * own : own;
    if (every > most) {
      this.warn("views", `the core frame draws ${VIEWS_MOST} mirrors a frame at most, fewer when cameras lie over one another: the planar reflection probes that are smallest on their cameras' screens show none.`);
      for (let i = this.wantCount - 1; every > most; i--) {
        if (wants[i]!.once) continue;
        // (the last of the list go: what is left of it keeps its order)
        const gone = wants[i]!;
        for (let k = i; k < this.wantCount - 1; k++) wants[k] = wants[k + 1]!;
        wants[--this.wantCount] = gone;
        every--;
        if (gone.rank < PLANAR_EVERY_FRAME) often--;
      }
    }
    let drawn = 0;
    if (!turns) drawn = this.pick(every, ANY, there, 0);
    else {
      // those drawn every frame, as many as leave the others a turn in two; then half the others: first the ones that
      // could not be read any more, then the ones with no picture
      const always = Math.min(often, 2 * own - every), half = Math.ceil((every - always) / 2);
      drawn = this.pick(own, DUE, there, A_TURN);
      let others = 0;
      for (let i = 0, k = 0; i < this.wantCount; i++) {
        const w = wants[i]!;
        if (w.once) continue;
        const first = w.rank < PLANAR_EVERY_FRAME && k < always;
        if (first) {
          k++;
          if (!w.chosen && drawn < own) {
            this.draw(w, there, A_TURN);
            drawn++;
          }
        } else if (w.chosen) others++;
      }
      const left = Math.min(own - drawn, half - others);
      const made = left > 0 ? this.pick(left, NEW, there, A_TURN) : 0;
      drawn += made;
      if (left > made) drawn += this.pick(left - made, ANY, there, A_TURN);
    }
    // those that keep theirs, the one that has waited longest first
    for (; drawn < room; drawn++) {
      let next: Want | null = null;
      for (let i = 0; i < this.wantCount; i++) {
        const w = wants[i]!, slot = w.slot;
        if (!w.once || w.chosen) continue;
        if (slot !== null && slot.whole && slot.turnedOn === w.mirror.turnedOn && slot.asked === w.mirror.asked && slot.width === w.width && slot.height === w.height) continue;
        if (next === null || (slot?.drawn ?? -1) < (next.slot?.drawn ?? -1)) next = w;
      }
      if (next === null) break;
      this.draw(next, there, KEPT);
    }
    for (let i = 0; i < this.wantCount; i++) if (wants[i]!.once && !wants[i]!.slot?.whole) this.waiting = true;
  }

  /** Draws up to `count` mirrors of every frame that are as `which` says and not drawn yet, most seen first; how many. */
  private pick(count: number, which: number, there: boolean, keep: number): number {
    let picked = 0;
    for (let i = 0; i < this.wantCount && picked < count; i++) {
      const w = this.wants[i]!, last = w.slot?.drawn ?? -1;
      if (w.once || w.chosen || (which === DUE && (last < 0 || this.frame - last <= A_TURN)) || (which === NEW && last >= 0)) continue;
      this.draw(w, there, keep);
      picked++;
    }
    return picked;
  }

  private draw(w: Want, there: boolean, keep: number): void {
    const { slots, drawing } = this;
    let slot = w.slot;
    if (slot === null) {
      // an empty place, or the one that was wanted the longest ago
      for (let k = 0; k < PICTURES; k++) {
        const other = slots[k]!;
        if (other.mirror === null) {
          slot = other;
          break;
        }
        if (slot === null || other.wanted < slot.wanted) slot = other;
      }
      w.slot = slot!;
      slot!.mirror = w.mirror;
      slot!.camera = this.cameras[w.camera]!;
      slot!.whole = false;
      slot!.wanted = this.frame;
      slot!.key = KEY + (this.given++ & 0xffff);
    }
    w.chosen = true;
    slot = w.slot!;
    slot.width = w.width;
    slot.height = w.height;
    slot.drawn = this.frame;
    slot.turnedOn = w.mirror.turnedOn;
    slot.asked = w.mirror.asked;
    slot.whole = false;
    slot.hoped = there;
    slot.from = w.camera;
    slot.keep = keep;
    if (this.drawCount < drawing.length) drawing[this.drawCount] = slot;
    else drawing.push(slot);
    this.drawCount++;
  }

  // --- The rows -----------------------------------------------------------------------------------------------------

  write(): void {
    for (let i = 0; i < this.live.length; i++) this.writeMirror(this.live[i]!);
    for (let k = 0; k < this.drawCount; k++) this.writeView(this.drawing[k]!);
  }

  apply(): void {
    this.applied = true;
  }

  /** Whether every mirror that keeps its picture has it: a load waits for that (ADR 0189). */
  settled(): boolean {
    return !this.waiting;
  }

  releaseWorld(): void {
    this.stamp++;
    this.mirrors.forEach(this.dropUnseen);
    for (const slot of this.slots) this.empty(slot);
    for (const w of this.wants) w.slot = null;
    this.wants.length = this.drawing.length = this.live.length = this.leaders.length = this.cameras.length = this.views.length = 0;
    this.wantCount = this.drawCount = 0;
    this.world = null;
    this.waiting = false;
  }

  dispose(): void {
    this.releaseWorld();
  }

  private freeRow(m: Mirror): void {
    if (m.handle !== 0) this.host.free(PROBE.id, m.handle);
    m.handle = m.row = 0;
    m.numbers.fill(NaN);
  }

  /** Writes `m`'s row, if it differs from what the row holds. (Its leader's is written: it comes first in the World.) */
  private writeMirror(m: Mirror): void {
    const { host, wanted: w, quaternion: q } = this, p = m.of, at = m.place, held = m.numbers;
    if (m.handle === 0) m.handle = host.alloc(PROBE.id);
    if (m.handle === 0) return;
    w[0] = at[0]!;
    w[1] = at[1]!;
    w[2] = at[2]!;
    w[3] = m.halfWidth;
    w[4] = m.halfHeight;
    basisToQuaternion(at[3]!, at[4]!, at[5]!, at[6]!, at[7]!, at[8]!, at[9]!, at[10]!, at[11]!, q, 0);
    const long = Math.sqrt(q[0]! * q[0]! + q[1]! * q[1]! + q[2]! * q[2]! + q[3]! * q[3]!);
    for (let k = 0; k < 4; k++) w[5 + k] = long > 1e-6 ? q[k]! / long : k === 3 ? 1 : 0;
    w[9] = Math.max(0, finite(p.influenceDepth));
    w[10] = Math.max(0, finite(p.intensity));
    w[11] = Math.max(0, finite(p.maxRoughness));
    w[12] = p.roughReflections ? 1 : 0;
    let same = m.row !== 0 && m.names === m.leader.row + 1;
    for (let k = 0; k < NUMBERS && same; k++) same = held[k] === w[k];
    if (same) return;
    const row = host.meshes.markWritten(PROBE, m.handle);
    if (row === 0) {
      // a stale handle (the host was replaced under it): a new row the next frame
      m.handle = m.row = 0;
      return;
    }
    held.set(w);
    m.row = row;
    const t = host.table(PROBE), o = row * 4;
    t.flags[row] = PROBE_FLAGS.LIVE | PROBE_FLAGS.ENABLED | (p.refresh === "everyFrame" ? PROBE_FLAGS.REALTIME : 0);
    t.kind[row] = PROBE_KIND_PLANAR;
    for (let k = 0; k < 3; k++) t.position[o + k] = w[k]!;
    t.position[o + 3] = w[11]!;
    t.extent[o] = w[3]!;
    t.extent[o + 1] = w[4]!;
    t.extent[o + 2] = 0;
    t.extent[o + 3] = w[12]!;
    for (let k = 0; k < 4; k++) t.rotation[o + k] = w[5 + k]!;
    t.layerMask[row] = 0xffffffff;
    t.priority[row] = 0;
    t.blendDistance[row] = w[9]!;
    t.intensity[row] = w[10]!;
    t.texture[row] = 0;
    t.version[row] = t.prefilterVersion[row] = 0;
    t.owner[row] = p.node.entity;
    // the row of the mirror that leads, and one; 0 while that has none
    m.names = m.leader.row === 0 ? 0 : m.leader.row + 1;
    t.captureSlot[row] = m.names;
    t.resolution[row] = 0;
  }

  /** The view and the pass of the picture in `slot`. */
  private writeView(slot: Slot): void {
    const { host } = this, { view, pass: at } = slot, m = slot.mirror!, p = m.of, plane = m.place;
    const views = host.table(VIEW), params = host.table(VIEW_PARAMS), pass = host.table(PASS);
    if (view >= views.kind.length || at >= pass.kind.length || view >= params.fovY.length) return;
    const from = viewRowOf(this.cameras, slot.from), f4 = from * 4, f16 = from * 16, v3 = view * 3, v4 = view * 4, v16 = view * 16;
    const nx = plane[9]!, ny = plane[10]!, nz = plane[11]!, d = plane[12]!;
    const ex = params.eye[from * 3]!, ey = params.eye[from * 3 + 1]!, ez = params.eye[from * 3 + 2]!;
    const away = Math.max(LEAST_DISTANCE, nx * ex + ny * ey + nz * ez + d);
    // the eye, and the axes, of the mirrored camera; its right turned round, so that the three are a turn again
    const x = ex - 2 * away * nx, y = ey - 2 * away * ny, z = ez - 2 * away * nz, V = views.viewMatrix;
    for (let row = 0; row < 3; row++) {
      const a = V[f16 + row]!, b = V[f16 + 4 + row]!, c = V[f16 + 8 + row]!, along = 2 * (a * nx + b * ny + c * nz), sign = row === 0 ? -1 : 1;
      const mx = sign * (a - along * nx), my = sign * (b - along * ny), mz = sign * (c - along * nz);
      VIEW_MATRIX[row] = mx;
      VIEW_MATRIX[4 + row] = my;
      VIEW_MATRIX[8 + row] = mz;
      VIEW_MATRIX[12 + row] = -(mx * x + my * y + mz * z);
      CLIP[row] = mx * nx + my * ny + mz * nz;
    }
    VIEW_MATRIX[3] = VIEW_MATRIX[7] = VIEW_MATRIX[11] = 0;
    VIEW_MATRIX[15] = 1;
    // the camera's projection, its middle turned round with x, with the mirror's far plane
    const near = views.near[from]!, far = p.far > 0 ? Math.max(p.far, 2 * near) : views.far[from]!, flat = params.orthoHalfHeight[from]! > 0;
    for (let k = 0; k < 16; k++) PLAIN[k] = views.projection[f16 + k]!;
    PLAIN[8] = -PLAIN[8]!;
    PLAIN[12] = -PLAIN[12]!;
    const range = Math.max(far - near, 1e-9);
    PLAIN[10] = flat ? 1 / range : far / range;
    PLAIN[14] = flat ? -near / range : (-near * far) / range;
    // the plane, lowered (never past the eye), in the mirrored view's space: the eye is `away` under it
    CLIP[3] = Math.min(Math.max(0, finite(p.clipOffset)), away / 2) - away;
    obliqueProjectionFor(PLAIN, CLIP, true, false, OBLIQUE);

    const planes = views.planes, p24 = view * 24;
    for (let i = 0; i < 6; i++) {
      // near: the mirror; far; left, right, bottom, top: the last row of the plain clip space, and less one of the others
      let a: number, b: number, c: number, w: number;
      if (i === 0) {
        a = nx;
        b = ny;
        c = nz;
        w = d - OVER;
      } else if (i === 1) {
        a = -VIEW_MATRIX[2]!;
        b = -VIEW_MATRIX[6]!;
        c = -VIEW_MATRIX[10]!;
        w = far - VIEW_MATRIX[14]!;
      } else {
        const axis = i < 4 ? 0 : 1, sign = i & 1 ? -1 : 1, scale = sign * PLAIN[5 * axis]!;
        const ahead = PLAIN[11]! + sign * PLAIN[8 + axis]!, off = PLAIN[15]! + sign * PLAIN[12 + axis]!;
        a = scale * VIEW_MATRIX[axis]! + ahead * VIEW_MATRIX[2]!;
        b = scale * VIEW_MATRIX[4 + axis]! + ahead * VIEW_MATRIX[6]!;
        c = scale * VIEW_MATRIX[8 + axis]! + ahead * VIEW_MATRIX[10]!;
        w = scale * VIEW_MATRIX[12 + axis]! + ahead * VIEW_MATRIX[14]! + off;
        const long = Math.sqrt(a * a + b * b + c * c) || 1;
        a /= long;
        b /= long;
        c /= long;
        w /= long;
      }
      planes[p24 + 4 * i] = a;
      planes[p24 + 4 * i + 1] = b;
      planes[p24 + 4 * i + 2] = c;
      planes[p24 + 4 * i + 3] = w;
    }
    for (let c = 0; c < 4; c++) {
      for (let r = 0; r < 4; r++) {
        let sum = 0;
        for (let k = 0; k < 4; k++) sum += OBLIQUE[4 * k + r]! * VIEW_MATRIX[4 * c + k]!;
        const to = v16 + 4 * c + r;
        views.viewProjection[to] = views.prevViewProjection[to] = sum;
        views.viewMatrix[to] = VIEW_MATRIX[4 * c + r]!;
        views.projection[to] = OBLIQUE[4 * c + r]!;
      }
    }
    views.viewId[view] = 0;
    views.keyHash[view] = slot.key;
    views.kind[view] = VIEW_KIND_TEXTURE;
    views.cascadeCount[view] = 0;
    views.flags[view] = 0;
    views.width[view] = slot.width;
    views.height[view] = slot.height;
    views.drScale[view] = 1;
    views.near[view] = near;
    views.far[view] = far;
    views.fovY[view] = views.fovY[from]!;
    views.geometryTargets[view] = TARGETS;
    views.presentSurface[view] = 0;
    views.post[view] = 0;
    views.toneCurve[view] = TONE_CURVE_NONE;
    views.exposure[view] = 1;
    for (let k = 0; k < 4; k++) {
      views.rect[v4 + k] = views.viewport[v4 + k] = k < 2 ? 0 : 1;
      // what the camera has behind the World, or nothing where the environment is: it shows through
      views.clear[v4 + k] = this.background ? views.clear[f4 + k]! : 0;
      views.backdrop[v4 + k] = 0;
      views.originShift[v4 + k] = 0;
    }
    views.jitter[view * 2] = views.jitter[view * 2 + 1] = views.prevJitter[view * 2] = views.prevJitter[view * 2 + 1] = 0;

    const mask = (params.layerMask[from]! & p.cullingMask & LAYER_BITS) >>> 0;
    params.eye[v3] = x;
    params.eye[v3 + 1] = y;
    params.eye[v3 + 2] = z;
    params.fovY[view] = params.fovY[from]!;
    params.orthoHalfHeight[view] = params.orthoHalfHeight[from]!;
    params.near[view] = near;
    params.far[view] = far;
    params.sx[view] = params.sx[from]!;
    params.sy[view] = params.sy[from]!;
    params.layerMask[view] = mask;
    params.levelOffset[view] = LEVELS_COARSER;
    params.lodParent[view] = params.previewGroup[view] = params.previewLevel[view] = 0;
    params.targetWidth[view] = slot.width;
    params.targetHeight[view] = slot.height;
    // (which camera's surfaces read it)
    params.owner[view] = params.owner[from]!;

    pass.kind[at] = PASS_KIND_GEOMETRY;
    pass.which[at] = 0;
    pass.flags[at] = PASS_FLAGS.SEEN_ONLY;
    pass.view[at] = view;
    pass.layerMaskLo[at] = mask & 0xffff;
    pass.layerMaskHi[at] = mask >>> 16;
    pass.keyHash[at] = slot.key;
    // (on a pass that draws a mirror: the row that leads, the picture, and for how many frames more it may be read)
    pass.targetSlot[at] = m.row;
    pass.targetLayer[at] = slot.index;
    pass.sourceLayer[at] = slot.keep;
    pass.sourceSlot[at] = pass.loadMask[at] = 0;
  }
}

/** Which mirrors {@link PlanarRows.pick} takes: all, those whose picture can't be read any more, those with none. */
const ANY = 0, DUE = 1, NEW = 2;

/** The engine's writer (`parts.ts`). */
export const planarRows: RowWriterFactory = (context) => new PlanarRows(context);
