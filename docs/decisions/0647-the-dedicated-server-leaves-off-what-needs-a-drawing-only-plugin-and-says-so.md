# 0647. The dedicated server leaves off what needs a drawing-only plugin, and says so

- **Status:** Accepted
- **Date:** 2026-12-01
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0133, 0135, 0139, 0144, 0275, 0374, 0601

## Context

ADR 0601 left an open question: on the dedicated server, a runtime half that needs a `server: false` (drawing-only) plugin. Wave 33 found that the two kinds of dependency behaved differently and neither said anything:

- **Third-party dependency.** `planPluginCode` left the drawing-only plugin out of the server's code but kept its dependent. The server's plugin set then never saw the dependency, so `resolveEnabledPlugins` counted the dependent as off and the stub unclaimed its Components. The plugin was compiled and loaded, then left off with no message.
- **First-party dependency** (`myco.sky`, `myco.materials`, …). The dependency was listed but off, and the dependent was activated anyway. That broke the activator's rule that a half's dependencies are active (a test even pinned it).

The review also found two error-isolation gaps in the runtime half's lifecycle:

- A runtime half that threw before claiming its Components left them registered. Their decorators registered them on import, or activation registered them again because the plugin had been off. Scenes then loaded those Components as present for a plugin that wasn't running (the editor keeps going after a failure).
- A deactivation ran its undos in turn and stopped at the first one that threw, leaving the rest registered forever. Such an undo can be another plugin's code, through a contribution point's `register`. The half was already marked inactive, so nothing would undo them later.

## Decision

- **`server: false` is inherited through hard dependencies.** `serverOffPlugins(manifests)` in `src/plugins/enabled.ts` is a pure function of the manifests. It returns `Map<name, cause>`: each plugin whose manifest says `server: false` (the cause is the plugin itself), plus each plugin that needs one, directly or through others (the cause is the drawing-only plugin behind it). Optional dependencies never count: those plugins run without them (ADR 0374).
- **Both server steps use it.** `planPluginCode` with `server: true` leaves those plugins out of `loaded`, `runtime`, `code` and `npmEntries`. The plugin set with `host.server` treats their runtime halves as off, so the stub unclaims their Components. A plugin is never loaded on the server and then dropped there.
- **A notice, not a refusal.** A plugin left off only because of what it needs (cause ≠ itself) gets the notice `"<name> doesn't run on the dedicated server: it needs <cause>, which is drawing-only (server: false)"` (`serverOffMessage`). The plan reports it as a new field, `PluginCodePlan.notices`, one entry per third-party plugin. The set reports it in `ApplyResult.notices`, which covers first-party dependencies. `loadProjectCode` (server) returns the plan's notices and `startServer` logs them. `activateGamePlugins` now returns its apply's notices, and the server logs those too.
- **A runtime half that fails to activate runs as off.** After the rollback, the set runs the half's disabled stub, so its Components go missing like an off plugin's. A stub that throws as well adds no second problem.
- **Deactivation runs every undo.** `deactivateRuntimePlugin` keeps going when an undo throws, then rethrows the first error, which the set reports as "failed to deactivate". When an activation fails, its rollback swallows any undo error and rethrows the activation's own error.

## Alternatives considered

- **Refuse at load** (a plan problem, which stops the server). Rejected: `server: false` already means "fine to leave off on the server", and a game author can't change an npm plugin's manifest. Refusing would make a project that runs in the player unrunnable on the server.
- **Keep activating the dependent without its dependency** (the old first-party behaviour). Rejected: it breaks the activator's contract, and for third-party dependencies the set has no manifest to judge by.

## Consequences

**Positive**
- First- and third-party dependencies follow one rule on the server, and the operator sees a log line for each plugin left off.
- The server no longer compiles code it won't run.
- A plugin that fails or throws while deactivating can't leave registrations behind.

**Negative / costs**
- Behaviour change: on the server, a plugin whose hard dependency is drawing-only is now off. Before, a first-party dependency let it activate. No first-party plugin depends on a drawing-only one.
- Behaviour change: in the editor, a plugin whose runtime half threw now has its Components missing (scenes keep their data, as for any missing Component).
- `PluginCodePlan` has a new field, `notices`. `activateGamePlugins` returns notices instead of `void`.

## Deprecates

The plugin-set test "a plugin needing a server: false plugin still activates on the server" (replaced).

## Open questions

- **Notices on the player.** The player ignores the notices `activateGamePlugins` returns (optional dependencies it runs without). Showing them in a development build's console is left open.
- **Editor halves during Play.** With `keepRuntime` (a script reload during Play), the set activates the editor half of a newly loaded plugin before its runtime half, which waits for Stop. `pluginSet.test.ts` pins this. Whether an editor half should wait for its runtime half is left open.

## References

- As built: `src/plugins/enabled.ts` (`serverOffPlugins`, `serverOffMessage`), `src/plugins/thirdParty.ts` (`planPluginCode`, `notices`), `src/plugins/pluginSet.ts` (`wants`, step 3's failure path, step 4), `src/plugins/runtimeContext.ts` (`deactivateRuntimePlugin`), `src/plugins/runtime.ts` (`activateGamePlugins`), `src/server/project.ts`, `src/server/run.ts`.
- Tests: `pluginSet.test.ts`, `thirdParty.test.ts` (the dedicated server), `runtimeContext.test.ts`.
