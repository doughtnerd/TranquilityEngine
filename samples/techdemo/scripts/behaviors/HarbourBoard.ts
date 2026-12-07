import { Engine, GameBehavior, InputPlayers, Locale, UIView, behavior, field } from "myco";
import { regattaMirror, resetRegattaMirror } from "../systems/regatta";

/**
 * The regatta's link conditions, as `project.json`'s `bootstrap` declares them: the start-up client World
 * ("RegattaClient") and one client template per combination of the board's two toggles, each linked to RegattaServer
 * over loopback on its own path (so the server listens with those conditions for what it sends, too).
 */
export const REGATTA_LINKS = {
  calm: { world: "RegattaClient Calm", latencyMs: 20, jitterMs: 0, loss: 0 },
  lag: { world: "RegattaClient Lag", latencyMs: 220, jitterMs: 30, loss: 0 },
  lossy: { world: "RegattaClient Lossy", latencyMs: 20, jitterMs: 0, loss: 0.1 },
  storm: { world: "RegattaClient Storm", latencyMs: 220, jitterMs: 30, loss: 0.1 },
} as const;
export type RegattaLink = keyof typeof REGATTA_LINKS;

/** The link for the board's two toggles. */
const LINK_OF = (highLatency: boolean, loss: boolean): RegattaLink => (highLatency ? (loss ? "storm" : "lag") : loss ? "lossy" : "calm");

/**
 * The harbour master's board (station 12): a world-space UI (`UIView` mode `world`, `ui/HarbourBoard.svelte`) that
 * explains the regatta on the bay and changes its network link.
 *
 * - **Latency** and **Loss** (its buttons, or the office's input context: L and P, the d-pad's left and right) switch
 *   the link between 20 and 220 ms (with 30 ms of jitter) and between no loss and 10%. The engine has no call that
 *   changes a running link's simulated conditions from game code (the editor's network sliders reach inside the
 *   session), so the board does what the public API allows: it unloads the client World and creates the client
 *   template linked with those conditions (`bootstrap.templates`, `bootstrap.links`). The server World keeps racing; the
 *   new client joins it, is handed the blue boat and catches up within a round trip.
 * - **Rebind** (B, or its button) rebinds the Latency key to the next press (`PlayerInput.rebind`), and the prompts
 *   follow the binding and the device last used (`PlayerInput.prompt`).
 * - It shows the round trip the client measures, whether it predicts the blue boat, whether the far mark is relevant to
 *   it, and how to reach the debug link. Every string is by key (`strings/office*.strings.json`, en, fr, de).
 *
 * It checks four times a second whether what it says changed, and rebuilds its text only then.
 */
@behavior("techdemo.HarbourBoard")
export class HarbourBoard extends GameBehavior {
  /** Seconds between text refreshes. */
  @field(Number) refreshSeconds = 0.25;

  private highLatency = false;
  private loss = false;
  private switching = false;
  private rebinding = false;
  private clock = 0;
  /** What the text was last built from, packed: changes rebuild it. */
  private shown = "";
  private readonly on = {
    latency: (): void => void this.toggleLatency(),
    loss: (): void => void this.toggleLoss(),
    rebind: (): void => void this.rebindLatency(),
  };

  /** The link the regatta's client World uses now. */
  get link(): RegattaLink {
    return LINK_OF(this.highLatency, this.loss);
  }

  start(): void {
    resetRegattaMirror();
    const ui = this.node.getComponent(UIView);
    if (ui) ui.props.on = this.on;
    this.refresh(true);
  }

  update(): void {
    const input = InputPlayers.get(0);
    if (input && !this.rebinding) {
      if (input.performed("toggleLatency")) void this.toggleLatency();
      if (input.performed("toggleLoss")) void this.toggleLoss();
      if (input.performed("rebindLatency")) void this.rebindLatency();
    }
    this.clock += this.time.unscaledDeltaTime;
    if (this.clock >= this.refreshSeconds) {
      this.clock = 0;
      this.refresh(false);
    }
  }

