/**
 * @internal What the lights of a World put in the core's light atlas (CM4's task D9b): their cookies' images (ADR 0785
 * section 2) and their photometric profiles (ADR 0688), as the frame's `CookieRect` and `IesProfile` records, and what
 * `lightRows.ts` writes of them in a light's row. The core draws the atlas itself
 * (`render-core/src/passes/lighting/lights/atlas.rs`).
 *
 * **Which lights have their cookie** is Babylon's rule (`babylon/lighting.ts`, `selectCookies`): of the lights that shine and
 * can take one, the directional lights and then the nearest to the camera, as many as the tier's `cookieLights`; the others
 * shine without, which is said once a tier. A light whose image is on its way, can't be read or has no room in the
 * atlas shines without it too, the last two said by the image's name. A render texture's picture is said as well: the
 * core has no camera that draws into one until task F27.
 *
 * **A cookie's place** is the shared allocator's (`lights/cookieAtlas.ts`), one an image and projection, however many
 * lights have it. Its image is a texture of the core's table (`materialTextures.ts`: read again when its file or the device
 * changes), kept with its place for {@link KEPT_FRAMES} after its last light went, so a light that comes and goes loads
 * nothing again. `CookieRect.version` counts the times the core took the image's texels.
 *
 * **The records** say every cookie in use and every profile, each frame, up to {@link RECTS_MOST} and
 * {@link PROFILES_MOST}, those the core has not heard of first and the others in turn: a frame's records may never
 * reach the core (a worker's packets merge), and the next frame's then say it. A light names a row only once a record gave it.
 *
 * **A profile** is read once, by a spot light that shines; its peak in candela is part of the light's intensity
 * (`lightRows.ts`). While it loads, and when it can't be read, the light has its cone.
 *
 * A steady frame allocates nothing. Imports nothing of Babylon (`src/engine/tests/coreFramePath.test.ts`).
 */
import { onceWarner } from "../../../core/onceWarnings";
import type { World } from "../../../core/World";
import { Assets } from "../../../scene/Assets";
import { normalizeAssetPath } from "../../../scene/assetPath";
import type { Light } from "../../components";
import { Graphics } from "../../Graphics";
import { CookieAtlas } from "../../lights/cookieAtlas";
import { cookieKind, type CookieRect } from "../../lights/cookies";
import { pointCookieSide, type CookieProjection } from "../../lights/cookieTexels";
import { IES_SPOT_SAMPLES, iesSpotRow, parseIes } from "../../lights/ies";
import { selectNearest } from "../../lights/lightRules";
import { renderSpace } from "../../renderOrigin";
import { isRenderTexturePath } from "../../renderTexture";
import {
  COOKIE_PROJECTION_AREA,
  COOKIE_PROJECTION_DIRECTIONAL,
  COOKIE_PROJECTION_POINT,
  COOKIE_PROJECTION_SPOT,
  COOKIE_RECT,
  IES_PROFILE,
} from "../abi";
import type { FrameInputs } from "../CoreHost";
import type { FrameRecords } from "../frameRecords";
import type { CoreFrameContext } from "./hooks";
import { decodeOnPage, MaterialTextures } from "./materialTextures";

/** The rows of each kind the core holds (`atlas.rs`: `COOKIES`, `PROFILES`; the most `cookieLights` a tier may have). */
const ROWS = 64;
/** The most records of each kind a frame says: what the frame's block has room for beside every other kind's. */
const RECTS_MOST = 32;
const PROFILES_MOST = 4;
/** The frames an image or a profile outlives the last light that names it. */
const KEPT_FRAMES = 600;

const PROJECTION: Record<CookieProjection, number> = {
  spot: COOKIE_PROJECTION_SPOT,
  point: COOKIE_PROJECTION_POINT,
  directional: COOKIE_PROJECTION_DIRECTIONAL,
  area: COOKIE_PROJECTION_AREA,
};

/** One image file, in the core's texture table for as long as a cookie is of it. */
interface Image {
  /** The path as its lights spell it, and the file. */
  readonly path: string;
  readonly file: string;
  readonly textures: MaterialTextures;
  /** Its size as it was last decoded, and the decodes asked for: the last asked for is the one that counts. */
  width: number;
  height: number;
  asked: number;
  cookies: number;
}

