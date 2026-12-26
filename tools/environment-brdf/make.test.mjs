// The environment BRDF table's maker (task F5): the half rounding, Babylon's RGBD decode of one texel, and the committed
// data is what the installed @babylonjs/core gives (the `--check` a Babylon upgrade trips).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { decodeRgbd, decodeTexel, fromHalf, main, makeTable, OUT_BIN, OUT_JSON, toHalf } from "./make.mjs";

test("rounds to the nearest half, ties to even", () => {
  assert.equal(toHalf(1), 0x3c00);
  assert.equal(toHalf(0), 0);
  assert.equal(toHalf(36.5), 0x5090);
  assert.equal(toHalf(65504), 0x7bff);
  assert.equal(toHalf(2 ** -24), 0x0001);
  // 1 + 2^-11 is halfway between 1 and 1 + 2^-10: ties to even (1); 1 + 3 × 2^-11 ties up to 1 + 2 × 2^-10.
  assert.equal(toHalf(1 + 2 ** -11), 0x3c00);
  assert.equal(toHalf(1 + 3 * 2 ** -11), 0x3c02);
  for (const h of [0x0187, 0x03bb, 0x25a3, 0x3acf, 0x3bdb, 0x5090]) assert.equal(toHalf(fromHalf(h)), h);
});

test("decodes RGBD as Babylon's fromRGBD: (byte / 255)^2.2 / (D / 255)", () => {
  // The table's texel (0, 0): bytes (46, 46, 238, 6); (46 / 255)^2.2 = 0.023104, / (6 / 255) = 0.981901.
  const [r, g, b] = decodeTexel(46, 46, 238, 6);
  assert.ok(Math.abs(r - 0.981901) < 1e-6 && r === g, `${r}`);
  assert.ok(Math.abs(b - 36.514877) < 1e-4, `${b}`);
  const bytes = decodeRgbd(Uint8Array.from([46, 46, 238, 6]), 1, 1);
  assert.deepEqual([0, 1, 2, 3].map((c) => bytes.readUInt16LE(2 * c)), [0x3bdb, 0x3bdb, 0x5090, 0x3c00]);
});

test("the committed table and sidecar are what the installed package gives", async () => {
  const { bin, json } = await makeTable();
  assert.ok(readFileSync(OUT_BIN).equals(bin));
  assert.equal(readFileSync(OUT_JSON, "utf8").replace(/\r\n/g, "\n"), json);
  assert.equal(bin.length, 256 * 256 * 4 * 2);
  assert.equal(await main(["--check"]), 0);
});
