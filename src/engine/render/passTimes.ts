// The GPU time of a frame's passes, by name (ADR 0825): the renderer-neutral half of `Graphics.frameStats.passMs`.
// A renderer's timer (`babylon/gpuPassTimer.ts` today) gives each timed pass the frame graph task it ran in and its
// own label; this turns the pair into one stable, readable name and sums the passes that share it (a task that runs
// the same kernel for several views is one entry, as Unreal's `stat gpu` lists a pass once). The device calls stay
// with the timer, so another renderer fills the same record the same way.

/** The record `FrameStats.passMs` holds: a pass's name to its GPU time in ms, summed over the frame's passes of that name. */
export type PassMs = Readonly<Record<string, number>>;

/** Names a record holds at most; passes past it add to `OTHER`. A frame graph's task and kernel names are a fixed set. */
const MAX_NAMES = 256;
/** Where the passes of names past `MAX_NAMES` are summed. */
export const OTHER_PASSES = "other";
/** A pass with neither a task nor a label. */
export const UNNAMED_PASS = "unnamed";

/**
 * A pass's name: its label inside its task as `task / label`, else whichever it has. A task is named as the frame
 * graph names it for debugging, `Kind (name)`: the part in parentheses is taken, as it is the one the scene gives.
 */
export function passName(task: string | null, label: string | null): string {
  const t = task ? taskName(task) : "";
  if (t && label) return `${t} / ${label}`;
  return t || label || UNNAMED_PASS;
}

function taskName(task: string): string {
  const open = task.indexOf("(");
  const close = task.lastIndexOf(")");
  return open >= 0 && close > open + 1 ? task.slice(open + 1, close) : task;
}

/**
 * One frame's pass times, in a record reused frame after frame: `begin` zeroes it, `add` sums a pass in. A name seen
 * once keeps its key (at 0 in a frame it didn't run), so a steady state allocates nothing: the names it builds are
 * cached by (task, label), which Babylon-style callers hand over as the same strings each frame.
 */
export class PassTimes {
  readonly record: Record<string, number> = {};
  private readonly names: string[] = [];
  private readonly cache = new Map<string | null, Map<string | null, string>>();

  /** Zero every pass; the next frame's `add`s sum into the record. */
  begin(): void {
    const names = this.names, record = this.record;
    for (let i = 0; i < names.length; i++) record[names[i]!] = 0;
  }

  /** Add a pass of `ms` run in `task` with `label` (either may be null). */
  add(task: string | null, label: string | null, ms: number): void {
    const name = this.nameOf(task, label);
    this.record[name] = (this.record[name] ?? 0) + ms;
  }

  private nameOf(task: string | null, label: string | null): string {
    let byLabel = this.cache.get(task);
    if (!byLabel) this.cache.set(task, (byLabel = new Map()));
    let name = byLabel.get(label);
    if (name === undefined) {
      name = passName(task, label);
      if (!(name in this.record)) {
        if (this.names.length >= MAX_NAMES) name = OTHER_PASSES;
        if (!(name in this.record)) {
          this.names.push(name);
          this.record[name] = 0;
        }
      }
      byLabel.set(label, name);
    }
    return name;
  }
}
