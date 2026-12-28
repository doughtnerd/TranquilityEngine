// The page's outbox taking the place of a dead page module's (task FX17, D11): the next module hands out the same
// handles again from the first, so the worker is told to free whatever it may still hold under them, before anything new.
import { describe, expect, it } from "vitest";
import { PageMeshes } from "./pageMeshes";
import { PageUploads } from "./pageUploads";
import { UPLOAD_BUILT } from "./protocol";

const bytes = (): ArrayBuffer => new ArrayBuffer(16);
const kinds = (outbox: PageUploads): unknown[] =>
  (outbox.take()?.uploads ?? []).map((u) => [
    u.kind,
    u.kind === "mesh" || u.kind === "meshFree" ? u.mesh : u.kind === "texture" || u.kind === "textureFree" ? u.texture : u.kind === "buffer" || u.kind === "bufferFree" || u.kind === "readback" ? u.buffer : 0,
  ]);

describe("an outbox that succeeds another", () => {
  it("frees what the one before sent and did not free, and what it freed and had not sent, then carries its own", () => {
    const before = new PageUploads(new PageMeshes());
    for (const mesh of [1, 2]) before.meshCommitted(mesh, 0, 8, 8, bytes());
    for (const texture of [1, 2]) {
      before.textureAllocated(texture, 2, 2, 0, 1, 1);
      before.textureWritten(texture, 0, bytes(), 0);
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

describe("a texture's layers in the outbox (CM3's seam S0i, protocol 12)", () => {
  const levels = (outbox: PageUploads): unknown[] =>
    (outbox.take()?.uploads ?? []).flatMap((u) => (u.kind === "texture" ? [[u.texture, u.layers, u.layer, u.mip, new Uint8Array(u.bytes)[0]]] : []));
  const filled = (value: number): ArrayBuffer => new Uint8Array(16).fill(value).buffer;

  it("carries an array's layer count with each of its levels, and the layer the level is of", () => {
    const outbox = new PageUploads(new PageMeshes());
    outbox.textureAllocated(5, 2, 2, 1, 1, 3);
    outbox.textureAllocated(6, 2, 2, 1, 1, 1);
    outbox.textureWritten(5, 0, filled(10), 0);
    outbox.textureWritten(5, 0, filled(12), 2);
    outbox.textureWritten(6, 0, filled(20), 0);
    expect(levels(outbox)).toEqual([[5, 3, 0, 0, 10], [5, 3, 2, 0, 12], [6, 1, 0, 0, 20]]);
  });

  it("keeps a level of each layer written in one frame, and only the last written of one layer's level", () => {
    const outbox = new PageUploads(new PageMeshes());
    outbox.textureAllocated(5, 2, 2, 1, 2, 2);
    outbox.textureWritten(5, 0, filled(1), 0);
    outbox.textureWritten(5, 0, filled(2), 1);
    outbox.textureWritten(5, 1, filled(3), 1);
    // layer 1's level 0 again: the one before is not sent; layer 0's and layer 1's level 1 are untouched
    outbox.textureWritten(5, 0, filled(4), 1);
    expect(levels(outbox)).toEqual([[5, 2, 0, 0, 1], [5, 2, 1, 1, 3], [5, 2, 1, 0, 4]]);
  });
});

describe("what the page's outbox sends (protocol 12)", () => {
  it("is of the kinds the worker has a builder for: no upload is named in the protocol alone", () => {
    const outbox = new PageUploads(new PageMeshes());
    outbox.meshCommitted(1, 0, 8, 8, bytes());
    outbox.meshFreed(2);
    outbox.textureAllocated(3, 2, 2, 0, 1, 2);
    outbox.textureWritten(3, 0, bytes(), 1);
    outbox.textureFreed(4);
    outbox.buffer(5, 16, 8, 0, null);
    outbox.bufferFree(6);
    outbox.readback(5, 0, 8, 1);
    outbox.worldGone();
    const sent = (outbox.take()?.uploads ?? []).map((u) => u.kind);
    expect(sent).toHaveLength(8);
    expect(sent.filter((kind) => !UPLOAD_BUILT[kind])).toEqual([]);
  });
});
