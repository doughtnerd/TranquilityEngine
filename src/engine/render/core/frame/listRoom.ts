/**
 * @internal What one list of a pass can hold at most, on the core frame (ADR 0834; the correctness review's P1, C5 and
 * C3): the count the feeds size the core's lists from. **Room is counted, never guessed**: the feed that holds the
 * World's rows (`worldRows.ts`) keeps the two numbers below as its rows change, and every feed that has the core make
 * lists (the cameras' passes in `viewRows.ts`, the shadow rows in `lightRows.ts`) adds them to the frame's capacities
 * once for each list it asks for. **A third is of the frame, not of a list** (`casters`).
 *
 * - **`instances`**: the entries of the instance streams one list holds at most. A list holds a drawable row once, and
 *   twice while the row crossfades between two LOD levels (`render-core`'s `batch`, rule 1: the incoming copy in one
 *   level's fade twin, the outgoing copy in the other's), so it is the drawable rows plus the rows that can crossfade
 *   (those flagged `DRAWABLE_FLAGS.FADE` for a group's sake; a static block's row and an HLOD proxy's fade by their
 *   block's value, in one copy).
 * - **`draws`**: the draws one list makes of its ranges at most, before mirroring: a list holds a batch row in at most
 *   one range, and a range is drawn once for each submesh of its batch, so it is the sum over the batch rows of their
 *   submeshes; and the draws it makes of the crowds, which are no range: one for each bin (`crowdRows.ts`' `bins`), in
 *   the cameras' lists and the shadow rows' alike. It is never less than the batch rows, so it is also room for a
 *   list's range rows.
 * - **`casters`**: the rows of the caster list (the core's table of every caster the virtual shadow maps draw) at most: one
 *   for each submesh of each copy of each drawable, of whichever of its levels has the most.
 *
 * **Where they go.** `Capacities.instances` takes `instances` a list. `Capacities.ranges` takes `draws` a list: the
 * core gives its draw lists two records a range row (`render-core`'s `passes/scene.rs`, `draws_of`: a range whose
 * instances mirror and do not is drawn twice), so counting a range row for each submesh is what makes that room hold
 * every draw. A cluster view's bins, draws of its camera's list alone, are its own feed's to add (`clusterRows.ts`).
 *
 * A host with no World rows feed (a test of one writer) has them at 0: a reader then falls back on the row tables'
 * capacities, which is what there was to go by before.
 */
import type { CoreHost } from "../CoreHost";

/** See the file's header. */
export interface ListRoom {
  /** Instance stream entries one list holds at most. */
  instances: number;
  /** Draws one list makes of its ranges and the crowds' bins at most, before mirroring; never less than the batch rows. */
  draws: number;
  /** Rows the caster list holds at most: a submesh of a drawable's copy each. */
  casters: number;
}

const rooms = new WeakMap<CoreHost, ListRoom>();

/** The room one list takes on core `host`: written by the World's rows each frame they prepare, read by the feeds after. */
export function listRoom(host: CoreHost): ListRoom {
  let room = rooms.get(host);
  if (room === undefined) rooms.set(host, (room = { instances: 0, draws: 0, casters: 0 }));
  return room;
}
