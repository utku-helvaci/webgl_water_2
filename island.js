/*
 * island.js - the sandy island the pool is dug into.
 *
 * The pool interior is the original demo's box: x and z in [-1, 1], floor at
 * y = -1 and the rim at y = 2/12. Around it there is a ring of stone coping,
 * then gentle dunes, then a beach that slopes down into the sea at OCEAN_Y.
 * The terrain mesh continues a little below sea level so the shallow water near
 * the shore can show the sand underneath it.
 */

var POOL_RIM = 2 / 12;

function Island() {
  this.mesh = this.buildMesh();
}

// Radius of the shoreline as a function of the angle around the pool
Island.prototype.radius = function(theta) {
  return 3.6 + 0.3 * Math.sin(2 * theta + 0.6) + 0.18 * Math.sin(3 * theta + 2.1) +
    0.08 * Math.sin(5 * theta + 0.4) + 0.04 * Math.sin(9 * theta + 1.0);
};

// Approximate signed distance to the shoreline (negative on land)
Island.prototype.sdf = function(x, z) {
  return (Math.sqrt(x * x + z * z) - this.radius(Math.atan2(z, x))) * 0.92;
};

Island.prototype.height = function(x, z) {
  var dPool = Math.max(Math.abs(x), Math.abs(z)) - 1;
  var dunes = 0.035 * Math.sin(x * 1.9 + 0.4) * Math.sin(z * 1.6 - 0.3) +
    0.02 * Math.sin(x * 3.7 - z * 2.9 + 1.2) + 0.008 * Math.sin(x * 7.1 + z * 6.3) + 0.03;
  var land = POOL_RIM + dunes;
  var beach = OCEAN_Y - 0.03 - 0.4 * this.sdf(x, z);
  var ground = smoothMin(land, beach, 0.18);
  // the coping around the pool is perfectly flat and level with the rim
  return mix(POOL_RIM, ground, smoothstep(0.2, 0.5, dPool));
};

Island.prototype.normal = function(x, z) {
  var e = 0.01;
  var dx = (this.height(x + e, z) - this.height(x - e, z)) / (2 * e);
  var dz = (this.height(x, z + e) - this.height(x, z - e)) / (2 * e);
  return new GL.Vector(-dx, 1, -dz).unit();
};

Island.prototype.buildMesh = function() {
  var step = 1 / 16, extent = 5, n = Math.round(2 * extent / step);
  var mesh = new GL.Mesh({ normals: true });
  var ids = new Int32Array((n + 1) * (n + 1)).fill(-1);
  var self = this;

  function vertex(i, j) {
    var key = j * (n + 1) + i;
    if (ids[key] >= 0) return ids[key];
    var x = -extent + i * step, z = -extent + j * step;
    mesh.vertices.push([x, self.height(x, z), z]);
    mesh.normals.push(self.normal(x, z).toArray());
    return ids[key] = mesh.vertices.length - 1;
  }

  for (var j = 0; j < n; j++) {
    for (var i = 0; i < n; i++) {
      var cx = -extent + (i + 0.5) * step, cz = -extent + (j + 0.5) * step;
      if (Math.abs(cx) < 1 && Math.abs(cz) < 1) continue; // the pool opening
      if (this.sdf(cx, cz) > 0.85) continue;               // deep sea
      var a = vertex(i, j), b = vertex(i + 1, j), c = vertex(i + 1, j + 1), d = vertex(i, j + 1);
      // counter-clockwise when seen from above, so the island is culled from below
      mesh.triangles.push([a, c, b], [a, d, c]);
    }
  }
  mesh.compile();
  return mesh;
};

function smoothstep(a, b, x) {
  var t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

function mix(a, b, t) {
  return a + (b - a) * t;
}

function smoothMin(a, b, k) {
  var h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}
