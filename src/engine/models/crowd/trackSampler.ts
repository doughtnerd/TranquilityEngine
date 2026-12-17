/**
 * A `PoseSampler` (`palettes.ts`) over a model's imported clips (ADR 0786 §4.2, T27's Bake crowd): each bone's local
 * pose at a time, read from the clip's bone tracks (translation and scale lerped, rotation slerped, keys clamped at
 * the ends), and the bone's rest pose where a clip has no track for it. Clips are named as a crowd set names them:
 * `model.glb#Anim/Walk`, `Anim/Walk` or `Walk`. Pure. Internal: not public API.
 */
import type { ImportedSkeleton } from "../../animation/import/skeleton";
import type { QuatKey, Vec3Key } from "../../animation/tracks";
import { POSE_FLOATS, type PoseSampler } from "./palettes";

/** One clip as the sampler reads it: a duration and bone tracks (an `ImportedClip`'s `source`). */
export interface SampledClip {
  readonly name: string;
  readonly source: { readonly duration: number; readonly tracks: readonly { readonly kind: string }[] };
}

interface BoneKeys {
  readonly translation: readonly Vec3Key[];
  readonly rotation: readonly QuatKey[];
  readonly scale: readonly Vec3Key[];
}

/** A clip name as the clips list holds it: what follows `#`, without `Anim/`. */
export function crowdClipName(ref: string): string {
  const hash = ref.lastIndexOf("#");
  const tail = hash >= 0 ? ref.slice(hash + 1) : ref;
  return tail.startsWith("Anim/") ? tail.slice(5) : tail;
}

/** A sampler over `clips` for `skeleton`'s bones (see the module comment). */
export function trackPoseSampler(skeleton: Pick<ImportedSkeleton, "bones">, clips: readonly SampledClip[]): PoseSampler {
  const byName = new Map<string, { duration: number; bones: (BoneKeys | null)[] }>();
  const index = new Map(skeleton.bones.map((b, i) => [b.name, i]));
  for (const c of clips) {
    const bones: (BoneKeys | null)[] = skeleton.bones.map(() => null);
    for (const t of c.source.tracks) {
      if (t.kind !== "bone") continue;
      const track = t as unknown as BoneKeys & { bone: string };
      const b = index.get(track.bone);
      if (b !== undefined) bones[b] = track;
    }
    byName.set(c.name, { duration: c.source.duration, bones });
  }
  const find = (clip: string) => {
    const c = byName.get(crowdClipName(clip));
    if (!c) throw new Error(`crowd bake: the model has no clip "${clip}"`);
    return c;
  };
  return {
    duration: (clip) => find(clip).duration,
    sample(clip, time, out) {
      const c = find(clip);
      for (let b = 0; b < skeleton.bones.length; b++) {
        const rest = skeleton.bones[b]!.rest, keys = c.bones[b], o = b * POSE_FLOATS;
        if (!keys || !sampleVec(keys.translation, time, out, o)) { out[o] = rest.position[0]; out[o + 1] = rest.position[1]; out[o + 2] = rest.position[2]; }
        if (!keys || !sampleQuat(keys.rotation, time, out, o + 3)) { out[o + 3] = rest.rotation[0]; out[o + 4] = rest.rotation[1]; out[o + 5] = rest.rotation[2]; out[o + 6] = rest.rotation[3]; }
        if (!keys || !sampleVec(keys.scale, time, out, o + 7)) { out[o + 7] = rest.scale[0]; out[o + 8] = rest.scale[1]; out[o + 9] = rest.scale[2]; }
      }
    },
  };
}

/** The key pair around `time` and the blend between them; null with no keys. */
function span(keys: readonly (readonly number[])[], time: number): [number, number, number] | null {
  const n = keys.length;
  if (n === 0) return null;
  if (time <= keys[0]![0]! || n === 1) return [0, 0, 0];
  if (time >= keys[n - 1]![0]!) return [n - 1, n - 1, 0];
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (keys[mid]![0]! <= time) lo = mid; else hi = mid; }
  const t0 = keys[lo]![0]!, t1 = keys[hi]![0]!;
  return [lo, hi, t1 > t0 ? (time - t0) / (t1 - t0) : 0];
}

function sampleVec(keys: readonly Vec3Key[], time: number, out: Float32Array, o: number): boolean {
  const s = span(keys, time);
  if (!s) return false;
  const a = keys[s[0]]!, b = keys[s[1]]!, k = s[2];
  for (let i = 0; i < 3; i++) out[o + i] = a[i + 1]! + (b[i + 1]! - a[i + 1]!) * k;
  return true;
}

function sampleQuat(keys: readonly QuatKey[], time: number, out: Float32Array, o: number): boolean {
  const s = span(keys, time);
  if (!s) return false;
  const a = keys[s[0]]!, b = keys[s[1]]!, k = s[2];
  let bx = b[1], by = b[2], bz = b[3], bw = b[4];
  let dot = a[1] * bx + a[2] * by + a[3] * bz + a[4] * bw;
  if (dot < 0) { bx = -bx; by = -by; bz = -bz; bw = -bw; dot = -dot; }
  let wa = 1 - k, wb = k;
  if (dot < 0.9995) {
    const theta = Math.acos(dot), sin = Math.sin(theta);
    wa = Math.sin((1 - k) * theta) / sin;
    wb = Math.sin(k * theta) / sin;
  }
  const x = a[1] * wa + bx * wb, y = a[2] * wa + by * wb, z = a[3] * wa + bz * wb, w = a[4] * wa + bw * wb;
  const len = Math.hypot(x, y, z, w) || 1;
  out[o] = x / len; out[o + 1] = y / len; out[o + 2] = z / len; out[o + 3] = w / len;
  return true;
}
