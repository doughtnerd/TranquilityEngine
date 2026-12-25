/**
 * The world box of a thin-instanced mesh's instances, kept by the engine as they change: the union of the mesh's own
 * box under each instance's matrix, as Unreal bounds an instanced static mesh component by the union of its instances'
 * boxes. Babylon's cascaded shadow fit (and a single directional map's extents) read a caster mesh's bounding info to
 * fit the maps' depth range, and Babylon itself refreshes a thin-instanced mesh's box only when its matrix buffer is
 * replaced, over every slot the buffer has room for. A mesh whose instances are written in place (`MeshBatches`' casters
 * sources) keeps this instead and writes it into the mesh's bounding info when it changes.
 *
 * The owner says which instances it wrote: `take` transforms only those, so a frame in which nothing was written
 * transforms nothing and allocates nothing. The box takes in a new or moved instance on the frame it is written; it
 * shrinks only when it is built again whole (`rebuild`): the owner does so when instances go, when every instance was
 * written, and `BOUNDS_TIGHTEN_FRAMES` frames after an instance was written over one (`looseSince`), whose old place
 * the box may still reach.
 *
 * Matrices are Babylon's layout (16 floats an instance, translation at 12..14), as in a thin-instance buffer.
 */
import { Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";

/** Frames a box may stay looser than its instances (one was written over another) before it is built again whole. */
export const BOUNDS_TIGHTEN_FRAMES = 30;

export class InstanceBounds {
  /** min x, y, z, max x, y, z; empty (+∞ … −∞) while it holds no instance. */
  readonly box = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
  /** How many instances, from the first, it was last told of. */
  count = 0;
  /** The frame from which it may reach past its instances (an instance was written over another), or -1. */
  looseSince = -1;
  private readonly lo = new Vector3();
  private readonly hi = new Vector3();

  /** `local`: the mesh's own box (min x, y, z, max x, y, z) every instance's matrix transforms. */
  constructor(private readonly local: ArrayLike<number>) {}

  /** Holds no instance. */
  clear(): void {
    const b = this.box;
    b[0] = b[1] = b[2] = Infinity;
    b[3] = b[4] = b[5] = -Infinity;
    this.count = 0;
    this.looseSince = -1;
  }

  /**
   * Takes in instances `from..to` of `matrices`: each one's box is the mesh's own box transformed (its centre, and each
   * half-extent summed over the matrix's absolute entries, Arvo), exactly the box of the transformed corners. True when
   * the box grew.
   */
  take(matrices: ArrayLike<number>, from: number, to: number): boolean {
    const l = this.local, b = this.box;
    const cx = (l[0] + l[3]) / 2, cy = (l[1] + l[4]) / 2, cz = (l[2] + l[5]) / 2;
    const ex = (l[3] - l[0]) / 2, ey = (l[4] - l[1]) / 2, ez = (l[5] - l[2]) / 2;
    let x0 = b[0], y0 = b[1], z0 = b[2], x1 = b[3], y1 = b[4], z1 = b[5];
    for (let i = from; i < to; i++) {
      const o = i * 16;
      const m0 = matrices[o], m1 = matrices[o + 1], m2 = matrices[o + 2];
      const m4 = matrices[o + 4], m5 = matrices[o + 5], m6 = matrices[o + 6];
      const m8 = matrices[o + 8], m9 = matrices[o + 9], m10 = matrices[o + 10];
      const x = m0 * cx + m4 * cy + m8 * cz + matrices[o + 12];
      const y = m1 * cx + m5 * cy + m9 * cz + matrices[o + 13];
      const z = m2 * cx + m6 * cy + m10 * cz + matrices[o + 14];
      const hx = Math.abs(m0) * ex + Math.abs(m4) * ey + Math.abs(m8) * ez;
      const hy = Math.abs(m1) * ex + Math.abs(m5) * ey + Math.abs(m9) * ez;
      const hz = Math.abs(m2) * ex + Math.abs(m6) * ey + Math.abs(m10) * ez;
      if (x - hx < x0) x0 = x - hx;
      if (y - hy < y0) y0 = y - hy;
      if (z - hz < z0) z0 = z - hz;
      if (x + hx > x1) x1 = x + hx;
      if (y + hy > y1) y1 = y + hy;
      if (z + hz > z1) z1 = z + hz;
    }
    const grew = x0 !== b[0] || y0 !== b[1] || z0 !== b[2] || x1 !== b[3] || y1 !== b[4] || z1 !== b[5];
    b[0] = x0;
    b[1] = y0;
    b[2] = z0;
    b[3] = x1;
    b[4] = y1;
    b[5] = z1;
    return grew;
  }

  /** Built again whole over the first `count` instances of `matrices`: exactly their union, no longer loose. */
  rebuild(matrices: ArrayLike<number>, count: number): void {
    this.clear();
    this.take(matrices, 0, count);
    this.count = count;
  }

  /**
   * Into `mesh`'s bounding info, in world space under its world matrix (a batch source's is the identity, frozen).
   * Nothing while it holds no instance (the mesh then draws nothing and isn't listed).
   */
  applyTo(mesh: Mesh): void {
    const b = this.box;
    if (!(b[0] <= b[3])) return;
    this.lo.set(b[0], b[1], b[2]);
    this.hi.set(b[3], b[4], b[5]);
    mesh.getBoundingInfo().reConstruct(this.lo, this.hi, mesh.getWorldMatrix());
  }
}
