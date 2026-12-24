const fs=require('fs');
function edit(d,f){let t=fs.readFileSync(d,'utf8');const crlf=t.includes('\r\n');t=t.replace(/\r\n/g,'\n');const n=f(t);if(n===t)throw new Error('no change '+d);fs.writeFileSync(d,crlf?n.replace(/\n/g,'\r\n'):n);}
function rep(t,a,b){if(!t.includes(a))throw new Error('missing: '+a.slice(0,60));return t.replace(a,b);}
edit('src/engine/render/core/CoreHost.ts',t=>{
 t=rep(t,"    const feeds = this.feeds;\n    for (let i = 0; i < feeds.length; i++) if (runs(feeds[i]!)) feeds[i]!.prepare(this, c, s);",
 "    const feeds = this.feeds;\n    const P = ((globalThis as any).__p ??= { prep: 0, begin: 0, plan: 0, apply: 0, n: 0 });\n    const t0 = performance.now();\n    for (let i = 0; i < feeds.length; i++) if (runs(feeds[i]!)) feeds[i]!.prepare(this, c, s);\n    const t1 = performance.now();");
 t=rep(t,"    const summary = this.plan();\n    if (!summary.refused) for (let i = 0; i < feeds.length; i++) if (runs(feeds[i]!)) feeds[i]!.apply(this, summary);\n    return summary;",
 "    const t2 = performance.now();\n    const summary = this.plan();\n    const t3 = performance.now();\n    if (!summary.refused) for (let i = 0; i < feeds.length; i++) if (runs(feeds[i]!)) feeds[i]!.apply(this, summary);\n    const t4 = performance.now();\n    P.prep += t1 - t0; P.begin += t2 - t1; P.plan += t3 - t2; P.apply += t4 - t3; P.n++;\n    return summary;");
 return t;});
edit('src/engine/render/babylon/BabylonRenderer.ts',t=>rep(t,"    s.drawListsMs = this.visibility.takeListsMs() + takeVirtualShadowFeedMs(this.scene) + this.coreMs;",
 `    const __l = this.visibility.takeListsMs(), __v = takeVirtualShadowFeedMs(this.scene);
    {
      const G = globalThis as any;
      const P = (G.__p ??= { prep: 0, begin: 0, plan: 0, apply: 0, n: 0 });
      const key = !renderCoreWanted() ? "ts" : P.n === 0 ? "core-nohost" : this.coreMs > 0 ? "core-fallback" : "core-listed";
      const A = (G.__a ??= {} as Record<string, number[]>);
      const a = (A[key] ??= [0, 0, 0, 0, 0, 0, 0, 0, 0]);
      a[0]++; a[1] += __l; a[2] += __v; a[3] += this.coreMs; a[4] += P.prep; a[5] += P.begin; a[6] += P.plan; a[7] += P.apply; a[8] += P.n;
      P.prep = P.begin = P.plan = P.apply = P.n = 0;
      G.__n = (G.__n ?? 0) + 1;
      if (G.__n % 1800 === 0) {
        for (const k of Object.keys(A)) {
          const x = A[k]!, n = x[0]!;
          console.log("[nightcity-bench] probe " + k + " frames " + n + " lists " + (x[1]! / n).toFixed(3) + " vsm " + (x[2]! / n).toFixed(3) + " coreMs " + (x[3]! / n).toFixed(3) + " | hostFrames " + x[8] + " prep " + (x[4]! / n).toFixed(3) + " begin+write " + (x[5]! / n).toFixed(3) + " plan " + (x[6]! / n).toFixed(3) + " apply " + (x[7]! / n).toFixed(3));
        }
        G.__a = {};
      }
    }
    s.drawListsMs = __l + __v + this.coreMs;`));
