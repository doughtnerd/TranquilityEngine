// Which meshes the worker's core has taken, from its answers (tasks FX25, Q13 and Q20; Q34): `pageMeshes.ts`. The
// writers' side, over a real World and the worker's own logic, is in `WorkerSurface.test.ts`.
import { describe, expect, it } from "vitest";
import { PageMeshes } from "./pageMeshes";

describe("PageMeshes", () => {
  it("a mesh is taken by the answer of the frame that carried it, or a later one's, that does not name it", () => {
    const m = new PageMeshes();
    m.sent(1);
    m.committed(7);
    m.committed(8);
    m.answered(1, null, null, null); // a frame without them
    expect([m.word(7), m.word(8)]).toEqual(["sent", "sent"]);
    m.sent(2);
    m.answered(2, [7], null, null);
    expect([m.word(7), m.word(8)]).toEqual(["refused", "taken"]);
    m.sent(3);
    m.answered(3, [7], null, null);
    expect(m.word(7)).toBe("refused");
    m.answered(4, null, null, null);
    expect(m.word(7)).toBe("taken");
  });

  it("a mesh handed over anew waits for its own bytes' answer, not for those of the bytes before", () => {
    const m = new PageMeshes();
    m.committed(7);
    m.sent(1);
    m.committed(7); // anew, as the first bytes are in flight
    m.answered(1, null, null, null);
    expect(m.word(7)).toBe("sent");
    m.sent(2);
    m.answered(2, null, null, null);
    expect(m.word(7)).toBe("taken");
  });

  it("a mesh freed in flight: its answer, taken or refused, says nothing of the mesh made after it on the same row", () => {
    const row = 5, first = row | (1 << 22), second = row | (2 << 22);
    for (const refused of [null, [first]]) {
      const m = new PageMeshes();
      m.committed(first);
      m.sent(1);
      m.freed(first);
      m.committed(second);
      m.answered(1, refused, null, null);
      expect(m.word(second)).toBe("sent");
      m.sent(2);
      m.answered(2, null, null, null);
      expect(m.word(second)).toBe("taken");
    }
  });

  it("another device: a mesh handed over again waits for the answer of its new carrier (FX28, D36)", () => {
    const m = new PageMeshes();
    m.committed(7);
    m.sent(1);
    m.clear();
    m.committed(7);
    m.sent(2);
    expect(m.word(7)).toBe("sent");
    m.answered(2, [7], null, null);
    expect(m.word(7)).toBe("refused");
  });

  it("a mesh waits for a frame until its writer has heard of it, but not while it is refused (FX28, Q28)", () => {
    const m = new PageMeshes();
    expect(m.waits()).toBe(false);
    m.committed(7);
    m.sent(1);
    expect(m.waits()).toBe(true);
    m.answered(1, [7], null, null);
    expect(m.waits()).toBe(false);
    m.answered(2, null, null, null);
    expect(m.waits(), "taken, and nobody has asked").toBe(true);
    expect(m.word(7)).toBe("taken");
    expect(m.waits()).toBe(false);
  });

  it("a mesh whose device has yet to vouch for it waits, and one it lost is lost until its bytes go again (Q34)", () => {
    const m = new PageMeshes();
    m.committed(7);
    m.sent(1);
    m.answered(1, null, [7], null);
    expect([m.word(7), m.waits()]).toEqual(["waits", true]);
    m.answered(2, null, null, [7]);
    expect([m.word(7), m.waits()]).toEqual(["lost", true]);
    m.sent(3);
    m.committed(7); // handed over again; the answer of a frame before says it is lost still
    m.answered(3, null, null, [7]);
    expect(m.word(7)).toBe("sent");
    m.sent(4);
    m.answered(4, null, null, null);
    expect([m.word(7), m.waits()]).toEqual(["taken", false]);
  });
});
