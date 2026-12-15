/**
 * A terrain asset's loaded data (ADR 0689 §2): its settings, the CPU copies of its heightmap and splat maps, and the
 * patch quadtree over the heights. Shared by every Terrain (and World) naming the same file; the renderer uploads the
 * copies to textures, the physics heightfield and `Terrain.heightAt` read them, and the editor's brushes edit them in
 * place (`heightsChanged` / `splatChanged` then bump the versions everything follows).
 *
 * Loading (`loadTerrainData`): the JSON through `Assets.json`, the pngs through `Assets.bytes` decoded by `png.ts`.
 * A missing or unreadable heightmap reads as flat ground and a missing splat map as all first layer, each with a
 * problem; nothing throws.
 */
import { Assets, normalizeAssetPath } from "../../../engine/scene/Assets";
import { DEFAULT_HEIGHTMAP_RESOLUTION, isTerrainResolution, LAYERS_PER_SPLAT, parseTerrain, type TerrainProblem, type TerrainSettings } from "./format";
import { flatHeightmap, heightsFromImage, type Heightmap } from "./heightmap";
import { decodePng } from "../../../engine/core/png";
import { TerrainTree } from "./quadtree";
import { blankSplat, normalizeSplat, type SplatMaps } from "./splat";
import type { DirtyRect } from "./brushes";

/** How many changes `TerrainData.changedSince` can look back over. */
const CHANGES_KEPT = 256;

/** @internal One terrain file's data. */
export class TerrainData {
  /** Bumped when the heights change (sculpting, an import): the texture, the collider and the tree follow it. */
  heightVersion = 0;
  /** Bumped when the splat weights change (painting). */
  splatVersion = 0;
  /** Bumped when the settings change (the asset was edited). */
  settingsVersion = 0;
  /** The samples the last height change touched (null: all of them), so a drawing one version behind uploads only those rows. */
  lastHeightChange: DirtyRect | null = null;
  tree: TerrainTree;
  /** Counts every change of heights or weights (`changedSince`). */
  changeSerial = 0;
  /** The last changes' rectangles (null: everything), oldest first, `CHANGES_KEPT` at most; the last is `changeSerial`'s. */
  private readonly changes: (DirtyRect | null)[] = [];

  constructor(
    public settings: TerrainSettings,
    public heights: Heightmap,
    public splat: SplatMaps,
    readonly problems: readonly TerrainProblem[] = [],
  ) {
    this.tree = new TerrainTree(heights);
  }

  /** The heights in `rect` changed in place: the tree is brought up to date and the version bumped. */
  heightsChanged(rect: DirtyRect | null = null): void {
    const n = this.heights.resolution - 1;
    const r = rect ?? { x0: 0, z0: 0, x1: n, z1: n };
    this.tree.update(this.heights, r.x0, r.z0, r.x1, r.z1);
    this.lastHeightChange = rect ? { ...rect } : null;
    this.heightVersion++;
    this.changed(rect);
  }

  /** The splat weights in `rect` (texels; null: anywhere) changed in place. */
  splatChanged(rect: DirtyRect | null = null): void {
    this.splatVersion++;
    this.changed(rect);
  }

  /**
   * The samples (heights and splat texels share the grid) changed since `serial` (a `changeSerial` read earlier) into
   * `out`: false when nothing changed, true with `all` set when it can't tell where (too many changes ago, or one
   * without a rectangle), else true with the rectangle around them all. What follows the data in pieces (the details
   * ADR 0761 grows) rebuilds only there.
   */
  changedSince(serial: number, out: DirtyRect & { all: boolean }): boolean {
    const n = this.changeSerial - serial;
    if (n <= 0) return false;
    out.all = n > this.changes.length;
    out.x0 = out.z0 = Infinity;
    out.x1 = out.z1 = -Infinity;
    for (let i = this.changes.length - Math.min(n, this.changes.length); i < this.changes.length && !out.all; i++) {
      const r = this.changes[i];
      if (!r) out.all = true;
      else {
        out.x0 = Math.min(out.x0, r.x0);
        out.z0 = Math.min(out.z0, r.z0);
        out.x1 = Math.max(out.x1, r.x1);
        out.z1 = Math.max(out.z1, r.z1);
      }
    }
    return true;
  }

  private changed(rect: DirtyRect | null): void {
    this.changeSerial++;
    this.changes.push(rect ? { x0: rect.x0, z0: rect.z0, x1: rect.x1, z1: rect.z1 } : null);
    if (this.changes.length > CHANGES_KEPT) this.changes.shift();
  }

