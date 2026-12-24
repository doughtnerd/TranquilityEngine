# Premise challenger: ADR 0827

**Verdict: the premise holds only if the 8 ms page-thread gate is real and the core runs in a worker.** "Babylon is too slow" is mostly wrong as stated. The time is mostly engine feature code, spread flat across the profile. A Rust port makes that code cheaper; removing Babylon is not what does it, and the record never separates the two.

Top three points:
1. **The gain comes from moving engine code to wasm, not from removing Babylon.** Wasm halves engine-owned loops with Babylon in place (ADR 0739 did it). Nothing measures what only leaving Babylon saves.
2. **The 8 ms gate is unexplained and out of reach on the page thread.** ADR 0824 sets 15 ms. Path (b) on the page thread lands near 9 to 12 ms (estimate below).
3. **The GPU and the stalls don't change.** The same shaders run. Night City High's 95 ms p99 is pacing (ADR 0821 gap 30). The compile spike showed Rust equal to JavaScript.

## The case for staying on Babylon

**Measured.** Night City High, ms a frame self time ([profile-split.md](../../../spikes/render-core/baseline/profile-split.md)): adapter 10.0, Babylon 6.0, neutral render 3.9, WebGPU and DOM 1.9, everything else 5.4; total 27.2. The bench's CPU p50 is 18.3, so the 100 µs sampler inflates about 1.5×. I scale by bench/profile (0.67 Night City High, 0.71 Low, 0.58 tech demo High), assuming the inflation is uniform.

The profile is flat: the top function is 2.3 % (`writeBuffer`), `prepareViews` 2.1 %. Seven adapter files hold 7.1 of the adapter's 10.0 ms, and most is engine logic any renderer needs: `virtualShadowCasters.ts` 1.6 ms (its `multiply` :911, `hashWorld` :850, `write` and `resize` are arithmetic on flat arrays), `meshes.ts` 1.5, `meshBatches.ts` 1.4, `clusteredLightCulling.ts` 0.4, `fog.ts` 0.4. Only the bridging code exists because of Babylon: `replayedDraws.ts`, `drawStamps.ts`, `drawBundles.ts`, 1.0 ms in Night City High and 3.4 in Low (my sums of file self times). The rest of the adapter moves to Rust; it doesn't vanish.

**A: trim the adapter, plus wasm kernels on the 0739 pattern (estimate).**
- The four loops above and the receiver test go to the existing wasm. `flagReceivers` (`planarReflections.ts:539`) walks every `scene.meshes` entry and calls `getBoundingInfo()` (:562, :582), though `visibility/casterCulling.ts` already keeps flat world boxes. Saving at the spike's 2×: about 1.7 ms profile.
- Wider replay coverage (as gaps 25 to 27) and skipping unchanged work: 1 to 2 ms profile.
- Total 2.7 to 3.7 profile, **1.8 to 2.5 ms bench**: Night City High 18.3 → about 16.

**B: path (a), own scene, meshes and materials on Babylon's device layer.** Babylon's self time 6.0 → about 3 (`Mesh.render`, `boundingBox._update`, `materialDefines` go; `webgpuEngine`, `effect`, `uniformBuffer`, bind-group cache stay). Bridging goes (about 2), plus A's kernels: 27.2 − 3 − 2 − 1.7 ≈ 20.5 profile, **about 13.5 ms bench**.

**C: path (b) on the page thread.** Floor no option changes: 5.4 + 1.9 = 7.3 profile = 4.9 bench. The core does what Babylon, the adapter and neutral render do (19.9 profile): at ½ that is 10, at ⅗ 12. Total **about 9 to 13 ms bench**. 8 ms needs the core at 3 ms bench, a 4.4× cut; the spike measured 2× on a synthetic frustum scan.

**D: path (b), core in a worker.** The page thread keeps the floor plus buffer writes: **5 to 6 ms**. Only D clears 8 ms. It needs cross-origin isolation (unverified in Tauri and Android WebView, [survey §8](../../../spikes/render-core/research/survey.md)) and WebGPU calls in the worker.

Against 0824's 15 ms: only Night City's 60 fps tiers exceed it (19.8, 17.9, 18.3). Tech demo High is 14.7. A leaves Night City High near 16; B and C reach 15; D clears it.

**Person-weeks (my estimates).** A: 4 to 8 (about 7 files, 7,200 of 76k lines). B: 18 to 30: 307 files import Babylon in `render/babylon/`, 355 import lines name `scene`, 11 of 14 plugins reach it ([surface](../../../spikes/render-core/research/babylon-surface.md)); 0545's 10 to 18 predates those counts. C or D: 45 to 80 against 0545's pre-count 25 to 40, from 76k lines of TypeScript, 28k shader lines and a device layer at 1.5 to 3k reviewed lines a week. The rate is a guess; I see no basis for 25 to 40.

