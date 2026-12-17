/**
 * @internal Babylon's material library (ADR 0127): one per Babylon scene, it builds and caches the Babylon
 * materials and textures that `materialResolution.ts` describes, and is the only place that does. The
 * World renderer, the warm-up, particles, tilemaps, UI and the editor's previews (on their own scenes)
 * all ask it: the material for a path or for a MeshRenderer's slots, a texture for a path and use, the
 * variants warm-up draws, and whether anything is still loading.
 *
 * What it builds: material assets as PBR materials (ADR 0043, 0052), shader graphs and shader assets as
 * graph materials (ADR 0047, 0106), script Material copies (ADR 0107), per-renderer override copies
 * (ADR 0049), reflection-probe copies (ADR 0054, 0110), shared slot multi-materials (ADR 0089), unshared
 * copies for particles (ADR 0126), and textures sampled by their import settings (ADR 0040). The policy
 * (which material, which values, when a build is stale) is the neutral module's; this is the adapter.
 *
 * It composes focused parts (ADR 0566), each handed what it needs: the textures (`materialTextures.ts`), the asset
 * builds (`assetMaterials.ts`), what each built material is and how it is copied (`materialCopies.ts`), copies'
 * colour textures (`copyTextures.ts`), script Materials (`scriptMaterials.ts`), a renderer's override and slot copies
 * (`rendererCopies.ts`) and probe copies (`probeCopies.ts`). Here: the slot resolution that picks among them.
 */
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { MultiMaterial } from "@babylonjs/core/Materials/multiMaterial.js";
import type { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { normalizeAssetPath } from "../../scene/assetPath";
import type { MaterialInstancing } from "../../scene/material";
import { DEFAULT_SLOT, materialSlots, type MaterialSlot, type ModelMesh } from "../../scene/models";
import type { GraphValue } from "../../scene/shaderGraph";
import { onceWarner } from "../../core/onceWarnings";
import { Material as EngineMaterial } from "../Material";
import type { MeshRenderer } from "../components";
import { instancingFor, pickSlot, readAsset, slotSources, warmVariantKeywords, type AssetRead, type MaterialWarning, type SlotRequest, type TextureSurface, type TextureUse } from "../materialResolution";
import { AssetMaterials, type SpriteGraph } from "./assetMaterials";
import { CopyTextures } from "./copyTextures";
import type { BabylonGraphMaterial, GraphShared } from "./graphMaterial";
import { MaterialCopies } from "./materialCopies";
import { cloneMaterial } from "./materialClone";
import { MaterialTextures } from "./materialTextures";
import { modelBaseMaterial } from "./modelMaterials";
import { modelSubMeshes } from "./modelVertices";
import { pbr } from "./enginePbr";
import { ProbeCopies } from "./probeCopies";
import type { ProbeHit } from "./probes";
import { RendererCopies } from "./rendererCopies";
import { ScriptMaterials } from "./scriptMaterials";
import { WARM_PREFIX } from "./warmUp";

/** An unshared material and how to free it. */
export interface OwnedMaterial {
  material: BabylonMaterial;
  dispose(): void;
}

export interface MaterialLibraryOptions {
  /** Time, drawing-buffer size and main light for graph materials; the owner updates it each frame. */
  shared?: GraphShared;
  /** A render texture asset's texture (ADR 0109), or null; without it render texture paths fail to load. */
  renderTexture?(path: string): Texture | null;
  /** Whether editor picking is on (thin batches then draw as instances, ADR 0108). */
  editorPicking?(): boolean;
  /** Shows a warning once per key; default `console.warn` once per library. */
  warn?(key: string, message: string): void;
  /** Reads project files; default `Assets`. */
  read?: AssetRead;
  /** Whether assets' shared script Materials apply (ADR 0107); default true. The editor's previews show assets as saved. */
  scriptMaterials?: boolean;
}

/** What a MeshRenderer's model meshes draw this sync. */
export interface MeshMaterials {
  /** The renderer-wide material (slot 0's script instance or `material`, with overrides), or null. */
  material: BabylonMaterial | null;
  /** What a model mesh draws: one material, or a multi-material shared by renderers with the same slots (ADR 0089, 0108). */
  of(src: ModelMesh): BabylonMaterial;
}

/** What renderers of one model and material, with nothing of their own, draw, and what it was worked out from. */
interface PlainEntry {
  /** The sync that last gave it out. */
  sync: number;
  materials: MeshMaterials | null;
  /** The model's slots it was worked out for. */
  slots: readonly MaterialSlot[] | null;
  /** The material assets it read, and the build each gave: while each gives the same, so does it. */
  read: string[];
  built: (BabylonMaterial | null)[];
}

/** Whether two slot lists name the same surfaces (a model loaded again has new ones). */
function sameSlots(a: readonly MaterialSlot[] | null, b: readonly MaterialSlot[]): boolean {
  if (a === b) return true;
  if (!a || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i]!.surface !== b[i]!.surface) return false;
  return true;
}

