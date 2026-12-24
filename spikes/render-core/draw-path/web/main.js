// ?impl=js|wgpu|websys &mode=0..3 &n=N &frames=F &warmup=W   -> window.__result (timing run, one config)
// ?verify=1 &ns=1000,5000 &impls=js,wgpu,websys                -> window.__result (pixel comparison across impls + native files)
import * as S from "./scene.js";
const q = new URLSearchParams(location.search);
const impl = q.get("impl"), mode = Number(q.get("mode") ?? 0), n = Number(q.get("n") ?? 1000);
const frames = Number(q.get("frames") ?? 300), warmup = Number(q.get("warmup") ?? 60);

async function load(name) {
  if (name === "js") return (await import("./impl-js.js")).Renderer;
  const m = await import(`./pkg/${name}/${name === "wgpu" ? "wgpu_impl" : "websys_impl"}.js`);
  await m.default();
  return m.Renderer;
}
async function make(name) {
  const canvas = document.createElement("canvas");
  canvas.width = S.W; canvas.height = S.H;
  document.getElementById("c").appendChild(canvas);
  const R = await load(name);
  const r = await R.create(canvas, S.wgsl(), S.W, S.H);
  for (const m of S.meshes()) r.add_mesh(m.verts, m.idx);
  const inst = S.instanceList();
  r.set_instances(inst.draws, inst.data);
  return r;
}
const pct = (a, p) => a[Math.min(a.length - 1, Math.round((a.length - 1) * p))];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function probe() {
  const a = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
  let res = 0;
  { let last = performance.now(), mn = Infinity; for (let i = 0; i < 200000; i++) { const t = performance.now(); if (t > last) { mn = Math.min(mn, t - last); last = t; } } res = mn; }
  return { crossOriginIsolated, timerResolutionMs: res, adapter: { vendor: a.info.vendor, architecture: a.info.architecture, device: a.info.device, description: a.info.description, isFallbackAdapter: a.info.isFallbackAdapter },
    features: [...a.features], maxBufferSize: a.limits.maxBufferSize, ua: navigator.userAgent };
}

async function timing() {
  const r = await make(impl);
  const t0 = performance.now();
  if (mode === 1) { /* instances are set in make() */ } else { const d = S.drawList(n); r.set_draws(d.draws, d.uniforms); }
  const uploadMs = performance.now() - t0;
  const t1 = performance.now(); r.prepare(mode); const prepareMs = performance.now() - t1;
  const times = [], dts = [];
  let i = 0, last = 0;
  await new Promise((done) => {
    const loop = (ts) => {
      const a = performance.now(); r.frame(mode); const b = performance.now();
      if (i >= warmup) { times.push(b - a); dts.push(ts - last); }
      last = ts;
      if (++i < warmup + frames) requestAnimationFrame(loop); else done();
    };
    requestAnimationFrame(loop);
  });
  const px = await r.capture(mode);
  let lit = 0; for (let k = 0; k < px.length; k += 4) if (px[k] > 40 || px[k + 1] > 40 || px[k + 2] > 40) lit++;
  const s = times.slice().sort((x, y) => x - y), ds = dts.slice().sort((x, y) => x - y);
  return { times, impl, mode, n: mode === 1 ? 0 : n, frames: times.length, p50: pct(s, .5), p99: pct(s, .99), p999: pct(s, .999), max: s[s.length - 1], mean: s.reduce((x, y) => x + y, 0) / s.length,
    frameIntervalP50: pct(ds, .5), uploadMs, prepareMs, instanceBytes: mode === 1 ? r.instance_bytes() : 0, hash: S.fnv1a(px), litPixels: lit, adapterInfo: r.adapter_info() };
}

async function verify() {
  const ns = (q.get("ns") ?? "1000,5000,10000").split(",").map(Number);
  const names = (q.get("impls") ?? "js,wgpu,websys").split(",");
  const rs = {}; for (const nm of names) rs[nm] = await make(nm);
  const rows = [];
  for (const nn of ns) {
    const d = S.drawList(nn);
    for (const nm of names) rs[nm].set_draws(d.draws, d.uniforms);
    for (const md of [0, 1, 2, 3]) {
      if (md === 1 && nn !== ns[0]) continue;
      const px = {};
      for (const nm of names) { rs[nm].prepare(md); px[nm] = await rs[nm].capture(md); }
      let native = null;
      try { const resp = await fetch(`/native/native-${nn}-${md}.bgra`); if (resp.ok) native = new Uint8Array(await resp.arrayBuffer()); } catch {}
      const ref = px[names[0]];
      const diff = (a, b) => { let mx = 0, cnt = 0; for (let k = 0; k < a.length; k++) { const e = Math.abs(a[k] - b[k]); if (e) cnt++; if (e > mx) mx = e; } return { maxChannelDiff: mx, differingBytes: cnt }; };
      let lit = 0; for (let k = 0; k < ref.length; k += 4) if (ref[k] > 40 || ref[k + 1] > 40 || ref[k + 2] > 40) lit++;
      const row = { n: md === 1 ? 0 : nn, mode: md, litPixels: lit, hashes: Object.fromEntries(names.map((nm) => [nm, S.fnv1a(px[nm])])) };
      for (const nm of names.slice(1)) row[`${nm}_vs_${names[0]}`] = diff(px[nm], ref);
      if (native) { row.native_hash = S.fnv1a(native); row.native_vs_js = diff(native, ref); }
      rows.push(row);
    }
  }
  return rows;
}

try {
  window.__result = q.get("verify") ? { probe: await probe(), rows: await verify() } : q.get("probe") ? await probe() : await timing();
} catch (e) { window.__error = String(e && e.stack || e); }
window.__done = true;
