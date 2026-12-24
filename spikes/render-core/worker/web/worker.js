// The worker of the worker proof (README.md). It owns the GPU device and the canvas: it makes the device, hands both to
// the proof's module (the render core's frame on the core's wgpu backend), and presents every frame from here. The
// page thread only says what to draw.
//
// One session, in order: warm-up, the display's refresh as this worker sees it, the load's calibration and its check,
// the latency phase, the pacing blocks, the resize and device-loss checks, then the packet phase (part B: the page
// packs its frame's written rows, and this worker's core applies each packet). With `phases=packets` only the
// warm-up, the refresh and the packet phase run. Every time kept is `performance.now()` of this worker in
// milliseconds unless it says "absolute" (then `performance.timeOrigin` is added, so the page's clock and this one
// compare).
import init, * as proof from "./pkg/worker_proof.js";
import { median, round3 } from "./stats.js";

/** `proof.frame`'s answers. */
const PRESENTED = 0;

const absolute = () => performance.timeOrigin + performance.now();
/** The next animation frame of this worker: resolves with the frame's timestamp. What follows the `await` still runs inside that frame. */
const nextTick = () => new Promise((resolve) => self.requestAnimationFrame(resolve));

/** The newest frame the page asked for: `id` is drawn into the picture, `t` is when the page asked (absolute). A newer one replaces an unread one. */
let latest = { id: 0, t: absolute() };
/** A size the page asked for that the surface does not have yet. */
let resizeTo = null;
let resizes = 0;
let device = null;
/** Frames submitted whose GPU work has not finished. */
let inFlight = 0;
let deepest = 0;
let waiters = [];
/** Called when a stamp arrives, in the latency phase that draws then. */
let onStamp = null;
/** The proof module's raw exports: its memory, which a packet is copied into. */
let wasm = null;
/** Called when the page says the packet phase is over. */
let onPacketsEnd = null;
let packetsApplied = 0;

/**
 * A packet from the page (part B): the core's frame for it, timed step by step. The packet is copied into the
 * module's memory, the core begins the frame the packet's own records describe, takes the packet's rows, and plans.
 * Packets are handled as they arrive and in the order they arrive, one whole frame of the core each: none is dropped
 * for a newer one. The buffer goes back to the page with the times, to be used again.
 */
function applyPacket(message) {
  const t0 = performance.now();
  const at = proof.packet_buffer(message.length);
  new Uint8Array(wasm.memory.buffer, at, message.length).set(new Uint8Array(message.buffer, 0, message.length));
  const t1 = performance.now();
  const begun = proof.packet_begin(message.length);
  const t2 = performance.now();
  const applied = proof.packet_apply(message.length);
  const t3 = performance.now();
  const written = proof.packet_plan();
  const t4 = performance.now();
  packetsApplied++;
  // the frame the next draw presents is this packet's: its stamp is the one drawn into the picture
  latest = { id: message.id, t: message.t };
  const reply = { type: "applied", id: message.id, buffer: message.buffer, begun, applied: begun === 0 && applied, written, copyMs: t1 - t0, beginMs: t2 - t1, applyMs: t3 - t2, planMs: t4 - t3 };
  if (message.check) {
    // rows 1 to `check` of the drawables' `world`, as this core holds them now
    reply.checksum = proof.world_checksum(1, message.check) >>> 0;
    reply.stale = proof.stale_writes();
  }
  self.postMessage(reply, [message.buffer]);
}

/** Transport T1 beside the packets: the render core alone on a shared memory (shared-core/), which the page writes. */
let shared = null;
let sharedFrames = 0;

function beginShared() {
  shared.frame++;
  new DataView(shared.memory.buffer).setUint32(shared.frameAt, shared.frame, true);
  const status = shared.core.frame_begin();
  if (status !== 0) throw new Error(`the shared core's frame_begin answered ${status}`);
}

/**
 * Makes the shared memory and the core on it, begins its first frame with the page's two records, takes the handles
 * of `rows` drawables, and sends the page the memory and where the drawables' columns and log are in it.
 */
