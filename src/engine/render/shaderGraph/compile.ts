/**
 * The shader graph compiler (ADR 0047): a graph becomes WGSL chunks that the render backend splices
 * into Babylon.js's PBR material (ADR 0075; the conventions are in `wgsl.ts`). WGSL is the only
 * output since the three.js backend went (ADR 0081). Pure TypeScript with no Babylon.js, so it runs
 * in tests and in the editor without a GPU.
 *
 * The graph walk (typing, locals in dependency order, problems) is `graphWalk.ts`'s, shared with fog
 * graphs (ADR 0676), which compile to KSL in `fogGraph.ts`; a fog graph compiled here has no surface,
 * only its problems, types and KSL listing.
 */
import type { ShaderLevel } from "../../core/graphics";
import { keywordConstantsWgsl, type ShaderKeyword } from "../../scene/shaderKeywords";
import { DEFAULT_CUTOUT_CLIP, OUTPUT_NODE_TYPE, portRef, splitPortRef, type ShaderGraph } from "../../scene/shaderGraph";
import { defaultSurfaceAuthoring, writeSurfaceAuthoring, type SurfaceBlendMode } from "../../scene/surfaceSettings";
import { OUTPUT_INPUTS, nodePorts, outputPorts, type ValueType } from "./nodes";
import { HELPERS_WGSL, type HelperName } from "./wgslHelpers";
import { BUILTINS_WGSL, FACE_NORMAL_WGSL, FRAME_VALUES_WGSL, isFrameValue, sampleWgsl, textureDeclarationsWgsl, usedVaryings, varyingDeclarationsWgsl, varyingsWgsl, wgslType } from "./wgsl";
import { convertIn, hash, ident, walkShaderGraph, type CompiledUniform, type GraphLanguage, type WalkStage } from "./graphWalk";
import type { SurfaceDialect } from "./surfaceDialect";
import { compileFogGraph, fogHelpersKsl } from "./fogGraph";
import { deepEqual } from "../../core/deepEqual";
import { srgbToLinear } from "../../core/colorSpace";
import { diffusionProfileFile } from "../diffusionProfiles";

export { hash, linearColor, PROPERTY_UNIFORM, type CompiledUniform } from "./graphWalk";

/** Uniforms every compiled graph may read (in the material's uniform buffer); the backend owns their values. */
export const SHARED_UNIFORMS = { time: "uMycoTime", resolution: "uMycoResolution" } as const;

