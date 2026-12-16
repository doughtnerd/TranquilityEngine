// The kit's page: runs every spike (or `?only=a,b`), shows the table and the JSON, and logs `[g0-report] {json}` once
// for tools/g0-spikes/run.mjs. `?profile=full|smoke` overrides the automatic choice (smoke on software adapters).
import { createDevice, getAdapter } from "./lib/gpu.ts";
import { runSpike } from "./lib/harness.ts";
import { formatTable, reportLine, type AdapterReport, type Profile, type Report } from "./lib/report.ts";
import { NEEDS_INTEGRATION, SPIKES } from "./spikes/index.ts";

const query = new URLSearchParams(location.search);
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const status = (text: string) => {
  $("status").textContent = text;
  console.log(`[g0] ${text}`);
};

const SOFTWARE = /swiftshader|llvmpipe|lavapipe|softpipe|software|basic render|warp/i;

function adapterReport(adapter: GPUAdapter): AdapterReport {
  const info = adapter.info as GPUAdapterInfo & { isFallbackAdapter?: boolean };
  const limits: Record<string, number> = {};
  const raw = adapter.limits as unknown as Record<string, number>;
  for (const key in adapter.limits) if (typeof raw[key] === "number") limits[key] = raw[key];
  return {
    vendor: info.vendor ?? "",
    architecture: info.architecture ?? "",
    device: info.device ?? "",
    description: info.description ?? "",
    isFallbackAdapter: !!info.isFallbackAdapter,
    features: [...adapter.features].sort(),
    limits,
    wgslLanguageFeatures: [...(navigator.gpu.wgslLanguageFeatures ?? [])].sort(),
  };
}

async function run(): Promise<Report> {
  const started = performance.now();
  const report: Report = {
    kit: "myco-g0-spikes",
    version: 1,
    date: new Date().toISOString(),
    userAgent: navigator.userAgent,
    profile: "full",
    timing: "cpu-submit",
    adapter: null,
    spikes: [],
    needsIntegration: NEEDS_INTEGRATION,
    totalMs: 0,
  };
  const adapter = await getAdapter();
  if (!adapter) {
    report.error = "no WebGPU adapter (navigator.gpu missing or requestAdapter returned null)";
    return report;
  }
  report.adapter = adapterReport(adapter);
  const a = report.adapter;
  const software = a.isFallbackAdapter || SOFTWARE.test(`${a.vendor} ${a.architecture} ${a.description}`);
  const asked = query.get("profile");
  const profile: Profile = asked === "full" || asked === "smoke" ? asked : software ? "smoke" : "full";
  report.profile = profile;
  const device = await createDevice(adapter);
  device.addEventListener("uncapturederror", (e) => console.warn(`[g0] uncaptured: ${(e as GPUUncapturedErrorEvent).error.message}`));
  report.timing = device.features.has("timestamp-query") ? "gpu-timestamp" : "cpu-submit";
  const only = query.get("only")?.split(",").filter(Boolean);
  const spikes = only ? SPIKES.filter((s) => only.includes(s.id)) : SPIKES;
  for (const spike of spikes) {
    status(`running ${spike.id} (${spikes.indexOf(spike) + 1}/${spikes.length})`);
    report.spikes.push(
      await runSpike(spike, {
        device,
        adapter,
        profile,
        spikeBudgetMs: Number(query.get("spikeBudget") ?? 20000),
        caseBudgetMs: profile === "full" ? 1000 : 600,
        warmup: profile === "full" ? 5 : 1,
        maxIterations: profile === "full" ? 30 : 5,
        minIterations: profile === "full" ? 5 : 2,
        log: (text) => console.log(`[g0] ${text}`),
      }),
    );
    $("table").textContent = formatTable({ ...report, totalMs: performance.now() - started });
  }
  device.destroy();
  report.totalMs = Math.round(performance.now() - started);
  return report;
}

async function main(): Promise<void> {
  $<HTMLButtonElement>("copy").onclick = () => navigator.clipboard.writeText($<HTMLTextAreaElement>("json").value);
  let report: Report;
  try {
    report = await run();
  } catch (e) {
    report = { kit: "myco-g0-spikes", version: 1, date: new Date().toISOString(), userAgent: navigator.userAgent, profile: "full", timing: "cpu-submit", adapter: null, spikes: [], needsIntegration: NEEDS_INTEGRATION, totalMs: 0, error: String((e as Error).message ?? e) };
  }
  $("table").textContent = formatTable(report);
  $<HTMLTextAreaElement>("json").value = JSON.stringify(report, null, 2);
  status(report.error ? `failed: ${report.error}` : `done in ${(report.totalMs / 1000).toFixed(1)} s — copy the JSON below and paste it back`);
  console.log(reportLine(report));
}

void main();
