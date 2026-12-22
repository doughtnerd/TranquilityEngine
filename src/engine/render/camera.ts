/**
 * The Camera component (ADR 0004, 0056, 0073, 0154): its fields and the projection maths scripts call (screen and
 * viewport rays, world-to-screen), on the render surface's pixel grid. Re-exported by `components.ts` (ADR 0556).
 */
import { Component } from "../core/Component";
import { Color, Quaternion, Ray, Vector2, Vector3 } from "../core/math";
import { AssetRef, component, field } from "../core/registry";
import { World } from "../core/World";
import { EVERYTHING } from "../core/layers";
import { pixelCenterOffset, pixelPerfectView } from "./pixelPerfect";
import type { PixelGrid } from "./RenderSurface";
import { renderTextureSize } from "./renderTextureAsset";
import { viewportRectInto, type ViewportRect } from "./viewportRect";

export type Projection = "orthographic" | "perspective";

/**
 * The camera maths' scratch records (the pixel grid, the camera's rectangle on it, its viewport fractions and its device
 * pixel size): each method fills one and reads it before returning, so no record is made a call (W2-A).
 */
const GRID: { width: number; height: number; pixelRatio: number; texture: boolean } = { width: 0, height: 0, pixelRatio: 1, texture: false };
const RECT = { x: 0, y: 0, width: 0, height: 0 };
const VIEWPORT: ViewportRect = { x: 0, y: 0, width: 0, height: 0 };
const SIZE = { width: 0, height: 0 };

function grid(width: number, height: number, pixelRatio: number, texture: boolean): PixelGrid & { texture: boolean } {
  GRID.width = width;
  GRID.height = height;
  GRID.pixelRatio = pixelRatio;
  GRID.texture = texture;
  return GRID;
}

/** Renders the scene from its node's position, looking along +Z (left-handed, ADR 0164). */
@component("engine.Camera")
export class Camera extends Component {
  @field(String, { choices: ["orthographic", "perspective"] }) projection: Projection = "orthographic";
  /** Half the vertical view size in world units (orthographic). */
  @field(Number) orthographicSize = 5;
  /** Vertical field of view in degrees (perspective). */
  @field(Number) fieldOfView = 60;
  @field(Number) near = 0.1;
  @field(Number) far = 1000;
  /** Cameras render in ascending depth order. */
  @field(Number) depth = 0;
  /** Clear color; null uses the project's display background color. */
  @field(Color) backgroundColor: Color | null = null;
  /**
   * The camera's rectangle on the canvas: the bottom-left corner as fractions of the canvas, like
   * Unity's Viewport Rect (ADR 0056). The default 0,0 / 1,1 covers the whole canvas.
   */
  @field(Vector2) viewportPosition = new Vector2(0, 0);
  /** The camera's rectangle on the canvas: its width and height as fractions of the canvas (ADR 0056). */
  @field(Vector2) viewportSize = new Vector2(1, 1);
  /**
   * Orthographic only. Zooms the view by a whole number so each sprite texel covers an integer
   * number of screen (device) pixels, and snaps the camera's position to that pixel grid (ADR 0014).
   * `orthographicSize` becomes the minimum half-height wanted.
   */
  @field(Boolean) pixelPerfect = false;
  /** With `pixelPerfect` on, sprites' world positions snap to the texel grid (1 / pixelsPerUnit units) when drawn. */
  @field(Boolean) pixelSnapping = true;
  /**
   * A render texture asset (`*.rendertexture.json`, ADR 0109) to draw into instead of the canvas.
   * Materials, sprites and UI images that name the same asset show what the camera sees (a frame
   * later: cameras drawing into textures draw after the ones on the canvas). Empty: the canvas.
   * A camera drawing into a texture draws on the texture's pixels, ignoring its viewport rectangle: its
   * aspect, rays and screen points are the texture's (pixels from its top-left), as in Unity (ADR 0558).
   */
  @field(AssetRef, { kind: "rendertexture" }) targetTexture = "";
  /**
   * Skip drawing objects hidden behind others (ADR 0543 §4). Takes effect for perspective cameras drawing to the canvas
   * only: orthographic and render-texture cameras never occlusion-cull, and the quality tier can turn it off for every
   * camera (`occlusionBuffer`).
   */
  @field(Boolean, { description: "Skip drawing objects hidden behind others. Perspective cameras drawing to the canvas only; the quality tier can turn it off." })
  occlusionCulling = true;
  /**
   * The layers the camera draws (ADR 0696, Unity's `cullingMask`): bit `n` for layer `n` (`LayerMask.getMask`), -1 for
   * Everything (the default). Shadows aren't culled by it: a light's shadow map is the light's.
   */
  @field(Number, { integer: true, layerMask: true, animatable: false, description: "The layers this camera draws. Objects on other layers are left out of its view (their shadows still fall)." })
  cullingMask = EVERYTHING;
  /** `markCut` was called and no drawn frame has taken it yet. */
  private cutAsked = false;

  /** The enabled camera with the lowest depth in the current World (ADR 0032). */
  static get main(): Camera | null {
    const cams = World.require()._componentsOfType(Camera).filter((c) => c.isActiveAndEnabled);
    return cams.sort((a, b) => a.depth - b.depth)[0] ?? null;
  }

