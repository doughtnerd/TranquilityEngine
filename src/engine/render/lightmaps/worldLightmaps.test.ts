// When a World's lightmaps are read again, for a drawer that draws a new bake at once (Babylon's path): files written by
// something other than the editor, announced one at a time. The editor's own writer is `bake.test.ts`' in the plugin;
// the core frame's drawer, which keeps the old bake until the new one's images are there, `lightmapRows.test.ts`'.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Assets, Engine, SceneManager } from "../../index";
import { MeshRenderer } from "../components";
import { _beginBakeWrite } from "../bakeWrites";
import { WorldLightmaps, worldLightmaps } from "./worldLightmaps";

const node = (id: string) => ({ id, name: id, components: [{ type: "engine.Transform", data: {} }, { type: "engine.MeshRenderer", data: { mesh: "builtin:cube", contributeGI: true } }] });
const JSON_FILE = "s.lightmaps/lightmaps.json";
/** A bake whose rectangles are all `size` wide. */
const bake = (size: number) => ({
  format: "myco.lightmaps@1",
  settings: {},
  inputHash: "0",
  atlases: [{ width: 4, height: 4, light: "light-0.png" }, { width: 4, height: 4, light: "light-1.png" }],
  renderers: { a: { atlas: 0, scaleOffset: [size, 1, 0, 0] }, b: { atlas: 1, scaleOffset: [size, 1, 0, 0] } },
});

