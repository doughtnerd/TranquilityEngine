import { GameObject, Transform, defineSystem, type DataView, PresentationSystemGroup } from "myco";
import { Despawn, GameState, Scroller } from "./data";

type ScrollerView = DataView<typeof Scroller.schema>;
type DespawnView = DataView<typeof Despawn.schema>;

/** Scrolls ground, background and pipes; stops when the game state says so. */
defineSystem({
  name: "game.Scroll",
  query: [Transform, Scroller],
  onUpdate(rows, state) {
    const game = state.single<{ scrolling: number }>(GameState);
    if (game && !game.scrolling) return;
    for (const row of rows) {
      const s = row.scroller as ScrollerView;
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
      if (row.transform.worldPosition.x < (row.despawn as DespawnView).minX) GameObject.destroy(row.node);
    }
  },
});
