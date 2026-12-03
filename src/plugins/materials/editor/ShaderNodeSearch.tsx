// The Shader Graph's node search (ADR 0046, 0415, 0526, 0676): the graph's properties, the project's sub-graphs and the node
// types for its target, narrowed to those that fit a dropped wire.
import { useMemo } from "preact/hooks";
import { NODES, nodeWorksIn } from "../../../engine/render/shaderGraph/nodes";
import type { ShaderGraph } from "../../../engine/scene/shaderGraph";
import { categoryRank, fitsPending, type PendingWire } from "./shaderGraph/graphEdit";
import { editor, NodeSearchPopup, type Point, type SearchItem } from "../../../editor/sdk";

interface NodeItem extends SearchItem {
  type: string;
  settings?: Record<string, string>;
}

export function NodeSearch(props: { graph: ShaderGraph; subgraphs: string[]; at: Point; pending: PendingWire | null; onPick(type: string, settings?: Record<string, string>): void; onClose(): void }) {
  const { graph, pending } = props;
  const all: NodeItem[] = useMemo(() => {
    const items: NodeItem[] = graph.properties.map((p) => ({ key: `property:${p.name}`, type: "property", label: p.name, category: graph.subgraph ? "Inputs" : "Properties", keywords: `${p.name} property ${p.type}`, settings: { property: p.name } }));
    for (const f of props.subgraphs) {
      const name = editor.assets.fileName(f).replace(/\.shadersubgraph\.json$/i, "");
      items.push({ key: `subgraph:${f}`, type: "subgraph", label: name, category: "Sub Graphs", keywords: `${name} sub graph subgraph`, settings: { subgraph: `asset:${f}` } });
    }
    for (const d of [...NODES].sort((a, b) => categoryRank(a.category) - categoryRank(b.category))) {
      if (d.type === "output" || d.type === "property" || d.type === "subgraph") continue;
      if (!graph.subgraph && !nodeWorksIn(d, graph.target)) continue; // nodes for other targets (ADR 0415), and those fog graphs lack (ADR 0676)
      items.push({ key: d.type, type: d.type, label: d.title, category: d.category, keywords: `${d.title} ${d.category} ${d.keywords ?? ""} ${d.type}` });
    }
    return items;
  }, [graph, props.subgraphs]);
  const fits = (item: NodeItem) => fitsPending(graph, item.type, item.settings, pending);
  const items = useMemo(() => all.filter(fits), [all, pending]);
  return <NodeSearchPopup items={items} at={props.at} onPick={(i) => props.onPick(i.type, i.settings)} onClose={props.onClose} />;
}
