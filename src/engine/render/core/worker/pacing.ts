/**
 * @internal Frame pacing between the page and the core frame's worker (task W4′; ADR 0828: pacing is part of the render
 * core; `architecture.md` §7.4; `api-and-models.md` §3.7 and §10.7).
 *
 * **The rule.**
 *
 * 1. **The page builds a frame's packet only when the worker has room:** at most {@link MAX_FRAMES_IN_FLIGHT} frames
 *    sent and not yet answered (`framed`). A page frame without room builds nothing (the surface's `sync` and `render`
 *    do no work) and is counted as a wait; the World's changes stay in the World and in the row writers' cursors, so the
 *    next packet built carries every one of them (the writers catch up from versions and change lists, `worldRows.ts`):
 *    nothing is dropped, nothing is packed twice, and no queue grows on either side. The page never waits in a loop and
 *    sets no timer: it is woken by the worker's answer (a message) and builds on its next animation frame. Where nothing
 *    else will draw the World (a paused game, a resize), that answer asks for one animation frame that redraws it
 *    (`World.redraw`), and only when the engine's own frame did not build first.
 * 2. **The worker draws on its own `requestAnimationFrame`,** one frame an animation frame, oldest first, and never
 *    while its last frame is still on the GPU: it waits for `GPUQueue.onSubmittedWorkDone` (the proof's pacing, by GPU
 *    completion, `proof.md` §4), then asks for its next animation frame. A frame's answer goes back once the GPU has
 *    done its work and carries the frame's id and its times (`protocol.ts`, `framed`).
 * 3. **When the page is faster than the display** it waits (rule 1); when the worker is slower than the page, the page's
 *    simulation runs every animation frame as before (the World steps; only the surface waits), and the page builds a
 *    packet on the first animation frame after each answer, so it is never held back further than the rule's bound.
 * 4. **A hidden page** stops sending (the surface builds nothing while `document.hidden`) and tells the worker, which
 *    stops drawing; on its return both resume at one frame an animation frame, without a burst.
 *
 * **The default of two frames in flight.** Unreal's game thread runs at most one frame ahead of its render thread
 * (`FFrameEndSync`, "one frame of lag"), whose frame is in turn on the GPU: two frames between the simulation and the
 * glass. Unity's `QualitySettings.maxQueuedFrames` defaults to 2 for the same reason. The design takes two
 * (`architecture.md` §7.4 and its table of fixed numbers: "Frames in flight, worker build: 2"), and the proof measured
 * pacing with two (`proof.md` §4: one frame of added latency, never two; no time in long frames against 25 % unpaced).
 * One in flight would leave the GPU idle while the page builds and the message travels; three adds a frame of latency
 * and buys nothing when the worker waits on GPU completion anyway. The page writes the number into each packet's
 * `FrameSettings.max_frames_in_flight` (byte 63), which the ABI names for this; 0 there would mean the worker's own
 * default, the same two.
 *
 * **When the worker cannot answer** (task W5′): its device was lost, or it died and another takes its place. The frames
 * in flight are dropped ({@link PagePacer.dropInFlight}): there is room again at once, an answer that still comes for
 * one of them changes nothing, and ids go on from where they were (never one again, across workers too). **A hang** is
 * measured on the page's clock, over shown page frames that found no room since the last answer
 * ({@link PagePacer.stalls}): at {@link HANG_MS} of them, with at least {@link HANG_MIN_FRAMES} frames in it, the
 * surface takes the worker for hung ({@link PagePacer.hung}).
 *
 * Allocates nothing a frame: the times of the frames in flight sit in typed arrays sized at construction.
 */

/** The most frames sent to the worker and not yet answered (the file's header says why two). */
export const MAX_FRAMES_IN_FLIGHT = 2;

/**
 * Shown time, in ms of the page's clock, with no answer and no room, after which the worker is taken for hung and
 * replaced (`WorkerSurface.ts`). Ten seconds: a worker's first frames make their pipelines as they ask for them, which
 * on a cold shader cache takes seconds, and a slow GPU frame is an answer late, not a hang. A duration, not a count of
 * page frames: page frames are display refreshes, so 600 of them were 4.2 s at 144 Hz and 2.5 s at 240 Hz. Only shown
 * time counts: a hidden page asks the worker for nothing, and showing it starts the count again ({@link PagePacer.clearStalls}).
 */
export const HANG_MS = 10_000;

