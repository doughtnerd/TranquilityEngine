// ADR 0525: the listener's frame for the core voices: the pose main's spatial voices are located against, a voice's
// distance gain (its rolloff model between its min and max distance) and its direction in listener space. `CoreVoices`
// (`voices.ts`) owns a voice's state and what is sent; this owns the geometry, allocation free (A1.5's models through
// `ListenerBasis` and `DistanceEffect`).
import type { ListenerPose } from "../backend";
import { ListenerBasis } from "./selection";
import { DistanceEffect } from "./spatial";
import { VoiceFlag, type VoiceTable } from "./voiceTable";

const ROLLOFF_NAMES = ["linear", "inverse", "exponential"] as const;

/** @internal The listener pose and the per-voice geometry derived from it. */
export class ListenerSpace {
  private readonly pos: [number, number, number] = [0, 0, 0];
  private readonly fwd: [number, number, number] = [0, 0, 1];
  private readonly up: [number, number, number] = [0, 1, 0];
  private readonly distance = new DistanceEffect();
  private readonly basis = new ListenerBasis();

  constructor() {
    this.basis.set(this.pos, this.fwd, this.up);
  }

  /** Takes `pose`; true when it differs from the last one (every spatial voice then needs locating again). */
  setPose(pose: ListenerPose): boolean {
    const p = pose.position;
    const f = pose.forward;
    const u = pose.up;
    const pos = this.pos;
    const fwd = this.fwd;
    const up = this.up;
    if (pos[0] === p.x && pos[1] === p.y && pos[2] === p.z && fwd[0] === f.x && fwd[1] === f.y && fwd[2] === f.z && up[0] === u.x && up[1] === u.y && up[2] === u.z) return false;
    pos[0] = p.x;
    pos[1] = p.y;
    pos[2] = p.z;
    fwd[0] = f.x;
    fwd[1] = f.y;
    fwd[2] = f.z;
    up[0] = u.x;
    up[1] = u.y;
    up[2] = u.z;
    this.basis.set(pos, fwd, up);
    return true;
  }

  /** ADR 0347: slot `i`'s distance from the listener, world units (0 for a voice that isn't positioned). */
  distanceOf(t: VoiceTable, i: number): number {
    if ((t.flags[i]! & VoiceFlag.SPATIAL) === 0) return 0;
    const p = this.pos;
    return Math.hypot(t.posX[i]! - p[0], t.posY[i]! - p[1], t.posZ[i]! - p[2]);
  }

  /**
   * Locates spatial slot `i`: writes its listener-space direction into the table's `dirX/Y/Z` and returns its distance
   * gain (0..1, by its rolloff, `minDist` and `maxDist`).
   */
  locate(t: VoiceTable, i: number): number {
    const basis = this.basis;
    basis.locate(t.posX[i]!, t.posY[i]!, t.posZ[i]!);
    const d = this.distance;
    d.model = ROLLOFF_NAMES[t.rolloff[i]!] ?? "inverse";
    d.refDistance = t.minDist[i]!;
    d.maxDistance = t.maxDist[i]!;
    const gain = Math.max(0, d.gain(basis.distance));
    t.dirX[i] = basis.dirX;
    t.dirY[i] = basis.dirY;
    t.dirZ[i] = basis.dirZ;
    return gain;
  }
}
