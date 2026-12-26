// The reference harness's object-kind steps on a page (task H5a), the surface run.mjs uses: one session a load, which
// waits until the kind is idle (`settle`), reads each station's counters (`read`), gives the source of a capture taken
// at one phase of a temporal dither (`phaseCapture`), and runs a kind's fade step (`fade`). What it saw is
// `session.record` (`{ waits, fades, stations }`), which run.mjs gathers into `run.kinds`.
import { stepStation } from "../shadows/lib.mjs";
import { idleLine, idleSpec, kindRecord } from "./lib.mjs";
import { captureAtPhase, endFade, fadeTo, kindStats, setQuality, waitIdle } from "./page.mjs";

const ENGINE = "globalThis.__myco";

/** A page function's call as source text (run.mjs `call`): `f` applied to `args`, each an expression in the page. */
const source = (f, ...args) => `(${f.toString()})(${args.join(", ")})`;

/**
 * The source of one armed engine frame at `dither`'s phase (`{ period, phase }`) for the captures named in `keys`
 * (kinds/page.mjs `captureAtPhase`): it resolves `{ before, after, waited }` as captureOneFrame resolves `{ before,
 * after }`.
 */
export const phaseCapture = (keys, dither) => source(captureAtPhase, "globalThis", JSON.stringify(keys), JSON.stringify(dither.period), JSON.stringify(dither.phase));

/** The station label the fade step's capture is filed under: `<station>@fade<fraction>`. */
export const fadeLabel = (fade) => `fade${fade.fraction}`;

/**
 * A load's kind session: `kind` is a fixture's `KIND` (kinds/<fixture>.mjs) or null (a fixture of plain meshes: the
 * stations' draws are still read), `at` the load (`{ arm, load }`), `log` a line's sink.
 */
export function kindSession(kind, at, log = () => {}) {
  const record = { waits: [], fades: [], stations: [] };
  const spec = idleSpec(kind, at.arm);

  /** Waits until the kind is idle (no-op without a wait); records and logs the line. Resolves the wait's result, or null. */
  async function settle(page, where) {
    if (!spec) return null;
    const r = await page.evaluate(source(waitIdle, ENGINE, JSON.stringify(spec), `(${kindStats.toString()})`));
    const line = idleLine(at.arm, at.load, where, r);
    record.waits.push({ arm: at.arm, load: at.load, where, idle: r.idle, frames: r.frames, line, unmet: r.unmet, moving: r.moving, last: r.last });
    log(line);
    return r;
  }

  /** Reads one station's counters and checks them against the kind; resolves the record. */
  async function read(page, set, station, step = null) {
    const { values, notes } = await page.evaluate(source(kindStats, ENGINE));
    const r = kindRecord(kind, { arm: at.arm, load: at.load, set, station, step }, values, notes);
    record.stations.push(r);
    return r;
  }

  /**
   * The kind's fade step at `station` in set `set` (whose tier is `tier`): the crossfade tier (`fadeTier`) set, the
   * station held (`hold`, then `wait`), the kind let settle, one group held part-way (kinds/page.mjs `fadeTo`), and when
   * held, captured (`capture(step)`, filed as `<station>@fade<fraction>`) and read; then the set's tier and the group's
   * own settings put back (`endFade`) and the kind let settle again. Resolves the capture's record, or null.
   */
  async function fade(page, { set, station, tier, fadeTier, hold, wait, capture }) {
    const f = kind?.fade;
    if (!f) return null;
    await page.evaluate(source(setQuality, ENGINE, JSON.stringify(fadeTier)));
    await hold();
    await wait();
    await settle(page, `${set} ${station.name} before the fade (on ${fadeTier})`);
    const r = await page.evaluate(source(fadeTo, ENGINE, JSON.stringify({ ...f, tier: fadeTier })));
    record.fades.push({ arm: at.arm, load: at.load, group: f.group, steps: f.steps, fraction: f.fraction, ...r });
    log(`${at.arm} load ${at.load + 1} ${set} ${station.name}: ${r.held ? `${f.group} held at fade progress ${r.t.toFixed(4)} (rank ${r.rank} of ${f.steps})` : `the fade was not held: ${r.reason}`}`);
    let captured = null;
    if (r.held) {
      const step = { name: "fade", label: fadeLabel(f), index: null };
      captured = await capture(step);
      await read(page, set, stepStation(station.name, step.label), "fade");
    }
    await page.evaluate(source(endFade, ENGINE, JSON.stringify({ tier, group: f.group, duration: f.authored })));
    await settle(page, `${set} after the fade`);
    return captured;
  }

  return { record, settle, read, fade };
}
