/**
 * The hashed alpha test's threshold (Wyman and McGuire, "Hashed Alpha Testing", I3D 2017, its isotropic form),
 * renderer-neutral KSL (ADR 0250) shared by hair (ADR 0691 §3) and cut-out surfaces under TAA (ADR 0760 §2).
 *
 * `mycoHashedThreshold(p, maxDeriv, salt)` hashes the position `p` on a grid as fine as a pixel (`maxDeriv`, the larger
 * of p's screen derivatives, which is the caller's: KSL has none), blended between the two nearest power-of-two scales
 * so it neither swims nor pops as the surface moves, and remapped so the result is uniform over (0, 1]. A pixel draws
 * where its alpha is at least the threshold, so on average it covers as much as its alpha says; a per-frame `salt`
 * gives TAA new noise each frame to average into a soft edge.
 *
 * `mycoHashedCut(h, cutoff)` centres such a threshold on a material's cutoff (ADR 0760 §2): a pixel whose alpha is at
 * the cutoff draws half the frames, one at 1 always, one at 0 never. Textures' mips keep their coverage at the cutoff
 * (`coverageMips.ts`), so the edge a distant surface shows is the one its cutoff gives up close; a test hashed over the
 * whole of (0, 1] would draw a far surface's mip-averaged alpha as a see-through film. Not public API (ADR 0010).
 */
import { shaderSource, type ShaderSource } from "./shaderSource/shaderSource";

export const HASHED_ALPHA: ShaderSource = shaderSource(/* KSL */ `
FN(KF, mycoAlphaHash2, KV2 v) {
  return fract(10000.0 * sin(17.0 * v.x + 0.1 * v.y) * (0.1 + abs(sin(13.0 * v.y + v.x))));
}

FN(KF, mycoAlphaHash3, KV3 v) {
  return mycoAlphaHash2(KV2(mycoAlphaHash2(KV2(v.x, v.y)), v.z));
}

FN(KF, mycoHashedThreshold, KV3 p, KF maxDeriv, KF salt) {
  VAR(KF, lg) = log2(1.0 / max(maxDeriv, 0.00000001));
  VAR(KF, a0) = mycoAlphaHash3(floor(p * exp2(floor(lg))) + KV3(0.0, 0.0, salt));
  VAR(KF, a1) = mycoAlphaHash3(floor(p * exp2(ceil(lg))) + KV3(0.0, 0.0, salt));
  VAR(KF, t) = fract(lg);
  VAR(KF, x) = (1.0 - t) * a0 + t * a1;
  VAR(KF, a) = max(min(t, 1.0 - t), 0.0001);
  VAR(KF, r) = 0.0;
  if (x < 1.0 - a) {
    if (x < a) {
      r = x * x / (2.0 * a * (1.0 - a));
    } else {
      r = (x - 0.5 * a) / (1.0 - a);
    }
  } else {
    r = 1.0 - (1.0 - x) * (1.0 - x) / (2.0 * a * (1.0 - a));
  }
  return clamp(r, 0.000001, 1.0);
}

FN(KF, mycoHashedCut, KF h, KF cutoff) {
  if (h < 0.5) {
    return 2.0 * h * cutoff;
  }
  return cutoff + (2.0 * h - 1.0) * (1.0 - cutoff);
}
`);
