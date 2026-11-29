// The rotation field (ADR 0165): a quaternion shown through a rotation codec, one box per axis, a dash where the
// selection differs, and a row toggle between radians, degrees and raw x, y, z, w.
import type { VNode } from "preact";
import { describe, expect, it } from "vitest";
import { Quaternion } from "../../engine";
import { rotationCodec } from "../fields/rotationCodec";
import { NumberInput } from "../widgets/NumberInput";
import { RotationField } from "./RotationField";

const radians = rotationCodec("radians");

/** The NumberInput boxes in a rendered RotationField. */
function boxes(node: VNode): VNode<{ value: number | null; label: string; onCommit: (n: number) => void }>[] {
  const found: VNode<{ value: number | null; label: string; onCommit: (n: number) => void }>[] = [];
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== "object" || !("props" in n)) return;
    const v = n as VNode<{ children?: unknown }>;
    if (v.type === NumberInput) found.push(v as never);
    walk(v.props.children);
  };
  walk(node);
  return found;
}

/** The view toggle button in a rendered RotationField. */
function toggleOf(node: VNode): VNode<{ onClick: () => void }> {
  let found: VNode<{ onClick: () => void }> | null = null;
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (!n || typeof n !== "object" || !("props" in n)) return;
    const v = n as VNode<{ children?: unknown; class?: string }>;
    if (v.type === "button" && v.props.class === "rotation-view") found = v as never;
    walk(v.props.children);
  };
  walk(node);
  return found!;
}

describe("RotationField", () => {
  it("shows a dash for axes that differ and commits each node's own rotation", () => {
    const a = Quaternion.euler(0, 0.5, 0), b = Quaternion.euler(0.25, 0.5, 0);
    let committed: Quaternion[] = [];
    const vnode = RotationField({ values: [a, b], label: "rotation", onCommit: (next) => (committed = next) }) as VNode;
    const inputs = boxes(vnode);
    expect(inputs.map((i) => i.props.value)).toEqual([null, 0.5, 0]);
    inputs[2].props.onCommit(1);
    expect(committed.map((q) => radians.read(q))).toEqual([
      [0, 0.5, 1],
      [0.25, 0.5, 1],
    ]);
  });

  it("shows four boxes in the quaternion view, and a row's toggle overrides the view for the session", () => {
    const q = Quaternion.identity;
    expect(boxes(RotationField({ values: [q], view: "quaternion", label: "r", onCommit: () => {} }) as VNode)).toHaveLength(4);
    const row = () => RotationField({ values: [Quaternion.rotateY(Math.PI / 2)], label: "r", toggleKey: "test.Row.rotation", onCommit: () => {} }) as VNode;
    expect(boxes(row()).map((i) => i.props.value)).toEqual([0, 1.570796, 0]); // radians until toggled
    toggleOf(row()).props.onClick();
    expect(boxes(row()).map((i) => i.props.value)).toEqual([0, 90, 0]);
    // Another row keeps its own view.
    expect(boxes(RotationField({ values: [Quaternion.rotateY(Math.PI / 2)], label: "r", toggleKey: "test.Other.rotation", onCommit: () => {} }) as VNode).map((i) => i.props.value)).toEqual([0, 1.570796, 0]);
  });
});
