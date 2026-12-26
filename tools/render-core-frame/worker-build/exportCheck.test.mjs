// The worker build check on a real export (CM2 task W8′): the core frame's worker chunk is in the build, the glue and
// module it loads are too, the page's start-up chunks name neither, and the build's serve.mjs sends the module as
// application/wasm and the worker's chunk as JavaScript. Skipped unless MYCO_WORKER_BUILD names the export's folder:
//
//   npm run export -- samples/playground3d --out test-results/worker-export
//   MYCO_WORKER_BUILD=test-results/worker-export node --test tools/render-core-frame/worker-build/exportCheck.test.mjs
//
// (PowerShell: $env:MYCO_WORKER_BUILD = "test-results/worker-export"; then the node line.) The pure parts are tested on
// made-up builds in buildCheck.test.mjs.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { checkBuildDir, typeProblems } from "./buildCheck.mjs";
import { contentTypes, startServeMjs } from "./serveBuild.mjs";

const dir = process.env.MYCO_WORKER_BUILD ? resolve(process.env.MYCO_WORKER_BUILD) : null;
const skip = dir ? false : "MYCO_WORKER_BUILD is not set (the folder of a web export)";

test("the export holds the worker's chunk and what it loads, and the page's start-up chunks name none of the core", { skip }, () => {
  assert.ok(existsSync(dir), `${dir} does not exist`);
  const r = checkBuildDir(dir);
  assert.deepEqual(r.problems, [], `facts: ${JSON.stringify({ ...r.facts, closure: `${r.facts.closure.length} chunks` }, null, 2)}`);
  assert.equal(r.facts.page, "index.html", "an export's page is index.html");
});

test("the export's serve.mjs sends the core's module as application/wasm and the worker's chunk and glue as JavaScript", { skip }, async () => {
  const { facts } = checkBuildDir(dir);
  assert.ok(facts.worker && facts.wasm && facts.glue, "the build check found no worker, glue or module");
  const server = await startServeMjs(dir);
  try {
    const sent = await contentTypes(server.url, ["index.html", facts.worker, facts.glue, facts.wasm]);
    assert.deepEqual(typeProblems(sent), [], JSON.stringify(sent));
  } finally {
    await server.close();
  }
});
