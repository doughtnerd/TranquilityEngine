import { describe, it } from "vitest";

describe("Panini projection (ADR 0785 §4.4)", () => {
  it.todo("paniniExtents: tan of the half angles, horizontal from the vertical and the aspect");
  it.todo("paniniActive: off at distance 0 and below a 60° horizontal field of view, on above both");
  it.todo("paniniInverse is the identity at distance 0 and scale 1; the centre maps to the centre; vertical lines stay vertical");
  it.todo("paniniForward inverts paniniInverse over the screen, for several distances and fields of view");
  it.todo("paniniCropScale: 1 at cropToFit 0; at cropToFit 1 the screen's horizontal edge maps inside the rectilinear image's edge; at least 1");
  it.todo("the KSL twins (PANINI_KSL) match these mirrors through shaderSource's JS evaluation");
});
