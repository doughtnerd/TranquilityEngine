// ADR 0395: decals are drawn by renderer-neutral code (tested against fake decal and quad hosts), and spawned decals
// live in a per-World pool aged by the `decals.Pool` system, read here through `Decals` and the handles it returns.
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Camera, Color, Engine, GameObject, Quaternion, SceneManager, SpriteRenderer, Vector2, Vector3 } from "../../../myco";
import type { DecalBatch, DecalHost, DecalLook } from "../../../engine/render/decals";
import type { QuadBatch } from "../../../engine/render/quadBatches";
import { memoryQuadHost, type MemoryQuadBatch } from "../../../engine/tests/memoryQuadHost";
import { drawPlace, sortingOrder } from "../../../engine/render/sortOrder";
import { Decal2D, DecalProjector } from "./components";
import { DecalRenderer } from "./decalRenderer";
import { Decals } from "./Decals";
import type { BackendWarmItem, DrawnNode, DrawnShape } from "../../../engine/render/feature";
import { _registeredRenderFeatures } from "../../../engine/render/renderFeatures";

type FakeDecalBatch = DecalBatch & { look: DecalLook; count: number; matrices: Float32Array; colors: Float32Array; uvs: Float32Array; angles: Float32Array; edges: Float32Array | undefined; order: number; disposed: boolean };

/** What a custom warm item builds, as the backend's warmer reads it. */
interface WarmParts {
  meshes: unknown[];
  ready(): boolean;
  dispose(): void;
}

/** Fake hosts; `view` is the view camera distance fades are measured from (none by default). */
function fakeHosts(view: () => Camera | null = () => null) {
  const boxes: FakeDecalBatch[] = [];
  const decals: DecalHost = {
    createBatch(_name, look) {
      const b: FakeDecalBatch = {
        look, count: 0, matrices: new Float32Array(), colors: new Float32Array(), uvs: new Float32Array(), angles: new Float32Array(), edges: undefined, order: 0, disposed: false,
        setInstances(count, m, c, u, a, e) { Object.assign(b, { count, matrices: m, colors: c, uvs: u, angles: a, edges: e }); },
        setOrder(o) { b.order = o; },
        setVisible() {},
        loaded: () => true,
        dispose() { b.disposed = true; },
      };
      boxes.push(b);
      return b;
    },
  };
  const { host: quadHost, batches: quads } = memoryQuadHost({ size: [100, 50] });
  return { host: { decals, quads: quadHost, pixelsPerUnit: () => 100, viewCamera: view }, boxes, quads };
}

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
});

/** A headless engine on the sorting layers Back and Default; `ySortedLayers` are y-sorted (ADR 0440, none by default). */
async function headless(maxDecals = 1000, ySortedLayers: string[] = []): Promise<Engine> {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] }, "splat.png": "data:image/png;base64,", "crate.png": "data:image/png;base64," }));
  const engine = await Engine.create({ headless: true, project: { render: { sortingLayers: ["Back", "Default"], ySortedLayers, maxDecals } } });
  engines.push(engine);
  await SceneManager.load("s.json");
  return engine;
}

