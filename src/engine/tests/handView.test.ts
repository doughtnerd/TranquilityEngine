import { afterEach, describe, expect, it, vi } from "vitest";

// `Engine._handView` (ADR 0068's match World taking the screen) through a whole Engine: the main
// view, and input with it, pass to another World and come back, and each World's frame draws to
// the surface it has. The hand-over, tile and input rules themselves: viewAllocator.test.ts (ADR 0238). Surfaces are fakes here (no WebGL in Node): each records
// which World it drew, whether its canvas shows, and whether it was disposed.

interface FakeSurface {
  readonly id: number;
  readonly surface: { style: { display: string } };
  drew: string[];
  disposed: boolean;
}
const surfaces: FakeSurface[] = [];

vi.mock("../render/babylon/BabylonSurface", async (importOriginal) => {
  const original = await importOriginal<typeof import("../render/babylon/BabylonSurface")>();
  class FakeBabylonSurface {
    readonly id = surfaces.length;
    /** The surface's handle: a page canvas as far as the engine asks (a style, and an event target). */
    readonly surface = { style: { display: "block" }, addEventListener(): void {}, removeEventListener(): void {} };
    drew: string[] = [];
    disposed = false;
    constructor() {
      surfaces.push(this as unknown as FakeSurface);
      // Anything else the engine asks of a surface is a no-op.
      return new Proxy(this, { get: (t, k) => (k in t ? (t as Record<PropertyKey, unknown>)[k] : () => undefined) });
    }
    sync(): void {}
    render(world: { name: string }): void {
      this.drew.push(world.name);
    }
    releaseWorld(): void {}
    dispose(): void {
      this.disposed = true;
    }
  }
  return { ...original, BabylonSurface: FakeBabylonSurface };
});

const { Engine } = await import("../boot/Engine");
const { Input } = await import("../input/Input");
const { Assets } = await import("../scene/Assets");

type EngineInstance = import("../boot/Engine").Engine;
const engines: EngineInstance[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
  surfaces.splice(0);
  vi.restoreAllMocks();
});

async function create(headless = false) {
  // Input listens to the canvas the view has; there's no DOM here.
  vi.spyOn(Input, "attach").mockImplementation(() => {});
  vi.spyOn(Input, "retarget").mockImplementation(() => {});
  const engine = await Engine.create({
    headless,
    container: headless ? undefined : ({} as HTMLElement),
    bootstrap: { worlds: [{ name: "Menu" }, { name: "Lobby", tags: ["server"] }] },
    assets: Assets.fromObject({ "scenes/empty.scene.json": { format: "myco.scene@1", nodes: [] } }),
  });
  engines.push(engine);
  return engine;
}

const states = (engine: EngineInstance) =>
  Object.fromEntries(engine._viewStates().map((s) => [s.name, { main: s.mainView, input: s.takesInput, handed: s.viewHanded }]));

describe("Engine._handView", () => {
  it("gives another World the main view and input, keeps the old surface hidden, and hands it back", async () => {
    const engine = await create();
    const [menuSurface] = surfaces;
    engine.createWorld({ name: "Match", tags: ["client"] });
    engine.step(1 / 60);
    expect(menuSurface.drew).toEqual(["Menu"]); // the Match World wants the view, but the Menu has it

    const handBack = engine._handView("Match");
    expect(states(engine)).toMatchObject({
      Menu: { main: false, input: false, handed: true },
      Match: { main: true, input: true, handed: false },
    });
    expect(surfaces).toHaveLength(2);
    const matchSurface = surfaces[1];
    expect(menuSurface.surface.style.display).toBe("none"); // kept, hidden: the Match surface takes its place
    expect(menuSurface.disposed).toBe(false);
    engine.step(1 / 60);
    expect(menuSurface.drew).toEqual(["Menu"]);
    expect(matchSurface.drew).toEqual(["Match"]);

    // Focusing the main view (the editor does on a click in the game view) keeps input with Match.
    engine._focusInput(null);
    expect(states(engine).Match.input).toBe(true);
    expect(() => engine._attachView("Menu", {} as HTMLElement)).toThrow(/handed its view/);

    handBack();
    expect(states(engine)).toMatchObject({
      Menu: { main: true, input: true, handed: false },
      Match: { main: false, input: false },
    });
    expect(matchSurface.disposed).toBe(true);
    expect(menuSurface.surface.style.display).toBe("block");
    engine.step(1 / 60);
    expect(menuSurface.drew).toEqual(["Menu", "Menu"]);
    expect(matchSurface.drew).toEqual(["Match"]);
    handBack(); // a no-op now
    expect(states(engine).Menu.main).toBe(true);
  });

  it("hands the view back when the World given it is destroyed, and names unknown Worlds", async () => {
    const engine = await create();
    const match = engine.createWorld({ name: "Match", tags: ["client"] });
    engine._handView("Match");
    match.destroy();
    expect(states(engine).Menu).toEqual({ main: true, input: true, handed: false });
    expect(surfaces[1].disposed).toBe(true);
    expect(() => engine._handView("Nope")).toThrow(/no World/);
  });

  it("disposes hidden surfaces with the Engine", async () => {
    const engine = await create();
    engine.createWorld({ name: "Match", tags: ["client"] });
    engine._handView("Match");
    engine.dispose();
    engines.splice(0);
    expect(surfaces.every((s) => s.disposed)).toBe(true);
  });
});

