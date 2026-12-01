# 0653. A nested screen canvas is navigated with its outer canvas and is inside its trap

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0340, 0337, 0423, 0427

## Context

ADR 0340 made each `UICanvas` its own focus-navigation space and let a modal canvas trap focus. The UI core lays a canvas nested in another out as a root of its own. Every `UIView` makes a canvas under its node, so a Svelte view under a game's canvas, the control mapper's view included (ADR 0423 wave B), is a nested canvas. That led to two bugs:

- Under a modal game canvas with a button of its own (a Back button), the trap was the game's canvas alone. Focus on the mapper's cells was outside the trap and was pulled back to Back every frame, and a press on a cell didn't take focus. The mapper's `modal` field tells games to set that canvas's `modal`, which locked players out of the mapper.
- The arrows and Tab never moved between a game canvas's buttons and a nested view's, so a d-pad player on Back couldn't reach the mapper.

## Decision

A screen canvas nested in a screen canvas is navigated together with it (`engine/ui/navigation.ts`, its `Layout`):

- **Navigation space:** a canvas's space is its outermost screen canvas, reached through screen canvases only. A world canvas is its own space, and so is a screen canvas inside one. `navigate`, `next` and `previous` move among the space's focusable elements. Tab order lists an outer canvas's elements before those of canvases nested in it, each canvas in tree order. The spatial search compares boxes in CSS pixels (each canvas's `scale`), so nested canvases with other scales line up.
- **Trap:** a modal canvas traps focus in itself and the canvases nested in it. It counts as having a focusable element when one of those canvases has one, and its initial element is its `firstSelected`, else the first in that order. A pointer press inside the trap takes focus.
- **Initial focus** (`autoFocus`) works the same way: a canvas with no focusable element of its own focuses the first one nested in it.

`cancel` is still recorded on the focused element's own canvas (ADR 0340 already passes a nested view's cancel up to a UI document).

## Alternatives considered

- **Have the mapper skip a canvas of its own under a game canvas.** `UIView` always makes its canvas, and the problem affects every view under a canvas, not only the mapper.
- **Fix only the trap.** That makes `modal` work, but a player on the game canvas's buttons still couldn't reach a nested view by d-pad.

## Consequences

**Positive**
- `modal` on a game canvas holds the views under it. The control mapper works under a modal menu that has buttons of its own.
- Views under one canvas form one menu for the arrows and Tab.

**Negative / costs**
- Behaviour change: elements of nested screen canvases that a game kept as separate navigation islands now reach each other. To keep a nested view apart, give it a canvas that isn't nested.
- `Layout` walks each canvas's ancestors once per frame (cached per canvas).

## Deprecates

Nothing.

## As built

- `Layout.list(canvas)` returns the space's elements, limited to the trap while focus is inside it. `allows(canvas)` is the trap check that navigation and `pointerFocus` share, and `boxOf(e)` gives the search an element's box in CSS pixels.
- Tests: `uiNavigation.test.ts` ("treats a canvas nested in another as part of it…") and `uiControlMapper.test.ts` ("works under a modal game canvas with buttons of its own…").
- The same wave fixed the control mapper and rebinding without a design change. The mapper's rows and settings now scroll (`overflow-y: auto`, with the panel's `max-height: 100%`) when they don't fit, so navigation scrolls the focused row into view (ADR 0427). Its steppers never move a value the wrong way when it lies outside the stepper's range. Its status line is worked out when shown, so it follows changes to `text` and `actionLabels`. Rebinding a composite part, or a chord's modifier, onto a control another part of the same mapping reads reports that mapping as a conflict.