  /** Switch between 20 ms and 220 ms (with jitter). Resolves once the new client World exists. */
  toggleLatency(): Promise<void> {
    return this.switchTo(!this.highLatency, this.loss);
  }

  /** Switch between no loss and 10% loss. Resolves once the new client World exists. */
  toggleLoss(): Promise<void> {
    return this.switchTo(this.highLatency, !this.loss);
  }

  /** Bind the Latency toggle to the next key or button pressed (Escape cancels). */
  async rebindLatency(): Promise<void> {
    const input = InputPlayers.get(0);
    if (!input || this.rebinding) return;
    this.rebinding = true;
    this.refresh(true);
    try {
      await input.rebind("toggleLatency");
    } finally {
      this.rebinding = false;
      this.refresh(true);
    }
  }

  private async switchTo(highLatency: boolean, loss: boolean): Promise<void> {
    if (this.switching) return;
    const next = REGATTA_LINKS[LINK_OF(highLatency, loss)];
    this.switching = true;
    this.highLatency = highLatency;
    this.loss = loss;
    this.refresh(true);
    try {
      const old = Engine.findWorld(regattaMirror.clientWorld);
      if (old?.alive) await old.unload();
      // Gone before the next one comes: the blue boat goes back to the server, then to the new connection.
      regattaMirror.clientSeen[0] = regattaMirror.clientSeen[1] = 0;
      regattaMirror.connected = 0;
      Engine.createWorld(next.world);
      regattaMirror.clientWorld = next.world;
    } catch (err) {
      console.error(`[techdemo] The harbour board couldn't switch the regatta's link to "${next.world}":`, err);
    } finally {
      this.switching = false;
      this.refresh(true);
    }
  }

  /** Rebuild the board's text if what it shows changed (or `force`). */
  private refresh(force: boolean): void {
    const ui = this.node.getComponent(UIView);
    if (!ui) return;
    const m = regattaMirror;
    const rtt = Math.round(m.rtt / 5) * 5;
    const input = InputPlayers.get(0);
    const latencyKey = input?.prompt("toggleLatency")?.label ?? "L";
    const lossKey = input?.prompt("toggleLoss")?.label ?? "P";
    const rebindKey = input?.prompt("rebindLatency")?.label ?? "B";
    const state = `${Locale.language}|${this.link}|${this.switching}|${this.rebinding}|${m.connected}|${rtt}|${m.predicted[0]}|${m.farMark}|${latencyKey}|${lossKey}|${rebindKey}`;
    if (!force && state === this.shown) return;
    this.shown = state;
    const link = REGATTA_LINKS[this.link];
    const p = ui.props;
    p.title = Locale.t("office.board.title");
    p.subtitle = Locale.t("office.board.subtitle");
    p.latency = Locale.t("office.board.latency", { ms: link.latencyMs, jitter: link.jitterMs });
    p.loss = Locale.t("office.board.loss", { percent: Math.round(link.loss * 100) });
    p.latencyButton = Locale.t("office.board.toggle", { key: latencyKey });
    p.lossButton = Locale.t("office.board.toggle", { key: lossKey });
    p.status = this.switching ? Locale.t("office.board.switching") : m.connected ? Locale.t("office.board.rtt", { ms: rtt }) : Locale.t("office.board.connecting");
    p.blue = Locale.t(m.predicted[0] ? "office.board.blue.predicted" : "office.board.blue.waiting");
    p.red = Locale.t("office.board.red");
    p.farMark = Locale.t(m.farMark ? "office.board.mark.seen" : "office.board.mark.hidden");
    p.rebind = this.rebinding ? Locale.t("office.board.rebind.waiting") : Locale.t("office.board.rebind", { key: rebindKey, latencyKey });
    p.debugLink = Locale.t("office.board.debug");
    p.splitScreen = Locale.t("office.board.splitscreen");
  }
}
