/**
 * The render core's side of the shader graph compiler (CM3 task D6): built-in expressions, uniforms, textures and
 * helpers as code placed in the slots of the core's four templates reads them (`docs/design/0827-render-core/layouts.md`
 * §15; `wgsl.ts` is Babylon's twin). Pure TypeScript.
 *
 * What differs from Babylon's dialect:
 * - **The vertex and fragment stages are one module.** All module-scope text is in the vertex declarations, each
 *   function once; the fragment declarations are empty.
 * - A vertex slot sees `vertex: ptr<function, VertexCtx>`, a surface slot `surface: ptr<function, SurfaceCtx>`. The
 *   object-space position and normal reach the fragment stage in the shader's own varyings, `own0.xyz` and `own1.xyz`.
 * - **The material's values are a uniform struct**, `uniforms`, at group 1 binding 9 ({@link coreValueLayout} has its
 *   offsets), and its textures at the material's own slots 4 to 9 ({@link CORE_TEXTURE_FIRST}), in the order of the
 *   compiled uniforms.
 * - The frame's values are read through functions ({@link FRAME_FUNCTIONS}) declared where the code calls them. **The
 *   shadow casters have no view**: there the time, the target's size, the eye and the view matrix read zero.
 * - The screen's y derivative runs against Babylon's (its targets are drawn the other way up), so the tangent frame
 *   negates it, and the pixel's y runs up from the bottom, as Babylon's does.
 * - What the core cannot read yet reads zero and is a named problem: the main light (CM4), the 2D lights (D16), the
 *   vertex colour in the vertex stage (the slots' vertex context has none).
 */
import { keywordConstantsWgsl } from "../../scene/shaderKeywords";
import { ident, type CompiledUniform, type GraphLanguage, type WalkStage } from "./graphWalk";
import type { Builtin, FrameValue, ShaderStage } from "./nodes";
import type { SurfaceDialect } from "./surfaceDialect";
import { isFrameValue, sampleWgsl, wgslType } from "./wgsl";
import { HELPERS_WGSL, type HelperName } from "./wgslHelpers";

/** The material's first own texture slot, and how many a shader's textures may take (10 and 11 are the draws' own). */
export const CORE_TEXTURE_FIRST = 4;
export const CORE_TEXTURES_MOST = 6;
/** The most bytes a material's own block holds (`render_shader::geometry::binding::OWN_VALUES_BYTES_MOST`). */
export const CORE_VALUES_BYTES_MOST = 1024;

/** Group 1's bindings (`render_shader::geometry::binding`): the material's block, its first own texture; a sampler follows its texture. */
const VALUES_BINDING = 9;
const TEXTURE_BINDING = 10;

/** A number property's place in the material's block. */
export interface CoreValue {
  readonly uniform: CompiledUniform;
  /** Bytes from the block's start. */
  readonly offset: number;
  /** How many floats it holds. */
  readonly size: number;
}

const VALUE_SIZES = { float: 1, vec2: 2, vec3: 3, vec4: 4 } as const;
const align = (n: number, to: number): number => Math.ceil(n / to) * to;

/** Where WGSL's layout puts each number of `uniforms` in the `uniforms` struct, and the struct's bytes (0: no numbers). */
export function coreValueLayout(uniforms: readonly CompiledUniform[]): { values: CoreValue[]; bytes: number } {
  const values: CoreValue[] = [];
  let end = 0;
  for (const uniform of uniforms) {
    if (uniform.type === "sampler2D") continue;
    const size = VALUE_SIZES[uniform.type];
    const offset = align(end, (size === 3 ? 4 : size) * 4);
    values.push({ uniform, offset, size });
    end = offset + size * 4;
  }
  return { values, bytes: align(end, 16) };
}

const V_WORLD = "(mycoWorldMatrix(vertex.instance) * vec4f(vertex.pos_local, 1.0))";
const V_NORMAL = "(mycoWorldMatrix(vertex.instance) * vec4f(vertex.normal, 0.0))";

