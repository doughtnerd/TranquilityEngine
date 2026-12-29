// The two renderers' draws at one path frame, matched (task X2). Pure; draws.test.mjs drives it.
//
// A draw is `[indexed, index or vertex count, instances, how many]` (recorder.mjs). Within a compared group (groups.mjs) a
// core draw and a Babylon draw with the same count and the same instances are the same draw. What is left on either side
// is gathered by its index count, which is the mesh as far as a draw says, and gets one reading of READINGS. Matched
// draws cancel, so the leftovers' differences add up to the group's: the extra draws are the leftovers, all of them.
import { drawGroup, COMPARED } from "./groups.mjs";

/** What a leftover is, in words. */
export const READINGS = Object.freeze({
  split: "the same instances, cut into a different number of draws",
  instances: "a different number of instances of this mesh",
  gpu: "the GPU decided how many instances: only the numbers of draws are compared",
  core: "only the core draws it",
  babylon: "only Babylon draws it",
  unknown: "the GPU wrote the whole draw: neither its mesh nor its instances can be read",
});

const sum = (list) => list.reduce((a, b) => a + b, 0);

/** The leftovers of two lists of draws in one group: `{ matched, only: [{ indexed, count, core, babylon, coreDraws, babylonDraws, reading }] }`. */
export function matchDraws(core, babylon) {
  const sides = [new Map(), new Map()];
  [core, babylon].forEach((list, side) => {
    for (const [indexed, count, instances, n] of list) {
      const key = `${indexed}/${count}/${instances}`;
      const seen = sides[side].get(key);
      if (seen) seen.n += n;
      else sides[side].set(key, { indexed, count, instances, n });
    }
  });
  let matched = 0;
  const left = new Map();
  const leave = (d, side, n) => {
    if (n <= 0) return;
    const key = d.count === null ? "unknown" : `${d.indexed}/${d.count}`;
    let e = left.get(key);
    if (!e) left.set(key, (e = { indexed: d.indexed, count: d.count, core: [], babylon: [] }));
    for (let i = 0; i < n; i++) e[side].push(d.instances);
  };
  for (const [key, c] of sides[0]) {
    // a draw whose arguments the GPU wrote is not known to be the same as another
    const same = c.count === null || c.instances === null ? 0 : Math.min(c.n, sides[1].get(key)?.n ?? 0);
    matched += same;
    leave(c, "core", c.n - same);
    if (same) sides[1].get(key).n -= same;
  }
  for (const b of sides[1].values()) leave(b, "babylon", b.n);
  const only = [...left.values()].map((e) => ({ ...e, coreDraws: e.core.length, babylonDraws: e.babylon.length, reading: readingOf(e) }));
  only.sort((a, b) => Math.abs(b.coreDraws - b.babylonDraws) - Math.abs(a.coreDraws - a.babylonDraws) || (b.count ?? 0) - (a.count ?? 0));
  return { matched, only };
}

function readingOf(e) {
  if (e.count === null) return "unknown";
  if (!e.babylon.length) return "core";
  if (!e.core.length) return "babylon";
  if ([...e.core, ...e.babylon].includes(null)) return "gpu";
  return sum(e.core) === sum(e.babylon) ? "split" : "instances";
}

/**
 * One path frame's passes of both arms (`[{ label, kind, count, draws, indirect, dispatches, list }]`, or null for an
 * arm without the frame) as `{ groups, alone, unknown }`: `groups` one a COMPARED entry, `{ name, core, babylon, passes,
 * matched, only }` with each side's `{ draws, indirect }`; `alone` the passes the other side has none of, `{ arm, name,
 * draws, indirect, dispatches }`; `unknown` the core's labels with no group.
 */
export function compareFrame(core, babylon) {
  const groups = COMPARED.map((c) => ({ name: c.name, core: { draws: 0, indirect: 0 }, babylon: { draws: 0, indirect: 0 }, passes: [], lists: { core: [], babylon: [] } }));
  const alone = new Map(), unknown = new Set();
  for (const [arm, passes] of [["core", core], ["babylon", babylon]]) {
    for (const p of passes ?? []) {
      const at = drawGroup(arm, p.label);
      if (!at.known) unknown.add(p.label || "(unlabelled)");
      const group = groups.find((x) => x.name === at.group);
      if (group) {
        group[arm].draws += p.draws;
        group[arm].indirect += p.indirect;
        group.lists[arm].push(...p.list);
        const row = group.passes.find((r) => r.arm === arm && r.name === at.name);
        if (row) {
          row.passes += p.count;
          row.draws += p.draws;
          row.indirect += p.indirect;
        } else group.passes.push({ arm, name: at.name, passes: p.count, draws: p.draws, indirect: p.indirect });
        continue;
      }
      const key = `${arm}/${at.name}`;
      const row = alone.get(key) ?? { arm, name: at.name, draws: 0, indirect: 0, dispatches: 0 };
      row.draws += p.draws;
      row.indirect += p.indirect;
      row.dispatches += p.dispatches;
      alone.set(key, row);
    }
  }
  return {
    groups: groups.map(({ lists, ...x }) => ({ ...x, ...matchDraws(lists.core, lists.babylon) })),
    alone: [...alone.values()].sort((a, b) => b.draws - a.draws || b.dispatches - a.dispatches),
    unknown: [...unknown].sort(),
  };
}

/**
 * Where the arguments of a frame's indirect draws came from, by pass: `[{ arm, name, compared, indirect, read, gpu,
 * unseen }]` for each pass that has some, `compared` whether its draws are matched against the other renderer's.
 */
export function argumentsOf(arm, passes) {
  const by = new Map();
  for (const p of passes ?? []) {
    if (!p.indirect) continue;
    const at = drawGroup(arm, p.label);
    let row = by.get(at.name);
    if (!row) by.set(at.name, (row = { arm, name: at.name, compared: at.group !== null, indirect: 0, read: 0, gpu: 0, unseen: 0 }));
    for (const k of ["indirect", "read", "gpu", "unseen"]) row[k] += p[k];
  }
  return [...by.values()];
}
