/**
 * Screen-space contact shadows (ADR 0688), renderer-neutral: the ray march's shader maths in KSL (ADR 0250) and how a
 * camera and the frame's contact-shadow lights become its uniforms. The Babylon backend runs it as a full-screen pass
 * over the geometry pass's view depth (ADR 0109) before the render pass (`babylon/contactShadowPass.ts`), and lit
 * materials multiply each light's shadow by its channel (`babylon/contactShadowMaterial.ts`).
 *
 * The march works in the camera's *forward space*: view space with z along the view direction (Babylon's left-handed
 * view space as it is; a right-handed scene's view z negated), so z is the linear depth the geometry pass wrote. Per
 * pixel it rebuilds the view position from that depth, steps `CONTACT_SHADOW_STEPS` times toward each light (along the
 * direction to a directional light, toward a point, spot or area light's position) up to the light's
 * `contactShadowLength`, and at each step compares the step's depth with the scene depth there: a surface in front of
 * the step by more than a small bias and less than a thickness tolerance shadows the pixel. The mask is 1 lit … 0
 * shadowed per channel (the bias also scales with the surface's own depth slope, so ground seen at a grazing angle
 * doesn't shadow itself), fading out toward the end of the march (a hit at a share f of the way gives f²), so the
 * shadow's reach has no hard edge. A per-pixel offset of the first step (interleaved gradient noise) trades banding
 * for fine noise.
 */
import { shaderSource } from "../shaderSource/shaderSource";
import { CONTACT_SHADOW_CHANNELS } from "./lightRules";

/** Steps each ray takes toward its light. */
export const CONTACT_SHADOW_STEPS = 16;

/** Floats per channel in `ContactShadowLights.data`: kind (0 none, 1 directional, 2 positional), x, y, z, length. */
export const CONTACT_LIGHT_FLOATS = 5;

/**
 * The frame's contact-shadow lights in world space, channel by channel (`contactShadowChannels` chose them). A
 * directional light's xyz is the unit direction toward it; a point, spot or area light's its position.
 */
export interface ContactShadowLights {
  /** Channels in use, 0 to `CONTACT_SHADOW_CHANNELS`. */
  count: number;
  /** `CONTACT_LIGHT_FLOATS` per channel, `CONTACT_SHADOW_CHANNELS` channels. */
  readonly data: Float32Array;
}

/** An empty set of contact-shadow lights. */
export function contactShadowLights(): ContactShadowLights {
  return { count: 0, data: new Float32Array(CONTACT_SHADOW_CHANNELS * CONTACT_LIGHT_FLOATS) };
}

/** The pass's uniforms (vec4s), in the order `packContactShadowView` writes them. */
export const CONTACT_SHADOW_UNIFORMS: readonly string[] = Object.freeze(["csRayX", "csRayY", "csProjX", "csProjY", "csProjW", "csTexel", "csLight0", "csLight1", "csLight2", "csLight3", "csLength"]);

/** Floats `packContactShadowView` writes: one vec4 per uniform. */
export const CONTACT_SHADOW_FLOATS = CONTACT_SHADOW_UNIFORMS.length * 4;

/** What `packContactShadowView` reads of a camera. */
export interface ContactShadowCamera {
  /** Its view matrix, 16 numbers, row-vector convention (`p_view = p_world · V`; translation in 12–14). */
  readonly view: ArrayLike<number>;
  /** Its projection matrix, likewise (perspective or orthographic, centred or not). */
  readonly projection: ArrayLike<number>;
  /** A right-handed scene looks down view -z. */
  readonly rightHanded: boolean;
  readonly near: number;
  readonly far: number;
  /** The depth texture's size in pixels. */
  readonly width: number;
  readonly height: number;
}

/** Writes one vec4 at `o`. */
function put(out: Float32Array, o: number, x: number, y: number, z: number, w: number): void {
  out[o] = x;
  out[o + 1] = y;
  out[o + 2] = z;
  out[o + 3] = w;
}

/**
 * One axis of `csRayX`/`csRayY`: ndc = (x·m + zv·mz + mt) / (zv·m11 + m15) with zv = zs·z, solved for x, is
 * z·(k₀ + k₁·ndc) + k₂ + k₃·ndc.
 */
