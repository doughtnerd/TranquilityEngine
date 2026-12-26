// What each World drew (task F9; core-frame.md §5, F11: "each listing what the core frame does not draw yet"): read from
// the page's console. The core frame says each thing it cannot draw yet once a surface, in the design's words
// (src/engine/render/core/frame/cannotDraw.ts `warnOnce`): "[myco] the core frame does not draw terrain yet (task D17a);
// drawn without it." Its other start-up lines (no WebGPU, so Babylon draws; the core busy; the frame not started) say
// the core World is not drawing the core frame at all. Pure: lines in, a summary out.

const CANNOT = /^\[myco\] the core frame does not draw (.+?) yet(?: \(task ([^)]+)\))?; drawn without it\.?$/;
/** A line that says the core World is not drawing the core frame (createRenderSurface.ts, CoreSurface.ts). */
const NOT_CORE = [
  /Graphics\.renderCore\.frame is on, and this browser has no WebGPU/,
  /Graphics\.renderCore\.frame is on, and WebGPU gave no device/,
  /Graphics\.renderCore\.frame is on, and the render core could not start/,
  /Graphics\.renderCore\.frame is on, and another World's surface has the render core/,
];
/** Other core-frame lines worth showing (the frame not whole yet, the worker's fallback, a failed status). */
const CORE_NOTE = /core frame|renderCore/i;

/** One console line's text: a "cannot draw" entry `{ what, task }`, or null. */
export function cannotDrawOf(text) {
  const m = CANNOT.exec(String(text).trim());
  return m ? { what: m[1].replace(/^"|"$/g, ""), task: m[2] ?? null } : null;
}

/**
 * What the core frame drew, from a launch's console lines (`[{ type, text }]`): `{ cannotDraw: [{ what, task }],
 * notCore: [text], notes: [text], whole }`. `whole` is true only when no line said something is not drawn and none said
 * the core frame did not start. Each entry once, in the order said.
 */
export function coreDrew(lines) {
  const cannotDraw = [], notCore = [], notes = [];
  const seen = new Set();
  for (const { text } of lines) {
    const t = String(text).trim();
    if (seen.has(t)) continue;
    seen.add(t);
    const c = cannotDrawOf(t);
    if (c) cannotDraw.push(c);
    else if (NOT_CORE.some((r) => r.test(t))) notCore.push(t);
    else if (t.startsWith("[myco]") && CORE_NOTE.test(t)) notes.push(t);
  }
  return { cannotDraw, notCore, notes, whole: cannotDraw.length === 0 && notCore.length === 0 };
}

/** Several launches' summaries as one (each entry once, launches in order). */
export function mergeDrew(summaries) {
  const key = (c) => `${c.what}\u0000${c.task}`;
  const byKey = new Map(), notCore = new Set(), notes = new Set();
  for (const s of summaries) {
    for (const c of s.cannotDraw) if (!byKey.has(key(c))) byKey.set(key(c), c);
    for (const n of s.notCore) notCore.add(n);
    for (const n of s.notes) notes.add(n);
  }
  return { cannotDraw: [...byKey.values()], notCore: [...notCore], notes: [...notes], whole: byKey.size === 0 && notCore.size === 0 };
}

/** The row's label: what the core frame drew, in a sentence. */
export function drewSentence(drew) {
  if (drew.notCore.length) return `the core World did not draw the core frame (${drew.notCore.join("; ")}): its rows time something else`;
  if (!drew.cannotDraw.length) return "the core frame said nothing it cannot draw: it drew the whole scene";
  return `the core frame draws less than Babylon's: it does not draw ${drew.cannotDraw.map((c) => (c.task ? `${c.what} (${c.task})` : c.what)).join(", ")}`;
}
