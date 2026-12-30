/**
 * @internal The fog graphs volumetric fog runs (ADR 0676): the Fog's `material` and each FogVolume's, read as shader
 * graphs with the Fog target and compiled to KSL (`render/shaderGraph/fogGraph.ts`), joined into one `FogMediaCode` for
 * the froxel media pass (`fog/froxelMedia.ts`), with the values of their properties.
 *
 * A material names its graph (`"shader"` in a `.material.json`) and its property values (`properties`); a field may
 * also name a `.shadergraph.json` itself. Empty, missing, unreadable or not a fog graph: the built-in graph, and a
 * warning once for anything but empty. Compiled graphs are cached by what they were compiled from, so a set is built
 * again only when a material, a graph or the set of graphs changes.
 */
import { Assets, normalizeAssetPath } from "../../scene/Assets";
import { materialGraphOfJson, parseMaterial } from "../../scene/material";
import { isShaderGraphPath, parseShaderGraph, propertyOverride, type GraphValue, type ShaderGraph } from "../../scene/shaderGraph";
import { srgbToLinear } from "../../core/colorSpace";
import { linearColor, hash, type CompiledUniform } from "../shaderGraph/compile";
import { FOG_GRAPH_BUILTIN, FOG_VOLUME_GRAPH_BUILTIN, builtinFogGraph, compileFogGraph, fogHelpersKsl, type CompiledFogGraph } from "../shaderGraph/fogGraph";
import { FOG_GRAPH_MAX, type FogMediaCode } from "../fog/froxelMedia";

/** A uniform the media pass binds for a graph's property: its name, its size in floats, its value now. */
export interface FogGraphUniform {
  readonly name: string;
  readonly size: 1 | 2 | 3 | 4;
  readonly value: Float32Array;
}

/** One set of fog graphs ready for the media pass: the code and the property uniforms with this frame's values. */
export interface FogMedia extends FogMediaCode {
  readonly values: readonly FogGraphUniform[];
}

/** Reads a project file as JSON (undefined when missing); a test passes its own. */
export type FogAssetRead = (path: string) => unknown;

const readJson: FogAssetRead = (p) => {
  try {
    return Assets.has(p) ? Assets.json(p) : undefined;
  } catch {
    return undefined;
  }
};

/** A material field resolved: the graph (its JSON identity for the cache), where it came from, the property values. */
interface ResolvedFogGraph {
  key: string;
  graph: ShaderGraph;
  properties: Record<string, GraphValue>;
}

const SIZE: Record<CompiledUniform["type"], 1 | 2 | 3 | 4> = { float: 1, vec2: 2, vec3: 3, vec4: 4, sampler2D: 1 };

/** Builds and caches the World's sets of fog graphs (one per fog feature). */
export class FogMediaBuilder {
  /** Each fog material's graph and properties, by its JSON: resolved every frame, read once. */
  private readonly materials = new WeakMap<object, { graph: string; properties: Record<string, GraphValue> }>();
  private readonly parsed = new WeakMap<object, { graph: ShaderGraph | null; hash: string }>();
  private readonly compiled = new Map<string, CompiledFogGraph>();
  private set: { key: string; media: FogMedia; slots: CompiledFogGraph[] } | null = null;
  /** The built-in graphs, parsed once (they never change): a Fog without a material read one every frame. */
  private readonly builtins = new Map<string, ResolvedFogGraph>();

  constructor(
    private readonly warnOnce: (key: string, message: string) => void,
    private readonly read: FogAssetRead = readJson,
  ) {}

  /**
   * The set for the Fog's `fogMaterial` and the fog volumes' `volumeMaterials` (each volume's index into the set's
   * volume graphs is written to `indices`), with property values filled in.
   */
  build(fogMaterial: string, volumeMaterials: readonly string[], indices: number[]): FogMedia {
    const global = this.resolve(fogMaterial, FOG_GRAPH_BUILTIN, "Fog");
    const volumes: ResolvedFogGraph[] = [];
    indices.length = 0;
    for (const m of volumeMaterials) {
      const r = this.resolve(m, FOG_VOLUME_GRAPH_BUILTIN, "FogVolume");
      let k = volumes.findIndex((v) => v.key === r.key && sameValues(v.properties, r.properties));
      if (k < 0) {
        if (volumes.length < FOG_GRAPH_MAX) {
          volumes.push(r);
          k = volumes.length - 1;
        } else {
          this.warnOnce(`fogGraphMax|${m}`, `More than ${FOG_GRAPH_MAX} different fog graphs in view: the fog volume material "${normalizeAssetPath(m)}" draws as the first one (ADR 0676).`);
          k = 0;
        }
      }
      indices.push(k);
    }
    if (volumes.length === 0) volumes.push(this.resolve("", FOG_VOLUME_GRAPH_BUILTIN, "FogVolume"));
    const parts = [global, ...volumes];
    const names = ["mycoFogG", ...volumes.map((_, k) => `mycoFogV${k}`)];
    const slots = parts.map((r, i) => this.compile(r, names[i]!));
    const key = hash(slots.map((c) => c.key).join("|"));
    let set = this.set;
    if (!set || set.key !== key) {
      const helpers = new Set<string>();
      for (const c of slots) for (const h of c.helperNames) helpers.add(h);
      const code = [fogHelpersKsl(helpers), ...slots.map((c) => c.code)].join("\n");
      const values = slots.flatMap((c) => c.uniforms.filter((u) => u.type !== "sampler2D").map((u): FogGraphUniform => ({ name: u.name, size: SIZE[u.type], value: new Float32Array(SIZE[u.type]) })));
      const media: FogMedia = {
        key,
        code,
        global: { fn: slots[0]!.fn, emission: slots[0]!.emission },
        volumes: slots.slice(1).map((c) => ({ fn: c.fn, emission: c.emission })),
        uniforms: values.map((u) => u.name),
        values,
      };
      set = this.set = { key, media, slots };
    }
    // This frame's property values: the material's, else the graph's default.
    let i = 0;
    for (let s = 0; s < set.slots.length; s++) {
      const props = parts[s]!.properties;
      for (const u of set.slots[s]!.uniforms) {
        if (u.type === "sampler2D") continue;
        set.media.values[i++]!.value.set(uniformNumbers(u, props));
      }
    }
    return set.media;
  }