export interface CompiledShaderGraph {
  target: ShaderGraph["target"];
  surface: ShaderGraph["surface"];
  /** ADR 0779 §3: the surface settings the graph or shader asset authors (absent: the defaults, `defaultSurfaceAuthoring`). */
  blendMode?: SurfaceBlendMode;
  depthPrepass?: boolean;
  renderPriority?: number;
  /** ADR 0780 §1.4: the authored reactive value, 0–1 (absent: 0). */
  reactive?: number;
  /** ADR 0785 §7: the authored back-then-front draw (absent: false). */
  backThenFront?: boolean;
  doubleSided: boolean;
  vertex: {
    declarations: string;
    /** Statements computing the vertex offset, run where the object-space position is known. */
    body: string;
    /** The object-space offset's expression, or null when Vertex Offset isn't connected. */
    offset: string | null;
    /** Statements that fill the graph's varyings, run once the final position is known. */
    varyings: string;
  };
  fragment: {
    declarations: string;
    /** Statements computing the surface, run at the start of `main`. */
    body: string;
    baseColor: string;
    alpha: string;
    /** Lit only (null for unlit graphs). */
    metalness: string | null;
    roughness: string | null;
    emission: string | null;
    /** The tangent-space normal's expression, or null when Normal isn't connected. */
    normal: string | null;
    /** Sprite Lit (ADR 0415): the mask the blend styles read, or null when Mask isn't connected. */
    mask?: string | null;
    /**
     * Physical graphs (ADR 0052): the features compiled in, each value's expression. A feature
     * is present only when its input is connected or away from its default.
     */
    physical: Partial<Record<PhysicalInput, string>> | null;
    /** The alpha clip threshold's expression, or null when clipping is off. */
    alphaClip: string | null;
    /**
     * ADR 0760 §1: the alpha clip's threshold when it is the same for every pixel: a number (the output's inline value),
     * or the uniform of the float property it reads (a material's value); null when it varies per pixel or there is no
     * clip. Absent where nothing worked it out (shader assets).
     */
    alphaClipValue?: number | string | null;
    /**
     * ADR 0760 §1: the texture uniforms whose samples the Alpha output reads (through any locals between), the textures
     * that get coverage-preserving mips at a constant clip. Absent where nothing worked it out (shader assets).
     */
    alphaTextures?: string[];
    /** Hair graphs (ADR 0691 §3): every hair output's expression; absent or null for other targets. */
    hair?: Record<HairInput, string> | null;
    /**
     * Skin graphs (ADR 0691 §2): every skin output's expression, and the profile the subsurface pass blurs with (the
     * Scattering Color's inline value, linear, and the Scattering Radius's: a profile is per material, not per pixel);
     * whether Translucency is used (connected or above 0: the material then compiles Babylon's translucency); absent or
     * null for other targets. `diffusionProfile` (ADR 0785 §5.2): the output node's Diffusion Profile, "" for none; with
     * one, the profile's distances replace the inline scattering's, per material.
     */
    skin?: { outputs: Record<SkinInput, string>; profile: { color: [number, number, number]; radius: number }; translucent: boolean; diffusionProfile?: string } | null;
    /**
     * Subsurface graphs (ADR 0785 §5.2, the `subsurface` shader as a graph): the Subsurface Mask's expression when it is
     * connected (per pixel), else null and its inline value in `maskValue`; the Thickness's when connected (a share of
     * the profile's thickness range); the output node's mode and Diffusion Profile ("" for the built-in Skin profile).
     * Absent or null for other targets.
     */
    subsurface?: { mask: string | null; maskValue: number; thickness: string | null; mode: "scatter" | "transmission"; diffusionProfile: string } | null;
    /**
     * Decal graphs (ADR 0785 §6.7): the Ambient Occlusion's expression and the four opacities' (Base Color, Normal, Mask,
     * Emission; each 0–1, times the decal's alpha and fades). Absent or null for other targets.
     */
    decal?: {
      ao: string;
      opacity: [baseColor: string, normal: string, mask: string, emission: string];
      /**
       * Whether it emits light: its Emission wired, or its inline Emission not black, and its Emission Opacity wired or
       * above 0. An alpha decal that emits draws a second, emissive copy at step 5 (ADR 0785 §6.8).
       */
      emits: boolean;
    } | null;
    /**
     * Eye graphs (ADR 0691 §4): every eye output's expression; `prelude`, the lines that compute them, which go before
     * the eye's refraction (`body` then holds the rest, whose UV reads see the refracted UV); and the inline values the
     * eye plugin starts from. Absent or null for other targets (eye graphs also fill `skin`, for the sclera).
     */
    eye?: { outputs: Record<EyeInput, string>; prelude: string; inline: { irisDepth: number; corneaIOR: number; limbalRing: number } } | null;
    /**
     * ADR 0779 §2 step 8: the Refraction output's expression (a screen offset, a share of the view's size) when it is
     * connected, which makes the surface transmissive; absent or null otherwise.
     */
    refraction?: string | null;
  };
  uniforms: CompiledUniform[];
  /** Everything wrong, as "Title (id): message". */
  problems: string[];
  /** The same problems by node id, for the editor. */
  nodeProblems: Record<string, string[]>;
  /** Resolved type of each output port (`node.port`), for wire colours and inline fields. */
  portTypes: Record<string, ValueType>;
  /** Resolved type of each node's dynamic ports. */
  dynamicTypes: Record<string, ValueType>;
  /** Sub-graph files the graph uses (asset paths without `asset:`): a change to one changes the shader. */
  dependencies: string[];
  /** The graph has a Quality Branch, so the shader depends on the shader level (it is part of `key`). */
  usesShaderLevel: boolean;
  /** A hash of the generated code: equal keys mean the same shader program. */
  key: string;
  /** The keywords the shader declares (ADR 0106): each sets defines the material plugin registers. */
  keywords: ShaderKeyword[];
  /**
   * Hand-written shader assets (ADR 0106) that ship GLSL: the same pieces as `vertex`/`fragment`, in
   * GLSL ES for the WebGL2 engine. Graphs never have it (WGSL only, ADR 0081).
   */
  glsl?: { vertex: CompiledShaderGraph["vertex"]; fragment: CompiledShaderGraph["fragment"] };
  /** A shader asset with GLSL only: nothing to draw on WebGPU (the plugin stays off there). */
  noWgsl?: boolean;
  /**
   * Fog graphs (ADR 0676): the KSL `compileFogGraph` makes, helpers first, its function named `fogGraph` (the
   * editor's listing). A fog graph shades no surface, so its WGSL pieces are empty.
   */
  ksl?: string;
}

/** The physical target's output inputs (ADR 0052). */
export type PhysicalInput =
  | "clearcoat"
  | "clearcoatRoughness"
  | "clearcoatNormal"
  | "sheenColor"
  | "sheenRoughness"
  | "transmission"
  | "thickness"
  | "ior"
  | "iridescence"
  | "iridescenceThickness"
  | "anisotropy"
  | "anisotropyDirection"
  | "specularIntensity"
  | "specularColor";

