/**
 * The crowd draws' port (ADR 0786 §4.3 "Upload", §4.5): what the game thread hands the renderer each frame, and what the
 * renderer hands back. The crowds plugin keeps one `CrowdFrame` per running `Crowd` in its World's `CrowdFrames`; each
 * frame it rewrites the frame's agent rows (`layout.ts`'s `AGENT`, 32 bytes, render space) for every agent within the
 * draw range. The renderer (T19's `babylon/crowdDraws.ts`) reads the frames, uploads `count` rows, loads each archetype's
 * bakes, and writes back the render origin (`origin`, `core/renderOrigin.ts`'s snapped point) and, optionally, a view
 * test that keeps spawns out of sight. Nothing here draws. Renderer-neutral, no Babylon. Internal: not public API.
 */
import type { World } from "../../core/World";
import { AGENT_WORDS } from "./layout";

/** What the renderer needs to know of one archetype to draw its agents. */
export interface CrowdFrameArchetype {
  /** The skinned model (asset reference). */
  readonly model: string;
  /** Linear RGB tints: `variants × slots` colours, 3 floats each (`slots` per variant; the mask in the vertex colours picks the slot). */
  readonly tints: Float32Array;
  readonly variants: number;
  readonly slots: number;
  /** The clips in the order agent rows index them (`clipA`, `clipB`), by the model's clip names. */
  readonly clips: readonly string[];
  /** The baked artefacts (§4.2), project paths: clip palettes, vertex animation, animated impostor. */
  readonly palettes: string;
  readonly vat: string;
  readonly impostor: string;
  /** Capsule radius, metres (`CrowdAgentsView`). */
  readonly radius: number;
}

/** One crowd's rows this frame. */
export class CrowdFrame {
  /** Rows, `AGENT_WORDS.WORDS` words each; the f32 and u32 views share the buffer. */
  readonly buffer: ArrayBuffer;
  readonly f32: Float32Array;
  readonly u32: Uint32Array;
  /** Rows written this frame. */
  count = 0;
  /** Bumped each time rows are rewritten (a renderer skips an upload when it hasn't moved). */
  version = 0;
  /** The render origin the rows are relative to (a copy of `CrowdFrames.origin` when they were written). */
  readonly origin = new Float64Array(3);

  constructor(
    readonly capacity: number,
    readonly archetypes: readonly CrowdFrameArchetype[],
  ) {
    this.buffer = new ArrayBuffer(Math.max(1, capacity) * AGENT_WORDS.WORDS * 4);
    this.f32 = new Float32Array(this.buffer);
    this.u32 = new Uint32Array(this.buffer);
  }
}

/** Whether a world point is in a view (the renderer's frustum test). */
export interface CrowdViewTest {
  inView(x: number, y: number, z: number): boolean;
}

/** A World's crowds as the renderer sees them. */
export class CrowdFrames {
  /** The running crowds' frames. Changes only when a crowd starts or stops (`version` is bumped). */
  readonly list: CrowdFrame[] = [];
  version = 0;
  /** Filled by the renderer: the render origin, world space (multiples of 1,024 m; zero until it says otherwise). */
  readonly origin = new Float64Array(3);
  /** Filled by the renderer: the main view's test, so agents spawn out of sight (§4.3); null: nothing is in view. */
  view: CrowdViewTest | null = null;

  add(frame: CrowdFrame): void {
    if (this.list.includes(frame)) return;
    this.list.push(frame);
    this.version++;
  }

  remove(frame: CrowdFrame): void {
    const i = this.list.indexOf(frame);
    if (i < 0) return;
    this.list.splice(i, 1);
    this.version++;
  }
}

const byWorld = new WeakMap<World, CrowdFrames>();

/** `world`'s crowd frames (made on first ask; the crowds plugin writes them, the renderer reads them). */
export function crowdFramesOf(world: World): CrowdFrames {
  let f = byWorld.get(world);
  if (!f) byWorld.set(world, (f = new CrowdFrames()));
  return f;
}
