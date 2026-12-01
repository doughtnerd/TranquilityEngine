// The game view in play mode (ADR 0032, 0034): the Engine's main view, plus a tile for each other
// World that wants to render, made and removed as Worlds come and go (game code can create them
// at runtime). Clicking a tile gives its World local input. A strip lists every World, headless
// ones (a server, multiplayer play's thin clients) included, with pause and resume, and Step to
// advance just that World one frame (paused or not). The elements are plain DOM rather than Preact:
// each tile's surface must stay the same element for as long as its World draws into it.
import type { Engine } from "../engine";
import { attachWorldView, focusWorldInput, stepEngineWorld, worldViewStates, type WorldViewState } from "../engine/editor";

/** One stepped frame, in seconds (play mode's Step): a 60 Hz frame. A World ticking slower runs its fixed step every few steps, when due. */
export const STEP_SECONDS = 1 / 60;

export interface GameView {
  /** The main view's element: the Engine's container. */
  readonly main: HTMLElement;
  /** The play bar's own tools (Gizmos, Stats), after the World strip. */
  readonly tools: HTMLElement;
  /** A layer over the whole game view for overlays such as Stats (it takes no clicks itself). */
  readonly hud: HTMLElement;
  /**
   * Start following `engine`'s Worlds: tiles, input focus and the strip, updated every frame.
   * `thin`: multiplayer play's thin clients (ADR 0033 §9), noted as such in the strip.
   */
  attach(engine: Engine, options?: { thin?: readonly string[] }): void;
  /** Stop following, remove the tiles' surfaces and empty the container. */
  dispose(): void;
}

interface Tile {
  readonly element: HTMLDivElement;
  readonly label: HTMLSpanElement;
  /** Removes the World's surface (no-op for the main view, which the Engine owns). */
  readonly detach: () => void;
}

const div = (className: string) => Object.assign(document.createElement("div"), { className });

