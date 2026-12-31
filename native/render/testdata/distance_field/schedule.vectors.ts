// The distance field's schedule and instance table (CM4 task D8c1). Drives the real `FieldInstanceTable` and
// `MergeSchedule` (`src/engine/render/distanceField/`) over seeded worlds and writes what they do each frame
// (`schedule.vectors.txt`, beside this file); `render-core/tests/distance_field_vectors.rs` drives the core's the same
// way and holds it to them.
//
//   npx vitest run --config native/render/testdata/distance_field/vitest.config.mts                        (checks)
//   MYCO_WRITE_VECTORS=1 npx vitest run --config native/render/testdata/distance_field/vitest.config.mts   (writes)
//
// One record a line; every number that is a float in the TypeScript's interface is its f32 bits in hex:
//   case NAME SIZE BRICKS_A_FRAME STASH
//   add ROW SOURCE COVERAGE FLAGS MATERIAL BOX(6) MATRIX(12)      a new instance in the row the table gave
//   shape ROW SOURCE COVERAGE FLAGS MATERIAL BOX(6)               `setDesc`
//   place ROW JUMP MATRIX(12)                                     `setMatrix`
//   remove ROW
//   soil BOX(6)                                                   `markDirty`
//   rebase X Y Z                                                  whole metres, of the table and the schedule
//   frame CUT X Y Z                                               `plan` around that eye, then `endFrame`
//   did MERGED STASHED RESTORED OVER WITHOUT PENDING IN_USE PAIRS
//   clip K ORIGIN(3) VALID_MIN(3) VALID_MAX(3) BRICKS
//   sums LISTED_BRICKS PAIRS ROWS                                 FNV-1a of the words of each
import { fileURLToPath } from "node:url";
import { it } from "vitest";
import { FieldInstanceTable, type FieldInstanceDesc } from "../../../../src/engine/render/distanceField/instances";
import { INSTANCE, INSTANCE_FLAGS, INSTANCE_SOURCE, NONE } from "../../../../src/engine/render/distanceField/layout";
import { MergeSchedule } from "../../../../src/engine/render/distanceField/mergeSchedule";
import { Sequence, bits, bitsList, checkOrWrite } from "../harness";

const OUT = fileURLToPath(new URL("./schedule.vectors.txt", import.meta.url));

const sum = (words: Uint32Array, n: number): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < n; i++) h = Math.imul(h ^ words[i]!, 0x01000193) >>> 0;
  return h.toString(16);
};

type Matrix = number[];

/** A turned, scaled, placed box: any axis scale of its own. */
function matrix(r: Sequence, spread: number, scale: number): Matrix {
  const yaw = r.next() * Math.PI * 2, tilt = r.next() * 0.6;
  const [c, s, ct, st] = [Math.cos(yaw), Math.sin(yaw), Math.cos(tilt), Math.sin(tilt)];
  const sx = scale * (0.5 + r.next()), sy = scale * (0.5 + r.next()), sz = scale * (0.5 + r.next());
  const at = [(r.next() - 0.5) * spread, r.next() * 6 - 1, (r.next() - 0.5) * spread];
  return [c * sx, 0, -s * sx, 0, s * st * sy, ct * sy, c * st * sy, 0, s * ct * sz, -st * sz, c * ct * sz, 0, at[0]!, at[1]!, at[2]!, 1].map(Math.fround);
}

const words12 = (m: Matrix): string => bitsList(m.filter((_, i) => i % 4 !== 3));

