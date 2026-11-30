// Internal (ADR 0076, 0075 stage 9): draws the UI core's laid-out canvases and elements with Babylon GUI.
// Layout and routing are the core's (`ui/UICore.ts`); this module draws what the draw contract
// (`ui/draw/contract.ts`, ADR 0505) reports, each element's look from the core's `paintOf`, and reads no
// UI component. It makes no layout decisions: every element becomes a control at its box (absolute, top-left aligned,
// in pixels) inside a plain `Container` per canvas, and Babylon's own pointer handling is switched
// off, so the engine decides who gets the pointer. Loaded on demand by the renderer, so games without
// UI never load `@babylonjs/gui`. Babylon types stay inside this folder (ADR 0010).
//
// Units and scaling:
// - The screen texture is created standalone at the drawing-buffer size (the engine's render size),
//   so one texture pixel is one drawing-buffer pixel. Each screen canvas's root container is
//   `width x height` UI pixels, scaled about its top-left corner by `scale * pixelRatio`: a UI pixel
//   is `scale` CSS pixels is `scale * pixelRatio` buffer pixels. Controls are therefore positioned
//   in UI pixels, and canvas text is rasterised at the device's resolution (crisp on a 2x display),
//   not scaled up from a CSS-pixel texture. Babylon's own adaptive scaling (`idealWidth`,
//   `renderScale`) is left alone, because it would also resize the texture.
// - A world canvas is a plane with its own texture at `WORLD_RESOLUTION` times the reference
//   resolution, its root container scaled by that factor.
//
// Transforms (ADR 0422 wave 3): the core gives each element its whole transform (ancestors' and its own, `transform2d.ts`).
// Controls stay flat (each in its canvas root, or in its clipper's clip container) so the draw order stays the core's, and
// Babylon GUI composes a control's transform with its parent control's only. So each control gets its transform relative
// to the control it's drawn in (`inverse(clipper's) · its own`): placed at where that takes its box's top-left corner,
// turned and scaled about that corner (`transformCenterX/Y` 0) by the map's rotation and scales. A clip container moves
// with its clipper, so what it clips is clipped where the clipper is drawn. ADR 0430: a map that skews (`skew()`,
// `matrix()`, a rotation inside an unequal scale) isn't a rotation and scales: such a control is placed where layout put
// it and drawn through the whole map, its `_transform` overridden with the element's Matrix2D (`Drawn`).
//
// ADR 0430 also draws CSS filters (the context's `filter`, or an offscreen pass where Canvas2D lacks it), inline SVG (an
// SVG image rasterised from `UISvg.markup`) and video (a `UIVideo`'s media element's current frame) — `Drawn`,
// `MediaImage`.
//
// The drawing is split by responsibility: this module mirrors the core's canvases and elements into controls
// (`BabylonUI`: where each sits and in what order, its clip and scrollbars); `uiPainter.ts` draws each element's paint
// onto its controls (ADR 0527); the GUI controls and how they draw are `uiDrawnControl.ts` (matrices, filters,
// backdrops), `uiTextBlock.ts` (wrapped and inline text) and `uiControls.ts` (box and media controls, the per-control
// value cache), ADR 0561; `uiTextureUpload.ts` uploads WebGPU redraws; `uiText.ts` measures text for the core;
// `uiWorldCanvas.ts` makes world canvases' planes.
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { CreatePlaneVertexData } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import "@babylonjs/core/Layers/layerSceneComponent.js"; // the fullscreen texture's layer
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture.js";
import { Container } from "@babylonjs/gui/2D/controls/container.js";
import type { Control } from "@babylonjs/gui/2D/controls/control.js";
import type { Rectangle } from "@babylonjs/gui/2D/controls/rectangle.js";
import type { Component } from "../../core/Component";
import { Color } from "../../core/math";
import type { World } from "../../core/World";
import type { UIAffine, UIDrawProvider, UIDrawSource, UIElementPaint, UILaidOutCanvas, UILaidOutElement } from "../../ui/draw/contract";
import { applyAffine, decompose, invert, multiply } from "../../ui/draw/affine";
import { type Last, placeBox, quiet, put, colorKey } from "./uiControls";
import { DrawnRectangle, applyFilter, applyBackdrop } from "./uiDrawnControl";
import { readableCanvas, uploadRedrawnPart } from "./uiTextureUpload";
import { BabylonUIPainter, type DrawnElement, type UIDrawExtra } from "./uiPainter";
import { CANVAS_PREFIX, worldCanvasPlane } from "./uiWorldCanvas";

