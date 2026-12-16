/**
 * How every material source's authored surface resolves to one `Surface` (ADR 0779 §3), renderer-neutral. The mapping
 * modules (built-ins, graphs, shader assets, models, water, glass, decals, particles, 2D) resolve here and stamp the
 * result (`babylon/queues.ts`).
 *
 * Surfaces are shared frozen objects, one per distinct value: resolving one every frame (a script fading a colour)
 * allocates nothing.
 */
import { clampPriority, PRIORITY_MIN, type Surface, type SurfaceBlend, type SurfaceKind } from "./renderQueue";

const KINDS: readonly SurfaceKind[] = ["opaque", "cutout", "transparent"];
const BLENDS: readonly SurfaceBlend[] = ["alpha", "premultiplied", "additive", "multiply"];
const cache = new Map<number, Surface>();

/**
 * The shared surface with these values. Fields a kind doesn't use are dropped (an opaque or cutout surface has the
 * `alpha` blend, no depth prepass and isn't transmissive), so equal surfaces are the same object; `priority` is clamped
 * as stored (`clampPriority`); `reactive` (ADR 0780 §1.4) is held to 0–1 and kept to the upscaler mask's 8 bits
 * (`reactiveLevel`), so it is part of the key. `backThenFront` (ADR 0785 §7) is kept only where `keepsBackThenFront`
 * says.
 */
export function surfaceOf(kind: SurfaceKind, blend: SurfaceBlend = "alpha", depthPrepass = false, priority = 0, transmissive = false, reactive = 0, backThenFront = false): Surface {
  const transparent = kind === "transparent";
  const b = transparent ? blend : "alpha";
  const prepass = transparent && depthPrepass;
  const through = transparent && transmissive;
  const twoPass = backThenFront && keepsBackThenFront(kind, depthPrepass);
  const p = clampPriority(priority);
  const level = reactiveLevel(reactive);
  // Bits: kind 0–1, blend 2–3, prepass 4, transmissive 5, priority 6–13, reactive 14–21, back then front 22.
  const key = KINDS.indexOf(kind) | (BLENDS.indexOf(b) << 2) | (prepass ? 16 : 0) | (through ? 32 : 0) | ((p - PRIORITY_MIN) << 6) | (level << 14) | (twoPass ? 1 << 22 : 0);
  let s = cache.get(key);
  if (!s) {
    s = Object.freeze({ kind, blend: b, depthPrepass: prepass, priority: p, transmissive: through, reactive: level / 255, backThenFront: twoPass });
    cache.set(key, s);
  }
  return s;
}

/**
 * ADR 0785 §7: whether a surface of `kind` keeps an authored `backThenFront`. Only a transparent (or transmissive)
 * surface draws its back faces first, and not with `depthPrepass`: the prepass writes the front faces' depth, which would
 * hide the back faces, so the flag is cleared at resolve (HDRP's Back Then Front with its depth prepass off).
 */
export function keepsBackThenFront(kind: SurfaceKind, depthPrepass: boolean): boolean {
  return kind === "transparent" && !depthPrepass;
}

/**
 * ADR 0785 §7: whether resolving clears an authored `backThenFront` because of `depthPrepass` (a transparent surface
 * asked for both). The mapping module warns once when this is true; on an opaque or cutout surface the flag simply
 * doesn't apply and nothing is reported.
 */
export function backThenFrontCleared(kind: SurfaceKind, depthPrepass: boolean, backThenFront: boolean): boolean {
  return backThenFront && kind === "transparent" && depthPrepass;
}

/**
 * ADR 0780 §1.4: the reactive value 3D particles are stamped with. They write no velocity, and the automatic value
 * (`5 × |final − opaque|`, at most 0.9) misses faint, low-contrast ones (smoke, rain, dust), which then trail; 0.5 halves
 * the history's weight under them, below the automatic cap, so bright particles still go by their own change (FSR 2's
 * README: reactive values for particles, "Providing a reactive mask").
 */
export const PARTICLE_REACTIVE = 0.5;

