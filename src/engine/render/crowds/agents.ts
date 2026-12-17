/**
 * The crowd draws' agent table (ADR 0786 §4.3 "Upload", §4.5; T19): what the renderer uploads each frame from the crowds'
 * frames (`frames.ts`), renderer-neutral. Every running crowd's rows go into one table of `capacity` rows, as the GPU path
 * reads them:
 * - **render space:** a frame's rows are relative to the origin it was written at (`CrowdFrame.origin`); a row is moved
 *   by `frame origin − O` in doubles when they differ (a rebase between the simulation and the draw);
 * - **archetypes and clips:** a frame's archetypes are numbered after every earlier frame's (`archetypes`), and an agent's
 *   clips A and B (its archetype's own clip list) become indices of one clip table (`clipBase` + its own), whose `CLIP`
 *   records point into one buffer of every model's baked palettes (`baked`), so the palette pass samples any agent;
 * - **what can't draw is hidden:** an agent of an archetype whose bakes haven't loaded, or whose clip the bake lacks, is
 *   written `HIDDEN` (culling skips it);
 * - **stable rows:** each crowd's rows start at the sum of the earlier crowds' capacities, so an agent's row (its slot,
 *   which the crowds plugin keeps, `plugins/crowds/runtime/upload.ts`) doesn't move when another crowd's population
 *   does; the rows between one crowd's count and the next crowd's start are written `HIDDEN`;
 * - **last frame's rows** are kept (`previous`, moved into this frame's render space on a rebase) for motion vectors: row
 *   `i` last frame stands for row `i` now. When crowds start or stop the rows are laid out again, and that frame has no
 *   history (`previousCount` 0).
 * The fill's table (`fill.ts`'s `CROWD_TABLE`) and the culling's bin map (`crowdBinMap`) are built here too.
 * Allocation-free per frame (layouts are rebuilt only when crowds start or stop, or bakes arrive). Renderer-neutral, no
 * Babylon. Internal: not public API.
 */
import type { CrowdClipsFile } from "../../models/crowd/clipsFile";
import type { CrowdImpostor } from "../../models/crowd/impostor";
import type { CrowdVat } from "../../models/crowd/vat";
import type { CrowdFrameArchetype, CrowdFrames } from "./frames";
import { CROWD_TABLE } from "./fill";
import { AGENT_FLAGS, AGENT_WORDS, CLIP } from "./layout";
import { CROWD_LOD, CROWD_NO_BIN } from "./rules";

/** A model's baked artefacts (§4.2), decoded. */
export interface CrowdBakes {
  readonly clips: CrowdClipsFile;
  readonly vat: CrowdVat | null;
  readonly impostor: CrowdImpostor | null;
}

/** One archetype of the table (its index in `CrowdAgentTable.archetypes` is the one rows carry). */
export interface CrowdArchetypeEntry {
  readonly source: CrowdFrameArchetype;
  /** Its first clip in the clip table. */
  clipBase: number;
  /** Its model's bakes, or null while they load. */
  bakes: CrowdBakes | null;
}

const HIDDEN_BITS = AGENT_FLAGS.HIDDEN << 16;

/** The crowds' rows, clip table and fill table for one renderer. */
export class CrowdAgentTable {
  /** This frame's rows and last frame's (`AGENT_WORDS.WORDS` words each; f32 and u32 views of one buffer). */
  rowsF32: Float32Array;
  rowsU32: Uint32Array;
  previousF32: Float32Array;
  previousU32: Uint32Array;
  /** Rows written this frame and last frame. */
  count = 0;
  previousCount = 0;
  /** Every crowd's archetypes, frame after frame. */
  readonly archetypes: CrowdArchetypeEntry[] = [];
  /** Bumped when the archetypes, the clip table or the baked palettes change (the host re-uploads them). */
  layoutVersion = 0;
  /** `CLIP` records of the clip table, and whether each clip was found in its model's bake. */
  clipWords = new Uint32Array(0);
  clipFound = new Uint8Array(0);
  /** Every model's baked palette rows (`BONE` records), one after another. */
  baked = new Float32Array(0);
  /** The most bones any baked skeleton has (palette rows' stride). */
  stride = 1;
  /** The fill's table (`CROWD_TABLE`); rows past the counts are rewritten only with the layout. */
  table = new Float32Array(4 * CROWD_TABLE.ARCHETYPES);

