/**
 * @internal The material library's textures (ADR 0127, 0566): texture assets loaded once per path and use, sampled by
 * their import settings (ADR 0040) and sampled again when those change, render texture assets borrowed from their
 * owner (ADR 0109), and whether anything is still loading. A cut-out surface's colour (the `cutout` use, ADR 0760), and a
 * graph's colour texture whose alpha the graph clips (`graphCutout`), get mips of their own that keep their coverage
 * (`cutoutTextures.ts`); a blended surface's colour (`blend`, ADR 0766) gets mips of its own too, only filtered; all of
 * them with their transparent texels' colour dilated from their neighbours. It says when a borrowed render texture is replaced, so the
 * library can rebuild what sampled it.
 */
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { Assets } from "../../scene/Assets";
import { normalizeAssetPath } from "../../scene/assetPath";
import { isRenderTexturePath } from "../renderTexture";
import { imageBlob } from "../textures/coverageBuilder";
import { cutoutTexture } from "./cutoutTextures";
import { graphTextureUse, samplingOf, samplingSource, textureLoad, type MaterialWarning, type Sampling, type TextureSurface, type TextureUse } from "../materialResolution";

export interface MaterialTexturesOptions {
  /** A render texture asset's texture (ADR 0109), or null; without it render texture paths fail to load. */
  renderTexture?(path: string): Texture | null;
  warn(w: MaterialWarning): void;
  /** A render texture handed out was replaced (its format changed): `image` (normalized) must be sampled afresh. */
  renderTextureGone(image: string): void;
}

/** Babylon's sampling mode for a sampling. */
function samplingMode(s: Sampling): number {
  if (s.mipmaps === "none") return s.filter === "nearest" ? Texture.NEAREST_SAMPLINGMODE : Texture.BILINEAR_SAMPLINGMODE;
  return s.mipmaps === "nearest" ? Texture.NEAREST_NEAREST_MIPNEAREST : Texture.TRILINEAR_SAMPLINGMODE;
}

const WRAP = { clamp: Texture.CLAMP_ADDRESSMODE, repeat: Texture.WRAP_ADDRESSMODE, mirror: Texture.MIRROR_ADDRESSMODE } as const;

/** @internal */
export class MaterialTextures {
  private readonly textures = new Map<string, Texture>();
  private readonly pending = new Map<string, Promise<Texture>>();
  /** The sidecar each texture was sampled from, so a rewritten one is applied again. */
  private readonly sampledFrom = new Map<string, object | undefined>();
  /** Render textures handed out: not ours to dispose. */
  private readonly borrowed = new Set<Texture>();

  constructor(
    private readonly scene: Scene,
    private readonly opts: MaterialTexturesOptions,
  ) {}

  /**
   * What graph materials load their texture properties with: a linear texture as data, else as colour, with
   * coverage-preserving mips when the graph clips its alpha at `cutoff` (ADR 0760). Graph materials draw meshes, so
   * they read as a 3D surface (ADR 0787).
   */
  readonly graphLoader = (p: string, linear: boolean, cutoff?: number): Promise<Texture> => this.load(p, graphTextureUse(linear, cutoff), "surface");

  /**
   * A loaded texture, else null while it starts loading (`onReady` runs once with it); a failed load warns once per path
   * and use. `surface` says what reads it, which an `"auto"` wrap follows (ADR 0787): a quad unless said otherwise.
   */
  texture(path: string, use: TextureUse = "color", onReady?: (texture: Texture) => void, surface: TextureSurface = "quad"): Texture | null {
    const have = this.loaded(path, use, surface);
    if (have) return have;
    this.load(path, use, surface).then(
      (t) => onReady?.(t),
      (err: unknown) => this.opts.warn({ key: `texture|${use}|${path}`, message: `failed to load texture "${path}": ${(err as Error).message}` }),
    );
    return null;
  }

