/**
 * @internal Shader graphs and shader assets on the core frame (CM3 task D6; `docs/design/0827-render-core/layouts.md`
 * section 15): the {@link MaterialResolver} that claims every material of kind `graph`. It compiles the file in the
 * core's dialect (`shaderGraph/coreWgsl.ts`), places it in the templates' slots (`graphPlacement.ts`), registers it
 * with the core of each row it writes (`shaderRegistry.ts`) and fills the row: the shader's id, its keywords' bits,
 * the property values' block, its textures and their samplers.
 *
 * **Identity.** A shader's id is its content's: a hash of the code, its values' names and types, the keywords and the
 * shading model. Two files that compile to the same code share one, a graph compiled again to the same code keeps its
 * own, and an id is the same from session to session. There is no call that takes a shader out of a core (its 256 are
 * for its life).
 *
 * **Values.** A material's numbers (at most 1,024 bytes) are registered with its shader and written from byte 0 of its
 * row's block (`MaterialColumns.blockNumbers`), which the material rows keep on the core's device and share with the
 * plugins laid over the material. A row whose block the core has no buffer for draws the default surface until it has.
 *
 * **When it compiles.** At the first row of a file, and again when the file, one it depends on or (for a graph with a
 * Quality Branch) the shader level changed; {@link MaterialResolver.version} then moves, as it does when an image's
 * import settings did. A steady frame compares two values.
 *
 * **What cannot be drawn** is said once a file, by name: problems the compiler found, outputs the frame has no point
 * for yet, and files it cannot draw at all, whose materials draw the default surface and whose decals
 * (`decalGraphs.ts`) draw nothing.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import { srgbToLinear } from "../../../core/colorSpace";
import type { ShaderLevel } from "../../../core/graphics";
import { fnv1a } from "../../../core/hash";
import { Color } from "../../../core/math";
import { onceWarner } from "../../../core/onceWarnings";
import { Assets } from "../../../scene/Assets";
import { normalizeAssetPath } from "../../../scene/assetPath";
import type { MaterialSettings } from "../../../scene/material";
import type { SurfaceInfo } from "../../../scene/models";
import { isShaderAssetPath } from "../../../scene/shaderAsset";
import { propertyOverride, propertySize, type GraphPropertyType } from "../../../scene/shaderGraph";
import { allKeywordDefines, keywordDefines, resolveKeywords } from "../../../scene/shaderKeywords";
import { SHADING_MODELS } from "../../feature/slots";
import { GEOMETRY_FLAG_RECEIVES_DECALS } from "../../geometryFlags";
import { Graphics } from "../../Graphics";
import type { Material } from "../../Material";
import { compileMaterialShader, readAsset } from "../../materialResolution";
import type { MaterialPropertyValue } from "../../meshRenderer";
import type { Surface } from "../../renderQueue";
import type { CompiledShaderGraph, CompiledUniform } from "../../shaderGraph/compile";
import { CORE_DIALECT, CORE_TEXTURE_FIRST, CORE_VALUES_OWNER, coreValueLayout, type CoreValue } from "../../shaderGraph/coreWgsl";
import { linearColor } from "../../shaderGraph/graphWalk";
import { fixedRule, resolveSurface } from "../../surfaceRules";
import { MATERIAL_FLAGS, MATERIAL_SAMPLER_BITS, MATERIAL_SURFACE_CUTOUT, MATERIAL_SURFACE_OPAQUE, MATERIAL_SURFACE_TRANSPARENT, SURFACE_FLAGS } from "../abi";
import type { CoreHost } from "../CoreHost";
import { placeGraph, type PlacedGraph } from "./graphPlacement";
import type { RowWriterFactory } from "./hooks";
import { registerMaterialResolver, type MaterialColumns, type MaterialResolver, type MaterialResolverTextures, type MaterialRowState, type MaterialSource } from "./materialResolvers";
import { mainLightOf } from "./mainLight";
import { fileColor } from "./materialValues";
import { RowImages } from "./rowImages";
import { oldNameSites } from "./shaderAssetNames";
import { FIRST_SHADER_ID, shaderRegistry } from "./shaderRegistry";

// --- A graph file, compiled and placed --------------------------------------------------------------------------------

interface Texture {
  readonly uniform: CompiledUniform;
  readonly slot: number;
}

interface Build {
  /** The file as read, the files it depends on as read, and the shader level it compiled for (undefined: any). */
  readonly raw: unknown;
  readonly deps: readonly (readonly [string, unknown])[];
  readonly level: ShaderLevel | undefined;
  /** Null: it cannot be drawn, and its materials draw the default surface. */
  readonly drawn: Drawn | null;
}

