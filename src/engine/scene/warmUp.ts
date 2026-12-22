/**
 * ADR 0080: what a scene load warms up. Everything the scene can show, derived from its content
 * (nodes, nested prefab instances, prefabs its component data references), the prefabs and materials
 * the project's scripts name in string literals, the scene's own `settings.preload` list and its recorded warm file
 * (`<scene>.warm.json`, ADR 0616 §3), as the meshes the render backend draws once, hidden, so their shader pipelines exist before the game needs them,
 * with the particle effects its ParticleSystems play, whether it has world-space UI, the decals its DecalProjectors draw,
 * the skinned meshes its SkinnedMeshRenderers draw (ADR 0816 §4: every kind of renderer contributes warm items from its
 * saved data) and whether it has planar reflection probes (ADR 0698, 0785).
 */
import { Assets } from "./Assets";
import { resolveScene } from "./resolvedScene";
import { readWarmFile, warmFileOf, warmMeshKey } from "./warmRecording";
import { normalizeAssetPath } from "./assetPath";
import { isPrefabPath, lightmapsFolderOf } from "./scenePath";
import type { LoadPhase } from "../core/loadProgress";
import { isMaterialPath } from "./material";
import { isParticleEffectPath } from "./particles";
export { scriptAssetRefs } from "./scriptAssetRefs";

/** One mesh to warm: what a MeshRenderer with this data draws, in every pass the frame puts it in. */
export interface WarmMesh {
  mesh: string;
  material: string;
  /**
   * The renderer's per-slot material assets (`MeshRenderer.materials`, ADR 0089): slot i draws
   * `materials[i]` when set, else `material`, else the model's import settings, else its own. Absent or
   * empty: every slot follows `material`.
   */
  materials?: string[];
  castShadows: boolean;
  receiveShadows: boolean;
  /**
   * Also warm its alpha-blended variant: a script can fade the renderer (`setMaterialProperty("color")`
   * with alpha below 1 switches a material to blending), so it's assumed for any node with a script on it or on an
   * ancestor (a ship's script fades its sails, a child node).
   */
  blended: boolean;
  /**
   * ADR 0690 §7: it draws with a baked lightmap, in this variant (the lightmapped shader, with a direction texture or
   * without). Absent: not lightmapped.
   */
  lightmapped?: "flat" | "directional";
  /**
   * With `lightmapped`: the RGBD scale of the atlas it samples (`MYCO_LIGHTMAP_SCALE`, part of the shader variant).
   * Absent: 1.
   */
  lightmapScale?: number;
}

/**
 * Whether a node with these component type ids warms its meshes' blended variant (`WarmMesh.blended`): any id that
 * isn't an engine component's (`engine.*`), or no id (a component class no one registered), is a script. The one rule
 * for a scene file's nodes and for a live World's (`liveWarmContent`).
 */
export function warmsBlended(typeIds: Iterable<string | undefined>): boolean {
  for (const id of typeIds) if (!id?.startsWith("engine.")) return true;
  return false;
}

/** A particle effect a scene's ParticleSystems play: its asset path, or an embedded effect object (deprecated, ADR 0060). */
export type WarmEffect = string | Record<string, unknown>;

/**
 * ADR 0785 §6, ADR 0698: a DecalProjector's saved data (`engine.DecalProjector`, the Decals plugin's component), as the
 * scene file has it. Only the plugin's render feature reads it: it warms the decal look the data gives (a DBuffer
 * decal, a graph decal, an alpha graph decal's emissive copy), so the scene knows no decal fields.
 */
export type WarmDecal = Readonly<Record<string, unknown>>;

/**
 * ADR 0816 §4: one skinned mesh to warm, what a SkinnedMeshRenderer (`engine.SkinnedMeshRenderer`, the Animation plugin's
 * component) with this data draws. Only the plugin's skinning render feature draws it, as play does: the kernel's
 * skinned vertex buffers on a plain mesh (ADR 0370, 0806), which is another vertex layout, so another pipeline, than a
 * MeshRenderer's draw of the same model and material. Bones are not part of the shader (the kernel skins before the
 * draw), so the mesh, its materials and the shadow flags are all that tell its pipelines apart.
 */
export type WarmSkinnedMesh = Pick<WarmMesh, "mesh" | "material" | "materials" | "castShadows" | "receiveShadows">;

/** The type id of the Component a skinned warm item is read from (the Animation plugin registers it). */
export const SKINNED_RENDERER_ID = "engine.SkinnedMeshRenderer";

