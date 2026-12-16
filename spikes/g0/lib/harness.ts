// Runs one spike: its cases with warm-up and timed iterations, GPU timestamps per pass where the adapter has
// `timestamp-query`, else the CPU time from submit to onSubmittedWorkDone. Every spike and case is bounded in time.
import { PassTimer } from "./gpu.ts";
import { rate, spikeStatus, type CaseResult, type Profile, type SpikeResult, type Value, type Work } from "./report.ts";
import { roundSummary, sig, summarize } from "./stats.ts";

export interface CaseSpec {
  name: string;
  params?: Record<string, Value>;
  /** Encodes one iteration. Give each timed pass `timestampWrites: t.next("label")`. */
  encode(enc: GPUCommandEncoder, t: PassTimer): void;
  /** Work per iteration, reported as a rate against the GPU median (CPU median without timestamps). */
  work?: Work;
  /** Read-backs after the last iteration (counters, checksums), merged into `derived`. */
  check?(): Promise<Record<string, Value>>;
  /** Extra derived values worked out from the GPU median and per-pass medians. */
  derive?(gpuMs: number | undefined, passes: Record<string, number>): Record<string, Value | undefined>;
}

export interface SpikeContext {
  device: GPUDevice;
  adapter: GPUAdapter;
  features: ReadonlySet<string>;
  profile: Profile;
  /** `full` on a real GPU, `smoke` on a software adapter: picks the problem size. */
  pick<T>(full: T, smoke: T): T;
  measure(spec: CaseSpec): Promise<void>;
  skip(name: string, reason: string, params?: Record<string, Value>): void;
  fact(key: string, value: SpikeResult["facts"][string]): void;
  note(text: string): void;
  timeLeftMs(): number;
}

export interface Spike {
  id: string;
  title: string;
  adr: string;
  /** The ADR questions this spike answers, quoted short. */
  answers: string[];
  run(ctx: SpikeContext): Promise<void>;
}

export interface HarnessOptions {
  device: GPUDevice;
  adapter: GPUAdapter;
  profile: Profile;
  /** Wall-clock bound for the whole spike. */
  spikeBudgetMs: number;
  /** Wall-clock bound for one case's timed iterations. */
  caseBudgetMs: number;
  warmup: number;
  maxIterations: number;
  minIterations: number;
  log(text: string): void;
}

