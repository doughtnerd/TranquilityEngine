import { Audio, GameBehavior, GameObject, Transform, UIScreens, behavior, defineSystem, PresentationSystemGroup } from "myco";
import { Obstacle, SHIP_HP, myShip, type ObstacleView, type ShipInfo } from "../data";
import { HARBOUR_SNAPSHOT, STORM_PARAMETER, UI_CLICK } from "../sounds";

/** A ship's name on the scoreboard. */
export function captain(s: ShipInfo, names?: ReadonlyMap<number, string>): string {
  return names?.get(s.data.team) ?? (s.rep.isOwnedLocally ? "You" : s.data.bot ? `Bot ${s.data.team + 1}` : `Captain ${s.data.team + 1}`);
}

/** Names by team, from the lobby when there is one (lobby.ts sets it). */
export let captainNames: (() => ReadonlyMap<number, string>) | null = null;
export function setCaptainNames(names: (() => ReadonlyMap<number, string>) | null): void {
  captainNames = names;
}

/**
 * The heads-up display's game side (ADR 0668). What it shows comes from its UI service (hudService.ts) into ui/Hud.svelte;
 * this script owns what the game does around it: the "Leave the match?" dialog (a screen, `leave`, pushed and popped on the
 * `leave` action, and closed by the UI's cancel), leaving the match from it (the `confirmLeave` action its Leave button
 * performs), a gamepad's rumble on hits, and the mix (the `Harbour` snapshot under the dialog; no storm once it's gone).
 */
@behavior("pirates.Hud", { worlds: ["client"] })
export class Hud extends GameBehavior {
  /**
   * Leaves the match for the room (lobby.ts sets it when this World is the page's lobby match);
   * without it the dialog has no Leave button.
   */
  leaveMatch: (() => void) | null = null;

  /** Replaces "Next match in…" under the results (a lobby's match says where players go next). */
  resultsNote: string | null = null;

  /** The arena's islands and rocks, as circles (`pirates.Chart` gathers them). */
  land: readonly { x: number; z: number; r: number }[] = [];

  /** Whether the dialog was open last frame (the mix changes when it opens or closes; Escape closing it isn't a reopen). */
  private wasLeaving = false;
  /** This ship's hull last frame, to feel hits on a gamepad. */
  private lastHp = SHIP_HP;

  /**
   * True while the "Leave the match?" dialog is open: the `leave` action opens and closes it. The helm then
   * holds its course and doesn't fire (client.ts, `heldHelm`). Setting it opens or closes the dialog.
   */
  get leaving(): boolean {
    return UIScreens.of(this.world).current?.name === "leave";
  }

  set leaving(open: boolean) {
    if (open === this.leaving) return;
    if (open) UIScreens.of(this.world).push("leave");
    else UIScreens.of(this.world).pop();
  }

  /** Leaving the match puts the mix back: no harbour dip, no storm. */
  onDisable(): void {
    if (this.wasLeaving) Audio.clearSnapshot(0.4);
    this.wasLeaving = false;
    Audio.setParameter(STORM_PARAMETER, 0);
  }

  update(): void {
    // The `leave` action (Escape, Start) opens and closes the dialog; the UI's cancel (Escape, the east button) has
    // already closed it this frame when it was open, which isn't a press to open it again.
    if (this.input.performed("leave")) this.leaving = !this.wasLeaving;
    if (this.input.performed("confirmLeave") && this.leaving && this.leaveMatch) {
      this.leaving = false;
      Audio.play(UI_CLICK);
      this.leaveMatch();
      return; // this World is going
    }
    if (this.leaving !== this.wasLeaving) {
      this.wasLeaving = this.leaving;
      if (this.wasLeaving) Audio.snapshot(HARBOUR_SNAPSHOT, 0.25);
      else Audio.clearSnapshot(0.4);
      Audio.play(UI_CLICK);
    }
    this.rumble();
  }

  /** A gamepad feels each hit on this ship. */
  private rumble(): void {
    const ship = myShip();
    const hp = ship ? Math.max(0, ship.data.hp) : SHIP_HP;
    if (ship && hp < this.lastHp && ship.data.sunk <= 0) this.input.rumble(0.35 + 0.4 * Math.min(1, (this.lastHp - hp) / 25), 0.6, 160);
    this.lastHp = ship ? hp : SHIP_HP;
  }
}

/** Gathers the arena's islands and rocks for the minimap (they don't move, but arenas change). */
defineSystem({
  name: "pirates.Chart",
  group: PresentationSystemGroup,
  worlds: ["client"],
  query: [Transform, Obstacle],
  onUpdate(rows) {
    const hud = GameObject.findObjectOfType(Hud);
    if (!hud) return;
    const out: { x: number; z: number; r: number }[] = [];
    for (const row of rows) {
      const w = row.transform.worldPosition;
      out.push({ x: w.x, z: w.z, r: (row.obstacle as ObstacleView).radius * row.transform.worldScale.x });
    }
    hud.land = out;
  },
});
