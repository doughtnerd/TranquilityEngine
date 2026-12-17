/**
 * HLOD proxies as Babylon meshes (ADR 0786 §2.3–§2.4, T22): the small adapter over `render/hlod/proxies.ts`. Each decoded
 * proxy's meshes become scene meshes placed at the proxy's origin in render space (moved on a rebase), crossfaded with
 * the selection's opacity through 0542's dithered fade (one thin instance carrying `mycoLodFade`), and hidden while their
 * opacity is 0. They are ordinary static draws, so they write depth (the HZB of 0740 and 0781 sees them), every view
 * lists them, and they are shadow casters (`castersInto`): 0782's caster feed takes them as still casters into the sun
 * levels whose texel is at least the proxy's `casterTexel` (`hlodCasterTexel`), and their boxes count in the sun's depth
 * range while they draw.
 *
 * **Materials.** A merged proxy's mesh draws its material asset (the sources' own, from the material library). An
 * approximate proxy's one mesh draws its baked material: albedo (sRGB) and emissive (sRGB, times `emissiveScale`)
 * atlases, and the ORM atlas as occlusion, roughness and metalness (glTF's packing). The normal atlas is object space,
 * so it is not bound as a tangent-space normal map; the mesh's own vertex normals light it.
 *
 * Their occluder stand-ins feed 0543's buffer (`visibility/occlusion/pass.ts`) and their mesh fields the global
 * distance field (`distanceFieldFeed.ts`), both from the decoded proxies, not from these meshes.
 *
 * Relies on Babylon internals: none beyond thin instances. Not public API (ADR 0010).
 */
import type { Material } from "@babylonjs/core/Materials/material.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Color3 } from "@babylonjs/core/Maths/math.color.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import type { World } from "../../core/World";
import type { TextureInfo } from "../../scene/models";
import { hlodProxiesOf, type HlodProxies, type HlodProxyDecoded } from "../hlod/proxies";
import { renderSpace } from "../renderOrigin";
import { addLodFade, LOD_FADE_ATTRIBUTE, markFadeSource } from "./lodFade";
import { meshOf } from "./modelVertices";

/** One drawn proxy: its meshes, its fade value (the thin instance's), and the materials it owns. */
interface Entry {
  readonly proxy: HlodProxyDecoded;
  readonly meshes: Mesh[];
  readonly fade: Float32Array;
  readonly own: Material[];
  shown: number;
}

/** What it asks of the material library. */
export interface HlodMaterialSource {
  material(path: string): Material | null;
}

let bufferTextures = 0;

/** Each proxy mesh's `casterTexel` (metres; absent: casts into every level). */
const casterTexels = new WeakMap<AbstractMesh, number>();

/** @internal The smallest sun texel `mesh` casts into, metres: its HLOD proxy's `casterTexel`, or 0 for any other mesh. */
export function hlodCasterTexel(mesh: AbstractMesh): number {
  return casterTexels.get(mesh) ?? 0;
}

/** @internal One scene's HLOD proxy meshes (see the module comment). */
export class BabylonHlodProxies {
  private readonly entries: (Entry | null)[] = [];
  private version = -1;
  private source: HlodProxies | null = null;
  private epoch = -1;
  private grey: PBRMaterial | null = null;

  constructor(
    private readonly scene: Scene,
    private readonly materials: HlodMaterialSource,
  ) {}

