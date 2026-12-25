/**
 * @internal The editor's preview renderers as the editor sees them (ADR 0061, 0075 stage 7, 0081),
 * implemented by the Babylon.js classes in `render/babylon/previews/`. Type-only: nothing here loads a
 * renderer.
 */
import type { SurfaceHandle } from "./feature/surfaceHandle";
import type { ParticleProgram } from "../scene/particleCompile";
import type { BuiltinMesh } from "../scene/models";
import type { World } from "../core/World";
import type { SceneFile } from "../scene/SceneLoader";
import type { GameObject } from "../core/GameObject";
import type { ImpostorDescription, ImpostorSettings } from "../scene/lod/types";

/** A baked impostor (ADR 0770 §2): its description (`<model>.impostor.json`) and its atlases' PNG bytes. */
export interface BakedImpostor {
  readonly description: ImpostorDescription;
  readonly color: Uint8Array;
  readonly normal: Uint8Array;
}

/**
 * How a thumbnail's headless World gets a scene file's nodes: the editor runtime's instantiation, which the editor
 * passes in (ADR 0505), so the renderer doesn't import the editor runtime. Problems are the instantiator's to report.
 */
export interface SceneInstantiator {
  /** `file` as an edit-mode scene under the World root (no scripts run); returns its scene node. */
  document(world: World, file: SceneFile, path: string): GameObject;
  /** `file`'s nodes under the World root, live (a posed preview's World, whose frames the preview steps). */
  nodes(world: World, file: SceneFile, path: string): void;
}

/** What gets a rendered thumbnail. */
export type ThumbnailKind = "model" | "material" | "shadergraph" | "environment" | "sky" | "particles" | "prefab" | "scene";

/** The particle effect preview's backdrop. */
export type PreviewBackground = "dark" | "light" | "grid";

/** The meshes a shader graph preview can show. */
export type PreviewMesh = Extract<BuiltinMesh, "sphere" | "cube" | "capsule" | "plane" | "quad">;

/**
 * A live, orbitable preview drawn into a canvas (the Inspector's): it redraws when the view changes,
 * and continuously while the asset animates. Several can be open at once (the Inspector's and a panel's); while any is, tiles show stills.
 */
export interface ThumbnailPreview {
  /** Resolves true once the asset is drawn, false if it can't be (or the preview stopped first). */
  readonly ready: Promise<boolean>;
  /** Turn the view around the asset by `dyaw` (about the vertical) and `dpitch` radians. */
  orbit(dyaw: number, dpitch: number): void;
  /** Move closer (below 1) or further away (above 1). */
  zoom(factor: number): void;
  /** Back to the starting view. */
  reset(): void;
  /** Redraw at the canvas's current size (after it was resized). */
  redraw(): void;
  stop(): void;
}


/**
 * A posed preview (ADR 0373, T18b): nodes a plugin describes, loaded into a World of their own that steps while the
 * preview is open, so what the plugin's systems do (an Animator posing a skeleton) shows. The World is torn down with
 * the preview, and so are the services it started (the animation core). Nothing here names a plugin: a Component that
 * needs a service starts it as it does in any World.
 */
export interface PosedPreviewSpec {
  /** Names the content (a label for warnings); a preview of other content is a new one. */
  readonly key: string;
  /** The nodes loaded into the preview's World. */
  readonly scene: SceneFile;
  /** Before each frame's step: the plugin's hook to ask its components for what to show (an Animator's play at the playhead). */
  frame?(world: World): void;
}

/** The asset thumbnail renderer (ADR 0061). */
export interface ThumbnailRendererApi {
  readonly size: number;
  /** True once the browser has taken the GPU context away (too many contexts, a GPU reset). */
  lost: boolean;
  /** Run `f` once if the context is lost (the renderer is then useless: make another). */
  onContextLost(f: () => void): void;
  /** A still image of the asset (WebP where the browser encodes it, else PNG), or null if it can't be shown. */
  render(kind: ThumbnailKind, path: string): Promise<Blob | null>;
  /** Whether the asset animates on hover: particle effects, and shader graphs (or their materials) that use Time. */
  canAnimate(kind: ThumbnailKind, path: string): boolean;
  /** Draw the asset live into `target` at about 30 fps, until the returned function is called. */
  animate(kind: ThumbnailKind, path: string, target: SurfaceHandle, onFrame?: () => void): () => void;
  /** An orbitable preview of the asset in `target`. */
  preview(kind: ThumbnailKind, path: string, target: SurfaceHandle): ThumbnailPreview;
  /** An orbitable preview of a World a plugin describes, stepped every frame (see `PosedPreviewSpec`), in `target`. */
  previewPosed(spec: PosedPreviewSpec, target: SurfaceHandle): ThumbnailPreview;
  /** Forget every loaded texture (another project opened). */
  clearCaches(): void;
  /** Bakes a model's octahedral impostor (ADR 0770 §2) with `settings`. */
  bakeImpostor(path: string, settings: ImpostorSettings): Promise<BakedImpostor>;
  dispose(): void;
}

/** The particle effect preview in the particle graph editor (ADR 0060). */
export interface ParticleEffectPreviewApi {
  readonly surface: SurfaceHandle;
  /** Playback speed multiplier. */
  speed: number;
  /** Force one-shot effects to repeat after a short gap. */
  looping: boolean;
  /** Called when the playing state changes (play, pause). */
  onChange: (() => void) | null;
  readonly playing: boolean;
  background: PreviewBackground;
  /** Particles alive and seconds played. */
  readonly stats: { particles: number; time: number };
  /** Show a compiled effect graph (null clears). Rebuilds the emitters and plays from the start. */
  setProgram(program: ParticleProgram | null): void;
  /** Send a custom event, starting and stopping the systems wired to it. */
  sendEvent(name: string): void;
  play(): void;
  pause(): void;
  restart(): void;
  resize(w?: number, h?: number): void;
  dispose(): void;
}