/** A SkinnedMeshRenderer's fields a skinned warm item is made of, under the names they are saved by. */
export interface SkinnedRendererFields {
  readonly mesh?: unknown;
  readonly material?: unknown;
  readonly materials?: unknown;
  readonly castShadows?: unknown;
  readonly receiveShadows?: unknown;
}

/**
 * The skinned warm item of a SkinnedMeshRenderer's fields, read by name from its saved data (a scene or prefab file,
 * overrides applied) or from the live Component (`liveWarmContent`, the skinning feature's `describe`): one reader for
 * all three. Null without a mesh (it draws nothing).
 */
export function warmSkinnedOf(fields: SkinnedRendererFields): WarmSkinnedMesh | null {
  if (typeof fields.mesh !== "string" || !fields.mesh) return null;
  const slots = Array.isArray(fields.materials) ? fields.materials.map((x) => (typeof x === "string" ? x : "")) : [];
  return {
    mesh: fields.mesh,
    material: typeof fields.material === "string" ? fields.material : "",
    ...(slots.some(Boolean) ? { materials: slots } : {}),
    castShadows: fields.castShadows !== false,
    receiveShadows: fields.receiveShadows !== false,
  };
}

/** The meshes a scene's load warms, and the prefab files they came from (whose textures and models load first). */
export interface WarmSet {
  meshes: WarmMesh[];
  prefabs: string[];
  /** The particle effects its ParticleSystems play: each emitter's draw has shaders of its own (blending, sheets, mesh and trail modes, material assets). */
  effects: WarmEffect[];
  /** Whether it has a world-space UI canvas (ADR 0076), drawn as a plane in the scene with the GUI's own material. */
  worldUI: boolean;
  /** ADR 0785 §6: its DecalProjectors' data, one per distinct data (the Decals plugin warms their looks). Absent: none. */
  decals?: WarmDecal[];
  /** ADR 0816 §4: the skinned meshes its SkinnedMeshRenderers draw, one per distinct draw (`warmMeshKey`). Absent: none. */
  skinned?: WarmSkinnedMesh[];
  /**
   * ADR 0785 §1.3: whether it has a planar reflection probe, so the renderer warms its receivers' variant (every lit
   * material reading the planar atlas). Absent: false.
   */
  planar?: boolean;
  /**
   * ADR 0616: milliseconds each load phase took in the last playtest (the scene's recorded warm file). When present,
   * these times are the phases' progress weights.
   */
  phases?: Partial<Record<LoadPhase, number>>;
}

/** What a render surface draws to warm a set up (`RenderSurface.warmUp`). */
export type WarmContent = Pick<WarmSet, "meshes" | "effects" | "worldUI" | "decals" | "skinned" | "planar">;

/** Whether a warm set has anything to draw. */
export function warmSetEmpty(set: WarmContent): boolean {
  return !set.meshes.length && !set.effects.length && !set.worldUI && !set.decals?.length && !set.skinned?.length && !set.planar;
}

/** The files a warm set can be asked for by path (a preload list, scripts, `SceneManager.preload`): prefabs, materials and particle effects, endings in any case. */
const isWarmableFile = (p: string): boolean => isPrefabPath(p) || isMaterialPath(p) || isParticleEffectPath(p);
/** Prefab, material and particle effect files the loaded scripts name (`scriptAssetRefs`), set by whoever loads them. */
let scriptRefs: readonly string[] = [];

/** @internal Editor and player script loading: the prefab and material files the project's scripts name. */
export function _setScriptAssetRefs(paths: readonly string[]): void {
  scriptRefs = [...new Set(paths.map((p) => normalizeAssetPath(p)))];
}

const has = (p: string) => Assets.has(p) || Assets.has(`asset:${p}`);

/** A scene's bake as the warm set reads it: its variant, each atlas's scale and the renderers it lightmapped, by node key. */
interface WarmBake {
  variant: "flat" | "directional";
  scales: number[];
  renderers: Record<string, unknown>;
}

/**
 * The bake of the scene at `scene` (ADR 0690 §7), from its `lightmaps.json`: directional unless its settings say
 * otherwise, with each atlas's scale (a scale is a shader variant); undefined when the scene has no bake.
 */
