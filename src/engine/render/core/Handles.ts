/**
 * The handle supply of the core's row tables (ADR 0827; `api-and-models.md` section 3.2, rulings R6, R7 and R41):
 * moved out of `CoreHost.ts` unchanged (seam T4 of the stages' plan). Task B15 (the pools, the `table_try_alloc`
 * fallback, `scene_reserve` in the loaders, the FIFO and retirement tests) works here.
 *
 * **What it holds.** For each row table (`ROW_TABLE_IDS`): a pool of {@link POOL_ROWS} handles, filled again after every
 * `frame_begin` that returned Ok ({@link Handles.begun}, `table_alloc_batch`), so a frame's creates cost no call into
 * the module; the count of handles the writers hold; the rows freed since the last `frame_begin` and in the frame
 * before, which the core has not returned to its supply yet (R41); and the rows the host last asked the core to
 * reserve. The core owns the free list, its first-in-first-out order and the retirement of a slot whose generation
 * reaches 1,023: nothing here reorders or retires a handle.
 *
 * **What a frame asks.** {@link Handles.rowsFor} says how many rows `frame_begin` should reserve for a table: row 0,
 * the objects asked or held (the larger), the pool and the rows not yet back; it grows by half as much again at
 * least, and never shrinks.
 *
 * **When both are used up.** `alloc` answers 0 (handle 0 is never valid): the core counts the refusal
 * (`Diagnostics.createRefused`), this warns once, and the row is not made. That is a missing {@link Handles.reserve},
 * a bug in a loader, not a wait: the next `frame_begin` reserves for what the writers hold, and a reserve makes room at once.
 *
 * **The memory rule.** Past the pool {@link Handles.alloc} calls `table_try_alloc` (class A0, so it never grows the
 * memory as built; the host's header still lists it among the calls after which a view is taken again), and
 * {@link Handles.begun} reads the handles the core wrote through the memory as it is after `table_alloc_batch` (A1):
 * no view is kept across either.
 *
 * **Tables asked for on demand** (every row table but 1 to 5: the light table, 14, the LOD group table, 19, and layout
 * revision 11's row tables, 21 to 31): a game without lights, LOD groups, static blocks, terrains and the rest makes
 * none of their rows, so each costs nothing (no row, not even row 0, and no pool refill) until it is first asked for:
 * by {@link Handles.reserve} or {@link Handles.alloc}. From then on it is a row table like the drawables'. An `alloc` that asks first, with no row reserved, answers 0 as a full table does, and the next
 * `frame_begin` reserves the table: a writer reserves before it makes its first rows. The proof's tables (1 to 5) are
 * asked for from the start, as they always were.
 *
 * Per frame it allocates nothing: its state is typed arrays and whole numbers.
 *
 * Internal to the render core: never part of the public API. Imports nothing of the renderer.
 */
import { STATUS_OK, TABLE_BATCH, TABLE_DRAWABLE, TABLE_MATERIAL, TABLE_MESH, TABLE_SUBMESH } from "./abi";
import { ROW_TABLE_IDS, type CoreMemory, type RowTableId } from "./CoreMemory";
import { HANDLE_INDEX_MASK } from "./MeshWriter";

/** Handles each row table's pool holds after `frame_begin`. */
export const POOL_ROWS = 256;

/** The length of an array by table id. */
const BY_ID = ROW_TABLE_IDS[ROW_TABLE_IDS.length - 1] + 1;
/** The row tables asked for from the start, the proof's (1 to 5); every other row table costs nothing until asked for (see the file's header). */
const FROM_START: readonly RowTableId[] = [TABLE_DRAWABLE, TABLE_BATCH, TABLE_MESH, TABLE_SUBMESH, TABLE_MATERIAL];

/** See the file's header. */
export class Handles {
  /** By table id: the pool's handles, of which `[next, filled)` are not yet handed out. */
  private readonly pools: Uint32Array[] = [];
  private readonly next = new Uint32Array(BY_ID);
  private readonly filled = new Uint32Array(BY_ID);
  /** By table id: handles the writers hold; rows freed since the last `frame_begin` and in the frame before; rows asked for. */
  private readonly live = new Uint32Array(BY_ID);
  private readonly freedNow = new Uint32Array(BY_ID);
  private readonly freedBefore = new Uint32Array(BY_ID);
  private readonly reserved = new Uint32Array(BY_ID);
  /** By table id: 1 once the table was asked for (always for the proof's tables), 0 for a table on demand until then. */
  private readonly asked = new Uint8Array(BY_ID);
  private readonly run: number[] = [];
  private readonly aside: number[] = [];
  private warned = false;

  constructor(private readonly memory: CoreMemory) {
    for (let t = 0; t < BY_ID; t++) this.pools.push(new Uint32Array(0));
    for (let i = 0; i < ROW_TABLE_IDS.length; i++) {
      const t = ROW_TABLE_IDS[i]!;
      this.pools[t] = new Uint32Array(POOL_ROWS);
      this.asked[t] = FROM_START.includes(t) ? 1 : 0;
    }
  }

  /**
   * The rows `frame_begin` should reserve for `table` when the writers say they hold or will make `objects` objects:
   * row 0, the larger of `objects` and the handles held, the pool, and the rows freed in the last two frames, which
   * the core has not taken back yet (R41). When that is more than last asked it grows to it, and by half as much again
   * at least; it never shrinks. The number is kept as what was asked. 0, whatever `objects` is, for a table on demand
   * nobody has asked for yet (no `alloc` or `reserve` of it).
   */
  rowsFor(table: RowTableId, objects: number): number {
    if (this.asked[table] === 0) return 0;
    const held = Math.max(objects, this.live[table]!);
    const rows = 1 + held + POOL_ROWS + this.freedNow[table]! + this.freedBefore[table]!;
    if (rows > this.reserved[table]!) this.reserved[table] = Math.max(rows, this.reserved[table]! + (this.reserved[table]! >>> 1));
    return this.reserved[table]!;
  }

