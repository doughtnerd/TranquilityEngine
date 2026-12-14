// ADR 0747: the bind groups Babylon remembers, through its own cache and a stand-in GPU device.
import { WebGPUCacheBindGroups } from "@babylonjs/core/Engines/WebGPU/webgpuCacheBindGroups.js";
import { Observable } from "@babylonjs/core/Misc/observable.js";
import type { AbstractEngine } from "@babylonjs/core/Engines/abstractEngine.js";
import { afterEach, expect, it } from "vitest";
import { limitBindGroups, MOST_REMEMBERED } from "./bindGroupLimit";

afterEach(() => WebGPUCacheBindGroups.ResetCache());

it("forgets the bind groups it remembers only once there are too many", () => {
  let made = 0;
  const device = { createBindGroup: () => ({ id: made++ }) };
  const cache = new WebGPUCacheBindGroups(device as never, {} as never, {} as never);
  const pipeline = {
    bindGroupLayouts: [[{}]],
    shaderProcessingContext: { bufferNames: ["mesh"], samplerNames: [], textureNames: [], bindGroupLayoutEntries: [[]], bindGroupEntries: [[]] },
  };
  /** Draw with buffer `uniqueId`, nothing held from an earlier draw. */
  const draw = (uniqueId: number) =>
    cache.getBindGroups(pipeline as never, { buffers: { mesh: { uniqueId } }, isDirty: () => true, resetIsDirty: () => {} } as never, { samplers: {}, textures: {}, isDirty: true, updateId: 0, textureState: 0 } as never);
  const onEndFrameObservable = new Observable<AbstractEngine>();
  limitBindGroups({ onEndFrameObservable });
  const endFrame = () => onEndFrameObservable.notifyObservers({} as AbstractEngine);

  const first = draw(0);
  for (let i = 1; i < MOST_REMEMBERED; i++) draw(i);
  endFrame();
  expect(draw(0)).toBe(first);
  draw(MOST_REMEMBERED);
  endFrame();
  expect(draw(0)).not.toBe(first);
});
