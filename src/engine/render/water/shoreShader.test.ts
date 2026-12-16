// ADR 0663 §2: the water's white water near shores and things in the water, run as the JavaScript build of the very
// KSL both backends compile (ADR 0250).
import { describe, expect, it } from "vitest";
import { DEEP_WATER_DEPTH, FAR_FROM_SHORE } from "./depthMap";
import { SHORE_SHADER } from "./shoreShader";

type Fn = (...args: (number | number[])[]) => number | number[];

/** The shore functions, with `shoreFoam` and `contactFoam` widths (m) and the scene depth texture `scene` (linear view depth; null: not bound). */
function shore(opts: { shoreFoam?: number; contactFoam?: number; scene?: number | null } = {}): (name: string) => Fn {
  const p = SHORE_SHADER.js({
    uniforms: {
      mycoShoreMap: [0, 1, 0, 0],
      mycoShoreFoam: [opts.shoreFoam ?? 1.5, opts.contactFoam ?? 0.4, 0, 0],
      mycoSceneView: opts.scene == null ? [1, 1, 0, 0] : [640, 360, 1, 0],
    },
    textures: { mycoDepthMap: () => [DEEP_WATER_DEPTH, FAR_FROM_SHORE, 0, 0], mycoSceneDepth: () => [opts.scene ?? 0, 0, 0, 0] },
  });
  return (name) => p.fn(name) as Fn;
}

const FULL = 1; // noise at its top: foam wherever there is any cover
const range = (from: number, to: number, step: number) => Array.from({ length: Math.round((to - from) / step) + 1 }, (_, i) => from + i * step);

