import { test } from "node:test";
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";
import { crc32, diffImage, encodePng } from "./png.mjs";

/** A PNG's chunks: `[{ type, data }]`, each chunk's CRC checked. */
function chunks(png) {
  assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const out = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    const data = png.subarray(at + 8, at + 8 + length);
    assert.equal(png.readUInt32BE(at + 8 + length), crc32(png.subarray(at + 4, at + 8 + length)), `${type}'s CRC`);
    out.push({ type, data });
    at += 12 + length;
  }
  return out;
}

test("crc32 is the standard check value", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test("a PNG holds IHDR (8-bit RGBA), the rows unfiltered in IDAT, and IEND", () => {
  const rgba = Uint8Array.from({ length: 3 * 2 * 4 }, (_, i) => i * 7);
  const c = chunks(encodePng(3, 2, rgba));
  assert.deepEqual(c.map((x) => x.type), ["IHDR", "IDAT", "IEND"]);
  const h = c[0].data;
  assert.deepEqual([h.readUInt32BE(0), h.readUInt32BE(4), h[8], h[9], h[10], h[11], h[12]], [3, 2, 8, 6, 0, 0, 0]);
  const raw = inflateSync(c[1].data);
  assert.equal(raw.length, 2 * (1 + 12));
  assert.equal(raw[0], 0);
  assert.equal(raw[13], 0);
  assert.deepEqual([...raw.subarray(1, 13)], [...rgba.subarray(0, 12)]);
  assert.deepEqual([...raw.subarray(14)], [...rgba.subarray(12)]);
  assert.throws(() => encodePng(2, 2, new Uint8Array(4)), /not 2 x 2/);
  assert.throws(() => encodePng(0, 1, new Uint8Array(0)), /at least 1x1/);
});

test("the difference image: black where equal, grey to the largest difference, red over the tolerance, white for a lone NaN", () => {
  const img = (values) => ({ width: values.length, height: 1, channels: 1, sample: "f32", data: Float32Array.from(values) });
  const d = diffImage(img([0, 0, 0, 0, NaN]), img([0, 0.5, 1, 2, 1]), 1.5);
  const px = (i) => [...d.rgba.subarray(i * 4, i * 4 + 4)];
  assert.deepEqual(px(0), [0, 0, 0, 255]);
  assert.deepEqual(px(1), [64, 64, 64, 255]);
  assert.deepEqual(px(2), [128, 128, 128, 255]);
  assert.deepEqual(px(3), [255, 89, 89, 255], "over 1.5: red");
  assert.deepEqual(px(4), [255, 89, 89, 255], "NaN against a number: the most, over");
  assert.throws(() => diffImage(img([0]), img([0, 1]), 1), /no difference image/);
});