async function startShared(message) {
  const memory = new WebAssembly.Memory({ initial: 256, maximum: 16384, shared: true });
  const { instance } = await WebAssembly.instantiateStreaming(fetch(new URL("./core/shared_core.wasm", import.meta.url)), { env: { memory } });
  const core = instance.exports;
  if (core.init() !== 0) throw new Error("the shared core's init was refused");
  const args = core.args_ptr();
  new Uint8Array(memory.buffer, args, message.capacities.length).set(message.capacities);
  new Uint8Array(memory.buffer, args + 128, message.settings.length).set(message.settings);
  shared = { core, memory, frameAt: args + 128 + message.frameAt, frame: 0 };
  beginShared();
  const got = core.table_alloc_batch(message.table, message.rows, core.arena_ptr());
  const handles = new Uint32Array(memory.buffer, core.arena_ptr(), got).slice();
  self.postMessage({
    type: "t1Ready",
    memory,
    abiVersion: core.abi_version() >>> 0,
    ptr: Array.from({ length: message.columns }, (_, column) => core.table_column_ptr(message.table, column)),
    capacity: core.table_capacity(message.table),
    log: core.log_ptr(message.table),
    handles,
  });
}

/**
 * A frame the page wrote in place (T1): `plan` reads the rows, then the next frame begins, so that the page's next
 * writes fall between a `frame_begin` and a `plan` as they do on one thread. The page waits for this answer.
 */
function sharedFrame(message) {
  const t0 = performance.now();
  const written = shared.core.plan();
  const t1 = performance.now();
  const reply = { type: "applied", id: message.id, applied: true, written, copyMs: 0, applyMs: 0, planMs: t1 - t0 };
  if (message.check) {
    reply.checksum = shared.core.world_checksum(1, message.check) >>> 0;
    reply.stale = shared.core.stale_writes();
  }
  const t2 = performance.now();
  beginShared();
  reply.beginMs = performance.now() - t2;
  sharedFrames++;
  latest = { id: message.id, t: message.t };
  self.postMessage(reply);
}

self.onmessage = (event) => {
  const message = event.data;
  if (message.type === "stamp") {
    // The newest stamp replaces an unread one. A packet is not dropped that way (`applyPacket`).
    latest = message;
    onStamp?.();
  } else if (message.type === "packet") {
    try {
      applyPacket(message);
    } catch (error) {
      self.postMessage({ type: "error", error: `a packet failed in the worker: ${String(error?.stack ?? error)}` });
    }
  } else if (message.type === "t1Start") {
    startShared(message).catch((error) => self.postMessage({ type: "t1Ready", error: `the shared core did not start: ${String(error?.stack ?? error)}` }));
  } else if (message.type === "t1") {
    try {
      sharedFrame(message);
    } catch (error) {
      self.postMessage({ type: "error", error: `a shared frame failed in the worker: ${String(error?.stack ?? error)}` });
    }
  } else if (message.type === "t1End") {
    shared = null;
  } else if (message.type === "packetsEnd") {
    onPacketsEnd?.();
  } else if (message.type === "resize") {
    resizeTo = { width: message.width, height: message.height };
  } else if (message.type === "start") {
    run(message).then(
      (result) => self.postMessage({ type: "result", result }),
      (error) => self.postMessage({ type: "error", error: String(error?.stack ?? error) }),
    );
  }
};

function completed() {
  inFlight--;
  const woken = waiters;
  waiters = [];
  for (const wake of woken) wake();
}
/** Resolves when the GPU finishes one more frame. */
const oneDone = () => new Promise((resolve) => waiters.push(resolve));
async function drained() {
  while (inFlight > 0) await oneDone();
}

/**
 * One frame: the core's frame with the load, presented. `tick` is the animation frame it was started in. The entry's
 * `done` is filled when the GPU has finished the frame's work (`GPUQueue.onSubmittedWorkDone`).
 */
function draw(tick, load) {
  if (resizeTo) {
    // A resize is a configure (the device interface: `surface_configure`), between frames.
    proof.configure(resizeTo.width, resizeTo.height);
    resizeTo = null;
    resizes++;
  }
  const start = performance.now();
  const stamp = latest.id;
  const asked = latest.t;
  const status = proof.frame(stamp >>> 0, load.draws, load.iterations, start / 1000);
  const submit = performance.now();
  const entry = { tick, start, submit, done: null, stamp, age: performance.timeOrigin + start - asked, asked, status };
  inFlight++;
  if (inFlight > deepest) deepest = inFlight;
  device.queue.onSubmittedWorkDone().then(() => {
    entry.done = performance.now();
    completed();
  });
  return entry;
}