/** The hair target's output inputs (ADR 0691 §3). */
export type HairInput = "hairTangent" | "hairShift" | "primaryRoughness" | "secondaryRoughness" | "hairTransmission";

const HAIR_INPUTS: readonly HairInput[] = ["hairTangent", "hairShift", "primaryRoughness", "secondaryRoughness", "hairTransmission"];

/** The skin target's output inputs (ADR 0691 §2). */
export type SkinInput = "scatteringColor" | "scatteringRadius" | "skinThickness" | "translucency" | "skinSpecular" | "skinSecondaryRoughness" | "lobeMix";

const SKIN_INPUTS: readonly SkinInput[] = ["scatteringColor", "scatteringRadius", "skinThickness", "translucency", "skinSpecular", "skinSecondaryRoughness", "lobeMix"];

/** The eye target's output inputs (ADR 0691 §4). */
export type EyeInput = "eyeIrisUv" | "irisDepth" | "corneaIOR" | "limbalRing";

const EYE_INPUTS: readonly EyeInput[] = ["eyeIrisUv", "irisDepth", "corneaIOR", "limbalRing"];

/**
 * ADR 0780 §1.5: a graph's fragment texture samples go through this function, biased by the temporal upscaler's mip bias
 * (FSR 2's README, "Mipmap biasing"): a camera drawing at an internal resolution below its output reads its textures at a
 * finer mip. The bias is the mip-bias material plugin's (`babylon/mipBias.ts`, on every PBR material once registered):
 * its define and its per-view uniform, `mycoMipBias`. Without the plugin the sample is a plain one. The vertex stage
 * samples level 0 (`sampleWgsl`), unbiased.
 */
const GRAPH_SAMPLE_FN = "mycoGraphSample";
const GRAPH_SAMPLE_WGSL = [
  `fn ${GRAPH_SAMPLE_FN}(t: texture_2d<f32>, s: sampler, uv: vec2f) -> vec4f {`,
  "#ifdef MYCO_MIP_BIAS",
  "  return textureSampleBias(t, s, uv, uniforms.mycoMipBias);",
  "#else",
  "  return textureSample(t, s, uv);",
  "#endif",
  "}",
].join("\n");

/** A stage's helpers (in the library's order, so each after those it needs) and custom functions. */
const helperTextsWgsl = (s: WalkStage): string[] => [...(Object.keys(HELPERS_WGSL) as HelperName[]).filter((h) => s.helpers.has(h)).map((h) => HELPERS_WGSL[h]), ...s.functions.values()];

/** Surfaces are WGSL (ADR 0081): Babylon's dialect, inside its PBR material through a material plugin. */
const WGSL_LANGUAGE: GraphLanguage = {
  id: "wgsl",
  typeName: wgslType,
  declare: (type, name, expr) => `var ${name}: ${wgslType(type)} = ${expr};`,
  builtin: (stage, b) => (isFrameValue(b) ? FRAME_VALUES_WGSL[b] : BUILTINS_WGSL[stage][b]),
  uniformName: (index, property) => `uP${index}_${ident(property)}`,
  readUniform: (name) => `uniforms.${name}`,
  sample: (texture, uv, stage) => (stage === "fragment" ? `${GRAPH_SAMPLE_FN}(${texture}, ${texture}Sampler, ${uv})` : sampleWgsl(texture, uv, stage)),
  hasHelper: () => true,
  limitedIn: "WGSL",
};

const textureLines = (names: readonly string[]): string[] => names.flatMap(textureDeclarationsWgsl);
const textureNames = (uniforms: readonly CompiledUniform[]): string[] => uniforms.filter((u) => u.type === "sampler2D").map((u) => u.name);

/**
 * Babylon's PBR material: the two stages are two texts, each with the declarations it uses (`wgsl.ts` has the
 * conventions). The default of every surface compile.
 */
