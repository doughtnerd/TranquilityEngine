// The Node exporter's image means (ADR 0821 gap 15), on real images made with sharp and a project folder on disk.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import sharp, { type Sharp } from "sharp";
import { afterEach, describe, expect, it } from "vitest";
import { srgbToLinear } from "../engine/core/colorSpace";
import { encodeTextureMean, keptTextureMeanFile } from "../engine/render/gi/textureMeanFile";
import { textureMeanKey } from "../engine/render/gi/textureMeans";
import { nodeImageMean, sharpImageMean } from "./textureMeansNode";

const flat = (r: number, g: number, b: number, alpha = 1, width = 64, height = 32) => sharp({ create: { width, height, channels: 4, background: { r, g, b, alpha } } });
const png = async (image: Sharp) => new Uint8Array(await image.png().toBuffer());

const made: string[] = [];
afterEach(async () => {
  for (const dir of made.splice(0)) await rm(dir, { recursive: true, force: true });
});

describe("the Node exporter's image means (ADR 0821 gap 15)", () => {
  it("averages an image in linear light with its alpha, as the engine does", async () => {
    const red = (await sharpImageMean(await png(flat(200, 40, 40))))!;
    expect(red[0]).toBeCloseTo(srgbToLinear(200 / 255), 5);
    expect(red[1]).toBeCloseTo(srgbToLinear(40 / 255), 5);
    expect(red[2]).toBeCloseTo(srgbToLinear(40 / 255), 5);
    expect(red[3]).toBe(1);
    // Half red, half black: 0.5 in linear light (the mean of the sRGB bytes would decode to 0.214).
    const half = await png(flat(0, 0, 0, 1, 64, 64).composite([{ input: await flat(255, 0, 0, 1, 32, 64).png().toBuffer(), left: 0, top: 0 }]));
    const mean = (await sharpImageMean(half))!;
    expect(mean[0]).toBeCloseTo(0.5, 6);
    expect([mean[1], mean[2], mean[3]]).toEqual([0, 0, 1]);
    // An image larger than it is averaged at is shrunk first: still its colour.
    const large = (await sharpImageMean(await png(flat(200, 40, 40, 1, 2500, 20))))!;
    expect(large[0]).toBeCloseTo(srgbToLinear(200 / 255), 5);
    // A JPEG without alpha, and a grey image, come out as four channels too.
    const jpeg = (await sharpImageMean(new Uint8Array(await flat(128, 128, 128).removeAlpha().jpeg({ quality: 100 }).toBuffer())))!;
    for (let c = 0; c < 3; c++) expect(jpeg[c]).toBeCloseTo(srgbToLinear(128 / 255), 2);
    expect(jpeg[3]).toBe(1);
    const grey = (await sharpImageMean(await png(flat(128, 128, 128).removeAlpha().toColourspace("b-w"))))!;
    for (let c = 0; c < 3; c++) expect(grey[c]).toBeCloseTo(srgbToLinear(128 / 255), 2);
  });

  it("counts a clear texel as no colour, as a canvas does", async () => {
    // The clear half's white isn't counted.
    const half = await png(flat(255, 255, 255, 0, 16, 16).composite([{ input: await flat(255, 255, 255, 1, 8, 16).png().toBuffer(), left: 0, top: 0 }]));
    expect(Array.from((await sharpImageMean(half))!)).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(Array.from((await sharpImageMean(await png(flat(255, 255, 255, 0))))!)).toEqual([0, 0, 0, 0]);
  });

  it("has no mean for bytes that aren't an image", async () => {
    expect(await sharpImageMean(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it("uses the mean the editor kept for the image's bytes, and sharp's for an image it kept none for", async () => {
    const root = await mkdtemp(join(tmpdir(), "myco-means-"));
    made.push(root);
    const seen = await png(flat(200, 40, 40));
    const file = join(root, ".myco", keptTextureMeanFile(await textureMeanKey(seen)));
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, encodeTextureMean([0.25, 0.5, 0.75, 1]));
    const mean = nodeImageMean(root);
    expect(Array.from((await mean(seen))!)).toEqual([0.25, 0.5, 0.75, 1]);
    const unseen = await png(flat(40, 200, 40));
    expect((await mean(unseen))![1]).toBeCloseTo(srgbToLinear(200 / 255), 5);
    // A kept file that isn't a mean is a miss.
    await writeFile(join(root, ".myco", keptTextureMeanFile(await textureMeanKey(unseen))), new Uint8Array([1, 2, 3]));
    expect((await mean(unseen))![1]).toBeCloseTo(srgbToLinear(200 / 255), 5);
  });
});