/** The core builtin table: `BUILTINS_WGSL`'s twin over the slots' contexts; null: not readable there. */
export const BUILTINS_CORE: Record<ShaderStage, Record<Builtin, string | null>> = {
  vertex: {
    uv: "vertex.uv",
    objectPosition: "vertex.pos_local",
    worldPosition: `${V_WORLD}.xyz`,
    viewPosition: `(mycoViewMatrix() * ${V_WORLD}).xyz`,
    objectNormal: "mycoFaceNormal(vertex.normal)",
    worldNormal: `mycoFaceNormal(${V_NORMAL}.xyz)`,
    viewNormal: `mycoFaceNormal((mycoViewMatrix() * ${V_NORMAL}).xyz)`,
    viewDirection: `mycoFaceNormal(mycoEye() - ${V_WORLD}.xyz)`,
    vertexColor: null,
  },
  fragment: {
    uv: "surface.uv",
    objectPosition: "surface.own0.xyz",
    worldPosition: "surface.pos_w",
    viewPosition: "(mycoViewMatrix() * vec4f(surface.pos_w, 1.0)).xyz",
    objectNormal: "mycoFaceNormal(surface.own1.xyz)",
    worldNormal: "mycoFaceNormal(surface.normal_w)",
    viewNormal: "mycoFaceNormal((mycoViewMatrix() * vec4f(surface.normal_w, 0.0)).xyz)",
    viewDirection: "mycoFaceNormal(mycoEye() - surface.pos_w)",
    vertexColor: "mycoVColor",
  },
};

const FRAME_VALUES_CORE: Record<FrameValue, string | null> = {
  time: "mycoTime()",
  resolution: "mycoResolution()",
  pixel: "mycoPixel(surface.pos_w)",
  lightColor2D: null,
  lightDirection2D: null,
};

/** `scene` in the two scene templates, `caster` in the two shadow casters. */
const byTemplate = (scene: string, caster: string): string => `#if defined(TEMPLATE_CASTER) || defined(TEMPLATE_LOCAL_CASTER)\n  ${caster}\n#else\n  ${scene}\n#endif`;

/** Functions of the frame's values, by name: each is declared where the code calls it. */
export const FRAME_FUNCTIONS: Readonly<Record<string, string>> = {
  mycoTime: `fn mycoTime() -> f32 {\n${byTemplate("return view.time;", "return 0.0;")}\n}`,
  mycoResolution: `fn mycoResolution() -> vec2f {\n${byTemplate("return view.size;", "return vec2f(0.0);")}\n}`,
  mycoEye: `fn mycoEye() -> vec3f {\n${byTemplate("return view.eye.xyz;", "return vec3f(0.0);")}\n}`,
  mycoViewMatrix: `fn mycoViewMatrix() -> mat4x4f {\n${byTemplate("return view.view;", "return mat4x4f();")}\n}`,
  // The pixel at a world position, y up from the bottom as Babylon's fragment position runs.
  mycoPixel: `fn mycoPixel(world: vec3f) -> vec2f {\n${byTemplate("let clip = view.view_projection * vec4f(world, 1.0);\n  return (clip.xy / clip.w * 0.5 + 0.5) * view.size;", "return vec2f(0.0);")}\n}`,
  // A kind that places the vertex itself (a crowd) has a matrix of its own (`render_shader::frame::KIND_WORLD`).
  mycoWorldMatrix: `fn mycoWorldMatrix(instance: u32) -> mat4x4f {\n#if defined(KIND_WORLD)\n  return kind_world();\n${byTemplate("return instances[instance].world;", "return worlds[instance];").replace("#if", "#elif")}\n}`,
  // A zero vector (a mesh without normals, a caster's missing normal) stays zero.
  mycoFaceNormal: `fn mycoFaceNormal(n: vec3f) -> vec3f {\n  let length2 = dot(n, n);\n  return select(n * inverseSqrt(length2), vec3f(0.0), length2 == 0.0);\n}`,
};

const calls = (text: string, name: string): boolean => new RegExp(`\\b${name}\\s*\\(`).test(text);

/** The core's text of a graph helper: the tangent frame's y derivative runs as Babylon's. */
const coreHelper = (h: HelperName): string => (h === "tangentFrame" ? HELPERS_WGSL[h].replaceAll("dpdy(", "-dpdy(") : HELPERS_WGSL[h]);

/** A project's own WGSL with the documented shared uniforms read as the core has them. */
const sharedUniforms = (code: string): string => code.replace(/\buniforms\s*\.\s*uMycoTime\b/g, "mycoTime()").replace(/\buniforms\s*\.\s*uMycoResolution\b/g, "mycoResolution()");

