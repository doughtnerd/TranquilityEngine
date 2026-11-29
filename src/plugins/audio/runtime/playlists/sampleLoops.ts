/**
 * The loop a playlist voice plays with (ADR 0342, ADR 0343): a sample entry's `loop` setting turned into a region or a
 * core loop program, how it reaches the automation sink (at the start, again after a backend change), how a release or
 * a parameter ends or re-arms it, and where a start offset lands in it.
 */
import type { LoopBehaviour, SampleEntry } from "../../../../engine/audio/playlist/types";
import { loopBindingHolds } from "../../../../engine/audio/playlist/loopBehaviour";
import type { ParameterDef } from "../../../../engine/audio/parameters";
import type { AudioVoice } from "../backend";
import { sampleEdits, type samplePlan } from "../clipResolver";
import { warnOnce } from "../core/handle";
import { MAX_VOICE_LOOPS, type AutomationSink, type ParamRef, type VoiceLoop } from "../automation";
import type { LoopRun, PVoice } from "./liveNode";

/** A loop held until the release, which lets the pass finish. */
const HELD: LoopBehaviour = Object.freeze({ active: "held", exit: "finish", exitFadeMs: 40, reentry: "ignore" });
/** ADR 0342: the loop programs of voices playing a sample's loops (the core runs them; `resendLoop` sends them again). */
const programs = new WeakMap<LoopRun, readonly VoiceLoop[]>();

/** What a loop program reads of the instance's parameters. */
export interface LoopParameters {
  paramRef(name: string): ParamRef | null;
  param(name: string): { value: number; def: ParameterDef } | null;
}

/** A held loop over `start`..`end` (file seconds; `end` 0 the file's end), looping until released. */
export function heldLoop(start = 0, end = 0): LoopRun {
  return { start, end, behaviour: HELD, looping: true };
}

/**
 * The loop a sample entry plays with. `on` loops the trimmed region (released by `release`); `off` none; `inherit` the
 * sample's own loops as a core loop program (ADR 0342: directions, counts, crossfades, hold points, activations, exits
 * and re-entry run in the voice; `programs` keeps it), else (in an `untilStopped` playlist) the trimmed region until
 * released. A program's run is "held" when any of its loops is (so `release` sends its key-off); parameter loops are
 * the core's, read from their parameter's slot.
 */
export function loopFor(entry: SampleEntry, plan: ReturnType<typeof samplePlan>, trim: [number, number] | null, untilStopped: boolean, params: LoopParameters): LoopRun | null {
  const region = { start: trim?.[0] ?? 0, end: trim?.[1] ?? 0 };
  if (entry.loop === "off") return null;
  if (entry.loop === "on") return heldLoop(region.start, region.end);
  const loops = sampleEdits(entry.sample)?.loops ?? [];
  if (plan.loop || loops.length > 0) {
    if (loops.length > MAX_VOICE_LOOPS) warnOnce(`playlist:loops:${entry.sample}`, `[myco] ${entry.sample}: a voice plays at most ${MAX_VOICE_LOOPS} loops; the rest are ignored.`);
    const program: VoiceLoop[] = [];
    for (const l of loops.slice(0, MAX_VOICE_LOOPS)) {
      const b = l.binding;
      let param: ParamRef | null = null;
      let active = l.active;
      if (active === "parameter") {
        param = b ? params.paramRef(b.parameter) : null;
        if (!param) {
          // An unknown parameter (warned): the loop holds as its value does now, then stays.
          const p = b ? params.param(b.parameter) : null;
          if (!p || !loopBindingHolds(b!, p.value)) continue;
          active = "always";
        }
      }
      program.push({
        start: l.start, end: l.end, direction: l.direction, crossfade: l.crossfadeMs / 1000, count: l.count, active,
        ...(param && b ? { param, op: b.op, threshold: b.value } : {}),
        exit: l.exit, exitFade: l.exitFadeMs / 1000, reentry: l.reentry,
        // ADR 0350 (ABI 4.9): the seam and exit crossfades take the loop's shapes (absent: equal power).
        ...(l.crossfadeShape ? { crossfadeShape: l.crossfadeShape } : {}), ...(l.exitShape ? { exitShape: l.exitShape } : {}),
      });
    }
    const first = loops.find((l) => l.end > l.start) ?? loops[0]!;
    const held = loops.some((l) => l.active === "held");
    const behaviour: LoopBehaviour = { active: held ? "held" : "always", exit: first.exit, exitFadeMs: first.exitFadeMs, reentry: first.reentry };
    const run: LoopRun = { start: first.start, end: first.end, behaviour, looping: program.length > 0 };
    if (program.length > 0) programs.set(run, program);
    return run;
  }
  return untilStopped ? heldLoop(region.start, region.end) : null;
}