/** One image as a kind of light projects it. */
interface Cookie {
  readonly id: string;
  readonly projection: CookieProjection;
  readonly image: Image;
  /** The frames a light last named it, and last had it. */
  named: number;
  used: number;
  /** Its row in the core's atlas and its place there; −1 and null: none. */
  row: number;
  rect: CookieRect | null;
  /** The frame a record last told the core what its row is; 0: none has. */
  said: number;
  /** What the records say of the image: its texture, and its texels' version. */
  handle: number;
  version: number;
  /** The atlas's version and the choice of lights it had no room under ({@link LightAtlasRows.choice}). */
  noRoom: number;
  noRoomIn: number;
}

/** One `.ies` file. */
interface Profile {
  readonly path: string;
  /** The frame a light last named it. */
  named: number;
  /** Its row in the core's atlas; −1: loading, unreadable, or no row left. */
  row: number;
  /** Its samples as the record holds them, four a word, and its peak in candela. */
  readonly samples: Uint32Array;
  peak: number;
  /** The frame a record last told the core; 0: none has. */
  said: number;
}

/** The images and profiles of one surface's lights: see the file's header. */
export class LightAtlasRows {
  private readonly warn = onceWarner({ prefix: "[myco] " });
  private frame = 0;
  private atlas = new CookieAtlas(0);
  private readonly images = new Map<string, Image>();
  /** The cookies by projection, then by the path a light names (as it spells it, so that none is made each frame). */
  private readonly byPath: Readonly<Record<CookieProjection, Map<string, Cookie>>> = { spot: new Map(), point: new Map(), directional: new Map(), area: new Map() };
  private readonly cookies: Cookie[] = [];
  private readonly cookieRows: (Cookie | null)[] = new Array<Cookie | null>(ROWS).fill(null);
  /** The profiles, and by the path a light names. */
  private readonly profiles: Profile[] = [];
  private readonly profileAt = new Map<string, Profile>();
  private readonly profileRows: (Profile | null)[] = new Array<Profile | null>(ROWS).fill(null);
  /** The rows the next frame's turn begins at. */
  private nextRect = 0;
  private nextProfile = 0;
  /** The lights that could have their cookie this frame, and how far each is (−1: a directional one). */
  private readonly candidates: Light[] = [];
  private readonly distances: number[] = [];
  private readonly nearest: number[] = [];
  /** Those that have it, and it; and a number that moves when they are others. */
  private readonly chosen: Light[] = [];
  private readonly chosenCookies: Cookie[] = [];
  private choice = 0;
  private capSaid = -1;
  private readonly evicted: string[] = [];

  constructor(private readonly context: CoreFrameContext) {}

  /**
   * The frame's records, in the writer's `prepare`. `bakedOut`: the baked lights shine in the lightmaps alone. `areas`: the
   * tier draws area lights.
   */
  prepare(world: World, lights: readonly Light[], settings: FrameInputs, bakedOut: boolean, areas: boolean): void {
    const frame = ++this.frame, tier = Graphics.tier, side = tier.cookieAtlas ?? 0;
    if (side !== this.atlas.size) {
      this.atlas = new CookieAtlas(side);
      for (let i = 0; i < this.cookies.length; i++) this.unplace(this.cookies[i]!);
    }
    const named = this.gather(world, lights, bakedOut, areas);
    this.choose(Math.min(ROWS, tier.cookieLights ?? 0));
    for (let i = 0; i < this.cookies.length; i++) this.cookies[i]!.image.textures.step();
    // (the lights drawn before are touched first: none of them loses its place to one that comes)
    for (let i = 0; i < this.chosenCookies.length; i++) this.atlas.touch(this.chosenCookies[i]!.id, frame);
    for (let i = 0; i < this.chosenCookies.length; i++) this.place(this.chosenCookies[i]!);
    // (no square where no light names a cookie: the profiles' rows need none)
    settings.cookieAtlasSize = named ? side : 0;
    this.sayRects(settings.records!);
    this.sayProfiles(settings.records!);
    this.forget();
  }

  /** `light`'s `Light.cookie` this frame: its cookie's row plus one, 0 for none. */
  cookieOf(light: Light): number {
    if (light.cookie === "") return 0;
    const at = this.chosen.indexOf(light);
    if (at < 0) return 0;
    const cookie = this.chosenCookies[at]!;
    return cookie.said !== 0 ? cookie.row + 1 : 0;
  }

  /** `light`'s `Light.ies`: its profile's row plus one, 0 for none. */
  profileOf(light: Light): number {
    const profile = this.profile(light);
    return profile !== undefined && profile.said !== 0 ? profile.row + 1 : 0;
  }

  /** The candela at `light`'s brightest, as its profile has it; 0 while it has none. */
  peakOf(light: Light): number {
    const profile = this.profile(light);
    return profile !== undefined && profile.said !== 0 ? profile.peak : 0;
  }