describe("decal drawing (ADR 0395)", () => {
  it("makes a projector an instance of its look's batch: the box from node, pivot and size; UVs; angle fade cosines", async () => {
    const engine = await headless();
    const { host, boxes } = fakeHosts();
    const decals = new DecalRenderer(host);
    const node = GameObject.create("scorch");
    node.transform!.position.set(1, 2, 3);
    node.addBehavior(DecalProjector, { texture: "scorch.png", size: new Vector3(2, 4, 6), uvScale: new Vector2(2, 1), order: 3, color: new Color(1, 0.5, 0, 1), opacity: 0.5 });
    decals.sync(engine.world);
    expect(boxes).toHaveLength(1);
    const b = boxes[0]!;
    // ADR 0785 §6.7: an alpha decal's look carries the channels it changes, every one by default.
    expect(b.look).toEqual({ material: "", texture: "scorch.png", blend: "alpha", affects: { albedo: true, normal: true, mask: true }, normalBlend: 1, normalMap: "", maskMap: "", roughness: 1, metallic: 0 });
    expect(b.order).toBe(3);
    expect(b.count).toBe(1);
    // Column-major: x axis × 2, y × 4, z × 6; the centre is the node plus the pivot (0, 0, 0.5), which size doesn't scale (as Unity's).
    expect([b.matrices[0], b.matrices[5], b.matrices[10]]).toEqual([2, 4, 6]);
    expect([b.matrices[12], b.matrices[13], b.matrices[14]]).toEqual([1, 2, 3.5]);
    expect(Array.from(b.colors)).toEqual([1, 0.5, 0, 0.5]);
    expect(Array.from(b.uvs)).toEqual([2, 1, 0, 0]);
    expect(b.angles[0]).toBeCloseTo(Math.cos(Math.PI / 3));
    expect(b.angles[1]).toBeCloseTo(0);
    expect(Array.from(b.edges!)).toEqual([0, 0, 0]); // no edge fade by default: hard edges, as before ADR 0775
    const drawn = [...decals.drawn()];
    expect(drawn).toHaveLength(1);
    expect(drawn[0]!.shape?.kind).toBe("box");
    expect(drawn[0]!.pickable).toBe(false); // a click on the wall selects the wall
  });

  it("gives an alpha projector's channels, maps and normal blend to its look, splitting batches by them; multiply and additive looks stay bare (ADR 0785 §6.7)", async () => {
    const engine = await headless();
    const { host, boxes } = fakeHosts();
    const decals = new DecalRenderer(host);
    GameObject.create("plain").addBehavior(DecalProjector, { texture: "scorch.png" });
    GameObject.create("bumpy").addBehavior(DecalProjector, { texture: "scorch.png", affectsAlbedo: false, normalBlend: 2, normalMap: "dents.png", maskMap: "mask.png", roughness: 0.25, metallic: 0.75 });
    GameObject.create("tinted").addBehavior(DecalProjector, { texture: "scorch.png", blend: "multiply", affectsNormal: false, normalMap: "dents.png" });
    decals.sync(engine.world);
    expect(boxes).toHaveLength(3);
    expect(boxes[1]!.look).toEqual({ material: "", texture: "scorch.png", blend: "alpha", affects: { albedo: false, normal: true, mask: true }, normalBlend: 1, normalMap: "dents.png", maskMap: "mask.png", roughness: 0.25, metallic: 0.75 });
    expect(boxes[2]!.look).toEqual({ material: "", texture: "scorch.png", blend: "multiply" });
  });

  it("hands each decal's edge fade over, a side's band at most half the box and the bottom's and top's at most all of it (ADR 0775)", async () => {
    const engine = await headless();
    const { host, boxes } = fakeHosts();
    const decals = new DecalRenderer(host);
    GameObject.create("stain").addBehavior(DecalProjector, { texture: "leak.png", blend: "multiply", edgeFade: new Vector3(0.1, 0.6, 0.05) });
    GameObject.create("wide").addBehavior(DecalProjector, { texture: "leak.png", blend: "multiply", edgeFade: new Vector3(0.9, 2, -1) });
    decals.sync(engine.world);
    const b = boxes[0]!;
    expect(b.count).toBe(2);
    expect(Array.from(b.edges!).map((v) => +v.toFixed(5))).toEqual([0.1, 0.6, 0.05, 0.5, 1, 0]);
    // Spawned decals take one too.
    Decals.project({ position: [0, 0, 0], texture: "leak.png", blend: "multiply", edgeFade: [0.2, 0.3, 0] });
    decals.sync(engine.world);
    expect(Array.from(boxes[0]!.edges!).slice(6).map((v) => +v.toFixed(5))).toEqual([0.2, 0.3, 0]);
  });

  it("hands a batch the same arrays again while its decals are the same number, written with what they are now (ADR 0821 gap 22)", async () => {
    const engine = await headless();
    const { host, boxes } = fakeHosts();
    const decals = new DecalRenderer(host);
    const node = GameObject.create("scorch");
    const p = node.addBehavior(DecalProjector, { texture: "scorch.png" });
    GameObject.create("other").addBehavior(DecalProjector, { texture: "scorch.png" });
    decals.sync(engine.world);
    expect(boxes).toHaveLength(1);
    const b = boxes[0]!;
    const arrays = [b.matrices, b.colors, b.uvs, b.angles, b.edges];
    expect(arrays.map((a) => a!.length)).toEqual([2 * 16, 2 * 4, 2 * 4, 2 * 2, 2 * 3]);
    const boxOf = (d: DrawnNode) => (d.shape as Extract<DrawnShape, { kind: "box" }>).matrix;
    const reported = [...decals.drawn()].map(boxOf);
    for (let frame = 1; frame <= 3; frame++) {
      node.transform!.position.x = frame;
      p.opacity = 1 / frame;
      decals.sync(engine.world);
      expect(boxes).toHaveLength(1);
      expect([b.matrices, b.colors, b.uvs, b.angles, b.edges].every((a, i) => a === arrays[i])).toBe(true);
      expect(b.matrices[12]).toBe(frame);
      expect(b.colors[3]).toBeCloseTo(1 / frame);
      const now = [...decals.drawn()].map(boxOf);
      expect(now.every((m, i) => m === reported[i])).toBe(true);
      expect(now[0]![12]).toBe(frame);
    }
    // One projector fewer: arrays of the new length, holding the one that is left.
    p.enabled = false;
    decals.sync(engine.world);
    expect([b.count, b.matrices.length, b.colors.length]).toEqual([1, 16, 4]);
    expect(b.matrices[12]).toBe(0);
    // A look of its own: a second batch, and the first keeps its arrays.
    p.enabled = true;
    p.texture = "burn.png";
    const kept = b.matrices;
    decals.sync(engine.world);
    expect(boxes).toHaveLength(2);
    expect(b.matrices).toBe(kept);
    expect(boxes[1]!.look.texture).toBe("burn.png");
    expect(boxes[1]!.matrices[12]).toBe(3);
    p.order = 2; // and an order of its own: the batch of the old order goes
    decals.sync(engine.world);
    expect(boxes).toHaveLength(3);
    expect(boxes[1]!.disposed).toBe(true);
    expect(boxes[2]!.order).toBe(2);
  });

  it("fades a projector out over fadeRange before drawDistance; its batch stays, empty, while the projector is there (ADR 0815)", async () => {
    const engine = await headless();
    const eye = GameObject.create("eye").addComponent(Camera); // at the origin
    const { host, boxes } = fakeHosts(() => eye);
    const decals = new DecalRenderer(host);
    const p = GameObject.create("far").addBehavior(DecalProjector, { drawDistance: 100, fadeRange: 10, pivot: new Vector3(0, 0, 0) });
    p.node.transform!.position.z = 95; // the box's centre: 5 m inside the 10 m fade
    decals.sync(engine.world);
    expect(boxes[0]!.colors[3]).toBeCloseTo(0.5);
    p.node.transform!.position.z = 200;
    decals.sync(engine.world);
    expect(boxes).toHaveLength(1);
    expect(boxes[0]!.disposed).toBe(false); // the scene still has the decal: what it draws in doesn't come and go with the view
    expect(boxes[0]!.count).toBe(0);
    p.node.transform!.position.z = 95;
    decals.sync(engine.world);
    expect(boxes).toHaveLength(1); // back in range: the same batch
    expect(boxes[0]!.count).toBe(1);
    p.enabled = false;
    decals.sync(engine.world);
    expect(boxes[0]!.disposed).toBe(true); // no projector uses the look any more
  });

  it("stamps a Decal2D as a layered quad sized from its sprite, clipped by its parent's sprite", async () => {
    const engine = await headless();
    const { host, quads } = fakeHosts();
    const decals = new DecalRenderer(host);
    const crate = GameObject.create("crate");
    crate.transform!.position.x = 4;
    crate.addBehavior(SpriteRenderer, { sprite: "crate.png" }); // 100 × 50 px at 100 px per unit: 1 × 0.5, pivot centred
    const splat = GameObject.create("splat", { parent: crate });
    splat.addBehavior(Decal2D, { sprite: "splat.png", sortingLayer: "Default", orderInLayer: 2 });
    decals.sync(engine.world);
    expect(quads).toHaveLength(1);
    const q = quads[0]!;
    expect([q.sortingLayer, q.place]).toEqual(["Default", sortingOrder(engine.world.settings.render.sortingLayers, "Default", 2)]);
    expect(q.material).toBe(""); // the default 2D material (Sprite Lit)
    expect(q.texture).toBe("splat.png");
    expect(Array.from(q.positions.subarray(0, 3))).toEqual([3.5, -0.25, 0]); // its own 1 × 0.5 quad around the node at x = 4
    expect(q.mask!.texture).toBe("crate.png");
    // The mask maps world (4, 0), the crate's centre, to the crate's UV centre.
    const [a, b, c, d, e, f] = Array.from(q.mask!.uv);
    expect(a! * 4 + b! * 0 + c!).toBeCloseTo(0.5);
    expect(d! * 4 + e! * 0 + f!).toBeCloseTo(0.5);
    expect(a! * 4.5 + c!).toBeCloseTo(1); // its right edge
  });
});

