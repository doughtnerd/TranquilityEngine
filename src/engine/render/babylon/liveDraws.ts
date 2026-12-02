// Internal (ADR 0670 §2, §3): a kernel output's mesh draws only what can show. Each frame it draws the instances the
// run says are worth drawing (`instancesToDraw`: one past the highest live slot on the JavaScript executor, else the
// capacity), is hidden when nothing of its system can be alive, and, when the output has a box (`outputBox`: fixed
// bounds, or the JavaScript executor's live particles), gives Babylon that box so frustum culling (and the frame
// graph's per-view culling) can skip it. Without a box the mesh is always selected, as before. Babylon types stay in
// this folder (ADR 0010).
import { BoundingInfo } from "@babylonjs/core/Culling/boundingInfo.js";
import { Matrix, Vector3 } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { U } from "../../scene/particleKernelProgram";
import { instancesToDraw, type SystemRun } from "../particles/gpu/kernelEffect";
import { outputBox } from "../particles/particleBounds";

export class LiveDraw {
  private info: BoundingInfo | null = null;
  private readonly lo = new Vector3();
  private readonly hi = new Vector3();

  constructor(
    private readonly system: SystemRun,
    private readonly output: number,
    /** A mesh output's model: how far it reaches from its origin per unit of size. */
    private readonly meshReach = 1,
  ) {}

  /**
   * Show on `mesh` what the system has now; returns whether it draws. `all` draws every slot, shown and never culled
   * (the warm-up draws it once, with nothing alive, to make its pipelines).
   */
  apply(mesh: Mesh, all = false): boolean {
    const s = this.system;
    if (all) {
      mesh.isVisible = true;
      mesh.forcedInstanceCount = s.kernel.capacity;
      mesh.alwaysSelectAsActiveMesh = true;
      return true;
    }
    const n = instancesToDraw(s);
    mesh.isVisible = n > 0;
    if (n <= 0) return false;
    mesh.forcedInstanceCount = n;
    const m = s.uniforms.subarray(U.matrix * 4, U.matrix * 4 + 16);
    const box = outputBox(s.kernel, this.output, m, s.run.liveBounds?.(this.output), this.meshReach);
    if (!box) {
      mesh.alwaysSelectAsActiveMesh = true;
      return true;
    }
    this.lo.set(box.min[0], box.min[1], box.min[2]);
    this.hi.set(box.max[0], box.max[1], box.max[2]);
    // The kernel mesh's world matrix is the identity: its shader places every vertex in world space.
    if (!this.info) this.info = new BoundingInfo(this.lo, this.hi);
    else this.info.reConstruct(this.lo, this.hi, Matrix.IdentityReadOnly);
    mesh.setBoundingInfo(this.info);
    mesh.alwaysSelectAsActiveMesh = false;
    return true;
  }
}