/** @internal Builds and caches a Babylon scene's materials and textures (ADR 0127). */
export class BabylonMaterialLibrary {
  private defaultMade: PBRMaterial | null = null;
  private readonly warnOnce = onceWarner({ prefix: "[myco] " });
  private readonly textures: MaterialTextures;
  private readonly copies: MaterialCopies;
  private readonly copyTextures: CopyTextures;
  private readonly assets: AssetMaterials;
  private readonly scripts: ScriptMaterials;
  private readonly owners: RendererCopies;
  private readonly probes: ProbeCopies;
  private readonly modelMaterials = new WeakMap<object, BabylonMaterial>();
  private readonly slotMultis = new WeakMap<object, Map<string, MultiMaterial>>();
  /** In a sync: what renderers with nothing of their own draw, by material, then model (ADR 0733). Null between syncs. */
  /**
   * Each entry stamped with the sync that worked it out (`plainSync`; -1 between syncs): kept from sync to sync rather
   * than made or cleared each one, since a cleared Map allocates its table again and a sync runs every frame.
   */
  private readonly plain = new Map<string, Map<string, PlainEntry>>();
  /** The plain entry being worked out: what `material` gives is noted on it. */
  private reading: PlainEntry | null = null;
  /**
   * In a sync: what a renderer with renderer-wide property overrides only draws (its own copy, ADR 0049), kept from sync
   * to sync like a plain entry while its slots, the asset builds it read and its copy hold (W2-A: an animated sign's
   * emission, set every few frames, changes its copy in place; before, the renderer was worked out anew every sync).
   */
  private readonly overridden = new WeakMap<MeshRenderer, PlainEntry>();
  private plainSync = -1;
  private syncs = 0;

  constructor(
    readonly scene: Scene,
    private readonly opts: MaterialLibraryOptions = {},
  ) {
    const warn = (w: MaterialWarning) => this.warn(w);
    this.textures = new MaterialTextures(scene, { renderTexture: opts.renderTexture, warn, renderTextureGone: (image) => this.renderTextureGone(image) });
    this.copies = new MaterialCopies(scene, opts.shared ?? { time: 0, resolution: [1, 1] }, this.textures.graphLoader);
    // Built-in and asset materials draw meshes: their maps read as a 3D surface (ADR 0787).
    this.copyTextures = new CopyTextures(scene, (image) => this.textures.load(image, "color", "surface"));
    this.assets = new AssetMaterials({ scene, read: opts.read ?? readAsset, copies: this.copies, loadTexture: (image, use) => this.textures.load(image, use, "surface"), loadedTexture: (image, use) => this.textures.loaded(image, use, "surface"), loadGraphTexture: this.textures.graphLoader, warn });
    this.scripts = new ScriptMaterials({
      copies: this.copies,
      textures: this.copyTextures,
      asset: (path) => this.assets.get(path),
      resolved: (path) => this.assets.resolved(path),
      rebuild: (path) => this.assets.rebuild(path),
      defaultMaterial: () => this.defaultMaterial,
      warn,
    });
    this.owners = new RendererCopies({ copies: this.copies, textures: this.copyTextures, warn });
    this.probes = new ProbeCopies(this.copies);
  }

