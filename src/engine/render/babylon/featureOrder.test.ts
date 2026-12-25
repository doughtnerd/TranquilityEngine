// ADR 0140: the render features of the plugins and of the renderer's own (fog, probes) sync in one order. Moved from
// `src/plugins/renderPlugins.test.ts` (task A10): the renderer's built-ins are the backend's, and a plugin's test names no backend.
import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import { MESHES_SPEC } from "../../../plugins/meshes/runtime";
import { applyTestPlugins } from "../../../plugins/testPlugins";
import { _registeredRenderFeatures, byPhase, type RenderFeatureSpec } from "../renderFeatures";
import { PROBES_SPEC } from "./features";
import { FOG_SPEC } from "./fog";

/** A plugin's render feature spec, as its activation registered it. */
const registeredSpec = (name: string) => _registeredRenderFeatures().find((f) => f.spec.name === name)!.spec;
const SPRITES_SPEC = registeredSpec("sprites");
const TILEMAPS_SPEC = registeredSpec("tilemaps");
const UI_SPEC = registeredSpec("ui");
const WATER_SPEC = registeredSpec("water");
const SKY_SPEC = registeredSpec("sky");
const PARTICLES_SPEC = registeredSpec("particles");

/** The renderer's own features, in its registration order (`BabylonRenderer`'s constructor). */
const BUILTIN = [FOG_SPEC, PROBES_SPEC];
const names = (specs: readonly RenderFeatureSpec[]) => byPhase(specs).map((i) => specs[i].name);
/**
 * The order every frame syncs in (ADR 0140, 0135). The lighting rig isn't a feature: it resolves after
 * the `lighting` phase, whose features (fog, sky) only contribute to it, in either order (ADR 0252).
 */
const TODAY = ["sprites", "tilemaps", "meshes", "fog", "sky", "particles", "probes", "water", "ui"];
/**
 * With the Animation plugin's skinned meshes (ADR 0370), right after the meshes, and its skinned sprites (ADR 0371) after
 * them; the Lines plugin's ribbons (ADR 0396) after the meshes in `content` (their shadow casters are collected with
 * them), the Lights 2D plugin's light volumes (ADR 0415) in `content`, the Decals plugin's (ADR 0395) in `effects`,
 * and the Terrain plugin's (ADR 0689 §2) last in `content`.
 */
const TODAY_ALL = ["sprites", "tilemaps", "meshes", "lines", "lights2dVolumes", "skinning", "skinnedSprites", "terrain", "fog", "sky", "particles", "decals", "probes", "lightProbeVolumes", "water", "ui"];

afterEach(() => applyTestPlugins()); // as Vitest's setup file leaves it

describe("render feature order with every first-party plugin (ADR 0140)", () => {
  it("keeps today's sync order: built-ins first, then the plugins' features as RUNTIME_PLUGINS registers them", () => {
    const specs = [...BUILTIN, ..._registeredRenderFeatures().map((f) => f.spec)];
    expect(names(specs)).toEqual(TODAY_ALL);
  });

  it("keeps it whatever order the plugins register in", () => {
    const plugged = [UI_SPEC, MESHES_SPEC, WATER_SPEC, TILEMAPS_SPEC, PARTICLES_SPEC, SKY_SPEC, SPRITES_SPEC];
    expect(names([...BUILTIN, ...plugged])).toEqual(TODAY);
    expect(names([...BUILTIN, ...[...plugged].reverse()])).toEqual(TODAY);
  });

  it("leaves the rest in order when a plugin is off", () => {
    for (const off of ["sprites", "tilemaps", "meshes", "sky", "water", "ui"]) {
      const specs = [...BUILTIN, SPRITES_SPEC, MESHES_SPEC, PARTICLES_SPEC, TILEMAPS_SPEC, WATER_SPEC, UI_SPEC, SKY_SPEC].filter((s) => s.name !== off);
      expect(names(specs)).toEqual(TODAY.filter((n) => n !== off));
    }
  });

  it("the renderer builds only the lighting rig and probes itself", () => {
    const src = readFileSync(new URL("./BabylonRenderer.ts", import.meta.url), "utf8");
    expect(src).not.toMatch(/^import (?!type )[^;]*from "\.\/(sprites|meshes|waterFeature|uiFeature)"/m);
    expect(src).not.toMatch(/SPRITES_SPEC|MESHES_SPEC|WATER_SPEC|UI_SPEC/);
  });
});
