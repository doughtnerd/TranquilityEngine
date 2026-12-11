/**
 * The atmosphere's multiple scattering (ADR 0727), as Hillaire's *A Scalable and Production Ready Sky and Atmosphere
 * Rendering Technique* (2020) and Unreal's sky atmosphere compute it: a small table Ψms(height, cos sun zenith) of the
 * light scattered two or more times, per unit of sun illuminance and per unit of scattering coefficient. The sky shader
 * adds σs(h) · Ψms · E_sun at each sample of a view ray, on top of the single scattering it integrates itself.
 *
 * For each texel: the second-order light L2 arriving at the point from every direction (64 directions, of which 32 are
 * marched and the other 32 mirror them; each a march to the top of the atmosphere or the ground, the sun's light
 * scattered once by isotropic phase, plus the ground's Lambertian bounce), and the fraction f_ms of light the
 * surrounding air scatters back to it; the infinite series of higher orders is L2 / (1 − f_ms). Made on the CPU (some
 * tens of milliseconds) when the air changes, uploaded as a texture; the lightmap bake samples the same table in
 * JavaScript (`sampleMultipleScattering`).
 *
 * Pure maths, no renderer: the medium is `skyMath.ts`'s (Rayleigh, Mie and ozone, `atmosphereMedium`).
 */
import type { SkySettings } from "./skyFormat";
import { ATMOSPHERE, atmosphereMedium, ozoneDensity, type AtmosphereMedium } from "./skyMath";

/** Texels along each side of the table: u is the sun's cos zenith (−1..1), v the height (0..top of the atmosphere). */
export const MULTIPLE_SCATTERING_SIZE = 32;

/** The table: `size`² RGBA texels (alpha 1), row j at height (j + ½)/size of the atmosphere, column i at cos zenith 2(i + ½)/size − 1. */
export interface MultipleScatteringTable {
  readonly size: number;
  readonly data: Float32Array;
}

const RE = ATMOSPHERE.earthRadius;
const RA = ATMOSPHERE.atmosphereRadius;
const TOP = RA - RE;
/** Directions over the half sphere z ≥ 0: the sun and the point lie in the xy plane, so the light from a direction and from its mirror in z is the same, and these stand for 64 over the whole sphere. */
const DIRECTIONS = 32;
const STEPS = 20;
/** The sun's transmittance table the computation reads (height × cos zenith). */
const T_HEIGHTS = 64;
const T_MUS = 256;
const T_STEPS = 64;

/** Distance along a ray from radius `r` at cos zenith `mu` to the sphere of radius `R`, or −1 when it misses (or lies behind). */
function toSphere(r: number, mu: number, R: number): number {
  const b = r * mu;
  const d = b * b - (r * r - R * R);
  if (d < 0) return -1;
  const s = Math.sqrt(d);
  const far = -b + s;
  const near = -b - s;
  return near > 0 ? near : far > 0 ? far : -1;
}

/** Extinction (per metre, per channel) and scattering at `h` metres, into `ext` and the returned scattering. */
function medium(air: AtmosphereMedium, h: number, ext: number[], scat: number[]): void {
  const A = ATMOSPHERE;
  const r = Math.exp(-Math.max(h, 0) / A.rayleighHeight);
  const m = Math.exp(-Math.max(h, 0) / A.mieHeight) * A.mie * air.mie;
  const o = ozoneDensity(h) * air.ozone;
  for (let c = 0; c < 3; c++) {
    const sr = A.rayleigh[c]! * air.rayleigh * r;
    scat[c] = sr + m;
    ext[c] = sr + m * A.mieExtinction + A.ozone[c]! * o;
  }
}

/** The sun's transmittance from each height to the top of the atmosphere at each cos zenith (0 where the planet blocks it). */
function transmittanceTable(air: AtmosphereMedium): Float32Array {
  const out = new Float32Array(T_HEIGHTS * T_MUS * 3);
  const ext = [0, 0, 0], scat = [0, 0, 0];
  for (let j = 0; j < T_HEIGHTS; j++) {
    const h = (j / (T_HEIGHTS - 1)) * TOP;
    const r = RE + h;
    for (let i = 0; i < T_MUS; i++) {
      const mu = (i / (T_MUS - 1)) * 2 - 1;
      const o = (j * T_MUS + i) * 3;
      if (toSphere(r, mu, RE) > 0) continue; // the planet is in the way: 0
      const len = Math.max(toSphere(r, mu, RA), 0);
      const od = [0, 0, 0];
      for (let k = 0; k < T_STEPS; k++) {
        // Quadratic spacing: most samples in the dense air near the start.
        const a = k / T_STEPS, b = (k + 1) / T_STEPS;
        const t = len * (a * a + b * b) * 0.5;
        const dt = len * (b * b - a * a);
        const hk = Math.sqrt(r * r + t * t + 2 * r * mu * t) - RE;
        medium(air, hk, ext, scat);
        for (let c = 0; c < 3; c++) od[c] += ext[c]! * dt;
      }
      for (let c = 0; c < 3; c++) out[o + c] = Math.exp(-od[c]!);
    }
  }
  return out;
}

