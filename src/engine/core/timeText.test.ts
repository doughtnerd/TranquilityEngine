import { describe, expect, it } from "vitest";
import { clock, parseClock, secondsText, timecode } from "./timeText";

describe("clock", () => {
  it("writes the shape asked for", () => {
    expect(clock(65.25, { decimals: 3, padMinutes: true })).toBe("01:05.250");
    expect(clock(3665.25, { decimals: 3, padMinutes: true })).toBe("61:05.250");
    expect(clock(62.5, { decimals: 1 })).toBe("1:02.5");
    expect(clock(42)).toBe("0:42");
    expect(clock(3723, { hours: true })).toBe("1:02:03");
    expect(clock(723, { hours: true })).toBe("12:03");
    expect(clock(62, { decimals: 1, trim: true })).toBe("1:02");
    expect(clock(62.5, { decimals: 1, trim: true })).toBe("1:02.5");
  });

  it("rounds once, so a carry reaches the minute and the hour", () => {
    expect(clock(59.97, { decimals: 1 })).toBe("1:00.0");
    expect(clock(119.6)).toBe("2:00");
    expect(clock(61.96, { decimals: 1, trim: true })).toBe("1:02");
    expect(clock(119.9996, { decimals: 3 })).toBe("2:00.000");
    expect(clock(3599.6, { hours: true })).toBe("1:00:00");
  });

  it("truncates when asked", () => {
    expect(clock(59.97, { round: "down" })).toBe("0:59");
    expect(clock(61, { round: "down" })).toBe("1:01");
    // Float noise in t * 10^decimals doesn't cost a unit: 1.001 * 1000 is 1000.9999999999999, 0.29 * 100 is 28.999999999999996.
    expect(clock(1.001, { decimals: 3, round: "down" })).toBe("0:01.001");
    expect(clock(0.29, { decimals: 2, round: "down" })).toBe("0:00.29");
    expect(clock(0.2999, { decimals: 2, round: "down" })).toBe("0:00.29");
  });

  it("signs negatives with a minus unless what shows is zero; not-a-number is 0", () => {
    expect(clock(-5, { decimals: 1 })).toBe("−0:05.0");
    expect(clock(-0.0001, { decimals: 3, padMinutes: true })).toBe("00:00.000");
    expect(clock(Number.NaN, { decimals: 3, padMinutes: true })).toBe("00:00.000");
    expect(clock(Number.POSITIVE_INFINITY)).toBe("0:00");
  });
});

describe("secondsText", () => {
  it("writes seconds under a minute and a clock from one, deciding after rounding", () => {
    expect(secondsText(4.2, { decimals: 3, clock: { decimals: 3 } })).toBe("4.200 s");
    expect(secondsText(65.25, { decimals: 3, clock: { decimals: 3 } })).toBe("1:05.250");
    expect(secondsText(59.9996, { decimals: 3, clock: { decimals: 3 } })).toBe("1:00.000");
    expect(secondsText(59.97, { decimals: 1, trim: true })).toBe("1:00");
    expect(secondsText(2.6, { decimals: 1, trim: true })).toBe("2.6 s");
    expect(secondsText(2, { decimals: 1, trim: true })).toBe("2 s");
    expect(secondsText(-4.2, { decimals: 1 })).toBe("−4.2 s");
  });
});

describe("timecode and parseClock", () => {
  it("round-trip", () => {
    expect(timecode(20.48)).toBe("00:20.480");
    expect(timecode(59.9996)).toBe("01:00.000");
    expect(parseClock("01:02.500")).toBe(62.5);
    expect(parseClock("1:5")).toBe(65);
    expect(parseClock("1.5")).toBeNull();
    expect(parseClock(" 2:00 ")).toBe(120);
  });
});
