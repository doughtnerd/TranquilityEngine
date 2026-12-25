struct U { mvp: mat4x4<f32>, light: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
struct VIn {
  @location(0) pos: vec3<f32>, @location(1) nrm: vec3<f32>,
  @location(2) off: vec4<f32>, @location(3) col: vec4<f32>,
};
struct VOut { @builtin(position) p: vec4<f32>, @location(0) n: vec3<f32>, @location(1) c: vec3<f32> };
const SEED: f32 = 276.0000;
@vertex fn vs(i: VIn) -> VOut {
  var o: VOut;
  o.p = u.mvp * vec4<f32>(i.pos * i.off.w + i.off.xyz, 1.0);
  o.n = i.nrm; o.c = i.col.rgb;
  return o;
}

fn dist_0(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1852;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_0(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1350;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_0(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6025);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.5214 + 0.5324;
    acc = acc + fres * (dist_0(n, h, rough + w * 0.01) * geo_0(nv, nl, rough)) / (4.0 * nv * nl + 0.0147);
    acc = acc + albedo * nl * 0.2299 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.5145 + sin(acc * 4.9257);
  } else {
    acc = acc.zyx * 0.9130 + cos(acc * 3.2627);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_1(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0716;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_1(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1432;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_1(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3035);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.3238 + 0.4289;
    acc = acc + fres * (dist_1(n, h, rough + w * 0.01) * geo_1(nv, nl, rough)) / (4.0 * nv * nl + 0.0183);
    acc = acc + albedo * nl * 0.1524 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.0138 + sin(acc * 3.3751);
  } else {
    acc = acc.zyx * 0.8513 + cos(acc * 3.8673);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_2(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0221;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0001);
}
fn geo_2(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1662;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_2(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7978);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.6719 + 0.5013;
    acc = acc + fres * (dist_2(n, h, rough + w * 0.01) * geo_2(nv, nl, rough)) / (4.0 * nv * nl + 0.0207);
    acc = acc + albedo * nl * 0.2332 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.1057 + sin(acc * 4.2948);
  } else {
    acc = acc.zyx * 1.1673 + cos(acc * 1.8166);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_3(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0978;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_3(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1545;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_3(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7626);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.0091 + 0.9839;
    acc = acc + fres * (dist_3(n, h, rough + w * 0.01) * geo_3(nv, nl, rough)) / (4.0 * nv * nl + 0.0182);
    acc = acc + albedo * nl * 0.0729 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0133 + sin(acc * 3.3164);
  } else {
    acc = acc.zyx * 1.0802 + cos(acc * 1.2191);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_4(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1256;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_4(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1478;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_4(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4770);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.2890 + 0.7391;
    acc = acc + fres * (dist_4(n, h, rough + w * 0.01) * geo_4(nv, nl, rough)) / (4.0 * nv * nl + 0.0232);
    acc = acc + albedo * nl * 0.0653 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.9997 + sin(acc * 1.8693);
  } else {
    acc = acc.zyx * 1.3272 + cos(acc * 3.3181);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_5(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0246;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_5(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1541;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_5(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1491);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.5403 + 0.3612;
    acc = acc + fres * (dist_5(n, h, rough + w * 0.01) * geo_5(nv, nl, rough)) / (4.0 * nv * nl + 0.0199);
    acc = acc + albedo * nl * 0.2082 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.5628 + sin(acc * 2.1487);
  } else {
    acc = acc.zyx * 1.0385 + cos(acc * 2.0904);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_6(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1346;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_6(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1569;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_6(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2284);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.2359 + 0.6057;
    acc = acc + fres * (dist_6(n, h, rough + w * 0.01) * geo_6(nv, nl, rough)) / (4.0 * nv * nl + 0.0168);
    acc = acc + albedo * nl * 0.1166 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.0075 + sin(acc * 1.1582);
  } else {
    acc = acc.zyx * 0.5842 + cos(acc * 1.9978);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_7(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0999;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0011);
}
fn geo_7(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1671;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_7(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8845);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.7791 + 0.4345;
    acc = acc + fres * (dist_7(n, h, rough + w * 0.01) * geo_7(nv, nl, rough)) / (4.0 * nv * nl + 0.0119);
    acc = acc + albedo * nl * 0.0930 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.9600 + sin(acc * 3.5684);
  } else {
    acc = acc.zyx * 1.4951 + cos(acc * 1.5271);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_8(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1596;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_8(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1741;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_8(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1169);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.3785 + 0.7538;
    acc = acc + fres * (dist_8(n, h, rough + w * 0.01) * geo_8(nv, nl, rough)) / (4.0 * nv * nl + 0.0172);
    acc = acc + albedo * nl * 0.1261 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.9843 + sin(acc * 2.4707);
  } else {
    acc = acc.zyx * 0.6651 + cos(acc * 2.9602);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_9(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0157;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_9(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1686;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_9(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0953);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.5925 + 0.2455;
    acc = acc + fres * (dist_9(n, h, rough + w * 0.01) * geo_9(nv, nl, rough)) / (4.0 * nv * nl + 0.0117);
    acc = acc + albedo * nl * 0.0134 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.4818 + sin(acc * 2.0623);
  } else {
    acc = acc.zyx * 0.7100 + cos(acc * 3.4120);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_10(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1391;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_10(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1380;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_10(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8121);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.0798 + 0.0115;
    acc = acc + fres * (dist_10(n, h, rough + w * 0.01) * geo_10(nv, nl, rough)) / (4.0 * nv * nl + 0.0145);
    acc = acc + albedo * nl * 0.2069 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.5506 + sin(acc * 2.4137);
  } else {
    acc = acc.zyx * 1.3146 + cos(acc * 3.4870);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_11(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0912;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_11(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1537;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_11(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9790);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.4204 + 0.1648;
    acc = acc + fres * (dist_11(n, h, rough + w * 0.01) * geo_11(nv, nl, rough)) / (4.0 * nv * nl + 0.0273);
    acc = acc + albedo * nl * 0.0341 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.5714 + sin(acc * 4.7575);
  } else {
    acc = acc.zyx * 1.2898 + cos(acc * 2.6284);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_12(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0909;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_12(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1331;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_12(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1949);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.2195 + 0.1943;
    acc = acc + fres * (dist_12(n, h, rough + w * 0.01) * geo_12(nv, nl, rough)) / (4.0 * nv * nl + 0.0177);
    acc = acc + albedo * nl * 0.2935 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.6866 + sin(acc * 3.1995);
  } else {
    acc = acc.zyx * 1.4833 + cos(acc * 3.2951);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_13(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0488;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_13(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1351;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_13(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1586);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.7682 + 0.4381;
    acc = acc + fres * (dist_13(n, h, rough + w * 0.01) * geo_13(nv, nl, rough)) / (4.0 * nv * nl + 0.0268);
    acc = acc + albedo * nl * 0.2080 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.0222 + sin(acc * 3.7045);
  } else {
    acc = acc.zyx * 0.8720 + cos(acc * 1.8820);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_14(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0260;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_14(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1294;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_14(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5960);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.1267 + 0.8211;
    acc = acc + fres * (dist_14(n, h, rough + w * 0.01) * geo_14(nv, nl, rough)) / (4.0 * nv * nl + 0.0282);
    acc = acc + albedo * nl * 0.2707 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.8025 + sin(acc * 3.6083);
  } else {
    acc = acc.zyx * 1.0627 + cos(acc * 3.1431);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_15(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0077;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_15(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1417;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_15(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7626);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.9282 + 0.4175;
    acc = acc + fres * (dist_15(n, h, rough + w * 0.01) * geo_15(nv, nl, rough)) / (4.0 * nv * nl + 0.0229);
    acc = acc + albedo * nl * 0.1605 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.7491 + sin(acc * 3.1910);
  } else {
    acc = acc.zyx * 0.6602 + cos(acc * 3.6152);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_16(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1534;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_16(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1352;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_16(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0226);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.0822 + 0.9642;
    acc = acc + fres * (dist_16(n, h, rough + w * 0.01) * geo_16(nv, nl, rough)) / (4.0 * nv * nl + 0.0257);
    acc = acc + albedo * nl * 0.0592 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.5301 + sin(acc * 4.0368);
  } else {
    acc = acc.zyx * 0.7833 + cos(acc * 1.3772);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_17(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0009;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_17(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1555;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_17(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2044);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.2220 + 0.1309;
    acc = acc + fres * (dist_17(n, h, rough + w * 0.01) * geo_17(nv, nl, rough)) / (4.0 * nv * nl + 0.0177);
    acc = acc + albedo * nl * 0.1276 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7422 + sin(acc * 1.5598);
  } else {
    acc = acc.zyx * 0.5806 + cos(acc * 1.6655);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_18(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1432;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0011);
}
fn geo_18(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1300;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_18(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8750);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.1636 + 0.1150;
    acc = acc + fres * (dist_18(n, h, rough + w * 0.01) * geo_18(nv, nl, rough)) / (4.0 * nv * nl + 0.0297);
    acc = acc + albedo * nl * 0.0552 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.2724 + sin(acc * 3.0014);
  } else {
    acc = acc.zyx * 0.8921 + cos(acc * 1.5059);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_19(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1240;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_19(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1404;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_19(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7782);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.5688 + 0.8740;
    acc = acc + fres * (dist_19(n, h, rough + w * 0.01) * geo_19(nv, nl, rough)) / (4.0 * nv * nl + 0.0136);
    acc = acc + albedo * nl * 0.0056 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.1531 + sin(acc * 3.5603);
  } else {
    acc = acc.zyx * 1.4823 + cos(acc * 1.8052);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_20(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1082;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_20(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1339;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_20(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2903);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.9023 + 0.5510;
    acc = acc + fres * (dist_20(n, h, rough + w * 0.01) * geo_20(nv, nl, rough)) / (4.0 * nv * nl + 0.0281);
    acc = acc + albedo * nl * 0.0891 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.4435 + sin(acc * 1.4439);
  } else {
    acc = acc.zyx * 0.9569 + cos(acc * 2.1132);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_21(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1757;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_21(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1452;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_21(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9556);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.5574 + 0.7783;
    acc = acc + fres * (dist_21(n, h, rough + w * 0.01) * geo_21(nv, nl, rough)) / (4.0 * nv * nl + 0.0289);
    acc = acc + albedo * nl * 0.2558 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.6148 + sin(acc * 3.0830);
  } else {
    acc = acc.zyx * 1.0808 + cos(acc * 2.3980);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_22(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1194;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_22(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1611;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_22(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2017);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.8748 + 0.8618;
    acc = acc + fres * (dist_22(n, h, rough + w * 0.01) * geo_22(nv, nl, rough)) / (4.0 * nv * nl + 0.0244);
    acc = acc + albedo * nl * 0.2782 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.8866 + sin(acc * 3.1353);
  } else {
    acc = acc.zyx * 0.8468 + cos(acc * 3.8711);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_23(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0113;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_23(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1636;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_23(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0566);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.1037 + 0.1576;
    acc = acc + fres * (dist_23(n, h, rough + w * 0.01) * geo_23(nv, nl, rough)) / (4.0 * nv * nl + 0.0273);
    acc = acc + albedo * nl * 0.1359 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.4096 + sin(acc * 4.4310);
  } else {
    acc = acc.zyx * 0.5071 + cos(acc * 3.5391);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_24(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0064;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_24(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1374;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_24(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6042);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.4463 + 0.2324;
    acc = acc + fres * (dist_24(n, h, rough + w * 0.01) * geo_24(nv, nl, rough)) / (4.0 * nv * nl + 0.0271);
    acc = acc + albedo * nl * 0.2642 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.7549 + sin(acc * 3.4820);
  } else {
    acc = acc.zyx * 1.1538 + cos(acc * 3.6231);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_25(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0495;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_25(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1482;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_25(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3896);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.4768 + 0.0058;
    acc = acc + fres * (dist_25(n, h, rough + w * 0.01) * geo_25(nv, nl, rough)) / (4.0 * nv * nl + 0.0148);
    acc = acc + albedo * nl * 0.1805 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.1576 + sin(acc * 4.1541);
  } else {
    acc = acc.zyx * 1.4032 + cos(acc * 3.3316);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_26(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1578;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_26(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1673;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_26(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8240);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.0722 + 0.7298;
    acc = acc + fres * (dist_26(n, h, rough + w * 0.01) * geo_26(nv, nl, rough)) / (4.0 * nv * nl + 0.0244);
    acc = acc + albedo * nl * 0.2447 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.5334 + sin(acc * 4.5930);
  } else {
    acc = acc.zyx * 0.5924 + cos(acc * 3.1839);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_27(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0925;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_27(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1579;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_27(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7240);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.6109 + 0.4954;
    acc = acc + fres * (dist_27(n, h, rough + w * 0.01) * geo_27(nv, nl, rough)) / (4.0 * nv * nl + 0.0271);
    acc = acc + albedo * nl * 0.2170 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0917 + sin(acc * 4.9861);
  } else {
    acc = acc.zyx * 1.1493 + cos(acc * 3.5468);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_28(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0763;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_28(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1255;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_28(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9869);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.2773 + 0.2664;
    acc = acc + fres * (dist_28(n, h, rough + w * 0.01) * geo_28(nv, nl, rough)) / (4.0 * nv * nl + 0.0297);
    acc = acc + albedo * nl * 0.2494 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.6452 + sin(acc * 2.3617);
  } else {
    acc = acc.zyx * 0.8900 + cos(acc * 3.1097);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_29(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0824;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_29(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1431;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_29(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2093);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.7696 + 0.5891;
    acc = acc + fres * (dist_29(n, h, rough + w * 0.01) * geo_29(nv, nl, rough)) / (4.0 * nv * nl + 0.0119);
    acc = acc + albedo * nl * 0.1889 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.8844 + sin(acc * 2.1163);
  } else {
    acc = acc.zyx * 0.7536 + cos(acc * 1.9779);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_30(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1444;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_30(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1479;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_30(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9467);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.8053 + 0.6642;
    acc = acc + fres * (dist_30(n, h, rough + w * 0.01) * geo_30(nv, nl, rough)) / (4.0 * nv * nl + 0.0196);
    acc = acc + albedo * nl * 0.1431 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.1001 + sin(acc * 2.8752);
  } else {
    acc = acc.zyx * 0.7688 + cos(acc * 3.6313);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_31(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0365;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_31(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1264;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_31(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5911);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.9205 + 0.5328;
    acc = acc + fres * (dist_31(n, h, rough + w * 0.01) * geo_31(nv, nl, rough)) / (4.0 * nv * nl + 0.0148);
    acc = acc + albedo * nl * 0.0321 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0392 + sin(acc * 3.2333);
  } else {
    acc = acc.zyx * 1.1867 + cos(acc * 1.2023);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_32(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1579;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_32(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1482;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_32(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7383);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.6142 + 0.0593;
    acc = acc + fres * (dist_32(n, h, rough + w * 0.01) * geo_32(nv, nl, rough)) / (4.0 * nv * nl + 0.0287);
    acc = acc + albedo * nl * 0.2901 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.6849 + sin(acc * 1.5605);
  } else {
    acc = acc.zyx * 0.8956 + cos(acc * 2.4009);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_33(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0924;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_33(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1385;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_33(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8387);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.6050 + 0.2195;
    acc = acc + fres * (dist_33(n, h, rough + w * 0.01) * geo_33(nv, nl, rough)) / (4.0 * nv * nl + 0.0295);
    acc = acc + albedo * nl * 0.1783 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.9061 + sin(acc * 3.9890);
  } else {
    acc = acc.zyx * 1.3557 + cos(acc * 2.8644);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_34(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1660;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_34(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1478;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_34(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2265);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.5421 + 0.7653;
    acc = acc + fres * (dist_34(n, h, rough + w * 0.01) * geo_34(nv, nl, rough)) / (4.0 * nv * nl + 0.0108);
    acc = acc + albedo * nl * 0.2148 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.1221 + sin(acc * 2.5287);
  } else {
    acc = acc.zyx * 1.3546 + cos(acc * 2.7834);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_35(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1892;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_35(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1707;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_35(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0427);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.6645 + 0.5740;
    acc = acc + fres * (dist_35(n, h, rough + w * 0.01) * geo_35(nv, nl, rough)) / (4.0 * nv * nl + 0.0300);
    acc = acc + albedo * nl * 0.0100 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.7375 + sin(acc * 4.1492);
  } else {
    acc = acc.zyx * 1.4685 + cos(acc * 1.0033);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_36(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1154;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_36(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1277;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_36(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6284);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.1166 + 0.7403;
    acc = acc + fres * (dist_36(n, h, rough + w * 0.01) * geo_36(nv, nl, rough)) / (4.0 * nv * nl + 0.0254);
    acc = acc + albedo * nl * 0.2042 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.3654 + sin(acc * 2.7354);
  } else {
    acc = acc.zyx * 0.8062 + cos(acc * 2.3417);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_37(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1010;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_37(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1551;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_37(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7640);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.5739 + 0.5364;
    acc = acc + fres * (dist_37(n, h, rough + w * 0.01) * geo_37(nv, nl, rough)) / (4.0 * nv * nl + 0.0125);
    acc = acc + albedo * nl * 0.0291 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.9542 + sin(acc * 3.1302);
  } else {
    acc = acc.zyx * 1.2957 + cos(acc * 1.8792);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_38(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0509;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_38(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1345;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_38(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7185);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.7818 + 0.9223;
    acc = acc + fres * (dist_38(n, h, rough + w * 0.01) * geo_38(nv, nl, rough)) / (4.0 * nv * nl + 0.0241);
    acc = acc + albedo * nl * 0.2989 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.2822 + sin(acc * 2.9516);
  } else {
    acc = acc.zyx * 1.4985 + cos(acc * 2.2200);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_39(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1784;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_39(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1600;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_39(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8499);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.7718 + 0.5445;
    acc = acc + fres * (dist_39(n, h, rough + w * 0.01) * geo_39(nv, nl, rough)) / (4.0 * nv * nl + 0.0231);
    acc = acc + albedo * nl * 0.1050 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.3484 + sin(acc * 1.7585);
  } else {
    acc = acc.zyx * 0.8245 + cos(acc * 2.9030);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_40(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0635;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_40(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1482;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_40(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2501);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.3846 + 0.2543;
    acc = acc + fres * (dist_40(n, h, rough + w * 0.01) * geo_40(nv, nl, rough)) / (4.0 * nv * nl + 0.0293);
    acc = acc + albedo * nl * 0.2236 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.8132 + sin(acc * 4.7748);
  } else {
    acc = acc.zyx * 0.9853 + cos(acc * 3.0158);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_41(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0874;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_41(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1258;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_41(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5013);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.4944 + 0.1509;
    acc = acc + fres * (dist_41(n, h, rough + w * 0.01) * geo_41(nv, nl, rough)) / (4.0 * nv * nl + 0.0204);
    acc = acc + albedo * nl * 0.0303 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.7832 + sin(acc * 2.2430);
  } else {
    acc = acc.zyx * 1.3527 + cos(acc * 2.2789);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_42(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1160;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0011);
}
fn geo_42(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1340;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_42(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9842);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.4560 + 0.9784;
    acc = acc + fres * (dist_42(n, h, rough + w * 0.01) * geo_42(nv, nl, rough)) / (4.0 * nv * nl + 0.0111);
    acc = acc + albedo * nl * 0.0906 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.6491 + sin(acc * 4.2655);
  } else {
    acc = acc.zyx * 0.9953 + cos(acc * 3.1254);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_43(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1950;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_43(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1495;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_43(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7279);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.2121 + 0.0343;
    acc = acc + fres * (dist_43(n, h, rough + w * 0.01) * geo_43(nv, nl, rough)) / (4.0 * nv * nl + 0.0201);
    acc = acc + albedo * nl * 0.2716 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.0085 + sin(acc * 2.8329);
  } else {
    acc = acc.zyx * 0.7515 + cos(acc * 1.6945);
  }
  return max(acc, vec3<f32>(0.0));
}

@fragment fn fs(v: VOut) -> @location(0) vec4<f32> {
  let n = normalize(v.n);
  let view = normalize(vec3<f32>(0.3, 0.6, 0.7));
  let l = -normalize(u.light.xyz);
  var col = v.c * 0.12;
  col = col + shade_0(n, view, l, v.c, 0.5846) * 0.0056;
  col = col + shade_1(n, view, l, v.c, 0.7623) * 0.0034;
  col = col + shade_2(n, view, l, v.c, 0.5737) * 0.0032;
  col = col + shade_3(n, view, l, v.c, 0.2617) * 0.0058;
  col = col + shade_4(n, view, l, v.c, 0.4187) * 0.0047;
  col = col + shade_5(n, view, l, v.c, 0.5177) * 0.0031;
  col = col + shade_6(n, view, l, v.c, 0.2081) * 0.0029;
  col = col + shade_7(n, view, l, v.c, 0.6093) * 0.0036;
  col = col + shade_8(n, view, l, v.c, 0.2044) * 0.0026;
  col = col + shade_9(n, view, l, v.c, 0.2836) * 0.0041;
  col = col + shade_10(n, view, l, v.c, 0.6447) * 0.0054;
  col = col + shade_11(n, view, l, v.c, 0.7928) * 0.0024;
  col = col + shade_12(n, view, l, v.c, 0.4599) * 0.0055;
  col = col + shade_13(n, view, l, v.c, 0.7279) * 0.0055;
  col = col + shade_14(n, view, l, v.c, 0.4850) * 0.0029;
  col = col + shade_15(n, view, l, v.c, 0.6618) * 0.0027;
  col = col + shade_16(n, view, l, v.c, 0.7359) * 0.0043;
  col = col + shade_17(n, view, l, v.c, 0.6894) * 0.0050;
  col = col + shade_18(n, view, l, v.c, 0.4078) * 0.0051;
  col = col + shade_19(n, view, l, v.c, 0.7296) * 0.0056;
  col = col + shade_20(n, view, l, v.c, 0.6316) * 0.0036;
  col = col + shade_21(n, view, l, v.c, 0.7229) * 0.0041;
  col = col + shade_22(n, view, l, v.c, 0.7697) * 0.0041;
  col = col + shade_23(n, view, l, v.c, 0.4674) * 0.0022;
  col = col + shade_24(n, view, l, v.c, 0.6134) * 0.0029;
  col = col + shade_25(n, view, l, v.c, 0.6284) * 0.0046;
  col = col + shade_26(n, view, l, v.c, 0.2991) * 0.0029;
  col = col + shade_27(n, view, l, v.c, 0.3671) * 0.0052;
  col = col + shade_28(n, view, l, v.c, 0.2963) * 0.0033;
  col = col + shade_29(n, view, l, v.c, 0.5522) * 0.0032;
  col = col + shade_30(n, view, l, v.c, 0.4000) * 0.0053;
  col = col + shade_31(n, view, l, v.c, 0.2009) * 0.0057;
  col = col + shade_32(n, view, l, v.c, 0.7795) * 0.0059;
  col = col + shade_33(n, view, l, v.c, 0.5471) * 0.0023;
  col = col + shade_34(n, view, l, v.c, 0.4275) * 0.0042;
  col = col + shade_35(n, view, l, v.c, 0.7806) * 0.0052;
  col = col + shade_36(n, view, l, v.c, 0.5424) * 0.0022;
  col = col + shade_37(n, view, l, v.c, 0.3373) * 0.0056;
  col = col + shade_38(n, view, l, v.c, 0.5024) * 0.0057;
  col = col + shade_39(n, view, l, v.c, 0.3302) * 0.0053;
  col = col + shade_40(n, view, l, v.c, 0.3541) * 0.0042;
  col = col + shade_41(n, view, l, v.c, 0.4478) * 0.0048;
  col = col + shade_42(n, view, l, v.c, 0.4136) * 0.0031;
  col = col + shade_43(n, view, l, v.c, 0.2156) * 0.0049;
  return vec4<f32>(col, 1.0);
}