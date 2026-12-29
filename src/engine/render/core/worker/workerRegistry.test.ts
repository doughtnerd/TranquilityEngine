// Task W12b: registrations across the worker boundary (`frame/shaderRegistry.ts` on the page over `pageCalls.ts`;
// `workerRegistry.ts` in the worker), both halves as they are, over the page-side module and the core's null-device
// build: what the page registers the worker's core has, each feature under the bit the page wrote in its rows; what it
// refuses is said and counted; sent again once to a core that may know nothing; and kept while there is no memory for it.
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import type { SlotContribution } from "../../feature/slots";
import { CoreHost } from "../CoreHost";
import { FIRST_SHADER_ID, shaderRegistry, type MaterialShader } from "../frame/shaderRegistry";
import { provideWorkerCalls } from "../workerCalls";
import { PageCalls } from "./pageCalls";
import { PageMeshes } from "./pageMeshes";
import { PageTextures } from "./pageTextures";
import { PageUploads } from "./pageUploads";
import type { Upload } from "./protocol";
import { WorkerRefusals } from "./workerRefusals";
import { WorkerRegistry } from "./workerRegistry";

const cores: CoreHost[] = [];
let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  for (const core of cores.splice(0)) {
    provideWorkerCalls(core, null);
    core.dispose();
  }
  vi.restoreAllMocks();
});

/** The page half: its host, its outbox and the calls over it. */
async function pageHalf() {
  const host = await CoreHost.create([], { device: "page", wholeFrame: true, packets: true });
  cores.push(host);
  const outbox = new PageUploads(new PageMeshes(), new PageTextures()), calls = new PageCalls(outbox);
  provideWorkerCalls(host, calls);
  return { host, outbox, calls, registry: shaderRegistry(host), sent: () => [...(outbox.take()?.uploads ?? [])] };
}

/** The worker's half: a core, its registry's builder, and what it said to the page. */
async function workerHalf() {
  const host = await CoreHost.create([], { device: "null", wholeFrame: true });
  cores.push(host);
  const said: string[] = [], refusals = new WorkerRefusals((text) => said.push(text));
  const builder = new WorkerRegistry(refusals);
  return { host, said, refusals, apply: (uploads: readonly Upload[] | null) => builder.apply(host, uploads), core: shaderRegistry(host) };
}

const shader = (more: Partial<MaterialShader> = {}): MaterialShader => ({
  id: FIRST_SHADER_ID,
  name: "graphs/ember",
  owner: "ember",
  code: [{ slot: "fragment.alpha", wgsl: "surface.alpha *= 0.5;" }],
  ...more,
});
const plugin = (owner: string): SlotContribution => ({ owner, slots: [{ slot: "fragment.alpha", wgsl: "surface.alpha *= 0.25;" }] });

