// ADR 0783 §4 (D35): the depth chain. Its maths through the JavaScript twin of the KSL its kernel compiles (where each
// level is, a texel's seed, the reduction), a chain built with them whose level 5 holds each grid tile's nearest and
// farthest depth; and its CPU side on a recording device: one dispatch a level over that level's texels, parameters
// written on a resize only, the bind group made again only for a new depth texture, nothing made in a steady frame.
import { describe, expect, it } from "vitest";
import { CHAIN_EMPTY, CHAIN_LEVELS, CHAIN_MATH, chainSize, DepthChain, DEPTH_CHAIN_KERNEL } from "./depthChain";
import { fakeGpu } from "./fakeGpu.testSupport";
import { GRID_TILE } from "./layout";

const js = CHAIN_MATH.js();
type F = (...a: (number | boolean | number[])[]) => unknown;
const offset = js.fn("mlChainOffset") as F as (level: number, w: number, h: number) => number;
const seed = js.fn("mlChainSeed") as F as (depth: number, inside: boolean, far: number) => number[];
const reduce = js.fn("mlChainReduce") as F as (a: number[], b: number[], c: number[], d: number[]) => number[];

/** Builds the chain of `depth` (row-major, `width` × `height`) as the kernels do, with the KSL functions. */
function build(depth: Float32Array, width: number, height: number): { chain: number[][]; size: ReturnType<typeof chainSize> } {
  const size = chainSize(width, height);
  const chain: number[][] = new Array(size.texels);
  for (let y = 0; y < size.height; y++) {
    for (let x = 0; x < size.width; x++) {
      const inside = x < width && y < height;
      chain[y * size.width + x] = seed(inside ? depth[y * width + x]! : 0, inside, 1e4);
    }
  }
  for (let k = 1; k < CHAIN_LEVELS; k++) {
    const w = size.width >> k;
    const pw = size.width >> (k - 1);
    const below = offset(k - 1, size.width, size.height);
    for (let y = 0; y < size.height >> k; y++) {
      for (let x = 0; x < w; x++) {
        const a = below + 2 * y * pw + 2 * x;
        chain[offset(k, size.width, size.height) + y * w + x] = reduce(chain[a]!, chain[a + 1]!, chain[a + pw]!, chain[a + pw + 1]!);
      }
    }
  }
  return { chain, size };
}

describe("the chain's layout", () => {
  it("rounds level 0 up to whole grid tiles, so level 5 has one texel a tile", () => {
    const s = chainSize(1707, 960);
    expect(s).toMatchObject({ width: 1728, height: 960 });
    expect(s.width >> (CHAIN_LEVELS - 1)).toBe(Math.ceil(1707 / GRID_TILE));
    expect(s.height >> (CHAIN_LEVELS - 1)).toBe(Math.ceil(960 / GRID_TILE));
  });
  it("places the levels end to end, filling the chain", () => {
    const { width, height, texels } = chainSize(300, 170);
    let at = 0;
    for (let k = 0; k < CHAIN_LEVELS; k++) {
      expect(offset(k, width, height)).toBe(at);
      at += (width >> k) * (height >> k);
    }
    expect(at).toBe(texels);
  });
  it("is the spike's 17.5 MB at 1707 × 960 (D35)", () => {
    expect((chainSize(1707, 960).texels * 8) / 1e6).toBeCloseTo(17.7, 1);
  });
});

describe("the chain's texels", () => {
  it("seed a pixel with its depth, and sky or a texel past the viewport as empty", () => {
    expect(seed(12.5, true, 500)).toEqual([12.5, 12.5]);
    expect(seed(0, true, 500)).toEqual([CHAIN_EMPTY, 0]);
    expect(seed(5, false, 500)).toEqual([CHAIN_EMPTY, 0]);
  });
  it("take the far plane as sky: the geometry pass clears view depth to the camera's maxZ (depth isn't reversed)", () => {
    expect(seed(500, true, 500)).toEqual([CHAIN_EMPTY, 0]);
    expect(seed(499.99, true, 500)).toEqual([CHAIN_EMPTY, 0]);
    expect(seed(499, true, 500)).toEqual([499, 499]);
    // A camera with no far plane (maxZ 0) clears to 0, which is sky as well.
    expect(seed(0, true, 0)).toEqual([CHAIN_EMPTY, 0]);
    expect(seed(1e6, true, 0)).toEqual([1e6, 1e6]);
  });
  it("reduce to the nearest and the farthest, ignoring empty texels", () => {
    expect(reduce([3, 3], [7, 7], [CHAIN_EMPTY, 0], [5, 5])).toEqual([3, 7]);
  });
  it("hold each grid tile's nearest and farthest depth at level 5", () => {
    const width = 100;
    const height = 70;
    const depth = new Float32Array(width * height);
    let s = 1;
    for (let i = 0; i < depth.length; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      depth[i] = s % 7 === 0 ? 0 : 1 + (s % 1000) / 10;
    }
    const { chain, size } = build(depth, width, height);
    const top = offset(CHAIN_LEVELS - 1, size.width, size.height);
    for (let ty = 0; ty < Math.ceil(height / GRID_TILE); ty++) {
      for (let tx = 0; tx < Math.ceil(width / GRID_TILE); tx++) {
        let near = CHAIN_EMPTY;
        let far = 0;
        for (let y = ty * GRID_TILE; y < Math.min(height, ty * GRID_TILE + GRID_TILE); y++) {
          for (let x = tx * GRID_TILE; x < Math.min(width, tx * GRID_TILE + GRID_TILE); x++) {
            const d = depth[y * width + x]!;
            if (d > 0) {
              near = Math.min(near, d);
              far = Math.max(far, d);
            }
          }
        }
        const texel = chain[top + ty * (size.width >> (CHAIN_LEVELS - 1)) + tx]!;
        expect(texel[0]).toBeCloseTo(near, 4);
        expect(texel[1]).toBeCloseTo(far, 4);
      }
    }
  });
});

