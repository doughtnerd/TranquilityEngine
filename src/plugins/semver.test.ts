import { describe, expect, it } from "vitest";
import { compareVersions, parseVersion, satisfies } from "./semver";

const cmp = (a: string, b: string) => Math.sign(compareVersions(parseVersion(a)!, parseVersion(b)!));

describe("semver pre-release precedence (semver.org item 11)", () => {
  it("orders the spec's example chain", () => {
    const chain = ["1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.beta", "1.0.0-beta", "1.0.0-beta.2", "1.0.0-beta.11", "1.0.0-rc.1", "1.0.0"];
    for (let i = 0; i + 1 < chain.length; i++) {
      expect(cmp(chain[i]!, chain[i + 1]!)).toBe(-1);
      expect(cmp(chain[i + 1]!, chain[i]!)).toBe(1);
    }
  });

  it("keeps the next release's pre-releases outside the upper bound a range derives (npm's -0)", () => {
    expect(satisfies("2.0.0-beta", "^1.0.0")).toBe(false);
    expect(satisfies("1.3.0-rc.1", "~1.2.3")).toBe(false);
    expect(satisfies("0.4.0-alpha", "^0.3.0")).toBe(false);
    expect(satisfies("0.0.4-alpha", "^0.0.3")).toBe(false);
    expect(satisfies("2.0.0-beta", "1.x")).toBe(false);
    expect(satisfies("1.3.0-beta", "1.2")).toBe(false);
    expect(satisfies("2.0.0-beta", "<2")).toBe(false);
    expect(satisfies("1.3.0-beta", "<=1.2")).toBe(false);
    expect(satisfies("2.4.0-beta", "1.2.3 - 2.3")).toBe(false);
    // inside the range: a pre-release of a version in it, and a pre-release lower bound
    expect(satisfies("1.9.9", "^1.0.0")).toBe(true);
    expect(satisfies("1.5.0-beta", "^1.0.0")).toBe(true);
    expect(satisfies("1.2.3-beta.3", "^1.2.3-beta.2")).toBe(true);
    // a full version is compared as written
    expect(satisfies("2.0.0-beta", "<2.0.0")).toBe(true);
    expect(satisfies("2.0.0-beta", "<=2.0.0")).toBe(true);
  });

  it("compares numeric identifiers as numbers", () => {
    expect(cmp("1.0.0-alpha.2", "1.0.0-alpha.10")).toBe(-1);
    expect(cmp("1.0.0-alpha.10", "1.0.0-alpha.10")).toBe(0);
    expect(satisfies("1.0.0-alpha.10", ">=1.0.0-alpha.2")).toBe(true);
  });
});
