// The batching stage's oracle (ADR 0827, task B6a: "equals `MeshBatches`"). Drives the real `MeshBatches`
// (`src/engine/render/babylon/meshBatches.ts`) on Babylon's NullEngine over seeded scenes, as the mesh feature's
// `prepareViews` (`meshes.ts`) drives it, and writes what each pass's sources draw as vectors
// (`meshBatches.vectors.txt`, beside this file); `native/render/crates/render-core/tests/batch_vectors.rs` writes the
// same scenes into the core and holds its lists against them, instance for instance and in order.
//
//   npx vitest run --config native/render/testdata/batch/vitest.config.mts             (checks the committed vectors)
//   MYCO_WRITE_VECTORS=1 npx vitest run --config native/render/testdata/batch/vitest.config.mts   (writes them)
//
// **What is `MeshBatches`' and what is this file's.** `MeshBatches` makes the lists: one source a batch and pass, its
// instances in the order their drawables were acquired, a fade batch's values beside its matrices, a lightmapped
// batch's scale-offsets, the mirrored instances in a second batch of their key (ruling R54), a pass source kept or
// swept by the frame's time in sweep periods. Which drawable a renderer adds to which pass, with which fade value, is
// `prepareViews`' rule; `listView` and `listCasters` below are that rule, line for line, for a renderer of one mesh
// whose levels are batches (a level's batch is `levels[level]`, the batch it casts with `casters[level]`, as the
// core's `level_batch` and `caster_batch` columns hold them).
//
// **Choices that make the two comparable**, each said in `batch/mod.rs`:
// - every drawable of a renderer (its level drawables and its fade drawables, one set a view) is acquired when the
//   renderer is made, in `sort_id` order, so `MeshBatches`' order (acquisition) is the core's (`sort_id`, then row);
// - no batch is `GPU_CULLED`: NullEngine has no GPU culling, so `MeshBatches` never lists an instance its view does not
//   see, and the core's rule for such instances (a pass without `seen_only`, a GPU-culled batch) has nothing to equal;
// - a renderer that does not cast draws in batches of their own (the thin key holds `castShadows`).
//
// The file's format, one record a line (numbers in decimal; a 32-bit float as its bits in hex):
//   scene NAME VIEWS                       a scene; VIEWS: the views its frames have at most
//   batch ID FLAGS TWIN                    a core batch row: its batch flags and its fading twin's id (0: none)
//   drawable ID FLAGS LAYERS SLOT SORT L0..L7 C0..C7 ST0..ST3
//                                          a new drawable: flags, layer mask, visibility slot (4294967295: none),
//                                          sort id, the batch id of each level and of each caster level, its
//                                          lightmap scale-offset (the core's `params` vec4 0)
//   world ID MIRRORED Y                    its matrix: translation (ID, Y, 0), mirrored in x when MIRRORED is 1
//   free ID                                the drawable goes
//   frame N TIME VIEWS PASSES              a frame: its number, its time in seconds (hex bits of the f32), its counts
//   pass ROW KIND FLAGS VIEW LAYERS        pass row ROW (kind 0 a view, 1 the casters)
//   input VIEW SLOT LEVEL HIDDEN FROM CASTER FADE   slot SLOT of view VIEW's inputs (HIDDEN 1: off screen, 2: occluded)
//   list PASS BATCH MIRRORED COUNT         what `MeshBatches` draws for pass row PASS in BATCH's (mirrored) source
//   inst ID FADE ST0 ST1 ST2 ST3           one instance, in order: FADE and ST are "-" where the batch has none
//   end                                    the frame's lists are complete
import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { StandardMaterial } from "@babylonjs/core/Materials/standardMaterial.js";
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { describe, expect, it } from "vitest";
import { meshesIfLoaded, type ModelMesh } from "../../../../src/engine/scene/models";
import type { LightmapAtlas } from "../../../../src/engine/render/lightmaps/worldLightmaps";
import { CASTERS_PASS, MeshBatches, drawKey, type DrawKey, type Drawable } from "../../../../src/engine/render/babylon/meshBatches";
import { LOD_FADE_ATTRIBUTE } from "../../../../src/engine/render/babylon/lodFade";
import { LIGHTMAP_ST_ATTRIBUTE } from "../../../../src/engine/render/babylon/lightmapPlugin";
import { BATCH_FLAGS, DRAWABLE_FLAGS, PASS_FLAGS } from "../../../../src/engine/render/core/abi.generated";

