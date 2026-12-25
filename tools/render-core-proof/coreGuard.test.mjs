// Tests for coreGuard.mjs: which page console lines mean the core never ran for a renderer, so a load must fail.
// The texts are the engine's own (BabylonRenderer.ts, loadCore); keep them in step with it.
// Run: node --test tools/render-core-proof/coreGuard.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { coreFallbackProblem } from "./coreGuard.mjs";

const COULD_NOT_START = "[myco] Graphics.renderCore is on, and the render core could not start for this renderer; it draws without it: CompileError: wasm validation";
const BUSY = "[myco] Graphics.renderCore is on, and another renderer of this page has the render core; this one draws without it until that one is disposed.";
const CASCADES = "[myco] Graphics.renderCore.cascades is on, and this engine does not share its GPU device with the render core (the switch was off when it was made): Babylon draws the cascades.";

test("the engine's 'could not start' warning is a problem that names the cause and the likely fix", () => {
  const p = coreFallbackProblem(COULD_NOT_START);
  assert.match(p, /render core could not start/);
  assert.match(p, /CompileError: wasm validation/);
  assert.match(p, /build\.mjs --scalar/);
});

test("the warning that another renderer holds the core is a problem too: this renderer draws without the core", () => {
  assert.match(coreFallbackProblem(BUSY), /another renderer/);
});

test("other lines pass: the partial cascades fallback, bench lines, ordinary warnings", () => {
  assert.equal(coreFallbackProblem(CASCADES), null);
  assert.equal(coreFallbackProblem('[nightcity-bench] {"frames":900}'), null);
  assert.equal(coreFallbackProblem("[myco] something else is slow"), null);
  assert.equal(coreFallbackProblem("the render core could not start (said by a page, not the engine)"), null);
});
