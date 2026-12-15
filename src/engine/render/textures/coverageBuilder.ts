/**
 * Coverage-preserving mips off the main thread (ADR 0760 §1): an encoded image (a Blob) or a decoded one (an
 * ImageBitmap) is decoded to RGBA8, its transparent texels given their neighbours' colour (`dilateTransparent`,
 * ADR 0766 §1, so neither the mips nor bilinear filtering blend in the colour under the alpha) and handed to
 * `coverageMips` (without a cutoff, a blended surface's, only filtered), in a module Worker (`coverageWorker.ts`) where the
 * platform has Workers and OffscreenCanvas, else on the calling thread (a canvas decodes it there).
 *
 * Decoding asks for the image's own bytes: no premultiplied alpha and no colour-space conversion
 * (`createImageBitmap`'s `premultiplyAlpha: "none"`, `colorSpaceConversion: "none"`). The 2D canvas that reads the
 * pixels back may still store them premultiplied, which rounds the colour of nearly transparent texels; the alpha,
 * which is what the levels keep, is exact.
 *
 * `flipY` flips the rows of level 0 before the levels are built (the coverage doesn't depend on it), so the levels go
 * to the GPU as they come, bottom row first as a texture loaded with `invertY` has it.
 *
 * Without `createImageBitmap` (Node, Vitest) nothing can decode: the promise rejects and the caller loads the image as
 * an ordinary texture. Not public API (ADR 0010).
 */
import { coverageMips, type CoverageLevel } from "./coverageMips";
import { dilateTransparent } from "./dilate";

/** What the levels are built from: an encoded image, or one already decoded. */
export type CoverageSource = Blob | ImageBitmap;

/** A request to build one image's levels. */
interface CoverageRequest {
  readonly id: number;
  readonly source: CoverageSource;
  readonly cutoff: number | null;
  readonly flipY: boolean;
}

/** The levels, or why they couldn't be built. */
type CoverageReply = { readonly id: number; readonly levels: CoverageLevel[] } | { readonly id: number; readonly error: string };

/** One end of a message channel: a Worker, or the worker's own scope. */
export interface CoveragePort {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  addEventListener(type: "message", listener: (event: MessageEvent) => void): void;
  addEventListener(type: "error" | "messageerror", listener: (event: Event) => void): void;
}

const BITMAP_OPTIONS: ImageBitmapOptions = { premultiplyAlpha: "none", colorSpaceConversion: "none" };

/** A 2D context to read `width` × `height` pixels back through: an OffscreenCanvas's, else a document canvas's. */
function readbackContext(width: number, height: number): OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D {
  const settings: CanvasRenderingContext2DSettings = { willReadFrequently: true };
  if (typeof OffscreenCanvas !== "undefined") {
    const ctx = new OffscreenCanvas(width, height).getContext("2d", settings);
    if (ctx) return ctx;
  }
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", settings);
    if (ctx) return ctx;
  }
  throw new Error("no canvas to decode the image with");
}

/** Flip the rows of an RGBA8 image in place. */
function flipRows(data: Uint8Array, width: number, height: number): void {
  const row = width * 4;
  const tmp = new Uint8Array(row);
  for (let top = 0, bottom = height - 1; top < bottom; top++, bottom--) {
    tmp.set(data.subarray(top * row, top * row + row));
    data.copyWithin(top * row, bottom * row, bottom * row + row);
    data.set(tmp, bottom * row);
  }
}

/** A source decoded to RGBA8 (straight alpha, the image's own colour values), rows top to bottom. */
async function decode(source: CoverageSource): Promise<{ width: number; height: number; data: Uint8Array }> {
  if (typeof createImageBitmap === "undefined") throw new Error("this platform can't decode images (no createImageBitmap)");
  const bitmap = source instanceof Blob ? await createImageBitmap(source, BITMAP_OPTIONS) : source;
  try {
    const { width, height } = bitmap;
    if (!width || !height) throw new Error("the image is empty");
    const ctx = readbackContext(width, height);
    ctx.drawImage(bitmap, 0, 0);
    const pixels = ctx.getImageData(0, 0, width, height).data;
    return { width, height, data: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength) };
  } finally {
    bitmap.close();
  }
}

