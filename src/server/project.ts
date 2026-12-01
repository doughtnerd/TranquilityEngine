/**
 * The dedicated server's project code (T14): the project folder (read by `node/projectFolder.ts`, ADR 0507) has its
 * scripts (`scripts/**\/*.ts`, ADR 0030) compiled and loaded so they register their components, systems, RPCs and
 * inputs before the Engine starts.
 *
 * Scripts link through the project code linker's memory target (ADR 0329), as in the editor: in
 * Node it imports each compiled script from a `data:` URL, with `"myco"` pointing at this
 * process's engine. So the server and the editor compile scripts the same way.
 */
import { setScriptAssetRefs, withScriptRegistrations } from "../engine/editor";
import { nodePackageSource } from "../node/packages";
import { ProjectFolderError, readProject, type ProjectFolder } from "../node/projectFolder";
import * as engine from "../myco";
import type { ScriptProblem } from "../projectCode/compile";
import { link, type Linked } from "../projectCode/linker";
import { MemoryTarget } from "../projectCode/memoryTarget";
import type { RuntimePlugin } from "../plugins/runtimeContext";
import { planPluginCode, toRuntimePlugin } from "../plugins/thirdParty";

/** A bad project folder, bootstrap or listen address: the message says what's wrong, for the command line. */
export class ServerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ServerError";
  }
}

/** The project folder at `dir`, for the server: a bad folder is a `ServerError`. */
export async function readServerProject(dir: string): Promise<ProjectFolder> {
  try {
    return await readProject(dir);
  } catch (err) {
    throw err instanceof ProjectFolderError ? new ServerError(err.message) : err;
  }
}

/** The server's link target (ADR 0329): what its scripts loaded, with `"myco"` this process's engine. */
const target = new MemoryTarget(engine);

/**
 * Load the project's scripts and its enabled third-party plugins' runtime halves (ADR 0139), minus
 * plugins marked `server: false` and those that need one (`notices` says which of these, ADR 0647), and return those
 * halves for the server to activate (registrations
 * replace any with the same id, so loading again, in tests, is fine). Any problem is a `ServerError`
 * listing them: a refused plugin, a script that fails, a plugin entry that can't be bundled, or an
 * entry that exports no `activate`. A server missing a system or RPC would run the wrong game, or
 * reject every client in the handshake.
 */
export async function loadProjectCode(project: ProjectFolder): Promise<{ loaded: readonly string[]; plugins: RuntimePlugin[]; notices: readonly string[] }> {
  const packages = nodePackageSource(project.root, "production");
  const plan = await planPluginCode({ json: project.json, code: project.scripts, packages: packages.files, disabled: project.settings.plugins?.disabled, assets: project.files }, { editor: false, server: true });
  if (plan.problems.length > 0) throw new ServerError(`Some plugins in "${project.root}" can't load:\n${describeProblems(plan.problems.map((p) => ({ path: p.where, message: p.message })))}`);
  let linked: Linked<void> | undefined;
  await withScriptRegistrations(async () => {
    linked = await link({ code: plan.code, json: project.json, packages, extraEntries: plan.npmEntries, isAsset: (p) => project.assets.has(p) }, target);
  });
  const { loaded, problems, assetRefs } = linked!;
  setScriptAssetRefs(assetRefs); // warmed with every scene load (ADR 0080), as in the editor and the player
  if (problems.length > 0) throw new ServerError(`Some scripts in "${project.root}" didn't load:\n${describeProblems(problems)}`);
  const plugins: RuntimePlugin[] = [];
  for (const p of plan.runtime) {
    try {
      plugins.push(toRuntimePlugin(p.manifest, p.runtime!, (await target.pluginModule(p, "runtime"))!));
    } catch (err) {
      throw new ServerError(`The plugin ${p.manifest.name} (${p.where}) didn't load: ${(err as Error).message}`);
    }
  }
  return { loaded, plugins, notices: plan.notices.map((n) => `${n.message} (${n.where})`) };
}

/** A loaded script's exports (for a code bootstrap's `bootstrap` function). */
export function scriptExports(path: string): Promise<Record<string, unknown>> {
  return target.scriptModule(path);
}

function describeProblems(problems: readonly ScriptProblem[]): string {
  return problems.map((p) => `  - ${p.path}: ${p.message}`).join("\n");
}
