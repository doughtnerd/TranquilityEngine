// The environment3d and environmentexr3d fixtures: their committed files are their script's, the engine reads them
// without a word, Babylon's own readers find the same texels in the .hdr and the .exr, and the balls show what they are
// for: metal and roughness each change a ball, the lamp is over 1, and a turn the wrong way is another picture.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GetCubeMapTextureData, RGBE_ReadHeader, RGBE_ReadPixels } from "@babylonjs/core/Misc/HighDynamicRange/hdr.js";
import { PanoramaToCubeMapTools } from "@babylonjs/core/Misc/HighDynamicRange/panoramaToCubemap.js";
import { ReadExrDataAsync } from "@babylonjs/core/Materials/Textures/Loaders/exrTextureLoader.js";
import { MAP, METALLIC, ROTATION, ROUGHNESS, VARIANTS, differences, files, layoutProblems, mapRadiance } from "./environment3d.mjs";
import { STATIONS, add, albedo, deg, dot, engineProblems, luminance, pixels, readScene, scale, unit } from "./lighting.mjs";

const bytes = (name) => { const b = readFileSync(join(VARIANTS[name].dir, VARIANTS[name].map)); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const hdr = () => { const b = new Uint8Array(bytes("environment3d")), info = RGBE_ReadHeader(b); return { info, data: RGBE_ReadPixels(b, info) }; };

for (const name of Object.keys(VARIANTS)) {
  test(`${name}: the committed files are the script's, its layout holds and the engine reads them without a word`, async () => {
    assert.deepEqual(await differences(name), []);
    assert.deepEqual(layoutProblems(name), []);
    assert.deepEqual(await engineProblems(VARIANTS[name].dir), []);
  });
}

test("environment3d: the two scenes are one but for the file their Environment names", () => {
  const [a, b] = Object.keys(VARIANTS).map((n) => files(n).get("scenes/main.scene.json"));
  assert.equal(a.replaceAll("room.hdr", "room.exr"), b);
  assert.notEqual(a, b);
});

test("environment3d: Babylon's readers find the same texels in both files, the right way up, and make the same cube", async () => {
  const { info, data } = hdr();
  assert.deepEqual([info.width, info.height], [MAP.width, MAP.height]);
  const exr = await ReadExrDataAsync(bytes("environmentexr3d"));
  assert.deepEqual([exr.width, exr.height], [MAP.width, MAP.height]);
  let worst = 0;
  for (let y = 0; y < MAP.height; y++) {
    for (let x = 0; x < MAP.width; x++) {
      const made = mapRadiance(((x + 0.5) / MAP.width) * 360, 90 - ((y + 0.5) / MAP.height) * 180), top = Math.max(...made);
      for (let c = 0; c < 3; c++) {
        const v = data[(y * MAP.width + x) * 3 + c];
        // Babylon keeps an .exr's rows bottom first.
        if (v !== exr.data[((MAP.height - 1 - y) * MAP.width + x) * 4 + c]) assert.fail(`texel ${x}, ${y}, channel ${c}: ${v} in the .hdr, not in the .exr`);
        worst = Math.max(worst, Math.abs(v - made[c]) / top);
      }
    }
  }
  assert.ok(worst < 1 / 127, `an RGBE texel is within a 128th of its largest channel: ${worst}`);
  // As hdrCubeTexture and exrCubeTexture turn them into faces (the second hands `invertY` false).
  const [a, b] = [GetCubeMapTextureData(bytes("environment3d"), 16), PanoramaToCubeMapTools.ConvertPanoramaToCubemap(exr.data, MAP.width, MAP.height, 16, false, false)];
  for (const face of ["front", "back", "left", "right", "up", "down"]) assert.deepEqual([...a[face]], [...b[face]], face);
});

/** The map's texels by direction, one in four each way: `{ way, light, area }`, turned by `rotation` degrees. */
const texels = (rotation) => {
  const out = [];
  for (let y = 0; y < 48; y++) for (let x = 0; x < 96; x++) {
    const azimuth = (x + 0.5) * 3.75, elevation = 90 - (y + 0.5) * 3.75, a = deg(azimuth + rotation), e = deg(elevation);
    out.push({ way: [Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)], light: mapRadiance(azimuth, elevation), area: Math.cos(e) });
  }
  return out;
};
/** The map as a surface of `roughness` mirrors it toward the middle of its lobe (the split sum's first half), a channel each. */
const mirrored = (map, way, roughness) => {
  const a2 = Math.max(roughness ** 2, 0.02) ** 2;
  let sum = [0, 0, 0], weight = 0;
  for (const t of map) {
    const nl = dot(way, t.way);
    if (nl <= 0) continue;
    const nh = dot(way, unit(add(way, t.way))), w = (nl * t.area * a2) / (nh * nh * (a2 - 1) + 1) ** 2;
    sum = add(sum, scale(t.light, w));
    weight += w;
  }
  return scale(sum, 1 / weight);
};
/** The light a rough white surface facing `way` gets from the map, over pi. */
const diffuse = (map, way) => {
  let sum = [0, 0, 0], weight = 0;
  for (const t of map) {
    const nl = Math.max(0, dot(way, t.way));
    sum = add(sum, scale(t.light, nl * t.area));
    weight += nl * t.area;
  }
  return scale(sum, 1 / weight);
};

