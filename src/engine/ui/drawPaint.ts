/**
 * What a laid-out element looks like this frame (ADR 0505): its component's paint fields resolved into the draw
 * contract's `UIElementPaint`, so a drawing backend reads no component. Hover, press and navigation focus (ADR 0340,
 * 0428) are applied here; `backgroundImage` text is parsed here, once per value per component.
 */
import { UIButton, UIInputField, UIPanel, UISvg, UITextArea, UIVideo, isFocusableUI, type UICanvasElement, type UIComponentType, type UIImage, type UISelect, type UIText } from "./components";
import { parseBackgroundImage } from "./document/paintValues";
import type { UIBackgroundImagePaint, UIBoxPaint, UICornerRadii, UIElementPaint, UIFieldPaint, UIShadowPaint } from "./draw/contract";
import { uiInteractions } from "./interactions";
import { uiBorderEdges, uiEdges } from "./layout";
import type { UILaidOutElement } from "./uiCoreTypes";

const NO_RADII: UICornerRadii = [0, 0, 0, 0];

/** The last `backgroundImage` parsed per component (a value changes rarely; a frame reads it every time). */
const parsedImages = new WeakMap<UIComponentType, UIBackgroundImagePaint>();

function backgroundImageOf(c: UIPanel): UIBackgroundImagePaint {
  const value = c.backgroundImage;
  const last = parsedImages.get(c);
  if (last && last.value === value) return last;
  const parsed = parseBackgroundImage(value);
  const paint: UIBackgroundImagePaint = parsed.ok ? { value, image: parsed.value, problem: null } : { value, image: null, problem: parsed.problem };
  parsedImages.set(c, paint);
  return paint;
}

/** A panel's corners: each corner's own radius, or (at -1) `borderRadius`. */
function radiiOf(p: UIPanel): UICornerRadii {
  const corner = (v: number) => (v >= 0 ? v : p.borderRadius);
  return [corner(p.borderTopLeftRadius), corner(p.borderTopRightRadius), corner(p.borderBottomRightRadius), corner(p.borderBottomLeftRadius)];
}

/** What every element has: rounded clip and backdrop corners (panels only), and its scrollbars' colours. */
function commonOf(c: UIComponentType): { radii: UICornerRadii; clipRadius: number; scrollbarThumb: UIPanel["scrollbarThumbColor"]; scrollbarTrack: UIPanel["scrollbarTrackColor"] } {
  const panel = c instanceof UIPanel ? c : null;
  const s = c as { scrollbarThumbColor?: UIPanel["scrollbarThumbColor"]; scrollbarTrackColor?: UIPanel["scrollbarTrackColor"] };
  return {
    radii: panel ? radiiOf(panel) : NO_RADII,
    clipRadius: panel ? Math.max(0, panel.borderRadius - Math.max(...uiBorderEdges(panel))) : 0,
    scrollbarThumb: s.scrollbarThumbColor ?? null,
    scrollbarTrack: s.scrollbarTrackColor ?? null,
  };
}

/** A panel, button or form control's box. Focus colours (ADR 0340) show while the last UI input was navigation. */
function boxOf(c: UIPanel, field: UIFieldPaint | null): UIBoxPaint {
  let background = c.backgroundColor;
  let borderColor = c.borderColor;
  // ADR 0428: every control shows focus, a button (and an option) by its fill, the others by their border.
  const showsFocus = isFocusableUI(c) && uiInteractions(c._world).showsFocus(c);
  if (c instanceof UIButton && c.interactable) {
    // Pressed needs hovered too (a press dragged off the button shows it unpressed).
    if (c.pressed && c.hovered) background = c.pressedColor;
    else if (c.hovered) background = c.hoverColor;
    else if (showsFocus) background = c.focusColor;
  } else if (!(c instanceof UIButton) && isFocusableUI(c) && showsFocus) borderColor = c.focusColor;
  const shadow: UIShadowPaint = { color: c.boxShadowColor, x: c.boxShadowOffsetX, y: c.boxShadowOffsetY, blur: c.boxShadowBlur };
  return { kind: "box", ...commonOf(c), background, borderColor, borderEdges: uiBorderEdges(c), shadow, backgroundImage: backgroundImageOf(c), field };
}

/** An input field's, a select's or a text area's text. */
function fieldOf(c: UIInputField | UISelect): UIFieldPaint {
  const field = c instanceof UIInputField ? c : null;
  return {
    color: c.color,
    padding: uiEdges(c.padding, c.paddingTop, c.paddingRight, c.paddingBottom, c.paddingLeft),
    area: c instanceof UITextArea,
    input: field
      ? {
          hasValue: !!field.value,
          placeholderColor: field.placeholderColor,
          placeholderItalic: field.placeholderFontStyle !== "normal",
          typing: field.typing,
          selectionColor: field.selectionColor,
          selectionBackground: field.selectionBackgroundColor,
        }
      : null,
  };
}

function textOf(c: UIText): UIElementPaint {
  return {
    kind: "text",
    ...commonOf(c),
    color: c.color,
    outlineColor: c.textOutlineColor,
    outlineWidth: c.textOutlineWidth,
    shadow: { color: c.textShadowColor, x: c.textShadowOffsetX, y: c.textShadowOffsetY, blur: c.textShadowBlur },
    background: c.backgroundColor,
    borderColor: c.borderColor,
    borderEdges: uiBorderEdges(c),
    borderRadius: c.borderRadius,
    selectionColor: c.selectionColor,
    selectionBackground: c.selectionBackgroundColor,
  };
}

/** What `el` looks like now. */
export function paintOf(el: UILaidOutElement): UIElementPaint {
  const c = el.comp;
  switch (el.kind) {
    case "text":
      return textOf(c as UIText);
    case "image":
      // ADR 0430: an inline SVG's image and a video's frame; else a texture.
      if (c instanceof UISvg) return { kind: "svg", ...commonOf(c), markup: c.markup, color: c.color, fit: c.fit };
      if (c instanceof UIVideo) return { kind: "video", ...commonOf(c), media: c.media, fit: c.fit };
      return { kind: "image", ...commonOf(c), image: (c as UIImage).image, fit: (c as UIImage).fit };
    case "drawing": {
      // ADR 0667: a <canvas>'s recorded drawing, in its own pixels.
      const d = c as UICanvasElement;
      const drawing = d.drawing;
      return { kind: "drawing", ...commonOf(c), commands: drawing.commands, version: drawing.version, width: d.pixelWidth, height: d.pixelHeight };
    }
    case "input":
    case "select":
    case "textarea":
      return boxOf(c as UIPanel, fieldOf(c as UIInputField | UISelect));
    default:
      // Panels, buttons and the other form elements (ADR 0428), which are panels with parts.
      return boxOf(c as UIPanel, null);
  }
}
