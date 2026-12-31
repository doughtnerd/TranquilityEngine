// Task FX34, the register's K57: a mesh with clusters is drawn by its plain mesh in every frame until the core has made
// the kernels that cull and cut clusters, and by its clusters alone from then on, from a real World on the null device
// (`coreReach.testSupport.ts`), whose core starts two pipelines a frame at most. When the kernels are made is read where
// the frame statistics read it, in the core's `PipelineDone` records: a bin's indirect draw is in the draw log whether or not
// a kernel ran to fill its arguments, so the draws alone do not tell a hole.
// Task FX35, K57's end: nor is it drawn by neither path while its bin's own pipelines are made (a bin's draw is logged
// only once its pipeline is ready), in the geometry pass, the colour pass and the cascades; a device that refused a
// kernel keeps every mesh plain; and what the core asks for only after a switch (`Graphics.clusters`, a tier with
// shadows) is waited for again.
import { afterEach, describe, expect, it, vi } from "vitest";
import { Assets, Color, GameObject, Material } from "../../../index";
import { buildClusterMesh } from "../../../models/clusters/index";
import type { LodSource } from "../../../models/lod/generate";
import { DEFAULT_SLOT, type ModelMesh } from "../../../scene/models";
import { Camera } from "../../camera";
import { Graphics } from "../../Graphics";
import { LODGroup, MeshRenderer } from "../../meshRenderer";
import { PIPELINE_DONE, STATUS_OK } from "../abi";
import { keyRangeLabel } from "../passNames";
import { CoreReach, material, renderer } from "./coreReach.testSupport";

const injected = vi.hoisted(() => new Map<string, readonly unknown[]>());
vi.mock("../../../scene/models", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../../scene/models")>();
  return { ...original, meshesIfLoaded: (ref: string) => (injected.get(ref) as readonly ModelMesh[] | undefined) ?? original.meshesIfLoaded(ref) };
});

let r: CoreReach | null = null;
afterEach(() => {
  r?.end();
  r = null;
  injected.clear();
});

/** An n × n quad grid over [-1, 1]² with a height that waves, so its levels simplify with an error. */
function bumpy(n: number): LodSource {
  const side = n + 1;
  const positions = new Float32Array(side * side * 3), normals = new Float32Array(side * side * 3), uvs = new Float32Array(side * side * 2);
  for (let v = 0; v < side * side; v++) {
    const x = v % side, z = Math.floor(v / side);
    positions.set([(x / n) * 2 - 1, 0.05 * Math.sin(x * 0.7) * Math.cos(z * 0.9), (z / n) * 2 - 1], v * 3);
    normals.set([0, 1, 0], v * 3);
    uvs.set([x / n, z / n], v * 2);
  }
  const indices: number[] = [];
  for (let z = 0; z < n; z++) {
    for (let x = 0; x < n; x++) {
      const a = z * side + x, b = a + 1, c = a + side;
      indices.push(a, c, b, b, c, c + 1);
    }
  }
  return { streams: { positions, normals, uvs, uvs2: null, colors: null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] }, indices: Uint32Array.from(indices), groups: [] };
}

/** The cluster kernels of a tier with shadows: four for the views, four for the shadow views, five for what the late cull uncovers. */
const KERNELS = 13;

/** What a frame drew of the grids, and how many of the cluster kernels its device had by its end. */
interface Drawn {
  /** The instances the geometry and the colour pass drew by the plain mesh. */
  plain: number;
  plainColour: number;
  /** The indirect draws of the bins in each. */
  bins: number;
  binsColour: number;
  kernels: number;
  /**
   * The sun's cascade passes the frame drew (a layer is drawn when something of it changed, and kept otherwise), by
   * what each drew of the grids: both by their plain mesh; one by its plain mesh and a bin; one by its plain mesh and
   * nothing more (with two grids in the World: the second one's shadow is missing); both and a bin.
   */
  sunPlain: number;
  sunBins: number;
  sunHoles: number;
  sunBoth: number;
}

/** A settled World that draws the grid by its plain mesh; {@link World.add} puts a second one beside it that has clusters. */
interface Grids {
  add(props?: Record<string, unknown>): MeshRenderer;
  frame(): Promise<Drawn>;
  /** Frames until `ready` answers true of one, that one among them. */
  until(ready: (drawn: Drawn) => boolean): Promise<Drawn[]>;
  /** The core on another null device, which has none of its pipelines. */
  replaceDevice(): void;
}

