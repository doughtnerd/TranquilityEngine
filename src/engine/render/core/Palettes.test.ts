// The skin palette arena from the page (task B8, `Palettes.ts`) over the real module: palettes laid out, given back and
// reused; the host asks the core for the layout's joints; and what `writePalette` copies from an animation module's
// matrices block (one skeleton's view, or a crowd's whole block in one copy) is in the core's arena joint for joint,
// read where the core says it is (`skin_palette_ptr`). The core keeps it across a growth (its own test,
// `native/render/crates/render-core/tests/skin.rs`, holds what `plan` publishes to what was written).
import { afterEach, describe, expect, it, vi } from "vitest";
import { CAPACITIES } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { PALETTE_HEADER_JOINTS, PALETTE_JOINT_FLOATS, PALETTE_MOST_JOINTS } from "./Palettes";

const J = PALETTE_JOINT_FLOATS;

function capacities(over: Partial<FrameCapacities> = {}): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, ...over };
}

function settings(frame: number): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
  vi.restoreAllMocks();
});

/** Disposes `h` before the test ends (one host a page: a seeded case makes the next). */
function drop(h: CoreHost): void {
  made.splice(made.indexOf(h), 1);
  h.dispose();
}

async function host(): Promise<CoreHost> {
  const h = await CoreHost.create([]);
  made.push(h);
  return h;
}

/** A frame: `beginFrame` (which asks the core for the palettes' joints), then `plan`. */
function frame(h: CoreHost, n: number): void {
  expect(h.beginFrame(capacities(), settings(n))).toBe(true);
  expect(h.plan().refused).toBe(false);
}

/** The arena as the core holds it now: its joint count (the header's first word) and its floats. */
function arena(h: CoreHost): { joints: number; floats: Float32Array } {
  h.memory.sync();
  const ptr = h.memory.call.skin_palette_ptr() >>> 0;
  if (ptr === 0) return { joints: 0, floats: new Float32Array(0) };
  const joints = h.memory.u32[ptr >>> 2]!;
  return { joints, floats: new Float32Array(h.memory.u32.buffer, ptr, joints * J) };
}

/**
 * An animation module's matrices block (`AnimationCore.views().matrices`): `instances` skeletons `maxBones` joints
 * apart, each joint a row-major 3 × 4 skinning matrix. Values are distinct per seed, instance, joint and float.
 */
function animationBlock(seed: number, instances: number, maxBones: number): Float32Array {
  const block = new Float32Array(instances * maxBones * J);
  let state = seed >>> 0 || 1;
  for (let k = 0; k < block.length; k++) {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    block[k] = ((state >>> 0) / 0xffff_ffff) * 4 - 2;
  }
  return block;
}

/** The joints of the arena's palette at `offset`. */
function joints(h: CoreHost, offset: number, count: number): number[] {
  return [...arena(h).floats.subarray(offset * J, (offset + count) * J)];
}

describe("the skin palette arena's layout", () => {
  it("lays runs out after the header, gives them back, reuses the first that fits and merges neighbours", async () => {
    const p = (await host()).palettes;
    expect(p.joints).toBe(0);
    const a = p.allocate(10);
    const b = p.allocate(4);
    const c = p.allocate(6);
    expect([a, b, c]).toEqual([PALETTE_HEADER_JOINTS, PALETTE_HEADER_JOINTS + 10, PALETTE_HEADER_JOINTS + 14]);
    expect(p.joints).toBe(PALETTE_HEADER_JOINTS + 20);
    p.free(b);
    expect(p.joints).toBe(PALETTE_HEADER_JOINTS + 20);
    expect(p.allocate(5)).toBe(PALETTE_HEADER_JOINTS + 20); // b's 4 joints don't hold 5
    expect(p.allocate(3)).toBe(b); // they hold 3
    const d = b + 3;
    expect(p.allocate(1)).toBe(d); // and the last one
    p.free(a);
    p.free(d);
    p.free(b); // a, b and d merge into one run of 14
    expect(p.allocate(14)).toBe(a);
  });

  it("gives the layout's end back when its last run goes, so a freed skinned drawable's joints are asked for no more", async () => {
    const p = (await host()).palettes;
    const a = p.allocate(8);
    const b = p.allocate(8);
    const c = p.allocate(8);
    p.free(b);
    p.free(c); // c, and b before it, were the end
    expect(p.joints).toBe(a + 8);
    p.free(a);
    expect(p.joints).toBe(0);
    expect(p.allocate(2)).toBe(PALETTE_HEADER_JOINTS);
  });

  it("refuses what is not a palette: a count that isn't a whole number from 1, an offset no run starts at, a layout past the most", async () => {
    const p = (await host()).palettes;
    expect(() => p.allocate(0)).toThrow(RangeError);
    expect(() => p.allocate(1.5)).toThrow(RangeError);
    const a = p.allocate(4);
    expect(() => p.free(a + 1)).toThrow(RangeError);
    expect(() => p.free(0)).toThrow(RangeError);
    expect(() => p.writePalette(a, new Float32Array(5 * J), 0, 5)).toThrow(RangeError);
    expect(p.allocate(PALETTE_MOST_JOINTS)).toBe(-1);
    p.free(a);
    expect(() => p.free(a)).toThrow(RangeError);
  });

  it("is what the host asks the core for: Capacities.palette_joints grows with the layout and never shrinks", async () => {
    const h = await host();
    const sent: number[] = [];
    const frameBegin = h.memory.call.frame_begin;
    vi.spyOn(h.memory.call, "frame_begin").mockImplementation((at: number, settingsAt: number) => {
      sent.push(h.memory.data.getUint32(at + CAPACITIES.fields.paletteJoints.offset, true));
      return frameBegin(at, settingsAt);
    });
    frame(h, 1);
    const a = h.palettes.allocate(30);
    frame(h, 2);
    h.palettes.free(a);
    frame(h, 3);
    expect(sent).toEqual([0, PALETTE_HEADER_JOINTS + 30, PALETTE_HEADER_JOINTS + 30]);
    expect(arena(h).joints).toBe(PALETTE_HEADER_JOINTS + 30);
  });
});

