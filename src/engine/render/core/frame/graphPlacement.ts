/**
 * @internal Where a compiled shader graph or shader asset goes in the core frame's templates (CM3 task D6;
 * `docs/design/0827-render-core/layouts.md` section 15): the code of each slot, from a graph compiled in the core's
 * dialect (`shaderGraph/coreWgsl.ts`), and by name what of it the frame cannot draw yet. Pure: no host, no assets.
 *
 * **The slots.** All module-scope text (textures, helpers) is at `vertex.definitions`, once: the two stages are one
 * module. The numbers it reads are not in it: they are {@link PlacedGraph.uniforms}, which the core's composer declares. The displacement is part of the slot's own text at `vertex.position`: it is added to `pos_local`,
 * so the world position, the motion and the shadow casters all follow it. The surface runs once, at `albedoBlock`
 * (the point where the normal is known, which every template that shades or cuts out holds); what it computes for
 * the later points is carried in private module variables, since each slot is a function of its own. Its normal is read
 * in the mesh's own tangent frame where the mesh has tangents, as the lit template reads its map.
 *
 * **On a decal** (task K83) the same code goes into the decal pass's template, which has no vertex slot and no
 * `reflectanceFactors`. What it asks beside the surface is set under `TEMPLATE_DECALS`: whether the graph makes a normal,
 * and a decal graph's Ambient Occlusion and its opacities of the base colour, the normal and the mask. The light it
 * emits has no plane in the DBuffer and is refused by name. Any target's graph may be a decal's: one that is no decal
 * graph lays all it computes over the surface.
 *
 * **What is refused** ({@link PlacedGraph.refused}; each a phrase with who brings it) is left out and the rest drawn:
 * an output whose slot has no point in the templates, a target's lighting. {@link PlacedGraph.fault} is a graph that
 * cannot be drawn at all: a fog graph, more values or textures than a material holds, a project's own WGSL that reads a
 * name of Babylon's the frame has nothing for (those it has are rewritten: `shaderGraph/oldNames.ts`) or, in vertex
 * code, one the fragment stage alone has, or one whose
 * `uniforms` could be its own or its properties. {@link PlacedGraph.faultWith} is
 * what only some of its keywords bring: the materials that turn them on cannot be drawn, the others are.
 */
import type { ShadingModel } from "../../feature/slots";
import type { CompiledShaderGraph, PhysicalInput } from "../../shaderGraph/compile";
import { CORE_MAIN_LIGHT, CORE_TEXTURES_MOST, CORE_VALUES_BYTES_MOST, coreValueLayout, FRAME_FUNCTIONS } from "../../shaderGraph/coreWgsl";
import { OLD_VALUES, oldNames } from "../../shaderGraph/oldNames";
import { KEYWORD_PREFIX } from "../../../scene/shaderKeywords";
import { mayKeep } from "../../shaderGraph/wgslConditionals";
import { wgslNames } from "../../shaderGraph/wgslNames";
import { MESH_NORMAL } from "./meshNormal";
import type { OldNameSite } from "./shaderAssetNames";
import type { ShaderCode } from "./shaderRegistry";
import type { UniformField } from "./uniformBlock";

/** A graph as the core's shader registry takes it. */
export interface PlacedGraph {
  readonly model: ShadingModel;
  readonly code: readonly ShaderCode[];
  /** The numbers its code reads, from byte 0 of the material's block: registered with it, under the owner its text reads them by (`coreWgsl.ts`' `CORE_VALUES_OWNER`). */
  readonly uniforms: readonly UniformField[];
  /** Outputs and halves the frame does not draw yet, by name; the rest is drawn. */
  readonly refused: readonly string[];
  /** Why none of it can be drawn, or null. */
  readonly fault: string | null;
  /** Why it cannot be drawn by a material whose keywords set the defines `on` (`keywordDefines`), or null. */
  readonly faultWith: (on: ReadonlySet<string>) => string | null;
  /** Its surface reads the vertex colour. */
  readonly vertexColor: boolean;
  /** Its code reads the main light: {@link uniforms} ends with its two values, which the host writes (`mainLight.ts`). */
  readonly mainLight: boolean;
}

