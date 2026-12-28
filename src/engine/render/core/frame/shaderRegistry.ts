/**
 * @internal The core frame's shader registry, host half (CM3 seam S0h; `docs/design/0827-render-core/layouts.md`
 * section 15, "The registry"): through it a material shader (a shader graph's, a shader asset's: task D6), a plugin's
 * shader code (task D5a) or a shading model's own (task D18′) reaches the core's composer, which places it in the
 * slots of the frame's four templates (the geometry pass, the colour pass and the two shadow casters). One a core:
 * {@link shaderRegistry} gives the registry of a `CoreHost`.
 *
 * **What a caller does.**
 * - {@link ShaderRegistry.registerShader} registers a material shader under an id (9 on, the same from session to
 *   session). A material row that names the id (`MaterialColumns.shader`) draws with its code in all four passes;
 *   its keywords are the bits of the row's `keywords` ({@link ShaderRegistry.keywordBit}).
 * - {@link ShaderRegistry.registerPlugin} registers a plugin's contribution **with its feature's name**: the code is
 *   placed in the pipelines of the material rows that have the feature's bit (`MaterialColumns.features`), and of no
 *   other row. `null` for the feature: the code is in every pipeline (a shading model's own code, limited by the
 *   contribution's `shadingModel`). A feature is turned on in a material through
 *   `registerMaterialFeatures` (`materialResolvers.ts`) or by the material's resolver.
 * - {@link ShaderRegistry.featureBit} gives a feature's bit, for good: the first asker of a name gives it the next
 *   bit (64 at most).
 * - {@link ShaderRegistry.contribute} is `RenderHost.slots.register`'s core side (`CoreRenderHost.ts`): the
 *   contribution is on every material, as on Babylon's backend, until it is taken back.
 *
 * **Values and textures of its own** (task D5a). A plugin's contribution may declare `uniforms` and `textures` (2D),
 * and so may a material shader. All of them live in the one block a material row has (`MATERIAL_BLOCK_BYTES`) and its
 * own texture slots, which every row drawn with a plugin shares with its shader:
 * - a shader's values are from byte 0 up and its textures from slot 4 up; a **plugin's** are given a place at its
 *   first registration, from the block's end down and from slot 9 down (10 and 11 are the draw's own), which no other
 *   plugin has and which is its for the core's life: {@link PluginPlace}. A plugin that finds no room is refused, by
 *   name. The record tells the core each place; the core's composer declares it;
 * - the code reads a value as `plugin.<owner>.<name>` and a texture as `<owner>_<name>`, with the sampler
 *   `<owner>_<name>_sampler` (a `-` of the owner's name is `_` in WGSL). It declares no binding itself: a shader whose
 *   text does ({@link ShaderRegistry.declares}) shares no material with a plugin that has a place there. The eye and the
 *   shader graphs declare their values here and their textures in their text (a project's code names those);
 * - the values are written where the material's row is (`materialRows.ts`): a plugin's by its layer's `write`
 *   (`registerMaterialFeatures`), a shader's by its resolver (`MaterialColumns.block`). So a contribution that no
 *   layer brings (`RenderHost.slots`, or one in every pipeline) has none.
 *
 * **A registration is for the core's life.** The core keeps it across devices (nothing is registered again after a
 * loss) and has no call that takes one out: an id names one shader and an owner one plugin, and the same content
 * registered again is the same registration. Changed content takes another id (a shader) or owner (a plugin); the
 * core refuses it under the old one, by name.
 *
 * **Refusals are named.** What the core refuses (a slot the templates have no point for yet, such as the lighting
 * slots until CM4's task D5b; text that does not compose; a full table; a name no shader can test) and what the
 * converter refuses (see {@link contributionCode}) answer false, or -1 for a bit, and are warned once each with the
 * core's own words; {@link ShaderRegistry.refusals} counts the core's.
 *
 * **In a worker** (task W12b; the port `workerCalls(host)`) a registration goes with the frame's uploads and is taken
 * here at once: what only the core can say of it (a slot with no point, text that does not compose, a full table) the
 * worker says on the console and counts (`Results.diagnostics().hostRefusals`), and the materials draw without the
 * code. What the page can tell is refused here as above: another content under a taken id or owner, and a feature's
 * name or the 65th. A feature's bit is given here, and the worker's core gives the same (`worker/pageCalls.ts`).
 *
 * **The record** the core reads is `render_core::passes::kinds::registry::record`'s (layouts.md section 15 has it
 * whole): little-endian `u32` words (a header, each keyword, each code entry), then the text the words name by
 * offset and length. Its numbers are mirrored here by hand: it is the boundary's own record, with its version in
 * word 0, and no layout constant (`shaderRegistry.test.ts` holds this writer to the built module).
 *
 * Costs: a registration encodes its record and crosses once; a bit is asked of the core once a name. Nothing a frame.
 *
 * Imports nothing of Babylon and nothing under `render/babylon/` (`src/engine/tests/coreFramePath.test.ts`).
 */