/** The core's laid-out canvases and elements, their components opaque here (keys, and names for controls). */
type LaidOutCanvas = UILaidOutCanvas<Component>;
type LaidOutElement = UILaidOutElement<Component, Component>;

/** World canvases' texture pixels per UI pixel. */
const WORLD_RESOLUTION = 2;

export interface BabylonUIOptions {
  /** Loads a texture asset (`asset:images/logo.png`). Its URL is what the GUI image loads. */
  texture(ref: string): Promise<Texture>;
  /** Font loading (the UI side's, ADR 0505): measured font heights are forgotten when a font arrives. */
  fonts: Pick<UIDrawProvider, "fontEpoch" | "onFontLoaded">;
  /**
   * Draw screen canvases only, skipping world canvases (which the main drawing
   * layer already puts in the scene). The editor's camera preview inset draws its UI with one.
   */
  screenOnly?: boolean;
}

export type { UIDrawExtra } from "./uiPainter";

interface CanvasEntry {
  comp: Component;
  root: Container;
  /** The texture this canvas draws on: the shared screen one, or its own. */
  adt: AdvancedDynamicTexture;
  mesh: Mesh | null;
  last: Last;
  stamp: number;
}

/** An element's controls (`uiPainter.ts`) and where they're drawn. */
interface ElementEntry extends DrawnElement {
  comp: Component;
  canvas: CanvasEntry;
  stamp: number;
}

/**
 * ADR 0422: an `overflow: hidden` element's clip, a container at its padding box that clips what's drawn inside it.
 * The elements it clips are drawn in it, offset by its corner; a nested clip sits in its clipper's.
 */
interface ClipEntry {
  canvas: CanvasEntry;
  container: Rectangle;
  /** Its corner in its canvas's UI pixels: its children's offset. */
  x: number;
  y: number;
  /** ADR 0422 wave 3: its clipper's whole transform (null: none), which the controls drawn in it are placed relative to. */
  transform: UIAffine | null;
  stamp: number;
}

/** ADR 0427: a scroller's drawn scrollbars: a track and a thumb per axis it shows. */
interface BarsEntry {
  canvas: CanvasEntry;
  x: { track: Rectangle; thumb: Rectangle } | null;
  y: { track: Rectangle; thumb: Rectangle } | null;
  stamp: number;
}

/** ADR 0427: scrollbar colours without `scrollbar-color`: a light thumb on a faint dark track. */
const DEFAULT_THUMB = new Color(0.78, 0.8, 0.84, 0.75);
const DEFAULT_TRACK = new Color(0, 0, 0, 0.22);

/** Draws UI with Babylon GUI. */
export class BabylonUI {
  /** The fullscreen texture for screen canvases (standalone: a frame graph task draws it). */
  readonly screen: AdvancedDynamicTexture;
  private readonly canvases = new Map<Component, CanvasEntry>();
  private readonly elements = new Map<Component, ElementEntry>();
  /** ADR 0422: clips of `overflow: hidden` elements, by the element. */
  private readonly clips = new Map<Component, ClipEntry>();
  /** ADR 0427: scrollers' scrollbars, by the element. */
  private readonly bars = new Map<Component, BarsEntry>();
  /** How each element's paint draws onto its controls. */
  private readonly painter: BabylonUIPainter;
  private stamp = 0;
  private disposed = false;
  private readonly offFont: () => void;

  constructor(private readonly scene: Scene, private readonly options: BabylonUIOptions) {
    // A font arrived: the GUI's cached font heights and our line spacings were measured with the fallback.
    this.painter = new BabylonUIPainter(scene, options);
    this.offFont = options.fonts.onFontLoaded(() => this.fontsChanged());
    this.screen = readableCanvas(scene.getEngine(), () => AdvancedDynamicTexture.CreateFullscreenUI("myco.ui", true, { width: 0, height: 0, scene, useStandalone: true } as never));
    quiet(this.screen);
    uploadRedrawnPart(this.screen);
  }