  private readonly bakesByModel = new Map<string, CrowdBakes>();
  private readonly frameBases: number[] = [];
  private framesVersion = -1;
  /** The layout of crowds changed since the last `write`: last frame's rows are other agents'. */
  private relaidRows = false;
  private readonly written = new Float64Array(3);
  private writtenYet = false;

  constructor(readonly capacity: number) {
    const words = Math.max(1, capacity) * AGENT_WORDS.WORDS;
    const a = new ArrayBuffer(words * 4), b = new ArrayBuffer(words * 4);
    this.rowsF32 = new Float32Array(a);
    this.rowsU32 = new Uint32Array(a);
    this.previousF32 = new Float32Array(b);
    this.previousU32 = new Uint32Array(b);
  }

  /** The models the archetypes draw, once each (the host loads their bakes and meshes). */
  models(out: string[]): string[] {
    out.length = 0;
    for (const e of this.archetypes) if (!out.includes(e.source.model)) out.push(e.source.model);
    return out;
  }

  /** `model`'s bakes arrived (or null: they went): its archetypes draw from now on. */
  setBakes(model: string, bakes: CrowdBakes | null): void {
    if (bakes) this.bakesByModel.set(model, bakes);
    else this.bakesByModel.delete(model);
    for (const e of this.archetypes) if (e.source.model === model) e.bakes = bakes;
    this.relayout();
  }

  /** Follow the crowds that run (`frames.list`): the archetypes are numbered again when one starts or stops. */
  syncFrames(frames: CrowdFrames): boolean {
    if (frames.version === this.framesVersion) return false;
    this.framesVersion = frames.version;
    this.relaidRows = true;
    this.archetypes.length = 0;
    this.frameBases.length = 0;
    for (const f of frames.list) {
      this.frameBases.push(this.archetypes.length);
      for (const a of f.archetypes) this.archetypes.push({ source: a, clipBase: 0, bakes: this.bakesByModel.get(a.model) ?? null });
    }
    this.relayout();
    return true;
  }