const BABYLON_DIALECT: SurfaceDialect = {
  language: WGSL_LANGUAGE,
  graph({ keywords, uniforms, vertex, fragment, fragmentText, tangentFrame, offset }) {
    // Uniforms are the plugin's (read as `uniforms.<name>`); textures are declared here: all in the fragment stage, and those a vertex node samples in the vertex stage too.
    const usedV = usedVaryings(fragmentText, tangentFrame);
    const keywordLines = keywords.length ? [keywordConstantsWgsl(keywords)] : [];
    return {
      vertex: ["// Myco shader graph", ...keywordLines, ...textureLines(textureNames(uniforms).filter((n) => vertex.textures.has(n))), ...varyingDeclarationsWgsl(usedV), ...helperTextsWgsl(vertex)].join("\n"),
      fragment: ["// Myco shader graph", ...keywordLines, ...textureLines(textureNames(uniforms)), ...varyingDeclarationsWgsl(usedV), FACE_NORMAL_WGSL, ...(fragment.textures.size ? [GRAPH_SAMPLE_WGSL] : []), ...helperTextsWgsl(fragment)].join("\n"),
      varyings: varyingsWgsl(offset, usedV),
    };
  },
  asset({ uniforms, structs, code, surface, vertexOffset }) {
    const varying = "varying vMycoUv: vec2f;";
    const textures = textureLines(textureNames(uniforms));
    return {
      vertex: ["// Myco shader asset", structs, varying, ...(vertexOffset ? [...textures, code] : [])].join("\n"),
      fragment: ["// Myco shader asset", structs, varying, ...textures, surface ? code : ""].join("\n"),
      varyings: "vertexOutputs.vMycoUv = mycoVUv;",
    };
  },
  assetVertex: `mycoVPos, mycoVNormal, mycoVUv, uniforms.${SHARED_UNIFORMS.time}`,
  assetSurface: `fragmentInputs.vMycoUv, fragmentInputs.vPositionW, normalize(fragmentInputs.vNormalW), normalize(scene.vEyePosition.xyz - fragmentInputs.vPositionW), uniforms.${SHARED_UNIFORMS.time}`,
  assetCall: "surface",
};

/** The dialect a surface compiles in when its caller names none: Babylon's. */
export const DEFAULT_DIALECT: SurfaceDialect = BABYLON_DIALECT;

/** Convert an expression between value types: floats fill every component, wider vectors are truncated, narrower ones padded (alpha with 1). */
export const convert = (expr: string, from: ValueType, to: ValueType): string => convertIn(wgslType, expr, from, to);

/** A sub-graph preview's colour local: not `mOut_<name>`, which its first output's own local may be (an output named "base"). */
const PREVIEW_LOCAL = "mPreviewColor";

/** The name a fog graph's function has in `CompiledShaderGraph.ksl` (the editor's listing). */
const FOG_LISTING_NAME = "fogGraph";

/** A fog graph (ADR 0676) as a surface: no surface at all, but the same problems and types as its KSL compile, and the KSL to list. */
function fogGraphAsSurface(graph: ShaderGraph, shaderLevel: ShaderLevel): CompiledShaderGraph {
  const f = compileFogGraph(graph, FOG_LISTING_NAME, { shaderLevel });
  return {
    target: "fog",
    surface: graph.surface,
    doubleSided: false,
    vertex: { declarations: "", body: "", offset: null, varyings: "" },
    fragment: { declarations: "", body: "", baseColor: `${wgslType("vec3")}(1.0)`, alpha: "1.0", metalness: null, roughness: null, emission: null, normal: null, mask: null, physical: null, alphaClip: null },
    uniforms: f.uniforms,
    problems: f.problems,
    nodeProblems: f.nodeProblems,
    portTypes: f.portTypes,
    dynamicTypes: f.dynamicTypes,
    dependencies: f.dependencies,
    usesShaderLevel: f.usesShaderLevel,
    key: f.key,
    keywords: [],
    ksl: `${fogHelpersKsl(f.helperNames)}${f.code}`,
  };
}

/** A local's declaration as `WGSL_LANGUAGE.declare` writes it: its name and its expression. */
const DECLARATION = /^var (\w+): [^=]+ = ([\s\S]*);$/;

/**
 * ADR 0760 §1: what reaches the alpha clip, read from the fragment code. `lines` are the stage's statements, one local
 * each; the alpha's locals are followed back through the declarations they read. `textures` are the texture uniforms
 * whose names those declarations mention (a sample, or a Custom Function handed the texture); `clipValue` is the clip's
 * threshold followed back through plain copies to a number or the read of a number uniform (`numbers`: each one's name
 * by the expression the dialect reads it with), else null.
 */
function alphaReach(lines: readonly string[], alpha: string, clip: string | null, textureNames: readonly string[], numbers: ReadonlyMap<string, string>): { textures: string[]; clipValue: number | string | null } {
  const declared = new Map<string, string>();
  for (const line of lines) {
    const m = DECLARATION.exec(line.trim());
    if (m) declared.set(m[1], m[2]);
  }
  const seen = new Set<string>();
  const reached: string[] = [alpha];
  for (let i = 0; i < reached.length; i++) {
    for (const id of reached[i].match(/\b[A-Za-z_]\w*\b/g) ?? []) {
      const expr = declared.get(id);
      if (expr === undefined || seen.has(id)) continue;
      seen.add(id);
      reached.push(expr);
    }
  }
  const text = reached.join("\n");
  const textures = textureNames.filter((t) => new RegExp(`\\b${t}\\b`).test(text));
  let clipValue: number | string | null = null;
  for (let e = clip?.trim(), hops = 0; e && hops < 64; hops++) {
    while (/^\(.*\)$/.test(e) && !/\).*\(/.test(e.slice(1, -1))) e = e.slice(1, -1).trim();
    if (/^-?\d+(\.\d*)?(e-?\d+)?$/i.test(e)) {
      clipValue = Number(e);
      break;
    }
    const uniform = numbers.get(e);
    if (uniform) {
      clipValue = uniform;
      break;
    }
    e = declared.get(e)?.trim();
  }
  return { textures, clipValue };
}

