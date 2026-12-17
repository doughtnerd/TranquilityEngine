// Cluster casters in the sun's cascades (ADR 0781 §7, T14), through the cluster culling's port (`ClusterScene`) and a
// cascaded generator's parts: the views and bins it asks for, the culling it records when the map binds, and the passes
// it draws on each layer after Babylon's.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import { Observable } from "@babylonjs/core/Misc/observable.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { NO_BIN, type ClusterScene, type ClusterViewState } from "../clusters/index";
import { allocationsIn } from "../../tests/allocationProfile";
import { ClusterShadows, clusterShadowsOf, type ClusterShadowCascades, type ClusterShadowDevice, type ClusterShadowLocal } from "./clusterShadows";

/* eslint-disable @typescript-eslint/no-explicit-any */

/** The port, recording what's asked of it. */
function fakeCulling() {
  const calls: unknown[][] = [];
  const views: { id: number; kind: string; state?: { planes: number[]; clip: number[]; eye: number[]; orthographic: boolean; pixelScale: number; pixelError: number; minSize: number; layers: number; pyramid: unknown } }[] = [];
  let bins = 0;
  const buffers = { pool: {}, clusters: {}, instances: {}, visible: {}, args: { label: "args" }, version: 1 };
  const culling = {
    /** Records nothing (an allocation test: what it records would count). */
    quiet: false,
    lost: false,
    buffers,
    addBin: () => (calls.push(["addBin", bins]), bins++),
    removeBin: (b: number) => void calls.push(["removeBin", b]),
    addView: (kind: string) => {
      const id = views.length;
      views.push({ id, kind });
      calls.push(["addView", kind, id]);
      return id;
    },
    removeView: (v: number) => void calls.push(["removeView", v]),
    setView: (v: number, s: ClusterViewState) => {
      if (culling.quiet) return;
      views[v]!.state = { planes: Array.from(s.planes), clip: Array.from(s.clip), eye: Array.from(s.eye), orthographic: s.orthographic, pixelScale: s.pixelScale, pixelError: s.pixelError, minSize: s.minSize, layers: s.layers, pyramid: s.pyramid };
      calls.push(["setView", v]);
    },
    encodeEarly: (encoder: unknown, v: number) => void (culling.quiet || calls.push(["encodeEarly", encoder, v])),
    argsOffset: (v: number, b: number) => v * 1000 + b * 16,
  };
  return { culling: culling as unknown as ClusterScene, calls, views };
}

function fakeDevice() {
  const samplers: any[] = [];
  const writes: { offset: number; floats: number[] }[] = [];
  const device: ClusterShadowDevice = {
    createBuffer: ({ label }) => ({ label, destroy: () => {} }) as any,
    createShaderModule: (d) => d,
    createComputePipeline: () => ({}),
    createBindGroup: (d: any) => ({ group: d.label, entries: d.entries }),
    createCommandEncoder: () => ({}),
    createBindGroupLayout: (d: any) => d,
    createPipelineLayout: (d: any) => d,
    createRenderPipelineAsync: async (d: any) => ({ pipeline: d.label, depthStencil: d.depthStencil, targets: d.fragment?.targets }),
    createSampler: (d: any) => (samplers.push(d), { sampler: `${d.addressModeU}/${d.addressModeV}` }),
    queue: {
      writeBuffer: (_b, offset, data, from = 0, size?: number) => {
        const bytes = data instanceof ArrayBuffer ? data : (data as ArrayBufferView).buffer;
        writes.push({ offset, floats: [...new Float32Array(bytes as ArrayBuffer, from, (size ?? (bytes as ArrayBuffer).byteLength - from) / 4)] });
      },
      submit: () => {},
    },
  };
  return { device, samplers, writes };
}

/** A render encoder: the passes begun on it, and what each drew. */
function fakeEngine() {
  const log: unknown[][] = [];
  const passes: { descriptor: any; calls: unknown[][]; ended: boolean }[] = [];
  const silent = { setPipeline: () => {}, setBindGroup: () => {}, drawIndirect: () => {}, end: () => {} };
  const engine = {
    frameId: 1,
    useReverseDepthBuffer: false,
    /** Records nothing (an allocation test). */
    quiet: false,
    _endCurrentRenderPass: () => void (engine.quiet || log.push(["endBabylonPass"])),
    _renderEncoder: {
      beginRenderPass: (descriptor: any) => {
        if (engine.quiet) return silent;
        const p = { descriptor: { ...descriptor, depthStencilAttachment: { ...descriptor.depthStencilAttachment } }, calls: [] as unknown[][], ended: false };
        passes.push(p);
        log.push(["beginRenderPass"]);
        return {
          setPipeline: (x: unknown) => void p.calls.push(["pipeline", x]),
          setBindGroup: (i: number, g: any, o?: number[]) => void p.calls.push(["group", i, g, o ? [...o] : undefined]),
          drawIndirect: (b: unknown, o: number) => void p.calls.push(["draw", b, o]),
          end: () => void (p.ended = true),
        };
      },
    },
  };
  return { engine, log, passes };
}

