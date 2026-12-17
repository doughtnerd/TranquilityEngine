// ADR 0782 §1, §2, §7 (wave 4, T23): shadowed local lights' map states from their poses (a map made again, and its pages
// invalidated, only when the light moved or changed; nothing allocated in a steady frame), and a light's sphere as a
// view sees it (the slot rule's candidates and marking's tile rectangles).
import { describe, expect, it } from "vitest";
import { allocationsIn } from "../../tests/allocationProfile";
import { LOCAL_MAX_RANGE, localScreenRect, VsmLocalMaps } from "./locals";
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
}
const spot = (over: Partial<Pose> = {}): Pose => ({ id: 3, kind: "spot", x: 1, y: 4, z: 2, dx: 0, dy: -1, dz: 0, angle: Math.PI / 3, range: 12, ...over });
const point = (over: Partial<Pose> = {}): Pose => ({ id: 8, kind: "point", x: -2, y: 1, z: 5, dx: 0, dy: 0, dz: 0, angle: 0, range: 6, ...over });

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

  it("allocates nothing in a steady frame, nor when a light moves", async () => {
    const maps = new VsmLocalMaps();
    // As the renderer gives them: each light's fields written into the maps' pose, one moving every frame.
    const lights = [spot(), point(), spot({ id: 4, x: 9 }), spot({ id: 5 })];
    const run = () => {
      for (let i = 0; i < 200; i++) {
        maps.begin();
        lights[3]!.x = i * 0.01;
        for (let j = 0; j < lights.length; j++) give(maps, lights[j]!);
        maps.end();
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
    localScreenRect(VP, [0, 0, 1, 0, 0.1, far], [cx, cy, cz, r], out) ? [...out].map((v) => Math.round(v * 1000) / 1000) : null;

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
