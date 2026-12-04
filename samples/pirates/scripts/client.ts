// What only clients do (ADR 0017, 0033): read the helm from the captain's actions, float and
// colour ships on the waves (ghostly while a ghost, hidden inside others' fog clouds, faded inside
// a cloud when this client can still see them), carry the flag above its holder, bob power-ups,
// thin out fading clouds, mark the arena's edge on the water, and play the effects the server
// reports.
import { Audio, Camera, Color, ControlledBy, FogVolume, GameObject, Input, InputPlayers, Mathf, MeshRenderer, ParticleSystem, Plane, Quaternion, Replicated, Transform, Vector3, Water, defineSystem, none, FixedStepSimulationSystemGroup, PresentationSystemGroup } from "myco";
import {
  BOLT_PREFAB,
  CLOUD_SECONDS,
  Battery,
  Cloud,
  FlagState,
  Fx,
  FxKind,
  HULL_HALF_LENGTH,
  HULL_HALF_WIDTH,
  Helm,
  Pickup,
  RESPAWN_DELAY,
  SPLASH_PREFAB,
  Ship,
  TEAM_COLORS,
  cloudSpots,
  game,
  inCloudAmong,
  myShip,
  type CloudView,
  type FlagView,
  type ShipView,
} from "./data";
import { Hud } from "./behaviors/Hud";
import { HudPlayer } from "./hudData";
import { isGamepad, stickAim } from "./controls";
import { FX_SOUNDS } from "./sounds";
import { arenaRadius } from "./systems";
import { flash } from "./weather";

/** Each client World's chosen battery (port or starboard), kept between ticks. */
const chosenBattery = new WeakMap<object, number>();

const WATER_PLANE = Plane.fromNormalAndPoint(Vector3.up, Vector3.zero);

/** The helm a client sends: what it would be, held while the "Leave the match?" dialog is open. */
export type HelmInput = { x: number; z: number; steer: number; battery: number; fire: number; drop: number };

/**
 * The helm with the leave dialog open: the ship holds its course (no steering, so moving the mouse
 * to the dialog's buttons doesn't swing it round), and doesn't fire or drop a fog cloud. The
 * battery stays as it was.
 */
export function heldHelm(helm: HelmInput, dialogOpen: boolean): HelmInput {
  return dialogOpen ? { ...helm, steer: 0, fire: 0, drop: 0 } : helm;
}

/**
 * Where the mouse points on the water, or null when it's off the sea. The HUD doesn't block it:
 * steering is by pointing, so the ship keeps turning while the mouse is over a HUD panel or button
 * (clicks there still go to the UI, not `fire`). The leave dialog holds the course (`heldHelm`).
 */
function mouseAim(): { x: number; z: number } | null {
  const camera = Camera.main;
  if (!camera) return null;
  const ray = camera.screenPointToRay(Input.mousePosition);
  const t = WATER_PLANE.raycast(ray);
  if (t === null) return null;
  const at = ray.at(t);
  return { x: at.x, z: at.z };
}

/**
 * This tick's helm, from the captain's actions (controls.ts): the point to sail for (the water
 * under the mouse, or, while the player is on a gamepad, ahead of the ship along the left stick),
 * the battery (`port` or `starboard` picks one, and it stays picked), `fire` and `drop`; held while
 * the HUD's leave dialog is open (`heldHelm`). Only a World with local input has a player to read.
 */
defineSystem({
  name: "pirates.ReadHelm",
  group: FixedStepSimulationSystemGroup,
  worlds: ["client"],
  before: ["pirates.Sail"],
  onUpdate(_rows, state) {
    const input = InputPlayers.get(0);
    if (!input) return;
    // Player 0's own HUD (ControlledBy on its prefab): while its leave dialog is open the helm holds.
    let leaving = false;
    for (const { node, controlledBy } of state.query(ControlledBy, HudPlayer)) if (controlledBy.player === 0) leaving ||= node.getBehavior(Hud)?.leaving ?? false;
    if (input.held("port")) chosenBattery.set(state.world, Battery.port);
    if (input.held("starboard")) chosenBattery.set(state.world, Battery.starboard);
    let aim: { x: number; z: number } | null;
    if (isGamepad(input.lastFamily)) {
      const p = myShip()?.node.transform?.position;
      const stick = input.vector2("steer");
      aim = p ? stickAim(p.x, p.z, stick.x, stick.y) : null;
    } else aim = mouseAim();
    const helm = {
      x: aim?.x ?? 0,
      z: aim?.z ?? 0,
      steer: aim ? 1 : 0,
      battery: chosenBattery.get(state.world) ?? Battery.none,
      fire: input.held("fire") ? 1 : 0,
      drop: input.held("drop") ? 1 : 0,
    };
    Helm.write(heldHelm(helm, leaving));
  },
});

