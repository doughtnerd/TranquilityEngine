/**
 * Graphics quality (ADR 0050): which of the project's quality tiers is active. Like `Storage`, it
 * belongs to the player and the process, not to a World (ADR 0032): every render backend applies
 * the same tier. Setting `Graphics.quality` applies the tier at once and saves the choice, so it
 * comes back the next time the game starts. Automatic quality (ADR 0055, 0322) is `autoQuality.ts`.
 */
import { defaultGraphics, detectPlatform, UPSCALE_MODES, type Platform, type GraphicsSettings, type QualityTier, type UpscaleMode } from "../core/graphics";
import { Storage } from "../platform/Storage";
import { detectedTier } from "./autoQuality";
import { renderCoreSwitches, type RenderCoreSwitches } from "./core/flags";
import { createFrameStats, type FrameStats, type MutableFrameStats } from "./frameStats";
import { mainDeviceState } from "./deviceState";

/** The Storage key (namespace "settings") holding the player's chosen tier. */
export const QUALITY_KEY = "graphics.quality";
/** The Storage key (namespace "settings") holding the player's upscaling choice (ADR 0780 §1.7). */
export const UPSCALING_KEY = "graphics.upscaling";

let settings: GraphicsSettings = defaultGraphics();
let current: QualityTier = settings.tiers.find((t) => t.name === settings.defaultTier)!;
let version = 0;
let autoDetected = false;
let platform: Platform = "web";
let effectiveDefault = settings.defaultTier;
/** ADR 0780 §1.7: the player's upscaling choice, or null to follow the tier. */
let upscaling: UpscaleMode | null = null;
const isUpscaleMode = (v: unknown): v is UpscaleMode => (UPSCALE_MODES as readonly unknown[]).includes(v);
/** ADR 0780 §3.3: the one frame stats object, which the game's renderer refreshes each frame. */
const frameStats = createFrameStats();

/**
 * ADR 0782 §10, 0783 §11, 0784 §12: the bench and debugging switches over the tier's `virtualShadows`, `manyLights`,
 * `globalIllumination` and `tracedReflections` (all on by default).
 */
let virtualShadowsOn = true;
let manyLightsOn = true;
let globalIlluminationOn = true;
let tracedReflectionsOn = true;
/** The active tier with the switches applied, made when the tier or a switch changes (`effectiveTier`). */
let effective: QualityTier | null = null;
let effectiveFrom: QualityTier | null = null;

/** `current` with the switches that are off applied: `current` itself while both are on, else one copy kept until it changes. */
function effectiveTier(): QualityTier {
  if (virtualShadowsOn && manyLightsOn && globalIlluminationOn && tracedReflectionsOn) return current;
  if (effective && effectiveFrom === current) return effective;
  effectiveFrom = current;
  effective = {
    ...current,
    ...(virtualShadowsOn ? null : { virtualShadows: false }),
    ...(manyLightsOn ? null : { manyLights: "off" as const }),
    // Traced reflections need GI (ADR 0784 §9): with GI off both read off.
    ...(globalIlluminationOn ? null : { globalIllumination: "off" as const, tracedReflections: "off" as const }),
    ...(tracedReflectionsOn ? null : { tracedReflections: "off" as const }),
  };
  return effective;
}

const pick = (name: string | undefined): QualityTier | undefined => (name === undefined ? undefined : settings.tiers.find((t) => t.name === name));

export class Graphics {
  /**
   * @internal Set by the Engine from `project.json`, with the player's saved choice if it still
   * names a tier, else (with `autoDetect`) the tier detection chose earlier (ADR 0055).
   */
  static _configure(graphics: GraphicsSettings, saved?: unknown, auto?: unknown, where: Platform = detectPlatform()): void {
    settings = graphics;
    platform = where;
    const forPlatform = graphics.platformDefaults?.[where];
    effectiveDefault = pick(forPlatform) ? forPlatform! : graphics.defaultTier;
    const player = pick(typeof saved === "string" ? saved : undefined);
    const detected = graphics.autoDetect && !player ? pick(typeof auto === "string" ? auto : undefined) : undefined;
    current = player ?? detected ?? pick(effectiveDefault) ?? graphics.tiers[0];
    autoDetected = !!detected;
    version++;
  }

  /** @internal Set by the Engine with the player's saved upscaling choice (ADR 0780 §1.7): anything but a mode is none (follow the tier). */
  static _configureUpscaling(saved: unknown): void {
    const next = isUpscaleMode(saved) ? saved : null;
    if (next === upscaling) return;
    upscaling = next;
    version++;
  }

  /** True when the active tier was chosen by automatic detection (ADR 0055) rather than the player or the project's default. */
  static get autoDetected(): boolean {
    return autoDetected;
  }

