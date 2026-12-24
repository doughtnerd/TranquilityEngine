// The page thread of the worker proof (README.md). It does what a game's page thread would: every animation frame it
// says which frame it wants (a stamp: an id and the time), and it never touches the GPU. The canvas's control is
// transferred to the worker, which draws and presents.
//
// The page also carries the measurements that need the page: its own animation frames beside the worker's, the
// read-back of the canvas in the latency phase, and the shared-memory check (task T1: a Worker reading memory the
// page writes, which needs `crossOriginIsolated`).
//
// Part B, the worker transport's packets (packets.js): the page also holds an instance of the product's render
// module, writes changed drawable rows into it each frame, packs them, and posts the packet to the worker with the
// frame's stamp.
//
// A run starts only with `?go=1` (the runner adds it); without it the page waits, so a person can read it first.
//   ?go=1&load=1.5&mode=both|paced|unpaced|all&first=unpaced|paced&blocks=3&blockSeconds=10&draws=4&inFlight=2&host=NAME
//   &phases=all|packets&packets=120&packetRows=1000,10000,100000   the packet phase: frames measured for each row
//                                                                  count (0: no packet phase), and the row counts
import { createPacketPhase } from "./packets.js";
import { blockIntervals, intervals, median, round3, summarize } from "./stats.js";

const query = new URLSearchParams(location.search);
const number = (name, fallback) => (query.has(name) && Number.isFinite(Number(query.get(name))) ? Number(query.get(name)) : fallback);
const panel = document.getElementById("panel");
const canvas = document.getElementById("frame");
const show = (text) => {
  panel.hidden = false;
  panel.textContent = text;
};

/** The modes of a run, in the order their blocks alternate. "eager" is an extra, only with mode=all. */
function modesOf(mode, first) {
  if (mode === "paced" || mode === "unpaced" || mode === "eager") return [mode];
  const pair = first === "paced" ? ["paced", "unpaced"] : ["unpaced", "paced"];
  return mode === "all" ? [...pair, "eager"] : pair;
}

const params = {
  load: number("load", 1.5),
  mode: query.get("mode") ?? "both",
  modes: modesOf(query.get("mode") ?? "both", query.get("first") ?? "unpaced"),
  blocks: Math.max(1, Math.round(number("blocks", 3))),
  blockSeconds: number("blockSeconds", 10),
  draws: Math.max(1, Math.round(number("draws", 4))),
  maxInFlight: Math.max(1, Math.round(number("inFlight", 2))),
  settleFrames: Math.max(0, Math.round(number("settle", 30))),
  latencyFrames: Math.max(1, Math.round(number("latencyFrames", 240))),
  soakSeconds: Math.max(0, number("soak", 6)),
  phases: query.get("phases") === "packets" ? "packets" : "all",
  packetFrames: Math.max(0, Math.round(number("packets", 120))),
  packetWarmup: Math.max(0, Math.round(number("packetWarmup", 30))),
  packetRows: (query.get("packetRows") ?? "1000,10000,100000")
    .split(",")
    .map(Number)
    .filter((rows) => Number.isInteger(rows) && rows > 0),
};

const pixels = () => ({ width: Math.max(1, Math.round(canvas.clientWidth * devicePixelRatio)), height: Math.max(1, Math.round(canvas.clientHeight * devicePixelRatio)) });

/**
 * Task T1: the shared-memory spike's consumer (../shared-memory/), here. The page writes entity matrices into a shared
 * `WebAssembly.Memory` while a Worker culls them, in Rust (a module that imports the shared memory) and again in
 * TypeScript; the two must agree on what was visible.
 */
async function sharedMemoryCheck() {
  const out = { crossOriginIsolated: self.crossOriginIsolated, sharedArrayBuffer: typeof SharedArrayBuffer };
  if (!self.crossOriginIsolated) return { ...out, ran: false, agrees: false };
  try {
    const { run } = await import("/web/threads.js");
    const args = { E: 20000, frac: 0.1, writer: true, frames: 120, warmup: 20 };
    const rust = await run({ ...args, mode: "rust" });
    const ts = await run({ ...args, mode: "ts" });
    const agrees = rust.error === undefined && ts.error === undefined && rust.memoryIsSAB === true && rust.visible > 0 && rust.visible === ts.visible && rust.checksum === ts.checksum;
    return { ...out, ran: true, agrees, rust, ts };
  } catch (error) {
    return { ...out, ran: false, agrees: false, error: String(error?.stack ?? error) };
  }
}