function rayAxis(out: Float32Array, o: number, p: ArrayLike<number>, m: number, mz: number, mt: number, zs: number): void {
  const s = p[m] || 1;
  put(out, o, (-zs * p[mz]) / s, (zs * p[11]) / s, -p[mt] / s, p[15] / s);
}

/**
 * Every uniform of the pass for one camera and frame into `out` (`CONTACT_SHADOW_FLOATS` floats):
 *
 * - `csRayX`, `csRayY` rebuild a view position from its forward depth z and the pixel's normalised device coordinate n
 *   (x = z·(k₀ + k₁·n) + k₂ + k₃·n), which covers perspective and orthographic projections, centred or not, as the
 *   projection is affine in z once w is;
 * - `csProjX`, `csProjY`, `csProjW` project a forward-space point back (n = (a·x + b·z + c) / (d·z + e)); `csProjW`'s
 *   z and w are the near and far planes;
 * - `csTexel` the depth texture's texel size; `csLight0`–`csLight3` each channel's light in forward space (w: 0 none,
 *   1 xyz toward a directional light, 2 xyz a light's position); `csLength` each channel's march length in metres.
 */
export function packContactShadowView(camera: ContactShadowCamera, lights: ContactShadowLights, out: Float32Array): Float32Array {
  const p = camera.projection, v = camera.view;
  const zs = camera.rightHanded ? -1 : 1;
  rayAxis(out, 0, p, 0, 8, 12, zs);
  rayAxis(out, 4, p, 5, 9, 13, zs);
  put(out, 8, p[0], zs * p[8], p[12], 0);
  put(out, 12, p[5], zs * p[9], p[13], 0);
  put(out, 16, zs * p[11], p[15], camera.near, camera.far);
  put(out, 20, 1 / Math.max(1, camera.width), 1 / Math.max(1, camera.height), 0, 0);
  for (let c = 0; c < CONTACT_SHADOW_CHANNELS; c++) {
    const o = 24 + c * 4, d = c * CONTACT_LIGHT_FLOATS;
    const raw = c < lights.count ? lights.data[d] : 0;
    const kind = raw === 1 || raw === 2 ? raw : 0;
    const x = lights.data[d + 1], y = lights.data[d + 2], z = lights.data[d + 3];
    if (kind === 0) put(out, o, 0, 0, 0, 0);
    else {
      // A direction turns with the view (no translation); a position moves with it too.
      const t = kind === 2 ? 1 : 0;
      put(out, o, x * v[0] + y * v[4] + z * v[8] + t * v[12], x * v[1] + y * v[5] + z * v[9] + t * v[13], zs * (x * v[2] + y * v[6] + z * v[10] + t * v[14]), kind);
    }
    out[40 + c] = kind ? Math.max(0, lights.data[d + 4]) : 0;
  }
  return out;
}

