import { describe, expect, it } from "vitest";
import { formatBytes } from "./byteSize";

const KB = 1024;
const MB = 1024 * KB;
const GB = 1024 * MB;

describe("the one byte-size text rule (ADR 0482)", () => {
  it("steps by 1024 through B, KB, MB and GB, one decimal under 100", () => {
    expect([formatBytes(0), formatBytes(812), formatBytes(12.4 * KB), formatBytes(1.3 * MB)]).toEqual(["0 B", "812 B", "12.4 KB", "1.3 MB"]);
    expect([formatBytes(MB), formatBytes(2.5 * GB), formatBytes(4096 * GB)]).toEqual(["1.0 MB", "2.5 GB", "4096 GB"]);
  });

  it("drops the decimals from 100 up", () => {
    expect([formatBytes(340.2 * KB), formatBytes(512 * KB), formatBytes(150 * MB), formatBytes(99.96 * KB)]).toEqual(["340 KB", "512 KB", "150 MB", "100 KB"]);
  });

  it("picks the unit after rounding: just under a step reads as the next unit", () => {
    expect([formatBytes(MB - 1), formatBytes(KB - 0.4), formatBytes(GB - 1)]).toEqual(["1.0 MB", "1.0 KB", "1.0 GB"]);
  });

  it("keeps small counts in bytes rather than rounding them to 0 or 1 KB", () => {
    expect([formatBytes(500), formatBytes(1)]).toEqual(["500 B", "1 B"]);
  });

  it("takes other decimals, and reads nonsense as a dash", () => {
    expect(formatBytes(1.234 * MB, { decimals: 2 })).toBe("1.23 MB");
    expect(formatBytes(1536, { decimals: 0 })).toBe("2 KB");
    expect([formatBytes(NaN), formatBytes(Infinity), formatBytes(-1)]).toEqual(["—", "—", "—"]);
  });
});
