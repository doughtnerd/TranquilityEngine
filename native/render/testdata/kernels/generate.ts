// The generator of the render core's kernels (CM4, seam S4): the engine's four GPU modules (`src/engine/render/vsm`,
// `distanceField`, `manyLights`, `gi`) as constants of the core, written from what their real constructors make and
// dispatch (`record.ts`). The TypeScript is the source; nobody edits what this writes. Two files a module, in
// `native/render/crates/render-core/src/kernels/`:
//
//   <module>.wgsl   (loaded beside the wasm by the browser's module: `render-core/src/kernels/texts.rs`) every part of every text once (a part is one declaration), without comments, every binding in
//                   group 0: group `g`'s binding `b` is `100 g + b`, the same in every text, so a part that several
//                   texts share stays one part;
//   <module>.rs     each kernel (its text as ranges of that file, its entry point, its bindings by the core's names,
//                   the buffer that sizes it), the order a frame runs them in, the buffers and textures a quality
//                   makes, what a new buffer holds, and the modules' record tables (words, strides, flags).
//
// `src/engine/render/core/generatedKernels.test.ts` (in `npm test`) holds the committed files to it, line by line.
// Write them with:
//
//   MYCO_WRITE_VECTORS=1 npx vitest run src/engine/render/core/generatedKernels.test.ts
import * as fieldLayout from "../../../../src/engine/render/distanceField/layout";
import * as giBilateral from "../../../../src/engine/render/gi/bilateral";
import * as giCreate from "../../../../src/engine/render/gi/create";
import * as giHistory from "../../../../src/engine/render/gi/gatherHistory";
import * as giLayout from "../../../../src/engine/render/gi/layout";
import * as giLights from "../../../../src/engine/render/gi/lights";
import * as giRayMath from "../../../../src/engine/render/gi/probeRayMath";
import * as giTrace from "../../../../src/engine/render/gi/probeTrace";
import * as giScreenProbes from "../../../../src/engine/render/gi/screenProbes";
import * as giViewLayout from "../../../../src/engine/render/gi/viewLayout";
import * as giWorld from "../../../../src/engine/render/gi/worldKernels";
import * as lightsLayout from "../../../../src/engine/render/manyLights/layout";
import { VSM_TRACE_PARAMS, VSM_TRACE_STEPS } from "../../../../src/engine/render/manyLights/vsmSource";
import * as vsmLayout from "../../../../src/engine/render/vsm/layout";
import { DERIVED, MAKING, recordAll, type Bound, type Dispatched, type ModuleName, type Pipeline, type Recording, type Resource } from "./record";

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The camera sizes recorded: the first is the one the tables come from, the others say how a size follows it. */
const SIZES = [[1707, 960], [1280, 720], [853, 481], [3840, 2160]] as const;

const MODULES: Readonly<Record<ModuleName, { readonly what: string; readonly label: string; readonly layouts: readonly object[] }>> = {
  vsm: { what: "The virtual shadow maps' kernels (`src/engine/render/vsm`)", label: "virtual_shadows", layouts: [vsmLayout] },
  field: { what: "The distance field's kernels (`src/engine/render/distanceField`)", label: "distance_field", layouts: [fieldLayout] },
  lights: { what: "The many lights' kernels (`src/engine/render/manyLights`)", label: "many_lights", layouts: [lightsLayout, { VSM_TRACE_PARAMS, VSM_TRACE_STEPS }] },
  gi: { what: "Global illumination's kernels (`src/engine/render/gi`)", label: "global_illumination", layouts: [giLayout, giViewLayout, giWorld, giLights, giCreate, giBilateral, giHistory, giScreenProbes, giRayMath, giTrace] },
};

const snake = (name: string): string =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_|_$/g, "")
    .toLowerCase();
const upper = (name: string): string => snake(name).toUpperCase();

// -- the core's names of the modules' resources -----------------------------------------------------------------------

/** Where a binding's resource comes from: a graph name, of the camera's own view or the frame's, or one the kind gives. */
type From = { readonly name: string; readonly ofView: boolean; readonly half: 0 | 1 | null } | { readonly given: number };

