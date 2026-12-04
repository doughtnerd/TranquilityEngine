import { GameObject, Transform, defineSystem, PresentationSystemGroup } from "myco";
import { Despawn, GameState, Scroller } from "./data";

/** Scrolls ground, background and pipes; stops when the game state says so. */
defineSystem({
  name: "game.Scroll",
  query: [Transform, Scroller],
  onUpdate(rows, state) {
    const game = state.single(GameState);
    if (game && !game.scrolling) return;
    for (const row of rows) {
      const s = row.scroller;
      const p = row.transform.position;
      p.x -= s.speed * state.dt;
      if (s.wrapWidth > 0 && p.x <= -s.wrapWidth) p.x += 2 * s.wrapWidth;
    }
  },
});

/** Removes pipes once they have left the screen. */
defineSystem({
  name: "game.Despawn",
  group: PresentationSystemGroup,
  query: [Transform, Despawn],
  onUpdate(rows) {
    for (const row of rows) {
      if (row.transform.worldPosition.x < row.despawn.minX) GameObject.destroy(row.node);
    }
  },
});
