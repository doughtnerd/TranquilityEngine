// The light writer (task B24) through `CoreHost` and the built module: the rows it writes are the core's light table,
// the `LIGHTS` stage it asks for lists them, and `read` finds each view's list, its clustered lights by depth, the depth
// slicing and the slices' ranges, the frame a light is added, moved or freed. With `extraction` off nothing is listed.
import { afterEach, describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import { LIGHT_KIND_DIRECTIONAL, LIGHT_KIND_POINT, LIGHT_KIND_SPOT, VIEW } from "./abi";
import { CoreHost, type FrameCapacities, type FrameInputs } from "./CoreHost";
import { renderCoreSwitches } from "./flags";
import { LightWriter, lightRow, type LightRow } from "./LightWriter";

function capacities(): FrameCapacities {
  return { drawables: 0, batches: 0, meshes: 0, submeshes: 0, materials: 0, views: 1, passes: 0, cascades: 0, visSlots: 4, instances: 0, ranges: 0, casters: 0, arenaBytes: 0, logRows: 0, lights: 16 };
}

function settings(frame: number): FrameInputs {
  return { frame, dt: 1 / 60, time: frame / 60, viewCount: 1, passCount: 0, cascadeCount: 0, renderOrigin: new Float64Array(3), settleFrames: 0, fullResync: false };
}

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
  renderCoreSwitches.extraction = false;
});

/** View row 0: a left-handed camera at the origin looking down +z, near 0.1, far 100, a 90 degree cone. */
function writeView(host: CoreHost): void {
  const v = host.table(VIEW);
  const s = Math.SQRT1_2;
  v.near[0] = 0.1;
  v.far[0] = 100;
  v.viewMatrix.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], 0);
  v.projection.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1.001, 1, 0, 0, -0.1001, 0], 0);
  v.planes.set([0, 0, 1, -0.1, 0, 0, -1, 100, s, 0, s, 0, -s, 0, s, 0, 0, s, s, 0, 0, -s, s, 0], 0);
}

function point(row: LightRow, kind: number, x: number, y: number, z: number, range: number): LightRow {
  row.kind = kind;
  row.x = x;
  row.y = y;
  row.z = z;
  row.range = range;
  row.flags = 2; // ENABLED
  return row;
}

/** View 0's list as light rows, and how many are clustered. */
function listOf(w: LightWriter): { rows: number[]; clustered: number } {
  const rows: number[] = [];
  for (let j = 0; j < w.count(0); j++) rows.push(w.light(0, j));
  return { rows, clustered: w.clustered(0) };
}

async function start(): Promise<{ host: CoreHost; w: LightWriter; frame: (write?: () => void) => void }> {
  const host = await CoreHost.create([]);
  made.push(host);
  const w = new LightWriter();
  let n = 0;
  const frame = (write?: () => void): void => {
    n++;
    w.request(host);
    expect(w.reserve(host, 16)).toBe(true);
    expect(host.beginFrame(capacities(), settings(n))).toBe(true);
    writeView(host);
    write?.();
    expect(host.plan().refused).toBe(false);
  };
  return { host, w, frame };
}