interface Drawn {
  readonly compiled: CompiledShaderGraph;
  readonly placed: PlacedGraph;
  readonly surface: Surface;
  /** The defines its keywords can set, in the order of their bits. */
  readonly keywords: readonly string[];
  readonly id: number;
  /** The id as text (it is past the small integers, so a map's look-up by the number allocates). */
  readonly key: string;
  readonly values: readonly CoreValue[];
  readonly valueBytes: number;
  readonly textures: readonly Texture[];
  /** What the keywords each material drawn with it chose come to, by the file's own list of them. */
  readonly chosen: WeakMap<Keywords, Chosen>;
  /** The same with a script Material's keywords over the file's: for the file's list and the Material's `_keywordsVersion` they were made from. */
  readonly scripted: WeakMap<Material, { readonly chosen: Keywords; readonly version: number; readonly made: Chosen }>;
}

/** A material's keywords as a shader has them. */
interface Chosen {
  /** Their bits (`MaterialColumns.keywords`). */
  readonly bits: Uint32Array;
  /** The shader's code cannot be drawn with them ({@link PlacedGraph.faultWith}): the material draws the default surface. */
  readonly fault: boolean;
}

/** A material file's `keywords`: the same object until the file is read anew. */
type Keywords = MaterialSettings["keywords"];
const NO_KEYWORDS: Keywords = {};

/** An id for `content`, the same in every session: 32 bits of hash over the ids a registered shader may have. */
function shaderId(content: string): number {
  return FIRST_SHADER_ID + (fnv1a(content) % (0x1_0000_0000 - FIRST_SHADER_ID));
}

/** The surface a graph or shader asset draws as, whatever a renderer sets (`babylon/graphMaterial.ts`, `applyGraphSurface`). */
function surfaceOfGraph(c: CompiledShaderGraph): Surface {
  const f = c.fragment;
  // Hair is cut out whatever its surface says, and so is an opaque graph that clips.
  const kind = c.target === "hair" || (c.surface === "opaque" && f.alphaClip) ? "cutout" : c.surface;
  const rule = fixedRule(kind, c.blendMode, c.depthPrepass, c.renderPriority, c.backThenFront ?? false, c.reactive);
  return resolveSurface(rule, { alpha: 1, glass: !!f.physical?.transmission, transmissive: !!f.refraction });
}

function drawnOf(compiled: CompiledShaderGraph, placed: PlacedGraph): Drawn {
  const keywords = allKeywordDefines(compiled.keywords);
  const id = shaderId(JSON.stringify([placed.model, keywords, placed.uniforms, placed.code]));
  const { values, bytes } = coreValueLayout(compiled.uniforms);
  const textures = compiled.uniforms.filter((u) => u.type === "sampler2D").map((uniform, i) => ({ uniform, slot: CORE_TEXTURE_FIRST + i }));
  return { compiled, placed, surface: surfaceOfGraph(compiled), keywords, id, key: id.toString(16), values, valueBytes: bytes, textures, chosen: new WeakMap(), scripted: new WeakMap() };
}

// --- Values -----------------------------------------------------------------------------------------------------------

type Values = MaterialSource["values"];
/** The script colour being written, sRGB. */
const COLOR = new Float64Array(4);

