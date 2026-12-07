import {
  Animator,
  Audio,
  CharacterController2D,
  Decals,
  GameBehavior,
  GameObject,
  InputPlayers,
  Physics2D,
  type PlayerInput,
  RigidBody2D,
  SpriteRenderer,
  Time,
  Vector3,
  behavior,
  field,
} from "myco";

const SHEET = "asset:textures/arcade/harbour_sprites.png";
const CLIPS = {
  idle: `${SHEET}#Flip/idle`,
  run: `${SHEET}#Flip/run`,
  jump: `${SHEET}#Flip/jump`,
  fall: `${SHEET}#Flip/fall`,
} as const;
type Pose = keyof typeof CLIPS;
const SPLATS = [`${SHEET}#splat_gull`, `${SHEET}#splat_paint`, `${SHEET}#splat_tar`];
const SOUND = {
  jump: "audio/arcade/jump.generator.json",
  land: "audio/arcade/land.generator.json",
  coin: "audio/arcade/coin.generator.json",
  hit: "audio/arcade/hit.generator.json",
  splash: "audio/arcade/splash.generator.json",
  start: "audio/arcade/start.generator.json",
} as const;

/**
 * Harbour Runner, the 2D mini-game on the arcade cabinet's screen (station 8). A sailor runs the quays left to right:
 * a `CharacterController2D` with coyote time and a jump buffer, Down + Jump drops through the planks, the sea sends
 * them back to the start, the lighthouse flag at `goalX` is the finish. Gulls knock the runner back and leave splats
 * (`Decals.stamp`). The camera follows, clamped to the level; the stacked crates are physics bodies the runner shoves.
 *
 * While nobody plays (`setPlaying(false)`) it runs itself in attract mode: the runner jumps at walls and gaps, the
 * title and a blinking "PRESS ENTER" show, and it makes no sound. The cabinet switches it with `setPlaying`.
 *
 * Every position here is in the game root's frame (its children's local positions): the root sits far above the bay,
 * unrotated and unscaled, so local and world differ only by the root's position.
 */
@behavior("techdemo.HarbourRunner")
export class HarbourRunner extends GameBehavior {
  @field(GameObject) runner: GameObject | null = null;
  @field(GameObject) camera: GameObject | null = null;
  /** "PRESS ENTER", blinking in attract mode. */
  @field(GameObject) prompt: GameObject | null = null;
  /** The title, shown in attract mode. */
  @field(GameObject) title: GameObject | null = null;
  @field([GameObject]) gulls: (GameObject | null)[] = [];
  @field([GameObject]) crates: (GameObject | null)[] = [];
  /** The camera's x range (it stops at the level's ends). */
  @field(Number) minCameraX = 15;
  @field(Number) maxCameraX = 105;
  @field(Number) cameraY = 8.6;
  /** Reaching this x wins. */
  @field(Number) goalX = 114.5;
  /** Below this y the runner (or a crate) has fallen in the sea. */
  @field(Number) killY = 2.6;
  /** Units per second. */
  @field(Number) speed = 7;
  /** Take-off speed, units per second (about 4.5 units of height with `gravity`). */
  @field(Number) jumpSpeed = 18.5;
  /** Units per second squared. */
  @field(Number) gravity = 38;

  private isPlaying = false;
  private ready = false;
  private controller: CharacterController2D | null = null;
  private animator: Animator | null = null;
  private sprite: SpriteRenderer | null = null;
  private player: PlayerInput | null = null;
  private readonly spawn = new Vector3();
  private readonly origin = new Vector3();
  private crateHomes: Vector3[] = [];
  private crateBodies: (RigidBody2D | null)[] = [];
  private gullCooldown: number[] = [];
  private readonly motion = { x: 0, y: 0 };
  private readonly rayFrom = { x: 0, y: 0 };
  private readonly down = { x: 0, y: -1 };
  private readonly zero = { x: 0, y: 0 };
  private readonly stampAt = new Vector3();
  private readonly stamp = {
    position: this.stampAt as Vector3,
    sprite: SPLATS[0],
    rotation: 0,
    opacity: 0.9,
    sortingLayer: "ArcadeWorld",
    orderInLayer: 6,
    lifetime: 8,
    fadeOut: 1.5,
  };
  private readonly soundOptions = { volume: 0.5 };
  private vx = 0;
  private vy = 0;
  private knock = 0;
  private coyote = 0;
  private buffered = 0;
  private wasGrounded = true;
  private facing = 1;
  private pose: Pose = "idle";
  private clock = 0;
  private thinkIn = 0;
  private autoJumpIn = 1;

