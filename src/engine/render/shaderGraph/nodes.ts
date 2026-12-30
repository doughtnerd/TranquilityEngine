/**
 * The shader graph node library (ADR 0047): each node type's ports, settings and the code it emits (WGSL, or KSL in
 * fog graphs, ADR 0676). Shared by the compiler and the editor's Shader Graph panel, so both agree on every port.
 */
import type { GraphNode, GraphProperty, GraphPropertyType, InputValue, ShaderGraph, ShaderGraphTarget } from "../../scene/shaderGraph";
import { OUTPUT_NODE_TYPE } from "../../scene/shaderGraph";
import type { HelperName } from "./wgslHelpers";
import { resolveSubGraph } from "./subGraphs";
import { parseHex } from "../../core/colorSpace";
import type { ShaderLevel } from "../../core/graphics";

/** A value's type in the shader (`vec3` is WGSL's `vec3f`); `texture` is a texture and its sampler. */
export type ValueType = "float" | "vec2" | "vec3" | "vec4" | "texture";
/** `dynamic` ports take the widest vector connected to the node's dynamic inputs (Unity's "Dynamic Vector"). */
export type PortType = ValueType | "dynamic";

/** Values an unconnected input can read instead of an inline value. */
export type Builtin = "uv" | "objectPosition" | "worldPosition" | "viewPosition" | "objectNormal" | "worldNormal" | "viewNormal" | "viewDirection" | "vertexColor";
/**
 * The frame's values, which only nodes of their own read: the time in seconds, the view's size in pixels, the pixel
 * being shaded (Screen Position is `pixel / resolution`), and the 2D lights' colour and direction there (ADR 0415).
 */
export type FrameValue = "time" | "resolution" | "pixel" | "lightColor2D" | "lightDirection2D";

export interface PortDef {
  id: string;
  label: string;
  type: PortType;
  /** An unconnected input's value when the node has none of its own. */
  default?: InputValue;
  /** An unconnected input reads this built-in value instead (no inline field). */
  bind?: Builtin;
  /** The inline value is a colour, edited with a picker and stored in sRGB (converted to linear in the shader). */
  color?: boolean;
  /** Output node: computed in the vertex shader. */
  vertex?: boolean;
  /** Output node: only for lit (and physical) graphs. */
  litOnly?: boolean;
  /** Output node: only for physical graphs (ADR 0052); compiled in only when connected or away from its default. */
  physicalOnly?: boolean;
  /** Output node: only for hair graphs (ADR 0691 §3). */
  hairOnly?: boolean;
  /** Output node: only for skin graphs (ADR 0691 §2), which take the lit ports too; and eye graphs, for the sclera. */
  skinOnly?: boolean;
  /** Output node: only for eye graphs (ADR 0691 §4), which take the lit and skin ports too. */
  eyeOnly?: boolean;
  /** Output node: only for subsurface graphs (ADR 0785 §5.2), which take the lit ports and skin's Thickness too. */
  subsurfaceOnly?: boolean;
  /** Output node: only for Sprite Lit graphs (ADR 0415). */
  spriteLitOnly?: boolean;
  /** Output node: only for decal graphs (ADR 0785 §6.7), which take the lit ports (no vertex offset) and these. */
  decalOnly?: boolean;
  /** Output node: only for fog graphs (ADR 0676), which take these and Emission. */
  fogOnly?: boolean;
  /** Output node: only applied when connected (or, for alpha clip, when above 0). */
  optional?: boolean;
  /** Texture inputs: the texture an unconnected input reads (a Sub Graph's texture property default). */
  texture?: string;
}

export interface SettingDef {
  id: string;
  label: string;
  /** `diffusion`: a diffusion profile reference (ADR 0785 §5.2), a `*.diffusion.json` path or a built-in; "" for none. */
  kind: "select" | "text" | "color" | "texture" | "property" | "subgraph" | "keyword" | "diffusion";
  options?: readonly string[];
  default: string;
}

export type ShaderStage = "vertex" | "fragment";

/**
 * What a node's `emit` gets: its inputs as expressions in the graph's language, already converted to each port's type.
 * Surfaces are WGSL; fog graphs are KSL (ADR 0676), so an emit spells types with `typeName` and anything else the two
 * write differently by `language`.
 */
export interface EmitContext {
  in: Record<string, string>;
  /** The language the graph compiles to: "wgsl" (surfaces), "ksl" (fog graphs, ADR 0250, 0676). */
  language: "wgsl" | "ksl";
  /** A value type's name: `vec3f`, `f32` in WGSL; `KV3`, `KF` in KSL. */
  typeName(t: ValueType): string;
  /** Sample a texture uniform at a UV expression (WGSL also needs the uniform's sampler, and a mip level in the vertex stage). */
  sample(texture: string, uv: string): string;
  /** The resolved type of the node's dynamic ports. */
  type: ValueType;
  settings: Record<string, string>;
  stage: ShaderStage;
  /** The shader level the graph is compiled for (ADR 0050). */
  shaderLevel: ShaderLevel;
  /** A built-in value's expression in this stage. */
  builtin(b: Builtin | FrameValue): string;
  /** Add a helper function (from `wgslHelpers.ts`) to this stage's declarations. */
  helper(name: HelperName): void;
  /** The uniform for an inline texture (an asset path); empty paths read white. */
  texture(path: string): string;
  /** The uniform of a graph property, or null if there's none of that name. */
  property(name: string): { uniform: string; type: ValueType } | null;
  /** A keyword's constant (`bool`, or a `u32` value index for an enum) and its values (null: on/off), or null if the graph has none of that name (ADR 0106). */
  keyword(name: string): { constant: string; values: string[] | null } | null;
  /** A `#rrggbb[aa]` colour (sRGB) as a linear `vec4` literal. */
  color(hex: string): string;
  /**
   * The uniform for a texture the drawing component supplies (ADR 0415): `"@sprite"` (a 2D draw's own texture) or
   * `"@secondary:<name>"` (that texture's secondary texture). Reads white where none is given.
   */
  drawTexture(name: string): string;
  /** The (outer) graph's target. */
  target: ShaderGraphTarget;
  /** Record how a texture uniform is sampled: as a colour (sRGB-decoded) or linear data (normal maps). */
  sampleMode(uniform: string, linear: boolean): void;
  problem(message: string): void;
}

