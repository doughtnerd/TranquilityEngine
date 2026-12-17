/**
 * The HLOD build (ADR 0786 §2.2, §2.3, §2.5): after the partition build (`build.ts`), each layer of the scene's HLOD
 * description (`*.hlod.json`, named by `settings.partition.hlod`) gets a proxy per HLOD cell, written into
 * `hlod.mycocells` with the manifest's `hlodCells` naming each entry's byte range. The World Partition panel's Build
 * runs it (`partitionBuilds.ts`), so a build streams proxies.
 *
 * - **HLOD cells:** a layer's cell is a square of `cells × cellSize` metres; a partition cell belongs to the square
 *   holding its centre (`render/hlod/selection.ts`'s rule, so the selection finds the same cells). Its key is
 *   `"L,x,z"` with L the layer's index, its origin the square's corner at y 0.
 * - **Sources:** the static meshes of those cells (`PartitionBuild.staticMeshes`: LOD groups at their first level),
 *   each model mesh of a reference placed relative to the HLOD cell's origin, its surfaces' materials named as the
 *   bake's material table has them (a material asset, or `modelSurfaceRef` for a model's own).
 * - **Builders:** `merged` and `approximate` through the import worker's `hlod` request (`generate`, with the material
 *   table of `hlodMaterials.ts` for `approximate`); `instanced` and `impostor` aren't built yet (the report says so).
 * - **The proxy writer** (`models/hlod/proxyFile.ts`): an `approximate` proxy's atlases go in as PNGs and its baked
 *   material is named `hlod/<layer>/<x>_<z>` with its four textures (`.albedo.png`, `.normal.png`, `.orm.png`,
 *   `.emissive.png`); a `merged` proxy keeps its sources' material assets. Each mesh's occluder stand-in and distance
 *   field, made by the builders' thread with the proxy (§2.4), go in too.
 *
 * The editor's Build runs the builders in the import worker; the headless build (`tools/partition.mjs`) and the Node
 * exporter run them in their own thread (`inThreadHlodPorts`). Internal to the editor.
 */
import { encodePng } from "../../engine/core/png";
import { buildHlodProxy, type HlodBuilt } from "../../engine/models/lod/workerGenerator";
import type { HlodMaterialTable } from "../../engine/models/hlod/materialSampler";
import { writeHlodProxyEntry } from "../../engine/models/hlod/proxyFile";
import type { HlodBuildRequest, HlodDescription, HlodLayer, HlodSourceMesh } from "../../engine/models/hlod/types";
import type { VertexStreams } from "../../engine/models/lod/streams";
import { Assets } from "../../engine/scene/Assets";
import { normalizeAssetPath } from "../../engine/scene/assetPath";
import { writeCellArchive } from "../../engine/scene/partition/cellFile";
import { cellKey, cellKeyText, cellLevel, cellX, cellZ, levelCellSize, parseCellKey } from "../../engine/scene/partition/grid";
import type { HlodCellRecord, PartitionSettings } from "../../engine/scene/partition/types";
import { loadMeshes, type ModelMesh } from "../../engine/scene/models";
import type { PartitionBuild } from "./build";
import { decodeHlodImage, hlodMaterialTable, modelSurfaceRef, type HlodImageDecoder } from "./hlodMaterials";

/** What the HLOD build needs: the import worker's `hlod` request, and optionally how meshes load and images decode. */
export interface HlodBuildPorts {
  readonly generate: (request: HlodBuildRequest, materials: HlodMaterialTable) => Promise<HlodBuilt>;
  /** A mesh reference's meshes (default `loadMeshes`). */
  readonly meshes?: (ref: string) => Promise<readonly ModelMesh[]>;
  /** Default `decodeHlodImage`. */
  readonly decode?: HlodImageDecoder;
}

/** One layer's line of the build's report (§2.5's build stats). */
export interface HlodLayerReport {
  readonly layer: string;
  readonly builder: HlodLayer["builder"];
  readonly proxies: number;
  readonly sourceTriangles: number;
  readonly triangles: number;
  /** Bytes of the layer's atlases as PNGs. */
  readonly textureBytes: number;
  readonly ms: number;
  /** Why the layer has no proxies, when it was skipped. */
  readonly skipped?: string;
}