const OUT = fileURLToPath(new URL("./meshBatches.vectors.txt", import.meta.url));

/** A view input's level for a level-of-detail cull, no outgoing level, a renderer that does not cast. */
const CULLED = 255;
const NO_SLOT = 0xffffffff;
const LEVELS = 4;
const KIND_VIEW = 0;
const KIND_CASTERS = 1;

/** The Park-Miller sequence the core's seeded tests use. */
class Sequence {
  constructor(private seed: number) {}
  next(): number {
    this.seed = (this.seed * 16807) % 2147483647;
    return this.seed / 2147483647;
  }
  below(n: number): number {
    return Math.min(Math.floor(this.next() * n), n - 1);
  }
}

const f32 = new Float32Array(1);
const u32 = new Uint32Array(f32.buffer);
const bits = (x: number): string => {
  f32[0] = x;
  return u32[0]!.toString(16);
};
/** `outgoingOf` in `visibility/select.ts`. */
const outgoingOf = (f: number): number => Math.max(-f, 0);

interface Group {
  cast: boolean;
  /** The batch id of each level, and of each level's fading twin. */
  levels: number[];
  twins: number[];
}

interface Row {
  id: number;
  flags: number;
  layers: number;
  slot: number;
  sort: number;
  levels: number[];
  casters: number[];
  st: number[];
  mirrored: boolean;
  y: number;
  live: boolean;
  /** Its level drawables, by batch id; its fade drawables, by view and then by base batch id. */
  steady: Map<number, Drawable>;
  fades: Map<number, Drawable>[];
}

interface PassRow {
  kind: number;
  flags: number;
  view: number;
  layers: number;
}

interface Input {
  level: number;
  hidden: number;
  from: number;
  caster: number;
  fade: number;
}

const STEADY: Input = { level: 0, hidden: 0, from: CULLED, caster: 0, fade: 0 };

/** One scene: its batches, renderers and frames, `MeshBatches` over them, and the lines it writes. */
class Seeded {
  readonly engine = new NullEngine();
  readonly scene = new Scene(this.engine);
  readonly batches = new MeshBatches(this.scene);
  readonly lines: string[] = [];
  readonly sequence: Sequence;
  readonly src: ModelMesh = meshesIfLoaded("builtin:sphere")![0]!;
  readonly atlas: LightmapAtlas = { scene: "vectors.scene.json", index: 0, width: 64, height: 64, lightUrl: "", directionUrl: null, filtering: "bilinear", scale: 1, generation: 0 };
  /** By batch id: its key, its flags, its twin. */
  readonly keys: DrawKey[] = [];
  readonly flags: number[] = [];
  readonly twinOf: number[] = [];
  /** By `MeshBatches` key (`drawKey`): the batch id. */
  readonly idOf = new Map<string, number>();
  readonly groups: Group[] = [];
  readonly rows: Row[] = [];
  /** Each view's inputs, by slot. */
  inputs: Input[][] = [];
  passes: PassRow[] = [];
  views = 0;
  time = 0;
  frameNumber = 0;
  sortNext = 1;

