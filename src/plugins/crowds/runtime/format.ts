/**
 * The crowds plugin's files (ADR 0786 §4.1, §4.3): `*.crowdset.json` (archetypes, variants, clips, tier distances,
 * weights) and `*.crowdlanes.json` (lane nodes and edges), read leniently (0279: a bad entry is dropped or clamped and
 * reported as a problem, never thrown) and written back in a stable form. Pure. Internal to the plugin.
 */
import { formatJson } from "../../../engine/core/jsonText";
import { CROWD_LANES_FORMAT, CROWD_SET_FORMAT, DEFAULT_TIER_DISTANCES, type CrowdArchetype, type CrowdClipRef, type CrowdLanesAsset, type CrowdSet } from "./types";

/** One thing a parse dropped or corrected. */
export interface CrowdFileProblem {
  readonly message: string;
}

/** A parse's value and what it corrected. */
export interface Parsed<T> {
  readonly value: T;
  readonly problems: readonly CrowdFileProblem[];
}

/** The default capsule radius, metres. */
export const DEFAULT_AGENT_RADIUS = 0.3;
const HEX = /^#[0-9a-fA-F]{6}$/;

const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
const num = (v: unknown, fallback: number): number => (typeof v === "number" && Number.isFinite(v) ? v : fallback);

/** An empty crowd set. */
export const emptyCrowdSet = (): CrowdSet => ({ format: CROWD_SET_FORMAT, archetypes: [] });

/** A new archetype for `model` with the default walk clips left for the user to fill. */
export function defaultArchetype(model = ""): CrowdArchetype {
  return { model, variants: [["#808080"]], clips: [{ name: "idle", clip: "", speed: 0 }, { name: "walk", clip: "", speed: 1.4 }], tierDistances: [...DEFAULT_TIER_DISTANCES], weight: 1, radius: DEFAULT_AGENT_RADIUS };
}

function parseClip(raw: unknown, where: string, problems: CrowdFileProblem[]): CrowdClipRef | null {
  const o = obj(raw);
  if (!o || typeof o.name !== "string" || o.name === "") {
    problems.push({ message: `${where}: a clip needs a name; dropped` });
    return null;
  }
  const speed = num(o.speed, 0);
  if (speed < 0) problems.push({ message: `${where}: clip "${o.name}" has a negative speed; 0 used` });
  const clip: CrowdClipRef = { name: o.name, clip: typeof o.clip === "string" ? o.clip : "", speed: Math.max(0, speed) };
  const duration = num(o.duration, NaN);
  return duration > 0 ? { ...clip, duration } : clip;
}

function parseArchetype(raw: unknown, where: string, problems: CrowdFileProblem[]): CrowdArchetype | null {
  const o = obj(raw);
  if (!o) {
    problems.push({ message: `${where}: not an object; dropped` });
    return null;
  }
  const variants: string[][] = [];
  if (Array.isArray(o.variants)) {
    o.variants.forEach((v, i) => {
      if (!Array.isArray(v)) return void problems.push({ message: `${where}: variant ${i} isn't a list of colours; dropped` });
      const slots = v.filter((c): c is string => typeof c === "string" && HEX.test(c));
      if (slots.length !== v.length) problems.push({ message: `${where}: variant ${i} has colours that aren't #rrggbb; dropped them` });
      variants.push(slots.length ? slots : ["#808080"]);
    });
  }
  const clips = (Array.isArray(o.clips) ? o.clips : []).map((c, i) => parseClip(c, `${where} clip ${i}`, problems)).filter((c): c is CrowdClipRef => c !== null);
  const td = Array.isArray(o.tierDistances) ? o.tierDistances : [];
  const tiers = DEFAULT_TIER_DISTANCES.map((d, i) => Math.max(0, num(td[i], d))) as [number, number, number, number];
  for (let i = 1; i < 4; i++) {
    if (tiers[i]! < tiers[i - 1]!) {
      problems.push({ message: `${where}: tier ${i + 1} starts before tier ${i}; raised to match` });
      tiers[i] = tiers[i - 1]!;
    }
  }
  return {
    model: typeof o.model === "string" ? o.model : "",
    variants: variants.length ? variants : [["#808080"]],
    clips,
    tierDistances: tiers,
    weight: Math.max(0, num(o.weight, 1)),
    radius: Math.max(0.05, num(o.radius, DEFAULT_AGENT_RADIUS)),
  };
}

