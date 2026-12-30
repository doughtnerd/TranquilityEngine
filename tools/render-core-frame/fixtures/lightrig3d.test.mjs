// The lightrig3d fixture: its committed files are its script's, the engine reads them without a word, and each light's
// own picture is on screen: worked out for every 8th pixel from the committed scene with the engine's Babylon-free
// functions (cookies.ts, cookieTexels.ts, ies.ts, areaShapes.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { FIXTURE_DIR, LAYERS, MASKED, RING, TIER, cookies, differences, files, layoutProblems } from "./lightrig3d.mjs";
import { FIXTURES } from "./index.mjs";
import { STATIONS, add, cross, dot, engine, engineProblems, irradiance, length, luminance, pixels, readScene, scale, sub, toLinear, unit } from "./lighting.mjs";

const src = await engine();
const { spotCookieUv, pointCookieUv, cookieKind } = await src("engine/render/lights/cookies.ts");
const { cookieLevels, pointCookieSide } = await src("engine/render/lights/cookieTexels.ts");
const { parseIes, iesSpotRow } = await src("engine/render/lights/ies.ts");
const { samplePoint } = await src("engine/render/lights/areaShapes.ts");
const scene = readScene(files());
const light = (name) => scene.lights.find((l) => l.name === name);

/** A light's cookie as the atlas holds it (level 0, sRGB bytes, v up), read at a UV by the nearest texel, linear. */
const read = new Map();
function cookieAt(l, [u, v]) {
  if (!read.has(l.name)) {
    const image = cookies[l.cookie.match(/([^/]+)\.png$/)[1]], side = l.type === "point" ? pointCookieSide(image.width, image.height) : 0;
    const rect = { x: 4, y: 4, width: side || image.width, height: side || image.height, mips: 1 };
    read.set(l.name, { rect, level: cookieLevels({ ...image, data: image.rgba }, l.type, rect)[0] });
  }
  const { rect, level } = read.get(l.name), x = Math.min(rect.width - 1, Math.floor((u - Math.floor(u)) * rect.width)), y = Math.min(rect.height - 1, Math.floor((v - Math.floor(v)) * rect.height));
  const at = ((y + rect.y - level.y) * level.width + x + rect.x - level.x) * 4;
  return [0, 1, 2].map((c) => toLinear(level.data[at + c] / 255));
}
const row = iesSpotRow(parseIes(readFileSync(join(FIXTURE_DIR, "lights/ring.ies"), "utf8")));
const uv = [0, 0], point = new Float32Array(6);

/** What a light gives a surface point, a channel each, its cookie, profile, layers and shape with it. */
function given(l, hit) {
  if (!(l.cullingMask & (1 << hit.object.layer))) return [0, 0, 0];
  const p = l.axes.map((a) => dot(sub(hit.point, l.position), a));
  if (l.type === "area") {
    const g = { shape: l.areaShape, center: l.position, axisX: l.axes[0], axisY: l.axes[1], halfWidth: l.width / 2, halfHeight: l.height / 2 };
    let sum = [0, 0, 0];
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) {
      const u1 = (i + 0.5) / 8, u2 = (j + 0.5) / 8, density = samplePoint(g, u1, u2, point), d = sub([...point.subarray(0, 3)], hit.point), r = length(d);
      const k = (Math.max(0, dot(d, hit.normal)) * Math.max(0, -dot(d, [...point.subarray(3, 6)]))) / (r ** 4 * density * 64);
      if (k > 0) sum = add(sum, scale(l.cookie ? cookieAt(l, [u1, u2]) : [1, 1, 1], k));
    }
    return sum.map((v, c) => v * l.linear[c] * l.intensity);
  }
  if (l.iesProfile) {
    // The profile stands in the cone's place (lightEval.ts `mlPunctualTerms`).
    const angle = (Math.acos(Math.min(1, p[2] / length(p))) * 180) / Math.PI;
    return scale(irradiance({ ...l, type: "point" }, hit), row[Math.min(179, Math.floor(angle))]);
  }
  const e = irradiance(l, hit);
  if (!l.cookie) return e;
  if (l.type === "directional") [0, 1].forEach((i) => (uv[i] = (dot(hit.point, l.axes[i]) + l.cookieOffset[i]) / l.cookieSize[i]));
  else if (l.type === "spot") {
    if (!spotCookieUv(p, l.spotAngle, uv)) return [0, 0, 0];
  } else pointCookieUv(p, uv);
  return cookieAt(l, uv).map((v, c) => v * e[c]);
}

const seen = STATIONS.map((station) => ({ station, pixels: pixels(scene, station, 8).filter((p) => p.hit).map((p) => ({ ...p, given: Object.fromEntries(scene.lights.map((l) => [l.name, given(l, p.hit)])) })) }));
const total = (p) => Object.values(p.given).reduce((s, g) => s + luminance(g), 0);
/** The pixels a light gives over a third of the light of, and enough to see. */
const lit = (list, name) => list.filter((p) => luminance(p.given[name]) > 0.05 && luminance(p.given[name]) > total(p) / 3);

test("lightrig3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
});

