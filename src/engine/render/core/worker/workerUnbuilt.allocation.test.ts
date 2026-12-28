// What the worker's look at a frame's uploads allocates (CM3's seam S0i; `workerUnbuilt.ts`): every frame's uploads are
// looked at for a kind no builder takes, so a steady frame's (kinds that are built, or none) cost a look and make
// nothing; neither does a kind refused before, which is said once. In a file of its own so no other test has shaped
// the code's feedback first.
import { describe, expect, it } from "vitest";
import { steadyAllocations } from "../../../tests/allocationProfile";
import type { Upload } from "./protocol";
import { UnbuiltUploads } from "./workerUnbuilt";

describe("the worker's look at a frame's uploads for one no builder takes", () => {
  it("allocates nothing in a steady frame, nor for a kind it refused before", { timeout: 120_000 }, async () => {
    const unbuilt = new UnbuiltUploads();
    const said: string[] = [];
    const warn = (text: string): void => void said.push(text);
    const steady: readonly Upload[] = [
      { kind: "buffer", buffer: 1, size: 16, usage: 8, offset: 0, bytes: null },
      { kind: "readback", buffer: 1, offset: 0, size: 16, channel: 1 },
      { kind: "bufferFree", buffer: 2 },
    ];
    const again: readonly Upload[] = [{ kind: "palette", joints: 1, bytes: new ArrayBuffer(48) }, ...steady];
    let frames = 0;
    const frame = (): void => {
      frames++;
      unbuilt.refuse(null, warn);
      unbuilt.refuse(steady, warn);
      unbuilt.refuse(again, warn);
    };
    for (let i = 0; i < 2000; i++) frame();
    expect(await steadyAllocations(/render\/core\/worker\/workerUnbuilt\.ts/, frame, { tries: 40 })).toEqual([]);
    expect(unbuilt.refused, "one a frame: the kind that is not built").toBe(frames);
    expect(said).toHaveLength(1);
  });
});
