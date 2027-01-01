/**
 * @internal The material rows of the decals drawn by a shader graph or a shader asset (task K83), for `decalRows.ts`,
 * which owns the looks and the decals: what such a look draws with ({@link DecalGraph}) and its row's columns, filled by
 * the resolver that claims the graph (`materialResolvers.ts`; `graphShaders.ts` registers it): the shader's id, its
 * keywords, the values' block and its textures. The core draws the decals with a pipeline of that shader
 * (`render-core`'s `passes/kinds/decals/graphs.rs`).
 *
 * **Values.** A material file's `properties`, with those a script set on the asset's shared Material over them
 * (`Material.get(path).set(…)`), as on a surface. A value that changes writes the block and the row: the shader, and so
 * the pipeline, stays, and nothing is allocated.
 *
 * **What draws nothing.** A graph that can't be compiled or placed, or that the core took no shader for: its resolver
 * has said so by the file's name. And one whose values the core has no buffer for, which is said here.
 *
 * The caller follows the device ({@link DecalGraphs.reset}) and holds the textures a row takes.
 */
import { onceWarner } from "../../../core/onceWarnings";
import type { MaterialSettings } from "../../../scene/material";
import type { SurfaceInfo } from "../../../scene/models";
import type { TextureUsage } from "../../feature/services";
import { Material } from "../../Material";
import type { MaterialPropertyValue } from "../../meshRenderer";
import { MATERIAL, MATERIAL_SURFACE_TRANSPARENT, SURFACE_FLAGS } from "../abi";
import { coreBuffers } from "../coreBuffers";
import type { CoreHost } from "../CoreHost";
import { HANDLE_INDEX_MASK } from "../MeshWriter";
import { mainLightOf, type MainLight } from "./mainLight";
import { MaterialBlocks } from "./materialBlocks";
import { materialResolverFor, type MaterialColumns, type MaterialResolverTextures, type MaterialSource, type MaterialTextureRef } from "./materialResolvers";
import { MATERIAL_BLOCK_BYTES } from "./uniformBlock";

/** The texture slots a row has: the surface's four, then eight of a material's own. */
export const TEXTURE_SLOTS = 12;
const OWN_FIRST = 4;

/** The surface a decal has none of: what a resolver is told it writes a row of. */
const BOX: SurfaceInfo = { name: "", color: [1, 1, 1], opacity: 1, transparent: true, metalness: 0, roughness: 1, doubleSided: false, map: null };

type Values = Record<string, MaterialPropertyValue | undefined>;

/** What one look draws with, and its block of values. */
export class DecalGraph implements MaterialSource {
  readonly kind = "graph";
  readonly slotValues = null;
  readonly values: Values = {};
  /** The asset's shared Material, once a script touched it. */
  readonly material: Material | null;
  /** The version {@link values} hold of it. */
  private version = -1;
  /** Its block ({@link MaterialBlocks}); 0: none. */
  block = 0;

  /** `path`: the material asset, shader graph or shader asset drawn; `settings`: the material file's, null for the other two; `graph`: the shader graph or shader asset. */
  constructor(
    readonly path: string,
    readonly settings: MaterialSettings | null,
    readonly graph: string,
  ) {
    this.material = Material._sharedIfAny(path) ?? null;
    this.lay();
  }

  /** The main light its block holds ({@link DecalGraphs.write}), and its version then; null: it holds none. */
  light: MainLight | null = null;
  lightSeen = 0;

  /**
   * Lays what a script changed since over the file's values; whether the row is to be written again, for that or for a
   * main light that moved. Called each frame.
   */
  changed(): boolean {
    if (this.light !== null && this.light.version !== this.lightSeen) {
      this.lay();
      return true;
    }
    if (this.material === null || this.material._version === this.version) return false;
    this.lay();
    return true;
  }

  private lay(): void {
    const values = this.values, file = this.settings?.properties;
    for (const name in values) values[name] = undefined;
    if (file) for (const name in file) values[name] = file[name];
    if (this.material === null) return;
    this.version = this.material._version;
    this.material._values.forEach(this.set);
  }

  private readonly set = (value: MaterialPropertyValue, name: string): void => {
    this.values[name] = value;
  };
}

