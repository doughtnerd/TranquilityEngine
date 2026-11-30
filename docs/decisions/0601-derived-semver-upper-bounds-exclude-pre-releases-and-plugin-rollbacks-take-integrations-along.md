# 0601. Derived semver upper bounds exclude pre-releases, and plugin rollbacks take integrations along

- **Status:** Accepted
- **Date:** 2026-11-30
- **Deciders:** Chris Carlson
- **Supersedes:** —
- **Related:** 0139, 0144, 0374, 0133

## Context

Wave 23 reviewed the plugin system's top level (`src/plugins/*.ts`) and `src/engine/boot/`. Three bugs came out of it:

1. **Semver ranges (ADR 0139).** `^1.0.0` became `>=1.0.0 <2.0.0`, and pre-releases sort before their release, so `2.0.0-beta` satisfied `^1.0.0`, and likewise for `~`, x-ranges (`1.x`, `1.2`), partial `<`/`<=` and partial hyphen upper bounds. A breaking pre-release passed an SDK or dependency check.
2. **Plugin set rollback (ADR 0144, 0374).** When a plugin's editor half failed, the set rolled back its runtime half, but an optional dependent whose runtime half had already activated *with* that plugin kept its integration: the runtime pass was over, and the rollback only followed hard dependencies. ADR 0374 says an integration never outlives the plugin it works with.
3. **Disabled runtime halves (ADR 0133).** The stub that unclaims a disabled half's Components ran once per plugin name. After a script reload, a plugin that was still off (a dependency of it failed) had new classes its decorators registered again, and the stub didn't run on them, so scenes loaded its Components as present.

## Decision

- **Derived exclusive upper bounds are the next version's `-0`**, as npm writes them: `^1.2.3` is `>=1.2.3 <2.0.0-0`, `~1.2.3` is `<1.3.0-0`, `1.2` is `>=1.2.0 <1.3.0-0`, `<2` is `<2.0.0-0`, `<=1.2` is `<1.3.0-0`, `1.2.3 - 2.3` is `<=…<2.4.0-0`. A full version written by the author (`<2.0.0`, `<=2.0.0`) is compared as written. Pre-releases are still otherwise compared, not specially matched (ADR 0139 stands): `1.5.0-beta` is inside `^1.0.0`.
- **A rollback follows optional dependents that activated with the failed plugin** (their half's recorded optional signature names it), besides hard dependents. `closeOverDependents(names, half, "all" | "integrated")`: `all` for stale halves and re-activation (as before), `integrated` for rollbacks, so a dependent that already runs without the failed plugin isn't re-activated each apply.
- **An editor-pass failure that rolls back runtime halves of plugins still on restarts the passes** (runtime, then editor), so those runtime halves activate again, before their editor halves, without the failed plugin. Each restart follows a new failure, so it ends. The cycle fallback orders plugins that need a failed one (`orderPlugins(ok, failed)`), and the activation loop skips them as blocked.
- **The disabled stub runs once per plugin's code** (`activate` identity): new code runs its stub again, and the old code's undo is dropped (its classes were replaced and must never be registered again).

## Alternatives considered

- **npm's full pre-release rule** (a pre-release matches only a comparator with the same `x.y.z` and a pre-release) — ADR 0139 chose not to match pre-releases specially; the `-0` bounds fix the real hole without changing that.
- **Re-running the whole of step 3 after any failure** — simpler, but would activate an editor half before its own runtime half.

## Consequences

**Positive**
- An SDK or dependency range never admits the next major's (or minor's, for `~`) pre-release.
- After an editor half fails, no runtime integration with it is left; the notice "X integration unavailable" is now true of both halves.
- A reloaded plugin that is still off keeps its Components missing.

**Negative / costs**
- Behaviour change: a third-party plugin whose `sdk` or `dependencies` range admitted only through such a pre-release is now refused.
- A third-party half whose `activate` is a fresh function on each load (a bound `default.activate`) runs its disabled stub on each apply while it stays off; the stub registers nothing else, so it's harmless.

## Deprecates

Nothing.

## Open questions

- On the dedicated server a runtime half that needs a `server: false` plugin is planned and loaded (`planPluginCode`) but the set leaves it off silently. No first-party plugin is affected; third-party ones should probably be told.

## References

- npm semver range desugaring: https://github.com/npm/node-semver#advanced-range-syntax
- As built: `src/plugins/semver.ts` (`lowest`), `src/plugins/pluginSet.ts` (`rollBack`, `closeOverDependents`, step 3), `src/plugins/runtimeContext.ts` (`disableRuntimePlugin`); tests in `semver.test.ts`, `optionalDependencies.test.ts`, `runtimeContext.test.ts`.
