// The core viewport tools: scene view tools for Components the engine itself owns (no plugin enables or disables them),
// registered through the same contributions plugins' tools use (ADR 0138), the way `assetKinds.builtin.ts` registers the
// core asset kinds. `main.tsx` registers them at boot. Each tool that edits components brings its Edit toggle (ADR 0266).
import { componentEditToggle } from "./componentEditToggle";
import { componentHeaderActions, viewportTools, type ViewportToolContribution } from "./contributions";
import { planarProbeTool } from "./planarProbeGizmo";

/** Every core tool, in the order they register: the planar reflection probe's mirror (ADR 0785 §1). */
const CORE_VIEWPORT_TOOLS: readonly ViewportToolContribution[] = [planarProbeTool as ViewportToolContribution];

/** Register the core viewport tools. Returns a function that removes them again (for tests). */
export function registerCoreViewportTools(): () => void {
  const undo = CORE_VIEWPORT_TOOLS.flatMap((tool) => [viewportTools.register(tool), ...(tool.editsComponents ? [componentHeaderActions.register(componentEditToggle(tool))] : [])]);
  return () => undo.forEach((u) => u());
}
