/**
 * Colour grading (ADR 0722), renderer-neutral: the grade the finish pass applies to the exposed, scene-referred image
 * before tone mapping, written once in KSL (ADR 0250; WGSL, GLSL and the JavaScript the tests run), and the white
 * balance's coefficients worked out on the CPU. As HDRP and Unreal grade, it runs after exposure, where 0.18 is mid grey
 * whatever the scene's light level:
 *
 * 1. brightness: a gain in stops (HDRP's post-exposure), `2^brightness`;
 * 2. white balance: a von Kries scaling in LMS space toward a white point moved by temperature and tint (HDRP's and
 *    Unity's `ColorBalanceToLMSCoeffs`, the same CIE xy offsets and matrices);
 * 3. contrast: in log2 space around mid grey (0.18), so mid grey stays put and contrast is a slope in stops, not a gain;
 * 4. hue rotation, then saturation around Rec. 709 luminance.
 *
 * All settings 0 leave the colour unchanged.
 */
import { shaderSource } from "./shaderSource/shaderSource";

/** Mid grey of an exposed, scene-referred image: the pivot of contrast. */
export const MID_GREY = 0.18;

/**
 * `colorGrade(c, grade, balance)`: an exposed linear colour `c` graded by `grade` (brightness in stops, contrast -1 to 1,
 * saturation -1 to 1, hue in radians) and white-balanced by `balance` (`whiteBalanceCoefficients`).
 */
export const COLOR_GRADE = shaderSource(/* KSL */ `
// Linear Rec. 709 to LMS and back (Unity's LIN_2_LMS_MAT and LMS_2_LIN_MAT), scaled per cone by balance.
FN(KV3, gradeWhiteBalance, KV3 c, KV3 balance) {
  VAR(KV3, lms) = KV3(dot(KV3(0.390405, 0.549941, 0.00892632), c), dot(KV3(0.0708416, 0.963172, 0.00135775), c), dot(KV3(0.0231082, 0.128021, 0.936245), c)) * balance;
  return KV3(dot(KV3(2.85847, -1.62879, -0.024891), lms), dot(KV3(-0.210182, 1.1582, 0.000324281), lms), dot(KV3(-0.041812, -0.118169, 1.06867), lms));
}

// Contrast as a slope in log2 space around mid grey: 0.18 stays, every stop above or below it becomes 1 + contrast stops.
FN(KV3, gradeContrast, KV3 c, KF contrast) {
  if (contrast == 0.0) { return c; }
  VAR(KV3, stops) = log2(max(c, KV3(1e-10)) * ${(1 / MID_GREY).toFixed(9)});
  return exp2(stops * max(1.0 + contrast, 0.0)) * ${MID_GREY.toFixed(2)};
}

FN(KV3, colorGrade, KV3 c0, KV4 grade, KV3 balance) {
  VAR(KV3, c) = max(gradeWhiteBalance(c0 * exp2(grade.x), balance), KV3(0.0));
  c = gradeContrast(c, grade.y);
  VAR(KV3, k) = KV3(0.57735);
  VAR(KF, ca) = cos(grade.w);
  c = c * ca + cross(k, c) * sin(grade.w) + k * dot(k, c) * (1.0 - ca);
  VAR(KF, luma) = dot(c, KV3(0.2126, 0.7152, 0.0722));
  return max(mix(KV3(luma), c, 1.0 + grade.z), KV3(0.0));
}
`);

/** CIE 1931 xy to LMS (the CAT02-like matrix Unity's white balance uses), at luminance 1. */
function xyToLms(x: number, y: number): [number, number, number] {
  const X = x / y;
  const Z = (1 - x - y) / y;
  return [0.7328 * X + 0.4296 - 0.1624 * Z, -0.7036 * X + 1.6975 + 0.0061 * Z, 0.003 * X + 0.0136 + 0.9834 * Z];
}

/** D65's LMS (Unity's reference white). */
const D65_LMS = [0.949237, 1.03542, 1.08728] as const;

/**
 * The white balance's per-cone scale (L, M, S) for `temperature` and `tint` (-100 to 100; 0, 0 is 1, 1, 1), as Unity's
 * `ColorUtils.ColorBalanceToLMSCoeffs`: the white point moves along the daylight locus from D65 (temperature) and across it
 * (tint), and the image is scaled from that white to D65. A positive temperature warms the image (the white it corrects
 * from is bluer), a positive tint makes it more magenta. Non-finite values read as 0; both are clamped to -100..100.
 */
export function whiteBalanceCoefficients(temperature: number, tint: number): [number, number, number] {
  const clamp = (v: number) => (Number.isFinite(v) ? Math.min(100, Math.max(-100, v)) : 0);
  const t1 = clamp(temperature) / 65;
  const t2 = clamp(tint) / 65;
  const x = 0.31271 - t1 * (t1 < 0 ? 0.1 : 0.05);
  const y = 2.87 * x - 3 * x * x - 0.27509507 + t2 * 0.05;
  const w = xyToLms(x, y);
  return [D65_LMS[0] / w[0], D65_LMS[1] / w[1], D65_LMS[2] / w[2]];
}