  /**
   * The device-pixel grid the camera draws on and its maths uses (ADR 0154, 0558): a render texture's
   * pixels when it draws into one that is in the project, else the render surface's (the canvas's CSS
   * size, like `Input.mousePosition`, and the pixel ratio the surface applied), or without one (headless)
   * the project's reference resolution at ratio 1 (ADR 0073). The surface keeps the size up to date, so
   * this doesn't force a layout each call. `texture` says whether it is a render texture's. `canvas` stands in
   * for the render surface (the editor's wireframe draws at the project's display, not the editor's canvas).
   */
  private pixelGrid(canvas?: { readonly width: number; readonly height: number }): PixelGrid & { texture: boolean } {
    // Filled into one record the camera maths reads at once (W2-A: the visibility stage asks every frame).
    if (this.targetTexture) {
      const size = renderTextureSize(this.targetTexture);
      if (size) return grid(size.width, size.height, 1, true);
    }
    if (canvas) return grid(canvas.width, canvas.height, 1, false);
    const render = this._world.render;
    if (render) {
      if (render.pixelGrid) {
        const g = render.pixelGrid();
        if (g.width > 0 && g.height > 0) return grid(g.width, g.height, g.pixelRatio, false);
      } else if (render.canvas && render.canvas.clientWidth > 0 && render.canvas.clientHeight > 0) return grid(render.canvas.clientWidth, render.canvas.clientHeight, 1, false);
    }
    const display = this._world.settings.display;
    return grid(display.width, display.height, 1, false);
  }

  /** The camera's rectangle in pixels of the grid it draws on, origin top-left: a render texture's whole area, else its viewport rectangle on the canvas (ADR 0056). */
  private pixelRect(grid = this.pixelGrid()): { x: number; y: number; width: number; height: number } {
    const cw = grid.width, ch = grid.height;
    const r = RECT;
    if (grid.texture) {
      r.x = r.y = 0;
      r.width = cw;
      r.height = ch;
      return r;
    }
    const v = viewportRectInto(VIEWPORT, this.viewportPosition, this.viewportSize);
    r.x = v.x * cw;
    r.y = (1 - v.y - v.height) * ch;
    r.width = v.width * cw;
    r.height = v.height * ch;
    return r;
  }

  /** Width / height of what the camera draws: its viewport rectangle on the canvas, or its render texture (ADR 0073, 0558). The renderer draws at this aspect. */
  get aspect(): number {
    const r = this.pixelRect();
    return r.width / r.height;
  }

  /**
   * The aspect the camera draws at on a canvas of `canvas` size (ADR 0559): its render texture's when it draws into
   * one in the project, else its viewport rectangle's on that canvas. The editor's camera wireframe passes the
   * project's display, since the camera's own render surface there is the editor's canvas.
   * @internal
   */
  _aspectOn(canvas: { readonly width: number; readonly height: number }): number {
    const r = this.pixelRect(this.pixelGrid(canvas));
    return r.width / r.height;
  }

  /**
   * The half-height the camera draws at on a canvas of `canvas` size (ADR 0567): `_effectiveOrthographicSize` for
   * its rectangle's height on that canvas (its render texture's when it draws into one), so a pixel-perfect camera's
   * whole-number zoom. The editor's camera wireframe passes the project's display, as for `_aspectOn`.
   * @internal
   */
  _orthographicSizeOn(canvas: { readonly width: number; readonly height: number }): number {
    return this._effectiveOrthographicSize(Math.round(this.pixelRect(this.pixelGrid(canvas)).height));
  }

  /**
   * The half-height the camera's maths uses: with `pixelPerfect` on (orthographic) the integer-zoom
   * size for a view `heightPx` device pixels tall (by default its viewport's height on the view's grid;
   * the editor's camera preview passes the inset's), else `orthographicSize`.
   * @internal
   */
  _effectiveOrthographicSize(heightPx?: number): number {
    if (!this.pixelPerfect || this.projection !== "orthographic") return this.orthographicSize;
    return pixelPerfectView(heightPx ?? this._devicePixelSize().height, this.orthographicSize, this._world.settings.render.pixelsPerUnit).orthographicSize;
  }

  /**
   * The camera's rectangle in whole device pixels of the view's grid (ADR 0154: its CSS size times the
   * pixel ratio the surface applied, render scale included): what pixel-perfect zoom and snapping count.
   * @internal
   */
  _devicePixelSize(): { readonly width: number; readonly height: number } {
    const grid = this.pixelGrid();
    const r = this.pixelRect(grid);
    // One record, read at once by its callers (the visibility stage each frame): refilled by the next call.
    SIZE.width = Math.round(r.width * grid.pixelRatio);
    SIZE.height = Math.round(r.height * grid.pixelRatio);
    return SIZE;
  }

