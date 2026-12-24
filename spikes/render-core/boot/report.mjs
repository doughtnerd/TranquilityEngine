// results.json -> markdown tables (embedded in README.md).
const kb = (n) => (n == null ? '-' : (n / 1024).toFixed(0) + ' KB');
const ms = (s) => (s ? `${s.p50} / ${s.max}` : '-');

export function renderMarkdown(r) {
  const L = [];
  L.push(`Generated ${r.generatedAt}, profile \`${r.profile}\`, Edge ${r.edge}, ${r.machine.cpu} (${r.machine.cores} threads, ${r.machine.memGB} GB), GPU as the page sees it: ${JSON.stringify(r.gpu)}.`);
  L.push(`Machine load average at start: ${JSON.stringify(r.machine.loadavg)} (provisional if other work was running). ${r.note}`);
  L.push('');
  if (r.sizes?.entries?.length) {
    L.push('### 1. Size (minimal renderer: device, lit pipeline, depth target, instanced draw)');
    L.push(`rustc ${r.sizes.rustc}, wasm-bindgen ${r.sizes.wasmBindgen}, wgpu ${r.sizes.wgpu}. Sizes are raw / gzip / brotli (q11) bytes; wasm-bindgen with name and producers sections removed unless stated.`);
    L.push('');
    L.push('| crate | opt | wasm (no wasm-opt) | wasm-bindgen default flags | wasm-opt -O3 | wasm-opt -Os | wasm-opt -Oz | JS glue |');
    L.push('|---|---|---|---|---|---|---|---|');
    const f = (s) => (s ? `${s.raw} / ${s.gzip} / ${s.brotli}` : '-');
    for (const e of r.sizes.entries) L.push(`| ${e.crate} | ${e.profile} | ${f(e.wasm)} | ${f(e.wasmDefaultBindgen)} | ${f(e.opt.O3)} | ${f(e.opt.Os)} | ${f(e.opt.Oz)} | ${f(e.js)} |`);
    L.push('');
    L.push(`wgpu default features produce byte-identical wasm to the \`webgpu\`+\`wgsl\` build: ${r.sizes.defaultEqualsMin}.`);
    L.push('');
  }
  if (r.boot) {
    L.push('### 2. Boot (ms from navigation start, p50 / max over runs; each run is a fresh Edge profile; load 1 cold, later loads warm)');
    L.push('| impl | load | glue loaded | wasm ready | adapter ready | device ready | renderer ready | first frame queued | first submit GPU-done | next rAF after first frame |');
    L.push('|---|---|---|---|---|---|---|---|---|---|');
    for (const [impl, loads] of Object.entries(r.boot))
      for (const [load, m] of Object.entries(loads))
        L.push(`| ${impl} | ${load.replace('load', '')} | ${ms(m.glueLoaded)} | ${ms(m.wasmReady)} | ${ms(m.adapterReady)} | ${ms(m.deviceReady)} | ${ms(m.rendererReady)} | ${ms(m.frameSubmitted)} | ${ms(m.firstSubmitDone)} | ${ms(m.firstFramePresented)} |`);
    L.push('');
  }
  if (r.pipelines) {
    L.push('### 3. Pipeline creation (generated ~1,500-line WGSL, all distinct; p50 / max over runs)');
    L.push('"usable" = start until a pass drawing with every pipeline has finished on the GPU. "issue" = main-thread ms inside the create calls. Gaps are requestAnimationFrame gaps while the page clears a canvas every frame (baseline = same page before creation).');
    L.push('');
    L.push('| mode | n | runs | usable ms | issue ms | longest rAF gap ms | baseline gap ms | long tasks | longest long task ms |');
    L.push('|---|---|---|---|---|---|---|---|---|');
    for (const [k, v] of Object.entries(r.pipelines)) {
      const [mode, n, rep] = k.split('|');
      L.push(`| ${mode}${rep ? ' ' + rep : ''} | ${n} | ${v.runs} | ${ms(v.usableMs)} | ${ms(v.issueMs)} | ${ms(v.maxRafGapMs)} | ${ms(v.baselineMaxRafGapMs)} | ${v.longTasks ? v.longTasks.p50 : '-'} | ${ms(v.maxLongTaskMs)} |`);
    }
    L.push('');
    L.push('Shader size: ' + Object.values(r.pipelines)[0].shaderLines + ' lines, ' + Object.values(r.pipelines)[0].shaderBytes + ' bytes each.');
    const hy = Object.entries(r.pipelines).filter(([k]) => k.startsWith('hybrid'));
    for (const [k, v] of hy) L.push(`- ${k}: JS async warm ${ms(v.extra.jsAsyncWarmMs)} ms, then wgpu blocking creation of the same pipelines ${ms(v.extra.wgpuBlockingAfterWarmMs)} ms.`);
    L.push('');
  }
  if (r.share) {
    L.push('### 4. Device sharing');
    L.push('| step | ok |');
    L.push('|---|---|');
    for (const s of r.share.steps) L.push(`| ${s.s} | ${s.ok ? 'yes' : 'NO'} |`);
    L.push('');
  }
  if (r.timestamps) {
    const t = (x) => x && Object.entries(x).filter(([k]) => k.startsWith('wgpuScenePassMs')).map(([k, v]) => `${k.replace('wgpuScenePassMs_', '')}: ${v.p50.toFixed(4)} (${v.min.toFixed(4)}..${v.max.toFixed(4)}, ${v.distinct} distinct)`).join('; ');
    L.push('### 5. Timestamp queries');
    L.push(`- adapter has timestamp-query: ${r.timestamps.adapterHasTimestampQuery}; wgpu device has it: ${r.timestamps.wgpuHasTimestamps}.`);
    L.push(`- default Edge flags, scene pass ms by repetitions (p50, range): ${t(r.timestamps)}`);
    if (r.timestampsDevFeatures) L.push(`- with --enable-webgpu-developer-features: ${t(r.timestampsDevFeatures)}`);
    L.push('');
  }
  if (r.naga) {
    L.push('### WGSL: Edge (Tint) vs naga');
    L.push(`${r.naga.checked} files checked; naga accepted ${r.naga.nagaAccepted}, Edge accepted ${r.naga.edgeAccepted}; disagreements: ${r.naga.disagreements.length}.`);
    for (const d of r.naga.disagreements) L.push(`- ${d.file}: edge=${d.edge} naga=${d.naga} ${d.error || ''}`);
    L.push('');
  }
  if (r.nativePipelines) {
    L.push('### Native pipeline creation (wgpu on Windows, offscreen, blocking create_render_pipeline)');
    L.push('| backend | n | runs | 1 thread total ms (p50 / max) | per pipeline p50 ms | 8 threads total ms (p50 / max) |');
    L.push('|---|---|---|---|---|---|');
    const st = (xs) => { const s = xs.filter((x) => x != null).sort((a, b) => a - b); return s.length ? `${s[Math.floor(s.length / 2)]} / ${s[s.length - 1]}` : '-'; };
    for (const [k, runs] of Object.entries(r.nativePipelines)) {
      const [b, n] = k.split('|');
      L.push(`| ${b}${runs[0]?.adapter ? ' (' + runs[0].adapter + ')' : ''} | ${n} | ${runs.length} | ${st(runs.map((x) => x.singleThreadTotalMs))} | ${st(runs.map((x) => x.perPipelineP50Ms))} | ${st(runs.map((x) => x.multiThreadTotalMs))} |`);
    }
    L.push('');
  }
  return L.join('\n');
}