const ortho = (half: number, near: number, far: number, reversed = false) => {
  const view = Matrix.LookAtLH(new Vector3(0, 50, 0), Vector3.Zero(), new Vector3(0, 0, 1));
  const projection = Matrix.OrthoOffCenterLH(-half, half, -half, half, reversed ? far : near, reversed ? near : far, true);
  return { view, projection, transform: view.multiply(projection) };
};

/** A cascaded generator's parts, two cascades of a 1024 map. */
function fakeGenerator(scene: { getEngine(): unknown }) {
  const cascades = [ortho(10, 0, 100), ortho(40, 0, 100)];
  const map = {
    onBeforeBindObservable: new Observable<unknown>(),
    onAfterRenderObservable: new Observable<number>(),
    depthStencilTexture: { _hardwareTexture: { underlyingResource: { format: "depth32float", createView: (d: any) => ({ layer: d.baseArrayLayer, count: d.arrayLayerCount }) } } },
    getScene: () => scene,
    _currentLayer: 0,
  };
  const generator = {
    numCascades: 2,
    mapSize: 1024,
    filter: 7,
    depthClamp: true,
    bias: 0.01,
    normalBias: 0.02,
    cascades,
    map,
    getShadowMap: () => map,
    getCascadeTransformMatrix: (i: number) => cascades[i]?.transform ?? null,
    getCascadeProjectionMatrix: (i: number) => cascades[i]?.projection ?? null,
    getLight: () => ({ getDepthMinZ: () => 1, getDepthMaxZ: () => 100 }),
    _cachedDirection: { x: 0, y: -1, z: 0 },
    _getCamera: () => null,
  };
  return generator;
}

/**
 * A point light's cube (Poisson: the distance metric in a float colour, a depth buffer of six layers) or a spot light's
 * PCF map, as Babylon's shadow generator has them: the face being drawn looking along +X from (1, 2, 3).
 */
function fakeLocal(scene: { getEngine(): unknown }, cube: boolean, filter = cube ? 1 : 7) {
  const position = new Vector3(1, 2, 3);
  const view = Matrix.LookAtLH(position, position.add(new Vector3(1, 0, 0)), Vector3.Up());
  const projection = Matrix.PerspectiveFovLH(cube ? Math.PI / 2 : 0.8, 1, 0.5, 30, true);
  const texture = (format: string, what: string) => ({ _hardwareTexture: { underlyingResource: { format, createView: (d: any) => ({ [what]: d.baseArrayLayer, count: d.arrayLayerCount, dimension: d.dimension }) } } });
  const colour = texture("rgba16float", "colour");
  const map = {
    isCube: cube,
    depthStencilTexture: { isCube: cube, ...texture("depth24plus", "depth") },
    getInternalTexture: () => colour,
    getRenderSize: () => 512,
    getScene: () => scene,
  };
  return {
    filter,
    bias: 0.005,
    normalBias: 0.01,
    map,
    getShadowMap: () => map,
    transform: view.multiply(projection),
    getTransformMatrix() {
      return this.transform;
    },
    light: { getDepthMinZ: () => 0.5, getDepthMaxZ: () => 30 },
    getLight() {
      return this.light;
    },
    _projectionMatrix: projection,
    _cachedPosition: position,
    _getCamera: () => null,
  };
}
const local = (g: ReturnType<typeof fakeLocal>) => g as unknown as ClusterShadowLocal;

const settle = () => new Promise((r) => setTimeout(r, 0));
const inside = (planes: number[], p: readonly number[]) => {
  for (let i = 0; i < planes.length; i += 4) if (planes[i]! * p[0]! + planes[i + 1]! * p[1]! + planes[i + 2]! * p[2]! + planes[i + 3]! < 0) return false;
  return true;
};

