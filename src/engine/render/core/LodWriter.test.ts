// The LOD writer (task B23) through `CoreHost` and the built module: the rows it writes are the core's LOD group table
// as the core reads it (a row written is logged, `LIVE` set, the values clamped to the layout's), a row freed and a
// stale handle write nothing, and `frame` gives the frame the tier's fields and the clock, keeping other feeds' tier
// bits. The levels the core selects from these rows are held against the visibility service's through the mesh
// feature in `babylon/coreLodSelect.test.ts`. A frame's writes allocate nothing.
import { afterEach, describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import { LOD_GROUP, LOD_GROUP_FLAGS, TIER_FLAGS } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { LOD_GROUP_LEVELS, LodWriter, lodGroupRow, type LodFrameInputs } from "./LodWriter";

function capacities(): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 0, passes: 0, cascades: 0, visSlots: 0, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, lodGroups: 8 };
}

function settings(frame: number): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount: 0, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
});

async function start(): Promise<{ host: CoreHost; w: LodWriter; frame: (write?: () => void) => void }> {
  const host = await CoreHost.create([]);
  made.push(host);
  const w = new LodWriter();
  let n = 0;
  const frame = (write?: () => void): void => {
    n++;
    expect(w.reserve(host, 8)).toBe(true);
    expect(host.beginFrame(capacities(), settings(n))).toBe(true);
    write?.();
    expect(host.plan().refused).toBe(false);
  };
  return { host, w, frame };
}

describe("LodWriter", () => {
  it("writes the rows the core reads, clamped to the layout, and a freed or stale handle writes nothing", async () => {
    const { host, w, frame } = await start();
    frame(); // the table is reserved at this frame's beginFrame: rows from the next
    const row = lodGroupRow();
    let a = 0, b = 0, ra = 0, rb = 0;
    frame(() => {
      a = w.alloc(host);
      b = w.alloc(host);
      expect(a).not.toBe(0);
      expect(b).not.toBe(0);
      Object.assign(row, { x: 1, y: 2, z: 3, radius: 0.5, size: 2, count: 3, forceLevel: -1, fadeDuration: 0.25, owner: 41 });
      row.heights.set([0.5, 0.2, 0.05]);
      ra = w.write(host, a, row);
      // more levels than the table holds, a forced level past the last a row holds
      Object.assign(row, { count: 20, forceLevel: 999, owner: 42 });
      rb = w.write(host, b, row);
    });
    expect(ra).toBeGreaterThan(0);
    expect(rb).toBeGreaterThan(0);
    const t = host.table(LOD_GROUP);
    expect(t.flags[ra]! & LOD_GROUP_FLAGS.LIVE).toBe(LOD_GROUP_FLAGS.LIVE);
    expect([...t.sphere.subarray(ra * 4, ra * 4 + 4)]).toEqual([1, 2, 3, 0.5]);
    expect([t.size[ra], t.count[ra], t.forceLevel[ra], t.owner[ra]]).toEqual([2, 3, -1, 41]);
    expect([...t.heights.subarray(ra * LOD_GROUP_LEVELS, ra * LOD_GROUP_LEVELS + 3)]).toEqual([0.5, 0.2, 0.05].map(Math.fround));
    expect(t.fadeDuration[ra]).toBe(0.25);
    expect([t.count[rb], t.forceLevel[rb], t.owner[rb]]).toEqual([LOD_GROUP_LEVELS, 254, 42]);
    // a handle freed is stale: a write through it returns 0 and touches nothing
    frame(() => w.free(host, a));
    frame(() => expect(w.write(host, a, row)).toBe(0));
    expect(host.diagnostics().staleWrites).toBeGreaterThan(0);
    // the null handle is nothing to free
    frame(() => w.free(host, 0));
  });

  it("gives the frame the tier's fields and the clock, keeping the other feeds' tier bits", () => {
    const w = new LodWriter();
    const s = settings(3) as FrameInputs & LodFrameInputs;
    s.tierFlags = TIER_FLAGS.COOKIES;
    w.frame(s, { lodBias: 1.5, lodFirstLevel: 1, shadowDistance: 80, lodCrossfade: true }, 12.25);
    expect([s.time, s.lodBias, s.lodFirstLevel, s.shadowDistance, s.tierFlags]).toEqual([12.25, 1.5, 1, 80, TIER_FLAGS.COOKIES | TIER_FLAGS.LOD_CROSSFADE]);
    w.frame(s, { lodBias: 1, lodFirstLevel: 0, shadowDistance: 0, lodCrossfade: false }, 13);
    expect(s.tierFlags).toBe(TIER_FLAGS.COOKIES);
  });

  it("allocates nothing writing a frame's rows", async () => {
    const { host, w, frame } = await start();
    frame();
    const row = lodGroupRow();
    const handles: number[] = [];
    frame(() => {
      for (let i = 0; i < 6; i++) handles.push(w.alloc(host));
    });
    const s = settings(1);
    const tier = { lodBias: 1, lodFirstLevel: 0, shadowDistance: 50, lodCrossfade: true };
    const write = (): void => {
      w.request(host);
      w.frame(s, tier, 1);
      for (let i = 0; i < handles.length; i++) {
        row.x = i;
        w.write(host, handles[i]!, row);
      }
    };
    frame(write); // the frame's views are bound
    const allocated = await allocationsIn(/render\/core\/LodWriter\.ts/, () => {
      for (let i = 0; i < 400; i++) write();
    }, { tries: 40 });
    expect(allocated).toEqual([]);
  }, 120_000);
});
