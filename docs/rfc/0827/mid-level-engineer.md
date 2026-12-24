# Mid-level engineer review: ADR 0827 (Rust render core on wgpu)

**Verdict: approve with changes.** The direction is supported by the spike numbers. I cannot yet plan Stage 1 from the document.

Top 3 concerns:
1. No stage list and no inventory of what "everything Babylon does" means, so I can't tell what a first task is or when it is done.
2. The scope is unclear (native now or later; how much per-frame work moves), which makes the estimate unusable.
3. Several gates and numbers can't be checked as written (a 60 fps target on a 50 Hz machine; a noise measure the spike doesn't contain; a 95 % carry-over that is an estimate).

## Issues

1. **Blocking.** Decision, first paragraph: "remove Babylon when the core draws everything Babylon does", and item 7 "Staged, with Babylon alive until the end." No stages are listed. Add a table: stage, what it draws, which Babylon feature it replaces, its gate.
2. **Blocking.** Decision item 3: "Everything Babylon and the adapter do each frame moves to Rust." This is wider than ADR 0545 stage 5 (the GPU layer). Estimate: "before any of this was counted." Give a revised estimate for this scope, or say the 25 to 40 weeks no longer applies.
3. **Blocking.** Decision item 3 ("the design lists each such piece") and the Gates heading ("the technical design fixes them"). That design does not exist yet. Link its planned file, or write the rule now for what may stay in TypeScript.
4. **Major.** Decision item 1 builds "a native library" now; Context says the core "can later draw on a native GPU." Say whether native builds must compile in CI in Stage 1.
5. **Major.** Decision item 2: "TypeScript writes changes into them." Does the ECS's typed-array storage move into wasm memory, or only the render scene's columns? This changes gameplay code, not just rendering. Name the owner.
6. **Major.** Decision item 7: "The core first draws into Babylon's device." The spikes reached it through private fields (Context: "116 uses of `_device`"), which this ADR says will go. Say how Stage 1 gets the device without them.
7. **Major.** Context: "A wgpu renderer for WebGPU only is small: 147 KB raw." Alternatives: wgpu is "293 KB in the draw spike." Add one sentence on why the two differ.
8. **Major.** Context: "The page thread, not the GPU, limits every row." Tech demo Ultra is 17.2 ms page thread against 16.5 ms GPU (spike README). Say "most rows."
9. **Major.** Gates and Context: "High's target is 60 fps (16.7 ms a frame)." The reference machine runs at 50 Hz and the spike caps frames at 20 ms. Say how a 60 fps target is measured there.
10. **Major.** Gates: "within the capture noise measured for Babylon against itself." The spike has no such measurement. Run it, or drop the clause.
11. **Major.** Context: "About 95 % of the engine's own shader text … carries over." Decision item 4 treats the port as settled. Say the 95 % is unmeasured, and that naga was not run on the plain WGSL.
12. **Major.** Decision item 5: "a pinned wgpu with the upstream change applied." Say how it is pinned (git revision or patch file), where it lives, and who rebases it.
13. **Major.** Decision item 6: "No WebGL2." Open question 3 leaves Android's floor open. Say whether item 6 is conditional. Also say it reverses ADR 0545 path (b), which kept WebGL2 through wgpu's GL backend.
14. **Major.** Decision item 8: "(11 of 14)". Name the 14 features, or link the list. I cannot tell which plugin APIs break.
15. **Major.** Decision item 4 and Consequences: "rebuild what Babylon gives us." There is no feature inventory. The adapter's `meshes.ts` header lists behaviours the ADR never mentions: the "only what changed" sync (ADR 0738), pooled drawables kept for `POOL_FRAMES` = 4 frames, crossfade batches, scene-view tints, lightmap debug views. Add an appendix listing each as a parity item.
16. **Minor.** Consequences: "the built wasm is committed as `native/nav/`'s is." The nav wasm is written to `src/engine/nav/wasm/` by `npm run build:nav` (CLAUDE.md). Give the render equivalent: script name, output folder, `wasm-bindgen-cli` version (0.2.130 in the spike), and a CI check that committed wasm matches source.
17. **Minor.** Decision item 9: "`Graphics.frameStats`." Say what it shows today.

## What was unclear

- **"ADR 0821 gaps 31 and 36"** and **"Forward+ / deferred"**: say what a gap is, and that the question is which lighting model the core uses.
- **"33 injection points"** and **"Babylon's defines and uniforms"**: one line on what a plugin injection point is.
- **"cross-origin isolation"**, **"worker"**, **"SharedArrayBuffer"**: one sentence each. Open question 6 depends on them.
- **Matrix conventions.** `meshes.ts` says Babylon is "right-handed, +Y up"; `lookAt.ts` says cameras look "along +Z". State the convention and the matrix layout the Rust core uses.
- **Wasm memory growth.** The spike found old views go to length 0 and writes are dropped. Every caller must follow this rule; state it.
- **"render work left in JavaScript (a CPU profile's self time outside the core and outside scripts)"**: say which profiler and which functions count.
- **"paced two a frame"**: say what the engine does per frame.

## Using it

Normal tasks, as far as the document shows:
- **Add a per-object field.** Four places: the TypeScript writer, the layout document, the Rust struct and the WGSL struct. The ADR does not say whether the layout is defined once, or how a mismatch is caught.
- **Fix a shader bug.** Edit WGSL. Does it need a Rust rebuild and a committed wasm? If WGSL is embedded in Rust, yes. Not stated.
- **Add a post effect.** A frame-graph pass in Rust. The document doesn't say how a pass is registered, how TypeScript or a plugin reaches it, or whether TypeScript-only changes need a wasm rebuild.

Not covered: where the TypeScript API lives; how tests run (Rust unit tests, Vitest, and golden-image tests that need a GPU in CI, which is not stated).

## Tasks I could take

- **Safe:** a frame-stats display; a layout test in TypeScript; writing the parity inventory.
- **Moderate:** the TypeScript side of a buffer writer behind an interface, with Vitest.
- **Risky for me:** any WGSL port (PBR, shadows, post effects), which needs GPU knowledge and reference images; pipeline pacing and device sharing (private Babylon fields); any wasm-bindgen boundary in Rust, which I have not written.

## Debugging

- **Nothing drawn.** I need the WebGPU error log (uncaptured errors, device loss), whether the wasm panicked (the document doesn't say the page must reload after a panic), per-pass draw counts from ADR 0825 to see which pass drew zero, and the layout check.
- **Slow frame.** A CPU profile split between wasm and JavaScript, which needs readable function names in wasm (the spike lists DWARF debugging as unverified), and per-pass GPU time from timestamp queries. The spike notes default Edge rounds timestamps to about 65.5 µs; the document should say the developer flag is needed for useful numbers.
- **Rust panic in the browser.** I need a panic hook that writes the message to the console. The document doesn't mention one.

## Questions for the author

1. Which 14 plugin features get a Babylon `Scene` today, and what interface replaces each?
2. Does the ECS storage move into wasm memory, or only the render scene's columns?
3. What device and texture access does Stage 1 use, without the private fields?
4. Must native builds compile in CI from Stage 1?
5. What debug output does the core give on native, where there are no DevTools?
6. Who owns the rule for re-creating views when wasm memory grows?
