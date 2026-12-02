// The Babylon backend's shoreline-bake rays (ADR 0663 §2), on the NullEngine: only the asked Components' "meshes"
// drawings are hit, through their world matrices (instances and mirrored nodes included), and a ray starting inside a
// box is told apart.
import { NullEngine } from "@babylonjs/core/Engines/nullEngine.js";
import { CreateBox } from "@babylonjs/core/Meshes/Builders/boxBuilder.js";
import { CreateGround } from "@babylonjs/core/Meshes/Builders/groundBuilder.js";
import "@babylonjs/core/Meshes/instancedMesh.js";
import { Scene } from "@babylonjs/core/scene.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Component } from "../../core/Component";
import type { DownRayGrid } from "../downRays";
import { castRaysDownOnDrawn } from "./downRayCast";
import type { EditorDrawn } from "./editorContext";
import { PICK_ORDER } from "./feature";

/** One ray at each of x = -4.5 … 4.5 (z = 0), from y 5 down to y -20. */
const ROW: DownRayGrid = { originX: -4.5, originZ: 0, iStep: [1, 0], jStep: [0, 1], columns: 10, rowStart: 0, rowEnd: 1, top: 5, bottom: -20 };
const component = (name: string) => ({ name }) as unknown as Component;

describe("castRaysDownOnDrawn (ADR 0663 §2)", () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  it("hits only the asked Components' meshes, through their world matrices", () => {
    const floor = CreateGround("floor", { width: 20, height: 20 }, scene);
    floor.position.y = -3;
    const rock = CreateBox("rock", { size: 2 }, scene);
    rock.position.set(2, -1, 0); // top at y 0, x 1..3
    const floorC = component("floor"), rockC = component("rock");
    const drawn: EditorDrawn[] = [
      { component: floorC, shape: { kind: "meshes", meshes: [floor] }, order: PICK_ORDER.depthTested },
      { component: rockC, shape: { kind: "meshes", meshes: [rock] }, order: PICK_ORDER.depthTested },
    ];
    const both = castRaysDownOnDrawn(drawn, ROW, new Set([floorC, rockC]));
    expect(Array.from(both.height, (y) => Math.round(y * 1000) / 1000)).toEqual([-3, -3, -3, -3, -3, -3, 0, 0, -3, -3]);
    expect([...both.inside]).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    const floorOnly = castRaysDownOnDrawn(drawn, ROW, new Set([floorC]));
    expect([...floorOnly.height].every((y) => Math.abs(y + 3) < 1e-5)).toBe(true);
    expect([...castRaysDownOnDrawn(drawn, ROW, new Set()).height].every(Number.isNaN)).toBe(true);
  });

  it("tells a ray starting inside a box that rises above the start, instanced or mirrored", () => {
    const source = CreateBox("wall", { size: 10 }, scene);
    source.position.set(-3, 0, 0); // x -8..2
    source.scaling.y = 1.2; // y -6..6: above the rays' start
    const instance = source.createInstance("wall2");
    instance.position.set(7, 0, 0); // x 2..12
    instance.scaling.y = -1.2; // mirrored: its faces still face out
    const a = component("a"), b = component("b");
    const drawn: EditorDrawn[] = [
      { component: a, shape: { kind: "meshes", meshes: [source] }, order: PICK_ORDER.depthTested },
      { component: b, shape: { kind: "meshes", meshes: [instance] }, order: PICK_ORDER.depthTested },
    ];
    const hits = castRaysDownOnDrawn(drawn, ROW, new Set([a]));
    expect([...hits.inside]).toEqual([1, 1, 1, 1, 1, 1, 1, 0, 0, 0]);
    const mirrored = castRaysDownOnDrawn(drawn, ROW, new Set([b]));
    expect([...mirrored.inside]).toEqual([0, 0, 0, 0, 0, 0, 0, 1, 1, 1]);
  });

  it("ignores drawings that aren't meshes, and hidden meshes", () => {
    const quad = CreateGround("sprite", { width: 20, height: 20 }, scene);
    const hidden = CreateGround("hidden", { width: 20, height: 20 }, scene);
    hidden.isVisible = false;
    const c = component("c");
    const drawn: EditorDrawn[] = [
      { component: c, shape: { kind: "quad", mesh: quad }, order: 0 },
      { component: c, shape: { kind: "meshes", meshes: [hidden] }, order: PICK_ORDER.depthTested },
    ];
    expect([...castRaysDownOnDrawn(drawn, ROW, new Set([c])).height].every(Number.isNaN)).toBe(true);
  });
});
