// A core call that throws or traps (task FX13; the register's D10), at the host: the module instance is dead from
// then on, every later call throws its death without entering the module, `dispose` frees the build's slot, and the
// next host runs on a new instance of the module. Driven over the null-device build.
//
// **How the core is made to throw** (test doubles, nothing of the product): the module's clock is an import
// (`performance.now`), so a `performance.now` that throws once, inside a core call, is an exception a browser call the
// core makes throws through the module (what `createSampler` does on a number that is not finite); an address past the
// memory's end given to an export is a trap (`RuntimeError: memory access out of bounds`). Before the fix both left the
// core's borrow held: every later call trapped (`RefCell already borrowed`), `dispose` threw before it freed the slot,
// and the next host got `CoreBusyError` for good.
import { afterEach, describe, expect, it, vi } from "vitest";
import { CORE_CONFIG, STATUS_OK, WIRE_HEADER } from "./abi";
import { CoreBusyError, CoreHost } from "./CoreHost";
import { CoreDeadError, CoreMemory } from "./CoreMemory";

const clock = { frame: 1, dt: 1 / 60, time: 1 / 60, origin: [0, 0, 0] };
const made: CoreHost[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const host of made.splice(0)) host.dispose();
});

async function nullHost(): Promise<CoreHost> {
  const host = await CoreHost.create([], { device: "null", wholeFrame: true });
  made.push(host);
  expect(host.attachNullDevice()).toBe(STATUS_OK);
  return host;
}

/** The module's clock throws `thrown` at its next read, once: the read a core call makes. */
function clockThrowsOnce(thrown: unknown): void {
  const real = performance.now.bind(performance);
  let armed = true;
  vi.spyOn(performance, "now").mockImplementation(() => {
    if (!armed) return real();
    armed = false;
    throw thrown;
  });
}

/** A trap in a core call: `plan_views` reads its requests at an address past the memory's end. */
function trap(host: CoreHost): unknown {
  try {
    host.memory.call.plan_views(0xffff_ff00, 1);
  } catch (err) {
    return err;
  }
  return null;
}

function thrownBy(run: () => unknown): unknown {
  try {
    run();
  } catch (err) {
    return err;
  }
  return null;
}