  /**
   * Each frame after the core's sync: mirror its canvases and elements into GUI controls. The core laid
   * the screen UI out for `cssWidth × cssHeight`; `origin` (CSS pixels, default the canvas's top-left)
   * is where that rectangle is on the drawing canvas.
   */
  sync(_world: World, core: UIDrawSource<Component, Component>, extra: UIDrawExtra, cssWidth: number, cssHeight: number, pixelRatio: number, origin: { x: number; y: number } = { x: 0, y: 0 }): void {
    if (this.disposed) return;
    const stamp = ++this.stamp;
    this.origin = { x: origin.x * pixelRatio, y: origin.y * pixelRatio };

    for (const c of core.canvases()) {
      if (c.mode === "world" && this.options.screenOnly) continue;
      this.syncCanvas(c, pixelRatio, stamp);
    }
    // Tree order: a clipper's clip exists before the elements drawn in it.
    for (const el of core.elements()) {
      const canvas = this.canvases.get(el.canvas);
      if (!canvas) continue;
      const paint = core.paintOf(el);
      this.syncElement(el, paint, canvas, extra, stamp);
      this.syncClip(el, paint, canvas, stamp);
      this.syncBars(el, paint, canvas, stamp);
    }
    for (const [c, b] of this.bars) {
      if (b.stamp !== stamp) this.removeBars(c, b);
    }
    for (const [c, e] of this.elements) {
      if (e.stamp !== stamp) this.removeElement(c, e);
    }
    for (const [c, clip] of this.clips) {
      if (clip.stamp !== stamp) this.removeClip(c, clip);
    }
    for (const [c, e] of this.canvases) {
      if (e.stamp !== stamp) this.removeCanvas(c, e);
      // A mesh's GUI texture otherwise redraws only as a camera renders, but the frame graph won't render
      // until every material is ready, and the texture isn't ready until it has drawn once: draw it here.
      else if (e.mesh) e.adt._checkUpdate(null);
    }
  }

  /** Forget a removed component's control. */
  release(c: Component): void {
    const canvas = this.canvases.get(c);
    if (canvas) {
      this.removeCanvas(c, canvas);
      return;
    }
    const e = this.elements.get(c);
    if (e) this.removeElement(c, e);
    const b = this.bars.get(c);
    if (b) this.removeBars(c, b);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.offFont();
    for (const [c, e] of [...this.canvases]) this.removeCanvas(c, e);
    this.elements.clear();
    this.screen.dispose();
  }

  // --- canvases ---

  private syncCanvas(c: LaidOutCanvas, pixelRatio: number, stamp: number): void {
    let e = this.canvases.get(c.comp);
    if (!e) {
      e = c.mode === "world" ? this.createWorldCanvas(c) : this.createScreenCanvas(c);
      this.canvases.set(c.comp, e);
    } else if ((c.mode === "world") !== (e.mesh !== null)) {
      // The canvas changed mode: rebuild it (its elements are re-created below, as their entries go with it).
      this.removeCanvas(c.comp, e);
      e = c.mode === "world" ? this.createWorldCanvas(c) : this.createScreenCanvas(c);
      this.canvases.set(c.comp, e);
    }
    e.stamp = stamp;
    const root = e.root;
    root.isVisible = c.visible;
    if (put(root, "size", `${c.width}x${c.height}`)) {
      root.widthInPixels = c.width;
      root.heightInPixels = c.height;
    }
    if (e.mesh) {
      const mesh = e.mesh;
      const k = `${c.width}x${c.height}x${c.pixelSize}`;
      if (e.last.plane !== k) {
        e.last.plane = k;
        CreatePlaneVertexData({ width: c.width * c.pixelSize, height: c.height * c.pixelSize }).applyToMesh(mesh);
        e.adt.scaleTo(Math.max(1, Math.round(c.width * WORLD_RESOLUTION)), Math.max(1, Math.round(c.height * WORLD_RESOLUTION)));
      }
      root.scaleX = root.scaleY = WORLD_RESOLUTION;
      mesh.setEnabled(c.visible);
      if (c.worldMatrix) this.placeMesh(e, mesh, c.worldMatrix);
    } else {
      root.zIndex = c.sortOrder;
      root.scaleX = root.scaleY = c.scale * pixelRatio;
      if (put(root, "x", this.origin.x)) root.leftInPixels = this.origin.x;
      if (put(root, "y", this.origin.y)) root.topInPixels = this.origin.y;
    }
  }

  /** Where screen canvases start on the texture, in its pixels (see `sync`'s `origin`). */
  private origin = { x: 0, y: 0 };

  /**
   * What it drew now (ADR 0276): each visible world canvas's plane.
   */
  *drawn(): Iterable<{ canvas: Component; mesh: Mesh }> {
    for (const [canvas, e] of this.canvases) if (e.mesh?.isEnabled()) yield { canvas, mesh: e.mesh };
  }