/** `count` frames, each started in an animation frame with nothing else in flight. */
async function serialFrames(count, load) {
  const entries = [];
  while (entries.length < count) {
    const tick = await nextTick();
    if (inFlight > 0) continue;
    entries.push(draw(tick, load));
  }
  await drained();
  return entries;
}

/**
 * `count` light frames, one at every animation frame, while the page reads the canvas back under the name `when`
 * (after a few frames the page does not read). Answers how many there were and how many were presented.
 */
async function readFrames(when, count, load) {
  const entries = [];
  const lead = 12;
  while (entries.length < count + lead) {
    entries.push(draw(await nextTick(), load));
    if (entries.length === lead) self.postMessage({ type: "phase", phase: "read", when, on: true });
  }
  await drained();
  self.postMessage({ type: "phase", phase: "read", when, on: false });
  return entries.slice(lead);
}

/** The device and the proof's module on `canvas`: made at the start, and again as the replacement of a lost device. */
async function attach(canvas, width, height) {
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  if (!adapter) throw new Error("the worker got no WebGPU adapter");
  const timestamps = adapter.features.has("timestamp-query");
  device = await adapter.requestDevice({ requiredFeatures: timestamps ? ["timestamp-query"] : [] });
  // The core takes the device and makes its surface on the canvas; the surface is configured with the page's size.
  const format = await proof.attach(device, device.queue, canvas);
  proof.configure(width, height);
  for (;;) {
    const state = proof.pipeline_state();
    if (state === 1) break;
    if (state === 2) throw new Error(`the load's pipeline failed: ${proof.pipeline_error()}`);
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  return { adapter, timestamps, format };
}

/** The median time from submitting a frame to the GPU finishing it, with one frame in flight, over `count` frames after two that are dropped. */
async function submitToDone(load, count = 10) {
  const entries = (await serialFrames(count + 2, load)).slice(2);
  const times = entries.filter((entry) => entry.status === PRESENTED).map((entry) => entry.done - entry.submit);
  return { median: median(times), times };
}

/**
 * The load's GPU time by timestamp queries: the same shader, the same draws and iterations, a target of the same size
 * and format, timed by the GPU at the start and the end of each pass. `count` passes are submitted back to back (after
 * two that are dropped), so the GPU is as busy as it is in a block: a pass alone after a pause measured up to a fifth
 * longer on the reference machine. Its own pipeline on the same device, made here in JavaScript: the core's backend
 * has no timestamps yet (`Caps::timestamps` is false).
 */
let timing = null;
async function timestampedPasses(load, width, height, format, count = 8) {
  if (!timing) {
    const module = device.createShaderModule({ code: proof.shader_wgsl() });
    const pipeline = await device.createRenderPipelineAsync({ layout: "auto", vertex: { module, entryPoint: "vertex" }, fragment: { module, entryPoint: "fragment", targets: [{ format }] } });
    const uniforms = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    const group = device.createBindGroup({ layout: pipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: uniforms } }] });
    const target = device.createTexture({ size: [width, height], format, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    timing = { pipeline, uniforms, group, view: target.createView() };
  }
  const passes = count + 2;
  const bytes = new DataView(new ArrayBuffer(32));
  bytes.setUint32(4, load.iterations, true);
  bytes.setFloat32(8, width, true);
  bytes.setFloat32(12, height, true);
  bytes.setFloat32(16, 1, true);
  device.queue.writeBuffer(timing.uniforms, 0, bytes.buffer);
  const querySet = device.createQuerySet({ type: "timestamp", count: 2 * passes });
  const resolved = device.createBuffer({ size: 16 * passes, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
  const read = device.createBuffer({ size: 16 * passes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  for (let i = 0; i < passes; i++) {
    const encoder = device.createCommandEncoder();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{ view: timing.view, loadOp: "clear", storeOp: "store", clearValue: [0, 0, 0, 1] }],
      timestampWrites: { querySet, beginningOfPassWriteIndex: 2 * i, endOfPassWriteIndex: 2 * i + 1 },
    });
    pass.setPipeline(timing.pipeline);
    pass.setBindGroup(0, timing.group);
    for (let d = 0; d < load.draws; d++) pass.draw(3);
    pass.end();
    if (i === passes - 1) {
      encoder.resolveQuerySet(querySet, 0, 2 * passes, resolved, 0);
      encoder.copyBufferToBuffer(resolved, 0, read, 0, 16 * passes);
    }
    device.queue.submit([encoder.finish()]);
  }
  await read.mapAsync(GPUMapMode.READ);
  const stamps = new BigInt64Array(read.getMappedRange());
  const times = [];
  for (let i = 2; i < passes; i++) times.push(Number(stamps[2 * i + 1] - stamps[2 * i]) / 1e6);
  read.unmap();
  read.destroy();
  querySet.destroy();
  resolved.destroy();
  return { median: median(times), times };
}

/**
 * Finds the iterations at which the load takes `targetMs` by `measure` (the GPU's own clock where the device has
 * timestamp queries, else a frame's time from submit to done). The time is a line in the iterations. The rounds first
 * climb towards the target, never more than eight times up (a pass far over the target would hold the GPU for
 * seconds); then the line is fitted through the rounds near the target and the answer read off it, three times, on a
 * GPU that has been under the load for `soakMs` (where `measure` can soak: it slows under a lasting load). One
 * measurement moves by a few percent from one to the next (the GPU's clocks), so no single round decides, and what is
 * reported is the last round's own measurement, not the target.
 */
async function calibrate(targetMs, draws, measure, soakMs, say) {
  const rounds = [];
  const round = async (iterations, soak = 0) => {
    const measured = await measure({ draws, iterations }, soak);
    rounds.push({ iterations, soaked: soak > 0, medianMs: round3(measured.median), times: measured.times.map(round3) });
    say(`calibrating the load: ${iterations} iterations x ${draws} draws take ${measured.median.toFixed(2)} ms (target ${targetMs.toFixed(2)} ms)`);
    return measured.median;
  };
  let iterations = 4;
  let time = await round(iterations);
  while (time < targetMs * 0.6 && iterations < 1 << 20) {
    iterations = Math.round(Math.min(Math.max((iterations * targetMs) / Math.max(time, 0.02), iterations + 1), iterations * 8));
    time = await round(iterations);
  }
  for (let refine = 0; refine < 3; refine++) {
    // least squares of time = floor + slope * iterations over the rounds within a factor of two of the target
    // (once a soaked round exists, only soaked rounds: the others were measured on a faster GPU)
    const soaked = rounds.filter((entry) => entry.soaked);
    const close = (soaked.length ? soaked : rounds).filter((entry) => entry.medianMs > targetMs * 0.5 && entry.medianMs < targetMs * 2);
    const near = close.length ? close : rounds.slice(-1);
    const floor = rounds[0].medianMs < targetMs * 0.25 ? rounds[0].medianMs : 0;
    const slope = near.reduce((sum, entry) => sum + (entry.medianMs - floor) * entry.iterations, 0) / near.reduce((sum, entry) => sum + entry.iterations * entry.iterations, 0);
    const next = Math.max(1, Math.round((targetMs - floor) / slope));
    if (next === iterations && refine > 0) break;
    iterations = next;
    // the first of these rounds soaks the GPU; the later ones keep it there
    time = await round(iterations, refine === 0 ? soakMs : soakMs / 4);
  }
  return { iterations, draws, medianMs: round3(time), rounds };
}

/** One block of one mode: frames for `seconds`, every frame's times kept. */
async function block(mode, seconds, load, limit) {
  await drained();
  deepest = 0;
  const entries = [];
  let ticks = 0;
  let held = 0;
  const resizesBefore = resizes;
  const began = performance.now();
  const end = began + seconds * 1000;
  while (performance.now() < end) {
    const tick = await nextTick();
    ticks++;
    if (mode !== "unpaced" && inFlight >= limit) {
      held++;
      if (mode === "paced") continue; // this frame waits for the next animation frame
      // "eager": the frame starts as soon as the GPU finishes one, not at the next animation frame
      while (inFlight >= limit) await oneDone();
    }
    entries.push(draw(tick, load));
  }
  const submitted = performance.now();
  await drained();
  const column = (name) => entries.map((entry) => round3(entry[name]));
  return {
    mode,
    beganAbsolute: round3(performance.timeOrigin + began),
    endedAbsolute: round3(performance.timeOrigin + submitted),
    ticks,
    held,
    deepest,
    resizes: resizes - resizesBefore,
    notPresented: entries.filter((entry) => entry.status !== PRESENTED).length,
    // the frame call's own time on the worker's thread, from its start to its submit
    callMs: { median: round3(median(entries.map((entry) => entry.submit - entry.start))), max: round3(Math.max(...entries.map((entry) => entry.submit - entry.start))) },
    // a frame: the animation frame it was drawn in, when its call began, when the GPU finished it, and how old the
    // page's stamp was when its call began (so the stamp was asked `done - start + age` before the GPU finished)
    tick: column("tick"),
    start: column("start"),
    done: column("done"),
    age: column("age"),
  };
}

async function run({ canvas, width, height, params }) {
  const say = (text) => self.postMessage({ type: "progress", text });
  if (typeof self.requestAnimationFrame !== "function") throw new Error("this worker has no requestAnimationFrame");
  if (!navigator.gpu) throw new Error("this worker has no navigator.gpu");
  wasm = await init();

  const { adapter, timestamps, format } = await attach(canvas, width, height);
  let lost = null;
  device.lost.then((info) => (lost = `${info.reason}: ${info.message}`));
  const gpuErrors = [];
  const onGpuError = (event) => gpuErrors.length < 8 && gpuErrors.push(String(event.error?.message ?? event.error));
  device.addEventListener("uncapturederror", onGpuError);

  // Warm-up, then the refresh period as the worker's animation frames show it.
  const light = { draws: 1, iterations: 1 };
  say("warming up");
  await serialFrames(60, light);
  const ticks = [];
  while (ticks.length < 181) {
    const tick = await nextTick();
    ticks.push(tick);
    if (inFlight === 0) draw(tick, light);
  }
  await drained();
  const tickDeltas = ticks.slice(1).map((tick, i) => tick - ticks[i]);
  const refreshMs = median(tickDeltas);

  /**
   * The packet phase (part B): the page drives it, and this worker applies each packet as it arrives (`applyPacket`)
   * while it draws and presents a light frame at every animation frame, as a worker that renders does. Ends when the
   * page says so.
   */
  const packetPhase = async () => {
    say("packet phase");
    let over = false;
    onPacketsEnd = () => (over = true);
    packetsApplied = 0;
    sharedFrames = 0;
    let drawn = 0;
    self.postMessage({ type: "phase", phase: "packets", on: true });
    while (!over) {
      const tick = await nextTick();
      if (inFlight < 2) {
        draw(tick, light);
        drawn++;
      }
    }
    onPacketsEnd = null;
    await drained();
    return { packets: packetsApplied, sharedFrames, framesDrawn: drawn, staleWrites: proof.stale_writes() };
  };
  const adapterInfo = { vendor: adapter.info?.vendor ?? "", architecture: adapter.info?.architecture ?? "", device: adapter.info?.device ?? "", description: adapter.info?.description ?? "" };
  if (params.phases === "packets") {
    const packets = await packetPhase();
    if (lost) throw new Error(`the device was lost: ${lost}`);
    return { checks: {}, abiVersion: proof.abi_version() >>> 0, format, adapter: adapterInfo, timestampQuery: timestamps, crossOriginIsolated: self.crossOriginIsolated, surface: { width, height }, refreshMs: round3(refreshMs), tickDeltas: tickDeltas.map(round3), load: null, latency: {}, blocks: [], resizes, gpuErrors, packets };
  }

  // Latency, with a light load: how old the page's newest stamp is when the worker starts the frame that draws it.
  // The page reads the canvas back meanwhile. Twice: a frame every animation frame of the worker (what the blocks
  // do), and a frame as soon as a stamp arrives (the worker waits for the page instead of for its own tick).
  const latency = {};
  const kept = (entries) => ({ frames: entries.length, age: entries.map((entry) => round3(entry.age)), stamp: entries.map((entry) => entry.stamp), start: entries.map((entry) => round3(entry.start)) });
  say("latency phase: a frame at every tick");
  latency.tick = kept(await readFrames("tick", params.latencyFrames, light));
  say("latency phase: a frame at every stamp");
  {
    const entries = [];
    const lead = 12;
    await new Promise((resolve) => {
      onStamp = () => {
        if (inFlight < 2) entries.push(draw(null, light));
        if (entries.length === lead) self.postMessage({ type: "phase", phase: "read", when: "stamp", on: true });
        if (entries.length >= params.latencyFrames + lead) resolve();
      };
    });
    onStamp = null;
    await drained();
    self.postMessage({ type: "phase", phase: "read", when: "stamp", on: false });
    latency.stamp = kept(entries.slice(lead));
  }
  await serialFrames(6, light);

  // The load: its GPU time is `params.load` refresh periods, by the GPU's own clock where there is one.
  const targetMs = params.load * refreshMs;
  const lightMs = (await submitToDone(light)).median;
  const gpuTime = timestamps
    ? async (load, soakMs = 0) => {
        // The GPU slows under a load that lasts (its power limit: on the reference machine a pass took a sixth
        // longer after a few seconds), so a measurement that decides is taken after `soakMs` of the same load.
        const until = performance.now() + soakMs;
        let measured = await timestampedPasses(load, width, height, format);
        while (performance.now() < until) measured = await timestampedPasses(load, width, height, format);
        return measured;
      }
    : null;
  const calibration = await calibrate(targetMs, params.draws, gpuTime ?? ((load) => submitToDone(load)), gpuTime ? params.soakSeconds * 1000 : 0, say);
  const load = { draws: calibration.draws, iterations: calibration.iterations };
  const lightGpuMs = gpuTime ? (await gpuTime(light)).median : null;
  const alone = await submitToDone(load);

  // Pacing: the modes in alternating blocks, one page session, the same load.
  const blocks = [];
  const total = params.blocks * params.modes.length;
  for (let index = 0; index < total; index++) {
    const mode = params.modes[index % params.modes.length];
    say(`block ${index + 1} of ${total}: ${mode}`);
    self.postMessage({ type: "phase", phase: "block", on: true });
    const measured = await block(mode, params.blockSeconds, load, params.maxInFlight);
    blocks.push({ index, measuredFrom: params.settleFrames, ...measured });
    if (lost) throw new Error(`the device was lost: ${lost}`);
  }
  self.postMessage({ type: "phase", phase: "block", on: false });

  // The load again, to see whether its cost drifted over the session (the GPU's clocks, heat, other work).
  const gpuAfter = gpuTime ? await gpuTime(load) : null;
  const after = await submitToDone(load);

  // A resize is a configure: frames at half the size, then at the first size again.
  say("resize check");
  const presented = (entries) => ({ frames: entries.length, presented: entries.filter((entry) => entry.status === PRESENTED).length });
  const checks = {};
  const half = { width: Math.max(64, width >> 1), height: Math.max(64, height >> 1) };
  proof.configure(half.width, half.height);
  checks.resized = { ...half, ...presented(await readFrames("resized", 60, light)) };
  proof.configure(width, height);
  checks.restored = { width, height, ...presented(await readFrames("restored", 60, light)) };

  // A lost device: the frame on it is refused, and its replacement is attached with the same canvas.
  say("device loss check");
  device.destroy();
  await device.lost;
  let refusal = null;
  try {
    refusal = `frame answered ${proof.frame(0, 1, 1, 0)}`;
  } catch (error) {
    refusal = String(error?.message ?? error);
  }
  await attach(canvas, width, height);
  device.addEventListener("uncapturederror", onGpuError);
  checks.reattached = { width, height, frameOnTheLostDevice: refusal, ...presented(await readFrames("reattached", 60, light)) };

  // The packets last, on the core the replacement device came with.
  const packets = params.packetFrames > 0 ? await packetPhase() : null;

  return {
    checks,
    abiVersion: proof.abi_version() >>> 0,
    format,
    adapter: adapterInfo,
    timestampQuery: timestamps,
    crossOriginIsolated: self.crossOriginIsolated,
    surface: { width, height },
    refreshMs: round3(refreshMs),
    tickDeltas: tickDeltas.map(round3),
    load: {
      askedRefreshPeriods: params.load,
      targetMs: round3(targetMs),
      draws: load.draws,
      iterations: load.iterations,
      calibratedBy: gpuTime ? "timestamp-query" : "submit-to-done",
      // the GPU's own clock, passes back to back, after `soakSeconds` of the load: before the blocks and after them
      soakSeconds: gpuTime ? params.soakSeconds : 0,
      gpuMs: gpuTime ? calibration.medianMs : null,
      gpuAfterMs: gpuAfter ? round3(gpuAfter.median) : null,
      lightGpuMs: round3(lightGpuMs),
      // a frame alone, from its submit to the GPU finishing it: before the blocks and after them
      submitToDoneMs: round3(alone.median),
      submitToDoneAfterMs: round3(after.median),
      lightSubmitToDoneMs: round3(lightMs),
      measuredRefreshPeriods: round3(calibration.medianMs / refreshMs),
      rounds: calibration.rounds,
    },
    latency,
    blocks,
    resizes,
    gpuErrors,
    packets,
  };
}
