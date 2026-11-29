// The elements the engines render into (ADR 0022, 0513): the Editor World's viewport and the play-mode game view. They
// belong to the session, not to the Scene panel that shows them, so the session and the scene-view tools reach them
// without importing a view.
import { effect } from "@preact/signals";
import { playState } from "./state";

/** The elements the engines render into: kept for the whole session, whichever dock shows the scene. */
let elements: { viewport: HTMLDivElement; gameView: HTMLDivElement } | null = null;

/**
 * The Editor World's container (`#viewport`) and the game view during play mode
 * (`#game-view`, ADR 0022, tiled when several Worlds render). They outlive the Scene panel: when it moves to another dock, or
 * another tab hides it, they're detached and re-attached rather than recreated, so the engine
 * keeps its canvas and WebGL context.
 */
export function viewportElements(): { viewport: HTMLDivElement; gameView: HTMLDivElement } {
  if (elements) return elements;
  const make = (id: string) => Object.assign(document.createElement("div"), { id, className: id });
  elements = { viewport: make("viewport"), gameView: make("game-view") };
  const gameView = elements.gameView;
  effect(() => {
    gameView.hidden = playState.value === "edit";
  });
  return elements;
}