/** Reads a crowd set; `path` names it in problems. */
export function parseCrowdSet(raw: unknown, path = "crowd set"): Parsed<CrowdSet> {
  const problems: CrowdFileProblem[] = [];
  const o = obj(raw);
  if (!o) return { value: emptyCrowdSet(), problems: [{ message: `${path}: not a crowd set object` }] };
  if (o.format !== undefined && o.format !== CROWD_SET_FORMAT) problems.push({ message: `${path}: format "${String(o.format)}" isn't ${CROWD_SET_FORMAT}; read as it` });
  const archetypes = (Array.isArray(o.archetypes) ? o.archetypes : []).map((a, i) => parseArchetype(a, `${path} archetype ${i}`, problems)).filter((a): a is CrowdArchetype => a !== null);
  return { value: { format: CROWD_SET_FORMAT, archetypes }, problems };
}

/** Writes a crowd set as its file's JSON text. */
export const formatCrowdSet = (set: CrowdSet): string => formatJson({ format: CROWD_SET_FORMAT, archetypes: set.archetypes });

/** Empty lanes. */
export const emptyCrowdLanes = (): CrowdLanesAsset => ({ format: CROWD_LANES_FORMAT, nodes: [], edges: [], agentsPerMetre: 0.1 });

/** Reads lanes; edges naming missing nodes, or joining a node to itself, are dropped. */
export function parseCrowdLanes(raw: unknown, path = "crowd lanes"): Parsed<CrowdLanesAsset> {
  const problems: CrowdFileProblem[] = [];
  const o = obj(raw);
  if (!o) return { value: emptyCrowdLanes(), problems: [{ message: `${path}: not a crowd lanes object` }] };
  const nodes: [number, number, number][] = [];
  (Array.isArray(o.nodes) ? o.nodes : []).forEach((n, i) => {
    if (Array.isArray(n) && n.length >= 3 && n.slice(0, 3).every((v) => typeof v === "number" && Number.isFinite(v))) nodes.push([n[0], n[1], n[2]]);
    else {
      problems.push({ message: `${path}: node ${i} isn't [x, y, z]; placed at the origin` });
      nodes.push([0, 0, 0]);
    }
  });
  const edges: [number, number, number, number][] = [];
  (Array.isArray(o.edges) ? o.edges : []).forEach((e, i) => {
    const a = Array.isArray(e) ? e[0] : undefined, b = Array.isArray(e) ? e[1] : undefined;
    const ok = Number.isInteger(a) && Number.isInteger(b) && a !== b && a >= 0 && b >= 0 && a < nodes.length && b < nodes.length;
    if (!ok) return void problems.push({ message: `${path}: edge ${i} doesn't join two nodes; dropped` });
    const [pa, pb] = [nodes[a as number]!, nodes[b as number]!];
    if (pa[0] === pb[0] && pa[1] === pb[1] && pa[2] === pb[2]) return void problems.push({ message: `${path}: edge ${i} has no length; dropped` });
    edges.push([a as number, b as number, Math.max(0, num((e as unknown[])[2], 2)), num((e as unknown[])[3], 0) & 0xff]);
  });
  return { value: { format: CROWD_LANES_FORMAT, nodes, edges, agentsPerMetre: Math.max(0, num(o.agentsPerMetre, 0.1)) }, problems };
}

/** Writes lanes as their file's JSON text (one node and one edge a line). */
export function formatCrowdLanes(lanes: CrowdLanesAsset): string {
  const rows = (list: readonly (readonly number[])[]): string => (list.length ? `[\n    ${list.map((r) => JSON.stringify(r)).join(",\n    ")}\n  ]` : "[]");
  return `{\n  "format": ${JSON.stringify(CROWD_LANES_FORMAT)},\n  "agentsPerMetre": ${lanes.agentsPerMetre},\n  "nodes": ${rows(lanes.nodes)},\n  "edges": ${rows(lanes.edges.map((e) => (e[3] ? [e[0], e[1], e[2], e[3]] : [e[0], e[1], e[2]])))}\n}\n`;
}
