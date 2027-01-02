// Planar mirrors through the whole core frame (task D13c of milestone CM4): a World's mirrors on the null device, what
// their views show against the camera's own arithmetic and points followed one by one, and which are drawn in which frame.
// What the core makes of the views is `render-core/tests/planar.rs`', how a pixel reads them `render-shader/tests/planar.rs`'.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { World } from "../../../core/World";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { Assets, Camera, Engine, GameObject, Quaternion, SceneManager, Vector2, Vector3 } from "../../../index";
import { Environment, MeshRenderer, PlanarReflectionProbe } from "../../components";
import { defineRenderFeature } from "../../feature/host";
import { Graphics } from "../../Graphics";
import { _registerRenderFeature } from "../../renderFeatures";
import { renderSpace } from "../../renderOrigin";
import { PASS, PASS_KIND_GEOMETRY, PROBE, PROBE_FLAGS, PROBE_KIND_PLANAR, VIEW, VIEW_KIND_TEXTURE, VIEW_PARAMS } from "../abi";
import { CoreSurface } from "./CoreSurface";
import { registerRowWriter, type CoreFrameContext } from "./hooks";
import "./parts";

type V = readonly [number, number, number];

/** A mirrored view of a frame, as the core is given it, and the view of the camera it is of. */
interface Seen {
  readonly leader: number;
  readonly place: number;
  readonly keep: number;
  readonly camera: number;
  readonly size: readonly [number, number];
  readonly eye: V;
  readonly clip: readonly number[];
  readonly turn: readonly number[];
  readonly planes: readonly number[];
  readonly clear: readonly number[];
  readonly mask: number;
  readonly coarser: number;
  readonly far: number;
  /** The camera's view-projection. */
  readonly from: readonly number[];
}

let world: World, surface: CoreSurface, context: CoreFrameContext, tier = "";
const removers: (() => void)[] = [];
const files = new Map<string, unknown>();
/** The mirrored views of each frame drawn. */
const drawn: Seen[][] = [];
/** The kinds of the views and the passes the frame's cameras and mirrors take, for the rows never to be apart. */
let rowsOf: readonly [number, number] = [0, 0];

beforeEach(async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  // just enough DOM for a surface to be made in Node (as `probeRows.test.ts`)
  const canvas = { style: {}, tabIndex: 0, width: 300, height: 150, clientWidth: 800, clientHeight: 400, remove() {} };
  vi.stubGlobal("document", { createElement: () => canvas });
  vi.stubGlobal("ResizeObserver", class { observe(): void {} disconnect(): void {} });
  tier = Graphics.quality;
  files.clear();
  files.set("s.json", { format: "myco.scene@1", nodes: [] });
  Assets.clearSources();
  Assets.addSource({ has: (path) => files.has(path), get: (path) => files.get(path) });
  await Engine.create({ headless: true });
  await SceneManager.load("s.json");
  Graphics._apply("High");
  drawn.length = 0;
  removers.push(
    registerRowWriter(() => (c) => {
      context = c;
      let views = 0, passes = 0;
      return {
        sync() {},
        prepare(_, settings) {
          views = settings.viewCount;
          passes = settings.passCount;
        },
        write() {
          const view = c.host.table(VIEW), params = c.host.table(VIEW_PARAMS), pass = c.host.table(PASS), seen: Seen[] = [];
          rowsOf = [views, passes];
          for (let row = 0; row < passes; row++) {
            const v = pass.view[row]!;
            if (pass.kind[row] !== PASS_KIND_GEOMETRY || view.kind[v] !== VIEW_KIND_TEXTURE) continue;
            const numbers = (of: Float32Array | Float64Array, lanes: number, at = v): number[] => [...of.subarray(at * lanes, at * lanes + lanes)];
            let from = 0;
            while (view.kind[from] === VIEW_KIND_TEXTURE || params.owner[from] !== params.owner[v]) from++;
            seen.push({ leader: pass.targetSlot[row]!, place: pass.targetLayer[row]!, keep: pass.sourceLayer[row]!, camera: params.owner[v]!, size: [view.width[v]!, view.height[v]!], eye: numbers(params.eye, 3) as unknown as V, clip: numbers(view.viewProjection, 16), turn: numbers(view.viewMatrix, 16), planes: numbers(view.planes, 24), clear: numbers(view.clear, 4), mask: params.layerMask[v]!, coarser: params.levelOffset[v]!, far: view.far[v]!, from: numbers(view.viewProjection, 16, from) });
          }
          drawn.push(seen);
        },
      };
    }),
  );
  world = World.require();
  await makeSurface();
});