const LIGHTING = "CM4 (D5b)";
const LAYERS = "the layer's task";
/** What a decal's template takes of a graph beside the surface (`native/render/shaders/kinds/decals_graph.wgsl`), for that template alone. */
const IN_DECALS = "#ifdef TEMPLATE_DECALS";
const HAIR_CLIP = "0.5"; // the hair shader's own cutoff (`graphMaterial.ts`, HAIR_GRAPH)

const MODELS: Partial<Record<CompiledShaderGraph["target"], ShadingModel>> = { unlit: "unlit", hair: "hair", skin: "skin", eye: "eye", subsurface: "subsurface", "sprite-lit": "sprite", "sprite-unlit": "sprite", "sprite-custom-lit": "sprite" };

/** What each target draws with that the frame does not have yet. */
const TARGET_REFUSALS: Partial<Record<CompiledShaderGraph["target"], string>> = {
  unlit: "the unlit look (it is lit until F5)",
  hair: "hair's lighting (CM4, D18′)",
  skin: "skin's lighting and scattering (CM4, D18′)",
  eye: "the eye's refraction and lighting (CM4, D18′)",
  subsurface: "subsurface scattering (CM4, D18′)",
  "sprite-lit": "2D lights, the sprite's textures, tint and mask (D16)",
  "sprite-unlit": "the sprite's textures and tint (D16)",
  "sprite-custom-lit": "2D lights, the sprite's textures and tint (D16)",
};

/** The physical inputs whose slots no template holds, by the layer they belong to. */
const PHYSICAL_LAYERS: Partial<Record<PhysicalInput, string>> = { clearcoat: "clear coat", sheenColor: "sheen", iridescence: "iridescence", anisotropy: "anisotropy" };

/** Where `name` stands in the project's files, for a fault's text: "" where that is not known. */
function placesOf(name: string, sites: readonly OldNameSite[]): string {
  const places = sites.filter((s) => s.name === name).map((s) => s.at);
  return places.length === 0 ? "" : ` at ${places.join(" and ")}`;
}

/**
 * What of a project's own WGSL cannot be drawn, by the names it reads and declares, or null. `code` is the compiled
 * text, where the old renderer's names the core has are written as the core's already (`shaderGraph/oldNames.ts`):
 * each one left is refused, with the places `sites` has for it in the project's files.
 */
function faultOfNames(code: string, sites: readonly OldNameSite[]): string | null {
  for (const n of wgslNames(code)) {
    if (n.name === "uniforms" && n.use === "module" && !n.branch) return `its WGSL (or a texture property) declares "uniforms" at module scope, which is what its properties are read by: rename it`;
    if (n.name === "uniforms" && n.use === "conditional") return `its WGSL declares "uniforms" under a keyword and reads it after the #endif, where it is the function's own with the keyword and the properties without: rename the function's own`;
  }
  const refused = [...new Set(oldNames(code).flatMap((n) => (n.to === null ? [n.name] : [])))].map((name) => `"${name}"${placesOf(name, sites)}, which is a name of the Babylon renderer's shaders`);
  return refused.length === 0 ? null : `its WGSL reads ${refused.join("; ")}`;
}

/**
 * The old renderer's fragment inputs that vertex code reads, or null: Babylon does not compile that, and the variables
 * that stand for them are 0 until the surface fills them (`OLD_VALUES`). Vertex code is the vertex slot's and every
 * function it reaches, by the names each reads. A read in a conditional's branch is not refused: which variants have it
 * is the defines' to say.
 */