async function grids(tier = "High"): Promise<Grids> {
  const source = bumpy(32), clusters = (await buildClusterMesh(source, { maxError: 0, attributes: true, minTriangles: 0 }))!;
  const { meshesIfLoaded } = await vi.importActual<typeof import("../../../scene/models")>("../../../scene/models");
  const sphere = meshesIfLoaded("builtin:sphere")![0]!;
  const { positions, normals, uvs } = source.streams;
  const grid = { ...sphere, name: "grid", data: { ...sphere.data, positions, normals, uvs, indices: source.indices, groups: [] } } as ModelMesh & { lods?: unknown };
  injected.set("grid.glb", [grid]);
  const reach = (r = new CoreReach());
  await reach.start(tier, { "two.material.json": material({ doubleSided: true }), "own.material.json": material({}) }, () => {
    // (no view is culled on the GPU: a plain draw is a direct one, logged with its instances)
    GameObject.findObjectsOfType(Camera)[0]!.occlusionCulling = false;
    renderer("grid.glb");
  });
  grid.lods = {
    levels: [{ mesh: grid, error: 0, drawError: 0, triangles: source.indices.length / 3 }],
    occluder: null,
    bounds: [-1, -0.05, -1, 1, 0.05, 1],
    pixelError: 1,
    clusters: { key: "test", mesh: clusters },
  };
  const made = new Set<number>();
  const frame = async (): Promise<Drawn> => {
    reach.forget();
    await reach.frames(1);
    reach.host.readResults((opcode, data, at) => {
      if (opcode !== PIPELINE_DONE.opcode || data.getUint32(at + PIPELINE_DONE.fields.status.offset, true) !== STATUS_OK) return;
      const key = data.getUint32(at + PIPELINE_DONE.fields.keyHash.offset, true);
      if (/^clusters(Early|Late)$/.test(keyRangeLabel(key >>> 24))) made.add(key);
    });
    const plain = (pass: "geometry" | "colour"): number => reach.drawn(pass).reduce((sum, d) => sum + (d.indexed && d.count === source.indices.length ? d.instances : 0), 0);
    const bins = (pass: "geometry" | "colour"): number => reach.drawn(pass).filter((d) => !d.indexed && d.count === 0).length;
    // the sun's passes, each by what it drew of the grids: [plain instances, bins]
    const sun = new Map<number, [number, number]>();
    for (const d of reach.drawn("sun")) {
      const of = sun.get(d.passIndex) ?? [0, 0];
      if (d.indexed && d.count === source.indices.length) of[0] += d.instances;
      else if (!d.indexed && d.count === 0) of[1]++;
      sun.set(d.passIndex, of);
    }
    let sunPlain = 0, sunBins = 0, sunHoles = 0, sunBoth = 0;
    for (const [grids, binned] of sun.values()) {
      if (grids >= 2) binned === 0 ? sunPlain++ : sunBoth++;
      else if (grids === 1) binned === 0 ? sunHoles++ : sunBins++;
    }
    return { plain: plain("geometry"), plainColour: plain("colour"), bins: bins("geometry"), binsColour: bins("colour"), kernels: made.size, sunPlain, sunBins, sunHoles, sunBoth };
  };
  return {
    add: (props = {}) => renderer("grid.glb", props, 1),
    frame,
    async until(ready) {
      const drawn: Drawn[] = [];
      while (drawn.length < 300) {
        drawn.push(await frame());
        if (ready(drawn.at(-1)!)) return drawn;
      }
      throw new Error("what was waited for did not come in 300 frames");
    },
    replaceDevice() {
      made.clear();
      expect(reach.host.attachNullDevice()).toBe(STATUS_OK);
    },
  };
}

const byClusters = (d: Drawn): boolean => d.bins > 0 && d.binsColour > 0;
/** Both grids by their plain mesh in the geometry and the colour pass; one by its plain mesh and the other by its bin (early and late) in both. */
const allPlain = (d: Drawn): boolean => d.plain === 2 && d.plainColour === 2 && d.bins + d.binsColour === 0;
const oneByClusters = (d: Drawn): boolean => d.plain === 1 && d.plainColour === 1 && d.bins === 2 && d.binsColour === 2;
/**
 * FX35 (K57's end): the frames in which the second grid is drawn by neither path somewhere (the geometry pass, the
 * colour pass or a cascade the frame drew), or by both.
 */
const broken = (frames: readonly Drawn[]): Drawn[] => frames.filter((f) => !(allPlain(f) || oneByClusters(f)) || f.sunHoles + f.sunBoth !== 0);

