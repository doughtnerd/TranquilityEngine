/**
 * Which shadow casters each cascade draws (ADR 0739), over flat arrays: the renderer keeps every caster's world box here
 * as it moves, and asks once a cascade which are inside its planes and big enough to see (ADR 0075, 0710, 0733). The
 * answer carries a version an owner (a batch), the same while the same casters of it are inside, so a cascade whose
 * casters didn't change is left as it is.
 *
 * The test runs in the visibility module (`native/visibility/crates/vis-cull`, simd128) once it has loaded, and in
 * TypeScript until then and where there's no WebAssembly SIMD. Renderer-neutral; not public API.
 */
import { supportsSimd128 } from "../../wasm/simd";
import { visibilityModule, type VisibilityModule } from "./occlusion/module";

/** Where the camera is, and the smallest radius over distance a caster needs to cast (ADR 0710). */
export interface CasterSize {
  x: number;
  y: number;
  z: number;
  threshold: number;
}

/** A query's answer: the last one asked under its number. Good until casters are added or the next query. */
export interface CasterAnswer {
  /** By caster: 1 inside. */
  readonly inside: Uint8Array;
  /** By owner: a number that changes when one of its casters comes or goes. */
  readonly versions: Uint32Array;
  /** By owner: how many of its casters are inside. */
  readonly counts: Uint32Array;
}

/** The arrays and the test. The arrays may be new ones after any call: ask for them each time. */
export interface CasterCore {
  /** Room for `casters` casters of `owners` owners. What the arrays held is lost; the answers so far are kept. */
  reserve(casters: number, owners: number): void;
  /** Six columns as long as the room: min x, y, z, then max x, y, z. */
  boxes(): Float32Array;
  owners(): Uint32Array;
  /** Test the first `n` casters against `planes` (four numbers each, pointing inwards), as query `query`. */
  cull(query: number, n: number, planes: ArrayLike<number>, size: CasterSize | null): CasterAnswer;
  dispose(): void;
}

/** How far (metres) outside a plane a box still counts: single precision over a few kilometres. */
const SLACK = 1e-3;

/** @internal The rule in TypeScript. */
export class ScriptCasterCore implements CasterCore {
  private room = 0;
  private ownerRoom = 0;
  private box = new Float32Array(0);
  private owner = new Uint32Array(0);
  private readonly answers: { inside: Uint8Array; versions: Uint32Array; counts: Uint32Array }[] = [];

  reserve(casters: number, owners: number): void {
    this.room = casters;
    this.ownerRoom = owners;
    this.box = new Float32Array(casters * 6);
    this.owner = new Uint32Array(casters);
    for (const a of this.answers) {
      const { inside, versions } = a;
      (a.inside = new Uint8Array(casters)).set(inside.subarray(0, casters));
      (a.versions = new Uint32Array(owners)).set(versions.subarray(0, owners));
      a.counts = new Uint32Array(owners);
    }
  }

  boxes(): Float32Array {
    return this.box;
  }

  owners(): Uint32Array {
    return this.owner;
  }

  cull(query: number, n: number, planes: ArrayLike<number>, size: CasterSize | null): CasterAnswer {
    const { box, owner, room } = this;
    while (this.answers.length <= query) this.answers.push({ inside: new Uint8Array(room), versions: new Uint32Array(this.ownerRoom), counts: new Uint32Array(this.ownerRoom) });
    const answer = this.answers[query]!, { inside, versions, counts } = answer;
    counts.fill(0);
    const t = size ? size.threshold * size.threshold : 0;
    for (let i = 0; i < n; i++) {
      let now = 1;
      for (let p = 0; p < planes.length; p += 4) {
        // The box's corner furthest along the plane's normal.
        const a = planes[p]!, b = planes[p + 1]!, c = planes[p + 2]!;
        const x = box[(a >= 0 ? 3 * room : 0) + i]!, y = box[(b >= 0 ? 4 * room : room) + i]!, z = box[(c >= 0 ? 5 * room : 2 * room) + i]!;
        if (a * x + b * y + c * z + planes[p + 3]! + SLACK >= 0) continue;
        now = 0;
        break;
      }
      if (now && size) {
        const x = box[i]!, y = box[room + i]!, z = box[2 * room + i]!;
        const ex = (box[3 * room + i]! - x) / 2, ey = (box[4 * room + i]! - y) / 2, ez = (box[5 * room + i]! - z) / 2;
        const dx = x + ex - size.x, dy = y + ey - size.y, dz = z + ez - size.z;
        if (ex * ex + ey * ey + ez * ez < t * (dx * dx + dy * dy + dz * dz)) now = 0;
      }
      counts[owner[i]!]! += now;
      if (now === inside[i]) continue;
      inside[i] = now;
      versions[owner[i]!]!++;
    }
    return answer;
  }

  dispose(): void {}
}

/** @internal The rule in the visibility module. */
export class WasmCasterCore implements CasterCore {
  private readonly set: number;
  private room = 0;
  private ownerRoom = 0;

  constructor(private readonly module: VisibilityModule) {
    this.set = module.wasm.casters_new();
  }

  reserve(casters: number, owners: number): void {
    this.room = casters;
    this.ownerRoom = owners;
    this.module.wasm.casters_reserve(this.set, casters, owners);
  }

