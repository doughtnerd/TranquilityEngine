#!/usr/bin/env node
// The reference harness's cameras fixture (task V1, ruling R85): basic3d's content (its objects, materials, textures
// and model, made by fixtures/basic3d.mjs's own functions) seen by three cameras whose rectangles overlap on the canvas,
// so a camera drawn over another needs targets of its own: the main camera over the whole canvas; an inset in the top
// right with a background colour of its own (it covers what is under it); and an overlay in the bottom left with no
// background (`backgroundColor` null on a camera after the first: it does not clear, the main camera's picture shows
// where it draws nothing). A second scene, `split`, holds a split-screen pair (rectangles that only touch, which share
// the targets). This script makes every file of `fixtures/cameras3d/` but its README.
//
//   node tools/render-core-frame/fixtures/cameras3d.mjs [--check]
//
// writes the files (or, with --check, says which differ from what it would write: exit 1). It refuses a layout in which
// an object leaves the main camera's frame at a harness station or hides behind another (basic3d's `layoutProblems`:
// the main camera is basic3d's).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { isMainModule } from "../../isMainModule.mjs";
import * as basic3d from "./basic3d.mjs";

/** Where the fixture's files go. */
export const FIXTURE_DIR = fileURLToPath(new URL("./cameras3d/", import.meta.url));

/**
 * The cameras of the main scene, in depth order: `{ id, name, position, yaw, pitch, depth, viewportPosition,
 * viewportSize, backgroundColor, tests }`. Viewport fractions from the canvas's bottom left (the engine's, as Unity's).
 */
export function cameras() {
  return [
    { id: "camera", name: "Camera", position: basic3d.CAMERA.position, yaw: 0, pitch: basic3d.CAMERA.pitch, depth: 0, viewportPosition: [0, 0], viewportSize: [1, 1], backgroundColor: null, tests: "the main view over the whole canvas, its background the project's colour (basic3d's camera)" },
    { id: "inset-camera", name: "Inset Camera", position: [5.5, 4.5, -3], yaw: -55, pitch: 28, depth: 1, viewportPosition: [0.66, 0.62], viewportSize: [0.32, 0.34], backgroundColor: "#2b2f45", tests: "a picture-in-picture over the main view with a background of its own: its rectangle is its picture alone (own targets, composed over the main view, replacing it)" },
    { id: "overlay-camera", name: "Overlay Camera", position: [0, 1.4, -6.5], yaw: 0, pitch: 14, depth: 2, viewportPosition: [0.02, 0.04], viewportSize: [0.3, 0.34], backgroundColor: null, tests: "a camera over the main view with no background: where it draws nothing the main view shows through (own targets, drawn over by its coverage)" },
  ];
}

/** The split scene's two cameras: the left and right halves of the canvas, touching at the middle. */
export function splitCameras() {
  return [
    { id: "left-camera", name: "Left Camera", position: [-1.5, 2.5, -8], yaw: 8, pitch: 12, depth: 0, viewportPosition: [0, 0], viewportSize: [0.5, 1], backgroundColor: null, tests: "split screen, left half: rectangles that only touch share the targets" },
    { id: "right-camera", name: "Right Camera", position: [1.5, 2.5, -8], yaw: -8, pitch: 12, depth: 1, viewportPosition: [0.5, 0], viewportSize: [0.5, 1], backgroundColor: "#4a3f5c", tests: "split screen, right half, a background of its own" },
  ];
}

/** Whether two cameras' rectangles (viewport fractions) share area. */
export function overlaps(a, b) {
  const [ax, ay] = a.viewportPosition, [aw, ah] = a.viewportSize, [bx, by] = b.viewportPosition, [bw, bh] = b.viewportSize;
  return ax < bx + bw && bx < ax + aw && ay < by + bh && by < ay + ah;
}

const cameraNode = (c) => {
  const data = { projection: "perspective", fieldOfView: basic3d.CAMERA.fieldOfView, depth: c.depth };
  if (c.viewportPosition.some((v) => v !== 0)) data.viewportPosition = c.viewportPosition;
  if (c.viewportSize.some((v) => v !== 1)) data.viewportSize = c.viewportSize;
  if (c.backgroundColor) data.backgroundColor = c.backgroundColor;
  return {
    id: c.id,
    name: c.name,
    components: [
      { type: "engine.Transform", data: { position: c.position, rotation: basic3d.yawPitch(c.yaw, c.pitch) } },
      { type: "engine.Camera", data },
      { type: "engine.PostProcessing", data: {} },
    ],
  };
};

/** A scene of basic3d's content seen by `list`'s cameras. */
function sceneWith(list) {
  const base = basic3d.scene();
  const nodes = base.nodes.filter((n) => n.id !== "camera");
  return { ...base, nodes: [...list.map(cameraNode), ...nodes] };
}

/** The main scene's JSON: basic3d's, its camera replaced by the three of `cameras()`. */
export function scene() {
  return sceneWith(cameras());
}

/** The split scene's JSON. */
export function splitScene() {
  return sceneWith(splitCameras());
}

/** project.json: basic3d's under another name. */
export function project() {
  return { ...basic3d.project(), name: "Render core fixture: cameras 3D" };
}

const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** Every file the script makes: project path → its bytes (a Buffer) or text. */
export function files() {
  const out = new Map();
  for (const [path, data] of basic3d.files()) {
    if (path === "project.json" || path.startsWith("scenes/")) continue;
    out.set(path, data);
  }
  out.set("project.json", json(project()));
  out.set("scenes/main.scene.json", json(scene()));
  out.set("scenes/split.scene.json", json(splitScene()));
  return out;
}

/** The files under `dir` that differ from what the script makes (a PNG is compared by its pixels, not its bytes). */
export async function differences(dir = FIXTURE_DIR) {
  const out = [];
  for (const [path, want] of files()) {
    const full = join(dir, path);
    if (!existsSync(full)) {
      out.push(`${path}: missing`);
      continue;
    }
    const have = readFileSync(full);
    if (path.endsWith(".png")) {
      const [a, b] = [await basic3d.decodeOwnPng(have), await basic3d.decodeOwnPng(want)];
      if (a.width !== b.width || a.height !== b.height || !Buffer.from(a.rgba).equals(Buffer.from(b.rgba))) out.push(`${path}: other pixels`);
    } else if (have.toString("utf8").replaceAll("\r\n", "\n") !== String(want)) out.push(`${path}: other text`);
  }
  return out;
}

export async function main(argv) {
  const problems = basic3d.layoutProblems();
  if (problems.length) {
    console.error(`[cameras3d] the layout does not hold:\n  ${problems.join("\n  ")}`);
    return 1;
  }
  if (argv.includes("--check")) {
    const diff = await differences();
    for (const d of diff) console.error(`[cameras3d] ${d}`);
    return diff.length ? 1 : 0;
  }
  for (const [path, data] of files()) {
    const full = join(FIXTURE_DIR, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, data);
  }
  console.log(`[cameras3d] wrote ${files().size} files to ${FIXTURE_DIR}`);
  return 0;
}

if (isMainModule(import.meta.url)) main(process.argv.slice(2)).then((code) => process.exit(code));
