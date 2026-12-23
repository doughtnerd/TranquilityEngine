import { describe, expect, it } from "vitest";
import { FrameMonitor, guessTier, tierForGuess, type DeviceInfo, type TierGuess } from "../render/qualityDetect";

// Automatic quality detection (ADR 0055): the GPU guess, mapping onto tiers, and the frame monitor.

describe("guessTier", () => {
  const cases: [string, DeviceInfo, TierGuess][] = [
    ["swiftshader", { gpu: "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero)), SwiftShader driver)", cores: 16, memoryGB: 8 }, "lowest"],
    ["llvmpipe", { gpu: "llvmpipe (LLVM 15.0.7, 256 bits)" }, "lowest"],
    ["intel uhd", { gpu: "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11 vs_5_0 ps_5_0, D3D11)", cores: 8, memoryGB: 8 }, "low"],
    ["intel uhd small memory", { gpu: "ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11)", memoryGB: 2 }, "lowest"],
    ["mali", { gpu: "Mali-G78", cores: 8, memoryGB: 8 }, "low"],
    ["mali small memory", { gpu: "Mali-G78", memoryGB: 2 }, "lowest"],
    ["apple m2", { gpu: "Apple M2", cores: 8, memoryGB: 8 }, "low"],
    ["apple m3 max", { gpu: "Apple M3 Max", cores: 16, memoryGB: 8 }, "highest"],
    ["apple m3 max few cores", { gpu: "Apple M3 Max", cores: 4, memoryGB: 8 }, "default"],
    ["rtx strong", { gpu: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11 vs_5_0 ps_5_0, D3D11)", cores: 16, memoryGB: 8 }, "highest"],
    ["rtx modest", { gpu: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3070 Direct3D11)", cores: 6, memoryGB: 8 }, "default"],
    ["rtx low memory", { gpu: "NVIDIA GeForce GTX 1050", cores: 16, memoryGB: 4 }, "default"],
    ["rtx memory unknown, many cores", { gpu: "NVIDIA GeForce RTX 4090", cores: 24 }, "highest"],
    ["rtx memory unknown, 8 cores", { gpu: "NVIDIA GeForce RTX 4090", cores: 8 }, "default"],
    ["radeon rx", { gpu: "AMD Radeon RX 6800 XT", cores: 8, memoryGB: 8 }, "highest"],
    ["unknown", { gpu: "Some Mystery GPU", cores: 8, memoryGB: 8 }, "default"],
    ["unknown, 2 cores", { gpu: "Some Mystery GPU", cores: 2 }, "lowest"],
    ["missing", {}, "default"],
    ["missing, 2 cores", { cores: 2 }, "lowest"],
  ];
  it.each(cases)("%s", (_name, info, guess) => {
    const r = guessTier(info);
    expect(r.guess).toBe(guess);
    expect(r.reason.length).toBeGreaterThan(0);
  });
});

describe("tierForGuess", () => {
  it("maps onto four tiers", () => {
    const tiers = ["low", "medium", "high", "ultra"];
    expect(tierForGuess("lowest", tiers, "high")).toBe("low");
    expect(tierForGuess("low", tiers, "high")).toBe("medium");
    expect(tierForGuess("default", tiers, "high")).toBe("high");
    expect(tierForGuess("highest", tiers, "high")).toBe("ultra");
  });
  it("maps onto two tiers", () => {
    const tiers = ["low", "high"];
    expect(tierForGuess("lowest", tiers, "high")).toBe("low");
    expect(tierForGuess("low", tiers, "high")).toBe("high");
    expect(tierForGuess("default", tiers, "high")).toBe("high");
    expect(tierForGuess("highest", tiers, "high")).toBe("high");
  });
  it("maps onto one tier", () => {
    for (const g of ["lowest", "low", "default", "highest"] as const) expect(tierForGuess(g, ["only"], "only")).toBe("only");
  });
});

/** Feed `seconds` of frames of length `dt`, returning the results seen. */
function feed(m: FrameMonitor, seconds: number, dt: number): string[] {
  const out: string[] = [];
  for (let t = 0; t < seconds - 1e-9; t += dt) out.push(m.frame(dt));
  return out;
}

describe("FrameMonitor", () => {
  it("steady fast frames only watch, then finish", () => {
    const m = new FrameMonitor({ targetFps: 60 });
    const r = feed(m, 20, 1 / 60);
    expect(new Set(r)).toEqual(new Set(["watching", "done"]));
    expect(r[r.length - 1]).toBe("done");
    expect(m.frame(1 / 60)).toBe("done");
  });

  it("steady slow frames step down after the settle, and again only after another settle", () => {
    const m = new FrameMonitor({ targetFps: 60 });
    const dt = 1 / 20;
    // Nothing during the 3 s settle.
    expect(feed(m, 2.9, dt)).not.toContain("stepDown");
    let t = 2.9;
    let down = -1;
    for (let i = 0; i < 100 && down < 0; i++, t += dt) if (m.frame(dt) === "stepDown") down = t;
    expect(down).toBeGreaterThanOrEqual(3);
    expect(down).toBeLessThan(4.5);
    m.steppedDown();
    // Still slow, but the settle (3 s) comes first.
    expect(feed(m, 2.9, dt)).not.toContain("stepDown");
    expect(feed(m, 2, dt)).toContain("stepDown");
  });

  it("ignores hitches", () => {
    const m = new FrameMonitor({ targetFps: 60 });
    feed(m, 3.5, 1 / 60);
    for (let i = 0; i < 40; i++) expect(m.frame(0.5)).toBe("watching");
    expect(feed(m, 2, 1 / 60)).not.toContain("stepDown");
  });

  it("never steps down when at the lowest, and finishes", () => {
    const m = new FrameMonitor({ targetFps: 60 });
    m.setAtLowest(true);
    const r = feed(m, 20, 1 / 15);
    expect(r).not.toContain("stepDown");
    expect(r[r.length - 1]).toBe("done");
  });

  it("judges at high frame rates too (the window holds at most 256 frames)", () => {
    const m = new FrameMonitor({ targetFps: 1000 });
    // Against a 1000 fps target with a 1.4 factor, 1.43 ms frames are slow; 256 of them span only 0.37 s.
    const r = feed(m, 4, 1 / 700);
    expect(r).toContain("stepDown");
  });
});

/** Feed `seconds` of frames of `dt` s with the renderer's CPU and GPU times (ms); the verdicts after the settle. */
function feedTimed(m: FrameMonitor, seconds: number, dt: number, cpuMs: number, gpuMs: number): Set<string> {
  const out = new Set<string>();
  for (let t = 0; t < seconds - 1e-9; t += dt) {
    const v = m.frame(dt, cpuMs, gpuMs);
    if (t > 3) out.add(v);
  }
  return out;
}

// Decision D23: the tier also steps when the CPU alone misses the budget (60 fps: 16.7 ms), over the same window.
describe("FrameMonitor: the tier stepped to has a frame rate of its own (ADR 0824)", () => {
  it("judges the frames after a step against the new tier's frame rate", () => {
    const m = new FrameMonitor({ targetFps: 60 });
    const run = (dt: number, frames: number) => {
      let verdict: string = "watching";
      for (let i = 0; i < frames && verdict === "watching"; i++) verdict = m.frame(dt, Number.NaN, Number.NaN);
      return verdict;
    };
    // 33 frames a second: slow for 60.
    expect(run(0.03, 400)).toBe("stepDown");
    // The tier stepped to aims for 30: the same frames keep up.
    m.steppedDown(30);
    expect(run(0.03, 150)).toBe("watching");
    // And one that aims for 60 again doesn't.
    m.steppedDown(60);
    expect(run(0.03, 400)).toBe("stepDown");
  });
});

describe("FrameMonitor: which side misses the budget", () => {
  const SLOW = 1 / 30; // vsync halves the rate of a frame that misses 60 Hz

  it("GPU-bound: a slow GPU with a CPU inside the budget asks for the resolution-first step", () => {
    const r = feedTimed(new FrameMonitor({ targetFps: 60 }), 5, SLOW, 6, 30);
    expect(r.has("stepDown")).toBe(true);
    expect(r.has("stepDownCpu")).toBe(false);
  });

  it("CPU-bound: a CPU over the budget with GPU time under it steps at once", () => {
    const r = feedTimed(new FrameMonitor({ targetFps: 60 }), 5, SLOW, 24, 6);
    expect(r.has("stepDownCpu")).toBe(true);
    expect(r.has("stepDown")).toBe(false);
  });

  it("both over: resolution goes first (the CPU rule needs GPU time under the budget)", () => {
    const r = feedTimed(new FrameMonitor({ targetFps: 60 }), 5, SLOW, 24, 25);
    expect(r.has("stepDown")).toBe(true);
    expect(r.has("stepDownCpu")).toBe(false);
  });

  it("neither over: fast frames only watch, whatever the CPU and GPU times", () => {
    const r = feedTimed(new FrameMonitor({ targetFps: 60 }), 5, 1 / 60, 8, 8);
    expect([...r]).toEqual(["watching"]);
    // A CPU over the budget whose frames still keep up (the slow-frame rule's 1.4 × budget) isn't a step either.
    const near = feedTimed(new FrameMonitor({ targetFps: 60 }), 5, 0.019, 18, 6);
    expect([...near]).toEqual(["watching"]);
  });

  it("no GPU timer: CPU time filling the frame is CPU-bound; a CPU over the budget in a longer frame isn't", () => {
    // 24 ms of a 25 ms frame (no vsync): the frames dynamic resolution holds on.
    const filled = feedTimed(new FrameMonitor({ targetFps: 60 }), 5, 0.025, 24, Number.NaN);
    expect(filled.has("stepDownCpu")).toBe(true);
    expect(filled.has("stepDown")).toBe(false);
    // 20 ms of a 33 ms frame: something else fills the rest (the GPU, maybe): resolution first.
    const vsynced = feedTimed(new FrameMonitor({ targetFps: 60 }), 5, SLOW, 20, Number.NaN);
    expect(vsynced.has("stepDown")).toBe(true);
    expect(vsynced.has("stepDownCpu")).toBe(false);
  });

  it("GPU time on a minority of frames counts as no GPU timer", () => {
    const m = new FrameMonitor({ targetFps: 60 });
    const out = new Set<string>();
    let i = 0;
    for (let t = 0; t < 5; t += SLOW, i++) {
      // GPU time every third frame (6 ms, under the budget), CPU 20 ms of a 33 ms frame: not CPU-bound without a timer.
      const v = m.frame(SLOW, 20, i % 3 === 0 ? 6 : Number.NaN);
      if (t > 3) out.add(v);
    }
    expect(out.has("stepDown")).toBe(true);
    expect(out.has("stepDownCpu")).toBe(false);
  });

  it("the CPU rule follows the window: it ends a second after the CPU fits again", () => {
    const m = new FrameMonitor({ targetFps: 60, watchSeconds: 20 });
    expect(feedTimed(m, 5, SLOW, 24, 6).has("stepDownCpu")).toBe(true);
    // Still slow frames, now GPU-bound: within a second (30 frames) the window's median turns over.
    const after: string[] = [];
    for (let i = 0; i < 40; i++) after.push(m.frame(SLOW, 6, 30));
    expect(after.slice(0, 10)).toContain("stepDownCpu");
    expect(after.slice(30)).toEqual(Array(10).fill("stepDown"));
  });
});