/**
 * The numbers of `v` as a property of `type` takes them (a colour linear) into `out` at `at`; false, with nothing
 * written, when `v` does not suit it (`propertyOverride`'s rule, for a script's colours and vectors too).
 */
function writeOverride(type: GraphPropertyType, v: MaterialPropertyValue, out: Float32Array, at: number): boolean {
  if (type === "texture") return false;
  if (typeof v === "number") {
    // (finite, asked by a subtraction: `Number.isFinite` boxes what it is given)
    if (type !== "float" || v - v !== 0) return false;
    out[at] = v;
    return true;
  }
  const color = type === "color";
  if (typeof v === "string") {
    const c = color ? hexColor(v) : null;
    if (c === null) return false;
    for (let i = 0; i < 4; i++) out[at + i] = c[i]!;
    return true;
  }
  if (v instanceof Color) {
    if (!color) return false;
    fileColor(v, COLOR);
    for (let i = 0; i < 3; i++) out[at + i] = srgbToLinear(COLOR[i]!);
    out[at + 3] = COLOR[3]!;
    return true;
  }
  if (type === "float") return false;
  if (Array.isArray(v)) {
    const list = v as readonly number[];
    if (list.length !== propertySize(type) && !(color && list.length === 3)) return false;
    for (let i = 0; i < list.length; i++) {
      const x: unknown = list[i];
      if (typeof x !== "number" || x - x !== 0) return false;
    }
    for (let i = 0; i < list.length; i++) out[at + i] = color && i < 3 ? srgbToLinear(list[i]!) : list[i]!;
    if (color && list.length === 3) out[at + 3] = 1;
    return true;
  }
  const { x, y, z } = v as { x: number; y: number; z?: number };
  if (z === undefined) {
    if (type !== "vector2" || x - x !== 0 || y - y !== 0) return false;
    out[at] = x;
    out[at + 1] = y;
    return true;
  }
  if ((type !== "vector3" && !color) || x - x !== 0 || y - y !== 0 || z - z !== 0) return false;
  out[at] = color ? srgbToLinear(x) : x;
  out[at + 1] = color ? srgbToLinear(y) : y;
  out[at + 2] = color ? srgbToLinear(z) : z;
  if (color) out[at + 3] = 1;
  return true;
}

/** Hex colours read before, linear (null: not one): a graph's defaults and a file's values, read again at every rewrite of a row. */
const hexColors = new Map<string, readonly number[] | null>();
const HEX_COLORS_MOST = 4096;

function hexColor(hex: string): readonly number[] | null {
  let c = hexColors.get(hex);
  if (c === undefined) {
    if (hexColors.size >= HEX_COLORS_MOST) hexColors.clear();
    hexColors.set(hex, (c = propertyOverride("color", hex) === null ? null : linearColor(hex)));
  }
  return c;
}

/** A property's numbers (colours linear) into `out` at `at`: the material's value when it suits the property's type, else the graph's default. */
function writeNumbers(u: CompiledUniform, values: Values, size: number, out: Float32Array, at: number): void {
  const own = u.property && u.propertyType ? values?.[u.property] : undefined;
  if (own !== undefined && writeOverride(u.propertyType!, own, out, at)) return;
  const v = u.value, list = Array.isArray(v);
  if (u.propertyType === "color") {
    if (list) {
      for (let i = 0; i < 3; i++) out[at + i] = srgbToLinear(v[i]!);
      out[at + 3] = v.length > 3 ? v[3]! : 1;
    } else {
      const hex = String(v), c = hexColor(hex) ?? linearColor(hex);
      for (let i = 0; i < 4; i++) out[at + i] = c[i]!;
    }
    return;
  }
  for (let i = 0; i < size; i++) out[at + i] = 0;
  if (list) for (let i = 0; i < size && i < v.length; i++) out[at + i] = v[i]!;
  else if (typeof v === "number") out[at] = v;
}

