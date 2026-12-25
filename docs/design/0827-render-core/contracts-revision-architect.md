# Contracts for the revision after the proof (ADR 0831)

- **Author:** architect, 2026-12-24
- **For:** the senior engineer's revision of `api-and-models.md` §11 (the task table, its totals and options)
- **Rests on:** [architecture.md](architecture.md) as revised 2026-12 (§3.2 groups, §4 the worker, §7.4 pacing, §11
  stage table, §11.1 costs, §11.2 boundaries, §12), [proof.md](proof.md) and its `proof-data/`, and
  [ADR 0831](../../decisions/0831-the-render-core-goes-ahead-after-its-proof-with-passes-moved-in-groups-and-the-worker-brought-forward.md)

Each contract is something the revised task table must satisfy. A task table that breaks one needs the coordinator.
"Seam" is one call into the core with one hand-over each way (`architecture.md` §3.2, "Terms").

## Groups, passes and order

**CR-A1. The depth group G1 and its passes, in frame order.** One group, drawn by the core at one seam: (1) the core's
clears of the targets it draws; (2) the sun's cascades, every cascade, with the core owning the cascade cache (stale
layers cleared, still casters, save, or restore for a kept layer; then movers); (3) each shadowed spot and point light's
plain map (spot: one 2D layer; point: cube faces one by one, each with its face cache as ADR 0711 §2 has it); (4) the
**first** camera's geometry pass (view depth, normals, linear velocity, reflectivity, albedo; the depth the colour pass
tests against), for the batches whose surface the core composes. Steps: **c1** is (1) to (3); **c2** adds (4). No other
pass joins G1 in stage (c). *Constraint:* the cascades' two proof seams (`shadow0_core0`, `shadow0_core1`) are replaced,
not kept beside the group; a frame runs at most one seam.

**CR-A2. Reordering for contiguity, with the same picture.** The distance field update and GI world lighting move to
after G1 (only GI's gather reads them). The planar reflection views and the 2D lights move to just before the colour
pass (only the colour pass reads them) when (d) needs it. Each move has a capture test showing the same picture under
the rule as decided (ADR 0831 item 6). Babylon's clears of targets G1 does not draw stay **before** G1 (a Babylon clear
right after a Babylon shadow render lands on the wrong target, `frameGraph.ts` `addTasks`).

**CR-A3. Leftovers.** Babylon's draws of content the core does not hold in a G1 pass are drawn outside the group:
moving leftover casters after the hand-over out, with load; leftover geometry draws after it, with Babylon's geometry
clear skipped; still leftover casters for a cached layer or face the cache redraws this frame before the hand-over in,
after that layer's clear. Babylon's tasks that draw leftovers skip their own clear on a core frame, as R49's cascade
task does. *Constraint:* no G1 pass reads another G1 pass's target in stage (c); if a later change adds such a read, the
earlier pass's leftovers move before the hand-over in.

*Note 2026-12-24 (second pass, after the engineer's review; `review-revision-architect.md`):* from d1 the core starts the frame, so no Babylon work can precede the group: until d2, a cached layer that must be redrawn while Babylon still holds still casters in it is left to Babylon whole for that frame, drawn after the hand-over out through Babylon's own cache path, kept as that fallback until d2 (`architecture.md` §3.2 rule 3).

**CR-A4. The groups of stage (d), in order.** d1: the core hosts the graph and presents and takes **G4** (lens-flare
occlusion, reactive mask, TAA or upscaler, the post chain, finish) and the game UI on host textures (E1 moves from (e)
into d1). d2: the content kinds that cast shadows or write the G-buffer (skinned and morphed meshes, crowds, clusters,
terrain, static blocks, per-object meshes) so G1 has no Babylon leftovers. d3: **G2** joins G1's end (cluster late
pass, write-back, DBuffer and resolve, distance field, GI world, many lights, GI gather, contact shadows, the virtual
shadow maps with their raster, ambient occlusion, volumetric froxels: the kernels as declared passes, D8a to D8c, plus
the content of write-back and decals). d4: **G3** (planar views, 2D lights, hair prepass, colour pass, decals, subsurface,
SSGI, SSR, fog apply, scene colour copy, transmissive and transparent queues, half-res particles): the material port
and the rest. *Constraint:* at every step a game frame has at most one Babylon slot (one hand-over each way); a package
whose landing would open a second slot waits or moves to the step that keeps one.

