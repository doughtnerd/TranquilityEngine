// Every built-in kind's import settings section (ADR 0504): importing this module registers their codecs with the
// sidecar format (`scene/importSettings.ts`), so `Assets.importSettings` and `parseImportSettings` read `sample`,
// `encoding`, `generated`, `animation`, `flipbooks` and slice `skin` as their kinds define them. The engine's entry
// points (`engine/index.ts`, `engine/launch.ts`) import it; a section whose kind isn't registered is kept as written.
import "./audio/sample/format";
import "./audio/encoding/format";
import "./audio/generators/provenance";
import "./animation/import/clips";
import "./animation/sprites/sidecar";
