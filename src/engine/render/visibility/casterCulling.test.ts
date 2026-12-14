// ADR 0739: which shadow casters each cascade draws. The rule is written twice, in TypeScript and in the visibility module
// (native/visibility/crates/vis-cull): every check here runs on both, and both must give one answer.
import { describe, expect, it } from "vitest";
import { CasterScene, ScriptCasterCore, WasmCasterCore, type CasterCore } from "./casterCulling";
import { visibilityModule } from "./occlusion/module";

const cube = (x: number, y: number, z: number, half = 0.5): number[] => [x - half, y - half, z - half, x + half, y + half, z + half];
/** Points with x from -5 to 5. */
const SLAB = [1, 0, 0, 5, -1, 0, 0, 5];

const module = await visibilityModule();
const cores: [string, () => CasterCore][] = [["TypeScript", () => new ScriptCasterCore()], ["WebAssembly", () => new WasmCasterCore(module)]];

describe.each(cores)("shadow caster culling in %s", (_name, core) => {
  /** A scene on this core from its second query on. */
  async function scene(): Promise<CasterScene> {
    let ready!: () => void;
    const started = new Promise<void>((r) => (ready = r));
    const s = new CasterScene(() => ready(), () => Promise.resolve(core()));
    s.cull(0, SLAB, null);
    await started;
    return s;
  }

  it("keeps the casters that reach inside every plane", async () => {
    const s = await scene(), owner = s.addOwner();
    const slots = [-8, -5.4, 0, 5.4, 8].map((x) => s.add(owner, cube(x, 0, 0)));
    const { inside } = s.cull(0, SLAB, null);
    expect(slots.map((i) => inside[i])).toEqual([0, 1, 1, 1, 0]);
  });

  it("counts each owner's casters inside, however they got there", async () => {
    const s = await scene(), here = s.addOwner(), away = s.addOwner();
    const casters = [0, 1, 20].map((x) => s.add(here, cube(x, 0, 0)));
    s.add(away, cube(30, 0, 0));
    const counts = () => {
      const c = s.cull(0, SLAB, null).counts;
      return [c[here], c[away]];
    };
    expect(counts()).toEqual([2, 0]);
    expect(counts()).toEqual([2, 0]);
    s.setBox(casters[0]!, cube(40, 0, 0));
    expect(counts()).toEqual([1, 0]);
  });

  it("leaves out casters too small to see from the camera", async () => {
    const s = await scene(), owner = s.addOwner();
    const bottle = s.add(owner, cube(0, 0, 100, 0.1)), house = s.add(owner, cube(0, 0, 100, 10));
    const { inside } = s.cull(0, SLAB, { x: 0, y: 0, z: 0, threshold: 0.01 });
    expect([inside[bottle], inside[house]]).toEqual([0, 1]);
  });

  it("changes an owner's version only when one of its casters comes or goes", async () => {
    const s = await scene();
    const still = s.addOwner(), moving = s.addOwner();
    s.add(still, cube(0, 0, 0));
    const caster = s.add(moving, cube(1, 0, 0));
    const versions = () => {
      const v = s.cull(0, SLAB, null).versions;
      return [v[still]!, v[moving]!];
    };
    const first = versions();
    s.setBox(caster, cube(2, 0, 0)); // it moves, but stays inside
    expect(versions()).toEqual(first);
    s.setBox(caster, cube(20, 0, 0));
    const out = versions();
    expect(out[0]).toBe(first[0]);
    expect(out[1]).not.toBe(first[1]);
    s.cull(1, SLAB, null); // another cascade has an answer of its own
    expect(versions()).toEqual(out);
  });

  it("forgets a removed caster, and keeps the others as it makes room for more", async () => {
    const s = await scene(), owner = s.addOwner();
    const gone = s.add(owner, cube(0, 0, 0));
    const slots = Array.from({ length: 1000 }, (_, i) => s.add(owner, cube(i % 2 ? 0 : 50, i, 0)));
    s.remove(gone);
    const { inside } = s.cull(0, SLAB, null);
    expect(inside[gone]).toBe(0);
    expect(slots.every((slot, i) => inside[slot] === i % 2)).toBe(true);
  });
});

it("gives one answer in both", () => {
  // Boxes and planes from a fixed sequence.
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const n = 2000, boxes = Array.from({ length: n }, () => cube(next() * 80 - 40, next() * 80 - 40, next() * 80 - 40, 0.2 + next() * 3));
  const planes = Array.from({ length: 9 }, () => {
    const a = next() - 0.5, b = next() - 0.5, c = next() - 0.5, l = Math.hypot(a, b, c);
    return [a / l, b / l, c / l, 8 + next() * 20];
  }).flat();
  const size = { x: 3, y: 4, z: 5, threshold: 0.05 };
  const [script, wasm] = cores.map(([, make]) => {
    const core = make();
    core.reserve(n, 1);
    const columns = core.boxes();
    boxes.forEach((b, i) => b.forEach((v, a) => (columns[a * n + i] = v)));
    return [...core.cull(0, n, planes, size).inside];
  });
  expect(script!.filter(Boolean).length).toBeGreaterThan(100);
  expect(script!.filter((v) => !v).length).toBeGreaterThan(100);
  expect(wasm).toEqual(script);
});