export interface NodeDef {
  /**
   * The graph targets it works in (ADR 0415: the sprite nodes in sprite targets, the 2D light reads in Sprite Custom
   * Lit); absent: all. Elsewhere the compiler reports it and the node menu leaves it out.
   */
  targets?: readonly ShaderGraphTarget[];
  type: string;
  title: string;
  category: "Input" | "Math" | "Vector" | "Color" | "Noise" | "Lighting" | "Sprite" | "Fog" | "Output";
  /** More words node search matches. */
  keywords?: string;
  inputs: PortDef[];
  outputs: PortDef[];
  settings?: SettingDef[];
  /** Settings it has in some graph targets only, after `settings` (the output node's diffusion profile, ADR 0785 §5.2). */
  targetSettings?(target: ShaderGraphTarget): SettingDef[];
  /** Only runs in the fragment shader (it can't feed the vertex offset). Fog graphs have one stage, so it doesn't matter there. */
  fragmentOnly?: boolean;
  /**
   * Doesn't work in fog graphs (ADR 0676): it reads a surface (UVs, normals, vertex colour, the view or the screen),
   * textures, lights, keywords or WGSL. There the compiler reports it and it reads zero, and node search leaves it out.
   */
  notInFog?: boolean;
  /** Quality Branch: the compiler evaluates only the input for the shader level, so the other branches cost nothing. */
  branch?: boolean;
  /** Ports that depend on the node's settings or the graph, when they do. */
  ports?(node: GraphNode, graph: ShaderGraph): { inputs: PortDef[]; outputs: PortDef[] };
  /** WGSL expressions for the outputs, by port id. */
  emit(c: EmitContext): Record<string, string>;
}

// --- node definitions ------------------------------------------------------------------------------

const dyn = (id: string, label: string, def: InputValue = 0): PortDef => ({ id, label, type: "dynamic", default: def });
const float = (id: string, label: string, def: InputValue = 0): PortDef => ({ id, label, type: "float", default: def });
const vec = (type: "vec2" | "vec3" | "vec4", id: string, label: string, def?: InputValue, extra: Partial<PortDef> = {}): PortDef => ({ id, label, type, default: def, ...extra });
const out = (type: PortType, id = "out", label = "Out"): PortDef => ({ id, label, type });
const uvIn = (): PortDef => ({ id: "uv", label: "UV", type: "vec2", bind: "uv" });
const SPACES = ["object", "world", "view"] as const;

function unary(type: string, title: string, fn: (a: string) => string, keywords?: string): NodeDef {
  return { type, title, category: "Math", keywords, inputs: [dyn("in", "In", 0)], outputs: [out("dynamic")], emit: (c) => ({ out: fn(c.in.in) }) };
}

/** Modulo: GLSL's `mod` (floored, so the result takes the divisor's sign), which WGSL's `%` is not. */
function modulo(): NodeDef {
  const def = binary("modulo", "Modulo", (a, b) => `mod(${a}, ${b})`, 0, 1, "mod remainder");
  return { ...def, emit: (c) => ({ out: `(${c.in.a} - ${c.in.b} * floor(${c.in.a} / ${c.in.b}))` }) };
}

function binary(type: string, title: string, fn: (a: string, b: string) => string, defA: number, defB: number, keywords?: string): NodeDef {
  return { type, title, category: "Math", keywords, inputs: [dyn("a", "A", defA), dyn("b", "B", defB)], outputs: [out("dynamic")], emit: (c) => ({ out: fn(c.in.a, c.in.b) }) };
}

const SWIZZLE = /^[xyzw]{1,4}$|^[rgba]{1,4}$/;
const swizzleType = (mask: string): ValueType => (["float", "vec2", "vec3", "vec4"] as const)[Math.max(0, mask.length - 1)];

export const propertyType = (t: GraphPropertyType): ValueType => (t === "float" ? "float" : t === "vector2" ? "vec2" : t === "vector3" ? "vec3" : t === "texture" ? "texture" : "vec4");

/** A hex colour as sRGB components `[r, g, b, a]` (0–1); anything else reads as white. */
const hexComponents = (hex: string): number[] => parseHex(hex) ?? [1, 1, 1, 1];

/** A sub-graph property as the Sub Graph node's input: its value is the input's default. */
export function propertyPort(p: GraphProperty): PortDef {
  const type = propertyType(p.type);
  const value = p.type === "color" ? hexComponents(String(p.value)) : typeof p.value === "number" || Array.isArray(p.value) ? p.value : undefined;
  return { id: p.name, label: p.name, type, default: value, color: p.type === "color", ...(p.type === "texture" ? { texture: String(p.value) } : {}) };
}

