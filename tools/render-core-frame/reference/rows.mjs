// The scene reference in the harness's rows (task H6, ruling R107): each shadow row's captured layers judged against
// the scene (reference/scene.mjs, reference/judge.mjs), on both sides, and the rows of targets where Babylon is not the
// reference (reference/notReference.mjs) turned from "core vs Babylon" rows into the core's verdict against the scene.
//
// - Every shadow row the reference can work out gets `scene: { babylon, core }` (`babylon` empty for a local light's map,
//   whose texels are not the core's kind of value: R162): one entry a capture of each side
//   (`{ load, capture, verdict, off, silhouette, acceptedAtSilhouette, largest, offBy, missing, extra, mirroredOff,
//   notes }`), so a row says how each renderer's layer stands against the scene beside how they stand to each other.
// - A row whose target is "not the reference" drops its core-against-Babylon figures (`change` null, kept as
//   `babylonChange` for the record) and takes the status "equal to the scene" when every core capture is, else
//   "<n> texel(s) off the scene" (the worst capture), or "not judged against the scene" when no reference was made.
// - The proof (`referenceProof`): where both renderers agree (the sun's cascades and plain map, less any target of
//   the "not the reference" table), both must be equal to the scene; a Babylon layer off there says the reference is
//   wrong, not the core.
import { judgeLayer } from "./judge.mjs";
import { notReferenceEntry } from "./notReference.mjs";
import { cascadeHistory, cascadePasses, layerReference } from "./scene.mjs";

/** The maps the proof checks (both renderers agree there). */
export const PROVEN_ON = Object.freeze(["shadow.cascades", "shadow.plain"]);

/**
 * `rows` (results.mjs's shadow rows) with the scene's judgement added (see the head of this file). `captures` the run's
 * records (in the order they were made); `scene` reference/scene.mjs `loadScene`'s; `read(file)` decodes a layer file
 * (`{ header, image }`); `sample` the fixture's name (the table's entries by fixture).
 */
export function judgeShadowRows(rows, captures, scene, { read, sample = null } = {}) {
  const sizeOf = (c) => c.shadowLayers?.find((l) => l.map === "shadow.cascades" && l.width)?.width ?? 1024;
  const cascades = scene ? cascadeHistory(scene, captures, sizeOf) : new Map();
  const memo = new Map();
  return rows.map((row) => {
    const entry = notReferenceEntry(sample, row.target);
    const judged = { babylon: [], core: [] };
    if (scene) {
      for (const c of captures) {
        if (c.station !== row.station || c.set !== row.set || !Array.isArray(c.shadowLayers)) continue;
        const layer = c.shadowLayers.find((l) => l.target === row.target);
        if (!layer?.file) continue;
        const local = layer.map === "shadow.spot" || layer.map === "shadow.point";
        // a local light's map is the core's own (R162): Babylon's holds a biased depth or, a point light's, a distance
        if (local && c.arm !== "core") continue;
        const drawn = cascades.get(c)?.[layer.cascade ?? 0];
        // everything the reference is made from: a cascade's also from the passes its capture says drew it
        // (`cascadePasses`), in which the two sides' captures of one scene differ
        const passes = layer.map === "shadow.cascades" ? cascadePasses(c, layer) : "";
        // and from whose map it is (the core moves no caster of a sun's along its normal, Babylon does)
        const key = [c.arm === "core", layer.target, layer.width, layer.height, (c.held?.scene ?? []).join(";"), local ? "" : JSON.stringify(c.held?.cameras?.[0] ?? null), layer.map === "shadow.cascades" && drawn ? Array.from(drawn.transform).join(",") : "", passes].join("|");
        let made = memo.get(key);
        if (made === undefined) {
          try {
            made = layerReference(scene, c, layer, cascades);
          } catch (err) {
            made = { error: err.message };
          }
          memo.set(key, made);
        }
        const side = judged[c.arm === "core" ? "core" : "babylon"];
        if (!made) continue;
        if (made.error) {
          side.push({ load: c.load, capture: c.capture, verdict: `not judged: ${made.error}`, off: null, notes: [] });
          continue;
        }
        const got = read(layer.file);
        const j = judgeLayer(got.image.data, made.reference, got.image.width, got.image.height, made.names);
        const notes = [...made.notes];
        const verdict = j.verdict;
        if (j.mirroredOff < j.off) notes.push(`${j.mirroredOff} texel(s) off with the reference's rows reversed: the stored row order is not the one the reference assumes (FLIP_Y)`);
        side.push({ load: c.load, capture: c.capture, verdict, off: j.off, silhouette: j.silhouette, acceptedAtSilhouette: j.acceptedAtSilhouette, snapped: j.snapped ?? 0, largest: j.largest, offBy: j.offBy, missing: j.missing, extra: j.extra, mirroredOff: j.mirroredOff, notes });
      }
    }
    const out = { ...row, scene: judged };
    if (!entry) return out;
    out.notReference = entry;
    out.babylonChange = row.change ?? null;
    out.change = null;
    const core = judged.core;
    if (!core.length || core.some((s) => s.off === null)) out.status = "not judged against the scene";
    else {
      const worst = Math.max(...core.map((s) => s.off));
      out.status = worst === 0 ? "equal to the scene" : `${worst} texel(s) off the scene`;
    }
    out.notes = [...(row.notes ?? []).filter((n) => !/^the two sides did different things/.test(n)), `Babylon is not the reference here (${entry.date}): judged against the scene`];
    return out;
  });
}