describe("ClusterShadows", () => {
  let babylon: NullEngine;
  let scene: Scene;
  let shadows: ClusterShadows;
  let port: ReturnType<typeof fakeCulling>;
  let gpu: ReturnType<typeof fakeDevice>;
  let fake: ReturnType<typeof fakeEngine>;
  let mapScene: { getEngine(): unknown };

  beforeEach(() => {
    babylon = new NullEngine();
    scene = new Scene(babylon);
    port = fakeCulling();
    gpu = fakeDevice();
    fake = fakeEngine();
    mapScene = { getEngine: () => fake.engine };
    shadows = ClusterShadows.attach(scene, port.culling, gpu.device);
  });
  afterEach(() => {
    shadows.dispose();
    babylon.dispose();
  });

  const opaque = (name: string) => new PBRMaterial(name, scene);
  const cutout = (name: string, uvSet = 0) => {
    const m = new PBRMaterial(name, scene);
    m.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHATEST;
    m.alphaCutOff = 0.3;
    const t = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
    t.coordinatesIndex = uvSet;
    t.hasAlpha = true;
    m.albedoTexture = t;
    return m;
  };
  /** Its texture on the GPU, as WebGPU leaves it once loaded (the null engine makes none). */
  const uploaded = (m: PBRMaterial, view: string) => {
    const internal = m.albedoTexture!.getInternalTexture() as any;
    internal._hardwareTexture = { view };
    internal.isReady = true;
  };
  const blended = (name: string) => {
    const m = new PBRMaterial(name, scene);
    m.alpha = 0.5;
    return m;
  };

  // ADR 0781 wave 5: point and spot lights' maps, face by face (`LocalShadowClusters`, driven by `localShadows.ts`).
  // First in the file: each test's fakes are new closures, and after the cascades' tests the call sites in `afterFace` see so
  // many that V8 compiles them differently and the allocation test below counts what that allocates (a running engine has
  // one of each; measured: the test passes alone and after this describe's tests, and fails after the cascades').
  describe("point and spot lights' maps", () => {
    it("draws into a spot light's PCF or PCSS map and a point light's distance cube, once their pipelines are made and something casts", async () => {
      const spot = fakeLocal(mapScene, false), lamp = fakeLocal(mapScene, true);
      expect(shadows.canDraw(local(spot))).toBe(false); // no cluster caster yet
      shadows.shadowBin(opaque("a"));
      expect(shadows.canDraw(local(spot))).toBe(false); // its pipelines are being made
      expect(shadows.canDraw(local(lamp))).toBe(false);
      await settle();
      expect(shadows.canDraw(local(spot))).toBe(true);
      expect(shadows.canDraw(local(lamp))).toBe(true);
      // Kinds it can't draw: a spot's colour-metric map (Poisson), a cube that isn't a distance (PCF), an exponential cube.
      expect(shadows.canDraw(local(fakeLocal(mapScene, false, 1)))).toBe(false);
      expect(shadows.canDraw(local(fakeLocal(mapScene, true, 7)))).toBe(false);
      expect(shadows.canDraw(local(fakeLocal(mapScene, true, 4)))).toBe(false);
      shadows.setActive(false);
      expect(shadows.canDraw(local(spot))).toBe(false);
    });

    it("grants each face drawn this frame a culling view of its own from a pool, made as needed, and no more than the pool", () => {
      const a = fakeLocal(mapScene, true), b = fakeLocal(mapScene, true);
      shadows.shadowBin(opaque("a"));
      shadows.canDraw(local(a));
      shadows.canDraw(local(b));
      expect(shadows.claim(local(a), 1, [true, false, true, false, false, false])).toBe(true);
      expect(port.views.map((v) => v.kind)).toEqual(["shadow", "shadow"]);
      expect(shadows.claim(local(b), 1, [true, true, true, true, true, true])).toBe(true);
      expect(port.views).toHaveLength(8);
      // The pool is spent this frame: a map with one more face to draw casts classic.
      expect(shadows.claim(local(a), 1, [true, false, false, false, false, false])).toBe(false);
      // The next frame grants them again, from the same views.
      expect(shadows.claim(local(a), 2, [true, true, true, true, true, true])).toBe(true);
      expect(shadows.claim(local(b), 2, [true, true, false, false, false, false])).toBe(true);
      expect(port.views).toHaveLength(8);
      expect(shadows.claim(local(b), 2, [true, true, true, true, true, true])).toBe(false);
    });

    it("culls a granted face once a frame, as Babylon starts it: perspective, its error over the distance from the light", async () => {
      const g = fakeLocal(mapScene, false);
      shadows.shadowBin(opaque("a"));
      shadows.canDraw(local(g));
      await settle();
      expect(shadows.canDraw(local(g))).toBe(true);
      shadows.beforeFace(local(g), 0); // not granted: nothing
      expect(port.calls.some((c) => c[0] === "encodeEarly")).toBe(false);
      shadows.claim(local(g), fake.engine.frameId, [true]);
      shadows.beforeFace(local(g), 0);
      shadows.beforeFace(local(g), 0); // its readiness check, or the movers' pass: culled already
      const cull = port.calls.filter((c) => c[0] === "setView" || c[0] === "encodeEarly");
      expect(cull.map((c) => c[0])).toEqual(["setView", "encodeEarly"]);
      expect(cull[1]![1]).toBe(fake.engine._renderEncoder);
      const state = port.views[0]!.state!;
      expect(state.orthographic).toBe(false);
      expect(state.eye).toEqual([1, 2, 3]);
      expect(state.clip).toEqual([...g.getTransformMatrix().m].map(Math.fround));
      // Pixels per unit of error at distance 1: the map's size × the projection's [1][1] / 2.
      expect(state.pixelScale).toBeCloseTo((512 * g._projectionMatrix.m[5]!) / 2, 3);
      expect([state.minSize, state.pyramid]).toEqual([0, null]);
      // All six sides: in front of the light within its cone and range, not behind it nor past its far plane.
      expect(state.planes).toHaveLength(24);
      expect(inside(state.planes, [10, 2, 3])).toBe(true);
      expect(inside(state.planes, [-5, 2, 3])).toBe(false);
      expect(inside(state.planes, [40, 2, 3])).toBe(false);
      expect(inside(state.planes, [10, 20, 3])).toBe(false);
      // Its depth slot, after the cascades': the face's matrix, the light's position (w = 1), biases, depth values.
      const slot = gpu.writes.find((w) => w.offset === 16 * 256)!;
      expect(slot.floats.slice(0, 16)).toEqual([...g.getTransformMatrix().m].map(Math.fround));
      expect(slot.floats.slice(16)).toEqual([1, 2, 3, 1, Math.fround(0.005), Math.fround(0.01), 0.5, 30.5]);
      fake.engine.frameId++;
      shadows.beforeFace(local(g), 0); // granted last frame, not this one
      expect(port.calls.filter((c) => c[0] === "encodeEarly")).toHaveLength(1);
    });

    it("draws a spot face's bins into its depth after Babylon's pass", async () => {
      const g = fakeLocal(mapScene, false);
      const still = shadows.shadowBin(opaque("a"))!, moving = shadows.shadowBin(opaque("a"), true)!;
      shadows.canDraw(local(g));
      await settle();
      expect(shadows.canDraw(local(g))).toBe(true);
      shadows.claim(local(g), fake.engine.frameId, [true]);
      shadows.afterFace(local(g), 0, "all"); // not culled yet: nothing
      expect(fake.passes).toHaveLength(0);
      shadows.beforeFace(local(g), 0);
      shadows.afterFace(local(g), 0, "all");
      expect(fake.passes).toHaveLength(1);
      const pass = fake.passes[0]!;
      expect(pass.descriptor).toEqual({ colorAttachments: [], depthStencilAttachment: { view: { depth: 0, count: 1, dimension: "2d" }, depthLoadOp: "load", depthStoreOp: "store" } });
      expect(pass.ended).toBe(true);
      expect(pass.calls.filter((c) => c[0] === "draw").map((c) => c[2])).toEqual([still * 16, moving * 16]); // view 0's
      expect(pass.calls.find((c) => c[0] === "group" && c[1] === 1)![3]).toEqual([16 * 256]);
    });

    it("draws a cube face into its colour and depth layers: still bins with the static casters, moving ones over the cache by the minimum", async () => {
      const g = fakeLocal(mapScene, true);
      const still = shadows.shadowBin(opaque("a"))!, moving = shadows.shadowBin(opaque("a"), true)!;
      shadows.canDraw(local(g));
      await settle();
      expect(shadows.canDraw(local(g))).toBe(true);
      shadows.claim(local(g), fake.engine.frameId, [false, false, false, true, false, false]);
      shadows.beforeFace(local(g), 3);
      for (const which of ["still", "moving", "all"] as const) shadows.afterFace(local(g), 3, which);
      expect(fake.passes).toHaveLength(3);
      for (const p of fake.passes) {
        expect(p.descriptor.colorAttachments).toEqual([{ view: { colour: 3, count: 1, dimension: "2d" }, loadOp: "load", storeOp: "store" }]);
        expect(p.descriptor.depthStencilAttachment.view).toEqual({ depth: 3, count: 1, dimension: "2d" });
      }
      const drawn = (p: (typeof fake.passes)[number]) => p.calls.filter((c) => c[0] === "draw").map((c) => (c[2] as number) / 16);
      expect(fake.passes.map(drawn)).toEqual([[still], [moving], [still, moving]]);
      const blendOf = (p: (typeof fake.passes)[number]) => (p.calls.find((c) => c[0] === "pipeline")![1] as any).targets[0].blend;
      expect(blendOf(fake.passes[0]!)).toBeUndefined();
      expect(blendOf(fake.passes[1]!)).toEqual({ color: { operation: "min", srcFactor: "one", dstFactor: "one" }, alpha: { operation: "min", srcFactor: "one", dstFactor: "one" } });
      expect(blendOf(fake.passes[2]!)).toBeUndefined();
      expect((fake.passes[0]!.calls.find((c) => c[0] === "pipeline")![1] as any).targets[0].format).toBe("rgba16float");
      // Faces not granted draw nothing.
      shadows.afterFace(local(g), 0, "all");
      expect(fake.passes).toHaveLength(3);
    });

    it("tells which faces missed a cutout whose texture was loading, once", async () => {
      const g = fakeLocal(mapScene, true);
      shadows.shadowBin(cutout("leaf"));
      shadows.canDraw(local(g));
      await settle();
      expect(shadows.canDraw(local(g))).toBe(true);
      shadows.claim(local(g), fake.engine.frameId, [false, true, false, false, false, false]);
      shadows.beforeFace(local(g), 1);
      shadows.afterFace(local(g), 1, "all");
      expect(shadows.missedFaces(local(g))).toBe(0b10);
      expect(shadows.missedFaces(local(g))).toBe(0);
    });

    it("allocates nothing in a steady frame drawing a cube's and a spot's faces (W1-A)", async () => {
      const lamp = fakeLocal(mapScene, true), spot = fakeLocal(mapScene, false);
      shadows.shadowBin(opaque("a"));
      shadows.shadowBin(opaque("a"), true);
      shadows.canDraw(local(lamp));
      shadows.canDraw(local(spot));
      await settle();
      const drawing = [true, false, true, false, false, true], one = [true];
      const box = [0.5, 0.25, 0.75, 1.5, 1.25, 1.75];
      (port.culling as unknown as { quiet: boolean }).quiet = true;
      fake.engine.quiet = true;
      const writeBuffer = gpu.device.queue.writeBuffer;
      gpu.device.queue.writeBuffer = () => {};
      // The fakes record what they're asked; emptied now and then, outside what's measured.
      const run = (frames: number): void => {
        for (let i = 0; i < frames; i++) {
          const frame = ++fake.engine.frameId;
          shadows.note(box);
          shadows.frameBoxes(frame);
          for (const [g, faces] of [[lamp, drawing], [spot, one]] as const) {
            if (!shadows.canDraw(local(g)) || !shadows.claim(local(g), frame, faces)) throw new Error("not drawn");
            for (let f = 0; f < faces.length; f++) {
              if (!faces[f]) continue;
              shadows.beforeFace(local(g), f);
              shadows.afterFace(local(g), f, g === lamp ? "still" : "all");
              if (g === lamp) shadows.afterFace(local(g), f, "moving");
            }
          }
        }
        port.calls.length = 0;
        fake.passes.length = 0;
        fake.log.length = 0;
        gpu.writes.length = 0;
      };
      run(20000);
      const measure = () => allocationsIn(/render\/(babylon\/clusterShadows|clusters\/depthDraw)\.ts/, () => run(400));
      let found = await measure();
      for (let i = 0; i < 4 && found.length; i++) {
        await new Promise((r) => setTimeout(r, 50));
        run(2000);
        found = await measure();
      }
      gpu.device.queue.writeBuffer = writeBuffer;
      expect(found).toEqual([]);
    });

    it("hands the point and spot lights where still cluster casters came or went, once a frame, and where moving ones stand", () => {
      const a = [0, 0, 0, 1, 1, 1], b = [5, 5, 5, 6, 6, 6];
      shadows.note(a);
      const changed = (frame: number) => {
        const boxes = shadows.frameBoxes(frame);
        return boxes.changes.slice(0, boxes.changeCount);
      };
      expect(changed(1)).toEqual(a);
      expect(changed(1)).toEqual(a); // asked again the same frame
      shadows.note(b);
      expect(changed(1)).toEqual(a);
      expect(changed(2)).toEqual(b);
      expect(changed(3)).toEqual([]);
      // Past as many as are told apart, the box that holds everything.
      for (let i = 0; i < 300; i++) shadows.note(a);
      expect(changed(4)).toEqual([-1e30, -1e30, -1e30, 1e30, 1e30, 1e30]);
      shadows.mover(b);
      expect([...shadows.frameBoxes(3).movers]).toEqual(b);
      shadows.clearMovers();
      expect([...shadows.frameBoxes(3).movers]).toEqual([]);
    });
  });

  it("is the scene's own, until a new one is attached or it's disposed", () => {
    expect(clusterShadowsOf(scene)).toBe(shadows);
    const again = ClusterShadows.attach(scene, port.culling, gpu.device);
    expect(clusterShadowsOf(scene)).toBe(again);
    again.dispose();
    expect(clusterShadowsOf(scene)).toBeNull();
  });

  it("bins every opaque surface together, each cutout material apart, and blended ones nowhere", () => {
    const a = opaque("a"), b = opaque("b"), leaf = cutout("leaf"), bark = cutout("bark");
    const binA = shadows.shadowBin(a);
    expect(shadows.shadowBin(b)).toBe(binA);
    const binLeaf = shadows.shadowBin(leaf);
    expect(binLeaf).not.toBe(binA);
    expect(shadows.shadowBin(leaf)).toBe(binLeaf);
    expect(shadows.shadowBin(bark)).not.toBe(binLeaf);
    expect(shadows.shadowBin(blended("glass"))).toBe(NO_BIN);
    // Its alpha read from the second UV set, which the cluster vertex hasn't: it casts classic.
    expect(shadows.shadowBin(cutout("decal", 1))).toBeNull();
    expect(port.calls.filter((c) => c[0] === "addBin")).toHaveLength(3);

    shadows.releaseShadowBin(a);
    shadows.releaseShadowBin(leaf);
    expect(port.calls.some((c) => c[0] === "removeBin")).toBe(false);
    shadows.releaseShadowBin(b);
    shadows.releaseShadowBin(leaf);
    expect(port.calls.filter((c) => c[0] === "removeBin").map((c) => c[1])).toEqual([binA, binLeaf]);
  });

  it("makes a shadow view per cascade and culls them all when the map binds, with this frame's boxes", () => {
    const g = fakeGenerator(mapScene);
    shadows.shadowBin(opaque("a"));
    expect(shadows.follow(g as unknown as ClusterShadowCascades, [3, 4, 5], { minSize: 0.01, pixelError: 0.5 }, null)).toBe(true);
    expect(port.views.map((v) => v.kind)).toEqual(["shadow", "shadow"]);
    g.map.onBeforeBindObservable.notifyObservers(g.map);
    const cull = port.calls.filter((c) => c[0] === "setView" || c[0] === "encodeEarly");
    expect(cull.map((c) => [c[0], c[c.length - 1]])).toEqual([["setView", 0], ["setView", 1], ["encodeEarly", 0], ["encodeEarly", 1]]);
    expect(cull[2]![1]).toBe(fake.engine._renderEncoder);
    expect(fake.log[0]).toEqual(["endBabylonPass"]); // compute outside Babylon's pass

    const near = port.views[0]!.state!, far = port.views[1]!.state!;
    expect(near.orthographic).toBe(true);
    expect(near.pyramid).toBeNull();
    expect(near.clip).toEqual([...g.cascades[0]!.transform.m]);
    // A texel is the cascade's height (20, 80) over 1024: the error in texels.
    expect(near.pixelScale).toBeCloseTo(1024 / 20, 4);
    expect(far.pixelScale).toBeCloseTo(1024 / 80, 4);
    expect(near.pixelError).toBe(0.5);
    expect([near.eye, near.minSize, near.layers >>> 0]).toEqual([[3, 4, 5], 0.01, 0xffffffff]);

    // Depth clamped: four sides and the far one; what lies between the light and the box still casts.
    expect(near.planes).toHaveLength(20);
    expect(inside(near.planes, [9, 0, 9])).toBe(true);
    expect(inside(near.planes, [0, 500, 0])).toBe(true);
    expect(inside(near.planes, [0, -60, 0])).toBe(false);
    expect(inside(near.planes, [12, 0, 0])).toBe(false);
    // Padded by two texels and the normal bias.
    expect(inside(near.planes, [10.05, 0, 0])).toBe(true);
    expect(inside(far.planes, [12, 0, 0])).toBe(true);
  });

  it("keeps the light side without depth clamping (PCSS), and finds the sides with reversed depth", () => {
    const g = fakeGenerator(mapScene);
    g.filter = 8; // PCSS: no clamp
    shadows.follow(g as unknown as ClusterShadowCascades, null, { minSize: 0, pixelError: 1 }, null);
    g.map.onBeforeBindObservable.notifyObservers(g.map);
    const planes = port.views[0]!.state!.planes;
    expect(planes).toHaveLength(24);
    expect(inside(planes, [0, 500, 0])).toBe(false);
    expect(inside(planes, [0, 40, 0])).toBe(true);

    fake.engine.useReverseDepthBuffer = true;
    fake.engine.frameId++;
    g.cascades[0] = ortho(10, 0, 100, true);
    g.map.onBeforeBindObservable.notifyObservers(g.map);
    const reversed = port.views[0]!.state!.planes;
    expect([inside(reversed, [0, 500, 0]), inside(reversed, [0, 40, 0]), inside(reversed, [0, -60, 0]), inside(reversed, [12, 0, 0])]).toEqual([false, true, false, false]);
  });

  it("culls once a frame, however often the map binds (its readiness check binds it too)", () => {
    const g = fakeGenerator(mapScene);
    shadows.follow(g as unknown as ClusterShadowCascades, null, { minSize: 0, pixelError: 1 }, null);
    g.map.onBeforeBindObservable.notifyObservers(g.map);
    g.map.onBeforeBindObservable.notifyObservers(g.map);
    expect(port.calls.filter((c) => c[0] === "encodeEarly")).toHaveLength(2);
    fake.engine.frameId++;
    g.map.onBeforeBindObservable.notifyObservers(g.map);
    expect(port.calls.filter((c) => c[0] === "encodeEarly")).toHaveLength(4);
  });

  it("draws each bin of the layer Babylon just drew, in its own pass on that layer's depth, with the layer's bias", async () => {
    const g = fakeGenerator(mapScene);
    const a = opaque("a"), leaf = cutout("leaf");
    const binA = shadows.shadowBin(a)!, binLeaf = shadows.shadowBin(leaf)!;
    uploaded(leaf, "leaf view");
    shadows.follow(g as unknown as ClusterShadowCascades, null, { minSize: 0, pixelError: 1 }, null);
    g.map.onBeforeBindObservable.notifyObservers(g.map);
    expect(shadows.casting).toBe(false); // its pipelines are being made
    await settle();
    expect(shadows.casting).toBe(true);

    g.map._currentLayer = 1;
    g.normalBias = 0.08; // `cascadeBias.ts` sets each layer's
    g.map.onAfterRenderObservable.notifyObservers(0);
    expect(fake.passes).toHaveLength(1);
    const pass = fake.passes[0]!;
    expect(pass.descriptor).toEqual({ depthStencilAttachment: { view: { layer: 1, count: 1 }, depthLoadOp: "load", depthStoreOp: "store" }, colorAttachments: [] });
    expect(pass.ended).toBe(true);
    const draws = pass.calls.filter((c) => c[0] === "draw");
    expect(draws).toEqual([["draw", port.culling.buffers.args, 1000 + binA * 16], ["draw", port.culling.buffers.args, 1000 + binLeaf * 16]]);
    const pipelines = pass.calls.filter((c) => c[0] === "pipeline").map((c) => (c[1] as any).pipeline);
    expect(pipelines).toEqual(["cluster depth", "cluster depth cutout"]);
    const cutoutGroup = pass.calls.find((c) => c[0] === "group" && c[1] === 2)![2] as any;
    expect(cutoutGroup.entries.map((e: any) => e.resource)[0]).toBe("leaf view");
    expect(gpu.samplers[0]).toMatchObject({ addressModeU: "clamp-to-edge", addressModeV: "clamp-to-edge", magFilter: "linear" });
    // Slot 1 (the second cascade): its matrix, the light, depth and normal bias, Babylon's depth values (min, min + max).
    const slot = gpu.writes.find((w) => w.offset === 256)!;
    expect(slot.floats.slice(0, 16)).toEqual([...g.cascades[1]!.transform.m].map(Math.fround));
    expect(slot.floats.slice(16)).toEqual([0, -1, 0, 0, Math.fround(0.01), Math.fround(0.08), 1, 101]);
    // The cut-off and UV matrix of the leaf.
    const leafValues = gpu.writes.find((w) => w.floats.length === 20)!;
    expect(leafValues.floats[16]).toBe(Math.fround(0.3));
  });

  /** A kept cascaded map's side, as `cascadeCache.ts` has it. */
  const keptCascades = () => {
    const kept = { pass: "all" as "all" | "still" | "moving", moreMovers: null as ((layer: number, out: number[]) => void) | null, wanted: () => kept.pass };
    return kept;
  };
  const drawnBins = (p: (typeof fake.passes)[number]) => p.calls.filter((c) => c[0] === "draw").map((c) => ((c[2] as number) % 1000) / 16);

  it("bins still and moving casters apart: still bins in a kept cascade's still pass, movers' in its movers pass, both otherwise", async () => {
    const g = fakeGenerator(mapScene);
    const a = opaque("a"), leaf = cutout("leaf");
    uploaded(leaf, "leaf view");
    const still = shadows.shadowBin(a)!, moving = shadows.shadowBin(a, true)!;
    const leafStill = shadows.shadowBin(leaf)!, leafMoving = shadows.shadowBin(leaf, true)!;
    expect(new Set([still, moving, leafStill, leafMoving]).size).toBe(4);
    expect(shadows.shadowBin(opaque("b"), true)).toBe(moving); // movers of every opaque material share one too
    expect(shadows.shadowBin(blended("glass"), true)).toBe(NO_BIN);
    expect(shadows.shadowBin(cutout("decal", 1), true)).toBeNull();
    const kept = keptCascades();
    shadows.follow(g as unknown as ClusterShadowCascades, null, { minSize: 0, pixelError: 1 }, kept);
    g.map.onBeforeBindObservable.notifyObservers(g.map);
    await settle();
    fake.engine.frameId++;
    g.map.onBeforeBindObservable.notifyObservers(g.map);
    for (const pass of ["still", "moving", "all"] as const) {
      kept.pass = pass;
      g.map.onAfterRenderObservable.notifyObservers(0);
    }
    expect(fake.passes.map(drawnBins)).toEqual([[still, leafStill], [moving, leafMoving], [still, moving, leafStill, leafMoving]]);

    // Released: the moving opaque bin goes with its last surface, the still one stays.
    shadows.releaseShadowBin(a, true);
    expect(port.calls.some((c) => c[0] === "removeBin")).toBe(false);
    shadows.releaseShadowBin(opaque("b"), true);
    expect(port.calls.filter((c) => c[0] === "removeBin").map((c) => c[1])).toEqual([moving]);
  });

  it("redraws every kept cascade once its pipelines are made, or after a pass it couldn't draw", async () => {
    const g = fakeGenerator(mapScene);
    const leaf = cutout("leaf");
    shadows.shadowBin(leaf);
    shadows.follow(g as unknown as ClusterShadowCascades, null, { minSize: 0, pixelError: 1 }, null);
    g.map.onBeforeBindObservable.notifyObservers(g.map);
    g.map.onAfterRenderObservable.notifyObservers(0); // not made yet: drawn without them
    const out: number[] = [];
    shadows.changes(out);
    expect(out).toEqual([]);
    await settle();
    fake.engine.frameId++;
    g.map.onBeforeBindObservable.notifyObservers(g.map);
    shadows.changes(out);
    expect(out).toEqual([-1e30, -1e30, -1e30, 1e30, 1e30, 1e30]);

    // Its texture isn't on the GPU yet: the leaf's bin waits, and the cascades redraw when it's there.
    out.length = 0;
    g.map.onAfterRenderObservable.notifyObservers(0);
    expect(fake.passes.at(-1)!.calls.filter((c) => c[0] === "draw")).toEqual([]);
    shadows.changes(out);
    expect(out).toHaveLength(6);
  });

  /** A new frame: the map followed (as `shadowPasses.ts` does each frame) and bound, so this frame's culling runs. */
  const bind = (g: ReturnType<typeof fakeGenerator>, kept: ReturnType<typeof keptCascades> | null = null) => {
    shadows.follow(g as unknown as ClusterShadowCascades, null, { minSize: 0, pixelError: 1 }, kept);
    fake.engine.frameId++;
    g.map.onBeforeBindObservable.notifyObservers(g.map);
  };
  const EVERYWHERE = [-1e30, -1e30, -1e30, 1e30, 1e30, 1e30];

  it("hands the kept cascades where still casters came or went, and the movers reaching each cascade", async () => {
    const g = fakeGenerator(mapScene);
    shadows.shadowBin(opaque("a"));
    const kept = keptCascades();
    shadows.follow(g as unknown as ClusterShadowCascades, null, { minSize: 0, pixelError: 1 }, kept);
    const out: number[] = [];
    shadows.note([9, -1, -1, 11, 1, 1]);
    shadows.changes(out);
    expect(out).toEqual([9, -1, -1, 11, 1, 1]);
    out.length = 0;
    shadows.changes(out);
    expect(out).toEqual([]);

    // Movers this frame: one in the near cascade (x and z within 10), one only in the far one (within 40).
    shadows.clearMovers();
    shadows.mover([-1, -1, -1, 1, 1, 1]);
    shadows.mover([20, -1, -1, 22, 1, 1]);
    const movers = (layer: number) => {
      const o: number[] = [];
      kept.moreMovers!(layer, o);
      return o;
    };
    // Not drawn into the map yet (its pipelines are being made): the classic casters cast, no cluster mover.
    g.map.onBeforeBindObservable.notifyObservers(g.map);
    expect(movers(0)).toEqual([]);
    await settle();
    bind(g, kept);
    expect(movers(0)).toEqual([-1, -1, -1, 1, 1, 1]);
    expect(movers(1)).toEqual([-1, -1, -1, 1, 1, 1, 20, -1, -1, 22, 1, 1]);
    shadows.clearMovers();
    expect(movers(1)).toEqual([]);

    // More than it tells apart: everywhere.
    shadows.changes(out); // the redraw when they started being drawn
    out.length = 0;
    for (let i = 0; i < 300; i++) shadows.note([0, 0, 0, 1, 1, 1]);
    shadows.changes(out);
    expect(out).toEqual(EVERYWHERE);
    // A map no longer followed takes its movers back.
    shadows.unfollow(g as unknown as ClusterShadowCascades);
    expect(kept.moreMovers).toBeNull();
  });

  it("draws nothing while no view draws clusters, and redraws every kept cascade when it stops and starts", async () => {
    const g = fakeGenerator(mapScene);
    shadows.shadowBin(opaque("a"));
    shadows.follow(g as unknown as ClusterShadowCascades, null, { minSize: 0, pixelError: 1 }, keptCascades());
    g.map.onBeforeBindObservable.notifyObservers(g.map);
    await settle();
    bind(g);
    expect(shadows.drawsInto(g as unknown as ClusterShadowCascades)).toBe(true);
    expect(shadows.drawsInto(fakeGenerator(mapScene) as unknown as ClusterShadowCascades)).toBe(false); // not followed
    const out: number[] = [];
    shadows.changes(out);
    expect(out).toEqual(EVERYWHERE); // started: the classic casters of cluster instances leave the cascades

    shadows.setActive(false);
    expect(shadows.drawsInto(g as unknown as ClusterShadowCascades)).toBe(false);
    const culled = port.calls.filter((c) => c[0] === "encodeEarly").length;
    bind(g);
    g.map.onAfterRenderObservable.notifyObservers(0);
    expect(port.calls.filter((c) => c[0] === "encodeEarly")).toHaveLength(culled);
    expect(fake.passes).toHaveLength(0);
    out.length = 0;
    shadows.changes(out);
    expect(out).toEqual(EVERYWHERE); // stopped: they come back
    bind(g);
    out.length = 0;
    shadows.changes(out);
    expect(out).toEqual([]);

    shadows.setActive(true);
    bind(g);
    expect(shadows.drawsInto(g as unknown as ClusterShadowCascades)).toBe(true);
    shadows.changes(out);
    expect(out).toEqual(EVERYWHERE);
    g.map.onAfterRenderObservable.notifyObservers(0);
    expect(fake.passes).toHaveLength(1);
  });

  it("lets a map's views go once it's no longer followed, and hooks a generator's new map", () => {
    const g = fakeGenerator(mapScene);
    shadows.follow(g as unknown as ClusterShadowCascades, null, { minSize: 0, pixelError: 1 }, null);
    const next = fakeGenerator(mapScene);
    (g as any).getShadowMap = () => next.map;
    shadows.follow(g as unknown as ClusterShadowCascades, null, { minSize: 0, pixelError: 1 }, null);
    expect(g.map.onBeforeBindObservable.hasObservers()).toBe(false);
    expect(next.map.onBeforeBindObservable.hasObservers()).toBe(true);
    // The generator cleared its map's observers (it does when it sets the map up again): hooked again.
    next.map.onBeforeBindObservable.clear();
    shadows.follow(g as unknown as ClusterShadowCascades, null, { minSize: 0, pixelError: 1 }, null);
    expect(next.map.onBeforeBindObservable.hasObservers()).toBe(true);

    const out: number[] = [];
    for (let i = 0; i < 4; i++) shadows.changes(out);
    expect(port.calls.filter((c) => c[0] === "removeView").map((c) => c[1])).toEqual([0, 1]);
    expect(next.map.onBeforeBindObservable.hasObservers()).toBe(false);
  });
});