  /**
   * Where a pixel-perfect orthographic camera's position snaps (ADR 0108, 0154): world units per device
   * pixel, and the half-pixel offsets that keep texel edges on pixel edges for an odd pixel width or
   * height. Null when it doesn't snap.
   * @internal
   */
  _pixelSnap(): { unit: number; offsetX: number; offsetY: number } | null {
    if (!this.pixelPerfect || this.projection !== "orthographic") return null;
    const px = this._devicePixelSize();
    const unit = (2 * this._effectiveOrthographicSize()) / Math.max(1, px.height);
    return { unit, offsetX: pixelCenterOffset(px.width, unit), offsetY: pixelCenterOffset(px.height, unit) };
  }

  /** The camera's world position and axes (right, up, forward = the node's +Z), ignoring scale. */
  private frame(): { position: Vector3; right: Vector3; up: Vector3; forward: Vector3 } {
    const t = this.node.transform!;
    const q = t.worldRotation;
    return { position: t.worldPosition, right: Quaternion.rotate(q, [1, 0, 0]), up: Quaternion.rotate(q, [0, 1, 0]), forward: Quaternion.rotate(q, [0, 0, 1]) };
  }

  /** The ray through normalized device coordinates (-1..1, +y up) of this camera's viewport. */
  private ndcRay(nx: number, ny: number): Ray {
    const { position, right, up, forward } = this.frame();
    const aspect = this.aspect;
    if (this.projection === "orthographic") {
      const s = this._effectiveOrthographicSize();
      const origin = position.clone().addScaled(right, nx * s * aspect).addScaled(up, ny * s);
      return new Ray(origin, forward);
    }
    const tan = Math.tan((this.fieldOfView * Math.PI) / 360);
    const dir = forward.clone().addScaled(right, nx * tan * aspect).addScaled(up, ny * tan);
    return new Ray(position, dir);
  }

  /**
   * The world ray through a canvas point in pixels, origin top-left, as `Input.mousePosition`
   * (ADR 0073); for a camera drawing into a render texture, a point in the texture's pixels (ADR 0558). Perspective rays start at the camera; orthographic rays are parallel to its view
   * direction and start on the camera's plane.
   */
  screenPointToRay(point: Vector2): Ray {
    const r = this.pixelRect();
    return this.ndcRay(((point.x - r.x) / r.width) * 2 - 1, 1 - ((point.y - r.y) / r.height) * 2);
  }

  /** Like `screenPointToRay`, from viewport coordinates 0 to 1 with the origin bottom-left, as in Unity. */
  viewportPointToRay(point: Vector2): Ray {
    return this.ndcRay(point.x * 2 - 1, point.y * 2 - 1);
  }

  /**
   * A world point's place on the canvas: x and y in pixels (origin top-left, like
   * `Input.mousePosition`), z the distance in front of the camera along its view direction (negative
   * means behind it, where x and y are mirrored and not meaningful) (ADR 0073). A camera drawing into a
   * render texture answers in the texture's pixels (ADR 0558).
   */
  worldToScreenPoint(p: Vector3): Vector3 {
    const { position, right, up, forward } = this.frame();
    const d = Vector3.sub(p, position);
    const x = Vector3.dot(d, right), y = Vector3.dot(d, up), depth = Vector3.dot(d, forward);
    const aspect = this.aspect;
    let nx: number, ny: number;
    if (this.projection === "orthographic") {
      const s = this._effectiveOrthographicSize();
      nx = x / (s * aspect);
      ny = y / s;
    } else {
      const tan = Math.tan((this.fieldOfView * Math.PI) / 360);
      const w = Math.abs(depth) < 1e-9 ? 1e-9 : depth;
      nx = x / (w * tan * aspect);
      ny = y / (w * tan);
    }
    const r = this.pixelRect();
    return new Vector3(r.x + (nx * 0.5 + 0.5) * r.width, r.y + (0.5 - ny * 0.5) * r.height, depth);
  }

  /**
   * Says the next frame this camera draws is a camera cut (ADR 0821; Unreal's `SetGameCameraCutThisFrame`): its image
   * has nothing to do with the frame before. Call it when a script jumps the camera within the scene: a teleport, a
   * whip turn to another subject, a new shot from the same camera. On that frame everything that reads the camera's
   * earlier frames starts again instead of smearing the old shot into the new one: temporal anti-aliasing and the
   * upscaler, screen-space and dynamic global illumination, the many-lights pass's denoiser; motion blur is skipped for
   * the frame, and automatic exposure jumps to the new image's exposure instead of adapting towards it.
   *
   * The renderer finds two cuts by itself, which need no call: another camera taking over the view, and a camera that
   * moves more than 5 metres in one frame. A shorter jump, or a camera that only turns, it can't tell from fast motion.
   *
   * The cut is kept until the camera draws a frame (a camera that is switched off takes it on the first frame it is
   * back on) and then cleared; calling it several times before that frame is one cut. A camera drawing into a render
   * texture takes it for that texture's view.
   */
  markCut(): void {
    this.cutAsked = true;
  }

  /** @internal The renderer, as it makes the frame's view this camera draws: whether `markCut` asked for a cut; asking clears it. */
  _takeCut(): boolean {
    const asked = this.cutAsked;
    this.cutAsked = false;
    return asked;
  }

  override _onDetach(): void {
    this._world.render?.release(this);
  }
}

