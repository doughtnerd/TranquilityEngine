// The recorded views, played on a World without a picture: every one finds what it names, changes nothing it should not,
// and the engine takes it without a word.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { engineProblems } from "./fixtures/lighting.mjs";
import { FIXTURES } from "./fixtures/index.mjs";
import { servedProject } from "./open.mjs";
import { parseArgs } from "./record.mjs";
import { VIEWS } from "./views.mjs";

// (a fixture, or one of the samples)
const dir = (project) => fileURLToPath(new URL(Object.hasOwn(FIXTURES, project) ? `fixtures/${project}/` : `../../samples/${project}/`, import.meta.url));

for (const [name, view] of Object.entries(VIEWS)) {
  test(`${name}: plays through its fixture without a word from the engine`, async () => {
    servedProject(JSON.parse(readFileSync(`${dir(view.project)}project.json`, "utf8")), view.o); // throws for a tier it has not
    assert.ok(view.says && view.seconds > 0 && view.stills.every((s) => s < view.seconds));
    if (!Object.hasOwn(FIXTURES, view.project)) return; // a sample's prefabs and scripts want the whole player
    const play = new Function(`return (${view.play})`)(); // as the page has it: its text alone
    let steps = 0;
    const said = []; // while it plays: what the engine says of a folder that is not an export comes before
    await engineProblems(dir(view.project), async (world, engine) => {
      const M = await engine("myco.ts"), kept = {}, places = new Map(), before = M.Time.timeScale, { warn, error } = console;
      console.warn = console.error = (...args) => void said.push(args.map(String).join(" "));
      const hold = (node, by) => {
        const t = node.transform;
        if (!places.has(node)) places.set(node, [t.position.x, t.position.y, t.position.z]);
        t.position = places.get(node).map((v, k) => v + by[k]);
        assert.ok([t.position.x, t.position.y, t.position.z].every(Number.isFinite));
      };
      try {
        for (let at = 0; at < view.seconds; at += 0.25, steps++) {
          play(M, at, kept, hold);
          world.step(1 / 60);
        }
      } finally {
        M.Time.timeScale = before;
        Object.assign(console, { warn, error });
      }
    });
    assert.deepEqual(said, []);
    assert.equal(steps, view.seconds * 4);
  });
}

test("the options: a view that is not one is refused with the ones there are", () => {
  assert.equal(parseArgs(["--build", "x", "--view", "gi-still"]).frame, "core");
  assert.equal(parseArgs(["--build", "x", "--view", "gi-still", "--watch", "3"]).watch, 3);
  assert.throws(() => parseArgs(["--build", "x", "--view", "gi-still", "--watch", "some"]), /whole number/);
  assert.throws(() => parseArgs(["--build", "x", "--view", "nothing"]), /gi-still/);
  for (const bad of [[], ["--build", "x"], ["--view", "gi-still"], ["--build", "x", "--view", "gi-still", "--frame", "z"], ["--nothing", "1"], ["--build"]]) assert.throws(() => parseArgs(bad), Error, bad.join(" "));
});
