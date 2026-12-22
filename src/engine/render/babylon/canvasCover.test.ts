// ADR 0821 (gap 17): the canvas's kept picture and the frames drawn off the canvas, driven as the renderer drives
// them (cover before a frame, keep or show after it) against a stand-in for the WebGPU device that records its calls.
import { describe, expect, it } from "vitest";
import { CanvasCover, canvasCover, type CoverEngine } from "./canvasCover";

interface Tex {
  label: string;
  width: number;
  height: number;
  destroyed: boolean;
  createView(): object;
  destroy(): void;
}

function standInEngine() {
  const log: string[] = [];
  const texture = (label: string, width: number, height: number): Tex => ({
    label,
    width,
    height,
    destroyed: false,
    createView() {
      return { of: this };
    },
    destroy() {
      this.destroyed = true;
      log.push(`destroy ${label}`);
    },
  });
  const encoder = (name: string) => ({
    copyTextureToTexture(from: { texture: Tex }, to: { texture: Tex }, size: { width: number; height: number }) {
      log.push(`${name}: copy ${from.texture.label} > ${to.texture.label} ${size.width}x${size.height}`);
    },
    beginRenderPass(d: { colorAttachments: { view: { of: Tex } }[] }) {
      log.push(`${name}: pass onto ${d.colorAttachments[0]!.view.of.label}`);
      return { setPipeline() {}, setBindGroup: (_i: number, g: { picture: Tex }) => log.push(`${name}: draws ${g.picture.label}`), draw() {}, end() {} };
    },
    finish: () => name,
  });
  const s = {
    log,
    canvas: { width: 800, height: 600 },
    made: [] as Tex[],
    engine: {
      isWebGPU: true,
      _device: {
        createTexture(d: { label: string; size: { width: number; height: number } }) {
          const t = texture(d.label.includes("picture") ? "picture" : "work", d.size.width, d.size.height);
          s.made.push(t);
          return t;
        },
        createShaderModule: () => ({}),
        createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
        createSampler: () => ({}),
        createBindGroup: (d: { entries: { resource: unknown }[] }) => ({ picture: (d.entries[1]!.resource as { of: Tex }).of }),
        createCommandEncoder: () => encoder("own"),
        queue: { submit: (buffers: unknown[]) => log.push(`submit ${buffers.join()}`) },
      },
      _context: { getCurrentTexture: () => texture("canvas", s.canvas.width, s.canvas.height) },
      _options: { swapChainFormat: "bgra8unorm" },
      _renderEncoder: encoder("frame"),
      _endCurrentRenderPass: () => log.push("end pass"),
      _mycoMainTarget: null as Tex | null,
      _mycoMainDrawn: null as Tex | null,
    },
  };
  return s;
}

/** A frame as the engine draws it: its main pass takes the target the patch gives it. */
function drawMain(s: ReturnType<typeof standInEngine>): void {
  s.engine._mycoMainDrawn = s.engine._mycoMainTarget ?? s.engine._context.getCurrentTexture();
}

describe("the canvas cover (ADR 0821, gap 17)", () => {
  it("keeps each frame drawn onto the canvas as a copy", () => {
    const s = standInEngine();
    const cover = new CanvasCover(s.engine as unknown as CoverEngine);
    expect(cover.hasPicture).toBe(false);
    expect(cover.cover(false, 800, 600)).toBe(false);
    drawMain(s);
    cover.keep();
    expect(cover.hasPicture).toBe(true);
    expect(s.log).toEqual(["end pass", "frame: copy canvas > picture 800x600"]);
    cover.cover(false, 800, 600);
    drawMain(s);
    cover.keep();
    expect(s.made).toHaveLength(1); // the same picture texture
  });

  it("keeps nothing in a frame that didn't draw the canvas", () => {
    const s = standInEngine();
    const cover = new CanvasCover(s.engine as unknown as CoverEngine);
    cover.cover(false, 800, 600);
    cover.keep(); // a graph rebuild's frame: no main pass
    expect(cover.hasPicture).toBe(false);
    expect(s.log).toEqual([]);
  });

  it("covers nothing before a picture exists", () => {
    const s = standInEngine();
    const cover = new CanvasCover(s.engine as unknown as CoverEngine);
    expect(cover.cover(true, 800, 600)).toBe(false);
    expect(s.engine._mycoMainTarget).toBeNull();
  });

  it("draws covered frames into a texture of the canvas's size and shows the kept picture on the canvas", () => {
    const s = standInEngine();
    const cover = new CanvasCover(s.engine as unknown as CoverEngine);
    cover.cover(false, 800, 600);
    drawMain(s);
    cover.keep();
    s.log.length = 0;
    // The tier changed the render scale: the drawing buffer is 600x450 now, and the browser cleared the canvas.
    s.canvas = { width: 600, height: 450 };
    expect(cover.cover(true, 600, 450)).toBe(true);
    expect(s.engine._mycoMainTarget).toMatchObject({ label: "work", width: 600, height: 450 });
    drawMain(s);
    cover.keep(); // a covered frame's main pass drew the work texture: not the picture
    cover.show();
    expect(s.log).toEqual(["own: pass onto canvas", "own: draws picture", "submit own"]);
    expect(s.made.find((t) => t.label === "picture")).toMatchObject({ width: 800, height: 600, destroyed: false });
  });

  it("goes back onto the canvas, frees the work texture and keeps the new tier's first frame", () => {
    const s = standInEngine();
    const cover = new CanvasCover(s.engine as unknown as CoverEngine);
    cover.cover(false, 800, 600);
    drawMain(s);
    cover.keep();
    s.canvas = { width: 600, height: 450 };
    cover.cover(true, 600, 450);
    drawMain(s);
    cover.show();
    s.log.length = 0;
    expect(cover.cover(false, 600, 450)).toBe(false);
    expect(s.engine._mycoMainTarget).toBeNull();
    drawMain(s);
    cover.keep();
    expect(s.log).toEqual(["destroy work", "destroy picture", "end pass", "frame: copy canvas > picture 600x450"]);
  });

  it("makes the work texture again when the canvas is resized during the wait", () => {
    const s = standInEngine();
    const cover = new CanvasCover(s.engine as unknown as CoverEngine);
    cover.cover(false, 800, 600);
    drawMain(s);
    cover.keep();
    cover.cover(true, 800, 600);
    const first = s.engine._mycoMainTarget;
    cover.cover(true, 1024, 768);
    expect(first).toMatchObject({ destroyed: true });
    expect(s.engine._mycoMainTarget).toMatchObject({ width: 1024, height: 768 });
  });

  it("is only made for an engine that can draw off its canvas", () => {
    expect(canvasCover({ isWebGPU: false })).toBeNull();
    expect(canvasCover({ isWebGPU: true })).toBeNull(); // a Babylon without the internals
    expect(canvasCover(standInEngine().engine)).not.toBeNull();
  });
});