/** The output (master) node's inputs, in the order the panel shows them. */
export const OUTPUT_INPUTS: readonly PortDef[] = [
  // ADR 0676: a fog graph's medium at a point (extinction per metre, the colour it scatters with); Emission below too.
  { ...float("density", "Density", 0), fogOnly: true },
  vec("vec3", "albedo", "Albedo", [1, 1, 1], { color: true, fogOnly: true }),
  vec("vec3", "vertexOffset", "Vertex Offset", [0, 0, 0], { vertex: true, optional: true }),
  vec("vec3", "baseColor", "Base Color", [1, 1, 1], { color: true }),
  float("alpha", "Alpha", 1),
  { ...float("metalness", "Metalness", 0), litOnly: true },
  { ...float("roughness", "Roughness", 0.5), litOnly: true },
  vec("vec3", "emission", "Emission", [0, 0, 0], { color: true, litOnly: true }),
  vec("vec3", "normal", "Normal (Tangent)", [0, 0, 1], { litOnly: true, optional: true }),
  // ADR 0779 §2 step 8: connected, the surface is transmissive: it draws over the camera's scene colour copy, refracted
  // by its IOR and thickness, and moved by this offset too (a share of the view's size, +x right, +y down the screen).
  vec("vec2", "refraction", "Refraction", [0, 0], { optional: true }),
  // ADR 0415: what a Sprite Lit graph's blend styles read for their mask channel (the sprite's mask map's place).
  vec("vec4", "mask", "Mask", [1, 1, 1, 1], { spriteLitOnly: true, optional: true }),
  { ...float("clearcoat", "Clearcoat", 0), physicalOnly: true },
  { ...float("clearcoatRoughness", "Clearcoat Roughness", 0), physicalOnly: true },
  vec("vec3", "clearcoatNormal", "Clearcoat Normal (Tangent)", [0, 0, 1], { physicalOnly: true, optional: true }),
  vec("vec3", "sheenColor", "Sheen Color", [0, 0, 0], { color: true, physicalOnly: true }),
  { ...float("sheenRoughness", "Sheen Roughness", 1), physicalOnly: true },
  { ...float("transmission", "Transmission", 0), physicalOnly: true },
  { ...float("thickness", "Thickness", 0), physicalOnly: true },
  { ...float("ior", "IOR", 1.5), physicalOnly: true },
  { ...float("iridescence", "Iridescence", 0), physicalOnly: true },
  { ...float("iridescenceThickness", "Iridescence Thickness (nm)", 400), physicalOnly: true },
  { ...float("anisotropy", "Anisotropy", 0), physicalOnly: true },
  vec("vec2", "anisotropyDirection", "Anisotropy Direction", [1, 0], { physicalOnly: true }),
  { ...float("specularIntensity", "Specular Intensity", 1), physicalOnly: true },
  vec("vec3", "specularColor", "Specular Color", [1, 1, 1], { color: true, physicalOnly: true }),
  // ADR 0691 §3: a hair graph's strand direction (tangent space, the mesh's tangent by default), a shift added to both
  // highlights' own, each highlight's roughness and the light through the strand. The defaults are the hair shader's.
  vec("vec3", "hairTangent", "Tangent (Tangent)", [1, 0, 0], { hairOnly: true }),
  { ...float("hairShift", "Shift", 0), hairOnly: true },
  { ...float("primaryRoughness", "Primary Roughness", 0.3), hairOnly: true },
  { ...float("secondaryRoughness", "Secondary Roughness", 0.5), hairOnly: true },
  { ...float("hairTransmission", "Transmission", 0.5), hairOnly: true },
  // ADR 0691 §2: a skin graph's scattering (the tint and radius in mm the pre-integrated shading reads per pixel; the
  // subsurface pass blurs with their inline values), translucency and thickness, and the dual-lobe specular. The
  // defaults are the skin shader's.
  vec("vec3", "scatteringColor", "Scattering Color", [0.819608, 0.34902, 0.227451], { color: true, skinOnly: true }),
  { ...float("scatteringRadius", "Scattering Radius (mm)", 3), skinOnly: true },
  { ...float("skinThickness", "Thickness", 1), skinOnly: true },
  { ...float("translucency", "Translucency", 0), skinOnly: true },
  { ...float("skinSpecular", "Specular Intensity", 0.7), skinOnly: true },
  { ...float("skinSecondaryRoughness", "Secondary Roughness", 0.6), skinOnly: true },
  { ...float("lobeMix", "Lobe Mix", 0.15), skinOnly: true },
  // ADR 0785 §5.2: a subsurface graph's mask (how much of the blur applies, 0–1, per pixel); with skin's Thickness.
  { ...float("subsurfaceMask", "Subsurface Mask", 1), subsurfaceOnly: true },
  // ADR 0785 §6.7: a decal graph's occlusion (the DBuffer's mask plane carries it), and how much of each output it lays
  // over the surface (0–1, times its alpha and fades: HDRP's Affect options). Metal, AO and smoothness share the mask
  // plane's one weight, so they share Mask Opacity. Emission Opacity scales what an additive decal emits.
  { ...float("decalAo", "Ambient Occlusion", 1), decalOnly: true },
  { ...float("baseColorOpacity", "Base Color Opacity", 1), decalOnly: true },
  { ...float("normalOpacity", "Normal Opacity", 1), decalOnly: true },
  { ...float("maskOpacity", "Mask Opacity", 1), decalOnly: true },
  { ...float("emissionOpacity", "Emission Opacity", 1), decalOnly: true },
  // ADR 0691 §4: an eye graph's refraction: the eye UV it starts from (centre the pupil; the mesh UV unconnected), the
  // iris plane's depth behind the cornea (mm), the cornea's index and the limbal ring's width (iris radii). UV reads
  // in the rest of the graph see the refracted UV inside the cornea. The defaults are the eye shader's.
  vec("vec2", "eyeIrisUv", "Iris UV", undefined, { bind: "uv", eyeOnly: true }),
  { ...float("irisDepth", "Iris Depth (mm)", 2.5), eyeOnly: true },
  { ...float("corneaIOR", "Cornea IOR", 1.376), eyeOnly: true },
  { ...float("limbalRing", "Limbal Ring", 0.1), eyeOnly: true },
  { ...float("alphaClip", "Alpha Clip", 0), optional: true },
];

/** The sprite targets (ADR 0415), where the sprite nodes work. */
const SPRITE_TARGETS: readonly ShaderGraphTarget[] = ["sprite-lit", "sprite-unlit", "sprite-custom-lit"];

/** The eye target's own defaults for the skin ports it shares (ADR 0691 §4): the sclera's lighter profile (#e6b0a0, 1 mm). */
const EYE_PORT_DEFAULTS: Readonly<Record<string, InputValue>> = { scatteringColor: [0.901961, 0.690196, 0.627451], scatteringRadius: 1 };

/** The subsurface target's modes (ADR 0785 §5.2, the `subsurface` shader's `subsurfaceMode`). */
export const GRAPH_SUBSURFACE_MODES: readonly string[] = ["scatter", "transmission"];

/**
 * The output node's settings for a target (ADR 0785 §5.2): skin, eye and subsurface graphs name a diffusion profile
 * ("" for none: skin and the eye keep their inline scattering, subsurface takes the built-in Skin profile); subsurface
 * graphs also pick their mode.
 */
export function outputSettings(target: ShaderGraphTarget): SettingDef[] {
  if (target !== "skin" && target !== "eye" && target !== "subsurface") return [];
  const profile: SettingDef = { id: "diffusionProfile", label: "Diffusion Profile", kind: "diffusion", default: "" };
  return target === "subsurface" ? [profile, { id: "subsurfaceMode", label: "Mode", kind: "select", options: GRAPH_SUBSURFACE_MODES, default: "scatter" }] : [profile];
}

/** A node's settings in a graph of `target`: its own, then those it has in that target only. */
export function nodeSettings(def: NodeDef, target: ShaderGraphTarget): SettingDef[] {
  const extra = def.targetSettings?.(target);
  return extra?.length ? [...(def.settings ?? []), ...extra] : (def.settings ?? []);
}

/**
 * The output node's ports for a target: lit, physical, skin, eye and subsurface take the lit ports (physical, skin,
 * eye and subsurface their own too; eye skin's as well, with its own defaults; subsurface skin's Thickness); hair
 * (ADR 0691) its own with emission and the normal; unlit only colour
 * and alpha; the sprite targets (ADR 0415) colour and alpha, Sprite Lit also a tangent-space normal and a mask; fog
 * (ADR 0676) Density, Albedo and Emission alone.
 */
export function outputPorts(target: ShaderGraphTarget): PortDef[] {
  if (target === "fog") return OUTPUT_INPUTS.filter((p) => p.fogOnly || p.id === "emission");
  const sprite = target.startsWith("sprite-");
  const ports = OUTPUT_INPUTS.filter((p) => {
    if (p.fogOnly) return false;
    if (p.physicalOnly) return target === "physical";
    if (p.hairOnly) return target === "hair";
    if (p.id === "skinThickness") return target === "skin" || target === "eye" || target === "subsurface";
    if (p.skinOnly) return target === "skin" || target === "eye";
    if (p.eyeOnly) return target === "eye";
    if (p.subsurfaceOnly) return target === "subsurface";
    if (p.decalOnly) return target === "decal";
    if (target === "decal" && (p.vertex || p.id === "refraction")) return false; // a decal is a box over the surface
    if (p.spriteLitOnly) return target === "sprite-lit";
    if (p.id === "normal") return target === "lit" || target === "physical" || target === "hair" || target === "skin" || target === "eye" || target === "subsurface" || target === "decal" || target === "sprite-lit";
    if (p.id === "refraction") return target === "lit" || target === "physical" || target === "unlit";
    if (p.id === "emission" && target === "hair") return true; // hair takes emission and the normal, not metalness or roughness
    if (p.litOnly) return target === "lit" || target === "physical" || target === "skin" || target === "eye" || target === "subsurface" || target === "decal";
    if (p.vertex && sprite) return false; // 2D draws have no vertex stage of their own to offset
    return true;
  });
  return target === "eye" ? ports.map((p) => (p.id in EYE_PORT_DEFAULTS ? { ...p, default: EYE_PORT_DEFAULTS[p.id] } : p)) : ports;
}

