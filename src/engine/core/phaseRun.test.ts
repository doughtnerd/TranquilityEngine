// ADR 0616 §1: a run through a load's phases, in order, with its deadlines (a phase stalled for 5 s counts as done;
// the whole run ends by its deadline), on fake timers.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LoadPhase } from "./loadProgress";
import { LOAD_DEADLINE_MS, LOAD_LIMIT_MS, PHASE_STALL_MS, PhaseRun, phaseOf } from "./phaseRun";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const step = (phase: LoadPhase, state: { done: number; total: number; complete: boolean; waitingOn?: string; work?: number }) => ({ phase, check: () => ({ waitingOn: "", ...state }) });

describe("PhaseRun (ADR 0616 §1)", () => {
  it("reports each phase as it begins and progresses, in order, and finishes when the last is complete", async () => {
    const lighting = { done: 0, total: 2, complete: false };
    const reports: string[] = [];
    const run = new PhaseRun([step("shaders", { done: 3, total: 3, complete: true }), step("lighting", lighting), step("frame", { done: 1, total: 1, complete: true })], {
      what: "test",
      deadlineAt: Date.now() + LOAD_DEADLINE_MS,
      report: (phase, done, total) => reports.push(`${phase} ${done}/${total}`),
    });
    let finished = false;
    void run.finished.then(() => (finished = true));
    run.tick();
    expect(reports).toEqual(["shaders 3/3", "lighting 0/2"]);
    lighting.done = 1;
    run.tick();
    run.tick(); // nothing changed: not reported again
    lighting.done = 2;
    lighting.complete = true;
    run.tick();
    await Promise.resolve();
    expect(reports).toEqual(["shaders 3/3", "lighting 0/2", "lighting 1/2", "lighting 2/2", "frame 1/1"]);
    expect(finished).toBe(true);
  });

  it("counts a phase without progress for 5 s as done, warning what it waited on, and goes on to the next", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const frame = { done: 0, total: 1, complete: false };
    const reports: string[] = [];
    const run = new PhaseRun([step("lighting", { done: 1, total: 3, complete: false, waitingOn: "2 reflection probe capture(s)" }), step("frame", frame)], {
      what: "The load of \"a.scene.json\"",
      deadlineAt: Date.now() + LOAD_DEADLINE_MS,
      report: (phase) => reports.push(phase),
    });
    run.tick();
    vi.advanceTimersByTime(PHASE_STALL_MS - 1);
    expect(reports).toEqual(["lighting"]);
    vi.advanceTimersByTime(1); // its own timer: no frame needs to be drawn
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("the lighting phase made no progress for 5 s, waiting on 2 reflection probe capture(s)"));
    expect(reports).toEqual(["lighting", "frame"]);
    expect(run.done).toBe(false);
    frame.done = 1;
    frame.complete = true;
    run.tick();
    expect(run.done).toBe(true);
  });

  it("doesn't cut a phase that may not stall (a scene's assets), nor end it with no deadline", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const assets = { done: 0, total: 1, complete: false };
    const run = new PhaseRun([step("assets", assets)], { what: "test", deadlineAt: Infinity, stall: false });
    let finished = false;
    void run.finished.then(() => (finished = true));
    run.tick();
    await vi.advanceTimersByTimeAsync(PHASE_STALL_MS * 10);
    expect(finished).toBe(false); // a slow download is waited for
    expect(warn).not.toHaveBeenCalled();
    assets.done = 1;
    assets.complete = true;
    run.tick();
    await Promise.resolve();
    expect(finished).toBe(true);
  });

  it("restarts a phase's stall clock when it progresses", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const s = { done: 0, total: 10, complete: false };
    const run = new PhaseRun([step("shaders", s)], { what: "test", deadlineAt: Date.now() + LOAD_DEADLINE_MS });
    run.tick();
    for (let i = 1; i <= 3; i++) {
      vi.advanceTimersByTime(PHASE_STALL_MS - 100);
      s.done = i;
      run.tick();
    }
    expect(warn).not.toHaveBeenCalled();
    expect(run.done).toBe(false);
  });

  it("counts work a phase's units don't show as progress: no stall while it rises, a stall once it stops (ADR 0821, gap 17)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const s = { done: 0, total: 10, complete: false, work: 0, waitingOn: "40 warm-up draw(s)" };
    const run = new PhaseRun([step("shaders", s), step("frame", { done: 0, total: 1, complete: false })], { what: "test", deadlineAt: Date.now() + LOAD_DEADLINE_MS });
    run.tick();
    for (let i = 1; i <= 2; i++) {
      vi.advanceTimersByTime(PHASE_STALL_MS - 100);
      s.work += 7; // shaders made, no batch finished
      run.tick();
    }
    expect(warn).not.toHaveBeenCalled();
    vi.advanceTimersByTime(PHASE_STALL_MS);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenLastCalledWith(expect.stringContaining("the shaders phase made no progress"));
  });

  it("goes on past its deadline while a phase's work count rises (ADR 0821, gap 17)", () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const s = { done: 0, total: 10, complete: false, work: 0 };
    const run = new PhaseRun([step("shaders", s)], { what: "test", deadlineAt: Date.now() + LOAD_DEADLINE_MS });
    run.tick();
    for (let t = 0; t < LOAD_DEADLINE_MS + 3 * PHASE_STALL_MS; t += 1000) {
      vi.advanceTimersByTime(1000);
      s.work++;
      run.tick();
    }
    expect(run.done).toBe(false);
    vi.advanceTimersByTime(PHASE_STALL_MS);
    expect(run.done).toBe(true);
  });

  it("ends the run at its deadline when its phase isn't getting work done", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const s = { done: 0, total: 10, complete: false };
    const run = new PhaseRun([step("shaders", s), step("frame", { done: 0, total: 1, complete: false })], { what: "test", deadlineAt: Date.now() + LOAD_DEADLINE_MS });
    run.tick();
    // The total changing keeps the stall clock from firing, but no unit gets done: the deadline ends it.
    for (let t = 0; t < LOAD_DEADLINE_MS; t += 4000) {
      vi.advanceTimersByTime(4000);
      s.total++;
      run.tick();
    }
    expect(run.done).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("reached its 15 s deadline in the shaders phase"));
  });

  it("goes on past its deadline while its phase gets work done, says so once, and says when it was ready (ADR 0819)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const s = { done: 0, total: 100, complete: false, waitingOn: "90 pipeline compile(s)" };
    const run = new PhaseRun([step("shaders", s)], { what: "test", deadlineAt: Date.now() + LOAD_DEADLINE_MS });
    run.tick();
    for (let t = 0; t < LOAD_DEADLINE_MS + 20_000; t += 4000) {
      vi.advanceTimersByTime(4000);
      s.done++;
      run.tick();
    }
    expect(run.done).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledTimes(1);
    expect(info).toHaveBeenCalledWith(expect.stringMatching(/test is past its 15 s deadline in the shaders phase and goes on while it gets work done \(waiting on 90 pipeline compile\(s\)\)/));
    s.complete = true;
    run.tick();
    await Promise.resolve();
    expect(run.done).toBe(true);
    expect(info).toHaveBeenLastCalledWith(expect.stringMatching(/test was ready [\d.]+ s past its 15 s deadline/));
  });

  it("ends a run past its deadline once its phase stops getting work done, by its own timer (ADR 0819)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const s = { done: 0, total: 100, complete: false };
    const run = new PhaseRun([step("shaders", s)], { what: "test", deadlineAt: Date.now() + LOAD_DEADLINE_MS, stall: false });
    run.tick();
    for (let t = 0; t < LOAD_DEADLINE_MS + 8000; t += 4000) {
      vi.advanceTimersByTime(4000);
      s.done++;
      run.tick();
    }
    expect(run.done).toBe(false);
    vi.advanceTimersByTime(PHASE_STALL_MS + 10); // nothing more gets done, and nobody ticks it
    expect(run.done).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/reached its 15 s deadline in the shaders phase and stopped getting work done [\d.]+ s later/));
  });

  it("doesn't count time the page's thread was held against a phase: a frame longer than the deadline isn't a load that stopped (ADR 0820)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const s = { done: 0, total: 300, complete: false };
    const run = new PhaseRun([step("shaders", s)], { what: "test", deadlineAt: Date.now() + LOAD_DEADLINE_MS });
    run.tick();
    // One frame makes shaders for 17.5 s: no timer runs meanwhile, and the run is looked at only after it.
    vi.setSystemTime(Date.now() + 17_500);
    run.tick();
    expect(run.done).toBe(false);
    expect(warn).not.toHaveBeenCalled();
    expect(info).toHaveBeenCalledWith(expect.stringContaining("is past its 15 s deadline in the shaders phase"));
    // From there the rule is the usual one: nothing done for 5 s ends it.
    vi.advanceTimersByTime(PHASE_STALL_MS + 10);
    expect(run.done).toBe(true);
  });

  it("ends a run that still gets work done at its limit, 120 s (ADR 0819)", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "info").mockImplementation(() => {});
    const s = { done: 0, total: 1_000_000, complete: false };
    const run = new PhaseRun([step("shaders", s)], { what: "test", deadlineAt: Date.now() + LOAD_DEADLINE_MS });
    run.tick();
    for (let t = 0; t < LOAD_LIMIT_MS - 4000; t += 4000) {
      vi.advanceTimersByTime(4000);
      s.done++;
      run.tick();
    }
    expect(run.done).toBe(false);
    vi.advanceTimersByTime(4000);
    s.done++;
    run.tick();
    expect(run.done).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("reached its 120 s limit in the shaders phase"));
  });

  it("runs a promise as a phase: complete when it settles, and rethrows its failure", async () => {
    let tick = () => {};
    let done = 0;
    let finish!: () => void;
    const work = new Promise<void>((resolve) => (finish = resolve));
    const reports: string[] = [];
    const phase = phaseOf("assets", work, () => ({ done, total: 2, waitingOn: "" }), { what: "test", deadlineAt: Date.now() + LOAD_DEADLINE_MS, report: (p, d, t) => reports.push(`${p} ${d}/${t}`) }, (t) => (tick = t));
    done = 1;
    tick();
    done = 2;
    finish();
    await phase;
    expect(reports).toEqual(["assets 0/2", "assets 1/2", "assets 2/2"]);
    await expect(phaseOf("assets", Promise.reject(new Error("broken")), () => ({ done: 0, total: 0, waitingOn: "" }), { what: "test", deadlineAt: Date.now() + LOAD_DEADLINE_MS })).rejects.toThrow("broken");
  });
});
