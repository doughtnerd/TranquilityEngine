import assert from "node:assert/strict";
import { test } from "node:test";
import { babylonTask, coreGroup, drawGroup } from "./groups.mjs";

test("a core label's group is its pass's, a copy pass's bare name included", () => {
  const groups = {
    "shadows/casters/cascades": "shadow maps", "shadows/clear/cascades": "shadow maps", "localShadows/casters/maps": "shadow maps",
    "gbuffer/draw/scene": "geometry", "colour/draw/scene": "colour", "tonemap/draw/finish": "tone map", "present/canvas/surface": "present",
    "skin/kernel/vertices": "skinning", "instanceCull/kernel/instances": "instance cull", "crowdShadowCull/kernel/agents": "crowds", "crowdsFrame/copy/bake": "crowds",
    "clustersLateCut/kernel/clusters": "clusters", "lateFill/kernel/draws": "clusters", clustersMarks: "clusters", "terrainDetailsFrame/copy/slots": "terrain",
    pyramidKeep: "depth pyramid", "pyramid/kernel/depth": "depth pyramid", "frame/mips/downsample": "texture mips", "device/timings": "readbacks and GPU timing", "host/readback": "readbacks and GPU timing",
  };
  for (const [label, group] of Object.entries(groups)) assert.equal(coreGroup(label), group, label);
});

test("a core label this file does not know has no group, and says so", () => {
  assert.equal(coreGroup("fog/draw/scene"), null);
  assert.equal(coreGroup(""), null);
  assert.equal(coreGroup("skinny/kernel"), null, "a name is not a prefix unless it ends in *");
  assert.deepEqual(drawGroup("core", "fog/draw/scene"), { group: null, name: "(no group) fog/draw/scene", known: false });
});

test("a Babylon label's task has neither the frame's counters nor the camera's index in it", () => {
  assert.equal(babylonTask("[812|40311] - geometry0 - RenderPass"), "geometry#");
  assert.equal(babylonTask("[812|40312] - MainRenderPass"), "canvas");
  assert.equal(babylonTask("[812|40312] - render1000 - RenderPass"), "planar render#");
  assert.equal(babylonTask("vsm raster"), "vsm raster");
  assert.equal(babylonTask(""), "(unlabelled)");
});

test("the compared groups: which passes of each renderer stand beside each other", () => {
  assert.equal(drawGroup("babylon", "[1|2] - geometry0 - RenderPass").group, "geometry");
  assert.equal(drawGroup("babylon", "[1|2] - depthWriteBack0 - RenderPass").group, "geometry");
  assert.equal(drawGroup("babylon", "[1|2] - renderTransparent0 - RenderPass").group, "colour");
  assert.equal(drawGroup("babylon", "[1|2] - render1001 - RenderPass").group, null, "a planar reflection's render is no camera's");
  assert.equal(drawGroup("babylon", "vsm raster").group, "shadow maps");
  assert.equal(drawGroup("babylon", "[1|2] - Sun_CSMShadowMap - RenderPass").group, "shadow maps");
  assert.equal(drawGroup("babylon", "[1|2] - bloomDown0_1 - RenderPass").group, null);
  assert.equal(drawGroup("core", "tonemap/draw/finish").group, "finish and canvas");
  assert.equal(drawGroup("babylon", "[1|2] - MainRenderPass").group, "finish and canvas");
  assert.deepEqual(drawGroup("core", "instanceCull/kernel/instances"), { group: null, name: "instance cull", known: true });
});
