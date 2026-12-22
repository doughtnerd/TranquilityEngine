/**
 * The browser's image decoding, faked for tests of what averages images (`textureMeans.ts`): `createImageBitmap` and a
 * 2D `OffscreenCanvas`, installed as globals for a test and counted. A fake image file's bytes are its RGBA8 texels: a
 * canvas an image was drawn to reads back those texels, repeated over its size. Bytes that aren't whole texels (or
 * none) don't decode.
 */
import { vi } from "vitest";

export interface FakeImages {
  /** How many images were decoded (`createImageBitmap` calls that gave an image). */
  decodes: number;
  /** Every decode asked for, failed ones too. */
  attempts: number;
  /** The size each image was drawn at. */
  readonly draws: (readonly [number, number])[];
}

interface FakeBitmap {
  readonly texels: Uint8Array;
  close(): void;
}

/** Install the fakes (until `vi.unstubAllGlobals()`); returns their counts. */
export function fakeImages(): FakeImages {
  const seen: FakeImages = { decodes: 0, attempts: 0, draws: [] };
  vi.stubGlobal("createImageBitmap", async (blob: Blob): Promise<FakeBitmap> => {
    seen.attempts++;
    const texels = new Uint8Array(await blob.arrayBuffer());
    if (texels.length === 0 || texels.length % 4 !== 0) throw new Error("The source image could not be decoded.");
    seen.decodes++;
    return { texels, close() {} };
  });
  vi.stubGlobal(
    "OffscreenCanvas",
    class {
      private drawn: Uint8Array | null = null;
      constructor(
        private readonly width: number,
        private readonly height: number,
      ) {}
      getContext(kind: string): unknown {
        if (kind !== "2d") return null;
        return {
          drawImage: (image: FakeBitmap, _x: number, _y: number, w: number, h: number) => {
            seen.draws.push([w, h]);
            this.drawn = image.texels;
          },
          getImageData: (_x: number, _y: number, w: number, h: number) => {
            const data = new Uint8ClampedArray(w * h * 4);
            const from = this.drawn;
            if (from) for (let i = 0; i < data.length; i++) data[i] = from[i % from.length]!;
            return { data, width: w, height: h };
          },
        };
      }
    },
  );
  return seen;
}

let files = 0;

/**
 * A fake image file of `texels` (RGBA8) as a URL an asset source can serve. Each call gives another URL, as another
 * project or session serves the same file.
 */
export function imageUrl(texels: readonly number[]): string {
  return `data:image/png;n=${++files};base64,${btoa(String.fromCharCode(...texels))}`;
}
