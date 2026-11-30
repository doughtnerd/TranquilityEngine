# 0614. Save Layout As overwrites a same-named layout, and an invalid condition drops its transition

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson (owner decision on two open questions)
- **Supersedes:** —
- **Related:** 0174, 0372, 0373

## Context

Two behaviours were left open:

1. **Save Layout As with a taken name** (ADR 0174). `saveLayoutAs` always made a new file, numbering the slug on a clash, so saving as "Scripting" over an existing "Scripting" left two layouts called "Scripting" (`scripting.layout.json` and `scripting-2.layout.json`).
2. **A transition with an invalid condition** (ADR 0372). The parser (`animGraph.ts`) dropped the bad condition but kept the transition with no condition, so it fired at once; the compiler (`graphCompiler/machines.ts`) drops the whole transition when its condition doesn't compile. A graph file and the graph it ran disagreed, and a typo in a condition made a transition fire always.

## Decision

The owner decided both.

**Layouts.** Save Layout As with the name of an existing saved layout overwrites that layout in place: same file, no numbered copy. The rule is in the layout model: `saveAsTarget(name, saved)` in `editor/layout/saved.ts` returns `{ file, replaces }` (the existing layout's file, or a new slug file); `savedStore.saveLayoutAs` uses it and the dialog previews it through `saveAsTargetFor(name)` ("Replaces the layout …").

- Names match as layout names already do (rename treats the same trimmed name as unchanged): **trimmed, case-sensitive**. "scripting" beside "Scripting" is another layout (and still gets a numbered file, its slug being taken). When several layouts share a name (an outside edit), the first in list order is overwritten.
- Overwriting adds a version to the existing file (its history stays, as Save Layout does), written to the chosen places plus every place the layout is already kept that can be written, so mirrored copies stay mirrored.
- The built-in Default layout has no file and can't be overwritten: saving as "Default" still makes a saved layout of that name, as before.

**Animation graphs.** If a transition's condition is invalid, the transition is invalid. The parser drops the whole transition, with the condition's own problems (at `….if…`) followed by one naming the transition: `…transitions[k]: the transition to "B" (id "go") has an invalid condition; the transition is dropped.` A condition is invalid when reading it reports any problem: a term dropped inside a group, a nesting or term limit passed, or an unknown operator (formerly read as `==`), since each would change when it fires. Parser and compiler now apply the same rule. The editor already refuses condition edits that would be invalid (`conditionLogic.ts`, `parameterLogic.ts`), shows the compiler's "dropped" problem on the transition for a graph held in memory, and loads files through the parser, so what it shows matches what runs. The wave 25 compiler warnings for unconditional `when: "now"` transitions stay.

## Alternatives considered

- **Layouts: refuse a taken name, or ask to confirm** — the owner chose overwrite; Manage Layouts' version tree keeps the old arrangement one Restore away, so no prompt is needed.
- **Layouts: match case-insensitively (as file slugs do)** — would follow the file names rather than how layout names are matched today.
- **Graphs: keep the transition without its condition** — the old parser behaviour; it turns a mistake into a transition that always fires.

## Consequences

**Positive**
- One layout per name from Save Layout As; the graph file, the editor and the runtime agree on which transitions exist.

**Negative / costs**
- Behaviour change: a graph file with a bad condition now loses that transition (it used to fire unconditionally); an unknown `op` in a transition's condition now drops the transition rather than reading `==`. Chooser rows are unchanged (a row whose condition is unreadable was already dropped; a partly readable one keeps what reads).
- Save Layout As can now replace a layout's current version (recoverable from its version tree).

## Deprecates

Nothing.

## As built

- `editor/layout/saved.ts` `saveAsTarget`; `savedStore.ts` `saveLayoutAs`, `saveAsTargetFor`; `ui/SaveLayoutDialog.tsx` previews the target.
- `engine/animation/animGraph.ts` `transitionCondition` (null: none, undefined: invalid) in `transition`.
- Tests: `savedStore.test.ts` "Save Layout As with a name a layout already has overwrites…"; `animGraph.test.ts` "drop a transition whose condition is invalid" (moved from "fall back on a bad transition"), the int-range, nesting and term-limit tests.