export const NODES: readonly NodeDef[] = [
  // Output
  {
    type: OUTPUT_NODE_TYPE,
    title: "Output",
    category: "Output",
    inputs: [...OUTPUT_INPUTS],
    outputs: [],
    ports: (_node, graph) => ({
      inputs: graph.subgraph
        ? graph.subgraph.outputs.map((o) => ({ id: o.name, label: o.name, type: o.type, ...(o.type === "texture" ? {} : { default: 0 }) }))
        : outputPorts(graph.target),
      outputs: [],
    }),
    targetSettings: (target) => outputSettings(target),
    emit: () => ({}),
  },

  // Input
  {
    type: "time",
    title: "Time",
    category: "Input",
    keywords: "animate seconds sine cosine",
    inputs: [],
    outputs: [out("float", "time", "Time"), out("float", "sine", "Sine Time"), out("float", "cosine", "Cosine Time")],
    emit: (c) => ({ time: c.builtin("time"), sine: `sin(${c.builtin("time")})`, cosine: `cos(${c.builtin("time")})` }),
  },
  {
    type: "qualityBranch",
    title: "Quality Branch",
    category: "Input",
    keywords: "quality tier level lod branch performance",
    branch: true,
    inputs: [dyn("low", "Low", 0), dyn("medium", "Medium", 0), dyn("high", "High", 0)],
    outputs: [out("dynamic")],
    emit: (c) => ({ out: c.in[c.shaderLevel] }),
  },
  { type: "uv", title: "UV", category: "Input", keywords: "texcoord coordinates", notInFog: true, inputs: [], outputs: [out("vec2")], emit: (c) => ({ out: c.builtin("uv") }) },
  {
    type: "particleColor",
    title: "Particle Color",
    category: "Input",
    keywords: "vertex color instance particle tint fade",
    notInFog: true,
    inputs: [],
    outputs: [out("vec4", "rgba", "RGBA"), out("vec3", "rgb", "RGB"), out("float", "a", "A")],
    emit: (c) => {
      const v = c.builtin("vertexColor");
      return { rgba: v, rgb: `${v}.rgb`, a: `${v}.a` };
    },
  },
  {
    type: "position",
    title: "Position",
    category: "Input",
    keywords: "vertex world object",
    inputs: [],
    outputs: [out("vec3")],
    settings: [{ id: "space", label: "Space", kind: "select", options: SPACES, default: "object" }],
    emit: (c) => ({ out: c.builtin(c.settings.space === "world" ? "worldPosition" : c.settings.space === "view" ? "viewPosition" : "objectPosition") }),
  },
  {
    type: "normal",
    title: "Normal Vector",
    category: "Input",
    keywords: "normal vertex",
    notInFog: true,
    inputs: [],
    outputs: [out("vec3")],
    settings: [{ id: "space", label: "Space", kind: "select", options: SPACES, default: "world" }],
    emit: (c) => ({ out: c.builtin(c.settings.space === "object" ? "objectNormal" : c.settings.space === "view" ? "viewNormal" : "worldNormal") }),
  },
  { type: "viewDirection", title: "View Direction", category: "Input", keywords: "camera eye", notInFog: true, inputs: [], outputs: [out("vec3")], emit: (c) => ({ out: c.builtin("viewDirection") }) },
  {
    type: "screenPosition",
    title: "Screen Position",
    category: "Input",
    keywords: "fragcoord pixel",
    notInFog: true,
    fragmentOnly: true,
    inputs: [],
    outputs: [out("vec2")],
    emit: (c) => ({ out: `(${c.builtin("pixel")} / ${c.builtin("resolution")})` }),
  },
  { type: "float", title: "Float", category: "Input", keywords: "number constant value vector1", inputs: [float("x", "X", 0)], outputs: [out("float")], emit: (c) => ({ out: c.in.x }) },
  {
    type: "vector2",
    title: "Vector 2",
    category: "Input",
    keywords: "constant",
    inputs: [float("x", "X"), float("y", "Y")],
    outputs: [out("vec2")],
    emit: (c) => ({ out: `${c.typeName("vec2")}(${c.in.x}, ${c.in.y})` }),
  },
  {
    type: "vector3",
    title: "Vector 3",
    category: "Input",
    keywords: "constant",
    inputs: [float("x", "X"), float("y", "Y"), float("z", "Z")],
    outputs: [out("vec3")],
    emit: (c) => ({ out: `${c.typeName("vec3")}(${c.in.x}, ${c.in.y}, ${c.in.z})` }),
  },
  {
    type: "vector4",
    title: "Vector 4",
    category: "Input",
    keywords: "constant",
    inputs: [float("x", "X"), float("y", "Y"), float("z", "Z"), float("w", "W")],
    outputs: [out("vec4")],
    emit: (c) => ({ out: `${c.typeName("vec4")}(${c.in.x}, ${c.in.y}, ${c.in.z}, ${c.in.w})` }),
  },
  {
    type: "color",
    title: "Color",
    category: "Input",
    keywords: "constant rgb rgba",
    inputs: [],
    outputs: [out("vec4")],
    settings: [{ id: "color", label: "Color", kind: "color", default: "#ffffff" }],
    emit: (c) => ({ out: c.color(c.settings.color) }),
  },
  {
    type: "property",
    title: "Property",
    category: "Input",
    keywords: "blackboard exposed parameter",
    inputs: [],
    outputs: [out("float")],
    settings: [{ id: "property", label: "Property", kind: "property", default: "" }],
    ports: (node, graph) => {
      const p = graph.properties.find((q) => q.name === node.settings?.property);
      return { inputs: [], outputs: [{ id: "out", label: p ? p.name : "Out", type: p ? propertyType(p.type) : "float" }] };
    },
    emit: (c) => {
      const p = c.property(c.settings.property ?? "");
      if (!p) {
        c.problem(c.settings.property ? `there's no property "${c.settings.property}"` : "pick a property");
        return { out: "0.0" };
      }
      return { out: p.uniform };
    },
  },
  {
    type: "keyword",
    title: "Keyword",
    category: "Input",
    keywords: "variant define switch feature toggle multi_compile shader_feature ifdef",
    notInFog: true,
    inputs: [dyn("on", "On", 1), dyn("off", "Off", 0)],
    outputs: [out("dynamic")],
    settings: [{ id: "keyword", label: "Keyword", kind: "keyword", default: "" }],
    // An enum keyword has an input per value; a boolean one On and Off (ADR 0106).
    ports: (node, graph) => {
      const k = graph.keywords?.find((q) => q.name === node.settings?.keyword);
      return { inputs: k?.values ? k.values.map((v, i) => dyn(v, v, i)) : [dyn("on", "On", 1), dyn("off", "Off", 0)], outputs: [out("dynamic")] };
    },
    emit: (c) => {
      const k = c.keyword(c.settings.keyword ?? "");
      if (!k) {
        c.problem(c.settings.keyword ? `there's no keyword "${c.settings.keyword}"` : "pick a keyword");
        return { out: c.in.off ?? Object.values(c.in)[0] ?? "0.0" };
      }
      // In a sub-graph the ports follow the sub-graph's keyword, while the outer graph's keyword of that name wins: when
      // the two differ (on/off against an enum, other values), there's no input for some of the keyword's values.
      if (!(k.values ?? ["on", "off"]).every((v) => v in c.in)) {
        c.problem(`the keyword "${c.settings.keyword}" has other values in the graph than here; this node reads its first input`);
        return { out: Object.values(c.in)[0] ?? "0.0" };
      }
      // The constant is fixed per variant, so the shader compiler keeps only the branch taken.
      if (!k.values) return { out: `select(${c.in.off}, ${c.in.on}, ${k.constant})` };
      let e = c.in[k.values[0]];
      k.values.slice(1).forEach((v, i) => (e = `select(${e}, ${c.in[v]}, ${k.constant} == ${i + 1}u)`));
      return { out: e };
    },
  },
  {
    type: "sampleTexture",
    title: "Sample Texture 2D",
    category: "Input",
    keywords: "texture image sampler map",
    notInFog: true,
    inputs: [{ id: "texture", label: "Texture", type: "texture" }, uvIn()],
    outputs: [out("vec4", "rgba", "RGBA"), out("vec3", "rgb", "RGB"), out("float", "r", "R"), out("float", "g", "G"), out("float", "b", "B"), out("float", "a", "A")],
    settings: [
      { id: "texture", label: "Texture", kind: "texture", default: "" },
      { id: "type", label: "Type", kind: "select", options: ["default", "normal"], default: "default" },
    ],
    emit: (c) => {
      const normal = c.settings.type === "normal";
      c.sampleMode(c.in.texture, normal);
      const s = c.sample(c.in.texture, c.in.uv);
      // Normal maps hold tangent-space directions as 0–1 colours: unpack them to -1…1.
      const rgb = normal ? `(${s}.rgb * 2.0 - 1.0)` : `${s}.rgb`;
      return { rgba: normal ? `${c.typeName("vec4")}(${rgb}, ${s}.a)` : s, rgb, r: `${rgb}.r`, g: `${rgb}.g`, b: `${rgb}.b`, a: `${s}.a` };
    },
  },
  // Sprite (ADR 0415): what 2D draws give a sprite graph.
  {
    type: "spriteTexture",
    title: "Sprite Texture",
    category: "Sprite",
    keywords: "sprite main texture 2d image tile",
    inputs: [],
    outputs: [out("texture", "out", "Texture")],
    targets: SPRITE_TARGETS,
    emit: (c) => ({ out: c.drawTexture("@sprite") }),
  },
  {
    type: "secondaryTexture",
    title: "Secondary Texture",
    category: "Sprite",
    keywords: "sprite secondary normal mask map custom 2d",
    inputs: [],
    outputs: [out("texture", "out", "Texture")],
    settings: [{ id: "name", label: "Name", kind: "text", default: "normalMap" }],
    targets: SPRITE_TARGETS,
    emit: (c) => {
      const name = (c.settings.name ?? "").trim();
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) c.problem("the name should be a secondary texture's name (letters, digits and _)");
      return { out: c.drawTexture(`@secondary:${name}`) };
    },
  },
  {
    type: "lightColor2D",
    title: "2D Light Color",
    category: "Sprite",
    keywords: "light 2d color custom lit",
    inputs: [],
    outputs: [out("vec3", "out", "Color")],
    fragmentOnly: true,
    targets: ["sprite-custom-lit"],
    emit: (c) => ({ out: c.builtin("lightColor2D") }),
  },
  {
    type: "lightDirection2D",
    title: "2D Light Direction",
    category: "Sprite",
    keywords: "light 2d direction normal custom lit",
    inputs: [],
    outputs: [out("vec3", "out", "Direction")],
    fragmentOnly: true,
    targets: ["sprite-custom-lit"],
    emit: (c) => ({ out: c.builtin("lightDirection2D") }),
  },
  // ADR 0691 §1: parallax occlusion for lit graphs: the UV a height map's surface shows at this pixel, for the graph's
  // other samples. Height in red (white high); Scale in UV units, as a material's heightScale; Steps at most 64.
  {
    type: "parallaxOcclusion",
    title: "Parallax Occlusion",
    category: "Input",
    keywords: "parallax pom height displacement depth bump uv offset",
    targets: ["lit", "physical", "hair"],
    fragmentOnly: true,
    inputs: [{ id: "texture", label: "Height", type: "texture" }, uvIn(), float("scale", "Scale", 0.05), float("steps", "Steps", 16)],
    outputs: [out("vec2", "uv", "UV")],
    settings: [{ id: "texture", label: "Height", kind: "texture", default: "" }],
    emit: (c) => {
      c.sampleMode(c.in.texture, true);
      c.helper("parallaxOcclusion");
      const frame = `mycoTangentFrame(${c.builtin("worldPosition")}, ${c.builtin("worldNormal")}, ${c.in.uv})`;
      // WGSL hands a texture on with its sampler (`<name>Sampler`), as Sub Graph functions take them.
      return { uv: `mycoParallaxOcclusion(${c.in.texture}, ${c.in.texture}Sampler, ${c.in.uv}, ${frame}, ${c.builtin("viewDirection")}, ${c.in.scale}, ${c.in.steps})` };
    },
  },
  {
    type: "textureAsset",
    title: "Texture 2D Asset",
    category: "Input",
    keywords: "texture image asset sampler",
    notInFog: true,
    inputs: [],
    outputs: [out("texture", "out", "Texture")],
    settings: [{ id: "texture", label: "Texture", kind: "texture", default: "" }],
    emit: (c) => ({ out: c.texture(c.settings.texture ?? "") }),
  },
  {
    type: "subgraph",
    title: "Sub Graph",
    category: "Input",
    keywords: "subgraph function reuse",
    inputs: [],
    outputs: [],
    settings: [{ id: "subgraph", label: "Sub Graph", kind: "subgraph", default: "" }],
    ports: (node) => {
      const r = resolveSubGraph(node.settings?.subgraph ?? "");
      if (!r?.graph) return { inputs: [], outputs: [] };
      return { inputs: r.graph.properties.map(propertyPort), outputs: (r.graph.subgraph?.outputs ?? []).map((o) => ({ id: o.name, label: o.name, type: o.type })) };
    },
    emit: () => ({}), // expanded inline by the compiler
  },
  {
    type: "customFunction",
    title: "Custom Function",
    category: "Input",
    keywords: "glsl code custom function",
    notInFog: true,
    inputs: [],
    outputs: [],
    ports: (node) => ({
      inputs: (node.function?.inputs ?? []).map((p) => ({ id: p.name, label: p.name, type: p.type, default: 0 })),
      outputs: (node.function?.outputs ?? []).map((p) => ({ id: p.name, label: p.name, type: p.type })),
    }),
    emit: () => ({}), // emitted as a function by the compiler
  },

  // Math
  binary("add", "Add", (a, b) => `(${a} + ${b})`, 0, 0, "plus sum +"),
  binary("subtract", "Subtract", (a, b) => `(${a} - ${b})`, 0, 0, "minus difference -"),
  binary("multiply", "Multiply", (a, b) => `(${a} * ${b})`, 1, 1, "times product scale *"),
  binary("divide", "Divide", (a, b) => `(${a} / ${b})`, 1, 1, "quotient /"),
  binary("power", "Power", (a, b) => `pow(${a}, ${b})`, 1, 2, "exponent pow"),
  binary("minimum", "Minimum", (a, b) => `min(${a}, ${b})`, 0, 0, "min"),
  binary("maximum", "Maximum", (a, b) => `max(${a}, ${b})`, 0, 0, "max"),
  modulo(),
  binary("step", "Step", (a, b) => `step(${a}, ${b})`, 0.5, 0, "threshold edge"),
  unary("squareRoot", "Square Root", (a) => `sqrt(${a})`, "sqrt"),
  unary("absolute", "Absolute", (a) => `abs(${a})`, "abs"),
  { ...unary("negate", "Negate", (a) => `(-${a})`, "minus invert"), emit: (c) => ({ out: `(-(${c.in.in}))` }) }, // WGSL: a literal like -1.0 must not form "--"
  unary("oneMinus", "One Minus", (a) => `(1.0 - ${a})`, "invert"),
  // Unconnected, In is 1 (as Unity's node): a constant 1.0 / 0.0 is a WGSL compile error, so a 0 default made a newly placed node break its graph.
  { ...unary("reciprocal", "Reciprocal", (a) => `(1.0 / ${a})`, "inverse"), inputs: [dyn("in", "In", 1)] },
  unary("sine", "Sine", (a) => `sin(${a})`, "sin wave"),
  unary("cosine", "Cosine", (a) => `cos(${a})`, "cos wave"),
  unary("fraction", "Fraction", (a) => `fract(${a})`, "fract"),
  unary("floor", "Floor", (a) => `floor(${a})`),
  unary("ceiling", "Ceiling", (a) => `ceil(${a})`, "ceil"),
  unary("round", "Round", (a) => `floor(${a} + 0.5)`),
  unary("sign", "Sign", (a) => `sign(${a})`),
  // clamp wants vector bounds for a vector. Never `saturate`: KSL (fog graphs) has none, and in a material Babylon's own
  // includes declare `fn saturate(x: f32)`, which hides WGSL's built-in, so a vector argument doesn't compile there.
  { ...unary("saturate", "Saturate", (a) => `clamp(${a}, 0.0, 1.0)`, "clamp01"), emit: (c) => ({ out: c.type === "float" ? `clamp(${c.in.in}, 0.0, 1.0)` : `clamp(${c.in.in}, ${c.typeName(c.type)}(0.0), ${c.typeName(c.type)}(1.0))` }) },
  {
    type: "clamp",
    title: "Clamp",
    category: "Math",
    keywords: "limit range",
    inputs: [dyn("in", "In", 0), dyn("min", "Min", 0), dyn("max", "Max", 1)],
    outputs: [out("dynamic")],
    emit: (c) => ({ out: `clamp(${c.in.in}, ${c.in.min}, ${c.in.max})` }),
  },
  {
    type: "lerp",
    title: "Lerp",
    category: "Math",
    keywords: "mix blend interpolate",
    inputs: [dyn("a", "A", 0), dyn("b", "B", 1), dyn("t", "T", 0.5)],
    outputs: [out("dynamic")],
    emit: (c) => ({ out: `mix(${c.in.a}, ${c.in.b}, ${c.in.t})` }),
  },
  {
    type: "smoothstep",
    title: "Smoothstep",
    category: "Math",
    keywords: "smooth threshold",
    inputs: [dyn("edge1", "Edge 1", 0), dyn("edge2", "Edge 2", 1), dyn("in", "In", 0)],
    outputs: [out("dynamic")],
    emit: (c) => ({ out: `smoothstep(${c.in.edge1}, ${c.in.edge2}, ${c.in.in})` }),
  },
  {
    type: "remap",
    title: "Remap",
    category: "Math",
    keywords: "range map",
    inputs: [dyn("in", "In", 0), dyn("inMin", "In Min", -1), dyn("inMax", "In Max", 1), dyn("outMin", "Out Min", 0), dyn("outMax", "Out Max", 1)],
    outputs: [out("dynamic")],
    emit: (c) => ({ out: `(${c.in.outMin} + (${c.in.in} - ${c.in.inMin}) * (${c.in.outMax} - ${c.in.outMin}) / (${c.in.inMax} - ${c.in.inMin}))` }),
  },

  // Vector
  {
    type: "split",
    title: "Split",
    category: "Vector",
    keywords: "components channels rgba xyzw",
    inputs: [vec("vec4", "in", "In", [0, 0, 0, 0])],
    outputs: [out("float", "r", "R"), out("float", "g", "G"), out("float", "b", "B"), out("float", "a", "A")],
    emit: (c) => ({ r: `${c.in.in}.x`, g: `${c.in.in}.y`, b: `${c.in.in}.z`, a: `${c.in.in}.w` }),
  },
  {
    type: "combine",
    title: "Combine",
    category: "Vector",
    keywords: "append components channels",
    inputs: [float("r", "R"), float("g", "G"), float("b", "B"), float("a", "A")],
    outputs: [out("vec4", "rgba", "RGBA"), out("vec3", "rgb", "RGB"), out("vec2", "rg", "RG")],
    emit: (c) => ({ rgba: `${c.typeName("vec4")}(${c.in.r}, ${c.in.g}, ${c.in.b}, ${c.in.a})`, rgb: `${c.typeName("vec3")}(${c.in.r}, ${c.in.g}, ${c.in.b})`, rg: `${c.typeName("vec2")}(${c.in.r}, ${c.in.g})` }),
  },
  {
    type: "swizzle",
    title: "Swizzle",
    category: "Vector",
    keywords: "channels mask reorder",
    inputs: [vec("vec4", "in", "In", [0, 0, 0, 0])],
    outputs: [out("vec4")],
    settings: [{ id: "mask", label: "Mask", kind: "text", default: "xyzw" }],
    ports: (node) => {
      const mask = (node.settings?.mask ?? "xyzw").toLowerCase();
      return { inputs: [vec("vec4", "in", "In", [0, 0, 0, 0])], outputs: [out(SWIZZLE.test(mask) ? swizzleType(mask) : "vec4")] };
    },
    emit: (c) => {
      let mask = (c.settings.mask ?? "xyzw").toLowerCase();
      if (!SWIZZLE.test(mask)) {
        c.problem(`"${mask}" isn't a swizzle mask (1–4 of xyzw or rgba); using xyzw`);
        mask = "xyzw";
      }
      return { out: `${c.in.in}.${mask}` };
    },
  },
  {
    type: "dot",
    title: "Dot Product",
    category: "Vector",
    keywords: "dot",
    inputs: [dyn("a", "A", 0), dyn("b", "B", 0)],
    outputs: [out("float")],
    // WGSL's dot takes vectors only; for two numbers it is their product.
    emit: (c) => ({ out: c.type === "float" ? `(${c.in.a} * ${c.in.b})` : `dot(${c.in.a}, ${c.in.b})` }),
  },
  {
    type: "cross",
    title: "Cross Product",
    category: "Vector",
    keywords: "cross",
    inputs: [vec("vec3", "a", "A", [0, 0, 0]), vec("vec3", "b", "B", [0, 0, 0])],
    outputs: [out("vec3")],
    emit: (c) => ({ out: `cross(${c.in.a}, ${c.in.b})` }),
  },
  {
    type: "normalize",
    title: "Normalize",
    category: "Vector",
    keywords: "unit",
    inputs: [dyn("in", "In", 0)],
    outputs: [out("dynamic")],
    // WGSL's normalize takes vectors only; a number normalizes to its sign.
    emit: (c) => ({ out: c.type === "float" ? `sign(${c.in.in})` : `normalize(${c.in.in})` }),
  },
  { type: "length", title: "Length", category: "Vector", keywords: "magnitude", inputs: [dyn("in", "In", 0)], outputs: [out("float")], emit: (c) => ({ out: `length(${c.in.in})` }) },
  { type: "distance", title: "Distance", category: "Vector", inputs: [dyn("a", "A", 0), dyn("b", "B", 0)], outputs: [out("float")], emit: (c) => ({ out: `distance(${c.in.a}, ${c.in.b})` }) },
  {
    type: "reflect",
    title: "Reflection",
    category: "Vector",
    keywords: "reflect mirror",
    inputs: [vec("vec3", "in", "In", [0, 0, 0]), vec("vec3", "normal", "Normal", [0, 1, 0])],
    outputs: [out("vec3")],
    // KSL has no reflect (its JavaScript runner neither), so it's spelled out there: I − 2·dot(N, I)·N.
    emit: (c) => ({ out: c.language === "wgsl" ? `reflect(${c.in.in}, ${c.in.normal})` : `(${c.in.in} - ${c.in.normal} * (2.0 * dot(${c.in.normal}, ${c.in.in})))` }),
  },
  {
    type: "tilingOffset",
    title: "Tiling And Offset",
    category: "Vector",
    keywords: "uv repeat scroll",
    inputs: [uvIn(), vec("vec2", "tiling", "Tiling", [1, 1]), vec("vec2", "offset", "Offset", [0, 0])],
    outputs: [out("vec2")],
    emit: (c) => ({ out: `(${c.in.uv} * ${c.in.tiling} + ${c.in.offset})` }),
  },
  {
    type: "rotate",
    title: "Rotate",
    category: "Vector",
    keywords: "uv spin radians",
    inputs: [uvIn(), vec("vec2", "center", "Center", [0.5, 0.5]), float("rotation", "Rotation", 0)],
    outputs: [out("vec2")],
    emit: (c) => {
      c.helper("rotate");
      return { out: `mycoRotate(${c.in.uv}, ${c.in.center}, ${c.in.rotation})` };
    },
  },

  // Color
  {
    type: "saturation",
    title: "Saturation",
    category: "Color",
    keywords: "desaturate grayscale",
    inputs: [vec("vec3", "in", "In", [1, 1, 1], { color: true }), float("saturation", "Saturation", 1)],
    outputs: [out("vec3")],
    emit: (c) => {
      const v3 = c.typeName("vec3");
      return { out: `mix(${v3}(dot(${c.in.in}, ${v3}(0.2126729, 0.7151522, 0.072175))), ${c.in.in}, ${c.in.saturation})` };
    },
  },
  {
    type: "hue",
    title: "Hue",
    category: "Color",
    keywords: "hsv shift",
    inputs: [vec("vec3", "in", "In", [1, 1, 1], { color: true }), float("offset", "Offset", 0)],
    outputs: [out("vec3")],
    emit: (c) => {
      c.helper("hsv");
      return { out: `mycoHsvToRgb(mycoRgbToHsv(${c.in.in}) + ${c.typeName("vec3")}(${c.in.offset}, 0.0, 0.0))` };
    },
  },
  {
    type: "contrast",
    title: "Contrast",
    category: "Color",
    inputs: [vec("vec3", "in", "In", [1, 1, 1], { color: true }), float("contrast", "Contrast", 1)],
    outputs: [out("vec3")],
    emit: (c) => ({ out: `((${c.in.in} - 0.21763764) * ${c.in.contrast} + 0.21763764)` }),
  },
  { type: "invertColors", title: "Invert Colors", category: "Color", keywords: "negative", inputs: [dyn("in", "In", 0)], outputs: [out("dynamic")], emit: (c) => ({ out: `(1.0 - ${c.in.in})` }) },

  // Noise
  {
    type: "simpleNoise",
    title: "Simple Noise",
    category: "Noise",
    keywords: "value noise random",
    inputs: [uvIn(), float("scale", "Scale", 500)],
    outputs: [out("float")],
    emit: (c) => {
      c.helper("simpleNoise");
      return { out: `mycoSimpleNoise(${c.in.uv}, ${c.in.scale})` };
    },
  },
  {
    type: "gradientNoise",
    title: "Gradient Noise",
    category: "Noise",
    keywords: "perlin",
    inputs: [uvIn(), float("scale", "Scale", 10)],
    outputs: [out("float")],
    emit: (c) => {
      c.helper("gradientNoise");
      return { out: `mycoGradientNoise(${c.in.uv}, ${c.in.scale})` };
    },
  },
  {
    type: "voronoi",
    title: "Voronoi",
    category: "Noise",
    keywords: "cells worley cellular",
    inputs: [uvIn(), float("angleOffset", "Angle Offset", 2), float("cellDensity", "Cell Density", 5)],
    outputs: [out("float", "out", "Out"), out("float", "cells", "Cells")],
    emit: (c) => {
      c.helper("voronoi");
      const v = `mycoVoronoi(${c.in.uv}, ${c.in.angleOffset}, ${c.in.cellDensity})`;
      return { out: `${v}.x`, cells: `${v}.y` };
    },
  },
  {
    // ADR 0676: fractal value noise of a 3D point, 0…1 with mean ½ (the fog graphs' noise keeps the fog's average).
    type: "noise3D",
    title: "Noise 3D",
    category: "Noise",
    keywords: "value noise 3d fractal fbm volume fog cloud",
    inputs: [vec("vec3", "position", "Position", undefined, { bind: "worldPosition" }), float("scale", "Scale", 1)],
    outputs: [out("float")],
    settings: [{ id: "octaves", label: "Octaves", kind: "select", options: ["1", "2", "3", "4"], default: "3" }],
    emit: (c) => {
      c.helper("noise3D");
      const octaves = Math.min(4, Math.max(1, Math.round(Number(c.settings.octaves)) || 3));
      return { out: `mycoNoise3D(${c.in.position}, ${c.in.scale}, ${octaves}.0)` };
    },
  },

  // Lighting
  {
    type: "fresnel",
    title: "Fresnel Effect",
    category: "Lighting",
    keywords: "rim edge glow",
    notInFog: true,
    fragmentOnly: true,
    inputs: [vec("vec3", "normal", "Normal", undefined, { bind: "worldNormal" }), vec("vec3", "viewDir", "View Dir", undefined, { bind: "viewDirection" }), float("power", "Power", 1)],
    outputs: [out("float")],
    emit: (c) => ({ out: `pow(1.0 - clamp(dot(normalize(${c.in.normal}), normalize(${c.in.viewDir})), 0.0, 1.0), ${c.in.power})` }),
  },
  {
    type: "mainLightDirection",
    title: "Main Light Direction",
    category: "Lighting",
    keywords: "sun directional light",
    notInFog: true,
    fragmentOnly: true,
    inputs: [],
    outputs: [out("vec3")],
    emit: (c) => {
      c.helper("mainLight");
      return { out: "mycoMainLightDirection()" };
    },
  },
  {
    type: "mainLightColor",
    title: "Main Light Color",
    category: "Lighting",
    keywords: "sun directional light intensity",
    notInFog: true,
    fragmentOnly: true,
    inputs: [],
    outputs: [out("vec3")],
    emit: (c) => {
      c.helper("mainLight");
      return { out: "mycoMainLightColor()" };
    },
  },
  {
    type: "lambert",
    title: "Lambert",
    category: "Lighting",
    keywords: "diffuse ndotl toon lighting",
    notInFog: true,
    fragmentOnly: true,
    inputs: [vec("vec3", "normal", "Normal", undefined, { bind: "worldNormal" })],
    outputs: [out("float")],
    emit: (c) => {
      c.helper("mainLight");
      return { out: `max(dot(normalize(${c.in.normal}), mycoMainLightDirection()), 0.0)` };
    },
  },

  // Fog (ADR 0676): the Fog's or a FogVolume's values, which reach a fog graph's function as its parameters s0…s3
  // (`fogGraph.ts`). Fog: s0 = (albedo, 0), s1 = (height-fog density or 0, base, falloff, 0); FogVolume: s0 = (colour,
  // density), s1 = (falloff, 0, 0, 0); both: s2 = (noise, noise scale, 0, 0), s3 = (wind, 0).
  {
    type: "fogSettings",
    title: "Fog Settings",
    category: "Fog",
    keywords: "fog volume color density noise scale wind settings component",
    targets: ["fog"],
    inputs: [],
    outputs: [out("vec3", "color", "Color"), out("float", "density", "Density"), out("float", "noise", "Noise"), out("float", "noiseScale", "Noise Scale"), out("vec3", "wind", "Wind")],
    emit: () => ({ color: "s0.xyz", density: "s0.w", noise: "s2.x", noiseScale: "s2.y", wind: "s3.xyz" }),
  },
  {
    // ADR 0110's density at a point (`fog/analyticFog.ts`'s mycoHeightFogDensity): zero while the Fog's height fog is off.
    type: "heightFog",
    title: "Height Fog",
    category: "Fog",
    keywords: "fog height altitude exponential density falloff",
    targets: ["fog"],
    inputs: [vec("vec3", "position", "Position", undefined, { bind: "worldPosition" })],
    outputs: [out("float", "density", "Density")],
    emit: (c) => ({ density: `(max(0.0, s1.x) * exp(-max(1e-4, s1.z) * max(0.0, ${c.in.position}.y - s1.y)))` }),
  },
  {
    // ADR 0672's profile in a volume's unit sphere (`fog/analyticFog.ts`'s mycoFogVolumeDensityAt): 1 − falloff·r² inside, 0 outside.
    type: "fogVolumeShape",
    title: "Fog Volume Shape",
    category: "Fog",
    keywords: "fog volume shape sphere ellipsoid falloff inside",
    targets: ["fog"],
    inputs: [vec("vec3", "position", "Position", undefined, { bind: "objectPosition" })],
    outputs: [out("float", "shape", "Shape"), out("float", "inside", "Inside")],
    emit: (c) => {
      const r2 = `dot(${c.in.position}, ${c.in.position})`;
      return { shape: `select(0.0, max(0.0, 1.0 - clamp(s1.x, 0.0, 1.0) * ${r2}), ${r2} < 1.0)`, inside: `select(0.0, 1.0, ${r2} < 1.0)` };
    },
  },
];