  /** What meshes without a material draw: white, lit, half rough (made on first use). */
  get defaultMaterial(): PBRMaterial {
    if (!this.defaultMade) {
      const m = (this.defaultMade = pbr("myco.default", this.scene));
      m.albedoColor = new Color3(1, 1, 1);
      m.metallic = 0;
      m.roughness = 0.5;
    }
    return this.defaultMade;
  }

  // --- Materials ------------------------------------------------------------------------------------

  /**
   * The Babylon material for a material asset (or a shader graph or shader asset named directly), or
   * null (empty, missing, or not a material: warned once). Shared by everything drawing it, with the
   * asset's shared script Material applied in place; rebuilt when it goes stale.
   */
  material(path: string): BabylonMaterial | null {
    const m = this.assets.get(path);
    // The kept project path: normalising `asset:…` again made a string on every call (W2-A).
    const shared = m && path && this.opts.scriptMaterials !== false ? EngineMaterial._sharedIfAny(this.assets.pathOf(path)) : undefined;
    if (m && shared) this.scripts.applyShared(path, m, shared);
    const reading = this.reading;
    if (reading && path) {
      reading.read.push(path);
      reading.built.push(m);
    }
    return m;
  }

  /**
   * Whether every asset a plain entry read still gives the build it gave. Asked once a sync for each: each asset is
   * checked for changes (stale, another shader level) and its shared script Material applied, as drawing it did.
   */
  private stillBuilt(entry: PlainEntry): boolean {
    const { read, built } = entry;
    for (let i = 0; i < read.length; i++) if (this.material(read[i]!) !== built[i]) return false;
    return true;
  }

  /**
   * What each of a MeshRenderer's model meshes draws (ADR 0089, 0107, 0049): a slot with its own
   * `materials[i]` draws it (its script Material's copy, or the asset with shared values); the others draw
   * the renderer-wide material (slot 0's script instance when slot 0 has no entry of its own, with
   * overrides), then the model's import settings, then the model's own material.
   */
  meshMaterials(r: MeshRenderer, slots: readonly MaterialSlot[], variant?: string): MeshMaterials {
    // Renderers of one model and material, with nothing of their own, draw the same: worked out once, and kept from sync
    // to sync while the slots and the asset builds it read hold (CPU pass 3: a steady sync makes nothing).
    if (this.plainSync < 0 || variant) return this.ownMaterials(r, slots, variant);
    if (!r._plainMaterials) return r._plainSlots ? this.overriddenMaterials(r, slots) : this.ownMaterials(r, slots);
    let byModel = this.plain.get(r.material);
    if (!byModel) this.plain.set(r.material, (byModel = new Map()));
    let entry = byModel.get(r.mesh);
    if (!entry) byModel.set(r.mesh, (entry = { sync: -1, materials: null, slots: null, read: [], built: [] }));
    if (entry.sync === this.plainSync || (entry.materials && sameSlots(entry.slots, slots) && this.stillBuilt(entry))) {
      entry.sync = this.plainSync;
      this.owners.release(r); // copies of overrides it had before
      return entry.materials!;
    }
    return this.plainMaterials(r, slots, entry);
  }

