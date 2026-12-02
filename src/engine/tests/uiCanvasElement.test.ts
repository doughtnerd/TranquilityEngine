import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Engine, Input } from "../index";
import { UICanvasElement } from "../ui/components";
import { World } from "../core/World";
import { UICore } from "../ui/UICore";
import { Assets } from "../scene/Assets";
import { buildUI, byId, loadUITestSupport } from "./uiMarkup";

// ADR 0667: a <canvas> element draws what its script records through its 2D context, laid out at its attribute size and
// always in its own layer.

const DT = 1 / 60;
let engine: Engine;
const cores: UICore[] = [];

beforeEach(async () => {
  Input.reset();
  engine = await Engine.create({ headless: true });
  await loadUITestSupport();
});

afterEach(() => {
  for (const c of cores.splice(0)) c.dispose();
  engine.step(DT);
  engine.dispose();
  Assets.clearSources();
  Input.reset();
});

async function laidOut(): Promise<UICore> {
  const c = new UICore({ interactive: false });
  cores.push(c);
  await c.ready;
  c.sync(World.require(), 1280, 720, DT);
  return c;
}

function chart(markup = `<canvas id="map" width="160" height="80"/>`) {
  const ui = buildUI(`<Canvas>${markup}</Canvas>`);
  const el = ui.query("#map")!;
  return { ui, el, map: byId(ui, "map", UICanvasElement), ctx: el.getContext("2d")! };
}

