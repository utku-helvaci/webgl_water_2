/*
 * figures.js - physics for the inflated sticker figures bobbing in the pool.
 *
 * Each figure is a rigid body that stays roughly upright like a buoy:
 *   - buoyancy comes from the sticker's real volume profile below the local
 *     water height (read back from the simulation), so it bobs on ripples
 *   - water drag, wave push and tilting with the wave slope
 *   - bounces off the floor, the walls and the other figures
 *   - squash and stretch, and every few seconds a little hop with a spin
 */

var FIGURE_GRAVITY = 4.5;
var FIGURE_SCALES = [1.0, 0.92, 1.06, 0.88];
var FIGURE_FACING = [0.1, 0.4, -0.35, -0.15];

function Figure(sticker, index) {
  this.sticker = sticker;
  this.index = index;
  this.active = false;
  var s = FIGURE_SCALES[index % FIGURE_SCALES.length];
  this.H = sticker.H * s;
  this.W = sticker.W * s;
  this.T = sticker.T * s;
  this.pos = new GL.Vector(0, 1, 0);
  this.vel = new GL.Vector();
  this.yaw = 0;
  this.yawVel = 0;
  this.tiltA = 0;      // rotation about the world x axis
  this.tiltB = 0;      // rotation about the world z axis
  this.tiltAVel = 0;
  this.tiltBVel = 0;
  this.squash = 0;
  this.squashVel = 0;
  this.timer = 2;
  this.frac = 0;       // fraction of the volume under water
  this.prevFrac = 0;
  this.waterHeight = 0;
  this.slopeX = 0;
  this.slopeZ = 0;
  this.dragged = false;
  this.dragVel = new GL.Vector();
  this.oldFootprint = null;
  this.updateFrame();
}

// Drop the figure into the pool from above
Figure.prototype.spawn = function(x, y, z) {
  this.active = true;
  this.pos = new GL.Vector(x, y, z);
  this.vel = new GL.Vector(0, 0, 0);
  this.yaw = (Math.random() * 2 - 1) * 0.6 + (this.index % 2 ? Math.PI * 0.15 : -Math.PI * 0.1);
  this.yawVel = (Math.random() * 2 - 1) * 1.5;
  this.tiltA = this.tiltB = this.tiltAVel = this.tiltBVel = 0;
  this.squash = this.squashVel = 0;
  this.timer = 2.5 + Math.random() * 3;
  this.frac = this.prevFrac = 0;
  this.updateFrame();
};

Figure.prototype.updateFrame = function() {
  var cy = Math.cos(this.yaw), sy = Math.sin(this.yaw);
  var ca = Math.cos(this.tiltA), sa = Math.sin(this.tiltA);
  var cb = Math.cos(this.tiltB), sb = Math.sin(this.tiltB);
  function rotate(v) {
    // Rz(tiltB) * Rx(tiltA) * v
    var x = v[0], y = v[1] * ca - v[2] * sa, z = v[1] * sa + v[2] * ca;
    return [x * cb - y * sb, x * sb + y * cb, z];
  }
  this.ax = rotate([cy, 0, -sy]);
  this.ay = rotate([0, 1, 0]);
  this.az = rotate([sy, 0, cy]);
  var s = this.squash;
  this.size = [this.W * (1 + 0.5 * s), this.H * (1 - s), this.T * (1 + 0.5 * s)];
  this.center = [this.pos.x, this.pos.y, this.pos.z];
};

// The ellipsoid used to push water around (slightly fattened, since the figure is thin)
Figure.prototype.footprint = function() {
  if (!this.active) return null;
  return {
    center: this.center.slice(),
    ax: this.ax.slice(), ay: this.ay.slice(), az: this.az.slice(),
    size: [this.size[0] * 0.85, this.size[1], Math.max(this.size[2] * 1.3, 0.1)]
  };
};

// Where to read the water height: the centre and four points around it
Figure.prototype.probePoints = function() {
  var d = 0.12, x = this.pos.x, z = this.pos.z;
  return [[x, z], [x + d, z], [x - d, z], [x, z + d], [x, z - d]];
};

Figure.prototype.setProbes = function(h) {
  var d = 0.12;
  this.waterHeight = h[0];
  this.slopeX = (h[1] - h[2]) / (2 * d);
  this.slopeZ = (h[3] - h[4]) / (2 * d);
};

