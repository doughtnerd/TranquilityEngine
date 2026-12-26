import assert from "node:assert/strict";
import { test } from "node:test";
import { cannotDrawOf, coreDrew, drewSentence, mergeDrew } from "./drew.mjs";

test("a 'cannot draw yet' line in cannotDraw.ts's words, with and without its task", () => {
  assert.deepEqual(cannotDrawOf("[myco] the core frame does not draw terrain yet (task D17a); drawn without it."), { what: "terrain", task: "D17a" });
  assert.deepEqual(cannotDrawOf("[myco] the core frame does not draw shadows from the sun yet (task D8c″); drawn without it."), { what: "shadows from the sun", task: "D8c″" });
  assert.deepEqual(cannotDrawOf('[myco] the core frame does not draw "newThing" yet; drawn without it.'), { what: "newThing", task: null });
  assert.equal(cannotDrawOf("[myco] something else"), null);
});

test("a launch's console: what the core frame does not draw, what says it is not the core frame, and its other notes", () => {
  const d = coreDrew([
    { type: "warning", text: "[myco] the core frame does not draw terrain yet (task D17a); drawn without it." },
    { type: "warning", text: "[myco] the core frame does not draw terrain yet (task D17a); drawn without it." },
    { type: "warning", text: "[myco] the core frame does not draw water yet (task D17b); drawn without it." },
    { type: "warning", text: "[myco] Graphics.renderCore.worker is on, and this browser cannot host the core frame's worker (no Worker): this World draws the core frame on the page." },
    { type: "warning", text: "[myco] project.json something unrelated" },
  ]);
  assert.deepEqual(d.cannotDraw.map((c) => c.what), ["terrain", "water"]);
  assert.equal(d.notCore.length, 0);
  assert.equal(d.notes.length, 1);
  assert.equal(d.whole, false);
  assert.match(drewSentence(d), /does not draw terrain \(D17a\), water \(D17b\)/);
});

test("a core World that fell back to Babylon is not the core frame", () => {
  const d = coreDrew([{ type: "warning", text: "[myco] Graphics.renderCore.frame is on, and this browser has no WebGPU: this World draws with Babylon.js, as it does with the switch off." }]);
  assert.equal(d.notCore.length, 1);
  assert.match(drewSentence(d), /did not draw the core frame/);
});

test("a core frame that said nothing drew the whole scene; launches merge, each entry once", () => {
  assert.match(drewSentence(coreDrew([])), /whole scene/);
  const a = coreDrew([{ text: "[myco] the core frame does not draw terrain yet (task D17a); drawn without it." }]);
  const b = coreDrew([{ text: "[myco] the core frame does not draw terrain yet (task D17a); drawn without it." }, { text: "[myco] the core frame does not draw sprites yet (task D16); drawn without it." }]);
  const m = mergeDrew([a, b]);
  assert.deepEqual(m.cannotDraw.map((c) => c.what), ["terrain", "sprites"]);
  assert.equal(m.whole, false);
});