  /**
   * A `frame_begin` returned Ok: what was freed two frames ago is back in the core's supply (R41), and every table's
   * pool is filled again. `scratch` is an address the core may write the handles at (the host's argument block).
   */
  begun(scratch: number): void {
    this.freedBefore.set(this.freedNow);
    this.freedNow.fill(0);
    for (let i = 0; i < ROW_TABLE_IDS.length; i++) {
      const t = ROW_TABLE_IDS[i]!;
      // A table on demand nobody asked for has no row: there is nothing to take.
      if (this.asked[t] !== 0) this.refill(t, scratch);
    }
  }

  /**
   * A new row of `table`: its handle, or 0 when the table is full (the core counts it, and it is warned of once; the
   * next `frame_begin` reserves more when its capacities say more objects are wanted). The row is not live in the core
   * until it is first written. Past the pool this calls the core (`table_try_alloc`).
   */
  alloc(table: RowTableId): number {
    this.asked[table] = 1;
    let handle: number;
    if (this.next[table]! < this.filled[table]!) handle = this.pools[table]![this.next[table]++]!;
    else handle = this.memory.call.table_try_alloc(table) >>> 0;
    if (handle === 0) {
      if (!this.warned) {
        this.warned = true;
        console.warn(`[myco] the render core's table ${table} is full: a row was not made. The next frame reserves more; until then what it stood for is missing from the core.`);
      }
      return 0;
    }
    this.live[table]++;
    return handle;
  }

  /**
   * `count` new rows of `table` one after another: the handles, in row order, in an array that is this object's and
   * is overwritten by the next call; empty when the table has no such run left. Handles taken that did not make a run
   * are given back ({@link free}).
   */
  allocRun(table: RowTableId, count: number): readonly number[] {
    const run = this.run, aside = this.aside;
    run.length = aside.length = 0;
    while (run.length < count) {
      const handle = this.alloc(table);
      if (handle === 0) break;
      // A row the core reuses is not next to the one before: what was gathered so far is given back.
      if (run.length && (handle & HANDLE_INDEX_MASK) !== (run[run.length - 1]! & HANDLE_INDEX_MASK) + 1) {
        for (let i = 0; i < run.length; i++) aside.push(run[i]!);
        run.length = 0;
      }
      run.push(handle);
    }
    if (run.length < count) {
      for (let i = 0; i < run.length; i++) aside.push(run[i]!);
      run.length = 0;
    }
    for (let i = 0; i < aside.length; i++) this.free(table, aside[i]!);
    return run;
  }

  /** Gives a row back (`table_free`). The core frees it at the next `plan` and reuses it from the `frame_begin` after that (R41). */
  free(table: RowTableId, handle: number): void {
    if (handle === 0) return;
    this.memory.call.table_free(table, handle);
    if (this.live[table]! > 0) this.live[table]--;
    this.freedNow[table]++;
  }

  /**
   * Has the core reserve `table` now for `objects` more objects (`scene_reserve`, class A1: it can grow the memory, so
   * views taken before it are stale), for a loader about to make a scene's objects before the frame that creates them
   * (section 3.2, "Supply": a level of 20,000 drawables reserved once). True when the core reserved them; false when it
   * refused (its error is in the error ring). Not inside a write window.
   *
   * `objects` is how many objects the loader is about to make beside the handles held now. The rows asked of the core
   * are the ones {@link rowsFor} counts (row 0, held and new objects, the pool, the rows not yet back), exactly and
   * without the half again: a loader knows its count. The number is kept as what was asked, so the next `frame_begin`
   * reserves at least that (it never shrinks) and the log it sends covers the rows the loader writes. A refused reserve
   * keeps nothing. The reserve does not touch the logs: the frame that creates the objects is the one after it
   * (`beginFrame` sends the larger log), as the design has it.
   */
  reserve(table: RowTableId, objects: number): boolean {
    if (!(objects > 0)) return true;
    this.asked[table] = 1;
    const rows = 1 + this.live[table]! + Math.floor(objects) + POOL_ROWS + this.freedNow[table]! + this.freedBefore[table]!;
    if (this.memory.call.scene_reserve(table, rows) !== STATUS_OK) return false;
    if (rows > this.reserved[table]!) this.reserved[table] = rows;
    return true;
  }

  /**
   * How many rows {@link alloc} can surely still give of `table` before the next `frame_begin`: 0 for a table on demand
   * nobody asked for yet. For a writer that learns inside the write window how many it wants: with no room it asks for
   * them ({@link reserve}) and makes them in the next frame, where an `alloc` would count and warn of a row lost.
   */
  room(table: RowTableId): number {
    if (this.asked[table] === 0) return 0;
    return Math.max(0, this.reserved[table]! - 1 - this.live[table]! - this.freedNow[table]! - this.freedBefore[table]!);
  }

  /** Fills `table`'s pool again from the core; `scratch` is an address the core may write the handles at. */
  private refill(table: RowTableId, scratch: number): void {
    const pool = this.pools[table]!;
    const kept = this.filled[table]! - this.next[table]!;
    if (kept === POOL_ROWS) return;
    pool.copyWithin(0, this.next[table]!, this.filled[table]!);
    const given = this.memory.call.table_alloc_batch(table, POOL_ROWS - kept, scratch) >>> 0;
    this.memory.sync();
    const words = this.memory.u32;
    for (let i = 0; i < given; i++) pool[kept + i] = words[(scratch >>> 2) + i]!;
    this.next[table] = 0;
    this.filled[table] = kept + given;
  }
}