/** What the core's frame gives a module: the geometry pass's targets, and what no pass makes. */
const OUTSIDE: Readonly<Record<string, From>> = {
  "view depth": { name: "gbuffer.view_depth", ofView: true, half: null },
  "view normals": { name: "gbuffer.normal", ofView: true, half: null },
  "view velocity": { name: "gbuffer.velocity", ofView: true, half: null },
  "view reflectivity": { name: "gbuffer.reflectivity", ofView: true, half: null },
  "scene colour": { name: "scene_colour", ofView: true, half: null },
  "scene colour history": { name: "gi.color_history", ofView: true, half: null },
  // the textures' slots are one list whatever the module (0 to 7 are the distance field's pages), so a chain gives one
  cookies: { given: 8 },
  sky: { given: 9 },
  "material alpha": { given: 0 },
  "terrain heights": { given: 0 },
  "clusters args": { given: 0 },
  "clusters instances": { given: 1 },
  "clusters clusters": { given: 2 },
  "clusters visible": { given: 3 },
  "clusters pool": { given: 4 },
};
/** Pipelines the core has no pass for: the debug views, made beside the others and run by an editor's setting. */
const LEFT_OUT = new Set(["gi.giDebugWorld", "gi.giDebugView"]);
/** Many lights' resources that are one for every camera; the others are a camera's. */
const LIGHTS_SHARED = new Set(["table", "changes", "blue noise", "LTC tables"]);

/** The core's name of the resource `label` names in the TypeScript. `half`: which of two that swap each frame it is. */
function nameOf(label: string): From {
  const from = known(label);
  if (from) return from;
  throw new Error(`the kernels' generator knows no name for the resource "${label}" (testdata/kernels/generate.ts, known)`);
}

/** `nameOf`, or null for a label no rule names: a resource nothing binds may have one. */
function known(label: string): From | null {
  const outside = OUTSIDE[label];
  if (outside) return outside;
  let m = /^vsm (.+)$/.exec(label);
  if (m) return { name: `vsm.${snake(m[1]!)}`, ofView: m[1] === "mask" || m[1] === "local mask", half: null };
  m = /^many lights (.+?)(?: ([01]))?$/.exec(label);
  if (m) return { name: `many_lights.${snake(m[1]!)}`, ofView: !LIGHTS_SHARED.has(m[1]!), half: m[2] ? (Number(m[2]) as 0 | 1) : null };
  m = /^distanceField\.(.+)$/.exec(label);
  if (m) return { name: `field.${snake(m[1]!)}`, ofView: false, half: null };
  m = /^gi\.(diffuse|specular|state)([01])0$/.exec(label);
  if (m) return { name: `gi.${m[1]}`, ofView: true, half: Number(m[2]) as 0 | 1 };
  m = /^gi\.view0(?:\.(.+))?$/.exec(label);
  if (m) return { name: `gi.${snake(m[1] ?? "view")}`, ofView: true, half: null };
  m = /^gi\.(gatherDiffuse|gatherSpecular|reflection|reflectionRay|resolved|filtered|diffuseOut)0$/.exec(label);
  if (m) return { name: `gi.${snake(m[1]!)}`, ofView: true, half: null };
  m = /^gi\.(colorHistory(?:\.levels)?)$/.exec(label);
  if (m) return { name: `gi.${snake(m[1]!)}`, ofView: true, half: null };
  m = /^gi\.(.+)$/.exec(label);
  if (m) return { name: `gi.${snake(m[1]!)}`, ofView: false, half: null };
  return null;
}

// -- the text ---------------------------------------------------------------------------------------------------------

/** `code` without comments, blank lines and trailing spaces, its bindings in group 0. */
function plain(code: string): string {
  let out = "";
  for (let i = 0; i < code.length; ) {
    if (code.startsWith("//", i)) {
      while (i < code.length && code[i] !== "\n") i++;
    } else if (code.startsWith("/*", i)) {
      let depth = 0;
      do {
        if (code.startsWith("/*", i)) (depth++, (i += 2));
        else if (code.startsWith("*/", i)) (depth--, (i += 2));
        else i++;
      } while (depth > 0 && i < code.length);
    } else out += code[i++];
  }
  out = out.replace(/@group\((\d+)\)\s*@binding\((\d+)\)/g, (_, g, b) => `@group(0) @binding(${bindingOf(Number(g), Number(b))})`);
  const lines = out.split("\n").map((l) => l.trimEnd()).filter((l) => l !== "");
  if (/[^\x20-\x7e\n]/.test(lines.join("\n"))) throw new Error("a kernel's text holds a character that is not ASCII: its byte ranges would not be its characters'");
  return lines.join("\n") + "\n";
}

/** Group `g`'s binding `b` in the core's one group. */
function bindingOf(group: number, binding: number): number {
  if (binding >= 100 || group >= 10) throw new Error(`group ${group}, binding ${binding} has no number in group 0`);
  return group * 100 + binding;
}

