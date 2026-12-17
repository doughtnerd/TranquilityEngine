// ADR 0782 §4 "The cluster path" (wave 5, T25), the Babylon side: a scene's cluster culling gets one shadow view per
// virtual view, culled with the view's eye and footprint before its pairs; the casters' boxes go to the core's dirty
// marking; nothing is drawn while the scene draws no clusters; a steady frame adds no view and makes nothing. On a fake
// device (the kernels only run in a browser).
import { describe, expect, it } from "vitest";
import type { ClusterScene, ClusterViewState } from "../clusters/index";
import type { GpuCommands, GpuEncoder } from "../gpuKernels/commands";
import type { GpuBuffer, GpuDevice } from "../gpuKernels/webgpu";
import { Graphics } from "../Graphics";
import { VIRTUAL_SHADOW_TIERS } from "../lights/virtualShadowRules";
import { createVirtualShadows, type VirtualShadows } from "../vsm/index";
import { ClusterShadows, type ClusterCasterBoxes, type ClusterShadowDevice } from "./clusterShadows";
import { VirtualShadowClusters, virtualShadowClustersDrawn, type VsmClusterSource } from "./virtualShadowClusters";
import type { Scene } from "@babylonjs/core/scene.js";

/* eslint-disable @typescript-eslint/no-explicit-any */
function fakeDevice() {
  const made = { buffers: 0, groups: 0, pipelines: 0 };
  const device = {
    createBuffer: ({ size, label }: { size: number; label: string }) => (made.buffers++, { label, size, destroy: () => {} }),
    createTexture: (d: any) => ({ ...d, destroy: () => {}, createView: () => ({}) }),
    createShaderModule: (d: { label: string }) => ({ label: d.label, getCompilationInfo: async () => ({ messages: [] }) }),
    createBindGroupLayout: (d: any) => d,
    createPipelineLayout: (d: any) => d,
    createComputePipeline: (d: any) => (made.pipelines++, d),
    createRenderPipeline: (d: any) => d,
    createBindGroup: (d: any) => (made.groups++, d),
    queue: { writeBuffer: () => {}, submit: () => {} },
    lost: new Promise<unknown>(() => {}),
  } as unknown as GpuDevice;
  return { device, made };
}
/* eslint-enable @typescript-eslint/no-explicit-any */

/** An encoder logging the pairs' dispatches. */
function encoder(log: string[]): GpuEncoder {
  return {
    beginComputePass: () => {
      let pipeline = "";
      return {
        setPipeline: (p: { label: string }) => void (pipeline = p.label),
        setBindGroup: () => {},
        dispatchWorkgroups: () => void log.push(`dispatch ${pipeline}`),
        dispatchWorkgroupsIndirect: () => void log.push(`dispatch ${pipeline}`),
        end: () => {},
      };
    },
  } as unknown as GpuEncoder;
}

const buffer = (label: string) => ({ label }) as unknown as GpuBuffer;

/** A cluster culling logging what the driver asks of it. */
function culling(log: string[]) {
  let next = 5;
  const states: ClusterViewState[] = [];
  const scene = {
    lost: false,
    buffers: { pool: buffer("pool"), clusters: buffer("clusters"), instances: buffer("instances"), visible: buffer("visible"), args: buffer("args"), version: 1 },
    addView: (kind: string) => (log.push(`addView ${kind}`), next++),
    removeView: (id: number) => void log.push(`removeView ${id}`),
    setView: (id: number, s: ClusterViewState) => (log.push(`setView ${id}`), states.push({ ...s, eye: Array.from(s.eye) })),
    encodeEarly: (_e: unknown, id: number) => void log.push(`encodeEarly ${id}`),
    argsOffset: (view: number, bin: number) => (view * 10 + bin) * 16,
  };
  return { scene: scene as unknown as ClusterScene & { lost: boolean }, states };
}

function source(scene: ClusterScene) {
  const s = {
    clusterScene: scene,
    uploading: true,
    still: 2 as number | null,
    moving: null as number | null,
    boxes: null as ClusterCasterBoxes | null,
    opaqueBin: (moving: boolean) => (moving ? s.moving : s.still),
    setCasterBoxes: (b: ClusterCasterBoxes | null) => void (s.boxes = b),
  };
  return s as typeof s & VsmClusterSource;
}

const commands = (): GpuCommands => ({ record: (work) => work({} as GpuEncoder), write: () => {}, submitted: (done) => done() });

