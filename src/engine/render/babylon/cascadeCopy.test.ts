// The kept cascades' copies (ADR 0741) go with the shadow map, on a NullEngine with a recording device.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import type { CascadedShadowGenerator } from "@babylonjs/core/Lights/Shadows/cascadedShadowGenerator.js";
import { ShadowGenerator } from "@babylonjs/core/Lights/Shadows/shadowGenerator.js";
import { RenderTargetTexture } from "@babylonjs/core/Materials/Textures/renderTargetTexture.js";
import { Scene } from "@babylonjs/core/scene.js";
import { expect, it } from "vitest";
import { CascadeCopy } from "./cascadeCopy";

it("frees a shadow map's copies after the frame, though the map is disposed first", async () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  const live = new Set<object>();
  const made = () => {
    const resource = { createView: () => ({}), destroy: () => live.delete(resource) };
    live.add(resource);
    return resource;
  };
  Object.assign(engine, {
    _device: {
      createTexture: made,
      createBuffer: made,
      createBindGroup: () => ({}),
      createShaderModule: () => ({}),
      createRenderPipelineAsync: () => Promise.resolve({ getBindGroupLayout: () => ({}) }),
    },
    _renderEncoder: { copyTextureToTexture: () => {} },
    _endCurrentRenderPass: () => {},
  });
  const map = new RenderTargetTexture("map", 16, scene);
  const texture = { format: "depth32float", usage: 0x01, sampleCount: 1 };
  Object.defineProperty(map, "depthStencilTexture", { value: { _hardwareTexture: { underlyingResource: texture } } });
  const copy = new CascadeCopy({ filter: ShadowGenerator.FILTER_PCF } as CascadedShadowGenerator, map, 16);
  map.onDisposeObservable.addOnce(() => copy.dispose());
  copy.ready();
  await Promise.resolve();
  expect(copy.ready()).toBe(true);
  copy.save(2);
  copy.save(3);
  expect(live.size).toBe(4); // a texture and a buffer each

  map.dispose();
  expect(live.size).toBe(4); // the frame may have recorded draws with them
  engine.onEndFrameObservable.notifyObservers(engine);
  expect(live.size).toBe(0);
  scene.dispose();
  engine.dispose();
});
