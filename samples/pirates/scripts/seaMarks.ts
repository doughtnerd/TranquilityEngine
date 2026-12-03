// The marks ships leave on the sea, drawn where the game is drawn (client Worlds, and the menu's own
// World for its backdrop ships), never on the server (its ships carry the same components, but nothing
// draws there): they're only for the eye. (Rain rings the water
// in its own effect, effects/rain.particles.json: drops die where they meet the scene's depth, and
// some deaths spawn a flat ring there.)
// - Wakes are the water's own (ADR 0459, 0663, 0665): each ship carries a WaterWake (ship.prefab.json; the
//   menu's backdrop ships in menu.scene.json) pressing its baked hull footprint, and the sea draws its
//   bow wave and stern wake as strongly as the ship is fast (a simulated height field near the camera,
//   a foam trail beyond it). This script only hides a ship's wake while this client can't see the
//   ship (inside someone else's fog cloud) or it has sunk.
// - Bow spray: the ship's two "Bow Spray" emitters at the stem (effects/bowspray.particles.json) throw
//   water up and out along each side of the bow, as hard as the ship is fast.
import { GameObject, ParticleSystem, Replicated, Water, WaterWake, defineSystem, PresentationSystemGroup } from "myco";
import { SHIP_SPEED, cloudSpots, inCloudAmong, myShip, ships } from "./data";
import { MenuBackdrop } from "./behaviors/MenuBackdrop";

/** The speed (m/s) where the spray starts; it is full at SHIP_SPEED. */
const SPRAY_FROM = 2;
/** How quickly the measured speed follows the ship (per second); a jump further than this (a respawn) resets it. */
const SPEED_FOLLOW = 6;
const JUMP = 8;

interface Bow {
  x: number;
  z: number;
  speed: number;
  wake: WaterWake | undefined;
  sprays: ParticleSystem[];
}
const bows = new WeakMap<object, Map<GameObject, Bow>>();

/** The ship's own wake and its two spray emitters, as its prefab (or the menu scene) gives them. */
function findBow(node: GameObject): Bow {
  const p = node.transform!.worldPosition;
  const sprays = ["Bow Spray (port)", "Bow Spray (starboard)"]
    .map((name) => node.find(name)?.getBehavior(ParticleSystem))
    .filter((ps): ps is ParticleSystem => !!ps);
  return { x: p.x, z: p.z, speed: 0, wake: node.getComponent(WaterWake) ?? undefined, sprays };
}

/** The ships to mark: the match's (each hidden from this client while it's inside someone else's fog cloud), and the menu backdrop's. */
function sailing(): { node: GameObject; hidden: boolean; sunk: boolean }[] {
  const out: { node: GameObject; hidden: boolean; sunk: boolean }[] = [];
  const all = ships();
  if (all.length) {
    const spots = cloudSpots();
    const team = myShip()?.data.team ?? -1;
    for (const s of all) {
      const mine = s.node.getBehavior(Replicated)?.isOwnedLocally ?? false;
      const p = s.node.transform!.position;
      out.push({ node: s.node, hidden: !mine && inCloudAmong(spots, p.x, p.z, team), sunk: s.data.sunk > 0 });
    }
  }
  for (const backdrop of GameObject.findObjectsOfType(MenuBackdrop)) {
    for (const node of backdrop.node.children) if (node.name.startsWith("Ship") && node.transform) out.push({ node, hidden: false, sunk: false });
  }
  return out;
}

/** Drives every ship's wake and bow spray, hidden while this client can't see the ship or it has sunk. */
defineSystem({
  name: "pirates.ShipWakes",
  group: PresentationSystemGroup,
  worlds: ["client", "local"],
  after: ["pirates.ShipVisuals"],
  onUpdate(_rows, state) {
    let map = bows.get(state.world);
    if (!map) bows.set(state.world, (map = new Map()));
    const dt = state.dt;
    const seen = new Set<GameObject>();
    const surface = Water.surface;
    for (const ship of sailing()) {
      seen.add(ship.node);
      let bow = map.get(ship.node);
      if (!bow) map.set(ship.node, (bow = findBow(ship.node)));
      if (bow.wake) bow.wake.strength = ship.hidden || ship.sunk ? 0 : 1;

      // The spray, as hard as the ship is fast (its speed measured from how it moves).
      const p = ship.node.transform!.worldPosition;
      const moved = Math.hypot(p.x - bow.x, p.z - bow.z);
      if (moved > JUMP) bow.speed = 0;
      else if (dt > 0) bow.speed += (moved / dt - bow.speed) * (1 - Math.exp(-SPEED_FOLLOW * dt));
      bow.x = p.x;
      bow.z = p.z;
      const t = Math.min(1, Math.max(0, (bow.speed - SPRAY_FROM) / (SHIP_SPEED - SPRAY_FROM)));
      const spray = ship.hidden || ship.sunk || !surface ? 0 : t * t;
      for (const ps of bow.sprays) ps.emissionScale = spray;
    }
    // Forget ships that have gone.
    for (const node of [...map.keys()]) if (!seen.has(node)) map.delete(node);
  },
});