describe("2D decals that stand still (ADR 0821 gap 22)", () => {
  it("hands a batch its triangles and mask again only when they change, in the same arrays while the number of decals holds", async () => {
    const engine = await headless();
    const { host, quads } = fakeHosts();
    const decals = new DecalRenderer(host);
    const crate = GameObject.create("crate");
    crate.addBehavior(SpriteRenderer, { sprite: "crate.png" });
    const splat = GameObject.create("splat", { parent: crate }).addBehavior(Decal2D, { sprite: "splat.png" });
    Decals.stamp({ position: new Vector2(0, 2), sprite: "splat.png" });
    Decals.stamp({ position: new Vector2(1, 2), sprite: "splat.png" });
    decals.sync(engine.world);
    expect(quads).toHaveLength(2);
    const [placed, spawned] = quads as [MemoryQuadBatch, MemoryQuadBatch];
    const arrays = [placed.positions, placed.uvs, placed.colors, spawned.positions, spawned.uvs, spawned.colors];
    const mask = placed.mask;
    expect(spawned.positions.length).toBe(2 * 12);
    for (let i = 0; i < 3; i++) decals.sync(engine.world);
    expect([placed.sets, spawned.sets]).toEqual([1, 1]);
    expect(placed.mask).toBe(mask);
    // The placed one moves: its triangles again, in the same arrays; the spawned ones aren't touched.
    splat.node.transform!.position.x = 0.25;
    decals.sync(engine.world);
    expect([placed.sets, spawned.sets]).toEqual([2, 1]);
    expect([placed.positions, placed.uvs, placed.colors, spawned.positions, spawned.uvs, spawned.colors].every((a, i) => a === arrays[i])).toBe(true);
    expect(placed.positions[0]).toBeCloseTo(0.25 - 0.5);
    expect(placed.mask).toBe(mask); // the crate didn't move
    // Its colour, its size and its sprite each reach the batch.
    splat.color = new Color(1, 0, 0, 1);
    decals.sync(engine.world);
    expect(placed.sets).toBe(3);
    expect(Array.from(placed.colors!.subarray(0, 4))).toEqual([1, 0, 0, 1]);
    splat.size = new Vector2(4, 2);
    decals.sync(engine.world);
    expect(placed.sets).toBe(4);
    expect(placed.positions[0]).toBeCloseTo(0.25 - 2);
    splat.sprite = "crate.png";
    decals.sync(engine.world);
    expect(placed.sets).toBe(5);
    expect(placed.texture).toBe("crate.png");
    // The crate moves: a new mask for the same triangles (the decal follows its parent, so they move too).
    crate.transform!.position.x = 1;
    decals.sync(engine.world);
    expect(placed.mask).not.toBe(mask);
    expect(placed.mask!.uv[2]).not.toBe(mask!.uv[2]);
    const moved = placed.mask;
    decals.sync(engine.world);
    expect(placed.mask).toBe(moved);
    // A third spawned decal: arrays of the new length, and the first two where they were.
    Decals.stamp({ position: new Vector2(2, 2), sprite: "splat.png" });
    decals.sync(engine.world);
    expect(spawned.sets).toBe(2);
    expect(spawned.positions.length).toBe(3 * 12);
    expect(Array.from(spawned.positions.subarray(0, 3))).toEqual(Array.from(arrays[3]!.subarray(0, 3)));
    expect(spawned.positions[24]).toBeCloseTo(2 - 0.5);
  });
});