function lightmapBake(scene: string): WarmBake | undefined {
  const file = `${lightmapsFolderOf(scene)}/lightmaps.json`;
  if (!has(file)) return undefined;
  const raw = read(file) as { settings?: { directional?: unknown }; atlases?: unknown; renderers?: unknown } | null;
  const scales = (Array.isArray(raw?.atlases) ? raw.atlases : []).map((a) => {
    const scale = (a as { scale?: unknown } | null)?.scale;
    return typeof scale === "number" && Number.isFinite(scale) && scale > 0 ? scale : 1;
  });
  const renderers = raw?.renderers && typeof raw.renderers === "object" ? (raw.renderers as Record<string, unknown>) : {};
  return { variant: raw?.settings?.directional === false ? "flat" : "directional", scales, renderers };
}

/**
 * ADR 0820: what the renderer at node `key` draws under `bake`, as the World reads it (`worldLightmaps.ts`): the
 * lightmapped variant at the scale of each atlas the bake placed it in, and `plain` when the bake left it out, or left
 * out one of its model's meshes. A renderer added after the bake is such a one, whatever its `contributeGI` says.
 */
function bakedVariants(bake: WarmBake, key: string): { scales: Set<number>; plain: boolean } {
  const scales = new Set<number>();
  const entry = bake.renderers[key] as { meshes?: unknown } | null | undefined;
  if (!entry || typeof entry !== "object") return { scales, plain: true };
  let plain = false;
  for (const p of Array.isArray(entry.meshes) ? entry.meshes : [entry]) {
    const atlas = (p as { atlas?: unknown } | null)?.atlas;
    const scale = typeof atlas === "number" ? bake.scales[atlas] : undefined;
    if (scale === undefined) plain = true;
    else scales.add(scale);
  }
  return { scales, plain: plain || scales.size === 0 };
}