  // Views are made each time: the memory may have grown, for this set or for anything else in the module.
  boxes(): Float32Array {
    return new Float32Array(this.module.memory.buffer, this.module.wasm.casters_boxes_ptr(this.set), this.room * 6);
  }

  owners(): Uint32Array {
    return new Uint32Array(this.module.memory.buffer, this.module.wasm.casters_owners_ptr(this.set), this.room);
  }

  cull(query: number, n: number, planes: ArrayLike<number>, size: CasterSize | null): CasterAnswer {
    const { wasm, memory } = this.module, set = this.set;
    new Float32Array(memory.buffer, wasm.casters_planes_ptr(), planes.length).set(planes);
    wasm.casters_cull(set, query, n, planes.length / 4, size?.threshold ?? 0, size?.x ?? 0, size?.y ?? 0, size?.z ?? 0);
    return {
      inside: new Uint8Array(memory.buffer, wasm.casters_inside_ptr(set, query), this.room),
      versions: new Uint32Array(memory.buffer, wasm.casters_versions_ptr(set, query), this.ownerRoom),
      counts: new Uint32Array(memory.buffer, wasm.casters_counts_ptr(set, query), this.ownerRoom),
    };
  }

  dispose(): void {
    this.module.wasm.casters_free(this.set);
  }
}

/** The module for caster culling, or null where it can't run; it says nothing then, as the rule runs in TypeScript. */
async function loadCasterCore(): Promise<CasterCore | null> {
  if (!supportsSimd128()) return null;
  try {
    return new WasmCasterCore(await visibilityModule());
  } catch {
    return null;
  }
}

/** A box no plane lets in: its furthest corner is behind every one. */
const NOWHERE = 1e30;

/** @internal One renderer's shadow casters. */
export class CasterScene {
  private core: CasterCore = new ScriptCasterCore();
  private loading = false;
  private disposed = false;
  private room = 0;
  private ownerRoom = 0;
  /** Slots and owners handed out so far, and those given back. */
  private count = 0;
  private ownerCount = 0;
  private readonly free: number[] = [];
  private readonly freeOwners: number[] = [];
  /** The core's arrays, kept between queries (a query, or a wait, may move them). */
  private views: { box: Float32Array; owner: Uint32Array } | null = null;

  /** `restarted` is called when answers start over, their versions with them. */
  constructor(
    private readonly restarted: () => void,
    private readonly load: () => Promise<CasterCore | null> = loadCasterCore,
  ) {}

  /** A number for something that has casters. Give it back with `removeOwner` once it has none. */
  addOwner(): number {
    const owner = this.freeOwners.pop() ?? this.ownerCount++;
    if (owner >= this.ownerRoom) this.grow(this.room, Math.max(64, this.ownerRoom * 2));
    return owner;
  }

  removeOwner(owner: number): void {
    this.freeOwners.push(owner);
  }

  /** A caster of `owner`, its world box in `box` (min x, y, z, max x, y, z): its number. */
  add(owner: number, box: ArrayLike<number>): number {
    const slot = this.free.pop() ?? this.count++;
    if (slot >= this.room) this.grow(Math.max(256, this.room * 2), this.ownerRoom);
    this.arrays().owner[slot] = owner;
    this.setBox(slot, box);
    return slot;
  }

  remove(slot: number): void {
    const { box } = this.arrays();
    for (let a = 0; a < 6; a++) box[a * this.room + slot] = a < 3 ? NOWHERE : -NOWHERE;
    this.free.push(slot);
  }

  setBox(slot: number, from: ArrayLike<number>): void {
    const { box } = this.arrays(), room = this.room;
    for (let a = 0; a < 6; a++) box[a * room + slot] = from[a]!;
  }

  /** Which casters are inside `planes` (four numbers each, pointing inwards; 16 at most) and big enough for `size`. */
  cull(query: number, planes: ArrayLike<number>, size: CasterSize | null): CasterAnswer {
    this.start();
    this.views = null;
    return this.core.cull(query, this.count, planes, size);
  }

  dispose(): void {
    this.disposed = true;
    this.core.dispose();
  }

  private arrays(): { box: Float32Array; owner: Uint32Array } {
    const v = this.views;
    // A view over memory that has grown since is empty.
    if (v && v.box.length > 0) return v;
    return (this.views = { box: this.core.boxes(), owner: this.core.owners() });
  }

  private grow(room: number, owners: number): void {
    this.move(this.core, room, owners);
  }

  /** Have `core`, with room for `room` casters, hold what the current one does. */
  private move(core: CasterCore, room: number, owners: number): void {
    const old = this.room, n = Math.min(this.count, old);
    const box = this.core.boxes().slice(), owner = this.core.owners().slice();
    core.reserve(room, owners);
    this.core = core;
    this.room = room;
    this.ownerRoom = owners;
    this.views = null;
    const to = this.arrays();
    to.owner.set(owner.subarray(0, n));
    for (let a = 0; a < 6; a++) to.box.set(box.subarray(a * old, a * old + n), a * room);
  }

  private start(): void {
    if (this.loading) return;
    this.loading = true;
    void this.load().then((core) => {
      if (!core) return;
      if (this.disposed) return core.dispose();
      const was = this.core;
      this.move(core, this.room, this.ownerRoom);
      was.dispose();
      this.restarted();
    });
  }
}
