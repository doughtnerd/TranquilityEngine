/**
 * Which of a water surface's grid vertices are drawn (ADR 0742), renderer-neutral: the grid is split into blocks of
 * 32 cells a side, and each block is drawn with every vertex, every second, every fourth… by how far off the surface a
 * coarser block would be on screen. Every vertex drawn is one of the full grid's, so the water's shader, and where each
 * vertex is, don't depend on the choice.
 *
 * A block meets a coarser one without a crack: along that side its vertices move to the coarser block's. A coarser
 * block can meet one any number of steps finer, so neighbours need no balancing.
 */

/** Cells a block spans a side; a grid whose cells don't divide by it has narrower blocks at its far sides. */
export const BLOCK_CELLS = 32;
/** Pixels the drawn surface may stray from the full grid's. */
const PIXEL_ERROR = 1.5;
/** A block keeps its step until its distance is this much past where the next one is due, so it doesn't flicker. */
const KEEP = 0.1;

/** How a view sees the surface, in its local space. */
export interface WaterGridView {
  x: number;
  y: number;
  z: number;
  /** Pixels a local unit covers at distance 1 (perspective), or at any distance (orthographic). */
  pixelsPerUnit: number;
  orthographic: boolean;
}

/** @internal The triangles of a square grid of `vertices` a side, spanning `size`, centred on the origin. */
export class WaterGrid {
  private readonly cells: number;
  private readonly blocks: number;
  private readonly steps: Uint8Array;

  constructor(
    readonly vertices: number,
    readonly size: number,
  ) {
    this.cells = vertices - 1;
    this.blocks = Math.ceil(this.cells / BLOCK_CELLS);
    this.steps = new Uint8Array(this.blocks * this.blocks).fill(1);
  }

  /**
   * Choose each block's step for `view` (null: every vertex). `curvature` is the surface's greatest second derivative
   * (1 / units): how far a straight edge between two vertices strays from it grows with it. Returns whether any changed.
   */
  select(view: WaterGridView | null, curvature: number): boolean {
    const { blocks, steps, size } = this;
    const cell = size / this.cells, half = size / 2, span = BLOCK_CELLS * cell;
    // The nearest a block may be drawn with step 2: a chord strays from a curve by curvature · length² / 8.
    const near = view ? (curvature * 4 * cell * cell * view.pixelsPerUnit) / (8 * PIXEL_ERROR) : 0;
    let changed = false;
    for (let j = 0, b = 0; j < blocks; j++) {
      for (let i = 0; i < blocks; i++, b++) {
        let step = 1;
        if (view) {
          const x0 = i * span - half, z0 = j * span - half;
          const dx = outside(view.x, x0, Math.min(x0 + span, half)), dz = outside(view.z, z0, Math.min(z0 + span, half));
          const distance = view.orthographic ? 1 : Math.sqrt(dx * dx + view.y * view.y + dz * dz);
          const was = steps[b]!;
          // Step s needs (s / 2)² times the distance step 2 does.
          while (step < BLOCK_CELLS && distance >= near * step * step * (step * 2 <= was ? 1 - KEEP : 1 + KEEP)) step *= 2;
        }
        if (steps[b] === step) continue;
        steps[b] = step;
        changed = true;
      }
    }
    return changed;
  }

  /** The chosen blocks' triangles, wound as Babylon's left-handed default: their count of indices, written to `out`. */
  write(out: Uint32Array): number {
    const { blocks, steps, cells, vertices } = this;
    let n = 0;
    for (let bj = 0; bj < blocks; bj++) {
      for (let bi = 0; bi < blocks; bi++) {
        const b = bj * blocks + bi, step = steps[b]!;
        const x0 = bi * BLOCK_CELLS, z0 = bj * BLOCK_CELLS, w = Math.min(BLOCK_CELLS, cells - x0), h = Math.min(BLOCK_CELLS, cells - z0);
        // The steps along each side: the coarser of the two blocks'.
        const left = bi > 0 ? Math.max(step, steps[b - 1]!) : step, right = bi < blocks - 1 ? Math.max(step, steps[b + 1]!) : step;
        const near = bj > 0 ? Math.max(step, steps[b - blocks]!) : step, far = bj < blocks - 1 ? Math.max(step, steps[b + blocks]!) : step;
        const vertex = (i: number, j: number): number => {
          if (i === 0) j = snap(j, h, left);
          else if (i === w) j = snap(j, h, right);
          if (j === 0) i = snap(i, w, near);
          else if (j === h) i = snap(i, w, far);
          return (z0 + j) * vertices + x0 + i;
        };
        for (let j = 0; j < h; j += step) {
          const j1 = Math.min(j + step, h);
          const edge = j === 0 || j1 === h;
          for (let i = 0; i < w; i += step) {
            const i1 = Math.min(i + step, w);
            if (!edge && i > 0 && i1 < w) {
              const v = (z0 + j) * vertices + x0 + i, across = i1 - i, up = (j1 - j) * vertices;
              out[n++] = v;
              out[n++] = v + across;
              out[n++] = v + up;
              out[n++] = v + up;
              out[n++] = v + across;
              out[n++] = v + up + across;
              continue;
            }
            const a = vertex(i, j), d = vertex(i1, j), c = vertex(i, j1), e = vertex(i1, j1);
            if (a !== d && d !== c && a !== c) {
              out[n++] = a;
              out[n++] = d;
              out[n++] = c;
            }
            if (c !== d && d !== e && c !== e) {
              out[n++] = c;
              out[n++] = d;
              out[n++] = e;
            }
          }
        }
      }
    }
    return n;
  }
}

/** How far `v` is outside `lo`…`hi`. */
const outside = (v: number, lo: number, hi: number): number => (v < lo ? lo - v : v > hi ? v - hi : 0);

/** Vertex `k` of a side `length` long as one drawn with `step`. */
const snap = (k: number, length: number, step: number): number => (k === length ? k : k - (k % step));