  /** A font finished loading: forget font metrics measured without it, and redraw every text. */
  private fontsChanged(): void {
    if (this.disposed) return;
    this.painter.fontsChanged();
    this.screen.rootContainer._markAllAsDirty();
    for (const e of this.canvases.values()) if (e.mesh) e.adt.rootContainer._markAllAsDirty();
  }

  private createScreenCanvas(c: LaidOutCanvas): CanvasEntry {
    const root = new Container(`${CANVAS_PREFIX}${c.comp.owner.name}`);
    placeBox(root);
    this.screen.addControl(root);
    return { comp: c.comp, root, adt: this.screen, mesh: null, last: {}, stamp: 0 };
  }

  private createWorldCanvas(c: LaidOutCanvas): CanvasEntry {
    const name = `${CANVAS_PREFIX}${c.comp.owner.name}`;
    const { mesh, adt } = worldCanvasPlane(this.scene, name, c.width * c.pixelSize, c.height * c.pixelSize, Math.round(c.width * WORLD_RESOLUTION), Math.round(c.height * WORLD_RESOLUTION));
    const root = new Container(name);
    placeBox(root);
    adt.addControl(root);
    return { comp: c.comp, root, adt, mesh, last: {}, stamp: 0 };
  }

  private placeMesh(e: CanvasEntry, mesh: Mesh, m: Float32Array): void {
    const prev = e.last.matrix as Float32Array | undefined;
    let same = prev !== undefined;
    if (prev) for (let i = 0; i < 16; i++) if (prev[i] !== m[i]) { same = false; break; }
    if (same) return;
    e.last.matrix = Float32Array.from(m);
    mesh.unfreezeWorldMatrix();
    mesh.freezeWorldMatrix(Matrix.FromArray(m));
  }

  private removeCanvas(c: Component, e: CanvasEntry): void {
    for (const [comp, el] of this.elements) if (el.canvas === e) this.removeElement(comp, el, true);
    for (const [comp, clip] of this.clips) if (clip.canvas === e) this.clips.delete(comp); // the root's disposal takes them
    for (const [comp, b] of this.bars) if (b.canvas === e) this.bars.delete(comp);
    this.canvases.delete(c);
    if (e.mesh) {
      e.adt.dispose();
      e.mesh.dispose(false, true);
    } else {
      this.screen.removeControl(e.root);
      e.root.dispose();
    }
  }

  // --- elements ---

  private syncElement(el: LaidOutElement, paint: UIElementPaint, canvas: CanvasEntry, extra: UIDrawExtra, stamp: number): void {
    let e = this.elements.get(el.comp);
    // Moved to another canvas: made again there, as its clip and scrollbars are (it draws at that canvas's scale, and
    // goes with that canvas, not the one it left).
    if (e && e.canvas !== canvas) {
      this.removeElement(el.comp, e);
      e = undefined;
    }
    if (!e) {
      const drawn = this.painter.create(el, paint);
      canvas.root.addControl(drawn.control);
      e = Object.assign(drawn, { comp: el.comp, canvas, stamp: 0 });
      this.elements.set(el.comp, e);
    }
    e.stamp = stamp;
    const ctl = e.control;
    // ADR 0422: inside its clipper's clip (if any), offset by the clip's corner.
    const into = this.clipOf(el, canvas);
    const parent = into?.container ?? canvas.root;
    if (ctl.parent !== parent) {
      ctl.parent?.removeControl(ctl);
      parent.addControl(ctl);
    }
    ctl.isVisible = el.visible;
    if (!el.visible) return;
    this.place(ctl, el.x, el.y, into, el.transform ?? null, el.comp.owner.name);
    if (put(ctl, "w", el.width)) ctl.widthInPixels = el.width;
    if (put(ctl, "h", el.height)) ctl.heightInPixels = el.height;
    if (put(ctl, "z", el.order)) ctl.zIndex = el.order;
    if (put(ctl, "alpha", el.opacity)) ctl.alpha = el.opacity;
    applyFilter(ctl, el.filter ?? null, canvas.root.scaleX);
    applyBackdrop(ctl, el.backdrop ?? null, canvas.root.scaleX, paint.radii);

    this.painter.paint(e, el, paint, extra, canvas.root.scaleX);
  }

