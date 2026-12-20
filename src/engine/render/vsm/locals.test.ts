// ADR 0782 §1, §2, §7 (wave 4, T23): shadowed local lights' map states from their poses (a map made again, and its pages
// invalidated, only when the light moved or changed; nothing allocated in a steady frame), and a light's sphere as a
// view sees it (the slot rule's candidates and marking's tile rectangles).
import { describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import { LOCAL_MAX_RANGE, localScreenRect, VsmLocalLights, VsmLocalMaps, VsmViewLocals } from "./locals";
import { SLOT_METHOD } from "../lights/virtualShadowRules";
import { LOCAL_NEAR, LOCAL_POSE, localTexel, pointClip, POINT_FACE_ANGLE, spotClip } from "./pageMath";

interface Pose {
  id: number;
  kind: "spot" | "point";
  x: number;
  y: number;
  z: number;
  dx: number;
  dy: number;
  dz: number;
  angle: number;
  range: number;
  normalBias: number;
}
const spot = (over: Partial<Pose> = {}): Pose => ({ id: 3, kind: "spot", x: 1, y: 4, z: 2, dx: 0, dy: -1, dz: 0, angle: Math.PI / 3, range: 12, normalBias: 0, ...over });
const point = (over: Partial<Pose> = {}): Pose => ({ id: 8, kind: "point", x: -2, y: 1, z: 5, dx: 0, dy: 0, dz: 0, angle: 0, range: 6, normalBias: 0, ...over });

function give(maps: VsmLocalMaps, p: Pose): void {
  const w = maps.pose;
  w[LOCAL_POSE.X] = p.x;
  w[LOCAL_POSE.Y] = p.y;
  w[LOCAL_POSE.Z] = p.z;
  w[LOCAL_POSE.DX] = p.dx;
  w[LOCAL_POSE.DY] = p.dy;
  w[LOCAL_POSE.DZ] = p.dz;
  w[LOCAL_POSE.ANGLE] = p.angle;
  w[LOCAL_POSE.RANGE] = p.range;
  maps.normalBias[0] = p.normalBias;
  maps.add(p.id, p.kind);
}

function frame(maps: VsmLocalMaps, ...poses: Pose[]): { id: number; invalidate: boolean }[] {
  maps.begin();
  for (const p of poses) give(maps, p);
  maps.end();
  return maps.states.slice(0, maps.count).map((s) => ({ id: s.id, invalidate: s.invalidate }));
}

describe("VsmLocalMaps (ADR 0782 §1, wave 4)", () => {
  it("makes a spot's map and a point light's six faces from their poses, with the mip-0 texel", () => {
    const maps = new VsmLocalMaps();
    frame(maps, spot(), point());
    const [s, p] = maps.states;
    const want = new Float32Array(96);
    spotClip([1, 4, 2, 0, -1, 0, Math.PI / 3, 12], LOCAL_NEAR, want, 0);
    expect(Array.from(s!.toClip).slice(0, 16)).toEqual([...want].slice(0, 16));
    expect([s!.kind, s!.range, Array.from(s!.position)]).toEqual(["spot", 12, [1, 4, 2]]);
    expect(s!.texel).toBeCloseTo(localTexel(Math.PI / 3), 12);
    pointClip([-2, 1, 5, 0, 0, 0, 0, 6], LOCAL_NEAR, want, 0);
    expect(Array.from(p!.toClip)).toEqual([...want]);
    expect(p!.texel).toBeCloseTo(localTexel(POINT_FACE_ANGLE), 12);
  });

  it("invalidates a light's pages on its first frame and when it moves, turns or changes range, angle or kind; not when still", () => {
    const maps = new VsmLocalMaps();
    expect(frame(maps, spot(), point())).toEqual([{ id: 3, invalidate: true }, { id: 8, invalidate: true }]);
    expect(frame(maps, spot(), point())).toEqual([{ id: 3, invalidate: false }, { id: 8, invalidate: false }]);
    expect(frame(maps, spot({ x: 1.01 }), point())[0]!.invalidate).toBe(true);
    expect(frame(maps, spot({ x: 1.01 }), point())[0]!.invalidate).toBe(false);
    expect(frame(maps, spot({ x: 1.01, dz: 0.1 }))[0]!.invalidate).toBe(true);
    expect(frame(maps, spot({ x: 1.01, dz: 0.1, angle: 1 }))[0]!.invalidate).toBe(true);
    expect(maps.states[0]!.texel).toBeCloseTo(localTexel(1), 12);
    expect(frame(maps, spot({ x: 1.01, dz: 0.1, angle: 1, range: 20 }))[0]!.invalidate).toBe(true);
    expect(frame(maps, spot({ x: 1.01, dz: 0.1, angle: 1, range: 20, kind: "point" }))[0]!.invalidate).toBe(true);
    // A point light's direction and angle aren't its map's: turning its node changes nothing.
    frame(maps, point());
    expect(frame(maps, point({ dx: 1, angle: 2 }))[0]!.invalidate).toBe(false);
  });

  it("forgets a light that wasn't given for a frame: back, it is drawn again", () => {
    const maps = new VsmLocalMaps();
    frame(maps, spot(), point());
    expect(frame(maps, point())).toEqual([{ id: 8, invalidate: false }]);
    expect(frame(maps, spot(), point())).toEqual([{ id: 3, invalidate: true }, { id: 8, invalidate: false }]);
  });

  it("gives a light once a frame however many views slot it, and clamps a range past LOCAL_MAX_RANGE", () => {
    const maps = new VsmLocalMaps();
    expect(frame(maps, spot(), spot(), point({ range: Number.MAX_VALUE }))).toHaveLength(2);
    expect(maps.states[1]!.range).toBe(LOCAL_MAX_RANGE);
  });

  it("carries each light's normal bias for forward lookups, without redrawing its pages; finds a light's place in the frame", () => {
    const maps = new VsmLocalMaps();
    frame(maps, spot({ normalBias: 0.02 }), point());
    expect([maps.states[0]!.normalBias, maps.states[1]!.normalBias]).toEqual([0.02, 0]);
    expect(frame(maps, spot({ normalBias: 0.05 }), point())[0]!.invalidate).toBe(false);
    expect(maps.states[0]!.normalBias).toBe(0.05);
    // Its place is its forward row's (`VirtualShadows.firstForwardLight` + place); a light not given this frame has none.
    expect([maps.indexOf(3), maps.indexOf(8), maps.indexOf(99)]).toEqual([0, 1, -1]);
    frame(maps, point());
    expect([maps.indexOf(8), maps.indexOf(3)]).toEqual([0, -1]);
  });

  it("allocates nothing in a steady frame, nor when a light moves", async () => {
    const maps = new VsmLocalMaps();
    // As the renderer gives them: each light's fields written into the maps' pose, one moving every frame.
    const lights = [spot({ normalBias: 0.03 }), point(), spot({ id: 4, x: 9, normalBias: 0.1 }), spot({ id: 5 })];
    const run = () => {
      for (let i = 0; i < 200; i++) {
        maps.begin();
        lights[3]!.x = i * 0.01;
        for (let j = 0; j < lights.length; j++) give(maps, lights[j]!);
        maps.end();
        maps.indexOf(5);
      }
    };
    for (let i = 0; i < 20; i++) run();
    let found = await allocationsIn(/vsm\/(locals|pageMath)\.ts|locals\.test\.ts/, run);
    for (let i = 0; i < 4 && found.length; i++) {
      await new Promise((r) => setTimeout(r, 50));
      for (let j = 0; j < 5; j++) run();
      found = await allocationsIn(/vsm\/(locals|pageMath)\.ts|locals\.test\.ts/, run);
    }
    expect(JSON.stringify(found)).toBe("[]");
  });
});

describe("localScreenRect (ADR 0782 §2, §7)", () => {
  // A camera at the origin looking down +z, 90° vertical, square: ndc = (x / z, y / z); view depth = z; near 0.1.
  const VP = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, -0.1, 0];
  const out = new Float32Array(6);
  const rect = (cx: number, cy: number, cz: number, r: number, far = 100) =>
    localScreenRect(VP, [0, 0, 1, 0, 0.1, far], [0, cx, cy, cz, 0, 0, 0, 0, r], 1, out, 0) ? [...out].map((v) => Math.round(v * 1000) / 1000) : null;

  it("bounds a sphere in front of the view by its box's projection, with its depth range", () => {
    expect(rect(0, 0, 10, 1)).toEqual([-1 / 9, -1 / 9, 1 / 9, 1 / 9, 9, 11].map((v) => Math.round(v * 1000) / 1000));
    expect(rect(5, 0, 10, 1)).toEqual([4 / 11, -1 / 9, 6 / 9, 1 / 9, 9, 11].map((v) => Math.round(v * 1000) / 1000));
  });

  it("drops a sphere beside, behind or past the view, and gives one around the eye the whole view", () => {
    expect(rect(40, 0, 10, 1)).toBeNull(); // beside
    expect(rect(0, 0, -10, 1)).toBeNull(); // behind
    expect(rect(0, 0, 150, 10)).toBeNull(); // past far
    expect(rect(0, 0, 0.5, 2)).toEqual([-1, -1, 1, 1, 0, 2.5]); // the eye inside it
  });
});

