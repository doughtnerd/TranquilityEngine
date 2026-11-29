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
// (`BabylonUI`); `uiControls.ts` holds the GUI controls and how they draw (matrices, filters, backdrops, inline
// text); `uiText.ts` measures text for the core; `uiWorldCanvas.ts` makes world canvases' planes.
import { Matrix } from "@babylonjs/core/Maths/math.vector.js";
import type { Mesh } from "@babylonjs/core/Meshes/mesh.js";
import { CreatePlaneVertexData } from "@babylonjs/core/Meshes/Builders/planeBuilder.js";
import "@babylonjs/core/Layers/layerSceneComponent.js"; // the fullscreen texture's layer
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import type { Scene } from "@babylonjs/core/scene.js";
import { AdvancedDynamicTexture } from "@babylonjs/gui/2D/advancedDynamicTexture.js";
import { Container } from "@babylonjs/gui/2D/controls/container.js";
import { Control } from "@babylonjs/gui/2D/controls/control.js";
import { Image } from "@babylonjs/gui/2D/controls/image.js";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle.js";
import { TextBlock } from "@babylonjs/gui/2D/controls/textBlock.js";
import type { Component } from "../../core/Component";
import { Color } from "../../core/math";
import type { World } from "../../core/World";
import { splitSpriteRef } from "../../scene/importSettings";
import type {
  UIAffine,
  UIBackgroundImage,
  UIBoxPaint,
  UIDrawProvider,
  UIDrawSource,
  UIElementPaint,
  UIImagePaint,
  UILaidOutCanvas,
  UILaidOutElement,
  UISvgPaint,
  UITextPaint,
  UITextRun,
  UIVideoPaint,
} from "../../ui/draw/contract";
import { applyAffine, decompose, invert, multiply } from "../../ui/draw/affine";
import { type Last, DrawnRectangle, DrawnImage, MediaImage, type Drawable, LocalisedTextBlock, SELECTION_COLOR, NO_BOXES, PaintedRectangle, babylonGradient, linearKey, applyShadow, applyFilter, applyBackdrop, placeBox, quiet, lasts, put, colorKey, readableCanvas, svgForRaster, uploadRedrawnPart } from "./uiControls";
import { CANVAS_PREFIX, worldCanvasPlane } from "./uiWorldCanvas";
import { textSize } from "./uiText";

/** The core's laid-out canvases and elements, their components opaque here (keys, and names for controls). */
type LaidOutCanvas = UILaidOutCanvas<Component>;
type LaidOutElement = UILaidOutElement<Component, Component>;

/** World canvases' texture pixels per UI pixel. */
const WORLD_RESOLUTION = 2;

// TextWrapping is a const enum in Babylon's declarations: use its values.
const WRAP_CLIP = 0;
const WRAP_WORD = 1;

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

/**
 * What `sync` asks the UI core about input fields: the caret index of the one being typed in, and (ADR 0432) its selection
 * (`[start, end)` in its value).
 */
export interface UIDrawExtra {
  caretOf?(c: Component): number | null;
  selectionOf?(c: Component): readonly [number, number] | null;
}

/** Where `sync` puts the screen UI: a rectangle of the drawing canvas, in CSS pixels. */
export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface CanvasEntry {
  comp: Component;
  root: Container;
  /** The texture this canvas draws on: the shared screen one, or its own. */
  adt: AdvancedDynamicTexture;
  mesh: Mesh | null;
  last: Last;
  stamp: number;
}

interface ElementEntry {
  comp: Component;
  canvas: CanvasEntry;
  control: Control;
  /** Input fields: the text inside and the caret. Images: nothing. */
  label: TextBlock | null;
  /** Panels whose `backgroundImage` is a `url()` (ADR 0422 wave 2): the image filling the box, under any children. */
  backdrop: Image | null;
  caret: Rectangle | null;
  /** ADR 0428: a form element's parts, drawn over its box (`syncParts`), made on first need. */
  parts: Rectangle[] | null;
  /** Panels whose border sides differ (ADR 0422): one filled rectangle per side (top, right, bottom, left), made on first need. */
  edges: Rectangle[] | null;
  last: Last;
  stamp: number;
  dead: boolean;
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
  private readonly warned = new Set<string>();
  private stamp = 0;
  private disposed = false;
  private readonly offFont: () => void;

