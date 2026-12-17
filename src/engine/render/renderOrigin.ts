/**
 * The render origin's listeners (ADR 0786 §3.2): every module that keeps positions in render space (`world − O`)
 * registers here and shifts what it keeps when the origin moves (a rebase). Instance tables (0740, 0781, crowds), light
 * and decal tables (0783, 0785), probe boxes, fog volumes, particles' world-space state, the VSM caster table (0782)
 * and the distance field's instance table (0784) are listeners once wave 2 (T16) wires them. A rebase is a frame with
 * more uploads, not a reset. The maths (snapping, the rebase rule, f64 → f32) is `core/renderOrigin.ts`'s.
 * Renderer-neutral. Internal: not public API.
 *
 * Contract written by the M8 lead before wave 1; the render space (`RenderSpace`, `renderSpace(world)`) is T16's.
 *
 * **The render space of a World** (T16): one per World, as a World has one renderer (ADR 0032). Each frame the renderer
 * calls `begin` with its main camera's world position (doubles): the origin stays, or moves to the grid point nearest
 * the camera (`core/renderOrigin.ts`'s rule), and the listeners hear the move before anything is gathered. `frame` is
 * what a frame packet (0754) carries: the origin and, on a rebase frame, the move. Gathers read a node's world matrix
 * through `matrix(world, e)`: `World.worldMatrix64` less the origin, rounded to f32 (the same storage layout as
 * `World.worldMatrix`, read at `e × 16`), cached per node until it moves or the origin does. At the origin `(0, 0, 0)`
 * it is `World.worldMatrix` itself, so a world that never leaves its first kilometre renders exactly as before.
 */
import type { World } from "../core/World";
import { chooseRenderOrigin, toRenderMatrix } from "../core/renderOrigin";

/**
 * A module keeping render-space positions. `rebase` receives the origin's move `(dx, dy, dz)` (new − old, whole
 * multiples of 1,024 m): subtract it from every render-space position kept, previous-frame ones included (motion
 * vectors and histories then need no reset).
 */
export interface RenderOriginListener {
  /** Names the listener in the guard test that lists them (§Consequences) and in errors. */
  readonly name: string;
  rebase(dx: number, dy: number, dz: number): void;
}

/** The listeners of one renderer, and the origin they are relative to. */
export class RenderOriginListeners {
  private readonly list: RenderOriginListener[] = [];
  private ox = 0;
  private oy = 0;
  private oz = 0;

  /** The current origin, world space. */
  get x(): number {
    return this.ox;
  }
  get y(): number {
    return this.oy;
  }
  get z(): number {
    return this.oz;
  }

  /** Adds a listener; returns its removal. A name already listed throws (each store registers once). */
  add(listener: RenderOriginListener): () => void {
    if (this.list.some((l) => l.name === listener.name)) throw new Error(`render origin: a listener named "${listener.name}" is already registered`);
    this.list.push(listener);
    return () => {
      const i = this.list.indexOf(listener);
      if (i >= 0) this.list.splice(i, 1);
    };
  }

  /** The registered listeners' names, in order. */
  names(): string[] {
    return this.list.map((l) => l.name);
  }

  /** Moves the origin to `(x, y, z)` and tells every listener the delta; nothing when it doesn't move. */
  moveTo(x: number, y: number, z: number): void {
    const dx = x - this.ox, dy = y - this.oy, dz = z - this.oz;
    if (dx === 0 && dy === 0 && dz === 0) return;
    this.ox = x;
    this.oy = y;
    this.oz = z;
    for (let i = 0; i < this.list.length; i++) this.list[i]!.rebase(dx, dy, dz);
  }
}

/** The render origin of one frame, as a frame packet (0754) carries it. */
export interface RenderOriginFrame {
  /** The origin, world space (multiples of 1,024 m). */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** Whether the origin moved this frame (a rebase frame: every proxy re-gathered relative to the new origin). */
  readonly rebased: boolean;
  /** The move on a rebase frame (new − old), else zeros. */
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  /** Rebases so far: a module that keeps render-space values compares it with the one they were made in. */
  readonly epoch: number;
}

/** A World's render space: its origin, its listeners and its nodes' render-space matrices. */
export class RenderSpace {
  /** The modules keeping render-space positions. */
  readonly listeners = new RenderOriginListeners();
  private readonly packet = { x: 0, y: 0, z: 0, rebased: false, dx: 0, dy: 0, dz: 0, epoch: 0 };
  private readonly origin = new Float64Array(3);
  private readonly chosen = new Float64Array(3);
  /**
   * `translate(−O)`, column-major: the world matrix of content kept in world space (world-space lines and trails), so it
   * draws in render space. Its translation is exact on the GPU (a world position less a multiple of 1,024 m).
   */
  readonly fromWorld = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  /** `translate(O)`, column-major: render space back to world space (the editor's gizmo writing a pose). */
  readonly toWorld = new Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  private matrices = new Float32Array(0);
  /** Per node: its `World.tVersion` + 1 when its matrix was made (0: not made since the last rebase). */
  private made = new Uint32Array(0);

