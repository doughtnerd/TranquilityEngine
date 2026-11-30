/**
 * Engine-owned math types (ADR 0010: three.js types never appear in the public API).
 *
 * Vectors and quaternions can be plain values or *live views* over engine storage
 * (ADR 0019): a view reads and writes the backing array directly and notifies its owner
 * on change, so `transform.position.x += 1` moves the node.
 */
//
// The maths lives in focused modules (ADR 0560); this module is their one entry point, so importers and the public
// `myco` API keep the same names: scalars (`mathf.ts`), vectors (`vector.ts`), rays and planes (`geometry.ts`),
// rotations (`quaternion.ts`, and on arrays `quatArray.ts`), colour (`color.ts`) and 4×4 matrices (`mat4.ts`).

export { DEG2RAD, Mathf, RAD2DEG } from "./mathf";
export { perpendicular, Vector2, Vector3, type Vec2Input, type Vec2Like, type Vec3Input, type Vec3Like } from "./vector";
export { Plane, Ray } from "./geometry";
export { Quat, Quaternion, type QuatLike, type RotationOrder } from "./quaternion";
export { QuatArray } from "./quatArray";
export { Color } from "./color";
export { invertAffine, Mat4 } from "./mat4";