  /** {@link meshMaterials} for a renderer with renderer-wide property overrides only: its answer kept while it holds. */
  private overriddenMaterials(r: MeshRenderer, slots: readonly MaterialSlot[]): MeshMaterials {
    let entry = this.overridden.get(r);
    if (!entry) this.overridden.set(r, (entry = { sync: -1, materials: null, slots: null, read: [], built: [] }));
    if (entry.sync === this.plainSync) return entry.materials!;
    // Its copy, given its overrides again when they changed (in place: the same copy), is still what it drew.
    if (entry.materials && sameSlots(entry.slots, slots) && this.stillBuilt(entry) && this.owners.material(r, this.material(r.material)) === entry.materials.material) {
      entry.sync = this.plainSync;
      return entry.materials;
    }
    return this.plainMaterials(r, slots, entry);
  }

  /**
   * A plain entry worked out again. Its own method: the closure it makes would otherwise have `meshMaterials` allocate
   * its context on every call, the kept answers included.
   */
  private plainMaterials(r: MeshRenderer, slots: readonly MaterialSlot[], entry: PlainEntry): MeshMaterials {
    // What it reads through `material` is noted (`reading`), to be asked again each sync (`stillBuilt`).
    entry.read.length = entry.built.length = 0;
    entry.slots = slots;
    this.reading = entry;
    let made: MeshMaterials;
    try {
      made = this.ownMaterials(r, slots);
    } finally {
      this.reading = null;
    }
    const drawn = new Map<ModelMesh, BabylonMaterial>();
    const shared: MeshMaterials = {
      material: made.material,
      of: (src) => {
        let m = drawn.get(src);
        if (!m) drawn.set(src, (m = made.of(src)));
        return m;
      },
    };
    entry.sync = this.plainSync;
    entry.materials = shared;
    return shared;
  }

  private ownMaterials(r: MeshRenderer, slots: readonly MaterialSlot[], variant?: string): MeshMaterials {
    const slot0 = r.materials[0] ? null : r._drawMaterial(0);
    const material = this.owners.material(r, slot0?.isInstance ? this.scripts.instance(slot0) : this.material(r.material));
    const pick = this.slotPicker(r, slots, (slot) => this.slotMaterial(r, slot), material);
    const adjust = this.owners.slotAdjust(r, slots);
    return {
      material,
      of: (src) => modelBaseMaterial(this.scene, this.modelMaterials, src, pick, this.slotMultis, variant, adjust) ?? (adjust ? adjust.material(DEFAULT_SLOT, this.defaultMaterial) : this.defaultMaterial),
    };
  }

  /**
   * What a warm-up mesh's model meshes draw (ADR 0080): slots resolved as {@link meshMaterials} resolves
   * a renderer's, from material assets only (script instances come later), sharing its multi-materials. A multi-material
   * sets its submeshes on `mesh`; without one (asking only which material it is: terrain details following an edited
   * asset, ADR 0761) the caller sets them.
   */
  slotMaterials(w: SlotRequest, sources: readonly ModelMesh[]): (src: ModelMesh, mesh?: Mesh) => BabylonMaterial {
    const material = w.material ? this.material(w.material) : null;
    const pick = this.slotPicker(w, materialSlots(sources), (slot) => this.material(w.materials![slot]!), material);
    return (src, mesh) => {
      const m = modelBaseMaterial(this.scene, this.modelMaterials, src, pick, this.slotMultis) ?? this.defaultMaterial;
      if (m instanceof MultiMaterial && mesh) modelSubMeshes(src, mesh);
      return m;
    };
  }

  /** Start a sync of a World's renderers: script instances not drawn by its end are freed ({@link endSync}). */
  beginSync(): void {
    this.plainSync = ++this.syncs;
    this.assets.beginSync();
    this.scripts.beginSync();
    this.probes.beginSync();
  }

  /** Free the script Material instances and blended probe copies no renderer drew since {@link beginSync}. */
  endSync(): void {
    // Now and then, forget what renderers no longer draw (it holds their materials).
    if ((this.syncs & 255) === 0) this.plain.forEach(this.forgetUndrawn);
    this.plainSync = -1;
    this.assets.endSync();
    this.scripts.endSync();
    this.probes.endSync();
  }

