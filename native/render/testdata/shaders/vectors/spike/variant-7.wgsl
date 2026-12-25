struct U { mvp: mat4x4<f32>, light: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
struct VIn {
  @location(0) pos: vec3<f32>, @location(1) nrm: vec3<f32>,
  @location(2) off: vec4<f32>, @location(3) col: vec4<f32>,
};
struct VOut { @builtin(position) p: vec4<f32>, @location(0) n: vec3<f32>, @location(1) c: vec3<f32> };
const SEED: f32 = 280.0000;
@vertex fn vs(i: VIn) -> VOut {
  var o: VOut;
  o.p = u.mvp * vec4<f32>(i.pos * i.off.w + i.off.xyz, 1.0);
  o.n = i.nrm; o.c = i.col.rgb;
  return o;
}

fn dist_0(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1827;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_0(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1382;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_0(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9627);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.3911 + 0.6835;
    acc = acc + fres * (dist_0(n, h, rough + w * 0.01) * geo_0(nv, nl, rough)) / (4.0 * nv * nl + 0.0222);
    acc = acc + albedo * nl * 0.1821 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7714 + sin(acc * 4.8443);
  } else {
    acc = acc.zyx * 1.3268 + cos(acc * 2.5657);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_1(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0486;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_1(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1622;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_1(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0310);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.2835 + 0.6180;
    acc = acc + fres * (dist_1(n, h, rough + w * 0.01) * geo_1(nv, nl, rough)) / (4.0 * nv * nl + 0.0256);
    acc = acc + albedo * nl * 0.0232 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.9782 + sin(acc * 3.2556);
  } else {
    acc = acc.zyx * 0.9223 + cos(acc * 2.2838);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_2(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0225;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_2(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1264;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_2(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7284);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.7557 + 0.4367;
    acc = acc + fres * (dist_2(n, h, rough + w * 0.01) * geo_2(nv, nl, rough)) / (4.0 * nv * nl + 0.0262);
    acc = acc + albedo * nl * 0.0712 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.2127 + sin(acc * 1.9719);
  } else {
    acc = acc.zyx * 0.5461 + cos(acc * 1.5528);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_3(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0159;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_3(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1702;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_3(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9145);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.0167 + 0.3596;
    acc = acc + fres * (dist_3(n, h, rough + w * 0.01) * geo_3(nv, nl, rough)) / (4.0 * nv * nl + 0.0131);
    acc = acc + albedo * nl * 0.0900 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.5120 + sin(acc * 3.8137);
  } else {
    acc = acc.zyx * 0.8541 + cos(acc * 1.1943);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_4(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1656;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_4(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1354;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_4(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7400);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.7108 + 0.9491;
    acc = acc + fres * (dist_4(n, h, rough + w * 0.01) * geo_4(nv, nl, rough)) / (4.0 * nv * nl + 0.0235);
    acc = acc + albedo * nl * 0.0799 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.6562 + sin(acc * 3.5580);
  } else {
    acc = acc.zyx * 1.1764 + cos(acc * 2.4383);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_5(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0805;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_5(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1581;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_5(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2357);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.7061 + 0.2097;
    acc = acc + fres * (dist_5(n, h, rough + w * 0.01) * geo_5(nv, nl, rough)) / (4.0 * nv * nl + 0.0134);
    acc = acc + albedo * nl * 0.0061 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.4579 + sin(acc * 1.4576);
  } else {
    acc = acc.zyx * 1.0789 + cos(acc * 1.5702);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_6(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1476;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_6(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1685;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_6(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3414);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.1052 + 0.5911;
    acc = acc + fres * (dist_6(n, h, rough + w * 0.01) * geo_6(nv, nl, rough)) / (4.0 * nv * nl + 0.0122);
    acc = acc + albedo * nl * 0.1336 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.4487 + sin(acc * 4.8852);
  } else {
    acc = acc.zyx * 1.0937 + cos(acc * 3.4220);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_7(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1723;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_7(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1473;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_7(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7718);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.6150 + 0.2893;
    acc = acc + fres * (dist_7(n, h, rough + w * 0.01) * geo_7(nv, nl, rough)) / (4.0 * nv * nl + 0.0121);
    acc = acc + albedo * nl * 0.0958 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.7473 + sin(acc * 4.9242);
  } else {
    acc = acc.zyx * 1.1624 + cos(acc * 1.2664);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_8(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1555;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_8(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1712;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_8(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2610);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.4270 + 0.3215;
    acc = acc + fres * (dist_8(n, h, rough + w * 0.01) * geo_8(nv, nl, rough)) / (4.0 * nv * nl + 0.0251);
    acc = acc + albedo * nl * 0.2633 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.0913 + sin(acc * 1.5417);
  } else {
    acc = acc.zyx * 0.7617 + cos(acc * 2.8890);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_9(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0197;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_9(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1655;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_9(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5996);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.7380 + 0.7560;
    acc = acc + fres * (dist_9(n, h, rough + w * 0.01) * geo_9(nv, nl, rough)) / (4.0 * nv * nl + 0.0191);
    acc = acc + albedo * nl * 0.1418 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.5443 + sin(acc * 4.2048);
  } else {
    acc = acc.zyx * 1.0927 + cos(acc * 1.9847);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_10(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0256;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_10(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1363;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_10(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7793);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.2083 + 0.1052;
    acc = acc + fres * (dist_10(n, h, rough + w * 0.01) * geo_10(nv, nl, rough)) / (4.0 * nv * nl + 0.0221);
    acc = acc + albedo * nl * 0.1282 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0558 + sin(acc * 4.4051);
  } else {
    acc = acc.zyx * 0.9009 + cos(acc * 1.6538);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_11(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0303;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_11(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1596;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_11(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4286);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.1757 + 0.8601;
    acc = acc + fres * (dist_11(n, h, rough + w * 0.01) * geo_11(nv, nl, rough)) / (4.0 * nv * nl + 0.0120);
    acc = acc + albedo * nl * 0.1580 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.0038 + sin(acc * 1.0391);
  } else {
    acc = acc.zyx * 1.4110 + cos(acc * 2.1517);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_12(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0720;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_12(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1393;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_12(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6578);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.2495 + 0.4596;
    acc = acc + fres * (dist_12(n, h, rough + w * 0.01) * geo_12(nv, nl, rough)) / (4.0 * nv * nl + 0.0189);
    acc = acc + albedo * nl * 0.0831 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.6496 + sin(acc * 2.7991);
  } else {
    acc = acc.zyx * 0.6523 + cos(acc * 3.0245);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_13(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1083;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_13(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1398;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_13(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9318);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.2493 + 0.6527;
    acc = acc + fres * (dist_13(n, h, rough + w * 0.01) * geo_13(nv, nl, rough)) / (4.0 * nv * nl + 0.0212);
    acc = acc + albedo * nl * 0.2697 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.8006 + sin(acc * 4.2534);
  } else {
    acc = acc.zyx * 1.4117 + cos(acc * 3.9706);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_14(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1937;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_14(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1660;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_14(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7584);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.4954 + 0.9186;
    acc = acc + fres * (dist_14(n, h, rough + w * 0.01) * geo_14(nv, nl, rough)) / (4.0 * nv * nl + 0.0101);
    acc = acc + albedo * nl * 0.0043 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.6302 + sin(acc * 3.3436);
  } else {
    acc = acc.zyx * 0.9783 + cos(acc * 2.7360);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_15(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1253;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_15(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1330;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_15(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0032);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.3924 + 0.3231;
    acc = acc + fres * (dist_15(n, h, rough + w * 0.01) * geo_15(nv, nl, rough)) / (4.0 * nv * nl + 0.0174);
    acc = acc + albedo * nl * 0.0328 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.7624 + sin(acc * 3.4483);
  } else {
    acc = acc.zyx * 1.4960 + cos(acc * 3.8860);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_16(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0848;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_16(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1486;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_16(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9513);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.5841 + 0.1100;
    acc = acc + fres * (dist_16(n, h, rough + w * 0.01) * geo_16(nv, nl, rough)) / (4.0 * nv * nl + 0.0228);
    acc = acc + albedo * nl * 0.0498 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.4999 + sin(acc * 1.5022);
  } else {
    acc = acc.zyx * 0.7503 + cos(acc * 1.0439);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_17(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0020;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0001);
}
fn geo_17(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1449;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_17(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6363);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.2184 + 0.4687;
    acc = acc + fres * (dist_17(n, h, rough + w * 0.01) * geo_17(nv, nl, rough)) / (4.0 * nv * nl + 0.0182);
    acc = acc + albedo * nl * 0.1895 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7917 + sin(acc * 4.4676);
  } else {
    acc = acc.zyx * 0.5217 + cos(acc * 2.4681);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_18(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1251;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_18(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1467;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_18(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1263);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.8157 + 0.8806;
    acc = acc + fres * (dist_18(n, h, rough + w * 0.01) * geo_18(nv, nl, rough)) / (4.0 * nv * nl + 0.0272);
    acc = acc + albedo * nl * 0.0372 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.5002 + sin(acc * 1.7562);
  } else {
    acc = acc.zyx * 1.4019 + cos(acc * 1.7709);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_19(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0421;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_19(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1574;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_19(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5650);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.0177 + 0.8799;
    acc = acc + fres * (dist_19(n, h, rough + w * 0.01) * geo_19(nv, nl, rough)) / (4.0 * nv * nl + 0.0252);
    acc = acc + albedo * nl * 0.1090 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.2969 + sin(acc * 4.0272);
  } else {
    acc = acc.zyx * 1.0499 + cos(acc * 1.2081);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_20(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1961;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_20(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1628;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_20(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7504);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.0060 + 0.0950;
    acc = acc + fres * (dist_20(n, h, rough + w * 0.01) * geo_20(nv, nl, rough)) / (4.0 * nv * nl + 0.0256);
    acc = acc + albedo * nl * 0.2069 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7539 + sin(acc * 4.3150);
  } else {
    acc = acc.zyx * 0.9656 + cos(acc * 1.7100);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_21(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0825;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_21(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1314;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_21(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6798);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.4724 + 0.0168;
    acc = acc + fres * (dist_21(n, h, rough + w * 0.01) * geo_21(nv, nl, rough)) / (4.0 * nv * nl + 0.0145);
    acc = acc + albedo * nl * 0.2802 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.3255 + sin(acc * 4.9294);
  } else {
    acc = acc.zyx * 0.7770 + cos(acc * 2.9481);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_22(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0907;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_22(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1602;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_22(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8952);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.8736 + 0.1951;
    acc = acc + fres * (dist_22(n, h, rough + w * 0.01) * geo_22(nv, nl, rough)) / (4.0 * nv * nl + 0.0120);
    acc = acc + albedo * nl * 0.1338 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.2975 + sin(acc * 4.1520);
  } else {
    acc = acc.zyx * 0.7146 + cos(acc * 2.0496);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_23(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1355;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_23(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1283;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_23(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0211);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.8672 + 0.6032;
    acc = acc + fres * (dist_23(n, h, rough + w * 0.01) * geo_23(nv, nl, rough)) / (4.0 * nv * nl + 0.0183);
    acc = acc + albedo * nl * 0.2343 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.1643 + sin(acc * 4.6869);
  } else {
    acc = acc.zyx * 0.9543 + cos(acc * 2.6113);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_24(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1208;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_24(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1259;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_24(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6687);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.2675 + 0.2215;
    acc = acc + fres * (dist_24(n, h, rough + w * 0.01) * geo_24(nv, nl, rough)) / (4.0 * nv * nl + 0.0266);
    acc = acc + albedo * nl * 0.1125 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.1825 + sin(acc * 3.5656);
  } else {
    acc = acc.zyx * 0.8059 + cos(acc * 1.3856);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_25(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1232;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_25(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1602;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_25(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0091);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.8399 + 0.8760;
    acc = acc + fres * (dist_25(n, h, rough + w * 0.01) * geo_25(nv, nl, rough)) / (4.0 * nv * nl + 0.0234);
    acc = acc + albedo * nl * 0.1738 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7291 + sin(acc * 2.0825);
  } else {
    acc = acc.zyx * 0.9772 + cos(acc * 3.0873);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_26(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1368;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_26(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1343;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_26(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4040);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.7921 + 0.3566;
    acc = acc + fres * (dist_26(n, h, rough + w * 0.01) * geo_26(nv, nl, rough)) / (4.0 * nv * nl + 0.0141);
    acc = acc + albedo * nl * 0.2770 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.6876 + sin(acc * 3.0373);
  } else {
    acc = acc.zyx * 1.3897 + cos(acc * 3.5638);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_27(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1899;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_27(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1305;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_27(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7426);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.2763 + 0.7402;
    acc = acc + fres * (dist_27(n, h, rough + w * 0.01) * geo_27(nv, nl, rough)) / (4.0 * nv * nl + 0.0239);
    acc = acc + albedo * nl * 0.1513 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7326 + sin(acc * 4.6530);
  } else {
    acc = acc.zyx * 0.5915 + cos(acc * 3.2392);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_28(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0224;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0001);
}
fn geo_28(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1355;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_28(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5187);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.2838 + 0.7777;
    acc = acc + fres * (dist_28(n, h, rough + w * 0.01) * geo_28(nv, nl, rough)) / (4.0 * nv * nl + 0.0154);
    acc = acc + albedo * nl * 0.1931 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.4737 + sin(acc * 3.2485);
  } else {
    acc = acc.zyx * 1.1742 + cos(acc * 2.8413);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_29(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0807;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_29(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1564;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_29(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4831);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.8547 + 0.6172;
    acc = acc + fres * (dist_29(n, h, rough + w * 0.01) * geo_29(nv, nl, rough)) / (4.0 * nv * nl + 0.0119);
    acc = acc + albedo * nl * 0.0833 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.1755 + sin(acc * 1.3537);
  } else {
    acc = acc.zyx * 0.7357 + cos(acc * 1.9218);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_30(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1676;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_30(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1538;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_30(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9759);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.8582 + 0.5941;
    acc = acc + fres * (dist_30(n, h, rough + w * 0.01) * geo_30(nv, nl, rough)) / (4.0 * nv * nl + 0.0276);
    acc = acc + albedo * nl * 0.1606 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.3933 + sin(acc * 2.1744);
  } else {
    acc = acc.zyx * 1.0565 + cos(acc * 1.4261);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_31(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0047;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_31(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1527;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_31(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5669);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.8680 + 0.5313;
    acc = acc + fres * (dist_31(n, h, rough + w * 0.01) * geo_31(nv, nl, rough)) / (4.0 * nv * nl + 0.0257);
    acc = acc + albedo * nl * 0.2942 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.2516 + sin(acc * 4.7294);
  } else {
    acc = acc.zyx * 0.5313 + cos(acc * 1.8622);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_32(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0002;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_32(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1693;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_32(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7794);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.0483 + 0.7182;
    acc = acc + fres * (dist_32(n, h, rough + w * 0.01) * geo_32(nv, nl, rough)) / (4.0 * nv * nl + 0.0164);
    acc = acc + albedo * nl * 0.1471 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.3040 + sin(acc * 3.8093);
  } else {
    acc = acc.zyx * 0.6834 + cos(acc * 1.5506);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_33(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0068;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_33(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1612;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_33(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3696);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.2746 + 0.8714;
    acc = acc + fres * (dist_33(n, h, rough + w * 0.01) * geo_33(nv, nl, rough)) / (4.0 * nv * nl + 0.0254);
    acc = acc + albedo * nl * 0.2913 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.3329 + sin(acc * 4.8325);
  } else {
    acc = acc.zyx * 1.2271 + cos(acc * 1.4649);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_34(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0810;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_34(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1488;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_34(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6309);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.8373 + 0.1437;
    acc = acc + fres * (dist_34(n, h, rough + w * 0.01) * geo_34(nv, nl, rough)) / (4.0 * nv * nl + 0.0234);
    acc = acc + albedo * nl * 0.1212 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.3468 + sin(acc * 4.3375);
  } else {
    acc = acc.zyx * 1.0975 + cos(acc * 1.5013);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_35(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0789;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_35(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1272;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_35(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4276);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.0218 + 0.4786;
    acc = acc + fres * (dist_35(n, h, rough + w * 0.01) * geo_35(nv, nl, rough)) / (4.0 * nv * nl + 0.0135);
    acc = acc + albedo * nl * 0.1676 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.8263 + sin(acc * 4.6840);
  } else {
    acc = acc.zyx * 1.1289 + cos(acc * 1.3976);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_36(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0977;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_36(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1287;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_36(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9767);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.8390 + 0.2128;
    acc = acc + fres * (dist_36(n, h, rough + w * 0.01) * geo_36(nv, nl, rough)) / (4.0 * nv * nl + 0.0166);
    acc = acc + albedo * nl * 0.2949 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.4427 + sin(acc * 3.9579);
  } else {
    acc = acc.zyx * 1.2484 + cos(acc * 3.0330);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_37(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0046;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_37(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1293;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_37(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5234);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.5785 + 0.2531;
    acc = acc + fres * (dist_37(n, h, rough + w * 0.01) * geo_37(nv, nl, rough)) / (4.0 * nv * nl + 0.0133);
    acc = acc + albedo * nl * 0.0786 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0697 + sin(acc * 1.8305);
  } else {
    acc = acc.zyx * 0.6847 + cos(acc * 3.8013);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_38(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1846;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_38(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1595;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_38(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7045);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.7965 + 0.4644;
    acc = acc + fres * (dist_38(n, h, rough + w * 0.01) * geo_38(nv, nl, rough)) / (4.0 * nv * nl + 0.0203);
    acc = acc + albedo * nl * 0.1198 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.6345 + sin(acc * 3.5509);
  } else {
    acc = acc.zyx * 1.0899 + cos(acc * 3.0781);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_39(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1216;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0001);
}
fn geo_39(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1654;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_39(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0840);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.4815 + 0.0289;
    acc = acc + fres * (dist_39(n, h, rough + w * 0.01) * geo_39(nv, nl, rough)) / (4.0 * nv * nl + 0.0225);
    acc = acc + albedo * nl * 0.2730 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.8732 + sin(acc * 4.0875);
  } else {
    acc = acc.zyx * 0.5079 + cos(acc * 1.0055);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_40(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0617;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_40(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1583;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_40(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9383);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.2310 + 0.0392;
    acc = acc + fres * (dist_40(n, h, rough + w * 0.01) * geo_40(nv, nl, rough)) / (4.0 * nv * nl + 0.0119);
    acc = acc + albedo * nl * 0.2302 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.3530 + sin(acc * 4.3399);
  } else {
    acc = acc.zyx * 0.6533 + cos(acc * 1.4455);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_41(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0571;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_41(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1476;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_41(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5353);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.1944 + 0.4758;
    acc = acc + fres * (dist_41(n, h, rough + w * 0.01) * geo_41(nv, nl, rough)) / (4.0 * nv * nl + 0.0290);
    acc = acc + albedo * nl * 0.2075 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.2838 + sin(acc * 2.6287);
  } else {
    acc = acc.zyx * 0.8541 + cos(acc * 1.2453);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_42(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1457;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_42(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1512;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_42(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3650);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.5257 + 0.7232;
    acc = acc + fres * (dist_42(n, h, rough + w * 0.01) * geo_42(nv, nl, rough)) / (4.0 * nv * nl + 0.0123);
    acc = acc + albedo * nl * 0.0722 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.1655 + sin(acc * 3.6098);
  } else {
    acc = acc.zyx * 0.7528 + cos(acc * 2.4127);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_43(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0955;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_43(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1449;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_43(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9918);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.3607 + 0.9905;
    acc = acc + fres * (dist_43(n, h, rough + w * 0.01) * geo_43(nv, nl, rough)) / (4.0 * nv * nl + 0.0147);
    acc = acc + albedo * nl * 0.2200 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0021 + sin(acc * 3.8008);
  } else {
    acc = acc.zyx * 1.2806 + cos(acc * 1.4694);
  }
  return max(acc, vec3<f32>(0.0));
}

@fragment fn fs(v: VOut) -> @location(0) vec4<f32> {
  let n = normalize(v.n);
  let view = normalize(vec3<f32>(0.3, 0.6, 0.7));
  let l = -normalize(u.light.xyz);
  var col = v.c * 0.12;
  col = col + shade_0(n, view, l, v.c, 0.6884) * 0.0059;
  col = col + shade_1(n, view, l, v.c, 0.2313) * 0.0028;
  col = col + shade_2(n, view, l, v.c, 0.2499) * 0.0038;
  col = col + shade_3(n, view, l, v.c, 0.6596) * 0.0022;
  col = col + shade_4(n, view, l, v.c, 0.2686) * 0.0051;
  col = col + shade_5(n, view, l, v.c, 0.5150) * 0.0031;
  col = col + shade_6(n, view, l, v.c, 0.7735) * 0.0028;
  col = col + shade_7(n, view, l, v.c, 0.7196) * 0.0029;
  col = col + shade_8(n, view, l, v.c, 0.3473) * 0.0037;
  col = col + shade_9(n, view, l, v.c, 0.2362) * 0.0041;
  col = col + shade_10(n, view, l, v.c, 0.7978) * 0.0039;
  col = col + shade_11(n, view, l, v.c, 0.6906) * 0.0024;
  col = col + shade_12(n, view, l, v.c, 0.7593) * 0.0024;
  col = col + shade_13(n, view, l, v.c, 0.3650) * 0.0041;
  col = col + shade_14(n, view, l, v.c, 0.5068) * 0.0059;
  col = col + shade_15(n, view, l, v.c, 0.6940) * 0.0037;
  col = col + shade_16(n, view, l, v.c, 0.7505) * 0.0055;
  col = col + shade_17(n, view, l, v.c, 0.4830) * 0.0035;
  col = col + shade_18(n, view, l, v.c, 0.7559) * 0.0026;
  col = col + shade_19(n, view, l, v.c, 0.4448) * 0.0058;
  col = col + shade_20(n, view, l, v.c, 0.4756) * 0.0029;
  col = col + shade_21(n, view, l, v.c, 0.5803) * 0.0051;
  col = col + shade_22(n, view, l, v.c, 0.3032) * 0.0054;
  col = col + shade_23(n, view, l, v.c, 0.3070) * 0.0023;
  col = col + shade_24(n, view, l, v.c, 0.4351) * 0.0037;
  col = col + shade_25(n, view, l, v.c, 0.2657) * 0.0050;
  col = col + shade_26(n, view, l, v.c, 0.6939) * 0.0047;
  col = col + shade_27(n, view, l, v.c, 0.5852) * 0.0059;
  col = col + shade_28(n, view, l, v.c, 0.4977) * 0.0053;
  col = col + shade_29(n, view, l, v.c, 0.5892) * 0.0041;
  col = col + shade_30(n, view, l, v.c, 0.4756) * 0.0042;
  col = col + shade_31(n, view, l, v.c, 0.3654) * 0.0031;
  col = col + shade_32(n, view, l, v.c, 0.2771) * 0.0055;
  col = col + shade_33(n, view, l, v.c, 0.2108) * 0.0051;
  col = col + shade_34(n, view, l, v.c, 0.6283) * 0.0023;
  col = col + shade_35(n, view, l, v.c, 0.6305) * 0.0027;
  col = col + shade_36(n, view, l, v.c, 0.7061) * 0.0023;
  col = col + shade_37(n, view, l, v.c, 0.2979) * 0.0043;
  col = col + shade_38(n, view, l, v.c, 0.5329) * 0.0027;
  col = col + shade_39(n, view, l, v.c, 0.6986) * 0.0053;
  col = col + shade_40(n, view, l, v.c, 0.6332) * 0.0054;
  col = col + shade_41(n, view, l, v.c, 0.7882) * 0.0039;
  col = col + shade_42(n, view, l, v.c, 0.2105) * 0.0045;
  col = col + shade_43(n, view, l, v.c, 0.4436) * 0.0030;
  return vec4<f32>(col, 1.0);
}