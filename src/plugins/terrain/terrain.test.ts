// The Terrain plugin through the engine (ADR 0689 §2): a terrain asset loaded by its World service, `heightAt` and
// `normalAt` on a moved node, and a TerrainCollider built from it by the physics plugin (Rapier) that rays and bodies meet.
import { describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, Physics, Quaternion, RigidBody, SceneManager, SphereCollider, Terrain, TerrainCollider, Vector3, WindZone } from "../../myco";
import type { DetailFrame, TerrainDetailKind } from "./runtime/detailField";
import { sculpt } from "./runtime/brushes";
import { HEIGHT_MAX } from "./runtime/heightmap";
import { encodePng } from "../../engine/core/png";
import { whenTerrainLoaded } from "./runtime/terrainLoading";
import { TerrainRenderer, type TerrainDrawingPort, type TerrainRenderHost } from "./runtime/terrainRenderer";

const N = 33;
/** Height (0–1) at grid sample (i, j): rises along x and twice as fast along z, so a swapped grid shows. */
const h01 = (i: number, j: number) => (i + 2 * j) / (3 * (N - 1));

async function heightmapUrl(): Promise<string> {
  const data = new Uint16Array(N * N);
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) data[j * N + i] = Math.round(h01(i, j) * HEIGHT_MAX);
  const png = await encodePng({ width: N, height: N, channels: 1, depth: 16, data });
  return `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
}

async function setup(file = "ground", layers: unknown[] = [{}]) {
  Assets.clearSources();
  Assets.addSource(
    Assets.fromObject({
      "s.json": { format: "myco.scene@1", settings: { physics: "3d" }, nodes: [] },
      [`terrain/${file}.terrain.json`]: { format: "myco.terrain@1", size: [64, 64], height: 30, heightmap: `asset:terrain/${file}.png`, splat: [], layers },
      [`terrain/${file}.png`]: await heightmapUrl(),
    }),
  );
  const engine = await Engine.create({ headless: true, project: { physics: { gravity: [0, -10] as [number, number] } } });
  await SceneManager.load("s.json");
  const node = GameObject.create("ground");
  node.transform!.position.set(10, 5, -20);
  const terrain = node.addBehavior(Terrain, { terrain: `asset:terrain/${file}.terrain.json` });
  for (let i = 0; i < 50 && !terrain.loaded; i++) {
    await new Promise((r) => setTimeout(r, 5));
    engine.step(1 / 60);
  }
  return { engine, node, terrain };
}

/** The expected world height at local (lx, lz) on the node at (10, 5, −20): bilinear is exact on a plane. */
const expected = (lx: number, lz: number) => 5 + 30 * h01((lx / 64) * (N - 1), (lz / 64) * (N - 1));

/** A drawing port that records what the renderer hands it. */
function fakeHost() {
  const calls: string[] = [];
  const lightmaps: string[] = [];
  const disposed: string[] = [];
  const host: TerrainRenderHost = {
    create: (name) => {
      const port: TerrainDrawingPort = {
        setShape: () => {},
        setHeights: (res, _d, z0, z1) => void calls.push(z0 === undefined ? `heights ${res}` : `heights ${res} rows ${z0}-${z1}`),
        setSplat: (res, maps) => void calls.push(`splat ${res}x${maps.length}`),
        setLayers: (layers) => void calls.push(`layers ${layers.length}`),
        setMatrix: () => {},
        setLightmap: (slot) => void lightmaps.push(slot ? `${slot.atlas.index} ${Array.from(slot.scaleOffset).join(",")}` : "none"),
        setPatches: (p) => void calls.push(`patches ${p.count}`),
        setVisible: (v) => void calls.push(`visible ${v}`),
        setCastShadows: () => {},
        casters: () => {},
        loaded: () => true,
        dispose: () => void disposed.push(name),
      };
      return port;
    },
    createDetails: () => ({ setKinds: () => {}, setChunk: () => {}, setMatrix: () => {}, setFrame: () => {}, setVisible: () => {}, casters: () => {}, dispose: () => {} }),
    view: (_ctx, out) => {
      out.eye.set([20, 40, -10]);
      out.fovY = 1;
      out.heightPx = 720;
      out.orthographic = false;
      return true;
    },
  };
  return { host, calls, disposed, lightmaps };
}

describe("Terrain drawing, renderer-neutral (ADR 0689 §2)", () => {
  it("uploads once, then only what changed, and lets go of removed terrains", async () => {
    const { engine, node, terrain } = await setup("edited"); // its own asset: the dab below edits the loaded heights
    const { host, calls, disposed } = fakeHost();
    const renderer = new TerrainRenderer(host);
    renderer.sync(engine.world);
    expect(calls).toEqual(["heights 33", "layers 1", "splat 33x1", "patches 1", "visible true"]);
    expect(renderer.diagnostics()).toEqual({ terrains: 1, patches: 1, balanced: 0, details: { cells: 0, instances: 0, chunks: 0 } });
    expect(renderer.loaded()).toBe(true);
    expect([...renderer.drawn()].map((d) => d.component)).toEqual([terrain]);
    calls.length = 0;
    renderer.sync(engine.world);
    expect(calls).toEqual(["patches 1", "visible true"]);
    // A brush dab: only its rows go up.
    const data = await whenTerrainLoaded("terrain/edited.terrain.json");
    const rect = sculpt(data.heights, "raise", 10, 12, { radius: 2, strength: 1, falloff: 0.5 });
    data.heightsChanged(rect);
    calls.length = 0;
    renderer.sync(engine.world);
    expect(calls[0]).toBe(`heights 33 rows ${rect!.z0}-${rect!.z1}`);
    GameObject.destroy(node);
    engine.step(1 / 60);
    renderer.sync(engine.world);
    expect(disposed).toEqual(["ground"]);
  });

  it("draws a terrain with its scene's baked lightmap, by its node's key, while it receives GI from lightmaps (ADR 0808)", async () => {
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "scenes/bay.scene.json": { format: "myco.scene@5", nodes: [{ id: "land", name: "land", components: [{ type: "engine.Transform", data: {} }, { type: "engine.Terrain", data: { terrain: "asset:terrain/flat.terrain.json" } }] }] },
        "terrain/flat.terrain.json": { format: "myco.terrain@1", size: [64, 64], height: 10, heightmap: "", splat: [], layers: [{}] },
        "scenes/bay.lightmaps/lightmaps.json": { format: "myco.lightmaps@1", settings: {}, inputHash: "0123456789abcdef", atlases: [{ width: 64, height: 64, light: "light-0.png" }], renderers: { land: { atlas: 0, scaleOffset: [0.5, 0.5, 0.25, 0] } } },
        "scenes/bay.lightmaps/light-0.png": "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
      }),
    );
    const engine = await Engine.create({ headless: true });
    await SceneManager.load("scenes/bay.scene.json");
    const terrain = engine.world._componentsOfType(Terrain)[0]!;
    for (let i = 0; i < 50 && !terrain.loaded; i++) {
      await new Promise((r) => setTimeout(r, 5));
      engine.step(1 / 60);
    }
    const { host, lightmaps } = fakeHost();
    const renderer = new TerrainRenderer(host);
    renderer.sync(engine.world);
    expect(lightmaps).toEqual(["0 0.5,0.5,0.25,0"]);
    terrain.receiveGI = "lightProbes";
    renderer.sync(engine.world);
    expect(lightmaps.at(-1)).toBe("none");
    engine.dispose();
  });

  it("grows its layers' details near the main view, swayed by the strongest WindZone in the terrain's space (ADR 0761)", async () => {
    const { engine } = await setup("grassy", [{ details: [{ density: 1, distance: 40, colors: ["#ffffff", "#808080"] }] }]);
    const kinds: TerrainDetailKind[][] = [];
    const frames: DetailFrame[] = [];
    let chunks = 0;
    const { host } = fakeHost();
    host.createDetails = () => ({
      setKinds: (k) => void kinds.push([...k]),
      setChunk: (_c, _k, count) => void (chunks += count > 0 ? 1 : 0),
      setMatrix: () => {},
      setFrame: (f) => void frames.push({ ...f }),
      setVisible: () => {},
      casters: () => {},
      dispose: () => {},
    });
    const calm = GameObject.create("calm");
    calm.addBehavior(WindZone, { strength: 1 });
    const gale = GameObject.create("gale");
    gale.addBehavior(WindZone, { strength: 8, turbulence: 0.25 });
    // Blowing along world +x (its forward, +z, turned a quarter about y).
    gale.transform!.rotation = Quaternion.rotateY(Math.PI / 2);
    engine.step(1 / 60);
    const renderer = new TerrainRenderer(host);
    for (let i = 0; i < 20; i++) renderer.sync(engine.world);
    expect(kinds.length).toBe(1);
    expect(kinds[0]!.map((k) => k.mesh)).toEqual(["builtin:grass"]);
    expect(kinds[0]![0]!.distance).toBe(40);
    expect(kinds[0]![0]!.dry[0]).toBeCloseTo(0.2158, 3); // #80 in linear
    expect(chunks).toBeGreaterThan(0);
    expect(renderer.diagnostics().details.instances).toBeGreaterThan(0);
    const f = frames.at(-1)!;
    expect(f.windStrength).toBe(8);
    expect(f.windTurbulence).toBe(0.25);
    expect(f.windX).toBeCloseTo(1, 4);
    expect(f.windZ).toBeCloseTo(0, 4);
    // The camera in world space, as it is (the shader turns it into each terrain's space).
    expect([f.eyeX, f.eyeY, f.eyeZ]).toEqual([20, 40, -10]);
  });

  it("holds the first frame while a Terrain's asset loads", async () => {
    const { engine } = await setup();
    GameObject.create("later").addBehavior(Terrain, { terrain: "asset:terrain/missing.terrain.json" });
    const renderer = new TerrainRenderer(fakeHost().host);
    renderer.sync(engine.world);
    expect(renderer.loaded()).toBe(false);
  });
});

describe("Terrain tiles in the renderer (ADR 0786 §1.9)", () => {
  it("matches a tile's patch levels to its neighbour's along their shared edge", async () => {
    const R = 129; // 4 × 4 patches a side
    const bumps = new Uint16Array(R * R);
    for (let j = 0; j < R; j++) for (let i = 0; i < R; i++) bumps[j * R + i] = Math.round((0.5 + 0.5 * Math.sin(i * 0.4) * Math.cos(j * 0.3)) * HEIGHT_MAX);
    const png = async (data: Uint16Array) => `data:image/png;base64,${Buffer.from(await encodePng({ width: R, height: R, channels: 1, depth: 16, data })).toString("base64")}`;
    Assets.clearSources();
    Assets.addSource(
      Assets.fromObject({
        "s.json": { format: "myco.scene@1", nodes: [] },
        "terrain/a.terrain.json": { format: "myco.terrain@1", size: [128, 128], height: 60, heightmap: "asset:terrain/a.png", splat: [], layers: [{}] },
        "terrain/a.png": await png(bumps),
        "terrain/b.terrain.json": { format: "myco.terrain@1", size: [128, 128], height: 60, heightmap: "asset:terrain/b.png", splat: [], layers: [{}] },
        "terrain/b.png": await png(new Uint16Array(R * R)),
      }),
    );
    const engine = await Engine.create({ headless: true });
    await SceneManager.load("s.json");
    const place = (name: string, x: number, tile: number[]) => {
      const node = GameObject.create(name);
      node.transform!.position.set(x, 0, 0);
      return node.addBehavior(Terrain, { terrain: `asset:terrain/${name}.terrain.json`, tile });
    };
    const ta = place("a", 0, [0, 0]), tb = place("b", 128, [1, 0]);
    for (let i = 0; i < 50 && !(ta.loaded && tb.loaded); i++) {
      await new Promise((r) => setTimeout(r, 5));
      engine.step(1 / 60);
    }
    const run = async (tiles: boolean) => {
      ta.tile = tiles ? [0, 0] : [];
      tb.tile = tiles ? [1, 0] : [];
      const { host } = fakeHost();
      const selections = new Map<string, { count: number; level: ArrayLike<number>; ix: ArrayLike<number>; iz: ArrayLike<number> }>();
      const create = host.create;
      host.create = (name) => ({ ...create(name), setPatches: (p) => void selections.set(name, p) });
      // The eye low over the shared edge, on the bumpy tile's side.
      host.view = (_ctx, out) => {
        out.eye.set([124, 8, 64]);
        out.fovY = 1;
        out.heightPx = 1080;
        out.orthographic = false;
        return true;
      };
      new TerrainRenderer(host).sync(engine.world);
      const side = 4;
      const grid = (name: string) => {
        const p = selections.get(name)!, out = new Uint8Array(side * side);
        for (let k = 0; k < p.count; k++) {
          const cs = side >> p.level[k]!;
          for (let z = p.iz[k]! * cs; z < (p.iz[k]! + 1) * cs; z++) for (let x = p.ix[k]! * cs; x < (p.ix[k]! + 1) * cs; x++) out[z * side + x] = p.level[k]!;
        }
        return out;
      };
      const a = grid("a"), b = grid("b");
      let worst = 0;
      for (let k = 0; k < side; k++) worst = Math.max(worst, Math.abs(a[k * side + side - 1]! - b[k * side]!));
      return worst;
    };
    expect(await run(false)).toBeGreaterThan(1); // two lone terrains crack at the edge
    expect(await run(true)).toBeLessThanOrEqual(1);
  });
});

describe("Terrain (ADR 0689 §2)", () => {
  it("loads its asset and answers heightAt and normalAt in world space", async () => {
    const { terrain } = await setup();
    expect(terrain.loaded).toBe(true);
    expect(terrain.size).toEqual({ x: 64, z: 64 });
    expect(terrain.heightAt(10 + 16, -20 + 40)).toBeCloseTo(expected(16, 40), 2);
    expect(terrain.heightAt(10, -20)).toBeCloseTo(5, 3);
    const n = terrain.normalAt(30, 0, new Vector3());
    // The surface rises 30/(3·64) per metre along x and twice that along z.
    const gx = 30 / 192, gz = 60 / 192, len = Math.hypot(gx, 1, gz);
    expect(n.x).toBeCloseTo(-gx / len, 3);
    expect(n.y).toBeCloseTo(1 / len, 3);
    expect(n.z).toBeCloseTo(-gz / len, 3);
  });

  it("is NaN before it has an asset", async () => {
    await setup();
    const t = GameObject.create("empty").addBehavior(Terrain);
    expect(t.heightAt(0, 0)).toBeNaN();
  });

  it("gives a TerrainCollider its heights: rays hit the surface and bodies rest on it", async () => {
    const { engine, node } = await setup();
    node.addBehavior(TerrainCollider);
    engine.step(1 / 60);
    for (const [lx, lz] of [[8, 48], [50, 6], [32, 32]] as const) {
      const hit = Physics.raycast({ x: 10 + lx, y: 100, z: -20 + lz }, { x: 0, y: -1, z: 0 });
      expect(hit?.collider.node.name).toBe("ground");
      expect(100 - hit!.distance).toBeCloseTo(expected(lx, lz), 2);
    }
    const ball = GameObject.create("ball");
    ball.transform!.position.set(10 + 32, 60, -20 + 32);
    ball.addBehavior(RigidBody);
    ball.addBehavior(SphereCollider, { radius: 0.5 });
    for (let i = 0; i < 400; i++) engine.step(1 / 60);
    // It rolls downhill (toward −x, −z) but never falls through.
    const p = ball.transform!.position;
    expect(p.y).toBeGreaterThan(expected(Math.min(Math.max(p.x - 10, 0), 64), Math.min(Math.max(p.z + 20, 0), 64)) - 0.1);
  });
});