/** The sun's transmittance at radius `r`, cos zenith `mu`, read bilinearly from `table` into `out`. */
function sunTransmittance(table: Float32Array, r: number, mu: number, out: number[]): void {
  const x = Math.min(Math.max((mu + 1) / 2, 0), 1) * (T_MUS - 1);
  const y = Math.min(Math.max((r - RE) / TOP, 0), 1) * (T_HEIGHTS - 1);
  const i = Math.min(Math.floor(x), T_MUS - 2), j = Math.min(Math.floor(y), T_HEIGHTS - 2);
  const fx = x - i, fy = y - j;
  for (let c = 0; c < 3; c++) {
    const a = table[(j * T_MUS + i) * 3 + c]!, b = table[(j * T_MUS + i + 1) * 3 + c]!;
    const d = table[((j + 1) * T_MUS + i) * 3 + c]!, e = table[((j + 1) * T_MUS + i + 1) * 3 + c]!;
    out[c] = (a + (b - a) * fx) * (1 - fy) + (d + (e - d) * fx) * fy;
  }
}

/** Unit directions spread evenly over the half sphere z ≥ 0 (a Fibonacci lattice about the z axis). */
const SPHERE: readonly (readonly [number, number, number])[] = Array.from({ length: DIRECTIONS }, (_, k) => {
  const z = (k + 0.5) / DIRECTIONS;
  const s = Math.sqrt(1 - z * z);
  const phi = k * Math.PI * (3 - Math.sqrt(5));
  return [Math.cos(phi) * s, Math.sin(phi) * s, z] as const;
});

const cache = new Map<string, MultipleScatteringTable>();