  /** True while someone is at the controls (false: attract mode). */
  get playing(): boolean { return this.isPlaying; }

  /** Hand the game to a player (true) or back to attract mode (false). Each switch starts a fresh run. */
  setPlaying(playing: boolean): void {
    if (this.isPlaying === playing) return;
    this.isPlaying = playing;
    this.respawn();
    if (playing) this.sound(SOUND.start);
  }

  start(): void {
    this.origin.copy(this.transform.worldPosition);
    const t = this.runner?.transform;
    if (t) this.spawn.copy(t.position);
    this.controller = this.runner?.getComponent(CharacterController2D) ?? null;
    this.animator = this.runner?.getComponent(Animator) ?? null;
    this.sprite = this.runner?.getComponent(SpriteRenderer) ?? null;
    this.crateHomes = this.crates.map((c) => (c?.transform ? c.transform.position.clone() : new Vector3()));
    this.crateBodies = this.crates.map((c) => c?.getComponent(RigidBody2D) ?? null);
    this.gullCooldown = this.gulls.map(() => 0);
    this.ready = true;
  }

  update(): void {
    const dt = Time.deltaTime;
    if (dt <= 0 || !this.controller || !this.runner?.transform) return;
    this.clock += dt;
    const input = this.isPlaying ? (this.player ?? (this.player = InputPlayers.get(0))) : null;

    // What the runner wants this frame: from the player, or from the attract-mode pilot.
    let move = 0, jump = false, drop = false;
    if (input) {
      move = input.value("arcadeMove");
      jump = input.pressed("arcadeJump");
      drop = input.held("arcadeDown");
    } else {
      move = 0.8;
      jump = this.think(dt);
    }

    const grounded = this.controller.isGrounded;
    this.coyote = grounded ? 0.1 : this.coyote - dt;
    this.buffered = jump ? 0.12 : this.buffered - dt;
    if (this.buffered > 0 && this.coyote > 0) {
      this.buffered = 0;
      this.coyote = 0;
      if (drop) this.controller.dropThrough();
      else {
        this.vy = this.jumpSpeed;
        this.sound(SOUND.jump);
      }
    }
    // A short hop when the jump button is let go early.
    if (input && this.vy > 0 && !input.held("arcadeJump")) this.vy -= this.gravity * dt;

    this.knock = Math.max(0, this.knock - dt);
    const target = move * this.speed;
    this.vx = this.knock > 0 ? this.vx : this.vx + (target - this.vx) * Math.min(1, dt * (grounded ? 18 : 8));
    this.vy -= this.gravity * dt;
    this.motion.x = this.vx * dt;
    this.motion.y = this.vy * dt;
    const flags = this.controller.move(this.motion);
    if (flags.below && this.vy < 0) {
      if (!this.wasGrounded && this.vy < -12) this.sound(SOUND.land);
      this.vy = 0;
    }
    if (flags.above && this.vy > 0) this.vy = 0;
    this.wasGrounded = flags.below;
    if (Math.abs(move) > 0.1) this.facing = move > 0 ? 1 : -1;

    const p = this.runner.transform.position;
    if (p.y < this.killY) {
      this.splat(p.x, this.killY + 1.2, 2);
      this.sound(SOUND.splash);
      this.respawn();
    } else if (p.x >= this.goalX) {
      this.sound(SOUND.coin);
      this.respawn();
    }

    this.gullHits(dt);
    this.keepCrates();
    this.animate(flags.below);
    this.follow();
    this.blink();
  }