  private readonly forgetUndrawn = (byModel: Map<string, { sync: number }>, material: string): void => {
    byModel.forEach(this.forgetIfUndrawn);
    if (!byModel.size) this.plain.delete(material);
  };

  private readonly forgetIfUndrawn = (e: { sync: number }, mesh: string, byModel: Map<string, unknown>): void => {
    if (e.sync !== this.plainSync) byModel.delete(mesh);
  };

  /** A renderer went: free its override copies. */
  release(r: MeshRenderer): void {
    this.overridden.delete(r);
    this.owners.release(r);
  }

  /**
   * A copy of a built-in material reflecting a probe's map (ADR 0054), one per material, probe and blend
   * (a neighbour's map and the primary's share, ADR 0110), kept for reuse. A blended copy a sync made is
   * freed at the end of the first sync that doesn't draw it, so a mesh moving through a blend zone keeps
   * only the copies drawn now.
   */
  probeCopy(base: PBRMaterial, hit: ProbeHit): PBRMaterial {
    return this.probes.copy(base, hit);
  }

  /**
   * An unshared copy of a material asset, freed by the caller (particles that change it, ADR 0126): a
   * graph's is a new graph material with the asset's properties and keywords (Babylon can't clone graph
   * plugins), others a clone. Null when the asset isn't there.
   */
  copy(path: string, name: string): OwnedMaterial | null {
    const base = this.material(path);
    if (!base) return null;
    const g = this.copies.graphOf(base);
    if (g) {
      const made = this.copies.graphCopy(g, name);
      return { material: made.material, dispose: () => made.dispose() };
    }
    return cloneMaterial(base, name);
  }

  /** Whether a material is a shader graph's or shader asset's (no probe or blend copies). */
  isGraph(m: BabylonMaterial): boolean {
    return !!this.copies.graphOf(m);
  }

  /** Whether a material opts out of the World's fog (ADR 0071), which changes its shader. */
  fogless(m: BabylonMaterial): boolean {
    return this.copies.fogless(m);
  }

  /** How renderers drawing a material asset batch (ADR 0108). */
  instancing(path: string | null, levelsApplied = false): MaterialInstancing {
    return instancingFor(path ? this.assets.resolved(path)?.instancing : undefined, this.opts.editorPicking?.() ?? false, levelsApplied);
  }

  /**
   * The copies warm-up draws a material in beyond its own (ADR 0106): a graph's `"variants": "all"`
   * keyword combinations, sharing its compiled program, so a script's keyword switch finds its variant
   * compiled. Freed by the caller.
   */
  warmVariants(m: BabylonMaterial): OwnedMaterial[] {
    const g = this.copies.graphOf(m);
    if (!g) return [];
    const { variants, warning } = warmVariantKeywords(g.compiled, g.keywords, m.name);
    if (warning) this.warn(warning);
    return variants.map((kw) => {
      const copy = this.copies.graphCopy(g, `${WARM_PREFIX}${m.name}:variant`, g.properties, kw);
      this.copies.inheritFog(m, copy.material);
      return { material: copy.material, dispose: () => copy.dispose() };
    });
  }

  /**
   * @internal A 2D material's sprite shader graph (ADR 0415): the compiled graph and its property and keyword values,
   * when `path` is a material shaded by (or itself is) a graph with a sprite target compiled for WGSL, else null.
   * Resolved again when stale (a graph edit hot-reloads its 2D draws on their next change).
   */
  spriteGraph(path: string): SpriteGraph | null {
    return this.assets.spriteGraph(path);
  }

  /** @internal A new graph material for a 2D draw (ADR 0415): `graph` with property `overrides` (the draw's textures); the caller disposes it. */
  spriteGraphMaterial(name: string, graph: SpriteGraph, overrides: Record<string, GraphValue>): BabylonGraphMaterial {
    return this.copies.graph(name, graph.compiled, { ...graph.properties, ...overrides }, graph.keywords);
  }

