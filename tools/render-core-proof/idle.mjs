// The idle check before each run: is the machine quiet enough for a 1 ms difference to mean something?
//
// A Node script on Windows gets one cheap, honest signal: how busy the CPU's logical cores were over a short sample,
// from `os.cpus()` times (user + sys + irq against the total, per core, between two readings). It is summed into BUSY
// CORES (a fraction of each core, added up: 1.0 is one core fully used by something), because on a 32-thread machine
// one busy core is 3 % of the whole and a percentage threshold would hide it.
//
// The sample is taken before the browser opens, so the bench's own page is not in it. Thresholds (the defaults; the
// runner's `--idle-warn` and `--idle-refuse` change them): WARN at 1.0 busy cores, REFUSE at 2.0. A machine with a
// download, a build or an antivirus scan going has a core or more busy; a quiet desktop reads 0.1 to 0.5 (the sample
// includes the browser-less Node process itself). A refused run is not started: the runner stops (exit 3) and says what
// it saw; `--no-idle-check` records the check as skipped in the result file.
import { cpus } from "node:os";

/** The default thresholds, in busy cores. */
export const IDLE_WARN_CORES = 1.0;
export const IDLE_REFUSE_CORES = 2.0;
/** The sample's length (ms). */
export const IDLE_SAMPLE_MS = 3000;

/** Busy cores between two `os.cpus()` readings (arrays of `{ times: { user, nice, sys, idle, irq } }`), or null for no usable pair. */
export function busyCores(before, after) {
  if (!before?.length || before.length !== after?.length) return null;
  let busy = 0;
  for (let i = 0; i < before.length; i++) {
    const a = before[i].times, b = after[i].times;
    const total = b.user + b.nice + b.sys + b.idle + b.irq - (a.user + a.nice + a.sys + a.idle + a.irq);
    const idle = b.idle - a.idle;
    if (total > 0) busy += Math.min(1, Math.max(0, (total - idle) / total));
  }
  return busy;
}

/**
 * The decision for a measured `busy` (busy cores): `{ level: "ok" | "warn" | "refuse", busyCores, warnAt, refuseAt,
 * message }`. Null `busy` (no reading) is a warning: the check could not be made.
 */
export function decideIdle(busy, { warnAt = IDLE_WARN_CORES, refuseAt = IDLE_REFUSE_CORES } = {}) {
  if (busy === null || busy === undefined || !Number.isFinite(busy)) return { level: "warn", busyCores: null, warnAt, refuseAt, message: "the CPU could not be sampled: the idle check was not made" };
  const shown = busy.toFixed(2);
  if (busy >= refuseAt) return { level: "refuse", busyCores: busy, warnAt, refuseAt, message: `the machine is busy: ${shown} cores in use (refusing at ${refuseAt}); close what is running and try again` };
  if (busy >= warnAt) return { level: "warn", busyCores: busy, warnAt, refuseAt, message: `the machine is not quite idle: ${shown} cores in use (warning at ${warnAt})` };
  return { level: "ok", busyCores: busy, warnAt, refuseAt, message: `idle: ${shown} cores in use` };
}

/** Sample the CPU for `ms` and decide. `read` and `wait` are the clock and the sleep, injectable. */
export async function idleCheck(options = {}, { read = cpus, wait = (ms) => new Promise((done) => setTimeout(done, ms)), ms = IDLE_SAMPLE_MS } = {}) {
  const before = read();
  await wait(ms);
  const after = read();
  return { ...decideIdle(busyCores(before, after), options), sampleMs: ms };
}
