/**
 * What a lightmap bake reads from a scene (ADR 0690 §1, §6): the static renderers under its scene node (`contributeGI`
 * on, enabled, active), the lights with `bakeMode` `mixed` or `baked` as the bake core's flat light records, the
 * light probe volumes baked by the tracer (`refresh: "baked"`, §4), the environment, and the hash of all of it
 * (`inputHash.ts`). Synchronous, so the Lighting panel can recompute the hash on every scene change to tell whether the
 * lighting is out of date; loading the renderers' meshes is `bake.ts`'s.
 */
import type { Component } from "../../../engine/core/Component";
import type { GameObject } from "../../../engine/core/GameObject";
import type { World } from "../../../engine/core/World";
import { srgbToLinear } from "../../../engine/core/colorSpace";
import { Environment, Light, MeshRenderer, ReflectionProbe, type LightAreaShape } from "../../../engine/render/components";
import { lightIntensityScale } from "../../../engine/render/exposure";
import { materialColors } from "../../../engine/render/gi/materialColors";
import { hashBakeInputs, lightInput, rendererInput, type HashedInput, type HashedMaterial } from "../../../engine/render/lightmaps/inputHash";
import type { LightmapSettings } from "../../../engine/render/lightmaps/settings";
import { lightmapNodeKey } from "../../../engine/render/lightmaps/worldLightmaps";
import { isBakedSurfaceSource, type BakedSurfaceSource } from "../../../engine/render/lightmaps/bakedSurfaceSource";
import { LightProbeVolume } from "../../../engine/render/probeVolume/LightProbeVolume";
import { Assets, normalizeAssetPath } from "../../../engine/scene/Assets";
import { parseMaterial, type MaterialSettings } from "../../../engine/scene/material";
import { isSkyPath, parseSky } from "../../../engine/sky/skyFormat";
import { skyPlacedBySun, worldSun } from "../../../engine/render/sunLight";
import { skyDrivenSun, skyFogInputs } from "./environmentMap";
import { LIGHT_FLOATS, LightType } from "./bakeCore";

/** A renderer the bake lightmaps. */
export interface StaticRenderer {
  readonly renderer: MeshRenderer;
  /** Its key in `lightmaps.json` (`lightmapNodeKey`). */
  readonly key: string;
  /** Its world matrix (16 floats, column-major), copied. */
  readonly matrix: Float32Array;
}

/** A light the bake traces. */
export interface BakedLight {
  readonly light: Light;
  readonly key: string;
  /** {@link LIGHT_FLOATS} floats, `bakeCore.ts`'s light record (float 19: 1 for a `mixed` light, bounces only). */
  readonly values: Float32Array;
}

/** A static surface that isn't a Mesh Renderer (a Terrain): it shadows and bounces light, and gets no texels. */
export interface StaticSurface {
  readonly source: Component & BakedSurfaceSource;
  readonly key: string;
}

/** Everything a bake reads from the scene's World, before meshes load. */
export interface SceneInputs {
  readonly renderers: readonly StaticRenderer[];
  readonly lights: readonly BakedLight[];
  /** Other static surfaces (`engine/render/lightmaps/bakedSurfaceSource.ts`) with Contribute GI on. */
  readonly surfaces: readonly StaticSurface[];
  /** Light probe volumes with `refresh: "baked"`: the tracer fills them (§4). */
  readonly probeVolumes: readonly LightProbeVolume[];
  /** The scene's Environment component (the first enabled one), or null: the studio room lights it. */
  readonly environment: Environment | null;
  /** Reflection probes that capture the scene (not `baked` ones): they capture again once the lightmaps load (§7). */
  readonly reflectionProbes: readonly ReflectionProbe[];
  /** What was left out, and why. */
  readonly problems: readonly string[];
  /** `inputHash.ts`'s hash of what the bake reads with `settings`. */
  readonly inputHash: string;
}

/** Whether `node` is `root` or inside it. */
function isUnder(node: GameObject, root: GameObject): boolean {
  for (let n: GameObject | null = node; n; n = n.parent) if (n.entity === root.entity) return true;
  return false;
}

/** The components of `type` drawn in the scene under `sceneNode`: enabled, on active nodes. */
function live<T extends Component>(world: World, type: abstract new () => T, sceneNode: GameObject): T[] {
  return world._componentsOfType(type).filter((c) => c.enabled && c.node.activeInHierarchy && isUnder(c.node, sceneNode));
}

/** The components under `sceneNode` (on active nodes, enabled) that offer a baked surface and contribute GI. */
/** Settles once every static surface `sceneNode` holds can be known (its asset loaded), so its inputs can be read. */
export async function staticSurfacesReady(world: World, sceneNode: GameObject): Promise<void> {
  await Promise.all(liveSurfaces(world, sceneNode).map((s) => s.bakedSurfaceReady()));
}

