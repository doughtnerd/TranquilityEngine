/**
 * IES photometric profiles (ADR 0688): an `.ies` file (IESNA LM-63, the 1986, 1991, 1995 and 2002 editions) read
 * into a renderer-neutral profile, and the samples a renderer uploads from it. No renderer code: the Babylon backend
 * turns `iesSpotRow` into a spot light's profile texture.
 *
 * A profile is a grid of candela values over vertical angles (0° along the luminaire's axis, which for the usual type
 * C photometry points down, out of the fixture: the way a Light shines) and horizontal angles around that axis. The
 * horizontal angles end at 0 (the same all round), 90 (quadrant symmetry), 180 (mirrored across a plane) or 360.
 */

/** A parsed `.ies` profile. Candela values already carry the file's candela multiplier and ballast factors. */
export interface IesProfile {
  /** The edition line (`IESNA:LM-63-2002`), or "" for a 1986 file, which has none. */
  readonly version: string;
  /** Photometric type: 1 = C (the common one, vertical angle from the downward axis), 2 = B, 3 = A. */
  readonly photometricType: number;
  /** Lumens per lamp, or -1 for absolute photometry (LED fixtures). */
  readonly lumens: number;
  /** Vertical angles in degrees, ascending. */
  readonly verticalAngles: readonly number[];
  /** Horizontal angles in degrees, ascending. */
  readonly horizontalAngles: readonly number[];
  /** Candela per (horizontal, vertical) pair: `candela[h * verticalAngles.length + v]`. */
  readonly candela: Float32Array;
  /** The highest candela value: a light set in candela (ADR 0686) is this bright along its brightest direction. */
  readonly maxCandela: number;
  /** What was read but ignored or repaired (a TILT file, a short candela table), one line each. */
  readonly problems: readonly string[];
}

/** The number of samples in `iesSpotRow`'s output by default: one per degree, as Babylon's IES loader makes. */
export const IES_SPOT_SAMPLES = 180;

/**
 * Parse an `.ies` file. Throws when it has no TILT line or too few numbers to make a profile; recoverable problems
 * (an unsupported TILT file, a table that isn't ascending) go in `problems`.
 */
export function parseIes(text: string, where = "IES profile"): IesProfile {
  const problems: string[] = [];
  const lines = text.replace(/^﻿/, "").split(/\r\n|\r|\n/);
  const version = /^\s*IESNA/i.test(lines[0] ?? "") ? lines[0].trim() : "";
  const tiltLine = lines.findIndex((l) => /^\s*TILT\s*=/i.test(l));
  if (tiltLine < 0) throw new Error(`${where}: no TILT= line, so this isn't an IES (LM-63) file.`);
  const tilt = lines[tiltLine].replace(/^\s*TILT\s*=\s*/i, "").trim().toUpperCase();
  const numbers: number[] = [];
  for (let i = tiltLine + 1; i < lines.length; i++) {
    for (const token of lines[i].split(/[\s,]+/)) {
      if (!token) continue;
      const n = Number(token);
      if (!Number.isFinite(n)) throw new Error(`${where}: line ${i + 1}: "${token}" isn't a number.`);
      numbers.push(n);
    }
  }
  let at = 0;
  const take = (count: number, what: string): number[] => {
    if (at + count > numbers.length) throw new Error(`${where}: the file ends before its ${what}.`);
    const out = numbers.slice(at, at + count);
    at += count;
    return out;
  };
  if (tilt === "INCLUDE") {
    // Lamp-to-luminaire geometry, then pairs of angles and multipliers: tilt only matters for lamps that change
    // output when tilted (some metal halide lamps), so it is read past and ignored.
    take(1, "TILT geometry");
    const [pairs] = take(1, "TILT pair count");
    take(Math.max(0, Math.round(pairs)) * 2, "TILT table");
    problems.push(`${where}: the TILT table is ignored (the light is drawn untilted).`);
  } else if (tilt !== "NONE") problems.push(`${where}: TILT=${tilt} names a separate file, which isn't read (the light is drawn untilted).`);
  const [, lumens, multiplier, vCount, hCount, photometricType] = take(10, "header");
  const [ballast, ballastLamp] = take(3, "ballast and wattage line");
  const nv = Math.round(vCount), nh = Math.round(hCount);
  if (nv < 1 || nh < 1) throw new Error(`${where}: it has ${nv} vertical and ${nh} horizontal angles; it needs at least one of each.`);
  const verticalAngles = take(nv, "vertical angles");
  const horizontalAngles = take(nh, "horizontal angles");
  const remaining = numbers.length - at;
  if (remaining < nv * nh) problems.push(`${where}: the candela table has ${remaining} of its ${nv * nh} values; the rest are 0.`);
  for (const [name, list] of [["vertical", verticalAngles], ["horizontal", horizontalAngles]] as const) {
    for (let i = 1; i < list.length; i++) {
      if (list[i] < list[i - 1]) {
        problems.push(`${where}: the ${name} angles aren't in ascending order; the profile may look wrong.`);
        break;
      }
    }
  }
  // LM-63: candela = value × multiplier × ballast factor, × the ballast-lamp factor in 1986 and 1991 files (later
  // editions reserve that number).
  const scale = (multiplier || 1) * (ballast || 1) * (version === "" || /91\b/.test(version) ? ballastLamp || 1 : 1);
  const candela = new Float32Array(nv * nh);
  let maxCandela = 0;
  for (let i = 0; i < candela.length && at + i < numbers.length; i++) {
    const value = Math.max(0, numbers[at + i] * scale);
    candela[i] = value;
    if (value > maxCandela) maxCandela = value;
  }
  if (Math.round(photometricType) !== 1) problems.push(`${where}: photometric type ${photometricType === 2 ? "B" : "A"} is drawn as type C.`);
  return { version, photometricType: Math.round(photometricType), lumens, verticalAngles, horizontalAngles, candela, maxCandela, problems };
}

