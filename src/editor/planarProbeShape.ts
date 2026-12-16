// A planar reflection probe's gizmo shape (ADR 0785 §1.1, built like the decal projector's box and the reverb zone,
// ADR 0295): the mirror's rectangle in the node's XY plane with its normal (+Z) drawn as an arrow, the influence slab
// (`influenceDepth` either side of the plane) as a box around it, and the handles that resize them. Plain field values in
// metres, never the Component, so it is tested without an editor.
//
// The renderer takes the node's rigid frame (unit axes, `size` in metres whatever the node's scale), so the shape ignores
// the pose's scale.
import { MIN_EXTENT, axesOf, faceHandles, volumeWire, type FieldPatch, type HandleShape3D, type Pose3D, type V3, type Volume3D, type Wire } from "./shapeKit3d";

/** A probe's fields as the gizmo reads them: `size` is the mirror's width and height and `influenceDepth` the slab's half thickness. */
export interface PlanarProbeFields {
  /** Always the node's origin (the mirror is centred on its node); the shape kit asks every shape for one. */
  readonly center: readonly [number, number, number];
  readonly width: number;
  readonly height: number;
  readonly influenceDepth: number;
}

/** The fields of a probe with this `size` and `influenceDepth`. */
export const planarProbeFields = (width: number, height: number, influenceDepth: number): PlanarProbeFields => ({ center: [0, 0, 0], width, height, influenceDepth });

const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];

/** The probe's frame: the node's rotation and position, scale 1. */
const rigid = (pose: Pose3D): Pose3D => ({ position: pose.position, rotation: pose.rotation, scale: [1, 1, 1] });

/** The slab as a box in world space: the mirror's width and height, `influenceDepth` either side of the plane. */
export function planarSlab(f: PlanarProbeFields, pose: Pose3D): Volume3D {
  return { shape: "box", center: pose.position, axes: axesOf(rigid(pose)), half: [Math.abs(f.width) / 2, Math.abs(f.height) / 2, Math.max(0, f.influenceDepth)], radius: 0 };
}

/** The mirror's rectangle (the slab flattened onto the plane), as the four edges of a closed loop. */
export function planarMirrorWire(f: PlanarProbeFields, pose: Pose3D): Wire {
  const flat: Volume3D = { ...planarSlab(f, pose), half: [Math.abs(f.width) / 2, Math.abs(f.height) / 2, 0] };
  const [x, y] = flat.axes;
  const [hx, hy] = flat.half;
  const corner = (sx: number, sy: number): V3 => add(add(flat.center, mul(x, sx * hx)), mul(y, sy * hy));
  const c = [corner(-1, -1), corner(1, -1), corner(1, 1), corner(-1, 1)];
  return [[c[0]!, c[1]!, c[2]!, c[3]!, c[0]!]];
}

/** The normal: an arrow from the node out along +Z, as long as a fifth of the mirror's shorter side (at least 0.25 m), with a head. */
export function planarNormalWire(f: PlanarProbeFields, pose: Pose3D): Wire {
  const [x, y, z] = axesOf(rigid(pose));
  const length = Math.max(0.25, Math.min(Math.abs(f.width), Math.abs(f.height)) / 5);
  const tip = add(pose.position, mul(z, length));
  const head = length * 0.25;
  const barb = (side: V3): V3[] => [tip, add(add(tip, mul(z, -head)), mul(side, head * 0.6))];
  return [[pose.position, tip], barb(x), barb(mul(x, -1)), barb(y), barb(mul(y, -1))];
}

/** The six face handles of the slab: ±X and ±Y resize the mirror, ±Z the influence depth. */
const handles = (f: PlanarProbeFields, pose: Pose3D): Record<string, V3> => faceHandles(planarSlab(f, pose));

/** The planar probe's table entry: the mirror, the slab and the normal; face handles; what a drag on one writes. */
export const PLANAR_PROBE: HandleShape3D<PlanarProbeFields> = {
  wire: (f, pose) => [...planarMirrorWire(f, pose), ...(f.influenceDepth > 0 ? volumeWire(planarSlab(f, pose)) : []), ...planarNormalWire(f, pose)],
  handles,
  // The depth handles sit on the node when the depth is 0, so the axis can't come from the centre through them.
  handleAxis(_f, pose, handle) {
    if (handle !== "z+" && handle !== "z-") return undefined;
    const z = axesOf(rigid(pose))[2];
    return handle === "z+" ? z : mul(z, -1);
  },
  press(f, _pose, handle): ((reach: number, alt: boolean) => FieldPatch) | null {
    const axis = handle[0];
    if ((axis !== "x" && axis !== "y" && axis !== "z") || (handle[1] !== "+" && handle[1] !== "-") || handle.length !== 2) return null;
    // The mirror is centred on its node: dragging a side out sets half the size, as both sides move together.
    if (axis === "z") return (reach) => ({ influenceDepth: Math.max(0, reach) });
    return (reach) => {
      const size = Math.max(MIN_EXTENT, 2 * reach);
      return { size: axis === "x" ? [size, f.height] : [f.width, size] };
    };
  },
};