  /** Lets go of everything: another World's lights come, or none. */
  clear(): void {
    for (let i = this.cookies.length - 1; i >= 0; i--) this.drop(i);
    this.profiles.length = 0;
    this.profileAt.clear();
    this.profileRows.fill(null);
    this.candidates.length = this.chosen.length = this.chosenCookies.length = 0;
  }

  private profile(light: Light): Profile | undefined {
    return light.type === "spot" && light.iesProfile !== "" ? this.profileAt.get(light.iesProfile) : undefined;
  }

  /** Finds the lights that could have their cookie, and marks what every light names. Whether one names a cookie at all. */
  private gather(world: World, lights: readonly Light[], bakedOut: boolean, areas: boolean): boolean {
    const { candidates, distances, frame } = this;
    const sky = this.context.renderHost.contributed.sun != null;
    let n = 0, named = false, eye = false, ex = 0, ey = 0, ez = 0;
    for (let i = 0; i < lights.length; i++) {
      const l = lights[i]!;
      const shines = l.isActiveAndEnabled && !(bakedOut && l.bakeMode === "baked");
      if (l.type === "spot" && l.iesProfile !== "") {
        const profile = this.profileAt.get(l.iesProfile);
        if (profile !== undefined) profile.named = frame;
        else if (shines) this.load(l.iesProfile);
      }
      if (l.cookie === "" || cookieKind(l.type, l.areaShape) === "none") continue;
      named = true;
      const held = this.byPath[projectionOf(l)].get(l.cookie);
      if (held !== undefined) held.named = frame;
      // (the sky gives its sun a brightness of its own)
      if (!shines || !(l.intensity > 0 || (sky && l.type === "directional")) || (l.type === "area" && !areas)) continue;
      let far = -1;
      if (l.type !== "directional") {
        const space = renderSpace(world);
        if (!eye) {
          eye = true;
          const camera = this.context.renderHost.viewCamera()?.gameObject;
          if (camera?.transform) {
            const m = renderSpace(camera.world).matrix(camera.world, camera.entity), o = camera.entity * 16;
            ex = m[o + 12]!;
            ey = m[o + 13]!;
            ez = m[o + 14]!;
          }
        }
        const e = l.node.entity, m = space.matrix(world, e), o = e * 16;
        far = (m[o + 12]! - ex) ** 2 + (m[o + 13]! - ey) ** 2 + (m[o + 14]! - ez) ** 2;
      }
      // (written by index and cut once: emptied and filled again, a list gives its room back each frame)
      distances[n] = far;
      candidates[n++] = l;
    }
    if (candidates.length !== n) candidates.length = n;
    return named;
  }

  /** Of the candidates, the lights that have their cookie, at most `most`. */
  private choose(most: number): void {
    const { candidates, nearest, chosen, chosenCookies, frame } = this;
    const count = this.atlas.size > 0 ? candidates.length : 0;
    selectNearest(this.distances, count, most, nearest);
    if (count > nearest.length && this.capSaid !== most) {
      this.capSaid = most; // (the message is made once a cap, not each frame)
      this.warn(`cap|${most}`, `${count} lights have cookies, more than this quality tier draws (cookieLights ${most}); the farthest light without their cookies.`);
    }
    let moved = chosen.length !== nearest.length;
    for (let i = 0; i < nearest.length; i++) {
      const l = candidates[nearest[i]!]!, projection = projectionOf(l);
      const cookie = this.byPath[projection].get(l.cookie) ?? this.make(l.cookie, projection);
      moved ||= chosen[i] !== l || chosenCookies[i] !== cookie;
      cookie.used = frame;
      chosen[i] = l;
      chosenCookies[i] = cookie;
    }
    if (!moved) return;
    chosen.length = chosenCookies.length = nearest.length;
    this.choice++;
  }

  private make(path: string, projection: CookieProjection): Cookie {
    let image = this.images.get(path);
    if (image === undefined) this.images.set(path, (image = this.open(path)));
    image.cookies++;
    const cookie: Cookie = { id: `${projection} ${path}`, projection, image, named: this.frame, used: this.frame, row: -1, rect: null, said: 0, handle: 0, version: 0, noRoom: -1, noRoomIn: -1 };
    this.byPath[projection].set(path, cookie);
    this.cookies.push(cookie);
    return cookie;
  }

