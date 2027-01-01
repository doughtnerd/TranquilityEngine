// The reference harness's fixture registry (task H5a): one entry for each fixture under this folder, saying what
// `run.mjs --project <fixture>` runs with no other flag: its sets, its cache sequence (with the shadows set), its
// stations, its tier, and its kind (kinds/<fixture>.mjs: the waits, holds and expected-kind checks the object kind it
// is for needs; null for a fixture of plain meshes). A flag given on the command line wins over the entry. A later
// kind's task adds one entry here and one kind file, and touches no shared code.
//
// The default build is `test-results/<fixture>-export` (`npm run export -- tools/render-core-frame/fixtures/<fixture>
// --out test-results/<fixture>-export`), the default output `test-results/render-core-frame-<fixture>`.
import { existsSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { KIND as clusters3d } from "../kinds/clusters3d.mjs";
import { KIND as crowds3d } from "../kinds/crowds3d.mjs";
import { KIND as impostor3d } from "../kinds/impostor3d.mjs";
import { KIND as lodfade3d } from "../kinds/lodfade3d.mjs";
import { KIND as manylights3d } from "../kinds/manylights3d.mjs";
import { KIND as occluded3d } from "../kinds/occluded3d.mjs";
import { KIND as skinmorph3d } from "../kinds/skinmorph3d.mjs";
import { KIND as skinned3d } from "../kinds/skinned3d.mjs";
import { KIND as static3d } from "../kinds/static3d.mjs";
import { KIND as terrain3d } from "../kinds/terrain3d.mjs";

/** This folder: a fixture's project is `FIXTURES_DIR/<name>`. */
export const FIXTURES_DIR = fileURLToPath(new URL("./", import.meta.url));

/** The repository's root (the default build and output folders are under its `test-results/`). */
const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** A cache sequence of none: a fixture with no movers and no local lights (shadows/lib.mjs) has nothing for it to show. */
const NO_SEQUENCE = Object.freeze([]);

/**
 * The fixtures, by name. Each entry: `sets` (compare.mjs `SETS`), `sequence` (shadows/lib.mjs `SEQUENCE_STEPS`, run
 * with the shadows set), `stations` (stations.mjs names; absent: the harness's defaults), `tier` ("harness" or a tier of
 * the project's; absent: "harness"), `kind` (a kinds/<fixture>.mjs `KIND`, or null), `readme` (what the fixture is for,
 * one line, for the usage text), `reference` (the scene file the scene reference reads, reference/scene.mjs: only a
 * fixture whose casters are all built-in shapes has one; ruling R107, task H6).
 */
export const FIXTURES = Object.freeze({
  basic3d: Object.freeze({ readme: "lit opaque meshes and textures (F6)", sets: ["geometry", "colour"], kind: null }),
  cameras3d: Object.freeze({ readme: "several cameras: an inset, an overlay, a split screen (F6)", sets: ["geometry", "colour"], kind: null }),
  shadows3d: Object.freeze({ readme: "the shadow maps and the cache sequence (H1)", sets: ["shadows", "colour"], sequence: ["drawn", "enter", "restore", "restore", "restore", "next", "still", "settled"], kind: null, reference: "scenes/main.scene.json" }),
  shadowplane3d: Object.freeze({ readme: "shadow maps whose depth is written down by hand, zero bias (H7)", sets: ["shadows"], sequence: NO_SEQUENCE, kind: null, reference: "scenes/main.scene.json" }),
  instances3d: Object.freeze({ readme: "instanced draws (D24, F25)", sets: ["shadows", "colour"], sequence: NO_SEQUENCE, kind: null }),
  skinned3d: Object.freeze({ readme: "skinned and morphed meshes held still (D14)", sets: ["shadows", "colour"], sequence: NO_SEQUENCE, kind: skinned3d }),
  terrain3d: Object.freeze({ readme: "terrain patches, splats and details (D17a)", sets: ["shadows", "colour"], sequence: NO_SEQUENCE, kind: terrain3d }),
  clusters3d: Object.freeze({ readme: "cluster meshes, pages streamed (D8b′)", sets: ["shadows", "colour"], sequence: NO_SEQUENCE, kind: clusters3d }),
  crowds3d: Object.freeze({ readme: "a crowd held still: skinned agents and impostor cards (D8c′)", sets: ["shadows", "colour"], sequence: NO_SEQUENCE, kind: crowds3d }),
  static3d: Object.freeze({ readme: "static blocks and HLOD proxies, cells streamed (D24)", sets: ["shadows", "colour"], sequence: NO_SEQUENCE, kind: static3d }),
  impostor3d: Object.freeze({ readme: "LOD groups ending in an impostor, and a crossfade held (D24, D14)", sets: ["shadows", "colour"], sequence: NO_SEQUENCE, kind: impostor3d }),
  hairskineye3d: Object.freeze({ readme: "hair cards, skin and an eye: the shading models' geometry halves (D18′)", sets: ["geometry", "colour"], kind: null }),
  vertexcolour3d: Object.freeze({ readme: "vertex colours, tangents, a second UV set and a cutout, from models (D3′)", sets: ["shadows", "geometry", "colour"], sequence: NO_SEQUENCE, kind: null }),
  lightmap3d: Object.freeze({ readme: "a baked scene: draws lit by their atlases (D5a, LM)", sets: ["shadows", "colour"], sequence: NO_SEQUENCE, kind: null }),
  graph3d: Object.freeze({ readme: "a lit shader graph: a texture, properties and a vertex displacement (D6)", sets: ["shadows", "colour"], sequence: NO_SEQUENCE, kind: null }),
  straightalpha3d: Object.freeze({ readme: "a texture's colour under an alpha of 0, beside its opaque twin (FX8)", sets: ["geometry", "colour"], kind: null }),
  clustertangents3d: Object.freeze({ readme: "a normal-mapped cluster mesh with a tangent frame of its own, plain, stretched and mirrored (the vertex seam, K18)", sets: ["shadows", "geometry", "colour"], sequence: NO_SEQUENCE, kind: null }),
  occluded3d: Object.freeze({ readme: "a wall and instances behind it: the GPU's instance cull (F25)", sets: ["geometry", "colour"], tier: "Occluded", kind: occluded3d }),
  skinmorph3d: Object.freeze({ readme: "one mesh morphed and then skinned, three times: the skin kernel's order (D14 part 1)", sets: ["shadows", "colour"], sequence: NO_SEQUENCE, kind: skinmorph3d }),
  clustershadows3d: Object.freeze({ readme: "cluster meshes that cast by their clusters: in view, mirrored, and seen only by its shadow (D8b4)", sets: ["shadows", "colour"], sequence: NO_SEQUENCE, kind: null }),
  plugin3d: Object.freeze({ readme: "a surface a project plugin brings, with a vertex displacement (X7)", sets: ["shadows", "geometry", "colour"], sequence: NO_SEQUENCE, kind: null }),
  lodfade3d: Object.freeze({ readme: "a mesh level fading to another, and a streamed cell with its HLOD proxy, both held (X7)", sets: ["shadows", "geometry", "colour"], sequence: NO_SEQUENCE, tier: "Fading", kind: lodfade3d }),
  lights3d: Object.freeze({ readme: "200 point and spot lights with no shadow: the light clusters (H8)", sets: ["colour"], kind: null }),
  localshadows3d: Object.freeze({ readme: "a point light and two spots whose shadows are on screen (H8)", sets: ["shadows"], sequence: ["drawn", "enter", "restore", "restore", "restore", "next", "still", "settled"], tier: "LocalShadows", kind: null, reference: "scenes/main.scene.json" }),
  environment3d: Object.freeze({ readme: "balls by metal and roughness under a turned .hdr map (H8)", sets: ["colour"], kind: null }),
  environmentexr3d: Object.freeze({ readme: "environment3d with the same map in an .exr (H8)", sets: ["colour"], kind: null }),
  nolights3d: Object.freeze({ readme: "no Light and no Environment: the default rig and the studio room (H8)", sets: ["colour"], kind: null }),
  decals3d: Object.freeze({ readme: "decals over the colour, the gloss, the normal, multiplied and stacked, and a mesh that takes none (H8)", sets: ["geometry", "colour"], kind: null }),
  graphdecals3d: Object.freeze({ readme: "decals by shader graphs and a shader asset: each opacity, multiplied, tinted, mirrored, stacked with a built-in one (K83)", sets: ["geometry", "colour"], kind: null }),
  lightrig3d: Object.freeze({ readme: "area shapes, cookies, an IES profile, a layer mask and two suns (H8)", sets: ["colour"], tier: "LightRig", kind: null }),
  probes3d: Object.freeze({ readme: "two reflection probes whose boxes overlap (H8)", sets: ["colour"], tier: "Probes", kind: null }),
  planar3d: Object.freeze({ readme: "a mirror floor and a mirror on the wall (H8)", sets: ["colour"], tier: "Planar", kind: null }),
  occlusion3d: Object.freeze({ readme: "ambient occlusion and contact shadows, kept on by a script (H8)", sets: ["colour"], tier: "Occlusion", kind: null }),
  fog3d: Object.freeze({ readme: "each kind of analytic fog, a direction each, set by a script (H8)", sets: ["colour"], stations: ["scene", "yaw90", "yaw180", "yaw-90"], kind: null }),
  volumetric3d: Object.freeze({ readme: "volumetric fog: sun shafts, a spot's cone and a fog volume (H8)", sets: ["colour"], tier: "Volumetric", kind: null }),
  sky3d: Object.freeze({ readme: "a day sky, its sun, flat and volumetric clouds; a night; the day under fog; all still (H8, D12b)", sets: ["colour"], stations: ["scene", "yaw60pitch-12", "pitch-65", "yaw180pitch-12", "yaw-90"], tier: "Sky", kind: null }),
  gi3d: Object.freeze({ readme: "a closed coloured room of 30 lights and a glowing panel, global illumination kept on by a script (H8)", sets: ["colour"], tier: "GI", kind: null }),
  lightmapdir3d: Object.freeze({ readme: "a baked scene whose light has a direction, a baked light and a mixed one (H8)", sets: ["colour"], kind: null }),
  manylights3d: Object.freeze({ readme: "a room of 64 lights that a pass samples: a wall of small ones, spots in fog, a clear coat and glass (D8c2)", sets: ["colour"], tier: "ManyLights", kind: manylights3d }),
});

/**
 * The fixture `project` (a `--project` value) names: `{ name, dir, entry }`, or null when it is not a registered
 * fixture. A bare name (`clusters3d`) is the fixture of that name when no folder of that name is in the current
 * directory; a path is a fixture's when it resolves to `FIXTURES_DIR/<name>` (a sample of the same name is not).
 */
export function fixtureOf(project) {
  if (!project) return null;
  const name = basename(resolve(project));
  const entry = Object.hasOwn(FIXTURES, name) ? FIXTURES[name] : null;
  if (!entry) return null;
  const dir = join(FIXTURES_DIR, name);
  const bare = project === name && !existsSync(resolve(project));
  return bare || resolve(project) === resolve(dir) ? { name, dir, entry } : null;
}

/** The build a fixture's run reads when `--build` is not given: `test-results/<name>-export`. */
export const defaultBuild = (name) => join(ROOT, "test-results", `${name}-export`);

/** Where a fixture's run writes when `--out` is not given: `test-results/render-core-frame-<name>`. */
export const defaultOut = (name) => join(ROOT, "test-results", `render-core-frame-${name}`);

/** The command a fixture's README gives (the short form: everything else comes from its entry). */
export const shortCommand = (name) => `node tools/render-core-frame/run.mjs --project ${name}`;