class Writer {
  readonly out: string[] = [];
  readonly table = new FieldInstanceTable(4);
  readonly rows: { row: number; at: Matrix }[] = [];
  private readonly schedule: MergeSchedule;
  constructor(name: string, readonly r: Sequence, size: number, bricksPerFrame: number, stashBricks: number) {
    this.schedule = new MergeSchedule({ fieldSize: size, bricksPerFrame, stashBricks });
    this.out.push(`case ${name} ${size} ${bricksPerFrame} ${stashBricks}`);
  }
  private desc(): FieldInstanceDesc {
    const r = this.r, kind = 1 + r.below(8);
    const half = [r.in(0.3, 1), kind === INSTANCE_SOURCE.PLANE ? 0 : r.in(0.3, 1.5), r.in(0.3, 1)];
    const lean = r.in(-0.4, 0.4);
    const localBox = Float32Array.of(lean - half[0]!, -half[1]!, -half[2]!, lean + half[0]!, half[1]!, half[2]!);
    return {
      source: ((kind << INSTANCE_SOURCE.KIND_SHIFT) | r.below(100)) >>> 0,
      localBox,
      coverage: r.in(0, 1),
      flags: r.below(2) * INSTANCE_FLAGS.CUTOUT + r.below(2) * INSTANCE_FLAGS.TWO_SIDED,
      material: r.below(4) === 0 ? NONE : r.below(1000),
    };
  }
  private described(d: FieldInstanceDesc): string {
    return `${d.source} ${bits(d.coverage)} ${d.flags} ${d.material} ${bitsList(d.localBox)}`;
  }
  add(at: Matrix): void {
    const d = this.desc();
    const row = this.table.add(at, d);
    this.rows.push({ row, at });
    this.out.push(`add ${row} ${this.described(d)} ${words12(at)}`);
  }
  shape(i: number): void {
    const d = this.desc(), { row } = this.rows[i]!;
    this.table.setDesc(row, d);
    this.out.push(`shape ${row} ${this.described(d)}`);
  }
  place(i: number, at: Matrix, jump: boolean): void {
    const own = this.rows[i]!;
    own.at = at;
    this.table.setMatrix(own.row, at, jump);
    this.out.push(`place ${own.row} ${jump ? 1 : 0} ${words12(at)}`);
  }
  remove(i: number): void {
    const [own] = this.rows.splice(i, 1);
    this.table.remove(own!.row);
    this.out.push(`remove ${own!.row}`);
  }
  soil(box: number[]): void {
    this.schedule.markDirty(box);
    this.out.push(`soil ${bitsList(box)}`);
  }
  rebase(by: [number, number, number]): void {
    this.table.rebase(...by);
    this.schedule.rebase(...by);
    for (const own of this.rows) own.at = own.at.map((v, i) => (i >= 12 && i < 15 ? Math.fround(v - by[i - 12]!) : v));
    this.out.push(`rebase ${by.join(" ")}`);
  }
  frame(eye: [number, number, number], cut = false): void {
    const s = this.schedule, t = this.table;
    const at = eye.map(Math.fround);
    s.plan(at, cut, t);
    // A frame longer than its queue's ring loses bricks in the TypeScript (`markPending` writes over the ring's head):
    // no case may reach that, and the core's schedule, which does not, has a test of its own.
    for (let k = 0; k < 4; k++) if (s.pendingIn(k) > s.bricksPerAxis ** 3) throw new Error(`clipmap ${k}'s queue ran over at line ${this.out.length}`);
    const d = s.stats;
    this.out.push(`frame ${cut ? 1 : 0} ${bitsList(at)}`);
    this.out.push(`did ${d.bricksMerged} ${d.bricksStashed} ${d.bricksRestored} ${d.bricksOverStash} ${d.bricksWithoutStash} ${d.bricksPending} ${d.stashInUse} ${d.pairs}`);
    s.clipmaps.forEach((c, k) => this.out.push(`clip ${k} ${[...c.origin, ...c.validMin, ...c.validMax].join(" ")} ${s.clipmapBricks[k]}`));
    // Rows past the highest one ever used hold zeros on both sides.
    this.out.push(`sums ${sum(s.bricks, s.brickCount * 4)} ${sum(s.pairs, s.pairCount)} ${sum(t.u32, this.highest() * INSTANCE.WORDS)}`);
    t.endFrame();
  }
  private highest(): number {
    let n = 0;
    for (let row = 0; row < this.table.capacity; row++) if (this.table.u32.subarray(row * INSTANCE.WORDS, (row + 1) * INSTANCE.WORDS).some((w) => w !== 0)) n = row + 1;
    return n;
  }
  end(): string {
    return this.out.join("\n");
  }
}

