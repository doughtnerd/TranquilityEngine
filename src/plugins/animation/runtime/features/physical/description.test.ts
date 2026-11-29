// A ragdoll description through the wire records both ways (ADR 0370, 0375): what physical animation writes is what
// it and the ragdoll builder read back.
import { describe, expect, it } from "vitest";
import { Quaternion } from "../../../../../engine/core/math";
import type { RagdollDescription } from "../../ragdoll";
import { decodeRagdollDescription, encodeRagdollDescription } from "./description";

const bone = (body: boolean, pin: number) => ({
  body,
  jointFrame: new Quaternion(0, 0.5, 0, 0.75),
  swing: { y: 0.25, z: 0.5 },
  twist: { min: -0.5, max: 0.75 },
  stiffness: 200,
  damping: 20,
  maxForce: 1000,
  strength: 0.5,
  pin,
});

describe("ragdoll description records", () => {
  it("round-trip a description", () => {
    const d: RagdollDescription = { bones: [bone(true, 0), bone(false, 1)], pelvis: 0, front: "-y" };
    const back = decodeRagdollDescription(encodeRagdollDescription(d));
    expect(back).toMatchObject({ pelvis: 0, front: "-y", bones: [{ body: true, pin: 0 }, { body: false, pin: 1 }] });
    expect(back!.bones[0]!.jointFrame).toMatchObject({ x: 0, y: 0.5, z: 0, w: 0.75 });
    expect(back!.bones[1]).toMatchObject({ swing: { y: 0.25, z: 0.5 }, twist: { min: -0.5, max: 0.75 }, stiffness: 200, damping: 20, maxForce: 1000, strength: 0.5 });
  });

  it("write a missing pelvis as none and read it back as missing", () => {
    expect(decodeRagdollDescription(encodeRagdollDescription({ bones: [bone(true, 0)], front: "+z" }))).toMatchObject({ pelvis: undefined, front: "+z" });
  });

  it("refuse records cut short or too long", () => {
    const bytes = encodeRagdollDescription({ bones: [bone(true, 0)], pelvis: 0, front: "+x" });
    expect(decodeRagdollDescription(bytes.subarray(0, bytes.length - 1))).toBeNull();
    expect(decodeRagdollDescription(new Uint8Array([...bytes, 0]))).toBeNull();
    expect(decodeRagdollDescription(new Uint8Array(0))).toBeNull();
  });
});