## Where the record's premise is wrong or unproven

1. **The adapter's share is not Babylon's cost.** The record says Babylon and adapter are "44 to 70 %". Most adapter time is engine logic a port moves. *Settle it:* split adapter self time by file into logic and bridging, half a day on the existing `.cpuprofile` files.
2. **"About half" is from a synthetic test at the wrong scale.** At 10k entities all-TypeScript costs 0.10 ms against 0.03 in place (shared-memory README, E = 10k); the engine draws 226 to 1,036 draws. *Settle it:* port one real adapter kernel inside Babylon and A/B it.
3. **The 8 ms gate has no derivation.** ADR 0824 decision 4 says 15 ms for a 60 fps tier. 8 ms forces a worker, which is open question 6.
4. **The draw spike can't show a gain over today's engine.** Its JavaScript baseline has no Babylon. The engine already instances, replays bundles (`drawBundles.ts`) and culls on the GPU (ADR 0740). 1,036 draws at 0.55 µs is 0.57 ms; Rust matters at 10,000+ draws, which no sample reaches. *Settle it:* today's path at 10k and 50k instanced draws.
5. **The GPU and p99 are untouched.** High GPU p50 is 13.9 ms of 16.7, p99 95 ms. ADR 0821 attributes frames over 90 ms to gap 30, whose fix is measured and not merged. On the owner's laptop ADR 0824 says the GPU limits every tier above Low. *Settle it:* match p99 frames to a CPU trace.
6. **Load and compile time don't improve.** 200 async pipelines took 9 s, "equal to JavaScript"; native DX12 compiled slower (660 to 690 ms against 288). No load profile separates Babylon's shader processing from the browser's compile. *Settle it:* profile a load on the built editor.
7. **Risks sit outside the gates:** a carried wgpu patch with breaking releases every 3 to 5 months, no evidence on Android WebView's WebGPU, and WebGL2 lost.

## Where the cheap alternative loses

- **Native with no web view: it can't deliver it.** The requirement is soft. ADR 0540 and 0541 are Proposed, native TypeScript without a JIT is an unrun spike, and 0540 itself says wgpu has no PlayStation or Switch backend. The owner's word is "later". 0540's language-neutral data layout is a cheap hedge now.
- **Babylon's own 22 to 32 %.** A leaves it; B takes about half. That is about 4 ms bench on Night City High, a real loss.
- **The 1,426-line patch (67 hunks), the 116 `_device` and 80 `underlyingResource` reaches** stay with A and mostly B.
- **The 8 ms gate:** A and B miss it, and C probably does.
- **Draw scaling past 10k draws, and a worker renderer:** only the core gives a clean route.

## Conditions under which the proposal is the wrong call

- The in-situ wasm speedup is under 1.3×, or bridging is under 15 % of the adapter (leaving Babylon then saves under 3 ms bench).
- The owner accepts 0824's 15 ms.
- Native stays out of scope until 0541's spike lands.
- Cross-origin isolation isn't available in Tauri or Android WebView, which removes D.
- Pacing and GPU fixes (gaps 30, 31, 36) bring p99 down alone.

## A cheaper first step (at most 2 person-weeks)

1. **Day 1:** classify the six profiles' adapter self time into logic and bridging, by file.
2. **Days 2 to 7:** port `virtualShadowCasters` `write`, `multiply` and `hashWorld`, the receiver box test (reading `casterCulling`'s boxes) and `clusteredLightCulling.readValues` to the existing wasm, behind a flag. Interleaved A/B (0545's rule), 5 runs each, Night City Low and High and tech demo High, 1080p.
3. **Days 8 to 10:** check `SharedArrayBuffer` and a worker WebGPU canvas under Tauri's WebView2 with COOP/COEP.

Pass and fail:
- **At least 1.0 ms saved in Night City High CPU p50 at an in-situ speedup of 1.8× or more:** A reaches about 15 ms for 5 to 8 pw and (b)'s urgency drops, while the 2× is real, so (b)'s core estimate is credible.
- **Under 0.5 ms or under 1.3×:** the wasm saving is overstated and (b) rests on the worker; spend the next step on D.
- **In between:** step 1's bridging share decides.
- **Worker check fails:** D is out and 8 ms can't be met.

## Questions for the author

1. Where does 8 ms come from, given 0824's 15 ms? Is it a worker number?
2. What is the bridging share of the adapter, file by file?
3. Are Night City's p99 frames script time or GPU and pacing, and does the core change them?
4. What does the task table say for the device layer, frame graph and WebGL2 removal, in person-weeks?
5. If native is "later", why not apply 0540's data-layout rule now and decide the core after 0541's spike?
