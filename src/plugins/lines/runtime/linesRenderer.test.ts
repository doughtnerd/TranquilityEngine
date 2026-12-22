// ADR 0396: line and trail drawing is renderer-neutral, so it's tested against fake dynamic-mesh and quad-batch hosts.
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Color, Engine, GameObject, SceneManager, Vector3 } from "../../../myco";
import type { DynamicGeometry, DynamicMesh, DynamicMeshHost } from "../../../engine/render/dynamicMeshes";
import { memoryQuadHost } from "../../../engine/tests/memoryQuadHost";
import { LineRenderer } from "./LineRenderer";
import { PICK_ORDER, type DrawnNode, type DrawnShape } from "../../../engine/render/babylon/feature";
import { LinesRenderer } from "./linesRenderer";
import { drawPlace, sortingOrder } from "../../../engine/render/sortOrder";

/** A drawn ribbon's polyline (ADR 0276). */
const ribbon = (d: DrawnNode) => d.shape as Extract<DrawnShape, { kind: "polyline" }>;
import { TrailRenderer } from "./TrailRenderer";

function fakeHosts() {
  /** `geometry` is the last one handed over (as passed, not copied) and `uploads` how many were. */
  const meshes: (DynamicMesh & { geometry: DynamicGeometry | null; uploads: number; look: [string, string]; matrix: number[]; visible: boolean; disposed: boolean; shadows: [boolean, boolean] })[] = [];
  const dynamicMeshes: DynamicMeshHost = {
    createMesh() {
      const m: (typeof meshes)[number] = {
        geometry: null, uploads: 0, look: ["", ""], matrix: [], visible: false, disposed: false, shadows: [false, true],
        setGeometry(g) { m.geometry = g; m.uploads++; },
        setLook(a, b) { m.look = [a, b]; },
        setMatrix(x, o = 0) { m.matrix = Array.from(x).slice(o, o + 16); },
        setShadows(c, r) { m.shadows = [c, r]; },
        setVisible(v) { m.visible = v; },
        loaded: () => true,
        dispose() { m.disposed = true; },
      };
      meshes.push(m);
      return m;
    },
  };
  const { host: quads, batches } = memoryQuadHost({ size: [1, 1] });
  return { host: { dynamicMeshes, quads }, meshes, batches };
}

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
});

async function headless(ySortedLayers: string[] = []): Promise<Engine> {
  Assets.clearSources();
  Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
  const engine = await Engine.create({ headless: true, project: { render: { sortingLayers: ["Back", "Default"], ySortedLayers } } });
  engines.push(engine);
  await SceneManager.load("s.json");
  return engine;
}

