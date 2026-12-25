/**
 * The render core's depth group (layout revision 7, `api-and-models.md` section 4.5, rulings R59 to R63; task C2): one
 * hand-over a frame, `execute_group(GROUP_DEPTH)`, in place of the cascades' two seams. It runs every pass row of the
 * depth group (today the sun's cascade passes, kind 2, which `coreCascades.ts` writes with `group` `GROUP_DEPTH`) in
 * row order into one command buffer and submits it.
 *
 * **Where it runs.** One frame-graph task ({@link addDepthGroupTask}), placed before the first shadow task, in an engine
 * that shares its device with the core. It asks the engine's cascade feed ({@link bindDepthGroup}) to decide the frame
 * (the fallback rule, `CoreCascades.group`), and the feed makes the call through {@link DepthGroupCall}: Babylon's
 * flush, then the core's submit (`runSeam`'s flush rule).
 *
 * **Which frames.** Only a frame whose every cascade is drawn whole (`all`): its rows are the group's. Until task C17
 * a frame with a cached cascade (still casters drawn again, or kept) is drawn as the proof drew it, by the proof's two
 * seams around Babylon's shadow task, with rows in no group (`api-and-models.md` section 4.5: `execute_seam` stays until
 * C17 retires it); the task makes no call then.
 *
 * **Chains** (R62). The rows drawing into one target (the map's layer) form one chain; a layer drawn whole is a chain
 * of one row. The host leaves a chain by a bit on any of its rows (`leave`, set here for every row of a layer the feed
 * leaves); the core decides before it encodes anything which chains it can encode, and answers `done` for the rows it
 * did. A layer is the core's only when every row of it is done; any other layer Babylon's shadow task draws whole, its
 * clear included.
 */
import type { FrameGraph } from "@babylonjs/core/FrameGraph/frameGraph.js";
import { FrameGraphTask } from "@babylonjs/core/FrameGraph/frameGraphTask.js";
import { GROUP_DEPTH, STATUS_OK, STATUS_PARTIAL } from "../core/abi";
import type { CoreHost } from "../core/CoreHost";
import { runSeam, type SeamHost } from "./sharedDevice";

/**
 * The group call of one feed: `leave` filled by layer, the call by the flush rule, and `done` read back by layer. Made
 * once; a frame allocates nothing.
 */
export class DepthGroupCall {
  /** The leave words handed to `executeGroup` (it reads as many as the masks block holds): grown, never shrunk. */
  private leave = new Uint32Array(1);
  private host: CoreHost | null = null;
  /** The core's `done` of the last call (the masks block's view, read before anything may grow the memory). */
  private done: ArrayLike<number> = this.leave;
  private readonly call = (): number => {
    const result = this.host!.executeGroup(GROUP_DEPTH, this.leave);
    this.done = result.done;
    return result.status;
  };
  /** The status of the last call. */
  status = 0;
  /** The layers (bit `n`: layer `n`) the last call drew whole: every row of the layer done. */
  drawn = 0;
  /** The layers the last call left to Babylon: those in `leave` and those the core refused. */
  left = 0;

  /**
   * One group call. `first` is the group bit of the feed's first row (the group rows before it in the pass table),
   * `layers[i]` the layer of its row `i` (`count` rows, in row order), `leaveLayers` the layers whose rows the core
   * neither clears nor draws (bit `n`: layer `n`). Returns the core's status; `drawn` and `left` say what it did.
   */
  run(engine: SeamHost, host: CoreHost, first: number, layers: ArrayLike<number>, count: number, leaveLayers: number): number {
    const words = (first + count + 31) >>> 5;
    if (words > this.leave.length) this.leave = new Uint32Array(Math.max(words, this.leave.length * 2));
    const leave = this.leave;
    leave.fill(0);
    let rowsOf = 0; // the layers with a row
    for (let i = 0; i < count; i++) {
      const layer = layers[i]!;
      rowsOf |= 1 << layer;
      if ((leaveLayers >>> layer) & 1) leave[(first + i) >>> 5]! |= 1 << ((first + i) & 31);
    }
    this.host = host;
    const status = runSeam(engine, this.call);
    this.host = null;
    this.status = status;
    let drawn = 0;
    if (status === STATUS_OK || status === STATUS_PARTIAL) {
      const done = this.done;
      let undone = 0;
      for (let i = 0; i < count; i++) {
        const bit = first + i;
        const set = bit >>> 5 < done.length && ((done[bit >>> 5]! >>> (bit & 31)) & 1) !== 0;
        if (set) drawn |= 1 << layers[i]!;
        else undone |= 1 << layers[i]!;
      }
      drawn &= ~undone;
    }
    this.drawn = drawn;
    this.left = rowsOf & ~drawn;
    return status;
  }
}

/** What draws an engine's depth group: its cascade feed (`CoreCascades.group`). */
export interface DepthGroupRunner {
  /** Decides the frame for the cascaded task of `generator` and makes the group call; true when the core drew. */
  group(generator: object): boolean;
}

/** By Babylon engine: the feed that draws its depth group. */
const runners = new WeakMap<object, DepthGroupRunner>();

/** Notes that `runner` draws the depth group of `engine` (the last one bound wins: a feed offered again). */
export function bindDepthGroup(engine: object, runner: DepthGroupRunner): void {
  runners.set(engine, runner);
}

/** Something with a cascaded shadow generator: Babylon's cascaded task, as `shadowPasses.ts` reads it. */
type GeneratorTask = object;

/**
 * Task C2's one frame-graph task: before the first shadow task, it has the depth group's feed of `engine` decide the
 * frame and make the group call ({@link DepthGroupRunner.group}), for the first of `tasks()` whose generator is the
 * feed's. A task that throws is logged once, and Babylon's shadow tasks draw on.
 */
export function addDepthGroupTask(graph: FrameGraph, engine: object, tasks: () => readonly GeneratorTask[]): void {
  graph.addTask(
    new DepthGroupTask("core_depth_group", graph, () => {
      const feed = runners.get(engine);
      if (!feed) return;
      const list = tasks();
      for (let i = 0; i < list.length; i++) {
        const generator = (list[i] as { _shadowGenerator?: object })._shadowGenerator;
        if (generator && feed.group(generator)) return;
      }
    }),
  );
}

class DepthGroupTask extends FrameGraphTask {
  private failed = false;

  constructor(
    name: string,
    graph: FrameGraph,
    private readonly run: () => void,
  ) {
    super(name, graph);
    this.onBeforeTaskExecute.add(() => {
      try {
        this.run();
      } catch (err) {
        if (!this.failed) console.error("[myco] the render core's depth group failed; Babylon's shadow tasks draw on:", err);
        this.failed = true;
      }
    });
  }

  record(): void {
    // The task's passes do nothing: the group call has run (above) by the time they do.
    this._frameGraph.addPass(this.name).setExecuteFunc(() => {});
    this._frameGraph.addPass(this.name + "_disabled", true).setExecuteFunc(() => {});
  }
}
