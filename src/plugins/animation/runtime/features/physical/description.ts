// A ragdoll description (ADR 0370, 0375) as the core's wire records, `RAGDOLL_INFO` then one `RAGDOLL_BONE` per bone
// (wire family `physics`), both ways: physical animation writes it to attach a ragdoll (`../physical.ts`) and reads the
// core's default description back, as the ragdoll builder's authoring support does (`../../authoring.ts`). Pure.
import { Quaternion } from "../../../../../engine/core/math";
import { getRecord, putRecord } from "../../core/records";
import type { RagdollDescription } from "../../ragdoll";
import { BONE_BODY, NONE, RAGDOLL_BONE, RAGDOLL_INFO } from "../../wasm/wire/physics";

/** `RAGDOLL_INFO.front`'s values, in order. */
const FRONT_AXES = ["+x", "-x", "+y", "-y", "+z", "-z"] as const;

/** A description as the wire's `RAGDOLL_INFO` + `RAGDOLL_BONE` records. */
export function encodeRagdollDescription(d: RagdollDescription): Uint8Array {
  const n = d.bones.length;
  const bytes = new Uint8Array(RAGDOLL_INFO.stride + n * RAGDOLL_BONE.stride);
  const view = new DataView(bytes.buffer);
  putRecord(view, 0, RAGDOLL_INFO, { boneCount: n, pelvis: d.pelvis === undefined || d.pelvis < 0 ? NONE : d.pelvis, front: Math.max(0, FRONT_AXES.indexOf(d.front)) });
  d.bones.forEach((b, i) => {
    const f = b.jointFrame;
    putRecord(view, RAGDOLL_INFO.stride + i * RAGDOLL_BONE.stride, RAGDOLL_BONE, {
      flags: b.body ? BONE_BODY : 0,
      frameX: f.x,
      frameY: f.y,
      frameZ: f.z,
      frameW: f.w,
      swingY: b.swing.y,
      swingZ: b.swing.z,
      twistMin: b.twist.min,
      twistMax: b.twist.max,
      stiffness: b.stiffness,
      damping: b.damping,
      maxForce: b.maxForce,
      strength: b.strength,
      pin: b.pin,
    });
  });
  return bytes;
}

/** The wire's description records as a description, or null when they don't parse. */
export function decodeRagdollDescription(bytes: Uint8Array): RagdollDescription | null {
  if (bytes.length < RAGDOLL_INFO.stride) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const info = getRecord(view, 0, RAGDOLL_INFO);
  if (bytes.length !== RAGDOLL_INFO.stride + info.boneCount * RAGDOLL_BONE.stride) return null;
  const bones = [];
  for (let i = 0; i < info.boneCount; i++) {
    const b = getRecord(view, RAGDOLL_INFO.stride + i * RAGDOLL_BONE.stride, RAGDOLL_BONE);
    bones.push({
      body: (b.flags & BONE_BODY) !== 0,
      jointFrame: new Quaternion(b.frameX, b.frameY, b.frameZ, b.frameW),
      swing: { y: b.swingY, z: b.swingZ },
      twist: { min: b.twistMin, max: b.twistMax },
      stiffness: b.stiffness,
      damping: b.damping,
      maxForce: b.maxForce,
      strength: b.strength,
      pin: b.pin,
    });
  }
  return { bones, pelvis: info.pelvis === NONE ? undefined : info.pelvis, front: FRONT_AXES[info.front] ?? "+z" };
}
