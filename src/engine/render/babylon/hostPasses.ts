/**
 * @internal The render interface's custom passes on the Babylon backend (ADR 0827 §2.2 `[E7]`, stage (a)): `PassHost` as
 * a registry of declared passes, each named by a `PassId` from a table this module owns (`hostHandles.ts`).
 *
 * A `PassSpec` names a shader-pack module and entry (§6), which only the render core runs: Babylon has no shader pack, so
 * on this backend a declared pass is recorded (its spec, whether it is enabled) and draws nothing. The passes the
 * built-in drawers need (the sky's bake, the water's reflection, the UI's layers) stay inside those drawers
 * (`makeBuiltin`) until their content kinds move to the core (stage (d)); a declared pass is warned about once, so a
 * feature that relies on one on this backend is seen.
 *
 * Renderer-neutral: no Babylon here.
 */
import type { PassId } from "../feature/ids";
import type { PassHost, PassSpec } from "../feature/passes";
import { HandleTable } from "./hostHandles";

/** A declared pass as this backend keeps it. */
interface DeclaredPass {
  readonly spec: PassSpec;
  enabled: boolean;
}

/** Passes declared at once, at most. */
const CAPACITY = 4096;

/** See the file's header. */
export class DeclaredPasses implements PassHost {
  private readonly table = new HandleTable<DeclaredPass>(CAPACITY);
  private readonly names = new Set<string>();

  constructor(private readonly warnOnce: (key: string, message: string) => void) {}

  declare(spec: PassSpec): PassId {
    if (!spec.name) throw new Error("[myco] passes.declare: a pass needs a name (its label and its passMs key)");
    if (this.names.has(spec.name)) throw new Error(`[myco] passes.declare: a pass named "${spec.name}" is declared already`);
    const id = this.table.alloc({ spec, enabled: true }) as PassId;
    if (id === 0) throw new Error(`[myco] passes.declare: more than ${CAPACITY} passes at once`);
    this.names.add(spec.name);
    this.warnOnce(`passes.declare.${spec.name}`, `[myco] the pass "${spec.name}" (${spec.module}:${spec.entry}) is declared, but the Babylon backend runs no shader-pack passes: it draws nothing until the render core does (ADR 0827)`);
    return id;
  }

  setEnabled(p: PassId, on: boolean): void {
    const pass = this.table.get(p);
    if (pass) pass.enabled = on;
  }

  /** Forget every declared pass (the host goes). */
  dispose(): void {
    this.table.forEach((_pass, id) => this.table.free(id));
    this.names.clear();
  }
}
