// ADR 0616/0615: activation's warm content follows the scene warm set's rule (`warmsBlended`): a renderer on a node
// with a script warms its blended variant too, since a script can fade it; one without warms the plain variant only.
import { afterEach, describe, expect, it } from "vitest";
import { Component } from "../core/Component";
import { component } from "../core/registry";
import { Engine, GameObject } from "../index";
import { MeshRenderer, PlanarReflectionProbe } from "./components";
import { liveWarmContent } from "./liveWarmContent";
import { SkinnedMeshRenderer } from "../../plugins/animation/runtime";

@component("test.LiveWarmFader")
class Fader extends Component {}

const engines: Engine[] = [];
afterEach(() => {
  for (const e of engines.splice(0)) e.dispose();
});

describe("liveWarmContent", () => {
  it("warms the blended variant of a scripted node's renderer, and only the plain one of an unscripted node's", async () => {
    const engine = await Engine.create({ headless: true });
    engines.push(engine);
    const plain = GameObject.create("rock").addComponent(MeshRenderer);
    plain.mesh = "builtin:cube";
    const faded = GameObject.create("buoy");
    faded.addComponent(MeshRenderer).mesh = "builtin:sphere";
    faded.addComponent(Fader);
    const meshes = liveWarmContent(engine.world).meshes;
    expect(meshes.find((m) => m.mesh === "builtin:cube")?.blended).toBe(false);
    expect(meshes.find((m) => m.mesh === "builtin:sphere")?.blended).toBe(true);
  });

  it("warms the blended variant of a renderer under a scripted node", async () => {
    const engine = await Engine.create({ headless: true });
    engines.push(engine);
    const ship = GameObject.create("ship");
    ship.addComponent(Fader);
    const sails = GameObject.create("sails");
    sails.setParent(ship);
    sails.addComponent(MeshRenderer).mesh = "builtin:cone";
    expect(liveWarmContent(engine.world).meshes.find((m) => m.mesh === "builtin:cone")?.blended).toBe(true);
  });

  it("keeps the blended item when a plain and a scripted renderer draw the same thing", async () => {
    const engine = await Engine.create({ headless: true });
    engines.push(engine);
    const scripted = GameObject.create("a");
    scripted.addComponent(MeshRenderer).mesh = "builtin:sphere";
    scripted.addComponent(Fader);
    GameObject.create("b").addComponent(MeshRenderer).mesh = "builtin:sphere";
    const meshes = liveWarmContent(engine.world).meshes;
    expect(meshes).toHaveLength(1);
    expect(meshes[0].blended).toBe(true);
  });

  it("takes the enabled SkinnedMeshRenderers a script made as skinned items, once per distinct draw (ADR 0816 §4)", async () => {
    const engine = await Engine.create({ headless: true });
    engines.push(engine);
    expect(liveWarmContent(engine.world).skinned).toBeUndefined();
    const BODY = "asset:models/folk.glb#Body";
    const RED = "asset:materials/red.material.json";
    GameObject.create("anna").addComponent(SkinnedMeshRenderer, { mesh: BODY, material: RED });
    GameObject.create("ben").addComponent(SkinnedMeshRenderer, { mesh: BODY, material: RED });
    GameObject.create("ghost").addComponent(SkinnedMeshRenderer, { mesh: BODY, materials: ["", RED], castShadows: false, receiveShadows: false });
    GameObject.create("hidden").addComponent(SkinnedMeshRenderer, { mesh: "asset:models/other.glb" }).enabled = false;
    GameObject.create("empty").addComponent(SkinnedMeshRenderer); // no mesh: it draws nothing
    const content = liveWarmContent(engine.world);
    expect(content.skinned).toEqual([
      { mesh: BODY, material: RED, castShadows: true, receiveShadows: true },
      { mesh: BODY, material: "", materials: ["", RED], castShadows: false, receiveShadows: false },
    ]);
    expect(content.meshes).toEqual([]); // not as a MeshRenderer draws them
  });

  it("says whether an enabled planar probe is there, for its receivers' variant (ADR 0785 §1.3)", async () => {
    const engine = await Engine.create({ headless: true });
    engines.push(engine);
    expect(liveWarmContent(engine.world).planar).toBeFalsy();
    const probe = GameObject.create("mirror").addComponent(PlanarReflectionProbe);
    expect(liveWarmContent(engine.world).planar).toBe(true);
    probe.enabled = false;
    expect(liveWarmContent(engine.world).planar).toBeFalsy();
  });
});
