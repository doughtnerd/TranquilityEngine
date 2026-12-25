# Engine defects found during the render core proof: ticket drafts

**Status, 2026-12-24:** tickets 1, 2 and 4 are fixed on the integration branch (see the build log's "fix round"
section for commits and checks); ticket 3 is being fixed.

For the owner. Each is a defect of the engine on `master`, outside the proof, noticed while building it and not
fixed at the time of writing. They are drafts: file them wherever you track work. The first two are the ones agreed on 2026-12-24; the
last two were noted earlier in [the decisions file](2026-12-render-core-proof-decisions.md).

## 1. The cascaded shadow fit reads a stale or empty box for instanced casters

**What a user sees.** A cascaded sun shadow can lose an instanced caster: an instance that moves outside the box
its batch had when the batch last grew stays outside the cascades' depth range on every frame. With depth clamp
on, it stops casting only when it is past every caster's far side from the light. Without clamp (PCSS), it also
stops when it is nearer to the light than the box. A batch that never held more than 16 casters gives the fit no
box at all.

**Cause.** The box Babylon's cascade fit reads from an instanced casters' source is refreshed only when that
source's buffer grows (`makeRoom`, through `setThinInstanceMatrices`). `upload`, `fillPlain` and `castCore` in
`src/engine/render/babylon/meshBatches.ts` never refresh it, and with a visibility service (per-view pass sources:
every 3D scene) the batch's own refresh at `meshBatches.ts:907` does not run.

**Reproduce** (NullEngine, no GPU needed; seen on `master` and with every render core switch off):
1. A batch with 3 casters: the source's box is empty.
2. Move one to z = 500: still empty.
3. Grow the batch to 40: the box takes all of them in.
4. Move one to y = −900: the box does not change.

**Suggested fix.** An engine-owned union box per instanced caster source, kept by the thin-instance version, so a
frame in which nothing moved transforms nothing. Unreal's instanced static mesh component bounds a batch the same way:
the union of its instances' boxes.

**Done when.** A test moves an instanced caster outside its batch's last box and the cascade fit takes it in on
that frame; a steady frame allocates nothing and transforms no box. The picture with nothing moving is unchanged.

**Why it was not fixed in the proof.** The fix changes what the switches-off path draws, and the proof's rule was
that off means as before.

## 2. `gi.reflectionTrace` does not compile in the test browser, and the editor's 3D view crawls

**What a user sees.** Nothing on a normal browser. Under Playwright's Chromium (FXC shader compiler), the
`gi.reflectionTrace` compute pipeline fails to compile. The validation errors repeat every frame, the editor draws
under one frame a second, and tests that wait for frames time out.

**Evidence.** `tests/e2e/cameras.spec.ts:52` ("the selected camera's inset shows its effects") failed alone three
times of three on this branch and three of three on `master` (`3b9dfaa97`) on 2026-12-24. At the first milestone's
end `three-d.spec.ts` and `cameras.spec.ts:52` failed 9 of 24 on the branch and 6 of 24 on `master`. Two milestone
ends in a row: a work item, not a flake.

**To find out first.** Whether the shader is invalid HLSL that FXC rejects and DXC accepts (then real users on
FXC-only machines are affected too), or whether only the test browser's flags cause it.

**Suggested fix.** Make the shader compile under FXC, or have the feature turn itself off once with a single
warning when its pipeline fails, so a failed compile never repeats every frame.

**Done when.** `cameras.spec.ts:52` and `three-d.spec.ts` pass 10 of 10 alone under the test browser, and a pipeline
that fails to compile logs once.

## 3. A mirrored thin instance is drawn inside out

A thin instance with negative scale is drawn with its faces the wrong way round, in the view and in shadows,
because Babylon takes the winding from the mesh and never from an instance. The render core draws it correctly
(ruling R54), so the two paths differ on such an instance. Night City has none that were found.
**Done when:** a mirrored thin instance shows its front faces, with a test capture.

## 4. `npm run build` fails at the engine library's type declarations

The last step of `npm run build` gives 641 errors in four Babylon UI files (`uiDrawnControl.ts`, `uiControls.ts`,
`uiCanvasControl.ts`, `uiTextBlock.ts`), on `origin/master` as on this branch. Typecheck, the player and the editor
build. **Done when:** `npm run build` exits 0 on `master`.