function liveSurfaces(world: World, sceneNode: GameObject): (Component & BakedSurfaceSource)[] {
  const out: (Component & BakedSurfaceSource)[] = [];
  const visit = (n: GameObject): void => {
    if (!n.active) return;
    for (const c of world._componentsOf(n.entity)) if (isBakedSurfaceSource(c) && c.enabled && c.contributeGI) out.push(c);
    for (const child of n.children) visit(child);
  };
  visit(sceneNode);
  return out;
}

/** A material asset's settings, or null when the path names none (or it can't be read). */
export function materialSettingsOf(path: string): MaterialSettings | null {
  if (!path) return null;
  const p = normalizeAssetPath(path);
  try {
    return Assets.has(p) ? parseMaterial(Assets.json(p), p).settings : null;
  } catch {
    return null;
  }
}

/** A renderer's material slots as the hash reads them: each assigned material asset's path and colours. */
function hashedMaterials(r: MeshRenderer): HashedMaterial[] {
  return [r.material, ...r.materials].map((path): HashedMaterial => {
    const m = materialSettingsOf(path);
    if (!m) return { albedo: [], emission: [], textures: [path] };
    const { albedo, emission } = materialColors(m);
    return { albedo, emission, textures: [path, m.texture] };
  });
}

const DEG = Math.PI / 180;

/** A unit vector from three matrix entries (a node axis), or `fallback` when degenerate. */
function axis(m: ArrayLike<number>, o: number, fallback: readonly [number, number, number]): [number, number, number] {
  const x = m[o]!, y = m[o + 1]!, z = m[o + 2]!;
  const l = Math.hypot(x, y, z);
  return l > 1e-12 && Number.isFinite(l) ? [x / l, y / l, z / l] : [fallback[0], fallback[1], fallback[2]];
}

/** The bake core's type code of each `Light.areaShape` (ADR 0785 §3.4). */
const AREA_TYPES: Readonly<Record<LightAreaShape, number>> = { rectangle: LightType.rect, disc: LightType.disc, tube: LightType.tube };

/**
 * A light's record for the bake core (`bakeCore.ts`'s layout): its type (an area light's by its `areaShape`), its
 * colour (linear) times its intensity in the shader's scale (ADR 0686's units, the same radiance the real-time area
 * shading uses for every shape; an IES profile's peak isn't applied), its node's position, +Z (where it shines) and +X
 * (an area light's width, a tube's axis), range, emitter size (a point or spot light's `sourceRadius`, a directional
 * light's `lightSize` as an angular radius), spot cone, area size (`width`, `height`: a disc's axes, a tube's length
 * and diameter), and float 19 = 1 for a `mixed` light (bounces only). Null for an ambient light, which the bake doesn't
 * trace.
 */
export function lightRecord(l: Light, m: ArrayLike<number>, o: number): Float32Array | null {
  const type = l.type === "directional" ? LightType.directional : l.type === "point" ? LightType.point : l.type === "spot" ? LightType.spot : l.type === "area" ? (AREA_TYPES[l.areaShape] ?? LightType.rect) : null;
  if (type === null) return null;
  const f = new Float32Array(LIGHT_FLOATS);
  const scale = Math.max(0, l.intensity) * lightIntensityScale(l.type, l.unit ?? "legacy", l.width, l.height, l.areaShape);
  f[0] = type;
  f[1] = srgbToLinear(l.color.r) * scale;
  f[2] = srgbToLinear(l.color.g) * scale;
  f[3] = srgbToLinear(l.color.b) * scale;
  f[4] = m[o + 12]!;
  f[5] = m[o + 13]!;
  f[6] = m[o + 14]!;
  f.set(axis(m, o + 8, [0, 0, 1]), 7);
  f.set(axis(m, o, [1, 0, 0]), 10);
  f[13] = l.type === "point" || l.type === "spot" ? Math.max(0, l.range) : 0;
  f[14] = l.type === "directional" ? (Math.max(0, l.lightSize) / 2) * DEG : l.type === "point" || l.type === "spot" ? Math.max(0, l.sourceRadius) : 0;
  if (l.type === "spot") {
    // Babylon's cone, as the renderer sets it (`lighting.ts`): the full angle, an inner angle by the edge softness.
    const angle = Math.min(Math.max(l.spotAngle, 1), 179) * DEG;
    const inner = angle * (1 - Math.min(Math.max(l.spotSoftness, 0), 1));
    f[15] = Math.cos(angle / 2);
    f[16] = Math.cos(inner / 2);
  }
  f[17] = Math.max(0, l.width);
  f[18] = Math.max(0, l.height);
  f[19] = l.bakeMode === "mixed" ? 1 : 0;
  return f;
}