/** The declarations of a plain text, in order: each with its attributes, up to the `;` or `}` that ends it. */
function declarations(text: string): string[] {
  const parts: string[] = [];
  let part = "";
  let depth = 0;
  for (const line of text.slice(0, -1).split("\n")) {
    part += line + "\n";
    for (const c of line) {
      if ("([{".includes(c)) depth++;
      else if (")]}".includes(c)) depth--;
    }
    if (depth === 0 && /[;}]$/.test(line)) {
      parts.push(part);
      part = "";
    }
  }
  if (part !== "" || depth !== 0) throw new Error(`a kernel's text ends inside a declaration: ${part.slice(0, 80)}`);
  return parts;
}

/** Each declaration once, in the order first seen; a text is ranges of bytes of it. */
class Texts {
  text = "";
  private readonly at = new Map<string, number>();
  private readonly known = new Map<string, { readonly number: number; readonly parts: readonly (readonly [number, number])[] }>();

  /** The text's number (from 1) and its ranges, neighbours joined. */
  add(code: string): { readonly number: number; readonly parts: readonly (readonly [number, number])[] } {
    const known = this.known.get(code);
    if (known) return known;
    const parts: [number, number][] = [];
    for (const part of declarations(plain(code))) {
      let from = this.at.get(part);
      if (from === undefined) {
        from = this.text.length;
        this.at.set(part, from);
        this.text += part;
      }
      const last = parts[parts.length - 1];
      if (last && last[1] === from) last[1] = from + part.length;
      else parts.push([from, from + part.length]);
    }
    const added = { number: this.known.size + 1, parts };
    this.known.set(code, added);
    return added;
  }
}

/** What `code` declares at each group and binding: `var<storage, read> name: type;`. */
function declared(code: string): Map<string, { readonly space: string; readonly name: string; readonly type: string }> {
  const out = new Map<string, { space: string; name: string; type: string }>();
  for (const m of code.matchAll(/@group\((\d+)\)\s*@binding\((\d+)\)\s*var(?:<([^>]*)>)?\s+(\w+)\s*:\s*([^;]+);/g)) out.set(`${m[1]}.${m[2]}`, { space: m[3] ?? "", name: m[4]!, type: m[5]!.trim() });
  return out;
}

/** The layout entry a browser derives for a declaration. */
function derived(code: string, d: { readonly space: string; readonly name: string; readonly type: string }): any {
  if (d.space.startsWith("uniform")) return { buffer: { type: "uniform" } };
  if (d.space.startsWith("storage")) return { buffer: { type: d.space.includes("read_write") ? "storage" : "read-only-storage" } };
  if (d.type === "sampler") return { sampler: { type: "filtering" } };
  let m = /^texture_storage_(2d_array|2d|3d)<(\w+),\s*write>$/.exec(d.type);
  if (m) return { storageTexture: { format: m[2], viewDimension: m[1]!.replace("_", "-") } };
  m = /^texture_(2d_array|2d|3d|cube)<f32>$/.exec(d.type);
  // sampled by its name anywhere: a browser says "filterable" only of a texture read through a filtering sampler
  if (m) return { texture: { sampleType: new RegExp(`textureSample\\w*\\(\\s*${d.name}\\b`).test(code) ? "float" : "unfilterable-float", viewDimension: m[1]!.replace("_", "-") } };
  if (d.type === "texture_depth_2d") return { texture: { sampleType: "depth" } };
  throw new Error(`the kernels' generator knows no binding of type ${d.type}`);
}

// -- the Rust ---------------------------------------------------------------------------------------------------------

const FORMATS: Readonly<Record<string, string>> = { rgba16float: "Rgba16Float", r8unorm: "R8Unorm", rgba8unorm: "Rgba8Unorm", rg32uint: "Rg32Uint", rg16float: "Rg16Float", r32float: "R32Float", depth32float: "Depth32Float", rg11b10ufloat: "Rg11b10Ufloat" };
const DIMENSIONS: Readonly<Record<string, string>> = { "2d": "D2", "2d-array": "D2Array", "3d": "D3", cube: "Cube" };
const formatOf = (f: string): string => {
  const known = FORMATS[f];
  if (!known) throw new Error(`the kernels' generator knows no format ${f}`);
  return known;
};

interface Line {
  readonly binding: number;
  readonly text: string;
}

/** Every layout entry of a pipeline with its group. */
function entries(p: Pipeline): { readonly group: number; readonly entry: any }[] {
  if (p.layout) return p.layout.flatMap((list, group) => list.map((entry) => ({ group, entry })));
  const table = DERIVED.get(p.entry);
  const out: { group: number; entry: any }[] = [];
  for (const [key, d] of declared(p.code)) {
    const [group, binding] = key.split(".").map(Number) as [number, number];
    const uses = table ? table[group]! : "all";
    if (uses === "all" || uses.includes(binding)) out.push({ group, entry: { binding, ...derived(p.code, d) } });
  }
  return out;
}

