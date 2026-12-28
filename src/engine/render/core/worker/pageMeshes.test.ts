// Which meshes the worker's core has taken, from its answers (task FX25, Q13 and Q20): `pageMeshes.ts`. The writers'
// side, over a real World and the worker's own logic, is in `WorkerSurface.test.ts`.
import { describe, expect, it } from "vitest";
import { PageMeshes } from "./pageMeshes";

describe("PageMeshes", () => {
  it("a mesh is taken by the answer of the frame that carried it, or a later one's, that does not name it", () => {
    const m = new PageMeshes();
    m.sent(1);
    m.committed(7);
    m.committed(8);
    m.answered(1, null); // a frame without them
    expect([m.taken(7), m.taken(8)]).toEqual([false, false]);
    m.sent(2);
    m.answered(2, [7]);
    expect([m.taken(7), m.taken(8)]).toEqual([false, true]);
    m.sent(3);
    m.answered(3, [7]);
    expect(m.taken(7)).toBe(false);
    m.answered(4, null);
    expect(m.taken(7)).toBe(true);
  });

  it("a mesh handed over anew waits for its own bytes' answer, not for those of the bytes before", () => {
    const m = new PageMeshes();
    m.committed(7);
    m.sent(1);
    m.committed(7); // anew, as the first bytes are in flight
    m.answered(1, null);
    expect(m.taken(7)).toBe(false);
    m.sent(2);
    m.answered(2, null);
    expect(m.taken(7)).toBe(true);
  });

  it("a mesh freed in flight: its answer, taken or refused, says nothing of the mesh made after it on the same row", () => {
    const row = 5, first = row | (1 << 22), second = row | (2 << 22);
    for (const refused of [null, [first]]) {
      const m = new PageMeshes();
      m.committed(first);
      m.sent(1);
      m.freed(first);
      m.committed(second);
      m.answered(1, refused);
      expect(m.taken(second)).toBe(false);
      m.sent(2);
      m.answered(2, null);
      expect(m.taken(second)).toBe(true);
    }
  });

  it("another device: what was carried is asked for once more, and what the outbox still holds goes on waiting", () => {
    const m = new PageMeshes();
    expect(m.elsewhere()).toBe(false);
    m.committed(7);
    m.sent(1);
    m.committed(8); // not sent yet
    expect(m.elsewhere()).toBe(true);
    expect([m.taken(7), m.taken(8)]).toEqual([true, false]);
    expect(m.elsewhere()).toBe(false);
  });
});