/**
 * Which version of the bake's sky a sky asset is drawn with (`environmentMap.ts`), so bakes made by an earlier one read
 * as out of date. 2 (ADR 0727): the sky shader itself, run on the CPU, with multiple scattering and ozone. 3 (ADR 0809):
 * fogged by the World's Fog, as the runtime's sky bake is.
 */
const SKY_ENVIRONMENT_VERSION = "sky-environment-3";

/**
 * The environment's part of the hash: its map (and a JSON map's contents, a sky asset's settings), intensity and turn;
 * for a sky asset, where the World's flagged sun Light puts its sun (`skyPlacedBySun`) and the sky's version.
 */
function environmentInput(env: Environment | null, world: World): HashedInput {
  if (!env?.map) return { key: "environment", strings: ["studio"] };
  const p = normalizeAssetPath(env.map);
  let contents = "";
  const numbers = [env.intensity, env.rotation];
  const strings = [p];
  try {
    if (/\.json$/i.test(p) && Assets.has(p)) {
      const json = Assets.json(p);
      contents = JSON.stringify(json);
      if (isSkyPath(p)) {
        const sun = skyPlacedBySun(world, parseSky(json, p).settings, false).sun;
        numbers.push(sun.elevation, sun.azimuth, ...skyFogInputs(env, world));
        strings.push(SKY_ENVIRONMENT_VERSION, sun.placement);
      }
    }
  } catch {
    // an unreadable map is hashed by its path alone
  }
  strings.push(contents);
  return { key: "environment", numbers, strings };
}

/**
 * What a bake of the scene under `sceneNode` (its scene node in `world`) reads with `settings`. `meshVersion` names a
 * mesh's data version for the hash (a model file's size or import hash, say; "" when unknown).
 */
export function sceneInputs(world: World, sceneNode: GameObject, settings: LightmapSettings, meshVersion: (mesh: string) => string = () => ""): SceneInputs {
  const problems: string[] = [];
  const renderers: StaticRenderer[] = [];
  for (const r of live(world, MeshRenderer, sceneNode)) {
    if (!r.contributeGI) continue;
    const key = lightmapNodeKey(r.node);
    if (!key) {
      problems.push(`"${r.node.name}" has Contribute GI on but no saved id in the scene, so it can't be lightmapped.`);
      continue;
    }
    const m = world.worldMatrix(r.node.entity);
    renderers.push({ renderer: r, key, matrix: m.slice(r.node.entity * 16, r.node.entity * 16 + 16) });
  }
  const environment = live(world, Environment, sceneNode)[0] ?? null;
  // ADR 0809: a sky that drives the sun sets the sun Light's colour, intensity and direction at runtime; the bake traces
  // the light the runtime draws.
  const skySun = skyDrivenSun(environment, world);
  const drivenLight = skySun ? worldSun(world).light : null;
  const lights: BakedLight[] = [];
  for (const l of live(world, Light, sceneNode)) {
    if (l.bakeMode !== "mixed" && l.bakeMode !== "baked") continue;
    const values = lightRecord(l, world.worldMatrix(l.node.entity), l.node.entity * 16);
    if (!values) {
      problems.push(`"${l.node.name}" is an ambient light, which the bake doesn't trace: the environment lights the bake instead.`);
      continue;
    }
    if (skySun && l === drivenLight) {
      for (let c = 0; c < 3; c++) values[1 + c] = skySun.color[c]! * skySun.intensity;
      for (let c = 0; c < 3; c++) values[7 + c] = -skySun.direction[c]!;
    }
    lights.push({ light: l, key: lightmapNodeKey(l.node) ?? `#${l.node.entity}`, values });
  }
  const surfaces: StaticSurface[] = [];
  for (const source of liveSurfaces(world, sceneNode)) {
    const key = lightmapNodeKey(source.node);
    if (!key) {
      problems.push(`"${source.node.name}" has Contribute GI on but no saved id in the scene, so the bake can't trace it.`);
      continue;
    }
    surfaces.push({ source, key });
  }
  const probeVolumes = live(world, LightProbeVolume, sceneNode).filter((v) => v.refresh === "baked");
  const reflectionProbes = live(world, ReflectionProbe, sceneNode).filter((p) => p.refresh !== "baked");
  const inputHash = hashBakeInputs({
    renderers: renderers.map((s) => rendererInput(s.key, s.matrix, s.renderer.mesh, meshVersion(s.renderer.mesh), s.renderer.lightmapScale, hashedMaterials(s.renderer), s.renderer.receiveGI)),
    lights: lights.map((l) => lightInput(l.key, l.light.bakeMode, l.light.type, l.values)),
    surfaces: surfaces.map((s): HashedInput => ({ key: s.key, strings: [s.source.bakedSurfaceSignature()] })),
    environment: environmentInput(environment, world),
    settings,
  });
  return { renderers, lights, surfaces, probeVolumes, environment, reflectionProbes, problems, inputHash };
}
