// The kit's report: its JSON shape, the human table, rates and the result file name. Pure (no DOM, no WebGPU), so
// tools/g0-spikes/run.mjs and the unit tests share it with the page.
import { sig, type Summary } from "./stats.ts";

export type Profile = "full" | "smoke";
export type Value = number | string | boolean | null;

export interface CaseResult {
  case: string;
  params: Record<string, Value>;
  /** GPU time per iteration: the sum of the case's timed passes (timestamp-query), or null without it. */
  gpuMs: Summary | null;
  /** Submit to onSubmittedWorkDone, per iteration: the fallback timer, and the only one for copies outside passes. */
  cpuMs: Summary | null;
  /** Encoding the commands on the CPU (encode + finish). */
  encodeMs: Summary | null;
  /** Median GPU ms per labelled pass. */
  passes?: Record<string, number>;
  /** Rates and counters worked out from the timings and read-backs. */
  derived?: Record<string, Value>;
  skipped?: string;
  error?: string;
}

export interface SpikeResult {
  id: string;
  title: string;
  adr: string;
  answers: string[];
  status: "ok" | "partial" | "skipped" | "error";
  error?: string;
  wallMs: number;
  facts: Record<string, Value | Value[] | Record<string, Value>>;
  notes: string[];
  cases: CaseResult[];
}

export interface AdapterReport {
  vendor: string;
  architecture: string;
  device: string;
  description: string;
  isFallbackAdapter: boolean;
  features: string[];
  limits: Record<string, number>;
  wgslLanguageFeatures: string[];
}

export interface Report {
  kit: "myco-g0-spikes";
  version: 1;
  date: string;
  userAgent: string;
  profile: Profile;
  timing: "gpu-timestamp" | "cpu-submit";
  adapter: AdapterReport | null;
  spikes: SpikeResult[];
  needsIntegration: { adr: string; spike: string; why: string }[];
  totalMs: number;
  error?: string;
  /** Added by tools/g0-spikes/run.mjs: the browser and flags it launched. */
  runner?: { browser: string; version: string; headless: boolean; flags: string[] };
  /** Added by run.mjs: what the same browser exposes started without any flags (the shipped default). */
  defaultFlags?: { adapter: string | null; features: string[]; facts: Record<string, unknown>; error?: string };
}

/** Skip reasons that mean the run was cut short, not that the adapter lacks something. */
export const CUT_SHORT = /^(spike time budget spent|device lost)/;

/**
 * A spike's status from its cases: `error` when it threw or every case failed; `partial` when some case failed, was
 * cut short by the time budget or a lost device, or a set-up error was noted; `skipped` when every case was skipped
 * for a missing feature; else `ok`. A case skipped for a missing feature beside measured ones is an answer ("not
 * exposed"), not a failure.
 */
export function spikeStatus(r: Pick<SpikeResult, "status" | "cases" | "notes">): SpikeResult["status"] {
  if (r.status === "error") return "error";
  const errors = r.cases.filter((c) => c.error).length;
  if (r.cases.length > 0 && errors === r.cases.length) return "error";
  const cut = r.cases.some((c) => c.skipped && CUT_SHORT.test(c.skipped));
  if (errors > 0 || cut || r.status === "partial") return "partial";
  if (r.cases.length > 0 && r.cases.every((c) => c.skipped)) return "skipped";
  return "ok";
}

/** Work done per iteration, turned into a rate against the GPU (else CPU) median. */
export interface Work {
  unit: string;
  count: number;
}

/** `{ "<unit>/ms": rate }` from work per iteration and a median time; empty when the time is unusable. */
export function rate(work: Work | undefined, ms: number | undefined): Record<string, number> {
  if (!work || !ms || !Number.isFinite(ms) || ms <= 0) return {};
  return { [`${work.unit}/ms`]: sig(work.count / ms, 4) };
}

/** Milliseconds for the table: 3 significant digits, "—" when missing. */
export function formatMs(x: number | null | undefined): string {
  if (x === null || x === undefined || !Number.isFinite(x)) return "—";
  if (x >= 100) return x.toFixed(0);
  return String(sig(x, 3));
}

function formatValue(v: Value | undefined): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "number") return String(sig(v, 4));
  return String(v);
}

function paramText(params: Record<string, Value>): string {
  return Object.entries(params)
    .map(([k, v]) => `${k}=${formatValue(v)}`)
    .join(" ");
}

function pad(s: string, n: number): string {
  return s.length >= n ? s : s + " ".repeat(n - s.length);
}