describe("white water near shores (ADR 0663 §2)", () => {
  it("foams surf only where the wave breaks, on the crest's front face", () => {
    const surf = shore()("mycoSurfFoam");
    expect(surf(0, 0.5, 0.9, FULL)).toBe(0); // not breaking: no surf however steep
    expect(surf(0.5, 0.5, 0.9, FULL)).toBeGreaterThan(0.9);
    expect(surf(0.5, -0.4, 0.9, FULL)).toBe(0); // the back face
    expect(surf(0.5, 0.5, 0.1, FULL)).toBe(0); // the trough
    // Light breaking foams less, and noise tears it.
    expect(surf(0.1, 0.5, 0.9, FULL)).toBeLessThan(surf(0.5, 0.5, 0.9, FULL) as number);
    expect(surf(0.1, 0.5, 0.9, 0.2)).toBe(0);
  });

  it("lays shore foam out to shoreFoam metres from the shore line, none beyond it or with a width of 0", () => {
    const foam = shore({ shoreFoam: 1.5 })("mycoShoreLineFoam");
    expect(foam(0, 1.5, FULL)).toBeCloseTo(1, 6);
    expect(foam(0.4, 1.5, FULL)).toBeCloseTo(1, 6);
    expect(foam(1.2, 1.5, FULL)).toBeGreaterThan(0);
    expect(foam(1.5, 1.5, FULL)).toBe(0);
    expect(foam(3, 1.5, FULL)).toBe(0);
    expect(foam(FAR_FROM_SHORE, 1.5, FULL)).toBe(0);
    expect(foam(0.2, 0, FULL)).toBe(0);
    expect(foam(1.2, 1.5, 0.2)).toBe(0); // where it thins, the noise tears gaps in it
    // Wider foam reaches further.
    expect(foam(2, 3, FULL)).toBeGreaterThan(0);
  });

  it("runs the swash band up the shore as each crest arrives", () => {
    const swash = shore()("mycoSwash");
    const runup = 1.5;
    /** The landward edge of the band (smallest shore distance with foam) at a wave phase. */
    const edge = (phase: number) => range(-2, 6, 0.01).find((s) => (swash(s, phase, runup, FULL) as number) > 0.05) ?? Number.NaN;
    const phases = [0.3, 0.5, 0.7, 0.9];
    const edges = phases.map(edge);
    for (let i = 1; i < edges.length; i++) expect(edges[i]).toBeLessThan(edges[i - 1] - 0.3);
    expect(edges[edges.length - 1]).toBeLessThan(0); // at the crest it reaches past the shore line
    // It brightens as the crest arrives and is gone in the trough, and far out at sea.
    expect(swash(edge(0.9) + 0.1, 0.9, runup, FULL)).toBeGreaterThan(0.5);
    expect(Math.max(...range(-2, 6, 0.05).map((s) => swash(s, 0.05, runup, FULL) as number))).toBe(0);
    expect(swash(FAR_FROM_SHORE, 0.9, runup, FULL)).toBe(0);
  });

  it("lays contact foam where the opaque scene behind the water is within contactFoam metres", () => {
    const contact = shore()("mycoContactFoam");
    expect(contact(0, 0.4, FULL)).toBeCloseTo(1, 6);
    expect(contact(0.1, 0.4, FULL)).toBeCloseTo(1, 6);
    expect(contact(0.3, 0.4, FULL)).toBeGreaterThan(0);
    expect(contact(0.4, 0.4, FULL)).toBe(0);
    expect(contact(2, 0.4, FULL)).toBe(0);
    expect(contact(0.1, 0, FULL)).toBe(0); // off
    expect(contact(-1, 0.4, FULL)).toBe(0); // the scene in front of the water
  });

  it("measures the gap to the scene depth along the view ray, and none without the depth", () => {
    expect(shore({ scene: null })("mycoSceneGap")([320, 180], 9.8, 1)).toBeGreaterThan(1e8);
    expect(shore({ scene: 10 })("mycoSceneGap")([320, 180], 9.8, 1)).toBeCloseTo(0.2, 6);
    expect(shore({ scene: 10 })("mycoSceneGap")([320, 180], 9.8, 2)).toBeCloseTo(0.4, 6); // a slanted ray
    expect(shore({ scene: 0 })("mycoSceneGap")([320, 180], 9.8, 1)).toBeGreaterThan(1e8); // nothing drawn there
  });

  it("fades the shallows over the last metre", () => {
    const fade = shore()("mycoShallowFade");
    expect(fade(-0.5)).toBe(1);
    expect(fade(0)).toBe(1);
    expect(fade(0.5)).toBeCloseTo(0.5, 6);
    expect(fade(1)).toBe(0);
    expect(fade(DEEP_WATER_DEPTH)).toBe(0);
  });

  it("is nothing at all in deep water far from shore with nothing behind it: the water draws as before", () => {
    const white = shore()("mycoWhiteWater");
    const deep = [DEEP_WATER_DEPTH, FAR_FROM_SHORE, 0, 0];
    for (const crest of [0, 0.5, 1]) for (const noise of [0, 0.5, 1]) expect(white(deep, 0, 0.3, crest, crest, 2, 1e9, noise)).toEqual([0, 0]);
  });

  it("takes the largest of surf, swash, shore and contact foam", () => {
    const white = shore({ shoreFoam: 1.5, contactFoam: 0.4 })("mycoWhiteWater");
    const at = (shoreDistance: number, depth: number) => [depth, shoreDistance, 1, 0];
    // Surf alone, out from the shore.
    expect((white(at(20, 2), 0.5, 0.5, 0.9, 0.1, 1, 1e9, FULL) as number[])[0]).toBeGreaterThan(0.9);
    // Shore foam alone (no breaking, phase in a trough).
    expect((white(at(0.3, 0.2), 0, 0, 0.5, 0.05, 1, 1e9, FULL) as number[])[0]).toBeCloseTo(1, 6);
    // Contact foam alone, in deep water.
    expect((white([DEEP_WATER_DEPTH, FAR_FROM_SHORE, 0, 0], 0, 0, 0.5, 0.5, 1, 0.1, FULL) as number[])[0]).toBeCloseTo(1, 6);
    // The bed under a thin sheet is not something in the water: no contact foam over it; a rock standing up in it is.
    const contactOnly = shore({ shoreFoam: 0, contactFoam: 0.4 })("mycoWhiteWater");
    expect((contactOnly(at(-3, 0.05), 0, 0, 0.5, 0.05, 0, 0.06, FULL) as number[])[0]).toBe(0);
    expect((contactOnly(at(10, 1.2), 0, 0, 0.5, 0.05, 0, 0.1, FULL) as number[])[0]).toBeCloseTo(1, 6);
    // The shallow fade comes out with it.
    expect((white(at(0.3, 0.5), 0, 0, 0.5, 0.05, 1, 1e9, FULL) as number[])[1]).toBeCloseTo(0.5, 6);
  });
});
