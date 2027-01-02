// The moving pictures a person judges, for record.mjs: what CM3's exit asks to be looked at
// (docs/plans/2026-12-core-frame-cm3-exit-gpu-run.md section 4), and what is left of the global illumination's flicker
// (register K114). A view: `project`, the fixture it is of; `o`, what it opens with (open.mjs `openExport`); `settle` and
// `seconds`, how long it stands before and is recorded; `says`, what to look for; `stills`, the seconds a picture is
// taken at; and `play(M, at, s, hold)`, run in the page before every frame (sent as its text: no outer name): `M` the public
// API, `at` the seconds since the start, `s` an object it may keep things in, `hold(node, [x, y, z])` which moves a node
// that far from where the scene has it.
const gather = { tier: "GIGather" };

export const VIEWS = Object.freeze({
  "gi-still": { project: "gi3d", o: gather, settle: 20, seconds: 8, stills: [0, 4], says: "nothing moves: no sparks in the ball, no spot coming and going at the top of the back wall", play: () => {} },
  "gi-still-high": { project: "gi3d", o: { ...gather, gi: "high", reflections: "high" }, settle: 20, seconds: 8, stills: [0, 4], says: "the same at the high level", play: () => {} },
  "gi-turn": {
    project: "gi3d", o: gather, settle: 20, seconds: 9, stills: [2, 3.1, 8.5],
    says: "the camera slides right for 3 s and stops: no trails, and no dark frame round the ball after the stop",
    play: (M, at, s, hold) => hold(M.SceneManager.activeScene.find("camera"), [Math.min(at, 3) * 0.4, 0, 0]),
  },
  "gi-panel": {
    project: "gi3d", o: gather, settle: 20, seconds: 14, stills: [0, 2.5, 5, 9.9, 13.5],
    says: "the glowing panel slides left and right along the ceiling for 10 s and stops where it began: its light goes with it, evenly, and leaves no glow where it was (K136, K137)",
    play: (M, at, s, hold) => hold(M.SceneManager.activeScene.find("panel"), [Math.sin((Math.min(at, 10) / 5) * Math.PI) * 1.6, 0, 0]),
  },
  "gi-corner": {
    project: "gi3d", o: gather, settle: 20, seconds: 9, stills: [2, 5, 8.5],
    says: "close to the lower corner of the red wall, the camera drifting right for 6 s: the light runs into the corner evenly, with no dark line, no glow through the wall and no crawling (K126)",
    play: (M, at, s, hold) => hold(M.SceneManager.activeScene.find("camera"), [-1.9 + Math.min(at, 6) * 0.15, -0.9, 7.4]),
  },
  "gi-dim": {
    project: "gi3d", o: gather, settle: 20, seconds: 12, stills: [1.9, 2.1, 2.5, 3.9, 6.5, 8.5, 11.5],
    says: "the glowing panel goes to 70 % at 2 s, to 40 % at 4 s, out at 6 s and back at 8 s: the room follows each time within half a second, evenly, without specks (K141)",
    play: (M, at, s) => {
      s.panel ??= M.SceneManager.activeScene.find("panel").getComponent(M.MeshRenderer);
      const left = at < 2 || at >= 8 ? 1 : at < 4 ? 0.7 : at < 6 ? 0.4 : 0;
      if (s.left !== left) s.panel.setMaterialProperty("emission", [1, 0.91, 0.753, 1].map((c, i) => (i < 3 ? c * (12 * left) ** (1 / 2.2) : c))); // an sRGB colour, and the whole light: 12 is the material's intensity
      s.left = left;
    },
  },
  "gi-polish": {
    project: "gi3d", o: gather, settle: 20, seconds: 16, stills: [3.5, 7.5, 11.5, 15.5],
    says: "the floor and the ball grow rougher every 4 s while the camera sways: 0.1 mirrors sharply, 0.3 softly, 0.5 a smooth sheen without facets, 0.8 nearly none (K139)",
    play: (M, at, s, hold) => {
      s.things ??= ["floor", "mirror-ball"].map((n) => M.SceneManager.activeScene.find(n).getComponent(M.MeshRenderer));
      const roughness = [0.1, 0.3, 0.5, 0.8][Math.min(Math.floor(at / 4), 3)];
      if (s.roughness !== roughness) for (const t of s.things) t.setMaterialProperty("roughness", roughness);
      s.roughness = roughness;
      hold(M.SceneManager.activeScene.find("camera"), [Math.sin((at / 4) * Math.PI) * 0.3, 0, 0]);
    },
  },
  "gi-sheet": {
    project: "gi3d", o: gather, settle: 20, seconds: 12, stills: [1, 4, 7, 11.5],
    says: "a thin sheet stands in the tall block's place and turns half round in 8 s: the floor and the wall close beside it keep their light, no dark box round it, and no old light is dragged over it (K138)",
    play: (M, at, s) => {
      s.sheet ??= M.SceneManager.activeScene.find("tall-block").transform;
      s.sheet.scale = [1.8, 0.04, 1.8];
      s.sheet.eulerAngles = [0.6, 0.35 + (Math.min(at, 8) / 8) * Math.PI, 0]; // radians: half a turn
    },
  },
  "city": {
    project: "nightcity", o: { tier: "High" }, settle: 15, seconds: 10, stills: [0, 5, 9.5], // samples/nightcity, not a fixture
    says: "the street in the rain at night, the camera where the scene has it: lamps, signs and their reflections in the wet road, steady", play: () => {},
  },
  "fog-shafts": {
    project: "volumetric3d", o: {}, settle: 6, seconds: 12, stills: [1.5, 6, 9, 11.5],
    says: "sunlit shafts fall through the slats and a blue cone under the lamp, with the fog's smoothing on as in a game; after 2 s the camera slides right and back for 8 s: smooth edges, no blocks, no shimmer, and nothing left behind after it stops",
    play: (M, at, s, hold) => {
      s.fog ??= M.SceneManager.activeScene.find("fog").getComponent(M.Fog);
      s.fog.temporal = true; // the fixture has it off, for pictures that compare alike
      hold(M.SceneManager.activeScene.find("camera"), [Math.sin((Math.max(Math.min(at, 10) - 2, 0) / 8) * Math.PI) * 1.5, 0, 0]);
    },
  },
  "lod-paused": {
    project: "lodfade3d", o: {}, settle: 5, seconds: 8, stills: [2.15, 7],
    says: "the clock stands still, the middle ball changes detail every 2 s: a short dissolve each time, never stuck half-way, no pop, no hole, its shadow with it (K60, K68)",
    play: (M, at, s) => {
      if (!s.group) for (const c of M.GameObject.findObjectsOfType(M.getComponentClass("fixture.HoldFades"))) c.enabled = false;
      s.group ??= M.SceneManager.activeScene.find("fading").getComponent(M.LODGroup);
      M.Time.timeScale = 0;
      s.group.fadeDuration = 0.3;
      s.group.forceLevel = Math.floor(at / 2) % 2;
    },
  },
  "lod-double-speed": {
    project: "lodfade3d", o: {}, settle: 5, seconds: 8, stills: [2.15],
    says: "the same with the clock at twice its speed: the dissolves take as long as before (K68)",
    play: (M, at, s) => {
      if (!s.group) for (const c of M.GameObject.findObjectsOfType(M.getComponentClass("fixture.HoldFades"))) c.enabled = false;
      s.group ??= M.SceneManager.activeScene.find("fading").getComponent(M.LODGroup);
      M.Time.timeScale = 2;
      s.group.fadeDuration = 0.3;
      s.group.forceLevel = Math.floor(at / 2) % 2;
    },
  },
  "clusters-appear": {
    project: "clusters3d", o: {}, settle: 3, seconds: 8, stills: [0.5, 1.1, 1.5],
    says: "the near ridge is hidden for one second in two: it comes back whole each time, with its shadow, never with holes (K57)",
    play: (M, at, s) => (s.ridge ??= M.SceneManager.activeScene.find("ridge-near")).setActive(Math.floor(at) % 2 === 1),
  },
  "clusters-fly": {
    project: "clusters3d", o: {}, settle: 3, seconds: 10, stills: [3, 9.5],
    says: "the camera flies over the ridge for 8 s and stops: no gaps and no popping in its surface or its shadow (K57, K78)",
    play: (M, at, s, hold) => hold(M.SceneManager.activeScene.find("Camera"), [0, Math.min(at, 8) * 0.3, Math.min(at, 8) * 2.5]),
  },
  "cluster-shadow": {
    project: "clustershadows3d", o: {}, settle: 3, seconds: 9, stills: [1, 3.1, 8.5],
    says: "a ball slides for 3 s and stops: its shadow goes with it and stays whole after the stop, as do the others' (K64)",
    play: (M, at, s, hold) => hold(M.SceneManager.activeScene.find("ball-seen"), [Math.sin((Math.min(at, 3) / 3) * Math.PI * 1.5) * 1.2, 0, 0]),
  },
  "skinned-respawn": {
    project: "skinned3d", o: {}, settle: 3, seconds: 8, stills: [1.02, 2.02],
    says: "each second one character goes and another stands in its place: no streak or ghost between them (K65)",
    play: (M, at, s, hold) => {
      s.a ??= M.SceneManager.activeScene.find("rig4-a");
      s.b ??= M.SceneManager.activeScene.find("rig4-b");
      const first = Math.floor(at) % 2 === 0;
      s.a.setActive(first);
      s.b.setActive(!first);
      hold(s.b, [2.5, 0, 0]);
    },
  },
  "terrain-far": {
    project: "terrain3d", o: {}, settle: 5, seconds: 10, stills: [0, 9.5],
    says: "the camera rises and flies forward: the far ground's shadows stay on the ground that casts them, without gaps or crawling (K38)",
    play: (M, at, s, hold) => hold(M.SceneManager.activeScene.find("Camera"), [0, Math.min(at, 9) * 1.5, Math.min(at, 9) * 3]),
  },
  "terrain-grass": {
    project: "terrain3d", o: {}, settle: 5, seconds: 10, stills: [0, 4.9, 9.5],
    says: "the camera comes down over the swaying grass on the right and stops: each clump's shadow sways with it, whole, without holes or flicker (VP)",
    play: (M, at, s, hold) => hold(M.SceneManager.activeScene.find("Camera"), [Math.min(at, 5) * 0.5, Math.min(at, 5) * -0.16, Math.min(at, 5) * 0.3]),
  },
  "many-lights": {
    project: "manylights3d", o: { tier: "ManyLights", virtualShadows: true }, settle: 6, seconds: 12, stills: [1.9, 2.1, 5, 11.5],
    says: "the wall's 48 small lights go out and come back every 2 s, then stay for the last 4 s: their light goes at once, nothing else flashes, and every shadow is as it was (VP)",
    play: (M, at, s) => {
      s.lights ??= Array.from({ length: 48 }, (_, i) => M.SceneManager.activeScene.find(`wall-${i + 1}`));
      const on = at >= 8 || Math.floor(at / 2) % 2 === 0;
      if (s.on !== on) for (const light of s.lights) light.setActive(on);
      s.on = on;
    },
  },
});
