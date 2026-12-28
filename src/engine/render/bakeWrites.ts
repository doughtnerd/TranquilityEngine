/**
 * When a bake of several files is read again. A scene's lightmaps (a `<scene>.lightmaps/` folder: images and the JSON
 * that says where they are sampled) and a crowd model's bake (three files) are each a **set**: written one file after
 * another, each announced as it is (`Assets.onChanged`), and right only together. Not public API.
 *
 * **The editor's writers say when.** A writer holds {@link _beginBakeWrite} open around its writes and ends it in a
 * `finally`. Meanwhile nothing of the set is read, whatever is announced; the first frame after the end reads it, once.
 * A write that threw ends it too: what is then read is what the project holds, files of two bakes perhaps, until the set
 * is baked again. One never ended (its write never settled) is given up {@link ABANDONED_MS} after the last word of the
 * set: a writer encodes before it begins, so between two words is one file's write. **Each watch gives up for itself**,
 * by its own frames: another, whose frames are fewer, goes on waiting until its own count. A watch made after one gave
 * up does not wait for that writer.
 *
 * **Any other change** (a checkout, a tool outside the editor, an image retouched by hand) is read once nothing was
 * heard of the set for {@link QUIET_FRAMES} frames. No reader asks which files were heard of or what they hold. So **a
 * writer slower than that, one file from the next, is read in between: files of two bakes are drawn together**, until
 * the quiet after its last file reads the set again.
 *
 * **The clock is the reader's own frames** ({@link BakeWatch.step}). While none runs (a hidden tab)
 * nothing is read, nor drawn; words heard meanwhile are waited out from the next frame on, and a writer's end is read in
 * that frame. Frames, not time: after a pause a clock would say quiet of a set whose words were still to come. Giving up
 * counts time too, but only what frames ran in: every sixty add the time they took, no more than a second.
 * So a screen of 240 frames a second waits the same minute as one of 60, and a tab hidden for an hour gives nothing up.
 *
 * **Held here:** the writers open now, gone as they end, and the readers' watches, weakly: a watch goes with its reader,
 * and what is left of it with the next watch made.
 */
import { Assets } from "../scene/Assets";

/** Half a second at 60 frames a second: the files of a checkout, which the editor reads and announces one by one, are well under it apart. */
const QUIET_FRAMES = 30;
/** A minute of frames with no file written: far longer than an atlas takes to write. */
const ABANDONED_MS = 60_000;
/** The clock is read every so many frames (each reading allocates its number), which count for no more than this. */
const CLOCK_FRAMES = 60, CLOCK_MS = 1000;

/** A writer between its beginning and its end. */
interface Writer {
  readonly set: string;
  /** Rising: the later one began has the greater. */
  readonly id: number;
  /** A watch gave it up. */
  abandoned: boolean;
}

const writers: Writer[] = [];
let begun = 0;
let watches: WeakRef<BakeWatch>[] = [];

/** Whether a writer of `set` begun after writer `since` is at it. */
function writing(set: string, since: number): boolean {
  for (let i = 0; i < writers.length; i++) if (writers[i]!.set === set && writers[i]!.id > since) return true;
  return false;
}

Assets.onChanged((path) => {
  for (const ref of watches) {
    const watch = ref.deref();
    if (watch?.holds(path)) watch._heard(false);
  }
});

/**
 * @internal A writer begins to write the files of `set` (a scene's lightmaps folder, or a crowd model's `.crowdclips`
 * path). Returns its end, to be called whatever happened (a `finally`); more calls of it do nothing.
 */
export function _beginBakeWrite(set: string): () => void {
  const writer: Writer = { set, id: ++begun, abandoned: false };
  writers.push(writer);
  for (const ref of watches) {
    const watch = ref.deref();
    if (watch?.set === set) watch._heard(false);
  }
  return () => {
    const at = writers.indexOf(writer);
    if (at < 0) return;
    writers.splice(at, 1);
    for (const ref of watches) {
      const watch = ref.deref();
      if (watch?.set === set) watch._ended();
    }
  };
}

/** @internal One reader's watch of one set. A set nothing is heard of costs a comparison a frame. */
export class BakeWatch {
  /** The frames since the last word of the set; -1 when all heard was read. */
  private quiet: number;
  /** The milliseconds counted since the last word, while a writer is at it, and when the clock was read last. */
  private waited = 0;
  private counted = 0;
  /** The last writer given up: neither it nor one begun before it is waited for. */
  private ignoring = 0;

  /** Watches `set`, whose files are those `holds` answers true for. */
  constructor(
    readonly set: string,
    readonly holds: (path: string) => boolean,
  ) {
    for (const w of writers) if (w.set === set && w.abandoned) this.ignoring = Math.max(this.ignoring, w.id);
    this.quiet = writing(set, this.ignoring) ? 0 : -1;
    watches = watches.filter((ref) => ref.deref() !== undefined);
    watches.push(new WeakRef(this));
  }

  /** Something was heard of the set that {@link step} has not said to read yet: a reading begun before is not to be used. */
  get pending(): boolean {
    return this.quiet >= 0;
  }

  /** A writer is at it: the set is not to be read, not for the first time either. */
  get writing(): boolean {
    return this.quiet >= 0 && writing(this.set, this.ignoring);
  }

  /**
   * The reader's look, which counts a `frame` unless it is another look in one counted already. True in the one in
   * which the set is to be read again: after a writer's end the first, counted or not.
   */
  step(frame = true): boolean {
    if (this.quiet < 0) return false;
    if (frame) this.quiet++;
    if (writing(this.set, this.ignoring)) {
      if (frame && this.quiet % CLOCK_FRAMES === 1) {
        const now = performance.now();
        if (this.quiet > 1) this.waited += Math.min(Math.round(now - this.counted), CLOCK_MS);
        this.counted = now;
      }
      if (this.waited < ABANDONED_MS) return false;
      for (let i = 0; i < writers.length; i++) {
        const w = writers[i]!;
        if (w.set !== this.set) continue;
        w.abandoned = true;
        this.ignoring = Math.max(this.ignoring, w.id);
      }
    }
    if (this.quiet <= QUIET_FRAMES) return false;
    this.quiet = -1;
    return true;
  }

  /** @internal This module's word to it: a file of the set, a writer's beginning, or (`now`) that it is to be read. */
  _heard(now: boolean): void {
    this.quiet = now ? QUIET_FRAMES + 1 : 0;
    this.waited = 0;
  }

  /** @internal This module's word to it: a writer ended. The set is read, unless another it waits for is at it. */
  _ended(): void {
    if (!writing(this.set, this.ignoring)) this._heard(true);
  }
}
