// Contact shadows (ADR 0688; CM4, task D11c): short shadows marched over the view depth towards four lights, a channel
// each, 1 lit to 0 shadowed (`render-core/src/passes/kinds/contact_shadows.rs`).
//
// THE MARCH IS `src/engine/render/lights/contactShadowMarch.ts`'S. Its functions below are that module's WGSL, word for
// word, under the names they have there: `src/engine/render/lights/contactShadowMarch.core.test.ts` fails when a letter
// of either moves alone. What is this file's own is `csDepth`, which reads the view's rectangle of its target and nothing
// past its edge, and the entry points.

struct ContactView {
    // `packContactShadowView`'s, in its order.
    csRayX: vec4f,
    csRayY: vec4f,
    csProjX: vec4f,
    csProjY: vec4f,
    csProjW: vec4f,
    // One over the size of the view's rectangle.
    csTexel: vec4f,
    csLight0: vec4f,
    csLight1: vec4f,
    csLight2: vec4f,
    csLight3: vec4f,
    csLength: vec4f,
    // The rectangle in the target, in pixels from the top left: x, y, width, height.
    rect: vec4u,
}

@group(0) @binding(0) var<uniform> uniforms: ContactView;
@group(0) @binding(1) var view_depth: texture_2d<f32>;

// The view depth of the pixel holding `uv` (from the rectangle's lower left), the nearest inside the rectangle.
fn csDepth(uv: vec2f) -> f32 {
    let size = vec2i(uniforms.rect.zw);
    let at = clamp(vec2i(floor(uv / uniforms.csTexel.xy)), vec2i(0), size - 1);
    return textureLoad(view_depth, vec2i(uniforms.rect.xy) + vec2i(at.x, size.y - 1 - at.y), 0).x;
}

// ---- contactShadowMarch.ts, word for word ---------------------------------------------------------------------------

// Whether a depth is the sky: nothing drawn (0) or the far plane the pass was cleared to.
fn csSky(z: f32) -> bool {
  return z <= 0.0 || z >= uniforms.csProjW.w * 0.999;
}

fn csViewAt(uv: vec2f, z: f32) -> vec3f {
  var n: vec2f = uv * 2.0 - vec2f(1.0);
  var rx: vec4f = uniforms.csRayX;
  var ry: vec4f = uniforms.csRayY;
  return vec3f(z * (rx.x + rx.y * n.x) + rx.z + rx.w * n.x, z * (ry.x + ry.y * n.y) + ry.z + ry.w * n.y, z);
}

fn csScreen(q: vec3f) -> vec2f {
  var w: f32 = uniforms.csProjW.x * q.z + uniforms.csProjW.y;
  var nx: f32 = (uniforms.csProjX.x * q.x + uniforms.csProjX.y * q.z + uniforms.csProjX.z) / w;
  var ny: f32 = (uniforms.csProjY.x * q.y + uniforms.csProjY.y * q.z + uniforms.csProjY.z) / w;
  return vec2f(nx, ny) * 0.5 + vec2f(0.5);
}

// One channel: 1 lit, 0 shadowed. light.w 0 none, 1 directional (xyz toward it), 2 positional (xyz its position).
// slope: the surface's depth change over one texel at p (a slope-scaled bias: a step reads its texel's centre, up to a
// texel from where the step is, and on a surface seen at a grazing angle that texel is much nearer).
fn csMarch(p: vec3f, light: vec4f, len: f32, jitter: f32, slope: f32) -> f32 {
  if (light.w < 0.5 || len <= 0.0) {
    return 1.0;
  }
  var dir: vec3f = light.xyz;
  var reach: f32 = len;
  if (light.w > 1.5) {
    var toLight: vec3f = light.xyz - p;
    var dist: f32 = length(toLight);
    if (dist < 0.0001) {
      return 1.0;
    }
    dir = toLight / dist;
    reach = min(len, dist);
  }
  var stepLen: f32 = reach / 16.0;
  var thickness: f32 = max(0.1, len) + p.z * 0.02;
  for (var i: i32 = 0; i < 16; i++) {
    var t: f32 = (f32(i) + jitter) * stepLen;
    var q: vec3f = p + dir * t;
    if (q.z <= uniforms.csProjW.z) {
      break;
    }
    var at: vec2f = csScreen(q);
    if (at.x < 0.0 || at.x > 1.0 || at.y < 0.0 || at.y > 1.0) {
      break;
    }
    var d: f32 = csDepth(at);
    if (csSky(d)) {
      continue;
    }
    var ahead: f32 = q.z - d;
    // A surface's depth change per texel grows with depth squared (perspective), so the bias follows the step's depth.
    var grow: f32 = q.z / p.z;
    var slack: f32 = 0.0005 + q.z * 0.002 + slope * grow * grow;
    if (ahead > slack && ahead < thickness) {
      var f: f32 = t / reach;
      return f * f;
    }
  }
  return 1.0;
}

// The mask at uv: one channel per light, 1 lit … 0 shadowed; the sky is lit.
fn contactShadows(uv: vec2f) -> vec4f {
  var z: f32 = csDepth(uv);
  if (csSky(z)) {
    return vec4f(1.0);
  }
  var p: vec3f = csViewAt(uv, z);
  var px: vec2f = floor(uv / uniforms.csTexel.xy);
  var jitter: f32 = fract(52.9829189 * fract(0.06711056 * px.x + 0.00583715 * px.y));
  // The depth's change over one texel: the smaller of each axis's two sides (so an edge beside the pixel isn't taken for
  // its slope), the larger axis.
  var texel: vec2f = uniforms.csTexel.xy;
  var sx: f32 = min(abs(csDepth(uv + vec2f(texel.x, 0.0)) - z), abs(csDepth(uv - vec2f(texel.x, 0.0)) - z));
  var sy: f32 = min(abs(csDepth(uv + vec2f(0.0, texel.y)) - z), abs(csDepth(uv - vec2f(0.0, texel.y)) - z));
  var slope: f32 = max(sx, sy);
  var len: vec4f = uniforms.csLength;
  return vec4f(csMarch(p, uniforms.csLight0, len.x, jitter, slope), csMarch(p, uniforms.csLight1, len.y, jitter, slope), csMarch(p, uniforms.csLight2, len.z, jitter, slope), csMarch(p, uniforms.csLight3, len.w, jitter, slope));
}

// ---------------------------------------------------------------------------------------------------------------------

@vertex
fn vertex_screen(@builtin(vertex_index) corner: u32) -> @builtin(position) vec4f {
    return vec4f(f32(corner & 1u) * 4.0 - 1.0, f32(corner >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

// The mask at pixel `pixel` of the view, y down.
fn mask_at(pixel: vec2u) -> vec4f {
    let up = vec2f(f32(pixel.x), f32(uniforms.rect.w - 1u - pixel.y)) + 0.5;
    return contactShadows(up * uniforms.csTexel.xy);
}

@fragment
fn fragment_contact(@builtin(position) position: vec4f) -> @location(0) vec4f {
    return mask_at(vec2u(position.xy) - uniforms.rect.xy);
}