function faultOfStages(c: CompiledShaderGraph, sites: readonly OldNameSite[]): string | null {
  const surface = OLD_VALUES.filter((v) => v.stage === "surface");
  const { declarations, body, offset, varyings } = c.vertex;
  if (!surface.some((v) => `${declarations}\n${body}\n${offset}\n${varyings}`.includes(v.name))) return null;
  // Each module-scope declaration with the names it reads, the vertex slot's code the last of them.
  const all: { readonly name: string; readonly reads: Set<string> }[] = [];
  for (const n of wgslNames(`${declarations}\nfn mycoVertexCode() {\n${body}\n${offset ?? ""};\n${varyings}\n}`)) {
    if (n.use === "module") all.push({ name: n.name, reads: new Set() });
    else if ((n.use === "global" || n.use === "free") && !n.branch) all.at(-1)?.reads.add(n.name);
  }
  const reached = new Set(all.slice(-1));
  for (const from of reached) for (const to of all) if (from.reads.has(to.name)) reached.add(to);
  const read = surface.filter((v) => [...reached].some((d) => d.reads.has(v.name)));
  if (read.length === 0) return null;
  return `its vertex code reads ${read.map((v) => `"${v.old}"${placesOf(v.old, sites)}`).join("; ")}, which only the surface's code has`;
}

const NO_FAULT = (): null => null;

/**
 * {@link PlacedGraph.faultWith} of a project's own WGSL: a `uniforms` it declares at module scope in a conditional's
 * branch is there with the keywords that keep the branch alone, and what reads it was written as the properties'
 * (`coreWgsl.ts`, `projectCode`), so it is with those that the code is not what it says.
 */
function faultWithKeywords(code: string): PlacedGraph["faultWith"] {
  const declared = wgslNames(code).filter((n) => n.name === "uniforms" && n.use === "module" && n.branch);
  if (declared.length === 0) return NO_FAULT;
  return (on) => {
    // (every define a keyword sets begins so, and those of one the file has not are never set; a template's are not known here)
    const define = (name: string): number | null | undefined => (on.has(name) ? 1 : name.startsWith(KEYWORD_PREFIX) ? null : undefined);
    if (!declared.some((n) => mayKeep(code, n.start, define))) return null;
    return `its WGSL declares "uniforms" at module scope with ${on.size === 0 ? "no keyword" : [...on].join(", ")} on, and that is what its properties are read by: rename it`;
  };
}

