// The host's buffers and their readbacks (CM3, seam S0b), through `HostBuffers` over the null-device build of the
// module (`CoreHostOptions.device: "null"`): a buffer written by the host, a readback of it asked for in one frame and
// its bytes handed over by a later frame's drain, never by the frame that asked. The null device answers a readback at
// the second poll after its request with the bytes the buffer held when it was asked; what a GPU answers, and when, is
// a browser's to show.
import { afterEach, describe, expect, it } from "vitest";
import { STATUS_BAD_ARGUMENT, STATUS_MEMORY_REFUSED, STATUS_NO_DEVICE, STATUS_NOT_IMPLEMENTED, STATUS_OK } from "./abi";
import { CoreHost } from "./CoreHost";
import { BUFFER_USAGE, HostBuffers } from "./HostBuffers";

const made: CoreHost[] = [];
afterEach(() => {
  for (const host of made.splice(0)) host.dispose();
});

async function nullHost(): Promise<CoreHost> {
  const h = await CoreHost.create([], { device: "null", wholeFrame: true });
  made.push(h);
  return h;
}

/** One frame of the core, drawn: its number is `n`. */
function frame(host: CoreHost, n: number): void {
  expect(host.frame({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0] }).refused).toBe(false);
  expect(host.executeFrame(0)).toBe(STATUS_OK);
}

interface Answer {
  channel: number;
  frame: number;
  bytes: number[];
}

/** What a drain hands over, copied (the sink's view is the module's memory). */
function drained(buffers: HostBuffers): Answer[] {
  const out: Answer[] = [];
  buffers.drain((channel, frame, heap, at, length) => {
    expect(at % 4).toBe(0);
    out.push({ channel, frame, bytes: [...heap.subarray(at, at + length)] });
  });
  return out;
}

const RW = BUFFER_USAGE.COPY_SRC | BUFFER_USAGE.COPY_DST;

