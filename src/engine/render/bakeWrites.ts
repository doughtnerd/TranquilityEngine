/**
 * When a bake of several files is read again. A scene's lightmaps (a `<scene>.lightmaps/` folder: images and the JSON
 * that says where they are sampled) and a crowd model's bake (three files) are each a **set**: written one file after
 * another, each announced as it is (`Assets.onChanged`), and right only together. Not public API.
 *
 * **The editor's writers say when.** A writer holds {@link _beginBakeWrite} open around its writes and ends it in a
 * `finally`. Meanwhile nothing of the set is read, whatever is announced; the first frame after the end reads it, once.
 * A write that threw ends it too: what is then read is what the project holds, files of two bakes perhaps, until the set
 * is baked again. One never ended (its write never settled) is given up {@link ABANDONED_FRAMES} frames after the last
 * word of the set.
 *
 * **Any other change** (a checkout, a tool outside the editor, an image retouched by hand) is read once nothing was
 * heard of the set for {@link QUIET_FRAMES} frames. No reader asks which files were heard of or what they hold. So **a
 * writer slower than that, one file from the next, is read in between: files of two bakes are drawn together**, until
 * the quiet after its last file reads the set again.
 *
 * **The clock is the reader's own frames** ({@link BakeWatch.step}). While none runs (a hidden tab, a paused game)
 * nothing is read, nor drawn; words heard meanwhile are waited out from the next frame on, and a writer's end is read in
 * that frame. Frames, not time: after a pause a clock would say quiet of a set whose words were still to come.
 *
 * **Held here:** the writers open now, gone as they end, and the readers' watches, weakly: a watch goes with its reader,
 * and what is left of it with the next watch made.
 */
import { Assets } from "../scene/Assets";

/** Half a second at 60 frames a second: the files of a checkout, which the editor reads and announces one by one, are well under it apart. */
const QUIET_FRAMES = 30;
/** A minute at 60 frames a second with no file written: longer than an atlas takes to encode, or a far mesh to bake. */
const ABANDONED_FRAMES = 3600;

/** A writer between its beginning and its end. */
interface Writer {
  readonly set: string;
}

const writers: Writer[] = [];
let watches: WeakRef<BakeWatch>[] = [];

function writing(set: string): boolean {
  for (let i = 0; i < writers.length; i++) if (writers[i]!.set === set) return true;
  return false;
}

/** Tells `set`'s watches of a word, or that it is to be read in the next frame (`now`). */
function tell(set: string, now: boolean): void {
  for (const ref of watches) {
    const watch = ref.deref();
    if (watch?.set === set) watch._heard(now);
  }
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
  const writer: Writer = { set };
  writers.push(writer);
  tell(set, false);
  let ended = false;
  return () => {
    if (ended) return;
    ended = true;
    const at = writers.indexOf(writer);
    if (at >= 0) writers.splice(at, 1); // (else given up)
    if (!writing(set)) tell(set, true);
  };
}

/** @internal One reader's watch of one set. A set nothing is heard of costs a comparison a frame. */
export class BakeWatch {
  /** The frames since the last word of the set; -1 when all heard was read. */
  private quiet: number;

  /** Watches `set`, whose files are those `holds` answers true for. */
  constructor(
    readonly set: string,
    readonly holds: (path: string) => boolean,
  ) {
    this.quiet = writing(set) ? 0 : -1;
    watches = watches.filter((ref) => ref.deref() !== undefined);
    watches.push(new WeakRef(this));
  }

  /** Something was heard of the set that {@link step} has not said to read yet: a reading begun before is not to be used. */
  get pending(): boolean {
    return this.quiet >= 0;
  }

  /** A writer is at it: the set is not to be read, not for the first time either. */
  get writing(): boolean {
    return this.quiet >= 0 && writing(this.set);
  }

  /** Counts a frame. True in the one in which the set is to be read again. */
  step(): boolean {
    if (this.quiet < 0) return false;
    this.quiet++;
    if (writing(this.set)) {
      if (this.quiet <= ABANDONED_FRAMES) return false;
      for (let i = writers.length - 1; i >= 0; i--) if (writers[i]!.set === this.set) writers.splice(i, 1);
    }
    if (this.quiet <= QUIET_FRAMES) return false;
    this.quiet = -1;
    return true;
  }

  /** @internal This module's word to it. */
  _heard(now: boolean): void {
    this.quiet = now ? QUIET_FRAMES : 0;
  }
}