/**
 * Compile a graph (or a sub-graph, drawn as its first output) for `dialect`'s renderer (Babylon's when left out). Never
 * throws for a bad graph; see `problems`.
 */
export function compileShaderGraph(graph: ShaderGraph, options: { shaderLevel?: ShaderLevel; dialect?: SurfaceDialect } = {}): CompiledShaderGraph {
  const shaderLevel = options.shaderLevel ?? "high";
  const dialect = options.dialect ?? DEFAULT_DIALECT;
  if (graph.target === "fog" && !graph.subgraph) return fogGraphAsSurface(graph, shaderLevel);
  const walk = walkShaderGraph(graph, { language: dialect.language, target: graph.target, shaderLevel });
  const { root, uniforms, problems, nodeProblems, dependencies, keywords, declare } = walk;
  const convertTo = walk.convert;

  const vertex = walk.stage("vertex");
  const fragment = walk.stage("fragment");
  const output = graph.nodes.find((n) => n.type === OUTPUT_NODE_TYPE) ?? { id: "output", type: OUTPUT_NODE_TYPE, position: [0, 0] as [number, number] };
  const sub = graph.subgraph;
  const subsurfaceTarget = graph.target === "subsurface" && !sub;
  const decalTarget = graph.target === "decal" && !sub;
  const lit = (graph.target === "lit" || graph.target === "physical" || graph.target === "skin" || graph.target === "eye" || subsurfaceTarget || decalTarget) && !sub;
  const spriteLit = graph.target === "sprite-lit" && !sub;
  const physicalTarget = graph.target === "physical" && !sub;
  const hairTarget = graph.target === "hair" && !sub;
  const eyeTarget = graph.target === "eye" && !sub;
  const skinTarget = (graph.target === "skin" || eyeTarget) && !sub;
  // The target's own ports first: an eye graph's skin ports have the eye's defaults.
  const targetPorts = sub ? [] : outputPorts(graph.target);
  const port = (id: string) => (targetPorts.find((p) => p.id === id) ?? OUTPUT_INPUTS.find((p) => p.id === id))!;
  const connected = (id: string) => root.incoming.has(portRef(output.id, id));

  let offset: string | null = null, baseColor: string, alpha: string;
  let metalness: string | null = null, roughness: string | null = null, emission: string | null = null, normal: string | null = null, alphaClip: string | null = null, mask: string | null = null, refraction: string | null = null;
  let physical: Partial<Record<PhysicalInput, string>> | null = null;
  let hair: Record<HairInput, string> | null = null;
  let skin: NonNullable<CompiledShaderGraph["fragment"]["skin"]> | null = null;
  let eye: NonNullable<CompiledShaderGraph["fragment"]["eye"]> | null = null;
  let subsurface: NonNullable<CompiledShaderGraph["fragment"]["subsurface"]> | null = null;
  let decal: NonNullable<CompiledShaderGraph["fragment"]["decal"]> | null = null;
  // ADR 0785 §5.2: the output node's Diffusion Profile (skin, eye, subsurface), a file the shader depends on.
  const diffusionProfile = !sub && (skinTarget || subsurfaceTarget) ? (output.settings?.diffusionProfile ?? "").trim() : "";
  const profileFile = diffusionProfileFile(diffusionProfile);
  if (profileFile) dependencies.add(profileFile);
  if (sub) {
    // A sub-graph draws its first output, unlit (its preview).
    const first = sub.outputs[0];
    if (first?.type === "texture") {
      // A texture output previews as the texture across the mesh's UVs.
      const uniform = fragment.input(root, output, { id: first.name, label: first.name, type: "texture" }, "texture");
      baseColor = PREVIEW_LOCAL;
      fragment.lines.push(declare("vec3", PREVIEW_LOCAL, `${fragment.sample(uniform, fragment.builtin("uv"))}.rgb`));
    } else if (first) {
      const value = fragment.surface(output, { id: first.name, label: first.name, type: first.type, default: 0 });
      baseColor = PREVIEW_LOCAL;
      fragment.lines.push(declare("vec3", PREVIEW_LOCAL, convertTo(value, first.type, "vec3")));
    } else baseColor = `${wgslType("vec3")}(1.0)`;
    alpha = "1.0";
  } else {
    offset = connected("vertexOffset") && !graph.target.startsWith("sprite-") ? vertex.surface(output, port("vertexOffset")) : null;
    if (eyeTarget) {
      // The eye outputs first: their lines are the prelude, before the refraction the rest of the graph reads.
      const outputs = Object.fromEntries(EYE_INPUTS.map((id) => [id, fragment.surface(output, port(id))])) as Record<EyeInput, string>;
      const prelude = fragment.lines.splice(0).join("\n");
      const inline = (id: EyeInput, fallback: number) => {
        const v = output.inputs?.[id] ?? port(id).default;
        return typeof v === "number" && Number.isFinite(v) ? v : fallback;
      };
      eye = { outputs, prelude, inline: { irisDepth: Math.max(0, inline("irisDepth", 2.5)), corneaIOR: Math.max(1, inline("corneaIOR", 1.376)), limbalRing: Math.max(0, inline("limbalRing", 0.1)) } };
    }
    baseColor = fragment.surface(output, port("baseColor"));
    alpha = fragment.surface(output, port("alpha"));
    metalness = lit ? fragment.surface(output, port("metalness")) : null;
    roughness = lit ? fragment.surface(output, port("roughness")) : null;
    emission = lit || hairTarget ? fragment.surface(output, port("emission")) : null;
    normal = (lit || spriteLit || hairTarget) && connected("normal") ? fragment.surface(output, port("normal")) : null;
    mask = spriteLit && connected("mask") ? fragment.surface(output, port("mask")) : null;
    const refracts = graph.target === "lit" || graph.target === "physical" || graph.target === "unlit";
    refraction = refracts && connected("refraction") ? fragment.surface(output, port("refraction")) : null;
    const clipValue = output.inputs?.alphaClip;
    alphaClip = connected("alphaClip") || (typeof clipValue === "number" && clipValue > 0) ? fragment.surface(output, port("alphaClip")) : null;
    // ADR 0779 §3: a cutout surface clips at its Alpha Clip port, at the default cutoff when that is left at 0.
    if (!alphaClip && graph.surface === "cutout" && !graph.target.startsWith("sprite-")) alphaClip = String(DEFAULT_CUTOUT_CLIP);
    if (hairTarget) hair = Object.fromEntries(HAIR_INPUTS.map((id) => [id, fragment.surface(output, port(id))])) as Record<HairInput, string>;
    if (skinTarget) {
      const outputs = Object.fromEntries(SKIN_INPUTS.map((id) => [id, fragment.surface(output, port(id))])) as Record<SkinInput, string>;
      const inline = (id: SkinInput) => output.inputs?.[id] ?? port(id).default;
      const c = inline("scatteringColor"), r = inline("scatteringRadius");
      const color: [number, number, number] = Array.isArray(c) && c.length >= 3 ? [srgbToLinear(c[0]), srgbToLinear(c[1]), srgbToLinear(c[2])] : [1, 1, 1];
      const t = inline("translucency");
      skin = { outputs, profile: { color, radius: typeof r === "number" && Number.isFinite(r) ? Math.max(0, r) : 3 }, translucent: connected("translucency") || (typeof t === "number" && t > 0), diffusionProfile };
    }
    if (subsurfaceTarget) {
      const m = output.inputs?.subsurfaceMask ?? port("subsurfaceMask").default;
      const mode = output.settings?.subsurfaceMode === "transmission" ? "transmission" : "scatter";
      subsurface = {
        mask: connected("subsurfaceMask") ? fragment.surface(output, port("subsurfaceMask")) : null,
        maskValue: typeof m === "number" && Number.isFinite(m) ? Math.min(Math.max(m, 0), 1) : 1,
        thickness: connected("skinThickness") ? fragment.surface(output, port("skinThickness")) : null,
        mode,
        diffusionProfile,
      };
    }
    if (decalTarget) {
      decal = {
        ao: fragment.surface(output, port("decalAo")),
        opacity: [fragment.surface(output, port("baseColorOpacity")), fragment.surface(output, port("normalOpacity")), fragment.surface(output, port("maskOpacity")), fragment.surface(output, port("emissionOpacity"))],
        emits: decalEmits(connected("emission"), output.inputs?.emission ?? port("emission").default, connected("emissionOpacity"), output.inputs?.emissionOpacity ?? port("emissionOpacity").default),
      };
    }
    if (physicalTarget) {
      // Each feature compiles in only when it's used: connected, or its inline value away from the default.
      const used = (id: PhysicalInput) => {
        if (connected(id)) return true;
        const v = output.inputs?.[id], d = port(id).default;
        return v !== undefined && !deepEqual(v, d) && (Array.isArray(v) ? v.some((x) => x !== 0) || id !== "sheenColor" : true);
      };
      physical = {};
      const add = (id: PhysicalInput) => (physical![id] = fragment.surface(output, port(id)));
      if (used("clearcoat")) {
        add("clearcoat");
        add("clearcoatRoughness");
        if (connected("clearcoatNormal")) add("clearcoatNormal"); // ADR 0118
      }
      if (used("sheenColor")) {
        add("sheenColor");
        add("sheenRoughness");
      }
      if (used("transmission")) {
        add("transmission");
        add("thickness");
      }
      for (const id of ["iridescence", "ior", "specularIntensity", "specularColor"] as const) if (used(id)) add(id);
      // ADR 0118: the iridescence film's thickness (with iridescence), anisotropy and its direction.
      if (physical.iridescence && used("iridescenceThickness")) add("iridescenceThickness");
      if (used("anisotropy")) {
        add("anisotropy");
        add("anisotropyDirection");
      }
    }
  }
  const tangentFrame = (normal !== null && !spriteLit) || !!physical?.clearcoatNormal; // a sprite's normal turns by the 2D light plugin's frame
  if (tangentFrame) fragment.helper("tangentFrame");

  const { portTypes, dynamicTypes } = walk.types();
  const usesShaderLevel = walk.usesShaderLevel();

  const {
    vertex: vertexDeclarations,
    fragment: fragmentDeclarations,
    varyings,
  } = dialect.graph({
    keywords,
    uniforms,
    vertex,
    fragment,
    fragmentText: [eye?.prelude ?? "", ...fragment.lines, ...fragment.functions.values()].join("\n"),
    vertexText: [...vertex.lines, ...vertex.functions.values()].join("\n"),
    tangentFrame,
    offset,
  });
  const vertexBody = vertex.lines.join("\n");
  const fragmentBody = fragment.lines.join("\n");
  const target = sub ? "unlit" : graph.target;
  const surface = sub ? "opaque" : graph.surface;
  const linearKey = uniforms.filter((u) => u.linear).map((u) => u.name).join(",");
  // The surface settings (ADR 0779 §3), in the key only when not the defaults, so older graphs keep their keys.
  const authoring: Record<string, unknown> = {};
  if (!sub) writeSurfaceAuthoring(graph, authoring);
  const authoringKey = Object.keys(authoring).length ? [JSON.stringify(authoring)] : [];
  const keyParts = [target, surface, ...authoringKey, graph.doubleSided, vertexDeclarations, vertexBody, offset, fragmentDeclarations, fragmentBody, normal, alphaClip, linearKey, JSON.stringify(physical), hair ? JSON.stringify(hair) : "", skin ? JSON.stringify(skin.diffusionProfile ? [skin.outputs, skin.translucent, skin.diffusionProfile] : [skin.outputs, skin.translucent]) : "", eye ? JSON.stringify([eye.prelude, eye.outputs]) : "", usesShaderLevel ? shaderLevel : "", ...(refraction ? [`refraction ${refraction}`] : []), ...(subsurface ? [JSON.stringify(subsurface)] : []), ...(decal ? [JSON.stringify(decal)] : [])];
  const key = hash(keyParts.join("\u0000"));
  const numbers = new Map(uniforms.filter((u) => u.type !== "sampler2D").map((u) => [dialect.language.readUniform(u.name), u.name]));
  const reach = alphaReach([...(eye?.prelude.split("\n") ?? []), ...fragment.lines], alpha, alphaClip, textureNames(uniforms), numbers);

  return {
    target,
    surface,
    ...(sub ? {} : { blendMode: graph.blendMode, depthPrepass: graph.depthPrepass, renderPriority: graph.renderPriority, reactive: graph.reactive, backThenFront: graph.backThenFront }),
    doubleSided: !sub && graph.doubleSided,
    vertex: { declarations: vertexDeclarations, body: vertexBody, offset, varyings },
    fragment: { declarations: fragmentDeclarations, body: fragmentBody, baseColor, alpha, metalness, roughness, emission, normal, mask, physical, alphaClip, alphaClipValue: reach.clipValue, alphaTextures: reach.textures, hair, skin, eye, subsurface, refraction, decal },
    uniforms,
    problems,
    nodeProblems,
    portTypes,
    dynamicTypes,
    dependencies: [...dependencies],
    usesShaderLevel,
    key,
    keywords,
  };
}

