// The reference harness's page functions for object kinds (task H5a): what the page says about the kinds it draws, the
// wait until they are idle, a capture taken at one point of a cycle, and a crossfade held part-way. Each function is
// self-contained (run.mjs sends it as source text, `call`), reads and writes only the public `myco` API (the player's
// published `__myco`) and the harness's own captures, never an internal by property name, but for one: the core's
// counters, which have no public key, from the surface's diagnostics (ruling R156: for the tools, never a Playwright spec).

/**
 * The kinds' public counters now, as flat keys (`{ values, notes }`): `frame.*` from `Graphics.frameStats` (the frame's
 * draw calls and triangles, and the cluster and many-lights counters, which lag the frame by two or three); `partition.*` from
 * `WorldPartition.stats` while the World streams a partition; `crowds.*` summed over every `engine.Crowd` (how many,
 * how many run, agents, the target, agents by tier 0 to 4 and past the range, `crowds.tier0` … `crowds.tier5`);
 * `lod.<node>.level` and `lod.<node>.visibility` for every `LODGroup` (`currentLevel`, `visibility`: the main camera's);
 * `counters.<name>` on the core's arm (`Graphics.renderCore.frame`), from the running World's diagnostics (`counters` of
 * the core's part, the worker surface's where the core is in a worker); and `time.frameCount`. A part the page does not
 * publish is left out, with a note.
 */
export function kindStats(engine) {
  const values = {}, notes = [];
  const T = engine.Time;
  values["time.frameCount"] = T.frameCount;
  try {
    const s = engine.Graphics.frameStats;
    for (const k of ["drawCalls", "triangles", "clusters", "clusterTriangles", "clusterInstances", "sampledLights", "lightGridIndices"]) if (typeof s?.[k] === "number") values[`frame.${k}`] = s[k];
    if (typeof s?.backend === "string") values["frame.backend"] = s.backend;
  } catch (err) {
    notes.push(`Graphics.frameStats could not be read: ${err?.message ?? err}`);
  }
  try {
    if (engine.Graphics.renderCore?.frame) {
      const parts = globalThis.engine?.world?.render?.diagnostics?.().features;
      const counters = parts?.coreFrame?.counters ?? parts?.coreWorker?.counters;
      if (counters) for (const k in counters) values[`counters.${k}`] = counters[k];
      else notes.push("this build does not report the core's counters (features.coreFrame.counters)");
    }
  } catch (err) {
    notes.push(`the core's counters could not be read: ${err?.message ?? err}`);
  }
  try {
    const P = engine.WorldPartition;
    if (P && P.enabled) {
      const s = P.stats;
      for (const k of ["unloaded", "loading", "loaded", "active", "cellsPending", "hlodLoaded", "hlodDrawn", "loadFailures"]) if (typeof s[k] === "number") values[`partition.${k}`] = s[k];
    }
  } catch (err) {
    notes.push(`WorldPartition.stats could not be read: ${err?.message ?? err}`);
  }
  const classOf = (name, published) => {
    if (published) return published;
    try {
      return typeof engine.getComponentClass === "function" ? engine.getComponentClass(name) ?? null : null;
    } catch {
      return null; // not registered: the plugin is off
    }
  };
  const Crowd = classOf("engine.Crowd", null);
  if (Crowd) {
    const crowds = engine.GameObject.findObjectsOfType(Crowd);
    if (crowds.length) {
      const tiers = [0, 0, 0, 0, 0, 0];
      let running = 0, agents = 0, target = 0;
      for (const c of crowds) {
        if (c.running) running++;
        const s = c.stats;
        if (!s) continue;
        agents += s.agents;
        target += s.target;
        for (let t = 0; t < 6; t++) tiers[t] += s.byTier?.[t] ?? 0;
      }
      Object.assign(values, { "crowds.components": crowds.length, "crowds.running": running, "crowds.agents": agents, "crowds.target": target });
      tiers.forEach((n, t) => (values[`crowds.tier${t}`] = n));
    }
  }
  const LODGroup = classOf("engine.LODGroup", engine.LODGroup);
  if (LODGroup) {
    for (const g of engine.GameObject.findObjectsOfType(LODGroup)) {
      const name = g.gameObject?.name ?? "?";
      values[`lod.${name}.level`] = g.currentLevel;
      values[`lod.${name}.visibility`] = g.visibility;
    }
  } else notes.push("the LODGroup component's class is not published: no group's level is read");
  return { values, notes };
}

