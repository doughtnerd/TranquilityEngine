# Render program: ground rules for every worker

1. **Base.** Check HEAD is the commit your brief names, or a descendant. If not, run
   `git checkout -b <your branch> <sha>`.
2. **Read first:**
   - `CLAUDE.md`
   - `.claude/skills/architecture/SKILL.md`
   - the ADRs your brief names
   - `docs/architecture/render-queue-audit.md` for M1
3. **Shell in a worktree.** Run commands from the worktree root with relative paths, one command per call. No
   `cd /abs && …` chains, no `git -C`, no heredocs that write files: use the edit tools. Never write under the main
   checkout's path.
4. **Commit early and often** (WIP is fine). Containers restart.
5. **Checks:**
   - `npm run typecheck`
   - `npx vitest run <test files>`: your new or edited test files and the tests of the modules you changed, named
     explicitly. Never `vitest related` (it walks the whole graph and takes the machine). On ENOTEMPTY at start-up,
     wait 20 s and rerun.
   - Before `npm run typecheck`, set `NODE_OPTIONS=--max-old-space-size=6144`.
   - the guard tests: `src/engine/tests/babylonImports.test.ts`, `src/engine/tests/domainImports.test.ts`,
     `src/engine/tests/coreImports.test.ts`, and any guard your brief names
   - **Never `git stash` during a merge** (it drops the merge). To prove a test fails before, revert the source file
     alone with `git show <base>:<path>`, run, restore.
   - **No timing benches in the container** (owner's rule): software WebGPU runs at seconds a frame and other agents
     skew it. Prove performance work with unit tests or deterministic counters (draws, allocations, dirty marks), and
     give the owner the laptop command.
   - **Never Playwright**, never the full Vitest suite, never `test:e2e`.
6. **Tests go through the real interface** (CLAUDE.md): no test-only exports, members, flags or hooks.
   - A bug fix or new behaviour gets a test, and you prove it fails without the change (revert the source, run it,
     restore) and say so in your report.
   - Test every option a setting offers, not only the default.
7. **Babylon** is imported module by module (`@babylonjs/core/…/x.js`), never from the barrel. Babylon, three.js,
   Rapier and Howler never appear in the public API.
8. **Performance** (owner's goal: as close to zero per-frame allocation as possible):
   - No per-frame closures, arrays, object spreads or generators in hot paths.
   - Cache per material or per mesh; reuse buffers.
9. **Rendering references** (ADR 0779 §6): cite the reference you follow (a Godot file and lines, Unreal or HDRP docs,
   a paper) in the code comment or ADR "As built" notes. Godot (MIT) can be read and ported with attribution. Unreal's
   source must not be copied.
10. **Files.** Touch only your brief's files. Coordinator-owned files (leave them alone; put suggested text in your
    report instead):
    - `package.json`, `package-lock.json`
    - `docs/README.md`
    - `docs/architecture/implementation-status.md`
    - `docs/plans/*`
    - the ADR files (except where your brief grants an "As built" edit)
11. **Report:**
    - branch and commits
    - what was done
    - numbers (draws, ms, sizes) where relevant
    - checks run and their results
    - deviations from the brief
    - decisions the owner might want to review
12. **WebGL2 is a target, not an afterthought.** Two merges broke every WebGL2 PBR or post shader while WGSL tests
    passed. Test the GLSL text too (`src/engine/tests/pbrShaderSource.ts` makes either language).
    - KSL refuses names GLSL ES 3.00 reserves (`half`, `sample`, `filter`, `input`, `output`…).
    - KSL also refuses names WGSL reserves (`from`, `target`, `type`, `set`…): the other direction breaks WebGPU only.
    - Shader tests force `supportsUniformBuffers` on as well as off: NullEngine has no uniform buffers, and real
      devices spell light values `light{X}.vLightData`, not `vLightData{X}`.
    - Babylon's "!"-regex material-plugin injections end every replacement with a newline. Never leave a `;` alone on
      the next line: WebGL2's processing drops it (see `babylon/mipBias.ts`).