/** A project file's value, or undefined when it's missing or can't be read. */
function read(p: string): unknown {
  try {
    return Assets.has(p) ? Assets.get(p) : Assets.has(`asset:${p}`) ? Assets.get(`asset:${p}`) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The warm set of the scene at `path`: its content, the files its `settings.preload` lists, what its warm
 * file recorded (`<scene>.warm.json`, ADR 0616 §3), the files the loaded scripts name, and `extra` (from
 * `SceneManager.preload`). Missing or broken files, and recorded items whose files are missing, are skipped;
 * whatever they'd have drawn shows in the development report instead.
 */
export function warmSet(path: string | null, extra: readonly string[] = []): WarmSet {
  const meshes = new Map<string, WarmMesh>();
  const prefabs = new Set<string>();
  const effects = new Map<unknown, WarmEffect>();
  let worldUI = false;
  const decals = new Map<string, WarmDecal>();
  const skinned = new Map<string, WarmSkinnedMesh>();
  const addSkinned = (m: WarmSkinnedMesh | null) => {
    if (m && !skinned.has(warmMeshKey(m))) skinned.set(warmMeshKey(m), m);
  };
  let planar = false;
  const seen = new Set<string>();
  const addMesh = (m: WarmMesh) => {
    const key = warmMeshKey(m);
    const had = meshes.get(key);
    if (!had || (m.blended && !had.blended)) meshes.set(key, m);
  };
  const walkData = (v: unknown, out: string[]): void => {
    if (typeof v === "string") {
      if (v.startsWith("asset:") && isPrefabPath(v)) out.push(normalizeAssetPath(v));
    } else if (Array.isArray(v)) v.forEach((x) => walkData(x, out));
    else if (v && typeof v === "object") Object.values(v).forEach((x) => walkData(x, out));
  };
  const walkFile = (file: string): void => {
    const p = normalizeAssetPath(file);
    if (seen.has(p)) return;
    seen.add(p);
    if (!has(p)) return;
    if (isParticleEffectPath(p)) {
      effects.set(p, p);
      return;
    }
    if (isMaterialPath(p)) {
      // A material on its own: what it looks like on a sphere (the layout of most built-in meshes).
      addMesh({ mesh: "builtin:sphere", material: `asset:${p}`, castShadows: true, receiveShadows: true, blended: true });
      return;
    }
    // The resolved view: nested prefab instances expanded and every override applied, so components
    // an override adds (also on added nodes) are seen like any other.
    const scene = resolveScene(p);
    if (!scene.files.includes(p)) return;
    if (isPrefabPath(p)) prefabs.add(p);
    for (const f of scene.files) if (isPrefabPath(f)) prefabs.add(normalizeAssetPath(f));
    const referenced: string[] = [];
    const scriptedIds = new Set<string>(); // nodes with a script on them or an ancestor (parents come first)
    const bake = lightmapBake(p);
    // ADR 0820: each node's key in the bake, as the World reads it (`lightmapNodeKey`): its own id under its parent's key.
    const bakeKeys = new Map<string, string>();
    for (const node of scene.nodes) {
      const components = node.components;
      const scripted = (node.parent !== undefined && scriptedIds.has(node.parent)) || warmsBlended(components.map((c) => c.type));
      if (scripted) scriptedIds.add(node.id);
      if (bake) {
        const own = node.path[node.path.length - 1] ?? node.id;
        const above = node.parent !== undefined ? bakeKeys.get(node.parent) : undefined;
        bakeKeys.set(node.id, above !== undefined ? `${above}/${own}` : own);
      }
      for (const c of components) {
        const data = (c.data ?? {}) as Record<string, unknown>;
        if (c.type === "engine.MeshRenderer") {
          const slots = Array.isArray(data.materials) ? data.materials.map((x) => (typeof x === "string" ? x : "")) : [];
          const renderer: WarmMesh = {
            mesh: typeof data.mesh === "string" ? data.mesh : "builtin:cube",
            material: typeof data.material === "string" ? data.material : "",
            ...(slots.some(Boolean) ? { materials: slots } : {}),
            castShadows: data.castShadows !== false,
            receiveShadows: data.receiveShadows !== false,
            blended: scripted,
          };
          // ADR 0690 §7, 0820: a renderer the scene's bake lightmapped draws that variant, at its atlas's scale; one the
          // bake left out draws the plain one.
          const baked = bake && data.contributeGI === true ? bakedVariants(bake, bakeKeys.get(node.id)!) : null;
          if (baked) for (const scale of baked.scales) addMesh({ ...renderer, lightmapped: bake!.variant, ...(scale !== 1 ? { lightmapScale: scale } : {}) });
          if (!baked || baked.plain) addMesh(renderer);
        }
        else if (c.type === "engine.ParticleSystem") {
          if (typeof data.effect === "string" && data.effect) {
            const effect = normalizeAssetPath(data.effect);
            if (has(effect)) effects.set(effect, effect);
          } else if (data.embeddedEffect && typeof data.embeddedEffect === "object") effects.set(data.embeddedEffect, data.embeddedEffect as Record<string, unknown>);
        } else if (c.type === "engine.UICanvas" && data.mode === "world") worldUI = true;
        else if (c.type === "engine.DecalProjector") decals.set(JSON.stringify(data), data);
        else if (c.type === SKINNED_RENDERER_ID) addSkinned(warmSkinnedOf(data));
        else if (c.type === "engine.PlanarReflectionProbe") planar = true;
        walkData(data, referenced);
      }
    }
    // Prefab paths an override's value names (a field override, an added node's data) and files the raw nodes' data names.
    for (const file of scene.raw.values()) for (const n of file.nodes as { overrides?: unknown }[]) walkData(n?.overrides, referenced);
    for (const r of referenced) walkFile(r);
  };
  if (path) walkFile(path);
  // The scene's `settings.preload`, from the file the resolved view already read (missing or broken: nothing).
  const root = path ? normalizeAssetPath(path) : null;
  const settings = root ? resolveScene(root).raw.get(root)?.settings : undefined;
  const listed = settings && typeof settings === "object" ? (settings as { preload?: unknown }).preload : undefined;
  for (const p of [...(Array.isArray(listed) ? listed : []), ...extra, ...scriptRefs]) {
    if (typeof p === "string" && isWarmableFile(p)) walkFile(p);
  }
  // What play recorded that the warm-up missed (ADR 0616 §3); items whose files are gone are skipped.
  const recorded = root ? readWarmFile(read(warmFileOf(root))) : null;
  if (recorded) {
    const present = (ref: string) => !ref || ref.startsWith("builtin:") || has(normalizeAssetPath(ref).replace(/#.*$/, ""));
    for (const m of recorded.meshes) if ([m.mesh, m.material, ...(m.materials ?? [])].every(present)) addMesh(m);
    for (const m of recorded.skinned ?? []) if ([m.mesh, m.material, ...(m.materials ?? [])].every(present)) addSkinned(m);
    for (const e of recorded.effects.map(normalizeAssetPath)) if (has(e)) effects.set(e, e);
    worldUI ||= recorded.worldUI;
  }
  return {
    meshes: [...meshes.values()],
    prefabs: [...prefabs],
    effects: [...effects.values()],
    worldUI,
    ...(decals.size ? { decals: [...decals.values()] } : {}),
    ...(skinned.size ? { skinned: [...skinned.values()] } : {}),
    ...(planar ? { planar } : {}),
    ...(recorded?.phases ? { phases: recorded.phases } : {}),
  };
}