const scene = readScene(files("environment3d"));
/** The pixels of a ball at the first station, with the way each mirrors. */
const ball = (m, r) => pixels(scene, STATIONS[0], 8).filter((p) => p.hit?.object.name === `ball-m${METALLIC[m] * 100}-r${ROUGHNESS[r] * 100}`).map((p) => ({ ...p, mirror: add(p.ray, scale(p.hit.normal, -2 * dot(p.ray, p.hit.normal))) }));
const metalShown = (map, r) => ball(2, r).map((p) => mirrored(map, p.mirror, ROUGHNESS[r]).map((c, i) => c * albedo(p.hit)[i]));

test("environment3d: the balls' files hold the metal and the roughness their names say", () => {
  const balls = scene.objects.filter((o) => o.shape === "sphere").map((o) => [o.name, o.material.metalness, o.material.roughness]);
  assert.deepEqual(balls, METALLIC.flatMap((m) => ROUGHNESS.map((r) => [`ball-m${m * 100}-r${r * 100}`, m, r])));
});

test("environment3d: each step of roughness blurs a metal ball's picture of the map, and the smooth one shows the lamp over 1", () => {
  const map = texels(ROTATION), peaks = ROUGHNESS.map((_, r) => Math.max(...metalShown(map, r).map(luminance)));
  for (let r = 1; r < peaks.length; r++) assert.ok(peaks[r] < 0.85 * peaks[r - 1], `peaks ${peaks}`);
  assert.ok(peaks[0] > 4, `the lamp shows at ${peaks[0]}`);
  const smooth = metalShown(map, 0);
  assert.ok(smooth.filter((c) => luminance(c) < 0.5).length > smooth.length / 4, "and dark parts beside it");
});

test("environment3d: a rough ball's light has a side; metal and no metal are different balls; the picture is neither black nor white", () => {
  const map = texels(ROTATION), light = ball(0, 4).map((p) => diffuse(map, p.hit.normal).map((c, i) => c * albedo(p.hit)[i]));
  const sorted = light.map(luminance).sort((a, b) => a - b);
  assert.ok(sorted[0] > 0.05 && sorted.at(-1) < 1.5 && sorted.at(-1) > 1.8 * sorted[0], `${sorted[0]} to ${sorted.at(-1)}`);
  // At a roughness of 0.4 the plastic ball is its albedo's diffuse light, the metal one its mirrored light.
  const metal = metalShown(map, 2).map(luminance), plastic = ball(0, 2).map((p) => luminance(diffuse(map, p.hit.normal).map((c, i) => c * albedo(p.hit)[i])));
  const apart = metal.filter((v, i) => Math.abs(v - plastic[i]) > 0.2 * plastic[i]).length;
  assert.ok(apart > metal.length / 2, `${apart} of ${metal.length} pixels are 20% apart`);
});

test("environment3d: no turn and a turn the other way are other pictures", () => {
  const shown = metalShown(texels(ROTATION), 0);
  for (const other of [0, -ROTATION, ROTATION + 180]) {
    const wrong = metalShown(texels(other), 0), apart = shown.filter((c, i) => c.some((v, k) => Math.abs(v - wrong[i][k]) > 0.1)).length;
    assert.ok(apart > shown.length / 3, `turned ${other}: ${apart} of ${shown.length} pixels are over 0.1 apart`);
  }
});
