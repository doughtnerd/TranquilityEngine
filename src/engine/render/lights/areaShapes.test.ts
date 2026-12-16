import { describe, expect, it } from "vitest";
import { AREA_SHAPE_IDS, AREA_SHAPES } from "./areaShapes";

describe("area light shapes (ADR 0785 §3)", () => {
  it("each shape has its own uniform id, the rectangle 0 as before", () => {
    expect(AREA_SHAPES.map((s) => AREA_SHAPE_IDS[s])).toEqual([0, 1, 2]);
  });

  it.todo("ltcIntegrate with the identity matrix is the Lambert form factor: a rectangle, disc and tube against numeric integration over each shape");
  it.todo("ltcIntegrate with fitted LTC matrices (several roughnesses and view angles) matches numeric GGX integration within the tolerance the record's spike S3 sets");
  it.todo("disc: equal axes is a disc; behind the horizon it is 0; partly below the horizon it follows the sphere form factor");
  it.todo("tube: emits all round; caps are added only when the diameter is over a tenth of the length");
  it.todo("areaShapeArea: rectangle w·h, disc π·w·h/4, tube's lateral area plus caps");
  it.todo("samplePoint: points lie on the shape; density integrates to 1 over it; the disc's concentric map is uniform by area");
  it.todo("sampleCell: quadrants for rectangle and disc, lengthwise quarters for the tube, each holding a quarter of uniform samples");
  it.todo("the KSL twins (AREA_SHAPE_KSL) match these mirrors through shaderSource's JS evaluation");
});