  /**
   * The tier the machine's GPU suggests (ADR 0055), among the project's tiers: a guess from the
   * GPU's name, cores and memory, where "the default" is this platform's default tier. It doesn't
   * apply it; set `Graphics.quality` to use it.
   */
  static detectQuality(): string {
    return detectedTier();
  }

  /** @internal Automatic quality (ADR 0322): apply a tier as detected, not as the player's choice. False if there's no such tier. */
  static _applyDetected(name: string): boolean {
    if (!Graphics._apply(name)) return false;
    autoDetected = true;
    return true;
  }

  /** @internal Bumped whenever the active tier or its values change, so render backends re-apply it. */
  static get _version(): number {
    return version;
  }

  /** The tiers' names, lowest first. */
  static get tiers(): readonly string[] {
    return settings.tiers.map((t) => t.name);
  }

  /** The default tier: the one used until the player picks another. The project's default for this platform (`platformDefaults`) if it sets one, else `defaultTier`. */
  static get defaultQuality(): string {
    return effectiveDefault;
  }

  /** Where the game runs (desktop, mobile or web), as detected when the project was configured. */
  static get platform(): Platform {
    return platform;
  }

  /**
   * The active tier's name. Setting it applies that tier now and saves it as the player's choice; an unknown name is
   * ignored with a warning. Set while a game plays, a tier with other shaders is waited for like a load (ADR 0821,
   * gap 17): from the next frame the Worlds shown stand still on their last picture, UI included, until the tier's
   * shaders are made, then play goes on. A notice for the player goes on screen the frame before the tier is set.
   */
  static get quality(): string {
    return current.name;
  }

  static set quality(name: string) {
    if (!Graphics._apply(name)) return;
    autoDetected = false;
    void Storage.save(QUALITY_KEY, name, "settings").catch((err) => console.warn("[myco] couldn't save the graphics quality:", err));
  }

  /**
   * The player's upscaling choice (ADR 0780 §1.7), over the active tier's `upscaling`: `"nativeAA"` draws every pixel,
   * `"quality"`, `"balanced"`, `"performance"` and `"ultraPerformance"` draw the 3D scene at 1/1.5, 1/1.7, 1/2 and 1/3
   * of each axis and upscale it (FSR 2's modes, under the names games show in their options menus). Null, the default,
   * follows the tier. It applies where the tier anti-aliases with `"taa"`. Setting it applies at once and saves the
   * choice, as `quality` does; an unknown mode is ignored with a warning.
   */
  static get upscaling(): UpscaleMode | null {
    return upscaling;
  }

  static set upscaling(mode: UpscaleMode | null) {
    if (mode !== null && !isUpscaleMode(mode)) {
      console.warn(`[myco] there's no upscaling mode "${String(mode)}"; the modes are ${UPSCALE_MODES.map((m) => `"${m}"`).join(", ")}, or null to follow the tier.`);
      return;
    }
    if (mode === upscaling) return;
    upscaling = mode;
    version++;
    const done = mode === null ? Storage.delete(UPSCALING_KEY, "settings") : Storage.save(UPSCALING_KEY, mode, "settings");
    void done.catch((err) => console.warn("[myco] couldn't save the upscaling choice:", err));
  }

  /**
   * The last frame the game's renderer drew (ADR 0780 §3.3): its own CPU time, GPU time (NaN where the GPU can't be
   * timed), the time since the frame before, draw calls and triangles in every pass, the internal and output sizes and
   * the backend. One object, refreshed in place every frame: read its fields when you need them rather than keeping
   * copies of it. Before anything has drawn (or in a headless game) its counts are 0 and `backend` is `"none"`. The
   * editor's scene view doesn't write it; with several rendering Worlds it holds the last one drawn.
   */
  static get frameStats(): FrameStats {
    return frameStats;
  }

  /**
   * Whether the game's graphics device is there (ADR 0833): `"ready"`; `"lost"` while the engine gets another (the
   * browser took it away: a driver update, the GPU process restarted), which usually comes back within seconds and
   * needs nothing of the game; `"unavailable"` when none came back or the renderer could not be started again (it
   * failed three times in a row), and nothing will be drawn until the page reloads:
   * show your own message (in HTML, since the canvas keeps its last picture), save, and offer a reload. Read it in a
   * behaviour's `update` or a system, like `quality`; there is no event. It is the game's surface's device, never an
   * editor preview's, and `"ready"` before anything has drawn.
   */
  static get deviceState(): "ready" | "lost" | "unavailable" {
    return mainDeviceState();
  }

  /** @internal The writable frame stats the renderer fills (ADR 0780 §3.3). */
  static get _frameStats(): MutableFrameStats {
    return frameStats;
  }

  /**
   * @internal The game renderer's dynamic resolution (ADR 0780 §2.3), set by the renderer as it draws, or null: automatic
   * quality (ADR 0322) steps a tier down only while it sits at its floor (`atFloor`), so resolution goes first.
   */
  static _resolution: { readonly atFloor: boolean } | null = null;