/**
 * Resolves when the kinds are idle, judged by `read(engine).values` (`kindStats`) once an animation frame: idle once
 * every `spec.require` (`{ key, op, value, tier }`, op one of == != > >= < <=; one with a `tier` only while that is
 * `Graphics.quality`) holds and no key of `spec.stable` has changed from the frame before, for `spec.frames` frames
 * running. Gives up after `spec.bound` frames. Resolves `{ idle, frames, last, unmet, moving }`: the frames waited, the
 * last values, the requirements not met and the stable keys still changing at the end (both empty when idle).
 */
export function waitIdle(engine, spec, read) {
  const test = (v, op, want) => {
    if (v === undefined) return false;
    switch (op) {
      case "==": return v === want;
      case "!=": return v !== want;
      case ">": return v > want;
      case ">=": return v >= want;
      case "<": return v < want;
      case "<=": return v <= want;
      default: return false;
    }
  };
  return new Promise((done, fail) => {
    let frames = 0, run = 0, before = null;
    const tick = () => {
      try {
        frames++;
        const v = read(engine).values;
        const unmet = (spec.require ?? []).filter((r) => (!r.tier || r.tier === engine.Graphics.quality) && !test(v[r.key], r.op, r.value)).map((r) => ({ ...r, was: v[r.key] ?? null }));
        const moving = before ? (spec.stable ?? []).filter((k) => v[k] !== before[k]) : [...(spec.stable ?? [])];
        before = v;
        run = unmet.length || moving.length ? 0 : run + 1;
        if (run >= Math.max(1, spec.frames ?? 1)) return done({ idle: true, frames, last: v, unmet: [], moving: [] });
        if (frames >= spec.bound) return done({ idle: false, frames, last: v, unmet, moving });
        globalThis.requestAnimationFrame(tick);
      } catch (err) {
        fail(err);
      }
    };
    globalThis.requestAnimationFrame(tick);
  });
}

/**
 * One armed engine frame at a chosen point of a cycle (a temporal dither that repeats every `period` frames): waits in
 * animation frames until the next engine frame's `Time.frameCount` will be `phase` modulo `period`, arms every capture
 * named in `keys` (as captureOneFrame does), and in the next callback stops each that has `stop` and disarms each that
 * has `disarm` (babylon/page.mjs and core/page.mjs: copy no later frame). Resolves `{ before, after, waited }`, the
 * frame counts at the two callbacks and the callbacks waited; rejects past `2 · period + 2` callbacks.
 */
export function captureAtPhase(g, keys, period, phase) {
  const count = () => g.__myco.Time.frameCount;
  return new Promise((done, fail) => {
    let waited = 0;
    const tick = () => {
      try {
        const before = count();
        if ((before + 1) % period !== phase) {
          if (++waited > 2 * period + 2) return fail(new Error(`the frame count never came to ${phase} modulo ${period} (it read ${before} after ${waited} frames)`));
          return g.requestAnimationFrame(tick);
        }
        for (const k of keys) g[k]?.arm?.();
        g.requestAnimationFrame(() => {
          try {
            for (const k of keys) {
              if (typeof g[k]?.stop === "function") g[k].stop();
              else if (typeof g[k]?.disarm === "function") g[k].disarm();
            }
            done({ before, after: count(), waited });
          } catch (err) {
            fail(err);
          }
        });
      } catch (err) {
        fail(err);
      }
    };
    g.requestAnimationFrame(tick);
  });
}

/**
 * Holds one LOD group part-way through a crossfade, through the public API only (task H5a): on the tier with
 * `lodCrossfade` (the caller set it), the group on the node named `spec.group` is given `fadeDuration` `spec.duration`
 * and `forceLevel` `spec.level`; the frame its `currentLevel` first reads that level starts the fade (progress 0), and
 * each animation frame after, progress is `Time.realtimeSinceStartup` since then over the duration (the visibility
 * service's fade clock is the World's real time, `service.ts` `tick`). Once `spec.steps` · progress reaches
 * `spec.steps · spec.fraction − spec.early`, `fadeDuration` becomes `spec.freeze` (a duration so long that the fade no
 * longer moves: a frame's step is then dt / freeze). Resolves `{ held, t, rank, frames, notes }`: the progress when
 * frozen and the dither rank it shows, round(steps · t) (`lodFade.ts`: the Bayer ranks kept); `held` false, with a
 * reason, when the level never came, or progress was already past the step when first seen (a stalled tab).
 */
