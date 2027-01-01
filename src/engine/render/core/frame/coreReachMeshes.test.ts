// Task FX14: every surface a plain mesh has on the core frame, in every pass that draws it (the geometry pass, the colour
// pass, the sun's cascades and its plain map, a spot light's map, a point light's faces), from a real World on the null
// device (what it checks and what not: `coreReach.testSupport.ts`). Each case makes its pipelines and layouts, draws,
// and is refused nothing. What the draws should be is the other files' (`coreMeshStreams`, `coreShadows`, `coreSunCasters`).
import { afterEach, describe, expect, it } from "vitest";
import { loadModel } from "../../../scene/models";
import { CASTER, castersOf, CoreReach, everyOf, image, material, quad, renderer, SCENE, VIEWS } from "./coreReach.testSupport";

const reach = { now: null as CoreReach | null };
afterEach(() => {
  reach.now?.end();
  reach.now = null;
});

/** The project: a quad of each set of streams, and a material a surface. */
async function files(): Promise<Record<string, unknown>> {
  const png = await image();
  return {
    "a.png": png,
    "plain.gltf": quad(),
    "tangents.gltf": quad(["tangents"]),
    "full.gltf": quad(["tangents", "uv2", "colours"]),
    "maps.material.json": material({ texture: "asset:a.png", normalMap: "asset:a.png", metalRoughMap: "asset:a.png", emissionMap: "asset:a.png", emission: "#ffffff" }),
    "cutout.material.json": material({ texture: "asset:a.png", alphaMode: "cutout" }),
    "leaf.material.json": material({ texture: "asset:a.png", normalMap: "asset:a.png", alphaMode: "cutout", doubleSided: true, tiling: [2, 2] }),
    "untextured.material.json": material({ alphaMode: "cutout" }),
    "down.png": png,
    "down.png.meta.json": { format: "myco.import@1", normalMapGreen: "down" },
    "down.material.json": material({ normalMap: "asset:down.png" }),
  };
}

const TIERS = ["High", "Plain", "Paged"] as const;

/** Each surface: what it places, and the bits a pipeline that drew it has in each scene pass and each caster pass. */
const CASES: Record<string, { place: () => void; scene: number; caster: number }> = {
  "an opaque mesh": { place: () => void renderer("builtin:cube"), scene: 0, caster: 0 },
  "an opaque mesh with every map, on a mesh with tangents": {
    place: () => void renderer("tangents.gltf", { material: "maps.material.json" }),
    scene: SCENE.BASE_MAP | SCENE.NORMAL_MAP | SCENE.METAL_ROUGHNESS_MAP | SCENE.EMISSIVE_MAP,
    caster: 0,
  },
  "an opaque mesh with every map, on a mesh with neither tangents nor a second UV set": {
    place: () => void renderer("plain.gltf", { material: "maps.material.json" }),
    scene: SCENE.BASE_MAP | SCENE.NORMAL_MAP | SCENE.METAL_ROUGHNESS_MAP | SCENE.EMISSIVE_MAP,
    caster: 0,
  },
  "an opaque mesh whose normal map's green points down": { place: () => void renderer("tangents.gltf", { material: "down.material.json" }), scene: SCENE.NORMAL_MAP | SCENE.GREEN_DOWN, caster: 0 },
  "a cutout": { place: () => void renderer("plain.gltf", { material: "cutout.material.json" }), scene: SCENE.CUTOUT | SCENE.BASE_MAP, caster: CASTER.CUTOUT },
  "a cutout with no texture": { place: () => void renderer("plain.gltf", { material: "untextured.material.json" }), scene: SCENE.CUTOUT, caster: 0 },
  "a two-sided cutout with a normal map, on a mesh with every stream": {
    place: () => void renderer("full.gltf", { material: "leaf.material.json" }),
    scene: SCENE.CUTOUT | SCENE.TWO_SIDED | SCENE.BASE_MAP | SCENE.NORMAL_MAP,
    caster: CASTER.CUTOUT | CASTER.DOUBLE_SIDED,
  },
  "a model's own surface with vertex colours, two-sided": { place: () => void renderer("full.gltf"), scene: SCENE.VERTEX_COLOR | SCENE.TWO_SIDED, caster: CASTER.DOUBLE_SIDED },
  "a mirrored cutout": {
    place: () => void renderer("plain.gltf", { material: "cutout.material.json" }).node.transform!.scale.set(-1, 1, 1),
    scene: SCENE.CUTOUT,
    caster: CASTER.CUTOUT | CASTER.MIRRORED,
  },
  "a batch of both handednesses": {
    place: () => {
      renderer("builtin:cube", {}, -0.7);
      renderer("builtin:cube", {}, 0.7).node.transform!.scale.set(-1, 1, 1);
    },
    scene: 0,
    caster: CASTER.SPLIT,
  },
};

describe("every surface of a plain mesh, in every pass that draws it, refused nothing", () => {
  for (const tier of TIERS) {
    for (const [name, { place, scene, caster }] of Object.entries(CASES)) {
      it(`${name} (${tier})`, async () => {
        const r = (reach.now = new CoreReach());
        await r.start(tier, await files(), async () => {
          for (const mesh of ["plain.gltf", "tangents.gltf", "full.gltf"]) await loadModel(mesh);
          place();
        });
        expect(r.refused()).toEqual([]);
        expect(r.reached()).toEqual(everyOf(tier));
        for (const pass of VIEWS) expect(r.drewWith(pass, scene), pass).toBe(true);
        // (the pages take each handedness as casters of its own, where a map splits the batch's one draw)
        const bits = tier === "Paged" ? caster & ~CASTER.SPLIT : caster;
        for (const pass of castersOf(tier)) expect(r.drewWith(pass, bits), pass).toBe(true);
        if (bits !== caster) expect(new Set(r.pipelines("pages").map((key) => (key & CASTER.MIRRORED) !== 0)), "both handednesses").toEqual(new Set([false, true]));
      });
    }
  }
});
