/**
 * One connection's lifecycle message for a sent tick (ADR 0402; the layout is at the top of `server.ts`): this tick's
 * despawns and leaves, the pending relayouts and structure changes of ghosts whose spawn went, then spawns not sent
 * yet, in id order, while the budget lasts (at least one). It marks what it wrote in the connection's records.
 */
import { BitWriterImpl } from "../bits";
import type { ServerGhost } from "./ghosts";
import type { Lifecycle, PeerState } from "./peerRecords";
import { writeIdGaps, writeSpawn, writeSpec, writeStructure, type WriteString } from "./wire";

/**
 * @internal Write the message, or return null when it has nothing. `budgetBits` bounds the spawns: they stop once the
 * next one, guessed the size of the last, wouldn't fit.
 */
export function writeLifecycle(ps: PeerState, ghostOf: (id: number) => ServerGhost | undefined, tick: number, despawns: number[], leaves: number[], budgetBits: number): Uint8Array | null {
  const relayouts: ServerGhost[] = [];
  const changes: ServerGhost[] = [];
  const spawns: ServerGhost[] = [];
  for (const [id, pg] of ps.known) {
    const g = ghostOf(id);
    if (!g) continue;
    if (!pg.spawnSent) spawns.push(g);
    else {
      if (pg.layoutSent < g.layoutVersion) relayouts.push(g);
      if (pg.structureSent < g.structure.version) changes.push(g);
    }
  }
  if (despawns.length + leaves.length + relayouts.length + changes.length + spawns.length === 0) return null;
  const byId = (a: { id: number }, b: { id: number }) => a.id - b.id;
  despawns.sort((a, b) => a - b);
  leaves.sort((a, b) => a - b);
  relayouts.sort(byId);
  changes.sort(byId);
  spawns.sort(byId);
  const w = new BitWriterImpl(256);
  // Reliable and in order: a string is the client's as soon as it's written (`StringTableOut`).
  const defined: number[] = [];
  const tableWrite = ps.table.writer(defined);
  const str: WriteString = (bw, value) => {
    tableWrite(bw, value);
    if (defined.length > 0) {
      ps.table.acked(defined);
      defined.length = 0;
    }
  };
  const record: Lifecycle = { states: [] };
  writeIdGaps(w, despawns);
  writeIdGaps(w, leaves);
  w.writeVarUint(relayouts.length);
  let previous = 0;
  for (const g of relayouts) {
    w.writeVarUint(g.id - previous);
    previous = g.id;
    w.writeVarUint(g.layoutVersion);
    writeSpec(w, g.layout.spec, str);
    g.layout.codec.write(w, g.state as unknown as Record<string, number>);
    ps.known.get(g.id)!.layoutSent = g.layoutVersion;
    record.states.push({ id: g.id, layout: g.layoutVersion, state: g.state, spawn: false });
  }
  w.writeVarUint(changes.length);
  previous = 0;
  for (const g of changes) {
    w.writeVarUint(g.id - previous);
    previous = g.id;
    writeStructure(w, g.structure, tick, str);
    ps.known.get(g.id)!.structureSent = g.structure.version;
  }
  // Spawns last, each after a 1 bit (a 0 bit ends them), so they stop where the budget does.
  previous = 0;
  let last = 0;
  for (const g of spawns) {
    if (previous !== 0 && w.length + last > budgetBits) break;
    const start = w.length;
    const pg = ps.known.get(g.id)!;
    w.writeBits(1, 1);
    w.writeVarUint(g.id - previous);
    previous = g.id;
    writeSpawn(w, g.spawn, g.layout.spec, str);
    w.writeVarUint(g.layoutVersion);
    writeStructure(w, g.structure, tick, str);
    g.layout.codec.write(w, g.state as unknown as Record<string, number>);
    last = w.length - start;
    pg.spawnSent = true;
    pg.layoutSent = g.layoutVersion;
    pg.structureSent = g.structure.version;
    record.states.push({ id: g.id, layout: g.layoutVersion, state: g.state, spawn: true });
    ps.typeBits.set(g.type, (ps.typeBits.get(g.type) ?? 0) + last);
  }
  w.writeBits(0, 1);
  if (record.states.length > 0) ps.lifecycle.set(tick, record);
  return w.finish();
}