test("lightrig3d: eight lights: each area shape, a cookie of each kind, a profile, a layer mask and two suns, on a tier that draws them", () => {
  assert.equal(scene.lights.length, 8, "Babylon's limit for a material");
  assert.deepEqual(scene.lights.filter((l) => l.type === "area").map((l) => l.areaShape).sort(), ["disc", "rectangle", "tube"]);
  assert.deepEqual(scene.lights.filter((l) => l.cookie).map((l) => [l.type, cookieKind(l.type, l.areaShape)]), [["directional", "2d"], ["area", "2d"], ["spot", "2d"], ["point", "cube"]]);
  assert.equal(scene.lights.filter((l) => l.iesProfile).length, 1);
  assert.equal(scene.lights.filter((l) => l.type === "directional").length, 2);
  assert.ok(scene.lights.every((l) => !l.castShadows && l.type !== "ambient"));
  assert.deepEqual([FIXTURES.lightrig3d.tier, TIER.shadows, LAYERS[MASKED]], [TIER.name, "off", "Painted"]);
  assert.ok(TIER.areaLights >= 3 && TIER.cookieLights >= 4 && TIER.cookieAtlas >= 1024);
});

test("lightrig3d: each light rules a part of the frame, and no part is burnt out", () => {
  for (const { station, pixels: list } of seen) {
    for (const l of scene.lights.filter((x) => x.name !== "sun")) assert.ok(lit(list, l.name).length >= 40, `${station.name}: ${l.name} rules ${lit(list, l.name).length} sampled pixels`);
    const out = list.map((p) => (total(p) * 0.5) / Math.PI).sort((a, b) => a - b);
    assert.ok(out[Math.floor(out.length * 0.97)] < 1 && out[out.length >> 1] > 0.01, `${station.name}: the median is ${out[out.length >> 1]}, the brightest 3% over ${out[Math.floor(out.length * 0.97)]}`);
    assert.ok(list.filter((p) => p.given.sun.some((v) => v > 0)).length > list.length / 2, `${station.name}: the plain sun`);
  }
});

test("lightrig3d: each cookie's picture is on screen, dark beside bright, in its colours", () => {
  const list = seen[0].pixels;
  for (const l of scene.lights.filter((x) => x.cookie && x.type !== "area")) {
    const open = (p) => luminance(irradiance(l, p.hit)), inside = list.filter((p) => open(p) > 0.08 && l.cullingMask & (1 << p.hit.object.layer)).map((p) => ({ ...p, value: luminance(p.given[l.name]) / open(p) }));
    const dark = inside.filter((p) => p.value < 0.1).length, bright = inside.filter((p) => p.value > 0.4).length;
    assert.ok(dark >= 25 && bright >= 25, `${l.name}: ${dark} dark, ${bright} bright of ${inside.length}`);
  }
  // The point light's faces: over the floor and the things round it, at least the colours of three faces rule somewhere.
  const lamp = light("cube-lamp"), faces = new Set(lit(list, "cube-lamp").map((p) => { const d = lamp.axes.map((a) => dot(sub(p.hit.point, lamp.position), a)), i = [0, 1, 2].reduce((a, b) => (Math.abs(d[b]) > Math.abs(d[a]) ? b : a)); return `${d[i] > 0 ? "+" : "-"}${"xyz"[i]}`; }));
  assert.ok(faces.size >= 3 && faces.has("-y"), [...faces].join());
  // The panel's red end and blue end light the floor before it each their own colour.
  const panel = lit(list, "panel").map((p) => p.given.panel);
  assert.ok(panel.some(([r, , b]) => r > 1.4 * b) && panel.some(([r, , b]) => b > 1.1 * r), "the panel's ends");
});

test("lightrig3d: the profile's ring shows: the wall and the floor are brighter off the light's axis than on it", () => {
  assert.equal(RING.indexOf(Math.max(...RING)) * 5, 35);
  const l = light("ring-spot"), angle = (p) => (Math.acos(dot(unit(sub(p.hit.point, l.position)), l.direction)) * 180) / Math.PI;
  const flat = seen[0].pixels.filter((p) => p.hit.object.name === "floor").map((p) => ({ angle: angle(p), value: luminance(p.given[l.name]) }));
  const at = (from, to) => { const v = flat.filter((p) => p.angle >= from && p.angle < to).map((p) => p.value); return v.reduce((s, x) => s + x, 0) / v.length; };
  assert.ok(at(30, 40) > 1.3 * at(0, 15), `${at(30, 40)} on the ring, ${at(0, 15)} in the middle`);
  assert.ok(at(30, 40) > 3 * at(50, 65), "and dark outside it");
});

test("lightrig3d: the disc lights the ball on its layer and not its twin; the window sun the other way round", () => {
  for (const { station, pixels: list } of seen) {
    const on = (ball, name) => Math.max(...list.filter((p) => p.hit.object.name === ball).map((p) => luminance(p.given[name])));
    assert.ok(on("ball-painted", "disc") > 0.5 && on("ball-default", "disc") === 0, `${station.name}: the disc`);
    assert.ok(on("ball-painted", "window-sun") === 0 && on("ball-default", "window-sun") > 0.2, `${station.name}: the sun`);
  }
  assert.ok(cross(light("disc").axes[0], light("disc").axes[1])[1] < -0.9, "a disc shines along its +Z, down");
});