  /** This frame's origin (the frame packet's field). */
  get frame(): RenderOriginFrame {
    return this.packet;
  }

  /** Whether the origin is `(0, 0, 0)`: render space is world space. */
  get atWorldOrigin(): boolean {
    return this.packet.x === 0 && this.packet.y === 0 && this.packet.z === 0;
  }

  /**
   * Starts a frame with the main camera at `(cx, cy, cz)` (world space, doubles): rebases when the camera has gone
   * `REBASE_DISTANCE` from the origin, telling every listener the move. Returns whether it rebased.
   */
  begin(cx: number, cy: number, cz: number): boolean {
    const moved = chooseRenderOrigin(this.origin, cx, cy, cz, this.chosen);
    this.packet.rebased = moved;
    if (!moved) {
      this.packet.dx = this.packet.dy = this.packet.dz = 0;
      return false;
    }
    this.moveTo(this.chosen[0]!, this.chosen[1]!, this.chosen[2]!);
    return true;
  }

  /** Moves the origin to `(x, y, z)` (multiples of 1,024 m) now: a teleport's `prepare`, or `begin`'s rebase. */
  moveTo(x: number, y: number, z: number): void {
    const p = this.packet;
    if (x === p.x && y === p.y && z === p.z) return;
    p.dx = x - p.x;
    p.dy = y - p.y;
    p.dz = z - p.z;
    p.x = this.origin[0] = x;
    p.y = this.origin[1] = y;
    p.z = this.origin[2] = z;
    p.rebased = true;
    p.epoch++;
    this.fromWorld[12] = 0 - x;
    this.fromWorld[13] = 0 - y;
    this.fromWorld[14] = 0 - z;
    this.toWorld[12] = x;
    this.toWorld[13] = y;
    this.toWorld[14] = z;
    this.made.fill(0);
    this.listeners.moveTo(x, y, z);
  }

  /**
   * Node `e`'s world matrix in render space, f32, in storage read at `e × 16` (as `World.worldMatrix`). The returned
   * array is valid until the next call (it may be the World's own storage, or this space's, which grows with the World).
   */
  matrix(world: World, e: number): Float32Array {
    if (this.atWorldOrigin) return world.worldMatrix(e);
    const versions = world.tVersion;
    if (this.made.length < versions.length) this.grow(versions.length);
    const tag = (versions[e]! + 1) >>> 0;
    if (this.made[e] !== tag) {
      toRenderMatrix(world.worldMatrix64(e), e * 16, this.origin, this.matrices, e * 16);
      // Reading the matrix may have recomputed it, which doesn't bump the version: the tag read before stands.
      this.made[e] = tag;
    }
    return this.matrices;
  }

  /** A world point in render space, f32, at `out[o..o+2]`, subtracted in doubles. */
  point(x: number, y: number, z: number, out: { [i: number]: number }, o = 0): void {
    out[o] = Math.fround(x - this.origin[0]!);
    out[o + 1] = Math.fround(y - this.origin[1]!);
    out[o + 2] = Math.fround(z - this.origin[2]!);
  }

  private grow(n: number): void {
    const m = new Float32Array(n * 16);
    m.set(this.matrices);
    this.matrices = m;
    const made = new Uint32Array(n);
    made.set(this.made);
    this.made = made;
  }
}

/**
 * What a module that runs per view keeps of the origin: the one its render-space values are in. `follow` compares it
 * with a frame's and, when they differ, holds the move in `dx`, `dy`, `dz` (new − old, every rebase since it last
 * looked: a view that skipped frames still moves once by the whole) for the module to shift what it keeps.
 */
export class OriginFollower {
  private x = 0;
  private y = 0;
  private z = 0;
  dx = 0;
  dy = 0;
  dz = 0;

  /** True when `frame`'s origin isn't the one last followed; the move is then in `dx`, `dy`, `dz`. */
  follow(frame: RenderOriginFrame): boolean {
    this.dx = frame.x - this.x;
    this.dy = frame.y - this.y;
    this.dz = frame.z - this.z;
    if (this.dx === 0 && this.dy === 0 && this.dz === 0) return false;
    this.x = frame.x;
    this.y = frame.y;
    this.z = frame.z;
    return true;
  }
}

const spaces = new WeakMap<World, RenderSpace>();

/** World `world`'s render space (made on first use; the origin starts at `(0, 0, 0)`). */
export function renderSpace(world: World): RenderSpace {
  let s = spaces.get(world);
  if (!s) spaces.set(world, (s = new RenderSpace()));
  return s;
}