  /**
   * Place a control whose untransformed box has its top-left corner at (x, y) in canvas UI pixels, drawn in `into` (a
   * clip container) or its canvas root, with its whole transform `transform` (ADR 0422 wave 3, see the head comment).
   */
  private place(ctl: Control, x: number, y: number, into: ClipEntry | undefined, transform: UIAffine | null, _name: string): void {
    const frame = into?.transform ?? null;
    let rel: UIAffine | null = transform;
    if (frame) {
      const inv = invert(frame);
      rel = inv ? (transform ? multiply(inv, transform) : inv) : null;
    }
    const ix = into?.x ?? 0, iy = into?.y ?? 0;
    const d = rel ? decompose(rel) : null;
    // ADR 0430: a skew (a rotation inside an unequal scale, `skew()`, `matrix()`) isn't Babylon's rotation and scales: the
    // control is placed where layout put it and drawn through the whole map, in its parent's frame (`Drawn`).
    const drawn = ctl as Control & { affine?: UIAffine | null };
    if (rel && d && Math.abs(d.skew) > 1e-6 && "affine" in drawn) {
      const lx = x - ix, ly = y - iy;
      // In the parent control's frame: T(−into) · rel · T(into).
      const m: UIAffine = [rel[0], rel[1], rel[2], rel[3], rel[4] + rel[0] * ix + rel[2] * iy - ix, rel[5] + rel[1] * ix + rel[3] * iy - iy];
      if (put(ctl, "x", lx)) ctl.leftInPixels = lx;
      if (put(ctl, "y", ly)) ctl.topInPixels = ly;
      if (put(ctl, "rot", 0)) ctl.rotation = 0;
      if (put(ctl, "sx", 1)) ctl.scaleX = 1;
      if (put(ctl, "sy", 1)) ctl.scaleY = 1;
      if (put(ctl, "affine", m.join(","))) {
        drawn.affine = m;
        ctl._markMatrixAsDirty();
        ctl._markAsDirty();
      }
      return;
    }
    if (drawn.affine) {
      drawn.affine = null;
      put(ctl, "affine", "");
      ctl._markMatrixAsDirty();
      ctl._markAsDirty();
    }
    let rotation = 0, scaleX = 1, scaleY = 1;
    if (rel && d) {
      [x, y] = applyAffine(rel, x, y);
      rotation = d.rotation;
      scaleX = d.scaleX;
      scaleY = d.scaleY;
    }
    x -= ix;
    y -= iy;
    if (put(ctl, "x", x)) ctl.leftInPixels = x;
    if (put(ctl, "y", y)) ctl.topInPixels = y;
    if (put(ctl, "rot", rotation)) ctl.rotation = rotation;
    if (put(ctl, "sx", scaleX)) ctl.scaleX = scaleX;
    if (put(ctl, "sy", scaleY)) ctl.scaleY = scaleY;
  }

  private removeElement(c: Component, e: ElementEntry, canvasGone = false): void {
    e.dead = true;
    this.elements.delete(c);
    if (!canvasGone) e.control.parent?.removeControl(e.control);
    e.control.dispose();
  }

  // --- overflow: hidden (ADR 0422) ---

  /** The clip an element is drawn in: its clipper's, or undefined (drawn in its canvas's root). */
  private clipOf(el: LaidOutElement, canvas: CanvasEntry): ClipEntry | undefined {
    const clip = el.clipper ? this.clips.get(el.clipper) : undefined;
    return clip?.canvas === canvas ? clip : undefined;
  }

  /**
   * An `overflow: hidden` element's clip: a container at its padding box (rounded as its inner corners are) right
   * above it in the draw order, so its descendants, which the core orders right after it, draw inside it.
   */
  private syncClip(el: LaidOutElement, paint: UIElementPaint, canvas: CanvasEntry, stamp: number): void {
    const box = el.childClip ?? null;
    if (!box) return;
    let clip = this.clips.get(el.comp);
    if (clip && clip.canvas !== canvas) {
      this.removeClip(el.comp, clip);
      clip = undefined;
    }
    if (!clip) {
      const container = new DrawnRectangle(`${el.comp.owner.name}.clip`);
      container.thickness = 0;
      container.clipContent = true;
      container.clipChildren = true;
      container.isHitTestVisible = false;
      placeBox(container);
      clip = { canvas, container, x: 0, y: 0, transform: null, stamp };
      this.clips.set(el.comp, clip);
    }
    clip.stamp = stamp;
    const ctl = clip.container;
    const into = this.clipOf(el, canvas);
    const parent = into?.container ?? canvas.root;
    if (ctl.parent !== parent) {
      ctl.parent?.removeControl(ctl);
      parent.addControl(ctl);
    }
    ctl.isVisible = el.visible;
    // ADR 0422 wave 3: it moves with its clipper (placed before `clip` takes the clipper's transform for its own children).
    this.place(ctl, box.x, box.y, into, el.transform ?? null, el.comp.owner.name);
    clip.x = box.x;
    clip.y = box.y;
    clip.transform = el.transform ?? null;
    if (put(ctl, "w", box.width)) ctl.widthInPixels = box.width;
    if (put(ctl, "h", box.height)) ctl.heightInPixels = box.height;
    if (put(ctl, "z", el.order + 0.5)) ctl.zIndex = el.order + 0.5;
    const radius = paint.clipRadius;
    if (put(ctl, "radius", radius)) ctl.cornerRadius = radius;
  }

