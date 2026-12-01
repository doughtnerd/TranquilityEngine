// The Rapier backends' object lifetimes (ADR 0137, 0623), through the backend interface the physics core calls: removing a
// collider or joint that Rapier already took out with its body leaves the objects made since in the same slot alone, and
// freeing a world frees the Rapier memory it made besides the world itself.
import { beforeAll, describe, expect, it, vi } from "vitest";
import RAPIER2D from "@dimforge/rapier2d-compat";
import RAPIER3D from "@dimforge/rapier3d-compat";
import type { BackendBody, BodySettings, Dim2, Dim3, PhysicsWorld2DBackend, PhysicsWorld3DBackend } from "../../physics/runtime";
import { initRapier2D, rapier2DBackend } from "./rapier2d";
import { initRapier3D, rapier3DBackend } from "./rapier3d";

const DT = 1 / 60;
const dynamic: BodySettings = { type: "dynamic", mass: 1, inertia: 1, gravityScale: 0, linearDamping: 0, angularDamping: 0, lockTranslation: [false, false, false], lockRotation: [false, false, false], ccd: false };
const ball = { kind: "circle" as const, radius: 0.5 };
const sphere = { kind: "sphere" as const, radius: 0.5 };
const collider2D = (parent: BackendBody<Dim2> | null) => ({ shape: ball, pose: { position: { x: 0, y: 0 }, rotation: 0 }, parent, sensor: false, friction: 0.5, restitution: 0, groups: 0xffffffff });
const collider3D = (parent: BackendBody<Dim3> | null) => ({ shape: sphere, pose: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } }, parent, sensor: false, friction: 0.5, restitution: 0, groups: 0xffffffff });
const at2 = (x: number) => ({ position: { x, y: 0 }, rotation: 0 });
const at3 = (x: number) => ({ position: { x, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0, w: 1 } });

beforeAll(async () => {
  await Promise.all([initRapier2D(), initRapier3D()]);
});

describe("Rapier 2D object lifetimes", () => {
  const world = (): PhysicsWorld2DBackend => rapier2DBackend.createWorld({ gravity: { x: 0, y: 0 }, warn: () => {} });

  it("removing a collider Rapier took out with its body leaves the collider made since in its slot", () => {
    const w = world();
    const a = w.createBody("static", at2(0), null);
    const gone = w.createCollider(collider2D(a));
    w.removeBody(a); // Rapier removes its collider with it
    const b = w.createBody("static", at2(10), null);
    const kept = w.createCollider(collider2D(b)); // in the freed slot
    w.removeCollider(gone);
    w.step(DT);
    expect(w.overlapPoint({ x: 10, y: 0 })).toEqual([kept.id]);
    w.free();
  });

  it("removing a joint Rapier took out with its body leaves the joint made since in its slot removable", () => {
    const w = world();
    const a = w.createBody("dynamic", at2(0), dynamic), b = w.createBody("dynamic", at2(1), dynamic);
    const gone = w.createJoint({ kind: "fixed", body1: a, body2: b, anchor1: { x: 0, y: 0 }, anchor2: { x: -1, y: 0 }, contacts: false });
    w.removeBody(a); // Rapier removes the joint with it
    const c = w.createBody("dynamic", at2(5), dynamic), d = w.createBody("dynamic", at2(6), dynamic);
    const joint = w.createJoint({ kind: "fixed", body1: c, body2: d, anchor1: { x: 0, y: 0 }, anchor2: { x: -1, y: 0 }, contacts: false });
    w.removeJoint(gone);
    w.removeJoint(joint);
    d.setLinearVelocity({ x: 0, y: 3 });
    for (let i = 0; i < 30; i++) w.step(DT);
    expect(c.pose().position.y).toBeCloseTo(0, 6); // no joint drags it along
    expect(d.pose().position.y).toBeGreaterThan(1);
    w.free();
  });

  it("frees its event queue with the world", () => {
    const free = vi.spyOn(RAPIER2D.EventQueue.prototype, "free");
    world().free();
    expect(free).toHaveBeenCalledTimes(1);
    free.mockRestore();
  });
});

describe("Rapier 3D object lifetimes", () => {
  const world = (): PhysicsWorld3DBackend => rapier3DBackend.createWorld({ gravity: { x: 0, y: 0, z: 0 }, warn: () => {} });

  it("removing a collider Rapier took out with its body leaves the collider made since in its slot", () => {
    const w = world();
    const a = w.createBody("static", at3(0), null);
    const gone = w.createCollider(collider3D(a));
    w.removeBody(a);
    const b = w.createBody("static", at3(10), null);
    const kept = w.createCollider(collider3D(b));
    w.removeCollider(gone);
    w.step(DT);
    expect(w.overlapPoint({ x: 10, y: 0, z: 0 })).toEqual([kept.id]);
    w.free();
  });

  it("removing a joint Rapier took out with its body leaves the joint made since in its slot removable", () => {
    const w = world();
    const a = w.createBody("dynamic", at3(0), dynamic), b = w.createBody("dynamic", at3(1), dynamic);
    const gone = w.createJoint({ kind: "fixed", body1: a, body2: b, anchor1: { x: 0, y: 0, z: 0 }, anchor2: { x: -1, y: 0, z: 0 }, contacts: false });
    w.removeBody(a);
    const c = w.createBody("dynamic", at3(5), dynamic), d = w.createBody("dynamic", at3(6), dynamic);
    const joint = w.createJoint({ kind: "fixed", body1: c, body2: d, anchor1: { x: 0, y: 0, z: 0 }, anchor2: { x: -1, y: 0, z: 0 }, contacts: false });
    w.removeJoint(gone);
    w.removeJoint(joint);
    d.setLinearVelocity({ x: 0, y: 3, z: 0 });
    for (let i = 0; i < 30; i++) w.step(DT);
    expect(c.pose().position.y).toBeCloseTo(0, 6);
    expect(d.pose().position.y).toBeGreaterThan(1);
    w.free();
  });

  it("frees its event queue with the world", () => {
    const free = vi.spyOn(RAPIER3D.EventQueue.prototype, "free");
    world().free();
    expect(free).toHaveBeenCalledTimes(1);
    free.mockRestore();
  });
});
