// Shared page helpers: GPU timing hooks, adapter info, hitch (rAF gap + long task) monitor, device shim.
export const q = new URLSearchParams(location.search);

/** Records when the first requestAdapter / requestDevice / submit finish, whoever calls them (JS, wgpu or web-sys). */
export function instrument(marks) {
  const gpu = navigator.gpu;
  if (!gpu) return;
  const reqA = GPU.prototype.requestAdapter;
  GPU.prototype.requestAdapter = async function (...a) {
    marks.requestAdapterCalled ??= performance.now();
    const r = await reqA.apply(this, a);
    marks.adapterReady ??= performance.now();
    if (r && !marks.adapterInfo) {
      const i = r.info || {};
      marks.adapterInfo = { vendor: i.vendor, architecture: i.architecture, device: i.device, description: i.description };
      marks.adapterFeatures = [...r.features];
    }
    return r;
  };
  const reqD = GPUAdapter.prototype.requestDevice;
  GPUAdapter.prototype.requestDevice = async function (...a) {
    const r = await reqD.apply(this, a);
    marks.deviceReady ??= performance.now();
    return r;
  };
  const submit = GPUQueue.prototype.submit;
  GPUQueue.prototype.submit = function (...a) {
    if (marks.firstSubmit === undefined) {
      marks.firstSubmit = performance.now();
      this.onSubmittedWorkDone().then(() => (marks.firstSubmitDone = performance.now()));
    }
    return submit.apply(this, a);
  };
}

export const nextFrame = () => new Promise((r) => requestAnimationFrame(r));

/** Makes wgpu / web-sys, which call navigator.gpu.requestAdapter().requestDevice(), receive this existing device. */
export function shareDevice(adapter, device) {
  navigator.gpu.requestAdapter = async () =>
    new Proxy(adapter, {
      get(t, p) {
        if (p === 'requestDevice') return async () => device;
        const v = Reflect.get(t, p, t);
        return typeof v === 'function' ? v.bind(t) : v;
      },
    });
}

/** rAF-gap and long-task monitor. Optionally clears a canvas through `ctx` each frame so GPU back-pressure shows. */
export class Hitch {
  constructor(draw) {
    this.draw = draw;
    this.gaps = [];
    this.longTasks = [];
    this.big = [];
    this.t0 = performance.now();
    this.running = false;
    try {
      this.po = new PerformanceObserver((l) => {
        for (const e of l.getEntries()) if (this.running) this.longTasks.push(e.duration);
      });
      this.po.observe({ entryTypes: ['longtask'] });
    } catch {}
  }
  start() {
    this.running = true;
    this.last = performance.now();
    const tick = (t) => {
      if (!this.running) return;
      this.gaps.push(t - this.last);
      if (t - this.last > 50) this.big.push({ atMs: Math.round(t - this.t0), gapMs: Math.round(t - this.last) });
      this.last = t;
      this.draw?.(t);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  stop() {
    this.running = false;
    const g = this.gaps.slice(1);
    const sorted = [...g].sort((a, b) => a - b);
    return {
      frames: g.length,
      maxGapMs: g.length ? Math.max(...g) : 0,
      p50GapMs: sorted.length ? sorted[Math.floor(sorted.length / 2)] : 0,
      gapsOver50ms: g.filter((x) => x > 50).length,
      bigGaps: this.big.slice(0, 6),
      longTasks: this.longTasks.length,
      maxLongTaskMs: this.longTasks.length ? Math.max(...this.longTasks) : 0,
    };
  }
}

export function done(result) {
  window.__result = result;
  document.title = 'done';
}
export function fail(e) {
  window.__result = { error: String(e && e.stack ? e.stack : e) };
}
