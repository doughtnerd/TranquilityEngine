// The worker's half of the core frame in a worker (task W1), driven as the page drives it: messages in, answers out,
// over the core's null-device build. Its packets are made by a page core of the module's browser build whose frames end
// with the packet (`CoreHostOptions.packets`, `packetFeed.ts`), as the page's surface makes them.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PACKET_HEADER, STATUS_BAD_ARGUMENT, STATUS_NOT_INITIALISED, STATUS_OK } from "../abi";
import { CoreHost } from "../CoreHost";
import { PacketFeed, type PacketSink } from "./packetFeed";

/** The arena the packet feed first asks for (`packetFeed.ts`). */
const FIRST_ROOM = 1 << 20;
import { WORKER_PROTOCOL, type FromWorker, type ToWorker } from "./protocol";
import { WorkerCore } from "./WorkerCore";

const hosts: CoreHost[] = [];
const workers: WorkerCore[] = [];

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(async () => {
  for (const w of workers.splice(0)) await w.handle({ type: "dispose" });
  for (const h of hosts.splice(0)) h.dispose();
  vi.restoreAllMocks();
});

/** A worker core and what it answered, in order. */
function worker(): { core: WorkerCore; said: FromWorker[]; send: (m: ToWorker) => Promise<void> } {
  const said: FromWorker[] = [];
  const core = new WorkerCore((m) => void said.push(m));
  workers.push(core);
  return { core, said, send: async (m) => void (await core.handle(m)) };
}

/** A worker that is ready and presents on `canvas` at 640 × 360. */
async function presenting(canvas: { width: number; height: number }) {
  const w = worker();
  await w.send({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
  await w.send({ type: "canvas", canvas: canvas as unknown as OffscreenCanvas, width: 640, height: 360 });
  return w;
}

/** A page core whose frames end with the worker's packet, and its packet feed (the page's surface's, minus the World). */
async function pageCore(): Promise<{ host: CoreHost; feed: PacketFeed; frame: (n: number) => { buffer: ArrayBuffer; length: number } }> {
  const sink: PacketSink = { sending: () => true, buffer: (n) => new ArrayBuffer(n) };
  const feed = new PacketFeed(sink);
  const host = await CoreHost.create([feed], { device: "gpu", wholeFrame: true, packets: true });
  hosts.push(host);
  const frame = (n: number) => {
    const summary = host.frame({ frame: n, dt: 1 / 60, time: n / 60, origin: [0, 0, 0] });
    const packet = feed.collect(host, summary);
    expect(packet).not.toBeNull();
    return { buffer: packet!.buffer, length: packet!.length };
  };
  return { host, feed, frame };
}

const framed = (said: FromWorker[]) => said.filter((m): m is Extract<FromWorker, { type: "framed" }> => m.type === "framed");

describe("the core frame in a worker: the worker's half (W1)", () => {
  it("starts, takes the canvas as its present surface at the page's size, and follows a resize", async () => {
    const canvas = { width: 300, height: 150 };
    const w = await presenting(canvas);
    expect(w.said.map((m) => m.type)).toEqual(["ready", "presenting"]);
    expect(w.said[0]).toEqual({ type: "ready", protocol: WORKER_PROTOCOL });
    expect([canvas.width, canvas.height]).toEqual([640, 360]);
    await w.send({ type: "resize", width: 800, height: 450 });
    expect([canvas.width, canvas.height]).toEqual([800, 450]);
  });

  it("refuses a page that speaks another protocol, before making anything", async () => {
    const w = worker();
    await w.send({ type: "start", protocol: WORKER_PROTOCOL + 1, device: "null" });
    expect(w.said).toEqual([{ type: "failed", stage: "start", reason: `the page speaks protocol ${WORKER_PROTOCOL + 1} and this worker ${WORKER_PROTOCOL}` }]);
    // No core was made: the build's one host is free for another.
    const other = await CoreHost.create([], { device: "null" });
    other.dispose();
  });

  it("draws the frame a page's packet describes, and hands the buffer back", async () => {
    const page = await pageCore();
    const w = await presenting({ width: 0, height: 0 });
    const first = page.frame(1);
    await w.send({ type: "frame", buffer: first.buffer, length: first.length });
    const second = page.frame(2);
    await w.send({ type: "frame", buffer: second.buffer, length: second.length });
    const answers = framed(w.said);
    expect(answers.map((a) => [a.frame, a.status, a.dropped])).toEqual([
      [1, STATUS_OK, false],
      [2, STATUS_OK, false],
    ]);
    expect(answers[0]!.buffer).toBe(first.buffer);
  });

  it("says a packet its core refused whole was dropped, so the page sends the next one whole", async () => {
    const page = await pageCore();
    const w = await presenting({ width: 0, height: 0 });
    const packet = page.frame(1);
    // Another layout's packet: the header's ABI version is not the worker's.
    const view = new DataView(packet.buffer);
    view.setUint32(PACKET_HEADER.fields.abiVersion.offset, view.getUint32(PACKET_HEADER.fields.abiVersion.offset, true) ^ 1, true);
    await w.send({ type: "frame", buffer: packet.buffer, length: packet.length });
    const ok = page.frame(2);
    await w.send({ type: "frame", buffer: ok.buffer, length: ok.length });
    expect(framed(w.said).map((a) => a.dropped)).toEqual([true, false]);
  });

  it("answers a packet too short to hold its frame's records, and a frame after its disposal, without running them", async () => {
    const w = await presenting({ width: 0, height: 0 });
    await w.send({ type: "frame", buffer: new ArrayBuffer(64), length: 64 });
    await w.send({ type: "dispose" });
    await w.send({ type: "frame", buffer: new ArrayBuffer(64), length: 64 });
    expect(w.said.map((m) => (m.type === "framed" ? m.status : m.type))).toEqual(["ready", "presenting", STATUS_BAD_ARGUMENT, "disposed", STATUS_NOT_INITIALISED]);
  });

  it("disposed while it starts, lets go of what it made once the start ends and never says ready", async () => {
    const w = worker();
    const start = w.send({ type: "start", protocol: WORKER_PROTOCOL, device: "null" });
    const dispose = w.send({ type: "dispose" });
    await Promise.all([start, dispose]);
    expect(w.said.map((m) => m.type)).toEqual(["disposed"]);
    const other = await CoreHost.create([], { device: "null" }); // the build's one host was let go
    other.dispose();
  });
});

describe("the page's packet feed (W1)", () => {
  it("asks for a whole first packet, then for what was written, and for more room and a whole packet after one that did not fit", async () => {
    const page = await pageCore();
    const settingsOf = () => page.host.settings;
    page.frame(1);
    expect(page.host.sent.arenaBytes).toBe(FIRST_ROOM);
    const flags = (p: { buffer: ArrayBuffer }) => new DataView(p.buffer).getUint32(PACKET_HEADER.fields.flags.offset, true) & 1;
    const second = page.frame(2);
    expect(flags(second)).toBe(0);
    expect(settingsOf().fullResync).toBe(false);
    // A frame whose packet did not fit: as the host answers it (no packet, the arena as sent).
    const feed = page.feed;
    const missed = feed.collect({ packetLength: 0, sent: { arenaBytes: FIRST_ROOM } } as unknown as CoreHost, { refused: false } as never);
    expect(missed).toBeNull();
    const third = page.frame(3);
    expect(page.host.sent.arenaBytes).toBe(2 * FIRST_ROOM);
    expect(flags(third)).toBe(1);
  });
});
