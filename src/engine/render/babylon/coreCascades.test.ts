// Task P7b (rulings R48, R49): the render core's cascade feed on a real host, in an engine that shares no GPU device
// with the core (Babylon's NullEngine, as any engine made while the switch was off): no cascade rows, and every seam
// leaves the frame to Babylon's task, which draws every caster.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Graphics } from "../../index";
import { CoreHost } from "../core/CoreHost";
import type { CoreFeed } from "../core/feeds";
import { coreCascadeSeamsOf, coreFeedsOf, offerCascadeFeed, offerCoreFeed } from "./coreFeeds";
import { MeshBatches } from "./meshBatches";

describe("the render core's cascades without a shared device (task P7b)", () => {
  let engine: NullEngine, scene: Scene, batches: MeshBatches, host: CoreHost | null;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    batches = new MeshBatches(scene);
    host = null;
  });
  afterEach(() => {
    host?.dispose();
    Graphics.renderCore.cascades = false;
    batches.dispose();
    scene.dispose();
    engine.dispose();
  });

  it("writes no cascade view or pass, says why once, and leaves every seam to Babylon", async () => {
    Graphics.renderCore.cascades = true;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const asked = vi.fn(() => null);
    const drop = offerCascadeFeed(scene, { engine: engine as never, batches: () => batches, meshRows: () => null, viewRows: () => null, cascades: asked });
    // A feed of the test's own, after it: what the frame's settings say once every feed before it has prepared.
    const seen: number[] = [];
    offerCoreFeed(scene, { part: null, prepare: (_h, _c, s) => void seen.push(s.cascadeCount, s.passCount), write() {}, apply() {}, detach() {} } satisfies CoreFeed);
    host = await CoreHost.create(coreFeedsOf(scene));
    const clock = { frame: 0, dt: 1 / 60, time: 0, origin: [0, 0, 0] };
    const seams = coreCascadeSeamsOf(scene)!;
    expect(seams).not.toBeNull();
    for (let f = 0; f < 3; f++) {
      clock.frame = f;
      host.frame(clock);
      expect(seams.before({})).toBe(false); // Babylon clears and draws every caster
      seams.after();
      engine.endFrame();
    }
    expect(seen).toEqual([0, 0, 0, 0, 0, 0]);
    expect(asked).not.toHaveBeenCalled(); // nothing of the frame is done ahead for a core that can't draw it
    expect(warn.mock.calls.filter(([m]) => String(m).includes("does not share its GPU device"))).toHaveLength(1);
    expect(batches.claimCascades(null)).toBe(0);
    drop();
    expect(coreCascadeSeamsOf(scene)).toBeNull();
    warn.mockRestore();
  });

  it("is not loaded, and draws nothing, until a host asks for it", () => {
    const drop = offerCascadeFeed(scene, { engine: engine as never, batches: () => batches, meshRows: () => null, viewRows: () => null, cascades: () => null });
    expect(coreCascadeSeamsOf(scene)).toBeNull(); // the frame graph's seams find nothing: Babylon's task alone
    drop();
  });
});