/**
 * The graph that previews one node (ADR 0048): unlit, with the node's first number output in
 * Base Color and nothing else connected to the output. Null for nodes without a number output, and
 * in fog graphs (ADR 0676), whose nodes read what only the fog's media pass has.
 */
export function nodePreviewGraph(graph: ShaderGraph, nodeId: string): ShaderGraph | null {
  const node = graph.nodes.find((n) => n.id === nodeId);
  if (!node || node.type === OUTPUT_NODE_TYPE || (graph.target === "fog" && !graph.subgraph)) return null;
  const out = nodePorts(node, graph).outputs.find((p) => p.type !== "texture");
  if (!out) return null;
  const output = graph.nodes.find((n) => n.type === OUTPUT_NODE_TYPE);
  const outputId = output?.id ?? "output";
  const nodes = graph.nodes.map((n) => {
    if (n.type === OUTPUT_NODE_TYPE) return { id: n.id, type: n.type, position: n.position };
    const { previewShape: _shape, ...rest } = n; // the shape isn't part of the shader (ADR 0117)
    return rest;
  });
  if (!output) nodes.push({ id: outputId, type: OUTPUT_NODE_TYPE, position: [0, 0] });
  return {
    target: "unlit",
    surface: "opaque",
    ...defaultSurfaceAuthoring(),
    doubleSided: false,
    properties: graph.properties,
    nodes,
    edges: [...graph.edges.filter((e) => splitPortRef(e.to).node !== outputId), { from: portRef(nodeId, out.id), to: portRef(outputId, "baseColor") }],
  };
}

