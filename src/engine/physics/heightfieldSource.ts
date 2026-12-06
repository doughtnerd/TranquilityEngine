/**
 * 3D heightfield sources (ADR 0689 §2), the 3D counterpart of the 2D shape sources (ADR 0136): a Component that can
 * describe a heightfield (a Terrain) implements `HeightfieldSource3D`, and a 3D collider on the same node (Physics'
 * `TerrainCollider`) builds a backend heightfield from whatever source it finds. Neither side knows the other: the
 * physics plugin and the terrain plugin meet here, in core, so terrain needs no physics and physics no terrain.
 * No physics engine types (ADR 0010).
 */
import type { Component } from "../core/Component";
import type { GameObject } from "../core/GameObject";

/**
 * A grid of heights in the source node's local units. Sample (c, r) is at x = c / (columns − 1) · sizeX and
 * z = r / (rows − 1) · sizeZ, at height `heights[r · columns + c]`: the grid's corner sample is at the node's origin
 * and it spans +x and +z.
 */
export interface Heightfield3D {
  readonly columns: number;
  readonly rows: number;
  readonly sizeX: number;
  readonly sizeZ: number;
  /** rows × columns heights, row by row. */
  readonly heights: Float32Array;
}

/** A Component that offers a heightfield to whatever 3D collider sits on its node. */
export interface HeightfieldSource3D {
  /** Changes whenever `heightfield()` would give a different one (its heights, size or the asset it comes from). */
  heightfieldSignature(): string;
  /** The heightfield now, or null while it can't be known yet (an asset still loading). The same object while unchanged. */
  heightfield(): Heightfield3D | null;
}

/** Whether `c` offers a heightfield. */
export function isHeightfieldSource3D(c: unknown): c is Component & HeightfieldSource3D {
  const s = c as Partial<HeightfieldSource3D> | null;
  return !!s && typeof s.heightfieldSignature === "function" && typeof s.heightfield === "function";
}

/** The first Component on `node` (not its children) that offers a heightfield, or null. */
export function findHeightfieldSource3D(node: GameObject): (Component & HeightfieldSource3D) | null {
  for (const c of node.world._componentsOf(node.entity)) if (isHeightfieldSource3D(c)) return c;
  return null;
}