/** Whether the code reads the main light: the frame's function of it is among its module-scope text. */
const readsMainLight = (c: CompiledShaderGraph): boolean => /\bfn mycoMainLight(Toward|Radiance)\(/.test(c.vertex.declarations);

/** A project's own WGSL in a compiled graph, with the compiler's around it. */
const textOf = (c: CompiledShaderGraph): string => `${c.vertex.declarations}\n${c.vertex.body}\n${c.fragment.body}`;

function faultOf(c: CompiledShaderGraph, sites: readonly OldNameSite[]): string | null {
  if (c.target === "fog") return "a fog graph shades no surface; the core frame's fog is the built-in one (a fog graph is task CM5's)";
  if (c.noWgsl) return "it has no WGSL code";
  const textures = c.uniforms.filter((u) => u.type === "sampler2D").length;
  if (textures > CORE_TEXTURES_MOST) return `it reads ${textures} textures; a material of the render core's frame has ${CORE_TEXTURES_MOST} of its own`;
  // (the main light's two values are a vec3f each, on 16 bytes, after the properties)
  const bytes = coreValueLayout(c.uniforms).bytes + (readsMainLight(c) ? CORE_MAIN_LIGHT.length * 16 : 0);
  if (bytes > CORE_VALUES_BYTES_MOST) return `its properties take ${bytes} bytes; a material of the render core's frame has ${CORE_VALUES_BYTES_MOST}`;
  return faultOfNames(textOf(c), sites) ?? faultOfStages(c, sites);
}

/**
 * The world normal of a graph's tangent-space one, in the frame the lit template reads its own normal map in: the mesh's
 * tangents where it has them (`meshNormal.ts`), else the one of the screen's derivatives. A kind that hands its own
 * tangents (`KIND_OWN_TANGENT`, as the template asks) may draw meshes with and without them at once, and hands 0 for
 * one without: that one takes the derivatives' frame too. No branch: derivatives need uniform control flow, and a
 * tangent is not uniform.
 */
const GRAPH_NORMAL = `${MESH_NORMAL.text("wgsl").trim()}
fn mycoGraphNormal(pos: vec3f, n: vec3f, uv: vec2f, tangent: vec4f, mapped: vec3f) -> vec3f {
#if defined(TANGENT) && defined(NORMAL)
#ifdef TWO_SIDED
  let across = mycoTangentFrame(pos, n, uv)[1];
#else
  let across = vec3f(0.0);
#endif
#ifdef KIND_OWN_TANGENT
  let screen = mycoTangentFrame(pos, n, uv);
  return select(mycoMeshNormal(n, tangent, across, mapped), mycoFaceNormal(screen * mapped), dot(tangent.xyz, tangent.xyz) == 0.0);
#else
  return mycoMeshNormal(n, tangent, across, mapped);
#endif
#else
  return mycoFaceNormal(mycoTangentFrame(pos, n, uv) * mapped);
#endif
}`;

/** `c`, compiled in the core's dialect, as slot code: see the file's header. `sites`: where its old names stand, for the fault. */
export function placeGraph(c: CompiledShaderGraph, sites: readonly OldNameSite[] = []): PlacedGraph {
  const model = MODELS[c.target] ?? "default";
  const fault = faultOf(c, sites);
  if (fault !== null) return { model, code: [], uniforms: [], refused: [], fault, faultWith: NO_FAULT, vertexColor: false, mainLight: false };
  const f = c.fragment, physical = f.physical ?? {};
  const code: ShaderCode[] = [];
  const add = (slot: ShaderCode["slot"], lines: readonly (string | null)[]): void => {
    const wgsl = lines.filter((l) => l).join("\n");
    if (wgsl) code.push({ slot, wgsl });
  };

  const refused: string[] = [];
  const target = TARGET_REFUSALS[c.target];
  if (target) refused.push(target);
  for (const [input, layer] of Object.entries(PHYSICAL_LAYERS)) if (physical[input as PhysicalInput]) refused.push(`${layer} (${LAYERS})`);
  if (f.refraction) refused.push(`the Refraction output (${LAYERS})`);
  if (f.skin?.translucent || f.subsurface?.thickness) refused.push(`translucency (${LIGHTING})`);
  if (f.decal?.emits) refused.push("a decal's Emission and Emission Opacity (an emissive decal is light over the finished surface: F23)");

  // What the surface computes for the later slots.
  const metalRough = f.metalness !== null || f.roughness !== null;
  const specular = !!(physical.ior || physical.specularIntensity || physical.specularColor);
  const clip = f.hair ? (f.alphaClip ?? HAIR_CLIP) : f.alphaClip;
  const mapped = f.normal !== null && !c.target.startsWith("sprite-");
  // The variables the old renderer's names are written as, where the code reads them.
  const read = new Set(wgslNames(textOf(c)).flatMap((n) => (n.use === "free" || n.use === "global" ? [n.name] : [])));
  const old = OLD_VALUES.filter((v) => read.has(v.name));
  const filled = (stage: "vertex" | "surface"): (string | null)[] => old.filter((v) => v.stage === stage).map((v) => `${v.name} = ${v.from};`);
  // The frame's functions that fill them, where the code's own declarations have not got them.
  const from = Object.entries(FRAME_FUNCTIONS).filter(([name]) => old.some((v) => v.from.startsWith(`${name}(`)) && !c.vertex.declarations.includes(`fn ${name}(`));
  add("vertex.definitions", [
    c.vertex.declarations,
    ...old.map((v) => `var<private> ${v.name}: ${v.type};`),
    ...from.map(([, text]) => text),
    mapped ? GRAPH_NORMAL : null,
    clip ? "var<private> mycoGraphClip: f32;" : null,
    metalRough ? "var<private> mycoGraphMetalRough: vec2f;" : null,
    f.emission ? "var<private> mycoGraphEmission: vec3f;" : null,
    specular ? "var<private> mycoGraphBase: vec3f;\nvar<private> mycoGraphSpecular: vec3f;" : null,
    physical.transmission ? "var<private> mycoGraphTransmission: f32;" : null,
  ]);

  add("vertex.position", [...filled("vertex"), c.vertex.body,c.vertex.offset ? `vertex.pos_local = vertex.pos_local + (${c.vertex.offset});` : null, c.vertex.varyings]);

  const body = [f.eye?.prelude ?? "", f.body].filter(Boolean).join("\n");
  const vertexColor = /\bmycoVColor\b/.test(body);
  const ior = physical.ior;
  add("albedoBlock", [
    // The resolver's row is white with no texture: the base colour here is the vertex colour alone.
    vertexColor ? "let mycoVColor: vec4f = vec4f(surface.albedo, 1.0);" : null,
    ...filled("surface"),
    body,
    `surface.albedo = ${f.baseColor};`,
    `surface.alpha = ${f.alpha};`,
    mapped ? `surface.normal_w = mycoGraphNormal(surface.pos_w, mycoFaceNormal(surface.normal_w), surface.uv, surface.tangent, ${f.normal});` : null,
    mapped || f.decal ? IN_DECALS : null,
    mapped ? "decal_has_normal = 1.0;" : null,
    f.decal ? `decal_opacity = clamp(vec3f(${f.decal.opacity.slice(0, 3).join(", ")}), vec3f(0.0), vec3f(1.0));` : null,
    f.decal ? `surface.occlusion = clamp(${f.decal.ao}, 0.0, 1.0);` : null,
    mapped || f.decal ? "#endif" : null,
    clip ? `mycoGraphClip = ${clip};` : null,
    metalRough ? `mycoGraphMetalRough = vec2f(${f.metalness ?? "0.0"}, ${f.roughness ?? "1.0"});` : null,
    f.emission ? `mycoGraphEmission = ${f.emission};` : null,
    // F0 of an index of refraction against air, ((ior - 1) / (ior + 1))², or the default surface's 0.04.
    specular ? `mycoGraphSpecular = vec3f(${ior ? `pow((${ior} - 1.0) / (${ior} + 1.0), 2.0)` : "0.04"} * (${physical.specularIntensity ?? "1.0"})) * (${physical.specularColor ?? "vec3f(1.0)"});` : null,
    physical.transmission ? `mycoGraphTransmission = clamp(${physical.transmission}, 0.0, 1.0);` : null,
  ]);

  // An opaque or cutout row tests at the slot; a blended one, which the scene templates do not test, here.
  if (clip) add("alphaTestCutoff", ["return mycoGraphClip;"]);
  add("fragment.alpha", [
    clip ? "#ifndef CUTOUT\nif (surface.alpha < mycoGraphClip) {\n  discard;\n}\n#endif" : null,
    // Thin glass: the share of what is behind that shows through (ADR 0764).
    physical.transmission ? "surface.alpha = surface.alpha * (1.0 - mycoGraphTransmission);" : null,
  ]);
  add("fragment.metallicRoughness", [specular ? "mycoGraphBase = surface.albedo;" : null, metalRough ? "surface.metallic = mycoGraphMetalRough.x;\nsurface.roughness = mycoGraphMetalRough.y;" : null]);
  add("reflectanceFactors", [
    // The template's own formulas (`surface_albedo`, `surface_f0`) with the graph's dielectric F0.
    specular ? "surface.albedo = mycoGraphBase * (vec3f(1.0) - mycoGraphSpecular) * (1.0 - surface.metallic);\nsurface.reflectivity = mycoGraphSpecular * (1.0 - surface.metallic) + mycoGraphBase * surface.metallic;" : null,
    f.emission ? "surface.emissive = mycoGraphEmission;" : null,
  ]);
  const mainLight = readsMainLight(c);
  const uniforms = [...coreValueLayout(c.uniforms).values.map(({ uniform, type }) => ({ name: uniform.name, type })), ...(mainLight ? CORE_MAIN_LIGHT : [])];
  return { model, code, uniforms, refused, fault: null, faultWith: faultWithKeywords(textOf(c)), vertexColor, mainLight };
}
