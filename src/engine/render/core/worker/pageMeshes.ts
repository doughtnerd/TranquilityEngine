/**
 * @internal Which meshes the worker's core has taken, as its page half knows them (task FX25, Q13 and Q20; W12b, Q34):
 * from the worker's answers alone (`pageCarried.ts`), as `pagePipelines.ts` knows its pipelines. It answers the page
 * host's `CoreHost.meshCommit` and `meshAnswer` (`CoreHostOptions.meshTaken`) in the words a core on the page answers
 * with, so a mesh counts as sent for the page's writers (`worldRows.ts`; a static cell and an HLOD proxy wait for it)
 * when the core that draws holds its vertices, and not while that core refuses them; and one the worker's device had no
 * memory for, which it says a frame or more after it took it, is handed over again.
 *
 * The writers ask again each frame until they hear (a call alone, no byte: `worldRows.ts`' `send`), and the first
 * question after a mesh was taken says so, once.
 *
 * **A World that builds no frame of its own** (a paused game drawn again after an edit; task FX28, Q28): the writers ask
 * in a frame only, so the surface asks for one while a mesh waits ({@link PageMeshes.waits}). A mesh the core refuses
 * does not count: only what waits for it knows how long that is worth (`staticBlockRows.ts`' `REFUSED_FRAMES`).
 */
import type { MeshWord } from "../CoreHost";
import { LOST, PageCarried, REFUSED, TAKEN, WAITS } from "./pageCarried";

const counts = (state: number): boolean => state !== REFUSED;

/** See the file's header. One a page half, across its restarts. */
export class PageMeshes extends PageCarried {
  /** Whether a mesh waits for its answer, or for the frame in which its writer hears of it. */
  waits(): boolean {
    return this.any(counts);
  }

  /** What became of mesh `mesh`'s last bytes (the writers' question; that they were taken is said once and then forgotten). */
  word(mesh: number): MeshWord {
    const state = this.states.get(mesh);
    if (state === undefined) return "taken";
    if (state === TAKEN) this.states.delete(mesh);
    return state === TAKEN ? "taken" : state === REFUSED ? "refused" : state === WAITS ? "waits" : state === LOST ? "lost" : "sent";
  }
}