describe("a core call that throws (task FX13)", () => {
  it("throws what the module threw to the caller, and the instance is dead", async () => {
    const host = await nullHost();
    expect(host.frame(clock).refused).toBe(false);
    expect(host.dead).toBe(false);
    const thrown = new TypeError("thrown by a browser call inside the core");
    clockThrowsOnce(thrown);
    expect(thrownBy(() => host.frame({ ...clock, frame: 2 }))).toBe(thrown);
    expect(host.dead).toBe(true);
    const death = host.memory.death!;
    expect(death).toBeInstanceOf(CoreDeadError);
    expect(death.cause).toBe(thrown);
    expect(death.panic).toBe(""); // a thrown exception is no Rust panic: the module wrote no text
    expect(death.message).toContain("TypeError: thrown by a browser call inside the core");
  });

  it("answers every later call with the death, without entering the module", async () => {
    const host = await nullHost();
    clockThrowsOnce(new Error("thrown inside"));
    expect(thrownBy(() => host.frame(clock))).toBeInstanceOf(Error);
    const death = host.memory.death;
    // Before the fix each of these trapped inside the module (`RefCell already borrowed`), and the panic hook wrote it
    // on the console: now none reaches the module, so nothing is written and the module's panic block stays empty.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(thrownBy(() => host.frame({ ...clock, frame: 2 }))).toBe(death);
    expect(thrownBy(() => host.executeFrame(0))).toBe(death);
    expect(thrownBy(() => host.diagnostics())).toBe(death);
    expect(thrownBy(() => host.memory.call.abi_version())).toBe(death);
    // The calls that only give something back answer 0 (what they would free went with the instance), so a part's
    // dispose runs to its end; they enter nothing either.
    expect(host.memory.call.present_surface_release(1)).toBe(0);
    expect(host.memory.call.texture_free(1)).toBe(0);
    expect(host.memory.call.buffer_free(1)).toBe(0);
    expect(error).not.toHaveBeenCalled();
    const memory = host.memory, at = thrownBy(() => memory.call.panic_ptr()) === death ? 0 : -1;
    expect(at).toBe(0);
    expect(host.memory.death!.panic).toBe("");
    // The views are still the memory's: a writer that goes on for the rest of the frame writes into it and harms nothing.
    expect(() => memory.sync()).not.toThrow();
    expect(memory.u32.length).toBeGreaterThan(0);
  });

  it("frees the slot at dispose, asking the dead module nothing, and the next host runs on a new instance", async () => {
    const host = await nullHost();
    const deadMemory = host.memory;
    clockThrowsOnce(new Error("thrown inside"));
    expect(thrownBy(() => host.frame(clock))).toBeInstanceOf(Error);
    const waiting = await CoreHost.create([], { device: "null" }).catch((err: unknown) => err);
    // a dead host is no host: `create` gave its slot back itself, so nothing waits
    expect(waiting).toBeInstanceOf(CoreHost);
    made.push(waiting as CoreHost);
    expect(() => host.dispose()).not.toThrow();
    const next = waiting as CoreHost;
    expect(next.memory).not.toBe(deadMemory);
    expect(next.memory.memory).not.toBe(deadMemory.memory); // another instance: its own linear memory
    expect(next.dead).toBe(false);
    expect(next.attachNullDevice()).toBe(STATUS_OK);
    expect(next.frame(clock).refused).toBe(false);
    expect(next.executeFrame(0)).toBe(STATUS_OK);
    // the old host stays dead, and its dispose did not take the new host's slot
    expect(thrownBy(() => host.executeFrame(0))).toBeInstanceOf(CoreDeadError);
    const refused = await CoreHost.create([], { device: "null" }).catch((err: unknown) => err);
    expect(refused).toBeInstanceOf(CoreBusyError);
  });

  it("settles a waiting host's `released` when a dead host is disposed", async () => {
    const host = await nullHost();
    // asked while the host lives: refused, and told when the slot is free
    const refused = (await CoreHost.create([], { device: "null" }).catch((err: unknown) => err)) as CoreBusyError;
    expect(refused).toBeInstanceOf(CoreBusyError);
    clockThrowsOnce(new Error("thrown inside"));
    expect(thrownBy(() => host.frame(clock))).toBeInstanceOf(Error);
    host.dispose();
    await refused.released; // before the fix: never (dispose threw before it freed the slot)
    const next = await nullHost();
    expect(next.frame(clock).refused).toBe(false);
  });
});