/** Colours already applied (per renderer), so each is set once. */
const tinted = new WeakMap<object, string>();
const GHOST_SAILS = "#c8ffe8";
/** A ship seen inside a fog cloud: a dark, see-through silhouette (it reads against the white fog) and faded sails. */
const FOG_HULL = new Color(0.16, 0.22, 0.3, 0.6);
const FOG_GHOST_HULL = new Color(0.2, 0.55, 0.45, 0.6);
const FOG_SAILS_ALPHA = 0.6;

/** Set a renderer's colour, only when it changes (`null`: back to its material's own). */
function tint(renderer: MeshRenderer | null | undefined, colour: Color | null): void {
  if (!renderer) return;
  const key = colour ? `${colour.toHex()}${colour.a.toFixed(2)}` : "";
  if (tinted.get(renderer) === key) return;
  if (colour) renderer.setMaterialProperty("color", colour);
  else renderer.clearMaterialProperty("color");
  tinted.set(renderer, key);
}

/** Show or hide a node, only when that changes. */
function show(node: GameObject | null | undefined, on: boolean): void {
  if (node && node.active !== on) node.setActive(on);
}

/**
 * Floats each ship's `Visual` child on the waves (height, pitch and roll from four samples around
 * the hull), sinks it while it's sunk, blinks it while it can't be hurt, swaps in the ghostly hull
 * while it's a ghost, and colours its sails by team. Inside a fog cloud, another team's ship is
 * hidden (unless the cloud is this client's own); this client's ship, or one it can still see
 * there, draws faded and see-through, so its captain can tell the fog hides it.
 */
/**
 * The ship this client owns is local player 0's pawn: `ControlledBy { player: 0 }` on it, as on the HUD (its prefab), so
 * the HUD's systems join each HUD to its player's ship by `ControlledBy` instead of searching. Only unclaimed ships are
 * looked at (`none`, ADR 0684), and only claimed ones for a ship this client no longer owns (a bot took the slot).
 */
defineSystem({
  name: "pirates.ClaimShip",
  group: PresentationSystemGroup,
  worlds: ["client"],
  before: ["pirates.HudFacts"],
  query: [Ship, none(ControlledBy)],
  onUpdate(unclaimed, state) {
    for (const { node } of unclaimed) if (node.getBehavior(Replicated)?.isOwnedLocally) node.addData(ControlledBy, { player: 0 });
    for (const { node } of state.query(Ship, ControlledBy)) if (!node.getBehavior(Replicated)?.isOwnedLocally) node.removeData(ControlledBy);
  },
});

