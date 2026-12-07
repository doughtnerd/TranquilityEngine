/**
 * The hash of what a lightmap bake read (ADR 0690 §6): static renderers (node key, world matrix, mesh, lightmap
 * scale, their materials' albedo and emission), baked and mixed lights, the environment, and the settings. The editor
 * computes it when it bakes and again when the scene changes; a different hash means "Lighting is out of date".
 *
 * Stable: renderers and lights are hashed in key order, so the order a World lists them in doesn't matter; numbers are
 * hashed as 32-bit floats (what the bake reads) with -0 as 0 and every NaN alike. Two 32-bit FNV-1a lanes with
 * different offsets give a 64-bit digest as 16 hex digits. Not cryptographic: it only has to notice edits. Pure.
 */
import { DEFAULT_LIGHTMAP_SETTINGS, type LightmapSettings } from "./settings";

/** One hashed thing: a key that orders it, numbers and strings that describe it. */
export interface HashedInput {
  readonly key: string;
  readonly numbers?: ArrayLike<number>;
  readonly strings?: readonly string[];
}

/** Everything a bake read. */
export interface BakeInputs {
  /** Each renderer with `contributeGI` on: see `rendererInput`. */
  readonly renderers: readonly HashedInput[];
  /** Each baked or mixed light: see `lightInput`. */
  readonly lights: readonly HashedInput[];
  /** The environment the bake used as its sky (a sky asset path, a colour, or its prefiltered map's values). */
  readonly environment: HashedInput | null;
  readonly settings: LightmapSettings;
}

/** An incremental hasher over strings and numbers. */
export class InputHasher {
  private a = 0x811c9dc5;
  private b = 0x050c5d1f;
  private readonly f32 = new Float32Array(1);
  private readonly u32 = new Uint32Array(this.f32.buffer);

  private byte(v: number): void {
    this.a = Math.imul(this.a ^ v, 0x01000193) >>> 0;
    this.b = Math.imul(this.b ^ v, 0x01000193) >>> 0;
    this.b = (this.b ^ (this.b >>> 15)) >>> 0;
  }

  private word(v: number): void {
    this.byte(v & 255);
    this.byte((v >>> 8) & 255);
    this.byte((v >>> 16) & 255);
    this.byte((v >>> 24) & 255);
  }

  string(s: string): this {
    this.word(s.length);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      this.byte(c & 255);
      this.byte(c >>> 8);
    }
    return this;
  }

  number(n: number): this {
    if (n !== n) this.word(0x7fc00000);
    else {
      this.f32[0] = n === 0 ? 0 : n;
      this.word(this.u32[0]!);
    }
    return this;
  }

  numbers(list: ArrayLike<number>): this {
    this.word(list.length);
    for (let i = 0; i < list.length; i++) this.number(list[i]!);
    return this;
  }

  input(item: HashedInput): this {
    this.string(item.key);
    this.numbers(item.numbers ?? []);
    const strings = item.strings ?? [];
    this.word(strings.length);
    for (const s of strings) this.string(s);
    return this;
  }

  /** 16 hex digits. */
  digest(): string {
    return this.a.toString(16).padStart(8, "0") + this.b.toString(16).padStart(8, "0");
  }
}

const byKey = (items: readonly HashedInput[]): HashedInput[] => [...items].sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));

/** The hash of a bake's inputs (16 hex digits). */
export function hashBakeInputs(inputs: BakeInputs): string {
  const h = new InputHasher().string("myco.lightmaps.inputs@1");
  for (const [tag, list] of [["renderers", inputs.renderers], ["lights", inputs.lights]] as const) {
    h.string(tag).number(list.length);
    for (const item of byKey(list)) h.input(item);
  }
  h.string("environment");
  if (inputs.environment) h.input(inputs.environment);
  else h.string("");
  h.string("settings");
  for (const k of Object.keys(DEFAULT_LIGHTMAP_SETTINGS) as (keyof LightmapSettings)[]) h.string(k).string(String(inputs.settings[k]));
  return h.digest();
}

/** A material as the bake reads it: albedo `[r, g, b, a]`, emission `[r, g, b]`, and the textures it samples (paths). */
export interface HashedMaterial {
  readonly albedo: readonly number[];
  readonly emission: readonly number[];
  readonly textures?: readonly string[];
}

/**
 * A static renderer's part of the hash: its node key, world matrix (16 floats), mesh reference and a version of that
 * mesh's data (the model file's import hash, say), `lightmapScale`, and its slots' materials.
 */
export function rendererInput(key: string, matrix: ArrayLike<number>, mesh: string, meshVersion: string, lightmapScale: number, materials: readonly HashedMaterial[]): HashedInput {
  const numbers: number[] = [];
  for (let i = 0; i < 16; i++) numbers.push(matrix[i] ?? 0);
  numbers.push(lightmapScale);
  const strings = [mesh, meshVersion];
  for (const m of materials) {
    numbers.push(...m.albedo, ...m.emission);
    strings.push((m.textures ?? []).join("|"));
  }
  return { key, numbers, strings };
}

/** A baked or mixed light's part: its node key, bake mode, type, and the numbers the bake reads (`bakeCore.ts`'s light layout). */
export function lightInput(key: string, bakeMode: string, type: string, values: ArrayLike<number>): HashedInput {
  return { key, numbers: values, strings: [bakeMode, type] };
}