  /**
   * This frame's rows from `frames` (after `syncFrames`), in the render space of `origin` (x, y, z); last frame's are
   * kept as `previous`. Returns the rows written. (Vectors come in arrays: a double passed as an argument is boxed.)
   */
  write(frames: CrowdFrames, origin: ArrayLike<number>): number {
    const ox = origin[0]!, oy = origin[1]!, oz = origin[2]!;
    // Last frame's rows become `previous`, moved into this frame's render space if the origin moved.
    const f32 = this.previousF32, u32 = this.previousU32;
    this.previousF32 = this.rowsF32;
    this.previousU32 = this.rowsU32;
    this.rowsF32 = f32;
    this.rowsU32 = u32;
    this.previousCount = this.relaidRows ? 0 : this.count;
    this.relaidRows = false;
    const w = this.written;
    if (this.writtenYet && (w[0] !== ox || w[1] !== oy || w[2] !== oz)) {
      const dx = w[0]! - ox, dy = w[1]! - oy, dz = w[2]! - oz, p = this.previousF32;
      for (let i = 0; i < this.previousCount; i++) {
        const o = i * AGENT_WORDS.WORDS;
        p[o] = p[o]! + dx;
        p[o + 1] = p[o + 1]! + dy;
        p[o + 2] = p[o + 2]! + dz;
      }
    }
    w[0] = ox;
    w[1] = oy;
    w[2] = oz;
    this.writtenYet = true;
    const list = frames.list, archetypes = this.archetypes, cap = this.capacity, found = this.clipFound;
    const W = AGENT_WORDS.WORDS;
    const hiddenRow = HIDDEN_BITS >>> 0;
    let n = 0, start = 0;
    for (let fi = 0; fi < list.length && start < cap; fi++) {
      const frame = list[fi]!;
      // The rows between the last crowd's count and this crowd's first row hold no agent.
      for (; n < start; n++) u32[n * W + AGENT_WORDS.ARCHETYPE] = hiddenRow;
      start += frame.capacity;
      const base = this.frameBases[fi] ?? 0;
      const sx = frame.origin[0]! - ox, sy = frame.origin[1]! - oy, sz = frame.origin[2]! - oz;
      const shifted = sx !== 0 || sy !== 0 || sz !== 0;
      const sf = frame.f32, su = frame.u32;
      const rows = Math.min(frame.count, frame.capacity);
      for (let i = 0; i < rows && n < cap; i++, n++) {
        const s = i * W, o = n * W;
        f32[o] = shifted ? sf[s]! + sx : sf[s]!;
        f32[o + 1] = shifted ? sf[s + 1]! + sy : sf[s + 1]!;
        f32[o + 2] = shifted ? sf[s + 2]! + sz : sf[s + 2]!;
        f32[o + AGENT_WORDS.HEADING] = sf[s + AGENT_WORDS.HEADING]!;
        u32[o + AGENT_WORDS.PHASES] = su[s + AGENT_WORDS.PHASES]!;
        u32[o + AGENT_WORDS.LOOK] = su[s + AGENT_WORDS.LOOK]!;
        const arch = su[s + AGENT_WORDS.ARCHETYPE]!, clips = su[s + AGENT_WORDS.CLIPS]!;
        const g = base + (arch & 0xffff);
        const entry = g < archetypes.length && (arch & 0xffff) < (this.frameBases[fi + 1] ?? archetypes.length) - base ? archetypes[g]! : null;
        let flags = arch >>> 16;
        let a = 0, b = 0;
        if (entry && entry.bakes) {
          const count = entry.source.clips.length;
          const ca = clips & 0xffff, cb = clips >>> 16;
          a = entry.clipBase + Math.min(ca, count - 1);
          b = entry.clipBase + Math.min(cb, count - 1);
          if (ca >= count || !found[a]) flags |= AGENT_FLAGS.HIDDEN;
          if (cb >= count || !found[b]) b = a;
        } else flags |= AGENT_FLAGS.HIDDEN;
        u32[o + AGENT_WORDS.CLIPS] = (a | (b << 16)) >>> 0;
        u32[o + AGENT_WORDS.ARCHETYPE] = ((g & 0xffff) | ((flags & 0xffff) << 16)) >>> 0;
      }
    }
    this.count = n;
    return n;
  }

  /**
   * The fill's table for this frame: the eye (render space), the palette half written this frame, palette rows a half
   * (`capacity`). The layout rows (archetypes, clips, tints) were written with the layout.
   */
  frameTable(eye: ArrayLike<number>, parity: number, capacity: number): Float32Array {
    const t = this.table;
    t[0] = eye[0]!;
    t[1] = eye[1]!;
    t[2] = eye[2]!;
    t[3] = parity & 1;
    t[4] = capacity;
    t[5] = this.stride;
    t[6] = this.previousCount;
    t[7] = this.archetypes.length;
    return t;
  }

  /** Whether row `i` (this frame) is hidden. */
  hidden(i: number): boolean {
    return (this.rowsU32[i * AGENT_WORDS.WORDS + AGENT_WORDS.ARCHETYPE]! & HIDDEN_BITS) !== 0;
  }