/** The index of the last angle at or below `a` in an ascending list, and how far `a` is toward the next (0 to 1). */
function bracket(list: readonly number[], a: number): [number, number] {
  const n = list.length;
  if (n === 1 || a <= list[0]) return [0, 0];
  if (a >= list[n - 1]) return [n - 1, 0];
  let i = 0;
  while (i < n - 2 && list[i + 1] <= a) i++;
  const span = list[i + 1] - list[i];
  return [i, span > 0 ? (a - list[i]) / span : 0];
}

/** A horizontal angle folded into the range the file covers, by its symmetry (last angle 0, 90, 180 or 360). */
function foldHorizontal(profile: IesProfile, h: number): number {
  const angles = profile.horizontalAngles;
  const last = angles[angles.length - 1];
  let a = ((h % 360) + 360) % 360;
  if (angles.length === 1 || last <= 0) return 0;
  if (last <= 90) {
    if (a > 180) a = 360 - a;
    if (a > 90) a = 180 - a;
  } else if (last <= 180) {
    if (a > 180) a = 360 - a;
  }
  return a;
}

/** The candela toward a vertical and horizontal angle (degrees), interpolated bilinearly; 0 outside the vertical range. */
export function sampleIes(profile: IesProfile, vertical: number, horizontal: number): number {
  const v = profile.verticalAngles;
  if (vertical < v[0] - 1e-6 || vertical > v[v.length - 1] + 1e-6) return 0;
  const [vi, vt] = bracket(v, vertical);
  const [hi, ht] = bracket(profile.horizontalAngles, foldHorizontal(profile, horizontal));
  const nv = v.length, nh = profile.horizontalAngles.length;
  const c = profile.candela;
  const at = (h: number, i: number) => c[Math.min(h, nh - 1) * nv + Math.min(i, nv - 1)];
  const a = at(hi, vi) + (at(hi, vi + 1) - at(hi, vi)) * vt;
  const b = at(hi + 1, vi) + (at(hi + 1, vi + 1) - at(hi + 1, vi)) * vt;
  return a + (b - a) * ht;
}

/**
 * A spot light's profile: relative intensity (0 to 1, 1 the brightest) from its axis (sample 0) out to straight back
 * (the last), averaged around the axis, one sample per `180 / samples` degrees at the sample's centre. Writes into
 * `out` when given (its length is the sample count).
 */
export function iesSpotRow(profile: IesProfile, out: Float32Array = new Float32Array(IES_SPOT_SAMPLES)): Float32Array {
  const n = out.length;
  const around = profile.horizontalAngles.length > 1 ? 16 : 1;
  let max = 0;
  for (let i = 0; i < n; i++) {
    const vertical = ((i + 0.5) * 180) / n;
    let sum = 0;
    for (let k = 0; k < around; k++) sum += sampleIes(profile, vertical, (k * 360) / around);
    out[i] = sum / around;
    if (out[i] > max) max = out[i];
  }
  if (max > 0) for (let i = 0; i < n; i++) out[i] /= max;
  return out;
}