/** The image a texture property reads ("": white, as a texture its draw gives, `@sprite`, reads until D16). */
function imageOf(u: CompiledUniform, values: Values): string {
  const own = u.property ? values?.[u.property] : undefined;
  const v = typeof own === "string" ? own : u.value;
  return typeof v === "string" && !v.startsWith("@") ? normalizeAssetPath(v) : "";
}

// --- The resolver -----------------------------------------------------------------------------------------------------

class GraphShaders implements MaterialResolver {
  readonly name = "shader graphs (D6)";
  private moves = 0;
  private assets = -1;
  private level: ShaderLevel | undefined;
  private readonly builds = new Map<string, Build>();
  private readonly images = new RowImages();
  /** Whether each core took each shader, by {@link Drawn.key}. Asked once: a refusal is said by the registry. */
  private readonly cores = new WeakMap<CoreHost, Map<string, boolean>>();
  private warn = onceWarner({ prefix: "[myco] " });

  /** Moves when a file, a dependency, the shader level or an image's import settings changed what it answers. */
  get version(): number {
    const assets = Assets._version, level = Graphics.tier.shaderLevel;
    if (assets === this.assets && level === this.level) return this.moves;
    this.assets = assets;
    this.level = level;
    let moved = false;
    for (const [path, build] of this.builds) {
      if (this.current(path, build)) continue;
      this.builds.delete(path);
      moved = true;
    }
    if (this.images.changed()) moved = true;
    if (moved) this.moves++;
    return this.moves;
  }

  claims(source: MaterialSource): boolean {
    return source.kind === "graph";
  }

  rowState(source: MaterialSource, _surface: SurfaceInfo, out: MaterialRowState): void {
    const drawn = this.build(source.graph!).drawn;
    if (!drawn || this.keywords(drawn, source).fault) return;
    const { surface, compiled } = drawn;
    const blended = surface.kind === "transparent", prepass = blended && surface.depthPrepass;
    out.kind = blended ? MATERIAL_SURFACE_TRANSPARENT : surface.kind === "cutout" ? MATERIAL_SURFACE_CUTOUT : MATERIAL_SURFACE_OPAQUE;
    out.flags =
      (compiled.doubleSided || (blended && surface.backThenFront) ? MATERIAL_FLAGS.DOUBLE_SIDED : 0) | (prepass ? MATERIAL_FLAGS.DEPTH_PREPASS : 0) | (!blended || prepass ? MATERIAL_FLAGS.CASTS : 0);
    // The shader answers the threshold itself (`alphaTestCutoff`); this is what a pass without its code tests at.
    out.alphaCutoff = surface.kind === "cutout" || prepass ? 0.5 : 0;
  }

  write(source: MaterialSource, _surface: SurfaceInfo, out: MaterialColumns, textures: MaterialResolverTextures, host: CoreHost): boolean {
    this.plain(out);
    const drawn = this.build(source.graph!).drawn;
    if (!drawn) return false;
    const { bits, fault } = this.keywords(drawn, source);
    if (fault) return false;
    if (!this.registered(drawn, source.graph!, host)) return false;
    for (let i = 0; i < drawn.values.length; i++) {
      const { uniform, offset, size } = drawn.values[i]!;
      writeNumbers(uniform, source.values, size, out.blockNumbers, offset / 4);
    }
    out.blockBytes = drawn.valueBytes;
    if (drawn.placed.mainLight) {
      // two vec3f after the properties, each on 16 bytes (`CORE_MAIN_LIGHT`)
      const light = mainLightOf(host).values, at = drawn.valueBytes / 4;
      for (let i = 0; i < 3; i++) {
        out.blockNumbers[at + i] = light[i]!;
        out.blockNumbers[at + 4 + i] = light[i + 3]!;
      }
      out.blockBytes += 32;
      out.mainLight = true;
    }
    out.shader = drawn.id;
    out.shadingModel = SHADING_MODELS.indexOf(drawn.placed.model);
    if (drawn.placed.vertexColor) out.surfaceFlags |= SURFACE_FLAGS.VERTEX_COLOR;
    const blended = drawn.surface.kind === "transparent";
    if (blended && drawn.surface.depthPrepass) out.surfaceFlags |= SURFACE_FLAGS.DEPTH_PREPASS_TRANSPARENT;
    out.geometryFlags = blended ? 0 : GEOMETRY_FLAG_RECEIVES_DECALS;
    out.reactive = drawn.surface.reactive;
    out.keywords[0] = bits[0]!;
    out.keywords[1] = bits[1]!;
    return this.textures(drawn, source.values, out, textures);
  }

