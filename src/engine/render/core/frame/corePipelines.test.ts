// Whether the pipelines a frame asked for are made (`../corePipelines.ts`), from a real World on the null device, whose
// core makes them a few frames after they were asked for: what a static cell, an HLOD proxy and an asking row
// (`fadeTwins.ts`) wait for. The register's K45: the count that answered was the hybrid frame's, always 0 here. The
// tests of those three put a count of their own in its place, so none of them could tell.
import { afterEach, expect, it } from "vitest";
import { Graphics } from "../../Graphics";
import { corePipelines } from "../corePipelines";
import { CoreReach, image, quad, renderer, waves } from "./coreReach.testSupport";

let r: CoreReach | null = null;
afterEach(() => {
  r?.end();
  r = null;
});

it("says the pipelines are not all made while the core still makes them, and that they are once it made the last (K45)", async () => {
  r = await new CoreReach().start("High", { "leaf.gltf": quad(), "a.png": await image(), "waves.shadergraph.json": waves(true) }, () => {});
  // a graph of the project's own: a cutout with its own vertices, in the views and the shadow maps
  renderer("leaf.gltf", { material: "waves.shadergraph.json" });
  // after each, what is said, and how many the frame after it finished
  const said: { settled: boolean; made: number }[] = [];
  const before = r.host.diagnostics().pipelinesDone;
  for (let quiet = 0; quiet < 40 && said.length < 400; ) {
    const settled = corePipelines(r.host).settled() !== -1;
    await r.frames(1);
    const made = Graphics.frameStats.pipelinesMade;
    said.push({ settled, made });
    quiet = made === 0 ? quiet + 1 : 0;
  }
  expect(said.filter((s) => s.made > 0).length, "frames that finished some").toBeGreaterThan(2);
  expect(said.filter((s) => s.settled && s.made > 0)).toEqual([]);
  expect(said.at(-1)).toEqual({ settled: true, made: 0 });
  // The answer is the core frame's own counts (layout revision 14, S0k): none waiting, none refused, and as many more
  // done as the frames said they finished.
  const now = r.host.diagnostics();
  expect([now.pipelinesPending, now.pipelinesFailed]).toEqual([0, 0]);
  expect(now.pipelinesDone - before).toBe(said.reduce((sum, s) => sum + s.made, 0));
});
