import { expect, openEditor, type Page, test, type Hooks } from "./fixtures";


const WHEEL = `import { GameBehavior, behavior, field } from "myco";
import { spin } from "./util";

@behavior("game.Wheel")
export class Wheel extends GameBehavior {
  @field(Number) speed = 1;

  update(): void {
    spin(this.transform, this.speed);
  }
}
`;
const UTIL = `import type { Transform } from "myco";

export function spin(t: Transform, degrees: number): void {
  t.rotate2D(degrees);
}
`;

/** Open the demo as a project folder with two scripts, and the Assets panel's scripts folder. */
async function openProject(page: Page): Promise<void> {
  await openEditor(page, { files: { "scripts/Wheel.ts": WHEEL, "scripts/util.ts": UTIL } });
  await page.locator(".asset-folder", { hasText: /^scripts$/ }).click();
}

const editor = (page: Page) => page.locator(".code-editor .monaco-editor");

/**
 * Put the caret at the end of the script and type `text`. Clicks below the last line rather than
 * pressing Ctrl+End, which Playwright's WebKit build sends as if on a Mac.
 */
async function typeAtEnd(page: Page, text: string): Promise<void> {
  const box = (await editor(page).boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 8);
  await page.keyboard.insertText(text);
}

const tab = (page: Page, name: string) => page.locator(".code-tab", { hasText: name });

test("double-clicking a script opens it in the Code panel, typed against the engine and the other scripts", async ({ page }) => {
  await openProject(page);
  await page.locator(".asset-tile", { hasText: "Wheel.ts" }).dblclick();
  await expect(page.locator(".dock-tab.active", { hasText: "Code" })).toBeVisible();
  await expect(tab(page, "Wheel.ts")).toHaveClass(/active/);
  await expect(editor(page).locator(".view-lines")).toContainText("export class Wheel extends GameBehavior", { timeout: 20_000 });
  // No errors: "myco" and "./util" both resolve. A mistake gets squiggled.
  await page.waitForTimeout(1500);
  await expect(editor(page).locator(".squiggly-error")).toHaveCount(0);
  await typeAtEnd(page, "\nconst broken: number = this.nope;");
  await expect(editor(page).locator(".squiggly-error").first()).toBeVisible({ timeout: 15_000 });
});

test("go to definition opens another script's tab, and the engine's declarations read-only", async ({ page }) => {
  await openProject(page);
  await page.locator(".asset-tile", { hasText: "Wheel.ts" }).dblclick();
  const lines = editor(page).locator(".view-lines");
  await expect(lines).toContainText('import { spin } from "./util";', { timeout: 20_000 });
  // F12 on spin (another script's function): util.ts opens.
  await lines.locator(".view-line", { hasText: "./util" }).getByText("spin", { exact: true }).click();
  await page.keyboard.press("F12");
  await expect(tab(page, "util.ts")).toHaveClass(/active/, { timeout: 15_000 });
  await expect(lines).toContainText("export function spin(t: Transform");
  // F12 on Transform (the engine's): its declaration file opens in a read-only tab.
  await lines.locator(".view-line", { hasText: "import type" }).getByText("Transform", { exact: true }).click();
  await page.keyboard.press("F12");
  const lib = page.locator(".code-tab.active");
  await expect(lib).toHaveAttribute("title", /^node_modules\/myco\/.*\(read-only\)$/, { timeout: 15_000 });
  await expect(page.locator(".code-readonly")).toBeVisible();
  await expect(lines).toContainText("Transform");
});

test("editing marks the tab; Ctrl+S saves the script, reloads scripts and leaves the scene alone", async ({ page }) => {
  await openProject(page);
  await page.locator(".asset-tile", { hasText: "Wheel.ts" }).dblclick();
  await expect(editor(page).locator(".view-lines")).toContainText("speed = 1", { timeout: 20_000 });
  await typeAtEnd(page, "// saved from the Code panel");
  await expect(tab(page, "Wheel.ts").locator(".code-tab-dirty")).toBeVisible();

  await page.keyboard.press("ControlOrMeta+s");
  await expect(tab(page, "Wheel.ts").locator(".code-tab-dirty")).toHaveCount(0);
  await expect(page.locator(".status-text")).toHaveText("Reloaded 9 scripts."); // the two here, the sample's six (L2 added musicReadout.ts) and its UI component (ui/Hud.svelte, 0423 wave B)
  expect(await page.evaluate(() => (window as unknown as Hooks).testFolder.read("scripts/Wheel.ts"))).toContain("// saved from the Code panel");
});

test("closing a tab with unsaved edits asks first", async ({ page }) => {
  await openProject(page);
  await page.locator(".asset-tile", { hasText: "util.ts" }).dblclick();
  await expect(editor(page).locator(".view-lines")).toContainText("rotate2D", { timeout: 20_000 });
  await editor(page).click();
  await page.keyboard.type("x");
  await page.getByRole("button", { name: "Close util.ts" }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("unsaved changes");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(tab(page, "util.ts")).toBeVisible();
  await page.getByRole("button", { name: "Close util.ts" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Discard changes" }).click();
  await expect(tab(page, "util.ts")).toHaveCount(0);
});

test("a script component's card opens its script", async ({ page }) => {
  await openProject(page);
  await page.locator('.tree .row[data-key="ceiling"]').click();
  await page.locator(".dock-tab", { hasText: "Inspector" }).click();
  await page.getByRole("button", { name: "Add Component" }).click();
  await page.getByRole("searchbox", { name: "Search components" }).fill("Wheel");
  await page.getByRole("dialog", { name: "Add component" }).getByRole("option", { name: "Wheel" }).click();
  await page.getByRole("button", { name: "Open Wheel script" }).click();
  await expect(tab(page, "Wheel.ts")).toHaveClass(/active/);
  await expect(page.getByRole("button", { name: "Open Transform script" })).toHaveCount(0);
});

const HUD = `<script lang="ts">
  let { score = "" }: { score?: string } = $props();
  const shout = score.toUpperCase();
</script>

<span text={shout}></span>
`;

test("a Svelte component's script is typed in the Code panel: errors, hover and completion", async ({ page }) => {
  await openEditor(page, { files: { "ui/Hud.svelte": HUD } });
  await page.locator(".asset-folder", { hasText: /^ui$/ }).click();
  await page.locator(".asset-tile", { hasText: "Hud.svelte" }).dblclick();
  await expect(editor(page).locator(".view-lines")).toContainText("$props", { timeout: 20_000 });
  // Hovering a script's name shows its type, from the component's TypeScript (ADR 0432).
  await page.waitForTimeout(1500);
  await editor(page).locator(".view-line", { hasText: "const shout" }).locator("span span", { hasText: /^\s*shout\s*$/ }).hover();
  await expect(page.locator(".monaco-hover:not(.hidden)").first()).toContainText("const shout: string", { timeout: 15_000 });
  // Completion offers the members of a script's value; a mistake gets squiggled.
  await page.locator(".view-line", { hasText: "const shout" }).click();
  await page.keyboard.press("End");
  await page.keyboard.insertText("\n  const n: number = score.");
  await page.keyboard.press("Control+Space");
  await expect(page.locator(".suggest-widget")).toContainText("charCodeAt", { timeout: 15_000 });
  await page.keyboard.press("Escape");
  await page.keyboard.insertText("length + score;");
  await expect(editor(page).locator(".squiggly-error").first()).toBeVisible({ timeout: 15_000 });
});
