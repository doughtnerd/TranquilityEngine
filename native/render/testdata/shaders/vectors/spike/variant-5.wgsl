struct U { mvp: mat4x4<f32>, light: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
struct VIn {
  @location(0) pos: vec3<f32>, @location(1) nrm: vec3<f32>,
  @location(2) off: vec4<f32>, @location(3) col: vec4<f32>,
};
struct VOut { @builtin(position) p: vec4<f32>, @location(0) n: vec3<f32>, @location(1) c: vec3<f32> };
const SEED: f32 = 278.0000;
@vertex fn vs(i: VIn) -> VOut {
  var o: VOut;
  o.p = u.mvp * vec4<f32>(i.pos * i.off.w + i.off.xyz, 1.0);
  o.n = i.nrm; o.c = i.col.rgb;
  return o;
}

fn dist_0(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0677;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_0(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1383;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_0(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5788);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.5564 + 0.1248;
    acc = acc + fres * (dist_0(n, h, rough + w * 0.01) * geo_0(nv, nl, rough)) / (4.0 * nv * nl + 0.0244);
    acc = acc + albedo * nl * 0.0644 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.4115 + sin(acc * 4.8502);
  } else {
    acc = acc.zyx * 0.5958 + cos(acc * 1.6510);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_1(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0626;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_1(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1562;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_1(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3775);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.5120 + 0.2760;
    acc = acc + fres * (dist_1(n, h, rough + w * 0.01) * geo_1(nv, nl, rough)) / (4.0 * nv * nl + 0.0108);
    acc = acc + albedo * nl * 0.1094 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.5746 + sin(acc * 1.8803);
  } else {
    acc = acc.zyx * 1.1439 + cos(acc * 3.7305);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_2(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1962;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_2(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1495;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_2(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8951);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.6332 + 0.6249;
    acc = acc + fres * (dist_2(n, h, rough + w * 0.01) * geo_2(nv, nl, rough)) / (4.0 * nv * nl + 0.0297);
    acc = acc + albedo * nl * 0.2131 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.3544 + sin(acc * 4.4025);
  } else {
    acc = acc.zyx * 1.2127 + cos(acc * 3.1918);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_3(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1262;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_3(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1594;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_3(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9802);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.6320 + 0.8182;
    acc = acc + fres * (dist_3(n, h, rough + w * 0.01) * geo_3(nv, nl, rough)) / (4.0 * nv * nl + 0.0231);
    acc = acc + albedo * nl * 0.2327 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.0979 + sin(acc * 2.8050);
  } else {
    acc = acc.zyx * 0.6462 + cos(acc * 2.6082);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_4(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1903;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_4(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1518;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_4(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6197);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.9682 + 0.4403;
    acc = acc + fres * (dist_4(n, h, rough + w * 0.01) * geo_4(nv, nl, rough)) / (4.0 * nv * nl + 0.0186);
    acc = acc + albedo * nl * 0.2904 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.1931 + sin(acc * 1.8344);
  } else {
    acc = acc.zyx * 0.6811 + cos(acc * 2.7943);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_5(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0816;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0011);
}
fn geo_5(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1702;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_5(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2461);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.9045 + 0.4656;
    acc = acc + fres * (dist_5(n, h, rough + w * 0.01) * geo_5(nv, nl, rough)) / (4.0 * nv * nl + 0.0222);
    acc = acc + albedo * nl * 0.0510 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.4578 + sin(acc * 4.9761);
  } else {
    acc = acc.zyx * 1.1614 + cos(acc * 1.0247);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_6(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0589;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_6(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1575;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_6(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2808);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.6183 + 0.1544;
    acc = acc + fres * (dist_6(n, h, rough + w * 0.01) * geo_6(nv, nl, rough)) / (4.0 * nv * nl + 0.0196);
    acc = acc + albedo * nl * 0.2438 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7012 + sin(acc * 3.2322);
  } else {
    acc = acc.zyx * 0.9480 + cos(acc * 1.6529);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_7(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1690;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_7(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1437;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_7(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3290);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.7161 + 0.9690;
    acc = acc + fres * (dist_7(n, h, rough + w * 0.01) * geo_7(nv, nl, rough)) / (4.0 * nv * nl + 0.0113);
    acc = acc + albedo * nl * 0.2388 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.1642 + sin(acc * 2.3379);
  } else {
    acc = acc.zyx * 1.4606 + cos(acc * 3.3853);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_8(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0162;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_8(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1276;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_8(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7413);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.9709 + 0.7735;
    acc = acc + fres * (dist_8(n, h, rough + w * 0.01) * geo_8(nv, nl, rough)) / (4.0 * nv * nl + 0.0241);
    acc = acc + albedo * nl * 0.0173 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.1335 + sin(acc * 1.8560);
  } else {
    acc = acc.zyx * 1.3469 + cos(acc * 1.6441);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_9(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0329;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_9(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1639;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_9(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3777);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.3213 + 0.5978;
    acc = acc + fres * (dist_9(n, h, rough + w * 0.01) * geo_9(nv, nl, rough)) / (4.0 * nv * nl + 0.0120);
    acc = acc + albedo * nl * 0.0562 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.3463 + sin(acc * 2.2855);
  } else {
    acc = acc.zyx * 1.2971 + cos(acc * 1.4365);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_10(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1705;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_10(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1536;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_10(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3996);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.2165 + 0.0556;
    acc = acc + fres * (dist_10(n, h, rough + w * 0.01) * geo_10(nv, nl, rough)) / (4.0 * nv * nl + 0.0255);
    acc = acc + albedo * nl * 0.0604 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.6143 + sin(acc * 1.3865);
  } else {
    acc = acc.zyx * 0.7266 + cos(acc * 2.0701);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_11(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0618;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_11(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1555;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_11(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0896);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.1550 + 0.9719;
    acc = acc + fres * (dist_11(n, h, rough + w * 0.01) * geo_11(nv, nl, rough)) / (4.0 * nv * nl + 0.0158);
    acc = acc + albedo * nl * 0.0599 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.1181 + sin(acc * 3.1048);
  } else {
    acc = acc.zyx * 0.5149 + cos(acc * 3.9623);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_12(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1015;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_12(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1395;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_12(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8701);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.0744 + 0.0142;
    acc = acc + fres * (dist_12(n, h, rough + w * 0.01) * geo_12(nv, nl, rough)) / (4.0 * nv * nl + 0.0185);
    acc = acc + albedo * nl * 0.0779 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.3719 + sin(acc * 2.9232);
  } else {
    acc = acc.zyx * 1.2782 + cos(acc * 3.5026);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_13(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1726;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_13(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1677;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_13(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3645);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.7726 + 0.1401;
    acc = acc + fres * (dist_13(n, h, rough + w * 0.01) * geo_13(nv, nl, rough)) / (4.0 * nv * nl + 0.0201);
    acc = acc + albedo * nl * 0.1482 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7380 + sin(acc * 1.2384);
  } else {
    acc = acc.zyx * 0.8182 + cos(acc * 3.5428);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_14(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0462;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_14(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1387;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_14(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1983);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.0808 + 0.2026;
    acc = acc + fres * (dist_14(n, h, rough + w * 0.01) * geo_14(nv, nl, rough)) / (4.0 * nv * nl + 0.0236);
    acc = acc + albedo * nl * 0.1931 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7444 + sin(acc * 3.1029);
  } else {
    acc = acc.zyx * 0.7425 + cos(acc * 1.7309);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_15(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1229;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_15(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1716;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_15(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4892);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.4621 + 0.4655;
    acc = acc + fres * (dist_15(n, h, rough + w * 0.01) * geo_15(nv, nl, rough)) / (4.0 * nv * nl + 0.0147);
    acc = acc + albedo * nl * 0.2765 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.9928 + sin(acc * 3.4552);
  } else {
    acc = acc.zyx * 0.9247 + cos(acc * 2.9183);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_16(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0253;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_16(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1262;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_16(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9231);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.1769 + 0.3556;
    acc = acc + fres * (dist_16(n, h, rough + w * 0.01) * geo_16(nv, nl, rough)) / (4.0 * nv * nl + 0.0298);
    acc = acc + albedo * nl * 0.1326 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.4711 + sin(acc * 2.0164);
  } else {
    acc = acc.zyx * 1.2674 + cos(acc * 2.6322);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_17(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0141;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_17(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1389;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_17(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9887);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.8187 + 0.4633;
    acc = acc + fres * (dist_17(n, h, rough + w * 0.01) * geo_17(nv, nl, rough)) / (4.0 * nv * nl + 0.0266);
    acc = acc + albedo * nl * 0.0523 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.9092 + sin(acc * 3.9490);
  } else {
    acc = acc.zyx * 1.4661 + cos(acc * 2.5361);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_18(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1997;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_18(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1646;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_18(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7655);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.4833 + 0.5214;
    acc = acc + fres * (dist_18(n, h, rough + w * 0.01) * geo_18(nv, nl, rough)) / (4.0 * nv * nl + 0.0136);
    acc = acc + albedo * nl * 0.0010 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.9276 + sin(acc * 1.2452);
  } else {
    acc = acc.zyx * 0.7151 + cos(acc * 1.8390);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_19(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0327;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_19(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1644;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_19(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0397);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.5657 + 0.6004;
    acc = acc + fres * (dist_19(n, h, rough + w * 0.01) * geo_19(nv, nl, rough)) / (4.0 * nv * nl + 0.0178);
    acc = acc + albedo * nl * 0.2466 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.2895 + sin(acc * 4.2145);
  } else {
    acc = acc.zyx * 0.7722 + cos(acc * 3.9348);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_20(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0874;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_20(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1633;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_20(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9830);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.0074 + 0.1820;
    acc = acc + fres * (dist_20(n, h, rough + w * 0.01) * geo_20(nv, nl, rough)) / (4.0 * nv * nl + 0.0181);
    acc = acc + albedo * nl * 0.0397 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0929 + sin(acc * 1.6559);
  } else {
    acc = acc.zyx * 0.8856 + cos(acc * 3.8147);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_21(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1122;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_21(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1425;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_21(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8812);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.5382 + 0.4422;
    acc = acc + fres * (dist_21(n, h, rough + w * 0.01) * geo_21(nv, nl, rough)) / (4.0 * nv * nl + 0.0251);
    acc = acc + albedo * nl * 0.0170 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.5687 + sin(acc * 3.1083);
  } else {
    acc = acc.zyx * 0.5871 + cos(acc * 2.6487);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_22(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0705;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_22(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1414;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_22(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3416);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.5397 + 0.7390;
    acc = acc + fres * (dist_22(n, h, rough + w * 0.01) * geo_22(nv, nl, rough)) / (4.0 * nv * nl + 0.0210);
    acc = acc + albedo * nl * 0.0428 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.5397 + sin(acc * 3.2441);
  } else {
    acc = acc.zyx * 1.3149 + cos(acc * 3.2933);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_23(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1722;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_23(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1453;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_23(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5806);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.3685 + 0.9132;
    acc = acc + fres * (dist_23(n, h, rough + w * 0.01) * geo_23(nv, nl, rough)) / (4.0 * nv * nl + 0.0124);
    acc = acc + albedo * nl * 0.1720 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.2528 + sin(acc * 4.2401);
  } else {
    acc = acc.zyx * 0.9783 + cos(acc * 1.1620);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_24(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0647;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_24(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1307;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_24(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2233);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.6220 + 0.6736;
    acc = acc + fres * (dist_24(n, h, rough + w * 0.01) * geo_24(nv, nl, rough)) / (4.0 * nv * nl + 0.0256);
    acc = acc + albedo * nl * 0.1930 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.2874 + sin(acc * 1.3930);
  } else {
    acc = acc.zyx * 1.3546 + cos(acc * 1.3296);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_25(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0963;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_25(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1644;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_25(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9990);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.0378 + 0.5469;
    acc = acc + fres * (dist_25(n, h, rough + w * 0.01) * geo_25(nv, nl, rough)) / (4.0 * nv * nl + 0.0292);
    acc = acc + albedo * nl * 0.1199 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.2318 + sin(acc * 3.2908);
  } else {
    acc = acc.zyx * 1.4739 + cos(acc * 2.9830);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_26(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0553;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_26(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1520;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_26(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0613);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.1857 + 0.7024;
    acc = acc + fres * (dist_26(n, h, rough + w * 0.01) * geo_26(nv, nl, rough)) / (4.0 * nv * nl + 0.0168);
    acc = acc + albedo * nl * 0.1930 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.3784 + sin(acc * 1.3094);
  } else {
    acc = acc.zyx * 1.3444 + cos(acc * 1.8667);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_27(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0592;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0011);
}
fn geo_27(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1433;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_27(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4200);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.0734 + 0.6241;
    acc = acc + fres * (dist_27(n, h, rough + w * 0.01) * geo_27(nv, nl, rough)) / (4.0 * nv * nl + 0.0288);
    acc = acc + albedo * nl * 0.0008 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.8440 + sin(acc * 4.8295);
  } else {
    acc = acc.zyx * 1.1616 + cos(acc * 2.7021);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_28(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0481;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_28(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1578;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_28(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4378);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.8736 + 0.9979;
    acc = acc + fres * (dist_28(n, h, rough + w * 0.01) * geo_28(nv, nl, rough)) / (4.0 * nv * nl + 0.0236);
    acc = acc + albedo * nl * 0.2952 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.8966 + sin(acc * 3.4026);
  } else {
    acc = acc.zyx * 0.9333 + cos(acc * 3.7168);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_29(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0796;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_29(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1672;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_29(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1728);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.2231 + 0.2869;
    acc = acc + fres * (dist_29(n, h, rough + w * 0.01) * geo_29(nv, nl, rough)) / (4.0 * nv * nl + 0.0155);
    acc = acc + albedo * nl * 0.0021 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.9328 + sin(acc * 2.3883);
  } else {
    acc = acc.zyx * 1.4051 + cos(acc * 1.3900);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_30(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0819;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_30(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1386;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_30(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1019);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.7236 + 0.7894;
    acc = acc + fres * (dist_30(n, h, rough + w * 0.01) * geo_30(nv, nl, rough)) / (4.0 * nv * nl + 0.0186);
    acc = acc + albedo * nl * 0.0373 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.6497 + sin(acc * 2.6283);
  } else {
    acc = acc.zyx * 1.2841 + cos(acc * 3.2709);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_31(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0584;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_31(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1358;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_31(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0714);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.9798 + 0.8829;
    acc = acc + fres * (dist_31(n, h, rough + w * 0.01) * geo_31(nv, nl, rough)) / (4.0 * nv * nl + 0.0214);
    acc = acc + albedo * nl * 0.1344 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.9540 + sin(acc * 4.3098);
  } else {
    acc = acc.zyx * 1.3945 + cos(acc * 1.9852);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_32(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0741;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0001);
}
fn geo_32(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1501;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_32(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5962);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.9006 + 0.5008;
    acc = acc + fres * (dist_32(n, h, rough + w * 0.01) * geo_32(nv, nl, rough)) / (4.0 * nv * nl + 0.0156);
    acc = acc + albedo * nl * 0.2743 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.4123 + sin(acc * 3.3468);
  } else {
    acc = acc.zyx * 0.6449 + cos(acc * 2.1150);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_33(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0737;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_33(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1573;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_33(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4694);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.5455 + 0.8067;
    acc = acc + fres * (dist_33(n, h, rough + w * 0.01) * geo_33(nv, nl, rough)) / (4.0 * nv * nl + 0.0159);
    acc = acc + albedo * nl * 0.2609 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.2733 + sin(acc * 4.2378);
  } else {
    acc = acc.zyx * 1.3726 + cos(acc * 3.6093);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_34(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0969;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_34(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1634;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_34(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8661);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.3064 + 0.1555;
    acc = acc + fres * (dist_34(n, h, rough + w * 0.01) * geo_34(nv, nl, rough)) / (4.0 * nv * nl + 0.0163);
    acc = acc + albedo * nl * 0.0779 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.6561 + sin(acc * 1.0848);
  } else {
    acc = acc.zyx * 0.9341 + cos(acc * 2.3172);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_35(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0750;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_35(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1535;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_35(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7568);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.1086 + 0.5934;
    acc = acc + fres * (dist_35(n, h, rough + w * 0.01) * geo_35(nv, nl, rough)) / (4.0 * nv * nl + 0.0222);
    acc = acc + albedo * nl * 0.0486 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.8129 + sin(acc * 2.9505);
  } else {
    acc = acc.zyx * 0.5969 + cos(acc * 2.5931);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_36(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1872;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_36(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1745;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_36(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7593);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.1802 + 0.9387;
    acc = acc + fres * (dist_36(n, h, rough + w * 0.01) * geo_36(nv, nl, rough)) / (4.0 * nv * nl + 0.0216);
    acc = acc + albedo * nl * 0.0567 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.1966 + sin(acc * 3.9839);
  } else {
    acc = acc.zyx * 1.4567 + cos(acc * 1.3590);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_37(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1849;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_37(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1522;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_37(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5897);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.3942 + 0.0303;
    acc = acc + fres * (dist_37(n, h, rough + w * 0.01) * geo_37(nv, nl, rough)) / (4.0 * nv * nl + 0.0150);
    acc = acc + albedo * nl * 0.0451 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.3252 + sin(acc * 3.6187);
  } else {
    acc = acc.zyx * 0.5630 + cos(acc * 1.8429);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_38(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0794;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_38(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1252;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_38(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3731);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.7884 + 0.1616;
    acc = acc + fres * (dist_38(n, h, rough + w * 0.01) * geo_38(nv, nl, rough)) / (4.0 * nv * nl + 0.0132);
    acc = acc + albedo * nl * 0.2115 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7328 + sin(acc * 4.8492);
  } else {
    acc = acc.zyx * 0.8556 + cos(acc * 1.3410);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_39(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1696;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_39(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1472;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_39(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7213);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.6549 + 0.2887;
    acc = acc + fres * (dist_39(n, h, rough + w * 0.01) * geo_39(nv, nl, rough)) / (4.0 * nv * nl + 0.0173);
    acc = acc + albedo * nl * 0.0962 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.5624 + sin(acc * 2.6843);
  } else {
    acc = acc.zyx * 1.4476 + cos(acc * 3.2180);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_40(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1686;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_40(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1584;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_40(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1165);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.0374 + 0.8118;
    acc = acc + fres * (dist_40(n, h, rough + w * 0.01) * geo_40(nv, nl, rough)) / (4.0 * nv * nl + 0.0208);
    acc = acc + albedo * nl * 0.1368 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.7476 + sin(acc * 3.0212);
  } else {
    acc = acc.zyx * 1.0531 + cos(acc * 3.3896);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_41(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0285;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_41(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1338;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_41(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7778);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.5420 + 0.8084;
    acc = acc + fres * (dist_41(n, h, rough + w * 0.01) * geo_41(nv, nl, rough)) / (4.0 * nv * nl + 0.0196);
    acc = acc + albedo * nl * 0.2676 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.5868 + sin(acc * 3.4235);
  } else {
    acc = acc.zyx * 1.0222 + cos(acc * 2.8095);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_42(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1584;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_42(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1500;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_42(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4441);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.6911 + 0.8874;
    acc = acc + fres * (dist_42(n, h, rough + w * 0.01) * geo_42(nv, nl, rough)) / (4.0 * nv * nl + 0.0102);
    acc = acc + albedo * nl * 0.1113 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.8112 + sin(acc * 3.7471);
  } else {
    acc = acc.zyx * 0.7267 + cos(acc * 2.5508);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_43(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0809;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_43(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1645;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_43(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5859);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.2927 + 0.4642;
    acc = acc + fres * (dist_43(n, h, rough + w * 0.01) * geo_43(nv, nl, rough)) / (4.0 * nv * nl + 0.0248);
    acc = acc + albedo * nl * 0.2582 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.9230 + sin(acc * 3.6521);
  } else {
    acc = acc.zyx * 0.9895 + cos(acc * 2.0715);
  }
  return max(acc, vec3<f32>(0.0));
}

@fragment fn fs(v: VOut) -> @location(0) vec4<f32> {
  let n = normalize(v.n);
  let view = normalize(vec3<f32>(0.3, 0.6, 0.7));
  let l = -normalize(u.light.xyz);
  var col = v.c * 0.12;
  col = col + shade_0(n, view, l, v.c, 0.6835) * 0.0048;
  col = col + shade_1(n, view, l, v.c, 0.5711) * 0.0022;
  col = col + shade_2(n, view, l, v.c, 0.5890) * 0.0029;
  col = col + shade_3(n, view, l, v.c, 0.7615) * 0.0038;
  col = col + shade_4(n, view, l, v.c, 0.2922) * 0.0034;
  col = col + shade_5(n, view, l, v.c, 0.7910) * 0.0034;
  col = col + shade_6(n, view, l, v.c, 0.4113) * 0.0041;
  col = col + shade_7(n, view, l, v.c, 0.3052) * 0.0048;
  col = col + shade_8(n, view, l, v.c, 0.2897) * 0.0044;
  col = col + shade_9(n, view, l, v.c, 0.6580) * 0.0059;
  col = col + shade_10(n, view, l, v.c, 0.7028) * 0.0020;
  col = col + shade_11(n, view, l, v.c, 0.4875) * 0.0053;
  col = col + shade_12(n, view, l, v.c, 0.4302) * 0.0023;
  col = col + shade_13(n, view, l, v.c, 0.5041) * 0.0047;
  col = col + shade_14(n, view, l, v.c, 0.2182) * 0.0058;
  col = col + shade_15(n, view, l, v.c, 0.4347) * 0.0028;
  col = col + shade_16(n, view, l, v.c, 0.6326) * 0.0035;
  col = col + shade_17(n, view, l, v.c, 0.7609) * 0.0036;
  col = col + shade_18(n, view, l, v.c, 0.3308) * 0.0041;
  col = col + shade_19(n, view, l, v.c, 0.7909) * 0.0046;
  col = col + shade_20(n, view, l, v.c, 0.2054) * 0.0037;
  col = col + shade_21(n, view, l, v.c, 0.5318) * 0.0025;
  col = col + shade_22(n, view, l, v.c, 0.3887) * 0.0038;
  col = col + shade_23(n, view, l, v.c, 0.3984) * 0.0042;
  col = col + shade_24(n, view, l, v.c, 0.4345) * 0.0021;
  col = col + shade_25(n, view, l, v.c, 0.3990) * 0.0045;
  col = col + shade_26(n, view, l, v.c, 0.3587) * 0.0054;
  col = col + shade_27(n, view, l, v.c, 0.5762) * 0.0040;
  col = col + shade_28(n, view, l, v.c, 0.5419) * 0.0042;
  col = col + shade_29(n, view, l, v.c, 0.7695) * 0.0034;
  col = col + shade_30(n, view, l, v.c, 0.4890) * 0.0042;
  col = col + shade_31(n, view, l, v.c, 0.6788) * 0.0029;
  col = col + shade_32(n, view, l, v.c, 0.7682) * 0.0023;
  col = col + shade_33(n, view, l, v.c, 0.7386) * 0.0052;
  col = col + shade_34(n, view, l, v.c, 0.2160) * 0.0059;
  col = col + shade_35(n, view, l, v.c, 0.4179) * 0.0058;
  col = col + shade_36(n, view, l, v.c, 0.5934) * 0.0021;
  col = col + shade_37(n, view, l, v.c, 0.7682) * 0.0028;
  col = col + shade_38(n, view, l, v.c, 0.2021) * 0.0026;
  col = col + shade_39(n, view, l, v.c, 0.6047) * 0.0054;
  col = col + shade_40(n, view, l, v.c, 0.6267) * 0.0032;
  col = col + shade_41(n, view, l, v.c, 0.2076) * 0.0032;
  col = col + shade_42(n, view, l, v.c, 0.7519) * 0.0025;
  col = col + shade_43(n, view, l, v.c, 0.2663) * 0.0028;
  return vec4<f32>(col, 1.0);
}