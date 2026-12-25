// Browser smoke tests (ADR 0023): boot the production build of the editor (port 4174, or E2E_PORT
// so several checkouts can run at once; specs use URLs relative to baseURL), with the
// samples copied beside it (ADR 0031), in Chromium (Windows Tauri webview) and WebKit (macOS/Linux
// Tauri webviews). The Flappy sample plays through the editor's Play mode (sample.spec.ts).
//
// Projects: `chromium` is the everyday run (`npm run test:e2e`); specs tagged @slow (slow ones
// whose code rarely changes: game exports, thumbnails, long play sessions) run in `chromium-slow`
// (`npm run test:e2e:slow`); WebKit runs on demand (`npm run test:e2e:webkit`, both halves).
// `npm run test:e2e:all` runs every project. Specs import `test` from tests/e2e/fixtures.ts, which
// caps render loops' frame rate with software GL.
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { availableParallelism } from "node:os";
import { chromium, defineConfig, devices } from "@playwright/test";
import { gpuAngle } from "./tests/e2e/gpu";

const port = Number(process.env.E2E_PORT ?? 4174);

// Headless Chromium renders WebGL in software (SwiftShader) by default, and every test renders
// continuously, so CPU is what limits the suite: more workers only made each test slower. With the
// machine's GPU through ANGLE, Chromium's tests take about 40% less time each and the suite scales
// with workers. Locally on Windows (Direct3D 11) only, where it's measured (tests/e2e/gpu.ts); other
// platforms can add their ANGLE backend there. CI machines have no GPU, and E2E_SOFTWARE_GL=1 turns
// it off. WebKit has no such switch and stays on the CPU.
//
// On the GPU the engine gets a WebGPU device (Dawn on Direct3D 12). Playwright's headless shell
// doesn't ship dxcompiler.dll, so there Dawn's default shader compiler (DXC) fails to load and
// requestDevice throws ("dxcompiler.dll Windows Error: 87"), which failed ~90 specs. Playwright's
// full Chromium build does ship it, so the run uses that build (`channel: "chromium"`, the new
// headless mode) and compiles with DXC, as Edge and WebView2 do. Where the DLL is missing, or with
// E2E_FXC=1, `use_dxc` off makes Dawn compile with FXC (d3dcompiler_47.dll, part of Windows) in
// the headless shell instead. FXC is far slower on the engine's larger shaders: in 2026-12 a
// tier switch in the 3D Playground stalled frames for 14 s under FXC, and 12 specs that count
// frames or wait for a picture failed on that alone. An FXC run is still worth making now and
// then: FXC rejects some WGSL that DXC accepts (a `workgroupBarrier()` after an early return).
// With software GL the cost of a frame is SwiftShader filling pixels in the GPU process (the
// page's own work is about a millisecond a frame), so pages render at half the device scale: the
// layout is the same in CSS pixels and canvases have a quarter of the pixels (the Flappy scene view
// went from 11 to 50 frames a second, the 3D Playground from 5 to 11). E2E_SCALE overrides it.
const scale = Number(process.env.E2E_SCALE ?? (gpuAngle ? 1 : 0.5));
const dxc = !!gpuAngle && !process.env.E2E_FXC && !process.env.E2E_CHROMIUM && existsSync(join(dirname(chromium.executablePath()), "dxcompiler.dll"));
const chromiumArgs = gpuAngle ? ["--enable-gpu", `--use-angle=${gpuAngle}`, "--ignore-gpu-blocklist", ...(dxc ? [] : ["--disable-dawn-features=use_dxc"])] : [];
// A machine with another Chromium build than this Playwright's (cloud containers ship one in
// /opt/pw-browsers) uses that one when Playwright's own isn't installed; E2E_CHROMIUM picks one.
const chromiumPath = process.env.E2E_CHROMIUM ?? (!existsSync(chromium.executablePath()) && existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
const chromiumUse = { ...devices["Desktop Chrome"], deviceScaleFactor: scale, ...(dxc ? { channel: "chromium" } : {}), launchOptions: { args: chromiumArgs, ...(chromiumPath ? { executablePath: chromiumPath } : {}) } };
const webkitUse = { ...devices["Desktop Safari"] };
const slow = /@slow/;

export default defineConfig({
  testDir: "tests/e2e",
  // With software GL every worker competes for the CPU, and a spec that opens two projects can
  // need more than 30 s while three others render beside it.
  timeout: gpuAngle ? 30_000 : 45_000,
  fullyParallel: true,
  // Every test renders WebGL; too many at once starve headless pages of animation frames (WebKit
  // renders on the CPU). With Chromium on the GPU, 8 workers run cleanly: the suite took 153 s,
  // against 261 s with 4 workers and software GL. With software GL the CPU is the limit: one worker
  // per core (up to 8), with render loops capped (fixtures.ts) so each page leaves CPU to the rest.
  workers: process.env.CI ? 2 : gpuAngle ? 8 : Math.min(8, Math.max(2, availableParallelism())),
  forbidOnly: !!process.env.CI,
  // One retry on the local GPU run too. Measured on the reference machine (Radeon 8060S, driver 32.0.32031.5009,
  // Chromium 156, 2026-12-25): browser processes that each start a 3D scene at the High tier in the same moment can stop
  // each other for good, a few frames in: no animation frames in any tab, the pages still responsive, the GPU processes
  // idle, no driver reset in the Windows log. It is a race outside the engine:
  // - four 3D Playgrounds pressed Play together hung in 6 of 9 runs, and in 2 of 6 on a build a milestone older, with
  //   the same shaders and pipelines made at the same points; at Medium, in 0 of 5;
  // - each browser running its own renamed copy of the executable still hung (3 of 6), so it is not the driver's
  //   per-executable shader cache; a page that only makes and destroys devices beside the games changes nothing;
  // - letting one game start at a time (a gate around Play) took the four games to 1 of 8 but left the suite as it was:
  //   editors and previews starting hang the same way;
  // - with the pages' HTTP cache off (fixtures.ts) the four games hung in 0 of 19 runs, and two runs of the suite had no
  //   stall where five before each had 2 to 10 stalled tests. Each load then goes through the run's one server, which
  //   spreads the browsers' start-up; why that is enough isn't known.
  // So the cache is off on the GPU (E2E_HTTP_CACHE=1 turns it back on), and a test that stalls anyway is retried: its
  // worker starts a new browser, and the report lists the test as flaky. E2E_RETRIES=0 turns the retry off.
  retries: process.env.E2E_RETRIES !== undefined ? Number(process.env.E2E_RETRIES) : process.env.CI || gpuAngle ? 1 : 0,
  reporter: process.env.CI ? "github" : "list",
  use: {
    baseURL: `http://localhost:${port}`,
    screenshot: "only-on-failure",
    // Recording a trace for every test (to keep the failures') cost a large share of the CPU; CI
    // traces its retry of a failed test, and locally a failure reruns with `--trace on`.
    trace: "on-first-retry",
  },
  projects: [
    { name: "chromium", grepInvert: slow, use: chromiumUse },
    { name: "chromium-slow", grep: slow, use: chromiumUse },
    { name: "webkit", grepInvert: slow, use: webkitUse },
    { name: "webkit-slow", grep: slow, use: webkitUse },
  ],
  webServer: [
    {
      // Rebuilds the editor only when its sources changed since the last e2e build (E2E_REBUILD=1 forces it), then serves it.
      command: `node scripts/e2e-server.mjs`,
      env: { E2E_PORT: String(port) },
      url: `http://localhost:${port}/editor.html`,
      reuseExistingServer: false, // a reused server could serve a stale build: the command is what checks it
      timeout: 120_000,
    },
  ],
});