import { SHADING_MODELS, type ShadingModel, type SlotContribution, type SlotName } from "../../feature/slots";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost } from "../CoreHost";
import type { MaterialCalls } from "../CoreMemory";
import { HostBuffers } from "../HostBuffers";
import { workerCalls } from "../workerCalls";
import { MATERIAL_BLOCK_BYTES, UNIFORM_TYPES, uniformLayout, type UniformField, type UniformLayout } from "./uniformBlock";

// --- The record (`registry::record`) ---------------------------------------------------------------------------------

const RECORD_VERSION = 2;
const RECORD_KIND_SHADER = 0;
const RECORD_KIND_PLUGIN = 1;
const RECORD_HEADER_WORDS = 16;
const RECORD_KEYWORD_WORDS = 2;
const RECORD_ENTRY_WORDS = 12;
const RECORD_FIELD_WORDS = 4;
const RECORD_TEXTURE_WORDS = 4;
const WORD_VERSION = 0, WORD_KIND = 1, WORD_ID = 2, WORD_MODEL = 3, WORD_NAME = 4, WORD_OWNER = 6, WORD_KEYWORDS = 8, WORD_ENTRIES = 9;
const WORD_VALUES = 10, WORD_VALUES_BYTES = 11, WORD_FIELDS = 12, WORD_TEXTURES = 13;
const ENTRY_WORD_SLOT = 0, ENTRY_WORD_MODELS = 2, ENTRY_WORD_LAYER = 3, ENTRY_WORD_TEXT = 4, ENTRY_WORD_READS = 6, ENTRY_WORD_SOURCE = 8, ENTRY_WORD_LINE = 10;
const FIELD_WORD_NAME = 0, FIELD_WORD_TYPE = 2;
const TEXTURE_WORD_NAME = 0, TEXTURE_WORD_SLOT = 2;

// --- Where a material's own values and textures are (`render_shader::geometry::bind`) ----------------------------------

/** The first of a material's own texture slots, and the last a plugin may have (the two after it are the draw's own). */
const FIRST_OWN_SLOT = 4;
const LAST_PLUGIN_SLOT = 9;
/** The bindings of the material's block and of own texture slot 4 (its sampler the next, slot 5's two after it, …). */
const VALUES_BINDING = 9;
const OWN_TEXTURE_BINDING = 10;

/** The first id a registered shader may have (`render_shader::frame::FIRST_SHADER_ID`): 0 to 8 are the built-in shaders. */
export const FIRST_SHADER_ID = 9;

/** One slot's code as the core takes it: WGSL, the body of the slot's function over the slot's contexts. */
export interface ShaderCode {
  readonly slot: SlotName;
  readonly wgsl: string;
  /** The shading models the code is for; every model when left out. */
  readonly models?: readonly ShadingModel[];
  /** Its place among the slot's contributions, lower first; 0 when left out. */
  readonly layer?: number;
  /** The context fields it reads (required in a lighting slot). */
  readonly reads?: readonly string[];
  /** Where the text comes from, for the line map: a file or asset name (the owner's when left out) and the line its first line is on (1 when left out). */
  readonly source?: string;
  readonly line?: number;
}

/** A material shader as it is registered. */
export interface MaterialShader {
  /** {@link FIRST_SHADER_ID} on; the same from session to session (a recorded pipeline key names it). */
  readonly id: number;
  /** Its asset's name, for messages and labels. */
  readonly name: string;
  /** The owner of its code: a letter, then letters, digits, `_` and `-` (it names the slots' functions). */
  readonly owner: string;
  /** The shading model of its draws when the material row names none; `default` when left out. */
  readonly model?: ShadingModel;
  /** Its keywords (`KW_*`), at most 64: bit `i` of a material row's `keywords` turns on the `i`-th. */
  readonly keywords?: readonly string[];
  /**
   * Its own values, from byte 0 of the material's block in this order (`uniformLayout` says where each is): its
   * resolver writes them into `MaterialColumns.block`. A shader that declares them here, and not a binding in its
   * text, can share a material with a plugin that has values.
   */
  readonly uniforms?: readonly UniformField[];
  /** Its own textures' names, from texture slot 4 up, at most eight: its resolver takes each slot. */
  readonly textures?: readonly string[];
  readonly code: readonly ShaderCode[];
}

/** The values and textures of an owner's own, and where they are in a material. */
interface OwnRecord {
  readonly offset: number;
  readonly layout: UniformLayout;
  readonly uniforms: readonly UniformField[];
  readonly textures: readonly { readonly name: string; readonly slot: number }[];
}

/** Where a registered plugin's values and textures are in every material it is laid over. */
export interface PluginPlace {
  /** The feature that turns its code on. */
  readonly feature: string;
  /** The first byte of its values in the material's block, and where each is from there (`bytes` 0: it has none). */
  readonly offset: number;
  readonly layout: UniformLayout;
  /** The material texture slot of each of its textures, by name. */
  readonly slots: ReadonlyMap<string, number>;
  /** Those slots, in the textures' order. */
  readonly taken: readonly number[];
}

