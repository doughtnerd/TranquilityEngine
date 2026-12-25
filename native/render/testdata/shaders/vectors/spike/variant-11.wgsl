struct U { mvp: mat4x4<f32>, light: vec4<f32> };
@group(0) @binding(0) var<uniform> u: U;
struct VIn {
  @location(0) pos: vec3<f32>, @location(1) nrm: vec3<f32>,
  @location(2) off: vec4<f32>, @location(3) col: vec4<f32>,
};
struct VOut { @builtin(position) p: vec4<f32>, @location(0) n: vec3<f32>, @location(1) c: vec3<f32> };
const SEED: f32 = 284.0000;
@vertex fn vs(i: VIn) -> VOut {
  var o: VOut;
  o.p = u.mvp * vec4<f32>(i.pos * i.off.w + i.off.xyz, 1.0);
  o.n = i.nrm; o.c = i.col.rgb;
  return o;
}

fn dist_0(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1043;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_0(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1700;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_0(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7635);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.9131 + 0.4346;
    acc = acc + fres * (dist_0(n, h, rough + w * 0.01) * geo_0(nv, nl, rough)) / (4.0 * nv * nl + 0.0187);
    acc = acc + albedo * nl * 0.2908 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.2365 + sin(acc * 4.0374);
  } else {
    acc = acc.zyx * 0.8229 + cos(acc * 2.5446);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_1(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0934;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_1(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1694;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_1(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3777);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.8490 + 0.4736;
    acc = acc + fres * (dist_1(n, h, rough + w * 0.01) * geo_1(nv, nl, rough)) / (4.0 * nv * nl + 0.0295);
    acc = acc + albedo * nl * 0.1082 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.6283 + sin(acc * 4.1591);
  } else {
    acc = acc.zyx * 0.8218 + cos(acc * 1.2207);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_2(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0565;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_2(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1638;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_2(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3817);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.6522 + 0.1435;
    acc = acc + fres * (dist_2(n, h, rough + w * 0.01) * geo_2(nv, nl, rough)) / (4.0 * nv * nl + 0.0108);
    acc = acc + albedo * nl * 0.1463 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.0580 + sin(acc * 2.5039);
  } else {
    acc = acc.zyx * 0.8985 + cos(acc * 2.0811);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_3(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1745;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0011);
}
fn geo_3(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1621;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_3(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3002);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.1625 + 0.3327;
    acc = acc + fres * (dist_3(n, h, rough + w * 0.01) * geo_3(nv, nl, rough)) / (4.0 * nv * nl + 0.0275);
    acc = acc + albedo * nl * 0.2578 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.6700 + sin(acc * 4.2333);
  } else {
    acc = acc.zyx * 0.7875 + cos(acc * 2.8346);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_4(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1110;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_4(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1575;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_4(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8308);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.2029 + 0.4355;
    acc = acc + fres * (dist_4(n, h, rough + w * 0.01) * geo_4(nv, nl, rough)) / (4.0 * nv * nl + 0.0207);
    acc = acc + albedo * nl * 0.1342 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.1687 + sin(acc * 2.2072);
  } else {
    acc = acc.zyx * 0.6938 + cos(acc * 2.9380);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_5(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1391;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0011);
}
fn geo_5(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1735;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_5(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4046);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.0144 + 0.2909;
    acc = acc + fres * (dist_5(n, h, rough + w * 0.01) * geo_5(nv, nl, rough)) / (4.0 * nv * nl + 0.0168);
    acc = acc + albedo * nl * 0.1265 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.3593 + sin(acc * 3.8954);
  } else {
    acc = acc.zyx * 1.2279 + cos(acc * 1.0276);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_6(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1463;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_6(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1673;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_6(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.9632);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.0761 + 0.8817;
    acc = acc + fres * (dist_6(n, h, rough + w * 0.01) * geo_6(nv, nl, rough)) / (4.0 * nv * nl + 0.0101);
    acc = acc + albedo * nl * 0.1480 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.4317 + sin(acc * 4.7610);
  } else {
    acc = acc.zyx * 1.4594 + cos(acc * 2.9766);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_7(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1057;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_7(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1653;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_7(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5774);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.2798 + 0.6533;
    acc = acc + fres * (dist_7(n, h, rough + w * 0.01) * geo_7(nv, nl, rough)) / (4.0 * nv * nl + 0.0168);
    acc = acc + albedo * nl * 0.0383 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.0714 + sin(acc * 3.8764);
  } else {
    acc = acc.zyx * 1.4291 + cos(acc * 1.0953);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_8(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1058;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0011);
}
fn geo_8(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1715;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_8(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5226);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.3952 + 0.1144;
    acc = acc + fres * (dist_8(n, h, rough + w * 0.01) * geo_8(nv, nl, rough)) / (4.0 * nv * nl + 0.0175);
    acc = acc + albedo * nl * 0.0259 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.2207 + sin(acc * 4.4518);
  } else {
    acc = acc.zyx * 0.5008 + cos(acc * 3.6369);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_9(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0759;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_9(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1510;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_9(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4710);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.1489 + 0.4908;
    acc = acc + fres * (dist_9(n, h, rough + w * 0.01) * geo_9(nv, nl, rough)) / (4.0 * nv * nl + 0.0217);
    acc = acc + albedo * nl * 0.2274 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.6580 + sin(acc * 1.3933);
  } else {
    acc = acc.zyx * 1.0786 + cos(acc * 2.8252);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_10(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0687;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_10(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1398;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_10(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5790);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.9314 + 0.9448;
    acc = acc + fres * (dist_10(n, h, rough + w * 0.01) * geo_10(nv, nl, rough)) / (4.0 * nv * nl + 0.0124);
    acc = acc + albedo * nl * 0.1851 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.0032 + sin(acc * 3.7314);
  } else {
    acc = acc.zyx * 0.7494 + cos(acc * 1.8867);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_11(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1946;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_11(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1397;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_11(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8850);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.2153 + 0.3587;
    acc = acc + fres * (dist_11(n, h, rough + w * 0.01) * geo_11(nv, nl, rough)) / (4.0 * nv * nl + 0.0148);
    acc = acc + albedo * nl * 0.1669 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7538 + sin(acc * 2.7130);
  } else {
    acc = acc.zyx * 1.2866 + cos(acc * 2.2324);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_12(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1383;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_12(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1565;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_12(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4652);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.1546 + 0.7035;
    acc = acc + fres * (dist_12(n, h, rough + w * 0.01) * geo_12(nv, nl, rough)) / (4.0 * nv * nl + 0.0191);
    acc = acc + albedo * nl * 0.1250 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.2171 + sin(acc * 2.7135);
  } else {
    acc = acc.zyx * 0.5698 + cos(acc * 3.2747);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_13(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0178;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_13(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1388;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_13(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6486);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.4133 + 0.1721;
    acc = acc + fres * (dist_13(n, h, rough + w * 0.01) * geo_13(nv, nl, rough)) / (4.0 * nv * nl + 0.0201);
    acc = acc + albedo * nl * 0.0429 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.1220 + sin(acc * 2.3749);
  } else {
    acc = acc.zyx * 1.1420 + cos(acc * 3.2956);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_14(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1190;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_14(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1496;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_14(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0119);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.4795 + 0.8378;
    acc = acc + fres * (dist_14(n, h, rough + w * 0.01) * geo_14(nv, nl, rough)) / (4.0 * nv * nl + 0.0225);
    acc = acc + albedo * nl * 0.1580 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.1042 + sin(acc * 3.9006);
  } else {
    acc = acc.zyx * 1.3757 + cos(acc * 3.7018);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_15(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0284;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_15(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1700;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_15(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4046);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.7521 + 0.3859;
    acc = acc + fres * (dist_15(n, h, rough + w * 0.01) * geo_15(nv, nl, rough)) / (4.0 * nv * nl + 0.0221);
    acc = acc + albedo * nl * 0.0633 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.6428 + sin(acc * 4.1350);
  } else {
    acc = acc.zyx * 0.8204 + cos(acc * 2.0782);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_16(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1898;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_16(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1526;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_16(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8066);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.0160 + 0.3293;
    acc = acc + fres * (dist_16(n, h, rough + w * 0.01) * geo_16(nv, nl, rough)) / (4.0 * nv * nl + 0.0219);
    acc = acc + albedo * nl * 0.1133 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.5022 + sin(acc * 4.9976);
  } else {
    acc = acc.zyx * 1.2574 + cos(acc * 3.9004);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_17(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0834;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_17(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1536;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_17(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8783);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.0313 + 0.0916;
    acc = acc + fres * (dist_17(n, h, rough + w * 0.01) * geo_17(nv, nl, rough)) / (4.0 * nv * nl + 0.0296);
    acc = acc + albedo * nl * 0.2447 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.9990 + sin(acc * 1.7849);
  } else {
    acc = acc.zyx * 0.6029 + cos(acc * 3.3660);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_18(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1850;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_18(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1703;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_18(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1454);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.5933 + 0.5653;
    acc = acc + fres * (dist_18(n, h, rough + w * 0.01) * geo_18(nv, nl, rough)) / (4.0 * nv * nl + 0.0114);
    acc = acc + albedo * nl * 0.1859 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.6038 + sin(acc * 1.8883);
  } else {
    acc = acc.zyx * 1.2099 + cos(acc * 1.5271);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_19(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0715;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0003);
}
fn geo_19(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1406;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_19(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3273);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.1355 + 0.0534;
    acc = acc + fres * (dist_19(n, h, rough + w * 0.01) * geo_19(nv, nl, rough)) / (4.0 * nv * nl + 0.0189);
    acc = acc + albedo * nl * 0.1471 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.6961 + sin(acc * 2.0579);
  } else {
    acc = acc.zyx * 0.6373 + cos(acc * 2.5743);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_20(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0669;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_20(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1252;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_20(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4653);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.7648 + 0.4556;
    acc = acc + fres * (dist_20(n, h, rough + w * 0.01) * geo_20(nv, nl, rough)) / (4.0 * nv * nl + 0.0276);
    acc = acc + albedo * nl * 0.0358 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.1532 + sin(acc * 2.1818);
  } else {
    acc = acc.zyx * 1.1575 + cos(acc * 1.3410);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_21(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1558;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_21(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1351;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_21(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3886);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.9751 + 0.9318;
    acc = acc + fres * (dist_21(n, h, rough + w * 0.01) * geo_21(nv, nl, rough)) / (4.0 * nv * nl + 0.0267);
    acc = acc + albedo * nl * 0.0106 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7096 + sin(acc * 1.0755);
  } else {
    acc = acc.zyx * 1.0321 + cos(acc * 2.5156);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_22(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0510;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_22(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1746;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_22(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5343);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.8583 + 0.3981;
    acc = acc + fres * (dist_22(n, h, rough + w * 0.01) * geo_22(nv, nl, rough)) / (4.0 * nv * nl + 0.0237);
    acc = acc + albedo * nl * 0.2930 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.9809 + sin(acc * 1.0795);
  } else {
    acc = acc.zyx * 0.8859 + cos(acc * 3.9511);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_23(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1195;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_23(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1358;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_23(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4514);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.3197 + 0.3319;
    acc = acc + fres * (dist_23(n, h, rough + w * 0.01) * geo_23(nv, nl, rough)) / (4.0 * nv * nl + 0.0189);
    acc = acc + albedo * nl * 0.1401 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.1364 + sin(acc * 2.7637);
  } else {
    acc = acc.zyx * 1.3462 + cos(acc * 1.9206);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_24(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1821;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_24(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1414;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_24(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5017);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.4205 + 0.5110;
    acc = acc + fres * (dist_24(n, h, rough + w * 0.01) * geo_24(nv, nl, rough)) / (4.0 * nv * nl + 0.0189);
    acc = acc + albedo * nl * 0.2562 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.6244 + sin(acc * 4.9410);
  } else {
    acc = acc.zyx * 1.0487 + cos(acc * 2.8561);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_25(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1225;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_25(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1623;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_25(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6070);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.8353 + 0.8194;
    acc = acc + fres * (dist_25(n, h, rough + w * 0.01) * geo_25(nv, nl, rough)) / (4.0 * nv * nl + 0.0136);
    acc = acc + albedo * nl * 0.1573 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.9844 + sin(acc * 1.3267);
  } else {
    acc = acc.zyx * 0.9707 + cos(acc * 1.4693);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_26(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1164;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0001);
}
fn geo_26(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1681;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_26(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1487);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.9562 + 0.7738;
    acc = acc + fres * (dist_26(n, h, rough + w * 0.01) * geo_26(nv, nl, rough)) / (4.0 * nv * nl + 0.0205);
    acc = acc + albedo * nl * 0.0526 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.2911 + sin(acc * 1.7902);
  } else {
    acc = acc.zyx * 1.0648 + cos(acc * 1.9486);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_27(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0529;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_27(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1725;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_27(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.6191);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.4595 + 0.0931;
    acc = acc + fres * (dist_27(n, h, rough + w * 0.01) * geo_27(nv, nl, rough)) / (4.0 * nv * nl + 0.0127);
    acc = acc + albedo * nl * 0.1242 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.6689 + sin(acc * 1.7027);
  } else {
    acc = acc.zyx * 1.4869 + cos(acc * 1.8082);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_28(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1488;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_28(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1662;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_28(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3040);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.0913 + 0.8491;
    acc = acc + fres * (dist_28(n, h, rough + w * 0.01) * geo_28(nv, nl, rough)) / (4.0 * nv * nl + 0.0278);
    acc = acc + albedo * nl * 0.2029 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.6483 + sin(acc * 2.1336);
  } else {
    acc = acc.zyx * 1.1003 + cos(acc * 1.9970);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_29(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1413;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0001);
}
fn geo_29(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1481;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_29(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7016);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.3914 + 0.1510;
    acc = acc + fres * (dist_29(n, h, rough + w * 0.01) * geo_29(nv, nl, rough)) / (4.0 * nv * nl + 0.0132);
    acc = acc + albedo * nl * 0.2367 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.3395 + sin(acc * 2.5467);
  } else {
    acc = acc.zyx * 0.5606 + cos(acc * 3.5524);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_30(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1194;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_30(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1500;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_30(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0899);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.2828 + 0.4011;
    acc = acc + fres * (dist_30(n, h, rough + w * 0.01) * geo_30(nv, nl, rough)) / (4.0 * nv * nl + 0.0207);
    acc = acc + albedo * nl * 0.0023 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.8629 + sin(acc * 4.5587);
  } else {
    acc = acc.zyx * 0.7248 + cos(acc * 2.3340);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_31(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1634;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0001);
}
fn geo_31(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1340;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_31(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2739);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.4557 + 0.5011;
    acc = acc + fres * (dist_31(n, h, rough + w * 0.01) * geo_31(nv, nl, rough)) / (4.0 * nv * nl + 0.0174);
    acc = acc + albedo * nl * 0.0464 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.0242 + sin(acc * 4.6320);
  } else {
    acc = acc.zyx * 0.6062 + cos(acc * 2.8435);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_32(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0426;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_32(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1388;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_32(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.1233);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.6069 + 0.4252;
    acc = acc + fres * (dist_32(n, h, rough + w * 0.01) * geo_32(nv, nl, rough)) / (4.0 * nv * nl + 0.0293);
    acc = acc + albedo * nl * 0.0218 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7272 + sin(acc * 1.0317);
  } else {
    acc = acc.zyx * 1.1321 + cos(acc * 2.5358);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_33(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1557;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0008);
}
fn geo_33(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1569;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_33(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3384);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.3241 + 0.1554;
    acc = acc + fres * (dist_33(n, h, rough + w * 0.01) * geo_33(nv, nl, rough)) / (4.0 * nv * nl + 0.0235);
    acc = acc + albedo * nl * 0.2944 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.0404 + sin(acc * 1.0177);
  } else {
    acc = acc.zyx * 1.2074 + cos(acc * 2.5447);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_34(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1384;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_34(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1720;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_34(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4544);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.0730 + 0.5489;
    acc = acc + fres * (dist_34(n, h, rough + w * 0.01) * geo_34(nv, nl, rough)) / (4.0 * nv * nl + 0.0260);
    acc = acc + albedo * nl * 0.0493 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.3483 + sin(acc * 2.9539);
  } else {
    acc = acc.zyx * 1.0388 + cos(acc * 1.4888);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_35(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1684;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_35(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1655;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_35(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.2127);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.9051 + 0.4342;
    acc = acc + fres * (dist_35(n, h, rough + w * 0.01) * geo_35(nv, nl, rough)) / (4.0 * nv * nl + 0.0178);
    acc = acc + albedo * nl * 0.1061 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.4467 + sin(acc * 1.6333);
  } else {
    acc = acc.zyx * 1.1111 + cos(acc * 1.5617);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_36(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1626;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0006);
}
fn geo_36(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1304;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_36(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5474);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.8806 + 0.3143;
    acc = acc + fres * (dist_36(n, h, rough + w * 0.01) * geo_36(nv, nl, rough)) / (4.0 * nv * nl + 0.0156);
    acc = acc + albedo * nl * 0.1430 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7061 + sin(acc * 3.3862);
  } else {
    acc = acc.zyx * 1.1117 + cos(acc * 3.1972);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_37(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0879;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0007);
}
fn geo_37(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1399;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_37(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.5116);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.2776 + 0.5886;
    acc = acc + fres * (dist_37(n, h, rough + w * 0.01) * geo_37(nv, nl, rough)) / (4.0 * nv * nl + 0.0204);
    acc = acc + albedo * nl * 0.2502 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.7047 + sin(acc * 2.9002);
  } else {
    acc = acc.zyx * 0.9322 + cos(acc * 1.8831);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_38(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1810;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0009);
}
fn geo_38(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1271;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_38(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.0096);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.5461 + 0.1773;
    acc = acc + fres * (dist_38(n, h, rough + w * 0.01) * geo_38(nv, nl, rough)) / (4.0 * nv * nl + 0.0246);
    acc = acc + albedo * nl * 0.2340 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.1902 + sin(acc * 1.5299);
  } else {
    acc = acc.zyx * 0.8655 + cos(acc * 1.0687);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_39(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1535;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0005);
}
fn geo_39(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1715;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_39(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4564);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.5056 + 0.0141;
    acc = acc + fres * (dist_39(n, h, rough + w * 0.01) * geo_39(nv, nl, rough)) / (4.0 * nv * nl + 0.0288);
    acc = acc + albedo * nl * 0.0970 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 1.3384 + sin(acc * 1.1042);
  } else {
    acc = acc.zyx * 1.0320 + cos(acc * 3.5530);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_40(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0234;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0002);
}
fn geo_40(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1463;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_40(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.3138);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 1; k = k + 1) {
    let w = f32(k) * 0.7773 + 0.9295;
    acc = acc + fres * (dist_40(n, h, rough + w * 0.01) * geo_40(nv, nl, rough)) / (4.0 * nv * nl + 0.0145);
    acc = acc + albedo * nl * 0.1577 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.2432 + sin(acc * 4.5804);
  } else {
    acc = acc.zyx * 1.3853 + cos(acc * 3.7853);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_41(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1382;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0004);
}
fn geo_41(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1724;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_41(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.7522);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 4; k = k + 1) {
    let w = f32(k) * 0.9832 + 0.1614;
    acc = acc + fres * (dist_41(n, h, rough + w * 0.01) * geo_41(nv, nl, rough)) / (4.0 * nv * nl + 0.0149);
    acc = acc + albedo * nl * 0.0911 * sin(w + SEED);
  }
  if (true) {
    acc = acc * 0.7153 + sin(acc * 3.9260);
  } else {
    acc = acc.zyx * 0.7980 + cos(acc * 3.3400);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_42(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.0588;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_42(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1572;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_42(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.4538);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 2; k = k + 1) {
    let w = f32(k) * 0.7489 + 0.5811;
    acc = acc + fres * (dist_42(n, h, rough + w * 0.01) * geo_42(nv, nl, rough)) / (4.0 * nv * nl + 0.0292);
    acc = acc + albedo * nl * 0.1509 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 1.4009 + sin(acc * 1.5854);
  } else {
    acc = acc.zyx * 0.5984 + cos(acc * 1.7030);
  }
  return max(acc, vec3<f32>(0.0));
}

fn dist_43(n: vec3<f32>, h: vec3<f32>, rough: f32) -> f32 {
  let a = rough * rough + 0.1854;
  let a2 = a * a;
  let nh = max(dot(n, h), 0.0);
  let d = nh * nh * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d + 0.0010);
}
fn geo_43(nv: f32, nl: f32, rough: f32) -> f32 {
  let k = (rough + 1.0) * (rough + 1.0) * 0.1441;
  let gv = nv / (nv * (1.0 - k) + k);
  let gl = nl / (nl * (1.0 - k) + k);
  return gv * gl;
}
fn shade_43(n: vec3<f32>, v: vec3<f32>, l: vec3<f32>, albedo: vec3<f32>, rough: f32) -> vec3<f32> {
  let h = normalize(v + l);
  let nl = max(dot(n, l), 0.0);
  let nv = max(dot(n, v), 0.001);
  let vh = max(dot(v, h), 0.0);
  let fres = albedo + (vec3<f32>(1.0) - albedo) * pow(1.0 - vh, 4.8424);
  var acc = vec3<f32>(0.0);
  for (var k = 0; k < 3; k = k + 1) {
    let w = f32(k) * 0.9185 + 0.4134;
    acc = acc + fres * (dist_43(n, h, rough + w * 0.01) * geo_43(nv, nl, rough)) / (4.0 * nv * nl + 0.0249);
    acc = acc + albedo * nl * 0.1400 * sin(w + SEED);
  }
  if (false) {
    acc = acc * 0.7308 + sin(acc * 1.1525);
  } else {
    acc = acc.zyx * 1.2232 + cos(acc * 2.2139);
  }
  return max(acc, vec3<f32>(0.0));
}

@fragment fn fs(v: VOut) -> @location(0) vec4<f32> {
  let n = normalize(v.n);
  let view = normalize(vec3<f32>(0.3, 0.6, 0.7));
  let l = -normalize(u.light.xyz);
  var col = v.c * 0.12;
  col = col + shade_0(n, view, l, v.c, 0.6931) * 0.0027;
  col = col + shade_1(n, view, l, v.c, 0.3830) * 0.0022;
  col = col + shade_2(n, view, l, v.c, 0.2647) * 0.0030;
  col = col + shade_3(n, view, l, v.c, 0.3355) * 0.0034;
  col = col + shade_4(n, view, l, v.c, 0.5215) * 0.0049;
  col = col + shade_5(n, view, l, v.c, 0.2218) * 0.0051;
  col = col + shade_6(n, view, l, v.c, 0.3874) * 0.0038;
  col = col + shade_7(n, view, l, v.c, 0.7380) * 0.0056;
  col = col + shade_8(n, view, l, v.c, 0.4395) * 0.0056;
  col = col + shade_9(n, view, l, v.c, 0.5963) * 0.0047;
  col = col + shade_10(n, view, l, v.c, 0.3545) * 0.0048;
  col = col + shade_11(n, view, l, v.c, 0.6571) * 0.0026;
  col = col + shade_12(n, view, l, v.c, 0.2812) * 0.0033;
  col = col + shade_13(n, view, l, v.c, 0.5408) * 0.0035;
  col = col + shade_14(n, view, l, v.c, 0.3327) * 0.0051;
  col = col + shade_15(n, view, l, v.c, 0.2669) * 0.0033;
  col = col + shade_16(n, view, l, v.c, 0.7022) * 0.0059;
  col = col + shade_17(n, view, l, v.c, 0.3397) * 0.0049;
  col = col + shade_18(n, view, l, v.c, 0.2445) * 0.0033;
  col = col + shade_19(n, view, l, v.c, 0.7420) * 0.0032;
  col = col + shade_20(n, view, l, v.c, 0.7167) * 0.0035;
  col = col + shade_21(n, view, l, v.c, 0.7798) * 0.0053;
  col = col + shade_22(n, view, l, v.c, 0.6884) * 0.0053;
  col = col + shade_23(n, view, l, v.c, 0.5249) * 0.0058;
  col = col + shade_24(n, view, l, v.c, 0.7613) * 0.0057;
  col = col + shade_25(n, view, l, v.c, 0.5060) * 0.0025;
  col = col + shade_26(n, view, l, v.c, 0.3481) * 0.0028;
  col = col + shade_27(n, view, l, v.c, 0.5231) * 0.0048;
  col = col + shade_28(n, view, l, v.c, 0.6823) * 0.0056;
  col = col + shade_29(n, view, l, v.c, 0.6661) * 0.0036;
  col = col + shade_30(n, view, l, v.c, 0.5757) * 0.0032;
  col = col + shade_31(n, view, l, v.c, 0.3807) * 0.0024;
  col = col + shade_32(n, view, l, v.c, 0.4565) * 0.0034;
  col = col + shade_33(n, view, l, v.c, 0.7756) * 0.0020;
  col = col + shade_34(n, view, l, v.c, 0.6888) * 0.0058;
  col = col + shade_35(n, view, l, v.c, 0.3110) * 0.0032;
  col = col + shade_36(n, view, l, v.c, 0.5150) * 0.0025;
  col = col + shade_37(n, view, l, v.c, 0.4612) * 0.0022;
  col = col + shade_38(n, view, l, v.c, 0.3211) * 0.0040;
  col = col + shade_39(n, view, l, v.c, 0.5246) * 0.0053;
  col = col + shade_40(n, view, l, v.c, 0.4993) * 0.0046;
  col = col + shade_41(n, view, l, v.c, 0.4511) * 0.0043;
  col = col + shade_42(n, view, l, v.c, 0.5917) * 0.0047;
  col = col + shade_43(n, view, l, v.c, 0.4146) * 0.0041;
  return vec4<f32>(col, 1.0);
}