  private removeClip(c: Component, clip: ClipEntry): void {
    this.clips.delete(c);
    clip.container.parent?.removeControl(clip.container);
    clip.container.dispose();
  }

  // --- scrollbars (ADR 0427) ---

  /**
   * A scroller's scrollbars: a track and a thumb per axis the core shows one on, drawn where the scroller is drawn
   * (with its transform), over its content (above its clip container) and under whatever is drawn after it.
   */
  private syncBars(el: LaidOutElement, paint: UIElementPaint, canvas: CanvasEntry, stamp: number): void {
    const s = el.scroll;
    let b = this.bars.get(el.comp);
    if (!s || (!s.barX && !s.barY)) {
      if (b) this.removeBars(el.comp, b);
      return;
    }
    if (b && b.canvas !== canvas) {
      this.removeBars(el.comp, b);
      b = undefined;
    }
    if (!b) this.bars.set(el.comp, (b = { canvas, x: null, y: null, stamp }));
    b.stamp = stamp;
    const into = this.clipOf(el, canvas);
    const parent = into?.container ?? canvas.root;
    const thumbColor = paint.scrollbarThumb ?? DEFAULT_THUMB;
    const trackColor = paint.scrollbarTrack ?? DEFAULT_TRACK;
    for (const axis of ["x", "y"] as const) {
      const bar = axis === "x" ? s.barX : s.barY;
      let pair: { track: Rectangle; thumb: Rectangle } | null = b[axis];
      if (!bar) {
        if (pair) {
          for (const r of [pair.track, pair.thumb]) {
            r.parent?.removeControl(r);
            r.dispose();
          }
        }
        b[axis] = null;
        continue;
      }
      if (!pair) {
        const make = (name: string) => {
          const r = new DrawnRectangle(`${el.comp.owner.name}.${name}`);
          r.thickness = 0;
          r.isHitTestVisible = false;
          placeBox(r);
          return r;
        };
        pair = b[axis] = { track: make(`scrollbar-${axis}`), thumb: make(`scrollbar-${axis}-thumb`) };
      }
      const parts: [Rectangle, typeof bar.track, Color, number][] = [
        [pair.track, bar.track, trackColor, 0.6],
        [pair.thumb, bar.thumb, thumbColor, 0.7],
      ];
      for (const [r, rect, color, z] of parts) {
        if (r.parent !== parent) {
          r.parent?.removeControl(r);
          parent.addControl(r);
        }
        r.isVisible = el.visible;
        if (!el.visible) continue;
        this.place(r, rect.x, rect.y, into, el.transform ?? null, el.comp.owner.name);
        if (put(r, "w", rect.width)) r.widthInPixels = rect.width;
        if (put(r, "h", rect.height)) r.heightInPixels = rect.height;
        if (put(r, "z", el.order + z)) r.zIndex = el.order + z;
        const radius = Math.min(rect.width, rect.height) / 2;
        if (put(r, "radius", radius)) r.cornerRadius = radius;
        if (put(r, "bg", colorKey(color))) r.background = color.toCss();
        if (put(r, "alpha", el.opacity)) r.alpha = el.opacity;
        applyFilter(r, el.filter ?? null, canvas.root.scaleX);
      }
    }
  }

  private removeBars(c: Component, b: BarsEntry): void {
    this.bars.delete(c);
    for (const pair of [b.x, b.y]) {
      if (!pair) continue;
      for (const r of [pair.track, pair.thumb]) {
        r.parent?.removeControl(r);
        r.dispose();
      }
    }
  }
}