/** A registered plugin: the record's bytes, where its values and textures are, and what its text does. */
interface RegisteredPlugin {
  readonly owner: string;
  readonly bytes: Uint8Array;
  readonly place: PluginPlace;
  readonly facts: CodeFacts;
}

/** What {@link contributionCode} answers: the code the core takes, and what it refuses of the contribution, a sentence a fault. */
export interface ConvertedContribution {
  readonly code: readonly ShaderCode[];
  readonly faults: readonly string[];
}

/**
 * **The one converter** from the engine's `SlotContribution` (`render/feature/slots.ts`) to the code the core takes:
 * - a slot's `wgsl` text is the entry's; `glsl` is not read (the core frame is WebGPU's); a slot with no WGSL
 *   (`wgsl: null`) gives no entry;
 * - a slot whose `wgsl` is `{ after }` gives that text: a slot of the core's templates is one function, called where
 *   the template's value stands, which is after the statement Babylon's template restates. **`{ before }` is a
 *   fault**: there is no point before the template's own statement, and placing the text after it would change what
 *   it means;
 * - `shadingModel` becomes each entry's `models`; `layer` and `reads` are the entry's;
 * - **`uniforms` and `textures`** are the registry's to place (the file's header); a texture that is not `2d` is a
 *   fault (a material's own slots bind 2D textures);
 * - **`viewValues`** are what the templates' `view` already has, by name and type: `time` (`f32`) and `size`
 *   (`vec2f`), read as `view.time` and `view.size` in the scene templates (a shadow caster has no view). Any other is
 *   a fault;
 * - a contribution with no WGSL at all is a fault.
 *
 * `features` is not the converter's: it names what the contribution turns on, which its caller lays over materials.
 */
export function contributionCode(contribution: SlotContribution): ConvertedContribution {
  const code: ShaderCode[] = [], faults: string[] = [];
  const models = contribution.shadingModel;
  for (const entry of contribution.slots) {
    let wgsl: string | null | undefined;
    if (entry.wgsl === null || typeof entry.wgsl === "string") wgsl = entry.wgsl;
    else if (entry.wgsl.before !== undefined) {
      faults.push(`slot "${entry.slot}" gives text before the template's statement: a slot of the core's templates is one function, called where the template's value stands (give the text as \`after\`, or as one string)`);
      continue;
    } else wgsl = entry.wgsl.after;
    if (wgsl === null || wgsl === undefined) continue;
    code.push({ slot: entry.slot, wgsl, models, layer: entry.layer, reads: entry.reads });
  }
  for (const { name, dim } of contribution.textures ?? []) {
    if (dim !== "2d") faults.push(`its texture "${name}" is ${dim}: a material's own texture slots bind 2d textures`);
  }
  for (const { name, type } of contribution.viewValues ?? []) {
    if (VIEW_VALUES[name] !== type) faults.push(`it declares the view value "${name}" (${type}): the core frame's view gives a slot \`time\` (f32) and \`size\` (vec2f)`);
  }
  if (code.length === 0 && faults.length === 0) faults.push("it has no WGSL: the core frame is WebGPU's");
  return { code, faults };
}