/** The halves of the pairs that swap which `frame` wrote: a read of the other half is of the frame before. */
function written(dispatches: readonly Dispatched[], frame: number): Map<string, 0 | 1> {
  const out = new Map<string, 0 | 1>();
  for (const d of dispatches) {
    if (d.frame !== frame) continue;
    for (const { group, entry } of entries(d.pipeline)) {
      if (!entry.storageTexture && entry.buffer?.type !== "storage") continue;
      const b = d.bound.find((x) => x.group === group && x.binding === entry.binding);
      const from = b && nameOf(b.resource.label);
      if (from && "name" in from && from.half !== null) out.set(from.name, from.half);
    }
  }
  return out;
}

/** Whether `from` is this frame's half of a pair whose other half `d` reads: what it finds in it is of two frames ago. */
function writesAnew(d: Dispatched, from: From): boolean {
  if (!("name" in from) || from.half === null) return false;
  return d.bound.some((x) => {
    const other = x.resource.kind === "sampler" ? null : known(x.resource.label);
    return other !== null && "name" in other && other.name === from.name && other.half !== null && other.half !== from.half;
  });
}

const quoted = (s: string): string => JSON.stringify(s);

/** A dispatch's bindings as `Binding` constants, in the order of their numbers. */
function bindings(d: Dispatched, halves: ReadonlyMap<string, 0 | 1>): string[] {
  const lines: Line[] = [];
  let atlas = 0;
  const list = entries(d.pipeline);
  if (!d.pipeline.layout) list.sort((a, b) => a.group - b.group || a.entry.binding - b.entry.binding);
  for (const { group, entry } of list) {
    const at = bindingOf(group, entry.binding);
    const b = d.bound.find((x) => x.group === group && x.binding === entry.binding);
    if (!b) throw new Error(`${d.pipeline.label} binds nothing at group ${group}, binding ${entry.binding}`);
    if (entry.sampler) {
      const s = b.resource.descriptor;
      const linear = (f: string | undefined) => (f === "linear" ? "Linear" : "Nearest");
      if (s.compare || (s.minFilter ?? "nearest") !== (s.magFilter ?? "nearest")) throw new Error(`${d.pipeline.label}: a sampler the core has no words for`);
      const address = { "clamp-to-edge": "ClampToEdge", repeat: "Repeat", "mirror-repeat": "MirrorRepeat" }[(s.addressModeU ?? "clamp-to-edge") as string];
      lines.push({ binding: at, text: `sampler(${at}, FilterMode::${linear(s.minFilter)}, FilterMode::${linear(s.mipmapFilter)}, AddressMode::${address})` });
      continue;
    }
    const label = b.resource.label;
    // the atlas' pages are made as they fill: the kind gives each, or the one-voxel texture in its place
    const from: From = /^distanceField\.(noPage|atlas|page)/i.test(label) ? { given: atlas++ } : nameOf(label);
    const writes = !!entry.storageTexture || entry.buffer?.type === "storage";
    let source: string;
    if ("given" in from) source = `Source::Given(${from.given})`;
    else if (from.half !== null && halves.get(from.name) !== undefined && halves.get(from.name) !== from.half) {
      if (writes) throw new Error(`${d.pipeline.label} writes the frame before's ${from.name}`);
      source = `Source::Before(${quoted(from.name)})`;
    } else source = `Source::${from.ofView ? "GraphOfView" : "Graph"}(${quoted(from.name)})`;
    let bind: string;
    if (entry.buffer) bind = { uniform: "Bind::Uniform", "read-only-storage": "Bind::StorageRead", storage: writesAnew(d, from) ? "Bind::StorageWrite" : "Bind::StorageReadWrite" }[(entry.buffer.type ?? "uniform") as string]!;
    else if (entry.storageTexture) bind = `stored(TextureFormat::${formatOf(entry.storageTexture.format)}, TextureViewDimension::${DIMENSIONS[entry.storageTexture.viewDimension ?? "2d"]})`;
    else {
      const sample = { float: "FILTERED", "unfilterable-float": "LOADED", depth: "TextureSampleType::Depth" }[(entry.texture.sampleType ?? "float") as string];
      if (!sample) throw new Error(`${d.pipeline.label}: a texture of sample type ${entry.texture.sampleType}`);
      bind = `sampled(${sample}, TextureViewDimension::${DIMENSIONS[entry.texture.viewDimension ?? "2d"]})`;
    }
    let text = `Binding::new(${at}, ${source}, ${bind})`;
    if (b.dynamic >= 0 || b.offset > 0) {
      const stride = Math.ceil(b.size / 256) * 256;
      if (b.dynamic % stride !== 0 && b.dynamic >= 0) throw new Error(`${d.pipeline.label}: an offset of ${b.dynamic} is no multiple of ${stride}`);
      text += `.each(${b.size}, ${stride})`;
    } else if (b.size > 0 && b.size !== b.resource.size) text += `.each(${b.size}, ${Math.ceil(b.size / 256) * 256})`;
    if (b.view?.mipLevelCount === 1) text += `.part(Subresource::WHOLE.at_mip(${b.view.baseMipLevel}))`;
    lines.push({ binding: at, text });
  }
  lines.sort((a, b) => a.binding - b.binding);
  return lines.map((l) => l.text);
}