  constructor(name: string, seed: number, readonly maxViews: number, groups: number) {
    this.sequence = new Sequence(seed);
    this.batches.setPassMode(true);
    this.lines.push(`scene ${name} ${maxViews}`);
    this.keys.push(null as unknown as DrawKey); // id 0: none
    this.flags.push(0);
    this.twinOf.push(0);
    for (let g = 0; g < groups; g++) {
      // one group in four does not cast; the last is lightmapped; the first's last level is an impostor
      const cast = g % 4 !== 3, lightmap = g === groups - 1;
      const group: Group = { cast, levels: [], twins: [] };
      for (let l = 0; l < LEVELS; l++) {
        const material = new StandardMaterial(`g${g}l${l}`, this.scene);
        let flags = BATCH_FLAGS.LIVE | BATCH_FLAGS.THIN | BATCH_FLAGS.RECEIVE_SHADOW;
        if (cast) flags |= BATCH_FLAGS.CAST_SHADOW;
        if (lightmap) flags |= BATCH_FLAGS.LIGHTMAP;
        if (g === 0 && l === LEVELS - 1) flags |= BATCH_FLAGS.IMPOSTOR;
        const key: DrawKey = { src: this.src, material, receiveShadows: true, castShadows: cast, mode: "thin", applyFog: true, lightmap: lightmap ? this.atlas : null };
        const base = this.batch(key, flags);
        const twin = this.batch({ ...key, fade: true }, flags | BATCH_FLAGS.FADE);
        this.twinOf[base] = twin;
        group.levels.push(base);
        group.twins.push(twin);
      }
      this.groups.push(group);
    }
    for (let id = 1; id < this.keys.length; id++) this.lines.push(`batch ${id} ${this.flags[id]} ${this.twinOf[id]}`);
  }

  private batch(key: DrawKey, flags: number): number {
    const id = this.keys.length;
    this.keys.push(key);
    this.flags.push(flags);
    this.twinOf.push(0);
    this.idOf.set(drawKey(key), id);
    return id;
  }

