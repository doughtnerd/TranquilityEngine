// The asset inspectors' number fields (ADR 0534, 0547): an entry the field corrects to the value it already holds (a size
// over the limit, a negative volume, an empty pivot) changes nothing, so nothing re-renders; the field must show the
// stored value again instead of the refused text. Drawn by calling the hook-free views and their rows.
import type { VNode } from "preact";
import { afterEach, describe, expect, it } from "vitest";
import { defaultImportSettings, type ImportSettings } from "../../engine/scene/importSettings";
import { defaultRenderTexture } from "../../engine/render/renderTexture";
import type { ImportSettingsViewProps } from "../contributions";
import type { EditorProject } from "../projects";
import { currentProject } from "../state";
import { AudioImportSettings } from "./AudioImportSettings";
import { ImageImportSettings } from "./ImageImportSettings";
import { RenderTextureInspector } from "./RenderTextureInspector";

type Props = Record<string, unknown> & { children?: unknown };

/** Every element in `node`, function components drawn (those that can be called outside a render). */
function elements(node: unknown, out: VNode<Props>[] = []): VNode<Props>[] {
  if (Array.isArray(node)) {
    for (const n of node) elements(n, out);
    return out;
  }
  if (!node || typeof node !== "object" || !("props" in node)) return out;
  const v = node as VNode<Props>;
  if (typeof v.type === "function") {
    try {
      elements((v.type as (p: Props) => unknown)(v.props), out);
    } catch {
      // a component with hooks: not drawn here
    }
    return out;
  }
  out.push(v);
  elements(v.props.children, out);
  return out;
}

/** Type `text` into the field labelled `label` and commit it; returns what the field shows afterwards. */
function enter(tree: unknown, label: string, text: string): string {
  const field = elements(tree).find((v) => v.props["aria-label"] === label);
  if (!field) throw new Error(`no field "${label}"`);
  const target = { value: text };
  (field.props.onChange as (e: { currentTarget: typeof target }) => void)({ currentTarget: target });
  return target.value;
}

/** An import settings view's props over `draft`; `edits` collects what it set. */
function importProps(draft: ImportSettings, edits: Partial<ImportSettings>[]): ImportSettingsViewProps {
  const project = { settings: {}, canSave: true, assets: new Map(), files: [] } as unknown as EditorProject;
  return { path: "a.png", project, draft, set: (patch) => edits.push(patch), replace: () => undefined, dirty: false, readOnly: null };
}

afterEach(() => {
  currentProject.value = null;
});

describe("asset number fields", () => {
  it("an audio clip's volume shows the stored value after a negative entry", () => {
    const edits: Partial<ImportSettings>[] = [];
    const draft = { ...defaultImportSettings(), volume: 1 };
    expect(enter(AudioImportSettings(importProps(draft, edits)), "Volume", "-2")).toBe("1"); // it kept showing -2
    expect(edits).toEqual([{ volume: 1 }]);
  });

  it("an image's pixels per unit, max size and pivot show the stored value after entries they refuse", () => {
    const edits: Partial<ImportSettings>[] = [];
    const tree = () => ImageImportSettings(importProps(defaultImportSettings(), edits));
    expect(enter(tree(), "Pixels Per Unit", "-5")).toBe(""); // the project's, shown as the placeholder
    expect(enter(tree(), "Max Size", "-1")).toBe("");
    expect(enter(tree(), "Pivot X", "abc")).toBe("0.5");
    expect(edits).toEqual([{ pixelsPerUnit: 0 }, { maxSize: 0 }]);
  });

  it("a render texture's size shows the stored size after an entry clamped to it", async () => {
    const writes: string[] = [];
    const path = "rt.rendertexture.json";
    const settings = { ...defaultRenderTexture(), width: 4096 };
    currentProject.value = {
      canSave: true,
      assets: new Map([[path, settings]]),
      writeText: async (_: string, text: string) => void writes.push(text),
    } as unknown as EditorProject;
    expect(enter(RenderTextureInspector({ path }), "Width", "5000")).toBe("4096"); // it kept showing 5000
    await Promise.resolve();
    expect(JSON.parse(writes[0]!).width).toBe(4096);
  });
});