async function main() {
  const result = {
    schema: 1,
    host: query.get("host") ?? "",
    when: new Date().toISOString(),
    userAgent: navigator.userAgent,
    crossOriginIsolated: self.crossOriginIsolated,
    params,
    display: { screenWidth: screen.width, screenHeight: screen.height, devicePixelRatio, viewportWidth: innerWidth, viewportHeight: innerHeight },
  };

  show("shared memory check (T1) ...");
  result.sharedMemory = await sharedMemoryCheck();

  if (typeof canvas.transferControlToOffscreen !== "function") throw new Error("this page cannot transfer a canvas to a worker");
  const size = pixels();
  const offscreen = canvas.transferControlToOffscreen();
  const worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });

  // --- The page's frames. Each animation frame: one stamp to the worker.
  let id = 0;
  const pageTicks = []; // absolute
  /** The phase under way in which the page reads the canvas back ("tick", "stamp", "resized", ...), or null. */
  let reading = null;
  let measuring = false;
  const readbacks = {};
  let hiddenEvents = 0;
  let resizeEvents = 0;
  document.addEventListener("visibilitychange", () => document.hidden && hiddenEvents++);
  addEventListener("resize", () => {
    if (measuring) resizeEvents++;
    worker.postMessage({ type: "resize", ...pixels() });
  });

  // The read-back: one pixel of the stamp block, from the frame the page last received for the canvas.
  const probe = document.createElement("canvas");
  probe.width = probe.height = 1;
  const probeContext = probe.getContext("2d", { willReadFrequently: true });
  function readStamp() {
    const readback = (readbacks[reading] ??= { lag: [], unreadable: 0, ms: [] });
    const before = performance.now();
    probeContext.drawImage(canvas, 24, 24, 1, 1, 0, 0, 1, 1);
    const [red, green, blue] = probeContext.getImageData(0, 0, 1, 1).data;
    readback.ms.push(round3(performance.now() - before));
    if (blue !== (red ^ green ^ 0x5a)) return readback.unreadable++;
    // how many stamps behind the newest one the page has sent
    readback.lag.push((id - (red | (green << 8))) & 0xffff);
  }

  // Part B: in the packet phase a frame's stamp travels with its packet of changed rows, not on its own.
  const packets = createPacketPhase({ post: (message, transfer) => worker.postMessage(message, transfer), params, say: (text) => show(text) });
  let packetResult = null;

  function tick(timestamp) {
    if (reading) readStamp();
    id++;
    if (packets.active) packets.tick(id);
    else worker.postMessage({ type: "stamp", id, t: performance.timeOrigin + performance.now() });
    pageTicks.push(performance.timeOrigin + timestamp);
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  const fromWorker = await new Promise((resolve, reject) => {
    worker.onerror = (event) => reject(new Error(`the worker failed: ${event.message}`));
    worker.onmessage = (event) => {
      const message = event.data;
      if (message.type === "progress") {
        if (!measuring) show(message.text);
      } else if (message.type === "phase") {
        if (message.phase === "read") reading = message.on ? message.when : null;
        if (message.phase === "block") {
          // nothing but the canvas is on screen while the blocks are measured
          measuring = message.on;
          panel.hidden = message.on;
        }
        if (message.phase === "packets" && message.on) {
          packets
            .run()
            .then(
              (measured) => (packetResult = measured),
              (error) => (packetResult = { error: String(error?.stack ?? error) }),
            )
            .then(() => worker.postMessage({ type: "packetsEnd" }));
        }
      } else if (message.type === "applied" || message.type === "t1Ready") packets.applied(message);
      else if (message.type === "result") resolve(message.result);
      else if (message.type === "error") reject(new Error(message.error));
    };
    worker.postMessage({ type: "start", canvas: offscreen, ...size, params }, [offscreen]);
  });

  Object.assign(result, fromWorker);
  // the page's half of the packet phase, with what the worker counted of it
  result.packets = packetResult ? { ...packetResult, worker: fromWorker.packets } : null;
  result.page = {
    refreshMs: round3(median(intervals(pageTicks))),
    hiddenEvents,
    resizeEvents,
    readbacks,
    // the page's own animation frames while each block ran: the page thread stays free in a worker build
    blockTicks: fromWorker.blocks.map((block) => pageTicks.filter((t) => t >= block.beganAbsolute && t <= block.endedAbsolute).map(round3)),
  };
  return result;
}