  private matrix(row: Row): Matrix {
    const m = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, row.id, row.y, 0, 1];
    if (row.mirrored) m[0] = -1;
    return Matrix.FromArray(m);
  }

  /** `count` new renderers, each with its own slot or none, in a group, its drawables acquired in `sort_id` order. */
  addRows(count: number, ties: boolean): void {
    const made: Row[] = [];
    const base = this.rows.length;
    for (let k = 0; k < count; k++) {
      const s = this.sequence;
      const id = base + k + 1;
      const g = this.groups[s.below(this.groups.length)]!;
      let flags = DRAWABLE_FLAGS.LIVE | DRAWABLE_FLAGS.VISIBLE | DRAWABLE_FLAGS.FADE | DRAWABLE_FLAGS.RECEIVE_SHADOW;
      if (g.cast) flags |= DRAWABLE_FLAGS.CAST_SHADOW;
      const kind = s.below(20);
      if (kind === 0) flags &= ~DRAWABLE_FLAGS.VISIBLE;
      if (kind === 1) flags &= ~DRAWABLE_FLAGS.FADE;
      if (g === this.groups[0] && kind >= 10) flags |= DRAWABLE_FLAGS.CLUSTERED;
      // levels past the group's last draw the last; an impostor casts as the level before it
      const levels: number[] = [], casters: number[] = [];
      for (let l = 0; l < 8; l++) {
        const shown = g.levels[Math.min(l, LEVELS - 1)]!;
        levels.push(shown);
        casters.push(this.flags[shown]! & BATCH_FLAGS.IMPOSTOR ? g.levels[LEVELS - 2]! : shown);
      }
      made.push({
        id,
        flags,
        layers: 1 + s.below(3),
        slot: kind === 4 ? NO_SLOT : 0, // numbered below
        sort: 0,
        levels,
        casters,
        st: [0.5, 0.25, Math.fround(s.next()), Math.fround(s.next())],
        mirrored: s.below(5) === 0,
        y: Math.fround(s.next() * 100),
        live: true,
        steady: new Map(),
        fades: [],
      });
    }
    // sort ids: a shuffle of the new ones, after every existing one; with `ties`, one pair in eight shares one
    const order = made.map((_, k) => k);
    for (let k = order.length - 1; k > 0; k--) {
      const j = this.sequence.below(k + 1);
      [order[k], order[j]] = [order[j]!, order[k]!];
    }
    for (let at = 0; at < order.length; at++) {
      const r = made[order[at]!]!;
      r.sort = this.sortNext + at;
    }
    if (ties) {
      // a tie keeps the drawable rows' order (`batch/mod.rs`): the second of a pair takes the first's sort id when
      // it comes after it in rows
      for (let k = 0; k + 1 < made.length; k += 8) {
        const [a, b] = [made[k]!, made[k + 1]!];
        b.sort = a.sort;
      }
    }
    this.sortNext += order.length;
    // slots: a permutation of the rows', so a row's inputs are not at its row
    for (const r of made) if (r.slot !== NO_SLOT) r.slot = (r.id * 7919) % 4096;
    for (const r of made) {
      this.rows.push(r);
      this.lines.push(`drawable ${r.id} ${r.flags} ${r.layers} ${r.slot} ${r.sort} ${r.levels.join(" ")} ${r.casters.join(" ")} ${r.st.map(bits).join(" ")}`);
      this.lines.push(`world ${r.id} ${r.mirrored ? 1 : 0} ${bits(r.y)}`);
    }
    // acquired in (sort id, id) order: MeshBatches lists a pass's drawables in that order
    const byOrder = [...made].sort((a, b) => a.sort - b.sort || a.id - b.id);
    for (const r of byOrder) {
      for (const b of new Set([...r.levels, ...r.casters])) r.steady.set(b, this.acquire(r, b));
      for (let v = 0; v < this.maxViews; v++) {
        const perView = new Map<number, Drawable>();
        for (const b of new Set([...r.levels, ...r.casters])) perView.set(b, this.acquire(r, this.twinOf[b]!));
        r.fades.push(perView);
      }
    }
  }

  private acquire(r: Row, batch: number): Drawable {
    const key = this.keys[batch]!;
    const d = this.batches.acquire(key, `r${r.id}b${batch}`, this.matrix(r));
    if (key.lightmap) d.setLightmapST(r.st);
    return d;
  }

  /** Every `step`-th live renderer from `offset` moves, and one in three of those changes handedness. */
  move(offset: number, step: number): void {
    for (let k = offset; k < this.rows.length; k += step) {
      const r = this.rows[k]!;
      if (!r.live) continue;
      r.y = Math.fround(this.sequence.next() * 100);
      if (this.sequence.below(3) === 0) r.mirrored = !r.mirrored;
      const m = this.matrix(r);
      for (const d of r.steady.values()) d.setMatrix(m);
      for (const v of r.fades) for (const d of v.values()) d.setMatrix(m);
      this.lines.push(`world ${r.id} ${r.mirrored ? 1 : 0} ${bits(r.y)}`);
    }
  }

  /** Every `step`-th live renderer from `offset` goes. */
  free(offset: number, step: number): void {
    for (let k = offset; k < this.rows.length; k += step) {
      const r = this.rows[k]!;
      if (!r.live) continue;
      r.live = false;
      for (const d of r.steady.values()) this.batches.release(d);
      for (const v of r.fades) for (const d of v.values()) this.batches.release(d);
      this.lines.push(`free ${r.id}`);
    }
  }

  /** New inputs for `views` views: a level or culled, seen, off screen or occluded, and a share `fading` crossfading. */
  newInputs(views: number, fading: number): void {
    this.views = views;
    this.inputs = [];
    const s = this.sequence;
    for (let v = 0; v < views; v++) {
      const block: Input[] = [];
      for (let slot = 0; slot < 4096; slot++) {
        const level = s.below(LEVELS + 1);
        const input: Input = { level: level === LEVELS ? CULLED : level, hidden: 0, from: CULLED, caster: 0, fade: 0 };
        if (s.next() < fading) {
          const from = s.below(LEVELS + 1);
          input.from = from === LEVELS ? CULLED : from;
          input.fade = Math.fround(-Math.max(s.next(), 1e-6));
          // half of them past the midpoint, where the outgoing copy fades out
          if (s.next() < 0.5) input.fade = Math.fround(-input.fade);
        }
        const seen = s.next();
        input.hidden = seen < 0.1 ? 1 : seen < 0.2 ? 2 : 0;
        input.caster = s.next() < 0.1 ? CULLED : s.below(LEVELS);
        block.push(input);
      }
      this.inputs.push(block);
    }
  }

  /** The renderer's inputs in view `view`: its slot's, or none (null) for a renderer without one. */
  private inputOf(r: Row, view: number): Input | null {
    if (r.slot === NO_SLOT || view >= this.inputs.length) return null;
    return this.inputs[view]![r.slot] ?? null;
  }

  private passKey(p: number): string {
    const pass = this.passes[p]!;
    return pass.kind === KIND_CASTERS ? CASTERS_PASS : `view${pass.view}:${p}`;
  }

  /** `prepareViews`' rule for a view's pass (`meshes.ts`, the loop over `views` for one renderer mesh). */
  private listView(p: number, r: Row): void {
    const pass = this.passes[p]!, key = this.passKey(p);
    if (!(r.flags & DRAWABLE_FLAGS.VISIBLE)) return; // `!r.isActiveAndEnabled`
    if (!(r.layers & pass.layers)) return; // the pass's camera does not draw its layer
    const input = this.inputOf(r, pass.view);
    let level = 0, from = CULLED, f = 0;
    if (input) {
      if (input.hidden) {
        // off this view: listed unseen, which only a pass the GPU culls keeps (none on NullEngine)
        if (input.level !== CULLED) this.batches.add(r.steady.get(r.levels[input.level]!)!, key, [], false);
        return;
      }
      level = input.level;
      f = input.fade;
      if (f !== 0) from = input.from;
    }
    if (f === 0 && level === CULLED) return;
    if (pass.flags & PASS_FLAGS.CLUSTERS && r.flags & DRAWABLE_FLAGS.CLUSTERED) {
      // its clusters draw instead of its mesh levels; its impostor does not
      const shown = level !== CULLED ? level : from;
      if (shown !== CULLED && !(this.flags[r.levels[shown]!]! & BATCH_FLAGS.IMPOSTOR)) return;
    }
    if (f === 0) {
      this.batches.add(r.steady.get(r.levels[level]!)!, key, []);
      return;
    }
    const into = level === CULLED ? -1 : r.levels[level]!;
    const out = from === CULLED ? -1 : r.levels[from]!;
    if (into === out || !(r.flags & DRAWABLE_FLAGS.FADE)) {
      const shown = into === out ? into : outgoingOf(f) < 0.5 ? out : into;
      if (shown >= 0) this.batches.add(r.steady.get(shown)!, key, []);
      return;
    }
    if (into >= 0) {
      const d = r.fades[pass.view]!.get(into)!;
      d.setFade(f);
      this.batches.add(d, key, []);
    }
    if (out >= 0) {
      const d = r.fades[pass.view]!.get(out)!;
      d.setFade(outgoingOf(f));
      this.batches.add(d, key, []);
    }
  }

  /** `prepareViews`' rule for the casters (`meshes.ts`, after the views' loop), with the pass's view's inputs. */
  private listCasters(p: number, r: Row): void {
    const pass = this.passes[p]!;
    if (!(r.flags & DRAWABLE_FLAGS.VISIBLE)) return;
    const input = this.inputOf(r, pass.view);
    let casterLevel = r.flags & DRAWABLE_FLAGS.CAST_SHADOW ? 0 : CULLED;
    if (input) casterLevel = input.caster;
    if (casterLevel === CULLED) return;
    const casterFade = input ? input.fade : 0;
    const casterIn = casterFade !== 0 ? input!.level : CULLED, casterOut = casterFade !== 0 ? input!.from : CULLED;
    if (casterIn !== CULLED && casterOut !== CULLED && r.flags & DRAWABLE_FLAGS.FADE) {
      const into = r.casters[casterIn]!, out = r.casters[casterOut]!;
      if (into !== out) {
        // the view's own fade drawables, the same value in both passes
        const din = r.fades[pass.view]!.get(into)!;
        din.setFade(casterFade);
        this.batches.add(din, CASTERS_PASS, [], true, false);
        const dout = r.fades[pass.view]!.get(out)!;
        dout.setFade(outgoingOf(casterFade));
        this.batches.add(dout, CASTERS_PASS, [], true, false);
        return;
      }
    }
    this.batches.add(r.steady.get(r.casters[casterLevel]!)!, CASTERS_PASS, [], true, false);
  }

  /** One frame `dt` seconds after the last: the passes, `MeshBatches`' lists, and what each pass's sources draw. */
  frame(dt: number, passes: PassRow[]): void {
    this.time = Math.fround(this.time + dt);
    this.frameNumber++;
    this.passes = passes;
    const { batches } = this;
    batches.setTime(this.time);
    batches.flush();
    batches.beginPasses();
    for (let p = 0; p < passes.length; p++) {
      for (const r of this.rows) {
        if (!r.live) continue;
        if (passes[p]!.kind === KIND_VIEW) this.listView(p, r);
        else this.listCasters(p, r);
      }
    }
    batches.endPasses();

    this.lines.push(`frame ${this.frameNumber} ${bits(this.time)} ${this.views} ${passes.length}`);
    passes.forEach((pass, p) => this.lines.push(`pass ${p} ${pass.kind} ${pass.flags} ${pass.view} ${pass.layers}`));
    for (let v = 0; v < this.inputs.length; v++) {
      const block = this.inputs[v]!;
      for (const r of this.rows) {
        if (!r.live || r.slot === NO_SLOT) continue;
        const i = block[r.slot]!;
        this.lines.push(`input ${v} ${r.slot} ${i.level} ${i.hidden} ${i.from} ${i.caster} ${bits(i.fade)}`);
      }
    }
    for (let p = 0; p < passes.length; p++) {
      const out: AbstractMesh[] = [];
      batches.passMeshes(this.passKey(p), out);
      const lists = out.map((source) => {
        const key = batches.keyOf(source)!;
        const mirrored = key.endsWith("|mirrored");
        const batch = this.idOf.get(mirrored ? key.slice(0, -"|mirrored".length) : key)!;
        expect(batch, key).toBeDefined();
        return { batch, mirrored, source: source as Mesh };
      });
      lists.sort((a, b) => a.batch - b.batch || Number(a.mirrored) - Number(b.mirrored));
      for (const { batch, mirrored, source } of lists) {
        const n = source.thinInstanceCount;
        this.lines.push(`list ${p} ${batch} ${mirrored ? 1 : 0} ${n}`);
        // the array Babylon draws the matrices from (`thinInstanceGetWorldMatrices` keeps its first answer until the
        // buffer is set again, so it is stale once a source is refilled in place)
        const matrices = (source as unknown as { _thinInstanceDataStorage: { matrixData: Float32Array } })._thinInstanceDataStorage.matrixData;
        const fades = this.flags[batch]! & BATCH_FLAGS.FADE ? (source.getVertexBuffer(LOD_FADE_ATTRIBUTE)!.getData() as Float32Array) : null;
        const sts = this.flags[batch]! & BATCH_FLAGS.LIGHTMAP ? (source.getVertexBuffer(LIGHTMAP_ST_ATTRIBUTE)!.getData() as Float32Array) : null;
        for (let i = 0; i < n; i++) {
          const m = matrices.subarray(i * 16, i * 16 + 16);
          expect(m[0]! < 0, `${batch} ${i}`).toBe(mirrored);
          const fade = fades ? bits(fades[i]!) : "-";
          const st = sts ? [0, 1, 2, 3].map((c) => bits(sts[i * 4 + c]!)).join(" ") : "- - - -";
          this.lines.push(`inst ${m[12]} ${fade} ${st}`);
        }
      }
    }
    this.lines.push("end");
  }

  dispose(): void {
    this.batches.dispose();
    this.scene.dispose();
    this.engine.dispose();
  }
}

