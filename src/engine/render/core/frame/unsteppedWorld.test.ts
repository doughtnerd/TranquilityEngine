// A World drawn frame after frame without being stepped, from a real World on the null device
// (`coreReach.testSupport.ts`): the engine draws one so while its surface gets ready for changed graphics settings
// (`World._idleFrame`), while it is held and while it activates, and `Time.frameCount` stands still meanwhile. The
// core was given that count as its frame number, and the kinds that plan once a frame (terrain, its details, cluster
// meshes, crowds) took every such frame for the first one: with shadows switched on in play, the cascades' first maps
// were drawn from a plan made before there were any, without the terrain, and kept so for up to 240 frames.
import { afterEach, describe, expect, it } from "vitest";
import { HEIGHT_MAX } from "../../../../plugins/terrain/runtime/heightmap";
import { encodePng } from "../../../core/png";
import { GameObject, Terrain } from "../../../../myco";
import { parseGraphics } from "../../../core/graphics";
import { Graphics } from "../../Graphics";
import { CoreReach } from "./coreReach.testSupport";

let r: CoreReach | null = null;
afterEach(() => {
  r?.end();
  r = null;
});

/** Frames drawn after the switch: enough for every pipeline, and fewer than a kept layer's first periodic refresh. */
const FRAMES = 40;

/** A sloping terrain of one layer, 64 m a side, as a project's files. */
async function files(): Promise<Record<string, unknown>> {
  const n = 33, heights = new Uint16Array(n * n), splat = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) {
    heights[i] = Math.round(((i % n) / (n - 1)) * HEIGHT_MAX);
    splat[i * 4] = 255;
  }
  const url = async (channels: 1 | 4, depth: 8 | 16, data: Uint8Array | Uint16Array): Promise<string> =>
    `data:image/png;base64,${Buffer.from(await encodePng({ width: n, height: n, channels, depth, data })).toString("base64")}`;
  return {
    "terrain/hill.terrain.json": { format: "myco.terrain@1", size: [64, 64], height: 4, heightmap: "asset:terrain/hill.png", splat: ["asset:terrain/hill.splat.png"], layers: [{ tint: "#ffffff", tiling: 4 }] },
    "terrain/hill.png": await url(1, 16, heights),
    "terrain/hill.splat.png": await url(4, 8, splat),
  };
}

/**
 * What each of the sun's cascades holds at the end, by the draws of the last frame that drew it: the World settled
 * without shadows, then switched to a tier with them and drawn {@link FRAMES} frames by `draw`.
 */
async function cascades(draw: (reach: CoreReach) => Promise<void>): Promise<Record<number, string[]>> {
  const reach = (r = new CoreReach());
  let terrain!: Terrain;
  await reach.start("High", await files(), () => {
    const node = GameObject.create("hill");
    node.transform!.position.set(-32, -4, -32);
    terrain = node.addBehavior(Terrain, { terrain: "asset:terrain/hill.terrain.json" });
  });
  for (let i = 0; i < 400 && !(terrain.loaded && reach.drawn("geometry").length > 0); i++) await reach.stepped(1 / 60);
  expect(reach.drawn("geometry").length, "the terrain is drawn").toBeGreaterThan(0);
  const { graphics } = parseGraphics(undefined), high = graphics.tiers.find((t) => t.name === "High")!;
  Graphics._configure({ ...graphics, tiers: [...graphics.tiers, { ...high, name: "Unshadowed", shadows: "off" }] });
  expect(Graphics._apply("Unshadowed")).toBe(true);
  await reach.settle();
  reach.forget();
  await reach.frames(4);
  expect(reach.drawn("sun"), "no shadows").toEqual([]);

  expect(Graphics._apply("High")).toBe(true);
  const held: Record<number, string[]> = {};
  for (let i = 0; i < FRAMES; i++) {
    reach.forget();
    await draw(reach);
    const now = new Map<number, string[]>();
    for (const d of reach.drawn("sun")) now.set(d.passIndex, [...(now.get(d.passIndex) ?? []), `${d.count} x${d.instances}`]);
    for (const [cascade, draws] of now) held[cascade] = draws;
  }
  expect(reach.host.diagnostics().pipelinesSettled).toBe(true);
  expect(reach.refused()).toEqual([]);
  reach.end();
  r = null;
  return held;
}

describe("a World drawn without being stepped", () => {
  it("has the terrain in every cascade once shadows are switched on, as a stepped one has", async () => {
    const stepped = await cascades((reach) => reach.frames(1));
    expect(Object.keys(stepped).length, "cascades with the terrain in them").toBeGreaterThan(1);
    expect(await cascades((reach) => reach.idle(1))).toEqual(stepped);
  }, 120_000);
});