  private open(path: string): Image {
    const file = normalizeAssetPath(path);
    const textures = new MaterialTextures(
      this.context,
      async (texture) => {
        const read = ++image.asked, decoded = await decodeOnPage(texture);
        if (read === image.asked) {
          image.width = decoded.width;
          image.height = decoded.height;
        }
        return decoded;
      },
      undefined,
      () => null,
    );
    const image: Image = { path, file, textures, width: 0, height: 0, asked: 0, cookies: 0 };
    if (isRenderTexturePath(file)) this.warn("rendertexture", `a light's cookie is the render texture "${file}", and the render core draws no camera into a render texture yet; its light draws without it.`);
    else textures.textureId(path, "color");
    return image;
  }

  /** Finds `cookie` its place and its row, once its image is there. */
  private place(cookie: Cookie): void {
    const { image, projection } = cookie, { atlas, frame } = this;
    const handle = image.textures.whole(image.file, "color");
    if (handle === 0) {
      const why = cookie.rect === null ? image.textures.failure(image.file, "color") : null;
      if (why !== null) this.warn(`load|${image.file}`, `the cookie "${image.file}" couldn't load: ${why}`);
      return;
    }
    const version = image.textures.taken;
    if (cookie.rect !== null && cookie.handle === handle && cookie.version === version) return;
    if (cookie.rect === null && cookie.noRoom === atlas.version && cookie.noRoomIn === this.choice) return;
    const cube = projection === "point" ? pointCookieSide(image.width, image.height) : 0;
    const rect = atlas.place(cookie.id, cube || image.width, cube || image.height, frame, this.evicted);
    for (let i = 0; i < this.evicted.length; i++) {
      for (let c = 0; c < this.cookies.length; c++) if (this.cookies[c]!.id === this.evicted[i]) this.unplace(this.cookies[c]!);
      this.warn(`full|${atlas.size}`, `the cookie atlas (${atlas.size}²) is full; the least recently seen cookies are dropped and drawn again when they come back. Use fewer or smaller cookies, or a tier with a larger atlas.`);
    }
    this.evicted.length = 0;
    if (rect === null) {
      this.unplace(cookie);
      cookie.noRoom = atlas.version;
      cookie.noRoomIn = this.choice;
      this.warn(`nofit|${cookie.id}|${atlas.size}`, `the cookie "${image.file}" doesn't fit in the cookie atlas (${atlas.size}²) beside the cookies in view; its light draws without it.`);
      return;
    }
    if (cookie.row < 0) this.cookieRows[(cookie.row = this.freeRow())] = cookie;
    cookie.rect = rect;
    cookie.handle = handle;
    cookie.version = version;
    cookie.said = 0;
  }

  /** A row no cookie has: at most as many are used in a frame as there are, so one seen least recently gives way. */
  private freeRow(): number {
    const rows = this.cookieRows;
    let oldest = 0;
    for (let row = 0; row < rows.length; row++) {
      const cookie = rows[row]!;
      if (cookie === null) return row;
      if (cookie.used < rows[oldest]!.used) oldest = row;
    }
    this.atlas.evict(rows[oldest]!.id);
    this.unplace(rows[oldest]!);
    return oldest;
  }

  private unplace(cookie: Cookie): void {
    if (cookie.row >= 0) this.cookieRows[cookie.row] = null;
    cookie.row = -1;
    cookie.rect = null;
    cookie.said = 0;
  }

  private sayRects(records: FrameRecords): void {
    const rows = this.cookieRows;
    let left = RECTS_MOST;
    for (let row = 0; row < ROWS; row++) {
      const cookie = rows[row]!;
      if (cookie === null) continue;
      // (one whose light has none this frame is said again when it comes back)
      if (cookie.used !== this.frame) cookie.said = 0;
      else if (cookie.said === 0 && left > 0) {
        left--;
        this.sayRect(records, cookie);
      }
    }
    const first = this.nextRect;
    for (let i = 0; i < ROWS && left > 0; i++) {
      const row = (first + i) % ROWS, cookie = rows[row]!;
      if (cookie === null || cookie.said === 0 || cookie.said === this.frame) continue;
      left--;
      this.sayRect(records, cookie);
      this.nextRect = (row + 1) % ROWS;
    }
  }

  private sayRect(records: FrameRecords, cookie: Cookie): void {
    const at = records.add(COOKIE_RECT), data = records.data, f = COOKIE_RECT.fields, rect = cookie.rect!;
    cookie.said = this.frame;
    data.setUint32(at + f.row.offset, cookie.row, true);
    data.setUint32(at + f.image.offset, cookie.handle, true);
    data.setUint32(at + f.version.offset, cookie.version, true);
    data.setUint16(at + f.x.offset, rect.x, true);
    data.setUint16(at + f.y.offset, rect.y, true);
    data.setUint16(at + f.width.offset, rect.width, true);
    data.setUint16(at + f.height.offset, rect.height, true);
    data.setUint8(at + f.mips.offset, rect.mips);
    data.setUint8(at + f.projection.offset, PROJECTION[cookie.projection]);
  }