defineSystem({
  name: "pirates.ShipVisuals",
  group: PresentationSystemGroup,
  worlds: ["client"],
  query: [Transform, Ship],
  onUpdate(rows, state) {
    const now = state.world.time.time;
    const me = myShip();
    const spots = cloudSpots();
    for (const row of rows) {
      const ship = row.ship;
      const visual = row.node.find("Visual");
      if (!visual?.transform) continue;
      const mine = row.node.getBehavior(Replicated)?.isOwnedLocally ?? false;
      const p = row.transform.position;
      const hidden = !mine && inCloudAmong(spots, p.x, p.z, me?.data.team ?? -1);
      const fogged = !hidden && inCloudAmong(spots, p.x, p.z);
      const ghost = ship.ghost > 0;
      show(visual.find("Hull"), !ghost && !fogged);
      show(visual.find("GhostHull"), ghost || fogged);
      tint(visual.find("GhostHull")?.getBehavior(MeshRenderer), fogged ? (ghost ? FOG_GHOST_HULL : FOG_HULL) : null);
      const sails = Color.from(ghost ? GHOST_SAILS : TEAM_COLORS[ship.team]);
      if (fogged) sails.a = FOG_SAILS_ALPHA;
      tint(visual.find("Sails")?.getBehavior(MeshRenderer), sails);
      const at = (lx: number, lz: number) => {
        const w = row.transform.localToWorld.transformPoint({ x: lx, y: 0, z: lz });
        return Water.sample(w.x, w.z)?.height ?? 0;
      };
      const bow = at(0, HULL_HALF_LENGTH), stern = at(0, -HULL_HALF_LENGTH);
      const port = at(-HULL_HALF_WIDTH, 0), star = at(HULL_HALF_WIDTH, 0);
      let y = (bow + stern + port + star) / 4 - 0.1;
      // Radians: a positive pitch dips the bow (+Z), a positive roll lifts starboard (+X).
      let pitch = Math.atan2(stern - bow, HULL_HALF_LENGTH * 2);
      let roll = Math.atan2(star - port, HULL_HALF_WIDTH * 2) * 0.6;
      if (ship.sunk > 0) {
        const t = RESPAWN_DELAY - ship.sunk;
        y -= t * t * 0.35;
        pitch -= Math.min(30, t * 12) * Mathf.Deg2Rad;
        roll -= Math.min(20, t * 6) * Mathf.Deg2Rad;
      }
      visual.transform.position.set(0, y, 0);
      visual.transform.rotation = Quaternion.fromEuler(pitch, 0, roll);
      const blink = ship.invulnerable > 0 && Math.floor(now * 8) % 2 === 1;
      show(visual, !hidden && !blink);
      show(row.node.find("Visual/Flag"), ship.flag !== 0);
    }
  },
});

/** A fog cloud stops making new puffs when this many seconds are left, so it has thinned away by its end. */
const CLOUD_FADE = 4.5;
/** Seconds a new cloud's fog takes to roll in, its density at full strength, and the least it thins to before it goes. */
const CLOUD_GROW = 1.5;
const CLOUD_FOG_DENSITY = 0.15;
const CLOUD_FOG_FLOOR = 0.002;

/**
 * The flag floats on the water where it was dropped, and is hidden while a ship carries it (the
 * holder shows its own pennant). Power-ups bob and turn; a fog cloud stops billowing near its end.
 */
defineSystem({
  name: "pirates.Props",
  group: PresentationSystemGroup,
  worlds: ["client"],
  onUpdate(_rows, state) {
    const now = state.world.time.time;
    for (const rep of GameObject.findObjectsOfType(Replicated)) {
      const node = rep.node;
      if (!node.isValid || !node.transform) continue;
      const row = { transform: node.transform };
      const flagState = node.getData(FlagState) as FlagView | null;
      if (flagState) {
        const p = row.transform.position;
        show(node.find("Visual"), flagState.carrier < 0);
        const visual = node.find("Visual")?.transform;
        if (visual) visual.position.set(0, (Water.sample(p.x, p.z)?.height ?? 0) + Math.sin(now * 2) * 0.1, 0);
        continue;
      }
      if (node.hasData(Pickup)) {
        const visual = node.find("Visual")?.transform;
        const p = row.transform.position;
        if (visual) {
          visual.position.set(0, (Water.sample(p.x, p.z)?.height ?? 0) + 0.5 + Math.sin(now * 3 + p.x) * 0.15, 0);
          visual.rotation = Quaternion.fromEuler(0, -now * 60 * Mathf.Deg2Rad, 0);
        }
        continue;
      }
      const cloud = node.getData(Cloud) as CloudView | null;
      if (cloud) {
        if (cloud.life < CLOUD_FADE) {
          const puffs = node.find("Visual")?.getBehavior(ParticleSystem);
          if (puffs?.isPlaying) puffs.stop();
        }
        // The fog body (a FogVolume on the prefab) rolls in over its first seconds and thins away with the puffs,
        // never quite to 0: the last volume leaving the scene would recompile every lit material once (ADR 0672).
        const fog = node.find("Fog")?.getBehavior(FogVolume);
        if (fog) {
          const grow = Mathf.clamp((CLOUD_SECONDS - cloud.life) / CLOUD_GROW, 0, 1);
          const thin = Mathf.clamp(cloud.life / CLOUD_FADE, 0, 1);
          fog.density = Math.max(CLOUD_FOG_FLOOR, CLOUD_FOG_DENSITY * grow * grow * (3 - 2 * grow) * thin);
        }
      }
    }
  },
});

