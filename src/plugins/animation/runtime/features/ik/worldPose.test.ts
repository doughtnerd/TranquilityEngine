// The allocation-free world pose writes (`worldPose.ts`) land exactly where the Transform's own `worldPosition` and
// `worldRotation` setters do, and the read gives the getter's numbers: under a turned, scaled, moved parent, under a
// parent without a Transform, and at the root.
import { describe, expect, it } from "vitest";
import { Engine, GameObject, Quaternion } from "../../../../../engine/index";
import { setWorldPosition, setWorldRotation, worldRotationInto } from "./worldPose";

const local = (n: GameObject) => {
  const t = n.transform!;
  return [t.position.x, t.position.y, t.position.z, t.rotation.x, t.rotation.y, t.rotation.z, t.rotation.w];
};

async function pairs(): Promise<[GameObject, GameObject][]> {
  await Engine.create({ headless: true });
  const parent = GameObject.create("parent");
  parent.transform!.position = [3, -1, 7];
  parent.transform!.rotation = Quaternion.axisAngle([0.2, 1, -0.4], 0.9);
  parent.transform!.scale = [2, 0.5, 1.5];
  const bare = GameObject.create("bare", { parent, transform: false });
  return [
    [GameObject.create("a", { parent }), GameObject.create("b", { parent })],
    [GameObject.create("a", { parent: bare }), GameObject.create("b", { parent: bare })],
    [GameObject.create("a"), GameObject.create("b")],
  ];
}

describe("world pose writes without objects", () => {
  it("match Transform.worldPosition and worldRotation to the bit", async () => {
    const q = Quaternion.axisAngle([1, -0.3, 0.6], 2.3);
    for (const [a, b] of await pairs()) {
      a.transform!.worldPosition = [1.25, -4.5, 0.375];
      a.transform!.worldRotation = q;
      setWorldPosition(b, 1.25, -4.5, 0.375);
      setWorldRotation(b, q);
      expect(local(b)).toEqual(local(a));
    }
  });

  it("read the world rotation as Transform.worldRotation does", async () => {
    for (const [a] of await pairs()) {
      a.transform!.rotation = Quaternion.axisAngle([0, 1, 0.5], -0.7);
      const want = a.transform!.worldRotation;
      const got = worldRotationInto(a, new Quaternion());
      expect([got.x, got.y, got.z, got.w]).toEqual([want.x, want.y, want.z, want.w]);
    }
  });
});