/** What the HLOD build made. */
export interface HlodBuildResult {
  readonly records: readonly HlodCellRecord[];
  /** `hlod.mycocells`. */
  readonly archive: Uint8Array;
  readonly report: readonly HlodLayerReport[];
}

/** The HLOD description `settings.hlod` names, or null when none is named; throws when it is named but unreadable. */
export function readHlodDescription(settings: Pick<PartitionSettings, "hlod">): HlodDescription | null {
  if (!settings.hlod) return null;
  const path = normalizeAssetPath(settings.hlod);
  const raw = Assets.has(path) ? Assets.json<{ layers?: unknown }>(path) : null;
  if (!raw || !Array.isArray(raw.layers)) throw new Error(`the HLOD description ${path} is missing or has no layers`);
  return raw as HlodDescription;
}

const BUILT = new Set<HlodLayer["builder"]>(["merged", "approximate"]);

/** A model mesh's data as the builders' vertex streams. */
const streamsOf = (m: ModelMesh): VertexStreams => ({ positions: m.data.positions, normals: m.data.normals, uvs: m.data.uvs, uvs2: m.data.uvs2 ?? null, colors: m.data.colors ?? null, tangents: null, joints: null, weights: null, influences: 0, morphs: [] });

/** Builds every layer's proxies of `build` (see the module comment). */
export async function buildHlods(build: PartitionBuild, description: HlodDescription, ports: HlodBuildPorts): Promise<HlodBuildResult> {
  const settings = build.manifest.settings;
  const loadMesh = ports.meshes ?? loadMeshes;
  const decode = ports.decode ?? decodeHlodImage;
  const meshCache = new Map<string, Promise<readonly ModelMesh[]>>();
  const meshesOf = (ref: string): Promise<readonly ModelMesh[]> => {
    let p = meshCache.get(ref);
    if (!p) meshCache.set(ref, (p = loadMesh(ref).catch(() => [])));
    return p;
  };
  const entries: { key: number; bytes: Uint8Array; record: Omit<HlodCellRecord, "offset" | "length"> }[] = [];
  const report: HlodLayerReport[] = [];
  for (let l = 0; l < description.layers.length; l++) {
    const layer = description.layers[l]!;
    const start = performance.now();
    if (!BUILT.has(layer.builder)) {
      report.push({ layer: layer.name, builder: layer.builder, proxies: 0, sourceTriangles: 0, triangles: 0, textureBytes: 0, ms: 0, skipped: `the ${layer.builder} builder isn't built yet` });
      continue;
    }
    const side = Math.max(1, layer.cells) * settings.cellSize;
    // Partition cells by the HLOD square holding their centre.
    const squares = new Map<string, { x: number; z: number; cells: number[] }>();
    build.manifest.cells.forEach((cell, i) => {
      const key = parseCellKey(cell.key);
      const edge = levelCellSize(settings, cellLevel(key));
      const x = Math.floor(((cellX(key) + 0.5) * edge) / side), z = Math.floor(((cellZ(key) + 0.5) * edge) / side);
      const id = `${x},${z}`;
      let sq = squares.get(id);
      if (!sq) squares.set(id, (sq = { x, z, cells: [] }));
      sq.cells.push(i);
    });
    let proxies = 0, sourceTriangles = 0, triangles = 0, textureBytes = 0;
    for (const sq of [...squares.values()].sort((a, b) => a.x - b.x || a.z - b.z)) {
      const origin: [number, number, number] = [sq.x * side, 0, sq.z * side];
      const meshes: HlodSourceMesh[] = [];
      for (const i of sq.cells) {
        for (const s of build.staticMeshes[i] ?? []) {
          const matrix = s.matrix.slice();
          matrix[12] -= origin[0];
          matrix[13] -= origin[1];
          matrix[14] -= origin[2];
          const list = await meshesOf(s.mesh);
          list.forEach((m, mi) => {
            if (m.hidden || m.data.indices.length === 0) return;
            // One material per slot the groups draw with (a built-in mesh has groups but no surfaces).
            const slots = Math.max(1, m.surfaces.length, ...m.data.groups.map((g) => g.materialIndex + 1));
            const materials = Array.from({ length: slots }, (_, k) => {
              const slot = s.materials[k] ?? s.materials[s.materials.length - 1] ?? "";
              return slot ? normalizeAssetPath(slot) : modelSurfaceRef(s.mesh, mi, k);
            });
            meshes.push({ streams: streamsOf(m), indices: m.data.indices, groups: m.data.groups, materials, matrix });
          });
        }
      }
      if (!meshes.length) continue;
      const cell = cellKeyText(cellKey(l, sq.x, 0, sq.z), true);
      const request: HlodBuildRequest = { layer, cell, origin, meshes };
      const table = layer.builder === "approximate" ? await hlodMaterialTable(meshes.flatMap((m) => m.materials), decode, meshesOf) : {};
      const { proxy, atlases, feeds } = await ports.generate(request, table);
      if (!proxy.meshes.length) continue;
      let baked: Parameters<typeof writeHlodProxyEntry>[1] = null;
      if (atlases) {
        const png = (data: Uint8Array) => encodePng({ width: atlases.width, height: atlases.height, channels: 4, depth: 8, data });
        const pngs = { albedo: await png(atlases.albedo), normal: await png(atlases.normal), orm: await png(atlases.orm), emissive: await png(atlases.emissive) };
        textureBytes += pngs.albedo.byteLength + pngs.normal.byteLength + pngs.orm.byteLength + pngs.emissive.byteLength;
        baked = { pngs, emissiveScale: atlases.emissiveScale };
      }
      const b = proxy.bounds;
      entries.push({
        key: cellKey(l, sq.x, 0, sq.z),
        bytes: writeHlodProxyEntry(proxy, baked, { ...feeds, casterTexel: layer.error ?? layer.texel }),
        record: { layer: l, key: cell, bounds: [b[0] + origin[0], b[1] + origin[1], b[2] + origin[2], b[3] + origin[0], b[4] + origin[1], b[5] + origin[2]] },
      });
      proxies++;
      sourceTriangles += proxy.sourceTriangles;
      triangles += proxy.triangles;
    }
    report.push({ layer: layer.name, builder: layer.builder, proxies, sourceTriangles, triangles, textureBytes, ms: performance.now() - start });
  }
  // Stored as they are: a proxy's atlases are PNGs already, and its loader reads entries by range without inflating.
  const archive = await writeCellArchive(entries.map((e) => ({ key: e.key, bytes: e.bytes })), false);
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const byKey = new Map<number, { offset: number; length: number }>();
  for (let k = 0; k < entries.length; k++) {
    const t = 16 + k * 32;
    byKey.set(view.getFloat64(t, true), { offset: view.getFloat64(t + 8, true), length: view.getUint32(t + 16, true) });
  }
  const records = entries.map((e) => ({ ...e.record, ...byKey.get(e.key)! }));
  return { records, archive, report };
}

/** `build` with its HLODs: the manifest lists the proxies and `partitionFiles` writes `hlod.mycocells`. */
export function withHlods(build: PartitionBuild, hlods: HlodBuildResult): PartitionBuild {
  return { ...build, manifest: { ...build.manifest, hlodCells: hlods.records }, hlodArchive: hlods.archive };
}

/** The builders in this thread (headless builds: no worker). */
export const inThreadHlodPorts = (): HlodBuildPorts => ({ generate: buildHlodProxy });

/** `build` with its HLODs when its settings name an HLOD description (else as it is, with no report). */
export async function addHlods(build: PartitionBuild, ports: HlodBuildPorts): Promise<{ readonly build: PartitionBuild; readonly report: readonly HlodLayerReport[] | null }> {
  const description = readHlodDescription(build.manifest.settings);
  if (!description) return { build, report: null };
  const hlods = await buildHlods(build, description, ports);
  return { build: withHlods(build, hlods), report: hlods.report };
}
