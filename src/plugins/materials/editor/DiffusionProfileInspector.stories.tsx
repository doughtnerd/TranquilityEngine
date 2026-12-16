// Stories (ADR 0219, 0235) for the Diffusion Profile inspector (ADR 0785 §5.1): a `*.diffusion.json` selected in the Assets
// panel. Each edit goes through the profile's asset document, so each story checks the file it writes and its Undo.
import type { Meta, StoryObj } from "@storybook/preact-vite";
import { expect, fireEvent, userEvent, waitFor, within } from "storybook/test";
import { fileJson, withEditor, type EditorStoryParameters } from "../../../editor/stories/editorStory";
import { DiffusionProfileInspector } from "./DiffusionProfileInspector";

const PROFILE = "materials/marble.diffusion.json";

interface Saved {
  multiplier: number;
  ior: number;
  texturingMode: string;
  transmission: string;
  thicknessRange: [number, number];
}

const meta = {
  title: "Materials/Diffusion profile inspector",
  component: DiffusionProfileInspector,
  beforeEach: withEditor,
  parameters: { editor: { files: { [PROFILE]: { format: "myco.diffusion@1", multiplier: 3 } } } satisfies EditorStoryParameters },
  args: { path: PROFILE },
} satisfies Meta<typeof DiffusionProfileInspector>;
export default meta;
type Story = StoryObj<typeof meta>;

const saved = () => fileJson<Saved>(PROFILE);

export const EveryField: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    for (const label of ["Scattering Color", "Multiplier", "World Scale", "IOR", "Texturing Mode", "Diffuse Shading Power", "Border Color", "Transmission", "Transmission Tint", "Thickness Range min", "Thickness Range max"]) expect(c.getByLabelText(label)).toBeVisible();
    fireEvent.change(c.getByLabelText("Multiplier"), { target: { value: "8" } });
    await waitFor(async () => expect((await saved()).multiplier).toBe(8));
    await userEvent.selectOptions(c.getByLabelText("Texturing Mode"), "prePostScatter");
    await waitFor(async () => expect((await saved()).texturingMode).toBe("prePostScatter"));
    for (const mode of ["thin", "none", "thick"]) {
      await userEvent.selectOptions(c.getByLabelText("Transmission"), mode);
      await waitFor(async () => expect((await saved()).transmission).toBe(mode));
    }
    await userEvent.click(c.getByRole("button", { name: "Undo" }));
    await waitFor(async () => expect((await saved()).transmission).toBe("none"));
  },
};

export const HoldsValuesInRange: Story = {
  play: async ({ canvasElement }) => {
    const c = within(canvasElement);
    fireEvent.change(c.getByLabelText("IOR"), { target: { value: "0.5" } });
    await waitFor(async () => expect((await saved()).ior).toBe(1));
    fireEvent.change(c.getByLabelText("Thickness Range min"), { target: { value: "9" } });
    await waitFor(async () => expect((await saved()).thicknessRange).toEqual([9, 9]));
  },
};