describe("a World's lightmaps read again", () => {
  let engine: Engine;
  let lightmaps: WorldLightmaps;
  let files: Record<string, unknown>;
  let parses = 0;
  let now = 0;

  beforeEach(async () => {
    vi.spyOn(performance, "now").mockImplementation(() => now);
    files = { "s.scene.json": { format: "myco.scene@5", nodes: [node("a"), node("b")] }, [JSON_FILE]: bake(0.5), "s.lightmaps/light-0.png": "old-0", "s.lightmaps/light-1.png": "old-1" };
    const source = Assets.fromObject(files);
    Assets.clearSources();
    Assets.addSource({ ...source, get: (path) => (path === JSON_FILE && parses++, source.get(path)) });
    engine = await Engine.create({ headless: true });
    await SceneManager.load("s.scene.json");
    lightmaps = worldLightmaps(engine.world);
    frame();
    expect(drawn()).toEqual(["old-0 at 0.5", "old-1 at 0.5"]);
    parses = 0;
  });
  afterEach(() => {
    engine.dispose();
    Assets.clearSources();
    vi.restoreAllMocks();
  });

  /** One renderer's image and rectangle. */
  const drawnBy = (name: string): string => {
    const slot = lightmaps.slotsOf(engine.world._componentsOfType(MeshRenderer).find((r) => r.node.name === name)!)?.slot(0);
    return slot ? `${slot.atlas.lightUrl} at ${slot.scaleOffset[0]}` : "none";
  };
  const drawn = (): string[] => [drawnBy("a"), drawnBy("b")];
  /** A frame of the World, `ms` long, as the mesh feature begins one: once for each of its `drawers`. */
  function frame(ms = 20, drawers = 1): void {
    now += ms;
    engine.world.advanceClock(ms / 1000);
    for (let i = 0; i < drawers; i++) lightmaps.beginFrame();
  }
  /** Frames, and what each distinct one drew. */
  function frames(n: number, seen = new Set<string>()): Set<string> {
    for (let i = 0; i < n; i++) {
      frame();
      seen.add(drawn().join(", "));
    }
    return seen;
  }
  function written(path: string, value: unknown): void {
    files[path] = value;
    Assets.notifyChanged(path);
  }

  it("draws no new image at an old rectangle in the bake after a JSON that came alone (Q24)", () => {
    written(JSON_FILE, bake(0.25)); // a checkout: its images are the same files
    frames(60);
    expect(drawn()).toEqual(["old-0 at 0.25", "old-1 at 0.25"]);
    const seen = new Set<string>();
    written("s.lightmaps/light-0.png", "new-0");
    frames(5, seen);
    written("s.lightmaps/light-1.png", "new-1");
    frames(5, seen);
    written(JSON_FILE, bake(1));
    frames(60, seen);
    expect([...seen]).toEqual(["old-0 at 0.25, old-1 at 0.25", "new-0 at 1, new-1 at 1"]);
  });

  it("reads an image changed alone once nothing more is heard of its folder (Q22)", () => {
    written("s.lightmaps/light-0.png", "retouched");
    frames(5);
    expect(drawnBy("a")).toBe("old-0 at 0.5");
    frames(60);
    expect(drawn()).toEqual(["retouched at 0.5", "old-1 at 0.5"]);
  });

  it("parses nothing while it waits, once when it reads, and draws one bake a frame (Q26)", () => {
    written(JSON_FILE, bake(0.25));
    for (let i = 0; i < 5; i++) {
      frame();
      for (let k = 0; k < 3; k++) void lightmaps.generation;
      expect(drawn()).toEqual(["old-0 at 0.5", "old-1 at 0.5"]);
    }
    expect(parses).toBe(0);
    for (let i = 0; i < 60; i++) {
      frame();
      const a = drawnBy("a");
      now += 100; // a long frame: what is due meanwhile is the next frame's
      expect(drawnBy("b").slice(-4), `frame ${i}`).toBe(a.slice(-4));
    }
    expect(drawnBy("a")).toBe("old-0 at 0.25");
    expect(parses).toBe(1);
  });

  it("gives up a writer that never ends, a while after the last word of its files, and is told by the next one as ever", () => {
    const never = _beginBakeWrite("s.lightmaps");
    written(JSON_FILE, bake(0.25));
    frames(3000);
    expect(drawnBy("a")).toBe("old-0 at 0.5");
    written("s.lightmaps/light-0.png", "new-0");
    frames(3000); // it still writes: the last word counts
    expect(drawnBy("a")).toBe("old-0 at 0.5");
    frames(1000);
    expect(drawnBy("a")).toBe("new-0 at 0.25");
    const ended = _beginBakeWrite("s.lightmaps");
    written(JSON_FILE, bake(1));
    never(); // the late end of the one given up is no end of this one
    frames(100);
    expect(drawnBy("a")).toBe("new-0 at 0.25");
    ended();
    frame();
    expect(drawnBy("a")).toBe("new-0 at 1");
    expect(parses).toBe(2);
  });

  /** The frames until `a` draws other than now. */
  function framesTo(next: () => void, most = 100_000): number {
    const before = drawnBy("a");
    for (let i = 1; i <= most; i++) {
      next();
      if (drawnBy("a") !== before) return i;
    }
    return Infinity;
  }

  it("counts a frame of the World once, however many drawers look and however often (Q40)", () => {
    written(JSON_FILE, bake(0.25));
    const alone = framesTo(() => frame(20, 1));
    written(JSON_FILE, bake(1));
    expect([alone, framesTo(() => frame(20, 3))]).toEqual([31, 31]);
    // inside a step the second look may come late in a slow frame
    written(JSON_FILE, bake(0.25));
    const surface = { sync: () => [0, 1].forEach(() => ((now += 40), lightmaps.beginFrame())), render: () => {} } as never;
    expect(framesTo(() => engine.world.step(0.08, { surface }))).toBe(31);
  });

  it("counts the frames of a World drawn without being stepped, no more than 60 a second (Q40)", () => {
    const redraw = (ms: number) => () => ((now += ms), lightmaps.beginFrame());
    written(JSON_FILE, bake(0.25));
    expect(framesTo(redraw(20))).toBe(32); // the first is still the last step's
    written(JSON_FILE, bake(1));
    expect(framesTo(redraw(5))).toBeGreaterThan(100); // half a second
    const ended = _beginBakeWrite("s.lightmaps");
    written(JSON_FILE, bake(0.5));
    ended();
    expect(framesTo(redraw(0))).toBe(1); // the editor's own bake: the first drawn after its end
  });

  it("gives up a writer that never ends after a minute, however many frames that is (Q40)", () => {
    const seconds = (hertz: number, size: number): number => {
      const never = _beginBakeWrite("s.lightmaps");
      try {
        written(JSON_FILE, bake(size));
        return framesTo(() => frame(1000 / hertz)) / hertz;
      } finally {
        never();
        frame(); // the end is read
      }
    };
    expect(seconds(240, 0.25)).toBeCloseTo(60, 0);
    expect(seconds(60, 1)).toBeCloseTo(60, 0);
    expect(seconds(20, 0.25)).toBeCloseTo(180, 0); // slower than 60 a second, the frames count: 3,600
  });

  it("counts no time in which no frame ran: a writer is not given up for a page that was hidden (Q40)", () => {
    const never = _beginBakeWrite("s.lightmaps");
    written(JSON_FILE, bake(0.25));
    frames(100);
    now += 3_600_000;
    frames(100);
    expect(drawnBy("a")).toBe("old-0 at 0.5");
    never();
  });

  it("gives a writer up for one World and not for another before its own count; one made since does not wait for it (Q40)", () => {
    const never = _beginBakeWrite("s.lightmaps");
    const other = new WorldLightmaps(engine.world); // as another World's of the scene, drawn less often
    const draws = (l: WorldLightmaps) => l.slotsOf(engine.world._componentsOfType(MeshRenderer).find((r) => r.node.name === "a")!)?.slot(0)?.scaleOffset[0] ?? null;
    other.beginFrame();
    expect(draws(other)).toBeNull(); // first drawn while its folder is written
    written(JSON_FILE, bake(0.25));
    let n = 0;
    const next = (): void => {
      frame();
      if (n++ % 2 === 0) other.beginFrame();
    };
    expect(framesTo(next)).toBeLessThan(3700);
    expect(draws(other)).toBeNull();
    const made = new WorldLightmaps(engine.world);
    expect(draws(made)).toBe(0.25);
    for (let i = 0; i < 3600; i++) next();
    expect(draws(other)).toBe(0.25);
    never();
  });

  it("has no lightmaps for a World first drawn while its folder is written, until it is", () => {
    const ended = _beginBakeWrite("s.lightmaps");
    lightmaps = new WorldLightmaps(engine.world); // as another World's of the scene
    files[JSON_FILE] = bake(0.25);
    expect([...frames(100)]).toEqual(["none, none"]);
    ended();
    frame();
    expect(drawn()).toEqual(["old-0 at 0.25", "old-1 at 0.25"]);
  });
});