  /**
   * Whether cluster meshes draw through the GPU-culled cluster pipeline where the platform can (WebGPU; the default,
   * `true`), or their classic LOD levels everywhere (`false`). Read every frame: flipping it needs no tier change and no
   * rebuild. A debugging and benchmarking switch (ADR 0788, like Unreal's `r.Nanite 0`; the night-city bench's cluster
   * station draws each view with it on and off); the tier's `clusterPixelError` and `clusterMemory` are the way to tune
   * clusters. Not saved.
   */
  static clusters = true;

  /**
   * Which parts of a frame the Rust render core does in place of this renderer, during the core's proof stage (ADR 0827,
   * ADR 0829): `extraction` (the per-pass instance lists), `casterFeed` (the virtual shadow maps' caster table) and
   * `cascades` (the main light's shadow cascades); `frame` (a game World's whole frame, drawn by the core alone) and,
   * with `frame` on, `worker` (that frame runs in a web worker). All `false` by default, and then the engine behaves
   * exactly as before and never loads the core. A debugging and benchmarking switch like `clusters`: read every frame
   * (`cascades` also when a World's renderer is created; `frame` and `worker` only then), not saved, not part of a tier.
   *
   * @experimental It may change or go without a deprecation period; it is removed when the core is the only renderer.
   */
  static readonly renderCore: RenderCoreSwitches = renderCoreSwitches;

  /**
   * Whether the sun and the shadowed local lights cast through virtual shadow maps where the tier has them
   * (`virtualShadows`, WebGPU; the default, `true`), or through cascades and shadow maps everywhere (`false`). Like
   * `clusters`, a debugging and benchmarking switch (ADR 0782 §10: the night-city bench's `shadows=vsm|cascades`): it
   * needs no tier change, `Graphics.tier` reads `virtualShadows` false while it is off, and it isn't saved.
   */
  static get virtualShadows(): boolean {
    return virtualShadowsOn;
  }

  static set virtualShadows(on: boolean) {
    if (on === virtualShadowsOn) return;
    virtualShadowsOn = on;
    effective = null;
    version++;
  }

  /**
   * Whether local lights are sampled per pixel with traced shadows where the tier has it (`manyLights`, WebGPU with
   * TAA; the default, `true`), or lit by the clustered loop with shadow maps everywhere (`false`). Like `clusters`, a
   * debugging and benchmarking switch (ADR 0783 §11: the night-city bench's `lights=sampled|clustered`): it needs no tier
   * change, `Graphics.tier` reads `manyLights` "off" while it is off, and it isn't saved.
   */
  static get manyLights(): boolean {
    return manyLightsOn;
  }

  static set manyLights(on: boolean) {
    if (on === manyLightsOn) return;
    manyLightsOn = on;
    effective = null;
    version++;
  }

  /**
   * Whether indirect light is traced against the global distance field where the tier has it (`globalIllumination`,
   * WebGPU; the default, `true`), or comes from lightmaps, probe volumes and SSGI everywhere (`false`). Like `clusters`,
   * a debugging and benchmarking switch (ADR 0784 §12: the night-city bench's `gi=`): it needs no tier change,
   * `Graphics.tier` reads `globalIllumination` and `tracedReflections` "off" while it is off, and it isn't saved.
   */
  static get globalIllumination(): boolean {
    return globalIlluminationOn;
  }

  static set globalIllumination(on: boolean) {
    if (on === globalIlluminationOn) return;
    globalIlluminationOn = on;
    effective = null;
    version++;
  }

  /**
   * Whether reflections are traced against the distance field where the tier has them (`tracedReflections`, WebGPU with
   * `globalIllumination` on; the default, `true`), or come from SSR and reflection probes (`false`). Like
   * `globalIllumination`, a debugging and benchmarking switch (ADR 0784 §12: the night-city bench's `reflections=`): it
   * needs no tier change, `Graphics.tier` reads `tracedReflections` "off" while it is off, and it isn't saved.
   */
  static get tracedReflections(): boolean {
    return tracedReflectionsOn;
  }

  static set tracedReflections(on: boolean) {
    if (on === tracedReflectionsOn) return;
    tracedReflectionsOn = on;
    effective = null;
    version++;
  }

  /**
   * The active tier's settings (with `virtualShadows`, `manyLights`, `globalIllumination` and `tracedReflections` off
   * while their switches are).
   */
  static get tier(): Readonly<QualityTier> {
    return effectiveTier();
  }

  /** @internal Apply a tier without saving it (the editor's quality preview). False if there's no such tier. */
  static _apply(name: string): boolean {
    const tier = pick(name);
    if (!tier) {
      console.warn(`[myco] there's no graphics quality "${name}"; the tiers are ${Graphics.tiers.map((t) => `"${t}"`).join(", ")}.`);
      return false;
    }
    if (tier !== current) {
      current = tier;
      version++;
    }
    return true;
  }
}