  private sayProfiles(records: FrameRecords): void {
    const rows = this.profileRows;
    let left = PROFILES_MOST;
    for (let row = 0; row < ROWS && left > 0; row++) {
      const profile = rows[row]!;
      if (profile === null || profile.said !== 0) continue;
      left--;
      this.sayProfile(records, profile);
    }
    const first = this.nextProfile;
    for (let i = 0; i < ROWS && left > 0; i++) {
      const row = (first + i) % ROWS, profile = rows[row]!;
      if (profile === null || profile.named !== this.frame || profile.said === this.frame) continue;
      left--;
      this.sayProfile(records, profile);
      this.nextProfile = (row + 1) % ROWS;
    }
  }

  private sayProfile(records: FrameRecords, profile: Profile): void {
    const at = records.add(IES_PROFILE), data = records.data, f = IES_PROFILE.fields;
    profile.said = this.frame;
    data.setUint32(at + f.row.offset, profile.row, true);
    for (let i = 0; i < profile.samples.length; i++) data.setUint32(at + f.samples.offset + i * 4, profile.samples[i]!, true);
  }

  /** Reads the profile at `path`, which a light names for the first time. */
  private load(path: string): void {
    const file = normalizeAssetPath(path);
    const profile: Profile = { path, named: this.frame, row: -1, samples: new Uint32Array(IES_SPOT_SAMPLES / 4), peak: 0, said: 0 };
    this.profiles.push(profile);
    this.profileAt.set(path, profile);
    // (a file that is not there is refused at once, not by the promise)
    void Promise.resolve()
      .then(() => Assets.bytes(file))
      .then((bytes) => {
        const parsed = parseIes(new TextDecoder().decode(bytes), file);
        for (const problem of parsed.problems) console.warn(`[myco] ${problem}`);
        if (this.profileAt.get(path) !== profile) return; // (let go of meanwhile)
        const spot = iesSpotRow(parsed), out = new DataView(profile.samples.buffer);
        for (let i = 0; i < IES_SPOT_SAMPLES; i++) out.setUint8(i, Math.round(Math.min(1, Math.max(0, spot[i]!)) * 255));
        for (let i = 0; i < profile.samples.length; i++) profile.samples[i] = out.getUint32(i * 4, true);
        profile.peak = parsed.maxCandela;
        profile.row = this.profileRows.indexOf(null);
        if (profile.row >= 0) this.profileRows[profile.row] = profile;
        else this.warn(`profiles|${file}`, `the IES profile "${file}" is one more than the ${ROWS} a World's lights may have at once; its lights keep their cones.`);
      })
      .catch((err: unknown) => console.error(`[myco] IES profile "${file}" couldn't load: ${(err as Error)?.message ?? String(err)}`));
  }

  /** Lets go of what no light has named for {@link KEPT_FRAMES}. */
  private forget(): void {
    const old = this.frame - KEPT_FRAMES;
    if (old < 0) return;
    for (let i = this.cookies.length - 1; i >= 0; i--) if (this.cookies[i]!.named < old) this.drop(i);
    for (let i = this.profiles.length - 1; i >= 0; i--) {
      const profile = this.profiles[i]!;
      if (profile.named >= old) continue;
      const last = this.profiles.pop()!;
      if (last !== profile) this.profiles[i] = last;
      this.profileAt.delete(profile.path);
      if (profile.row >= 0) this.profileRows[profile.row] = null;
    }
  }

  /** Lets go of the cookie at `at` of the list, and of its image with the image's last. */
  private drop(at: number): void {
    const cookie = this.cookies[at]!, last = this.cookies.pop()!;
    if (last !== cookie) this.cookies[at] = last;
    this.atlas.evict(cookie.id);
    this.unplace(cookie);
    const { image, projection } = cookie;
    this.byPath[projection].delete(image.path);
    if (--image.cookies > 0) return;
    this.images.delete(image.path);
    image.textures.release(image.path, "color");
  }
}

/** The projection of the cookie of `light`, which can take one. */
function projectionOf(light: Light): CookieProjection {
  return light.type === "directional" ? "directional" : light.type === "point" ? "point" : light.type === "area" ? "area" : "spot";
}
