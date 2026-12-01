// The Shader Graph panel's side cards (ADR 0046, 0048, 0106, 0526): the Blackboard (properties or a sub-graph's inputs),
// the keywords, a sub-graph's outputs and the selected Custom Function. They render their props and commit the graph
// edits of `shaderGraph/graphEdit.ts`.
import { GRAPH_PROPERTY_TYPES, isPortName, type CustomFunction, type FunctionPort, type GraphNode, type GraphPropertyType, type ShaderGraph } from "../../../engine/scene/shaderGraph";
import {
  addFunctionPort,
  addKeyword,
  addSubGraphOutput,
  defaultFunction,
  keywordNameFrom,
  keywordValuesFrom,
  removeFunctionPort,
  removeKeyword,
  removeSubGraphOutput,
  renameFunctionPort,
  renameKeyword,
  renameSubGraphOutput,
  setFunction,
  setFunctionPortType,
  setKeyword,
  setPropertyType,
  setSubGraphOutputType,
  shaderGraphEdits,
  whyNotFunctionPortName,
  whyNotKeywordName,
  whyNotPortName,
  type FunctionSide,
} from "./shaderGraph/graphEdit";
import { PropertyValue } from "./ShaderPropertyValue";
import type { GraphRename } from "./graphRenames";
import { editor } from "../../../editor/sdk";

const PROPERTY_LABELS: Record<GraphPropertyType, string> = { float: "Float", vector2: "Vector 2", vector3: "Vector 3", vector4: "Vector 4", color: "Color", texture: "Texture" };

