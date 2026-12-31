import { describe, expect, it } from "vitest";
import { defaultCloudLayer, defaultSky } from "../../../sky/skyFormat";
import { sameSky } from "./sameSky";

type Values = Record<string, unknown>;

/** The paths of every plain value in `of`. */
function leaves(of: Values, path: string[] = []): string[][] {
  return Object.entries(of).flatMap(([key, value]) => (typeof value === "object" && value !== null ? leaves(value as Values, [...path, key]) : [[...path, key]]));
}

describe("whether two skies say the same", () => {
  const sky = () => ({ ...defaultSky(), clouds: [defaultCloudLayer(), defaultCloudLayer()] });

  it("is so of equal ones", () => {
    expect(sameSky(sky(), sky())).toBe(true);
  });

  it("is not once any value of the format is another", () => {
    const paths = leaves(sky() as unknown as Values);
    expect(paths.length).toBeGreaterThan(60);
    for (const path of paths) {
      const other = sky();
      const last = path[path.length - 1]!;
      const holder = path.slice(0, -1).reduce((at, key) => at[key] as Values, other as unknown as Values);
      const value = holder[last];
      holder[last] = typeof value === "number" ? value + 0.5 : typeof value === "boolean" ? !value : `${String(value)}x`;
      expect(sameSky(sky(), other), path.join(".")).toBe(false);
    }
  });

  it("is not with a cloud layer more or less", () => {
    expect([sameSky(sky(), { ...sky(), clouds: [] }), sameSky(defaultSky(), sky())]).toEqual([false, false]);
  });
});
