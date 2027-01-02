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
 * - **The material's values are the shader's registered ones** ({@link coreValueLayout} has their types and offsets): no
 *   text here declares a binding for them, the core's composer does, beside those of the plugins laid over the
 *   material (`layouts.md` §16). They are read as `plugin.myco_graph.<name>` ({@link CORE_VALUES_OWNER}); a project's own
 *   WGSL (a Custom Function, a shader asset) reads them by its documented name, `uniforms.<Name>`, whose `uniforms` is
 *   rewritten where it is not the code's own by WGSL's scopes ({@link projectCode}, `wgslNames.ts`).
 * - **Its textures** are declared here, at the material's own slots 4 to 9 ({@link CORE_TEXTURE_FIRST}) in the order of
 *   the compiled uniforms: a project's own WGSL names each and its sampler (`Map`, `MapSampler`).
 * - **What a project's WGSL declares cannot meet what the core does**, whatever it is called: its names begin with
 *   `mycoOwn_` where they could ({@link projectCode}). A device's message about such code has the name with that.
 * - The frame's values are read through functions ({@link FRAME_FUNCTIONS}) declared where the code calls them. **The
 *   shadow casters have no view**: there the time, the target's size, the eye and the view matrix read zero.
 * - The screen's y derivative runs against Babylon's (its targets are drawn the other way up), so the tangent frame
 *   negates it, and the pixel's y runs up from the bottom, as Babylon's does.
 * - **The main light** (a Main Light node, a project's `uniforms.uMycoMainLight…`) is the same in every template and in
 *   both stages: two values of the material's own block ({@link CORE_MAIN_LIGHT}), which the host writes
 *   (`core/frame/mainLight.ts`) where the code reads them. The lights themselves are bound to the colour pass alone.
 * - What the core cannot read yet reads zero and is a named problem: the 2D lights (D16), the vertex colour in the
 *   vertex stage (the slots' vertex context has none).
 */
import { keywordConstantsWgsl } from "../../scene/shaderKeywords";
import { ident, type CompiledUniform, type GraphLanguage, type WalkStage } from "./graphWalk";
import type { Builtin, FrameValue, ShaderStage } from "./nodes";
import type { SurfaceDialect } from "./surfaceDialect";
import { isFrameValue, sampleWgsl, wgslType } from "./wgsl";
import { anyHolds, termsAt, type Term } from "./wgslConditionals";
import { OLD_NAME_PLACED, rewriteOldNames } from "./oldNames";
import { HELPERS_WGSL, type HelperName } from "./wgslHelpers";
import { replaceNames, wgslNames } from "./wgslNames";

/** The material's first own texture slot, and how many a shader's textures may take (10 and 11 are the draws' own). */
export const CORE_TEXTURE_FIRST = 4;
export const CORE_TEXTURES_MOST = 6;
/**
 * The values a material's block has after its shader's own where the code reads the main light: the way to it and its
 * radiance, as `core/frame/mainLight.ts` holds them.
 */
export const CORE_MAIN_LIGHT = [
  { name: "mycoMainLightWay", type: "vec3f" },
  { name: "mycoMainLightShine", type: "vec3f" },
] as const;

/** The most bytes a material's own block holds (`render_shader::geometry::binding::OWN_VALUES_BYTES_MOST`). */
export const CORE_VALUES_BYTES_MOST = 1024;

/**
 * The owner every graph's and shader asset's code is registered under: its values are members of `plugin.<owner>`
 * (`render_shader::own`). One name for all (a material draws one of them), and one no plugin takes (`myco_`).
 */
export const CORE_VALUES_OWNER = "myco_graph";
const VALUES = `plugin.${CORE_VALUES_OWNER}`;

/** Group 1's binding of the material's first own texture (`render_shader::geometry::binding`); a sampler follows its texture. */
const TEXTURE_BINDING = 10;

/** A number property's place in the material's block. */
export interface CoreValue {
  readonly uniform: CompiledUniform;
  /** Its WGSL type. */
  readonly type: "f32" | "vec2f" | "vec3f" | "vec4f";
  /** Bytes from the block's start. */
  readonly offset: number;
  /** How many floats it holds. */
  readonly size: number;
}

const VALUE_SHAPES = { float: [1, "f32"], vec2: [2, "vec2f"], vec3: [3, "vec3f"], vec4: [4, "vec4f"] } as const;
const align = (n: number, to: number): number => Math.ceil(n / to) * to;

/** Where WGSL's layout puts each number of `uniforms` in the struct of them, and the struct's bytes (0: no numbers). */
export function coreValueLayout(uniforms: readonly CompiledUniform[]): { values: CoreValue[]; bytes: number } {
  const values: CoreValue[] = [];
  let end = 0;
  for (const uniform of uniforms) {
    if (uniform.type === "sampler2D") continue;
    const [size, type] = VALUE_SHAPES[uniform.type];
    const offset = align(end, (size === 3 ? 4 : size) * 4);
    values.push({ uniform, type, offset, size });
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
  // A graph's own texture sample: as fine as the pixels shown, where the view is drawn smaller (`view.mip_bias`).
  mycoGraphSample: `fn mycoGraphSample(map: texture_2d<f32>, map_sampler: sampler, uv: vec2f) -> vec4f {\n${byTemplate("return textureSampleBias(map, map_sampler, uv, view.mip_bias);", "return textureSample(map, map_sampler, uv);")}\n}`,
  // The pixel at a world position, y up from the bottom as Babylon's fragment position runs.
  mycoPixel: `fn mycoPixel(world: vec3f) -> vec2f {\n${byTemplate("let clip = view.view_projection * vec4f(world, 1.0);\n  return (clip.xy / clip.w * 0.5 + 0.5) * view.size;", "return vec2f(0.0);")}\n}`,
  // A kind that places the vertex itself (a crowd) has a matrix of its own (`render_shader::frame::KIND_WORLD`).
  mycoWorldMatrix: `fn mycoWorldMatrix(instance: u32) -> mat4x4f {\n#if defined(KIND_WORLD)\n  return kind_world();\n${byTemplate("return instances[instance].world;", "return worlds[instance];").replace("#if", "#elif")}\n}`,
  // The way to the main light and its linear colour times its intensity (`CORE_MAIN_LIGHT`).
  mycoMainLightToward: `fn mycoMainLightToward() -> vec3f {\n  return ${VALUES}.${CORE_MAIN_LIGHT[0].name};\n}`,
  mycoMainLightRadiance: `fn mycoMainLightRadiance() -> vec3f {\n  return ${VALUES}.${CORE_MAIN_LIGHT[1].name};\n}`,
  // A zero vector (a mesh without normals, a caster's missing normal) stays zero.
  mycoFaceNormal: `fn mycoFaceNormal(n: vec3f) -> vec3f {\n  let length2 = dot(n, n);\n  return select(n * inverseSqrt(length2), vec3f(0.0), length2 == 0.0);\n}`,
};

const calls = (text: string, name: string): boolean => new RegExp(`\\b${name}\\s*\\(`).test(text);

/** The core's text of a graph helper: the tangent frame's y derivative runs as Babylon's, the main light is read as the core has it. */
const coreHelper = (h: HelperName): string => rewriteOldNames(h === "tangentFrame" ? HELPERS_WGSL[h].replaceAll("dpdy(", "-dpdy(") : HELPERS_WGSL[h]);

/** What {@link projectCode} puts in a project's code by name. */
const PLACED = new Set(["plugin", "mycoTime", "mycoResolution", ...OLD_NAME_PLACED]);
/** What a project's own names begin with where they could meet the core's. */
const OWN = "mycoOwn_";
/** What the compiler's own text calls in a shader asset by the asset's name for it. */
const ASSET_ENTRIES = new Set(["surface", "vertexOffset"]);
/** Whether `name` begins with {@link OWN} where a shader asset declares it at module scope (`uniforms` there is refused by its name). */
const ownAtModule = (name: string): boolean => !ASSET_ENTRIES.has(name) && name !== "uniforms";

/**
 * A project's own WGSL as the core's module can hold it.
 * - **The old renderer's names the core has** (the shared time and target size, the view matrix, the eye, a surface's
 *   world position and normal, the world matrix, the main light) are written as the core has them (`oldNames.ts`); the others stay, which
 *   `graphPlacement.ts` refuses by them.
 * - **The properties** (`uniforms.<Name>`) are read where the composer declares them. A parameter or a local named
 *   `uniforms` is the function's own, as WGSL says.
 * - **Its names give way to the core's**: one it declares that hides what is written here (`plugin`, `mycoTime`) begins
 *   with {@link OWN}, and with `textures` (a shader asset's whole text, which reads its textures of these names) so does
 *   every one it declares at module scope, where the templates and the composer declare theirs. A word of the language's
 *   in its own place (`@builtin(position)`) is not a use of what the code declares under it.
 *
 * **A name it declares at module scope in a conditional's branches alone** (`#ifdef KW_FROST`, a `saturate` of its own)
 * is the language's where they are left out, and one text serves every set of keywords. So a use of it asks: it is the
 * renamed one where a declaration is kept with it, the plain one where none is, and where the keywords decide, both in a
 * conditional of the same condition (B13). Not told apart: a condition from another that means the same in other words
 * (both are written then, which is right too); and a name that is neither declared nor the language's, which the
 * author's own mistake leaves plain, may read one of the core's module. A use where a local of the name is there under a
 * keyword alone is the renamed one always.
 *
 * A `uniforms` it declares at module scope under a keyword alone is there with the keyword only, so what reads it reads
 * the properties: with the keyword it is not drawn (`graphPlacement.ts`).
 */
function projectCode(code: string, textures: readonly string[] | null): string {
  const names = wgslNames(code);
  const own = new Set([
    ...names.filter((n) => (PLACED.has(n.name) && (n.use === "declared" || n.use === "module")) || (textures && n.use === "module" && ownAtModule(n.name))).map((n) => n.name),
    ...(textures ?? []).filter(ownAtModule),
  ]);
  /** Where each name that only branches declare at module scope is declared, by the terms of the branch. */
  const branches = new Map<string, Term[][]>();
  for (const n of names) if (n.use === "module" && n.branch) branches.set(n.name, [...(branches.get(n.name) ?? []), termsAt(code, n.start)]);
  for (const name of [...names.filter((n) => n.use === "module" && !n.branch).map((n) => n.name), ...(textures ?? [])]) branches.delete(name);
  const projected = replaceNames(code, (n) => {
    if (n.use === "member" || n.use === "language") return null;
    if (own.has(n.name)) {
      const declared = n.use === "global" ? branches.get(n.name) : undefined;
      const kept = declared === undefined || anyHolds(declared, n.branch ? termsAt(code, n.start) : []);
      if (kept === false) return null;
      return kept === true ? OWN + n.name : `\n#if ${kept}\n${OWN}${n.name}\n#else\n${n.name}\n#endif\n`;
    }
    return n.name === "uniforms" && (n.use === "free" || n.use === "global") && !/^\s*\.\s*uMyco/.test(code.slice(n.end)) ? VALUES : null;
  });
  // After the project's own names have given way: what is written here is the core's.
  return rewriteOldNames(projected);
}

const CORE_LANGUAGE: GraphLanguage = {
  id: "wgsl",
  typeName: wgslType,
  declare: (type, name, expr) => `var ${name}: ${wgslType(type)} = ${expr};`,
  builtin: (stage, b) => (isFrameValue(b) ? FRAME_VALUES_CORE[b] : BUILTINS_CORE[stage][b]),
  uniformName: (index, property) => `uP${index}_${ident(property)}`,
  readUniform: (name) => `${VALUES}.${name}`,
  sample: (texture, uv, stage) => (stage === "fragment" ? `mycoGraphSample(${texture}, ${texture}Sampler, ${uv})` : sampleWgsl(texture, uv, stage)),
  hasHelper: () => true,
  limitedIn: "the render core's frame yet",
};

/** The names a project's code reads its textures by: each texture's, then its sampler's, in the order of `uniforms`. */
const textureNames = (uniforms: readonly CompiledUniform[]): string[] => uniforms.filter((u) => u.type === "sampler2D").flatMap((u) => [u.name, `${u.name}Sampler`]);
/** The textures `names` ({@link textureNames}), bound in their order. */
const textureBindings = (names: readonly string[]): string[] => names.map((name, i) => `@group(1) @binding(${TEXTURE_BINDING + i}) var ${name}: ${i % 2 === 0 ? "texture_2d<f32>" : "sampler"};`);

/** `parts` with the frame's functions that they or `text` call, after them. */
function withFrameFunctions(parts: string[], text: string): string {
  const all = `${parts.join("\n")}\n${text}`;
  return [...parts, ...Object.entries(FRAME_FUNCTIONS).flatMap(([name, code]) => (calls(all, name) ? [code] : []))].join("\n");
}

/** Both stages' helpers and custom functions, each once: a graph's two stages are one module. */
function stageFunctions(vertex: WalkStage, fragment: WalkStage): string[] {
  const helpers = (Object.keys(HELPERS_WGSL) as HelperName[]).filter((h) => vertex.helpers.has(h) || fragment.helpers.has(h)).map(coreHelper);
  const own = new Map([...vertex.functions, ...fragment.functions]);
  return [...helpers, ...[...own.values()].map((text) => projectCode(text, null))];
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
    const parts = ["// Myco shader graph", ...(keywords.length ? [keywordConstantsWgsl(keywords)] : []), ...textureBindings(textureNames(uniforms)), ...stageFunctions(vertex, fragment)];
    return { vertex: withFrameFunctions(parts, [fragmentText, vertexText, offset ?? "", tangentFrame ? "mycoFaceNormal(" : ""].join("\n")), fragment: "", varyings: ownVaryings(fragmentText) };
  },
  asset({ uniforms, structs, code, surface, vertexOffset }) {
    const textures = textureNames(uniforms);
    const parts = [
      "// Myco shader asset",
      structs,
      ...textureBindings(textures.map((name) => (ownAtModule(name) ? OWN + name : name))),
      ...(surface || vertexOffset ? [projectCode(code, textures)] : []),
      ...(surface ? [`fn ${ASSET_CALL}(s: MycoSurfaceInput, out: ptr<function, MycoSurface>) {\n  surface(s, out);\n}`, coreHelper("tangentFrame")] : []),
    ];
    return { vertex: withFrameFunctions(parts, `${CORE_DIALECT.assetVertex}\n${CORE_DIALECT.assetSurface}`), fragment: "", varyings: "" };
  },
  assetVertex: "vertex.pos_local, vertex.normal, vertex.uv, mycoTime()",
  assetSurface: "surface.uv, surface.pos_w, mycoFaceNormal(surface.normal_w), mycoFaceNormal(mycoEye() - surface.pos_w), mycoTime()",
  assetCall: ASSET_CALL,
};
