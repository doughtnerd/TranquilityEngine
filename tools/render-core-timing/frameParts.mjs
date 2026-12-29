// One recorded frame of the core, cut into the parts of its CPU time (task X2). `frameParts` is also sent to the page as
// its source text (run.mjs `pageLib`), so it is self-contained: no import, no outer name.
//
// WHERE THE PLAN ENDS. The surface's own times are durations (`Graphics.frameStats`: syncMs, prepareMs, passesMs; the
// three are cpuMs), and the encoders' are moments, so one moment of the frame is needed to lay one over the other: when
// the World's render phase ended and how long it took (the Engine's timing, page.mjs). The phase is the sync, then the
// plan, then the passes, so the plan ended at `renderEnd − renderMs + syncMs + prepareMs`. What the phase does before the
// sync's own clock starts is not in that sum, so the moment is early by that little: an encoder of the passes is
// never taken for one of the plan's.

/** The columns `frameParts` fills, by what they hold; an encoder's is `profile.encode:` and its label. */
export const ENCODE_PREFIX = "profile.encode:";

/**
 * The parts, in milliseconds, of the frame `raw` (recorder.mjs), whose `Graphics.frameStats` were `stats`:
 * - `profile.setup`: the plan's end to the first encoder of the passes;
 * - `profile.encode:<label>`: from an encoder's creation to its finish, by the encoder's label;
 * - `profile.submit`: inside `queue.submit`, for the passes; `profile.between`: from the first encoder to the last submit's
 *   return, less the encoding and the submits;
 * - `profile.early`: encoding and submits before the plan's end (inside the sync's or the plan's own time);
 * - `profile.encoders`, `profile.submits`, `profile.draws`, `profile.indirect`, `profile.dispatches`: counts.
 * A frame with no encoder after the plan's end, or an anchor that is missing, has no `profile.setup`: it cannot be cut.
 */
export function frameParts(raw, stats, anchor) {
  const out = { "profile.encoders": raw.encoders.length, "profile.submits": raw.submits.length, "profile.draws": raw.draws, "profile.indirect": raw.indirect, "profile.dispatches": raw.dispatches };
  const planned = anchor.renderEnd - anchor.renderMs + stats.syncMs + stats.prepareMs;
  const mine = raw.encoders.filter((e) => e.from >= planned && e.to !== null);
  if (!Number.isFinite(planned) || !mine.length) return out;
  const submits = raw.submits.filter((s) => s.from >= planned);
  let first = Infinity, last = 0, encoding = 0, submitting = 0, early = 0;
  for (const e of mine) {
    const key = `profile.encode:${e.label}`;
    out[key] = (out[key] ?? 0) + (e.to - e.from);
    encoding += e.to - e.from;
    first = Math.min(first, e.from);
    last = Math.max(last, e.to);
  }
  for (const s of submits) {
    submitting += s.to - s.from;
    last = Math.max(last, s.to);
  }
  for (const e of raw.encoders) if (e.from < planned && e.to !== null) early += e.to - e.from;
  for (const s of raw.submits) if (s.from < planned) early += s.to - s.from;
  out["profile.setup"] = first - planned;
  out["profile.submit"] = submitting;
  out["profile.between"] = last - first - encoding - submitting;
  out["profile.early"] = early;
  return out;
}