const SEEN_ONLY = PASS_FLAGS.SEEN_ONLY, CLUSTERS = PASS_FLAGS.CLUSTERS, ALL = 0xffffffff;

/**
 * Three views over 240 renderers: view 0's main pass (clusters) and its depth pre-pass (layer 1 only), view 1's and
 * view 2's main passes (view 2: layers 2 and 3), and the casters with view 0's inputs. Frames: the first; new inputs;
 * renderers moved, some changing handedness; renderers gone and new ones made; five seconds later with view 2 gone
 * (its sources swept); view 2 back.
 */
function threeViews(): string[] {
  const s = new Seeded("three-views", 7, 3, 6);
  try {
    const passes = (views: number): PassRow[] => {
      const list: PassRow[] = [
        { kind: KIND_VIEW, flags: SEEN_ONLY | CLUSTERS, view: 0, layers: ALL },
        { kind: KIND_VIEW, flags: SEEN_ONLY, view: 0, layers: 1 },
        { kind: KIND_VIEW, flags: SEEN_ONLY, view: 1, layers: ALL },
      ];
      if (views > 2) list.push({ kind: KIND_VIEW, flags: SEEN_ONLY, view: 2, layers: 6 });
      list.push({ kind: KIND_CASTERS, flags: 0, view: 0, layers: ALL });
      return list;
    };
    s.addRows(240, true);
    s.newInputs(3, 0.25);
    s.frame(1 / 60, passes(3));
    s.newInputs(3, 0.4);
    s.frame(1 / 60, passes(3));
    s.move(0, 5);
    s.frame(1 / 60, passes(3));
    s.free(3, 11);
    s.addRows(20, false);
    s.newInputs(3, 0.3);
    s.frame(1 / 60, passes(3));
    s.newInputs(2, 0.3);
    s.frame(5, passes(2));
    s.newInputs(3, 0.3);
    s.frame(1 / 60, passes(3));
    return s.lines;
  } finally {
    s.dispose();
  }
}

