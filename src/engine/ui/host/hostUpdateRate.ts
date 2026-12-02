/**
 * ADR 0667 part 6: a tree's update rate, as Ultralight's `View::set_max_render_fps()`. A capped tree's frame work (its
 * flush hooks and its late sync: restyles, references, change notices) runs only on its update frames, at most `rate`
 * a second of the World's unscaled time, so its components hold still between them and the UI core has nothing new to
 * lay out. Input routed to one of its elements, a change in its canvas's laid-out size or scale, and a new tree (a
 * view enabled or shown) update it in the frame they happen. Trees with no cap, a rate of 0, or in the editor's edit
 * mode update every frame.
 */
import type { UIHostTree } from "./hostTree";
import { laidOutCanvas } from "./hostRegistry";

interface Gate {
  /** Updates a second; 0 (or less): every frame. Read each frame, so a change applies at once. */
  readonly rate: () => number;
  /** Unscaled seconds since its last update frame. */
  elapsed: number;
  /** The next frame updates whatever the rate (input, a resize, a new tree). */
  forced: boolean;
  /** This frame's decision. */
  due: boolean;
  width: number;
  height: number;
  scale: number;
}

const gates = new WeakMap<UIHostTree, Gate>();

/** Cap how often `tree` updates: `rate()` updates a second (0: every frame). Its first frame updates. */
export function capUIHostUpdates(tree: UIHostTree, rate: () => number): void {
  gates.set(tree, { rate, elapsed: 0, forced: true, due: true, width: -1, height: -1, scale: -1 });
}

/** `tree` updates in this frame's (or, after the late sync, the next frame's) update step, whatever its rate. */
export function requestUIHostUpdate(tree: UIHostTree): void {
  const g = gates.get(tree);
  if (g) g.forced = true;
}

/** Once a frame, before the flush: whether `tree` updates this frame (kept for `uiHostUpdating`). */
export function beginUIHostUpdate(tree: UIHostTree): boolean {
  const g = gates.get(tree);
  if (!g) return true;
  const canvas = laidOutCanvas(tree.world, tree.root._comp);
  if (canvas && (canvas.width !== g.width || canvas.height !== g.height || canvas.scale !== g.scale)) {
    if (g.width >= 0) g.forced = true; // its first layout isn't a resize
    g.width = canvas.width;
    g.height = canvas.height;
    g.scale = canvas.scale;
  }
  const rate = g.rate();
  if (!(rate > 0) || !tree._inPlay()) {
    g.elapsed = 0;
    g.forced = false;
    return (g.due = true);
  }
  const interval = 1 / rate;
  g.elapsed += tree.world.time.unscaledDeltaTime;
  if (g.forced) {
    g.forced = false;
    g.elapsed = 0;
    return (g.due = true);
  }
  // A small allowance for the sum of frame times (6 × 1/60 is a hair under 1/10); what's over carries on, so the
  // updates keep their schedule, but never more than one interval (a long frame doesn't buy a burst).
  if (g.elapsed >= interval - 1e-9) {
    g.elapsed = Math.min(Math.max(0, g.elapsed - interval), interval);
    return (g.due = true);
  }
  return (g.due = false);
}

/** Whether `tree` updates this frame, as `beginUIHostUpdate` decided. */
export function uiHostUpdating(tree: UIHostTree): boolean {
  return gates.get(tree)?.due ?? true;
}