  /** A texture asset for a use, loaded once per path and use. Rejects if it can't be read (a later call tries again). */
  load(path: string, use: TextureUse = "color", surface: TextureSurface = "quad"): Promise<Texture> {
    const load = textureLoad(path, use, surface);
    const have = this.textures.get(load.key);
    if (have) return Promise.resolve(have);
    let p = this.pending.get(load.key);
    if (p) return p;
    if (isRenderTexturePath(path)) {
      // A render texture asset (ADR 0109): the texture a camera draws into, shared by everything naming it.
      const rt = this.opts.renderTexture?.(path) ?? null;
      if (!rt) return Promise.reject(new Error(`render texture "${path}" isn't in the project`));
      this.borrowed.add(rt);
      this.textures.set(load.key, rt);
      // A changed format replaces the asset's texture (renderTextures.ts): what samples this one must take the new one.
      rt.onDisposeObservable.addOnce(() => this.renderTextureGone(path, load.key, rt));
      this.sampledFrom.set(load.key, samplingSource(path)); // sampled from the asset's own settings, not a sidecar
      return Promise.resolve(rt);
    }
    // Resolved before the promise exists: a missing asset must not leave an entry in `pending` (the executor
    // runs before `pending.set`, so deleting there did nothing, and `settled()` then spun forever).
    let url: string;
    try {
      url = Assets.url(path);
    } catch (err) {
      return Promise.reject(err);
    }
    p = new Promise<Texture>((resolve, reject) => {
      const sampling = samplingOf(Assets.importSettings(path), surface);
      const onLoad = () => {
        this.sample(load.key, path, tex, surface);
        this.textures.set(load.key, tex);
        this.pending.delete(load.key);
        resolve(tex);
      };
      const onError = (message?: string) => {
        this.pending.delete(load.key);
        tex.dispose();
        reject(new Error(message ?? `couldn't load ${path}`));
      };
      const srgb = load.decode !== "shader" ? { useSRGBBuffer: load.decode === "srgb", gammaSpace: false } : {};
      // A cut-out surface's colour (ADR 0760): mips that keep its coverage, built from the image; a blended one's (ADR
      // 0766, cutoff null): mips built from it, only filtered; both with the transparent texels dilated. None asked for,
      // none built.
      const tex: Texture =
        load.cutoff !== undefined && sampling.mipmaps !== "none"
          ? cutoutTexture(this.scene, { cutoff: load.cutoff, source: () => imageBlob(url), fallback: { url }, invertY: true, samplingMode: samplingMode(sampling), ...srgb, name: url }, { onLoad, onError })
          : new Texture(url, this.scene, { noMipmap: sampling.mipmaps === "none", invertY: true, samplingMode: samplingMode(sampling), ...srgb, onLoad, onError });
    });
    this.pending.set(load.key, p);
    return p;
  }

  /** A texture already loaded for a use, sampled again if its import settings changed since, or null. */
  loaded(path: string, use: TextureUse = "color", surface: TextureSurface = "quad"): Texture | null {
    const key = textureLoad(path, use, surface).key;
    const t = this.textures.get(key) ?? null;
    if (t && !this.borrowed.has(t) && this.sampledFrom.get(key) !== samplingSource(path)) this.sample(key, path, t, surface);
    return t;
  }

  loading(): boolean {
    return this.pending.size > 0;
  }

  /** Resolves once nothing is loading; failed loads count as done. */
  async settled(): Promise<void> {
    while (this.pending.size) await Promise.allSettled([...this.pending.values()]);
    await Promise.resolve(); // the slots are set as their promises settle: give them a turn
  }

  /** Free the textures it loaded (not the borrowed render textures). */
  dispose(): void {
    for (const t of this.textures.values()) if (!this.borrowed.has(t)) t.dispose();
    this.textures.clear();
  }

  /** Filtering and wrapping from the image's import settings (ADR 0040), for what reads it (ADR 0787). */
  private sample(key: string, path: string, tex: Texture, surface: TextureSurface): void {
    this.sampledFrom.set(key, samplingSource(path));
    const s = samplingOf(Assets.importSettings(path), surface);
    tex.updateSamplingMode(samplingMode(s));
    tex.wrapU = tex.wrapV = WRAP[s.wrap];
  }

  /** A render texture handed out was disposed: forget it, so the next ask gets the asset's new texture, and say so. */
  private renderTextureGone(path: string, key: string, rt: Texture): void {
    if (this.textures.get(key) === rt) this.textures.delete(key);
    if (![...this.textures.values()].includes(rt)) this.borrowed.delete(rt);
    this.opts.renderTextureGone(normalizeAssetPath(path));
  }
}
