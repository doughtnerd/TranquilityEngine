// ADR 0786 §4.3, §4.5 (T19): the crowd draws' agent table, from the frames the crowds plugin writes: rows in this frame's
// render space, archetypes and clips numbered over every crowd, agents that can't draw hidden, last frame's rows kept for
// motion vectors; the fill's table and the culling's bin map.
import { describe, expect, it } from "vitest";
import type { CrowdClipsFile } from "../../models/crowd/clipsFile";
import { CrowdAgentTable, crowdBinMap, type CrowdBakes } from "./agents";
import { CROWD_TABLE } from "./fill";
import { CrowdFrame, CrowdFrames, type CrowdFrameArchetype } from "./frames";
import { AGENT_FLAGS, CLIP, readAgentRow, writeAgentRow, type AgentRowValues } from "./layout";
import { CROWD_LOD, CROWD_NO_BIN } from "./rules";

const archetype = (model: string, clips: string[], variants = 2, slots = 2): CrowdFrameArchetype => ({
  model,
  tints: Float32Array.from({ length: variants * slots * 3 }, (_, i) => i / 10),
  variants,
  slots,
  clips,
  palettes: `${model}.crowdclips`,
  vat: `${model}.crowdvat`,
  impostor: `${model}.crowdimpostor`,
  radius: 0.3,
});

/** A model's bakes: `bones` bones, clips of `frames` frames each, rows numbered so a clip's first row is recognisable. */
const bakes = (bones: number, clips: [string, number][], vat?: [string, number, number][], impostor?: string[]): CrowdBakes => {
  let row = 0;
  const baked = clips.map(([name, frames]) => {
    const c = { name, frames, firstRow: row, duration: frames / 30, speed: 1 };
    row += frames * bones;
    return c;
  });
  const rows = Float32Array.from({ length: row * 12 }, (_, i) => i);
  const file: CrowdClipsFile = { palettes: { rate: 30, bones, clips: baked, rows }, reduced: null };
  return {
    clips: file,
    vat: vat ? ({ clips: vat.map(([name, firstFrame, frames]) => ({ name, firstFrame, frames, duration: 1, speed: 1 })) } as never) : null,
    impostor: impostor ? ({ clips: impostor.map((name) => ({ name, duration: 1, speed: 1 })) } as never) : null,
  };
};

const row = (t: CrowdAgentTable, i: number, previous = false): AgentRowValues =>
  readAgentRow(previous ? t.previousF32 : t.rowsF32, previous ? t.previousU32 : t.rowsU32, i, {} as AgentRowValues);

