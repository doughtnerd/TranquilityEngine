struct U { mvp: mat4x4<f32>, light: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
struct VIn {
  @location(0) pos: vec3<f32>, @location(1) nrm: vec3<f32>,
  @location(2) off: vec4<f32>, @location(3) col: vec4<f32>,
};
struct VOut { @builtin(position) p: vec4<f32>, @location(0) n: vec3<f32>, @location(1) c: vec3<f32> };
const SEED: f32 = 286.0000;
@vertex fn vs(i: VIn) -> VOut {
  var o: VOut;
  o.p = u.mvp * vec4<f32>(i.pos * i.off.w + i.off.xyz, 1.0);
  o.n = i.nrm; o.c = i.col.rgb;
  return o;
}

fn dist_0(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1808;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_0(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1325;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_0(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3530);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.8395 + 0.3739;
    acc = acc + fres * (dist_0(n, h, rough + w * 0.01) * geo_0(nv, nl, rough)) / (4.0 * nv * nl + 0.0101);
    acc = acc + albedo * nl * 0.1265 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.2959 + sin(acc * 3.2917);
  } else {
    acc = acc.zyx * 0.8988 + cos(acc * 2.0656);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_1(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0032;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_1(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1630;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_1(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9670);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.6105 + 0.6166;
    acc = acc + fres * (dist_1(n, h, rough + w * 0.01) * geo_1(nv, nl, rough)) / (4.0 * nv * nl + 0.0157);
    acc = acc + albedo * nl * 0.0605 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.9565 + sin(acc * 4.8871);
  } else {
    acc = acc.zyx * 1.3750 + cos(acc * 3.8189);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_2(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1454;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_2(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1353;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_2(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4951);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.1763 + 0.7565;
    acc = acc + fres * (dist_2(n, h, rough + w * 0.01) * geo_2(nv, nl, rough)) / (4.0 * nv * nl + 0.0122);
    acc = acc + albedo * nl * 0.1336 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.9872 + sin(acc * 3.3386);
  } else {
    acc = acc.zyx * 0.9376 + cos(acc * 2.5447);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_3(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0905;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_3(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1462;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_3(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7989);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.4612 + 0.6693;
    acc = acc + fres * (dist_3(n, h, rough + w * 0.01) * geo_3(nv, nl, rough)) / (4.0 * nv * nl + 0.0109);
    acc = acc + albedo * nl * 0.1976 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.5571 + sin(acc * 1.0293);
  } else {
    acc = acc.zyx * 1.2246 + cos(acc * 1.0042);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_4(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1757;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_4(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1682;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_4(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7208);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.4625 + 0.6244;
    acc = acc + fres * (dist_4(n, h, rough + w * 0.01) * geo_4(nv, nl, rough)) / (4.0 * nv * nl + 0.0171);
    acc = acc + albedo * nl * 0.0912 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.0905 + sin(acc * 3.7694);
  } else {
    acc = acc.zyx * 0.5228 + cos(acc * 1.6507);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_5(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0587;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_5(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1725;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_5(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6487);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.1469 + 0.1614;
    acc = acc + fres * (dist_5(n, h, rough + w * 0.01) * geo_5(nv, nl, rough)) / (4.0 * nv * nl + 0.0266);
    acc = acc + albedo * nl * 0.2940 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.5030 + sin(acc * 3.2233);
  } else {
    acc = acc.zyx * 0.7722 + cos(acc * 2.0628);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_6(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1432;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_6(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1461;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_6(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6685);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.6837 + 0.8365;
    acc = acc + fres * (dist_6(n, h, rough + w * 0.01) * geo_6(nv, nl, rough)) / (4.0 * nv * nl + 0.0186);
    acc = acc + albedo * nl * 0.0556 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.5679 + sin(acc * 3.8931);
  } else {
    acc = acc.zyx * 1.2848 + cos(acc * 2.5420);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_7(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1506;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_7(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1378;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_7(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7462);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.2182 + 0.6053;
    acc = acc + fres * (dist_7(n, h, rough + w * 0.01) * geo_7(nv, nl, rough)) / (4.0 * nv * nl + 0.0214);
    acc = acc + albedo * nl * 0.2958 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.7388 + sin(acc * 2.4248);
  } else {
    acc = acc.zyx * 0.5901 + cos(acc * 3.4449);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_8(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1571;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0001);
}
fn geo_8(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1405;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_8(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8906);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.8852 + 0.9101;
    acc = acc + fres * (dist_8(n, h, rough + w * 0.01) * geo_8(nv, nl, rough)) / (4.0 * nv * nl + 0.0240);
    acc = acc + albedo * nl * 0.1969 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.3602 + sin(acc * 4.5017);
  } else {
    acc = acc.zyx * 0.6940 + cos(acc * 3.9714);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_9(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1451;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_9(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1571;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_9(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4348);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.7181 + 0.5267;
    acc = acc + fres * (dist_9(n, h, rough + w * 0.01) * geo_9(nv, nl, rough)) / (4.0 * nv * nl + 0.0170);
    acc = acc + albedo * nl * 0.2191 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.5950 + sin(acc * 4.8128);
  } else {
    acc = acc.zyx * 0.8323 + cos(acc * 1.4460);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_10(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0503;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_10(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1511;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_10(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3097);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.5857 + 0.6010;
    acc = acc + fres * (dist_10(n, h, rough + w * 0.01) * geo_10(nv, nl, rough)) / (4.0 * nv * nl + 0.0209);
    acc = acc + albedo * nl * 0.1120 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.8092 + sin(acc * 3.7743);
  } else {
    acc = acc.zyx * 0.9623 + cos(acc * 1.8013);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_11(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0746;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_11(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1412;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_11(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6210);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.7176 + 0.7158;
    acc = acc + fres * (dist_11(n, h, rough + w * 0.01) * geo_11(nv, nl, rough)) / (4.0 * nv * nl + 0.0290);
    acc = acc + albedo * nl * 0.2541 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0664 + sin(acc * 1.3944);
  } else {
    acc = acc.zyx * 1.2912 + cos(acc * 3.2509);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_12(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1116;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_12(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1513;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_12(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7061);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.3379 + 0.5861;
    acc = acc + fres * (dist_12(n, h, rough + w * 0.01) * geo_12(nv, nl, rough)) / (4.0 * nv * nl + 0.0294);
    acc = acc + albedo * nl * 0.0789 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0298 + sin(acc * 2.3592);
  } else {
    acc = acc.zyx * 1.3951 + cos(acc * 2.2612);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_13(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1708;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_13(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1703;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_13(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4785);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.1698 + 0.2133;
    acc = acc + fres * (dist_13(n, h, rough + w * 0.01) * geo_13(nv, nl, rough)) / (4.0 * nv * nl + 0.0175);
    acc = acc + albedo * nl * 0.0898 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.6384 + sin(acc * 3.0009);
  } else {
    acc = acc.zyx * 0.5033 + cos(acc * 3.1156);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_14(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0936;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_14(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1578;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_14(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8139);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.0450 + 0.0609;
    acc = acc + fres * (dist_14(n, h, rough + w * 0.01) * geo_14(nv, nl, rough)) / (4.0 * nv * nl + 0.0237);
    acc = acc + albedo * nl * 0.2958 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.7908 + sin(acc * 3.0094);
  } else {
    acc = acc.zyx * 1.4864 + cos(acc * 2.1606);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_15(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0876;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_15(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1362;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_15(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8664);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.5743 + 0.4403;
    acc = acc + fres * (dist_15(n, h, rough + w * 0.01) * geo_15(nv, nl, rough)) / (4.0 * nv * nl + 0.0194);
    acc = acc + albedo * nl * 0.0566 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.1315 + sin(acc * 3.2641);
  } else {
    acc = acc.zyx * 1.0109 + cos(acc * 2.5205);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_16(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0743;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_16(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1338;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_16(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8833);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.5321 + 0.2669;
    acc = acc + fres * (dist_16(n, h, rough + w * 0.01) * geo_16(nv, nl, rough)) / (4.0 * nv * nl + 0.0104);
    acc = acc + albedo * nl * 0.1644 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.2105 + sin(acc * 4.0194);
  } else {
    acc = acc.zyx * 1.2151 + cos(acc * 2.2640);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_17(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0433;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_17(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1469;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_17(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3547);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.8713 + 0.6468;
    acc = acc + fres * (dist_17(n, h, rough + w * 0.01) * geo_17(nv, nl, rough)) / (4.0 * nv * nl + 0.0256);
    acc = acc + albedo * nl * 0.2772 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.1430 + sin(acc * 1.5888);
  } else {
    acc = acc.zyx * 1.0762 + cos(acc * 2.3338);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_18(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0242;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_18(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1262;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_18(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1094);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.8663 + 0.8230;
    acc = acc + fres * (dist_18(n, h, rough + w * 0.01) * geo_18(nv, nl, rough)) / (4.0 * nv * nl + 0.0243);
    acc = acc + albedo * nl * 0.1774 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.7620 + sin(acc * 3.5477);
  } else {
    acc = acc.zyx * 1.0747 + cos(acc * 1.7202);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_19(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0934;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_19(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1281;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_19(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1721);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.7948 + 0.4624;
    acc = acc + fres * (dist_19(n, h, rough + w * 0.01) * geo_19(nv, nl, rough)) / (4.0 * nv * nl + 0.0160);
    acc = acc + albedo * nl * 0.0651 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.1075 + sin(acc * 4.9678);
  } else {
    acc = acc.zyx * 1.3010 + cos(acc * 2.4974);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_20(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1200;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_20(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1540;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_20(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2829);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.3091 + 0.1596;
    acc = acc + fres * (dist_20(n, h, rough + w * 0.01) * geo_20(nv, nl, rough)) / (4.0 * nv * nl + 0.0145);
    acc = acc + albedo * nl * 0.0069 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.2453 + sin(acc * 3.1272);
  } else {
    acc = acc.zyx * 1.4650 + cos(acc * 2.5991);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_21(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0154;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_21(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1623;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_21(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7862);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.5817 + 0.8487;
    acc = acc + fres * (dist_21(n, h, rough + w * 0.01) * geo_21(nv, nl, rough)) / (4.0 * nv * nl + 0.0204);
    acc = acc + albedo * nl * 0.0692 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.9438 + sin(acc * 2.2961);
  } else {
    acc = acc.zyx * 1.2421 + cos(acc * 3.2335);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_22(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0630;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_22(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1338;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_22(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2561);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.3309 + 0.2648;
    acc = acc + fres * (dist_22(n, h, rough + w * 0.01) * geo_22(nv, nl, rough)) / (4.0 * nv * nl + 0.0136);
    acc = acc + albedo * nl * 0.0075 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.8520 + sin(acc * 1.7855);
  } else {
    acc = acc.zyx * 0.5826 + cos(acc * 3.3917);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_23(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0239;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_23(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1256;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_23(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8959);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.8296 + 0.6763;
    acc = acc + fres * (dist_23(n, h, rough + w * 0.01) * geo_23(nv, nl, rough)) / (4.0 * nv * nl + 0.0245);
    acc = acc + albedo * nl * 0.1395 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.1795 + sin(acc * 4.0177);
  } else {
    acc = acc.zyx * 0.8141 + cos(acc * 3.7159);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_24(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1147;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_24(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1297;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_24(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2090);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.5234 + 0.6682;
    acc = acc + fres * (dist_24(n, h, rough + w * 0.01) * geo_24(nv, nl, rough)) / (4.0 * nv * nl + 0.0107);
    acc = acc + albedo * nl * 0.0593 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0950 + sin(acc * 3.3183);
  } else {
    acc = acc.zyx * 1.1605 + cos(acc * 1.3743);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_25(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1500;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_25(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1639;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_25(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4837);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.5184 + 0.4197;
    acc = acc + fres * (dist_25(n, h, rough + w * 0.01) * geo_25(nv, nl, rough)) / (4.0 * nv * nl + 0.0265);
    acc = acc + albedo * nl * 0.0912 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.8379 + sin(acc * 2.9789);
  } else {
    acc = acc.zyx * 0.6304 + cos(acc * 3.7378);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_26(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0821;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_26(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1309;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_26(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3848);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.8423 + 0.7337;
    acc = acc + fres * (dist_26(n, h, rough + w * 0.01) * geo_26(nv, nl, rough)) / (4.0 * nv * nl + 0.0240);
    acc = acc + albedo * nl * 0.1271 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7098 + sin(acc * 1.2673);
  } else {
    acc = acc.zyx * 1.1308 + cos(acc * 3.2282);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_27(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0621;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_27(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1537;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_27(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9347);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.5777 + 0.3345;
    acc = acc + fres * (dist_27(n, h, rough + w * 0.01) * geo_27(nv, nl, rough)) / (4.0 * nv * nl + 0.0206);
    acc = acc + albedo * nl * 0.1278 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.9522 + sin(acc * 2.9554);
  } else {
    acc = acc.zyx * 0.9470 + cos(acc * 2.3803);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_28(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0931;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_28(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1501;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_28(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7681);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.0290 + 0.1009;
    acc = acc + fres * (dist_28(n, h, rough + w * 0.01) * geo_28(nv, nl, rough)) / (4.0 * nv * nl + 0.0128);
    acc = acc + albedo * nl * 0.0903 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.7438 + sin(acc * 2.0577);
  } else {
    acc = acc.zyx * 1.4830 + cos(acc * 2.0968);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_29(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1755;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_29(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1667;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_29(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8535);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.1673 + 0.5126;
    acc = acc + fres * (dist_29(n, h, rough + w * 0.01) * geo_29(nv, nl, rough)) / (4.0 * nv * nl + 0.0128);
    acc = acc + albedo * nl * 0.0212 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.1291 + sin(acc * 4.8898);
  } else {
    acc = acc.zyx * 1.4009 + cos(acc * 1.3396);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_30(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0523;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0001);
}
fn geo_30(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1609;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_30(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2768);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.3213 + 0.5889;
    acc = acc + fres * (dist_30(n, h, rough + w * 0.01) * geo_30(nv, nl, rough)) / (4.0 * nv * nl + 0.0289);
    acc = acc + albedo * nl * 0.1018 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.5439 + sin(acc * 1.9651);
  } else {
    acc = acc.zyx * 0.7882 + cos(acc * 3.0961);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_31(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1752;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_31(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1461;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_31(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2505);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.0705 + 0.7685;
    acc = acc + fres * (dist_31(n, h, rough + w * 0.01) * geo_31(nv, nl, rough)) / (4.0 * nv * nl + 0.0129);
    acc = acc + albedo * nl * 0.1548 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.6959 + sin(acc * 4.0045);
  } else {
    acc = acc.zyx * 0.7241 + cos(acc * 3.0253);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_32(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0147;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_32(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1285;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_32(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6749);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.4395 + 0.1252;
    acc = acc + fres * (dist_32(n, h, rough + w * 0.01) * geo_32(nv, nl, rough)) / (4.0 * nv * nl + 0.0101);
    acc = acc + albedo * nl * 0.1162 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7619 + sin(acc * 4.6228);
  } else {
    acc = acc.zyx * 1.2519 + cos(acc * 3.3020);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_33(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0605;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0011);
}
fn geo_33(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1670;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_33(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3750);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.3109 + 0.9476;
    acc = acc + fres * (dist_33(n, h, rough + w * 0.01) * geo_33(nv, nl, rough)) / (4.0 * nv * nl + 0.0107);
    acc = acc + albedo * nl * 0.2986 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.1546 + sin(acc * 2.4579);
  } else {
    acc = acc.zyx * 0.8090 + cos(acc * 1.7932);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_34(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0712;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_34(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1514;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_34(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7175);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.1430 + 0.8460;
    acc = acc + fres * (dist_34(n, h, rough + w * 0.01) * geo_34(nv, nl, rough)) / (4.0 * nv * nl + 0.0230);
    acc = acc + albedo * nl * 0.2093 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.3053 + sin(acc * 3.3173);
  } else {
    acc = acc.zyx * 1.3565 + cos(acc * 2.8915);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_35(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1308;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_35(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1413;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_35(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9406);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.9459 + 0.1008;
    acc = acc + fres * (dist_35(n, h, rough + w * 0.01) * geo_35(nv, nl, rough)) / (4.0 * nv * nl + 0.0219);
    acc = acc + albedo * nl * 0.1455 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.8218 + sin(acc * 4.0760);
  } else {
    acc = acc.zyx * 0.8877 + cos(acc * 3.9534);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_36(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1217;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0001);
}
fn geo_36(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1738;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_36(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3444);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.7496 + 0.3892;
    acc = acc + fres * (dist_36(n, h, rough + w * 0.01) * geo_36(nv, nl, rough)) / (4.0 * nv * nl + 0.0171);
    acc = acc + albedo * nl * 0.1647 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.3314 + sin(acc * 1.8337);
  } else {
    acc = acc.zyx * 0.9032 + cos(acc * 3.3809);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_37(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0517;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_37(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1418;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_37(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2896);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.3768 + 0.8768;
    acc = acc + fres * (dist_37(n, h, rough + w * 0.01) * geo_37(nv, nl, rough)) / (4.0 * nv * nl + 0.0249);
    acc = acc + albedo * nl * 0.2380 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.3829 + sin(acc * 4.2977);
  } else {
    acc = acc.zyx * 1.2874 + cos(acc * 2.4134);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_38(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1928;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_38(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1269;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_38(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5941);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.9147 + 0.8916;
    acc = acc + fres * (dist_38(n, h, rough + w * 0.01) * geo_38(nv, nl, rough)) / (4.0 * nv * nl + 0.0150);
    acc = acc + albedo * nl * 0.1185 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0526 + sin(acc * 1.9647);
  } else {
    acc = acc.zyx * 1.0664 + cos(acc * 1.4253);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_39(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1488;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_39(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1340;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_39(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4576);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.5832 + 0.6703;
    acc = acc + fres * (dist_39(n, h, rough + w * 0.01) * geo_39(nv, nl, rough)) / (4.0 * nv * nl + 0.0274);
    acc = acc + albedo * nl * 0.0622 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7369 + sin(acc * 2.9302);
  } else {
    acc = acc.zyx * 0.6769 + cos(acc * 2.9663);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_40(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0323;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_40(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1359;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_40(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5715);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.1415 + 0.0020;
    acc = acc + fres * (dist_40(n, h, rough + w * 0.01) * geo_40(nv, nl, rough)) / (4.0 * nv * nl + 0.0179);
    acc = acc + albedo * nl * 0.0592 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.4299 + sin(acc * 1.4317);
  } else {
    acc = acc.zyx * 0.9083 + cos(acc * 3.3384);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_41(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0978;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_41(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1591;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_41(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3812);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.2795 + 0.9700;
    acc = acc + fres * (dist_41(n, h, rough + w * 0.01) * geo_41(nv, nl, rough)) / (4.0 * nv * nl + 0.0140);
    acc = acc + albedo * nl * 0.2865 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0784 + sin(acc * 4.7054);
  } else {
    acc = acc.zyx * 0.6965 + cos(acc * 2.4086);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_42(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0662;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_42(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1658;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_42(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1266);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.9881 + 0.8030;
    acc = acc + fres * (dist_42(n, h, rough + w * 0.01) * geo_42(nv, nl, rough)) / (4.0 * nv * nl + 0.0165);
    acc = acc + albedo * nl * 0.1749 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.4970 + sin(acc * 1.7309);
  } else {
    acc = acc.zyx * 0.8862 + cos(acc * 2.2729);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_43(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1439;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_43(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1565;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_43(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0070);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.1419 + 0.5543;
    acc = acc + fres * (dist_43(n, h, rough + w * 0.01) * geo_43(nv, nl, rough)) / (4.0 * nv * nl + 0.0159);
    acc = acc + albedo * nl * 0.0638 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0154 + sin(acc * 1.5411);
  } else {
    acc = acc.zyx * 0.7860 + cos(acc * 1.5129);
  }
  return max(acc, vec3<f32>(0.0));
}

@fragment fn fs(v: VOut) -> @location(0) vec4<f32> {
  let n = normalize(v.n);
  let view = normalize(vec3<f32>(0.3, 0.6, 0.7));
  let l = -normalize(u.light.xyz);
  var col = v.c * 0.12;
  col = col + shade_0(n, view, l, v.c, 0.6355) * 0.0059;
  col = col + shade_1(n, view, l, v.c, 0.4472) * 0.0034;
  col = col + shade_2(n, view, l, v.c, 0.7507) * 0.0032;
  col = col + shade_3(n, view, l, v.c, 0.2899) * 0.0039;
  col = col + shade_4(n, view, l, v.c, 0.6614) * 0.0030;
  col = col + shade_5(n, view, l, v.c, 0.4710) * 0.0021;
  col = col + shade_6(n, view, l, v.c, 0.5061) * 0.0038;
  col = col + shade_7(n, view, l, v.c, 0.3453) * 0.0060;
  col = col + shade_8(n, view, l, v.c, 0.5149) * 0.0025;
  col = col + shade_9(n, view, l, v.c, 0.6797) * 0.0052;
  col = col + shade_10(n, view, l, v.c, 0.7146) * 0.0031;
  col = col + shade_11(n, view, l, v.c, 0.5872) * 0.0033;
  col = col + shade_12(n, view, l, v.c, 0.5901) * 0.0054;
  col = col + shade_13(n, view, l, v.c, 0.2281) * 0.0043;
  col = col + shade_14(n, view, l, v.c, 0.5845) * 0.0030;
  col = col + shade_15(n, view, l, v.c, 0.2129) * 0.0042;
  col = col + shade_16(n, view, l, v.c, 0.6257) * 0.0045;
  col = col + shade_17(n, view, l, v.c, 0.2282) * 0.0032;
  col = col + shade_18(n, view, l, v.c, 0.4404) * 0.0024;
  col = col + shade_19(n, view, l, v.c, 0.5352) * 0.0047;
  col = col + shade_20(n, view, l, v.c, 0.5945) * 0.0032;
  col = col + shade_21(n, view, l, v.c, 0.7864) * 0.0040;
  col = col + shade_22(n, view, l, v.c, 0.3364) * 0.0044;
  col = col + shade_23(n, view, l, v.c, 0.6086) * 0.0053;
  col = col + shade_24(n, view, l, v.c, 0.4162) * 0.0045;
  col = col + shade_25(n, view, l, v.c, 0.3839) * 0.0057;
  col = col + shade_26(n, view, l, v.c, 0.2782) * 0.0040;
  col = col + shade_27(n, view, l, v.c, 0.5125) * 0.0029;
  col = col + shade_28(n, view, l, v.c, 0.4146) * 0.0025;
  col = col + shade_29(n, view, l, v.c, 0.4397) * 0.0045;
  col = col + shade_30(n, view, l, v.c, 0.6219) * 0.0020;
  col = col + shade_31(n, view, l, v.c, 0.3840) * 0.0049;
  col = col + shade_32(n, view, l, v.c, 0.4813) * 0.0056;
  col = col + shade_33(n, view, l, v.c, 0.2061) * 0.0048;
  col = col + shade_34(n, view, l, v.c, 0.6670) * 0.0033;
  col = col + shade_35(n, view, l, v.c, 0.7553) * 0.0054;
  col = col + shade_36(n, view, l, v.c, 0.6559) * 0.0059;
  col = col + shade_37(n, view, l, v.c, 0.4818) * 0.0056;
  col = col + shade_38(n, view, l, v.c, 0.2863) * 0.0033;
  col = col + shade_39(n, view, l, v.c, 0.3729) * 0.0022;
  col = col + shade_40(n, view, l, v.c, 0.4357) * 0.0058;
  col = col + shade_41(n, view, l, v.c, 0.6477) * 0.0041;
  col = col + shade_42(n, view, l, v.c, 0.2180) * 0.0036;
  col = col + shade_43(n, view, l, v.c, 0.6762) * 0.0031;
  return vec4<f32>(col, 1.0);
}