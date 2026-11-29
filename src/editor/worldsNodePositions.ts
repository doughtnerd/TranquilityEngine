// The Worlds graph's node positions for the session (ADR 0382, 0526): each project's stored positions, read once from
// `.myco/worlds-graph.json` and shared by every Worlds panel copy, kept when the user moves a World or renames one, and
// written back when the project can be saved.
import { signal } from "@preact/signals";
import type { EditorProject } from "./projects";
import type { WorldRef } from "./worldsConfig";
import { readWorldsGraph, renameNode, writeWorldsGraph, type NodePositions } from "./worldsGraphPositions";

const positionCache = new WeakMap<EditorProject, NodePositions>();
/** Bumped when any project's positions are read or change; reading it tracks them. */
const positionsVersion = signal(0);
/** Projects whose positions are being read. */
const reading = new WeakSet<EditorProject>();

/** The project's stored node positions, or null while they're being read (the first call starts the read). Tracks. */
export function nodePositionsOf(project: EditorProject): NodePositions | null {
  void positionsVersion.value;
  const known = positionCache.get(project);
  if (known) return known;
  if (reading.has(project)) return null;
  reading.add(project);
  void readWorldsGraph(project).then((read) => {
    if (positionCache.has(project)) return;
    positionCache.set(project, read);
    positionsVersion.value++;
  });
  return null;
}

/** Keep new node positions: for this session, and in `.myco/worlds-graph.json` when the project can be saved. */
export function storeNodePositions(project: EditorProject, next: NodePositions): void {
  positionCache.set(project, next);
  positionsVersion.value++;
  if (project.canSave) void writeWorldsGraph(project, next).catch((e) => console.warn(`Couldn't save the Worlds graph layout: ${e}`));
}

/** A stored position follows a World's rename (ADR 0382). */
export function renameNodePosition(project: EditorProject, kind: WorldRef["kind"], from: string, to: string): void {
  const before = positionCache.get(project);
  if (!before) return;
  const after = renameNode(before, kind, from, to);
  if (after !== before) storeNodePositions(project, after);
}