/** Plays what the server reports: its sound (sounds.ts) where it happened, a burst where something broke or sank, a lightning bolt. */
defineSystem({
  name: "pirates.PlayFx",
  worlds: ["client"],
  onUpdate(_rows, state) {
    for (const fx of Fx.read()) {
      // The playlist holds the level, variation, bus and falloff; a flat one ignores the position.
      const sound = FX_SOUNDS[fx.kind];
      if (sound) Audio.play(sound, { position: { x: fx.x, y: fx.y, z: fx.z } });
      // A ball into the water splashes through the water itself: the ball's WaterDisturber (prefabs/cannonball.prefab.json).
      if (fx.kind === FxKind.hit || fx.kind === FxKind.sink || fx.kind === FxKind.crunch || fx.kind === FxKind.cloud) {
        const size = fx.kind === FxKind.sink ? 3 : fx.kind === FxKind.cloud ? 6 : 0.7;
        const node = GameObject.instantiate(SPLASH_PREFAB, { position: [fx.x, fx.y, fx.z] });
        node.transform!.scale.set(size, size, size);
      }
      if (fx.kind === FxKind.lightning) {
        GameObject.instantiate(BOLT_PREFAB, { position: [fx.x, 0, fx.z] });
        flash(state.world);
      }
    }
  },
});

/** The arena's edge on the water: a glowing line of floats, with a buoy every few, built per arena from their prefabs. */
const EDGE_FLOAT_PREFAB = "prefabs/edge_float.prefab.json";
const BUOY_PREFAB = "prefabs/buoy.prefab.json";
const EDGE_SPACING = 2.5;
const BUOY_EVERY = 4;
interface Edge {
  radius: number;
  root: GameObject;
  floats: { transform: Transform; x: number; z: number; lift: number }[];
}
const edges = new WeakMap<object, Edge>();

function buildEdge(radius: number): Edge {
  const root = GameObject.create("Arena Edge");
  const floats: Edge["floats"] = [];
  const count = Math.max(24, Math.round((2 * Math.PI * radius) / EDGE_SPACING));
  const length = ((2 * Math.PI * radius) / count) * 0.8;
  for (let i = 0; i < count; i++) {
    const a = (i / count) * Math.PI * 2;
    const x = Math.sin(a) * radius, z = -Math.cos(a) * radius;
    const yaw = Math.PI - a;
    const float = GameObject.instantiate(EDGE_FLOAT_PREFAB, { parent: root, position: [x, 0, z], name: `Float ${i + 1}` });
    float.transform!.rotation = Quaternion.fromEuler(0, yaw, 0);
    float.transform!.scale.x = length;
    floats.push({ transform: float.transform!, x, z, lift: 0.12 });
    if (i % BUOY_EVERY !== 0) continue;
    const buoy = GameObject.instantiate(BUOY_PREFAB, { parent: root, position: [x, 0, z], name: `Buoy ${i / BUOY_EVERY + 1}` });
    buoy.transform!.rotation = Quaternion.fromEuler(0, yaw, 0);
    floats.push({ transform: buoy.transform!, x, z, lift: -0.05 });
  }
  return { radius, root, floats };
}

/** Builds the arena's edge once its radius is known (again when the arena changes) and floats it on the waves. */
defineSystem({
  name: "pirates.ArenaEdge",
  group: PresentationSystemGroup,
  worlds: ["client"],
  onUpdate(_rows, state) {
    if (!game()) return;
    const radius = arenaRadius();
    let edge = edges.get(state.world);
    if (!edge || !edge.root.isValid || edge.radius !== radius) {
      if (edge?.root.isValid) GameObject.destroy(edge.root);
      edge = buildEdge(radius);
      edges.set(state.world, edge);
    }
    for (const f of edge.floats) f.transform.position.y = (Water.sample(f.x, f.z)?.height ?? 0) + f.lift;
  },
});
