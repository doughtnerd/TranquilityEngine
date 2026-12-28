/**
 * The render side's ports to world partition (ADR 0786 §1.4, §1.11, §2.1; T28): the default streaming source is the
 * World's main camera (the enabled `Camera` with the lowest depth, as `Camera.main` and the visibility stage), and the
 * HLOD selection is `render/hlod/selection.ts`'s draw rule; the rows port is the World's static blocks (T14); the streaming budgets and HLOD crossfade are the current tier's (`Graphics.tier`). The composition root imports this
 * module once (`boot/Engine.ts`); the partition's core stays renderer-free (`scene/partition/ports.ts`). Internal.
 */
import type { QualityTier } from "../core/graphics";
import type { World } from "../core/World";
import type { CellRowsPort } from "../scene/partition/activation";
import { providePartitionPorts } from "../scene/partition/ports";
import type { PointSource } from "../scene/partition/sources";
import { DEFAULT_BUDGETS, type StreamingBudgets } from "../scene/partition/types";
import { Camera } from "./components";
import { HlodProxyView } from "./hlod/proxies";
import { Graphics } from "./Graphics";
import { staticBlockRoute } from "./staticBlocks";

/** The World's main camera's world position, written to `out`; false with no enabled camera. */
function mainCameraSource(world: World): PointSource {
  return {
    position(out: Float64Array): boolean {
      let best: Camera | null = null;
      const cameras = world._componentsOfType(Camera);
      for (let i = 0; i < cameras.length; i++) {
        const c = cameras[i]!;
        if (c.isActiveAndEnabled && (!best || c.depth < best.depth)) best = c;
      }
      if (!best || !world.hasTransform[best.node.entity]) return false;
      const m = world.worldMatrix64(best.node.entity), o = best.node.entity * 16;
      out[0] = m[o + 12]!;
      out[1] = m[o + 13]!;
      out[2] = m[o + 14]!;
      return true;
    },
  };
}

let budgetTier: Readonly<QualityTier> | null = null;
const budgets: { -readonly [K in keyof StreamingBudgets]: StreamingBudgets[K] } = { ...DEFAULT_BUDGETS };

/** The tier's streaming budgets (one record, rewritten only when the tier changes). */
function tierStreamingBudgets(tier: Readonly<QualityTier>): StreamingBudgets {
  if (tier === budgetTier) return budgets;
  budgetTier = tier;
  budgets.streamingBudgetMs = tier.streamingBudgetMs;
  budgets.maxLoadingCells = tier.maxLoadingCells;
  budgets.collidersPerFrame = tier.collidersPerFrame;
  budgets.streamingMemory = tier.streamingMemory * 1024 * 1024;
  return budgets;
}

/**
 * The World's static blocks as activation's rows port (T14): the gather half over whichever apply half the World's
 * renderer attached (the mesh feature's, `babylon/staticBlocks.ts`). Made once per streamed partition.
 */
function rowsPort(world: World, assets: readonly string[]): CellRowsPort {
  const route = staticBlockRoute(world);
  route.bind(assets);
  const blocks = route.blocks;
  return {
    show: (cell, layers) => blocks.show(cell, layers),
    hide: (key) => blocks.hide(key),
    release: (key) => blocks.release(key),
    drawn: (key) => route.drawn(key),
  };
}

providePartitionPorts({
  camera: mainCameraSource,
  rows: rowsPort,
  budgets: () => tierStreamingBudgets(Graphics.tier),
  hlod: (world, setup) => new HlodProxyView(world, setup), // T22: decoded, then selected
  hlodFadeFrames: () => Graphics.tier.hlodFadeFrames,
});
