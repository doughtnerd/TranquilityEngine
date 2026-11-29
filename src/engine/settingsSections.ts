// Every built-in domain's runtime `project.json` section (ADR 0509): importing this module registers them with the
// settings schema (`core/settings.ts`), so `resolveSettings`, the Engine's start-up warnings and the Project panel read
// `lighting2D`, `navigation`, `audio`, `languages` and `subtitles` as their domains define them. The composition root
// (`boot/Engine.ts`) imports it, and so does the Vitest setup; a section whose domain isn't registered is kept as written.
import { registerSettingsSection } from "./core/settings";
import { parseNavigationSettings, type NavigationSettings } from "./nav/settings";
import "./render/lights2D/settings";
import "./audio/settings";
import "./localisation/languages";
import "./localisation/subtitleSettings";

// Navigation's section is declared here, not in `nav/settings.ts`, only while navigation code is frozen (CLAUDE.md);
// it moves beside its parser when the freeze lifts.
declare module "./core/settings" {
  interface ProjectSettings {
    /** Built-in navigation (ADR 0065): agent types, areas, voxel sizes, runtime budgets. Omitted: one person-sized walker. */
    navigation: NavigationSettings;
  }
}

registerSettingsSection({
  key: "navigation",
  owner: "section",
  parse: (written) => {
    const { settings, problems } = parseNavigationSettings(written);
    return { value: settings, problems };
  },
});