describe("degenerate decal boxes", () => {
  it("draws nothing for a projector or spawned decal whose box is flat (a size of 0), but still reports the projector's box", async () => {
    const engine = await headless();
    const { host, boxes } = fakeHosts();
    const decals = new DecalRenderer(host);
    GameObject.create("flat").addBehavior(DecalProjector, { size: new Vector3(0, 1, 1) });
    Decals.project({ position: [0, 0, 0], size: [1, 1, 0] });
    decals.sync(engine.world);
    expect(boxes.reduce((n, b) => n + b.count, 0)).toBe(0);
    expect([...decals.drawn()]).toHaveLength(1); // the gizmo and framing still see it
  });
});

describe("2D decals in a y-sorted sorting layer (ADR 0440)", () => {
  const RENDER = { sortingLayers: ["Back", "Default"], ySortedLayers: ["Default"] };
  /** A placed Decal2D on `layer` at order 2, at height `y`. */
  const stamp = (name: string, layer: string, y: number): Decal2D => {
    const node = GameObject.create(name);
    node.transform!.position.y = y;
    return node.addBehavior(Decal2D, { sprite: "splat.png", sortingLayer: layer, orderInLayer: 2 });
  };
  /** Each placed decal's pick order, from what the feature reports drawn. */
  const pickOrders = (decals: DecalRenderer): Map<string, number> => new Map([...decals.drawn()].map((d) => [d.component.node.name, d.order ?? (d.shape as { batches: readonly QuadBatch[] }).batches[0]!.place]));

  it("places placed decals by height within their order in layer, lower on top, and follows a decal that moves", async () => {
    const engine = await headless(1000, ["Default"]);
    const { host, quads } = fakeHosts();
    const decals = new DecalRenderer(host);
    stamp("high", "Default", 3);
    const low = stamp("low", "Default", -1);
    decals.sync(engine.world);
    expect(quads).toHaveLength(2);
    const [high, lowQuads] = quads as [MemoryQuadBatch, MemoryQuadBatch];
    expect(high.sortingLayer).toBe("Default");
    expect(high.place).toBe(drawPlace(RENDER, "Default", 2, 3));
    expect(lowQuads.place).toBe(drawPlace(RENDER, "Default", 2, -1));
    expect(lowQuads.place).toBeGreaterThan(high.place); // the lower one draws later, over the higher
    // Picking ranks by the same places: in the band of order 2 of the second layer, the lower one on top.
    let orders = pickOrders(decals);
    expect(orders.get("high")).toBe(drawPlace(RENDER, "Default", 2, 3));
    expect(orders.get("low")).toBe(drawPlace(RENDER, "Default", 2, -1));
    const order2 = sortingOrder(RENDER.sortingLayers, "Default", 2);
    for (const o of orders.values()) expect(o >= order2 && o < order2 + 1).toBe(true);
    expect(orders.get("low")!).toBeGreaterThan(orders.get("high")!);

    low.node.transform!.position.y = 5; // now above the other: drawn under it
    decals.sync(engine.world);
    expect(quads).toHaveLength(2); // the same batch, moved
    expect(lowQuads.place).toBe(drawPlace(RENDER, "Default", 2, 5));
    expect(lowQuads.place).toBeLessThan(high.place);
    orders = pickOrders(decals);
    expect(orders.get("low")).toBe(drawPlace(RENDER, "Default", 2, 5));
    expect(orders.get("low")!).toBeLessThan(orders.get("high")!);
  });

  it("gives decals of a layer that isn't y-sorted their order alone, whatever their height", async () => {
    const engine = await headless(1000, ["Default"]);
    const { host, quads } = fakeHosts();
    const decals = new DecalRenderer(host);
    stamp("high", "Back", 3);
    stamp("low", "Back", -1);
    decals.sync(engine.world);
    expect(quads.map((q) => q.place)).toEqual([2, 2]);
    expect([...pickOrders(decals).values()]).toEqual([2, 2]);
  });

  it("splits spawned decals of one texture by height in a y-sorted layer, and keeps them in one batch elsewhere", async () => {
    const engine = await headless(1000, ["Default"]);
    const { host, quads } = fakeHosts();
    const decals = new DecalRenderer(host);
    Decals.stamp({ position: new Vector2(0, 2), sprite: "splat.png" }); // the Default layer, order 0
    Decals.stamp({ position: new Vector2(1, -2), sprite: "splat.png" });
    Decals.stamp({ position: new Vector2(0, 2), sprite: "splat.png", sortingLayer: "Back" });
    Decals.stamp({ position: new Vector2(1, -2), sprite: "splat.png", sortingLayer: "Back" });
    decals.sync(engine.world);
    const ySorted = quads.filter((q) => q.sortingLayer === "Default");
    expect(ySorted.map((q) => q.place)).toEqual([drawPlace(RENDER, "Default", 0, 2), drawPlace(RENDER, "Default", 0, -2)]);
    expect(ySorted.every((q) => q.positions.length === 12)).toBe(true); // one quad each
    const back = quads.filter((q) => q.sortingLayer === "Back");
    expect(back).toHaveLength(1);
    expect(back[0]!.place).toBe(0);
    expect(back[0]!.positions.length).toBe(24); // both quads
  });
  it("batches spawned decals by the whole order they draw at: 1.2 and 1.4 share order 1's batch (ADR 0662)", async () => {
    const engine = await headless();
    const { host, quads } = fakeHosts();
    const decals = new DecalRenderer(host);
    Decals.stamp({ position: new Vector2(0, 0), sprite: "splat.png", orderInLayer: 1.2 });
    Decals.stamp({ position: new Vector2(1, 0), sprite: "splat.png", orderInLayer: 1.4 });
    Decals.stamp({ position: new Vector2(2, 0), sprite: "splat.png", orderInLayer: 1.6 });
    decals.sync(engine.world);
    expect(quads.map((q) => [q.place, q.positions.length])).toEqual([
      [sortingOrder(RENDER.sortingLayers, "Default", 1), 24], // both quads in one batch
      [sortingOrder(RENDER.sortingLayers, "Default", 2), 12],
    ]);
  });
});