/** Lays rows out as fixed-width columns (the widest cell decides), with a rule under the header. */
export function columns(rows: string[][]): string {
  const widths: number[] = [];
  for (const row of rows) row.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, cell.length)));
  const lines = rows.map((row) => row.map((cell, i) => (i === row.length - 1 ? cell : pad(cell, widths[i]))).join("  ").trimEnd());
  if (lines.length > 0) lines.splice(1, 0, widths.map((w) => "-".repeat(w)).join("  "));
  return lines.join("\n");
}

/** The human table: one row per case, then each spike's facts and notes. */
export function formatTable(report: Report): string {
  const out: string[] = [];
  const a = report.adapter;
  out.push(`Myco G0 spike kit — ${report.date} — profile ${report.profile} — timing ${report.timing}`);
  out.push(a ? `Adapter: ${[a.vendor, a.architecture, a.device, a.description].filter(Boolean).join(" / ")}${a.isFallbackAdapter ? " (fallback)" : ""}` : "Adapter: none");
  out.push(`Browser: ${report.userAgent}`);
  if (report.runner) out.push(`Runner: ${report.runner.browser} ${report.runner.version}${report.runner.headless ? " headless" : " headed"} ${report.runner.flags.join(" ")}`);
  if (report.defaultFlags) out.push(`Without flags: ${report.defaultFlags.error ?? `${report.defaultFlags.adapter}; ${report.defaultFlags.features.length} features: ${report.defaultFlags.features.join(", ")}`}`);
  if (report.error) out.push(`ERROR: ${report.error}`);
  out.push("");
  const rows: string[][] = [["spike", "case", "params", "GPU p50", "GPU p95", "CPU p50", "derived"]];
  for (const s of report.spikes) {
    if (s.cases.length === 0) rows.push([s.id, `(${s.status}${s.error ? `: ${s.error}` : ""})`, "", "", "", "", ""]);
    for (const c of s.cases) {
      const derived = c.skipped ? `skipped: ${c.skipped}` : c.error ? `error: ${c.error}` : Object.entries(c.derived ?? {}).map(([k, v]) => `${k}=${formatValue(v)}`).join(" ");
      rows.push([s.id, c.case, paramText(c.params), formatMs(c.gpuMs?.median), formatMs(c.gpuMs?.p95), formatMs(c.cpuMs?.median), derived]);
    }
  }
  out.push(columns(rows));
  for (const s of report.spikes) {
    const facts = Object.entries(s.facts);
    if (facts.length === 0 && s.notes.length === 0) continue;
    out.push("", `[${s.id}] ${s.title} (${s.adr}, ${s.status}, ${(s.wallMs / 1000).toFixed(1)} s)`);
    for (const [k, v] of facts) out.push(`  ${k}: ${typeof v === "object" && v !== null ? JSON.stringify(v) : formatValue(v as Value)}`);
    for (const n of s.notes) out.push(`  note: ${n}`);
  }
  if (report.needsIntegration.length > 0) {
    out.push("", "Needs engine integration (not in this kit):");
    for (const n of report.needsIntegration) out.push(`  ${n.adr} ${n.spike}: ${n.why}`);
  }
  out.push("", `Total ${(report.totalMs / 1000).toFixed(1)} s`);
  return out.join("\n");
}

/** A file-name-safe slug: lower case, runs of anything else become one dash, at most 48 characters. */
export function slug(text: string): string {
  const s = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "");
  return s || "unknown";
}

/** `<yyyy-mm-dd>-<adapter>.json`, the name tools/g0-spikes/run.mjs saves a report under. */
export function resultFileName(report: Pick<Report, "date" | "adapter">): string {
  const day = report.date.slice(0, 10);
  const a = report.adapter;
  const name = a ? [a.description || a.device, a.architecture, a.vendor].find((x) => x && x.trim()) ?? "adapter" : "no-adapter";
  return `${day}-${slug(name)}.json`;
}

export const REPORT_PREFIX = "[g0-report] ";

/** The console line the runner reads: the prefix, then the report as one line of JSON. */
export function reportLine(report: Report): string {
  return REPORT_PREFIX + JSON.stringify(report);
}

/** The report back from a console line, or null when the line isn't one. */
export function parseReportLine(line: string): Report | null {
  if (!line.startsWith(REPORT_PREFIX)) return null;
  try {
    return JSON.parse(line.slice(REPORT_PREFIX.length)) as Report;
  } catch {
    return null;
  }
}