/**
 * The fewest page frames that must have found no room in those {@link HANG_MS} for the worker to be taken for hung.
 * The clock is the page's own, so one long main-thread stall or a debugger pause on the page advances it by seconds
 * between two frames; without a floor that single frame would kill a healthy worker whose answer is waiting in the
 * page's message queue. 120 frames are two seconds at 60 Hz and 0.5 s at 240 Hz: many more than any pause makes, and
 * still reached in the ten seconds by a page running at 12 frames a second or more (a slower page waits for them).
 */
export const HANG_MIN_FRAMES = 120;

/**
 * The page's half of the rule: whether there is room, the ids of the frames sent, and how old a frame was when its
 * answer came back. One a surface; the surface asks {@link room} before it builds and calls {@link sent} and
 * {@link answered} around the worker.
 */
export class PagePacer {
  private nextId = 1;
  private lastAnswered = 0;
  /** Frames up to this id were dropped (`dropInFlight`): an answer to one changes nothing. */
  private dropped = 0;
  private flying = 0;
  private waitCount = 0;
  private stallCount = 0;
  /** The page clock's ms at the first page frame of the current stall. */
  private stallBegan = 0;
  /** When each frame in flight was sent, by `id % (most + 1)`, in the page clock's ms. */
  private readonly sentAt: Float64Array;
  private age = 0;

  /**
   * @param now the page's clock, in ms (`performance.now()`)
   * @param most the most frames in flight (1 to 255: a byte of `FrameSettings`)
   */
  constructor(
    private readonly now: () => number,
    readonly most: number = MAX_FRAMES_IN_FLIGHT,
  ) {
    if (!(most >= 1 && most <= 255)) throw new RangeError(`frames in flight must be 1 to 255, not ${most}`);
    this.sentAt = new Float64Array(most + 1);
  }

  /** The worker may take another frame now. */
  room(): boolean {
    return this.flying < this.most;
  }

  /** Frames sent and not yet answered. */
  get inFlight(): number {
    return this.flying;
  }

  /** Page frames that found no room since the surface started. */
  get waits(): number {
    return this.waitCount;
  }

  /** The id of the last frame answered (0 before the first). */
  get presented(): number {
    return this.lastAnswered;
  }

  /** How long, in the page clock's ms, the last answered frame took from being sent to its answer arriving. */
  get presentedAgeMs(): number {
    return this.age;
  }

  /** Page frames that found no room since the last answer, the last drop or the last {@link clearStalls}: a hang's count (the file's header). */
  get stalls(): number {
    return this.stallCount;
  }

  /** Ms of the page's clock since the first page frame of the current stall (0 with none): a hang's duration. */
  get stalledMs(): number {
    return this.stallCount > 0 ? this.now() - this.stallBegan : 0;
  }

  /** The worker is silent for a hang: {@link HANG_MS} of shown time and at least {@link HANG_MIN_FRAMES} page frames in it (the constants say why both). */
  get hung(): boolean {
    return this.stallCount >= HANG_MIN_FRAMES && this.stalledMs >= HANG_MS;
  }

  /** A page frame found no room and built nothing. `stalled`: the page was shown, so it counts toward a hang. */
  waited(stalled = true): void {
    this.waitCount++;
    if (!stalled) return;
    if (this.stallCount === 0) this.stallBegan = this.now();
    this.stallCount++;
  }

  /** The stalls counted so far do not count toward a hang (the page was hidden meanwhile: the worker drew nothing). */
  clearStalls(): void {
    this.stallCount = 0;
  }

  /**
   * The frames in flight will not be answered, or their answers no longer count (the worker's device was lost, or a new
   * worker takes its place): there is room again, and the ids go on from the next.
   */
  dropInFlight(): void {
    this.dropped = this.nextId - 1;
    this.flying = 0;
    this.stallCount = 0;
  }

  /** A frame is being sent: its id (from 1, never repeated, never going back). Call only with {@link room}. */
  sent(): number {
    const id = this.nextId++;
    this.sentAt[id % this.sentAt.length] = this.now();
    this.flying++;
    return id;
  }

  /**
   * The worker answered frame `id`. False for an id that is not in flight (answered already, dropped, or never sent),
   * which changes nothing. The worker answers in order, so an answer also stands for any earlier frame still counted
   * (none, from a worker that keeps the order).
   */
  answered(id: number): boolean {
    if (!(id > this.lastAnswered && id > this.dropped && id < this.nextId)) return false;
    this.flying = Math.max(0, this.nextId - 1 - id);
    this.lastAnswered = id;
    this.stallCount = 0;
    this.age = this.now() - this.sentAt[id % this.sentAt.length]!;
    return true;
  }
}