/** Six views of 60 renderers each with a main pass, the casters reading view 3's inputs; two frames, with moves. */
function sixViews(): string[] {
  const s = new Seeded("six-views", 1234, 6, 3);
  try {
    const passes: PassRow[] = [];
    for (let v = 0; v < 6; v++) passes.push({ kind: KIND_VIEW, flags: SEEN_ONLY | (v % 2 ? CLUSTERS : 0), view: v, layers: v === 5 ? 2 : ALL });
    passes.push({ kind: KIND_CASTERS, flags: 0, view: 3, layers: ALL });
    s.addRows(60, false);
    s.newInputs(6, 0.5);
    s.frame(1 / 60, passes);
    s.move(1, 2);
    s.newInputs(6, 0.5);
    s.frame(1 / 60, passes);
    return s.lines;
  } finally {
    s.dispose();
  }
}

describe("the batching stage's vectors, from MeshBatches (ADR 0827, task B6a)", () => {
  it("are what MeshBatches lists for the seeded scenes", () => {
    const text = [...threeViews(), ...sixViews()].join("\n") + "\n";
    if (process.env.MYCO_WRITE_VECTORS === "1" || !existsSync(OUT)) {
      writeFileSync(OUT, text);
      return;
    }
    // (compared whole: a difference means MeshBatches or this file changed, and the vectors are to be written again)
    // A checkout may hold the file with Windows line endings (git's autocrlf): the lines are compared, not the endings.
    expect(readFileSync(OUT, "utf8").replace(/\r\n/g, "\n") === text, "the committed vectors are not what MeshBatches lists now").toBe(true);
  });
});