  private compile(r: ResolvedFogGraph, name: string): CompiledFogGraph {
    const id = `${r.key}|${name}`;
    let c = this.compiled.get(id);
    if (!c) {
      c = compileFogGraph(r.graph, name);
      for (const p of c.problems) this.warnOnce(`fogGraph|${r.key}|${p}`, `Fog graph ${r.key}: ${p}`);
      this.compiled.set(id, c);
    }
    return c;
  }

  private builtin(ref: string): ResolvedFogGraph {
    let r = this.builtins.get(ref);
    if (!r) this.builtins.set(ref, (r = { key: ref, graph: builtinFogGraph(ref)!, properties: {} }));
    return r;
  }

  /** A material field's graph and property values; the built-in graph for empty or bad. */
  private resolve(material: string, builtin: string, component: string): ResolvedFogGraph {
    const fallback = (): ResolvedFogGraph => this.builtin(builtin);
    const path = material.trim();
    if (!path || path === builtin) return fallback();
    const at = normalizeAssetPath(path);
    const warn = (why: string) => {
      this.warnOnce(`fogMaterial|${path}|${why}`, `${component} material "${at}" ${why}; drawing the built-in fog graph (ADR 0676).`);
      return fallback();
    };
    const raw = this.read(path);
    if (raw === undefined) return warn("isn't in the project");
    let graphPath = path;
    let properties: Record<string, GraphValue> = {};
    if (!isShaderGraphPath(path)) {
      let known = typeof raw === "object" && raw !== null ? this.materials.get(raw) : undefined;
      if (!known) {
        const graph = materialGraphOfJson(raw);
        if (!graph) return warn("isn't a shader graph material");
        try {
          known = { graph, properties: parseMaterial(raw).settings.properties };
        } catch {
          return warn("couldn't be read");
        }
        this.materials.set(raw as object, known);
      }
      graphPath = known.graph;
      properties = known.properties;
    }
    const graphRaw = isShaderGraphPath(path) ? raw : this.read(graphPath);
    if (typeof graphRaw !== "object" || graphRaw === null) return warn(`names the shader graph "${normalizeAssetPath(graphPath)}", which isn't in the project`);
    let entry = this.parsed.get(graphRaw);
    if (!entry) {
      let graph: ShaderGraph | null;
      try {
        graph = parseShaderGraph(graphRaw).graph;
      } catch {
        graph = null;
      }
      entry = { graph, hash: hash(JSON.stringify(graphRaw)) };
      this.parsed.set(graphRaw, entry);
    }
    const graph = entry.graph;
    if (!graph) return warn("has a shader graph that couldn't be read");
    if (graph.target !== "fog") return warn(`has a "${graph.target}" shader graph, not a Fog one`);
    return { key: `${normalizeAssetPath(graphPath)}#${entry.hash}`, graph, properties };
  }
}

function sameValues(a: Record<string, GraphValue>, b: Record<string, GraphValue>): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** A property's value as numbers (linear for colours): the material's if it suits the type, else the graph's default (as `graphMaterial.ts` does). */
function uniformNumbers(u: CompiledUniform, overrides: Record<string, GraphValue>): number[] {
  const n = SIZE[u.type];
  const own = u.property && u.propertyType ? propertyOverride(u.propertyType, overrides[u.property]) : null;
  if (u.propertyType === "color" && Array.isArray(own)) return [srgbToLinear(own[0]!), srgbToLinear(own[1]!), srgbToLinear(own[2]!), own[3] ?? 1].slice(0, n);
  const v: GraphValue = own ?? u.value;
  if (u.propertyType === "color") return linearColor(String(v)).slice(0, n);
  if (u.type === "float") return [typeof v === "number" ? v : 0];
  const a = Array.isArray(v) ? v : [];
  return Array.from({ length: n }, (_, k) => (typeof a[k] === "number" ? (a[k] as number) : 0));
}