export function fadeTo(engine, spec) {
  const LODGroup = engine.LODGroup ?? (typeof engine.getComponentClass === "function" ? engine.getComponentClass("engine.LODGroup") : null);
  const group = LODGroup ? engine.GameObject.findObjectsOfType(LODGroup).find((x) => x.gameObject?.name === spec.group) : null;
  if (!group) return Promise.resolve({ held: false, reason: `no LODGroup on a node named ${spec.group}`, t: null, rank: null, frames: 0, notes: [] });
  const now = () => engine.Time.realtimeSinceStartup;
  const notes = [];
  if (group.fade !== "crossfade") notes.push(`${spec.group}'s fade is ${group.fade}, not crossfade: it snaps`);
  if (engine.Graphics?.quality !== spec.tier) notes.push(`the tier is ${engine.Graphics?.quality}, not ${spec.tier}`);
  group.fadeDuration = spec.duration;
  group.forceLevel = spec.level;
  const goal = spec.steps * spec.fraction;
  return new Promise((done, fail) => {
    let frames = 0, start = null;
    const tick = () => {
      try {
        frames++;
        if (start === null) {
          if (group.currentLevel === spec.level) start = now();
          else if (frames >= spec.bound) return done({ held: false, reason: `${spec.group} never drew level ${spec.level} in ${frames} frames (it reads ${group.currentLevel})`, t: null, rank: null, frames, notes });
          return globalThis.requestAnimationFrame(tick);
        }
        const t = (now() - start) / spec.duration;
        if (spec.steps * t < goal - spec.early) {
          if (frames >= spec.bound) return done({ held: false, reason: `the fade reached ${t.toFixed(4)} of ${spec.fraction} in ${frames} frames`, t, rank: null, frames, notes });
          return globalThis.requestAnimationFrame(tick);
        }
        group.fadeDuration = spec.freeze;
        const rank = Math.round(spec.steps * t);
        if (rank !== Math.round(goal)) return done({ held: false, reason: `the fade was first seen at ${t.toFixed(4)} (rank ${rank}), past ${spec.fraction} (rank ${Math.round(goal)}): a frame came late`, t, rank, frames, notes });
        // One more frame, so the frozen duration is the one the next selection reads.
        globalThis.requestAnimationFrame(() => done({ held: true, reason: null, t, rank, frames: frames + 1, notes }));
      } catch (err) {
        fail(err);
      }
    };
    globalThis.requestAnimationFrame(tick);
  });
}

/**
 * Ends a held fade (`fadeTo`): the tier `spec.tier` first (without `lodCrossfade` every level change snaps), then, two
 * animation frames later, the group's `forceLevel` back to -1 and its `fadeDuration` to `spec.duration`. Resolves the
 * quality and the group's level then.
 */
export function endFade(engine, spec) {
  const LODGroup = engine.LODGroup ?? (typeof engine.getComponentClass === "function" ? engine.getComponentClass("engine.LODGroup") : null);
  const group = LODGroup ? engine.GameObject.findObjectsOfType(LODGroup).find((x) => x.gameObject?.name === spec.group) : null;
  if (engine.Graphics.quality !== spec.tier) engine.Graphics.quality = spec.tier;
  return new Promise((done) =>
    globalThis.requestAnimationFrame(() =>
      globalThis.requestAnimationFrame(() => {
        if (group) {
          group.forceLevel = -1;
          group.fadeDuration = spec.duration;
        }
        done({ quality: engine.Graphics.quality, level: group ? group.currentLevel : null });
      }),
    ),
  );
}

/** Sets `Graphics.quality` to `tier` unless it already reads it (a tier set again rebuilds nothing, but is not asked). Returns what it reads. */
export function setQuality(engine, tier) {
  if (engine.Graphics.quality !== tier) engine.Graphics.quality = tier;
  return engine.Graphics.quality;
}
