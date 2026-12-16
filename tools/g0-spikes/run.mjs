#!/usr/bin/env node
// The G0 spike kit (spikes/g0, ADRs 0781–0785) in one command: `node tools/g0-spikes/run.mjs`.
//
// 1. Serves spikes/g0 with Vite (its own vite.config.ts: typescriptTranspile(), oxc: false).
// 2. Launches the system Chrome (Playwright channel "chrome"), else Edge ("msedge"), else Playwright's Chromium, with
//    WebGPU and GPU flags (unquantised timestamps through --enable-webgpu-developer-features). If the page lands on a
//    software adapter in headless mode it relaunches headed, once.
// 3. First opens the caps spike in the same browser started without any flags (what the browser ships with), then the
//    whole kit with the flags; reads the page's `[g0-report] {json}` console line.
// 4. Saves spikes/g0/results/<date>-<adapter>.json and prints the table. Paste that file back.
//
// Options: --browser auto|chrome|msedge|chromium, --headed, --software (SwiftShader WebGPU: the container, CI),
// --only caps,hzb (spike ids), --profile full|smoke, --port N (G0_PORT, default 3794), --out DIR, --no-default-caps,
// --serve (serve only: open the printed URL in any browser yourself, e.g. Safari or Firefox), --timeout SECONDS (600).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));
const kit = join(root, "spikes", "g0");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
};
const flag = (name) => args.includes(`--${name}`);
const log = (text) => console.log(`[g0-spikes] ${text}`);

process.env.VITE_CONFIG_NATIVE_IGNORE_WARNING ??= "true"; // vite.shared.ts imports without extensions (repo-wide)
const port = Number(opt("port", process.env.G0_PORT ?? 3794));
const { createServer } = await import("vite");
const server = await createServer({ configFile: join(kit, "vite.config.ts"), root: kit, server: { port, strictPort: false, host: "localhost" }, logLevel: "warn" });
await server.listen();
const address = server.httpServer.address();
const base = `http://localhost:${typeof address === "object" && address ? address.port : port}/`;
const reportModule = await server.ssrLoadModule("/lib/report.ts");
log(`serving ${base}`);
if (flag("serve")) {
  log("open that URL in a browser with WebGPU; the page prints the report and offers a Copy button. Ctrl+C to stop.");
  await new Promise(() => undefined);
}

const query = new URLSearchParams();
if (opt("only")) query.set("only", opt("only"));
if (opt("profile")) query.set("profile", opt("profile"));
const software = flag("software");
const timeoutMs = Number(opt("timeout", 600)) * 1000;

const { chromium } = await import("playwright");
const SOFTWARE = /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render|warp/i;

/** Launch options per browser, in the order `auto` tries them. */
function candidates() {
  const asked = opt("browser", "auto");
  const list = [];
  if (asked === "auto" || asked === "chrome") list.push({ name: "chrome", options: { channel: "chrome" } });
  if (asked === "auto" || asked === "msedge") list.push({ name: "msedge", options: { channel: "msedge" } });
  if (asked === "auto" || asked === "chromium") {
    const path = process.env.CHROMIUM_PATH ?? (existsSync(chromium.executablePath()) ? undefined : existsSync("/opt/pw-browsers/chromium") ? "/opt/pw-browsers/chromium" : undefined);
    // Playwright's own Chromium: the full browser (channel "chromium") has the GPU in headless mode, the shell doesn't.
    list.push({ name: "chromium", options: path ? { executablePath: path } : { channel: "chromium" } });
  }
  return list;
}

function benchFlags() {
  const f = ["--enable-unsafe-webgpu", "--enable-webgpu-developer-features", "--ignore-gpu-blocklist", "--disable-background-timer-throttling", "--disable-renderer-backgrounding", "--disable-backgrounding-occluded-windows"];
  if (software) f.push("--use-webgpu-adapter=swiftshader", "--enable-unsafe-swiftshader", "--use-angle=swiftshader");
  else if (process.platform === "linux") f.push("--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan", "--use-angle=vulkan");
  return f;
}

async function launch(candidate, headless, launchArgs) {
  return chromium.launch({ ...candidate.options, headless, args: launchArgs });
}