  /** What the keywords of the material `source` come to, the file's with its script Material's over them. */
  private keywords(drawn: Drawn, source: MaterialSource): Chosen {
    const chosen = source.settings?.keywords ?? NO_KEYWORDS, script = source.material;
    return script && script._keywords.size !== 0 ? this.scripted(drawn, chosen, script, source.path) : (drawn.chosen.get(chosen) ?? this.chosen(drawn, chosen, source.path));
  }

  /** What `chosen`, a material's keywords, come to, kept with `drawn`; what of them the shader has not, or cannot be drawn with, is said. */
  private chosen(drawn: Drawn, chosen: Keywords, path: string): Chosen {
    const bits = new Uint32Array(2), where = normalizeAssetPath(path);
    resolveKeywords(drawn.compiled.keywords, chosen, (m) => this.warn(`${path}|${m}`, `${where}: ${m}`));
    const on = keywordDefines(drawn.compiled.keywords, chosen);
    for (const keyword of on) {
      const bit = drawn.keywords.indexOf(keyword);
      bits[bit >> 5]! |= 1 << (bit & 31);
    }
    const why = drawn.placed.faultWith(new Set(on));
    if (why !== null) this.warn(`${path}|${why}`, `${where}: ${why}. With these keywords a material draws the default surface, a decal nothing.`);
    const made: Chosen = { bits, fault: why !== null };
    drawn.chosen.set(chosen, made);
    return made;
  }

  /** The same with a script Material's keywords over the file's, made again when either's changed (a value of the Material's is no such change). */
  private scripted(drawn: Drawn, chosen: Keywords, script: Material, path: string): Chosen {
    const kept = drawn.scripted.get(script);
    if (kept !== undefined && kept.chosen === chosen && kept.version === script._keywordsVersion) return kept.made;
    const made = this.chosen(drawn, { ...chosen, ...Object.fromEntries(script._keywords) }, path);
    drawn.scripted.set(script, { chosen, version: script._keywordsVersion, made });
    return made;
  }

  /** The surface the graph's code starts from: white, rough, with nothing of the default material's or the slot's. */
  private plain(out: MaterialColumns): void {
    const base = out.baseColor as Float32Array, uv = out.uvTransform as Float32Array;
    base.fill(1);
    (out.emissive as Float32Array).fill(0);
    out.metallic = 0;
    out.roughness = 1;
    out.normalScale = 1;
    out.f0Factor = 1;
    out.uvRotation = 0;
    uv[0] = uv[1] = 1;
    uv[2] = uv[3] = 0;
    out.baseColorTexture = out.normalTexture = out.metalRoughTexture = out.emissiveTexture = 0;
    out.sampler = 0;
    out.surfaceFlags = SURFACE_FLAGS.CORE_COMPOSES;
  }

  private textures(drawn: Drawn, values: Values, out: MaterialColumns, textures: MaterialResolverTextures): boolean {
    let waiting = false, samplers = 0;
    for (const { uniform, slot } of drawn.textures) {
      const image = imageOf(uniform, values);
      if (image === "") continue; // the core binds white
      if (textures.take(slot, image, uniform.linear ? "data" : "color") === 0) waiting = true;
      samplers |= this.images.sampler(image) << ((slot - CORE_TEXTURE_FIRST) * MATERIAL_SAMPLER_BITS);
    }
    out.textureSamplers = samplers >>> 0;
    return waiting;
  }