describe("LightWriter", () => {
  it("writes rows the core lists by depth, and a light added, moved or freed is in the lists that frame", async () => {
    renderCoreSwitches.extraction = true;
    const { host, w, frame } = await start();
    frame(); // the table is reserved at this frame's beginFrame: rows from the next
    const row = lightRow();
    const h = { a: 0, b: 0, c: 0, d: 0, sun: 0 };
    const r = { a: 0, b: 0, c: 0, d: 0, sun: 0 };
    frame(() => {
      h.a = w.alloc(host);
      h.b = w.alloc(host);
      h.c = w.alloc(host);
      h.sun = w.alloc(host);
      expect(h.a && h.b && h.c && h.sun).toBeTruthy();
      r.a = w.write(host, h.a, point(row, LIGHT_KIND_POINT, 0, 0, 10, 2));
      r.b = w.write(host, h.b, point(row, LIGHT_KIND_POINT, 0, 0, -10, 2)); // behind the camera
      r.c = w.write(host, h.c, point(row, LIGHT_KIND_SPOT, 1, 0, 5, 1));
      r.sun = w.write(host, h.sun, point(row, LIGHT_KIND_DIRECTIONAL, 0, 0, 0, 0));
    });
    expect(w.read(host)).toBe(true);
    expect(w.views).toBe(1);
    expect(w.main).toBe(r.sun);
    expect(listOf(w)).toEqual({ rows: [r.c, r.a, r.sun], clustered: 2 });
    // Babylon's slicing of the view, as f32 (the uniform's).
    const logFarNear = Math.log(100 / Math.fround(0.1));
    expect(w.sliceScale(0)).toBe(Math.fround(16 / logFarNear));
    expect(w.sliceBias(0)).toBe(Math.fround(-(16 * Math.log(Math.fround(0.1))) / logFarNear));
    const ranges = new Float32Array(32);
    w.sliceRanges(0, ranges, 16);
    expect(ranges.some((x) => x === 1)).toBe(true); // the second light's slices

    // Moved into view: listed by depth the same frame.
    frame(() => void w.write(host, h.b, point(row, LIGHT_KIND_POINT, 0, 0, 20, 2)));
    expect(w.read(host)).toBe(true);
    expect(listOf(w)).toEqual({ rows: [r.c, r.a, r.b, r.sun], clustered: 3 });

    // Freed and added in one frame: gone and listed.
    frame(() => {
      w.free(host, h.a);
      h.d = w.alloc(host);
      r.d = w.write(host, h.d, point(row, LIGHT_KIND_POINT, 0, 0.5, 3, 0.5));
    });
    expect(w.read(host)).toBe(true);
    expect(listOf(w)).toEqual({ rows: [r.d, r.c, r.b, r.sun], clustered: 3 });

    // A still frame: nothing written, the same lists.
    frame();
    expect(w.read(host)).toBe(true);
    expect(listOf(w)).toEqual({ rows: [r.d, r.c, r.b, r.sun], clustered: 3 });
  });

  it("a light of range 0 reaches its centre only, not as far as the layout's 'no limit'", async () => {
    renderCoreSwitches.extraction = true;
    const { host, w, frame } = await start();
    frame();
    const row = lightRow();
    let near = 0;
    frame(() => {
      // Its centre is 1 m outside the cone's left plane: listed only with a reach past 1 m.
      near = w.write(host, w.alloc(host), point(row, LIGHT_KIND_POINT, -11.5, 0, 10, 0));
      w.write(host, w.alloc(host), point(row, LIGHT_KIND_POINT, 0, 0, 10, 1));
    });
    expect(near).not.toBe(0);
    expect(w.read(host)).toBe(true);
    expect(listOf(w).rows).not.toContain(near);
    expect(listOf(w).clustered).toBe(1);
  });

  it("with extraction off the stage is not asked for and nothing is read", async () => {
    const { host, w, frame } = await start();
    frame();
    frame(() => void w.write(host, w.alloc(host), point(lightRow(), LIGHT_KIND_POINT, 0, 0, 10, 2)));
    expect(w.read(host)).toBe(false);
    expect(w.views).toBe(0);
    expect(w.count(0)).toBe(0);
  });

  it("a frame's read allocates nothing", async () => {
    renderCoreSwitches.extraction = true;
    const { host, w, frame } = await start();
    frame();
    const row = lightRow();
    frame(() => {
      for (let i = 0; i < 8; i++) w.write(host, w.alloc(host), point(row, LIGHT_KIND_POINT, i - 4, 0, 5 + i, 1.5));
    });
    const ranges = new Float32Array(32);
    let sum = 0;
    const read = (): void => {
      w.read(host);
      for (let j = 0; j < w.count(0); j++) sum += w.light(0, j);
      sum += w.clustered(0) + w.sliceScale(0) + w.sliceBias(0) + w.main;
      w.sliceRanges(0, ranges, 16);
    };
    for (let i = 0; i < 4000; i++) read();
    expect(sum).toBeGreaterThan(0);
    const allocated = await allocationsIn(/render\/core\/LightWriter\.ts/, () => {
      for (let i = 0; i < 400; i++) read();
    }, { tries: 40 });
    expect(allocated).toEqual([]);
  }, 120_000);
});