/** What the page shows at the end: the runner prints the same from the result files. */
function report(result) {
  const lines = [];
  const ms = (value) => (Number.isFinite(value) ? value.toFixed(2).padStart(8) : "       -");
  lines.push(`host ${result.host || "(none)"}  crossOriginIsolated ${result.crossOriginIsolated}  shared memory consumer ${result.sharedMemory.agrees ? "agrees" : "DID NOT RUN OR DISAGREES"}`);
  lines.push(`surface ${result.surface.width} x ${result.surface.height} ${result.format}  refresh ${result.refreshMs} ms (worker), ${result.page.refreshMs} ms (page)`);
  const load = result.load;
  if (load) lines.push(`load ${load.draws} draws x ${load.iterations} iterations = ${load.measuredRefreshPeriods} refresh periods by ${load.calibratedBy}: GPU ${load.gpuMs ?? "-"} ms (after the blocks ${load.gpuAfterMs ?? "-"}), a frame alone submit to done ${load.submitToDoneMs} ms (after ${load.submitToDoneAfterMs})`);
  for (const [when, phase] of Object.entries(result.latency)) {
    const ages = summarize(phase.age);
    const readback = result.page.readbacks[when] ?? { lag: [], unreadable: 0 };
    lines.push(`latency, a frame at every ${when}: stamp age at the frame's start p50 ${ages.p50.toFixed(2)} ms, max ${ages.max.toFixed(2)} ms; read-back lag median ${readback.lag.length ? median(readback.lag) : "-"}, max ${readback.lag.length ? Math.max(...readback.lag) : "-"} stamps (${readback.unreadable} unreadable)`);
  }
  lines.push("");
  lines.push("intervals (ms)        n      fps      p50      p99    p99.9      max   time in >2x median, and in >2x median + half a refresh");
  for (const mode of new Set(result.blocks.map((block) => block.mode))) {
    for (const which of ["tick", "done"]) {
      const s = summarize(blockIntervals(result, mode, which), result.refreshMs);
      lines.push(`${(mode + " " + which).padEnd(16)}${String(s.n).padStart(7)} ${ms(s.fps)} ${ms(s.p50)} ${ms(s.p99)} ${ms(s.p999)} ${ms(s.max)}   ${(s.overTwiceMedianShare * 100).toFixed(2)} %   ${(s.wellOverTwiceMedianShare * 100).toFixed(2)} %`);
    }
  }
  if (result.packets?.error) lines.push("", `packet phase FAILED: ${result.packets.error}`);
  else if (result.packets) {
    lines.push("", "packets (ms, p50)    bytes   writes     pack     copy     post   packet = pack + copy + post   worker: copy    apply   checks");
    for (const config of result.packets.configs) {
      const p50 = (values) => ms(median(values));
      const packet = config.page.packMs.map((pack, frame) => pack + config.page.copyMs[frame] + config.page.postMs[frame]);
      lines.push(`${`${config.rows} ${config.order === "shuffled" ? "shuffled" : ""} ${config.groups === "TRANSFORM" ? "" : "+FLAGS"}`.padEnd(20)}${String(config.bytes).padStart(8)} ${p50(config.page.writesMs)} ${p50(config.page.packMs)} ${p50(config.page.copyMs)} ${p50(config.page.postMs)} ${p50(packet)}                      ${p50(config.worker.copyMs)} ${p50(config.worker.applyMs)}   ${config.checks.matched}/${config.checks.checked}`);
    }
  }
  return lines.join("\n");
}

if (query.get("go") === "1") {
  try {
    const result = await main();
    window.__result = result;
    show(report(result));
  } catch (error) {
    window.__result = { error: String(error?.stack ?? error), crossOriginIsolated: self.crossOriginIsolated, userAgent: navigator.userAgent };
    show(`failed: ${window.__result.error}`);
  }
  window.__done = true;
} else {
  panel.innerHTML = `Render core proof: presenting from a worker (spikes/render-core/worker/README.md).\n\ncrossOriginIsolated: ${self.crossOriginIsolated}\n\n<a href="?go=1">Start a run with the defaults</a> (about ${Math.round(20 + params.blocks * params.modes.length * params.blockSeconds)} s; a GPU load of ${params.load} refresh periods).`;
}
