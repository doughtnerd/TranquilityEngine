/**
 * @internal Custom passes as data (ADR 0827, `api-and-models.md` §2.2, `[E7]`): a post effect, a sky bake or a water
 * reflection is a `PassSpec` and needs no Rust build. A pass nothing reads is culled from the frame's graph (ADR 0821 gap
 * 32); a disabled feature adds no pass. Passes that need CPU logic in the core (cascade fitting, VSM page selection) are
 * Rust; the rest are `PassSpec`s (R20).
 */
import type { RenderQueue } from "../renderQueue";
import type { PassId } from "./ids";

/**
 * A place in the frame's pass order (ADR 0779 §4's queue table): shadow maps, the geometry pass, lighting, the queues
 * drawn into colour, post-processing, the finish (tone mapping, upscale), and the overlay over it.
 */
export type PassPhase = "shadows" | "geometry" | "lighting" | "opaque" | "sky" | "decals" | "transmissive" | "transparent" | "post" | "finish" | "overlay";

/** A draw queue a raster pass takes part in (ADR 0779, `renderQueue.ts`). */
export type QueueId = RenderQueue;

/** A size: the view's drawn size, the view's size before upscaling, or fixed texels. */
export type PassSize = "view" | "viewScaled" | { readonly w: number; readonly h: number; readonly d?: number };

/** A resource a pass reads, by name: a frame-graph resource, a history texture (`previousFrame`), a plugin's texture. */
export interface ResourceRef {
  readonly name: string;
  /** Last frame's contents of a `history` resource. */
  readonly previousFrame?: boolean;
}

/** How long a written resource lives: this frame, this and the next (history), or until its pass goes. */
export type ResourceLifetime = "frame" | "history" | "persistent";

/** A resource a pass writes. */
export type ResourceDecl =
  | {
      readonly kind: "texture";
      readonly name: string;
      /** A WebGPU texture format name. */
      readonly format: string;
      /** Default: the pass's `size`. */
      readonly size?: PassSize;
      readonly lifetime: ResourceLifetime;
    }
  | { readonly kind: "buffer"; readonly name: string; readonly bytes: number; readonly lifetime: ResourceLifetime };

/** How a compute pass is dispatched. */
export type PassDispatch =
  | { readonly kind: "fixed"; readonly x: number; readonly y: number; readonly z: number }
  | { readonly kind: "view"; readonly divisor: readonly [number, number] }
  /** Indirect: the sizes an earlier pass wrote into `resource` at `offset`. */
  | { readonly kind: "buffer"; readonly resource: string; readonly offset: number }
  /** A counter the core read back or computed, `perGroup` items a workgroup. */
  | { readonly kind: "count"; readonly counter: string; readonly perGroup: number };

/** A pass, declared once. */
export interface PassSpec {
  /** The first part of its debug label (R24) and its `passMs` key. */
  readonly name: string;
  readonly kind: "raster" | "compute" | "fullscreen" | "copy";
  readonly phase: PassPhase;
  /** The queues it takes part in. */
  readonly queues?: readonly QueueId[];
  readonly reads: readonly ResourceRef[];
  readonly writes: readonly ResourceDecl[];
  /** Shader-pack module and entry point (§6). */
  readonly module: string;
  readonly entry: string;
  /** "view" follows dynamic resolution. */
  readonly size: PassSize;
  readonly dispatch: PassDispatch;
  /** A feature-mask bit or a `FrameSettings` flag that turns it on; default always on while declared and enabled. */
  readonly enabledBy?: string;
}

/** Custom passes (sky bake, water reflection, UI layer). */
export interface PassHost {
  /** Name, phase, inputs, outputs, shader module, labels (§6). */
  declare(spec: PassSpec): PassId;
  setEnabled(p: PassId, on: boolean): void;
}
