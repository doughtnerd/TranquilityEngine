// Stories (ADR 0219) for the WaterSurface Inspector's "Bake shoreline" row (ADR 0663 §2): not baked, baked, out of
// date, baking (progress and Cancel) and read-only.
import type { Meta, StoryObj } from "@storybook/preact-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { buildWaterDepthMap } from "../../../engine/render/water/depthMap";
import { ShorelineBakeView } from "./ShorelineBakeView";

const map = buildWaterDepthMap({ size: 20, resolution: 8, groundAt: (x) => (x > 6 ? 4 : -2), hash: "baked" });

const meta = {
  title: "Water/Shoreline bake",
  component: ShorelineBakeView,
  decorators: [(Story) => <div style={{ width: 320 }}><Story /></div>],
  args: { status: { kind: "none" }, progress: null, readOnly: null, error: null, onBake: fn(), onCancel: fn() },
} satisfies Meta<typeof ShorelineBakeView>;
export default meta;
type Story = StoryObj<typeof meta>;

export const NotBaked: Story = {
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    await userEvent.click(c.getByRole("button", { name: "Bake shoreline" }));
    expect(args.onBake).toHaveBeenCalled();
    expect(c.getByRole("status")).toHaveTextContent("No shoreline baked");
  },
};

export const Baked: Story = { args: { status: { kind: "current", map } } };

export const OutOfDate: Story = {
  args: { status: { kind: "stale", map } },
  play: async ({ canvasElement }) => {
    expect(within(canvasElement).getByRole("status")).toHaveTextContent("Shoreline out of date — bake again");
  },
};

export const Baking: Story = {
  args: { progress: { done: 24576, total: 65536 } },
  play: async ({ canvasElement, args }) => {
    const c = within(canvasElement);
    expect(c.getByRole("button", { name: "Baking…" })).toBeDisabled();
    await userEvent.click(c.getByRole("button", { name: "Cancel" }));
    expect(args.onCancel).toHaveBeenCalled();
  },
};

export const ReadOnly: Story = {
  args: { readOnly: "Read-only: open a project folder to bake." },
  play: async ({ canvasElement }) => {
    expect(within(canvasElement).getByRole("button", { name: "Bake shoreline" })).toBeDisabled();
  },
};

export const Failed: Story = { args: { error: "The scene view's renderer hasn't loaded yet: try again in a moment." } };