  /** Replace the heights (an import, an undo across a resolution change): the tree is rebuilt. */
  replaceHeights(heights: Heightmap): void {
    if (heights.resolution !== this.heights.resolution) {
      this.tree = new TerrainTree(heights);
      this.heights = heights;
      // The splat maps follow the heightmap's resolution (nearest texel).
      const from = this.splat.resolution, to = heights.resolution;
      this.splat = { resolution: to, maps: this.splat.maps.map((m) => {
        const out = new Uint8Array(to * to * 4);
        for (let z = 0; z < to; z++) {
          const sz = Math.min(from - 1, Math.round((z / (to - 1)) * (from - 1)));
          for (let x = 0; x < to; x++) {
            const sx = Math.min(from - 1, Math.round((x / (to - 1)) * (from - 1)));
            out.set(m.subarray((sz * from + sx) * 4, (sz * from + sx) * 4 + 4), (z * to + x) * 4);
          }
        }
        return out;
      }) };
      this.splatVersion++;
    } else {
      this.heights.data.set(heights.data);
      this.tree.update(this.heights, 0, 0, heights.resolution - 1, heights.resolution - 1);
    }
    this.lastHeightChange = null;
    this.heightVersion++;
    this.changed(null);
  }

  /** New settings (the asset's JSON changed): enough splat maps for its layers. */
  setSettings(settings: TerrainSettings): void {
    this.settings = settings;
    const need = Math.max(1, Math.ceil(settings.layers.length / LAYERS_PER_SPLAT));
    while (this.splat.maps.length < need) this.splat.maps.push(new Uint8Array(this.splat.resolution * this.splat.resolution * 4));
    this.settingsVersion++;
  }
}

/** Decode a heightmap png's bytes to heights (16-bit grey; 8-bit or colour images read their first channel). */
export async function decodeHeightmap(bytes: Uint8Array): Promise<Heightmap> {
  const image = await decodePng(bytes);
  return heightsFromImage(image.width, image.height, image.channels, image.depth, image.data);
}

/** Decode a splat png's bytes to RGBA8 texels `resolution` a side (null when its size differs). */
export async function decodeSplat(bytes: Uint8Array): Promise<{ resolution: number; texels: Uint8Array }> {
  const image = await decodePng(bytes);
  if (image.width !== image.height) throw new Error(`a splat map must be square (it is ${image.width} × ${image.height})`);
  const n = image.width * image.height, out = new Uint8Array(n * 4), c = image.channels;
  const shift = image.depth === 16 ? 8 : 0;
  for (let t = 0; t < n; t++) {
    for (let k = 0; k < 4; k++) out[t * 4 + k] = k < c ? image.data[t * c + k]! >> shift : 0;
    if (c === 3) out[t * 4 + 3] = 0;
  }
  return { resolution: image.width, texels: out };
}

const describe = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** Load the terrain asset at `path`. Never rejects: what can't be read is reported in `problems`. */
export async function loadTerrainData(path: string): Promise<TerrainData> {
  const p = normalizeAssetPath(path);
  let raw: unknown;
  try {
    raw = Assets.json(p);
  } catch (err) {
    const settings = parseTerrain({ format: "myco.terrain@1" }, p).settings;
    return new TerrainData(settings, flatHeightmap(DEFAULT_HEIGHTMAP_RESOLUTION), blankSplat(DEFAULT_HEIGHTMAP_RESOLUTION, 1), [{ severity: "error", message: `${p}: ${describe(err)}` }]);
  }
  const { settings, problems } = parseTerrain(raw, p);
  let heights: Heightmap | null = null;
  if (settings.heightmap) {
    try {
      heights = await decodeHeightmap(await Assets.bytes(normalizeAssetPath(settings.heightmap)));
      if (!isTerrainResolution(heights.resolution)) throw new Error(`its resolution ${heights.resolution} isn't 2ⁿ+1 between 33 and 4097`);
    } catch (err) {
      heights = null;
      problems.push({ severity: "warning", message: `${p}: couldn't read the heightmap "${settings.heightmap}" (${describe(err)}); the ground is flat.` });
    }
  }
  heights ??= flatHeightmap(DEFAULT_HEIGHTMAP_RESOLUTION);
  const resolution = heights.resolution;
  const splat = blankSplat(resolution, settings.layers.length);
  let loadedAny = false;
  for (let m = 0; m < settings.splat.length; m++) {
    const ref = settings.splat[m]!;
    if (!ref) continue;
    try {
      const s = await decodeSplat(await Assets.bytes(normalizeAssetPath(ref)));
      if (s.resolution !== resolution) throw new Error(`it is ${s.resolution} texels a side, the heightmap ${resolution}`);
      if (!splat.maps[m]) splat.maps[m] = new Uint8Array(resolution * resolution * 4);
      splat.maps[m]!.set(s.texels);
      loadedAny = true;
    } catch (err) {
      problems.push({ severity: "warning", message: `${p}: couldn't read the splat map "${ref}" (${describe(err)}); its layers weigh nothing.` });
    }
  }
  if (loadedAny) {
    // Hand-made maps need not sum to 255 (and a map missing beside a read one keeps its blank fill): normalise.
    normalizeSplat(splat);
  }
  return new TerrainData(settings, heights, splat, problems);
}
