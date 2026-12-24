/**
 * ADR 0821 (gap 12): what converts this backend's shader code, as the tag of the code kept between runs
 * (`shaderCodeStore.ts`): Babylon's version and the first twelve hex digits of the SHA-256 of our patch to it
 * (`patches/@babylonjs+core+<version>.patch`). Kept code is keyed by every input of the conversion; the tag stands for
 * the conversion itself, so a new Babylon or a changed patch drops what the old one made.
 *
 * `tests/shaderConversion.test.ts` works both out again and fails with the value to put here when either changed.
 */
export const SHADER_CONVERSION = "9.32.0+af7af11e4cdf";
