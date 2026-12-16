import { describe, expect, it } from "vitest";
import { cookieKind } from "./cookies";

describe("which lights take a cookie (ADR 0785 §2.1)", () => {
  it("spot and directional a 2D texture, point a cube, area rectangles a 2D texture, ambient none", () => {
    expect([cookieKind("spot"), cookieKind("directional"), cookieKind("point"), cookieKind("area"), cookieKind("ambient")]).toEqual(["2d", "2d", "cube", "2d", "none"]);
  });

  it("discs and tubes take none: only the rectangle emits a texture", () => {
    expect([cookieKind("area", "rectangle"), cookieKind("area", "disc"), cookieKind("area", "tube")]).toEqual(["2d", "none", "none"]);
  });
});

describe("cookie projections (ADR 0785 §2.3)", () => {
  it.todo("spot: the cone's edge is the cookie's edge for every spotAngle; the axis is (0.5, 0.5); false behind the light and off the cookie");
  it.todo("spot: +X in light space is +u, +Y is +v");
  it.todo("point: pointCookieDirection inverts pointCookieUv over the sphere (octahedral, 0–1)");
  it.todo("directional: one cookieSize along right/up advances u/v by exactly 1; cookieOffset shifts it; the result wraps to 0–1 for negative positions too");
  it.todo("atlas UV: 0 and 1 land on the rectangle's inner edges (not its border); UVs outside 0–1 wrap inside the rectangle");
  it.todo("cookieRectUniform divides by the atlas size, at the given offset");
  it.todo("cookieValue is rgb × a");
  it.todo("the KSL twins (COOKIE_KSL) match these mirrors through shaderSource's JS evaluation");
});
