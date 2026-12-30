// The lightmapdir3d fixture: its committed files are its script's, the engine reads the scene and its bake without a word
// and finds each object's chart, the atlases hold the bytes the engine's encoders give, and the directions show: the
// engine's own shading rule (render/lightmaps/directional.ts) makes each ball bright on its light's side.
import { test } from "node:test";
import assert from "node:assert/strict";
import { ATLAS, BAKE, CHARTS, FIXTURE_DIR, differences, files, layoutProblems, texels } from "./lightmapdir3d.mjs";
import { FIXTURES } from "./index.mjs";
import { STATIONS, engine, engineProblems, irradiance, luminance, pixels, readScene } from "./lighting.mjs";

const src = await engine();
const { decodeRGBD, encodeRGBD } = await src("engine/render/lightmaps/rgbd.ts");
const { decodeDirection, encodeDirections, shadeDirectional } = await src("engine/render/lightmaps/directional.ts");
const scene = readScene(files());
const [light, direction] = texels();
const side = ATLAS.size / ATLAS.cells;
const texelOf = (name, x = 0, y = 0) => (CHARTS[name].cell[1] * side + y) * ATLAS.size + CHARTS[name].cell[0] * side + x;
/** The baked light a normal gets of a chart's texel, over what it gets with no direction. */
const factor = (name, n, x, y) => { const d = [0, 0, 0, 0]; decodeDirection(direction, texelOf(name, x, y), d); return shadeDirectional(d, ...n); };

test("lightmapdir3d: the committed files are the script's, its layout holds and the engine reads them without a word", async () => {
  assert.deepEqual(await differences(), []);
  assert.deepEqual(layoutProblems(), []);
  assert.deepEqual(await engineProblems(FIXTURE_DIR), []);
  assert.deepEqual([FIXTURES.lightmapdir3d.sets, FIXTURES.lightmapdir3d.tier], [["colour"], undefined]);
});

test("lightmapdir3d: the World draws with the bake, and each object finds its chart, the plain ball none", async () => {
  const placed = {};
  let active = false;
  const problems = await engineProblems(FIXTURE_DIR, async (world, engineSource) => {
    const { worldLightmaps } = await engineSource("engine/render/lightmaps/worldLightmaps.ts");
    const { GameObject, MeshRenderer } = await engineSource("myco.ts");
    const lightmaps = worldLightmaps(world);
    lightmaps.beginFrame();
    for (const r of GameObject.findObjectsOfType(MeshRenderer)) {
      const slots = lightmaps.slotsOf(r), slot = slots?.slot(0) ?? null;
      placed[r.node.name] = slot && [...slot.scaleOffset];
      if (slot) assert.deepEqual([slots.variant, slots.scale, slot.atlas.width], ["directional", ATLAS.scale, ATLAS.size], r.node.name);
    }
    active = lightmaps.active; // the `baked` light lights nothing while it is
  });
  assert.deepEqual([problems, active], [[], true]);
  for (const o of scene.objects) assert.deepEqual(placed[o.name], CHARTS[o.name] ? [0.5, 0.5, CHARTS[o.name].cell[0] / 2, CHARTS[o.name].cell[1] / 2] : null, o.name);
});

test("lightmapdir3d: the atlases hold what the engine's encoders write", () => {
  for (const [name, c] of Object.entries(CHARTS)) {
    const at = texelOf(name) * 4, back = [0, 0, 0];
    assert.deepEqual([...light.subarray(at, at + 4)], [...encodeRGBD(c.light.map((v) => v / ATLAS.scale))], name);
    assert.deepEqual([...direction.subarray(at, at + 4)], [...encodeDirections(c.from, c.normal)], name);
    decodeRGBD(light.subarray(at, at + 4), 0, back, ATLAS.scale);
    c.light.forEach((v, k) => assert.ok(Math.abs(back[k] - v) < 0.03 * Math.max(...c.light), `${name}: ${back} against ${c.light}`));
  }
  const at = texelOf("floor", 4, 0) * 4;
  assert.deepEqual([...direction.subarray(at, at + 4)], [...encodeDirections(CHARTS.floor.other, CHARTS.floor.normal)]);
});

test("lightmapdir3d: each ball is bright on its light's side and dim on the other, which no direction or a mirrored one would not give", () => {
  for (const s of STATIONS) {
    const of = (name) => pixels(scene, s, 8).filter((p) => p.hit?.object.name === name).map((p) => ({ ...p, k: factor(name, p.hit.normal) }));
    for (const name of ["left-ball", "front-ball", "ridged-ball"]) {
      const list = of(name), k = list.map((p) => p.k);
      assert.ok(list.length >= 60 && Math.max(...k) > 1.5 * Math.min(...k), `${s.name}: ${name} from ${Math.min(...k)} to ${Math.max(...k)}`);
    }
    const left = of("left-ball"), away = left.filter((p) => Math.abs(p.k - factor("left-ball", [-p.hit.normal[0], p.hit.normal[1], p.hit.normal[2]])) > 0.3);
    assert.ok(away.length > left.length / 3, `${s.name}: mirrored, ${away.length} of ${left.length} pixels change`);
  }
});

test("lightmapdir3d: the floor gives back its baked light whatever its direction, as the weight says", () => {
  for (const x of [0, 4]) assert.ok(Math.abs(factor("floor", [0, 1, 0], x, 0) - 1) < 0.01, `${factor("floor", [0, 1, 0], x, 0)}`);
});

test("lightmapdir3d: the baked lamp would show on every ball, were it live; the mixed one is live on the plain ball", () => {
  const [baked, mixed] = ["baked-lamp", "mixed-lamp"].map((n) => scene.lights.find((l) => l.name === n));
  assert.deepEqual([baked.bakeMode, mixed.bakeMode], ["baked", "mixed"]);
  for (const s of STATIONS) {
    for (const o of scene.objects.filter((x) => x.shape === "sphere")) {
      const list = pixels(scene, s, 8).filter((p) => p.hit?.object === o);
      assert.ok(list.filter((p) => irradiance(baked, p.hit)[0] > 0.5).length > list.length / 3, `${s.name}: ${o.name}`);
      if (o.name === "plain-ball") assert.ok(list.filter((p) => luminance(irradiance(mixed, p.hit)) > 0.3).length > list.length / 5, `${s.name}: the mixed lamp`);
    }
  }
});
