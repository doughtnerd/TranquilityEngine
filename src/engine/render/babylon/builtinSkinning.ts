// The `skinning` builtin (ADR 0827 §2.3, ADR 0370 "Rendering"; tasks A3, A8): skinning's drawer is a port, not a feature.
// The Animation plugin's feature (which knows `SkinnedMeshRenderer`s, skeletons and their matrices) drives it through the
// render interface's `SkinHost` (`render/feature/host.ts`); here that port is the backend's skinned draws
// (`BabylonSkinnedMeshes`), behind handles:
//
// - **Drawables.** Each draw's mesh, and each LOD level's mesh when first asked, is named by a drawable handle (adopted:
//   the draw disposes its own meshes, and their handles are freed with them), so the plugin's casters, drawings and drawn
//   shapes carry handles, the ones `drawableOf(mesh)` gives (seam T11).
// - **Palettes.** A palette is a `PaletteId`, a row of this drawer's own table holding the backend's `SkinPalette`;
//   `writePalette` is that palette's `upload` (the matrices handed straight on: no copy here), `setPalette` resolves the
//   handle with an array read. On the render core (task B8) the same calls copy the joints into the core's palette arena.
// - **Warm items** are built by the backend as play's draws are (`warmItem`), so the plugin names no Babylon type.
//
// Whatever the port made is freed after the feature's own `dispose`. Loaded by `hostBuiltins.ts` on first need, so games
// without SkinnedMeshRenderers never download it.
import type { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { PaletteId, RenderFeature, SkinHost, SkinnedDrawable, SkinMaterials, WarmItem } from "../feature/host";
import type { DrawableId } from "../feature/ids";
import type { WarmSkinnedMesh } from "../../scene/warmUp";
import type { Box6 } from "../skinning/skinBounds";
import type { SkinnedMeshSource } from "../skinning/skinData";
import type { SkinPalette } from "../skinning/skinRuns";
import type { SkinnedDraw } from "../skinning/skinnedDraws";
import type { BuiltinMaker } from "./builtinFacade";
import { drawableOf } from "./drawableIds";
import type { BabylonDrawables } from "./hostDrawables";
import { HandleTable } from "./hostHandles";
import { BabylonSkinnedMeshes, type BabylonSkinnedLevels } from "./skinnedMeshes";
import { WARM_PREFIX, type WarmCustom, type WarmParts } from "./warmUp";

/** Palettes one drawer holds at once (one a skeleton). */
const PALETTES = 1 << 16;

/** A warm draw's bounds, in its own space (the warm-up's matrix shrinks them to a point in front of the camera). */
const WARM_BOUNDS: Box6 = [-1, -1, -1, 1, 1, 1];

/** One skinned draw behind the port: its level meshes adopted as drawables on first ask. */
class DrawableDraw implements SkinnedDrawable {
  readonly drawable: DrawableId;
  readonly levelCount: number;
  /** By level: its drawable (0 until asked). */
  private readonly levels: DrawableId[];

  constructor(
    private readonly draw: SkinnedDraw<Mesh> & BabylonSkinnedLevels,
    private readonly skin: BabylonSkin,
  ) {
    this.levelCount = draw.levelCount;
    this.levels = new Array<DrawableId>(draw.levelCount).fill(0 as DrawableId);
    const id = skin.adopt(draw.mesh);
    if (id === null) {
      draw.dispose();
      throw new Error("[myco] skinning: the drawable reserve is exhausted");
    }
    this.drawable = this.levels[0] = id;
  }

  get source(): SkinnedMeshSource {
    return this.draw.source;
  }

  get lost(): boolean {
    return this.draw.lost;
  }

  level(level: number): DrawableId {
    const l = level <= 0 ? 0 : level >= this.levelCount ? this.levelCount - 1 : level;
    const id = this.levels[l]!;
    if (id !== 0) return id;
    // The reserve full (warned by the drawables): the level draws as level 0 does rather than fail a frame.
    return (this.levels[l] = this.skin.adopt(this.draw.levelMesh(l)) ?? this.drawable);
  }

  showLevels(mask: number | null): void {
    this.draw.showLevels(mask);
  }

  setPalette(palette: PaletteId): void {
    const p = this.skin.paletteOf(palette);
    if (p) this.draw.setPalette(p);
  }

  setMorphWeights(weights: ArrayLike<number>): void {
    this.draw.setMorphWeights(weights);
  }

  dispatch(): void {
    this.draw.dispatch();
  }

  setWorldMatrix(matrix: ArrayLike<number>, offset: number): void {
    this.draw.setWorldMatrix(matrix, offset);
  }

  setBounds(box: Box6): void {
    this.draw.setBounds(box);
  }

  setEnabled(enabled: boolean): void {
    this.draw.setEnabled(enabled);
  }

  setShadows(cast: boolean, receive: boolean): void {
    this.draw.setShadows(cast, receive);
  }

  setLayer(layer: number): void {
    this.draw.setLayer(layer);
  }

  setMaterials(request: SkinMaterials): void {
    this.draw.setMaterials(request);
  }

  dispose(): void {
    for (let l = 0; l < this.levels.length; l++) {
      if (this.levels[l] !== 0) this.skin.forget(this.levels[l]!);
      this.levels[l] = 0 as DrawableId;
    }
    this.draw.dispose();
  }
}

/** The port over the backend's skinned draws (see the file's header). */
class BabylonSkin implements SkinHost {
  private readonly palettes = new HandleTable<SkinPalette>(PALETTES);

  constructor(
    private readonly draws: BabylonSkinnedMeshes,
    private readonly drawables: BabylonDrawables,
  ) {}

  palette(label: string): PaletteId {
    const p = this.draws.palette(label);
    const id = this.palettes.alloc(p);
    if (id === 0) {
      p.dispose();
      throw new Error(`[myco] skinning: more than ${PALETTES} bone palettes at once`);
    }
    return id as PaletteId;
  }

  writePalette(palette: PaletteId, matrices: Float32Array): void {
    this.palettes.get(palette)?.upload(matrices);
  }

  freePalette(palette: PaletteId): void {
    this.palettes.free(palette)?.dispose();
  }

  /** The backend palette `palette` names, or undefined when it is stale. */
  paletteOf(palette: PaletteId): SkinPalette | undefined {
    return this.palettes.get(palette);
  }

  create(source: SkinnedMeshSource, name: string): SkinnedDrawable {
    return new DrawableDraw(this.draws.create(source, name) as SkinnedDraw<Mesh> & BabylonSkinnedLevels, this);
  }

  endDispatches(): void {
    this.draws.endDispatches();
  }

  drawableOf(drawn: object): DrawableId | null {
    if (!(drawn instanceof Mesh)) return null;
    const id = drawableOf(drawn);
    return this.drawables.mesh(id) === drawn ? id : null;
  }

  warmItem(key: string, item: WarmSkinnedMesh, sources: () => readonly SkinnedMeshSource[] | null): WarmItem {
    const custom: WarmCustom = { key, build: (at) => this.warmDraws(item, sources(), at) };
    return custom as unknown as WarmItem;
  }

  /** `mesh` named by a drawable handle (a draw's, or one of its levels'), or null when the drawable reserve is full. */
  adopt(mesh: AbstractMesh): DrawableId | null {
    return this.drawables.adopt(mesh);
  }

  /** A draw's drawable goes with its mesh: forgotten here, disposed by the draw. */
  forget(id: DrawableId): void {
    this.drawables.free(id);
  }

  /** Every palette still held (the feature's own `dispose` frees its own first). */
  dispose(): void {
    this.palettes.forEach((p, id) => {
      this.palettes.free(id);
      p.dispose();
    });
  }

  /**
   * What a renderer with `item`'s data draws, made as its draws are (one per model mesh, level 0: a level's mesh shares
   * the vertex buffers and materials, so its pipelines), placed by `at`. No palette and no dispatch: a pipeline doesn't
   * depend on where the vertices are, and the draw's bounds are placed with it, in view. Null while its model loads.
   */
  private warmDraws(item: WarmSkinnedMesh, sources: readonly SkinnedMeshSource[] | null, at: Matrix): WarmParts | null {
    if (!sources) return null;
    const draws = sources.map((s) => this.draws.create(s, `${WARM_PREFIX}skinned:${s.model.name}`));
    const request = { mesh: item.mesh, material: item.material, materials: item.materials };
    for (const d of draws) {
      d.setEnabled(true);
      d.setShadows(item.castShadows, item.receiveShadows);
      d.setLayer(0);
      d.setMaterials(request);
      d.setWorldMatrix(at.m, 0);
      d.setBounds(WARM_BOUNDS);
    }
    const meshes = draws.map((d) => d.mesh);
    return {
      meshes,
      ...(item.castShadows ? { casters: meshes } : {}),
      ready: () => meshes.every((m) => m.isReady(true)),
      dispose: () => {
        for (const d of draws) d.dispose();
      },
    };
  }
}

/** `feature` with `after` run once, after its own `dispose`. */
function disposingAfter(feature: RenderFeature, after: () => void): RenderFeature {
  const dispose = feature.dispose;
  let disposed = false;
  feature.dispose = () => {
    if (disposed) return;
    disposed = true;
    dispose.call(feature);
    after();
  };
  return feature;
}

/** @internal */
export const make: BuiltinMaker<"skinning"> = ({ babylon: host, drawables }, options) => {
  const draws = new BabylonSkinnedMeshes({ scene: host.scene, materials: host.materials });
  const skin = new BabylonSkin(draws, drawables);
  return disposingAfter(options.feature(skin), () => {
    skin.dispose();
    draws.dispose();
  });
};