/** A sample voice just started with `loop`: its program, else its region when it has one to set (or plays one pass). */
export function startLoop(sink: AutomationSink, voice: AudioVoice, group: number, loop: LoopRun | null): void {
  const program = loop ? programs.get(loop) : undefined;
  if (program) sink.setLoops(voice, group, program);
  else if (loop && (loop.start > 0 || loop.end > 0 || !loop.looping)) sink.setLoop(voice, loop.start, loop.end, loop.looping);
}

/** The backend changed: a playing voice's loop again (a program, released again when it was; else its region). */
export function resendLoop(sink: AutomationSink, v: PVoice, group: number): void {
  const program = v.loop ? programs.get(v.loop) : undefined;
  if (program) {
    sink.setLoops(v.voice, group, program);
    if (!v.loop!.looping) sink.setLoop(v.voice, 0, 0, false);
  } else if (v.loop) sink.setLoop(v.voice, v.loop.start, v.loop.end, v.loop.looping);
}

/**
 * A loop ends by its exit settings. A program's key-off goes to the core, which lets its held loops go by each one's
 * exit (finish, jump or crossfade). A plain region: `finish` plays the pass out; `jump` leaves at once; `crossfade` as
 * `finish`.
 */
export function endLoop(sink: AutomationSink, v: PVoice): void {
  const loop = v.loop;
  if (!loop || !loop.looping) return;
  loop.looping = false;
  sink.setLoop(v.voice, loop.start, loop.end, false);
  if (programs.has(loop)) return;
  if (loop.behaviour.exit === "jump" && loop.end > 0) v.voice.seek(loop.end);
}

/** A parameter-bound loop turns on or off (`released`: the instance was released, so a loop that was left stays left). */
export function setLoopActive(sink: AutomationSink, v: PVoice, active: boolean, released: boolean): void {
  const loop = v.loop;
  if (!loop || loop.looping === active || programs.has(loop)) return; // a program's parameter loops are the core's
  if (!active) { endLoop(sink, v); return; }
  // After a release, or with `reentry: "ignore"`, a loop that was left stays left. TODO(ADR 0342 loop modes): `reenter`
  // jumps back into a region already passed; re-arming here only catches a voice still before the loop's end.
  if (released || loop.behaviour.reentry === "ignore") return;
  loop.looping = true;
  sink.setLoop(v.voice, loop.start, loop.end, true);
}

/**
 * How far into a sample entry (seconds after `from`, its trimmed start) a voice starts when the instance starts
 * `offset` seconds in: wrapped into its loop region when it loops; null when a one-pass sample would have ended.
 * `fileLength`: the file's length (null: unknown).
 */
export function offsetInto(offset: number, from: number, trim: [number, number] | null, loop: LoopRun | null, fileLength: number | null): number | null {
  const end = trim ? Math.min(trim[1], fileLength ?? Infinity) : (fileLength ?? Infinity);
  let at = from + offset;
  if (loop && loop.looping) {
    const ls = loop.start, le = loop.end > 0 ? loop.end : end;
    if (Number.isFinite(le) && le - ls > 1e-6 && at >= le) at = ls + ((at - ls) % (le - ls));
    return Math.max(0, at - from);
  }
  return Number.isFinite(end) && at >= end ? null : offset;
}
