# 0535. Native builds run the engine's TypeScript and game scripts as precompiled bytecode, without a JIT

- **Status:** Proposed
- **Date:** 2026-11-29
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0534, 0539, 0002, 0007, 0010, 0030, 0329, 0332, 0352, 0370

## Context

0534 adds native publishing (Xbox, PlayStation, Switch, PC) as a goal, with a Rust host as the native player. Two
kinds of code have to run there:
- **The engine's TypeScript layer:** the ECS core, World, components, systems and the public `myco` API (0002, 0007)
  are TypeScript today, not only the game's scripts.
- **The game's scripts:** TypeScript importing `"myco"`, linked by the one linker (0329) with its compiler settings
  (0332).

Constraints on consoles:
- **No JIT on PlayStation and Switch.** Generated machine code can't be executed, so V8 and JavaScriptCore can't run at
  full speed. Xbox's rules for JIT in games are narrower than PC's too.
- **Certification:** code is usually loaded from the shipped package, not evaluated from source at run time.

The owner prefers transpiling, precompiling with Hermes or a similar engine, compiling to wasm, or a combination.

What exists:
- **Hermes** (Meta, MIT): a JavaScript engine built for ahead-of-time bytecode. `hermesc` compiles JavaScript to
  bytecode at build time, and the runtime interprets it without a JIT. It ships in React Native on iOS, where JIT is
  also forbidden, and embeds through a C++ interface (JSI).
- **Static Hermes** (Meta, experimental): compiles typed JavaScript (Flow or TypeScript annotations) to native code
  through C, with untyped code falling back to bytecode.
- **QuickJS / QuickJS-ng** (MIT): a small embeddable interpreter with precompiled bytecode; slower than Hermes in
  published comparisons, simpler to port.
- **wasm2c** (WABT, Apache-2.0): turns a wasm module into C, compiled with the platform's own toolchain. This is the
  usual way to run wasm where no runtime may JIT.
- **Porffor** (MIT, experimental): compiles JavaScript ahead of time to wasm or C.
- **AssemblyScript:** a TypeScript-like language compiling to wasm. It's a different language, not TypeScript, so
  the existing API and scripts would need rewriting.

## Decision

We will run the engine's TypeScript and the game's scripts natively as **precompiled bytecode on an embedded engine
with no JIT**, combined with wasm compiled ahead of time and a steady move of hot engine code into Rust:

- **Default path: transpile, then Hermes bytecode.** The one linker (0329) gains a `native` build target. It
  transpiles the engine layer and the scripts as today (decorators lowered by `typescriptTranspile()`), bundles them,
  and runs `hermesc` at export to produce bytecode shipped in the game package. The Rust host embeds the Hermes
  runtime through a C interface over JSI and calls the engine through the same public API (0010).
- **The engine's hot paths move to Rust.** Interpreted code is several times slower than JIT-compiled code
  (estimate; the spike measures it), so the per-frame engine work moves into Rust cores, as navigation, occlusion and
  animation already have: ECS storage and iteration, transforms, and the render scene (0539 stages 2–4). Scripts keep
  their TypeScript API; only the engine's internals move.
- **wasm runs ahead-of-time compiled.** The engine's Rust cores compile natively from the same crates, with no wasm on
  native targets. Third-party wasm modules (audio effects, 0352) are turned into C by wasm2c at export and compiled
  with the platform toolchain, keeping their sandbox.
- **Static Hermes as the later performance tier.** Once it's stable, typed scripts and engine code compile to native
  code through it, and the rest stays bytecode. It's adopted by its own record after a measurement.
- **Spike first.** Before any build work: run the flappy sample and the forest gate scene through Hermes bytecode in a
  minimal desktop Rust host, against Chromium. Measure frame CPU, start-up time, memory, the cost of calls across the
  host boundary, and missing JavaScript features. The spike's result, and whether the default path holds, gets its own
  record.
- **Web builds are unchanged.** The web player, the editor and the Tauri exports keep running in the browser's engine,
  with its JIT.

## Alternatives considered

- **Transpile TypeScript to C++ or Rust.** No maintained tool covers full TypeScript semantics (closures, dynamic
  objects, prototype chains). A restricted subset would change the language scripts are written in. Static Hermes is
  the realistic form of this idea, for typed code.
- **Compile scripts to wasm (Porffor, AssemblyScript, Javy).** Porffor is experimental. AssemblyScript is a different
  language. Javy runs QuickJS inside wasm, which on a console means interpreting the interpreter's wasm through wasm2c.
  Kept open for the spike if Porffor matures.
- **QuickJS instead of Hermes.** It's simpler to port and smaller, but slower, and its bytecode format isn't stable
  across versions. It's the fallback if Hermes can't be built for a platform.
- **Rewrite the engine's TypeScript layer in Rust and keep TypeScript only for scripts.** This is the end state of
  "hot paths move to Rust", but done in one step it's a full engine rewrite with nothing shippable on the way.

## Consequences

**Positive**
- The public API, the scripting model and the editor don't change; a game targets native by choosing an export target.
- Hermes is proven where JIT is forbidden (React Native on iOS) and is MIT-licensed.
- Moving hot engine code into Rust speeds web builds too, and matches 0539's stages.

**Negative / costs**
- Script and engine code that stays in TypeScript runs slower on consoles than on the web; games heavy in script
  logic feel it most.
- Hermes needs building with each console's toolchain. Its C++ code and the JSI layer are ours to port and maintain
  per platform.
- Two JavaScript engines to test against (browser engines, Hermes), and Hermes' feature gaps to track.
- A larger Rust surface: the ECS core moving to Rust is a major project in itself.

## Deprecates

Nothing.

## Open questions

- Hermes' feature gaps against the engine and scripts: `Proxy`, `WeakRef`, `Intl` (ICU messages, 0356), and how
  standard decorators look after lowering.
- How the native host exposes engine services (physics, audio, input) to the TypeScript layer: through Hermes' host
  objects or a flat C interface.
- Which engine systems move to Rust first, by the spike's profile.
- Debugging native builds: Hermes supports the Chrome DevTools protocol, which needs checking from a console dev kit.

## References

- Hermes: https://github.com/facebook/hermes (bytecode, JSI); Static Hermes in the same repository.
- WABT's wasm2c: https://github.com/WebAssembly/wabt/tree/main/wasm2c
- QuickJS-ng: https://github.com/quickjs-ng/quickjs; Porffor: https://github.com/CanadaHonk/porffor