*Note 2026-12-24 (second pass, after the engineer's review; `review-revision-architect.md`):* in d1 every camera's chain ends in G4: every camera's Babylon work runs first, then the core composes every camera's G4 in camera order (review RR-E3, `architecture.md` §3.2 rule 6).

**CR-A5. Cameras beyond the first.** Every camera but the first (preview insets, render textures, the editor's second
view) keeps Babylon's passes until (d). *Constraint:* no task in (c) moves a second camera's pass.

## Hand-overs and what crosses them

**CR-A6. G1's hand-over in** sits before the first shadow task, after Babylon's remaining clears and (on a frame that
redraws a cached layer) Babylon's stale-layer clears and still leftovers. **G1's hand-over out** sits after the first
camera's geometry pass, before its cluster late pass. Both follow `sharedDevice.ts` `runSeam`: Babylon flushes (the
per-pass timer closes first, ADR 0825), the core encodes the group into one command buffer and submits before the call
returns, views are re-acquired, Babylon continues on fresh encoders.

**CR-A7. What crosses G1's hand-overs: textures and values only.** In: the cascade map (`depth32float` array, R51)
and the cascade cache's copy; each local map (2D, or cube); the G-buffer's five colour targets and its depth; the
alpha and surface textures of held materials. Values: cascade and local-light matrices computed by Babylon's
generators in this frame (R50's rule, extended to local lights: the core never draws with a matrix a frame old, and a
test compares them in-frame); the camera's view and projection with this frame's jitter, the viewport sub-rectangle
(`ViewportScale`), the previous view-projection, the render origin. Out: the same textures, written. *Constraint:* no
buffer crosses in stage (c). Shared textures are re-imported only when their `GPUTexture` identity changes (resize, tier
change, new device).

