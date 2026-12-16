import { describe, expect, it } from "vitest";
import { columns, formatMs, formatTable, parseReportLine, rate, reportLine, resultFileName, slug, spikeStatus, type CaseResult, type Report } from "./report.ts";

const summary = (median: number) => ({ n: 5, median, p95: median * 1.5, min: median, max: median * 2, mean: median, stdev: 0 });

function report(over: Partial<Report> = {}): Report {
  return {
    kit: "myco-g0-spikes",
    version: 1,
    date: "2026-12-17T09:30:00.000Z",
    userAgent: "TestBrowser/1",
    profile: "full",
    timing: "gpu-timestamp",
    adapter: { vendor: "amd", architecture: "rdna-3", device: "", description: "AMD Radeon(TM) 8060S Graphics", isFallbackAdapter: false, features: ["timestamp-query"], limits: { maxBindGroups: 4 }, wgslLanguageFeatures: [] },
    spikes: [
      {
        id: "hzb",
        title: "HZB build cost",
        adr: "0781 S2",
        answers: [],
        status: "ok",
        wallMs: 1234,
        facts: { levels: 11 },
        notes: ["one dispatch a level"],
        cases: [
          { case: "full chain", params: { depth: "1080p", levels: 11 }, gpuMs: summary(0.123456), cpuMs: summary(1.5), encodeMs: summary(0.01), derived: { "Mrays/ms": 12.3456 } },
          { case: "missing", params: {}, gpuMs: null, cpuMs: null, encodeMs: null, skipped: "feature absent" },
        ],
      },
    ],
    needsIntegration: [{ adr: "0781", spike: "S3", why: "Babylon" }],
    totalMs: 61000,
    ...over,
  };
}

describe("rate", () => {
  it("divides work by the median", () => {
    expect(rate({ unit: "Mrays", count: 1.6 }, 0.8)).toEqual({ "Mrays/ms": 2 });
  });
  it("is empty without work or a usable time", () => {
    expect(rate(undefined, 1)).toEqual({});
    expect(rate({ unit: "x", count: 1 }, 0)).toEqual({});
    expect(rate({ unit: "x", count: 1 }, undefined)).toEqual({});
    expect(rate({ unit: "x", count: 1 }, Number.NaN)).toEqual({});
  });
});

describe("formatMs", () => {
  it("keeps three significant digits below 100 and whole numbers above", () => {
    expect(formatMs(0.0123456)).toBe("0.0123");
    expect(formatMs(12.345)).toBe("12.3");
    expect(formatMs(1234.5)).toBe("1235");
    expect(formatMs(null)).toBe("—");
    expect(formatMs(undefined)).toBe("—");
    expect(formatMs(Number.NaN)).toBe("—");
  });
});

describe("columns", () => {
  it("pads every column to its widest cell and rules the header", () => {
    expect(columns([["a", "bb"], ["ccc", "d"]])).toBe("a    bb\n---  --\nccc  d");
  });
  it("is empty for no rows", () => {
    expect(columns([])).toBe("");
  });
});

