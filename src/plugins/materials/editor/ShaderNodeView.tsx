// A Shader Graph node on the canvas (ADR 0046, 0048, 0526): its header and preview, its ports, and the inline fields of
// its unconnected inputs and its settings. It renders its props and commits the graph edits it's given.
import { useRef } from "preact/hooks";
import { nodeDef, type PortDef, type SettingDef, type ValueType } from "../../../engine/render/shaderGraph/nodes";
import { portRef, type GraphNode, type InputValue, type ShaderGraph } from "../../../engine/scene/shaderGraph";
import { Color } from "../../../engine";
import { setInput, setPreview, setSetting } from "./shaderGraph/graphEdit";
import { HEADER, PREVIEW, ROW, inlineFields, nodeTitle, settingValue, type NodeBox } from "./shaderGraph/nodeLayout";
import { TEXTURE_SLOT, numberValue } from "./ShaderPropertyValue";
import { AssetPicker, ColorField, type ValueReport, NO_DRAG, NO_PAN, NO_WHEEL, handleProps, px, useNodeDrag, type GraphDragHooks, type Point } from "../../../editor/sdk";

/** A port's or wire's colour class by its value type (a dynamic one is drawn as a float). */
export const cssType = (t: ValueType | "dynamic") => `t-${t === "dynamic" ? "float" : t}`;

export function NodeView(props: {
  node: GraphNode;
  graph: ShaderGraph;
  box: NodeBox;
  at: Point;
  selected: boolean;
  problems?: string[];
  dynamic: ValueType;
  portTypes: Record<string, ValueType>;
  connected: ReadonlySet<string>;
  flowId: string;
  /** The open graph's path (a sub-graph's own Sub Graph slot leaves it out). */
  path: string;
  readOnly: boolean;
  onDown(e: PointerEvent, id: string): void;
  onPortDown(e: MouseEvent, node: string, port: string, side: "input" | "output"): void;
  commit(g: ShaderGraph, drag?: boolean): void;
  drag: GraphDragHooks;
}) {
  const { node, graph, box, at, dynamic } = props;
  const el = useRef<HTMLDivElement>(null);
  useNodeDrag(el, node.id, props.readOnly, props.drag);
  const def = nodeDef(node.type);
  const title = nodeTitle(node);
  return (
    <div
      ref={el}
      class={`sg-node ${NO_PAN}${props.selected ? " selected" : ""}${props.problems?.length ? " has-problem" : ""}${node.type === "output" ? " output" : ""}`}
      style={{ left: px(at.x), top: px(at.y), width: px(box.width), height: px(box.height) }}
      data-node={node.id}
      aria-label={`${title} node`}
      title={props.problems?.join("\n")}
      onPointerDown={(e) => props.onDown(e, node.id)}
    >
      <div class={`sg-node-header cat-${(def?.category ?? "Input").toLowerCase()}`} style={{ height: px(HEADER) }}>
        <span class="sg-node-title">{title}</span>
        {node.type !== "output" && node.type !== "property" && (box.previewTop !== null || node.preview === false) && (
          <button class={`sg-preview-toggle ${NO_DRAG}`} title={node.preview === false ? "Show the preview" : "Hide the preview"} aria-label={`${node.preview === false ? "Show" : "Hide"} ${title} preview`} disabled={props.readOnly} onClick={() => props.commit(setPreview(graph, node.id, node.preview === false))}>
            {node.preview === false ? "▸" : "▾"}
          </button>
        )}
      </div>
      {box.previewTop !== null && <canvas class="sg-node-preview" data-preview={node.id} width={PREVIEW - 8} height={PREVIEW - 8} style={{ top: px(box.previewTop), left: px((box.width - (PREVIEW - 8)) / 2) }} aria-label={`${title} preview`} />}
      {box.rows.map((r, i) => {
        const top = HEADER + i * ROW;
        if (r.kind === "output") {
          const t = props.portTypes[portRef(node.id, r.port.id)] ?? "float";
          return (
            <div key={`o-${r.port.id}`} class="sg-row out" style={{ top: px(top), height: px(ROW) }}>
              <span class="sg-label">{r.port.label}</span>
              <span {...handleProps(props.flowId, node.id, r.port.id, "output")} class={`${handleProps(props.flowId, node.id, r.port.id, "output").class} sg-port ${cssType(t)}`} title={`${r.port.label} (${t})`} onMouseDown={(e) => props.onPortDown(e, node.id, r.port.id, "output")} />
            </div>
          );
        }
        if (r.kind === "input") {
          const ref = portRef(node.id, r.port.id);
          const connected = props.connected.has(ref);
          const t = r.port.type === "dynamic" ? dynamic : r.port.type;
          return (
            <div key={`i-${r.port.id}`} class={`sg-row in${connected ? " connected" : ""}`} style={{ top: px(top), height: px(ROW) }}>
              <span {...handleProps(props.flowId, node.id, r.port.id, "input")} class={`${handleProps(props.flowId, node.id, r.port.id, "input").class} sg-port ${cssType(t)}${connected ? " filled" : ""}`} title={`${r.port.label} (${t})`} onMouseDown={(e) => props.onPortDown(e, node.id, r.port.id, "input")} />
              <span class="sg-label">{r.port.label}</span>
              {!connected && <InlineValue node={node} port={r.port} dynamic={dynamic} readOnly={props.readOnly} onValue={(v, drag) => props.commit(setInput(graph, node.id, r.port.id, v), drag)} />}
            </div>
          );
        }
        return (
          <div key={`s-${r.setting.id}`} class="sg-row setting" style={{ top: px(top), height: px(ROW) }}>
            <SettingField node={node} setting={r.setting} graph={graph} path={props.path} readOnly={props.readOnly} onValue={(v, drag) => props.commit(setSetting(graph, node.id, r.setting.id, v), drag)} />
          </div>
        );
      })}
    </div>
  );
}