describe("VsmViewLocals (ADR 0782 §7)", () => {
  // The camera above: at the origin looking down +z, 90°, near 0.1, far 100.
  const VP = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, -0.1, 0];
  const VIEW = [0, 0, 1, 0, 0.1, 100];
  const EYE = [0, 0, 0];

  function lights(list: [id: number, x: number, y: number, z: number, range: number][], into = new VsmLocalLights()): VsmLocalLights {
    into.clear();
    for (const [id, x, y, z, range] of list) {
      const i = into.add(id, "point");
      const p = i * LOCAL_POSE.WORDS;
      into.poses[p + LOCAL_POSE.X] = x;
      into.poses[p + LOCAL_POSE.Y] = y;
      into.poses[p + LOCAL_POSE.Z] = z;
      into.poses[p + LOCAL_POSE.RANGE] = range;
      into.softness[i] = id / 100;
      into.normalBias[i] = id / 1000;
    }
    return into;
  }
  const held = (v: VsmViewLocals) => v.slots.slice(0, v.slotCount).map((s) => s.light);

  it("slots the lights the view sees, nearest first, with their rectangles in depth texels, depth range, softness and bias", () => {
    const v = new VsmViewLocals();
    v.update(lights([[1, 0, 0, 20, 2], [2, 0, 0, -20, 2], [3, 0, 0, 10, 1]]), VP, VIEW, EYE);
    expect(held(v)).toEqual([3, 1]); // 2 is behind the camera
    v.texels(90, 90);
    const s = v.slots[0]!;
    // ndc ±1/9 of a 90-texel square: texels 40 … 50 both ways, widened to whole texels past float32's rounding.
    expect(Array.from(s.rect).map((t, i) => t - [40, 40, 50, 50][i]!)).toEqual([-1, -1, 1, 1]);
    expect([s.depthMin, s.depthMax, s.softness]).toEqual([9, 11, Math.fround(0.03)]);
    expect(s.normalBias).toBeCloseTo(0.003, 6);
    expect([v.slotOf(3), v.slotOf(1), v.slotOf(2)]).toEqual([0, 1, -1]);
  });

  it("hands the slot rule each light's shadowMethod: shadowMap first, traced never (ADR 0783 T21)", () => {
    const v = new VsmViewLocals(2);
    const all = lights([[1, 0, 0, 10, 1], [2, 0, 0, 20, 1], [3, 0, 0, 30, 1], [4, 0, 0, 5, 1]]);
    all.methods[2] = SLOT_METHOD.SHADOW_MAP; // light 3, the farthest
    all.methods[3] = SLOT_METHOD.TRACED; // light 4, the nearest
    v.update(all, VP, VIEW, EYE);
    expect(held(v).sort()).toEqual([1, 3]);
    // `add` starts every light auto again.
    const again = lights([[1, 0, 0, 10, 1], [2, 0, 0, 20, 1], [3, 0, 0, 30, 1], [4, 0, 0, 5, 1]], all);
    expect(Array.from(again.methods.subarray(0, 4))).toEqual([0, 0, 0, 0]);
  });

  it("gives a light the many-lights pass samples its slot with an empty rectangle: no pixel-range marking (ADR 0783 T22)", () => {
    const v = new VsmViewLocals();
    const all = lights([[1, 0, 0, 20, 2], [3, 0, 0, 10, 1]]);
    all.sampled[1] = 1; // light 3
    v.update(all, VP, VIEW, EYE);
    expect(held(v)).toEqual([3, 1]); // it keeps its slot (and so its maps)
    v.texels(90, 90);
    expect(Array.from(v.slots[0]!.rect)).toEqual([0, 0, 0, 0]);
    expect(v.slots[1]!.rect[2]! > v.slots[1]!.rect[0]!).toBe(true);
    // `add` starts every light unsampled again.
    expect(Array.from(lights([[1, 0, 0, 20, 2], [3, 0, 0, 10, 1]], all).sampled.subarray(0, 2))).toEqual([0, 0]);
  });

  it("puts a light above the view's centre in the upper rows, counted up from the texture's first (ADR 0810)", () => {
    // Babylon's WebGPU render targets store the image Y-flipped: the depth texture's row 0 is the bottom of the view.
    const v = new VsmViewLocals();
    v.update(lights([[1, 0, 5, 10, 1]]), VP, VIEW, EYE); // ndc y 4/11 … 6/9
    v.texels(99, 99);
    const r = v.slots[0]!.rect;
    expect([r[1], r[3]]).toEqual([Math.floor((0.5 + 4 / 22) * 99), Math.ceil((0.5 + 6 / 18) * 99)]);
  });

  it("keeps a light's slot while it stays a candidate; a freed slot below the last holds no light", () => {
    const v = new VsmViewLocals();
    v.update(lights([[1, 0, 0, 20, 2], [3, 0, 0, 10, 1]]), VP, VIEW, EYE);
    expect(held(v)).toEqual([3, 1]);
    v.update(lights([[1, 0, 0, 20, 2], [3, 0, 0, 30, 1]]), VP, VIEW, EYE); // 3 now farther than 1: both keep their slots
    expect(held(v)).toEqual([3, 1]);
    v.update(lights([[1, 0, 0, 20, 2]]), VP, VIEW, EYE);
    expect(held(v)).toEqual([-1, 1]);
    expect(v.slotOf(3)).toBe(-1);
  });

  it("gives 16 slots to the 16 nearest of more", () => {
    const v = new VsmViewLocals();
    const list: [number, number, number, number, number][] = [];
    for (let i = 0; i < 40; i++) list.push([100 + i, 0, 0, 5 + i, 1]);
    v.update(lights(list), VP, VIEW, EYE);
    expect(v.slotCount).toBe(16);
    expect(held(v).sort((a, b) => a - b)).toEqual(list.slice(0, 16).map((l) => l[0]));
  });

  it("allocates nothing in a steady frame", async () => {
    const v = new VsmViewLocals();
    const table = new VsmLocalLights();
    const list: [number, number, number, number, number][] = [];
    for (let i = 0; i < 24; i++) list.push([i, i - 12, 0, 8 + i, 2]);
    lights(list, table);
    const run = () => {
      for (let i = 0; i < 200; i++) {
        table.poses[LOCAL_POSE.X] = (i % 7) * 0.1;
        v.update(table, VP, VIEW, EYE);
        v.texels(1280, 720);
      }
    };
    for (let i = 0; i < 20; i++) run();
    let found = await allocationsIn(/vsm\/locals\.ts|virtualShadowRules\.ts|lightRules\.ts/, run);
    for (let i = 0; i < 4 && found.length; i++) {
      await new Promise((r) => setTimeout(r, 50));
      for (let j = 0; j < 5; j++) run();
      found = await allocationsIn(/vsm\/locals\.ts|virtualShadowRules\.ts|lightRules\.ts/, run);
    }
    expect(JSON.stringify(found)).toBe("[]");
  });
});

