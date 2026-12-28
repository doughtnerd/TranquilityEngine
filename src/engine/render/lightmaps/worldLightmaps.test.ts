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
  /** A frame of 20 ms, as the mesh feature begins one. */
  function frame(): void {
    now += 20;
    lightmaps.beginFrame();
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