const rgbToHex = (v: readonly number[]) => new Color(v[0] ?? 1, v[1] ?? 1, v[2] ?? 1).toHex();
const hexToRgb = (hex: string): number[] => {
  const c = Color.from(hex);
  return [c.r, c.g, c.b];
};

/** An unconnected input's value: number fields, a colour picker for colour inputs, or the built-in it reads. */
function InlineValue(props: { node: GraphNode; port: PortDef; dynamic: ValueType; readOnly: boolean; onValue: ValueReport<InputValue> }) {
  const { node, port, dynamic } = props;
  const label = `${nodeTitle(node)} ${port.label}`;
  if (port.bind) return <span class="sg-bind">{port.bind === "uv" ? "UV0" : port.bind.replace(/([A-Z])/g, " $1").toLowerCase()}</span>;
  if (port.type === "texture") return null;
  const value = node.inputs?.[port.id] ?? port.default ?? 0;
  if (port.color) {
    const rgb = Array.isArray(value) ? value : [value, value, value];
    return <ColorField class={`sg-color ${NO_DRAG}`} label={label} disabled={props.readOnly} value={rgbToHex(rgb)} onValue={(hex, drag) => props.onValue(hexToRgb(hex), drag)} />;
  }
  const n = inlineFields(port, false, dynamic);
  const values = Array.from({ length: n }, (_, i) => (Array.isArray(value) ? value[i] ?? 0 : value));
  return (
    <span class="sg-fields">
      {values.map((v, i) => (
        <input
          key={i}
          type="number"
          step={0.1}
          class={`${NO_DRAG} ${NO_WHEEL}`}
          aria-label={n > 1 ? `${label} ${"XYZW"[i]}` : label}
          disabled={props.readOnly}
          value={+v.toFixed(4)}
          onChange={(e) => {
            const x = numberValue(e);
            if (!Number.isFinite(x)) return;
            if (n === 1) props.onValue(x, false);
            else props.onValue(values.map((old, j) => (j === i ? x : old)), false);
          }}
        />
      ))}
    </span>
  );
}

function SettingField(props: { node: GraphNode; setting: SettingDef; graph: ShaderGraph; path: string; readOnly: boolean; onValue: ValueReport<string> }) {
  const { node, setting, graph } = props;
  const value = settingValue(node, setting);
  const label = `${nodeTitle(node)} ${setting.label}`;
  const select = (options: { value: string; label: string }[]) => (
    <select class={`${NO_DRAG} ${NO_WHEEL}`} aria-label={label} disabled={props.readOnly} value={value} onChange={(e) => props.onValue((e.currentTarget as HTMLSelectElement).value, false)}>
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
  let field;
  if (setting.kind === "select") field = select((setting.options ?? []).map((o) => ({ value: o, label: o[0].toUpperCase() + o.slice(1) })));
  else if (setting.kind === "subgraph")
    field = <AssetPicker class={`${NO_DRAG} ${NO_WHEEL}`} label={label} kinds={["shadersubgraph"]} accepts={(f) => f !== props.path} none="(pick a sub-graph)" value={value} disabled={props.readOnly} onCommit={(v) => props.onValue(v, false)} />;
  else if (setting.kind === "property") field = select([{ value: "", label: "(pick a property)" }, ...graph.properties.map((p) => ({ value: p.name, label: p.name }))]);
  else if (setting.kind === "keyword") field = select([{ value: "", label: "(pick a keyword)" }, ...(graph.keywords ?? []).map((k) => ({ value: k.name, label: k.name }))]);
  else if (setting.kind === "texture")
    field = <AssetPicker class={`${NO_DRAG} ${NO_WHEEL}`} label={label} kinds={TEXTURE_SLOT} none="White" value={value} disabled={props.readOnly} onCommit={(v) => props.onValue(v, false)} />;
  else if (setting.kind === "diffusion")
    field = <AssetPicker class={`${NO_DRAG} ${NO_WHEEL}`} label={label} kinds={["diffusion"]} none={graph.target === "subsurface" ? "Skin (built-in)" : "None (inline scattering)"} value={value} disabled={props.readOnly} onCommit={(v) => props.onValue(v, false)} />;
  else if (setting.kind === "color") field = <ColorField class={NO_DRAG} label={label} disabled={props.readOnly} value={value} onValue={props.onValue} />;
  else field = <input type="text" class={NO_DRAG} aria-label={label} disabled={props.readOnly} value={value} onChange={(e) => props.onValue((e.currentTarget as HTMLInputElement).value, false)} />;
  return (
    <>
      <span class="sg-label">{setting.label}</span>
      {field}
    </>
  );
}