const nudge = (m: Matrix, x: number, y: number, z: number): Matrix => m.map((v, i) => Math.fround(i === 12 ? v + x : i === 13 ? v + y : i === 14 ? v + z : v));

/** A world walked through, instances coming, going, moving, settling, changing. */
function walk(name: string, seed: number, o: { size: number; bricks: number; stash: number; instances: number; spread: number; frames: number; movers: number; step: number; after?: number }): string {
  const r = new Sequence(seed);
  const w = new Writer(name, r, o.size, o.bricks, o.stash);
  // One larger than any clipmap's brick reaches, one larger than the finest clipmap.
  w.add([600, 0, 0, 0, 0, 1, 0, 0, 0, 0, 600, 0, 0, -1, 0, 1]);
  w.add([40, 0, 0, 0, 0, 3, 0, 0, 0, 0, 2, 0, 5, 1, 9, 1]);
  for (let i = 2; i < o.instances; i++) w.add(matrix(r, o.spread, r.below(12) === 0 ? 9 : 1));
  const eye: [number, number, number] = [1, 2, -3];
  // `after`: the movers rest until then, and nothing voids a clipmap.
  const after = o.after ?? 0;
  for (let f = 0; f < o.frames; f++) {
    // Movers move for a while, rest longer than an instance takes to settle, then move again.
    if (f >= after && (f - after) % 48 < 9) for (let m = 0; m < o.movers; m++) w.place(2 + m, nudge(w.rows[2 + m]!.at, r.in(-0.5, 0.5), 0, r.in(0, 0.7)), false);
    if (f % 7 === 3) w.add(matrix(r, o.spread, 1));
    if (f % 11 === 5) w.remove(2 + o.movers + r.below(w.rows.length - 2 - o.movers));
    if (f % 13 === 6) w.shape(2 + r.below(w.rows.length - 2));
    if (f % 17 === 8) w.place(2 + o.movers + r.below(w.rows.length - 2 - o.movers), matrix(r, o.spread, 1), true);
    if (f % 19 === 9) w.soil([-3, 0, 2, 4, 1, 6].map((v) => Math.fround(v + r.in(-9, 9))).map((v, i, all) => (i < 3 ? Math.min(v, all[i + 3]!) : Math.max(v, all[i - 3]!))));
    if (f === 29) w.remove(3);
    eye[0] += r.in(-0.2, 1) * o.step;
    eye[1] += r.in(-0.3, 0.3) * o.step;
    eye[2] += r.in(-0.5, 0.5) * o.step;
    if (f === 40 && !after) w.rebase([1024, 0, -2048]), (eye[0] -= 1024), (eye[2] += 2048);
    if (f === 61 && !after) w.rebase([2048, 1024, 0]), (eye[0] -= 2048), (eye[1] -= 1024);
    w.frame(eye, f === 52 && !after);
  }
  return w.end();
}

it("writes what the schedule and the instance table do", () => {
  const cases = [
    walk("low", 11, { size: 128, bricks: 8192, stash: 8192, instances: 90, spread: 120, frames: 100, movers: 5, step: 0.6 }),
    // Fewer slots than the movers touch bricks, and a budget that leaves work.
    walk("short", 23, { size: 128, bricks: 700, stash: 60, instances: 60, spread: 60, frames: 100, movers: 7, step: 0.4, after: 26 }),
    walk("medium", 37, { size: 192, bricks: 27648, stash: 8192, instances: 300, spread: 500, frames: 72, movers: 3, step: 2 }),
    walk("high", 41, { size: 256, bricks: 65536, stash: 16384, instances: 200, spread: 300, frames: 64, movers: 4, step: 0.3 }),
  ];
  checkOrWrite(OUT, `${cases.join("\n")}\n`, "`mergeSchedule.ts` and `instances.ts`");
});
