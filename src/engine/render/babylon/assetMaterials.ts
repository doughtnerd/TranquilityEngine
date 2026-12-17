/**
 * @internal Material assets' builds (ADR 0127, 0566): each material asset (or shader graph or shader asset named
 * directly) resolved by `materialResolution.ts` and built once, as a graph material (ADR 0047, 0106) or a PBR material
 * whose textures arrive as they load (ADR 0043, 0052), rebuilt when it goes stale; and 2D materials' sprite graphs
 * (ADR 0415), resolved the same way.
 */
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { normalizeAssetPath } from "../../scene/assetPath";
import type { MaterialSettings } from "../../scene/material";
import type { GraphValue } from "../../scene/shaderGraph";
import type { KeywordValue } from "../../scene/shaderKeywords";
import type { CompiledShaderGraph } from "../shaderGraph/compile";
import type { ShaderLevel } from "../../core/graphics";
import { Graphics } from "../Graphics";
import { isStampCurrent, resolveMaterial, type AssetRead, type MaterialStamp, type MaterialWarning, type ResolvedMaterial, type TextureUse } from "../materialResolution";
import type { BabylonGraphMaterial, LoadGraphTexture } from "./graphMaterial";
import type { MaterialCopies } from "./materialCopies";
import { applyBuiltinSettings, builtinParallaxMap, builtinTextureSlots } from "./builtinMaterials";
import { pbr } from "./enginePbr";
import { tiledTexture } from "./liveTextureTransforms";
import { ParallaxMaps, type ParallaxLease } from "./parallax";

/** @internal A 2D material's sprite shader graph (`BabylonMaterialLibrary.spriteGraph`, ADR 0415). */
export interface SpriteGraph {
  compiled: CompiledShaderGraph;
  properties: Record<string, GraphValue>;
  keywords: Record<string, KeywordValue>;
  /** Changes whenever the graph or its values do (what 2D draws key their materials on). */
  key: string;
}

/** What an asset's build is checked and rebuilt against. */
export interface AssetMaterialsDeps {
  readonly scene: Scene;
  readonly read: AssetRead;
  readonly copies: MaterialCopies;
  /** A texture for a built-in material's slot, for a use (`color` unless said). */
  loadTexture(image: string, use?: TextureUse): Promise<Texture>;
  /** The texture `loadTexture` would give, if it has loaded already, else null. */
  loadedTexture(image: string, use?: TextureUse): Texture | null;
  readonly loadGraphTexture: LoadGraphTexture;
  warn(w: MaterialWarning): void;
}

interface AssetEntry {
  resolved: ResolvedMaterial;
  material: BabylonMaterial | null;
  graph?: BabylonGraphMaterial;
  /** Tiled texture copies it owns. */
  owned: Texture[];
  /** Its composed parallax map (ADR 0691 §1), given back when it goes. */
  parallax?: ParallaxLease;
  /** The texture paths it loaded (no `asset:`): a render texture among them replaced means a rebuild (ADR 0109). */
  uses: Set<string>;
  /** A shared Material's texture value was taken back: rebuild next time (ADR 0107). */
  rebuild?: boolean;
  /** The sync it was last found current in (`beginSync`), and at which shader level. */
  checked?: number;
  checkedLevel?: string;
}

/** @internal */
export class AssetMaterials {
  private readonly assets = new Map<string, AssetEntry>();
  /** 2D materials' sprite graphs, by material path. */
  private readonly spriteGraphs = new Map<string, { stamp: MaterialStamp; graph: SpriteGraph | null }>();
  /** Normal maps with a height map in their alpha (ADR 0691 §1), shared by the builds that draw the same pair. */
  private readonly parallaxMaps: ParallaxMaps;

  /** The sync under way (`beginSync`), or -1 between syncs. */
  private sync = -1;
  private syncs = 0;
  /** References as written, to the paths they name: one renderer each asks every frame. */
  private readonly paths = new Map<string, string>();