/** The worker's clock: its time, its animation frames, and when the GPU has done what was submitted. */
export interface WorkerClock {
  /** Ms (`performance.now()` in the worker). */
  now(): number;
  /** Runs `run` at the worker's next animation frame (`requestAnimationFrame` of the worker's scope). */
  nextFrame(run: () => void): void;
  /** Resolves when `queue` (a `GPUQueue`) has done the work submitted to it so far; null with no queue (the null device). */
  workDone(queue: unknown): Promise<void> | null;
}

/** The worker's clock from its global scope; a scope without `requestAnimationFrame` draws a frame as it arrives (still never while one is on the GPU). */
export function workerClock(): WorkerClock {
  const scope = globalThis as { requestAnimationFrame?: (run: () => void) => unknown };
  return {
    now: () => performance.now(),
    nextFrame: (run) => {
      if (typeof scope.requestAnimationFrame === "function") scope.requestAnimationFrame(() => run());
      else run();
    },
    workDone: (queue) => (queue as { onSubmittedWorkDone?: () => Promise<void> } | null)?.onSubmittedWorkDone?.() ?? null,
  };
}

/**
 * The frames waiting in the worker, oldest first, with when each arrived: a ring that grows when full and is never
 * emptied by shortening (V8 drops an array's backing store when it is emptied that way: `reuse.ts`), so a steady
 * frame's arrival and draw allocate nothing.
 */
class WaitingFrames<T> {
  private frames: (T | undefined)[] = new Array(4).fill(undefined);
  private arrived = new Float64Array(4);
  private head = 0;
  count = 0;

  push(frame: T, arrivedAt: number): void {
    if (this.count === this.frames.length) this.grow();
    const at = (this.head + this.count) % this.frames.length;
    this.frames[at] = frame;
    this.arrived[at] = arrivedAt;
    this.count++;
  }

  /** The oldest frame's arrival time (the queue is not empty). */
  firstArrivedAt(): number {
    return this.arrived[this.head]!;
  }

  /** The oldest frame, taken out (the queue is not empty). */
  shift(): T {
    const frame = this.frames[this.head]!;
    this.frames[this.head] = undefined;
    this.head = (this.head + 1) % this.frames.length;
    this.count--;
    return frame;
  }

  private grow(): void {
    const n = this.frames.length;
    const frames = new Array<T | undefined>(n * 2).fill(undefined), arrived = new Float64Array(n * 2);
    for (let i = 0; i < n; i++) {
      frames[i] = this.frames[(this.head + i) % n];
      arrived[i] = this.arrived[(this.head + i) % n]!;
    }
    this.frames = frames;
    this.arrived = arrived;
    this.head = 0;
  }
}

/**
 * The worker's half of the rule: frames are taken as they arrive and drawn one an animation frame, oldest first,
 * never while the last one's GPU work is not done, and not at all while the page is hidden. `draw` draws one and returns
 * what resolves when its GPU work is done (null: nothing was submitted, so nothing to wait for). The queue holds what
 * the page sent and has not had answered, so the page's rule bounds it.
 */
export class WorkerPacer<T> {
  private readonly waiting = new WaitingFrames<T>();
  private visible = true;
  private onGpu = false;
  private asked = false;
  private stopped = false;

  constructor(
    private readonly clock: WorkerClock,
    private readonly draw: (frame: T, arrivedAt: number) => Promise<void> | null,
  ) {}

  /** A frame arrived. */
  take(frame: T): void {
    if (this.stopped) return;
    this.waiting.push(frame, this.clock.now());
    this.ask();
  }

  /** The page was hidden or shown. */
  visibility(visible: boolean): void {
    this.visible = visible;
    this.ask();
  }

  /** Nothing more is drawn; what waits is let go of and returned (its buffers, for a disposal). */
  stop(): T[] {
    this.stopped = true;
    const frames: T[] = [];
    while (this.waiting.count > 0) frames.push(this.waiting.shift());
    return frames;
  }

  private ask(): void {
    if (this.asked || this.stopped || !this.visible || this.onGpu || this.waiting.count === 0) return;
    this.asked = true;
    this.clock.nextFrame(this.tick);
  }

  private readonly tick = (): void => {
    this.asked = false;
    if (this.stopped || !this.visible || this.onGpu) return;
    if (this.waiting.count === 0) return;
    const arrivedAt = this.waiting.firstArrivedAt();
    const frame = this.waiting.shift();
    let done: Promise<void> | null = null;
    try {
      done = this.draw(frame, arrivedAt);
    } finally {
      if (done) {
        this.onGpu = true;
        done.then(this.resume, this.resume);
      } else this.ask();
    }
  };

  /** The GPU did the last frame's work (or its device was lost): the next may be drawn. */
  private readonly resume = (): void => {
    this.onGpu = false;
    this.ask();
  };
}