describe("a core call that traps (task FX13)", () => {
  it("is a death like a throw: the trap to the caller, the death to every later call, a new instance for the next host", async () => {
    const host = await nullHost();
    expect(host.frame(clock).refused).toBe(false);
    const trapped = trap(host);
    expect(trapped).toBeInstanceOf(WebAssembly.RuntimeError);
    expect(host.dead).toBe(true);
    expect(host.memory.death!.cause).toBe(trapped);
    expect(thrownBy(() => host.frame({ ...clock, frame: 2 }))).toBe(host.memory.death);
    host.dispose();
    const next = await nullHost();
    expect(next.frame(clock).refused).toBe(false);
    expect(next.executeFrame(0)).toBe(STATUS_OK);
  });

  it("carries the panic's text when the trap is a Rust panic", async () => {
    const host = await nullHost();
    expect(host.frame(clock).refused).toBe(false);
    // A throw through the module beside the host, as in a callback the browser runs: the core's borrow is held, the
    // module has not panicked, and nothing of the host has noticed.
    const beside = await besideTheHost();
    clockThrowsOnce(new Error("thrown in a callback"));
    expect(thrownBy(() => beside.plan())).toBeInstanceOf(Error);
    expect(host.dead).toBe(false);
    // The host's next call panics on the held borrow (the module's hook says it on the console, as in a browser).
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const trapped = thrownBy(() => host.frame({ ...clock, frame: 2 }));
    expect(trapped).toBeInstanceOf(WebAssembly.RuntimeError);
    expect(error.mock.calls.map((c) => String(c[0])).join("\n")).toContain("RefCell already borrowed");
    expect(host.dead).toBe(true);
    const death = host.memory.death!;
    expect(death.cause).toBe(trapped);
    expect(death.panic).toMatch(/^panicked at crates\/render-wasm\/src\/lib\.rs:\d+:\d+:\nRefCell already borrowed$/);
    expect(death.message).toContain("RefCell already borrowed");
  });

  it("finds a panic that happened outside a call, in the module's panic block, and gives its text", async () => {
    const host = await nullHost();
    expect(host.frame(clock).refused).toBe(false);
    const beside = await besideTheHost();
    vi.spyOn(console, "error").mockImplementation(() => {});
    clockThrowsOnce(new Error("thrown in a callback"));
    expect(thrownBy(() => beside.plan())).toBeInstanceOf(Error);
    // a second callback enters the module and panics on the held borrow: no call of the host saw either
    expect(thrownBy(() => beside.plan())).toBeInstanceOf(WebAssembly.RuntimeError);
    expect(host.memory.dead).toBe(false);
    expect(host.dead).toBe(true); // the host's look, once a frame
    expect(host.memory.death!.panic).toContain("RefCell already borrowed");
    expect(thrownBy(() => host.executeFrame(0))).toBe(host.memory.death);
    host.dispose();
    const next = await nullHost();
    expect(next.dead).toBe(false); // the new instance's panic block is its own, and empty
    expect(next.frame(clock).refused).toBe(false);
  });
});

/**
 * The null module's own exports, to enter the module beside the host as a callback the browser runs does (a pipeline's
 * promise, a mapped buffer): the glue answers them once the module is instantiated.
 */
type Beside = { args_ptr(): number; core_init(config: number, stride: number): number; plan(): number };
async function besideTheHost(): Promise<Beside> {
  const glue = (await import("./wasm/myco_render_null.js")) as unknown as { initSync(): Beside };
  return glue.initSync();
}

/**
 * An exception thrown through an instance no host has any more (`memory`, whose host was disposed of as usual): what is
 * held of the module as it goes through stays held, and no call of the product saw it. The module's exports read their
 * clock only with a core in place, so one is made beside the product first.
 */
async function threwInACallback(memory: CoreMemory): Promise<Beside> {
  const beside = await besideTheHost();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const config = beside.args_ptr() >>> 0;
  memory.sync();
  memory.u32.fill(0, config >>> 2, (config + CORE_CONFIG.stride + 3) >>> 2);
  memory.data.setUint16(config + WIRE_HEADER.opcode, CORE_CONFIG.opcode, true);
  memory.data.setUint16(config + WIRE_HEADER.version, CORE_CONFIG.version, true);
  expect(beside.core_init(config, CORE_CONFIG.stride)).toBe(STATUS_OK);
  clockThrowsOnce(new Error("thrown in a callback"));
  expect(thrownBy(() => beside.plan())).toBeInstanceOf(Error);
  return beside;
}