/** The workgroup an entry point declares; a size named by a constant is looked up. */
function workgroup(code: string, entry: string): readonly number[] {
  const m = new RegExp(`@workgroup_size\\(([^)]*)\\)\\s*fn\\s+${entry}\\b`).exec(code);
  if (!m) throw new Error(`no workgroup size of ${entry}`);
  const value = (s: string): number => {
    const n = Number(s.trim().replace(/u$/, ""));
    if (!Number.isNaN(n)) return n;
    const c = new RegExp(`const\\s+${s.trim()}\\s*(?::\\s*\\w+)?\\s*=\\s*([^;]+);`).exec(code);
    if (!c) throw new Error(`no constant ${s}`);
    return value(c[1]!);
  };
  const sizes = m[1]!.split(",").filter((s) => s.trim() !== "").map(value);
  return [sizes[0] ?? 1, sizes[1] ?? 1, sizes[2] ?? 1];
}

interface Made {
  readonly constant: string;
  readonly name: string;
  readonly text: string;
  /** Its dispatches' bindings, for the order. */
  readonly key: string;
}

/** A run of words: how many, the first, the step to the next, and how many words apart (zeros between). */
type Run = readonly [count: number, first: number, step: number, every: number];

/** The words of a new buffer as arithmetic runs, zeros at its end left out. */
function runs(bytes: Uint8Array): readonly Run[] {
  const words = new Uint32Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + (bytes.byteLength & ~3)));
  let end = words.length;
  while (end > 0 && words[end - 1] === 0) end--;
  /** The longest run from `i` of every `every`th word. */
  const from = (i: number, every: number): Run => {
    const step = i + every < end ? (words[i + every]! - words[i]!) >>> 0 : 0;
    const zeros = (at: number) => {
      for (let k = 1; k < every; k++) if ((words[at + k] ?? 0) !== 0) return false;
      return true;
    };
    let n = 1;
    while (zeros(i + (n - 1) * every) && i + n * every < end && (words[i + n * every]! - words[i + (n - 1) * every]!) >>> 0 === step) n++;
    // the last is followed by its zeros too
    if (n > 1 && !zeros(i + (n - 1) * every)) n--;
    return [n, words[i]!, n > 1 ? step : 0, every];
  };
  const out: Run[] = [];
  for (let i = 0; i < end; ) {
    let best = from(i, 1);
    // two words side by side are a run only by accident
    if (best[0] === 2 && best[2] !== 0) best = [1, words[i]!, 0, 1];
    for (const every of [2, 3, 4]) {
      const run = from(i, every);
      if (run[0] >= 8 && run[0] * every > best[0]) best = run;
    }
    out.push(best);
    i += best[0] * best[3];
  }
  return out;
}

const hex = (n: number): string => (n < 65536 ? String(n) : `0x${n.toString(16).toUpperCase()}`);
/** The most runs a new buffer's contents are written as; more is `Buffer::data`, which the kind uploads. */
const RUNS_MOST = 64;

/** `base + each × ⌈width ÷ tile⌉ × ⌈height ÷ tile⌉` for a buffer's bytes at every recorded size; tile 0: always `base`. */
function sized(bytes: readonly number[], what: string): { readonly base: number; readonly each: number; readonly tile: number } {
  if (bytes.every((b) => b === bytes[0])) return { base: bytes[0]!, each: 0, tile: 0 };
  for (const tile of [1, 2, 4, 8, 16, 32, 64, 128, 256]) {
    const tiles = SIZES.map(([w, h]) => Math.ceil(w / tile) * Math.ceil(h / tile));
    const each = (bytes[3]! - bytes[0]!) / (tiles[3]! - tiles[0]!);
    const base = bytes[0]! - each * tiles[0]!;
    if (Number.isInteger(each) && base >= 0 && bytes.every((b, i) => b === base + each * tiles[i]!)) return { base, each, tile };
  }
  throw new Error(`${what}: ${bytes.join(", ")} bytes follow no rule of the camera's size the generator knows`);
}

