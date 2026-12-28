// The page's outbox taking the place of a dead page module's (task FX17, D11): the next module hands out the same
// handles again from the first, so the worker is told to free whatever it may still hold under them, before anything new.
import { describe, expect, it } from "vitest";
import { PageMeshes } from "./pageMeshes";
import { PageUploads } from "./pageUploads";

const bytes = (): ArrayBuffer => new ArrayBuffer(16);
const kinds = (outbox: PageUploads): unknown[] =>
  (outbox.take()?.uploads ?? []).map((u) => [u.kind, u.kind === "mesh" || u.kind === "meshFree" ? u.mesh : u.kind === "texture" || u.kind === "textureFree" ? u.texture : u.kind === "worldGone" ? 0 : u.buffer]);

describe("an outbox that succeeds another", () => {
  it("frees what the one before sent and did not free, and what it freed and had not sent, then carries its own", () => {
    const before = new PageUploads(new PageMeshes());
    for (const mesh of [1, 2]) before.meshCommitted(mesh, 0, 8, 8, bytes());
    for (const texture of [1, 2]) {
      before.textureAllocated(texture, 2, 2, 0, 1);
      before.textureWritten(texture, 0, bytes());
    }
    for (const buffer of [1, 2]) before.buffer(buffer, 16, 8, 0, null);
    expect(before.take()!.uploads).toHaveLength(6);
    // Freed, and the frame that would have carried the frees never sent: the worker still holds them.
    before.meshFreed(2);
    before.textureFreed(2);
    before.bufferFree(2);

    const next = new PageUploads(new PageMeshes());
    next.succeed(before);
    before.clear();
    next.meshCommitted(1, 0, 8, 8, bytes());
    expect(kinds(next)).toEqual([["meshFree", 1], ["meshFree", 2], ["textureFree", 1], ["textureFree", 2], ["bufferFree", 1], ["bufferFree", 2], ["mesh", 1]]);
  });

  it("tells the worker of a World's end the one before had not told, and of none it had (V7)", () => {
    const before = new PageUploads(new PageMeshes());
    before.worldGone();
    expect(kinds(before)).toEqual([["worldGone", 0]]);
    const told = new PageUploads(new PageMeshes());
    told.succeed(before);
    expect(told.take()).toBeNull();
    before.worldGone();
    const next = new PageUploads(new PageMeshes());
    next.succeed(before);
    expect(kinds(next)).toEqual([["worldGone", 0]]);
  });

  it("frees nothing twice: what was freed and sent is the worker's no more", () => {
    const before = new PageUploads(new PageMeshes());
    before.meshCommitted(1, 0, 8, 8, bytes());
    before.meshFreed(1);
    before.buffer(1, 16, 8, 0, null);
    before.bufferFree(1);
    before.take();
    const next = new PageUploads(new PageMeshes());
    next.succeed(before);
    expect(next.take()).toBeNull();
  });
});