/**
 * The compiled graph as one readable listing (the editor's code view): what the material plugin splices into Babylon's
 * PBR shaders, or a fog graph's KSL (ADR 0676).
 */
export function shaderGraphListing(c: CompiledShaderGraph): string {
  if (c.ksl !== undefined) return c.ksl;
  const surface = [
    `// base colour ${c.fragment.baseColor}, alpha ${c.fragment.alpha}`,
    ...(c.fragment.alphaClip ? [`// clip below ${c.fragment.alphaClip}`] : []),
    ...(c.fragment.metalness ? [`// metalness ${c.fragment.metalness}`] : []),
    ...(c.fragment.roughness ? [`// roughness ${c.fragment.roughness}`] : []),
    ...(c.fragment.normal ? [`// tangent-space normal ${c.fragment.normal}`] : []),
    ...(c.fragment.emission ? [`// emission ${c.fragment.emission}`] : []),
    ...(c.fragment.refraction ? [`// refraction offset ${c.fragment.refraction} (transmissive)`] : []),
    ...Object.entries(c.fragment.physical ?? {}).map(([k, v]) => `// ${k} ${v} (physical)`),
    ...Object.entries(c.fragment.hair ?? {}).map(([k, v]) => `// ${k} ${v} (hair)`),
    ...Object.entries(c.fragment.skin?.outputs ?? {}).map(([k, v]) => `// ${k} ${v} (skin)`),
    ...Object.entries(c.fragment.eye?.outputs ?? {}).map(([k, v]) => `// ${k} ${v} (eye)`),
    ...(c.fragment.skin?.diffusionProfile ? [`// diffusion profile ${c.fragment.skin.diffusionProfile}`] : []),
    ...(c.fragment.subsurface ? [`// subsurface (${c.fragment.subsurface.mode}): mask ${c.fragment.subsurface.mask ?? c.fragment.subsurface.maskValue}, thickness ${c.fragment.subsurface.thickness ?? "the map"}, profile ${c.fragment.subsurface.diffusionProfile || "Skin (built-in)"}`] : []),
    ...(c.fragment.decal ? [`// decal: ao ${c.fragment.decal.ao}, opacity ${c.fragment.decal.opacity.join(", ")}`] : []),
  ];
  const indent = (s: string) => s.split("\n").filter(Boolean).map((l) => `  ${l}`).join("\n");
  return [
    `// ---- vertex (${c.target}) ----`,
    c.vertex.declarations,
    "",
    "// in the vertex main, before the world position:",
    indent(c.vertex.body),
    ...(c.vertex.offset ? [`  // the object-space position moves by ${c.vertex.offset}`] : []),
    "// once the position is final:",
    indent(c.vertex.varyings),
    "",
    "// ---- fragment ----",
    c.fragment.declarations,
    "",
    "// in the fragment main, before the surface is set up:",
    ...(c.fragment.eye ? [indent(c.fragment.eye.prelude), "  // (the eye refracts here: UV reads below see the refracted UV)"] : []),
    indent(c.fragment.body),
    "// then the graph sets the surface:",
    indent(surface.join("\n")),
    "",
  ].join("\n");
}

/** Whether a decal graph emits light (see `decal.emits`), from its Emission and Emission Opacity ports. */
function decalEmits(emissionWired: boolean, emission: unknown, opacityWired: boolean, opacity: unknown): boolean {
  const lit = emissionWired || (Array.isArray(emission) ? emission.some((x) => typeof x === "number" && x > 0) : true);
  return lit && (opacityWired || !(typeof opacity === "number" && opacity <= 0));
}
