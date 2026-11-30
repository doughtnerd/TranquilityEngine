/**
 * @internal What the material library knows about each Babylon material it built (ADR 0127, 0566), and how it copies
 * them: which are shader graph materials (ADR 0047, 0106), which opt out of fog (ADR 0071), each one's stamp (bumped when
 * script values change it in place, so copies follow), and copies that keep all three: a graph's copy is a new graph
 * material sharing the compiled program (Babylon can't clone graph plugins), a built-in material's a clone freed with
 * the texture copies Babylon made for it (`cloneMaterial`).
 */
import type { Material as BabylonMaterial } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { GraphValue } from "../../scene/shaderGraph";
import type { KeywordValue } from "../../scene/shaderKeywords";
import type { CompiledShaderGraph } from "../shaderGraph/compile";
import { createGraphMaterial, type BabylonGraphMaterial, type GraphShared, type LoadGraphTexture } from "./graphMaterial";
import { cloneMaterial } from "./materialClone";

/** A copy an owner holds (a script instance, a renderer, a slot): its base, itself, and its graph when it is one. */
export interface HeldCopy {
  base: BabylonMaterial;
  material: BabylonMaterial;
  graph?: BabylonGraphMaterial;
}

/** @internal */
export class MaterialCopies {
  /** Graph materials by their Babylon material, for copies sharing the compiled program. */
  private readonly graphs = new WeakMap<BabylonMaterial, BabylonGraphMaterial>();
  private readonly noFog = new WeakSet<BabylonMaterial>();
  private readonly stamps = new WeakMap<BabylonMaterial, number>();
  /** How to free each clone it made: with the texture copies Babylon's `clone` made for it. */
  private readonly clones = new WeakMap<BabylonMaterial, () => void>();

  constructor(
    private readonly scene: Scene,
    private readonly shared: GraphShared,
    private readonly loadGraphTexture: LoadGraphTexture,
  ) {}

  /** A new graph material, not registered as one (a 2D draw's, a warm-up variant's) unless {@link register}ed. */
  graph(name: string, compiled: CompiledShaderGraph, properties: Record<string, GraphValue>, keywords: Record<string, KeywordValue>, load: LoadGraphTexture = this.loadGraphTexture): BabylonGraphMaterial {
    const made = createGraphMaterial(this.scene, name, compiled, properties, this.shared, load);
    made.setKeywords(keywords);
    return made;
  }

  /** `g` known as a graph from now on (no probe or blend copies; copies of it are graphs). */
  register(g: BabylonGraphMaterial): BabylonGraphMaterial {
    this.graphs.set(g.material, g);
    return g;
  }

  /** A new graph material sharing `g`'s program, with `properties` and a variant of its keywords (ADR 0106); not registered. */
  graphCopy(g: BabylonGraphMaterial, name: string, properties: Record<string, GraphValue> = g.properties, keywords: Record<string, KeywordValue> = g.keywords): BabylonGraphMaterial {
    return this.graph(name, g.compiled, { ...properties }, keywords);
  }

  graphOf(m: BabylonMaterial): BabylonGraphMaterial | undefined {
    return this.graphs.get(m);
  }

  fogless(m: BabylonMaterial): boolean {
    return this.noFog.has(m);
  }

  markFogless(m: BabylonMaterial): void {
    this.noFog.add(m);
  }

  /** `copy` opts out of fog as `base` does. */
  inheritFog(base: BabylonMaterial, copy: BabylonMaterial): void {
    if (this.noFog.has(base)) this.noFog.add(copy);
  }

  stamp(m: BabylonMaterial): number {
    return this.stamps.get(m) ?? 0;
  }

  /** Script values changed `m` in place: copies of it apply their values again. */
  bump(m: BabylonMaterial): void {
    this.stamps.set(m, this.stamp(m) + 1);
  }

  /** A clone of a built-in material keeping its fog opt-out, freed with its texture copies by {@link free}. */
  clone(base: PBRMaterial, name: string): PBRMaterial {
    const made = cloneMaterial(base, name)!; // a PBR material always clones
    this.clones.set(made.material, made.dispose);
    this.inheritFog(base, made.material);
    return made.material;
  }

  /**
   * An owner's own copy of `base`: a registered graph copy with `properties` (the base's by default), or a clone of a
   * built-in material; null for a material that can't be copied.
   */
  hold(base: BabylonMaterial, name: string, properties?: Record<string, GraphValue>): HeldCopy | null {
    const g = this.graphs.get(base);
    if (g) {
      const made = this.register(this.graphCopy(g, name, properties));
      this.inheritFog(base, made.material);
      return { base, material: made.material, graph: made };
    }
    if (base instanceof PBRMaterial) return { base, material: this.clone(base, name) };
    return null;
  }

  /** Free an owner's copy (nothing when it draws its base itself). */
  release(e: HeldCopy): void {
    if (e.graph) e.graph.dispose();
    else if (e.material !== e.base) this.free(e.material);
  }

  /** Free a material: a clone with its texture copies, a graph with its plugin, anything else as Babylon does. */
  free(m: BabylonMaterial): void {
    const g = this.graphs.get(m);
    if (g) return g.dispose();
    const clone = this.clones.get(m);
    this.clones.delete(m);
    if (clone) clone();
    else m.dispose();
  }
}