describe("the host's buffers and readbacks over the null device (S0b)", () => {
  // (the meshes' half of the same: `CoreHost.test.ts`; the textures': `render-core/tests/diagnostics_held.rs`)
  it("counts the buffers of the device it has: none with no device, and a free that comes after its device went takes none off", async () => {
    const host = await nullHost();
    const buffers = new HostBuffers(host);
    const live = (): number => host.diagnostics().buffersLive;
    expect([buffers.alloc(64, RW), live()], "no device: no buffer").toEqual([0, 0]);
    expect(host.attachNullDevice()).toBe(STATUS_OK);
    const old = [buffers.alloc(64, RW), buffers.alloc(64, RW)];
    expect(live()).toBe(2);
    expect(buffers.free(old[0]!)).toBe(STATUS_OK);
    expect(live()).toBe(1);
    // another device: the last one's buffer died with it, freed or not
    expect(host.attachNullDevice()).toBe(STATUS_OK);
    expect(live()).toBe(0);
    const now = buffers.alloc(64, RW);
    expect(live()).toBe(1);
    expect(buffers.free(old[1]!)).toBe(STATUS_BAD_ARGUMENT);
    expect(live(), "the late free is not of this device's buffer").toBe(1);
    expect(buffers.free(now)).toBe(STATUS_OK);
    expect(live()).toBe(0);
  });

  it("asks for a buffer's bytes in one frame and is handed them by a later frame's drain", async () => {
    const host = await nullHost();
    expect(host.attachNullDevice()).toBe(STATUS_OK);
    const buffers = new HostBuffers(host);
    const buffer = buffers.alloc(64, RW);
    expect(buffer).toBeGreaterThan(0);
    const data = Uint8Array.from({ length: 64 }, (_, i) => 200 - i);
    expect(buffers.write(buffer, 0, data)).toBe(STATUS_OK);

    frame(host, 7);
    expect(buffers.request(buffer, 16, 24, 5)).toBe(STATUS_OK);
    expect(drained(buffers)).toEqual([]); // never in the frame that asked
    frame(host, 8);
    expect(drained(buffers)).toEqual([]);
    frame(host, 9);
    // the bytes of the range, under the caller's channel and the frame they were asked in
    expect(drained(buffers)).toEqual([{ channel: 5, frame: 7, bytes: [...data.subarray(16, 40)] }]);
    expect(drained(buffers)).toEqual([]); // handed over once
  });

  it("answers what the buffer held when asked, each request under its own channel, oldest first", async () => {
    const host = await nullHost();
    host.attachNullDevice();
    const buffers = new HostBuffers(host);
    const buffer = buffers.alloc(8, RW);
    frame(host, 1);
    expect(buffers.write(buffer, 0, Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8))).toBe(STATUS_OK);
    expect(buffers.request(buffer, 0, 8, 1)).toBe(STATUS_OK);
    expect(buffers.write(buffer, 4, Uint8Array.of(9, 9, 9, 9))).toBe(STATUS_OK); // after the request: not in its answer
    expect(buffers.request(buffer, 4, 4, 2)).toBe(STATUS_OK);
    frame(host, 2);
    frame(host, 3);
    expect(drained(buffers)).toEqual([
      { channel: 1, frame: 1, bytes: [1, 2, 3, 4, 5, 6, 7, 8] },
      { channel: 2, frame: 1, bytes: [9, 9, 9, 9] },
    ]);
  });

  it("takes a readback larger than anything staged before, and one the size of the largest it takes", async () => {
    const host = await nullHost();
    host.attachNullDevice();
    const buffers = new HostBuffers(host);
    const bytes = 1 << 20;
    const big = buffers.alloc(bytes, RW);
    const data = new Uint8Array(bytes);
    for (let i = 0; i < bytes; i += 4096) data[i] = (i >>> 12) & 0xff;
    data[bytes - 1] = 77;
    expect(buffers.write(big, 0, data)).toBe(STATUS_OK);
    const small = buffers.alloc(4, RW);
    expect(buffers.write(small, 0, Uint8Array.of(4, 3, 2, 1))).toBe(STATUS_OK);
    frame(host, 1);
    expect(buffers.request(small, 0, 4, 0)).toBe(STATUS_OK);
    expect(buffers.request(big, 0, bytes, 1)).toBe(STATUS_OK);
    frame(host, 2);
    frame(host, 3);
    let seen = 0;
    buffers.drain((channel, _frame, heap, at, length) => {
      seen++;
      if (channel === 0) expect([...heap.subarray(at, at + length)]).toEqual([4, 3, 2, 1]);
      else {
        expect(length).toBe(bytes);
        expect(heap[at + 4096]).toBe(1);
        expect(heap[at + bytes - 1]).toBe(77);
      }
    });
    expect(seen).toBe(2);
    // more than a readback holds is refused before anything is asked
    expect(buffers.request(big, 0, bytes + 4, 1)).toBe(STATUS_BAD_ARGUMENT);
  });

  it("drops a readback nobody drained in 8 frames, one whose buffer was freed, and refuses the 17th on its way", async () => {
    const host = await nullHost();
    host.attachNullDevice();
    const buffers = new HostBuffers(host);
    const kept = buffers.alloc(8, RW), freed = buffers.alloc(8, RW);
    frame(host, 1);
    expect(buffers.request(kept, 0, 8, 1)).toBe(STATUS_OK);
    for (let n = 2; n <= 9; n++) frame(host, n); // 8 frames, never drained
    expect(drained(buffers)).toEqual([]);

    expect(buffers.request(freed, 0, 8, 2)).toBe(STATUS_OK);
    expect(buffers.request(kept, 0, 4, 3)).toBe(STATUS_OK);
    frame(host, 10);
    frame(host, 11);
    expect(buffers.free(freed)).toBe(STATUS_OK); // answered, not drained: gone with its buffer
    expect(drained(buffers).map((a) => a.channel)).toEqual([3]);
    expect(buffers.request(freed, 0, 8, 2)).toBe(STATUS_BAD_ARGUMENT);
    expect(buffers.free(freed)).toBe(STATUS_BAD_ARGUMENT);

    for (let i = 0; i < 16; i++) expect(buffers.request(kept, 0, 4, i)).toBe(STATUS_OK);
    expect(buffers.request(kept, 0, 4, 16)).toBe(STATUS_MEMORY_REFUSED);
    frame(host, 12);
    frame(host, 13);
    expect(drained(buffers).map((a) => a.channel)).toEqual([...Array(16).keys()]);
    expect(buffers.request(kept, 0, 4, 16)).toBe(STATUS_OK); // room again
  });

  it("refuses what is not a buffer, a write or a readback its usage does not allow, and everything without a device", async () => {
    const host = await nullHost();
    const buffers = new HostBuffers(host);
    expect(buffers.alloc(16, RW)).toBe(0); // no device yet
    expect(buffers.request(1, 0, 4, 0)).toBe(STATUS_NO_DEVICE);
    host.attachNullDevice();
    expect(buffers.alloc(6, RW)).toBe(0); // not a multiple of 4
    expect(buffers.alloc(16, 0)).toBe(0); // no usage
    const storage = buffers.alloc(16, BUFFER_USAGE.STORAGE);
    expect(storage).toBeGreaterThan(0);
    expect(buffers.write(storage, 0, Uint8Array.of(1, 2, 3, 4))).toBe(STATUS_BAD_ARGUMENT); // no COPY_DST
    expect(buffers.request(storage, 0, 16, 0)).toBe(STATUS_BAD_ARGUMENT); // no COPY_SRC
    const buffer = buffers.alloc(16, RW);
    expect(buffers.write(buffer, 12, Uint8Array.of(1, 2, 3, 4, 5, 6, 7, 8))).toBe(STATUS_BAD_ARGUMENT); // past its end
    expect(buffers.write(buffer, 0, Uint8Array.of(1, 2, 3))).toBe(STATUS_BAD_ARGUMENT); // off a boundary
    expect(buffers.request(buffer, 0, 4, 0x8000_0000)).toBe(STATUS_BAD_ARGUMENT); // not a host's channel
    // a replaced device ends every buffer made on the one before, and what was asked of them
    expect(buffers.request(buffer, 0, 4, 9)).toBe(STATUS_OK);
    expect(host.attachNullDevice()).toBe(STATUS_OK);
    expect(buffers.write(buffer, 0, Uint8Array.of(1, 2, 3, 4))).toBe(STATUS_BAD_ARGUMENT);
    frame(host, 1);
    frame(host, 2);
    expect(drained(buffers)).toEqual([]);
    expect(buffers.alloc(16, RW)).toBeGreaterThan(0);
  });

  it("answers 'not built' on the browser's build before a device, and on a module without the exports", async () => {
    const h = await CoreHost.create([], { device: "gpu", wholeFrame: true });
    made.push(h);
    const buffers = new HostBuffers(h);
    expect(buffers.alloc(16, RW)).toBe(0);
    expect(buffers.request(1, 0, 4, 0)).toBe(STATUS_NO_DEVICE);
    expect(drained(buffers)).toEqual([]);
    // the page-side module of the worker build has no device and none of these calls
    const page = { memory: { call: {} } } as unknown as CoreHost;
    const none = new HostBuffers(page);
    expect(none.alloc(16, RW)).toBe(0);
    expect(none.write(1, 0, Uint8Array.of(1, 2, 3, 4))).toBe(STATUS_NOT_IMPLEMENTED);
    expect(none.free(1)).toBe(STATUS_NOT_IMPLEMENTED);
    expect(none.request(1, 0, 4, 0)).toBe(STATUS_NOT_IMPLEMENTED);
    expect(drained(none)).toEqual([]);
  });
});
