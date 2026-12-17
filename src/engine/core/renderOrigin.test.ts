// ADR 0786 §3.2–3.3: the render origin's maths.
import { describe, it } from "vitest";

describe("the render origin (ADR 0786 §3.3)", () => {
  it.todo("snaps to the 1,024 m grid");
  it.todo("rebases past 768 m on any axis, to the grid point nearest the camera");
  it.todo("converts points and matrices to render-space f32, subtracting in doubles");
  it.todo("gives integer grid cells and small in-cell offsets at any distance");
  it.todo("shifts grids by whole cells on a rebase");
});
