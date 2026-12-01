// ADR 0654: the one frequency readout.
import { describe, expect, it } from "vitest";
import { formatHz } from "./hzText";

describe("formatHz", () => {
  it("reads whole hertz under 1 kHz, one decimal of kilohertz to 10 kHz, whole kilohertz above", () => {
    expect(formatHz(800)).toBe("800 Hz");
    expect(formatHz(1200)).toBe("1.2 kHz");
    expect(formatHz(8200)).toBe("8.2 kHz");
    expect(formatHz(16000)).toBe("16 kHz");
  });

  it("picks the unit from the rounded figure: never \"1000 Hz\" nor \"10.0 kHz\"", () => {
    expect(formatHz(999.6)).toBe("1.0 kHz");
    expect(formatHz(999.4)).toBe("999 Hz");
    expect(formatHz(9960)).toBe("10 kHz");
  });
});