describe("local maps across a render origin rebase (ADR 0786 §3.2, T17)", () => {
  it("move with the space and keep their pages; the light given again a rounding away is the same light", () => {
    const maps = new VsmLocalMaps();
    const lamp = spot({ x: Math.fround(5900.3 - 5120), y: 4, z: 2 });
    const bulb = point({ x: Math.fround(4990.1 - 5120) });
    frame(maps, lamp, bulb);
    frame(maps, lamp, bulb);
    maps.rebase(1024, 0, 0);
    const moved = [spot({ x: Math.fround(5900.3 - 6144), y: 4, z: 2 }), point({ x: Math.fround(4990.1 - 6144) })];
    expect(frame(maps, ...moved)).toEqual([
      { id: 3, invalidate: false },
      { id: 8, invalidate: false },
    ]);
    // Its map is the new space's: the moved pose's clip.
    const want = new Float32Array(16);
    const pose = [5900.3 - 6144, 4, 2, 0, -1, 0, Math.PI / 3, 12];
    spotClip(pose, LOCAL_NEAR, want, 0);
    Array.from(maps.states[0]!.toClip).slice(0, 16).forEach((v, i) => expect(v).toBeCloseTo(want[i]!, 3));
    // The next frame a light that moved half a millimetre has moved.
    expect(frame(maps, spot({ x: Math.fround(5900.3 - 6144) + 5e-4, y: 4, z: 2 }), moved[1]!)[0]!.invalidate).toBe(true);
  });
});
