/**
 * What the mesh feature's per-frame list work costs with `Graphics.renderCore.extraction` off and on (ADR 0827; the
 * proof's task P5). A plain Vitest file, never part of `npm test` (whose include is `*.test.ts`) or of
 * `npm run bench` (`bench/**`). Run it on an idle machine (the file's name first, the flag after):
 *
 *   npx vitest run --config tools/render-core-proof/writer.vitest.config.mts batchFeed.bench --disable-console-intercept
 *
 * The scene, the frames and what the figures are: `../babylon/batchFeedScene.bench.ts`, where the bench's code is
 * (it drives a Babylon scene, and Babylon is imported only inside the Babylon backend). The file prints its table
 * and asserts nothing about time.
 */
import { test } from "vitest";
import { batchFeedReading } from "../babylon/batchFeedScene.bench";

test("the mesh feature's list work, switch off and on (a reading, not a gate)", async () => {
  console.log(await batchFeedReading());
});