function setup() {
  const fake = fakeDevice();
  const tier = VIRTUAL_SHADOW_TIERS.high;
  const real = createVirtualShadows(fake.device, commands(), { tier, capacities: { localLights: 0, casters: 16, dirty: 8, bins: 4, views: 2, tiles: 100 } });
  const dirty: string[] = [];
  const shadows = new Proxy(real, {
    get: (t, k) => (k === "dirtyBox" ? (box: ArrayLike<number>, o: number, mover: boolean) => dirty.push(`${mover ? "mover" : "still"} ${box[o]}`) : k === "lodBias" ? 0.5 : Reflect.get(t, k)),
  }) as VirtualShadows;
  const rasterLog: string[] = [];
  const raster = { setClusters: (c: unknown) => void rasterLog.push(c ? "clusters" : "none") };
  const log: string[] = [];
  const c = culling(log);
  const s = source(c.scene);
  const driver = new VirtualShadowClusters(fake.device, { shadows, raster, tier: { ...tier, lodBias: 1 } });
  return { ...fake, driver, log, rasterLog, dirty, culling: c, source: s, encoder: encoder(log) };
}

const view = { eye: [1, 2, 3], footprint: 0.001, footprintBase: 0, minSize: 0 };

describe("virtual shadow cluster casters on Babylon (ADR 0782 §4, T25)", () => {
  it("culls a shadow view of the scene's clusters per virtual view, with the view's eye and footprint, before its pairs", () => {
    const t = setup();
    t.driver.encode(t.encoder, 0, view, t.source);
    t.driver.encode(t.encoder, 1, { ...view, eye: [4, 5, 6] }, t.source);
    expect(t.log).toEqual([
      "addView shadow",
      "setView 5",
      "encodeEarly 5",
      "dispatch vsm cluster prep",
      "dispatch vsm cluster pairs",
      "dispatch vsm cluster finish",
      "addView shadow",
      "setView 6",
      "encodeEarly 6",
      "dispatch vsm cluster prep",
      "dispatch vsm cluster pairs",
      "dispatch vsm cluster finish",
    ]);
    const [a, b] = t.culling.states;
    // Bias: the tier's 1 and the pool pressure's 0.5; a texel of 0.001 × 2^1.5 at distance 1.
    expect(a!.pixelScale).toBeCloseTo(1 / (0.001 * 2 ** 1.5), 6);
    expect([a!.orthographic, a!.pixelError, a!.planes.length, a!.pyramid]).toEqual([false, Graphics.tier.clusterPixelError, 0, null]);
    expect(a!.eye).toEqual([1, 2, 3]);
    expect(b!.eye).toEqual([4, 5, 6]);
    expect(t.rasterLog).toEqual(["clusters"]);
  });

  it("sends the cluster casters' boxes to the core's dirty marking while it follows them", () => {
    const t = setup();
    t.driver.encode(t.encoder, 0, view, t.source);
    t.source.boxes!([7, 0, 0, 8, 1, 1], 0, false);
    t.source.boxes!([0, 0, 0, 9, 1, 1, 1], 1, true);
    expect(t.dirty).toEqual(["still 7", "mover 0"]);
    t.driver.dispose();
    expect(t.source.boxes).toBeNull();
    expect(t.log.slice(-1)).toEqual(["removeView 5"]);
    expect(t.rasterLog).toEqual(["clusters", "none"]);
  });

  it("draws no cluster pairs while the scene draws no clusters, and lets its views go", () => {
    const t = setup();
    t.source.uploading = false;
    t.driver.encode(t.encoder, 0, view, t.source);
    expect(t.log).toEqual([]);
    expect(t.rasterLog).toEqual([]);
    t.source.uploading = true;
    t.driver.encode(t.encoder, 0, view, t.source);
    t.source.uploading = false;
    t.log.length = 0;
    t.driver.encode(t.encoder, 0, view, t.source);
    expect(t.log).toEqual(["removeView 5"]);
    expect(t.rasterLog).toEqual(["clusters", "none"]);
    t.driver.encode(t.encoder, 0, view, null);
    expect(t.source.boxes).toBeNull();
  });

  it("says the scene's cluster casters are drawn only while its cluster draws upload and the culling lives (the feed's cue)", () => {
    const scene = { onDisposeObservable: { addOnce: () => {} } } as unknown as Scene;
    expect(virtualShadowClustersDrawn(scene)).toBe(false); // no cluster draws attached
    const c = culling([]);
    const attached = ClusterShadows.attach(scene, c.scene, fakeDevice().device as unknown as ClusterShadowDevice);
    expect(virtualShadowClustersDrawn(scene)).toBe(true);
    attached.setActive(false);
    expect(virtualShadowClustersDrawn(scene)).toBe(false);
    attached.setActive(true);
    c.scene.lost = true;
    expect(virtualShadowClustersDrawn(scene)).toBe(false);
    c.scene.lost = false;
    attached.dispose();
    expect(virtualShadowClustersDrawn(scene)).toBe(false);
  });

  it("adds no view and makes nothing on the device in a steady frame", () => {
    const t = setup();
    t.driver.encode(t.encoder, 0, view, t.source);
    const made = { ...t.made };
    t.log.length = 0;
    for (let f = 0; f < 3; f++) t.driver.encode(t.encoder, 0, view, t.source);
    expect(t.made).toEqual(made);
    expect(t.log.filter((l) => l.startsWith("addView"))).toEqual([]);
    expect(t.rasterLog).toEqual(["clusters"]);
  });
});