  constructor(private readonly scene: Scene, private readonly options: BabylonUIOptions) {
    // A font arrived: the GUI's cached font heights and our line spacings were measured with the fallback.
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
    const sizes = (Control as unknown as { _FontHeightSizes?: Record<string, unknown> })._FontHeightSizes;
    if (sizes) for (const k of Object.keys(sizes)) delete sizes[k];
    this.spacings.clear();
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
    if (!e) {
      e = this.createElement(el, paint, canvas);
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

    switch (paint.kind) {
      case "box":
        // ADR 0428: form elements are panels with parts (`syncParts`); a select and a text area have text as a field does.
        if (paint.field) this.syncInput(e, paint, el, extra);
        else this.syncPanel(e, paint, el, canvas.root.scaleX);
        break;
      case "text":
        this.syncUIText(e, paint, el.text!, canvas.root.scaleX, el.transform ?? null, el);
        break;
      // ADR 0430: an inline SVG's image and a video's frame; else a texture.
      case "svg":
        this.syncSvg(e, paint, el, canvas.root.scaleX);
        break;
      case "video":
        this.syncVideo(e, paint);
        break;
      case "image":
        this.syncImage(e, paint, el);
        break;
    }
    this.syncParts(e, el, canvas.root.scaleX);
  }

  /**
   * ADR 0428: a form element's parts (a checkbox's fill and mark, a slider's track, fill and thumb, a bar's fill, a
   * select's arrow), from the core's `parts`: filled rectangles over its box, made as needed and reused.
   */
  private syncParts(e: ElementEntry, el: LaidOutElement, scale: number): void {
    const parts = el.parts ?? [];
    if (!parts.length && !e.parts?.length) return;
    const host = e.control instanceof Rectangle ? e.control : null;
    if (!host) return;
    const list = (e.parts ??= []);
    while (list.length > parts.length) {
      const r = list.pop()!;
      host.removeControl(r);
      r.dispose();
    }
    // The Rectangle insets its children by its stroke (only while every border side is equal).
    const inset = host.thickness;
    parts.forEach((p, i) => {
      let r = list[i];
      if (!r) {
        r = new Rectangle(`${host.name}.part${i}`);
        r.thickness = 0;
        r.isHitTestVisible = false;
        r.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
        r.verticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
        r.zIndex = 1; // over an input field's text, under nothing it owns
        host.addControl(r);
        list.push(r);
      }
      if (put(r, "x", p.x - inset)) r.leftInPixels = p.x - inset;
      if (put(r, "y", p.y - inset)) r.topInPixels = p.y - inset;
      if (put(r, "w", p.width)) r.widthInPixels = p.width;
      if (put(r, "h", p.height)) r.heightInPixels = p.height;
      if (put(r, "radius", p.radius)) r.cornerRadius = p.radius;
      if (put(r, "rotate", p.rotate)) r.rotation = (p.rotate * Math.PI) / 180;
      const [cr, cg, cb, ca] = p.color;
      const css = `rgba(${Math.round(cr * 255)}, ${Math.round(cg * 255)}, ${Math.round(cb * 255)}, ${ca})`;
      if (put(r, "color", css)) r.background = css;
      // ADR 0432: part pseudo-elements' borders and shadows.
      const rgbaCss = (c: readonly number[]) => `rgba(${Math.round(c[0] * 255)}, ${Math.round(c[1] * 255)}, ${Math.round(c[2] * 255)}, ${c[3]})`;
      const bw = p.border?.width ?? 0;
      if (put(r, "bw", bw)) r.thickness = bw;
      const bc = p.border ? rgbaCss(p.border.color) : "transparent";
      if (put(r, "bc", bc)) r.color = bc;
      const sh = p.shadow;
      if (put(r, "shadow", sh ? `${sh.x},${sh.y},${sh.blur},${sh.color.join(",")}` : "")) {
        r.shadowColor = sh ? rgbaCss(sh.color) : "transparent";
        r.shadowOffsetX = sh ? sh.x * scale : 0;
        r.shadowOffsetY = sh ? sh.y * scale : 0;
        r.shadowBlur = sh ? sh.blur * scale : 0;
      }
    });
  }

  private createElement(el: LaidOutElement, paint: UIElementPaint, canvas: CanvasEntry): ElementEntry {
    const name = el.comp.owner.name;
    let control: Control;
    let label: TextBlock | null = null;
    let caret: Rectangle | null = null;
    if (el.kind === "text") {
      const t = new LocalisedTextBlock(name);
      t.resizeToFit = false;
      t.textVerticalAlignment = Control.VERTICAL_ALIGNMENT_TOP;
      // Layout gives each line 1.2 em, but a font's ascent plus descent can be a little taller (Inter's is),
      // and a text block clips to its box: the last line's descenders were cut off. Text overflows its line
      // box on the web too.
      t.clipContent = false;
      control = t;
    } else if (paint.kind === "svg" || paint.kind === "video") {
      control = new MediaImage(name);
    } else if (el.kind === "image") {
      const image = new DrawnImage(name);
      image.autoScale = false;
      control = image;
    } else {
      const r = new PaintedRectangle(name);
      if (el.kind === "input" || el.kind === "select" || el.kind === "textarea") {
        label = new LocalisedTextBlock(`${name}.text`);
        label.resizeToFit = false;
        label.textHorizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
        label.textVerticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
        label.textWrapping = WRAP_CLIP;
        placeBox(label);
        label.isHitTestVisible = false;
        r.addControl(label);
        caret = new Rectangle(`${name}.caret`);
        caret.thickness = 0;
        caret.widthInPixels = 1;
        caret.verticalAlignment = Control.VERTICAL_ALIGNMENT_CENTER;
        caret.horizontalAlignment = Control.HORIZONTAL_ALIGNMENT_LEFT;
        caret.isHitTestVisible = false;
        caret.isVisible = false;
        r.addControl(caret);
      }
      control = r;
    }
    placeBox(control);
    control.isHitTestVisible = false;
    canvas.root.addControl(control);
    return { comp: el.comp, canvas, control, label, caret, backdrop: null, edges: null, parts: null, last: {}, stamp: 0, dead: false };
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

  /** A panel, button or input field's box. `scale` is its canvas's texture pixels per UI pixel. */
  private syncPanel(e: ElementEntry, paint: UIBoxPaint, el: LaidOutElement, scale: number): void {
    const r = e.control as PaintedRectangle;
    // Hover, press and focus colours (ADR 0340, 0428) are in the paint already.
    const background = paint.background;
    const bk = background ? colorKey(background) : -1;
    if (put(r, "bg", bk)) r.background = background ? background.toCss() : "";
    // ADR 0422 wave 2: each corner's radius. Babylon's corners, by how Rectangle draws them:
    // X top-left, Y top-right, Z bottom-right, W bottom-left (its declarations' comments swap Z and W).
    const [tl, tr, br, bl] = paint.radii;
    if (put(r, "radius", `${tl}|${tr}|${br}|${bl}`)) {
      r.cornerRadiusX = tl;
      r.cornerRadiusY = tr;
      r.cornerRadiusZ = br;
      r.cornerRadiusW = bl;
    }
    this.syncBorder(e, r, paint.borderEdges, paint.borderColor);
    // The shadow is the background's (Babylon's Rectangle casts it from its fill). Canvas2D shadows ignore the
    // context's transform, so they're scaled here, as the canvas's scale scales everything else.
    const { color: shadow, x: sx, y: sy, blur: sb } = paint.shadow;
    const lin = linearKey(el.transform ?? null);
    if (put(r, "shadow", shadow ? `${colorKey(shadow)}|${sx}|${sy}|${sb}|${scale}|${lin}` : "none")) {
      const reach = applyShadow(r, shadow, sx, sy, sb, scale, el.transform ?? null);
      r.overflow = Math.max(r.shadowReach, reach); // clears the old shadow too when it shrinks or moves
      r.shadowReach = reach;
    }
    if (put(r, "image", paint.backgroundImage.value)) this.setBackgroundImage(e, r, paint.backgroundImage, el);
    if (e.backdrop) {
      const inset = r.thickness; // the Rectangle insets its children by its thickness (0 while the sides differ)
      const w = Math.max(0, el.width - 2 * inset);
      const h = Math.max(0, el.height - 2 * inset);
      if (put(e.backdrop, "w", w)) e.backdrop.widthInPixels = w;
      if (put(e.backdrop, "h", h)) e.backdrop.heightInPixels = h;
    }
  }

  /** A panel's `backgroundImage` (ADR 0422 wave 2): a gradient fill, a texture under its children, or neither. */
  private setBackgroundImage(e: ElementEntry, r: PaintedRectangle, paint: UIBoxPaint["backgroundImage"], el: LaidOutElement): void {
    const value = paint.value;
    if (!paint.image) this.warnOnce(`bgimg|${value}`, `UI backgroundImage "${value}" ${paint.problem}`);
    const image: UIBackgroundImage = paint.image ?? { kind: "none" };
    r.paint = image.kind === "linear-gradient" || image.kind === "radial-gradient" ? image : null;
    // In the element's box for now; drawing puts it in the box it's drawn in.
    r.backgroundGradient = r.paint ? babylonGradient(r.paint, { left: el.x, top: el.y, width: el.width, height: el.height }) : null;
    if (image.kind !== "url") {
      if (e.backdrop) {
        r.removeControl(e.backdrop);
        e.backdrop.dispose();
        e.backdrop = null;
      }
      return;
    }
    let img = e.backdrop;
    if (!img) {
      img = new Image(`${r.name}.background`);
      img.autoScale = false;
      img.stretch = Image.STRETCH_FILL;
      img.isHitTestVisible = false;
      img.zIndex = -1; // under an input field's text and caret
      placeBox(img);
      r.addControl(img);
      e.backdrop = img;
    }
    img.source = null;
    const ref = splitSpriteRef(image.path.startsWith("asset:") ? image.path : `asset:${image.path}`).path;
    const backdrop = img;
    this.options
      .texture(ref)
      .then((tex) => {
        if (e.dead || e.backdrop !== backdrop || lasts.get(r)?.image !== value) return; // removed, or another image by now
        if (tex.url) backdrop.source = tex.url;
        else this.warnOnce(`img|${ref}`, `UI background image "${ref}" has no URL to draw`);
      })
      .catch((err) => this.warnOnce(`img|${ref}`, `failed to load UI background image "${ref}": ${(err as Error).message}`));
  }

  /**
   * A panel's border (ADR 0422): the Rectangle's own stroke while every side is as wide; unequal sides draw each side
   * as a filled edge rectangle inside the box (top and bottom across it, left and right down it), the stroke off.
   */
  private syncBorder(e: ElementEntry, r: Rectangle, sides: readonly [number, number, number, number], color: Color): void {
    const [top, right, bottom, left] = sides;
    const even = top === right && top === bottom && top === left;
    const thickness = even ? top : 0;
    if (put(r, "border", thickness)) r.thickness = thickness;
    const ck = colorKey(color);
    if (put(r, "color", ck)) r.color = color.toCss();
    if (even && !e.edges) return;
    e.edges ??= [0, 1, 2, 3].map((i) => {
      const edge = new Rectangle(`${r.name}.edge${i}`);
      edge.thickness = 0;
      edge.isHitTestVisible = false;
      edge.horizontalAlignment = i === 1 ? Control.HORIZONTAL_ALIGNMENT_RIGHT : Control.HORIZONTAL_ALIGNMENT_LEFT;
      edge.verticalAlignment = i === 2 ? Control.VERTICAL_ALIGNMENT_BOTTOM : Control.VERTICAL_ALIGNMENT_TOP;
      if (i === 0 || i === 2) edge.width = "100%";
      else edge.height = "100%";
      r.addControl(edge);
      return edge;
    });
    e.edges.forEach((edge, i) => {
      const w = even ? 0 : sides[i];
      edge.isVisible = w > 0;
      if (put(edge, "w", w)) {
        if (i === 0 || i === 2) edge.heightInPixels = w;
        else edge.widthInPixels = w;
      }
      if (put(edge, "color", ck)) edge.background = color.toCss();
    });
  }

  /**
   * A UIText: the core's text run (exactly what it measured), with the component's colour, outline and alignment.
   * `scale` is its canvas's texture pixels per UI pixel.
   */
  private syncUIText(e: ElementEntry, c: UITextPaint, run: UITextRun, scale: number, transform: UIAffine | null, el: LaidOutElement): void {
    const t = e.control as LocalisedTextBlock;
    // ADR 0429: runs are drawn from the core's layout (the block's own text stays empty); the box's background under them.
    this.syncInline(t, c, el);
    const shown = el.inline ? "" : run.text;
    if (put(t, "text", shown)) t.text = shown;
    this.setFont(t, run);
    const ck = colorKey(c.color);
    if (put(t, "color", ck)) t.color = c.color.toCss();
    // ADR 0421: in UI pixels like the font size, so the canvas's scale scales it too. Stroked twice as wide, centred on
    // the glyph edge: `textOutlineWidth` shows outside it.
    const outline = c.outlineColor && c.outlineWidth > 0 ? c.outlineWidth : 0;
    if (put(t, "outline", `${outline}|${outline ? colorKey(c.outlineColor!) : -1}`)) {
      t.outlineWidth = outline * 2;
      if (outline) t.outlineColor = c.outlineColor!.toCss();
    }
    // ADR 0422 wave 2: one shadow under the glyphs, scaled by the canvas like a panel's.
    const { color: shadow, x: sx, y: sy, blur: sb } = c.shadow;
    if (put(t, "shadow", shadow ? `${colorKey(shadow)}|${sx}|${sy}|${sb}|${scale}|${linearKey(transform)}` : "none")) {
      const reach = applyShadow(t, shadow, sx, sy, sb, scale, transform);
      t.shadowOverflow = Math.max(t.shadowReach, reach); // clears the old shadow too when it shrinks or moves
      t.shadowReach = reach;
    }
    // Kept while the text changes or empties, so the redraw that clears it covers the outline too (see `overflow`).
    t.overflow = Math.max(outline ? Math.ceil(outline * scale) + 1 : 0, t.shadowOverflow);
    // `start`/`end` already resolved for the language's direction (ADR 0356 §5); justify draws from the left, as before.
    const align = run.align === "center" ? Control.HORIZONTAL_ALIGNMENT_CENTER : run.align === "right" ? Control.HORIZONTAL_ALIGNMENT_RIGHT : Control.HORIZONTAL_ALIGNMENT_LEFT;
    if (put(t, "align", align)) t.textHorizontalAlignment = align;
    if (put(t, "dir", run.direction)) t.direction = run.direction;
    if (put(t, "wrap", run.wrap)) {
      t.textWrapping = run.wrap === "none" ? WRAP_CLIP : WRAP_WORD;
      // The block wraps with `lineBreak.ts`, as `textSize` measured: anywhere, or at spaces and between CJK characters.
      t.breakMode = run.wrap === "anywhere" ? "anywhere" : "normal";
    }
  }

  /** ADR 0429: a text's box background and inline runs, redrawn when the core's layout, runs or editing state change. */
  private syncInline(t: LocalisedTextBlock, c: UITextPaint, el: LaidOutElement): void {
    const bg = c.background && c.background.a > 0 ? c.background.toCss() : null;
    if (put(t, "boxBackground", bg)) {
      t.boxBackground = bg;
      t._markAsDirty();
    }
    // ADR 0432: its own border and rounded corners.
    const widths = c.borderEdges;
    const border = widths.some((w) => w > 0) && c.borderColor && c.borderColor.a > 0 ? { widths, color: c.borderColor.toCss() } : null;
    if (put(t, "boxBorder", border ? `${widths.join(",")}|${border.color}|${c.borderRadius}` : `-|${c.borderRadius}`)) {
      t.boxBorder = border;
      t.boxRadius = Math.max(0, c.borderRadius || 0);
      t._markAsDirty();
    }
    // ADR 0432: `::selection`'s colours for an editable text's selection.
    const fill = c.selectionBackground ? c.selectionBackground.toCss() : SELECTION_COLOR;
    const text = c.selectionColor ? c.selectionColor.toCss() : null;
    if (put(t, "selection", `${fill}|${text}`)) {
      t.selectionFill = fill;
      t.selectionText = text;
      t._markAsDirty();
    }
    const layout = el.inline ?? null, runs = el.text?.runs ?? null, editing = el.editing ?? null;
    const boxes = el.text?.boxes ?? NO_BOXES;
    const changed = put(t, "inline", layout);
    if (put(t, "runs", runs) || put(t, "editing", editing) || put(t, "boxes", boxes) || changed) {
      t.inline = layout && runs ? { layout, runs, boxes, editing } : null;
      t.inlineImage = (src) => this.inlineImageOf(src, t);
      t._markAsDirty();
    }
  }

  /** ADR 0429: inline images' pictures by texture path, and the text blocks waiting for each to load. */
  private readonly inlineImages = new Map<string, { picture: CanvasImageSource | null; waiting: Set<Control> }>();

  /** ADR 0429: an inline image's picture, loading it the first time (the text is drawn again once it's there). */
  private inlineImageOf(src: string, t: Control): CanvasImageSource | null {
    const ref = src ? splitSpriteRef(src).path : "";
    if (!ref) return null;
    let entry = this.inlineImages.get(ref);
    if (!entry) {
      entry = { picture: null, waiting: new Set() };
      this.inlineImages.set(ref, entry);
      const e = entry;
      this.options
        .texture(ref)
        .then((tex) => {
          const url = tex.url;
          if (!url || typeof globalThis.Image !== "function") return;
          const img = new globalThis.Image();
          img.onload = () => {
            e.picture = img;
            for (const w of e.waiting) w._markAsDirty();
            e.waiting.clear();
          };
          img.src = url;
        })
        .catch((err) => this.warnOnce(`inline-img|${ref}`, `failed to load inline image "${ref}": ${(err as Error).message}`));
    }
    if (!entry.picture) entry.waiting.add(t);
    return entry.picture;
  }

  private syncImage(e: ElementEntry, c: UIImagePaint, el: LaidOutElement): void {
    const img = e.control as Image;
    const ref = c.image ? splitSpriteRef(c.image).path : "";
    if (put(img, "image", ref)) {
      img.source = null;
      if (ref) {
        this.options
          .texture(ref)
          .then((tex) => {
            if (e.dead || lasts.get(img)?.image !== ref) return; // removed, or showing another image by now
            const url = tex.url;
            if (url) img.source = url;
            else this.warnOnce(`img|${ref}`, `UI image "${ref}" has no URL to draw`);
          })
          .catch((err) => this.warnOnce(`img|${ref}`, `failed to load UI image "${ref}": ${(err as Error).message}`));
      }
    }
    if (put(img, "fit", c.fit)) {
      img.stretch = c.fit === "contain" ? Image.STRETCH_UNIFORM : Image.STRETCH_FILL;
    }
    // cover: fill the box and crop the source to its aspect ratio.
    const iw = img.imageWidth;
    const ih = img.imageHeight;
    const crop = c.fit === "cover" && iw > 0 && ih > 0 && el.width > 0 && el.height > 0 ? `${iw}x${ih}|${el.width}x${el.height}` : c.fit === "cover" ? "pending" : "none";
    if (put(img, "cropKey", crop)) {
      if (crop === "none" || crop === "pending") {
        if (img.sourceWidth !== 0 || img.sourceLeft !== 0) {
          img.sourceLeft = img.sourceTop = img.sourceWidth = img.sourceHeight = 0;
        }
      } else {
        const boxAspect = el.width / el.height;
        const srcAspect = iw / ih;
        const sw = srcAspect > boxAspect ? ih * boxAspect : iw;
        const sh = srcAspect > boxAspect ? ih : iw / boxAspect;
        img.sourceLeft = (iw - sw) / 2;
        img.sourceTop = (ih - sh) / 2;
        img.sourceWidth = sw;
        img.sourceHeight = sh;
      }
    }
  }

  /**
   * ADR 0430: an inline SVG, rasterised as an SVG image at its box's size in texture pixels, again only when its text,
   * colour or size changed. The image it had stays drawn until the new one has loaded.
   */
  private syncSvg(e: ElementEntry, c: UISvgPaint, el: LaidOutElement, scale: number): void {
    const img = e.control as MediaImage;
    if (put(img, "fit", c.fit)) img.fit = c.fit;
    const w = Math.max(1, Math.round(el.width * scale)), h = Math.max(1, Math.round(el.height * scale));
    const color = c.color.toCss();
    const key = c.markup ? `${w}x${h}|${color}|${c.markup}` : "";
    if (!put(img, "svg", key)) return;
    if (!key) {
      img.source = null;
      img._markAsDirty();
      return;
    }
    const ImageCtor = (globalThis as { Image?: new () => HTMLImageElement }).Image;
    if (!ImageCtor) return; // no DOM to rasterise in (Node)
    const picture = new ImageCtor();
    picture.onload = () => {
      if (e.dead || lasts.get(img)?.svg !== key) return; // removed, or changed again since
      img.source = picture;
      img.sourceWidth = picture.naturalWidth || w;
      img.sourceHeight = picture.naturalHeight || h;
      img._markAsDirty();
    };
    const name = el.comp.owner.name;
    picture.onerror = () => this.warnOnce(`svg|${name}`, `inline SVG "${name}" couldn't be drawn: its SVG isn't valid`);
    picture.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgForRaster(c.markup, color, w, h))}`;
  }

  /** ADR 0430: a video's current frame, redrawn each frame while it plays (and when it seeks while paused). */
  private syncVideo(e: ElementEntry, c: UIVideoPaint): void {
    const img = e.control as MediaImage;
    if (put(img, "fit", c.fit)) img.fit = c.fit;
    const m = c.media;
    const ready = !!m && (m.readyState ?? 4) >= 2 && (m.videoWidth ?? 0) > 0;
    const src = ready ? (m as unknown as Drawable) : null;
    if (img.source !== src) {
      img.source = src;
      img._markAsDirty();
    }
    if (!m || !ready) return;
    img.sourceWidth = m.videoWidth ?? 0;
    img.sourceHeight = m.videoHeight ?? 0;
    // A new frame while it plays; one frame for a seek or a size change while paused.
    if (put(img, "frame", m.paused ? `${m.currentTime}|${img.sourceWidth}x${img.sourceHeight}` : NaN) || !m.paused) img._markAsDirty();
  }

  /**
   * An input field's box, text and caret. ADR 0428: a select's too (its chosen option's label, no caret), and a text
   * area's: its lines from the top, wrapped, moved up by its scroll, the caret on the line it's in (soft wraps aside).
   */
  private syncInput(e: ElementEntry, paint: UIBoxPaint, el: LaidOutElement, extra: UIDrawExtra): void {
    this.syncPanel(e, paint, el, e.canvas.root.scaleX);
    const c = paint.field!;
    const label = e.label!;
    const caret = e.caret!;
    // Insets per side (ADR 0422). The Rectangle insets its children by its stroke, which it has only while the border's sides are equal.
    const [bt, br, bb, bl] = paint.borderEdges;
    const stroke = bt === br && bt === bb && bt === bl ? bt : 0;
    const [pt, pr, , pl] = c.padding;
    const area = c.area;
    if (put(label, "area", !!area)) {
      label.textVerticalAlignment = area ? Control.VERTICAL_ALIGNMENT_TOP : Control.VERTICAL_ALIGNMENT_CENTER;
      caret.verticalAlignment = area ? Control.VERTICAL_ALIGNMENT_TOP : Control.VERTICAL_ALIGNMENT_CENTER;
    }
    const start = bl - stroke + pl; // the text's left edge inside the Rectangle's children
    const run = el.text!; // the value, or the placeholder while it's empty, as the core measured it
    if (put(label, "text", run.text)) label.text = run.text;
    this.setFont(label, run);
    // From the language's start edge, in its direction (ADR 0356 §5).
    const rtl = run.direction === "rtl";
    if (put(label, "dir", run.direction)) {
      (label as LocalisedTextBlock).direction = run.direction;
      label.textHorizontalAlignment = rtl ? Control.HORIZONTAL_ALIGNMENT_RIGHT : Control.HORIZONTAL_ALIGNMENT_LEFT;
    }
    const field = c.input;
    const color = !field || field.hasValue ? c.color : field.placeholderColor;
    if (put(label, "color", colorKey(color))) label.color = color.toCss();
    // ADR 0432: `::placeholder`'s `font-style` slants the placeholder.
    const slant = field && !field.hasValue && field.placeholderItalic ? "italic" : "";
    if (put(label, "slant", slant)) label.fontStyle = slant;
    if (put(label, "wrap", run.wrap)) label.textWrapping = run.wrap === "none" ? WRAP_CLIP : WRAP_WORD;
    // A text area's lines start below its top padding, moved up by its scroll; it clips them (a Rectangle clips its children).
    const scrollY = el.scroll?.y ?? 0;
    const top = area ? bt - stroke + pt - scrollY : bt - stroke;
    if (put(label, "left", start)) label.leftInPixels = start;
    if (put(label, "top", top)) label.topInPixels = top;
    const lw = Math.max(0, el.width - bl - br - pl - pr);
    if (put(label, "w", lw)) label.widthInPixels = lw;
    const lh = area ? Math.max(0, el.scroll?.scrollHeight ?? el.height) : Math.max(0, el.height - bt - bb);
    if (put(label, "h", lh)) label.heightInPixels = lh;

    this.syncFieldSelection(label as LocalisedTextBlock, field, run, field?.typing ? (extra.selectionOf?.(el.comp) ?? null) : null, { area: !!area, rtl, lw });
    const index = field?.typing ? (extra.caretOf?.(el.comp) ?? null) : null;
    if (!field || index === null) {
      caret.isVisible = false;
      return;
    }
    // A text area's caret: on the line (by line breaks) its index is in, from that line's start.
    const before = field.hasValue ? run.text.slice(0, Math.max(0, index)) : "";
    const lineIndex = area ? before.split("\n").length - 1 : 0;
    const prefix = area ? before.slice(before.lastIndexOf("\n") + 1) : before;
    const pw = prefix ? textSize(prefix, run.fontSize, run.fontWeight, run.fontFamily, run.lineHeight).width : 0; // exact, unlike layout's roomier measure
    caret.isVisible = true;
    const ch = run.fontSize * run.lineHeight;
    // Right to left: the text ends at the right edge, so the caret sits that far in from it. Approximate for text that
    // mixes directions (a known limit, ADR 0356 §5).
    const full = rtl && field.hasValue && !area ? textSize(run.text, run.fontSize, run.fontWeight, run.fontFamily, run.lineHeight).width : 0;
    const x = rtl ? start + Math.max(lw, full) - pw : start + pw;
    if (put(caret, "left", x)) caret.leftInPixels = x;
    const caretTop = area ? top + lineIndex * ch : (bt - bb) / 2; // a field's is centred on the text, not the box
    if (put(caret, "top", caretTop)) caret.topInPixels = caretTop;

    if (put(caret, "h", ch)) caret.heightInPixels = ch;
    if (put(caret, "color", colorKey(c.color))) caret.background = c.color.toCss();
  }

  /**
   * ADR 0432: an input field's selection while typing (`[start, end)` in its value), as rectangles in its text block's
   * frame: per line by line breaks in a text area (soft wraps aside, as the caret), measured as the caret is; with
   * `::selection`'s colours (the default highlight, the glyphs' own colour). Marks the block dirty when it changed.
   */
  private syncFieldSelection(label: LocalisedTextBlock, field: NonNullable<UIBoxPaint["field"]>["input"], run: UITextRun, sel: readonly [number, number] | null, g: { area: boolean; rtl: boolean; lw: number }): void {
    const rects: { x: number; y: number; width: number; height: number }[] = [];
    if (field && sel && sel[1] > sel[0] && field.hasValue) {
      const ch = run.fontSize * run.lineHeight;
      const width = (s: string) => (s ? textSize(s, run.fontSize, run.fontWeight, run.fontFamily, run.lineHeight).width : 0);
      const lines = g.area ? run.text.split("\n") : [run.text];
      const height = label.heightInPixels;
      let offset = 0;
      lines.forEach((line, i) => {
        const a = Math.max(sel[0], offset) - offset, b = Math.min(sel[1], offset + line.length) - offset;
        if (b > a) {
          const wa = width(line.slice(0, a)), wb = width(line.slice(0, b));
          const end = g.rtl && !g.area ? Math.max(g.lw, width(line)) : 0;
          const xa = g.rtl && !g.area ? end - wa : wa, xb = g.rtl && !g.area ? end - wb : wb;
          rects.push({ x: Math.min(xa, xb), y: g.area ? i * ch : (height - ch) / 2, width: Math.abs(xb - xa), height: ch });
        }
        offset += line.length + 1;
      });
    }
    const fill = field?.selectionBackground ? field.selectionBackground.toCss() : SELECTION_COLOR;
    const text = field?.selectionColor ? field.selectionColor.toCss() : null;
    const key = `${rects.map((r) => `${r.x},${r.y},${r.width},${r.height}`).join("|")}|${fill}|${text}`;
    if (!put(label, "selection", key)) return;
    label.fieldSelection = rects.length ? rects : null;
    label.selectionFill = fill;
    label.selectionText = text;
    label._markAsDirty();
  }

  /** Font properties of a TextBlock; line spacing makes the line height `lineHeight` times the size. */
  private setFont(t: TextBlock, run: { readonly fontSize: number; readonly fontWeight: string; readonly fontFamily: string; readonly lineHeight: number }): void {
    const { fontSize: size, fontWeight: weight, fontFamily: family, lineHeight } = run;
    if (put(t, "size", size)) t.fontSize = size;
    if (put(t, "weight", weight)) t.fontWeight = weight;
    if (put(t, "family", family)) t.fontFamily = family;
    const key = `${weight}|${size}|${family}|${lineHeight}|${this.options.fonts.fontEpoch()}`;
    if (put(t, "spacing", key)) t.lineSpacing = this.lineSpacing(`${weight} ${size}px ${family}`, size, lineHeight);
  }

  private readonly spacings = new Map<string, number>();

  /** Pixels between lines that turn the GUI's font height into `lineHeight * size`. */
  private lineSpacing(font: string, size: number, lineHeight: number): number {
    const key = `${font}|${lineHeight}`;
    let s = this.spacings.get(key);
    if (s === undefined) {
      try {
        s = lineHeight * size - Control._GetFontOffset(font, this.scene.getEngine()).height;
      } catch {
        s = 0; // no DOM to measure the font in (Node)
      }
      this.spacings.set(key, s);
    }
    return s;
  }

  private warnOnce(key: string, message: string): void {
    if (this.warned.has(key)) return;
    this.warned.add(key);
    console.warn(`[myco] ${message}`);
  }
}
