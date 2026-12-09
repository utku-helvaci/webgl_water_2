/*
 * palms.js - procedural coconut palms.
 *
 * Each palm is a curved, ringed trunk (a quadratic Bezier tube), a crown of
 * fronds with a V of drooping leaflets, and a few coconuts. Every vertex also
 * carries wind data (palmA / palmB), so one vertex function animates the trees
 * the same way in the shadow-map pass, the reflection pass and the main pass.
 */

// x, z: base position; height: trunk length; lean: horizontal offset of the
// crown as a fraction of the height; leanDir: direction of the lean (radians in
// the xz-plane); frondLength: length of the longest fronds
var PALM_DEFS = [
  { x: 2.15, z: -0.6, height: 2.05, lean: 0.5, leanDir: Math.PI - 0.08, fronds: 14, frondLength: 1.0, radius: 0.07, seed: 3 },
  { x: 1.95, z: 2.1, height: 2.45, lean: 0.24, leanDir: 0.75, fronds: 13, frondLength: 1.05, radius: 0.075, seed: 11 },
  { x: -1.9, z: 1.95, height: 2.2, lean: 0.38, leanDir: -0.82, fronds: 14, frondLength: 1.0, radius: 0.07, seed: 7 },
  { x: -2.5, z: -0.45, height: 1.6, lean: 0.32, leanDir: Math.PI + 0.25, fronds: 12, frondLength: 0.9, radius: 0.065, seed: 19 },
  { x: 0.45, z: 2.6, height: 1.15, lean: 0.14, leanDir: 1.9, fronds: 11, frondLength: 0.75, radius: 0.055, seed: 29 }
];

var GROUND_COCONUTS = [[2.5, -0.2], [2.38, -1.05], [-2.15, 1.45], [-2.0, 2.35], [-2.85, -0.1]];

// Shared by every palm shader. Translates vertices: the trunk bends with
// height, fronds flutter more towards their tips, leaflet tips tremble.
var palmVertexFunctions = `
  attribute vec4 palmA; /* x: trunk weight, y: position along frond, z: position along leaflet, w: frond phase */
  attribute vec4 palmB; /* x: palm phase, y: palm height, z: kind (0 trunk, 1 leaf, 2 coconut) */
  uniform float time;
  uniform vec2 wind;
  vec3 palmDisplace(vec3 p) {
    float palmPhase = palmB.x;
    float gust = 0.65 + 0.35 * sin(time * 0.31 + palmPhase * 0.7) * sin(time * 0.13 + 1.7);
    float sway = sin(time * 0.9 + palmPhase) * 0.6 + sin(time * 1.9 + palmPhase * 1.3) * 0.25 + 0.45;
    vec3 w = vec3(wind.x, 0.0, wind.y);
    vec3 offset = w * (sway * gust * palmA.x * palmA.x * palmB.y * 0.035);
    float s = palmA.y;
    float flutter = sin(time * 2.7 + palmA.w + s * 2.2) * 0.6 + sin(time * 4.9 + palmA.w * 1.7 + s * 5.0) * 0.3;
    offset += (w * (0.6 + 0.4 * flutter) + vec3(0.0, flutter * 0.8, 0.0)) * s * s * 0.05 * gust;
    offset.y += sin(time * 11.0 + palmA.w * 3.0 + s * 17.0) * palmA.z * 0.012 * gust;
    return p + offset;
  }
`;