  /** The clip table, the baked palettes and the fill table's layout rows, from the archetypes and their bakes. */
  private relayout(): void {
    this.layoutVersion++;
    // The baked palettes: each model's once.
    const modelBase = new Map<CrowdClipsFile, number>();
    let rows = 0, stride = 1;
    for (const e of this.archetypes) {
      const c = e.bakes?.clips;
      if (!c || modelBase.has(c)) continue;
      modelBase.set(c, rows);
      rows += c.palettes.rows.length / 12;
      stride = Math.max(stride, c.palettes.bones);
    }
    const baked = new Float32Array(Math.max(1, rows) * 12);
    for (const [c, at] of modelBase) baked.set(c.palettes.rows, at * 12);
    this.baked = baked;
    this.stride = stride;
    // The clip table: each archetype's clips in its own order.
    let clips = 0;
    for (const e of this.archetypes) {
      e.clipBase = clips;
      clips += Math.max(1, e.source.clips.length);
    }
    const words = new Uint32Array(Math.max(1, clips) * CLIP.words);
    const asFloat = new Float32Array(words.buffer);
    const found = new Uint8Array(Math.max(1, clips));
    const A = this.archetypes.length;
    let tints = 0;
    for (const e of this.archetypes) tints += e.source.variants * Math.max(1, e.source.slots);
    const table = new Float32Array((CROWD_TABLE.ARCHETYPES + A + Math.max(1, clips) + tints) * 4);
    let tintRow = CROWD_TABLE.ARCHETYPES + A + Math.max(1, clips);
    this.archetypes.forEach((e, ai) => {
      const s = e.source;
      const slots = Math.max(1, s.slots);
      const ar = (CROWD_TABLE.ARCHETYPES + ai) * 4;
      table[ar] = tintRow;
      table[ar + 1] = slots;
      table[ar + 2] = s.variants;
      table[ar + 3] = e.clipBase;
      for (let k = 0; k < s.variants * slots; k++) {
        table[(tintRow + k) * 4] = s.tints[k * 3] ?? 1;
        table[(tintRow + k) * 4 + 1] = s.tints[k * 3 + 1] ?? 1;
        table[(tintRow + k) * 4 + 2] = s.tints[k * 3 + 2] ?? 1;
        table[(tintRow + k) * 4 + 3] = 1;
      }
      tintRow += s.variants * slots;
      const bakes = e.bakes;
      for (let k = 0; k < s.clips.length; k++) {
        const g = e.clipBase + k;
        const o = g * CLIP.words;
        const cr = (CROWD_TABLE.ARCHETYPES + A + g) * 4;
        table[cr + 2] = -1;
        const p = bakes?.clips.palettes;
        const c = p?.clips.find((x) => x.name === s.clips[k]);
        if (!p || !c) {
          words[o + 1] = 1; // one frame of no bones: the palette pass leaves the rows alone
          continue;
        }
        found[g] = 1;
        words[o] = modelBase.get(bakes!.clips)! + c.firstRow;
        words[o + 1] = c.frames;
        words[o + 2] = p.bones;
        asFloat[o + 3] = p.rate;
        const v = bakes!.vat?.clips.find((x) => x.name === c.name);
        if (v) {
          table[cr] = v.firstFrame;
          table[cr + 1] = v.frames;
        }
        const imp = bakes!.impostor?.clips.findIndex((x) => x.name === c.name) ?? -1;
        table[cr + 2] = imp;
      }
    });
    this.clipWords = words;
    this.clipFound = found;
    this.table = table;
  }
}

/**
 * The culling's bin map (`culling.ts`'s `binMap`: per archetype, LOD slot and variant, `crowdBinEntry`) from each
 * archetype's bin per LOD slot (`bins[a × CROWD_LOD.SLOTS + slot]`, `CROWD_NO_BIN` for none). Every variant of an archetype
 * and slot draws in one bin (the tint is the fill's). Writes into `out` when it is large enough.
 */
export function crowdBinMap(archetypes: number, variants: number, bins: ArrayLike<number>, out?: Uint32Array): Uint32Array {
  const v = Math.max(1, variants);
  const size = Math.max(1, archetypes * CROWD_LOD.SLOTS * v);
  const map = out && out.length >= size ? out : new Uint32Array(size);
  map.fill(CROWD_NO_BIN);
  for (let a = 0; a < archetypes; a++) {
    for (let s = 0; s < CROWD_LOD.SLOTS; s++) {
      const bin = bins[a * CROWD_LOD.SLOTS + s] ?? CROWD_NO_BIN;
      for (let k = 0; k < v; k++) map[(a * CROWD_LOD.SLOTS + s) * v + k] = bin >>> 0;
    }
  }
  return map;
}