describe("a mesh with clusters whose kernels are still to be made (K57)", { timeout: 60_000 }, () => {
  it("is drawn by its plain mesh in every frame until they and its bin's pipelines are, and by its clusters alone from then on", async () => {
    const g = await grids();
    expect(await g.frame()).toMatchObject({ plain: 1, plainColour: 1, bins: 0, kernels: 0 });
    g.add();
    const frames = await g.until(byClusters);
    const waiting = frames.filter((f) => f.kernels < KERNELS);
    expect(waiting.length, "frames without all the kernels").toBeGreaterThan(3);
    expect(waiting.filter((f) => !allPlain(f))).toEqual([]);
    // from its first row to its first clustered draw, and after: by its plain mesh or by its clusters in every pass,
    // never by neither (a bin whose pipeline is still to be made) and never by both
    for (let i = 0; i < 5; i++) frames.push(await g.frame());
    expect(broken(frames)).toEqual([]);
    expect(frames.at(-1)).toMatchObject({ plain: 1, plainColour: 1, bins: 2, binsColour: 2, kernels: KERNELS });
    // its shadow too: cast by its plain mesh into the cascades, then by its bin
    expect(frames.findIndex((f) => f.sunPlain > 0)).toBeGreaterThanOrEqual(0);
    expect(frames.findIndex((f) => f.sunBins > 0)).toBeGreaterThan(frames.findIndex((f) => f.sunPlain > 0));
  });

  it("is drawn by its plain mesh where the device has the kernels, until the pipelines of a bin no mesh drew yet are made", async () => {
    const g = await grids();
    const first = g.add();
    await g.until(byClusters);
    GameObject.destroy(first.node);
    r!.world.applyDestroys();
    await g.until((f) => f.plain === 1 && f.bins === 0);
    // a material no other mesh uses: its bin is keyed as no bin before it (drawn from both sides)
    g.add({ material: "two.material.json" });
    const frames = await g.until(byClusters);
    for (let i = 0; i < 3; i++) frames.push(await g.frame());
    // (its plain mesh has pipelines of its own to wait for, as any mesh with a material not drawn yet: no draw of it
    // before they are made, by either path)
    const whole = frames.findIndex(allPlain);
    expect(whole, "the first frame by its plain mesh").toBeGreaterThanOrEqual(0);
    expect(frames.slice(0, whole).filter((f) => f.bins + f.binsColour + f.sunBins + f.sunBoth !== 0)).toEqual([]);
    // from its first draw on: by its plain mesh, then by its clusters, never by neither and never by both
    expect(broken(frames.slice(whole))).toEqual([]);
    expect(frames.at(-1)).toMatchObject({ plain: 1, plainColour: 1, bins: 2, binsColour: 2 });
    expect(frames.some((f) => f.sunBins > 0)).toBe(true);
  });

  it("is drawn by its plain mesh again on another device, until that one has them", async () => {
    const g = await grids();
    g.add();
    await g.until(byClusters);
    g.replaceDevice();
    const frames = await g.until(byClusters);
    for (let i = 0; i < 3; i++) frames.push(await g.frame());
    const waiting = frames.filter((f) => f.kernels < KERNELS);
    // (the plain mesh's own pipelines are made again too: a frame before that draws neither grid, never one of the two)
    expect(waiting.filter(allPlain).length).toBeGreaterThan(3);
    expect(waiting.filter((f) => f.plain === 1 || f.plainColour === 1 || f.bins + f.binsColour !== 0)).toEqual([]);
    // FX35: nor after the kernels are made, while the bin's pipelines are: no pass draws one grid alone
    expect(frames.filter((f) => (f.plain === 1 && f.bins === 0) || (f.plainColour === 1 && f.binsColour === 0) || f.sunHoles + f.sunBoth !== 0)).toEqual([]);
    expect(frames.at(-1)).toMatchObject({ plain: 1, plainColour: 1, bins: 2, binsColour: 2 });
    expect(frames.some((f) => f.sunBins > 0)).toBe(true);
  });

  it("is not held plain by a pipeline that failed, whose core has nothing left to make all the same", async () => {
    const g = await grids(), { host } = r!;
    let failed = 0;
    const fail = (key: number): void => {
      const at = host.memory.call.args_ptr() >>> 0;
      host.memory.u32[at >>> 2] = key; // (of no pass's range)
      expect(host.warmRequest(at, 1)).toBe(STATUS_OK);
    };
    fail(0x0500_0000);
    g.add();
    await g.until(() => {
      host.readResults((opcode, data, at) => {
        if (opcode === PIPELINE_DONE.opcode && data.getUint32(at + PIPELINE_DONE.fields.status.offset, true) !== STATUS_OK) failed++;
      });
      return failed !== 0;
    });
    fail(0x0500_0001); // (and one while it waits)
    const frames = await g.until(byClusters);
    expect(frames.at(-1)).toMatchObject({ plain: 1, plainColour: 1, kernels: KERNELS });
  });

  it("is drawn by its plain mesh for good on a device that refused a kernel's pipeline, which is said once", async () => {
    // FX35: a kernel that failed is not waited for, and a mesh flagged then is drawn by neither path. What the host
    // hears of it is a pipeline of the early kernels' key range that failed, which this core is made to say with a key
    // of that range no kernel has (the wasm's null device refuses no kernel; `clusters_frame.rs` has the device refuse
    // the cut itself, and the record it then says).
    const g = await grids(), { host } = r!;
    const warn = vi.mocked(console.warn); // (the reach's spy)
    const said = (): string[] => warn.mock.calls.map((call) => String(call[0])).filter((text) => text.includes("refused the pipeline of a cluster kernel"));
    let early = 0;
    while (keyRangeLabel(early) !== "clustersEarly") early++;
    g.add();
    await g.frame(); // (the wait for the kernels is under way)
    const at = host.memory.call.args_ptr() >>> 0;
    host.memory.u32[at >>> 2] = ((early << 24) | 0x00ff_ffff) >>> 0;
    expect(host.warmRequest(at, 1)).toBe(STATUS_OK);
    const frames: Drawn[] = [];
    for (let i = 0; i < 60; i++) frames.push(await g.frame());
    expect(frames.at(-1)!.kernels, "the kernels the device did make").toBe(KERNELS);
    expect(frames.filter((f) => !allPlain(f) || f.sunBins + f.sunHoles + f.sunBoth !== 0)).toEqual([]);
    expect(said()).toHaveLength(1);
    expect(said()[0]).toContain("draw as plain meshes on this device");
    // a mesh that comes later is plain too, and nothing more is said
    g.add();
    const later: Drawn[] = [];
    for (let i = 0; i < 20; i++) later.push(await g.frame());
    expect(later.filter((f) => f.plain !== 3 || f.plainColour !== 3 || f.bins + f.binsColour !== 0)).toEqual([]);
    expect(said()).toHaveLength(1);
  });

  it("a renderer disabled from its first frame is drawn from the first frame it is enabled in, by its clusters (FX36)", async () => {
    const g = await grids();
    // (a material no other mesh uses: its bins are keyed as none before them, and nothing of it is drawn while it is hidden)
    const hidden = g.add({ material: "two.material.json" });
    hidden.enabled = false;
    const before: Drawn[] = [];
    for (let i = 0; i < 40; i++) before.push(await g.frame());
    expect(before.filter((f) => f.plain !== 1 || f.plainColour !== 1 || f.bins + f.binsColour !== 0)).toEqual([]);
    expect(before.at(-1)!.kernels, "the kernels are made for a mesh that is not shown yet").toBe(KERNELS);
    hidden.enabled = true;
    const frames: Drawn[] = [];
    for (let i = 0; i < 12; i++) frames.push(await g.frame());
    // its bins' pipelines were made while it was hidden: no frame draws the first grid alone in the geometry or the colour pass
    expect(frames.filter((f) => !oneByClusters(f))).toEqual([]);
    // nor a cascade: the frame it is shown in draws them again, with its bin
    expect(frames[0]!.sunBins).toBeGreaterThan(0);
    expect(frames.filter((f) => f.sunHoles + f.sunBoth !== 0)).toEqual([]);
  });

  it("and so where another mesh is drawn by its clusters already: both bins from its first shown frame, in the cascades too (FX36)", async () => {
    const g = await grids();
    g.add();
    await g.until(byClusters);
    for (let i = 0; i < 10; i++) await g.frame();
    const hidden = g.add({ material: "two.material.json" });
    hidden.enabled = false;
    for (let i = 0; i < 40; i++) expect(await g.frame()).toMatchObject({ plain: 1, plainColour: 1, bins: 2, binsColour: 2 });
    hidden.enabled = true;
    for (let i = 0; i < 12; i++) {
      const f = await g.frame();
      expect(f, `frame ${i}`).toMatchObject({ plain: 1, plainColour: 1, bins: 4, binsColour: 4, sunHoles: 0, sunBoth: 0 });
      // the frame it is shown in draws the cascades again: a bin a grid in each
      const cast = r!.drawn("sun").filter((d) => !d.indexed && d.count === 0).length;
      if (i === 0) expect([f.sunBins > 0, cast]).toEqual([true, 2 * f.sunBins]);
    }
  });

  // FX34's third gap: what the core asks for only once something is switched on, after the wait was over.
  it("is drawn by its plain mesh while Graphics.clusters is off, with no kernel made, and after it is switched on until they are", async () => {
    const g = await grids();
    Graphics.clusters = false;
    try {
      g.add();
      const off: Drawn[] = [];
      for (let i = 0; i < 30; i++) off.push(await g.frame());
      // (nothing is compiled for a World no view draws by clusters)
      expect(off.filter((f) => !allPlain(f) || f.kernels !== 0 || f.sunBins + f.sunHoles + f.sunBoth !== 0)).toEqual([]);
      Graphics.clusters = true;
      const frames = await g.until(byClusters);
      for (let i = 0; i < 3; i++) frames.push(await g.frame());
      expect(frames.filter((f) => f.kernels < KERNELS).length, "frames without all the kernels").toBeGreaterThan(3);
      expect(broken(frames)).toEqual([]);
      expect(frames.at(-1)).toMatchObject({ plain: 1, plainColour: 1, bins: 2, binsColour: 2, kernels: KERNELS });
    } finally {
      Graphics.clusters = true;
    }
  });

  it("casts by its plain mesh into the cascades of a tier switched to, until the shadow views' kernels are made", async () => {
    // the tier it starts on has no shadows: the core asks for the cameras' kernels alone (one with a single cascade has
    // local lights' maps, which the clusters cast into: K49)
    const g = await grids("Shadowless");
    g.add();
    await g.until(byClusters);
    const before = (await g.frame()).kernels;
    expect(before).toBeLessThan(KERNELS);
    Graphics.quality = "High";
    const frames = await g.until((f) => f.sunBins > 0);
    for (let i = 0; i < 3; i++) frames.push(await g.frame());
    expect(frames.at(-1)!.kernels).toBe(KERNELS);
    // no pass draws one grid alone: not the geometry or the colour pass, not a cascade
    expect(frames.filter((f) => (f.plain === 1 && f.bins === 0) || (f.plainColour === 1 && f.binsColour === 0) || f.sunHoles + f.sunBoth !== 0)).toEqual([]);
    expect(frames.some((f) => f.sunPlain > 0), "cast by its plain mesh meanwhile").toBe(true);
    expect(frames.at(-1)).toMatchObject({ plain: 1, plainColour: 1, bins: 2, binsColour: 2 });
  });

  // FX37: what a renderer looked at again keeps of its wait, and what starts one anew.
  it("is drawn by its clusters while a property of its material is set each frame", async () => {
    const g = await grids();
    const grid = g.add();
    await g.until(byClusters);
    grid.setMaterialProperty("roughness", 0.5);
    for (let i = 0; i < 40; i++) await g.frame(); // (whatever its own material's rows ask for is made)
    const frames: Drawn[] = [];
    for (let i = 0; i < 40; i++) {
      grid.setMaterialProperty("roughness", 0.5 + i / 100);
      frames.push(await g.frame());
    }
    expect(frames.filter((f) => f.bins === 0).length, "frames of 40 it was drawn plain in").toBe(0);
  });

  it("stays drawn by its clusters when the material of something else changes how it is drawn", async () => {
    const g = await grids();
    g.add();
    renderer("builtin:cube", { material: "two.material.json" }, 3);
    await g.until(byClusters);
    for (let i = 0; i < 40; i++) await g.frame();
    // (the cube's material turns to blend: `materialRows.ts` moves its version, and every renderer resolves again)
    const shared = Material.shared("two.material.json");
    shared.setFloat("opacity", 0.5);
    shared.setColor("color", new Color(1, 1, 1, 0.5));
    const frames: Drawn[] = [];
    for (let i = 0; i < 40; i++) frames.push(await g.frame());
    expect(frames.filter((f) => f.bins === 0).length, "frames it went back to its plain mesh for").toBe(0);
  });

  it("waits again when its own material changes how it is drawn: its bin has a key no bin had", async () => {
    const g = await grids();
    // (every renderer looks its model up again when a material changes how it is drawn: the first grid is to stay plain)
    GameObject.findObjectsOfType(MeshRenderer)[0]!.receiveDecals = false;
    g.add({ material: "own.material.json" });
    await g.until(byClusters);
    for (let i = 0; i < 10; i++) await g.frame();
    // its file is saved drawn from both sides: another pipeline for its plain mesh and for its bin, in every pass
    Assets.addSource(Assets.fromObject({ "own.material.json": material({ doubleSided: true }) }));
    Assets.notifyChanged("own.material.json");
    const frames: Drawn[] = [];
    for (let i = 0; i < 60; i++) frames.push(await g.frame());
    // (the renderers hear of the file a frame later: drawn as it was until then)
    const changed = frames.findIndex((f) => !oneByClusters(f)), whole = frames.findIndex(allPlain);
    expect(changed).toBeGreaterThanOrEqual(0);
    expect(changed).toBeLessThanOrEqual(1);
    // its plain mesh's pipelines are made first, as any mesh's of a material not drawn yet, and it has no bin meanwhile;
    // its bins' while it draws plain: by one of the two in every frame from then on
    expect(whole, "the first frame by its plain mesh").toBeGreaterThanOrEqual(changed);
    expect(frames.slice(changed, whole).filter((f) => f.bins + f.binsColour + f.sunBins + f.sunBoth !== 0)).toEqual([]);
    expect(broken(frames.slice(whole))).toEqual([]);
    expect(oneByClusters(frames.at(-1)!)).toBe(true);
  });

  it("casts by its plain mesh when it starts to cast, until its bin's shadow pipelines are made", async () => {
    const g = await grids();
    const grid = g.add({ material: "two.material.json", castShadows: false });
    await g.until(byClusters);
    for (let i = 0; i < 10; i++) await g.frame();
    grid.castShadows = true;
    const frames: Drawn[] = [];
    for (let i = 0; i < 60; i++) frames.push(await g.frame());
    const cast = frames.findIndex((f) => f.sunPlain + f.sunBins > 0);
    expect(frames[cast]!.sunPlain, "the first cascades it is in").toBeGreaterThan(0);
    expect(broken(frames.slice(cast))).toEqual([]);
    expect(frames.some((f) => f.sunBins > 0)).toBe(true);
  });

  it("is drawn by its plain mesh when it leaves an LODGroup, until the pipelines of its bin are made", async () => {
    const g = await grids();
    const group = GameObject.create("group");
    const levels = group.addBehavior(LODGroup, { levels: [0.0001], size: 2, fade: "none" } as never) as LODGroup;
    const grid = g.add({ material: "two.material.json" });
    await g.until(byClusters);
    // it joins the group, whose members draw plain, and the device is another: that one is asked for no bin of its
    grid.node.setParent(group);
    await g.until(allPlain);
    g.replaceDevice();
    for (let i = 0; i < 60; i++) await g.frame();
    expect(await g.frame()).toMatchObject({ plain: 2, plainColour: 2, bins: 0, binsColour: 0 });
    grid.node.setParent(levels.node.world.root);
    const frames = await g.until(byClusters);
    for (let i = 0; i < 3; i++) frames.push(await g.frame());
    expect(broken(frames)).toEqual([]);
  });

  it("is drawn by its plain mesh, which is said once, where the bins of the frame are all taken, and by its clusters once there is room", async () => {
    const g = await grids();
    // a frame has 4,096 bins, a material and a winding each: 2,048 surfaces, however their instances are turned
    const [grid] = injected.get("grid.glb") as readonly ModelMesh[];
    const surfaces = (name: string): ModelMesh["surfaces"] => Array.from({ length: 1100 }, (_, i) => ({ ...DEFAULT_SLOT, name: `${name} ${i}` }));
    for (const name of ["first.glb", "second.glb"]) injected.set(name, [{ ...grid!, name, surfaces: surfaces(name) }]);
    const said = (): string[] => vi.mocked(console.warn).mock.calls.map((call) => String(call[0])).filter((text) => text.includes("draw as plain meshes"));
    const first = renderer("first.glb", {}, 1);
    await g.until(byClusters);
    expect(said()).toEqual([]);
    renderer("second.glb", {}, 2);
    const both: Drawn[] = [];
    for (let i = 0; i < 40; i++) both.push(await g.frame());
    expect(both.at(-1)).toMatchObject({ plain: 2, plainColour: 2 });
    expect(said()).toHaveLength(1);
    expect(said()[0]).toContain("2,048");
    GameObject.destroy(first.node);
    r!.world.applyDestroys();
    await g.until((f) => f.plain === 1 && byClusters(f));
    expect(said()).toHaveLength(1);
  });
});