/** A reactive value (ADR 0780 §1.4) as the mask stores it: 0–255 (NaN reads as 0). */
function reactiveLevel(reactive: number): number {
  if (!(reactive > 0)) return 0;
  return reactive >= 1 ? 255 : Math.round(reactive * 255);
}

/**
 * How a material authored its surface: `auto` resolves from what it draws with (a see-through colour, a texture whose
 * alpha it uses); the rest are fixed. This is what a renderer's copy keeps when a script changes its colour: runtime
 * alpha changes the queue only of an `auto` surface (ADR 0779 §3, the slot rule).
 */
export interface SurfaceRule {
  readonly mode: "auto" | "opaque" | "cutout" | "blend";
  readonly blend: SurfaceBlend;
  readonly depthPrepass: boolean;
  readonly priority: number;
  /** ADR 0785 §7: back faces, then front faces (kept only where `keepsBackThenFront` says). */
  readonly backThenFront: boolean;
  /** ADR 0780 §1.4: the authored reactive value, 0–1, kept to the mask's 8 bits (`Surface.reactive`). */
  readonly reactive: number;
}

/** What an `auto` rule (and glass) resolves from, besides the rule. */
export interface SurfaceInputs {
  /** The colour's alpha (or opacity), as drawn now. */
  readonly alpha: number;
  /** The base texture's alpha is in use (a texture the surface reads alpha from). */
  readonly textureAlpha?: boolean;
  /** Thin glass (ADR 0764): blended whatever the rule says, and transmissive (it refracts the scene colour behind it). */
  readonly glass?: boolean;
  /**
   * ADR 0779 §2 step 8: it reads the scene colour behind it (a graph's Refraction output): blended and transmissive
   * whatever the rule says, as Godot 4 puts every material that reads `SCREEN_TEXTURE` in its alpha pass.
   */
  readonly transmissive?: boolean;
}

/** The surface a rule resolves to: `auto` blends when the alpha is below 1 or the texture's alpha is in use. */
export function resolveSurface(rule: SurfaceRule, inputs: SurfaceInputs): Surface {
  const through = !!inputs.glass || !!inputs.transmissive;
  let kind: SurfaceKind;
  if (through) kind = "transparent";
  else if (rule.mode === "auto") kind = inputs.alpha < 1 || inputs.textureAlpha ? "transparent" : "opaque";
  else kind = rule.mode === "blend" ? "transparent" : rule.mode;
  // Thin glass blends with its alpha (the share of the background it lets through), whatever blend was asked for.
  return surfaceOf(kind, inputs.glass ? "alpha" : rule.blend, rule.depthPrepass, rule.priority, through, rule.reactive, rule.backThenFront);
}

const rules = new Map<number, SurfaceRule>();
const MODES: readonly SurfaceRule["mode"][] = ["auto", "opaque", "cutout", "blend"];

/** The shared rule with these values (rules are kept per material; equal ones are one object). `reactive` is kept as `surfaceOf` keeps it. */
export function surfaceRule(mode: SurfaceRule["mode"], blend: SurfaceBlend = "alpha", depthPrepass = false, priority = 0, backThenFront = false, reactive = 0): SurfaceRule {
  const p = clampPriority(priority);
  const level = reactiveLevel(reactive);
  // Bits: mode 0–1, blend 2–3, prepass 4, priority 5–12, back then front 13, reactive 14–21.
  const key = MODES.indexOf(mode) | (BLENDS.indexOf(blend) << 2) | (depthPrepass ? 16 : 0) | ((p - PRIORITY_MIN) << 5) | (backThenFront ? 1 << 13 : 0) | (level << 14);
  let r = rules.get(key);
  if (!r) {
    r = Object.freeze({ mode, blend, depthPrepass, priority: p, backThenFront, reactive: level / 255 });
    rules.set(key, r);
  }
  return r;
}

/** The rule of a material whose surface is fixed by its kind (graphs, shader assets): no `auto`. */
export function fixedRule(kind: SurfaceKind, blend: SurfaceBlend = "alpha", depthPrepass = false, priority = 0, backThenFront = false, reactive = 0): SurfaceRule {
  return surfaceRule(kind === "transparent" ? "blend" : kind, blend, depthPrepass, priority, backThenFront, reactive);
}