export async function runSpike(spike: Spike, o: HarnessOptions): Promise<SpikeResult> {
  const started = performance.now();
  const result: SpikeResult = { id: spike.id, title: spike.title, adr: spike.adr, answers: spike.answers, status: "ok", wallMs: 0, facts: {}, notes: [], cases: [] };
  const { device } = o;
  const features = new Set<string>([...device.features]);
  const timed = features.has("timestamp-query");
  const timer = new PassTimer(device, timed);
  const resolve = timed ? device.createBuffer({ size: timer.capacity * 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC }) : null;
  const read = timed ? device.createBuffer({ size: timer.capacity * 16, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST }) : null;
  const deadline = started + o.spikeBudgetMs;
  let lost = false;
  device.lost.then(() => (lost = true));

  const iterate = async (spec: CaseSpec): Promise<{ gpu: number | null; cpu: number; encode: number; passes: Map<string, number> }> => {
    timer.reset();
    const t0 = performance.now();
    const enc = device.createCommandEncoder({ label: spec.name });
    spec.encode(enc, timer);
    const used = timer.used;
    if (resolve && read && used > 0) {
      enc.resolveQuerySet(timer.querySet!, 0, used * 2, resolve, 0);
      enc.copyBufferToBuffer(resolve, 0, read, 0, used * 16);
    }
    const commands = enc.finish();
    const t1 = performance.now();
    device.queue.submit([commands]);
    await device.queue.onSubmittedWorkDone();
    const t2 = performance.now();
    const passes = new Map<string, number>();
    let gpu: number | null = null;
    if (read && used > 0) {
      await read.mapAsync(GPUMapMode.READ, 0, used * 16);
      const ts = new BigUint64Array(read.getMappedRange(0, used * 16));
      let sum = 0;
      let valid = true;
      timer.passLabels.forEach((label, i) => {
        const begin = ts[2 * i];
        const end = ts[2 * i + 1];
        if (end < begin || begin === 0n) valid = false;
        const ms = Number(end - begin) / 1e6;
        sum += ms;
        passes.set(label, (passes.get(label) ?? 0) + ms);
      });
      read.unmap();
      gpu = valid ? sum : null;
    }
    return { gpu, cpu: t2 - t1, encode: t1 - t0, passes };
  };

  const ctx: SpikeContext = {
    device,
    adapter: o.adapter,
    features,
    profile: o.profile,
    pick: (full, smoke) => (o.profile === "full" ? full : smoke),
    timeLeftMs: () => deadline - performance.now(),
    fact: (key, value) => {
      result.facts[key] = value;
    },
    note: (text) => {
      result.notes.push(text);
    },
    skip: (name, reason, params = {}) => {
      result.cases.push({ case: name, params, gpuMs: null, cpuMs: null, encodeMs: null, skipped: reason });
    },
    measure: async (spec) => {
      const params = spec.params ?? {};
      if (lost) {
        ctx.skip(spec.name, "device lost", params);
        return;
      }
      if (performance.now() > deadline) {
        ctx.skip(spec.name, "spike time budget spent", params);
        return;
      }
      o.log(`${spike.id} / ${spec.name}`);
      const caseResult: CaseResult = { case: spec.name, params, gpuMs: null, cpuMs: null, encodeMs: null };
      try {
        device.pushErrorScope("out-of-memory");
        device.pushErrorScope("validation");
        const first = await iterate(spec);
        const validation = await device.popErrorScope();
        const oom = await device.popErrorScope();
        if (validation || oom) throw new Error((validation ?? oom)!.message.split("\n")[0]);
        // The first run told us how long one takes: never let warm-up and iterations overrun the case budget.
        const one = Math.max(first.cpu, 0.01);
        const caseEnd = Math.min(performance.now() + o.caseBudgetMs, deadline);
        const warm = Math.min(o.warmup, Math.floor(o.caseBudgetMs / 4 / one));
        for (let i = 0; i < warm && performance.now() < caseEnd; i++) await iterate(spec);
        const gpu: number[] = [];
        const cpu: number[] = [];
        const encode: number[] = [];
        const passSamples = new Map<string, number[]>();
        for (let i = 0; i < o.maxIterations; i++) {
          if (i >= o.minIterations && performance.now() + one > caseEnd) break;
          if (i > 0 && performance.now() > deadline) break;
          const r = await iterate(spec); // the first run (pipeline creation, first use) is never a sample
          if (r.gpu !== null) gpu.push(r.gpu);
          cpu.push(r.cpu);
          encode.push(r.encode);
          for (const [k, v] of r.passes) {
            if (!passSamples.has(k)) passSamples.set(k, []);
            passSamples.get(k)!.push(v);
          }
        }
        caseResult.gpuMs = roundSummary(summarize(gpu));
        caseResult.cpuMs = roundSummary(summarize(cpu));
        caseResult.encodeMs = roundSummary(summarize(encode));
        const passes: Record<string, number> = {};
        for (const [k, v] of passSamples) {
          const s = summarize(v);
          if (s) passes[k] = sig(s.median, 4);
        }
        if (Object.keys(passes).length > 1) caseResult.passes = passes;
        const ms = caseResult.gpuMs?.median ?? caseResult.cpuMs?.median;
        const derived: Record<string, Value> = { ...rate(spec.work, ms) };
        if (spec.work && caseResult.gpuMs === null) derived.rateFrom = "cpu";
        if (spec.derive) for (const [k, v] of Object.entries(spec.derive(caseResult.gpuMs?.median, passes))) if (v !== undefined) derived[k] = typeof v === "number" ? sig(v, 4) : v;
        if (spec.check) Object.assign(derived, await spec.check());
        if (Object.keys(derived).length > 0) caseResult.derived = derived;
      } catch (e) {
        caseResult.error = String((e as Error).message ?? e).slice(0, 300);
      }
      result.cases.push(caseResult);
    },
  };

  // Set-up outside measure() (buffers, pipelines, fills) runs inside its own validation scope, so an error there is
  // the spike's, not an uncaptured one.
  device.pushErrorScope("validation");
  try {
    await spike.run(ctx);
  } catch (e) {
    result.status = "error";
    result.error = String((e as Error).message ?? e).slice(0, 300);
  }
  const setupError = await device.popErrorScope();
  if (setupError) {
    result.notes.push(`set-up validation error: ${setupError.message.split("\n")[0].slice(0, 300)}`);
    if (result.status === "ok") result.status = "partial";
  }
  result.status = spikeStatus(result);
  timer.querySet?.destroy();
  resolve?.destroy();
  read?.destroy();
  result.wallMs = Math.round(performance.now() - started);
  return result;
}
