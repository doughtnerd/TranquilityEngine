/**
 * The area lights' LTC tables (ADR 0688), shipped in the engine. Babylon's `RectAreaLight` shades with linearly
 * transformed cosines, whose two 64×64 tables Babylon fetches from its CDN the first time a scene makes an area
 * light, unless `scene._ltcTextures` is already there. This module fills them first, from the engine's own copy
 * (`native/render/data/area_lights_ltc.bin`, Babylon's file, Apache-2.0, `THIRD_PARTY_NOTICES.md`; the render core
 * has it compiled in), which builds ship beside the engine (`vite.engine.config.ts`) and players and exported games
 * serve with their other files, so a game never reaches Babylon's CDN for them. Only if the engine's copy can't load
 * does Babylon's own fetch run, as a fallback.
 *
 * The file holds 4096 texels of eight half floats: LTC1's RGBA, then LTC2's (Babylon's `DecodeLTCTextureDataAsync`
 * layout).
 */
import { Constants } from "@babylonjs/core/Engines/constants.js";
import { DecodeLTCTextureDataAsync } from "@babylonjs/core/Lights/LTC/ltcTextureTool.js";
import { RawTexture } from "@babylonjs/core/Materials/Textures/rawTexture.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { fetchAssetBytes } from "../../scene/Assets";
import { halvesToFloats } from "../probeVolume/halfFloat";

/** The tables' size in texels on each side. */
const SIZE = 64;

/** Babylon's per-scene slot for the tables (`AreaLight` reads and, when empty, fills it). */
type LtcScene = Scene & { _ltcTextures?: { LTC1: RawTexture; LTC2: RawTexture } };

/** The engine's copy of the tables. */
function tablesUrl(): URL {
  return new URL("../../../../native/render/data/area_lights_ltc.bin", import.meta.url);
}

let decoding: Promise<[Uint16Array, Uint16Array]> | null = null;

/** The two tables as RGBA half floats: the engine's copy, loaded once per page; Babylon's CDN copy if that fails. */
function tables(): Promise<[Uint16Array, Uint16Array]> {
  decoding ??= fetchAssetBytes(tablesUrl().href)
    .then((bytes) => splitTables(new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1)))
    .catch((err: unknown) => {
      console.warn(`[myco] the engine's area light tables couldn't load (${(err as Error)?.message ?? err}); fetching Babylon's.`);
      return DecodeLTCTextureDataAsync() as Promise<[Uint16Array, Uint16Array]>;
    });
  return decoding;
}

/**
 * @internal The two tables as floats (64 × 64 RGBA texels each, row by row), for the many-lights pass's compute shading
 * of area lights (ADR 0783 T23), which reads them from a buffer: the same copy the materials' textures hold.
 */
export function areaLightTableFloats(): Promise<[Float32Array, Float32Array]> {
  return tables().then(([ltc1, ltc2]) => [halvesToFloats(ltc1), halvesToFloats(ltc2)]);
}

/** LTC1 and LTC2 from the file's interleaved texels. */
function splitTables(encoded: Uint16Array): [Uint16Array, Uint16Array] {
  const texels = SIZE * SIZE;
  if (encoded.length !== texels * 8) throw new Error(`the table has ${encoded.length} values, not ${texels * 8}`);
  const ltc1 = new Uint16Array(texels * 4);
  const ltc2 = new Uint16Array(texels * 4);
  for (let p = 0; p < texels; p++) {
    for (let c = 0; c < 4; c++) {
      ltc1[p * 4 + c] = encoded[p * 8 + c];
      ltc2[p * 4 + c] = encoded[p * 8 + 4 + c];
    }
  }
  return [ltc1, ltc2];
}

/** One table: a clamped, bilinear RGBA half-float texture the scene doesn't list, not ready until its data comes (as Babylon makes its own). */
function tableTexture(scene: Scene): RawTexture {
  const blocked = scene._blockEntityCollection;
  scene._blockEntityCollection = false;
  const t = RawTexture.CreateRGBATexture(null, SIZE, SIZE, scene.getEngine(), false, false, Texture.BILINEAR_SAMPLINGMODE, Constants.TEXTURETYPE_HALF_FLOAT, 0, false, true);
  scene._blockEntityCollection = blocked;
  t.wrapU = Texture.CLAMP_ADDRESSMODE;
  t.wrapV = Texture.CLAMP_ADDRESSMODE;
  return t;
}

/**
 * @internal Before the first area light in `scene`: give it the LTC tables from the engine's copy, so Babylon doesn't
 * fetch its own. Does nothing once the scene has them; they go with the scene. Area lights draw once the tables load
 * (Babylon's `AreaLight` waits for them).
 */
export function provideAreaLightTables(scene: Scene): void {
  const s = scene as LtcScene;
  if (s._ltcTextures) return;
  const textures = { LTC1: tableTexture(scene), LTC2: tableTexture(scene) };
  s._ltcTextures = textures;
  scene.onDisposeObservable.addOnce(() => {
    textures.LTC1.dispose();
    textures.LTC2.dispose();
  });
  tables()
    .then(([ltc1, ltc2]) => {
      if (s._ltcTextures !== textures || scene.isDisposed) return;
      textures.LTC1.update(ltc1);
      textures.LTC2.update(ltc2);
    })
    .catch((err: unknown) => console.error(`[myco] area lights have no LTC tables, so they draw dark: ${(err as Error)?.message ?? err}`));
}
