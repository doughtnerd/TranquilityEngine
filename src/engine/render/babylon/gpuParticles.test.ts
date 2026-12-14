// A WebGPU particle run frees every buffer it made, on a NullEngine with a recording device.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { expect, it } from "vitest";
import { defaultBlock } from "../../scene/particleBlocks";
import type { ParticleGraph } from "../../scene/particleGraph";
import { newGraphId, systemTemplate } from "../../scene/particleGraphFormat";
import { compileParticleKernels } from "../../scene/particleKernel";
import { BabylonKernelHost, SceneDepth } from "./gpuParticles";

it("frees a particle run's buffers once the frame that may draw them ends", () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  const live = new Set<object>();
  const createBuffer = ({ label }: { label?: string }) => {
    const b = { label, destroy: () => live.delete(b) };
    live.add(b);
    return b;
  };
  const encoder = { clearBuffer: () => {}, copyBufferToBuffer: () => {} };
  const made = () => ({});
  Object.defineProperty(engine, "isWebGPU", { value: true });
  Object.assign(engine, {
    _device: {
      createBuffer, createShaderModule: made, createBindGroupLayout: made, createPipelineLayout: made, createComputePipeline: made, createBindGroup: made,
      queue: { writeBuffer: () => {}, submit: () => {} },
    },
    _uploadEncoder: encoder,
    createStorageBuffer: (_size: number, _flags: number, label: string) => ({ underlyingResource: createBuffer({ label }) }),
    _releaseBuffer: (b: { underlyingResource: { destroy(): void } }) => b.underlyingResource.destroy(),
  });

  const graph: ParticleGraph = { properties: [], systems: [], nodes: [], edges: [], events: [], notes: [], groups: [] };
  const system = systemTemplate(graph, "empty", [0, 0]);
  graph.systems.push(system);
  system.settings.simulation = "gpu";
  system.spawn.blocks.push(defaultBlock("spawn.rate", newGraphId(graph, "b")));
  const run = new BabylonKernelHost(scene, new SceneDepth(scene)).createRun(compileParticleKernels(graph).systems[0], "webgpu");
  const endFrame = () => engine.onEndFrameObservable.notifyObservers(engine);
  endFrame();
  const left = () => [...live].map((b) => (b as { label: string }).label).filter((l) => l.startsWith("particles")); // the renderer's upload buffer stays
  expect(left()).toContain("particles System dead list");

  run.dispose();
  endFrame();
  expect(left()).toEqual([]);
  scene.dispose();
  engine.dispose();
});