*Note 2026-12-24 (second pass, after the engineer's review; `review-revision-architect.md`):* the G-buffer has up to six colour targets (view depth, normals, linear velocity, blur velocity, reflectivity, albedo) and a depth, not five (review RR-E12, `geometryPasses.ts`). The view row also carries the previous jitter and the render origin's shift (`api-and-models.md` §4.5 revision 8).

**CR-A8. G2's crossing (for d3).** G2 writes buffers Babylon's lit materials read (the VSM page table, pool and mask;
many-lights and cluster lists; GI). *Constraint:* stage (c) carries a task that answers whether wgpu's web backend can
hand out a buffer's `GPUBuffer`; d3's tasks are written for the answer (the export, or the raw-bindings backend from d3).

## ABI: new calls and tables

**CR-A9. Texture import slots: a table, and a release call.** `seam_texture_release(slot)` (or the engineer's name)
frees an import slot; the slot count grows at `frame_begin` (G1 imports up to: one cascade map and its cache, one map a
shadowed local light, six G-buffer textures a camera, and the surface textures of every held material). The
cascade feed's fixed `IMPORT_SLOT_ALPHA_FIRST` layout gives way to a table. Needed in **c1**.

*Note 2026-12-24 (second pass, after the engineer's review; `review-revision-architect.md`):* needed in **(b)**, not c1 (review RR-E8: (b)'s Low column runs the proof's cascades). Slots are allocated by the host's `ImportSlots` table (CR-E7), which I accept.

**CR-A10. The group call.** `execute_seam(seam, leave)` (R59) is generalised: `seam` names the group; `leave` is a mask
over the group's passes, and within a pass over cascade layers or cube faces, that this frame leaves to Babylon (which
then draws them whole, clear on). The call returns which passes the core completed, so a failure after some passes
leaves the rest to Babylon in the same frame. *Constraint:* no table row is written after `plan` (R59's rule); the mask
is the only per-frame input added at the seam.

*Note 2026-12-24 (second pass, after the engineer's review; `review-revision-architect.md`):* the engineer's layout revision 7 is accepted as the form: `execute_group(group, masks)` with `leave` and `done` bitsets over the group's pass rows (CR-E5). Added: the unit of fallback is a cached layer's or face's whole chain, not a row; the core decides readiness for every chain before it encodes the first, so `done` is known before anything is submitted; `done` cannot report a GPU validation error or a lost device, which arrive asynchronously (`architecture.md` §3.2 rule 5, §9).

**CR-A11. Pass and view rows for G1.** Pass kinds: local spot map, local point face, cache restore, cache save (copies
within imported textures), and the geometry pass (five colour targets and depth, clear or load per target). View rows
for each local map and face; the camera view row carries jitter, the sub-rectangle and the previous view-projection. A
**material surface table** (factors, texture slots, texture transforms, alpha mode and cutoff, geometry flags, and a
flag "the core composes this surface"), as a layout revision written into `proof-layouts.md`'s successor with the
change. Needed in **c2** (the pass and view rows for local maps in **c1**).

**CR-A12. Diagnostics, not public fields.** Per frame: seams run (the count `coreSeamMs` cannot give), passes left to
Babylon (`groupPassesLeft`), group failures (`groupFailures`). *Constraint:* no new public `FrameStats` field; ADR 0831's
`coreSeamMs` is the only public seam stat.

*Note 2026-12-24 (second pass, after the engineer's review; `review-revision-architect.md`):* this holds for the groups' counts. `Graphics.deviceState` is needed from C1, where the core owns the device's loss path; when it and the planned `FrameStats` additions land is owner item OE-10.

**CR-A13. A count of Babylon's draws by pass,** through the harness (`tools/render-core-proof/`), not a public stat
(Babylon's `drawCalls` is per frame). Needed as **c2's first measurement**: every c2 figure in `architecture.md` §11.1
rests on an estimate of the geometry pass's draws.

**CR-A14. Worker ABI** (already designed, scheduled now): `packet_pack` and `packet_apply` generated from the column
descriptors, merge by OR-ing masks; `maxFramesInFlight` and `FrameDone` in the ABI; the page-side module building
`render-plan` without GPU crates.

## Stages each piece lands in

**CR-A15. (b)** keeps R17's scope **less** the local lights' caster lists (to c1), **plus** W4 (the page-side module's
shape, B10, B16) and W5 (the packet's pack and apply, with a round-trip oracle test). The main view's lists feed
Babylon's buffers by default only on rows where that measures faster than TypeScript; the gate run measures
extraction alone on Night City Low.

**CR-A16. (c)** = C1 (device, loss v1), C2 generalised to the group call (CR-A6, CR-A10), C3, C4a/b, C5, C6, C8, C9,
C10, C12, C13, C14 as before; **new**: c1's cascade cache in the core and the local maps with their caster lists; c2's
geometry pass with the geometry-output half of the surface template (from D3) and the material surface table (from
D21); the buffer-export check (CR-A8); the product-isolation check (W6). **Removed**: C7a's VSM page raster and local
VSM rasters (to d3, with D8b); C7b becomes the geometry pass (there is no separate depth prepass, ADR 0743). C11's gate
run reports per step (c1, c2).

**CR-A17. (d)** in steps d1 to d4 (CR-A4); E1 in d1; D8a to D8c and the VSM raster in d3.

**CR-A18. (w)**, a new stage after (d): the worker for exported games and its pacing (W1 to W9 of `architecture.md` §4).
Its entry is "Babylon records nothing in a game frame" (d4's end). It may run beside (e).

*Note 2026-12-24 (second pass, after the engineer's review; `review-revision-architect.md`):* that entry is for shipping. The worker's host, restart, export, input forwarding and pacing policy are built from c2 beside (d) on the core's own test frames, and the pacing gate is met there on the synthetic load; the UI handoff follows E1 (d1); wiring a game's writers, the test matrix and the gate on a game wait for d4 (review RR-E6, `architecture.md` §4).

**CR-A19. (e)** keeps its scope less E1.

## The worker's dependencies

**CR-A20.** The worker cannot share a frame with Babylon: a `GPUDevice` is not shared between threads in shipped WebGPU,
and textures do not cross devices (`architecture.md` §4). Its first task confirms this on Edge 159 and WebView2 before
anything is built on it.

*Note 2026-12-24 (second pass, after the engineer's review; `review-revision-architect.md`):* the confirmation moves to stage (b) (task B22), before c1 (review RR-E7). Its dependencies and where each lands are `architecture.md` §4's table W1 to W9. *Constraint:*
nothing in (b) to (d) assumes a hybrid frame can run with the core in a worker.

## Gates per stage

**CR-A21. Gate terms** used by every stage below. *Picture rule as decided* (ADR 0831 item 6): per view, the change's
median over the loads no higher than the largest value the unchanged path shows against itself over those loads, in
mean difference and in the share of pixels over 8 levels; ADR 0827's 13 % bound unchanged. *No row slower:* on every
sample and tier, renderer CPU p50 no higher than the stage before; a step that measures slower on a row ships switched
off there. Measured on the built player in Edge, LudumVitae, quiet, toggled inside one page (ADR 0828; the proof's
method), SIMD build.

*Note 2026-12-24 (second pass, after the engineer's review; `review-revision-architect.md`):* "No row slower" also takes GPU p50 (no higher than +0.1 ms) on rows where GPU time is within 1 ms of the page thread's busy time or above it, and the median drawn scale on rows with dynamic resolution (review RR-E4, refined; `architecture.md` §11).

**CR-A22. (b) exit:** `architecture.md` §11.1's (b) column (the upper end of each band); the picture rule; no row slower
than today; GPU time no higher than +0.1 ms; `coreSeamMs` no higher than the proof's on rows drawing the proof's
cascades, 0 elsewhere; `cargo test` oracle and the packet round-trip oracle green; extraction alone measured on Night
City Low.

**CR-A23. (c) exit, per step:** the (c) column for the step; the picture rule; no row slower than the step before;
`passMs` of each moved pass no higher (+0.1); **one seam a frame** (CR-A12's count) and `coreSeamMs` p50 no higher than
0.53 ms; GPU time: c1 no higher than the proof's cascade arm on the same row, c2 no more than one hand-over (about
0.3 ms, est.) above c1 plus no more than the moved pass's own time; a forced failure of the group call and a forced
per-layer `leave` mask on LudumVitae keep the picture (the proof covered both only in tests); the buffer export answered;
`crossOriginIsolated` read in the product's configuration.

*Note 2026-12-24 (second pass, after the engineer's review; `review-revision-architect.md`):* the `coreSeamMs` line is taken net of the core's own call, timed by the host around `execute_group` (CR-E4, accepted with host-side timing). c2 adds: the depth test of `architecture.md` §3.2 rule 7 on every held batch kind, one visibility answer (rule 8), mirrored instances drawn alike (rule 9).

**CR-A24. (d) exit, per step:** at most one Babylon slot in a game frame (one hand-over each way, CR-A12's count); the
picture rule per material type and tier; no row slower than the step before. At d4's end: Babylon records nothing in a
game frame, and `architecture.md` §5.1's per-row budgets hold with p99 stated.

**CR-A25. (w) exit:** check 3's three lines in the exported game (at most one frame of added latency; a T2 packet of
10,000 changed rows at most 0.3 ms p50; `crossOriginIsolated` where T1 is used); **the pacing gate** (ADR 0831 item 5:
under a GPU load longer than the refresh period, at most 1 % of the time in frames longer than twice the median
interval, and p99 within 5 % of the median), under Tauri and in Edge, under the proof's synthetic load of 1.5 refresh
periods and on Night City at a tier whose GPU time exceeds the display's refresh period; page thread at most 10 ms on
60 fps tiers and 12 ms on Ultra (§5.1); renderer CPU budgets still met.

**CR-A26. Estimates are labelled.** The task table's totals and every figure it takes from `architecture.md` §11.1 say
whether they are measured (with the file) or estimated.

## Decisions that are the owner's

Each is scope, schedule or product behaviour. Options, my recommendation, and its net effect. I have not decided any.

**OD-1. The main view's lists on rows where feeding Babylon measures slower (stage b).**
(a) Ship them on everywhere for one code path; (b) on by default only where measured faster (Night City High and Ultra
by check 1), TypeScript's lists elsewhere until the colour pass moves; (c) off everywhere until d4.
*Recommend (b).* Net: keeps check 1's measured ~1.1 ms on virtual-shadow tiers and avoids an inferred ~1.2 ms loss on
Night City Low; costs one more switch default per tier to test, and on Low the core plans the main view for its
geometry pass beside TypeScript's lists from c2 (priced in §11.1: 0.5 to 1.0 ms, est.).

*Note 2026-12-24 (second pass, after the engineer's review; `review-revision-architect.md`):* from c2, on a row where the geometry pass ships on, one visibility answer feeds both renderers, so the default holds only until c2 there; on Night City Low c2 then pays the main view's adapter (about 1.2 ms, inferred), not 0.5 to 1.0 (`architecture.md` §11.1, c2 Low now 14.5).

**OD-2. "No row slower" as the ship rule for a step.**
(a) A step that measures slower on a row ships switched off on that row; (b) a step ships on every row once it wins on
Night City High.
*Recommend (a).* Net: no player sees a regression; c2 is expected to ship off on the tech demo (few draws cannot pay a
seam, §11.1) and possibly on Night City High if its geometry pass holds fewer draws than estimated; two code paths stay
live until (d) per row.

**OD-3. The geometry pass in stage (c), bringing part of the material port forward.**
(a) c2 as designed: the geometry-output half of the surface template and a material surface table come from D3 and D21
into (c); (b) (c) is the shadow maps only and the geometry pass waits for (d).
*Recommend (a).* Net: (c) then shows a gain on Night City High (16.9 → 16.2 ms, est., band 15.2 to 17.0) and a large one
on Low (16.6 → 14.1, est.); without it (c) does nothing on High's default settings.

*Note 2026-12-24 (second pass, after the engineer's review; `review-revision-architect.md`):* recomputed: High 16.9 → 16.1 (15.1 to 17.0), Low 16.6 → 14.5 (11.9 to 16.9), est. The condition on (a) is the depth test with its fallback ladder (`architecture.md` §3.2 rule 7): only a failure of the depth bias as well sends the geometry pass to (d). It moves roughly the surface half of
D3 and a part of D21 earlier (the engineer prices it); (d)'s total shrinks by the same work.

**OD-4. Interim pacing in the page build before (w).**
(a) Build the page build's predictive pacing now (2 to 3 pw, est., outcome uncertain; an earlier attempt lost frame
rate on three tiers and was reverted, ADR 0821 row 30); (b) pacing arrives with the worker at (w).
*Recommend (b).* Net: saves 2 to 3 pw and a risky change; frame-rate stability stays as today (frames over 90 ms hold
33 % of High's time, ADR 0821 row 30) until (w), which follows (d). Choose (a) if stability before (w) is worth that price
and that risk; the same gate would apply to it.

**OD-5. The worker's transport, and cross-origin isolation in product builds.**
(a) T2 (transferred packets) everywhere, no isolation needed; (b) T1 (shared memory) where the host is isolated, which
means turning on COOP and COEP in the product's hosts (today only the proof's Tauri configuration sets them); (c) T1
everywhere.
*Recommend (a), with (b) for the desktop game only if a measurement shows T1 saving page time that matters.* Net:
isolation changes product behaviour: a page under COEP cannot load cross-origin resources that do not opt in, and a web
game embedded in another site's frame cannot be isolated unless that site is. T2 measured 0.150 ms p50 at 10,000 rows.

**OD-6. The worker's scope.**
(a) Exported games only; the editor stays a page build; (b) the editor too.
*Recommend (a).* Net: the editor's scene view, picking, gizmos and previews keep synchronous page access (previews are
surfaces of the same core); the editor gets no worker-side frame-time gain or pacing.

**OD-7. Android and the worker.**
(a) Android ships the worker at (w) with the desktop; (b) Android keeps the page build until WebGPU on an
`OffscreenCanvas` in a worker is verified on Android WebView.
*Recommend (b).* Net: no Android risk at (w); Android's frames stay page-built (and unpaced) until that check, which no
stage schedules yet.

**OD-8. A core-only frame per World before every content kind is ported.**
(a) No: the worker and Babylon-free frames come when every content kind is ported (d4's end); (b) yes: a World whose
content the core fully draws runs core-only (and could run in the worker) before then.
*Recommend (a).* Net: (b) would bring the worker earlier for simple games but makes the renderer a game runs on depend on
its content, two full paths to test per frame, and a load-time switch players could notice.

## Found unworkable or bent in ADR 0831

Stated plainly, as asked.
- **"The worker ... as early as what they depend on allow, not after the last stage"** is workable, but its dependency
  puts it late: the worker cannot share a frame with Babylon (CR-A20), so it lands after (d)'s last step. It is before
  (e) and its independent parts land in (b), but it is not mid-(c) or mid-(d), and no design I found brings it earlier
  short of OD-8 or moving Babylon into the worker (rejected, `architecture.md` §4).
- **"One hand-over each way"** holds for game frames with one camera. The editor's frames keep Babylon's overlay after
  the finish until (e), so an editor frame in (d) has a second Babylon slot; and on a frame that redraws a cached
  cascade layer with Babylon still casters in it, Babylon has work before G1 as well as after (one each way still).
  Further cameras stay Babylon's (CR-A5) so as not to add seams.
- **Check 2's fail rule "passes move in groups" does not bring the seam's CPU under its 0.1 ms line**: a group still has
  one seam, 0.26 to 0.53 ms measured. ADR 0831 does not gate on it; the revised gate is "one seam, no dearer than
  measured" (CR-A23).
