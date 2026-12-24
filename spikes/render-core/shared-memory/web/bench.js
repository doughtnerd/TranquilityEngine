// Question 1: column storage. Variants: a (views over wasm memory, written in place), b (JS arrays, all columns copied
// into wasm every frame), bd (JS arrays, only the changed matrices copied), c (all TypeScript).
import { makePlanes, makeScene, writeMatrix, stepFor, cullTS, checksumTS, stats, timerResolution, loadCore, env } from "./common.js";

export async function run({ variant, E, frac, frames, warmup }) {
  const sc = makeScene(E), planes = makePlanes(), k = stepFor(frac);
  const total = warmup + frames, samples = { write: new Float64Array(frames), handover: new Float64Array(frames), consume: new Float64Array(frames), total: new Float64Array(frames) };
  let mats, bounds, mesh, material, flags, out, doConsume, handover = () => {}, wmats = null, ptrs = null, ex = null;

  if (variant === "c") {
    mats = new Float32Array(E * 16); bounds = sc.bounds; mesh = sc.mesh; material = sc.material; flags = sc.flags; out = new Float32Array(E * 16);
    for (let i = 0; i < E; i++) writeMatrix(mats, sc.base, i, -1);
    doConsume = () => cullTS(mats, bounds, flags, E, planes, out);
  } else {
    ex = await loadCore();
    const al = (bytes) => ex.mem_alloc(bytes);
    ptrs = { mats: al(E * 64), bounds: al(E * 24), mesh: al(E * 4), material: al(E * 4), flags: al(E * 4), planes: al(96), out: al(E * 64) };
    const buf = ex.memory.buffer; // taken after every allocation: no growth afterwards
    const W = { mats: new Float32Array(buf, ptrs.mats, E * 16), bounds: new Float32Array(buf, ptrs.bounds, E * 6), mesh: new Uint32Array(buf, ptrs.mesh, E), material: new Uint32Array(buf, ptrs.material, E), flags: new Uint32Array(buf, ptrs.flags, E), planes: new Float32Array(buf, ptrs.planes, 24) };
    W.planes.set(planes);
    if (variant === "a") {
      mats = W.mats; bounds = W.bounds; mesh = W.mesh; material = W.material; flags = W.flags;
      bounds.set(sc.bounds); mesh.set(sc.mesh); material.set(sc.material); flags.set(sc.flags);
      for (let i = 0; i < E; i++) writeMatrix(mats, sc.base, i, -1);
    } else {
      mats = new Float32Array(E * 16); bounds = sc.bounds; mesh = sc.mesh; material = sc.material; flags = sc.flags;
      for (let i = 0; i < E; i++) writeMatrix(mats, sc.base, i, -1);
      W.mats.set(mats); W.bounds.set(bounds); W.mesh.set(mesh); W.material.set(material); W.flags.set(flags);
      if (variant === "b") {
        handover = () => { W.mats.set(mats); W.bounds.set(bounds); W.mesh.set(mesh); W.material.set(material); W.flags.set(flags); };
      } else {
        wmats = W.mats;
        handover = (f) => { for (let i = f % k; i < E; i += k) { const o = i * 16; for (let j = 0; j < 16; j++) wmats[o + j] = mats[o + j]; } };
      }
    }
    doConsume = () => ex.cull(ptrs.mats, ptrs.bounds, ptrs.flags, E, ptrs.planes, ptrs.out);
  }

  let visible = 0;
  for (let f = 0; f < total; f++) {
    const t0 = performance.now();
    for (let i = f % k; i < E; i += k) writeMatrix(mats, sc.base, i, f);
    const t1 = performance.now();
    handover(f);
    const t2 = performance.now();
    visible = doConsume();
    const t3 = performance.now();
    if (f >= warmup) { const j = f - warmup; samples.write[j] = t1 - t0; samples.handover[j] = t2 - t1; samples.consume[j] = t3 - t2; samples.total[j] = t3 - t0; }
  }
  const sum = variant === "c" ? checksumTS(new Uint32Array(out.buffer), visible) : ex.checksum(ptrs.out, visible) >>> 0;
  return { variant, E, frac, frames, warmup, visible, checksum: sum, resolution: timerResolution(), env: env(), write: stats(samples.write), handover: stats(samples.handover), consume: stats(samples.consume), total: stats(samples.total) };
}