describe("spawned decals (ADR 0395)", () => {
  it("counts them, ages them out after lifetime and fadeOut, and removes them by hand", async () => {
    const engine = await headless();
    const hole = Decals.project({ position: [0, 1, 0], rotation: Quaternion.identity, lifetime: 0.2, fadeOut: 0.2 });
    const splat = Decals.stamp({ position: new Vector2(1, 1), sprite: "splat.png" });
    expect(Decals.count).toBe(2);
    engine.step(0.25);
    expect(hole.alive).toBe(true); // fading
    engine.step(0.25);
    expect(hole.alive).toBe(false);
    expect(Decals.count).toBe(1);
    splat.remove(0);
    expect(splat.alive).toBe(false);
    engine.step(0.01);
    expect(Decals.count).toBe(0);
  });

  it("normalises a projected decal's rotation, so a non-unit quaternion doesn't scale the box", async () => {
    const engine = await headless();
    const { host, boxes } = fakeHosts();
    const decals = new DecalRenderer(host);
    const rotation = { x: 0, y: 0, z: Math.SQRT2, w: Math.SQRT2 }; // a quarter turn about Z, at twice unit length
    Decals.project({ position: [0, 0, 0], rotation, size: [1, 1, 1] });
    decals.sync(engine.world);
    const m = boxes[0]!.matrices;
    // Column-major: the box's x axis is the first column, turned onto +Y and still one unit long.
    expect([m[0], m[1], m[2]].map((v) => +v!.toFixed(5) + 0)).toEqual([0, 1, 0]);
    expect(Math.hypot(m[4]!, m[5]!, m[6]!)).toBeCloseTo(1, 5);
    expect(rotation.z).toBe(Math.SQRT2); // the caller's value is untouched
  });

  it("follows a parent node and goes with it", async () => {
    const engine = await headless();
    const { host, boxes } = fakeHosts();
    const decals = new DecalRenderer(host);
    const door = GameObject.create("door");
    door.transform!.position.x = 5;
    const hole = Decals.project({ position: [0, 1, 0], parent: door });
    decals.sync(engine.world);
    expect(boxes[0]!.matrices[12]).toBe(5);
    door.transform!.position.x = 7;
    decals.sync(engine.world);
    expect(boxes[0]!.matrices[12]).toBe(7);
    GameObject.destroy(door);
    engine.step(0.01); // destroyed at the end of this frame
    engine.step(0.01);
    expect(hole.alive).toBe(false);
  });

  it("removes a stamp clipped to a node when the node is destroyed, drawing nothing meanwhile", async () => {
    const engine = await headless();
    const { host, quads } = fakeHosts();
    const decals = new DecalRenderer(host);
    const enemy = GameObject.create("enemy");
    enemy.addBehavior(SpriteRenderer, { sprite: "crate.png" });
    const splat = Decals.stamp({ position: new Vector2(0, 0), sprite: "splat.png", clip: enemy });
    decals.sync(engine.world);
    expect(quads[0]!.mask!.texture).toBe("crate.png");
    GameObject.destroy(enemy);
    engine.step(0.01); // destroyed at the end of this frame, after the pool has aged
    expect(() => decals.sync(engine.world)).not.toThrow(); // the frame's draw, before the pool ages again
    expect(quads[0]!.disposed).toBe(true);
    engine.step(0.01);
    expect(splat.alive).toBe(false);
    expect(Decals.count).toBe(0);
  });

  it("speeds up a running fade from how much shows, never back up to full", async () => {
    const engine = await headless();
    const { host, boxes } = fakeHosts();
    const decals = new DecalRenderer(host);
    const hole = Decals.project({ position: [0, 0, 0] });
    hole.remove(1);
    for (let i = 0; i < 5; i++) engine.step(0.1); // half faded
    hole.remove(0.25);
    decals.sync(engine.world);
    expect(boxes[0]!.colors[3]).toBeCloseTo(0.5);
    engine.step(0.125);
    decals.sync(engine.world);
    expect(boxes[0]!.colors[3]).toBeCloseTo(0.25);
    engine.step(0.15);
    expect(hole.alive).toBe(false);
  });

  it("fades out the oldest past render.maxDecals, and clear() removes them all", async () => {
    const engine = await headless(2);
    const first = Decals.project({ position: [0, 0, 0] });
    Decals.project({ position: [1, 0, 0] });
    Decals.project({ position: [2, 0, 0] });
    engine.step(0.3);
    expect(first.alive).toBe(false);
    expect(Decals.count).toBe(2);
    Decals.clear();
    expect(Decals.count).toBe(0);
  });
});