/** The numbers of a layout module's exports: `X = 3` and `X = { A: 1, B: 2 }`. */
function tables(layouts: readonly object[]): string[] {
  const out: string[] = [];
  const number = (name: string, n: number): string => (Number.isInteger(n) && n >= 0 ? `pub const ${name}: u32 = ${hex(n)};` : `pub const ${name}: f32 = ${Number.isInteger(n) ? `${n}.0` : n};`);
  const seen = new Set<string>();
  for (const layout of layouts) {
    for (const [name, value] of Object.entries(layout).sort(([a], [b]) => (a < b ? -1 : 1))) {
      if (!/^[A-Z][A-Z0-9_]*$/.test(name) || seen.has(name)) continue;
      if (typeof value === "number") out.push(`    ${number(name, value)}`);
      else if (value && typeof value === "object" && !Array.isArray(value) && Object.values(value).every((v) => typeof v === "number")) {
        out.push(`    pub mod ${name.toLowerCase()} {`);
        for (const [key, n] of Object.entries(value)) out.push(`        ${number(/^[0-9]/.test(key) ? `N${key}` : upper(key), n as number)}`);
        out.push("    }");
      } else continue;
      seen.add(name);
    }
  }
  return out;
}

/** The text of one module's two files. */
function moduleFiles(module: ModuleName, all: readonly Recording[]): { readonly rust: string; readonly wgsl: string } {
  const { what, label, layouts } = MODULES[module];
  const own = all.filter((r) => r.module === module);
  const first = own.filter((r) => r.width === SIZES[0][0]);
  const texts = new Texts();

  // Every kernel dispatched, by its label, entry point and text; a text several qualities share is one kernel.
  const kernels = new Map<string, { readonly pipeline: Pipeline; readonly in: Set<Recording>; readonly shapes: Map<string, { readonly d: Dispatched; readonly lines: readonly string[] }> }>();
  for (const r of first) {
    for (const p of r.pipelines) if (!LEFT_OUT.has(p.label) && !r.dispatches.some((d) => d.pipeline === p) && !own.some((o) => o.dispatches.some((d) => d.pipeline.code === p.code && d.pipeline.entry === p.entry))) throw new Error(`${p.label} (${r.quality}) is never run: the generator does not see what it binds`);
    let frame = -1;
    let halves: ReadonlyMap<string, 0 | 1> = new Map();
    for (const d of r.dispatches) {
      if (d.frame !== frame) halves = written(r.dispatches, (frame = d.frame));
      const p = d.pipeline;
      const key = `${p.label}\n${p.entry}\n${p.code}`;
      let k = kernels.get(key);
      if (!k) kernels.set(key, (k = { pipeline: p, in: new Set(), shapes: new Map() }));
      k.in.add(r);
      const lines = bindings(d, halves);
      const shape = lines.join("\n");
      if (!k.shapes.has(shape)) k.shapes.set(shape, { d, lines });
    }
  }
  const byLabel = new Map<string, number>();
  for (const k of kernels.values()) byLabel.set(k.pipeline.label, (byLabel.get(k.pipeline.label) ?? 0) + 1);

  const made: Made[] = [];
  const programs: Made[] = [];
  for (const k of kernels.values()) {
    const p = k.pipeline;
    const { number, parts } = texts.add(p.code);
    // several texts of one label are told apart by the options they are made for
    const options = byLabel.get(p.label)! > 1 ? [...k.in][0]!.options : [];
    let base = snake(p.label.replace(/^(vsm|many lights|distanceField\.|gi\.)/, ""));
    if (p.render) base = `raster_${base.replace(/^raster_|_(false|true)_.*$/g, "")}`; // a caster program's label also says its vertex streams
    if (options.length > 0) base += `_${options.join("_")}`;
    const shapes = [...k.shapes.values()];
    shapes.forEach(({ d, lines }, i) => {
      const name = shapes.length > 1 ? `${base}_${i}` : base;
      const text = [
        `    name: ${quoted(`${module === "lights" ? "many_lights" : module}.${name}`)},`,
        `    label: ${quoted(`${label}/${name}/kernel`)},`,
        `    entry: ${quoted(p.entry)},`,
        ...(p.render ? [`    fragment: ${p.fragment ? `Some(${quoted(p.fragment)})` : "None"},`] : [`    workgroup: [${workgroup(p.code, p.entry).join(", ")}],`]),
        ...(p.render ? [] : [`    sized_by: ${d.indirect ? `Some((${quoted((nameOf(d.indirect.buffer.label) as any).name)}, ${d.indirect.offset}))` : "None"},`]),
        `    text: TEXT,`,
        `    parts: &[${parts.map(([a, b]) => `[${a}, ${b}]`).join(", ")}],`,
        `    module: ${number},`,
        `    bindings: &[`,
        ...lines.map((l) => `        ${l},`),
        `    ],`,
      ].join("\n");
      (p.render ? programs : made).push({ constant: name.toUpperCase(), name, text, key: `${p.label}\n${p.entry}\n${p.code}\n${lines.join("\n")}` });
    });
  }
  for (const list of [made, programs]) {
    const names = new Set<string>();
    for (const m of list) {
      if (names.has(m.constant)) throw new Error(`${module}: two kernels are called ${m.constant}`);
      names.add(m.constant);
    }
  }

  const out: string[] = [
    `//! ${what}: generated, never edited by hand.`,
    "//!",
    "//! Written by `native/render/testdata/kernels/generate.ts` from the TypeScript, and held to it by",
    "//! `src/engine/render/core/generatedKernels.test.ts` (in `npm test`). To write it again:",
    "//!",
    "//! ```text",
    `//! ${WRITE_COMMAND}`,
    "//! ```",
    "//!",
    "//! What each item is: the parent module's notes.",
    "",
    "#![cfg_attr(rustfmt, rustfmt::skip)]",
    "#![allow(clippy::all)]",
    "",
    "use super::prelude::*;",
    "",
    `/// Every part of the module's texts, once (\`${module}.wgsl\`); a marker where the file is loaded (\`super::texts\`).`,
    `pub const TEXT: &str = super::texts::${upper(module)};`,
    "",
  ];
  for (const m of made) out.push(`pub const ${m.constant}: Kernel = Kernel {`, m.text, "};", "");
  out.push("/// Every kernel above, in the order the recorded frames first ran them.", `pub const KERNELS: &[Kernel] = &[${made.map((m) => m.constant).join(", ")}];`, "");
  for (const m of programs) out.push(`pub const DRAW_${m.constant}: Program = Program {`, m.text, "};", "");
  if (programs.length > 0) out.push("/// Every program above.", `pub const PROGRAMS: &[Program] = &[${programs.map((m) => `DRAW_${m.constant}`).join(", ")}];`, "");

  // The order of the fullest frame of the richest recording: the best quality, with every option.
  const last = first[first.length - 1]!;
  const count = new Map<number, number>();
  for (const d of last.dispatches) count.set(d.frame, (count.get(d.frame) ?? 0) + 1);
  const frame = [...count].reduce((a, b) => (b[1] > a[1] ? b : a))[0];
  const halves = written(last.dispatches, frame);
  const passes = new Map<number, number[]>();
  for (const d of last.dispatches) {
    if (d.frame !== frame || d.pipeline.render) continue;
    const key = `${d.pipeline.label}\n${d.pipeline.entry}\n${d.pipeline.code}\n${bindings(d, halves).join("\n")}`;
    if (!passes.has(d.pass)) passes.set(d.pass, []);
    passes.get(d.pass)!.push(made.findIndex((m) => m.key === key));
  }
  out.push(
    `/// The kernels the fullest recorded frame of one camera ran (quality ${last.quality}${last.options.length ? `, with ${last.options.join(" and ")}` : ""}), by their place in [\`KERNELS\`], a list a compute pass.`,
    "pub const ORDER: &[&[u8]] = &[",
    ...[...passes.values()].map((list) => `    &[${list.join(", ")}],`),
    "];",
    "",
  );

  // What a quality makes: every buffer and texture a kernel or a program binds, of this module or of another (global
  // illumination traces with the field's uniforms, which no kernel of the field's reads).
  const bound = new Set<string>();
  const binds = (resource: Resource) => {
    const from = nameOf(resource.label);
    if ("name" in from) bound.add(`${from.name} ${from.half}`);
  };
  for (const r of all) for (const d of r.dispatches) {
    for (const b of d.bound) if (b.resource.kind !== "sampler") binds(b.resource);
    if (d.indirect) binds(d.indirect.buffer);
  }
  const qualities = [...new Set(own.map((r) => r.quality))];
  const starts = new Map<string, string>();
  const data = new Map<string, Uint32Array>();
  const tiers: string[] = [];
  for (const quality of qualities) {
    const at = SIZES.map(([w]) => own.filter((r) => r.quality === quality && r.width === w).pop()!);
    const buffers: string[] = [];
    const textures: string[] = [];
    const seen = new Set<string>();
    // the last of a label is the one in use: a buffer that grew was made again
    for (const resource of [...at[0]!.resources].reverse()) {
      if (resource.kind === "sampler" || resource.external || /noPage|noCookies|blackSky/.test(resource.label)) continue;
      const from = known(resource.label);
      if (!from || !("name" in from) || !bound.has(`${from.name} ${from.half}`) || seen.has(from.name)) continue;
      seen.add(from.name);
      const here = at.map((r) => [...r.resources].reverse().find((x: Resource) => x.label === resource.label)!);
      const lifetime = from.half === null ? "Persistent" : "History";
      if (resource.kind === "buffer") {
        const s = sized(here.map((x) => x.size as number), resource.label);
        const first = at[0]!.writes.filter((w) => w.frame === MAKING && w.buffer === resource);
        let start = "&[]";
        let words = "&[]";
        if (first.length > 0) {
          const bytes = new Uint8Array(resource.size as number);
          for (const w of first) bytes.set(w.bytes, w.offset);
          const list = runs(bytes);
          if (list.length > RUNS_MOST) data.set((words = `DATA_${upper(from.name.replace(/^\w+\./, ""))}`), new Uint32Array(bytes.buffer));
          else if (list.length > 0) {
            const text = `&[${list.map(([n, a, step, every]) => (every === 1 ? `run(${n}, ${hex(a)}, ${hex(step)})` : `spread(${n}, ${hex(a)}, ${hex(step)}, ${every})`)).join(", ")}]`;
            const same = [...starts].find(([, t]) => t === text);
            start = same?.[0] ?? `START_${upper(from.name.replace(/^\w+\./, ""))}${[...starts.keys()].some((k) => k.startsWith(`START_${upper(from.name.replace(/^\w+\./, ""))}`)) ? `_${quality.toUpperCase()}` : ""}`;
            starts.set(start, text);
          }
        }
        buffers.unshift(`            Buffer { name: ${quoted(from.name)}, of_view: ${from.ofView}, lifetime: Lifetime::${lifetime}, base: ${s.base}, each: ${s.each}, tile: ${s.tile}, start: ${start}, data: ${words} },`);
      } else {
        const [w, h, layers] = [resource.size[0], resource.size[1], resource.size[2] ?? 1];
        const whole = here.every((x, i) => x.size[0] === SIZES[i]![0] && x.size[1] === SIZES[i]![1]);
        if (!whole && !here.every((x) => x.size[0] === w && x.size[1] === h)) throw new Error(`${resource.label}: its size follows no rule the generator knows`);
        const volume = resource.descriptor.dimension === "3d";
        textures.unshift(`            Texture { name: ${quoted(from.name)}, of_view: ${from.ofView}, lifetime: Lifetime::${lifetime}, format: TextureFormat::${formatOf(resource.descriptor.format)}, size: ${whole ? "None" : `Some([${w}, ${h}])`}, slices: ${volume ? layers : 0}, mips: ${resource.descriptor.mipLevelCount ?? 1} },`);
      }
    }
    tiers.push(`    Tier {`, `        quality: ${quoted(quality)},`, `        buffers: &[`, ...buffers, `        ],`, `        textures: &[`, ...textures, `        ],`, `    },`);
  }
  for (const [name, text] of starts) out.push(`const ${name}: &[Words] = ${text};`);
  if (starts.size > 0) out.push("");
  for (const [name, words] of data) {
    out.push(`const ${name}: &[u32] = &[`);
    for (let i = 0; i < words.length; i += 16) out.push(`    ${[...words.subarray(i, i + 16)].map(hex).join(", ")},`);
    out.push("];", "");
  }
  out.push("/// What each quality makes.", "pub const TIERS: &[Tier] = &[", ...tiers, "];", "", "/// The TypeScript's record tables: words, strides, flags.", "pub mod layout {", ...tables(layouts), "}", "");
  return { rust: out.join("\n"), wgsl: texts.text };
}

export const WRITE_COMMAND = "MYCO_WRITE_VECTORS=1 npx vitest run src/engine/render/core/generatedKernels.test.ts";

/** Every generated file by its name in `render-core/src/kernels/`. */
export async function generateKernels(): Promise<ReadonlyMap<string, string>> {
  const all = await recordAll(SIZES);
  const files = new Map<string, string>();
  for (const module of Object.keys(MODULES) as ModuleName[]) {
    const { rust, wgsl } = moduleFiles(module, all);
    files.set(`${module}.rs`, rust);
    files.set(`${module}.wgsl`, wgsl);
  }
  return files;
}