/** Ψms for an atmosphere's air (see the module comment). Tables are kept for the last few media asked for. */
export function multipleScatteringTable(air: AtmosphereMedium): MultipleScatteringTable {
  const key = [air.rayleigh, air.mie, air.ozone, ...air.groundAlbedo].join(",");
  const known = cache.get(key);
  if (known) return known;
  const size = MULTIPLE_SCATTERING_SIZE;
  const data = new Float32Array(size * size * 4);
  const trans = transmittanceTable(air);
  const ext = [0, 0, 0], scat = [0, 0, 0], ts = [0, 0, 0];
  const iso = 1 / (4 * Math.PI);
  // Along each ray the air, and so each step's weight and position, depends on the height and the direction only: they
  // are worked out once per height, and the sun (the one thing the cos zenith changes) is looked up per texel.
  const per = DIRECTIONS * STEPS;
  const weight = new Float32Array(per * 3); // view transmittance × the step's scattered fraction, per channel
  const point = new Float32Array(per * 4); // the step's position (x, y, z) and radius
  const groundAt = new Float32Array(DIRECTIONS * 4); // where a ray meets the ground (x, y, z, radius), radius 0 if not
  const groundSeen = new Float32Array(DIRECTIONS * 3); // the view transmittance to it × albedo / π
  for (let j = 0; j < size; j++) {
    const r0 = RE + Math.max(((j + 0.5) / size) * TOP, 1);
    const F = [0, 0, 0];
    for (let d = 0; d < DIRECTIONS; d++) {
      const [dx, dy, dz] = SPHERE[d]!;
      const ground = toSphere(r0, dy, RE);
      const len = ground > 0 ? ground : Math.max(toSphere(r0, dy, RA), 0);
      const dt = len / STEPS;
      const tv = [1, 1, 1];
      for (let k = 0; k < STEPS; k++) {
        const tm = (k + 0.5) * dt;
        const px = dx * tm, py = r0 + dy * tm, pz = dz * tm;
        const r = Math.sqrt(px * px + py * py + pz * pz);
        const o = d * STEPS + k;
        point[o * 4] = px;
        point[o * 4 + 1] = py;
        point[o * 4 + 2] = pz;
        point[o * 4 + 3] = r;
        medium(air, r - RE, ext, scat);
        for (let c = 0; c < 3; c++) {
          // Each step integrated exactly for constant air (Hillaire's energy-conserving form).
          const e = Math.max(ext[c]!, 1e-12);
          const through = Math.exp(-e * dt);
          const part = (scat[c]! * (1 - through)) / e;
          weight[o * 3 + c] = tv[c]! * part;
          F[c] += (tv[c]! * part) / DIRECTIONS;
          tv[c] *= through;
        }
      }
      groundAt[d * 4 + 3] = 0;
      if (ground > 0) {
        const gx = dx * len, gy = r0 + dy * len, gz = dz * len;
        groundAt[d * 4] = gx;
        groundAt[d * 4 + 1] = gy;
        groundAt[d * 4 + 2] = gz;
        groundAt[d * 4 + 3] = Math.sqrt(gx * gx + gy * gy + gz * gz);
        for (let c = 0; c < 3; c++) groundSeen[d * 3 + c] = (tv[c]! * air.groundAlbedo[c]!) / Math.PI;
      }
    }
    for (let i = 0; i < size; i++) {
      const muS = ((i + 0.5) / size) * 2 - 1;
      // The point at (0, r0, 0); the sun in the xy plane.
      const sx = Math.sqrt(Math.max(1 - muS * muS, 0)), sy = muS;
      const L2 = [0, 0, 0];
      for (let o = 0; o < per; o++) {
        const r = point[o * 4 + 3]!;
        sunTransmittance(trans, r, (point[o * 4]! * sx + point[o * 4 + 1]! * sy) / r, ts);
        for (let c = 0; c < 3; c++) L2[c] += weight[o * 3 + c]! * ts[c]!;
      }
      for (let c = 0; c < 3; c++) L2[c] *= iso;
      for (let d = 0; d < DIRECTIONS; d++) {
        // The ground's Lambertian bounce of the sun's light.
        const gr = groundAt[d * 4 + 3]!;
        if (gr === 0) continue;
        const cosSun = (groundAt[d * 4]! * sx + groundAt[d * 4 + 1]! * sy) / gr;
        if (cosSun <= 0) continue;
        sunTransmittance(trans, gr, cosSun, ts);
        for (let c = 0; c < 3; c++) L2[c] += groundSeen[d * 3 + c]! * ts[c]! * cosSun;
      }
      const o = (j * size + i) * 4;
      // ∫ over the sphere with the isotropic phase: the mean over directions (4π · 1/4π); then every higher order.
      for (let c = 0; c < 3; c++) data[o + c] = L2[c]! / DIRECTIONS / (1 - Math.min(F[c]!, 0.999));
      data[o + 3] = 1;
    }
  }
  const table = { size, data };
  if (cache.size >= 4) cache.delete(cache.keys().next().value!);
  cache.set(key, table);
  return table;
}

/** The table read at (u, v), bilinearly with clamped edges, as the GPU's sampler reads it: RGBA. */
export function sampleMultipleScattering(table: MultipleScatteringTable, u: number, v: number): number[] {
  const n = table.size, d = table.data;
  const x = Math.min(Math.max(u * n - 0.5, 0), n - 1), y = Math.min(Math.max(v * n - 0.5, 0), n - 1);
  const i = Math.min(Math.floor(x), n - 2), j = Math.min(Math.floor(y), n - 2);
  const fx = x - i, fy = y - j;
  const out = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const a = d[(j * n + i) * 4 + c]!, b = d[(j * n + i + 1) * 4 + c]!;
    const e = d[((j + 1) * n + i) * 4 + c]!, g = d[((j + 1) * n + i + 1) * 4 + c]!;
    out[c] = (a + (b - a) * fx) * (1 - fy) + (e + (g - e) * fx) * fy;
  }
  return out;
}

/** The table a sky's atmosphere integral reads (ADR 0727): an atmosphere sky in physical units has one; null otherwise. */
export function skyMultipleScattering(sky: SkySettings): MultipleScatteringTable | null {
  const air = atmosphereMedium(sky);
  return sky.mode === "atmosphere" && air.multipleScattering > 0 ? multipleScatteringTable(air) : null;
}