  constructor(private readonly deps: AssetMaterialsDeps) {
    this.parallaxMaps = new ParallaxMaps(deps.scene);
  }

  /**
   * A World's renderers are being synced: each asset is checked for changes once until `endSync`, not once per renderer
   * drawing it (reading its file and its dependencies again for each of hundreds of renderers, every frame).
   */
  beginSync(): void {
    this.sync = ++this.syncs;
  }

  /** The sync is over: every `get` checks again. */
  endSync(): void {
    this.sync = -1;
  }

  /**
   * A material asset's build, without its shared script Material: rebuilt when stale; null for none. One build per file,
   * however the reference is written (`asset:materials/a.material.json` and `materials/a.material.json` are one):
   * otherwise two renderers of one material drew two copies, and the warm-up warmed one the scene didn't draw.
   */
  /** `ref` as the project path its entry is kept under, remembered (renderers ask for theirs every frame). */
  pathOf(ref: string): string {
    let path = this.paths.get(ref);
    if (path === undefined) this.paths.set(ref, (path = normalizeAssetPath(ref)));
    return path;
  }

  get(ref: string): BabylonMaterial | null {
    if (!ref) return null;
    const path = this.pathOf(ref);
    const level = Graphics.tier.shaderLevel;
    const cached = this.assets.get(path);
    if (cached && !cached.rebuild) {
      if (this.sync >= 0 && cached.checked === this.sync && cached.checkedLevel === level) return cached.material;
      if (isStampCurrent(cached.resolved.stamp, path, level, this.deps.read)) {
        cached.checked = this.sync;
        cached.checkedLevel = level;
        return cached.material;
      }
    }
    return this.build(path, level, cached);
  }

  /**
   * `path` built anew. Apart from `get`: the texture loader's closure here holds the entry, and V8 makes a function's
   * closure context on every call, the kept builds' early returns included (W2-A: about 48 bytes a call).
   */
  private build(path: string, level: ShaderLevel, cached: AssetEntry | undefined): BabylonMaterial | null {
    if (cached) this.disposeEntry(cached);
    const resolved = this.resolve(path, level);
    const entry: AssetEntry = { resolved, material: null, owned: [], uses: new Set() };
    this.assets.set(path, entry);
    if (resolved.kind === "graph" && resolved.compiled!.target === "fog") {
      // ADR 0676: a fog graph is volumetric fog's medium (the Fog's and FogVolumes' `material`), not a surface.
      const message = `${resolved.where}: a fog graph can't shade a surface; drawing with the default material.`;
      this.deps.warn({ key: message, message });
    } else if (resolved.kind === "graph") {
      const load = (p: string, linear: boolean) => {
        entry.uses.add(normalizeAssetPath(p));
        return this.deps.loadGraphTexture(p, linear);
      };
      const graph = this.deps.copies.register(this.deps.copies.graph(`graph:${normalizeAssetPath(resolved.graph!)}`, resolved.compiled!, resolved.properties, resolved.keywords, load));
      entry.graph = graph;
      entry.material = graph.material;
    } else if (resolved.kind === "builtin") {
      entry.material = this.builtin(path, resolved.settings!, entry);
    }
    if (entry.material && !resolved.fog) this.deps.copies.markFogless(entry.material);
    return entry.material;
  }

  /** How the asset at `path` resolved when last built, or null (not built). */
  resolved(path: string): ResolvedMaterial | null {
    return this.assets.get(this.pathOf(path))?.resolved ?? null;
  }

  /** Build `path` afresh next time (its own texture has to load onto a new build, ADR 0107). */
  rebuild(path: string): void {
    const e = this.assets.get(normalizeAssetPath(path));
    if (e) e.rebuild = true;
  }

  /** Rebuild next time every build that loaded `image` or whose material `names` it (a replaced render texture). */
  rebuildUsing(image: string, names: (m: BabylonMaterial, graph: BabylonGraphMaterial | undefined) => boolean): void {
    for (const e of this.assets.values()) if (e.uses.has(image) || (e.material && names(e.material, e.graph))) e.rebuild = true;
  }

