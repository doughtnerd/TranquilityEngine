/**
 * The render core's developer switch (ADR 0829, ADR 0834): which parts of a frame the Rust render core (ADR 0827,
 * `native/render/`) does in place of the TypeScript renderer. `Graphics.renderCore` is this object. Every field is
 * `false` by default, and with every field false the engine behaves as it did before the core existed and never loads
 * the core's module.
 *
 * Experimental: it may change or go without a deprecation period, and it is removed when the core is the only renderer.
 */
export interface RenderCoreSwitches {
  /** The core builds the per-pass instance lists the renderer draws from. Read every frame. */
  extraction: boolean;
  /** The core's caster lists feed the virtual shadow maps' caster table. Read every frame. */
  casterFeed: boolean;
  /**
   * The core draws the main light's shadow cascades, for the caster kinds it supports. Read every frame, and once when
   * a World's renderer is created (it decides who makes the GPU device): turned on later, it waits for the next World.
   */
  cascades: boolean;
  /**
   * The core draws a game World's whole frame on its own device, and Babylon.js draws nothing in it (ADR 0834). Read
   * once, when a World's renderer is created: turned on later, it takes effect at the next World. The editor's scene
   * view, previews and thumbnails ignore it. Where WebGPU is absent the World draws as before, with one console warning.
   * A World holding something the core frame cannot draw yet draws without it, and the console says so once, naming
   * the task that adds it. The other three switches only change the frame Babylon draws, so a World on the core frame
   * ignores them.
   */
  frame: boolean;
  /**
   * With `frame` on, the core's frame runs in a dedicated web worker, on the page's canvas handed to it as an
   * `OffscreenCanvas` (ADR 0834 decision 7), so the page's thread only writes the frame's rows. Read once, when a World's
   * renderer is created, like `frame`; meaningful only with `frame` on: with `frame` off it does nothing and says nothing.
   * Where the page cannot host a worker (no `OffscreenCanvas`, no `Worker`, no `transferControlToOffscreen`) the World
   * draws the core frame on the page, with one console warning saying why.
   */
  worker: boolean;
}

/** The one state, read by the renderer; not saved, not part of a quality tier. */
export const renderCoreSwitches: RenderCoreSwitches = { extraction: false, casterFeed: false, cascades: false, frame: false, worker: false };

/** Whether any part of a frame is the core's, so its module is needed at all. */
export function renderCoreWanted(): boolean {
  return renderCoreSwitches.extraction || renderCoreSwitches.casterFeed || renderCoreSwitches.cascades || renderCoreSwitches.frame;
}
