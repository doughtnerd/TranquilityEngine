// ADR 0786 §1.4: streaming sources from a World: each enabled StreamingSource's position, velocity and fields, the main
// camera's position when there is none, and sources removed when they go away.
import { afterEach, describe, expect, it } from "vitest";
import { Assets, Engine, GameObject, SceneManager } from "../../../myco";
import { StreamingSource } from "./components";
import { DEFAULT_SOURCE_ID, StreamingSources } from "./sources";
import type { PartitionService } from "./service";
import type { SourceState } from "./types";

/** The part of the service sources write: its source slots. */
function fakeService() {
  const slots = new Map<number, SourceState>();
  const service = {
    source(id: number) {
      let s = slots.get(id);
      if (!s) slots.set(id, (s = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, rangeScale: 1, priority: "normal", predict: 1.5 }));
      return s;
    },
    removeSource: (id: number) => void slots.delete(id),
  } as unknown as PartitionService;
  return { service, slots };
}

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  Assets.clearSources();
});

describe("streaming sources (ADR 0786 §1.4)", () => {
  it("follows each enabled source's node, with its velocity and fields, and drops one that goes away", async () => {
    Assets.addSource(Assets.fromObject({ "s.json": { format: "myco.scene@1", nodes: [] } }));
    const engine = await Engine.create({ headless: true });
    engines.push(engine);
    await SceneManager.load("s.json");
    const world = engine.world;
    const { service, slots } = fakeService();
    const sources = new StreamingSources(service);
    const car = GameObject.create("car");
    car.transform!.position.set(2400, 1, -2400.25);
    const c = car.addBehavior(StreamingSource, { rangeScale: 2, priority: "high", predict: 3 });
    const camera = { position: (out: Float64Array) => (out.set([9, 9, 9]), true) };
    sources.update(world, camera, 0);
    expect([...slots.keys()]).toEqual([car.entity]); // the camera isn't used while a source exists
    const s = slots.get(car.entity)!;
    expect([s.x, s.y, s.z, s.vx, s.rangeScale, s.priority, s.predict]).toEqual([2400, 1, -2400.25, 0, 2, "high", 3]);
    car.transform!.position.set(2403, 1, -2400.25);
    sources.update(world, camera, 0.1);
    expect(s.vx).toBeCloseTo(30, 9);
    expect(s.vz).toBe(0);
    c.enabled = false;
    sources.update(world, camera, 0.1);
    expect([...slots.keys()]).toEqual([DEFAULT_SOURCE_ID]);
    expect([slots.get(DEFAULT_SOURCE_ID)!.x, slots.get(DEFAULT_SOURCE_ID)!.priority]).toEqual([9, "normal"]);
    sources.update(world, null, 0.1);
    expect(slots.size).toBe(0);
  });
});