async function probe(browser) {
  const page = await browser.newPage();
  try {
    await page.goto(`${base}__probe`);
    return await page.evaluate(async () => {
      if (!navigator.gpu) return null;
      const a = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
      if (!a) return null;
      const i = a.info ?? {};
      return [i.vendor, i.architecture, i.device, i.description].filter(Boolean).join(" ") || "available";
    });
  } catch {
    return null;
  } finally {
    await page.close();
  }
}

/** Opens the kit page and resolves with its report (the `[g0-report]` console line). */
async function runPage(browser, search) {
  const page = await browser.newPage();
  page.setDefaultTimeout(timeoutMs);
  const report = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`no report within ${timeoutMs / 1000} s`)), timeoutMs);
    page.on("console", (msg) => {
      const text = msg.text();
      const parsed = reportModule.parseReportLine(text);
      if (parsed) {
        clearTimeout(timer);
        resolve(parsed);
      } else if (text.startsWith("[g0] ")) log(text.slice(5));
    });
    page.on("pageerror", (e) => log(`page error: ${e.message}`));
    page.on("crash", () => reject(new Error("the page crashed (GPU process or out of memory)")));
  });
  await page.goto(`${base}index.html${search ? `?${search}` : ""}`);
  try {
    return await report;
  } finally {
    await page.close().catch(() => undefined);
  }
}

// --- Choose and launch the browser ---
let browser = null;
let chosen = null;
let headless = !flag("headed");
const launchArgs = benchFlags();
for (const c of candidates()) {
  try {
    browser = await launch(c, headless, launchArgs);
    chosen = c;
    break;
  } catch (e) {
    log(`${c.name}: not available (${String(e.message).split("\n")[0]})`);
  }
}
if (!browser) {
  log("no Chrome, Edge or Playwright Chromium found. Install Chrome, or run `npx playwright install chromium`, or use --serve and open the page yourself.");
  await server.close();
  process.exit(1);
}
let adapter = await probe(browser);
log(`${chosen.name} ${browser.version()} ${headless ? "headless" : "headed"}: WebGPU adapter ${adapter ?? "none"}`);
if (!software && headless && (!adapter || SOFTWARE.test(adapter))) {
  log("headless gave no hardware adapter; relaunching with a window (keep it in front until the run ends)");
  await browser.close();
  headless = false;
  browser = await launch(chosen, headless, launchArgs);
  adapter = await probe(browser);
  log(`${chosen.name} headed: WebGPU adapter ${adapter ?? "none"}`);
}
if (!software && adapter && SOFTWARE.test(adapter)) log("WARNING: the adapter is a software renderer; these numbers won't describe the GPU. Check the GPU driver, or try --browser msedge / chrome.");

// --- The caps spike without flags (the browser as shipped) ---
let defaultFlags;
if (!flag("no-default-caps")) {
  log("caps without flags (the browser as shipped)");
  let plain;
  try {
    plain = await launch(chosen, headless, software ? ["--use-webgpu-adapter=swiftshader", "--enable-unsafe-swiftshader"] : []);
    const r = await runPage(plain, "only=caps");
    const a = r.adapter;
    defaultFlags = {
      adapter: a ? [a.vendor, a.architecture, a.description].filter(Boolean).join(" ") : null,
      features: a ? a.features : [],
      facts: r.spikes[0]?.facts ?? {},
      ...(r.error ? { error: r.error } : {}),
    };
  } catch (e) {
    defaultFlags = { adapter: null, features: [], facts: {}, error: String(e.message).split("\n")[0] };
  } finally {
    await plain?.close();
  }
}

// --- The kit ---
log(`running the kit${query.toString() ? ` (${query})` : ""}; this takes 3–5 minutes`);
let report;
try {
  report = await runPage(browser, query.toString());
} catch (e) {
  log(`FAILED: ${e.message}`);
  await browser.close();
  await server.close();
  process.exit(1);
}
report.runner = { browser: chosen.name, version: browser.version(), headless, flags: launchArgs };
if (defaultFlags) report.defaultFlags = defaultFlags;
await browser.close();
await server.close();

const outDir = opt("out", join(kit, "results"));
mkdirSync(outDir, { recursive: true });
const file = join(outDir, reportModule.resultFileName(report));
writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
console.log(`\n${reportModule.formatTable(report)}\n`);
log(`saved ${relative(process.cwd(), file)} — paste that file back`);