  private registered(drawn: Drawn, graph: string, host: CoreHost): boolean {
    let core = this.cores.get(host);
    if (core === undefined) this.cores.set(host, (core = new Map()));
    return core.get(drawn.key) ?? this.register(drawn, graph, core, host);
  }

  /** (A function of its own: one with a closure in it allocates whenever it is entered.) */
  private register(drawn: Drawn, graph: string, core: Map<string, boolean>, host: CoreHost): boolean {
    const name = normalizeAssetPath(graph);
    const code = drawn.placed.code.map((c) => ({ ...c, source: name }));
    const taken = shaderRegistry(host).registerShader({ id: drawn.id, name, owner: CORE_VALUES_OWNER, model: drawn.placed.model, keywords: drawn.keywords, uniforms: drawn.placed.uniforms, code });
    core.set(drawn.key, taken);
    return taken;
  }

  private current(path: string, build: Build): boolean {
    return readAsset(path) === build.raw && (build.level === undefined || build.level === this.level) && build.deps.every(([dep, value]) => readAsset(dep) === value);
  }

  private build(path: string): Build {
    let build = this.builds.get(path);
    if (!build) this.builds.set(path, (build = this.compile(path)));
    return build;
  }

  private compile(path: string): Build {
    const raw = readAsset(path), where = normalizeAssetPath(path), shaderAsset = isShaderAssetPath(path);
    const level = Graphics.tier.shaderLevel;
    const none = (deps: Build["deps"], message: string): Build => {
      this.warn(`${where}|${message}`, `${where}: ${message}. Its materials draw the default surface, its decals nothing.`);
      return { raw, deps, level: undefined, drawn: null };
    };
    if (raw === undefined) return none([], `${shaderAsset ? "the shader" : "the shader graph"} isn't in the project`);
    let compiled: CompiledShaderGraph;
    try {
      const made = compileMaterialShader(raw, where, shaderAsset, { shaderLevel: level, target: "wgsl", dialect: CORE_DIALECT });
      for (const w of made.warnings) this.warn(w.key, w.message);
      compiled = made.compiled;
    } catch (err) {
      return none([], (err as Error).message.replace(/\.$/, ""));
    }
    const deps = compiled.dependencies.map((p) => [p, readAsset(p)] as const);
    const sites = oldNameSites(raw, where, shaderAsset, compiled.dependencies, readAsset);
    const placed = placeGraph(compiled, sites);
    if (placed.fault !== null) return none(deps, placed.fault);
    // The documented shared uniforms (`uniforms.uMycoTime`, `uniforms.uMycoResolution`) are the names a project is told
    // to write and there is no other to write yet (ruling R142): rewritten, and nothing said. Babylon's own are said.
    for (const { name, at, rewritten } of sites) if (rewritten && !name.startsWith("uniforms.")) this.warn(`${name}|${at}`, `${at}: "${name}", a name of the Babylon renderer's shaders, was rewritten for the render core's frame.`);
    if (placed.refused.length !== 0) {
      const what = placed.refused.join("; ");
      this.warn(`${where}|${what}`, `${where}: the render core's frame does not draw ${what} yet; the rest of it is drawn.`);
    }
    return { raw, deps, level: compiled.usesShaderLevel ? level : undefined, drawn: drawnOf(compiled, placed) };
  }
}

const resolver = new GraphShaders();
/** The surfaces that draw with it, and its registration while there is one. */
let surfaces = 0;
let remove: (() => void) | null = null;

/**
 * The frame part that brings the resolver: registered with the first surface that starts and taken out with the last.
 * It writes no row of its own.
 */
export const graphShaders: RowWriterFactory = () => {
  if (surfaces++ === 0) remove = registerMaterialResolver(resolver);
  let live = true;
  return {
    sync() {},
    dispose() {
      if (!live) return;
      live = false;
      if (--surfaces !== 0) return;
      remove?.();
      remove = null;
    },
  };
};
