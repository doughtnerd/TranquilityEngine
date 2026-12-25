// What a long run says while it runs (the owner's rule: a run prints what it is doing and how long the rest will take).
// Pure: the clock's readings come in as numbers, so the tests drive it.
//
// The estimate is by page loads. Before any load has finished it is a guess from the frames a load draws (`loadGuessSeconds`:
// the warm-up, the cold and measured passes and the captures at GUESS_FPS, plus the page's start); after, it is the mean wall
// time of the loads finished so far times the loads left. A failed load counts as finished: its time was spent.

/** The frame rate the first guess assumes (the reference machine draws Night City at 1080p at about this rate). */
export const GUESS_FPS = 50;
/** The page's start before its first frame: the browser, the export's files, the scene's load and first compile (s, a guess). */
export const GUESS_START_SECONDS = 45;
/** Frames the captures take a view (benchCapture.ts: each shot waits for a drawn frame; a few frames each, three shots). */
const CAPTURE_FRAMES_PER_VIEW = 30;
/** Check 1's capture views (CoreStation.ts CAPTURE_VIEWS). */
const CAPTURE_VIEWS = 4;

/** A guess at one page load's wall time (s) from the run's options (lib.mjs `parseProofArgs`), before any load has run. */
export function loadGuessSeconds(o, { pictures = o.pictures } = {}) {
  const frames = o.warmup + (o.cold + o.pairs) * o.frames + (pictures ? CAPTURE_VIEWS * CAPTURE_FRAMES_PER_VIEW : 0);
  return GUESS_START_SECONDS + frames / GUESS_FPS;
}

/**
 * Seconds left: `doneSeconds` the wall times of the loads finished (s each), `loadsLeft` the loads still to run, `guess` the
 * first guess for a load (s). Returns `{ seconds, basis }`: basis "measured" (the mean of the finished loads) or "guess".
 */
export function remaining(doneSeconds, loadsLeft, guess) {
  const done = doneSeconds.filter((s) => Number.isFinite(s) && s >= 0);
  if (!done.length) return { seconds: loadsLeft * guess, basis: "guess" };
  const mean = done.reduce((a, b) => a + b, 0) / done.length;
  return { seconds: loadsLeft * mean, basis: "measured" };
}

/** A duration for a person: "45 s", "12 min", "1 h 05 min". */
export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "unknown";
  if (seconds < 90) return `${Math.round(seconds)} s`;
  const min = Math.round(seconds / 60);
  if (min < 90) return `${min} min`;
  return `${Math.floor(min / 60)} h ${String(min % 60).padStart(2, "0")} min`;
}

/**
 * The line a run prints before each page load: where it is, what it is doing, how long the rest should take.
 * `at`: `{ row, rows, id, what, load, loads }` (1-based counts; `what` such as "control (A/A)" or "A/B"), `elapsed` (s) and
 * `left` (remaining()'s).
 */
export function progressLine(at, elapsed, left) {
  const est = left.basis === "guess" ? "est., a guess before the first load" : "est., from the loads so far";
  return `row ${at.row} / ${at.rows} ${at.id}: ${at.what} load ${at.load} / ${at.loads}; ${formatDuration(elapsed)} so far, about ${formatDuration(left.seconds)} left (${est})`;
}