const CORE_LANGUAGE: GraphLanguage = {
  id: "wgsl",
  typeName: wgslType,
  declare: (type, name, expr) => `var ${name}: ${wgslType(type)} = ${expr};`,
  builtin: (stage, b) => (isFrameValue(b) ? FRAME_VALUES_CORE[b] : BUILTINS_CORE[stage][b]),
  uniformName: (index, property) => `uP${index}_${ident(property)}`,
  readUniform: (name) => `uniforms.${name}`,
  sample: sampleWgsl,
  hasHelper: (h) => h !== "mainLight",
  limitedIn: "the render core's frame yet",
};

/** The material's block and textures, bound in the order of `uniforms`. */
function bindings(uniforms: readonly CompiledUniform[]): string[] {
  const numbers = uniforms.filter((u) => u.type !== "sampler2D"), textures = uniforms.filter((u) => u.type === "sampler2D");
  const type = (u: CompiledUniform): string => (u.type === "sampler2D" ? "" : wgslType(u.type));
  return [
    ...(numbers.length ? [`struct MycoGraphValues {\n${numbers.map((u) => `  ${u.name}: ${type(u)},\n`).join("")}}`, `@group(1) @binding(${VALUES_BINDING}) var<uniform> uniforms: MycoGraphValues;`] : []),
    ...textures.flatMap((u, i) => [`@group(1) @binding(${TEXTURE_BINDING + 2 * i}) var ${u.name}: texture_2d<f32>;`, `@group(1) @binding(${TEXTURE_BINDING + 2 * i + 1}) var ${u.name}Sampler: sampler;`]),
  ];
}

/** `parts` with the frame's functions that they or `text` call, after them. */
function withFrameFunctions(parts: string[], text: string): string {
  const all = `${parts.join("\n")}\n${text}`;
  return [...parts, ...Object.entries(FRAME_FUNCTIONS).flatMap(([name, code]) => (calls(all, name) ? [code] : []))].join("\n");
}

/** Both stages' helpers and custom functions, each once: a graph's two stages are one module. */
function stageFunctions(vertex: WalkStage, fragment: WalkStage): string[] {
  const helpers = (Object.keys(HELPERS_WGSL) as HelperName[]).filter((h) => vertex.helpers.has(h) || fragment.helpers.has(h)).map(coreHelper);
  const own = new Map([...vertex.functions, ...fragment.functions]);
  return [...helpers, ...[...own.values()].map(sharedUniforms)];
}

/** The vertex statements that fill the own varyings `text` reads. */
function ownVaryings(text: string): string {
  return [...(text.includes("surface.own0") ? ["vertex.own0 = vec4f(vertex.pos_local, 1.0);"] : []), ...(text.includes("surface.own1") ? ["vertex.own1 = vec4f(vertex.normal, 0.0);"] : [])].join("\n");
}

/** The function a shader asset's `surface` is called through: inside a slot's function `surface` is the slot's context. */
const ASSET_CALL = "mycoAssetSurface";

/** The render core's frame: see the file's header. */
export const CORE_DIALECT: SurfaceDialect = {
  language: CORE_LANGUAGE,
  graph({ keywords, uniforms, vertex, fragment, fragmentText, vertexText, tangentFrame, offset }) {
    const parts = ["// Myco shader graph", ...(keywords.length ? [keywordConstantsWgsl(keywords)] : []), ...bindings(uniforms), ...stageFunctions(vertex, fragment)];
    return { vertex: withFrameFunctions(parts, [fragmentText, vertexText, offset ?? "", tangentFrame ? "mycoFaceNormal(" : ""].join("\n")), fragment: "", varyings: ownVaryings(fragmentText) };
  },
  asset({ uniforms, structs, code, surface, vertexOffset }) {
    const parts = [
      "// Myco shader asset",
      structs,
      ...bindings(uniforms),
      ...(surface || vertexOffset ? [sharedUniforms(code)] : []),
      ...(surface ? [`fn ${ASSET_CALL}(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  surface(s, out);\n}`, coreHelper("tangentFrame")] : []),
    ];
    return { vertex: withFrameFunctions(parts, `${CORE_DIALECT.assetVertex}\n${CORE_DIALECT.assetSurface}`), fragment: "", varyings: "" };
  },
  assetVertex: "vertex.pos_local, vertex.normal, vertex.uv, mycoTime()",
  assetSurface: "surface.uv, surface.pos_w, mycoFaceNormal(surface.normal_w), mycoFaceNormal(mycoEye() - surface.pos_w), mycoTime()",
  assetCall: ASSET_CALL,
};