describe("registrations for a core in a worker (W12b)", () => {
  it("are made in the worker's core in the page's order: the shader, the plugin, and each feature under the page's bit", async () => {
    const page = await pageHalf(), worker = await workerHalf();
    expect(page.registry.featureBit("LIGHTMAP")).toBe(0);
    expect(page.registry.registerShader(shader())).toBe(true);
    expect(page.registry.registerPlugin(plugin("wind"), "WIND")).toBe(true);
    expect([page.registry.featureBit("WIND"), page.registry.featureBit("SNOW")]).toEqual([1, 2]);
    const uploads = page.sent();
    expect(uploads.map((u) => u.kind)).toEqual(["shaderFeature", "shader", "shaderFeature", "plugin", "shaderFeature"]);
    worker.apply(uploads);
    expect([worker.refusals.count, worker.said]).toEqual([0, []]);
    // the core has them: the same is taken again, another shader under the id is not, and the bits are the page's
    expect(worker.core.registerShader(shader())).toBe(true);
    expect(worker.core.registerShader(shader({ name: "graphs/other" }))).toBe(false);
    expect(["LIGHTMAP", "WIND", "SNOW", "NEXT"].map((name) => worker.core.featureBit(name))).toEqual([0, 1, 2, 3]);
  });

  it("a registration made again is sent once, and what the page can tell is refused there, by name", async () => {
    const page = await pageHalf();
    page.registry.registerShader(shader());
    page.registry.registerPlugin(plugin("wind"), "WIND");
    expect(page.sent()).toHaveLength(3);
    expect([page.registry.registerShader(shader()), page.registry.registerPlugin(plugin("wind"), "WIND")]).toEqual([true, true]);
    expect(warn).not.toHaveBeenCalled();
    expect(page.registry.registerShader(shader({ name: "graphs/other" }))).toBe(false);
    expect(page.registry.featureBit("not a name")).toBe(-1);
    expect(page.registry.registerPlugin(plugin("rain"), "also no name")).toBe(false);
    for (let n = 1; n < 64; n++) expect(page.registry.featureBit(`F${n}`)).toBe(n);
    expect(page.sent()).toHaveLength(63);
    expect(page.registry.featureBit("F64")).toBe(-1);
    expect(page.sent()).toEqual([]);
    expect(warn.mock.calls.map((c) => String(c[0]).slice(0, 60))).toEqual([
      '[myco] shader 9 "graphs/other" is not registered with the re',
      '[myco] feature "not a name" is not registered with the rende',
      '[myco] feature "also no name" is not registered with the ren',
      '[myco] feature "F64" is not registered with the render core:',
    ]);
  });

  it("what only the core can refuse is said in its words and counted, and a refused plugin moves no feature's bit", async () => {
    const page = await pageHalf(), worker = await workerHalf();
    expect(page.registry.registerPlugin({ owner: "coat", slots: [{ slot: "clearcoatNormal", wgsl: "return value;" }] }, "COAT")).toBe(true);
    expect(page.registry.featureBit("SNOW")).toBe(1);
    worker.apply(page.sent());
    expect(worker.refusals.count).toBe(1);
    expect(worker.said).toHaveLength(1);
    expect(worker.said[0]).toMatch(/^\[myco\] the core frame's worker reported an error: a plugin is not registered with the worker's render core, and its materials draw without its code: plugin `coat`.*clearcoatNormal/);
    expect(worker.core.featureBit("SNOW")).toBe(1);
  });

  it("a feature the worker's core gives another bit is refused by name: its order is not the page's", async () => {
    const worker = await workerHalf();
    worker.apply([{ kind: "shaderFeature", name: "SNOW", bit: 4 }]);
    expect(worker.refusals.count).toBe(1);
    expect(worker.said[0]).toContain('the shader feature "SNOW" has bit 0 in the worker\'s render core and bit 4 on the page');
  });

  it("are all sent again, once and in order, for a core that may know none: a new one gets the same bits, one that kept them takes them as registered", async () => {
    const page = await pageHalf(), kept = await workerHalf();
    page.registry.registerPlugin(plugin("wind"), "WIND");
    kept.apply(page.sent());
    page.registry.registerShader(shader()); // not sent yet as the device goes
    page.calls.again();
    const uploads = page.sent();
    expect(uploads.map((u) => u.kind)).toEqual(["shaderFeature", "plugin", "shader"]);
    expect(page.sent()).toEqual([]);
    kept.apply(uploads);
    expect(kept.refusals.count).toBe(0);
    expect([kept.core.featureBit("WIND"), kept.core.featureBit("NEXT")]).toEqual([0, 1]);
  });

  it("outlive the page's module: the next one's writers register the same at no cost, under the same bits, and what was not sent still goes", async () => {
    const page = await pageHalf();
    page.registry.registerPlugin(plugin("wind"), "WIND");
    page.sent();
    page.registry.featureBit("SNOW");
    const next = new PageUploads(new PageMeshes(), new PageTextures());
    next.succeed(page.outbox);
    page.calls.succeed(next);
    const host = await CoreHost.create([], { device: "null", wholeFrame: true }); // (a host of its own: the page build has one instance)
    cores.push(host);
    provideWorkerCalls(host, page.calls);
    const registry = shaderRegistry(host);
    expect(registry.featureBit("SNOW")).toBe(1);
    expect(registry.registerPlugin(plugin("wind"), "WIND")).toBe(true);
    expect([...next.take()!.uploads!]).toEqual([{ kind: "shaderFeature", name: "SNOW", bit: 1 }]);
  });

  it("a record the module has no memory for now is kept with those after it and made in order in a later frame, uncounted", async () => {
    const page = await pageHalf(), worker = await workerHalf();
    page.registry.registerPlugin(plugin("wind"), "WIND");
    page.registry.featureBit("SNOW");
    const calls = worker.host.memory.call as unknown as { buffer_stage(length: number): number };
    const stage = vi.spyOn(calls, "buffer_stage").mockReturnValue(0);
    worker.apply(page.sent());
    worker.apply(null);
    expect(stage).toHaveBeenCalledTimes(2);
    stage.mockRestore();
    worker.apply(null);
    expect(worker.refusals.count).toBe(0);
    expect(["WIND", "SNOW", "NEXT"].map((name) => worker.core.featureBit(name))).toEqual([0, 1, 2]);
  });
});