describe("DepthChain on a device", () => {
  it("records one dispatch a level, over that level's texels, in one pass", () => {
    const gpu = fakeGpu();
    const chain = new DepthChain(gpu.device, gpu.commands, 1920, 1080);
    const enc = gpu.encoder();
    chain.encode(enc, "depth view", 1, 1707, 960, 500);
    const dispatches = enc.log.filter((l) => l.startsWith("dispatch"));
    expect(dispatches).toHaveLength(CHAIN_LEVELS);
    expect(enc.log.filter((l) => l.startsWith("pipeline"))).toEqual(DEPTH_CHAIN_KERNEL.entryPoints.map((e) => `pipeline ${e}`));
    const { width, height } = chainSize(1707, 960);
    for (let k = 0; k < CHAIN_LEVELS; k++) {
      const [, x, y] = dispatches[k]!.split(" ").map(Number);
      const groups = Math.ceil(((width >> k) * (height >> k)) / DEPTH_CHAIN_KERNEL.workgroup);
      expect(x! * y!).toBeGreaterThanOrEqual(groups);
      expect(x! * y! - groups).toBeLessThan(x!);
    }
    expect(enc.log[0]).toBe("begin");
    expect(enc.log.at(-1)).toBe("end");
  });
  it("is sized for its largest viewport, and refuses a larger one", () => {
    const gpu = fakeGpu();
    const chain = new DepthChain(gpu.device, gpu.commands, 1920, 1080);
    expect(chain.buffer).toMatchObject({ size: chainSize(1920, 1080).texels * 8 });
    expect(() => chain.encode(gpu.encoder(), "d", 1, 1921, 1080, 500)).toThrow(/passes/);
  });
  it("writes its parameters on a resize only, and binds a new depth texture only when it changes", () => {
    const gpu = fakeGpu();
    const chain = new DepthChain(gpu.device, gpu.commands, 1920, 1080);
    chain.encode(gpu.encoder(), "depth A", 1, 1280, 720, 500);
    expect(gpu.commands.writes).toHaveLength(1);
    expect(gpu.commands.writes[0]!.words.slice(0, 4)).toEqual([1280, 736, 1280, 720]);
    expect(new Float32Array(new Uint32Array(gpu.commands.writes[0]!.words).buffer)[4]).toBe(500);
    const made = gpu.made.length;
    for (let f = 0; f < 5; f++) chain.encode(gpu.encoder(), "depth A", 1, 1280, 720, 500);
    expect(gpu.made.length).toBe(made);
    expect(gpu.commands.writes).toHaveLength(1);
    chain.encode(gpu.encoder(), "depth B", 2, 1280, 720, 500);
    expect(gpu.made.slice(made)).toEqual(["createBindGroup"]);
    expect(gpu.groups.at(-1)!.entries[1]!.resource).toBe("depth B");
    chain.encode(gpu.encoder(), "depth B", 2, 1707, 960, 500);
    expect(gpu.commands.writes).toHaveLength(2);
    chain.encode(gpu.encoder(), "depth B", 2, 1707, 960, 800); // a new far plane: sky moves with it
    expect(gpu.commands.writes).toHaveLength(3);
    expect(chain.levelSize).toMatchObject({ width: 1728, height: 960 });
  });
  it("frees its buffers", () => {
    const gpu = fakeGpu();
    new DepthChain(gpu.device, gpu.commands, 64, 64).dispose();
    expect(gpu.buffers.every((b) => b.destroyed)).toBe(true);
  });
});
