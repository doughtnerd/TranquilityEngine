// The settings panels' dropdown (ADR 0584): a written value that isn't a choice shows as itself, never as the first choice.
import type { VNode } from "preact";
import { describe, expect, it } from "vitest";
import { ChoiceSelect } from "./settingsControls";

const MODES = [
  { value: "fit", label: "Fit" },
  { value: "stretch", label: "Stretch" },
];

type Select = VNode<{ value: string; onChange: (e: { currentTarget: { value: string } }) => void; children: unknown[] }>;
type Option = VNode<{ value: string; disabled?: boolean; children: unknown }>;

function render(value: unknown, onChange: (v: string) => void = () => undefined) {
  const select = ChoiceSelect({ label: "Scaling", value, choices: MODES, onChange }) as Select;
  const options = (select.props.children as unknown[]).flat().filter((o): o is Option => !!o && typeof o === "object");
  const shown = options.find((o) => o.props.value === select.props.value)!;
  return { select, options, shown, pick: (v: string) => select.props.onChange({ currentTarget: { value: v } }) };
}

describe("ChoiceSelect", () => {
  it("shows a known value as its choice", () => {
    const { shown, options } = render("stretch");
    expect(shown.props.children).toBe("Stretch");
    expect(options.map((o) => o.props.value)).toEqual(["fit", "stretch"]);
  });

  it("shows a value that isn't a choice as itself, and picking the first choice replaces it", () => {
    const picked: string[] = [];
    const { shown, pick } = render("zoom", (v) => picked.push(v));
    expect(shown.props.children).toBe("zoom (not a choice)");
    expect(shown.props.disabled).toBe(true);
    pick("fit");
    expect(picked).toEqual(["fit"]);
  });

  it("names a value of the wrong type as JSON", () => {
    expect(render(3).shown.props.children).toBe("3 (not a choice)");
    expect(render(null).shown.props.children).toBe("null (not a choice)");
  });
});
