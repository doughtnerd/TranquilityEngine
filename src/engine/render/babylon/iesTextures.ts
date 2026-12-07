/**
 * IES profile textures for spot lights on the Babylon backend (ADR 0688). An `.ies` asset is read as text, parsed into
 * a renderer-neutral profile (`render/lights/ies.ts`) and uploaded as Babylon's spot-light profile texture: one row of
 * relative intensity from the light's axis (u = 0) to straight back (u = 1), which its shader samples by the angle
 * to each lit point. Loaded once per path, on first use.
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { Assets } from "../../scene/Assets";
import { normalizeAssetPath } from "../../scene/assetPath";
import { iesSpotRow, parseIes, IES_SPOT_SAMPLES } from "../lights/ies";

interface Entry {
  texture: RawTexture | null;
  /** The profile's highest candela (ADR 0686), once loaded. */
  peak: number | null;
}

/** @internal IES profile textures for one Babylon scene. */
export class BabylonIesProfiles {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly scene: Scene) {}

  /** The spot profile texture for an `.ies` path, or null while it loads or when it failed (logged once). */
  get(path: string): RawTexture | null {
    const key = normalizeAssetPath(path);
    let e = this.entries.get(key);
    if (!e) {
      const entry: Entry = { texture: null, peak: null };
      this.entries.set(key, entry);
      e = entry;
      Promise.resolve()
        .then(() => Assets.bytes(key))
        .then((bytes) => {
          const profile = parseIes(new TextDecoder().decode(bytes), key);
          for (const p of profile.problems) console.warn(`[myco] ${p}`);
          if (this.entries.get(key) !== entry) return;
          entry.texture = this.upload(iesSpotRow(profile));
          entry.peak = profile.maxCandela;
        })
        .catch((err) => console.error(`[myco] IES profile "${key}" couldn't load: ${(err as Error).message}`));
    }
    return e.texture;
  }

  /** ADR 0686: the profile's peak candela, for a spot light set in candela; null while it loads or when it failed. */
  peakCandela(path: string): number | null {
    this.get(path); // starts the load on first use
    return this.entries.get(normalizeAssetPath(path))?.peak ?? null;
  }

  private upload(row: Float32Array): RawTexture {
    const bytes = new Uint8Array(IES_SPOT_SAMPLES);
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.round(Math.min(1, Math.max(0, row[i])) * 255);
    const t = RawTexture.CreateRTexture(bytes, IES_SPOT_SAMPLES, 1, this.scene, false, false, Texture.BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_UNSIGNED_BYTE);
    t.wrapU = Texture.CLAMP_ADDRESSMODE;
    t.wrapV = Texture.CLAMP_ADDRESSMODE;
    return t;
  }

  dispose(): void {
    for (const e of this.entries.values()) e.texture?.dispose();
    this.entries.clear();
  }
}