// ADR 0616: a lobby's match World loads behind the menu on a hidden surface the size of the main view,
// drawn each frame, and `_handView` later shows that same surface.
describe("Engine._prepareView", () => {
  type Canvas = { style: Record<string, string>; tabIndex?: number };
  const canvasOf = (s: FakeSurface) => s.surface as unknown as Canvas;
  const views = (engine: EngineInstance) => Object.fromEntries(engine._viewStates().map((s) => [s.name, s]));

  it("gives a World a hidden surface in the container that it draws to each frame, held or playing, and _handView shows it", async () => {
    const engine = await create();
    const [menuSurface] = surfaces;
    const match = engine.createWorld({ name: "Match", tags: ["client"], start: "held" });
    engine._prepareView("Match");
    expect(surfaces).toHaveLength(2);
    const hidden = surfaces[1];
    expect(canvasOf(hidden).style).toMatchObject({ visibility: "hidden", pointerEvents: "none" });
    expect(views(engine).Match).toMatchObject({ mainView: false, extraView: true, hiddenView: true, takesInput: false });
    expect(views(engine).Menu).toMatchObject({ mainView: true, takesInput: true });
    // Focusing it (a click in the editor's Worlds strip) doesn't give a hidden canvas the input.
    engine._focusInput("Match");
    expect(views(engine).Match.takesInput).toBe(false);
    expect(() => engine._attachView("Match", {} as HTMLElement)).toThrow(/hidden view/);

    engine.step(1 / 60); // playing until its first scene swaps in: a stepped frame
    expect(hidden.drew).toEqual(["Match"]);
    expect(menuSurface.drew).toEqual(["Menu"]);
    await match.load("scenes/empty.scene.json");
    expect(match.state).toBe("held");
    engine.step(1 / 60); // held: an idle frame, drawn to the hidden surface
    expect(hidden.drew).toEqual(["Match", "Match"]);
    expect(menuSurface.drew).toEqual(["Menu", "Menu"]);

    engine._handView("Match");
    expect(surfaces).toHaveLength(2); // no new surface: the hidden one is shown
    expect(canvasOf(hidden).style).toMatchObject({ visibility: "", pointerEvents: "", display: "block" });
    expect(canvasOf(menuSurface).style.display).toBe("none");
    expect(views(engine).Match).toMatchObject({ mainView: true, extraView: false, hiddenView: false, takesInput: true });
    expect(hidden.disposed).toBe(false);
  });

  it("goes with its World, and with the Engine; a World can't prepare the view it has", async () => {
    const engine = await create();
    const match = engine.createWorld({ name: "Match", tags: ["client"] });
    engine.createWorld({ name: "Other", tags: ["client"] });
    expect(() => engine._prepareView("Menu")).toThrow(/main view already/);
    expect(() => engine._prepareView("Lobby")).toThrow(/doesn't render/);
    engine._prepareView("Match");
    engine._prepareView("Other");
    const [, matchSurface, otherSurface] = surfaces;
    match.destroy();
    expect(matchSurface.disposed).toBe(true);
    expect(views(engine).Menu).toMatchObject({ mainView: true, takesInput: true });
    engine.dispose();
    engines.splice(0);
    expect(otherSurface.disposed).toBe(true);
  });

  it("headless, marks the World hidden without a surface", async () => {
    const engine = await create(true);
    engine.createWorld({ name: "Match", tags: ["client"] });
    engine._prepareView("Match");
    expect(surfaces).toHaveLength(0);
    expect(views(engine).Match).toMatchObject({ hiddenView: true, mainView: false });
    engine._handView("Match");
    expect(views(engine).Match).toMatchObject({ hiddenView: false, mainView: true, takesInput: true });
  });
});
