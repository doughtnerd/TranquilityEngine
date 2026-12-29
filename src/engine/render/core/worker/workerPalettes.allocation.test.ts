// What a frame in which a skeleton moved allocates for its joints' way to the worker's core (task W12b): nothing, on the
// page or in the worker, once the buffers handed back are there. In a file of its own so no other test has shaped the
// code's feedback first.
import { afterEach, describe, expect, it } from "vitest";
import { steadyAllocations } from "../../../tests/allocationProfile";
import { STATUS_OK } from "../abi";
import { CoreHost } from "../CoreHost";
import { PageBuffers } from "./pageBuffers";
import { PageMeshes } from "./pageMeshes";
import { PageTextures } from "./pageTextures";
import { PagePalettes } from "./pagePalettes";
import { PageUploads } from "./pageUploads";
import { WorkerBuffers } from "./workerBuffers";
import { WorkerPalettes } from "./workerPalettes";

const hosts: CoreHost[] = [];
afterEach(() => {
  for (const host of hosts.splice(0)) host.dispose();
});

describe("the skin palettes' upload (W12b)", () => {
  it("allocates nothing in a frame whose joints moved, on either side", { timeout: 120_000 }, async () => {
    const page = await CoreHost.create([], { device: "page", wholeFrame: true, packets: true });
    hosts.push(page);
    const core = await CoreHost.create([], { device: "null", wholeFrame: true });
    hosts.push(core);
    expect(core.attachNullDevice()).toBe(STATUS_OK);
    // the same run of joints on each, laid out as the page lays it out
    const run = page.palettes.allocate(40), joints = new Float32Array(40 * 12);
    core.palettes.allocate(40);
    page.frame({ frame: 1, dt: 1 / 60, time: 0, origin: [0, 0, 0] });
    core.frame({ frame: 1, dt: 1 / 60, time: 0, origin: [0, 0, 0] });

    const outbox = new PageUploads(new PageMeshes(), new PageTextures()), buffers = new PageBuffers(page, outbox), sending = new PagePalettes(page, buffers);
    const back = new WorkerBuffers(), taking = new WorkerPalettes(back.done);
    let sent = 0;
    const frame = (): void => {
      page.palettes.writePalette(run, joints, 0, 40);
      sending.send(outbox);
      const taken = outbox.take();
      if (!taken) return;
      sent++;
      taking.apply(core, taken.uploads);
      const { spares } = back.skipped();
      if (spares) buffers.handedBack(spares);
    };
    for (let i = 0; i < 2000; i++) frame();
    expect(sent).toBe(2000);
    expect(await steadyAllocations(/render\/core\/worker\/(pagePalettes|workerPalettes|pageUploads|pageBuffers|workerBuffers|reuse)\.ts/, frame, { tries: 40 })).toEqual([]);
    joints.fill(7);
    frame();
    const at = core.memory.call.skin_palette_ptr() >>> 0;
    core.memory.sync();
    expect(core.memory.data.getFloat32(at + (run + 39) * 48, true)).toBe(7);
  });
});
