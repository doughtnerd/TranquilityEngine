// Internal (ADR 0505, 0527): how one UI element's paint draws onto its Babylon GUI controls — a box's fill, corners,
// border, shadow and background image, a text's runs, outline and shadow, an image, an inline SVG, a video frame, a <canvas>'s drawing (ADR 0667), an
// input field's text, caret and selection, a form element's parts — and the fonts' line spacing. `BabylonUI` (`ui.ts`)
// decides where the controls sit and in what order (canvases, clips, scrollbars, transforms); this module makes an
// element's controls (`create`) and draws its look each frame (`paint`). It loads the textures it draws (images,
// background images, inline images) through the options' `texture`, warning once per problem.
import type { Scene } from "@babylonjs/core/scene.js";
import type { Texture } from "@babylonjs/core/Materials/Textures/texture.js";
import { Control } from "@babylonjs/gui/2D/controls/control.js";
import { Image } from "@babylonjs/gui/2D/controls/image.js";
import { Rectangle } from "@babylonjs/gui/2D/controls/rectangle.js";
import type { TextBlock } from "@babylonjs/gui/2D/controls/textBlock.js";
import type { Component } from "../../core/Component";
import { Color } from "../../core/math";
import { splitSpriteRef } from "../../scene/importSettings";
import type {
  UIAffine,
  UIBackgroundImage,
  UIBoxPaint,
  UIDrawingPaint,
  UIDrawProvider,
  UIElementPaint,
  UIImagePaint,
  UILaidOutElement,
  UISvgPaint,
  UITextPaint,
  UITextRun,
  UIVideoPaint,
} from "../../ui/draw/contract";
import { MediaImage, type Drawable, PaintedRectangle, babylonGradient, linearKey, applyShadow, placeBox, lasts, put, colorKey } from "./uiControls";
import { DrawnImage } from "./uiDrawnControl";
import { DrawingControl } from "./uiCanvasControl";
import { LocalisedTextBlock, SELECTION_COLOR, NO_BOXES } from "./uiTextBlock";
import { svgForRaster } from "../svgRaster";
import { textSize } from "./uiText";
import { onceWarner } from "../../core/onceWarnings";

type LaidOutElement = UILaidOutElement<Component, Component>;

/** A part's `[r, g, b, a]` colour as CSS text (`Color.toCss`'s). */
const rgbaCss = (c: readonly number[]) => new Color(c[0], c[1], c[2], c[3]).toCss();

// TextWrapping is a const enum in Babylon's declarations: use its values.
const WRAP_CLIP = 0;
const WRAP_WORD = 1;

/**
 * What `sync` asks the UI core about input fields: the caret index of the one being typed in, and (ADR 0432) its selection
 * (`[start, end)` in its value).
 */
export interface UIDrawExtra {
  caretOf?(c: Component): number | null;
  selectionOf?(c: Component): readonly [number, number] | null;
}

/** What the painter loads and asks: textures, and the font epoch that line spacings are measured in. */
export interface UIPainterOptions {
  /** Loads a texture asset (`asset:images/logo.png`). Its URL is what the GUI image loads. */
  texture(ref: string): Promise<Texture>;
  fonts: Pick<UIDrawProvider, "fontEpoch">;
}

/** The controls one element is drawn with. */
export interface DrawnElement {
  readonly control: Control;
  /** Input fields: the text inside and the caret. Images: nothing. */
  readonly label: TextBlock | null;
  /** Panels whose `backgroundImage` is a `url()` (ADR 0422 wave 2): the image filling the box, under any children. */
  backdrop: Image | null;
  readonly caret: Rectangle | null;
  /** ADR 0428: a form element's parts, drawn over its box (`syncParts`), made on first need. */
  parts: Rectangle[] | null;
  /** Panels whose border sides differ (ADR 0422): one filled rectangle per side (top, right, bottom, left), made on first need. */
  edges: Rectangle[] | null;
  /** Removed: textures that arrive later aren't applied. */
  dead: boolean;
}

/** Draws elements' paint onto their controls. */
export class BabylonUIPainter {
  private readonly warnOnce = onceWarner({ prefix: "[myco] " });
  private readonly spacings = new Map<string, number>();
  /** ADR 0429: inline images' pictures by texture path, and the text blocks waiting for each to load. */
  private readonly inlineImages = new Map<string, { picture: CanvasImageSource | null; waiting: Set<Control> }>();

  constructor(private readonly scene: Scene, private readonly options: UIPainterOptions) {}

  /** A font arrived: the GUI's cached font heights and the line spacings were measured with the fallback. */
  fontsChanged(): void {
    const sizes = (Control as unknown as { _FontHeightSizes?: Record<string, unknown> })._FontHeightSizes;
    if (sizes) for (const k of Object.keys(sizes)) delete sizes[k];
    this.spacings.clear();
  }