async function makeSurface(): Promise<void> {
  surface = new CoreSurface({ clientWidth: 800, clientHeight: 400, appendChild() {} } as unknown as HTMLElement, world.settings, "runtime", { device: "null" });
  expect(await surface.started).toBe(true);
}

afterEach(() => {
  surface.dispose();
  for (const remove of removers.splice(0)) remove();
  Graphics._apply(tier);
  Assets.clearSources();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Draws `count` frames, the reads between them landing; the mirrored views of each. */
async function draw(count: number): Promise<Seen[][]> {
  drawn.length = 0;
  for (let i = 0; i < count; i++) {
    surface.sync(world);
    surface.render(world);
    await new Promise((next) => setTimeout(next, 0));
  }
  return [...drawn];
}
/** The mirrored views of one frame. */
const frame = async (): Promise<Seen[]> => (await draw(1))[0]!;

const camera = (props: Record<string, unknown> = {}, at: V = [0, 2, -6], turn?: Quaternion): GameObject => {
  const node = GameObject.create("camera");
  node.transform!.position = new Vector3(...at);
  if (turn) node.transform!.rotation = turn;
  node.addBehavior(Camera, { projection: "perspective", ...props } as never);
  return node;
};
/** A turn by degrees about x, y and z. */
function turned(x: number, y: number, z: number): Quaternion {
  return Quaternion.euler((x * Math.PI) / 180, (y * Math.PI) / 180, (z * Math.PI) / 180);
}
/** Turned so that the mirror, which faces its node's +Z, faces up. */
const UP = turned(-90, 0, 0);
interface Made {
  readonly node: GameObject;
  readonly of: PlanarReflectionProbe;
}
const mirror = (props: Record<string, unknown> = {}, at: V = [0, 0, 0], turn = UP): Made => {
  const node = GameObject.create("mirror");
  node.transform!.position = new Vector3(...at);
  node.transform!.rotation = turn;
  return { node, of: node.addBehavior(PlanarReflectionProbe, { size: new Vector2(4, 4), ...props } as never) as PlanarReflectionProbe };
};
/** The live rows of the planar probes, in the order of their middles' x. */
const rows = (): number[] => {
  const { flags, kind, position } = context.host.table(PROBE), out: number[] = [];
  for (let row = 1; row < flags.length; row++) if (flags[row]! & PROBE_FLAGS.LIVE && kind[row] === PROBE_KIND_PLANAR) out.push(row);
  return out.sort((a, b) => position[a * 4]! - position[b * 4]!);
};
const warned = (of: string): number => vi.mocked(console.warn).mock.calls.filter((c) => String(c[0]).includes(of)).length;

const times = (m: readonly number[], [x, y, z]: V): number[] => [0, 1, 2, 3].map((r) => m[r]! * x + m[4 + r]! * y + m[8 + r]! * z + m[12 + r]!);
const inside = (planes: readonly number[], [x, y, z]: V): boolean => [0, 1, 2, 3, 4, 5].every((k) => planes[4 * k]! * x + planes[4 * k + 1]! * y + planes[4 * k + 2]! * z + planes[4 * k + 3]! >= 0);
/** Numbers spread over 0 to 1, the same every run. */
function spread(seed: number): () => number {
  let s = seed;
  return () => ((s = (s * 48271) % 2147483647) / 2147483647);
}

describe("what a mirrored view shows (task D13c)", () => {
  // A floor, a wall turned about two axes, and a camera that looks along its middle and one that does not.
  const CASES = [
    { name: "a floor", at: [0, 0, 0] as V, turn: UP, normal: [0, 1, 0] as V, eye: [0, 2, -6] as V, look: turned(15, 0, 0), props: {} },
    { name: "a wall on its side", at: [1, 1, 3] as V, turn: turned(20, 215, 0), normal: null, eye: [-1, 1.5, -4] as V, look: turned(-5, 20, 10), props: {} },
    { name: "an orthographic camera", at: [0, 0, 0] as V, turn: UP, normal: [0, 1, 0] as V, eye: [0, 4, -6] as V, look: turned(35, 10, 0), props: { projection: "orthographic", orthographicSize: 3 } },
  ];

  it.each(CASES)("is what the camera sees in it, cut at the mirror: $name", async ({ at, turn, normal, eye, look, props }) => {
    const offset = 0.05;
    camera({ near: 0.2, far: 60, ...props }, eye, look);
    mirror({ clipOffset: offset, size: new Vector2(30, 30) }, at, turn);
    const [seen] = await frame();
    const ahead = Quaternion.rotate(turn, [0, 0, 1]), n: V = [ahead.x, ahead.y, ahead.z];
    if (normal) for (let k = 0; k < 3; k++) expect(n[k]).toBeCloseTo(normal[k]!, 6);
    const over = (p: V): number => n[0] * (p[0] - at[0]) + n[1] * (p[1] - at[1]) + n[2] * (p[2] - at[2]);
    const mirrored = (p: V): V => [0, 1, 2].map((k) => p[k]! - 2 * over(p) * n[k]!) as unknown as V;
    for (let k = 0; k < 3; k++) expect(seen!.eye[k]).toBeCloseTo(mirrored(eye)[k]!, 4);

    const next = spread(7);
    const counts = { kept: 0, cut: 0, beside: 0 };
    for (let i = 0; i < 4000; i++) {
      const p: V = [next() * 40 - 20, next() * 40 - 20, next() * 40 - 20], h = over(p);
      const there = times(seen!.clip, p), direct = times(seen!.from, mirrored(p));
      // the camera sees the point where the mirror shows it; the picture is turned left for right
      expect(there[3]).toBeCloseTo(direct[3]!, 3);
      expect(there[0]).toBeCloseTo(-direct[0]!, 3);
      expect(there[1]).toBeCloseTo(direct[1]!, 3);
      if (direct[3]! < 0.2 || Math.abs(h + offset) < 1e-3) continue;
      // the oblique near plane: depth 0 on the mirror, lowered; more on the side that is reflected, less behind it
      expect(there[2]! > 0, `${p.join()} is ${h} over the mirror`).toBe(h > -offset);
      const onPicture = Math.abs(direct[0]!) < direct[3]! && Math.abs(direct[1]!) < direct[3]!;
      if (!onPicture) {
        counts.beside++;
        continue;
      }
      // what is on the picture and in front of the camera's far plane is not cut by the slanted one
      if (h > -offset && direct[2]! < direct[3]!) {
        expect(there[2]! <= there[3]! * (1 + 1e-5), p.join()).toBe(true);
        counts.kept++;
      } else counts.cut++;
      // and the culling keeps what reaches over the mirror
      expect(inside(seen!.planes, p), p.join()).toBe(h > 1e-3 && direct[2]! < direct[3]!);
    }
    expect(Math.min(counts.kept, counts.cut, counts.beside)).toBeGreaterThan(20);
    // a point on the lowered plane has depth 0
    const foot = mirrored(eye).map((c, k) => (c + eye[k]!) / 2 - offset * n[k]!) as unknown as V;
    expect(times(seen!.clip, foot)[2]).toBeCloseTo(0, 4);
  });

  it("turns as a camera does, so that a front face stays one", async () => {
    camera({}, [0, 2, -6], turned(15, 5, 0));
    mirror();
    const [seen] = await frame(), m = seen!.turn;
    const det = m[0]! * (m[5]! * m[10]! - m[9]! * m[6]!) - m[4]! * (m[1]! * m[10]! - m[9]! * m[2]!) + m[8]! * (m[1]! * m[6]! - m[5]! * m[2]!);
    expect(det).toBeCloseTo(1, 5);
    // a triangle that faces the mirrored eye goes round the same way as one before the camera does
    const round = (clip: readonly number[], corners: readonly V[]): number => {
      const [a, b, c] = corners.map((p) => times(clip, p)).map((p) => [p[0]! / p[3]!, p[1]! / p[3]!]) as [number[], number[], number[]];
      return (b[0]! - a[0]!) * (c[1]! - a[1]!) - (b[1]! - a[1]!) * (c[0]! - a[0]!);
    };
    // seen from above by the camera, and one seen from below in the mirror
    const top: V[] = [[-1, 1, 0], [0, 1, 1], [1, 1, 0]], bottom: V[] = [[1, 1, 0], [0, 1, 1], [-1, 1, 0]];
    expect(Math.sign(round(seen!.clip, bottom))).toBe(Math.sign(round(seen!.from, top)));
  });

  it("is of the tier's share of the camera's size, a level coarser, on both's layers, to its own far plane", async () => {
    camera({ cullingMask: 0b110, far: 80 });
    const { of } = mirror({ cullingMask: -1 & ~0b10 });
    const [seen] = await frame();
    expect([seen!.size, seen!.coarser, seen!.mask, seen!.far, seen!.keep]).toEqual([[400, 200], 1, 0b100, 80, 0]);
    of.resolution = "quarter";
    of.far = 20;
    const [next] = await frame();
    expect([next!.size, next!.far]).toEqual([[200, 100], 20]);
    of.resolution = "tier";
    Graphics._apply("Medium");
    expect((await frame())[0]!.size).toEqual([200, 100]);
    Graphics._apply("Low");
    expect([await frame(), rows()]).toEqual([[], []]);
  });

  it("has the camera's background behind the World, or nothing where the environment is", async () => {
    camera({ backgroundColor: { r: 0.25, g: 0.5, b: 0.75, a: 1 } });
    mirror();
    expect((await frame())[0]!.clear).toEqual([0.25, 0.5, 0.75, 1]);
    // a plain Radiance file of one colour
    const text = new TextEncoder().encode("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 4 +X 8\n");
    files.set("sky.hdr", URL.createObjectURL(new Blob([text, new Uint8Array(128).fill(128)])));
    GameObject.create("environment").addBehavior(Environment, { map: "sky.hdr", skybox: true } as never);
    let clear: readonly number[] = [];
    for (let i = 0; i < 100 && clear[3] !== 0; i++) clear = (await frame())[0]!.clear;
    expect(clear).toEqual([0, 0, 0, 0]);
  });

  it("stays where it is when the render origin moves", async () => {
    camera({}, [12, 2, -6]);
    mirror({}, [12, 0, 0]);
    const [before] = await frame();
    renderSpace(world).moveTo(3072, 0, 0);
    // (the eighth frame from it: its picture is moved within its pixels as that one's was)
    const after = (await draw(8))[7]![0];
    expect([after!.eye[0], context.host.table(PROBE).position[rows()[0]! * 4]]).toEqual([12 - 3072, 12 - 3072]);
    for (const p of [[11, 1, 0], [13, 3, 4]] as V[]) {
      const [a, b] = [times(before!.clip, p), times(after!.clip, [p[0] - 3072, p[1], p[2]])];
      for (let k = 0; k < 4; k++) expect(b[k]).toBeCloseTo(a[k]!, 2);
    }
  });
});

describe("the mirrors' rows (task D13c)", () => {
  it("say what the core reads of a mirror, and are written when that changes", async () => {
    camera();
    const { node, of } = mirror({ size: new Vector2(6, 2), influenceDepth: 0.75, intensity: 1.5, maxRoughness: 0.25 }, [1, 0, 2]);
    node.transform!.scale = new Vector3(5, 5, 5);
    await frame();
    const [row] = rows() as [number], t = (): (readonly number[])[] => {
      const p = context.host.table(PROBE);
      return [[...p.position.subarray(row * 4, row * 4 + 4)], [...p.extent.subarray(row * 4, row * 4 + 4)], [p.blendDistance[row]!, p.intensity[row]!, p.captureSlot[row]!]];
    };
    // (its size is in metres, whatever its node's scale)
    expect(t()).toEqual([[1, 0, 2, 0.25], [3, 1, 0, 1], [0.75, 1.5, row + 1]]);
    const written = vi.spyOn(context.host.meshes, "markWritten");
    await draw(3);
    expect(written.mock.calls.filter(([table]) => table === PROBE)).toEqual([]);
    of.roughReflections = false;
    await frame();
    expect(t()[1]).toEqual([3, 1, 0, 0]);
  });

  it("name one picture for the mirrors of one plane, and another for one whose view is another", async () => {
    camera();
    mirror({}, [-3, 0, 0]);
    mirror({}, [0, 0, 1]);
    const apart = mirror({}, [3, 0, 0]);
    expect(await frame()).toHaveLength(1);
    const [a, b, c] = rows() as [number, number, number], names = (): number[] => [a, b, c].map((row) => context.host.table(PROBE).captureSlot[row]!);
    expect(names()).toEqual([a + 1, a + 1, a + 1]);
    for (const [key, value] of [["far", 30], ["cullingMask", 1], ["clipOffset", 0.1], ["resolution", "full"], ["refresh", "onDemand"]] as const) {
      const before = apart.of[key];
      (apart.of as unknown as Record<string, unknown>)[key] = value;
      expect(await frame(), key).toHaveLength(2);
      expect(names(), key).toEqual([a + 1, a + 1, c + 1]);
      (apart.of as unknown as Record<string, unknown>)[key] = before;
    }
    apart.node.transform!.position = new Vector3(3, 0.01, 0);
    expect(await frame()).toHaveLength(2);
    apart.node.transform!.position = new Vector3(3, 0, 0);
    apart.node.transform!.rotation = turned(-89, 0, 0);
    expect(await frame()).toHaveLength(2);
  });

  it("go with their mirror, and the views' rows follow the cameras'", async () => {
    camera();
    const { node, of } = mirror();
    expect([(await frame()).length, rowsOf]).toEqual([1, [2, 2]]);
    of.enabled = false;
    expect([await frame(), rows(), rowsOf]).toEqual([[], [], [1, 1]]);
    of.enabled = true;
    expect([(await frame()).length, rows().length]).toEqual([1, 1]);
    of.size = new Vector2(0, 4);
    expect([await frame(), rows()]).toEqual([[], []]);
    of.size = new Vector2(4, 4);
    GameObject.destroy(node);
    world.applyDestroys();
    expect([await frame(), rows()]).toEqual([[], []]);
  });
});

/** A mirror over the floor, `height` up, so that each lies in a plane of its own; the larger the more is seen of it. */
const plate = (height: number, side: number, props: Record<string, unknown> = {}, x = 0): Made => mirror({ size: new Vector2(side, side), ...props }, [x, height, 0]);

describe("which mirrors a frame draws (task D13c)", () => {
  it("draws the most seen first, the tier's number of them, every frame", async () => {
    camera();
    const small = plate(0.1, 1), large = plate(0.2, 3), middle = plate(0.3, 2);
    const behind = mirror({ size: new Vector2(50, 50) }, [0, 0.4, 0], turned(90, 0, 0)), away = plate(0.5, 9, {}, 500);
    const all = await draw(6), of = context.host.table(PROBE).owner;
    for (const seen of all) expect(seen.map((s) => of[s.leader])).toEqual([large.node.entity, middle.node.entity]);
    expect(all.flat().every((s) => s.keep === 0)).toBe(true);
    expect([small, behind, away].every((m) => m.of.isActiveAndEnabled)).toBe(true);
    // one near the camera, partly beside it and behind, is as large as what of it is on the screen
    const under = mirror({ size: new Vector2(100, 1.2) }, [0, 0, -5.6]);
    small.node.transform!.position = new Vector3(0, 1.5, -4);
    expect((await frame()).map((s) => of[s.leader])).not.toContain(under.node.entity);
  });

  it("on the tier with more than two, draws two every frame and the others in turns, none read past a frame", async () => {
    Graphics._apply("Ultra");
    camera();
    for (let i = 0; i < 5; i++) plate(0.1 * (i + 1), 4 - 0.5 * i);
    await draw(4);
    const all = await draw(8), leaders = new Set(all.flat().map((s) => s.leader));
    expect([leaders.size, all.map((seen) => seen.length)]).toEqual([4, Array(8).fill(3)]);
    const [a, b] = all[0]!.map((s) => s.leader).filter((of) => all.every((seen) => seen.some((s) => s.leader === of)));
    expect(b).toBeDefined();
    for (const of of leaders) {
      const at = all.flatMap((seen, i) => (seen.some((s) => s.leader === of) ? [i] : []));
      expect(at.slice(1).map((i, k) => i - at[k]!), `${of}`).toEqual(Array(at.length - 1).fill(of === a || of === b ? 1 : 2));
    }
    expect(all.flat().every((s) => s.keep === 1)).toBe(true);
  });

  it("shares four views a frame between two cameras' eight mirrors, each camera's own, and a third's have none", async () => {
    Graphics._apply("Ultra");
    const left = { viewportSize: new Vector2(0.5, 1) }, right = { ...left, viewportPosition: new Vector2(0.5, 0) };
    camera(left);
    camera(right, [0.5, 2, -6]);
    for (let i = 0; i < 4; i++) plate(0.1 * (i + 1), 4 - 0.5 * i);
    await draw(4);
    const all = await draw(8);
    expect(all.map((seen) => seen.length)).toEqual(Array(8).fill(4));
    // each picture in its own place, drawn at the latest two frames after
    const at = new Map<string, number[]>();
    all.forEach((seen, i) => seen.forEach((s) => at.set(`${s.camera} ${s.leader} ${s.place}`, [...(at.get(`${s.camera} ${s.leader} ${s.place}`) ?? []), i])));
    expect([at.size, new Set([...at.keys()].map((key) => key.split(" ")[2])).size]).toEqual([8, 8]);
    for (const [key, of] of at) expect(of, key).toHaveLength(4);
    expect(warned("mirrors")).toBe(0);
    camera({ viewportSize: new Vector2(0.2, 0.2), depth: 1, fieldOfView: 100 });
    const more = await draw(8);
    expect(Math.max(...more.map((seen) => seen.length))).toBe(4);
    expect(new Set(more.flat().map((s) => `${s.camera} ${s.leader}`)).size).toBe(8);
    expect(warned("keeps 8 mirrors' pictures")).toBe(1);
  });

  it("draws fewer where cameras lie over one another, always the same ones, and says so", async () => {
    camera();
    for (let i = 0; i < 3; i++) camera({ depth: 1 + i, viewportSize: new Vector2(0.5, 0.5) });
    plate(0.1, 4);
    plate(0.2, 2);
    const all = await draw(6);
    // four cameras' two each, and three of the core's six sets are the cameras', one a probe's face's
    expect(all.map((seen) => seen.map((s) => `${s.camera} ${s.leader}`).join())).toEqual(Array(6).fill(all[0]!.map((s) => `${s.camera} ${s.leader}`).join()));
    expect([all[0]!.length, warned("draws 4 mirrors a frame at most")]).toEqual([2, 1]);
  });

  it("keeps one place for the mirrors that keep their picture, in turn", async () => {
    Graphics._apply("Ultra");
    camera();
    plate(0.1, 4);
    const kept = [0, 1].map((i) => plate(0.2 + 0.1 * i, 2, { refresh: "onDemand" }));
    await draw(30);
    const quiet = await draw(5);
    expect(quiet.map((seen) => seen.length)).toEqual(Array(5).fill(1));
    for (const { of } of kept) of.capture();
    const asked = await draw(5), of = context.host.table(PROBE).owner;
    const once = asked.flat().filter((s) => s.keep === 0xffff);
    expect(once.map((s) => of[s.leader]).sort()).toEqual(kept.map((m) => m.node.entity).sort());
  });
});

describe("a mirror that keeps its picture (task D13c)", () => {
  const settle = async (): Promise<void> => {
    for (let i = 0; i < 60; i++) if ((await draw(3)).every((seen) => seen.length === 0)) return;
    throw new Error("it is drawn on and on");
  };

  it("is drawn until the World is there, then when it turns on, is asked or its camera's size changes", async () => {
    let there = false;
    surface.dispose();
    removers.push(_registerRenderFeature({ spec: { name: "content", phase: "content", types: [], lazy: false }, load: async () => defineRenderFeature(() => ({ sync() {}, release() {}, releaseWorld() {}, dispose() {}, loaded: () => there })) } as never));
    await makeSurface();
    const eye = camera();
    GameObject.create("box").addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
    const { of } = plate(0, 4, { refresh: "onEnable" });
    const all = await draw(30);
    expect(all.map((seen) => seen.map((s) => s.keep))).toEqual(Array(30).fill([0xffff]));
    there = true;
    await settle();
    of.enabled = false;
    await draw(2);
    of.enabled = true;
    expect(await frame()).toHaveLength(1);
    await settle();
    // the camera moves: the picture is the one that was taken
    eye.transform!.position = new Vector3(0, 3, -6);
    expect((await draw(3)).flat()).toEqual([]);
    of.capture();
    expect(await frame()).toHaveLength(1);
    await settle();
    of.resolution = "quarter";
    expect((await frame())[0]!.size).toEqual([200, 100]);
    await settle();
    context.host.attachNullDevice();
    expect((await draw(3)).flat().length).toBeGreaterThan(0);
    await settle();
    // the camera is off for a while: the core lets go of what is its own
    (eye.getComponent(Camera) as Camera).enabled = false;
    await draw(2);
    (eye.getComponent(Camera) as Camera).enabled = true;
    expect(await frame()).toHaveLength(1);
  });

  it("has a load wait until it is as it is kept", async () => {
    camera();
    GameObject.create("box").addBehavior(MeshRenderer, { mesh: "builtin:cube" } as never);
    const { of } = plate(0, 4, { refresh: "onDemand" });
    let ready = false;
    surface.sync(world);
    surface.render(world);
    void surface.loadReadiness(world, () => {}, Date.now() + 20_000).then(() => (ready = true));
    // asked for again and again, it is never the one that is kept
    for (let i = 0; i < 100; i++) {
      of.capture();
      await frame();
    }
    expect(ready).toBe(false);
    for (let i = 0; !ready && i < 500; i++) await frame();
    expect(ready).toBe(true);
    expect((await draw(5)).flat()).toEqual([]);
  });
});

it("allocates nothing a frame, whichever way its mirrors are drawn", async () => {
  Graphics._apply("Ultra");
  camera({ viewportSize: new Vector2(0.5, 1) });
  camera({ viewportSize: new Vector2(0.5, 1), viewportPosition: new Vector2(0.5, 0) });
  for (let i = 0; i < 4; i++) plate(0.1 * (i + 1), 4 - 0.5 * i, i === 3 ? { refresh: "onEnable" } : {});
  await draw(60);
  const sampled = await steadyAllocations(/planarRows\.ts/, () => {
    surface.sync(world);
    surface.render(world);
  }, { tries: 40 });
  expect(sampled).toEqual([]);
}, 120_000); // (as `probeRows.test.ts`: its time is the machine's load)
