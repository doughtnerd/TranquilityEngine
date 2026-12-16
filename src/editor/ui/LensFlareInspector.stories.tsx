// Stories (ADR 0219, 0235) for the Lens Flare inspector (ADR 0785 §4.2): a `*.lensflare.json` selected in the Assets panel.
// Each edit goes through the flare's asset document, so each story checks the file it writes and its Undo.
import type { Meta, StoryObj } from "@storybook/preact-vite";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import { fileJson, withEditor, type EditorStoryParameters } from "../stories/editorStory";
import { LensFlareInspector } from "./LensFlareInspector";

const FLARE = "flares/sun.lensflare.json";

interface Saved {
  elements: { type: string; count: number; distribution: string; sides: number; seed: number; tint: string; position: number }[];
}
const flare = {
  format: "myco.lensflare@1",
  elements: [
    { type: "circle", tint: "#ffffff", intensity: 1, scale: 0.25, position: 0, count: 1 },
    { type: "polygon", tint: "#ffcc88", intensity: 0.3, scale: 0.05, position: 0.6, count: 4, spread: 1.4, sides: 6 },
  ],
};

const saved = () => fileJson<Saved>(FLARE);

const meta = {
  title: "Rendering/Lens flare inspector",
  component: LensFlareInspector,
  beforeEach: withEditor,
  parameters: { editor: { files: { [FLARE]: flare } } satisfies EditorStoryParameters },
  args: { path: FLARE },
} satisfies Meta<typeof LensFlareInspector>;
export default meta;
type Story = StoryObj<typeof meta>;

export const EditAnElement: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    const second = within(c.getByRole("group", { name: "Element 2" }));
    // A polygon with four copies shows its sides, spread and distribution, and no seed until the distribution is random.
    expect(second.getByLabelText("Sides")).toBeVisible();
    expect(second.queryByLabelText("Seed")).toBeNull();
    await userEvent.selectOptions(second.getByLabelText("Distribution"), "random");
    await waitFor(async () => expect((await saved()).elements[1]!.distribution).toBe("random"));
    expect(second.getByLabelText("Seed")).toBeVisible();
    fireEvent.change(second.getByLabelText("Sides"), { target: { value: "8" } });
    await waitFor(async () => expect((await saved()).elements[1]!.sides).toBe(8));
    await userEvent.click(c.getByRole("button", { name: "Undo" }));
    await waitFor(async () => expect((await saved()).elements[1]!.sides).toBe(6));
  },
};

export const AddAndRemove: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    await userEvent.click(c.getByRole("button", { name: "Add Ring" }));
    await waitFor(async () => expect((await saved()).elements.map((e) => e.type)).toEqual(["circle", "polygon", "ring"]));
    await userEvent.click(c.getByRole("button", { name: "Move element 3 up" }));
    await waitFor(async () => expect((await saved()).elements.map((e) => e.type)).toEqual(["circle", "ring", "polygon"]));
    await userEvent.click(c.getByRole("button", { name: "Duplicate element 1" }));
    await waitFor(async () => expect((await saved()).elements).toHaveLength(4));
    await userEvent.click(c.getByRole("button", { name: "Remove element 1" }));
    await waitFor(async () => expect((await saved()).elements.map((e) => e.type)).toEqual(["circle", "ring", "polygon"]));
  },
};
