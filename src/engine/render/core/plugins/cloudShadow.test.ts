// The clouds' shadow map as a plugin of the render core (task D5a; `cloudShadow.ts`), through what a layer of features
// is asked: which materials it claims, when they are written again, and the values and texture it gives, held to what
// Babylon's plugin binds (`babylon/cloudShadowMaterial.ts`, `hardBindForSubMesh`). The built module takes its code.
// That the code compiles in the frame's templates is `render-shader/tests/ported_plugins.rs`'.
import { afterEach, describe, expect, it } from "vitest";
import { CoreHost } from "../CoreHost";
import { MATERIAL_SAMPLER } from "../abi";
import type { MaterialSource } from "../frame/materialResolvers";
import { shaderRegistry } from "../frame/shaderRegistry";
import { CloudShadowLayer, type CloudShadowMap } from "./cloudShadow";

const SOURCE: MaterialSource = { kind: "default", path: "", settings: null, graph: null, values: null, slotValues: null };
const MAP: CloudShadowMap = { texture: "clouds.png", x: 100, z: -40, extent: 4000, atCamera: 0.75 };

let core: CoreHost | null = null;
afterEach(() => {
  core?.dispose();
  core = null;
});

/** What the layer writes into a row. */
function written(layer: CloudShadowLayer): unknown[] {
  const out: unknown[] = [];
  layer.write(SOURCE, {
    set: (name, value) => void out.push([name, ...(value as ArrayLike<number> as number[])]),
    texture: (name, texture, usage, sampler) => (out.push([name, texture, usage, sampler]), 1),
  });
  return out;
}

describe("the clouds' shadow map as a core plugin", () => {
  it("is registered by the built module, with a place for its two values and its map", async () => {
    core = await CoreHost.create([], { device: "null", wholeFrame: true });
    const place = shaderRegistry(core).pluginPlace(new CloudShadowLayer().plugin)!;
    expect(shaderRegistry(core).refusals()).toBe(0);
    expect([place.layout.bytes, [...place.slots]]).toEqual([32, [["light", 9]]]);
  });

  it("is on every material while there is a map on the sun, with the values Babylon's plugin binds", () => {
    const layer = new CloudShadowLayer();
    expect([layer.claims(SOURCE), layer.version]).toEqual([false, 0]);
    layer.set(MAP, [0.6, 0.8, 0]);
    expect([layer.claims(SOURCE), layer.version]).toEqual([true, 1]);
    const near = (n: number): unknown => expect.closeTo(n, 6);
    expect(written(layer)).toEqual([
      ["map", 100, -40, 1 / 4000, 0],
      ["sun", near(0.75), 0, 0.75, 0],
      ["light", "clouds.png", "data", MATERIAL_SAMPLER.CLAMP_U | MATERIAL_SAMPLER.CLAMP_V],
    ]);
    // a sun at the horizon divides by 0.02 at least
    layer.set(MAP, [1, 0, 0]);
    expect(written(layer)[1]).toEqual(["sun", near(50), 0, 0.75, 0]);
  });

  it("asks for the rows again only when the map or the sun moved", () => {
    const layer = new CloudShadowLayer();
    layer.set(null, [0, 1, 0]);
    layer.set(MAP, null);
    expect([layer.claims(SOURCE), layer.version]).toEqual([false, 0]);
    layer.set(MAP, [0.6, 0.8, 0]);
    layer.set({ ...MAP }, [0.6, 0.8, 0]);
    expect(layer.version).toBe(1);
    for (const moved of [{ x: 1 }, { z: 1 }, { extent: 1 }, { atCamera: 1 }, { texture: "other.png" }]) {
      const before = layer.version;
      layer.set({ ...MAP, ...moved }, [0.6, 0.8, 0]);
      expect(layer.version).toBe(before + 1);
    }
    const before = layer.version;
    layer.set({ ...MAP, texture: "other.png" }, [0, 1, 0]);
    expect(layer.version).toBe(before + 1);
    layer.set(null, null);
    expect([layer.claims(SOURCE), layer.version]).toEqual([false, before + 2]);
  });
});
