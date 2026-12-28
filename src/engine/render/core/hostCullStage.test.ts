// The GPU instance cull as a stage a feed asks for (task F25; `CoreHost.requestStages`): `FRAME_FLAGS.GPU_CULLING`
// is in the flags of the frame it was asked for, on a core frame only.
import { afterEach, describe, expect, it, vi } from "vitest";
import { FRAME_FLAGS, FRAME_SETTINGS } from "./abi";
import { CoreHost } from "./CoreHost";
import { renderCoreSwitches } from "./flags";

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
  renderCoreSwitches.extraction = false;
  vi.restoreAllMocks();
});

/** A host whose one feed asks for `ask()` in its prepare, and the flags each of its frames hands the core. */
async function asking(ask: () => number, wholeFrame: boolean): Promise<{ frame: (n: number) => void; flags: number[] }> {
  const host = await CoreHost.create([{ part: null, prepare: (h) => h.requestStages(ask()), write() {}, apply() {}, detach() {} }], { wholeFrame });
  made.push(host);
  const flags: number[] = [];
  const frameBegin = host.memory.call.frame_begin;
  vi.spyOn(host.memory.call, "frame_begin").mockImplementation((at: number, settingsAt: number) => {
    flags.push(host.memory.data.getUint32(settingsAt + FRAME_SETTINGS.fields.flags.offset, true));
    return frameBegin(at, settingsAt);
  });
  return { frame: (n) => void host.frame({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0] }), flags };
}

describe("the GPU instance cull's stage (F25)", () => {
  it("is set in a core frame's flags for the frame a feed asked for it", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let ask = 0;
    const { frame, flags } = await asking(() => ask, true);
    frame(1);
    ask = FRAME_FLAGS.GPU_CULLING;
    frame(2);
    ask = FRAME_FLAGS.GPU_CULLING | FRAME_FLAGS.OCCLUSION;
    frame(3);
    // asked for one frame: nothing asked, nothing set
    ask = 0;
    frame(4);
    const stages = FRAME_FLAGS.GPU_CULLING | FRAME_FLAGS.OCCLUSION;
    expect(flags.map((f) => f & stages)).toEqual([0, FRAME_FLAGS.GPU_CULLING, stages, 0]);
    expect(flags.every((f) => (f & FRAME_FLAGS.CORE_FRAME) !== 0)).toBe(true);
  });

  it("is never set in a hybrid frame's flags, which the core does not read it in", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { frame, flags } = await asking(() => FRAME_FLAGS.GPU_CULLING | FRAME_FLAGS.OCCLUSION, false);
    frame(1);
    renderCoreSwitches.extraction = true;
    frame(2);
    // the stages of a hybrid frame are still its feeds' while extraction is on
    expect(flags.map((f) => f & (FRAME_FLAGS.GPU_CULLING | FRAME_FLAGS.OCCLUSION))).toEqual([0, FRAME_FLAGS.OCCLUSION]);
  });
});