describe("the module's instances (task FX13)", () => {
  it("keeps one live instance a build, and makes another only after a death", async () => {
    const first = await CoreMemory.load("null");
    expect(await CoreMemory.load("null")).toBe(first);
    const host = await nullHost();
    expect(host.memory).toBe(first);
    trap(host);
    host.dispose();
    const second = await CoreMemory.load("null");
    expect(second).not.toBe(first);
    expect(await CoreMemory.load("null")).toBe(second);
    expect(second.dead).toBe(false);
    expect(first.dead).toBe(true);
  });

  it("gives the page-side module a new instance after a death too", async () => {
    const host = await CoreHost.create([], { device: "page", wholeFrame: true, packets: true });
    made.push(host);
    const first = host.memory;
    expect(host.frame(clock).refused).toBe(false);
    expect(trap(host)).toBeInstanceOf(WebAssembly.RuntimeError);
    expect(host.dead).toBe(true);
    host.dispose();
    const next = await CoreHost.create([], { device: "page", wholeFrame: true, packets: true });
    made.push(next);
    expect(next.memory).not.toBe(first);
    expect(next.frame(clock).refused).toBe(false);
  });

  it("does not hand the next host an instance that panicked in a callback after the last host went (task FX17, D16)", async () => {
    const host = await nullHost();
    const broken = host.memory;
    host.dispose();
    const beside = await threwInACallback(broken);
    expect(thrownBy(() => beside.plan())).toBeInstanceOf(WebAssembly.RuntimeError);
    expect(broken.dead).toBe(false); // no call and no host saw it
    const next = await nullHost(); // before the fix: core_init trapped on the held borrow
    expect(next.memory).not.toBe(broken);
    expect(next.frame(clock).refused).toBe(false);
  });

  it("nor one an exception went through, which wrote nothing: the host finds it broken and takes the next (task FX17, D16)", async () => {
    const host = await nullHost();
    const broken = host.memory;
    host.dispose();
    await threwInACallback(broken);
    const next = await nullHost();
    expect(next.memory).not.toBe(broken);
    expect(next.frame(clock).refused).toBe(false);
  });

  it("tries again after a new instance could not be made (task FX17, D16)", async () => {
    const host = await nullHost();
    trap(host);
    host.dispose();
    const refused = new RangeError("WebAssembly.Instance(): Out of memory");
    vi.spyOn(WebAssembly, "Instance").mockImplementationOnce(function () {
      throw refused;
    } as never);
    expect(await CoreHost.create([], { device: "null" }).catch((err: unknown) => err)).toBe(refused);
    const next = await nullHost(); // before the fix: the same rejection for the page's life
    expect(next.frame(clock).refused).toBe(false);
  });

  it("tries again after the page-side module could not be instantiated (task FX17, D16)", async () => {
    const host = await CoreHost.create([], { device: "page", wholeFrame: true, packets: true });
    trap(host);
    host.dispose();
    const refused = new RangeError("WebAssembly.instantiate(): Out of memory");
    vi.spyOn(WebAssembly, "instantiate").mockImplementationOnce(() => Promise.reject(refused));
    expect(await CoreHost.create([], { device: "page", wholeFrame: true, packets: true }).catch((err: unknown) => err)).toBe(refused);
    const next = await CoreHost.create([], { device: "page", wholeFrame: true, packets: true });
    made.push(next);
    expect(next.frame(clock).refused).toBe(false);
  });
});

describe("a build's place kept for the owner of a dead host (task FX17, D13)", () => {
  it("goes to no one else until it is given back, and then to whoever waited", async () => {
    const host = await nullHost();
    trap(host);
    const place = host.disposeKeeping()!;
    const refused = (await CoreHost.create([], { device: "null" }).catch((err: unknown) => err)) as CoreBusyError;
    expect(refused).toBeInstanceOf(CoreBusyError);
    let free = false;
    void refused.released.then(() => (free = true));

    const next = await CoreHost.create([], { device: "null", place });
    made.push(next);
    place.release(); // spent: nothing
    await Promise.resolve();
    expect(free).toBe(false); // it waits for this host's end, as it waited for the first's
    const kept = next.disposeKeeping()!;
    await Promise.resolve();
    expect(free).toBe(false);
    kept.release();
    await refused.released;
    expect((await nullHost()).dead).toBe(false);
  });
});