/** The view values the scene templates' `view` has (`render_shader::context`), with their types. */
const VIEW_VALUES: Readonly<Record<string, string | undefined>> = { time: "f32", size: "vec2f" };

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** The record of a shader (`feature` unused) or a plugin (`id`, `model` and `keywords` unused), as the core reads it. */
function encode(kind: number, id: number, model: number, name: string, owner: string, keywords: readonly string[], code: readonly ShaderCode[], own: OwnRecord): Uint8Array {
  const words =
    RECORD_HEADER_WORDS + keywords.length * RECORD_KEYWORD_WORDS + code.length * RECORD_ENTRY_WORDS + own.uniforms.length * RECORD_FIELD_WORDS + own.textures.length * RECORD_TEXTURE_WORDS;
  const head = new Uint32Array(words);
  const texts: Uint8Array[] = [];
  let end = words * 4;
  /** `text` after the words: its offset at `word`, its length at the next. */
  const put = (word: number, text: string): void => {
    const bytes = encoder.encode(text);
    head[word] = end;
    head[word + 1] = bytes.length;
    texts.push(bytes);
    end += bytes.length;
  };
  head[WORD_VERSION] = RECORD_VERSION;
  head[WORD_KIND] = kind;
  head[WORD_ID] = id;
  head[WORD_MODEL] = model;
  put(WORD_NAME, name);
  put(WORD_OWNER, owner);
  head[WORD_KEYWORDS] = keywords.length;
  head[WORD_ENTRIES] = code.length;
  head[WORD_VALUES] = own.offset;
  head[WORD_VALUES_BYTES] = own.layout.bytes;
  head[WORD_FIELDS] = own.uniforms.length;
  head[WORD_TEXTURES] = own.textures.length;
  let at = RECORD_HEADER_WORDS;
  for (const keyword of keywords) {
    put(at, keyword);
    at += RECORD_KEYWORD_WORDS;
  }
  for (const entry of code) {
    put(at + ENTRY_WORD_SLOT, entry.slot);
    let mask = 0;
    for (const m of entry.models ?? []) mask |= 1 << SHADING_MODELS.indexOf(m);
    head[at + ENTRY_WORD_MODELS] = mask;
    head[at + ENTRY_WORD_LAYER] = entry.layer ?? 0;
    put(at + ENTRY_WORD_TEXT, entry.wgsl);
    put(at + ENTRY_WORD_READS, (entry.reads ?? []).join(","));
    put(at + ENTRY_WORD_SOURCE, entry.source ?? "");
    head[at + ENTRY_WORD_LINE] = entry.line ?? 0;
    at += RECORD_ENTRY_WORDS;
  }
  for (const field of own.uniforms) {
    put(at + FIELD_WORD_NAME, field.name);
    head[at + FIELD_WORD_TYPE] = UNIFORM_TYPES.indexOf(field.type);
    at += RECORD_FIELD_WORDS;
  }
  for (const texture of own.textures) {
    put(at + TEXTURE_WORD_NAME, texture.name);
    head[at + TEXTURE_WORD_SLOT] = texture.slot;
    at += RECORD_TEXTURE_WORDS;
  }
  const bytes = new Uint8Array(end);
  const view = new DataView(bytes.buffer);
  for (let w = 0; w < words; w++) view.setUint32(w * 4, head[w]!, true);
  let offset = words * 4;
  for (const text of texts) {
    bytes.set(text, offset);
    offset += text.length;
  }
  return bytes;
}

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/** A shading model named that is none (a caller outside TypeScript's check): the fault's words, or null. */
function unknownModel(models: readonly ShadingModel[] | undefined): string | null {
  for (const m of models ?? []) if (!SHADING_MODELS.includes(m)) return `it names the shading model "${m}", which is not one of ${SHADING_MODELS.join(", ")}`;
  return null;
}

/** A value's type that is none (a caller outside TypeScript's check): the fault's words, or null. */
function unknownType(fields: readonly UniformField[] | undefined): string | null {
  for (const { name, type } of fields ?? []) if (!UNIFORM_TYPES.includes(type)) return `its value "${name}" is of type "${type}", which is not one of ${UNIFORM_TYPES.join(", ")}`;
  return null;
}

/** The bindings `code`'s text declares by hand in a material's group. */
function handBindings(code: readonly ShaderCode[]): Set<number> {
  const found = new Set<number>();
  for (const { wgsl } of code) for (const match of wgsl.matchAll(/@binding\(\s*(\d+)/g)) found.add(Number(match[1]));
  return found;
}

/** The slots whose code runs in the vertex stage (`render_shader::fill`'s rules: a statement of the vertex context). */
const VERTEX_SLOTS: ReadonlySet<SlotName> = new Set<SlotName>(["vertex.position", "vertex.world", "vertex.end", "worldPosition", "previousPosition"]);

/** Whether `code` has a vertex slot's text, and for which shading models (a bit each; 0: it has none, all ones: every model). */
function vertexModels(code: readonly ShaderCode[]): number {
  let mask = 0;
  for (const { slot, models } of code) if (VERTEX_SLOTS.has(slot)) mask |= modelBits(models);
  return mask;
}

/** What a registered plugin's or shader's text does beyond its slots. */
interface CodeFacts {
  /** The shading models its vertex code is for ({@link vertexModels}). */
  readonly vertex: number;
  /** The shading models for which it writes the own varying `own0`, and `own1`. */
  readonly own: readonly [number, number];
}

const EVERY_MODEL = 0xffffffff;

function modelBits(models: readonly ShadingModel[] | undefined): number {
  if (models === undefined || models.length === 0) return EVERY_MODEL;
  let mask = 0;
  for (const m of models) mask |= 1 << SHADING_MODELS.indexOf(m);
  return mask >>> 0;
}

/** `.own0` or `.own1` (with a component after it) before an assignment, or behind an `&`: written, as `render_shader::context::writes_own_varying` has it. */
const OWN_WRITTEN = /\.\s*own([01])\b(?:\s*\.\s*\w+|\s*\[[^\]]*\])*\s*(?:[-+*/%&|^]|<<|>>)?=(?!=)|(?<!&)&(?!&)[\s(*]*\w+[\s)]*\.\s*own([01])\b/g;