Figure.prototype.extents = function() {
  var ax = this.ax, ay = this.ay, az = this.az;
  return {
    x: Math.abs(ax[0]) * this.W + Math.abs(ay[0]) * this.H + Math.abs(az[0]) * this.T,
    z: Math.abs(ax[2]) * this.W + Math.abs(ay[2]) * this.H + Math.abs(az[2]) * this.T
  };
};

Figure.prototype.jump = function() {
  var v = this.vel;
  v.y = 2.1 + Math.random() * 1.0;
  var tx = (Math.random() * 2 - 1) * 0.5, tz = (Math.random() * 2 - 1) * 0.5;
  v.x += (tx - this.pos.x) * 0.55;
  v.z += (tz - this.pos.z) * 0.55;
  this.yawVel += (Math.random() < 0.5 ? -1 : 1) * (2.5 + Math.random() * 6.5);
  this.tiltAVel += (Math.random() - 0.5) * 2.5;
  this.tiltBVel += (Math.random() - 0.5) * 2.5;
  this.squashVel -= 2.5;
  this.timer = 1.4 + Math.random() * 3.4;
};

Figure.prototype.step = function(dt, env) {
  if (!this.active) return;
  var st = this.sticker, v = this.vel;
  var cosTilt = Math.max(0.3, Math.cos(this.tiltA) * Math.cos(this.tiltB));
  var f = st.submergedFraction((this.waterHeight - this.pos.y) / (this.H * cosTilt));
  this.frac = f;

  if (this.dragged) {
    // held by the mouse: straighten up and keep still
    var k = 1 - Math.exp(-6 * dt);
    this.tiltA -= this.tiltA * k;
    this.tiltB -= this.tiltB * k;
    this.tiltAVel = this.tiltBVel = 0;
    this.yawVel *= Math.exp(-2 * dt);
    this.yaw += this.yawVel * dt;
    this.squash -= this.squash * k;
    this.squashVel = 0;
    this.prevFrac = f;
    this.updateFrame();
    return;
  }

  if (env.gravity) {
    // gravity and buoyancy
    v.y += FIGURE_GRAVITY * (st.buoyancy * f - 1) * dt;
    // water drag: linear plus quadratic, scaled by how much is submerged
    var damp = Math.exp(-2.6 * f * dt);
    v.x *= damp; v.y *= damp; v.z *= damp;
    var speed = v.length();
    if (speed > 1e-6) {
      var loss = Math.min(speed, f * dt * speed * speed * 1.2) / speed;
      v.x -= v.x * loss; v.y -= v.y * loss; v.z -= v.z * loss;
    }
    // waves push the figure along their slope
    v.x -= this.slopeX * 6 * f * dt;
    v.z -= this.slopeZ * 6 * f * dt;
  } else {
    var calm = Math.exp(-2 * dt);
    v.x *= calm; v.y *= calm; v.z *= calm;
  }

  this.pos.x += v.x * dt;
  this.pos.y += v.y * dt;
  this.pos.z += v.z * dt;

  // bounce off the bottom of the pool
  var bottom = this.pos.y - this.H * cosTilt;
  if (bottom < -1) {
    this.pos.y += -1 - bottom;
    if (v.y < 0) {
      this.squashVel += Math.min(3, -v.y * 0.8);
      v.y = -v.y * 0.45;
    }
    v.x *= 0.97;
    v.z *= 0.97;
  }

  // bounce off the walls
  var e = this.extents();
  if (this.pos.x + e.x > 1) { this.pos.x = 1 - e.x; if (v.x > 0) { v.x *= -0.5; this.yawVel += v.z * 3; } }
  if (this.pos.x - e.x < -1) { this.pos.x = e.x - 1; if (v.x < 0) { v.x *= -0.5; this.yawVel -= v.z * 3; } }
  if (this.pos.z + e.z > 1) { this.pos.z = 1 - e.z; if (v.z > 0) { v.z *= -0.5; this.yawVel -= v.x * 3; } }
  if (this.pos.z - e.z < -1) { this.pos.z = e.z - 1; if (v.z < 0) { v.z *= -0.5; this.yawVel += v.x * 3; } }
  if (this.pos.y > 8) { this.pos.y = 8; v.y = Math.min(v.y, 0); }

  // stay upright like a buoy, leaning with the waves and with the motion through the water
  var inWater = f > 0.02;
  var stiffness = inWater ? 28 : 3, damping = inWater ? 3.5 : 0.6;
  var targetA = clamp(-1.6 * this.slopeZ + v.z * 0.18 * f, -0.5, 0.5);
  var targetB = clamp(1.6 * this.slopeX - v.x * 0.18 * f, -0.5, 0.5);
  this.tiltAVel += (stiffness * (targetA - this.tiltA) - damping * this.tiltAVel) * dt;
  this.tiltBVel += (stiffness * (targetB - this.tiltB) - damping * this.tiltBVel) * dt;
  this.tiltA += this.tiltAVel * dt;
  this.tiltB += this.tiltBVel * dt;
  // while floating, slowly turn to face the camera (each with its own little offset)
  if (inWater && env.eye) {
    var target = Math.atan2(env.eye.x - this.pos.x, env.eye.z - this.pos.z) + FIGURE_FACING[this.index % FIGURE_FACING.length];
    var diff = target - this.yaw;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    this.yawVel += diff * 3 * dt;
  }
  this.yawVel *= Math.exp(-(inWater ? 1.8 : 0.12) * dt);
  this.yaw += this.yawVel * dt;

  // squash and stretch: stretch while flying fast, wobble after impacts
  var stretch = env.gravity ? clamp(-Math.abs(v.y) * 0.03, -0.12, 0) * (1 - f) : 0;
  this.squashVel += (160 * (stretch - this.squash) - 9 * this.squashVel) * dt;
  this.squash = clamp(this.squash + this.squashVel * dt, -0.25, 0.3);

  // hitting the water hard makes a splash
  if (this.prevFrac < 0.04 && f >= 0.04 && v.y < -0.6) {
    this.squashVel += Math.min(4, -v.y * 1.1);
    if (env.splash) env.splash(this, -v.y);
  }
  this.prevFrac = f;

  // every now and then, hop
  if (env.autoBounce && env.gravity && f > 0.06 && f < 0.97 && Math.abs(v.y) < 0.7 && bottom > -0.98) {
    this.timer -= dt;
    if (this.timer <= 0) this.jump();
  }

  this.updateFrame();
};

