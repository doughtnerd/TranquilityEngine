/**
 * @internal The page's handles in the worker's rows, as the worker's core knows them (CM3; ruling R105). A page row's
 * column that names a texture or a host buffer holds the page's handle of it (`render-page`'s textures;
 * `pageBuffers.ts`' numbers); the worker's core hands out its own, and the two agree by accident at most.
 * {@link HandleMap} says which of the core's is which of the page's; {@link TableHandles} puts them in a table's rows.
 *
 * **A column that names either and is not mapped names another resource, or none**, once a worker was started again or
 * the two sides made theirs in another order: a table that gains such a column gains it in `workerAssets.ts`' list.
 */
import type { CoreHost } from "../CoreHost";
import type { RowTableId, CoreTable } from "../CoreMemory";

/** The tables' one group of written columns: a written row travels whole. */
const ALL = 0x1;

/** The page's handles of one kind of resource → the worker core's. */
export class HandleMap {
  private readonly core = new Map<number, number>();
  /** Moves each time a page handle names another of the core's, or none any more. */
  moves = 0;

  /** The core's handle for the page's; 0 for one it has none for (and for 0, none). */
  get(page: number): number {
    return page === 0 ? 0 : (this.core.get(page) ?? 0);
  }

  set(page: number, handle: number): void {
    this.core.set(page, handle);
    this.moves++;
  }

  /** Forgets the page's handle; returns the core's it named, 0 for none. */
  take(page: number): number {
    const handle = this.core.get(page) ?? 0;
    if (this.core.delete(page)) this.moves++;
    return handle;
  }

  /** Forgets every handle (the core's went with its device). */
  clear(): void {
    if (this.core.size === 0) return;
    this.core.clear();
    this.moves++;
  }
}

/** A row table `TableHandles` can map: one with the dirty group every table but the drawables' has. */
type MappedTable = CoreTable & { readonly id: RowTableId };

/** A column that holds the page's handles: its first `lanes` values a row, each of what `map` maps. */
export interface HandleColumn {
  readonly column: string;
  readonly lanes: number;
  readonly map: HandleMap;
}

/** One value a row that is a handle: its column's array, the values a row has there, its place among them, its map. */
interface Cell {
  readonly column: string;
  readonly stride: number;
  readonly lane: number;
  readonly map: HandleMap;
  values: Uint32Array;
}

type Views = Readonly<Record<string, Uint8Array | Uint32Array>>;

/**
 * One table's handle columns, mapped in place after each packet. The page's handle of every row is kept here, so a row
 * the packet did not write is mapped again when a map moves.
 *
 * A frame whose packet wrote no row of the table and whose maps did not move compares a few numbers. A frame that
 * wrote rows allocates nothing; the room for the page's handles grows with the table.
 */
export class TableHandles {
  private readonly cells: readonly Cell[];
  private readonly maps: readonly HandleMap[];
  /** Each of `maps`' `moves` when the rows were last mapped. */
  private readonly seen: number[];
  /** By row, then by cell: the page's handles as the packet wrote them. */
  private pageIds = new Uint32Array(0);
  /** The table's views the cells' arrays are of. */
  private views: Views | null = null;

  constructor(
    private readonly table: MappedTable,
    columns: readonly HandleColumn[],
  ) {
    const index = table.column as Readonly<Record<string, number>>;
    this.cells = columns.flatMap(({ column, lanes, map }) => {
      const stride = table.columns[index[column]!]!.lanes;
      return Array.from({ length: lanes }, (_, lane) => ({ column, stride, lane, map, values: this.pageIds }));
    });
    this.maps = [...new Set(columns.map((c) => c.map))];
    this.seen = this.maps.map((map) => map.moves);
  }

  /**
   * After the packet is applied, inside the frame's write window, once a frame: the rows it wrote (`whole`: every row,
   * a full resync; or a table sent whole) keep the page's handles here and get the core's (0 for one the core has
   * nothing for yet); then, if a map moved, every row whose handles changed with it is written again and marked
   * written, so the core reads it this frame.
   */
  map(host: CoreHost, whole: boolean): void {
    const memory = host.memory;
    const views = memory.views(this.table) as unknown as Views;
    const cells = this.cells, width = cells.length;
    if (this.views !== views) {
      this.views = views;
      for (let c = 0; c < width; c++) cells[c]!.values = views[cells[c]!.column] as Uint32Array;
    }
    const dirty = views.dirty!, rows = dirty.length;
    if (rows === 0) return;
    if (this.pageIds.length < rows * width) {
      const grown = new Uint32Array(rows * width);
      grown.set(this.pageIds);
      this.pageIds = grown;
    }
    const ids = this.pageIds;
    const log = memory.log(this.table.id), logRows = memory.logRows;
    const count = log.length ? log[0]! : 0;
    const all = whole || count > logRows;
    const written = all ? rows - 1 : count;
    for (let i = 0; i < written; i++) {
      const row = all ? i + 1 : log[1 + i]!;
      if (row >= rows) continue;
      for (let c = 0; c < width; c++) {
        const cell = cells[c]!, at = row * cell.stride + cell.lane;
        const page = cell.values[at]!;
        ids[row * width + c] = page;
        cell.values[at] = cell.map.get(page);
      }
    }
    if (!this.moved()) return;
    for (let row = 1; row < rows; row++) {
      let changed = false;
      for (let c = 0; c < width; c++) {
        const page = ids[row * width + c]!;
        if (page === 0) continue;
        const cell = cells[c]!, at = row * cell.stride + cell.lane;
        const handle = cell.map.get(page);
        if (cell.values[at] === handle) continue;
        cell.values[at] = handle;
        changed = true;
      }
      if (!changed) continue;
      const was = dirty[row]!;
      dirty[row] = was | ALL;
      if (was === 0 && log.length) {
        const n = log[0]!;
        if (n < logRows) log[1 + n] = row;
        log[0] = n + 1;
      }
    }
  }

  /** The first row that names the page's handle `page` of what `map` maps; 0 for none. A look at every row: for a message. */
  rowOf(map: HandleMap, page: number): number {
    const width = this.cells.length;
    for (let at = width; at < this.pageIds.length; at++) if (this.pageIds[at] === page && this.cells[at % width]!.map === map) return Math.floor(at / width);
    return 0;
  }

  /** Whether a map moved since the last call. */
  private moved(): boolean {
    let moved = false;
    for (let m = 0; m < this.maps.length; m++) {
      const moves = this.maps[m]!.moves;
      if (moves === this.seen[m]) continue;
      this.seen[m] = moves;
      moved = true;
    }
    return moved;
  }
}