describe("line and trail drawing (ADR 0396)", () => {
  it("draws a 3D line as a camera-facing dynamic mesh with its look, widths and gradient", async () => {
    const engine = await headless();
    const { host, meshes } = fakeHosts();
    const lines = new LinesRenderer(host);
    const node = GameObject.create("laser");
    node.transform!.position.x = 10;
    const line = node.addBehavior(LineRenderer, { width: 0.2, material: "beam.material.json", texture: "", positions: [new Vector3(0, 0, 0), new Vector3(0, 0, 4)] });
    line.widthCurve = [[0, 1], [1, 0.5]];
    line.colorGradient = { colors: [[0, "#ff0000"], [1, "#0000ff"]], alphas: [[0, 1], [1, 0]] };
    line.color = new Color(1, 1, 1, 0.5);
    lines.sync(engine.world);
    expect(meshes).toHaveLength(1);
    const m = meshes[0]!;
    expect(m.visible).toBe(true);
    expect(m.look).toEqual(["beam.material.json", ""]);
    const g = m.geometry!;
    expect(g.ribbon).toBeTruthy();
    expect(g.ribbon!.extents[0]).toBeCloseTo(0.1); // half of width × curve(0)
    expect(g.ribbon!.extents[4]).toBeCloseTo(0.05); // half of width × curve(1)
    expect(Array.from(g.colors!.subarray(0, 4))).toEqual([1, 0, 0, 0.5]); // gradient × colour
    // World space by default (as in Unity): the node's move doesn't move the points.
    expect(m.matrix[12]).toBe(0);
    expect(g.positions[0]).toBe(0);
    const drawn = [...lines.drawn()];
    expect(drawn).toHaveLength(1);
    expect(drawn[0]!.order).toBe(PICK_ORDER.depthTested);
    expect(ribbon(drawn[0]!).halfWidth).toBeCloseTo(0.1);
  });

  it("builds and uploads a line again only when its shape changes (ADR 0746)", async () => {
    const engine = await headless();
    const { host, meshes } = fakeHosts();
    const lines = new LinesRenderer(host);
    const line = GameObject.create("rope").addBehavior(LineRenderer, { positions: [new Vector3(0, 0, 0), new Vector3(0, 0, 4)] });
    const uploads = () => {
      lines.sync(engine.world);
      return meshes[0]!.uploads;
    };
    expect(uploads()).toBe(1);
    expect(uploads()).toBe(1);
    line.positions[1]!.z = 5; // the same points, moved in place
    expect(uploads()).toBe(2);
    expect(meshes[0]!.geometry!.positions[8]).toBe(5);
    expect(uploads()).toBe(2);
    line.width = 2;
    expect(uploads()).toBe(3);
    expect(meshes[0]!.geometry!.ribbon!.extents[0]).toBe(1);
    line.textureMode = "tile";
    expect(uploads()).toBe(4);
    line.loop = true; // two points can't close: the same ribbon, built and handed over again all the same
    expect(uploads()).toBe(5);
    expect(uploads()).toBe(5);
  });

  it("hands a line that moves every frame the same arrays again, and reports its points in the same one (ADR 0821 gap 22)", async () => {
    const engine = await headless();
    const { host, meshes } = fakeHosts();
    const lines = new LinesRenderer(host);
    // A rope: two points set anew each frame, as a script's `lateUpdate` does.
    const rope = GameObject.create("rope").addBehavior(LineRenderer, { positions: [new Vector3(0, 0, 0), new Vector3(0, 0, 4)] });
    rope.colorGradient = { colors: [[0, "#ff0000"], [1, "#0000ff"]], alphas: [[0, 1], [1, 1]] };
    lines.sync(engine.world);
    const first = meshes[0]!.geometry!;
    const arrays = [first.positions, first.uvs, first.colors, first.indices, first.ribbon!.tangents, first.ribbon!.extents];
    const reported = ribbon([...lines.drawn()][0]!).points;
    for (let frame = 1; frame <= 5; frame++) {
      rope.positions = [new Vector3(0, frame, 0), new Vector3(0, 0, 4 + frame)];
      lines.sync(engine.world);
      const g = meshes[0]!.geometry!;
      expect(meshes[0]!.uploads).toBe(1 + frame);
      expect([g.positions, g.uvs, g.colors, g.indices, g.ribbon!.tangents, g.ribbon!.extents].every((a, i) => a === arrays[i])).toBe(true);
      expect(Array.from(g.positions)).toEqual([0, frame, 0, 0, frame, 0, 0, 0, 4 + frame, 0, 0, 4 + frame]);
      const points = ribbon([...lines.drawn()][0]!).points;
      expect(points).toBe(reported);
      expect(Array.from(points)).toEqual([0, frame, 0, 0, 0, 4 + frame]);
    }
    // A third point is a new vertex count: new arrays of the new length, with the line's new shape.
    rope.positions = [new Vector3(0, 0, 0), new Vector3(0, 0, 4), new Vector3(3, 0, 4)];
    lines.sync(engine.world);
    const longer = meshes[0]!.geometry!;
    expect(longer.positions).not.toBe(arrays[0]);
    expect(longer.positions.length).toBe(3 * 2 * 3);
    expect(Array.from(longer.positions.subarray(12))).toEqual([3, 0, 4, 3, 0, 4]);
    expect(ribbon([...lines.drawn()][0]!).points.length).toBe(9);
    // Back to two points: the right length again, never the longer array's leftovers.
    rope.positions = [new Vector3(1, 0, 0), new Vector3(2, 0, 0)];
    lines.sync(engine.world);
    expect(Array.from(meshes[0]!.geometry!.positions)).toEqual([1, 0, 0, 1, 0, 0, 2, 0, 0, 2, 0, 0]);
    expect(Array.from(ribbon([...lines.drawn()][0]!).points)).toEqual([1, 0, 0, 2, 0, 0]);
  });

  it("hands a trail the same arrays while its point count holds, and a 2D line its triangles only when they change (ADR 0821 gap 22)", async () => {
    const engine = await headless();
    const { host, meshes, batches } = fakeHosts();
    const lines = new LinesRenderer(host);
    const trail = GameObject.create("t").addBehavior(TrailRenderer, { lifetime: 1 });
    trail.addPosition([0, 0, 0]);
    trail.addPosition([5, 0, 0]);
    lines.sync(engine.world);
    const first = meshes[0]!.geometry!;
    lines.sync(engine.world);
    expect(meshes[0]!.uploads).toBe(1); // it stood still
    trail.addPosition([5, 5, 0]);
    lines.sync(engine.world);
    const three = meshes[0]!.geometry!;
    expect(meshes[0]!.uploads).toBe(2);
    expect(three.positions.length).toBe(3 * 2 * 3);
    expect(Array.from(three.positions.subarray(0, 3))).toEqual([5, 5, 0]); // the newest point first
    trail.clear();
    trail.addPosition([1, 0, 0]);
    trail.addPosition([2, 0, 0]);
    lines.sync(engine.world);
    expect(meshes[0]!.geometry!.positions.length).toBe(first.positions.length);
    expect(Array.from(meshes[0]!.geometry!.positions)).toEqual([2, 0, 0, 2, 0, 0, 1, 0, 0, 1, 0, 0]);

    const path = GameObject.create("path").addBehavior(LineRenderer, { mode: "2d", texture: "dash.png", positions: [new Vector3(0, 0, 0), new Vector3(2, 0, 0)] });
    lines.sync(engine.world);
    const b = batches[0]!;
    const positions = b.positions;
    expect(b.sets).toBe(1);
    lines.sync(engine.world);
    expect(b.sets).toBe(1);
    path.positions[1]!.x = 3;
    lines.sync(engine.world);
    expect(b.sets).toBe(2);
    expect(b.positions).toBe(positions); // the same array, moved
    expect(b.positions![6]).toBe(3);
    path.texture = "dots.png";
    lines.sync(engine.world);
    expect(b.sets).toBe(3);
    expect(b.texture).toBe("dots.png");
  });

  it("puts a node-space line under its node's matrix and reports its points in world space", async () => {
    const engine = await headless();
    const { host, meshes } = fakeHosts();
    const lines = new LinesRenderer(host);
    const node = GameObject.create("rope");
    node.transform!.position.y = 3;
    node.addBehavior(LineRenderer, { useWorldSpace: false, positions: [new Vector3(0, 0, 0), new Vector3(1, 0, 0)] });
    lines.sync(engine.world);
    expect(meshes[0]!.matrix[13]).toBe(3);
    expect(Array.from(ribbon([...lines.drawn()][0]!).points)).toEqual([0, 3, 0, 1, 3, 0]);
  });

  it("sorts a 2D line by its node's height in a y-sorted layer (ADR 0440), and picks it at that place", async () => {
    const engine = await headless(["Default"]);
    const { host, batches } = fakeHosts();
    const lines = new LinesRenderer(host);
    const node = GameObject.create("path");
    node.transform!.position.y = 3;
    node.addBehavior(LineRenderer, { mode: "2d", sortingLayer: "Default", orderInLayer: 2, positions: [new Vector3(0, 0, 0), new Vector3(2, 0, 0)] });
    const other = GameObject.create("back");
    other.addBehavior(LineRenderer, { mode: "2d", sortingLayer: "Back", orderInLayer: 2, positions: [new Vector3(0, 0, 0), new Vector3(2, 0, 0)] });
    lines.sync(engine.world);
    const [ySorted, plain] = batches;
    expect(ySorted!.place).toBe(drawPlace(engine.world.settings.render, "Default", 2, 3));
    expect(plain!.place).toBe(2); // "Back" isn't y-sorted
    const orders = [...lines.drawn()].map((d) => d.order);
    expect(orders).toEqual([ySorted!.place, 2]); // picked where drawn
    const order2 = sortingOrder(engine.world.settings.render.sortingLayers, "Default", 2);
    expect(orders[0]).toBeGreaterThan(order2);
    expect(orders[0]).toBeLessThan(order2 + 1);
  });

  it("draws a 2D line as layered quads in its sorting layer, flat in the XY plane", async () => {
    const engine = await headless();
    const { host, meshes, batches } = fakeHosts();
    const lines = new LinesRenderer(host);
    const node = GameObject.create("path");
    const line = node.addBehavior(LineRenderer, { mode: "2d", sortingLayer: "Back", orderInLayer: 7, texture: "dash.png", positions: [new Vector3(0, 0, 0), new Vector3(2, 0, 0)] });
    lines.sync(engine.world);
    expect(meshes).toHaveLength(0);
    expect(batches).toHaveLength(1);
    const b = batches[0]!;
    expect([b.sortingLayer, b.place]).toEqual(["Back", 7]);
    expect(b.material).toBe(""); // the default 2D material (Sprite Lit)
    expect(b.texture).toBe("dash.png");
    expect(b.colors!.length).toBe(4 * 4);
    expect(Math.abs(b.positions![1]!)).toBeCloseTo(0.05); // offset across, in y
    expect([...lines.drawn()][0]!.order).toBe(7);
    // Switching to 3D drops the batch for a mesh.
    line.mode = "3d";
    lines.sync(engine.world);
    expect(b.disposed).toBe(true);
    expect(meshes).toHaveLength(1);
  });

  it("hides a disabled line, drops a destroyed one, and draws a trail head first", async () => {
    const engine = await headless();
    const { host, meshes } = fakeHosts();
    const lines = new LinesRenderer(host);
    const a = GameObject.create("a").addBehavior(LineRenderer);
    lines.sync(engine.world);
    a.enabled = false;
    lines.sync(engine.world);
    expect(meshes[0]!.visible).toBe(false);
    expect([...lines.drawn()]).toHaveLength(0);
    GameObject.destroy(a.node);
    engine.step(0);
    lines.sync(engine.world);
    expect(meshes[0]!.disposed).toBe(true);

    const trail = GameObject.create("t").addBehavior(TrailRenderer, { lifetime: 1 });
    trail.addPosition([0, 0, 0]);
    trail.addPosition([5, 0, 0]);
    lines.sync(engine.world);
    const drawn = [...lines.drawn()].find((d) => d.component === trail)!;
    expect(ribbon(drawn).points[0]).toBe(5); // the newest point first: the head is the ribbon's start (curve and gradient at 0)
  });
});
