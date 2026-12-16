/**
 * Hand-written shader assets (ADR 0106): `*.shader.json` files describing a surface shader whose code
 * is WGSL (WebGPU) and/or GLSL ES 3.0 (WebGL2), in `.wgsl`/`.glsl` files or inline. Materials name one
 * as their `shader`, as they name a shader graph.
 *
 * ```jsonc
 * {
 *   "format": "myco.shader@1",
 *   "target": "lit",                 // "lit" (default) | "unlit"
 *   "surface": "opaque",             // "opaque" (default) | "cutout" (alpha below alphaClip is cut out) | "transparent" (ADR 0779 §3)
 *   "alphaClip": 0.5,                // cutout: the threshold, 0 … 1
 *   "blendMode": "alpha",            // transparent: "alpha" (default) | "premultiplied" | "additive" | "multiply"
 *   "depthPrepass": false,           // transparent: solid pixels draw into the geometry pass and the shadow maps
 *   "backThenFront": false,         // blended surfaces (ADR 0785 §7): draw back faces, then front faces; not with depthPrepass
 *   "renderPriority": 0,             // a whole number −128…127: sorts within the surface's queue (higher later)
 *   "reactive": 0,                   // 0 … 1 (ADR 0780 §1.4): how much the temporal upscaler trusts this frame here (animated textures)
 *   "doubleSided": false,
 *   "properties": [{ "name": "Tint", "type": "color", "value": "#ffffff" }], // as in shader graphs
 *   "keywords": [{ "name": "RIM" }, { "name": "QUALITY", "values": ["LOW", "HIGH"], "variants": "all" }],
 *   "wgsl": "asset:shaders/rim.wgsl", // or { "code": "…" }
 *   "glsl": "asset:shaders/rim.glsl"  // or { "code": "…" }
 * }
 * ```
 *
 * The code's contract (functions it defines, the structs it gets) is in
 * `render/shaderGraph/shaderAsset.ts`, which compiles a shader asset for the material plugin.
 */
import { formatJson } from "../core/jsonText";
import { DEFAULT_CUTOUT_CLIP, GRAPH_PROPERTY_TYPES, parseGraphProperties, SHADER_GRAPH_SURFACES, type GraphProperty, type ShaderGraphSurface } from "./shaderGraph";
import { defaultSurfaceAuthoring, parseSurfaceAuthoring, writeSurfaceAuthoring, type SurfaceAuthoring } from "./surfaceSettings";
import { keywordsJSON, parseKeywords, type ShaderKeyword } from "./shaderKeywords";
import { checkFormat } from "../core/formatHeader";

export const SHADER_ASSET_FORMAT = "myco.shader@1";
export const SHADER_ASSET_SUFFIX = ".shader.json";

/** True for a shader asset path. */
export const isShaderAssetPath = (path: string): boolean => path.toLowerCase().endsWith(SHADER_ASSET_SUFFIX);

/** Code for one shading language: an asset path to a `.wgsl`/`.glsl` file, or inline text. */
export type ShaderCode = { file: string } | { code: string };

export interface ShaderAsset extends SurfaceAuthoring {
  target: "lit" | "unlit";
  surface: ShaderGraphSurface;
  /** `cutout`: alpha below this is cut out (0 … 1). */
  alphaClip: number;
  doubleSided: boolean;
  properties: GraphProperty[];
  keywords: ShaderKeyword[];
  /** WGSL code, used on WebGPU; null for none. */
  wgsl: ShaderCode | null;
  /** GLSL ES 3.0 code, used on WebGL2; null for none. */
  glsl: ShaderCode | null;
}

