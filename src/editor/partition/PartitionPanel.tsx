// The World Partition panel (ADR 0786 §1.8, T26): the open scene's build (current or stale), Build, the problems the
// classifier found and what went static, and a top-down map of the grid: cells coloured by content (bytes) or, while
// playing, by streaming state; HLOD proxies by layer. Click a cell to select its nodes.
import { useEffect, useState } from "preact/hooks";
import { liveWorlds } from "../../engine/editor";
import { partitionWorld } from "../../engine/scene/partition/runtime";
import { select } from "../inspectorTarget";
import { currentProject, docVersion, openScene, playing, playState } from "../state";
import { EmptyState } from "../widgets/EmptyState";
import { Panel } from "../widgets/panel/Panel";
import { buildScenePartition, currentPartitionHash, loadCachedPartition, sceneBuilds, scenePartitionSettings, type SceneBuild } from "./partitionBuilds";
import { cellNodeKeys, partitionMap, stateName, STATE_TOKENS, HLOD_TOKENS, type PartitionColouring } from "./partitionView";
import "./partition.css";

export function PartitionPanel() {
  docVersion.value; // the scene's settings and nodes
  const scene = openScene.value;
  const project = currentProject.value;
  const builds = sceneBuilds.value;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [colouring, setColouring] = useState<PartitionColouring>("content");
  const [, setTick] = useState(0);
  const isPlaying = playState.value === "playing";
  // While playing, the map follows the streaming states a few times a second.
  useEffect(() => {
    if (!isPlaying) return;
    const id = setInterval(() => setTick((t) => t + 1), 250);
    return () => clearInterval(id);
  }, [isPlaying]);
  const path = scene?.path ?? null;
  useEffect(() => {
    if (path && project && !sceneBuilds.peek().has(path)) void loadCachedPartition(project, path).catch(() => null);
  }, [path, project]);
  if (!scene || !project) return <Panel><EmptyState compact title="No scene open" /></Panel>;
  const settings = scenePartitionSettings(scene.path);
  if (!settings)
    return (
      <Panel>
        <EmptyState compact title="This scene isn't partitioned" body="Turn on World Partition in the scene's settings (settings.partition) to stream it as a grid of cells." />
      </Panel>
    );
  const build = builds.get(scene.path) ?? null;
  const stale = build ? build.hash !== currentPartitionHash(project, scene.path) : true;
  const run = async () => {
    setBusy(true);
    setError(null);
    try {
      await buildScenePartition(project, scene.path);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const runtime = isPlaying ? (playing.value ? liveWorlds(playing.value.engine).map((w) => partitionWorld(w).runtime).find((r) => r !== null) ?? null : null) : null;
  const effective: PartitionColouring = colouring === "state" && !runtime ? "content" : colouring;
  const report = build?.build?.report ?? null;
  return (
    <Panel>
      <div class="partition-panel">
        <div class="partition-head">
          <span class={`partition-status ${build ? (stale ? "stale" : "current") : "none"}`}>{build ? (stale ? "Build is stale" : "Build is current") : "Not built"}</span>
          <button type="button" class="partition-build" disabled={busy || isPlaying} onClick={run} title="Build the open scene's partition: cells, the persistent scene, the manifest and its HLOD proxies, cached in .myco/partition">
            {busy ? "Building…" : build ? "Rebuild" : "Build"}
          </button>
          <select aria-label="Colour cells by" value={effective} onChange={(e) => setColouring((e.currentTarget as HTMLSelectElement).value as PartitionColouring)}>
            <option value="content">Content (bytes)</option>
            <option value="state" disabled={!runtime}>Streaming state (play)</option>
            <option value="hlod">HLOD layers</option>
          </select>
        </div>
        {error && <p class="partition-error" role="alert">{error}</p>}
        {build && (
          <p class="partition-summary">
            {build.manifest.cells.length} cells, {(build.bytes / 1024).toFixed(1)} KB
            {report && `, ${report.drawRows} draw rows, ${report.actorNodes} actor nodes, ${report.persistentNodes} persistent nodes, ${report.staticNodes.length} went static`}
            {build.manifest.hlodCells.length > 0 && `, ${build.manifest.hlodCells.length} HLOD proxies`}
          </p>
        )}
        {build?.hlod && build.hlod.length > 0 && (
          <ul class="partition-hlod-report" aria-label="HLOD layers">
            {build.hlod.map((l) => (
              <li key={l.layer}>
                {l.skipped
                  ? `${l.layer} (${l.builder}): ${l.skipped}`
                  : `${l.layer} (${l.builder}): ${l.proxies} proxies, ${l.triangles.toLocaleString()} of ${l.sourceTriangles.toLocaleString()} triangles${l.textureBytes ? `, ${(l.textureBytes / (1024 * 1024)).toFixed(1)} MB of atlases` : ""}, ${(l.ms / 1000).toFixed(1)} s`}
              </li>
            ))}
          </ul>
        )}
        {report && report.problems.length > 0 && (
          <ul class="partition-problems" aria-label="Problems">
            {report.problems.map((p) => (
              <li key={`${p.node}:${p.message}`}>{p.message}</li>
            ))}
          </ul>
        )}
        {build && <PartitionMapView build={build} colouring={effective} state={runtime ? (i) => runtime.service.cellState(i) : null} />}
      </div>
    </Panel>
  );
}

function PartitionMapView(props: { build: SceneBuild; colouring: PartitionColouring; state: ((cell: number) => number) | null }) {
  const { build, colouring, state } = props;
  const map = partitionMap(build.manifest);
  const [x0, z0, x1, z1] = map.extent;
  const pad = Math.max(x1 - x0, z1 - z0) * 0.02;
  const pick = (key: string) => {
    const c = build.build?.classification;
    if (!c || !build.scene) return;
    const keys = cellNodeKeys(c, build.scene, key);
    if (keys.length) select(keys, keys[keys.length - 1]);
  };
  return (
    <svg class="partition-map" role="img" aria-label="Partition map" viewBox={`${x0 - pad} ${z0 - pad} ${x1 - x0 + 2 * pad} ${z1 - z0 + 2 * pad}`} preserveAspectRatio="xMidYMid meet">
      {colouring !== "hlod" &&
        map.cells.map((c) => {
          const cls = colouring === "state" && state ? `pm-${STATE_TOKENS[stateName(state(c.index))]}` : "pm-content";
          const share = colouring === "content" && map.maxBytes > 0 ? 0.15 + 0.75 * (c.bytes / map.maxBytes) : undefined;
          return (
            <rect key={c.key} class={`partition-cell ${cls} level-${c.level}`} x={c.square[0]} y={c.square[1]} width={c.square[2] - c.square[0]} height={c.square[3] - c.square[1]} style={share !== undefined ? { fillOpacity: share } : undefined} onClick={() => pick(c.key)}>
              <title>{`${c.key}: ${(c.bytes / 1024).toFixed(1)} KB${c.layers.length ? `, layers ${c.layers.join(", ")}` : ""}${state ? `, ${stateName(state(c.index))}` : ""}`}</title>
            </rect>
          );
        })}
      {colouring === "hlod" &&
        map.hlod.map((h) => (
          <rect key={`${h.layer}:${h.key}`} class={`partition-hlod pm-${HLOD_TOKENS[h.layer % HLOD_TOKENS.length]}`} x={h.square[0]} y={h.square[1]} width={h.square[2] - h.square[0]} height={h.square[3] - h.square[1]}>
            <title>{`HLOD layer ${h.layer}, ${h.key}`}</title>
          </rect>
        ))}
    </svg>
  );
}