/** Lay out the game view in `container` (`#game-view`). The Engine is created into `main`, then `attach`ed. */
export function createGameView(container: HTMLElement): GameView {
  const tilesEl = div("game-tiles");
  const strip = div("world-strip");
  strip.setAttribute("role", "toolbar");
  strip.setAttribute("aria-label", "Worlds");
  const tools = div("play-tools");
  const bar = div("play-bar");
  bar.append(strip, tools);
  const hud = div("play-hud");
  container.replaceChildren(tilesEl, bar, hud);

  const makeTile = (): Omit<Tile, "detach"> & { surface: HTMLDivElement } => {
    const element = div("game-tile");
    const surface = div("game-surface");
    const label = Object.assign(document.createElement("span"), { className: "game-tile-label" });
    element.append(surface, label);
    tilesEl.append(element);
    return { element, label, surface };
  };
  const mainTile = { ...makeTile(), detach: () => {} };
  /** Tiles of the other rendering Worlds, by World name. */
  const tiles = new Map<string, Tile>();
  let frame = 0;
  let stripKey = "";
  let thin: ReadonlySet<string> = new Set();

  const update = (engine: Engine) => {
    const states = worldViewStates(engine);
    const main = states.find((s) => s.mainView) ?? null;
    // Not tiled: a World that handed the main view to another (the menu while a lobby's match World
    // plays, ADR 0068), which gets it back after, and a World drawing to a surface something else
    // gave it, which is on screen already.
    const others = states.filter((s) => s.renders && !s.mainView && !s.viewHanded && (!s.extraView || tiles.has(s.name)));

    for (const [name, tile] of tiles) {
      if (others.some((s) => s.name === name)) continue;
      tile.detach(); // the World is gone, or has the main view now (the Engine dropped its surface)
      tile.element.remove();
      tiles.delete(name);
    }
    for (const s of others) {
      if (tiles.has(s.name)) continue;
      const tile = makeTile();
      let detach: () => void;
      try {
        detach = attachWorldView(engine, s.name, tile.surface);
      } catch (err) {
        tile.element.remove(); // don't leave an empty tile behind each frame
        throw err;
      }
      tiles.set(s.name, { ...tile, detach });
      tile.element.addEventListener("pointerdown", () => engine.findWorld(s.name) && focusWorldInput(engine, s.name), { capture: true });
    }

    const tiled = tiles.size > 0;
    container.classList.toggle("tiled", tiled);
    // Runs every frame, so it writes only what changed: any DOM write dirties the page's styles,
    // and the next layout read (the renderer measures its canvas each frame) pays to restyle the editor.
    const show = (tile: Tile, s: WorldViewState | null) => {
      const name = s?.name ?? "";
      const label = s ? `World ${s.name}${s.takesInput ? " (has input)" : ""}` : "Game";
      if (tile.element.dataset.world !== name) tile.element.dataset.world = name;
      if (tile.label.textContent !== name) tile.label.textContent = name;
      const hasInput = tiled && !!s?.takesInput;
      if (tile.element.classList.contains("has-input") !== hasInput) tile.element.classList.toggle("has-input", hasInput);
      if (tile.element.getAttribute("aria-label") !== label) tile.element.setAttribute("aria-label", label);
    };
    show(mainTile, main);
    for (const [name, tile] of tiles) show(tile, states.find((s) => s.name === name)!);

    const key = JSON.stringify(states.map((s) => [s.name, s.frozen, s.state, s.renders]));
    if (key !== stripKey) {
      stripKey = key;
      renderStrip(engine, states);
    }
  };

  const renderStrip = (engine: Engine, states: readonly WorldViewState[]) => {
    strip.replaceChildren(
      ...states.map((s) => {
        const isThin = thin.has(s.name);
        // Marked when it doesn't run: frozen here, or paused by the game (ADR 0615). The button acts on the freeze only.
        const item = div(`world-item${s.paused ? " paused" : ""}${isThin ? " thin" : ""}`);
        item.dataset.world = s.name;
        const name = Object.assign(document.createElement("span"), { className: "world-name", textContent: s.name });
        const note = Object.assign(document.createElement("span"), {
          className: "world-note",
          // The editor's freeze (ADR 0615), then the World's own state when it isn't playing (a game paused or held it).
          textContent: [isThin ? "thin client" : s.renders ? "" : "headless", s.frozen ? "paused" : "", s.state !== "playing" ? s.state : ""].filter(Boolean).join(", "),
        });
        const button = Object.assign(document.createElement("button"), { textContent: s.frozen ? "Resume" : "Pause" });
        button.setAttribute("aria-label", `${s.frozen ? "Resume" : "Pause"} ${s.name}`);
        button.addEventListener("click", () => {
          if (!engine.findWorld(s.name)) return;
          // A debugger's pause: frozen, not paused, so the game's scripts aren't told and its state doesn't change.
          engine._freezeWorld(s.name, !s.frozen);
          update(engine);
        });
        const step = Object.assign(document.createElement("button"), {
          textContent: "Step",
          className: "world-step",
          title: `Advance ${s.name} one frame (a fixed step when one is due), paused or not`,
        });
        step.setAttribute("aria-label", `Step ${s.name}`);
        step.addEventListener("click", () => {
          if (!engine.findWorld(s.name)) return;
          try {
            stepEngineWorld(engine, s.name, STEP_SECONDS);
          } catch (err) {
            console.error(`[myco] Couldn't step World "${s.name}":`, err);
          }
        });
        item.append(name, note, button, step);
        return item;
      }),
    );
  };

  return {
    main: mainTile.surface,
    tools,
    hud,
    attach(engine, options) {
      thin = new Set(options?.thin ?? []);
      mainTile.element.addEventListener("pointerdown", () => focusWorldInput(engine, null), { capture: true });
      const loop = () => {
        frame = requestAnimationFrame(loop); // first, so an error below doesn't stop the view following its Worlds
        try {
          update(engine);
        } catch (err) {
          console.error("[myco] The game view couldn't update:", err);
        }
      };
      loop();
    },
    dispose() {
      cancelAnimationFrame(frame);
      for (const tile of tiles.values()) tile.detach();
      tiles.clear();
      container.replaceChildren();
      container.classList.remove("tiled");
    },
  };
}
