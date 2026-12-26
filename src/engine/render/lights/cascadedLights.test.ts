// The cascaded-light rule both render paths apply (`lights/cascadedLights.ts`).
import { describe, expect, it } from "vitest";
import { CASCADE_BLEND, CASCADE_LAMBDA, SMALL_CASTER, cascadedLightLimit, pickCascadedLights } from "./cascadedLights";

const lamp = (name: string, type: string, castShadows: boolean, isActiveAndEnabled = true) => ({ name, type, castShadows, isActiveAndEnabled });

function pick(lights: ReturnType<typeof lamp>[], limit: number): string[] {
  const out = { items: [] as ReturnType<typeof lamp>[], count: 0, push(l: ReturnType<typeof lamp>) { this.items[this.count++] = l; } };
  pickCascadedLights(lights, limit, out);
  return out.items.slice(0, out.count).map((l) => l.name);
}

describe("which directional lights get cascades", () => {
  const five = [lamp("main", "directional", true), lamp("b", "directional", true), lamp("c", "directional", true), lamp("d", "directional", true), lamp("e", "directional", true)];

  it("takes the first lights that cast and are on, in the World's order, as many as the limit", () => {
    expect(pick(five, 2)).toEqual(["main", "b"]);
    expect(pick(five, 4)).toEqual(["main", "b", "c", "d"]);
    expect(pick(five, 1)).toEqual(["main"]);
  });

  it("passes over lights that do not cast, are off or are not directional", () => {
    const lights = [lamp("point", "point", true), lamp("quiet", "directional", false), lamp("off", "directional", true, false), lamp("a", "directional", true), lamp("spot", "spot", true), lamp("b", "directional", true), lamp("c", "directional", true)];
    expect(pick(lights, 2)).toEqual(["a", "b"]);
    expect(pick(lights, 4)).toEqual(["a", "b", "c"]);
  });

  it("limits to the tier's count (1 to 4), and to one on a device short of stage variables", () => {
    expect([0, 1, 2, 4, 9].map((n) => cascadedLightLimit(n, false))).toEqual([1, 1, 2, 4, 4]);
    expect(cascadedLightLimit(4, true)).toBe(1);
  });

  it("holds the constants both paths share: lambda 0.8, blend 0.1 and the small-caster thresholds of each tier", () => {
    expect([CASCADE_LAMBDA, CASCADE_BLEND]).toEqual([0.8, 0.1]);
    expect(SMALL_CASTER).toEqual({ off: 0, low: 0.06, medium: 0.04, high: 0.02, ultra: 0.01 });
  });
});