describe("formatTable", () => {
  it("lists the adapter, every case with its timings, facts, notes and the integration list", () => {
    const text = formatTable(report());
    expect(text).toContain("profile full — timing gpu-timestamp");
    expect(text).toContain("Adapter: amd / rdna-3 / AMD Radeon(TM) 8060S Graphics");
    expect(text).toMatch(/hzb\s+full chain\s+depth=1080p levels=11\s+0\.123\s+0\.185\s+1\.5\s+Mrays\/ms=12\.35/);
    expect(text).toMatch(/hzb\s+missing\s+—\s+—\s+—\s+skipped: feature absent/);
    expect(text).toContain("[hzb] HZB build cost (0781 S2, ok, 1.2 s)");
    expect(text).toContain("  levels: 11");
    expect(text).toContain("  note: one dispatch a level");
    expect(text).toContain("  0781 S3: Babylon");
    expect(text).toContain("Total 61.0 s");
  });
  it("shows a missing adapter, an error and the runner's extras", () => {
    const text = formatTable(
      report({
        adapter: null,
        spikes: [],
        error: "no WebGPU adapter",
        runner: { browser: "chrome", version: "158", headless: true, flags: ["--x"] },
        defaultFlags: { adapter: null, features: [], facts: {}, error: "no adapter without flags" },
      }),
    );
    expect(text).toContain("Adapter: none");
    expect(text).toContain("ERROR: no WebGPU adapter");
    expect(text).toContain("Runner: chrome 158 headless --x");
    expect(text).toContain("Without flags: no adapter without flags");
  });
  it("marks a spike without cases with its status", () => {
    const r = report();
    r.spikes[0] = { ...r.spikes[0], cases: [], status: "error", error: "boom" };
    expect(formatTable(r)).toMatch(/hzb\s+\(error: boom\)/);
  });
});

describe("result file", () => {
  it("slugs text to lower-case dashes, at most 48 characters", () => {
    expect(slug("AMD Radeon(TM) 8060S Graphics")).toBe("amd-radeon-tm-8060s-graphics");
    expect(slug("  --  ")).toBe("unknown");
    expect(slug("x".repeat(60)).length).toBe(48);
  });
  it("names the file by day and the most specific adapter name", () => {
    expect(resultFileName(report())).toBe("2026-12-17-amd-radeon-tm-8060s-graphics.json");
    const plain = report();
    plain.adapter = { ...plain.adapter!, description: "", device: "", architecture: "gen-12lp" };
    expect(resultFileName(plain)).toBe("2026-12-17-gen-12lp.json");
    expect(resultFileName(report({ adapter: null }))).toBe("2026-12-17-no-adapter.json");
  });
});

describe("report line", () => {
  it("round-trips through the console line and rejects other lines", () => {
    const r = report();
    const line = reportLine(r);
    expect(line.startsWith("[g0-report] {")).toBe(true);
    expect(line.includes("\n")).toBe(false);
    expect(parseReportLine(line)).toEqual(r);
    expect(parseReportLine("[g0] running hzb")).toBeNull();
    expect(parseReportLine("[g0-report] {not json")).toBeNull();
  });
});

describe("spikeStatus", () => {
  const ok: CaseResult = { case: "a", params: {}, gpuMs: null, cpuMs: null, encodeMs: null };
  const failed: CaseResult = { ...ok, error: "bad" };
  const skipped: CaseResult = { ...ok, skipped: "not exposed" };
  it("treats a skipped case beside measured ones as an answer", () => {
    expect(spikeStatus({ status: "ok", cases: [ok, skipped], notes: [] })).toBe("ok");
  });
  it("is partial with some errors, error with all, skipped when nothing ran", () => {
    expect(spikeStatus({ status: "ok", cases: [ok, failed], notes: [] })).toBe("partial");
    expect(spikeStatus({ status: "ok", cases: [failed, failed], notes: [] })).toBe("error");
    expect(spikeStatus({ status: "ok", cases: [skipped], notes: [] })).toBe("skipped");
    expect(spikeStatus({ status: "ok", cases: [], notes: [] })).toBe("ok");
  });
  it("is partial when the time budget or a lost device cut cases", () => {
    expect(spikeStatus({ status: "ok", cases: [ok, { ...ok, skipped: "spike time budget spent" }], notes: [] })).toBe("partial");
    expect(spikeStatus({ status: "ok", cases: [{ ...ok, skipped: "device lost" }], notes: [] })).toBe("partial");
  });
  it("keeps a thrown spike an error and a set-up error partial", () => {
    expect(spikeStatus({ status: "error", cases: [ok], notes: [] })).toBe("error");
    expect(spikeStatus({ status: "partial", cases: [ok], notes: [] })).toBe("partial");
  });
});