describe("crowd agent table (T19)", () => {
  it("numbers archetypes and clips over every crowd and hides agents whose bakes or clips are missing", () => {
    const frames = new CrowdFrames();
    const a = new CrowdFrame(4, [archetype("walker", ["idle", "walk"]), archetype("runner", ["run"])]);
    const b = new CrowdFrame(4, [archetype("walker", ["walk", "jog"])]);
    frames.add(a);
    frames.add(b);
    writeAgentRow(a.f32, a.u32, 0, 1, 0, 2, 0.5, 1, 0, 0.25, 0.5, 0.5, 1, 1, 1, 0, AGENT_FLAGS.CASTS); // walker walk→idle
    writeAgentRow(a.f32, a.u32, 1, 3, 0, 4, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 0); // runner run: no bakes yet
    a.count = 2;
    writeAgentRow(b.f32, b.u32, 0, 5, 0, 6, 0, 1, 0, 0, 0, 0, 0, 1, 1, 0, 0); // walker jog (not baked) → walk
    b.count = 1;

    const t = new CrowdAgentTable(8);
    expect(t.syncFrames(frames)).toBe(true);
    expect(t.archetypes.map((e) => [e.source.model, e.clipBase])).toEqual([["walker", 0], ["runner", 2], ["walker", 3]]);
    t.setBakes("walker", bakes(3, [["idle", 2], ["walk", 4]]));
    // Crowd b's rows start after crowd a's capacity (4): rows 2 and 3 hold no agent.
    expect(t.write(frames, [0, 0, 0])).toBe(5);

    // Walker of crowd a: clips by its own order (walk = 1, idle = 0), archetype 0, casting, drawn.
    const r0 = row(t, 0);
    expect([r0.clipA, r0.clipB, r0.archetype, r0.flags]).toEqual([1, 0, 0, AGENT_FLAGS.CASTS]);
    // The runner has no bakes: hidden.
    const r1 = row(t, 1);
    expect([r1.archetype, r1.flags & AGENT_FLAGS.HIDDEN]).toEqual([1, AGENT_FLAGS.HIDDEN]);
    // Crowd b's walker is archetype 2, its clips from 3; "jog" isn't baked, so the agent is hidden.
    const r2 = row(t, 4);
    expect([r2.archetype, r2.clipA, r2.flags & AGENT_FLAGS.HIDDEN]).toEqual([2, 4, AGENT_FLAGS.HIDDEN]);
    expect([0, 1, 2, 3, 4].map((i) => t.hidden(i))).toEqual([false, true, true, true, true]);

    // The clip table: walker's walk is the model's second clip, 2 frames × 3 bones after its first.
    const clip = (g: number) => [...t.clipWords.subarray(g * CLIP.words, g * CLIP.words + 3)];
    expect(clip(0)).toEqual([0, 2, 3]);
    expect(clip(1)).toEqual([6, 4, 3]);
    expect(clip(3)).toEqual([6, 4, 3]); // crowd b's walk: the same baked rows
    expect([...t.clipFound.subarray(0, 5)]).toEqual([1, 1, 0, 1, 0]);
    expect(t.stride).toBe(3);
    expect(t.baked.length).toBe(18 * 12);

    // The runner's bakes arrive: its agent draws; its palettes follow the walker's.
    t.setBakes("runner", bakes(5, [["run", 2]]));
    t.write(frames, [0, 0, 0]);
    expect(t.hidden(1)).toBe(false);
    expect(clip(2)).toEqual([18, 2, 5]);
    expect(t.stride).toBe(5);
  });

  it("moves rows written at another origin into this frame's render space, and last frame's rows with a rebase", () => {
    const frames = new CrowdFrames();
    const a = new CrowdFrame(2, [archetype("walker", ["walk"])]);
    frames.add(a);
    const t = new CrowdAgentTable(4);
    t.syncFrames(frames);
    t.setBakes("walker", bakes(1, [["walk", 2]]));
    writeAgentRow(a.f32, a.u32, 0, 10, 1, -20, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0);
    a.count = 1;
    t.write(frames, [0, 0, 0]);
    expect(t.previousCount).toBe(0);
    // The renderer rebased to (1024, 0, 0) before the simulation wrote again: rows still at the old origin move by −1024.
    t.write(frames, [1024, 0, 0]);
    expect([row(t, 0).x, row(t, 0).z]).toEqual([10 - 1024, -20]);
    // Last frame's row, written at origin 0, is in the new render space too.
    expect(t.previousCount).toBe(1);
    expect(row(t, 0, true).x).toBe(10 - 1024);
    // The simulation now writes at the new origin: no move.
    a.origin[0] = 1024;
    writeAgentRow(a.f32, a.u32, 0, 10 - 1024 + 0.5, 1, -20, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0);
    t.write(frames, [1024, 0, 0]);
    expect(row(t, 0).x).toBe(10 - 1024 + 0.5);
    expect(row(t, 0, true).x).toBe(10 - 1024);
  });

  it("keeps each crowd's rows in place while another crowd's population changes, and drops history when crowds start or stop", () => {
    const frames = new CrowdFrames();
    const a = new CrowdFrame(3, [archetype("walker", ["walk"])]);
    const b = new CrowdFrame(2, [archetype("walker", ["walk"])]);
    frames.add(a);
    frames.add(b);
    const t = new CrowdAgentTable(8);
    t.syncFrames(frames);
    t.setBakes("walker", bakes(1, [["walk", 2]]));
    for (let i = 0; i < 3; i++) writeAgentRow(a.f32, a.u32, i, i, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0);
    writeAgentRow(b.f32, b.u32, 0, 100, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0);
    a.count = 3;
    b.count = 1;
    t.write(frames, [0, 0, 0]);
    expect(row(t, 3).x).toBe(100);
    // Crowd a's high-water mark falls to 1: crowd b's agent stays at row 3, the rows between are hidden.
    a.count = 1;
    expect(t.write(frames, [0, 0, 0])).toBe(4);
    expect(row(t, 3).x).toBe(100);
    expect(row(t, 3, true).x).toBe(100);
    expect([t.hidden(1), t.hidden(2), t.hidden(3)]).toEqual([true, true, false]);
    expect(t.previousCount).toBe(4);
    // A crowd stops: the rows are laid out again, so this frame reads no history.
    frames.remove(a);
    t.syncFrames(frames);
    t.write(frames, [0, 0, 0]);
    expect(row(t, 0).x).toBe(100);
    expect(t.previousCount).toBe(0);
    t.write(frames, [0, 0, 0]);
    expect(t.previousCount).toBe(1);
  });

  it("writes the fill's table: eye, parity, counts, archetypes' tints and clip base, clips' VAT and impostor entries", () => {
    const frames = new CrowdFrames();
    const a = new CrowdFrame(2, [archetype("walker", ["idle", "walk"], 2, 2)]);
    frames.add(a);
    const t = new CrowdAgentTable(4);
    t.syncFrames(frames);
    t.setBakes("walker", bakes(2, [["idle", 2], ["walk", 4]], [["walk", 3, 8]], ["idle", "walk"]));
    a.count = 1;
    t.write(frames, [0, 0, 0]);
    t.write(frames, [0, 0, 0]);
    const table = t.frameTable([1, 2, 3], 3, 64);
    const r = (i: number) => [...table.subarray(i * 4, i * 4 + 4)];
    expect(r(CROWD_TABLE.EYE)).toEqual([1, 2, 3, 1]);
    expect(r(CROWD_TABLE.COUNTS)).toEqual([64, 2, 1, 1]);
    // Archetype 0: tints from row 2 + 1 archetype + 2 clips = 5, 2 slots, 2 variants, clips from 0.
    expect(r(CROWD_TABLE.ARCHETYPES)).toEqual([5, 2, 2, 0]);
    // Clips: idle has no VAT, impostor clip 0; walk's VAT frames 3–10, impostor clip 1.
    expect(r(3)).toEqual([0, 0, 0, 0]);
    expect(r(4)).toEqual([3, 8, 1, 0]);
    // Tints: variant 1, slot 0 is the third colour.
    expect(r(5 + 2).map((v) => Math.round(v * 10) / 10)).toEqual([0.6, 0.7, 0.8, 1]);
  });

  it("maps every variant of an archetype's slot to the slot's bin", () => {
    const bins = new Array(2 * CROWD_LOD.SLOTS).fill(CROWD_NO_BIN);
    bins[CROWD_LOD.SKINNED_LOD0] = 0;
    bins[CROWD_LOD.SKINNED_LOD1] = 0;
    bins[CROWD_LOD.SLOTS + CROWD_LOD.IMPOSTOR] = 3;
    const map = crowdBinMap(2, 3, bins);
    expect(map.length).toBe(2 * CROWD_LOD.SLOTS * 3);
    expect([...map.subarray(0, 6)]).toEqual([0, 0, 0, 0, 0, 0]);
    expect(map[(CROWD_LOD.SLOTS + CROWD_LOD.IMPOSTOR) * 3 + 2]).toBe(3);
    expect(map[CROWD_LOD.VERTEX_ANIMATED * 3]).toBe(CROWD_NO_BIN);
  });

  it("allocates nothing a frame once the layout is made", () => {
    const frames = new CrowdFrames();
    const a = new CrowdFrame(64, [archetype("walker", ["walk"])]);
    frames.add(a);
    const t = new CrowdAgentTable(64);
    t.syncFrames(frames);
    t.setBakes("walker", bakes(1, [["walk", 2]]));
    for (let i = 0; i < 64; i++) writeAgentRow(a.f32, a.u32, i, i, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 0, 0);
    a.count = 64;
    const layout = t.layoutVersion;
    const before = [t.rowsF32, t.previousF32, t.table];
    const origin = new Float64Array(3), eye = new Float64Array([0, 1.6, 0]);
    for (let k = 0; k < 10; k++) {
      t.syncFrames(frames);
      origin[0] = k * 1024;
      t.write(frames, origin);
      t.frameTable(eye, k, 64);
    }
    expect(t.layoutVersion).toBe(layout);
    expect([t.rowsF32, t.previousF32, t.table].every((x) => before.includes(x))).toBe(true);
  });
});