  /**
   * A 2D material's sprite shader graph: the compiled graph and its values, when `path` is a material shaded by (or
   * itself is) a graph with a sprite target compiled for WGSL, else null. Resolved again when stale.
   */
  spriteGraph(ref: string): SpriteGraph | null {
    if (!ref) return null;
    const path = normalizeAssetPath(ref);
    const level = Graphics.tier.shaderLevel;
    let cached = this.spriteGraphs.get(path);
    if (!cached || !isStampCurrent(cached.stamp, path, level, this.deps.read)) {
      const resolved = this.resolve(path, level);
      const c = resolved.kind === "graph" ? resolved.compiled : null;
      const graph = c && c.target.startsWith("sprite-") && !c.noWgsl && this.webGPU() ? { compiled: c, properties: resolved.properties, keywords: resolved.keywords, key: `${c.key}|${JSON.stringify(resolved.properties)}|${JSON.stringify(resolved.keywords)}` } : null;
      this.spriteGraphs.set(path, (cached = { stamp: resolved.stamp, graph }));
    }
    return cached.graph;
  }

  dispose(): void {
    for (const e of this.assets.values()) this.disposeEntry(e);
    this.assets.clear();
    this.parallaxMaps.dispose();
  }

  private webGPU(): boolean {
    return this.deps.scene.getEngine().isWebGPU;
  }

  /** `path` resolved for this renderer's shader language and tier, its warnings shown. */
  private resolve(path: string, level: ShaderLevel): ResolvedMaterial {
    const resolved = resolveMaterial(path, { shaderLevel: level, target: this.webGPU() ? "wgsl" : "glsl", read: this.deps.read });
    for (const w of resolved.warnings) this.deps.warn(w);
    return resolved;
  }

  private disposeEntry(e: AssetEntry): void {
    if (e.graph) e.graph.dispose();
    else e.material?.dispose();
    for (const t of e.owned) t.dispose();
    e.parallax?.release();
  }

  /** A lit, unlit or physical material asset as a PBR material; its textures arrive as they load. */
  private builtin(path: string, settings: MaterialSettings, entry: AssetEntry): PBRMaterial {
    const m = pbr(`material:${path}`, this.deps.scene);
    applyBuiltinSettings(m, settings);
    for (const slot of builtinTextureSlots(m, settings)) {
      const image = normalizeAssetPath(slot.image);
      if (!image) continue;
      entry.uses.add(image);
      const put = (shared: Texture): void => {
        const { texture, owned } = tiledTexture(shared, settings.tiling);
        if (owned) entry.owned.push(texture);
        slot.apply(texture);
      };
      // A texture loaded already (for another material, a line's texture) goes on now, not in a promise callback: a
      // copy made right after this (a line's or decal's look, ADR 0492) would otherwise miss it and never draw it.
      const loaded = this.deps.loadedTexture(image, slot.use);
      if (loaded) {
        put(loaded);
        continue;
      }
      this.deps
        .loadTexture(image, slot.use)
        .then((shared) => {
          if (this.assets.get(path) !== entry) return; // replaced meanwhile
          put(shared);
        })
        .catch((err) => console.error(`[myco] failed to load texture "${image}" for ${path}:`, err));
    }
    const parallax = builtinParallaxMap(m, settings);
    if (parallax) {
      // ADR 0691 §1: the normal map (or a flat one) with the height map in its alpha, composed once per pair.
      if (parallax.normal) entry.uses.add(parallax.normal);
      entry.uses.add(parallax.height);
      const load = async () => {
        const [normal, height] = await Promise.all([parallax.normal ? this.deps.loadTexture(parallax.normal) : null, this.deps.loadTexture(parallax.height)]);
        return { normal, height };
      };
      entry.parallax = this.parallaxMaps.acquire(parallax.normal, parallax.height, load, settings.tiling);
      entry.parallax.texture.then((tex) => {
        if (tex && this.assets.get(path) === entry) parallax.apply(tex);
      });
    }
    return m;
  }
}