export function Blackboard(props: { sub: boolean; graph: ShaderGraph; readOnly: boolean; commit(g: ShaderGraph, drag?: boolean): void; renamed(r: GraphRename): void; placeNode(name: string): void }) {
  const { graph, readOnly, commit } = props;
  return (
    <div class="sg-blackboard" aria-label="Properties">
      <div class="sg-blackboard-head">
        <span>{props.sub ? "Inputs" : "Properties"}</span>
        <select
          aria-label="Add property"
          disabled={readOnly}
          value=""
          onChange={(e) => {
            const type = (e.currentTarget as HTMLSelectElement).value as GraphPropertyType;
            (e.currentTarget as HTMLSelectElement).value = "";
            if (type) commit(shaderGraphEdits.addProperty(graph, type).graph);
          }}
        >
          <option value="">+ Add…</option>
          {GRAPH_PROPERTY_TYPES.map((t) => (
            <option key={t} value={t}>
              {PROPERTY_LABELS[t]}
            </option>
          ))}
        </select>
      </div>
      {graph.properties.length === 0 && <p class="sg-hint">{props.sub ? "Inputs are the Sub Graph node's inputs. Add one, then place it in the graph." : "Properties are values each material sets. Add one, then place it in the graph."}</p>}
      {graph.properties.map((p, i) => (
        <div key={p.name} class="sg-property" aria-label={`Property ${p.name}`}>
          <div class="sg-property-row">
            <input
              type="text"
              aria-label="Property name"
              disabled={readOnly}
              value={p.name}
              onChange={(e) => {
                const name = (e.currentTarget as HTMLInputElement).value;
                const why = shaderGraphEdits.whyNotPropertyName(graph, p.name, name);
                if (why) {
                  editor.messages.error(`Can't rename ${p.name}: ${why}.`);
                  (e.currentTarget as HTMLInputElement).value = p.name;
                } else {
                  commit(shaderGraphEdits.renameProperty(graph, p.name, name));
                  props.renamed({ what: "property", from: p.name, to: name });
                }
              }}
            />
            <select aria-label={`${p.name} type`} disabled={readOnly} value={p.type} onChange={(e) => commit(setPropertyType(graph, p.name, (e.currentTarget as HTMLSelectElement).value as GraphPropertyType))}>
              {GRAPH_PROPERTY_TYPES.map((t) => (
                <option key={t} value={t}>
                  {PROPERTY_LABELS[t]}
                </option>
              ))}
            </select>
          </div>
          <div class="sg-property-row">
            <PropertyValue name={p.name} type={p.type} value={p.value} disabled={readOnly} onValue={(v, drag) => commit(shaderGraphEdits.setPropertyValue(graph, p.name, v), drag)} />
          </div>
          <div class="sg-property-row sg-property-actions">
            <button title="Place a node that reads this property" disabled={readOnly} onClick={() => props.placeNode(p.name)}>
              Place
            </button>
            <button title="Move up" aria-label={`Move ${p.name} up`} disabled={readOnly || i === 0} onClick={() => commit(shaderGraphEdits.moveProperty(graph, p.name, -1))}>
              ↑
            </button>
            <button title="Move down" aria-label={`Move ${p.name} down`} disabled={readOnly || i === graph.properties.length - 1} onClick={() => commit(shaderGraphEdits.moveProperty(graph, p.name, 1))}>
              ↓
            </button>
            <button class="danger" title="Remove the property and its nodes" aria-label={`Remove ${p.name}`} disabled={readOnly} onClick={() => commit(shaderGraphEdits.removeProperty(graph, p.name))}>
              ✕
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}

/** The graph's keywords (ADR 0106; a sub-graph's too): on/off or enum switches materials set, each compiling its own variant. */
export function KeywordList(props: { graph: ShaderGraph; readOnly: boolean; commit(g: ShaderGraph): void; renamed(r: GraphRename): void }) {
  const { graph, readOnly, commit } = props;
  const keywords = graph.keywords ?? [];
  const sub = !!graph.subgraph;
  return (
    <div class="sg-blackboard sg-keywords" aria-label="Keywords">
      <div class="sg-blackboard-head">
        <span>Keywords</span>
        <button aria-label="Add keyword" disabled={readOnly} onClick={() => commit(addKeyword(graph).graph)}>
          + Add
        </button>
      </div>
      {keywords.length === 0 && <p class="sg-hint">Keywords are switches a material sets; each combination compiles its own shader. Add one, then use it in a Keyword node.{sub ? " A sub-graph's keywords become the using graph's when it's used (a keyword of the same name the graph declares itself wins)." : ""}</p>}
      {keywords.map((k) => (
        <div key={k.name} class="sg-property" aria-label={`Keyword ${k.name}`}>
          <div class="sg-property-row">
            <input
              type="text"
              aria-label="Keyword name"
              disabled={readOnly}
              value={k.name}
              onChange={(e) => {
                const input = e.currentTarget as HTMLInputElement;
                const name = keywordNameFrom(input.value);
                const why = whyNotKeywordName(graph, k.name, name);
                if (why) {
                  editor.messages.error(`Can't rename the keyword: ${why}.`);
                  input.value = k.name;
                } else {
                  commit(renameKeyword(graph, k.name, name));
                  props.renamed({ what: "keyword", from: k.name, to: name });
                }
              }}
            />
            <select
              aria-label={`${k.name} kind`}
              disabled={readOnly}
              value={k.values ? "enum" : "bool"}
              onChange={(e) => commit(setKeyword(graph, k.name, { values: (e.currentTarget as HTMLSelectElement).value === "enum" ? ["LOW", "HIGH"] : null }))}
            >
              <option value="bool">On / off</option>
              <option value="enum">Enum</option>
            </select>
            <button class="danger" title="Remove the keyword and its nodes" aria-label={`Remove ${k.name}`} disabled={readOnly} onClick={() => commit(removeKeyword(graph, k.name))}>
              Remove
            </button>
          </div>
          {k.values && (
            <div class="sg-property-row">
              <input
                type="text"
                aria-label={`${k.name} values`}
                title="Comma-separated, two or more, upper case; the first is the default"
                disabled={readOnly}
                value={k.values.join(", ")}
                onChange={(e) => {
                  const input = e.currentTarget as HTMLInputElement;
                  const values = keywordValuesFrom(input.value);
                  const next = setKeyword(graph, k.name, { values });
                  if (next === graph) {
                    editor.messages.error("An enum keyword needs two or more distinct upper-case values (letters, digits, _).");
                    input.value = k.values!.join(", ");
                  } else commit(next);
                }}
              />
            </div>
          )}
          <label class="sg-property-row" title="Warm-up compiles every combination, so scripts can switch it at run time">
            <input type="checkbox" aria-label={`${k.name} compile all variants`} disabled={readOnly} checked={k.variants === "all"} onChange={(e) => commit(setKeyword(graph, k.name, { variants: (e.currentTarget as HTMLInputElement).checked ? "all" : "used" }))} />
            <span>Compile all variants (switched by scripts)</span>
          </label>
        </div>
      ))}
    </div>
  );
}

// --- sub-graph outputs and custom functions (ADR 0048) -------------------------------------------------

const PORT_TYPES: FunctionPort["type"][] = ["float", "vec2", "vec3", "vec4", "texture"];

/** A list of named, typed ports: a sub-graph's outputs or a custom function's inputs or outputs. */
function PortList(props: {
  title: string;
  ports: FunctionPort[];
  textures: boolean;
  readOnly: boolean;
  onAdd(): void;
  /** Why port `from` can't be renamed `to`, or null. */
  whyNotName(from: string, to: string): string | null;
  onRename(from: string, to: string): void;
  onType(name: string, type: FunctionPort["type"]): void;
  onRemove(name: string): void;
}) {
  return (
    <div class="sg-ports" aria-label={props.title}>
      <div class="sg-ports-head">
        <span>{props.title}</span>
        <button aria-label={`Add to ${props.title}`} title="Add a port" disabled={props.readOnly} onClick={props.onAdd}>
          +
        </button>
      </div>
      {props.ports.map((p) => (
        <div key={p.name} class="sg-property-row">
          <input
            type="text"
            aria-label={`${props.title} ${p.name} name`}
            disabled={props.readOnly}
            value={p.name}
            onChange={(e) => {
              const name = (e.currentTarget as HTMLInputElement).value;
              const why = props.whyNotName(p.name, name);
              if (why) {
                editor.messages.error(`Can't rename ${p.name}: ${why}.`);
                (e.currentTarget as HTMLInputElement).value = p.name;
              } else props.onRename(p.name, name);
            }}
          />
          <select aria-label={`${props.title} ${p.name} type`} disabled={props.readOnly} value={p.type} onChange={(e) => props.onType(p.name, (e.currentTarget as HTMLSelectElement).value as FunctionPort["type"])}>
            {PORT_TYPES.filter((t) => props.textures || t !== "texture").map((t) => (
              <option key={t} value={t}>
                {t === "texture" ? "Texture" : t}
              </option>
            ))}
          </select>
          <button class="danger" aria-label={`Remove ${p.name}`} title="Remove" disabled={props.readOnly} onClick={() => props.onRemove(p.name)}>
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

/** A sub-graph's outputs: the Sub Graph node's outputs, and its output node's ports. */
export function SubGraphOutputs(props: { graph: ShaderGraph; readOnly: boolean; commit(g: ShaderGraph): void; renamed(r: GraphRename): void }) {
  const { graph, commit } = props;
  return (
    <div class="sg-side-card">
      <PortList
        title="Outputs"
        ports={graph.subgraph!.outputs}
        textures
        readOnly={props.readOnly}
        onAdd={() => commit(addSubGraphOutput(graph))}
        whyNotName={(from, to) => whyNotPortName(to, graph.subgraph!.outputs.map((o) => o.name).filter((n) => n !== from))}
        onRename={(a, b) => {
          commit(renameSubGraphOutput(graph, a, b));
          props.renamed({ what: "output", from: a, to: b });
        }}
        onType={(n, t) => commit(setSubGraphOutputType(graph, n, t))}
        onRemove={(n) => commit(removeSubGraphOutput(graph, n))}
      />
    </div>
  );
}

/** The selected Custom Function node's name, ports and WGSL body. */
export function FunctionEditor(props: { node: GraphNode; graph: ShaderGraph; wgslFiles: string[]; readOnly: boolean; commit(g: ShaderGraph): void }) {
  const { node, graph, commit } = props;
  const f: CustomFunction = node.function ?? defaultFunction();
  const set = (next: CustomFunction, renamed?: Record<string, string>) => commit(setFunction(graph, node.id, next, renamed));
  const side = (key: FunctionSide, title: string) => (
    <PortList
      title={title}
      ports={f[key]}
      textures={key === "inputs"}
      readOnly={props.readOnly}
      onAdd={() => set(addFunctionPort(f, key))}
      whyNotName={(from, to) => whyNotFunctionPortName(f, key, from, to)}
      onRename={(a, b) => {
        const r = renameFunctionPort(f, key, a, b);
        if (r) set(r.fn, r.renamed);
      }}
      onType={(n, t) => set(setFunctionPortType(f, key, n, t))}
      onRemove={(n) => set(removeFunctionPort(f, key, n))}
    />
  );
  return (
    <div class="sg-side-card sg-function" aria-label="Custom Function">
      <div class="sg-blackboard-head">
        <span>Custom Function</span>
      </div>
      <label class="sg-property-row">
        <span>Name</span>
        <input
          type="text"
          aria-label="Function name"
          disabled={props.readOnly}
          value={f.name}
          onChange={(e) => {
            const name = (e.currentTarget as HTMLInputElement).value;
            if (isPortName(name)) set({ ...f, name });
            else {
              editor.messages.error(`"${name}" isn't a valid function name (letters, digits and _, not starting with a digit).`);
              (e.currentTarget as HTMLInputElement).value = f.name;
            }
          }}
        />
      </label>
      {side("inputs", "Inputs")}
      {side("outputs", "Outputs")}
      <label class="sg-property-row">
        <span>Source</span>
        <select
          aria-label="Body source"
          disabled={props.readOnly}
          value={f.file !== undefined ? "file" : "inline"}
          onChange={(e) => {
            const file = (e.currentTarget as HTMLSelectElement).value === "file";
            const { file: _drop, ...rest } = f;
            set(file ? { ...rest, file: "" } : rest);
          }}
        >
          <option value="inline">Inline</option>
          <option value="file">File</option>
        </select>
      </label>
      {f.file !== undefined ? (
        <>
          <label class="sg-property-row">
            <span>WGSL file</span>
            <input
              type="text"
              list="sg-wgsl-files"
              aria-label="WGSL file"
              spellcheck={false}
              disabled={props.readOnly}
              placeholder="asset:shaders/body.wgsl"
              value={f.file}
              onChange={(e) => set({ ...f, file: (e.currentTarget as HTMLInputElement).value.trim() })}
            />
            <datalist id="sg-wgsl-files">
              {props.wgslFiles.map((x) => (
                <option key={x} value={`asset:${x}`} />
              ))}
            </datalist>
          </label>
          <p class="sg-hint">The file holds just the function body (same as the inline WGSL body). It wins over any inline body, and the material rebuilds when the file changes.{!f.file && " Without a file the node outputs its defaults."}</p>
        </>
      ) : (
        <>
          <label class="sg-property-row sg-wgsl-label">
            <span>WGSL body</span>
          </label>
          <textarea
            class="sg-function-body sg-function-wgsl"
            aria-label="WGSL body"
            spellcheck={false}
            disabled={props.readOnly}
            placeholder="Out = In;"
            value={f.wgsl ?? ""}
            onChange={(e) => set({ ...f, wgsl: (e.currentTarget as HTMLTextAreaElement).value })}
          />
          <p class="sg-hint">Assign every output (each is a var already declared); inputs and outputs are named as above.{!f.wgsl?.trim() && " Without a body the node outputs its defaults."}</p>
        </>
      )}
      {f.body?.trim() && (
        <>
          <label class="sg-property-row">
            <span>Old GLSL body</span>
          </label>
          <textarea class="sg-function-body" aria-label="Old GLSL body" spellcheck={false} readOnly value={f.body} />
          <p class="sg-hint">
            From before WGSL; nothing compiles it now. Port it to the WGSL body, then{" "}
            <button disabled={props.readOnly} onClick={() => set({ ...f, body: undefined })}>
              remove it
            </button>
            .
          </p>
        </>
      )}
    </div>
  );
}

