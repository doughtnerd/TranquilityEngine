import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultGraphics, type GraphicsSettings } from "../core/graphics";
import { MemoryStorage, Storage } from "../platform/Storage";
import { AUTO_QUALITY_KEY, startAutoQuality, type AutoQuality } from "../render/autoQuality";
import { DynamicResolutionFeed } from "../render/dynamicResolution";
import { takeGpuMsRead } from "../render/frameStats";
import { Graphics } from "../render/Graphics";

// Automatic quality (ADR 0055, 0322): whether to detect, the first pick, step-down from frame times and the saved
// detected tier, through the module's interface; Graphics keeps the active tier.

// Under Node there's no WebGL, so the GPU is unknown: with 8 cores the guess is "the default tier".
beforeAll(() => {
  vi.stubGlobal("navigator", { hardwareConcurrency: 8 });
});

let backend: MemoryStorage;
beforeEach(() => {
  backend = new MemoryStorage();
  Storage.use(backend);
});

afterEach(() => {
  Graphics._configure(defaultGraphics());
});

const auto = (extra: Partial<GraphicsSettings> = {}): GraphicsSettings => ({ ...defaultGraphics(), autoDetect: true, ...extra });
const tick = () => new Promise((r) => setTimeout(r, 0));

/** Configure Graphics as the project context does, then start automatic quality as project boot does. */
function boot(g: GraphicsSettings, saved?: unknown, detected?: unknown, platform: "desktop" | "web" | "mobile" = "web"): AutoQuality | null {
  Graphics._configure(g, saved, detected, platform);
  return startAutoQuality(g, saved);
}

/** Feed `count` frames of `dt` seconds; returns the indices (1-based) of frames after which the tier changed, and whether it still watches. */
function feed(aq: AutoQuality, count: number, dt: number): { changes: { frame: number; tier: string }[]; watching: boolean } {
  const changes: { frame: number; tier: string }[] = [];
  let watching = true;
  for (let i = 1; i <= count && watching; i++) {
    const before = Graphics.quality;
    watching = aq.frame(dt);
    if (Graphics.quality !== before) changes.push({ frame: i, tier: Graphics.quality });
  }
  return { changes, watching };
}

