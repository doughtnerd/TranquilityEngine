# RFC 0827: game developer review

**Verdict: approve with changes.** The goal is right for me (the page thread is the bottleneck, 0827:46-70) and the staged plan keeps Babylon alive until the end (0827:117-119). But the record never says what happens to my existing materials, plugins and Android players, and it gives me no debugging story.

**Top 3 concerns**
1. Dropping WebGL2 cuts off the Android floor the project promised in 0155 and 0169, with no new floor, no measured device and no "unsupported device" experience (0827:115-116, 188-189).
2. The plugin contract (33 injection points, `uniforms.*` names, `Scene` access) is promised "kept" but not defined. I have 42 plugin classes' worth of shader code riding on it.
3. Nothing says how I debug a wrong picture or a shader error once Babylon's tooling and its error text are gone.

## Issues

1. **Android and no-WebGPU players. Blocking.** 0155:120 says WebGL2 on Android is "a supported path, not just a fallback" and that Low must render on it. 0155:29 says a low-end phone runs WebGL2, and 0155:179 left WebGPU in the Android WebView unconfirmed. 0169:22 sets the floor at Android 14 with Chrome 113. WebGPU shipped in Chrome 121, so the floor itself has no WebGPU. The record defers the new floor to an amending record (0827:115) and lists Android WebView WebGPU as "not verified" (0827:188-189). Change: before acceptance, measure one real Android WebGPU device (the README says none was, `README.md:92`). Name the new floor in this record. Say what a player without WebGPU sees (a clear message, as 0155 did for no WebGL2). Decide whether to keep Babylon's WebGL2 build as a separate legacy player for one release.
2. **Plugin contract undefined. Blocking.** 11 of 14 plugin features receive Babylon's `Scene` (`babylon-surface.md:62`); 18 plugin files (3,353 lines) import `render/babylon/*` (`:64`). 0827:120 says they "get an engine interface before the stage that would break them" and gives no shape, no deprecation window and no list of what works. Shader plugins use 33 named points plus Babylon's `CUSTOM_*` points (`shader-carryover.md:74-102`). Change: publish the plugin render interface and the slot names as a versioned contract before stage 1, with a shim that runs today's plugins unchanged for at least one release.
3. **Shader text and names. Major.** My plugin and graph code reads `uniforms.x`, `fragmentInputs.*`, `scene.view` (about 900 uses, `shader-carryover.md:165,193`). The recommendation is to move to plain WGSL with `view.<x>` renames (`:169,198`). The record says only "keeping the 33 injection points" (0827:111-112). Change: state whether third-party plugin WGSL keeps working unedited; if not, ship the rename script and say who runs it.
4. **Debugging tools. Major.** The record promises frameStats, per-pass GPU time, pipeline list and shader caches (0827:122-123). It says nothing about frame capture, a resource viewer, a pass-output viewer or readable shader errors. Browser GPU debuggers see wasm-driven WebGPU as plain calls with no names unless the core labels every object. Change: require debug labels on every pass, buffer, texture and pipeline, an in-editor "show this pass's output" view, and shader errors that map back to my KSL, graph node or plugin file and line, not a naga span in generated text.
5. **Iteration speed is not a gate. Major.** The gates are frame times (0827:125-129). A shader edit to a new picture is not measured, and today's patched path costs about 6 ms a variant headless, 41 ms in the owner's load (`shader-carryover.md:154`). Async pipelines took 9 s for 200 (0827:81-83). Change: add gates for shader-edit-to-picture in the editor, cold-load shader wait, and the editor material preview staying live while pipelines compile.
6. **wgpu patch risk. Major.** Pipeline creation without the unmerged patch froze the page for 58 s (0827:81-82). If the patch is carried, I need to know what happens when it breaks. Change: set a deadline and a fallback (the TS-side paced device path of 0545 path (a)) in the record.
7. **Saved scenes and materials. Major.** Nothing says my `.material.json`, shader assets, scenes and tier settings load unchanged. 0827:119 says "no stage removes a feature", which is not a file-format promise. Change: add one (see below).
8. **Visual parity gate is weak. Minor.** "Within the capture noise measured for Babylon against itself" (0827:128-129) is fine for pixels but won't catch missing features such as a rarely-used material mode. Change: one capture per material type (12 graph targets, `shader-carryover.md:160`), per tier.
9. **Estimate. Minor.** 25 to 40 person-weeks predates the counts (0827:130-131). The surface table lists 14 rows marked L. I'd want the task table before accepting.
10. **Test-suite churn. Minor.** 177 NullEngine tests mostly get rewritten (`babylon-surface.md:158`). Plugin authors' tests that use NullEngine will break too. Say so.

