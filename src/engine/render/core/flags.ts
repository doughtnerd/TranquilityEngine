/**
 * The render core's developer switch (ADR 0829): which parts of a frame the Rust render core (ADR 0827,
 * `native/render/`) does in place of the TypeScript renderer, during the core's proof stage. `Graphics.renderCore`
 * is this object. Every field is `false` by default, and with all three false the engine behaves as it did before the
 * core existed and never loads the core's module.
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
}

/** The one state, read by the renderer; not saved, not part of a quality tier. */
export const renderCoreSwitches: RenderCoreSwitches = { extraction: false, casterFeed: false, cascades: false };

/** Whether any part of a frame is the core's, so its module is needed at all. */
export function renderCoreWanted(): boolean {
  return renderCoreSwitches.extraction || renderCoreSwitches.casterFeed || renderCoreSwitches.cascades;
}