export const defaultShaderAsset = (): ShaderAsset => ({ target: "lit", surface: "opaque", alphaClip: DEFAULT_CUTOUT_CLIP, ...defaultSurfaceAuthoring(), doubleSided: false, properties: [], keywords: [], wgsl: null, glsl: null });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** Property names are the code's uniform names, so they must be identifiers. */
const IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Read a shader asset's parsed JSON leniently (defaults for what's missing or bad, listed in `problems`). Throws for something that isn't one. */
export function parseShaderAsset(input: unknown, where = "shader"): { shader: ShaderAsset; problems: string[] } {
  const header = checkFormat(input, SHADER_ASSET_FORMAT, where);
  if (!header.ok) throw new Error(header.message);
  const raw = header.fields;
  const problems: string[] = [];
  const shader = defaultShaderAsset();
  if (raw.target !== undefined) {
    if (raw.target === "lit" || raw.target === "unlit") shader.target = raw.target;
    else problems.push(`${where}: "target" should be "lit" or "unlit"; using "lit".`);
  }
  if (raw.surface !== undefined) {
    if ((SHADER_GRAPH_SURFACES as readonly unknown[]).includes(raw.surface)) shader.surface = raw.surface as ShaderGraphSurface;
    else problems.push(`${where}: "surface" should be "opaque", "cutout" or "transparent"; using "opaque".`);
  }
  if (raw.alphaClip !== undefined) {
    if (typeof raw.alphaClip === "number" && raw.alphaClip >= 0 && raw.alphaClip <= 1) shader.alphaClip = raw.alphaClip;
    else problems.push(`${where}: "alphaClip" should be a number from 0 to 1; using ${DEFAULT_CUTOUT_CLIP}.`);
  }
  parseSurfaceAuthoring(raw, where, problems, shader);
  if (raw.doubleSided !== undefined) {
    if (typeof raw.doubleSided === "boolean") shader.doubleSided = raw.doubleSided;
    else problems.push(`${where}: "doubleSided" should be true or false.`);
  }
  shader.properties = parseGraphProperties(raw.properties, where, problems).filter((p) => {
    if (IDENT.test(p.name)) return true;
    problems.push(`${where}: property "${p.name}" isn't a name code can use (letters, digits, _); skipped.`);
    return false;
  });
  shader.keywords = parseKeywords(raw.keywords, where, problems);
  const code = (key: "wgsl" | "glsl"): ShaderCode | null => {
    const v = raw[key];
    if (v === undefined || v === null || v === "") return null;
    if (typeof v === "string") return { file: v };
    if (isObject(v) && typeof v.code === "string") return { code: v.code };
    if (isObject(v) && typeof v.file === "string") return { file: v.file };
    problems.push(`${where}: "${key}" should be a file's asset path or { "code": "…" }; ignored.`);
    return null;
  };
  shader.wgsl = code("wgsl");
  shader.glsl = code("glsl");
  if (!shader.wgsl && !shader.glsl) problems.push(`${where}: has no "wgsl" or "glsl" code; it draws as the default material.`);
  return { shader, problems };
}

/** A shader asset as file JSON: the format, then what differs from the defaults. */
export function shaderAssetJSON(shader: ShaderAsset): Record<string, unknown> {
  const out: Record<string, unknown> = { format: SHADER_ASSET_FORMAT };
  if (shader.target !== "lit") out.target = shader.target;
  if (shader.surface !== "opaque") out.surface = shader.surface;
  if (shader.alphaClip !== DEFAULT_CUTOUT_CLIP) out.alphaClip = shader.alphaClip;
  writeSurfaceAuthoring(shader, out);
  if (shader.doubleSided) out.doubleSided = true;
  out.properties = shader.properties.map((p) => ({ name: p.name, type: p.type, value: Array.isArray(p.value) ? [...p.value] : p.value }));
  if (shader.keywords.length) out.keywords = keywordsJSON(shader.keywords);
  const code = (c: ShaderCode | null) => (c ? ("file" in c ? c.file : { code: c.code }) : undefined);
  if (shader.wgsl) out.wgsl = code(shader.wgsl);
  if (shader.glsl) out.glsl = code(shader.glsl);
  return out;
}

/** Shader asset file text (two-space JSON). */
export function formatShaderAsset(shader: ShaderAsset): string {
  return formatJson(shaderAssetJSON(shader));
}

/** The property types a shader asset may declare (as shader graphs). */
export const SHADER_ASSET_PROPERTY_TYPES = GRAPH_PROPERTY_TYPES;