/**
 * The proof of the reference (H6's brief: both renderers must agree with it where they agree with each other):
 * `{ checked, babylonOff, coreOff, setAside, proven }` over the rows of `PROVEN_ON` maps, each count the layer captures
 * off the scene; `setAside` the rows left out because Babylon is not the reference there; `proven` when some were
 * checked and none of Babylon's is off.
 */
export function referenceProof(rows) {
  let checked = 0, babylonOff = 0, coreOff = 0, setAside = 0;
  for (const r of rows) {
    if (!PROVEN_ON.includes(r.map) || !r.scene) continue;
    // a target where Babylon is not the reference proves nothing of the reference: the two renderers need not agree
    if (r.notReference) {
      setAside++;
      continue;
    }
    for (const s of r.scene.babylon) {
      checked++;
      if (s.off !== 0) babylonOff++;
    }
    for (const s of r.scene.core) {
      checked++;
      if (s.off !== 0) coreOff++;
    }
  }
  return { checked, babylonOff, coreOff, setAside, proven: checked > 0 && babylonOff === 0 && coreOff === 0 };
}

/**
 * The run's problems from the proof: Babylon's layers off the scene where both renderers agree (the reference is
 * wrong there, or both renderers are, and nothing it says of other targets stands until that is settled).
 */
export function referenceProblems(rows) {
  const p = referenceProof(rows);
  if (!p.checked || !p.babylonOff) return [];
  return [`the scene reference is not proven: ${p.babylonOff} of Babylon's cascade and plain layer captures are off the scene (${p.coreOff} of the core's), where the two renderers agree: the reference is wrong there until shown otherwise`];
}

/** A row's judgement against the scene as report lines (none when the row has none). */
export function sceneLines(row) {
  const lines = [];
  for (const arm of ["babylon", "core"]) {
    const list = row.scene?.[arm] ?? [];
    if (!list.length) continue;
    const words = list.map((s) => {
      let w = `load ${s.load}: ${s.verdict}`;
      if (s.off) w += ` (largest ${s.largest.toExponential(2)}; by caster ${Object.entries(s.offBy).map(([k, v]) => `${k} ${v}`).join(", ")}; ${s.missing} missing, ${s.extra} extra)`;
      if (s.acceptedAtSilhouette) w += `, ${s.acceptedAtSilhouette} at a silhouette within a texel`;
      if (s.snapped) w += `, ${s.snapped} within the rasteriser's snap`;
      return w;
    });
    lines.push(`    ${arm === "core" ? "the core" : "Babylon"} vs the scene: ${words.join("; ")}`);
    for (const n of [...new Set(list.flatMap((s) => s.notes ?? []))]) lines.push(`    scene note: ${n}`);
  }
  return lines;
}