/** Decode a source, dilate its colour into its transparent texels and build its levels, here. */
async function build(source: CoverageSource, cutoff: number | null, flipY: boolean): Promise<CoverageLevel[]> {
  const image = await decode(source);
  if (flipY) flipRows(image.data, image.width, image.height);
  dilateTransparent(image.width, image.height, image.data);
  return coverageMips(image.width, image.height, image.data, cutoff);
}

/** Every level's buffer, once each. */
const transferList = (levels: CoverageLevel[]): Transferable[] => [...new Set(levels.map((l) => l.data.buffer))] as Transferable[];

/** The worker's side: answers every request on `port`. */
export function serveCoverage(port: CoveragePort): void {
  port.addEventListener("message", (event) => {
    const r = event.data as CoverageRequest;
    build(r.source, r.cutoff, r.flipY).then(
      (levels) => port.postMessage({ id: r.id, levels } satisfies CoverageReply, transferList(levels)),
      (err: unknown) => port.postMessage({ id: r.id, error: (err as Error)?.message ?? String(err) } satisfies CoverageReply),
    );
  });
}

/** The caller's side of one worker: requests by id, every waiting one rejected when the worker itself fails. */
class CoverageWorker {
  private nextId = 1;
  private readonly waiting = new Map<number, { resolve: (levels: CoverageLevel[]) => void; reject: (err: Error) => void }>();
  failed = false;

  constructor(private readonly port: CoveragePort & { terminate?(): void }) {
    port.addEventListener("message", (event) => {
      const reply = event.data as CoverageReply;
      const w = this.waiting.get(reply.id);
      if (!w) return;
      this.waiting.delete(reply.id);
      if ("error" in reply) w.reject(new Error(reply.error));
      else w.resolve(reply.levels);
    });
    const fail = (event: Event) => {
      this.failed = true;
      port.terminate?.();
      const message = (event as Event & { message?: unknown }).message;
      const err = new Error(`the coverage mip worker failed${typeof message === "string" && message ? `: ${message}` : ""}`);
      const all = [...this.waiting.values()];
      this.waiting.clear();
      for (const w of all) w.reject(err);
    };
    port.addEventListener("error", fail);
    port.addEventListener("messageerror", fail);
  }

  levels(source: CoverageSource, cutoff: number | null, flipY: boolean): Promise<CoverageLevel[]> {
    return new Promise((resolve, reject) => {
      const id = this.nextId++;
      this.waiting.set(id, { resolve, reject });
      this.port.postMessage({ id, source, cutoff, flipY } satisfies CoverageRequest, source instanceof Blob ? [] : [source]);
    });
  }
}

let shared: CoverageWorker | null = null;

/** The shared worker, started on first use and again after it fails; null where there are no module Workers or OffscreenCanvas. */
function worker(): CoverageWorker | null {
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return null;
  if (!shared || shared.failed) shared = new CoverageWorker(new Worker(new URL("./coverageWorker.ts", import.meta.url), { type: "module" }));
  return shared;
}

/**
 * The coverage-preserving levels of an image (ADR 0760 §1) at `cutoff` (null: filtered only, for a blended surface),
 * its transparent texels dilated (ADR 0766 §1), level 0 first, rows bottom to top when `flipY`. Built in the shared
 * worker where there is one, else here. Rejects when the image can't be decoded.
 */
export function coverageLevels(source: CoverageSource, cutoff: number | null, flipY: boolean): Promise<CoverageLevel[]> {
  const w = worker();
  return w ? w.levels(source, cutoff, flipY) : build(source, cutoff, flipY);
}

/** An image file's bytes, read from its URL, for `coverageLevels`. */
export async function imageBlob(url: string): Promise<Blob> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`couldn't read ${url} (${response.status})`);
  return response.blob();
}

/** An image the page already holds (an `<img>`, a canvas, a bitmap) decoded for `coverageLevels`, here. */
export async function bitmapOf(image: ImageBitmapSource): Promise<ImageBitmap> {
  if (typeof createImageBitmap === "undefined") throw new Error("this platform can't decode images (no createImageBitmap)");
  return createImageBitmap(image, BITMAP_OPTIONS);
}