  /** Draws an element's paint this frame. `scale` is its canvas's texture pixels per UI pixel. */
  paint(e: DrawnElement, el: LaidOutElement, paint: UIElementPaint, extra: UIDrawExtra, scale: number): void {
    switch (paint.kind) {
      case "box":
        // ADR 0428: form elements are panels with parts (`syncParts`); a select and a text area have text as a field does.
        if (paint.field) this.syncInput(e, paint, el, extra, scale);
        else this.syncPanel(e, paint, el, scale);
        break;
      case "text":
        this.syncUIText(e, paint, el.text!, scale, el.transform ?? null, el);
        break;
      // ADR 0430: an inline SVG's image and a video's frame; else a texture.
      case "svg":
        this.syncSvg(e, paint, el, scale);
        break;
      case "video":
        this.syncVideo(e, paint);
        break;
      case "image":
        this.syncImage(e, paint, el);
        break;
      case "drawing":
        this.syncDrawing(e, paint);
        break;
    }
    this.syncParts(e, el, scale);
  }

  /** The controls an element is drawn with, by its kind and paint: placed at the origin, not hit-tested, in no parent yet. */
  create(el: LaidOutElement, paint: UIElementPaint): DrawnElement {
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
    } else if (paint.kind === "drawing") {
      const d = new DrawingControl(name);
      d.image = (ref) => this.inlineImageOf(ref, d);
      control = d;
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
    return { control, label, caret, backdrop: null, edges: null, parts: null, dead: false };
  }

  /**
   * ADR 0428: a form element's parts (a checkbox's fill and mark, a slider's track, fill and thumb, a bar's fill, a
   * select's arrow), from the core's `parts`: filled rectangles over its box, made as needed and reused.
   */
  private syncParts(e: DrawnElement, el: LaidOutElement, scale: number): void {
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
      const css = rgbaCss(p.color);
      if (put(r, "color", css)) r.background = css;
      // ADR 0432: part pseudo-elements' borders and shadows.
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

  /** A panel, button or input field's box. `scale` is its canvas's texture pixels per UI pixel. */
  private syncPanel(e: DrawnElement, paint: UIBoxPaint, el: LaidOutElement, scale: number): void {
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
  private setBackgroundImage(e: DrawnElement, r: PaintedRectangle, paint: UIBoxPaint["backgroundImage"], el: LaidOutElement): void {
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
    // Removed, or another image by now: not applied.
    this.loadImage(ref, "UI background image", () => e.dead || e.backdrop !== backdrop || lasts.get(r)?.image !== value, (url) => (backdrop.source = url));
  }

  /**
   * A panel's border (ADR 0422): the Rectangle's own stroke while every side is as wide; unequal sides draw each side
   * as a filled edge rectangle inside the box (top and bottom across it, left and right down it), the stroke off.
   */
  private syncBorder(e: DrawnElement, r: Rectangle, sides: readonly [number, number, number, number], color: Color): void {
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
  private syncUIText(e: DrawnElement, c: UITextPaint, run: UITextRun, scale: number, transform: UIAffine | null, el: LaidOutElement): void {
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

  /** ADR 0667: a `<canvas>`'s drawing: redrawn (its layer alone) only when the element drew again or its pixel size changed. */
  private syncDrawing(e: DrawnElement, c: UIDrawingPaint): void {
    const d = e.control as DrawingControl;
    const resized = put(d, "size", `${c.width}x${c.height}`);
    if (!put(d, "version", c.version) && !resized) return;
    d.commands = c.commands;
    d.pixelWidth = c.width;
    d.pixelHeight = c.height;
    d._markAsDirty();
  }

  private syncImage(e: DrawnElement, c: UIImagePaint, el: LaidOutElement): void {
    const img = e.control as Image;
    const ref = c.image ? splitSpriteRef(c.image).path : "";
    if (put(img, "image", ref)) {
      img.source = null;
      if (ref) {
        // Removed, or showing another image by now: not applied.
        this.loadImage(ref, "UI image", () => e.dead || lasts.get(img)?.image !== ref, (url) => (img.source = url));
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
  private syncSvg(e: DrawnElement, c: UISvgPaint, el: LaidOutElement, scale: number): void {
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
  private syncVideo(e: DrawnElement, c: UIVideoPaint): void {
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
  private syncInput(e: DrawnElement, paint: UIBoxPaint, el: LaidOutElement, extra: UIDrawExtra, scale: number): void {
    this.syncPanel(e, paint, el, scale);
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

  /**
   * Loads the texture `ref` and hands its URL to `use`, unless `stale` says the control has moved on by then. A texture
   * without a URL, or one that fails to load, is warned about once (`what` names it: "UI image").
   */
  private loadImage(ref: string, what: string, stale: () => boolean, use: (url: string) => void): void {
    this.options
      .texture(ref)
      .then((tex) => {
        if (stale()) return;
        if (tex.url) use(tex.url);
        else this.warnOnce(`img|${ref}`, `${what} "${ref}" has no URL to draw`);
      })
      .catch((err) => this.warnOnce(`img|${ref}`, `failed to load ${what} "${ref}": ${(err as Error).message}`));
  }
}