// Simple circle-vs-circle collisions in the horizontal plane
function collideFigures(figures) {
  for (var i = 0; i < figures.length; i++) {
    for (var j = i + 1; j < figures.length; j++) {
      var a = figures[i], b = figures[j];
      if (!a.active || !b.active) continue;
      if (Math.abs(a.pos.y - b.pos.y) > (a.H + b.H) * 0.9) continue;
      var dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z;
      var d = Math.sqrt(dx * dx + dz * dz);
      var r = 0.62 * (a.W + b.W) + 0.4 * (a.T + b.T);
      if (d >= r || d < 1e-6) continue;
      var nx = dx / d, nz = dz / d;
      var wa = a.dragged ? 0 : (b.dragged ? 1 : 0.5), wb = b.dragged ? 0 : (a.dragged ? 1 : 0.5);
      var push = r - d;
      a.pos.x -= nx * push * wa; a.pos.z -= nz * push * wa;
      b.pos.x += nx * push * wb; b.pos.z += nz * push * wb;
      var rel = (b.vel.x - a.vel.x) * nx + (b.vel.z - a.vel.z) * nz;
      if (rel < 0) {
        var impulse = -1.4 * rel * 0.5;
        if (!a.dragged) { a.vel.x -= nx * impulse; a.vel.z -= nz * impulse; a.yawVel += impulse * 4; }
        if (!b.dragged) { b.vel.x += nx * impulse; b.vel.z += nz * impulse; b.yawVel -= impulse * 4; }
      }
      a.updateFrame();
      b.updateFrame();
    }
  }
}

// Ray against all figures (for picking). Returns { index, t } or null.
function pickFigure(figures, origin, ray) {
  var best = null;
  for (var i = 0; i < figures.length; i++) {
    var f = figures[i];
    if (!f.active) continue;
    var o = origin.subtract(new GL.Vector(f.center[0], f.center[1], f.center[2]));
    var ax = GL.Vector.fromArray(f.ax), ay = GL.Vector.fromArray(f.ay), az = GL.Vector.fromArray(f.az);
    var lo = new GL.Vector(o.dot(ax) / f.size[0], o.dot(ay) / f.size[1], o.dot(az) / f.size[2]);
    var ld = new GL.Vector(ray.dot(ax) / f.size[0], ray.dot(ay) / f.size[1], ray.dot(az) / f.size[2]);
    var t = f.sticker.raycast(lo, ld);
    if (t !== null && (!best || t < best.t)) best = { index: i, t: t };
  }
  return best;
}

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}