function PalmGrove(island, defs) {
  defs = defs || PALM_DEFS;
  var V = GL.Vector;
  var up = new V(0, 1, 0);
  var mesh = new GL.Mesh({ normals: true, coords: true, colors: true });
  mesh.addVertexBuffer('palmA', 'palmA');
  mesh.addVertexBuffer('palmB', 'palmB');
  this.mesh = mesh;

  function add(p, n, uv, color, a, b) {
    mesh.vertices.push([p.x, p.y, p.z]);
    mesh.normals.push([n.x, n.y, n.z]);
    mesh.coords.push(uv);
    mesh.colors.push([color[0], color[1], color[2], 1]);
    mesh.palmA.push(a);
    mesh.palmB.push(b);
    return mesh.vertices.length - 1;
  }

  function mixColor(a, b, t) {
    return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
  }

  function jitter(c, rand, amount) {
    var k = 1 + (rand() - 0.5) * amount;
    return [c[0] * k, c[1] * (1 + (rand() - 0.5) * amount), c[2] * k];
  }

  function sphere(center, radius, color, a, b) {
    var lat = 6, lon = 9, start = mesh.vertices.length;
    for (var i = 0; i <= lat; i++) {
      var phi = i / lat * Math.PI;
      for (var j = 0; j <= lon; j++) {
        var theta = j / lon * Math.PI * 2;
        var n = new V(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta));
        add(center.add(n.multiply(radius)), n, [j / lon, i / lat], color, a, b);
      }
    }
    for (var i = 0; i < lat; i++) {
      for (var j = 0; j < lon; j++) {
        var p = start + i * (lon + 1) + j, q = p + lon + 1;
        mesh.triangles.push([p, q, p + 1], [p + 1, q, q + 1]);
      }
    }
  }

  function trunk(d, palmPhase) {
    var dir = new V(Math.cos(d.leanDir), 0, Math.sin(d.leanDir));
    var L = d.height;
    var horiz = L * d.lean, vert = Math.sqrt(Math.max(0.1, L * L - horiz * horiz));
    var p0 = new V(d.x, island.height(d.x, d.z) - 0.06, d.z);
    var p1 = p0.add(dir.multiply(horiz * 0.62)).add(up.multiply(vert * 0.42));
    var p2 = p0.add(dir.multiply(horiz)).add(up.multiply(vert));
    function point(t) {
      return p0.multiply((1 - t) * (1 - t)).add(p1.multiply(2 * (1 - t) * t)).add(p2.multiply(t * t));
    }
    function tangent(t) {
      return p1.subtract(p0).multiply(2 * (1 - t)).add(p2.subtract(p1).multiply(2 * t)).unit();
    }
    var rings = 72, sides = 10, bands = Math.round(L * 12);
    var T = tangent(0);
    var N = T.cross(up).unit();
    var start = mesh.vertices.length, r = 0;
    for (var i = 0; i <= rings; i++) {
      var t = i / rings;
      var P = point(t);
      T = tangent(t);
      N = N.subtract(T.multiply(N.dot(T))).unit();
      var B = T.cross(N);
      var band = t * bands;
      r = d.radius * (1 - 0.38 * t) * (1 + 0.6 * Math.exp(-t * 16));
      r *= 1 + 0.07 * Math.pow(1 - (band % 1), 3);
      r *= 1 + 0.5 * smoothstep(0.93, 1.0, t);
      var color = mixColor([0.40, 0.34, 0.27], [0.58, 0.52, 0.42], t);
      color = mixColor(color, [0.40, 0.44, 0.22], smoothstep(0.92, 1.0, t));
      for (var j = 0; j <= sides; j++) {
        var angle = j / sides * Math.PI * 2;
        var n = N.multiply(Math.cos(angle)).add(B.multiply(Math.sin(angle)));
        add(P.add(n.multiply(r)), n, [j / sides, band], color, [t, 0, 0, 0], [palmPhase, L, 0, 0]);
      }
    }
    for (var i = 0; i < rings; i++) {
      for (var j = 0; j < sides; j++) {
        var a = start + i * (sides + 1) + j, c = a + sides + 1;
        mesh.triangles.push([a, a + 1, c + 1], [a, c + 1, c]);
      }
    }
    return { top: point(1), axis: tangent(1), radius: r };
  }

  function fronds(d, crown, rand, palmPhase) {
    var L = d.height;
    var base = crown.top.add(crown.axis.multiply(0.02));
    var b = [palmPhase, L, 1, 0];
    for (var k = 0; k < d.fronds; k++) {
      var age = k / (d.fronds - 1);
      var azimuth = k * 2.39996 + rand() * 0.35;
      var hdir = new V(Math.cos(azimuth), 0, Math.sin(azimuth));
      var side = hdir.cross(up).unit();
      var e0 = mix(1.15, -0.2, age) + (rand() - 0.5) * 0.25;
      var length = d.frondLength * mix(0.72, 1.0, Math.min(1, age * 2)) * (0.9 + rand() * 0.2);
      var bend = mix(0.7, 1.9, age) + rand() * 0.35;
      var phase = rand() * 6.283;

      // the rachis (midrib), bending down more and more towards the tip
      var segs = 16, pts = [], tans = [];
      var p = base, theta = e0;
      for (var s = 0; s <= segs; s++) {
        var dir = hdir.multiply(Math.cos(theta)).add(up.multiply(Math.sin(theta)));
        pts.push(p);
        tans.push(dir);
        p = p.add(dir.multiply(length / segs));
        theta = e0 - bend * Math.pow((s + 1) / segs, 1.5);
      }

      var leaf = mixColor([0.32, 0.55, 0.15], [0.21, 0.40, 0.10], age);
      if (age > 0.8 && rand() < 0.45) leaf = mixColor(leaf, [0.62, 0.55, 0.24], 0.65);
      leaf = jitter(leaf, rand, 0.16);
      var rachisColor = mixColor(leaf, [0.65, 0.62, 0.32], 0.5);

      var start = mesh.vertices.length;
      for (var s = 0; s <= segs; s++) {
        var w = mix(0.016, 0.004, s / segs) * d.frondLength;
        var nrm = side.cross(tans[s]).unit();
        add(pts[s].add(side.multiply(w)), nrm, [0, 0], rachisColor, [1, s / segs, 0, phase], b);
        add(pts[s].subtract(side.multiply(w)), nrm, [1, 0], rachisColor, [1, s / segs, 0, phase], b);
      }
      for (var s = 0; s < segs; s++) {
        var a = start + s * 2;
        mesh.triangles.push([a, a + 1, a + 3], [a, a + 3, a + 2]);
      }

      // leaflets on both sides, swept forwards and hanging down in a V
      var count = 30;
      for (var q = 0; q < count; q++) {
        var s = 0.08 + 0.9 * (q + 0.5) / count;
        var fi = s * segs, i0 = Math.min(segs - 1, Math.floor(fi)), ft = fi - i0;
        var P = pts[i0].add(pts[i0 + 1].subtract(pts[i0]).multiply(ft));
        var T = tans[i0].add(tans[i0 + 1].subtract(tans[i0]).multiply(ft)).unit();
        var Nf = side.cross(T).unit();
        var len = length * 0.46 * Math.pow(Math.sin(Math.PI * Math.min(0.97, 0.1 + s * 0.92)), 0.7) *
          (1 - 0.3 * s) * (0.85 + rand() * 0.3);
        var width = 0.03 * d.frondLength * (1 - 0.35 * s) * (0.85 + rand() * 0.3);
        for (var sg = -1; sg <= 1; sg += 2) {
          var fwd = 0.55 + rand() * 0.25;
          var droop = 0.35 + 0.45 * age + rand() * 0.15;
          var D = side.multiply(sg * Math.cos(fwd)).add(T.multiply(Math.sin(fwd)));
          D = D.multiply(Math.cos(droop)).subtract(Nf.multiply(Math.sin(droop))).unit();
          var M = P.add(D.multiply(len * 0.5)).subtract(up.multiply(len * 0.07));
          var tip = P.add(D.multiply(len)).subtract(up.multiply(len * 0.24));
          var Wd = T.subtract(D.multiply(T.dot(D))).unit();
          var n = D.cross(Wd).unit();
          if (n.y < 0) n = n.negative();
          var c = jitter(leaf, rand, 0.12);
          var tipColor = mixColor(c, [0.6, 0.62, 0.25], 0.25);
          var v0 = add(P.subtract(Wd.multiply(width * 0.2)), n, [0, 0], c, [1, s, 0, phase], b);
          var v1 = add(P.add(Wd.multiply(width * 0.2)), n, [1, 0], c, [1, s, 0, phase], b);
          var v2 = add(M.add(Wd.multiply(width * 0.5)), n, [1, 0.5], c, [1, s, 0.5, phase], b);
          var v3 = add(M.subtract(Wd.multiply(width * 0.5)), n, [0, 0.5], c, [1, s, 0.5, phase], b);
          var v4 = add(tip, n, [0.5, 1], tipColor, [1, s, 1, phase], b);
          mesh.triangles.push([v0, v1, v2], [v0, v2, v3], [v3, v2, v4]);
        }
      }
    }

    // coconuts hanging under the crown
    var nuts = 3 + Math.floor(rand() * 3);
    for (var c = 0; c < nuts; c++) {
      var angle = c / nuts * Math.PI * 2 + rand();
      var off = new V(Math.cos(angle), (rand() - 0.5) * 0.6, Math.sin(angle)).unit();
      var center = crown.top.subtract(crown.axis.multiply(0.06 + rand() * 0.04)).add(off.multiply(crown.radius + 0.04));
      var nutColor = rand() < 0.6 ? [0.36, 0.42, 0.12] : [0.42, 0.30, 0.13];
      sphere(center, 0.042 + rand() * 0.01, nutColor, [1, 0, 0, 0], [palmPhase, L, 2, 0]);
    }
  }

  for (var i = 0; i < defs.length; i++) {
    var d = defs[i];
    var rand = mulberry32(d.seed);
    var palmPhase = rand() * 6.283;
    var crown = trunk(d, palmPhase);
    fronds(d, crown, rand, palmPhase);
  }

  // a few fallen coconuts in the sand
  var rand = mulberry32(99);
  for (var i = 0; i < GROUND_COCONUTS.length; i++) {
    var x = GROUND_COCONUTS[i][0], z = GROUND_COCONUTS[i][1], r = 0.048;
    var color = rand() < 0.5 ? [0.40, 0.29, 0.13] : [0.34, 0.38, 0.13];
    sphere(new V(x, island.height(x, z) + r * 0.65, z), r, color, [0, 0, 0, 0], [0, 0, 2, 0]);
  }

  if (mesh.vertices.length > 65535) throw new Error('Too many palm vertices for one mesh');
  mesh.compile();
}

function mulberry32(a) {
  return function() {
    a |= 0;
    a = a + 0x6D2B79F5 | 0;
    var t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
