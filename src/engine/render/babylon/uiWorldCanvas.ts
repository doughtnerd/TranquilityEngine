// Internal (ADR 0076, 0080): a world-space UI canvas's plane and GUI texture, for the drawing layer (`ui.ts`) and the
// warm-up. Babylon types stay inside this folder (ADR 0010).
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { CreatePlane } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import { PBRMaterial } from "@babylonjs/core/Materials/PBR/pbrMaterial.js";
import { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { AbstractMesh } from "@babylonjs/core/Meshes/abstractMesh.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture.js";
import type { WarmContent } from "../../scene/warmUp";
import { Graphics } from "../Graphics";
import { WARM_PREFIX, type WarmItem } from "./warmUp";
import { quiet } from "./uiControls";
import { filteredCanvasMips } from "./uiWorldCanvasMips";
import { surfaceOf } from "../surfaceRules";
import { stampSurface } from "./queues";

/**
 * ADR 0718: what a world canvas's white is after exposure, before tone mapping: the texture's colours land where a
 * surface of that colour would after the view's exposure, so the canvas reads as authored at any exposure (HDRP's
 * emissive exposure weight of 0, Unreal's widget components with their exposure compensated).
 */
const PAPER_WHITE = 1;

/**
 * ADR 0777: a world canvas's depth bias, in the depth buffer's resolvable steps (`units`) and times the plane's depth
 * slope across a pixel (`slope`), towards the camera. A canvas is a face on a sign, a centimetre or so in front of the
 * board it's on; one step of a perspective depth buffer is about n⁻¹·z²·2⁻²⁴ in the world (near n = 0.3 m: 2 cm at
 * 300 m), so a fixed gap loses to the board at a distance and the two swap pixels with TAA's jitter. A bias in steps
 * grows with the steps (Unity's `Offset -1, -1` for decals and overlays, a polygon offset in GL, `depthBias` in WebGPU).
 */
const WORLD_CANVAS_DEPTH_BIAS = { units: -4, slope: -1 } as const;

/**
 * ADR 0718: a world canvas's material. Unlit PBR, its colour the GUI texture (alpha included) times a brightness
 * `setWorldCanvasExposure` keeps at the view's inverse exposure. Not Babylon GUI's own StandardMaterial: that clamps
 * its colour to 1 before the scene's linear conversion, so in a scene lit in physical units (ADR 0686) a canvas was
 * black under the exposure, or, with the height fog added before the conversion, blown out to white.
 */
function canvasMaterial(mesh: AbstractMesh, uniqueId: string, texture: AdvancedDynamicTexture): void {
  const material = new PBRMaterial(`AdvancedDynamicTextureMaterial for ${mesh.name} [${uniqueId}]`, mesh.getScene());
  material.unlit = true;
  material.albedoTexture = texture;
  material.useAlphaFromAlbedoTexture = true;
  material.transparencyMode = PBRMaterial.PBRMATERIAL_ALPHABLEND;
  stampSurface(material, surfaceOf("transparent")); // ADR 0779 §3: a world canvas blends with its alpha
  material.backFaceCulling = false;
  // ADR 0777: drawn just in front of the surface it sits on, at every distance (Babylon flips the sign for reversed depth).
  material.zOffset = WORLD_CANVAS_DEPTH_BIAS.slope;
  material.zOffsetUnits = WORLD_CANVAS_DEPTH_BIAS.units;
  mesh.material = material;
}

/**
 * A world canvas's plane (`width` x `height` metres) and its GUI texture (`w` x `h` pixels).
 * Sampling (ADR 0766 §2): Babylon GUI's mesh texture is mipmapped and trilinear; its levels are rebuilt from the canvas
 * after each redraw, filtered in linear light with the transparent texels dilated (`uiWorldCanvasMips.ts`), and it is
 * sampled anisotropically at the quality tier's `anisotropy` (`setWorldCanvasAnisotropy` keeps it there).
 * Facing (Unity's convention for world-space canvases): the plane's UVs run +x right and +y up, so the texture reads
 * upright from the node's −Z side, looking along its +Z; turn the node's +Z away from the viewer. The material doesn't
 * cull, so the winding doesn't matter (seen from +Z the texture reads mirrored, as a sign's back would).
 */
export function worldCanvasPlane(scene: Scene, name: string, width: number, height: number, w: number, h: number): { mesh: Mesh; adt: AdvancedDynamicTexture } {
  const mesh = CreatePlane(name, { width: Math.max(1e-6, width), height: Math.max(1e-6, height) }, scene);
  mesh.isPickable = false;
  mesh.doNotSyncBoundingInfo = false;
  const adt = AdvancedDynamicTexture.CreateForMesh(mesh, Math.max(1, w), Math.max(1, h), false, false, undefined, (m, id, t) => canvasMaterial(m, id, t), Texture.TRILINEAR_SAMPLINGMODE);
  quiet(adt);
  adt.anisotropicFilteringLevel = Graphics.tier.anisotropy;
  filteredCanvasMips(adt);
  return { mesh, adt };
}

/** ADR 0718: draws a world canvas so its colours read as authored under a view exposure of `exposure` (> 0). */
export function setWorldCanvasExposure(mesh: AbstractMesh, exposure: number): void {
  const material = mesh.material as PBRMaterial | null;
  if (!material || !(exposure > 0)) return;
  const k = PAPER_WHITE / exposure;
  if (material.albedoColor.r !== k) material.albedoColor.set(k, k, k);
}

/** ADR 0766 §2: samples a world canvas's texture at the quality tier's anisotropy (the tier can change). */
export function setWorldCanvasAnisotropy(mesh: AbstractMesh): void {
  const texture = (mesh.material as PBRMaterial | null)?.albedoTexture;
  const anisotropy = Graphics.tier.anisotropy;
  if (texture && texture.anisotropicFilteringLevel !== anisotropy) texture.anisotropicFilteringLevel = anisotropy;
}

/** @internal A UI canvas's GUI container (and a world canvas's plane) is named this, then its node's name. */
export const CANVAS_PREFIX = "myco.canvas.";

/**
 * @internal ADR 0080: the warm items for `content`'s world-space UI: one world canvas plane (the UI
 * feature's, and before it loads the UI plugin's light warm factory, ADR 0154).
 */
export function worldCanvasWarm(scene: Scene, content: WarmContent): WarmItem[] {
  if (!content.worldUI) return [];
  return [{ key: "worldUI", build: (at) => warmWorldCanvas(scene, `${WARM_PREFIX}canvas`, at) }];
}

/**
 * ADR 0080: a world canvas's plane for the warm-up, made as `createWorldCanvas` makes one
 * (unlit PBR, colour and alpha from its texture, not culled; mipmapped, its levels built as a world canvas's are,
 * which starts the level builder's worker too) and placed at `at`,
 * so drawing it once makes the pipelines world-space UI draws with.
 */
function warmWorldCanvas(scene: Scene, name: string, at: Matrix): { meshes: Mesh[]; ready(): boolean; dispose(): void } {
  const { mesh, adt } = worldCanvasPlane(scene, name, 1, 1, 2, 2);
  mesh.freezeWorldMatrix(at);
  return {
    meshes: [mesh],
    ready: () => mesh.isReady(true),
    dispose: () => {
      adt.dispose();
      mesh.dispose(false, true);
    },
  };
}