const BY_TYPE = new Map(NODES.map((n) => [n.type, n]));

/** A node type's definition, or undefined for an unknown type. */
export const nodeDef = (type: string): NodeDef | undefined => BY_TYPE.get(type);

/** True when a node works in graphs of `target`: its `targets` (ADR 0415) take it, and in fog graphs it isn't `notInFog` (ADR 0676). */
export const nodeWorksIn = (def: NodeDef, target: ShaderGraphTarget): boolean => (!def.targets || def.targets.includes(target)) && !(target === "fog" && def.notInFog);

/** A node's ports as they are now (some depend on its settings or the graph). */
export function nodePorts(node: GraphNode, graph: ShaderGraph): { inputs: PortDef[]; outputs: PortDef[] } {
  const def = nodeDef(node.type);
  if (!def) return { inputs: [], outputs: [] };
  return def.ports ? def.ports(node, graph) : { inputs: def.inputs, outputs: def.outputs };
}

/** A setting's value on a node, or its default. */
export function settingValue(node: GraphNode, setting: SettingDef): string {
  return node.settings?.[setting.id] ?? setting.default;
}

export const PORT_SIZE: Record<Exclude<ValueType, "texture">, number> = { float: 1, vec2: 2, vec3: 3, vec4: 4 };

/** True if an output of type `from` may connect to an input of type `to` (textures only to textures). */
export function canConnectTypes(from: PortType, to: PortType): boolean {
  return (from === "texture") === (to === "texture");
}
