// The crowds3d fixture's kind (fixtures/crowds3d/README.md; core-frame task D8c′): a crowd held still. The World is
// paused, so every crowd step has dt 0 (`crowdService.ts` 292-298: the system's dt is `Time.deltaTime`) and phases,
// positions and headings stay where the seeded spawn put them (`sim.ts` 398-414). Idle is the crowd running with every
// agent the lanes ask for spawned and the tiers unchanged for 30 frames: after the start (when the assets load) and
// after a tier change (a changed crowd field restarts it, `crowdService.ts` 141-164; the harness tiers share High's).
// No public counter says what the renderer drew of the crowd; the frame's draw calls are recorded beside it.
export const KIND = Object.freeze({
  fixture: "crowds3d",
  what: "crowd agents",
  idle: Object.freeze({
    stable: ["crowds.running", "crowds.agents", "crowds.target", "crowds.tier0", "crowds.tier1", "crowds.tier2", "crowds.tier3", "crowds.tier4", "crowds.tier5"],
    require: [
      { key: "crowds.running", op: "==", value: 1 },
      { key: "crowds.target", op: "==", value: 42 },
      { key: "crowds.agents", op: "==", value: 42 },
    ],
    frames: 30,
    bound: 600,
  }),
  expect: Object.freeze([
    { key: "crowds.agents", op: "==", value: 42, says: "42 m of lanes × 1 a metre" },
    { key: "crowds.tier1", op: "==", value: 8, says: "the nearest lane, skinned and casting" },
    { key: "crowds.tier2", op: "==", value: 8, says: "the second lane, the skinned far tier" },
    { key: "crowds.tier3", op: "==", value: 10, says: "the third lane, vertex-animated" },
    { key: "crowds.tier4", op: "==", value: 16, says: "the farthest lane, impostor cards" },
    { key: "frame.drawCalls", op: ">", value: 0 },
  ]),
  dither: null,
  fade: null,
});
