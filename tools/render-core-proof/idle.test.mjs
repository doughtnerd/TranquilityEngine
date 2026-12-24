// Tests for idle.mjs: the busy-core arithmetic and the decision.
// Run: node --test tools/render-core-proof/idle.test.mjs (or `npm run test:tools`).
import test from "node:test";
import assert from "node:assert/strict";
import { busyCores, decideIdle, idleCheck } from "./idle.mjs";

const core = (user, sys, idle) => ({ times: { user, nice: 0, sys, idle, irq: 0 } });

test("busyCores adds each core's non-idle share between two readings", () => {
  const before = [core(0, 0, 0), core(0, 0, 0), core(0, 0, 0)];
  // Over 1000 ticks: core 0 fully busy, core 1 half, core 2 idle.
  const after = [core(800, 200, 0), core(300, 200, 500), core(0, 0, 1000)];
  assert.equal(busyCores(before, after), 1.5);
});

test("busyCores is null without two readings of the same cores", () => {
  assert.equal(busyCores([], []), null);
  assert.equal(busyCores([core(0, 0, 0)], [core(1, 0, 1), core(1, 0, 1)]), null);
  assert.equal(busyCores(undefined, undefined), null);
});

test("busyCores ignores a core that did not tick", () => {
  assert.equal(busyCores([core(5, 5, 5)], [core(5, 5, 5)]), 0);
});

test("decideIdle warns at 1.0 busy cores and refuses at 2.0 by default", () => {
  assert.equal(decideIdle(0.2).level, "ok");
  assert.equal(decideIdle(0.99).level, "ok");
  assert.equal(decideIdle(1.0).level, "warn");
  assert.equal(decideIdle(1.99).level, "warn");
  assert.equal(decideIdle(2.0).level, "refuse");
  assert.match(decideIdle(3.2).message, /3\.20 cores.*refusing at 2/);
});

test("decideIdle takes the thresholds it is given, and warns when the CPU could not be sampled", () => {
  assert.equal(decideIdle(0.6, { warnAt: 0.5, refuseAt: 1 }).level, "warn");
  assert.equal(decideIdle(1, { warnAt: 0.5, refuseAt: 1 }).level, "refuse");
  const none = decideIdle(null);
  assert.equal(none.level, "warn");
  assert.equal(none.busyCores, null);
});

test("idleCheck samples twice around the wait and decides", async () => {
  const readings = [[core(0, 0, 0)], [core(900, 100, 0)]];
  let waited = 0;
  const r = await idleCheck({}, { read: () => readings.shift(), wait: async (ms) => (waited = ms), ms: 50 });
  assert.equal(waited, 50);
  assert.equal(r.busyCores, 1);
  assert.equal(r.level, "warn");
  assert.equal(r.sampleMs, 50);
});