  /** This frame's proxies of `world`: made or dropped as they decode or unload, placed, faded. */
  sync(world: World): void {
    const proxies = hlodProxiesOf(world);
    if (proxies !== this.source || proxies.version !== this.version) this.follow(proxies);
    const frame = renderSpace(world).frame;
    const moved = frame.epoch !== this.epoch;
    this.epoch = frame.epoch;
    const opacity = proxies.opacity;
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (!e) continue;
      if (moved) place(e, frame.x, frame.y, frame.z);
      const o = i < opacity.length ? opacity[i]! : 0;
      if (o === e.shown) continue;
      // 0542 §4's dithered fade: a negative value keeps that fraction of the pixels; drawn whole at 1.
      const was = e.shown;
      e.shown = o;
      e.fade[0] = o >= 1 ? 0 : -o;
      for (const m of e.meshes) {
        m.thinInstanceBufferUpdated(LOD_FADE_ATTRIBUTE);
        if ((o > 0) !== (was > 0)) m.setEnabled(o > 0);
      }
    }
  }

  /** Append the proxies drawn this frame to the frame's shadow casters. */
  castersInto(out: { push(mesh: AbstractMesh): unknown }): void {
    for (let i = 0; i < this.entries.length; i++) {
      const e = this.entries[i];
      if (e && e.shown > 0) for (const m of e.meshes) out.push(m);
    }
  }

  /** Proxies with meshes. */
  get count(): number {
    let n = 0;
    for (const e of this.entries) if (e) n++;
    return n;
  }

  dispose(): void {
    for (let i = 0; i < this.entries.length; i++) this.drop(i);
    this.entries.length = 0;
    this.grey?.dispose();
    this.grey = null;
  }

  private follow(proxies: HlodProxies): void {
    if (proxies !== this.source) {
      for (let i = 0; i < this.entries.length; i++) this.drop(i);
      this.entries.length = 0;
      this.source = proxies;
    }
    this.version = proxies.version;
    const decoded = proxies.decoded;
    for (let i = 0; i < Math.max(decoded.length, this.entries.length); i++) {
      const d = decoded[i] ?? null;
      const e = this.entries[i] ?? null;
      if (e && e.proxy === d) continue;
      if (e) this.drop(i);
      this.entries[i] = d ? this.make(i, d) : null;
    }
    this.entries.length = decoded.length;
    this.epoch = -1; // new ones are placed at the next sync
  }

  private make(index: number, proxy: HlodProxyDecoded): Entry {
    const fade = new Float32Array([0]);
    const own: Material[] = [];
    const baked = proxy.header.baked;
    const meshes = proxy.meshes.map((src, k) => {
      const mesh = meshOf(this.scene, `hlod:${proxy.header.cell}:${index}:${k}`, src);
      let material: Material;
      if (baked) {
        material = this.bakedMaterial(baked.name, src.surfaces[0]?.map, src.surfaces[0]?.metalRoughMap, src.surfaces[0]?.emissiveMap, baked.emissiveScale);
        own.push(material);
      } else material = this.materials.material(proxy.header.materials[k] ?? "") ?? this.greyMaterial();
      addLodFade(material);
      mesh.material = material;
      mesh.isPickable = false;
      mesh.receiveShadows = true;
      mesh.thinInstanceSetBuffer("matrix", new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]), 16, true);
      markFadeSource(mesh, fade);
      if (proxy.header.casterTexel) casterTexels.set(mesh, proxy.header.casterTexel);
      mesh.setEnabled(false);
      return mesh;
    });
    return { proxy, meshes, fade, own, shown: 0 };
  }

  private drop(i: number): void {
    const e = this.entries[i];
    if (!e) return;
    for (const m of e.meshes) m.dispose(false, false);
    for (const m of e.own) m.dispose(false, true);
    this.entries[i] = null;
  }

  /** An approximate proxy's baked material (see the module comment). */
  private bakedMaterial(name: string, albedo: TextureInfo | null | undefined, orm: TextureInfo | null | undefined, emissive: TextureInfo | null | undefined, emissiveScale: number): PBRMaterial {
    const m = new PBRMaterial(name, this.scene);
    m.albedoTexture = this.texture(albedo, true);
    const ormTexture = this.texture(orm, false);
    if (ormTexture) {
      m.metallicTexture = ormTexture;
      m.useAmbientOcclusionFromMetallicTextureRed = true;
      m.useRoughnessFromMetallicTextureGreen = true;
      m.useMetallnessFromMetallicTextureBlue = true;
      m.useRoughnessFromMetallicTextureAlpha = false;
    }
    m.metallic = 1;
    m.roughness = 1;
    const glow = this.texture(emissive, true);
    if (glow && emissiveScale > 0) {
      m.emissiveTexture = glow;
      m.emissiveColor = new Color3(emissiveScale, emissiveScale, emissiveScale);
    } else glow?.dispose();
    return m;
  }

  /** A PNG atlas held in the proxy (sRGB colour, or linear data). */
  private texture(info: TextureInfo | null | undefined, srgb: boolean): Texture | null {
    if (!info?.bytes) return null;
    return new Texture(`data:myco-hlod-texture-${++bufferTextures}`, this.scene, { invertY: true, gammaSpace: srgb, buffer: info.bytes });
  }

  private greyMaterial(): PBRMaterial {
    if (!this.grey) {
      this.grey = new PBRMaterial("hlod:missing", this.scene);
      this.grey.albedoColor = new Color3(0.5, 0.5, 0.5);
      this.grey.metallic = 0;
      this.grey.roughness = 1;
    }
    return this.grey;
  }
}

/** A proxy's meshes at its origin in render space (origin − O, from doubles). */
function place(e: Entry, ox: number, oy: number, oz: number): void {
  const o = e.proxy.header.origin;
  for (const m of e.meshes) {
    m.unfreezeWorldMatrix();
    m.position.set(o[0] - ox, o[1] - oy, o[2] - oz);
    m.computeWorldMatrix(true);
    m.freezeWorldMatrix();
  }
}
