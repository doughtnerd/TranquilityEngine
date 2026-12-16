import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "./fixtures";

// The night-city benchmark (ADR 0780 §3.4): the sample's exported player opened with the bench's flags
// (samples/nightcity/scripts/bench/benchFlags.ts); the page drives the camera along the fixed path by frame index and logs
// one `[nightcity-bench] {json}` line on its console, which this reads (nothing else of the page: no internals) and
// writes to test-results/nightcity-bench.json. The numbers are compared with a baseline by tools/nightcity-bench/run.mjs
// (compare.mjs), not here: this checks the report is whole and the frames drew something.
//
// Run it through `node tools/nightcity-bench/run.mjs` (which exports, serves and passes the address in
// NIGHTCITY_BENCH_URL), or alone with `npm run test:e2e:slow -- nightcity-bench`: then it exports and serves the build
// itself through run.mjs --serve (NIGHTCITY_BENCH_SAMPLE picks another sample, such as techdemo). The container's gate:
// bench=poses at 640x360. Software rendering takes seconds a frame, so this has a long timeout.

/** Playwright runs from the repository's root (its config's folder). */
const ROOT = process.cwd();
const GIVEN_URL = process.env.NIGHTCITY_BENCH_URL ?? null;
const SAMPLE = process.env.NIGHTCITY_BENCH_SAMPLE ?? "nightcity";
const REPORT = process.env.NIGHTCITY_BENCH_REPORT ?? "test-results/nightcity-bench.json";
const TIMEOUT_MIN = Number(process.env.NIGHTCITY_BENCH_TIMEOUT_MIN ?? 60);
const PREFIX = "[nightcity-bench] ";

/** The drawing buffer's size the run asked for (its `size=`), in device pixels: the viewport, at device scale 1. */
const sizeMatch = /[?&]size=(\d+)x(\d+)/i.exec(GIVEN_URL ?? "?size=640x360");
const size = sizeMatch ? { width: Number(sizeMatch[1]), height: Number(sizeMatch[2]) } : { width: 640, height: 360 };

test.use({ fps: 0, viewport: size, deviceScaleFactor: 1 });
test.describe.configure({ timeout: (TIMEOUT_MIN + 15) * 60_000 });

interface ModeReport {
  samples: number;
  cpuMs: { p50: number; p95: number; p99: number };
  gpuMs: { p50: number; p95: number; p99: number } | null;
  drawCalls: { p50: number; max: number };
  triangles: { p50: number; max: number };
  internal: [number, number];
}
interface Report {
  version: number;
  bench: string;
  backend: string;
  software: boolean;
  modes: Record<string, ModeReport>;
}

/** Export and serve the sample through run.mjs --serve; resolves to the bench's address and the server. */
function serveItself(): Promise<{ url: string; server: ChildProcess }> {
  const args = [join(ROOT, "tools/nightcity-bench/run.mjs"), "--serve", "--sample", SAMPLE, "--bench", "poses", "--size", `${size.width}x${size.height}`, "--no-compare", "--out", join(ROOT, "test-results/nightcity-bench-served.json")];
  const server = spawn(process.execPath, args, { cwd: ROOT, stdio: ["ignore", "pipe", "inherit"] });
  return new Promise((resolve, reject) => {
    let text = "";
    server.stdout!.on("data", (chunk: Buffer) => {
      text += chunk.toString();
      const match = /http:\/\/127\.0\.0\.1:\d+\/index\.html\?\S+/.exec(text);
      if (match) resolve({ url: match[0], server });
    });
    server.on("exit", (code) => reject(new Error(`run.mjs --serve exited (${code}): ${text}`)));
  });
}

test("night-city bench: the report line, per mode", { tag: "@slow" }, async ({ page }) => {
  test.skip(!GIVEN_URL && !existsSync(join(ROOT, "samples", SAMPLE, "project.json")), `samples/${SAMPLE} isn't built yet (NIGHTCITY_BENCH_SAMPLE=techdemo benches the tech demo)`);
  let served: { url: string; server: ChildProcess } | null = null;
  try {
    const url = GIVEN_URL ?? (served = await serveItself()).url;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const line = new Promise<string>((resolve, reject) => {
      page.on("console", (msg) => {
        const text = msg.text();
        if (text.startsWith(`${PREFIX}{`)) resolve(text.slice(PREFIX.length));
      });
      timer = setTimeout(() => reject(new Error(`no report line after ${TIMEOUT_MIN} minutes`)), TIMEOUT_MIN * 60_000);
    });
    await page.goto(url);
    const report = JSON.parse(await line.finally(() => clearTimeout(timer))) as Report;

    expect(report.version).toBe(1);
    expect(["webgpu", "webgl2"]).toContain(report.backend);
    const modes = Object.entries(report.modes);
    expect(modes.length).toBeGreaterThan(0);
    for (const [name, m] of modes) {
      expect(m.samples, name).toBeGreaterThan(0);
      expect(m.drawCalls.p50, name).toBeGreaterThan(0);
      expect(m.triangles.p50, name).toBeGreaterThan(0);
      expect(m.cpuMs.p50, name).toBeGreaterThan(0);
      expect(m.internal[0], name).toBeGreaterThan(0);
    }
    mkdirSync(dirname(REPORT), { recursive: true });
    writeFileSync(REPORT, JSON.stringify(report, null, 2) + "\n");
  } finally {
    served?.server.kill();
  }
});