/** The pass's fragment maths; its entry is `contactShadows(uv) → mask`, `textureSampler` being the view depth. */
export const CONTACT_SHADOW_SHADER = shaderSource(/* KSL */ `
TEXTURE2D(textureSampler);
UNIFORM(KV4, csRayX);
UNIFORM(KV4, csRayY);
UNIFORM(KV4, csProjX);
UNIFORM(KV4, csProjY);
UNIFORM(KV4, csProjW);
UNIFORM(KV4, csTexel);
UNIFORM(KV4, csLight0);
UNIFORM(KV4, csLight1);
UNIFORM(KV4, csLight2);
UNIFORM(KV4, csLight3);
UNIFORM(KV4, csLength);

// The scene's forward depth at the texel holding uv (snapped to its centre, so filtering never blends two surfaces).
FN(KF, csDepth, KV2 uv) {
  VAR(KV2, texel) = UNI(csTexel).xy;
  VAR(KV2, centre) = (floor(uv / texel) + KV2(0.5)) * texel;
  return abs(KTEX(textureSampler, centre).x);
}

// Whether a depth is the sky: nothing drawn (0) or the far plane the pass was cleared to.
FN(KB, csSky, KF z) {
  return z <= 0.0 || z >= UNI(csProjW).w * 0.999;
}

FN(KV3, csViewAt, KV2 uv, KF z) {
  VAR(KV2, n) = uv * 2.0 - KV2(1.0);
  VAR(KV4, rx) = UNI(csRayX);
  VAR(KV4, ry) = UNI(csRayY);
  return KV3(z * (rx.x + rx.y * n.x) + rx.z + rx.w * n.x, z * (ry.x + ry.y * n.y) + ry.z + ry.w * n.y, z);
}

FN(KV2, csScreen, KV3 q) {
  VAR(KF, w) = UNI(csProjW).x * q.z + UNI(csProjW).y;
  VAR(KF, nx) = (UNI(csProjX).x * q.x + UNI(csProjX).y * q.z + UNI(csProjX).z) / w;
  VAR(KF, ny) = (UNI(csProjY).x * q.y + UNI(csProjY).y * q.z + UNI(csProjY).z) / w;
  return KV2(nx, ny) * 0.5 + KV2(0.5);
}

// One channel: 1 lit, 0 shadowed. light.w 0 none, 1 directional (xyz toward it), 2 positional (xyz its position).
// slope: the surface's depth change over one texel at p (a slope-scaled bias: a step reads its texel's centre, up to a
// texel from where the step is, and on a surface seen at a grazing angle that texel is much nearer).
FN(KF, csMarch, KV3 p, KV4 light, KF len, KF jitter, KF slope) {
  if (light.w < 0.5 || len <= 0.0) {
    return 1.0;
  }
  VAR(KV3, dir) = light.xyz;
  VAR(KF, reach) = len;
  if (light.w > 1.5) {
    VAR(KV3, toLight) = light.xyz - p;
    VAR(KF, dist) = length(toLight);
    if (dist < 0.0001) {
      return 1.0;
    }
    dir = toLight / dist;
    reach = min(len, dist);
  }
  VAR(KF, stepLen) = reach / ${CONTACT_SHADOW_STEPS}.0;
  VAR(KF, thickness) = max(0.1, len) + p.z * 0.02;
  for (VAR(KI, i) = 0; i < ${CONTACT_SHADOW_STEPS}; i++) {
    VAR(KF, t) = (KF(i) + jitter) * stepLen;
    VAR(KV3, q) = p + dir * t;
    if (q.z <= UNI(csProjW).z) {
      break;
    }
    VAR(KV2, at) = csScreen(q);
    if (at.x < 0.0 || at.x > 1.0 || at.y < 0.0 || at.y > 1.0) {
      break;
    }
    VAR(KF, d) = csDepth(at);
    if (csSky(d)) {
      continue;
    }
    VAR(KF, ahead) = q.z - d;
    // A surface's depth change per texel grows with depth squared (perspective), so the bias follows the step's depth.
    VAR(KF, grow) = q.z / p.z;
    VAR(KF, slack) = 0.0005 + q.z * 0.002 + slope * grow * grow;
    if (ahead > slack && ahead < thickness) {
      VAR(KF, f) = t / reach;
      return f * f;
    }
  }
  return 1.0;
}

// The mask at uv: one channel per light, 1 lit … 0 shadowed; the sky is lit.
FN(KV4, contactShadows, KV2 uv) {
  VAR(KF, z) = csDepth(uv);
  if (csSky(z)) {
    return KV4(1.0);
  }
  VAR(KV3, p) = csViewAt(uv, z);
  VAR(KV2, px) = floor(uv / UNI(csTexel).xy);
  VAR(KF, jitter) = fract(52.9829189 * fract(0.06711056 * px.x + 0.00583715 * px.y));
  // The depth's change over one texel: the smaller of each axis's two sides (so an edge beside the pixel isn't taken for
  // its slope), the larger axis.
  VAR(KV2, texel) = UNI(csTexel).xy;
  VAR(KF, sx) = min(abs(csDepth(uv + KV2(texel.x, 0.0)) - z), abs(csDepth(uv - KV2(texel.x, 0.0)) - z));
  VAR(KF, sy) = min(abs(csDepth(uv + KV2(0.0, texel.y)) - z), abs(csDepth(uv - KV2(0.0, texel.y)) - z));
  VAR(KF, slope) = max(sx, sy);
  VAR(KV4, len) = UNI(csLength);
  return KV4(csMarch(p, UNI(csLight0), len.x, jitter, slope), csMarch(p, UNI(csLight1), len.y, jitter, slope), csMarch(p, UNI(csLight2), len.z, jitter, slope), csMarch(p, UNI(csLight3), len.w, jitter, slope));
}
`);
