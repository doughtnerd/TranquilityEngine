/**
 * The internal viewport of an upscaling camera (ADR 0780 §2.1, §2.2). Its internal-resolution targets are allocated once
 * at `maxScale` × the output (Unreal's `MaxScreenPercentage`), and each frame the camera draws into the bottom-left
 * `scale / maxScale` of them, so dynamic resolution never reallocates or rebuilds the graph.
 *
 * One `ViewportScale` per camera holds the current and previous scale and the sizes in pixels. Full-screen passes before
 * the upscaler read through the KSL helpers here (`VIEWPORT_SCALE_KSL`), whose uniforms `bindViewportScale` sets:
 * - `mycoViewUv(uv)`: a whole-view UV (0–1) into this frame's sub-rectangle of the allocated texture, clamped half a texel
 *   inside it so bilinear taps never read the stale texels beyond it;
 * - `mycoPrevViewUv(uv)`: the same into last frame's sub-rectangle, for history reads;
 * - `mycoViewUvAt(uv, texel)`, `mycoPrevViewUvAt(uv, texel)`: the same for a texture of another size (a half-res target
 *   of the same allocation), given its texel size in UV.
 *
 * Allocates nothing per frame: `setScale` and `bindViewportScale` write numbers.
 */
import type { Effect } from "@babylonjs/core/Materials/effect.js";
import type { IViewportLike } from "@babylonjs/core/Maths/math.like.js";
import { shaderSource, type ShaderSource } from "../shaderSource/shaderSource";
import { internalSize } from "../upscaling";

/** The helpers' uniforms, for an effect's uniform list. */
export const VIEWPORT_SCALE_UNIFORMS: readonly string[] = ["mycoViewport", "mycoViewportTexel"];

/**
 * The KSL helpers (ADR 0250): include them in a pass's shader source before the code that calls them.
 * `mycoViewport`: this frame's sub-rectangle (x, y) and last frame's (z, w), as shares of the allocated texture.
 * `mycoViewportTexel`: one texel of the allocated texture in UV (x, y), and the allocated size in pixels (z, w).
 */
export const VIEWPORT_SCALE_KSL: ShaderSource = shaderSource(/* KSL */ `
UNIFORM(KV4, mycoViewport);
UNIFORM(KV4, mycoViewportTexel);

// A whole-view UV into the sub-rectangle \`rect\` (its share of the texture), held half a texel of \`texel\` inside it.
FN(KV2, mycoViewRectUv, KV2 uv, KV2 rect, KV2 texel) {
  VAR(KV2, inset) = texel * 0.5;
  return clamp(uv * rect, inset, max(rect - inset, inset));
}
FN(KV2, mycoViewUv, KV2 uv) { return mycoViewRectUv(uv, UNI(mycoViewport).xy, UNI(mycoViewportTexel).xy); }
FN(KV2, mycoPrevViewUv, KV2 uv) { return mycoViewRectUv(uv, UNI(mycoViewport).zw, UNI(mycoViewportTexel).xy); }
FN(KV2, mycoViewUvAt, KV2 uv, KV2 texel) { return mycoViewRectUv(uv, UNI(mycoViewport).xy, texel); }
FN(KV2, mycoPrevViewUvAt, KV2 uv, KV2 texel) { return mycoViewRectUv(uv, UNI(mycoViewport).zw, texel); }
`);

/** One camera's internal viewport: see the head of this file. */
export class ViewportScale {
  /** The largest scale (the upscale mode's), at which the targets are allocated. */
  private max = 1;
  private current = 1;
  private previous = 1;
  private outW = 1;
  private outH = 1;
  private allocW = 1;
  private allocH = 1;
  private w = 1;
  private h = 1;
  private prevW = 1;
  private prevH = 1;

  constructor(maxScale = 1) {
    this.max = clampScale(maxScale, 1);
    this.current = this.previous = this.max;
  }

  /** The scale the targets are allocated at (internal ÷ output, per axis). */
  get maxScale(): number {
    return this.max;
  }

  /** This frame's scale (internal ÷ output, per axis), at most `maxScale`. */
  get scale(): number {
    return this.current;
  }

  /** Last frame's scale. */
  get previousScale(): number {
    return this.previous;
  }

  get outputWidth(): number {
    return this.outW;
  }

  get outputHeight(): number {
    return this.outH;
  }

  /** The internal targets' allocated size, in pixels (`internalSize(output, maxScale)`). */
  get allocatedWidth(): number {
    return this.allocW;
  }

  get allocatedHeight(): number {
    return this.allocH;
  }

  /** This frame's internal size, in pixels: the sub-rectangle drawn (even pixels below native, ADR 0780 §2.3). */
  get width(): number {
    return this.w;
  }

  get height(): number {
    return this.h;
  }

  /** This frame's sub-rectangle as a share of the allocated width (Babylon's relative `camera.viewport` width). */
  get viewportWidth(): number {
    return this.w / this.allocW;
  }

  /** This frame's sub-rectangle as a share of the allocated height. */
  get viewportHeight(): number {
    return this.h / this.allocH;
  }

  /**
   * Size the camera's output and its maximum scale (a graph build). The history of sizes starts again: last frame's
   * sub-rectangle is this frame's.
   */
  configure(outputWidth: number, outputHeight: number, maxScale: number): void {
    this.max = clampScale(maxScale, 1);
    this.outW = Math.max(1, Math.round(outputWidth));
    this.outH = Math.max(1, Math.round(outputHeight));
    this.allocW = internalSize(this.outW, this.max);
    this.allocH = internalSize(this.outH, this.max);
    this.current = Math.min(this.current, this.max);
    this.size();
    this.previous = this.current;
    this.prevW = this.w;
    this.prevH = this.h;
  }

  /** Start a frame at `scale` (clamped to (0, maxScale]): this frame's sizes, and the last frame's kept for history reads. */
  setScale(scale: number): void {
    this.previous = this.current;
    this.prevW = this.w;
    this.prevH = this.h;
    this.current = clampScale(scale, this.max);
    this.size();
  }

  /** Set the helpers' uniforms on `effect` (`VIEWPORT_SCALE_UNIFORMS`). */
  bind(effect: Effect): void {
    effect.setFloat4("mycoViewport", this.w / this.allocW, this.h / this.allocH, this.prevW / this.allocW, this.prevH / this.allocH);
    effect.setFloat4("mycoViewportTexel", 1 / this.allocW, 1 / this.allocH, this.allocW, this.allocH);
  }

  private size(): void {
    // At the max scale the drawn size is the allocated one exactly (no rounding gap at the edge).
    this.w = this.current >= this.max ? this.allocW : Math.min(this.allocW, internalSize(this.outW, this.current));
    this.h = this.current >= this.max ? this.allocH : Math.min(this.allocH, internalSize(this.outH, this.current));
  }
}

/**
 * `viewport`'s sub-rectangle as Babylon's relative viewport (a post-process task's `viewport`), read live when the pass
 * draws: made once, it allocates nothing per frame.
 */
export function relativeViewport(viewport: ViewportScale): IViewportLike {
  return {
    x: 0,
    y: 0,
    get width() {
      return viewport.viewportWidth;
    },
    get height() {
      return viewport.viewportHeight;
    },
  };
}

/** Set `effect`'s viewport uniforms from `viewport` (ADR 0780 §2.2): call in the pass's bind callback. */
export function bindViewportScale(effect: Effect, viewport: ViewportScale): void {
  viewport.bind(effect);
}

function clampScale(scale: number, max: number): number {
  if (!(scale > 0)) return max;
  return Math.min(scale, max);
}
