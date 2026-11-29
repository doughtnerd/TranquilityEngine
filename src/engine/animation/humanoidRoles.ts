/**
 * The built-in Humanoid profile's roles in the animation core's order (`anim-retarget/src/profile.rs`, `humanoid`;
 * `rig::ROLE` indices: Root 0 … RightLowerLegTwist 63). A bone map's role indices, a graph's role-addressed bones
 * (`graphCompile.ts`) and the editor's Humanoid profile all use this order. Internal: not public API.
 */

const side = (s: "Left" | "Right") => [
  `${s}Shoulder`, `${s}UpperArm`, `${s}LowerArm`, `${s}Hand`,
  `${s}ThumbMetacarpal`, `${s}ThumbProximal`, `${s}ThumbDistal`,
  `${s}IndexProximal`, `${s}IndexIntermediate`, `${s}IndexDistal`,
  `${s}MiddleProximal`, `${s}MiddleIntermediate`, `${s}MiddleDistal`,
  `${s}RingProximal`, `${s}RingIntermediate`, `${s}RingDistal`,
  `${s}LittleProximal`, `${s}LittleIntermediate`, `${s}LittleDistal`,
];
const leg = (s: "Left" | "Right") => [`${s}UpperLeg`, `${s}LowerLeg`, `${s}Foot`, `${s}Toes`];

/** @internal The Humanoid roles, index = the core's role index. */
export const HUMANOID_ROLES: readonly string[] = Object.freeze([
  "Root", "Hips", "Spine", "Chest", "UpperChest", "Neck", "Head", "LeftEye", "RightEye", "Jaw",
  ...side("Left"), ...side("Right"), ...leg("Left"), ...leg("Right"),
  "LeftUpperArmTwist", "LeftLowerArmTwist", "RightUpperArmTwist", "RightLowerArmTwist",
  "LeftUpperLegTwist", "LeftLowerLegTwist", "RightUpperLegTwist", "RightLowerLegTwist",
]);
