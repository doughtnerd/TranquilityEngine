# 0756. Held controls wait for release when a mapping gains them

- **Status:** Proposed (built, awaiting acceptance)
- **Date:** 2026-12-15
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0336, 0337, 0340, 0549, 0668

## Context

`performed` fires on any move into triggered, including when a context turns on or off while the key is still held. In the tech demo, Escape is bound to `tourPause` in the free-roam context and to UI `cancel` in the `ui` context (priority 1000, consuming, active while a UI element has focus). One held press: `tourPause` performs and pushes the menu; the menu takes focus, `ui` activates with Escape still down, `cancel` performs and pops the menu; `ui` deactivates, and `tourPause` sees Escape held again and performs. The menu closes and reopens.

Unreal's Enhanced Input ignores keys already pressed when a context is added (`bIgnoreAllPressedKeysUntilRelease`, default true); Unity's button actions don't perform from a control already pressed when they are enabled.

## Decision

We will make a button action's mapping read a control as not pressed while the control was already down when the mapping's context first saw it, until it is released. "First saw" means: the context became active, a higher context stopped consuming the control, or the mapping was added. A control that went down in the same frame (a press edge) is not blocked, so a real press works as before. The guard is kept per player, per context, per control, and rebuilt every frame from the active contexts. A blocked mapping reads 0, so it starts no trigger, performs nothing and consumes nothing; hold, tap, combo and repeat see an unpressed control.

Only mappings of `button` actions are guarded. Axis and vec2 actions (sticks, mouse delta, scroll) are not. It is judged once per frame at the first dependency level, on what the context sees then. A key held when the game starts also waits for release.

## Alternatives considered

- **Per-sample fix in the tech demo** — consume Escape in the pause handler. Leaves every game open to the same loop.
- **Suppress `performed` after a handover only** — would not cover a context activated under a held key.

## Consequences

**Positive**
- No phantom presses on context handovers; UI cancel no longer fires from the press that opened the screen.

**Negative / costs**
- A key held through a handover does nothing until released, even for actions that meant to read it as held (such as sprint); the player lifts and presses again.
- A small per-frame cost to track the guard.

## Deprecates

Nothing.

## Open questions

- Whether a game should be able to opt a context out (Unreal's option is per call).

## References

`src/engine/input/evaluate.ts`, `src/engine/tests/inputHeldControls.test.ts`.
