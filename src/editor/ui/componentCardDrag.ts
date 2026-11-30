// Dragging an Inspector component card by its grip to reorder it (ComponentCard.tsx, ADR 0022): where it would land,
// as the line the cards draw, and the drop. It is the editor's one press-and-drag gesture (`pointerDrag.ts`, ADR
// 0455), so releasing drops while Escape, a cancelled pointer or the window losing focus put the card back.
import { signal } from "@preact/signals";
import { startPointerDrag } from "../pointerDrag";

/** A component on the node: its type and its index among that type's components. */
export interface CardKey {
  readonly type: string;
  readonly index: number;
}

/** Where a reorderable card is on screen, in client pixels. */
export interface CardBox extends CardKey {
  readonly top: number;
  readonly bottom: number;
}

/** Where a dragged card would land: next to the card `type`#`index`, before or after it. */
export interface CardDrop extends CardKey {
  readonly after: boolean;
}

/** The landing place of the card being dragged, or null (no drag, or over the dragged card itself). Every card reads it to draw the line. */
export const componentDrop = signal<CardDrop | null>(null);

/** The card nearest the pointer at `y` (before it in its top half, after it in its bottom half); null when that's the dragged card. */
function dropAt(cards: readonly CardBox[], y: number, self: CardKey): CardDrop | null {
  let best: { card: CardBox; distance: number } | null = null;
  for (const card of cards) {
    const distance = y < card.top ? card.top - y : y > card.bottom ? y - card.bottom : 0;
    if (!best || distance < best.distance) best = { card, distance };
  }
  if (!best || (best.card.type === self.type && best.card.index === self.index)) return null;
  return { type: best.card.type, index: best.card.index, after: y > (best.card.top + best.card.bottom) / 2 };
}

/**
 * Follow a press on `self`'s grip as a reorder drag. `cards` reads where the node's reorderable cards are now (on each
 * move: the panel may scroll); `drop` runs once, on release over a landing place, and never when the drag is cancelled.
 */
export function dragComponentCard(e: PointerEvent, self: CardKey, cards: () => readonly CardBox[], drop: (at: CardDrop) => void): void {
  startPointerDrag(e, {
    move: (m) => {
      componentDrop.value = dropAt(cards(), m.clientY, self);
    },
    end: (how) => {
      const at = componentDrop.peek();
      componentDrop.value = null;
      if (how === "drop" && at) drop(at);
    },
  });
}