describe("a <canvas> element's 2D context (ADR 0667)", () => {
  it("records the calls as a display list, styles only when they change", () => {
    const { map, ctx } = chart();
    ctx.fillStyle = "#ff0000";
    ctx.fillStyle = "#ff0000";
    ctx.beginPath();
    ctx.arc(80, 40, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.save();
    ctx.translate(5, 6);
    ctx.lineWidth = 2;
    ctx.strokeRect(0, 0, 10, 10);
    ctx.restore();
    ctx.font = "bold 12px Inter";
    ctx.textAlign = "center";
    ctx.fillText("N", 80, 12);
    ctx.drawImage("asset:images/flag.png", 1, 2, 16, 16);
    expect(map.drawing.commands).toEqual([
      { op: "fillStyle", value: "#ff0000" },
      { op: "beginPath" },
      { op: "arc", x: 80, y: 40, radius: 10, startAngle: 0, endAngle: Math.PI * 2, counterclockwise: false },
      { op: "fill" },
      { op: "save" },
      { op: "translate", x: 5, y: 6 },
      { op: "lineWidth", value: 2 },
      { op: "strokeRect", x: 0, y: 0, width: 10, height: 10 },
      { op: "restore" },
      { op: "font", value: "bold 12px Inter" },
      { op: "textAlign", value: "center" },
      { op: "fillText", text: "N", x: 80, y: 12, maxWidth: null },
      { op: "drawImage", image: "asset:images/flag.png", x: 1, y: 2, width: 16, height: 16 },
    ]);
    // State reads back as set, and restore put the line width back.
    expect([ctx.fillStyle, ctx.lineWidth, ctx.textAlign]).toEqual(["#ff0000", 1, "center"]);
  });

  it("ignores calls Canvas2D ignores: non-finite numbers, a line width that isn't positive, an alpha outside 0..1", () => {
    const { map, ctx } = chart();
    ctx.fillRect(Number.NaN, 0, 1, 1);
    ctx.arc(0, 0, -1, 0, 1);
    ctx.lineWidth = 0;
    ctx.globalAlpha = 2;
    ctx.restore(); // nothing saved
    expect(map.drawing.commands).toEqual([]);
  });

  it("starts a new list with a new frame's drawing, bumping the version; a frame that draws nothing keeps the last", () => {
    const { map, ctx } = chart();
    ctx.fillStyle = "#00ff00";
    ctx.fillRect(0, 0, 10, 10);
    const first = map.drawing.commands;
    const v1 = map.drawing.version;
    engine.step(DT);
    expect(map.drawing.commands).toBe(first);
    expect(map.drawing.version).toBe(v1);
    ctx.fillRect(20, 20, 5, 5);
    // Replaced, not added to; the fill colour the last frame left is set first.
    expect(map.drawing.commands).toEqual([{ op: "fillStyle", value: "#00ff00" }, { op: "fillRect", x: 20, y: 20, width: 5, height: 5 }]);
    expect(map.drawing.commands).not.toBe(first);
    expect(first).toHaveLength(2); // the last list is left as it was, for whoever still holds it
    expect(map.drawing.version).toBeGreaterThan(v1);
  });

  it("starts the list again on a clear over the whole drawing, and carries a saved state into the next frame", () => {
    const { map, ctx } = chart();
    ctx.fillRect(0, 0, 10, 10);
    ctx.scale(2, 2);
    const v = map.drawing.version;
    ctx.clearRect(0, 0, 80, 40); // the whole 160 × 80 through the scale
    expect(map.drawing.commands).toEqual([{ op: "setTransform", matrix: [2, 0, 0, 2, 0, 0] }]);
    expect(map.drawing.version).toBeGreaterThan(v);
    ctx.clearRect(0, 0, 10, 10); // a part: recorded
    expect(map.drawing.commands.at(-1)).toEqual({ op: "clearRect", x: 0, y: 0, width: 10, height: 10 });

    ctx.resetTransform();
    ctx.fillStyle = "#123456";
    ctx.save();
    ctx.fillStyle = "#abcdef";
    engine.step(DT);
    ctx.restore(); // saved last frame: this list sets the state back instead
    expect(map.drawing.commands).toEqual([
      { op: "fillStyle", value: "#abcdef" },
      { op: "fillStyle", value: "#123456" },
      { op: "strokeStyle", value: "#000000" },
      { op: "font", value: "10px sans-serif" },
      { op: "textAlign", value: "start" },
      { op: "textBaseline", value: "alphabetic" },
      { op: "lineWidth", value: 1 },
      { op: "globalAlpha", value: 1 },
      { op: "setTransform", matrix: [1, 0, 0, 1, 0, 0] },
    ]);
  });

  it("is reached from its hosted element; other elements and other kinds have none", () => {
    const { ui, el } = chart(`<canvas id="map"/><div id="box"/>`);
    expect(el.getContext("2d")).toBe(el.getContext("2d"));
    expect(ui.query("#box")!.getContext("2d")).toBeNull();
    expect(el.getContext("webgl" as "2d")).toBeNull();
  });
});

describe("a <canvas> element in the UI core (ADR 0667)", () => {
  it("lays out at its width and height attributes, its drawing that size, in its own layer", async () => {
    const { map } = chart();
    const core = await laidOut();
    const e = core.elements().find((x) => x.comp === map)!;
    expect([e.kind, e.width, e.height]).toEqual(["drawing", 160, 80]);
    expect([map.pixelWidth, map.pixelHeight]).toEqual([160, 80]);
    expect(e.layer).toBe(map);
  });

  it("is 300 × 150 without attributes, and styles size its box without changing its drawing's size", async () => {
    const plain = chart(`<canvas id="map"/>`).map;
    const styled = buildUI(`<Canvas><canvas id="s" width="160" height="80" style="width: 320px; height: 40px"/></Canvas>`);
    const s = byId(styled, "s", UICanvasElement);
    const core = await laidOut();
    const box = (c: UICanvasElement) => core.elements().find((x) => x.comp === c)!;
    expect([box(plain).width, box(plain).height, plain.pixelWidth, plain.pixelHeight]).toEqual([300, 150, 300, 150]);
    expect([box(s).width, box(s).height, s.pixelWidth, s.pixelHeight]).toEqual([320, 40, 160, 80]);
  });

  it("draws without touching layout: a new drawing leaves the core's layout version alone", async () => {
    const { ctx } = chart();
    const core = await laidOut();
    const before = core.layoutVersion;
    ctx.fillRect(0, 0, 5, 5);
    core.sync(World.require(), 1280, 720, DT);
    expect(core.layoutVersion).toBe(before);
  });
});
