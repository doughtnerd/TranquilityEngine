// The types of picture.mjs's measure, for the TypeScript that imports it (tests/e2e/render-core-lists.spec.ts).

/** A decoded image: 8 bits a channel, the first three channels colour. */
export interface DecodedImage {
  width: number;
  height: number;
  channels: number;
  data: ArrayLike<number>;
}

/** The mean absolute error in levels over the colour channels, and the share of pixels over `PICTURE_LEVELS` in some channel. */
export function compareImages(a: DecodedImage, b: DecodedImage): { mae: number; share: number; pixels: number };

/** Whether an image is one flat colour. */
export function isBlank(image: DecodedImage): boolean;

export const PICTURE_LEVELS: number;