describe("the first pick", () => {
  it("maps an unrecognised GPU to the platform's default, not the desktop one", async () => {
    const g = auto({ platformDefaults: { mobile: "Low" } });
    expect(boot(g, undefined, undefined, "mobile")).not.toBeNull();
    expect(Graphics.quality).toBe("Low");
    expect(Graphics.detectQuality()).toBe("Low");
    expect(Graphics.autoDetected).toBe(true);
    await tick();
    expect(await backend.load("settings", AUTO_QUALITY_KEY)).toBe("Low");
  });

  it("detects when the saved tier no longer exists (renamed or removed)", () => {
    const g = auto({ platformDefaults: { web: "Medium" } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      expect(boot(g, "Gone")).not.toBeNull();
    } finally {
      warn.mockRestore();
    }
    expect(Graphics.quality).toBe("Medium");
    expect(Graphics.autoDetected).toBe(true);
  });

  it("keeps the player's saved tier and doesn't watch", () => {
    expect(boot(auto(), "Ultra")).toBeNull();
    expect(Graphics.quality).toBe("Ultra");
    expect(Graphics.autoDetected).toBe(false);
  });

  it("does nothing when the project doesn't ask for detection", () => {
    expect(boot(defaultGraphics(), undefined, "Low")).toBeNull();
    expect(Graphics.quality).toBe("High");
    expect(Graphics.autoDetected).toBe(false);
  });

  it("keeps a tier detected on an earlier run instead of guessing again", async () => {
    expect(boot(auto(), undefined, "Low")).not.toBeNull();
    expect(Graphics.quality).toBe("Low");
    expect(Graphics.autoDetected).toBe(true);
    await tick();
    expect(await backend.load("settings", AUTO_QUALITY_KEY)).toBeUndefined();
  });

  it("guesses again when the tier detected earlier no longer exists", () => {
    expect(boot(auto(), undefined, "Nope")).not.toBeNull();
    expect(Graphics.quality).toBe("High");
    expect(Graphics.autoDetected).toBe(true);
  });
});

describe("Graphics restores a detected tier", () => {
  it("prefers the player's saved choice, then the detected tier, then the platform default", () => {
    Graphics._configure(auto({ platformDefaults: { web: "Low" } }), undefined, "Medium", "web");
    expect([Graphics.quality, Graphics.autoDetected]).toEqual(["Medium", true]);
    Graphics._configure(auto(), "Medium", "Low");
    expect([Graphics.quality, Graphics.autoDetected]).toEqual(["Medium", false]);
    Graphics._configure(defaultGraphics(), undefined, "Low");
    expect([Graphics.quality, Graphics.autoDetected]).toEqual(["High", false]);
  });

  it("clears the detected flag when the player sets a quality", async () => {
    Graphics._configure(auto(), undefined, "Low");
    Graphics.quality = "Ultra";
    expect([Graphics.quality, Graphics.autoDetected]).toEqual(["Ultra", false]);
    await tick();
  });
});

describe("stepping down from frame times", () => {
  const SLOW = 0.05; // 20 fps against a 60 fps target
  const FAST = 1 / 60;

  it("steps down one tier at a time while frames are slow, saving each, and stops at the lowest", async () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    try {
      const aq = boot(auto({ platformDefaults: { web: "Ultra" } }))!;
      expect(Graphics.quality).toBe("Ultra");
      const { changes, watching } = feed(aq, 2000, SLOW);
      expect(changes.map((c) => c.tier)).toEqual(["High", "Medium", "Low"]);
      // 29 warm-up frames, then 3 s of settling (60 frames), then half a second of data before judging.
      expect(changes[0].frame).toBeGreaterThan(29 + 60 + 9);
      // A settle period follows each step.
      expect(changes[1].frame - changes[0].frame).toBeGreaterThanOrEqual(60);
      // Once at the lowest it runs out its watching time and stops.
      expect(watching).toBe(false);
      expect(aq.frame(SLOW)).toBe(false);
      await tick();
      expect(await backend.load("settings", AUTO_QUALITY_KEY)).toBe("Low");
      expect(Graphics.autoDetected).toBe(true);
    } finally {
      info.mockRestore();
    }
  });

  describe("against each tier's own frame rate (ADR 0824)", () => {
    const STEADY = 0.03; // 33 fps: enough for a tier that aims for 30, slow for one that aims for 60
    let info: ReturnType<typeof vi.spyOn>;
    beforeEach(() => {
      info = vi.spyOn(console, "info").mockImplementation(() => {});
    });
    afterEach(() => info.mockRestore());
    const retargeted = (targets: Record<string, number | undefined>): GraphicsSettings => {
      const g = auto({ platformDefaults: { web: "Ultra" } });
      return { ...g, tiers: g.tiers.map((t) => (t.name in targets ? { ...t, targetFrameRate: targets[t.name] } : t)) };
    };

    it("Ultra aims for 30 by default: frames that keep that up step nothing", () => {
      const { changes } = feed(boot(auto({ platformDefaults: { web: "Ultra" } }))!, 2000, STEADY);
      expect(changes).toEqual([]);
      expect(Graphics.quality).toBe("Ultra");
    });

    it("steps down from a tier that aims higher and stays at one whose frame rate the frames keep up", () => {
      const { changes } = feed(boot(retargeted({ Ultra: 60, High: 30 }))!, 2000, STEADY);
      expect(changes.map((c) => c.tier)).toEqual(["High"]);
    });

    it("holds a tier without a frame rate of its own to the project's", () => {
      const none = retargeted({ Ultra: undefined, High: undefined, Medium: undefined, Low: undefined });
      expect(feed(boot({ ...none, targetFrameRate: 30 })!, 2000, STEADY).changes).toEqual([]);
      expect(feed(boot({ ...none, targetFrameRate: 60 })!, 2000, STEADY).changes.map((c) => c.tier)).toEqual(["High", "Medium", "Low"]);
    });
  });

  it("never steps down while frames keep up, and stops after the watching time", () => {
    const aq = boot(auto())!;
    const { changes, watching } = feed(aq, 2000, FAST);
    expect(changes).toEqual([]);
    expect(watching).toBe(false);
    expect(Graphics.quality).toBe("High");
  });

  it("ignores frames during the warm-up", () => {
    const aq = boot(auto())!;
    // 29 load hitches would otherwise count as slow time; then fast frames only.
    feed(aq, 29, 0.2);
    expect(feed(aq, 2000, FAST).changes).toEqual([]);
  });

  it("lets dynamic resolution go first: no step while its scale is above the floor, then steps (ADR 0780 §2.3)", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const resolution = { atFloor: false };
    Graphics._resolution = resolution;
    try {
      const aq = boot(auto({ platformDefaults: { web: "Ultra" } }))!;
      expect(feed(aq, 200, SLOW).changes).toEqual([]); // 8.5 s of slow frames, inside the 10 s it watches
      resolution.atFloor = true;
      // The slow frames that brought it to the floor count: the step comes at once.
      expect(feed(aq, 1, SLOW).changes.map((c) => c.tier)).toEqual(["High"]);
    } finally {
      Graphics._resolution = null;
      info.mockRestore();
    }
  });

  it("with the renderer's controller: steps only once slow GPU frames have taken the scale to its floor", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    const dynamic = new DynamicResolutionFeed();
    Graphics._resolution = dynamic;
    try {
      const aq = boot(auto({ platformDefaults: { web: "Ultra" } }))!;
      let floorAt = -1;
      let stepAt = -1;
      for (let i = 1; i <= 400 && stepAt < 0; i++) {
        // Quality mode (max 2/3), floor 0.5; a GPU over budget at every scale (17 ms at the floor: no panic).
        const scale = dynamic.scale;
        dynamic.frame(2 / 3, 0.5, 60, 68 * scale * scale, 2, 50);
        if (floorAt < 0 && dynamic.atFloor) floorAt = i;
        if (feed(aq, 1, SLOW).changes.length) stepAt = i;
      }
      expect(floorAt).toBeGreaterThan(0);
      expect(stepAt).toBeGreaterThanOrEqual(floorAt);
      expect(Graphics.quality).toBe("High");
      // Nothing resolves dynamically: tiers step as before.
      dynamic.frame(0, 0.5, 60, Number.NaN, 2, 50);
      expect(dynamic.atFloor).toBe(true);
    } finally {
      Graphics._resolution = null;
      info.mockRestore();
    }
  });

  // Decision D23: the renderer's last frame, as it writes `Graphics.frameStats`, says which side misses the budget.
  describe("when the CPU alone misses the budget", () => {
    const VSYNC_SLOW = 1 / 30;
    /** Starts on Ultra with every tier aiming for 60 (Ultra's own default is 30, ADR 0824): these budgets are 16.7 ms. */
    const at60 = (): GraphicsSettings => {
      const g = auto({ platformDefaults: { web: "Ultra" } });
      return { ...g, tiers: g.tiers.map((t) => ({ ...t, targetFrameRate: 60 })) };
    };
    const stats = Graphics._frameStats;
    /** Dynamic resolution above its floor, as the renderer publishes it. */
    const resolution = { atFloor: false };
    let info: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      info = vi.spyOn(console, "info").mockImplementation(() => {});
      resolution.atFloor = false;
      Graphics._resolution = resolution;
    });
    afterEach(() => {
      Graphics._resolution = null;
      stats.cpuMs = 0;
      stats.gpuMs = Number.NaN;
      takeGpuMsRead(stats);
      info.mockRestore();
    });

    /** Frames whose renderer took `cpuMs` and GPU `gpuMs`; the tiers stepped to. */
    function run(aq: AutoQuality, frames: number, dt: number, cpuMs: number, gpuMs: number): string[] {
      stats.cpuMs = cpuMs;
      stats.gpuMs = gpuMs;
      return feed(aq, frames, dt).changes.map((c) => c.tier);
    }

    it("CPU-bound: steps the tier though the scale is above its floor", () => {
      const aq = boot(at60())!;
      expect(run(aq, 200, VSYNC_SLOW, 24, 6)).toEqual(["High"]);
    });

    it("GPU-bound: waits for the floor", () => {
      const aq = boot(at60())!;
      expect(run(aq, 200, VSYNC_SLOW, 6, 30)).toEqual([]);
      resolution.atFloor = true;
      expect(run(aq, 1, VSYNC_SLOW, 6, 30)).toEqual(["High"]);
    });

    it("both over the budget: waits for the floor", () => {
      const aq = boot(at60())!;
      expect(run(aq, 200, VSYNC_SLOW, 24, 25)).toEqual([]);
    });

    it("neither over: no step", () => {
      const aq = boot(at60())!;
      expect(run(aq, 2000, 1 / 60, 8, 8)).toEqual([]);
      expect(Graphics.quality).toBe("Ultra");
    });

    it("no GPU timer: steps when the CPU fills the frame, waits for the floor when it doesn't", () => {
      const filled = boot(at60())!;
      expect(run(filled, 200, 0.025, 24, Number.NaN)).toEqual(["High"]);
      Graphics._configure(defaultGraphics());
      const vsynced = boot(at60())!;
      expect(run(vsynced, 200, VSYNC_SLOW, 20, Number.NaN)).toEqual([]);
    });

    it("reads the GPU time (which keeps the renderer timing it) only while the CPU misses the budget", () => {
      const aq = boot(at60())!;
      takeGpuMsRead(stats);
      run(aq, 200, VSYNC_SLOW, 6, 30);
      expect(takeGpuMsRead(stats)).toBe(false);
      run(aq, 1, VSYNC_SLOW, 24, 6);
      expect(takeGpuMsRead(stats)).toBe(true);
    });
  });

  it("stops as soon as the player picks a tier", async () => {
    const aq = boot(auto())!;
    feed(aq, 40, SLOW);
    Graphics.quality = "Ultra";
    expect(aq.frame(SLOW)).toBe(false);
    expect(Graphics.quality).toBe("Ultra");
    await tick();
  });
});