  // --- Textures -------------------------------------------------------------------------------------

  /**
   * A texture asset for a use (see {@link TextureUse}) if it has loaded (sampled again if its import settings changed
   * since), else null: it starts loading, and `onReady` runs once with it when it has. A load that fails warns once per
   * path and use (a later call tries again). What 2D draws, decals, lines and the 2D lights ask each frame. `surface`
   * says what reads it, which an `"auto"` wrap follows (ADR 0787): a quad unless said otherwise.
   */
  texture(path: string, use: TextureUse = "color", onReady?: (texture: Texture) => void, surface: TextureSurface = "quad"): Texture | null {
    return this.textures.texture(path, use, onReady, surface);
  }

  /** A texture asset for a use (see {@link TextureUse}), loaded once per path and use. Rejects if it can't be read (a later call tries again). */
  loadTexture(path: string, use: TextureUse = "color", surface: TextureSurface = "quad"): Promise<Texture> {
    return this.textures.load(path, use, surface);
  }

  /**
   * A texture already loaded for a use, sampled again if its import settings changed since (the editor's
   * import settings), or null (none yet: call {@link texture} or {@link loadTexture} to load it).
   */
  loadedTexture(path: string, use: TextureUse = "color", surface: TextureSurface = "quad"): Texture | null {
    return this.textures.loaded(path, use, surface);
  }

  /** Whether textures are still loading (a material's texture changes its shader; a held first frame waits). */
  loading(): boolean {
    return this.textures.loading();
  }

  /** Resolves once nothing is loading (previews draw then); failed loads count as done. */
  settled(): Promise<void> {
    return this.textures.settled();
  }

  /** Free everything it built (its scene's other materials and textures are left alone). */
  dispose(): void {
    this.owners.disposeAll();
    this.scripts.disposeAll();
    this.assets.dispose();
    this.textures.dispose();
    this.defaultMade?.dispose();
    this.defaultMade = null;
  }

  // --- Internals ------------------------------------------------------------------------------------

  private warn(w: MaterialWarning): void {
    if (this.opts.warn) return this.opts.warn(w.key, w.message);
    this.warnOnce(w.key, w.message);
  }

  /**
   * A render texture handed out was replaced (its asset's format changed, ADR 0109): rebuild what sampled it: the
   * material assets that loaded it, and the script instance, renderer and slot copies that set it as a value (made
   * again on their next draw).
   */
  private renderTextureGone(image: string): void {
    const names = (m: BabylonMaterial, graph: BabylonGraphMaterial | undefined) =>
      graph ? Object.values(graph.properties).some((v) => typeof v === "string" && normalizeAssetPath(v) === image) : this.copyTextures.asksFor(m, image);
    this.assets.rebuildUsing(image, names);
    this.owners.dropUsing(names);
    this.scripts.dropUsing(names);
  }

  /** A slot picker for `modelBaseMaterial`: each slot's sources in order, then null (the model's own). */
  private slotPicker(req: SlotRequest, slots: readonly MaterialSlot[], own: (slot: number) => BabylonMaterial | null, renderer: BabylonMaterial | null) {
    const sources = slotSources(req, slots.map((s) => s.surface.name));
    const bySurface = new Map(slots.map((slot, i) => [slot.surface, pickSlot(sources[i], (s) => (s.from === "slot" ? own(s.slot) : s.from === "renderer" ? renderer : this.material(s.path)))]));
    return (surface: MaterialSlot["surface"]) => bySurface.get(surface) ?? null;
  }

  /** What a renderer's slot draws: its script Material instance's copy, or its asset's (with shared values). */
  private slotMaterial(r: MeshRenderer, slot: number): BabylonMaterial | null {
    const m = r._drawMaterial(slot);
    if (m?.isInstance) return this.scripts.instance(m);
    return this.material(r.materials[slot] || r.material);
  }
}