/** See the file's header. One a surface. */
export class DecalGraphs {
  private readonly blocks: MaterialBlocks;
  private readonly said = onceWarner({ prefix: "[myco] " });
  private readonly blockNumbers = new Float32Array(MATERIAL_BLOCK_BYTES / 4);
  private readonly out: MaterialColumns = {
    baseColor: new Float32Array(4),
    metallic: 0,
    roughness: 1,
    normalScale: 1,
    emissive: new Float32Array(3),
    baseColorTexture: 0,
    normalTexture: 0,
    metalRoughTexture: 0,
    emissiveTexture: 0,
    uvTransform: new Float32Array(4),
    sampler: 0,
    surfaceFlags: 0,
    geometryFlags: 0,
    reactive: 0,
    f0Factor: 1,
    uvRotation: 0,
    shadingModel: 0,
    shadingParams: new Float32Array(8),
    shader: 0,
    keywords: new Uint32Array(2),
    features: new Uint32Array(2),
    block: new Uint8Array(this.blockNumbers.buffer),
    blockNumbers: this.blockNumbers,
    blockBytes: 0,
    mainLight: false,
    values: new Uint32Array(4),
    textures: new Uint32Array(TEXTURE_SLOTS - OWN_FIRST),
    textureSamplers: 0,
  };
  private readonly take: MaterialResolverTextures = {
    take: (slot, texture, usage) => {
      const id = this.hold(slot, texture, usage);
      if (slot >= OWN_FIRST && slot < TEXTURE_SLOTS) this.out.textures[slot - OWN_FIRST] = id;
      return id;
    },
  };

  /** `hold`: takes a reference to `texture` for slot `slot` of the row being written, and answers its handle (0: none yet). */
  constructor(
    private readonly host: CoreHost,
    private readonly hold: (slot: number, texture: MaterialTextureRef, usage: TextureUsage) => number,
  ) {
    this.blocks = new MaterialBlocks(coreBuffers(host));
  }

  /** Writes material row `handle` of `graph`, its `version`th writing. False: it draws nothing, which was said. */
  write(graph: DecalGraph, handle: number, version: number): boolean {
    const out = this.out, host = this.host;
    out.shader = out.blockBytes = out.textureSamplers = out.shadingModel = 0;
    out.surfaceFlags = SURFACE_FLAGS.CORE_COMPOSES;
    out.shadingParams.fill(0);
    out.mainLight = false;
    out.keywords.fill(0);
    out.features.fill(0);
    out.block.fill(0);
    out.values.fill(0);
    out.textures.fill(0);
    const resolver = materialResolverFor(graph);
    if (resolver === null) this.said(`none|${graph.path}`, `nothing draws shader graphs here; the decals of "${graph.path}" don't draw.`);
    else resolver.write(graph, BOX, out, this.take, host);
    graph.light = out.mainLight ? mainLightOf(host) : null;
    graph.lightSeen = graph.light?.version ?? 0;
    const draws = out.shader !== 0 && this.writeValues(graph);
    host.meshes.writeMaterial(handle, MATERIAL_SURFACE_TRANSPARENT, 0, 0, 0, out.uvTransform, version);
    host.meshes.writeMaterialSurface(handle, out);
    const at = handle & HANDLE_INDEX_MASK, t = host.table(MATERIAL);
    t.shadingModel[at] = out.shadingModel;
    t.shadingParams.set(out.shadingParams, at * 8);
    t.shader[at] = draws ? out.shader : 0;
    t.keywords.set(out.keywords, at * 2);
    t.features.set(out.features, at * 2);
    t.values.set(out.values, at * 4);
    t.textures.set(out.textures, at * out.textures.length);
    t.textureSamplers[at] = out.textureSamplers;
    return draws;
  }

  /** The values the resolver filled, into `graph`'s block; false when the core has no room for them. */
  private writeValues(graph: DecalGraph): boolean {
    const out = this.out, blocks = this.blocks;
    if (out.blockBytes === 0) {
      this.free(graph);
      return true;
    }
    if (graph.block === 0) graph.block = blocks.take();
    if (blocks.write(graph.block, out.block, Math.ceil(out.blockBytes / 16) * 16, out.values)) return true;
    // (no device yet: written again when there is one)
    if (this.host.deviceAttaches !== 0) this.said(`room|${graph.path}`, `the render core has no buffer left for the values of "${graph.path}"; its decals don't draw.`);
    return false;
  }

  /** Gives back what `graph` holds. */
  free(graph: DecalGraph): void {
    this.blocks.give(graph.block);
    graph.block = 0;
  }

  /** The device is another: every block is gone, and each graph's row is to be written again (its `block` 0). */
  reset(): void {
    this.blocks.reset();
  }

  /** Frees the buffers. */
  dispose(): void {
    this.blocks.dispose();
  }
}