describe("warming decals (ADR 0698, ADR 0785 §6)", () => {
  it("warms one hidden decal per look the content's projectors draw, each a tiny box just past the near plane", () => {
    const { host, boxes } = fakeHosts();
    const decals = new DecalRenderer(host);
    const poster = { texture: "poster.png", size: { x: 2, y: 2, z: 1 } };
    const items = decals.warm({
      meshes: [],
      effects: [],
      worldUI: false,
      decals: [poster, { ...poster, size: { x: 4, y: 4, z: 1 } }, { material: "fx/glow.shadergraph.json", blend: "additive" }, { texture: "dirt.png", affectsNormal: false, blend: "nonsense" }],
    });
    expect(items).toHaveLength(3); // two projectors of one look: one item
    expect(boxes).toHaveLength(0); // built when the warmer takes them
    const parts = items.map((w) => (w as BackendWarmItem).build(null as never, { x: 1, y: 2, z: 3 } as never, null as never) as WarmParts);
    expect(boxes.map((b) => b.look)).toEqual([
      { material: "", texture: "poster.png", blend: "alpha", affects: { albedo: true, normal: true, mask: true }, normalBlend: 1, normalMap: "", maskMap: "", roughness: 1, metallic: 0 },
      { material: "fx/glow.shadergraph.json", texture: "", blend: "additive" },
      // A field of the wrong kind has its default.
      { material: "", texture: "dirt.png", blend: "alpha", affects: { albedo: true, normal: false, mask: true }, normalBlend: 1, normalMap: "", maskMap: "", roughness: 1, metallic: 0 },
    ]);
    for (const b of boxes) {
      expect(b.count).toBe(1);
      expect([b.matrices[0], b.matrices[5], b.matrices[10], b.matrices[12], b.matrices[13], b.matrices[14]]).toEqual([Math.fround(1e-3), Math.fround(1e-3), Math.fround(1e-3), 1, 2, 3]);
      expect(b.colors[3]).toBe(0); // no opacity: it changes nothing it covers
    }
    expect(parts.every((p) => p.meshes.length === 0 && p.ready())).toBe(true);
    for (const p of parts) p.dispose();
    expect(boxes.every((b) => b.disposed)).toBe(true);
  });

  it("is loaded by a warm-up of content with projectors, not of content without", async () => {
    await headless();
    const spec = _registeredRenderFeatures().find((r) => r.spec.name === "decals")!.spec;
    expect(spec.warms?.({ meshes: [], effects: [], worldUI: false, decals: [{ texture: "a.png" }] })).toBe(true);
    expect(spec.warms?.({ meshes: [], effects: [], worldUI: false })).toBe(false);
  });
});