  /** The attract-mode pilot: jump at walls and before gaps, now and then for show. True to jump this frame. */
  private think(dt: number): boolean {
    const c = this.controller!;
    if (!c.isGrounded) return false;
    if (c.collisionFlags.sides) return true;
    this.autoJumpIn -= dt;
    if (this.autoJumpIn <= 0) {
      this.autoJumpIn = 1.2 + Math.random() * 2.5;
      return true;
    }
    this.thinkIn -= dt;
    if (this.thinkIn > 0) return false;
    this.thinkIn = 0.1;
    const p = this.runner!.transform!.position;
    this.rayFrom.x = this.origin.x + p.x + 1.4;
    this.rayFrom.y = this.origin.y + p.y;
    return Physics2D.raycast(this.rayFrom, this.down, 3) === null;
  }

  private gullHits(dt: number): void {
    const p = this.runner!.transform!.position;
    for (let i = 0; i < this.gulls.length; i++) {
      this.gullCooldown[i] -= dt;
      const g = this.gulls[i]?.transform;
      if (!g || this.gullCooldown[i] > 0) continue;
      const gp = g.position;
      const dx = gp.x - p.x, dy = gp.y - p.y;
      if (dx * dx + dy * dy < 0.9) {
        // Knocked back and down, away from the gull.
        this.vx = dx > 0 ? -9 : 9;
        this.vy = 6;
        this.knock = 0.35;
        this.gullCooldown[i] = 1.5;
        this.splat(p.x, p.y - 0.6, 0);
        this.sound(SOUND.hit);
      } else if (Math.abs(dx) < 0.3 && dy > 1.5 && Math.random() < dt * 0.8) {
        // A gift from above, on whatever is below the gull (roughly the runner's height).
        this.gullCooldown[i] = 3;
        this.splat(gp.x, p.y - 0.6, 1);
      }
    }
  }

  private splat(x: number, y: number, kind: number): void {
    this.stampAt.set(this.origin.x + x, this.origin.y + y, this.origin.z);
    this.stamp.sprite = SPLATS[kind];
    this.stamp.rotation = Math.random() * Math.PI * 2;
    Decals.stamp(this.stamp);
  }

  /** Crates shoved into the sea come back to their stack. */
  private keepCrates(): void {
    for (let i = 0; i < this.crates.length; i++) {
      const t = this.crates[i]?.transform;
      if (!t || t.position.y >= this.killY - 1) continue;
      t.position = this.crateHomes[i];
      const body = this.crateBodies[i];
      if (body) {
        body.velocity = this.zero;
        body.angularVelocity = 0;
      }
    }
  }

  private animate(grounded: boolean): void {
    const pose: Pose = !grounded ? (this.vy > 0 ? "jump" : "fall") : Math.abs(this.vx) > 0.6 ? "run" : "idle";
    if (pose !== this.pose) {
      this.pose = pose;
      void this.animator?.play(CLIPS[pose]);
    }
    if (this.sprite) this.sprite.flipX = this.facing < 0;
  }

  private follow(): void {
    const cam = this.camera?.transform;
    if (!cam) return;
    const x = this.runner!.transform!.position.x;
    const c = cam.position;
    c.x = Math.min(this.maxCameraX, Math.max(this.minCameraX, x));
    c.y = this.cameraY;
  }

  private blink(): void {
    if (this.title && this.title.active === this.isPlaying) this.title.setActive(!this.isPlaying);
    const show = !this.isPlaying && this.clock % 1.1 < 0.7;
    if (this.prompt && this.prompt.active !== show) this.prompt.setActive(show);
  }

  private respawn(): void {
    if (!this.ready) return;
    const t = this.runner?.transform;
    if (t) t.position = this.spawn;
    this.vx = 0;
    this.vy = 0;
    this.knock = 0;
    this.facing = 1;
    this.autoJumpIn = 1;
  }

  private sound(path: string): void {
    if (this.isPlaying) Audio.play(path, this.soundOptions);
  }
}