## My workflow today and after

**Materials and shaders.** Today I pick a built-in shader (`lit`, `hair`, `skin`... `src/engine/scene/material.ts:85`), a graph, or a shader asset, and the editor previews it. After: nothing is promised. If the 12 graph targets and slot layer carry over (about 90 emitter lines change, `shader-carryover.md:161`), I should notice nothing. Better: errors from one compiler, plain WGSL, fewer variant stalls. Worse: not stated.

**Writing a render plugin.** Today I get Babylon's `Scene` through the feature host (`babylon-surface.md:54,62`) and inject WGSL at named points. After: a new "engine interface" with no shape. This is the biggest unknown for me. If I used Babylon API directly in a plugin, that code is dead.

**Iterating.** Today shader edits recompile through Babylon's processor. After: unspecified. Async pipelines help the freeze; they don't help the wait.

**Profiling.** Better: per-pass GPU time and a flat render scene make the CPU profile readable. Page-thread render cost should drop; the record is honest that wasm on the page thread is still page-thread time (0827:166-168).

**Debugging a wrong picture.** Today: frame stats, debug views, and Babylon's object model I can read in the console. After: unspecified (issue 4).

## What I can't express or would miss

- **Babylon API from plugins and scripts.** Scripts never had it (0010). Plugins did.
- **Babylon's node materials, inspector, particles, loaders.** I don't use them (`babylon-surface.md:26`, `shader-carryover.md:51`); fine.
- **WebGL2 players.** Lost by design (0827:115). This includes any older desktop, locked-down browsers and Android below the WebGPU line.
- **Safari and Firefox.** The record doesn't say which browsers the web export supports; WebGPU coverage there is my players' problem. State it.
- **UI text and video.** Canvas 2D, `measureText`, video textures stay in the host (0827:98-99; `babylon-surface.md:166-189`). Fine on web; say what a native host offers.
- **Readable shader errors, GPU captures, a wasm debugger.** Rust wasm panics and DWARF debugging are marked [U] in the survey (`README.md:102`). I would miss these on day one.
- **Low-end performance evidence.** None measured (0827:188).

## What I need promised

1. Existing projects open and play without edits across every stage; no stage removes a feature (already 0827:118-119, extend it to files).
2. `.material.json`, shader assets, graphs, scenes and tier settings keep loading; any format change comes with an automatic, one-way upgrade at load.
3. Existing render plugins run unchanged through a compatibility shim for at least one release after Babylon goes, with the plugin interface versioned and documented first.
4. Custom shader text keeps working, or a script converts it and reports every line it can't convert.
5. Three weeks' notice with a list of what changes, before any stage that touches plugins or materials.
6. A Babylon build stays tagged and exportable until the last stage's gates pass on a real Android device.
7. A statement of the supported browsers and Android floor, with a clear in-game message for unsupported players.
8. Shader error text, pass labels and capture support as acceptance criteria, not later work.

## Questions for the author

1. Will `Scene`-based plugins get a shim, or a rewrite? What is the interface, and when is it published?
2. Does third-party WGSL using `uniforms.x` keep working?
3. What is the Android floor, and has any real WebGPU phone run the spike? What does a WebGPU-less player see?
4. How do I see a shader error, and a pass's output, in the editor?
5. What is the gate for shader edit to picture, and for cold-load wait?
6. If the wgpu async-pipeline patch isn't merged by the time stage 1 ends, what ships?
7. Are my saved materials and scenes format-stable?
8. Does the worker option (0827:167-168, 183-184) change what plugins may touch on the page thread?