describe("the palettes copied into the arena equal the animation module's output", () => {
  it("for single characters: each skeleton's view of the block, joint for joint, from the frame the arena holds it", async () => {
    for (const seed of [1, 17, 4242]) {
      const h = await host();
      const maxBones = 48;
      const block = animationBlock(seed, 3, maxBones);
      // three characters of 31, 48 and 7 bones: `skinningMatrices` hands on a view of `bones × 12` floats at the instance's offset
      const bones = [31, 48, 7];
      const views = bones.map((n, i) => block.subarray(i * maxBones * J, (i * maxBones + n) * J));
      const offsets = bones.map((n) => h.palettes.allocate(n));
      // written before any frame: the core has no arena, so they are kept, and copied in once it has (`flush`, which
      // the host calls after `frame_begin`), with no second write
      expect(views.map((v, i) => h.palettes.writePalette(offsets[i]!, v, 0, bones[i]!))).toEqual([false, false, false]);
      expect(h.palettes.copiedBytes).toBe(0);
      frame(h, 1);
      h.palettes.flush();
      for (let i = 0; i < 3; i++) expect(joints(h, offsets[i]!, bones[i]!), `seed ${seed} character ${i}, kept`).toEqual([...views[i]!]);
      expect(h.palettes.copiedBytes).toBe((31 + 48 + 7) * J * 4);
      expect(views.map((v, i) => h.palettes.writePalette(offsets[i]!, v, 0, bones[i]!))).toEqual([true, true, true]);
      for (let i = 0; i < 3; i++) expect(joints(h, offsets[i]!, bones[i]!), `seed ${seed} character ${i}`).toEqual([...views[i]!]);
      expect(h.palettes.copiedBytes).toBe(2 * (31 + 48 + 7) * J * 4);
      // the next frame's pose: copied again, over the last
      block.set(animationBlock(seed + 1, 3, maxBones));
      frame(h, 2);
      for (let i = 0; i < 3; i++) h.palettes.writePalette(offsets[i]!, views[i]!, 0, bones[i]!);
      for (let i = 0; i < 3; i++) expect(joints(h, offsets[i]!, bones[i]!)).toEqual([...views[i]!]);
      drop(h);
    }
  });

  it("for the crowd path: a crowd's whole block in one copy, each skeleton at the run's offset plus its place in the block", async () => {
    for (const seed of [3, 99, 31337]) {
      const h = await host();
      const instances = 200;
      const maxBones = 40;
      const block = animationBlock(seed, instances, maxBones);
      const run = h.palettes.allocate(instances * maxBones);
      frame(h, 1);
      expect(h.palettes.writePalette(run, block, 0, instances * maxBones)).toBe(true);
      expect(h.palettes.copiedBytes).toBe(block.byteLength);
      for (const i of [0, 1, 57, instances - 1]) {
        const offset = run + i * maxBones; // what each skeleton's drawables name
        expect(joints(h, offset, maxBones), `seed ${seed} instance ${i}`).toEqual([...block.subarray(i * maxBones * J, (i + 1) * maxBones * J)]);
      }
      expect(joints(h, run, instances * maxBones)).toEqual([...block]);
      drop(h);
    }
  });

  it("copies a run of joints from a place in any array of numbers", async () => {
    const h = await host();
    const offset = h.palettes.allocate(4);
    frame(h, 1);
    const source = Array.from({ length: 6 * J }, (_, k) => k / 8);
    expect(h.palettes.writePalette(offset, source, 2 * J, 3)).toBe(true);
    expect(joints(h, offset, 3)).toEqual(source.slice(2 * J, 5 * J));
    // the joint it did not write is the core's identity: the bind pose
    expect(joints(h, offset + 3, 1)).toEqual([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0]);
  });

  it("keeps what was copied when a later layout grows the arena, and an idle palette laid out this frame arrives with the next", async () => {
    const h = await host();
    const block = animationBlock(5, 1, 20);
    const a = h.palettes.allocate(20);
    frame(h, 1);
    h.palettes.writePalette(a, block, 0, 20);
    // laid out after this frame's `beginFrame`: past the arena until the next one grows it; written once (an idle character)
    const more = animationBlock(6, 1, 500);
    const b = h.palettes.allocate(500);
    expect(h.palettes.writePalette(b, more, 0, 500)).toBe(false);
    more.fill(0); // the animation module's memory is only read during the call
    frame(h, 2);
    expect(arena(h).joints).toBe(PALETTE_HEADER_JOINTS + 520);
    expect(joints(h, a, 20)).toEqual([...block]);
    // before the host's `flush`, the next write of any palette copies what was kept first
    expect(h.palettes.writePalette(a, block, 0, 20)).toBe(true);
    expect(joints(h, b, 500)).toEqual([...animationBlock(6, 1, 500)]);
    // a palette freed while kept is dropped: its run is laid out anew
    const c = h.palettes.allocate(30);
    h.palettes.writePalette(c, animationBlock(7, 1, 30), 0, 30);
    h.palettes.free(c);
    const copied = h.palettes.copiedBytes;
    frame(h, 3);
    h.palettes.flush();
    expect(h.palettes.copiedBytes).toBe(copied);
  });
});
