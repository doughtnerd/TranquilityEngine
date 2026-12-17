// ADR 0786 §3.2: modules keeping render-space positions register once and hear each rebase's delta.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GameObject } from "../core/GameObject";
import { World } from "../core/World";
import { OriginFollower, RenderOriginListeners, RenderSpace, renderSpace, type RenderOriginListener } from "./renderOrigin";

const recorder = (name: string, log: string[]): RenderOriginListener => ({ name, rebase: (dx, dy, dz) => log.push(`${name} ${dx} ${dy} ${dz}`) });

describe("render origin listeners (ADR 0786 §3.2)", () => {
  it("tells every listener the move, in registration order, and nothing when the origin stays", () => {
    const hub = new RenderOriginListeners();
    const log: string[] = [];
    hub.add(recorder("instances", log));
    hub.add(recorder("lights", log));
    hub.moveTo(1024, 0, -2048);
    hub.moveTo(1024, 0, -2048);
    hub.moveTo(0, 0, -2048);
    expect(log).toEqual(["instances 1024 0 -2048", "lights 1024 0 -2048", "instances -1024 0 0", "lights -1024 0 0"]);
    expect([hub.x, hub.y, hub.z]).toEqual([0, 0, -2048]);
    expect(hub.names()).toEqual(["instances", "lights"]);
  });

  it("refuses a second listener of the same name, and forgets a removed one", () => {
    const hub = new RenderOriginListeners();
    const log: string[] = [];
    const remove = hub.add(recorder("decals", log));
    expect(() => hub.add(recorder("decals", log))).toThrow(/already registered/);
    remove();
    hub.moveTo(1024, 0, 0);
    expect(log).toEqual([]);
    expect(hub.names()).toEqual([]);
  });
});

describe("a World's render space (ADR 0786 §3.2, T16)", () => {
  let world: World;
  let previous: World | null;
  beforeEach(() => {
    previous = World.active;
    world = new World("runtime", {}, { name: "render space" });
    World.active = world;
  });
  afterEach(() => {
    World.active = previous;
  });

  it("is one per World, starting at the world origin", () => {
    expect(renderSpace(world)).toBe(renderSpace(world));
    expect(renderSpace(new World())).not.toBe(renderSpace(world));
    const f = renderSpace(world).frame;
    expect([f.x, f.y, f.z, f.rebased, f.epoch]).toEqual([0, 0, 0, false, 0]);
  });

  it("is world space at the world origin: the World's own f32 matrices", () => {
    const node = GameObject.create("near");
    node.transform!.position.set(300.123456, 2, -40);
    const space = renderSpace(world), e = node.entity;
    expect(space.begin(300, 2, -40)).toBe(false);
    expect(space.atWorldOrigin).toBe(true);
    expect(space.matrix(world, e)).toBe(world.worldMatrix(e));
  });

  it("rebases past 768 m, telling the listeners, and gives positions less the origin in doubles", () => {
    const node = GameObject.create("far");
    node.transform!.position.set(5000.000123, 1.7, -2400.5);
    const space = renderSpace(world), e = node.entity, log: string[] = [];
    space.listeners.add({ name: "table", rebase: (dx, dy, dz) => log.push(`${dx} ${dy} ${dz}`) });
    expect(space.begin(700, 0, 0)).toBe(false);
    expect(space.begin(5000, 1.7, -2400)).toBe(true);
    const f = space.frame;
    expect([f.x, f.y, f.z, f.rebased, f.dx, f.dy, f.dz, f.epoch]).toEqual([5120, 0, -2048, true, 5120, 0, -2048, 1]);
    expect(log).toEqual(["5120 0 -2048"]);
    const m = space.matrix(world, e);
    // Subtracted in doubles, then rounded: the f32 of the small number, not of 5,000 m less 5,120.
    expect(m[e * 16 + 12]).toBe(Math.fround(5000.000123 - 5120));
    expect(m[e * 16 + 12]).not.toBe(Math.fround(Math.fround(5000.000123) - 5120));
    expect(m[e * 16 + 13]).toBe(Math.fround(1.7));
    expect(m[e * 16 + 14]).toBe(Math.fround(-2400.5 + 2048));
    // The next frame, the camera barely moved: no rebase, the flag and the move cleared.
    expect(space.begin(5001, 1.7, -2400)).toBe(false);
    expect([space.frame.rebased, space.frame.dx, space.frame.epoch]).toEqual([false, 0, 1]);
    // A node that moves is given again; one that doesn't is kept.
    node.transform!.position.set(5010, 0, -2400);
    expect(space.matrix(world, e)[e * 16 + 12]).toBe(-110);
    // A rebase back gives every node again, unmoved ones too.
    space.moveTo(0, 0, 0);
    expect(space.atWorldOrigin).toBe(true);
    expect(space.matrix(world, e)[e * 16 + 12]).toBe(5010);
    expect(log).toEqual(["5120 0 -2048", "-5120 0 2048"]);
  });

  it("keeps children's matrices in render space as their parent moves", () => {
    const parent = GameObject.create("parent");
    const child = GameObject.create("child");
    child.setParent(parent);
    parent.transform!.position.set(3000, 0, 0);
    child.transform!.position.set(2, 0, 0);
    const space = renderSpace(world);
    space.moveTo(3072, 0, 0);
    expect(space.matrix(world, child.entity)[child.entity * 16 + 12]).toBe(-70);
    parent.transform!.position.set(3100, 0, 0);
    expect(space.matrix(world, child.entity)[child.entity * 16 + 12]).toBe(30);
  });

  it("draws world-space content through translate(−O), and turns render space back with translate(O)", () => {
    const space = new RenderSpace();
    space.moveTo(-1024, 0, 2048);
    expect([...space.fromWorld.subarray(12, 15)]).toEqual([1024, 0, -2048]);
    expect([...space.toWorld.subarray(12, 15)]).toEqual([-1024, 0, 2048]);
    const out = new Float32Array(4);
    space.point(-1000.25, 3, 2050, out, 1);
    expect([...out]).toEqual([0, 23.75, 3, 2]);
  });

  it("follows the origin once for every frame it missed", () => {
    const space = new RenderSpace(), follower = new OriginFollower();
    expect(follower.follow(space.frame)).toBe(false);
    space.moveTo(1024, 0, 0);
    space.moveTo(2048, 0, -1024);
    expect(follower.follow(space.frame)).toBe(true);
    expect([follower.dx, follower.dy, follower.dz]).toEqual([2048, 0, -1024]);
    expect(follower.follow(space.frame)).toBe(false);
    expect([follower.dx, follower.dy, follower.dz]).toEqual([0, 0, 0]);
  });
});