/** What `code` does, read from its text whatever its `#ifdef`s. */
function factsOf(code: readonly ShaderCode[]): CodeFacts {
  const own: [number, number] = [0, 0];
  for (const { slot, wgsl, models } of code) {
    if (!VERTEX_SLOTS.has(slot) && slot !== "vertex.definitions") continue;
    for (const match of wgsl.replace(/\/\/.*|\/\*[\s\S]*?\*\//g, " ").matchAll(OWN_WRITTEN)) {
      const lane = Number(match[1] ?? match[2]);
      own[lane] = (own[lane]! | modelBits(models)) >>> 0;
    }
  }
  return { vertex: vertexModels(code), own };
}

/** The bytes the core's last refusal is read into: a length, then its words. */
const REFUSAL_BYTES = 1024;
const REFUSAL_ROOM = new Uint8Array(REFUSAL_BYTES);

const nothing = (): void => {};

/** The feature a contribution registered through `RenderHost.slots` is turned on by: its owner's, a `-` made `_`. */
const ownFeature = (owner: string): string => `PLUGIN_${wgslOwner(owner)}`;

/** An owner as the composer's WGSL names it (`render_shader::fill::function_owner`). */
const wgslOwner = (owner: string): string => owner.replace(/-/g, "_");

/** The owners the engine's own shaders are registered under (`hairSkinEye.ts`; `coreWgsl.ts`' `CORE_VALUES_OWNER`; the composer's own `myco_kind`). */
const ENGINE_OWNERS = /^(hair|skin|eye|myco_.*)$/;

/** The shader registry of one core: see the file's header. */
export class ShaderRegistry {
  /** Moves when {@link everywhere} changes: the material writer writes every row again. */
  version = 0;
  /**
   * The features on in every material row (`MaterialColumns.features`' 64 bits, the low word first): those of the
   * contributions registered through {@link contribute} and not taken back.
   */
  readonly everywhere = new Uint32Array(2);

  /** The shaders registered, by id: the record's bytes and the keywords. */
  private readonly shaders = new Map<number, { readonly bytes: Uint8Array; readonly keywords: readonly string[]; readonly bindings: ReadonlySet<number>; readonly model: number; readonly facts: CodeFacts }>();
  /** The plugins registered, by owner, and in the order they were (what is asked whenever a row is written walks these). */
  private readonly plugins = new Map<string, RegisteredPlugin>();
  private readonly pluginList: RegisteredPlugin[] = [];
  /** What {@link pluginPlace} answered for a contribution. */
  private readonly places = new WeakMap<SlotContribution, PluginPlace | null>();
  /** The plugins' values are from this byte of a material's block on, and their textures in the slots after this one. */
  private valuesFrom = MATERIAL_BLOCK_BYTES;
  private slotsAfter = LAST_PLUGIN_SLOT;
  /** Each feature's bit as the core answered it (-1: refused). */
  private readonly bits = new Map<string, number>();
  /** How many contributions hold each bit of {@link everywhere}. */
  private readonly held = new Uint16Array(64);
  private readonly warned = new Set<string>();

  constructor(private readonly host: CoreHost) {}

  /**
   * Registers `shader` with the core; true when it is registered (now, or before with the same content). False,
   * warned once with the reason: an id below {@link FIRST_SHADER_ID} or held by a shader of other content, an owner
   * that cannot name a function, a slot the templates have no point for yet, text that does not compose into the
   * four templates, or 256 shaders (in a worker, the last three are the worker's to say: the file's header).
   */
  registerShader(shader: MaterialShader): boolean {
    const who = `shader ${shader.id} "${shader.name}"`;
    let fault = unknownModel(shader.model === undefined ? undefined : [shader.model]);
    for (const code of shader.code) fault ??= unknownModel(code.models);
    fault ??= unknownType(shader.uniforms);
    if (fault !== null) return this.refuse(who, fault);
    const keywords = shader.keywords ?? [], uniforms = shader.uniforms ?? [];
    const own = { offset: 0, layout: uniformLayout(uniforms), uniforms, textures: (shader.textures ?? []).map((name, n) => ({ name, slot: FIRST_OWN_SLOT + n })) };
    const record = encode(RECORD_KIND_SHADER, shader.id, SHADING_MODELS.indexOf(shader.model ?? "default"), shader.name, shader.owner, keywords, shader.code, own);
    const before = this.shaders.get(shader.id);
    if (before !== undefined && same(before.bytes, record)) return true;
    if (!this.cross(who, "shader", record, before !== undefined)) return false;
    const model = SHADING_MODELS.indexOf(shader.model ?? "default");
    this.shaders.set(shader.id, { bytes: record, keywords: keywords.slice(), bindings: handBindings(shader.code), model, facts: factsOf(shader.code) });
    return true;
  }

  /**
   * Registers `contribution`'s code with the core as a plugin's, turned on by the feature named `feature` (given a
   * bit when it has none); `null`: the code is in every pipeline. True when it is registered (now, or before with the
   * same content and feature). False, warned once with the reason: what {@link contributionCode} refuses, an owner
   * registered with other content or that is an engine shader's or another plugin's name in WGSL, a feature that is no
   * name a shader can test (a letter or `_`, then letters, digits and `_`), and what {@link registerShader} says of slots, text and a full table (64 plugins, 64 features);
   * values or textures of its own with no feature to lay them by (`null`), or with no room left for them
   * (all plugins share {@link MATERIAL_BLOCK_BYTES} bytes and texture slots 4 to 9 of a material).
   */
  registerPlugin(contribution: SlotContribution, feature: string | null): boolean {
    const who = `contribution "${contribution.owner}"`;
    const { code, faults: said } = contributionCode(contribution), faults = said.slice();
    for (const fault of [unknownModel(contribution.shadingModel), unknownType(contribution.uniforms)]) if (fault !== null) faults.push(fault);
    const uniforms = contribution.uniforms ?? [], textures = contribution.textures ?? [];
    const named = this.ownerTaken(contribution.owner);
    if (named !== null) faults.push(named);
    if (feature === null && uniforms.length + textures.length !== 0) faults.push("it declares uniforms or textures and is in every pipeline: only a layer of features (`registerMaterialFeatures`) gives a material's values");
    if (faults.length !== 0) return this.refuse(who, faults.join("; "));

    const before = this.plugins.get(contribution.owner);
    const layout = uniformLayout(uniforms);
    // the place it has (other content under its name is the core's to refuse), or the next free one, kept only when
    // the core takes the registration
    const offset = layout.bytes === 0 ? 0 : (before?.place.offset ?? this.valuesFrom - layout.bytes);
    if (before === undefined) {
      const slots = this.slotsAfter - FIRST_OWN_SLOT + 1;
      if (offset < 0) return this.refuse(who, `its values take ${layout.bytes} bytes and the plugins before it left ${this.valuesFrom} of a material's ${MATERIAL_BLOCK_BYTES}`);
      if (textures.length > slots) return this.refuse(who, `it has ${textures.length} textures and the plugins before it left ${slots} of a material's slots`);
    }
    const placed = textures.map(({ name }, n) => ({ name, slot: before?.place.slots.get(name) ?? this.slotsAfter - n }));
    const record = encode(RECORD_KIND_PLUGIN, 0, 0, feature ?? "", contribution.owner, [], code, { offset, layout, uniforms, textures: placed });
    if (before !== undefined && same(before.bytes, record)) return true;
    // (in a worker the feature's bit goes before the plugin that would ask the core for it: the page's order is the bits')
    if (before === undefined && feature !== null && workerCalls(this.host) !== null && this.featureBit(feature) < 0) return false;
    if (!this.cross(who, "plugin", record, before !== undefined)) return false;
    if (layout.bytes !== 0) this.valuesFrom = offset;
    this.slotsAfter -= textures.length;
    const place: PluginPlace = { feature: feature ?? "", offset, layout, slots: new Map(placed.map(({ name, slot }) => [name, slot])), taken: placed.map(({ slot }) => slot) };
    const plugin: RegisteredPlugin = { owner: contribution.owner, bytes: record, place, facts: factsOf(code) };
    // (one owner twice: only where the core took other content under its name)
    if (before === undefined) this.pluginList.push(plugin);
    else this.pluginList[this.pluginList.indexOf(before)] = plugin;
    this.plugins.set(contribution.owner, plugin);
    return true;
  }

  /** Whose name in WGSL a plugin's `owner` would be, in words: one of the engine's own shaders' or another plugin's; null for nobody's. */
  private ownerTaken(owner: string): string | null {
    const name = wgslOwner(owner);
    if (ENGINE_OWNERS.test(name)) return "its owner is a name of the engine's own shaders (`hair`, `skin`, `eye` and every name that begins with `myco_`): a material of theirs could not hold its code; name it after the plugin";
    for (const other of this.plugins.keys()) if (other !== owner && wgslOwner(other) === name) return `its owner is the plugin "${other}"'s in WGSL, where a \`-\` is \`_\`: name one of them otherwise`;
    return null;
  }

  /**
   * Where the plugin of a layer of features keeps its values and textures: `contribution` registered under a feature
   * of its own (`PLUGIN_<owner>`) the first time it is asked, which its caller turns on. Null when it is refused
   * (warned once, as {@link registerPlugin} says). Asked of the same object again, it answers as the first time.
   */
  pluginPlace(contribution: SlotContribution): PluginPlace | null {
    let place = this.places.get(contribution);
    if (place === undefined) {
      place = this.registerPlugin(contribution, ownFeature(contribution.owner)) ? this.plugins.get(contribution.owner)!.place : null;
      this.places.set(contribution, place);
    }
    return place;
  }

  /**
   * Whether registered shader `shader`'s own text declares a binding that `place` has: such a shader's module can't
   * hold the plugin's code too (a binding is declared once), so the plugin is left off its materials.
   */
  declares(shader: number, place: PluginPlace): boolean {
    const bindings = this.shaders.get(shader)?.bindings;
    if (bindings === undefined || bindings.size === 0) return false;
    if (place.layout.bytes !== 0 && bindings.has(VALUES_BINDING)) return true;
    for (let t = 0; t < place.taken.length; t++) {
      const at = OWN_TEXTURE_BINDING + 2 * (place.taken[t]! - FIRST_OWN_SLOT);
      if (bindings.has(at) || bindings.has(at + 1)) return true;
    }
    return false;
  }

  /**
   * Whether a material row of these words has code in the vertex slots: its shader's, or that of a plugin its features
   * turn on, for the row's shading model. On a kind that places its own vertex (a crowd, a cluster) that code runs for the
   * varyings it writes and the kind's position and normal win (ruling R132 as amended; `crowdRows.ts` and
   * `worldRows.ts` say so once, by the material's name).
   */
  vertexCode(shader: number, low: number, high: number, model: number): boolean {
    const drawn = this.shaders.get(shader), bit = 1 << (model || (drawn?.model ?? 0));
    if (drawn !== undefined && (drawn.facts.vertex & bit) !== 0) return true;
    for (const plugin of this.plugins.values()) if ((plugin.facts.vertex & bit) !== 0 && this.isOn(plugin.place.feature, low, high)) return true;
    return false;
  }

  /**
   * Who writes an own varying (`vertex.own0`, `own1`) that `place`'s plugin writes too, in a material row of these
   * words: the row's shader, or a plugin its features turn on. In words; null when each has one writer. The composer
   * refuses a module in which one has two, so the plugin is left off such a material, as for {@link declares}.
   */
  ownTaken(shader: number, low: number, high: number, model: number, place: PluginPlace): string | null {
    const plugins = this.pluginList;
    let mine: CodeFacts | undefined;
    for (let i = 0; i < plugins.length; i++) if (plugins[i]!.place === place) mine = plugins[i]!.facts;
    if (mine === undefined || (mine.own[0] | mine.own[1]) === 0) return null;
    const drawn = this.shaders.get(shader), bit = 1 << (model || (drawn?.model ?? 0));
    for (let lane = 0; lane < 2; lane++) {
      if ((mine.own[lane]! & bit) === 0) continue;
      if (drawn !== undefined && (drawn.facts.own[lane]! & bit) !== 0) return `its shader's vertex code writes \`own${lane}\`, which the plugin's writes too (a varying has one writer)`;
      for (let i = 0; i < plugins.length; i++) {
        const { owner, place: other, facts } = plugins[i]!;
        if (other !== place && (facts.own[lane]! & bit) !== 0 && this.isOn(other.feature, low, high)) return `the plugin "${owner}" writes \`own${lane}\` there, which this one writes too (a varying has one writer)`;
      }
    }
    return null;
  }

  /** Whether the feature `name` is on in a row's features (`low` and `high`); a plugin's with no feature always is. */
  private isOn(name: string, low: number, high: number): boolean {
    if (name === "") return true;
    const bit = this.bits.get(name) ?? -1;
    return bit >= 0 && ((bit < 32 ? low : high) & (1 << (bit & 31))) !== 0;
  }

  /**
   * The bit of the feature named `name` in a material row's `features` (0 to 63: word `bit >> 5`, bit `bit & 31`),
   * the same for the core's life; a name with none is given the next. -1, warned once: a name no shader can test,
   * or 64 features.
   */
  featureBit(name: string): number {
    const known = this.bits.get(name);
    if (known !== undefined) return known;
    let bit: number;
    const worker = workerCalls(this.host);
    if (worker) {
      bit = worker.feature(name);
      if (bit < 0) this.refuse(`feature "${name}"`, "it is no name a shader can test (a letter or `_`, then letters, digits and `_`), or 64 features have a bit, the most");
    } else {
      const bytes = encoder.encode(name);
      const at = this.staged(bytes);
      // the core answers the bit plus 1; 0: refused
      bit = (at === 0 ? 0 : (this.calls().material_feature?.(at, bytes.length) ?? 0) >>> 0) - 1;
      if (bit < 0) this.refuse(`feature "${name}"`, at === 0 ? "it is no name (or the module has no memory for it)" : this.lastRefusal());
    }
    this.bits.set(name, bit);
    return bit;
  }

  /** The bit of `keyword` in the `keywords` of a material row drawn with registered shader `shader`; -1 for a shader not registered here or a keyword it does not have. */
  keywordBit(shader: number, keyword: string): number {
    return this.shaders.get(shader)?.keywords.indexOf(keyword) ?? -1;
  }

  /**
   * `RenderHost.slots.register`'s core side: `contribution` is on **every material**, as a contribution registered
   * with Babylon's backend is. Its code is registered as a plugin's under a feature of its own
   * (`PLUGIN_<owner>`), and that feature and those the contribution names (`features`: defines its text tests) are
   * turned on in every material row ({@link everywhere}). Returns what takes it back: the features are turned off
   * again, so no pipeline holds the code (the registration itself is for the core's life; the same contribution
   * given again is on again). A contribution the core refuses is warned of and nothing is turned on; so is one with
   * `uniforms` or `textures`, whose values nothing here gives (a layer's `write` does: `registerMaterialFeatures`),
   * and one whose vertex code writes `own0` or `own1`, which have one writer in a module.
   */
  contribute(contribution: SlotContribution): () => void {
    const own = ownFeature(contribution.owner);
    if (contribution.uniforms?.length || contribution.textures?.length) {
      this.refuse(`contribution "${contribution.owner}"`, "it declares uniforms or textures: on every material nothing gives them values (a layer of features does, `registerMaterialFeatures`)");
      return nothing;
    }
    // a varying has one writer in a module: on every material it would take every graph's that writes it, and the
    // composer refuses those whole; a layer's plugin is left off them one by one (`ownTaken`)
    const { own: lanes } = factsOf(contributionCode(contribution).code);
    if ((lanes[0] | lanes[1]) !== 0) {
      this.refuse(`contribution "${contribution.owner}"`, "its vertex code writes `own0` or `own1`: on every material it would leave no graph that writes them drawn (a layer of features is left off those alone, `registerMaterialFeatures`)");
      return nothing;
    }
    if (!this.registerPlugin(contribution, own)) return nothing;
    const bits: number[] = [];
    for (const name of [own, ...(contribution.features ?? [])]) {
      const bit = this.featureBit(name);
      if (bit >= 0 && !bits.includes(bit)) bits.push(bit);
    }
    this.hold(bits, 1);
    let on = true;
    return () => {
      if (!on) return;
      on = false;
      this.hold(bits, -1);
    };
  }

  /** How many refusals the core's registry has counted since the core was made: registrations and features refused, and the material rows a pass left out for a block or a texture of their own that was not there, each frame it was. */
  refusals(): number {
    return (this.calls().material_refusals?.(0, 0) ?? 0) >>> 0;
  }

  /** The words of the core's last refusal ("" when it has refused nothing, and in a worker). */
  lastRefusal(): string {
    const call = this.calls().material_refusals;
    if (call === undefined) return "";
    const at = this.staged(REFUSAL_ROOM);
    if (at === 0) return "";
    call(at, REFUSAL_BYTES);
    const heap = new Uint8Array(this.host.buffer(), at, REFUSAL_BYTES);
    const length = Math.min(new DataView(heap.buffer, at, 4).getUint32(0, true), REFUSAL_BYTES - 4);
    return decoder.decode(heap.slice(4, 4 + length));
  }

  private hold(bits: readonly number[], by: number): void {
    for (const bit of bits) {
      const count = (this.held[bit] = this.held[bit]! + by);
      if (count > 0) this.everywhere[bit >> 5]! |= 1 << (bit & 31);
      else this.everywhere[bit >> 5]! &= ~(1 << (bit & 31));
    }
    if (bits.length !== 0) this.version++;
  }

  /** The module's registry calls: each absent on a build without it (the page-side module of a core in a worker). */
  private calls(): Partial<MaterialCalls> {
    return this.host.memory.call;
  }

  /** `record` to the core; false, warned with the core's words, when it is refused. `taken`: its id or owner has other content. */
  private cross(who: string, kind: "shader" | "plugin", record: Uint8Array, taken: boolean): boolean {
    const worker = workerCalls(this.host);
    if (worker) {
      if (taken) return this.refuse(who, `its ${kind === "shader" ? "id" : "owner"} is registered with other code: changed code takes another`);
      worker.register(kind, record);
      return true;
    }
    const at = this.staged(record);
    const call = kind === "shader" ? this.calls().material_shader_register : this.calls().material_plugin_register;
    if (at !== 0 && (call?.(at, record.length) ?? 0) >>> 0 === 1) return true;
    return this.refuse(who, at === 0 ? "the module has no memory for its record" : this.lastRefusal());
  }

  /**
   * `bytes` in the buffers' staging block, which is theirs alone (`HostBuffers.staged`): their address until the
   * buffers' next call, 0 when there is no room. Where the core is in a worker the port is another's, and nothing
   * gets this far.
   */
  private staged(bytes: Uint8Array): number {
    const buffers = coreBuffers(this.host);
    return buffers instanceof HostBuffers ? buffers.staged(bytes) : 0;
  }

  private refuse(who: string, why: string): false {
    this.say(`${who}:${why}`, `${who} is not registered with the render core: ${why}`);
    return false;
  }

  private say(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.warn(`[myco] ${message}`);
  }
}

const registries = new WeakMap<CoreHost, ShaderRegistry>();

/** The shader registry of `host`'s core, made once a host. */
export function shaderRegistry(host: CoreHost): ShaderRegistry {
  let registry = registries.get(host);
  if (!registry) registries.set(host, (registry = new ShaderRegistry(host)));
  return registry;
}
