/*
 * WebGL Water
 * http://madebyevan.com/webgl-water/
 *
 * Copyright 2011 Evan Wallace
 * Released under the MIT license
 *
 * Palm pool remix: the sphere displacement is replaced by one for the sticker
 * figures, and a tiny probe pass reads wave heights back for their physics.
 */

var PROBES_PER_FIGURE = 5;

// The data in the texture is (position.y, velocity.y, normal.x, normal.z)
function Water() {
  var vertexShader = '\
    varying vec2 coord;\
    void main() {\
      coord = gl_Vertex.xy * 0.5 + 0.5;\
      gl_Position = vec4(gl_Vertex.xyz, 1.0);\
    }\
  ';
  this.plane = GL.Mesh.plane();
  if (!GL.Texture.canUseFloatingPointTextures()) {
    throw new Error('This demo requires the OES_texture_float extension');
  }
  var filter = GL.Texture.canUseFloatingPointLinearFiltering() ? gl.LINEAR : gl.NEAREST;
  this.textureA = new GL.Texture(256, 256, { type: gl.FLOAT, filter: filter });
  this.textureB = new GL.Texture(256, 256, { type: gl.FLOAT, filter: filter });
  if ((!this.textureA.canDrawTo() || !this.textureB.canDrawTo()) && GL.Texture.canUseHalfFloatingPointTextures()) {
    filter = GL.Texture.canUseHalfFloatingPointLinearFiltering() ? gl.LINEAR : gl.NEAREST;
    this.textureA = new GL.Texture(256, 256, { type: gl.HALF_FLOAT_OES, filter: filter });
    this.textureB = new GL.Texture(256, 256, { type: gl.HALF_FLOAT_OES, filter: filter });
  }
  this.dropShader = new GL.Shader(vertexShader, '\
    const float PI = 3.141592653589793;\
    uniform sampler2D texture;\
    uniform vec2 center;\
    uniform float radius;\
    uniform float strength;\
    varying vec2 coord;\
    void main() {\
      /* get vertex info */\
      vec4 info = texture2D(texture, coord);\
      \
      /* add the drop to the height */\
      float drop = max(0.0, 1.0 - length(center * 0.5 + 0.5 - coord) / radius);\
      drop = 0.5 - cos(drop * PI) * 0.5;\
      info.r += drop * strength;\
      \
      gl_FragColor = info;\
    }\
  ');
  this.updateShader = new GL.Shader(vertexShader, '\
    uniform sampler2D texture;\
    uniform vec2 delta;\
    varying vec2 coord;\
    void main() {\
      /* get vertex info */\
      vec4 info = texture2D(texture, coord);\
      \
      /* calculate average neighbor height */\
      vec2 dx = vec2(delta.x, 0.0);\
      vec2 dy = vec2(0.0, delta.y);\
      float average = (\
        texture2D(texture, coord - dx).r +\
        texture2D(texture, coord - dy).r +\
        texture2D(texture, coord + dx).r +\
        texture2D(texture, coord + dy).r\
      ) * 0.25;\
      \
      /* change the velocity to move toward the average */\
      info.g += (average - info.r) * 2.0;\
      \
      /* attenuate the velocity a little so waves do not last forever */\
      info.g *= 0.995;\
      \
      /* move the vertex along the velocity */\
      info.r += info.g;\
      \
      gl_FragColor = info;\
    }\
  ');
  this.normalShader = new GL.Shader(vertexShader, '\
    uniform sampler2D texture;\
    uniform vec2 delta;\
    varying vec2 coord;\
    void main() {\
      /* get vertex info */\
      vec4 info = texture2D(texture, coord);\
      \
      /* update the normal */\
      vec3 dx = vec3(delta.x, texture2D(texture, vec2(coord.x + delta.x, coord.y)).r - info.r, 0.0);\
      vec3 dy = vec3(0.0, texture2D(texture, vec2(coord.x, coord.y + delta.y)).r - info.r, delta.y);\
      info.ba = normalize(cross(dy, dx)).xz;\
      \
      gl_FragColor = info;\
    }\
  ');

  // Like the original sphere: add the figures' old footprint back and
  // subtract the new one, so moving through the surface makes waves. Each
  // figure is approximated by the ellipsoid that fits its box.
  this.figureShader = new GL.Shader(vertexShader, `
    uniform sampler2D texture;
    uniform vec3 oldCenter[${NFIG}];
    uniform vec3 oldX[${NFIG}];
    uniform vec3 oldY[${NFIG}];
    uniform vec3 oldZ[${NFIG}];
    uniform vec3 oldSize[${NFIG}];
    uniform vec3 newCenter[${NFIG}];
    uniform vec3 newX[${NFIG}];
    uniform vec3 newY[${NFIG}];
    uniform vec3 newZ[${NFIG}];
    uniform vec3 newSize[${NFIG}];
    varying vec2 coord;

    float volumeInFigure(vec3 center, vec3 ax, vec3 ay, vec3 az, vec3 size) {
      if (size.x <= 0.0) return 0.0;
      vec3 p = vec3(coord.x * 2.0 - 1.0, 0.0, coord.y * 2.0 - 1.0) - center;
      vec3 q = vec3(dot(p, ax) / size.x, dot(p, ay) / size.y, dot(p, az) / size.z);
      return exp(-pow(length(q) * 1.4, 6.0)) * 0.07;
    }

    void main() {
      vec4 info = texture2D(texture, coord);
      for (int i = 0; i < ${NFIG}; i++) {
        info.r += volumeInFigure(oldCenter[i], oldX[i], oldY[i], oldZ[i], oldSize[i]);
        info.r -= volumeInFigure(newCenter[i], newX[i], newY[i], newZ[i], newSize[i]);
      }
      gl_FragColor = info;
    }
  `);

  // Water height at a handful of points, packed into 16 bits per probe
  this.probeCount = NFIG * PROBES_PER_FIGURE;
  this.probeTexture = new GL.Texture(this.probeCount, 1, { filter: gl.NEAREST });
  this.probePixels = new Uint8Array(this.probeCount * 4);
  this.probeShader = new GL.Shader(vertexShader, `
    uniform sampler2D texture;
    uniform vec2 probes[${NFIG * PROBES_PER_FIGURE}];
    void main() {
      float index = floor(gl_FragCoord.x);
      vec2 p = vec2(0.0);
      for (int i = 0; i < ${NFIG * PROBES_PER_FIGURE}; i++) {
        if (abs(float(i) - index) < 0.5) p = probes[i];
      }
      float h = texture2D(texture, clamp(p * 0.5 + 0.5, 0.0, 1.0)).r;
      float e = floor(clamp(h * 0.25 + 0.5, 0.0, 1.0) * 65535.0 + 0.5);
      float high = floor(e / 256.0);
      float low = e - high * 256.0;
      gl_FragColor = vec4(high / 255.0, low / 255.0, 0.0, 1.0);
    }
  `);
}

Water.prototype.addDrop = function(x, y, radius, strength) {
  var this_ = this;
  this.textureB.drawTo(function() {
    this_.textureA.bind();
    this_.dropShader.uniforms({
      center: [x, y],
      radius: radius,
      strength: strength
    }).draw(this_.plane);
  });
  this.textureB.swapWith(this.textureA);
};

Water.prototype.moveFigures = function(figures) {
  var uniforms = {};
  for (var i = 0; i < NFIG; i++) {
    var f = figures[i];
    var o = f ? f.oldFootprint : null, n = f ? f.footprint() : null;
    uniforms['oldCenter[' + i + ']'] = o ? o.center : [0, -10, 0];
    uniforms['oldX[' + i + ']'] = o ? o.ax : [1, 0, 0];
    uniforms['oldY[' + i + ']'] = o ? o.ay : [0, 1, 0];
    uniforms['oldZ[' + i + ']'] = o ? o.az : [0, 0, 1];
    uniforms['oldSize[' + i + ']'] = o ? o.size : [0, 0, 0];
    uniforms['newCenter[' + i + ']'] = n ? n.center : [0, -10, 0];
    uniforms['newX[' + i + ']'] = n ? n.ax : [1, 0, 0];
    uniforms['newY[' + i + ']'] = n ? n.ay : [0, 1, 0];
    uniforms['newZ[' + i + ']'] = n ? n.az : [0, 0, 1];
    uniforms['newSize[' + i + ']'] = n ? n.size : [0, 0, 0];
    if (f) f.oldFootprint = n;
  }
  var this_ = this;
  this.textureB.drawTo(function() {
    this_.textureA.bind();
    this_.figureShader.uniforms(uniforms).draw(this_.plane);
  });
  this.textureB.swapWith(this.textureA);
};

// Returns the water height at each [x, z] point (at most probeCount of them)
Water.prototype.readHeights = function(points) {
  var uniforms = {};
  for (var i = 0; i < this.probeCount; i++) {
    uniforms['probes[' + i + ']'] = points[i] || [0, 0];
  }
  var this_ = this;
  this.probeTexture.drawTo(function() {
    this_.textureA.bind();
    this_.probeShader.uniforms(uniforms).draw(this_.plane);
    gl.readPixels(0, 0, this_.probeCount, 1, gl.RGBA, gl.UNSIGNED_BYTE, this_.probePixels);
  });
  var heights = [];
  for (var i = 0; i < points.length && i < this.probeCount; i++) {
    var e = this.probePixels[i * 4] * 256 + this.probePixels[i * 4 + 1];
    heights.push((e / 65535 - 0.5) * 4);
  }
  return heights;
};

Water.prototype.stepSimulation = function() {
  var this_ = this;
  this.textureB.drawTo(function() {
    this_.textureA.bind();
    this_.updateShader.uniforms({
      delta: [1 / this_.textureA.width, 1 / this_.textureA.height]
    }).draw(this_.plane);
  });
  this.textureB.swapWith(this.textureA);
};

Water.prototype.updateNormals = function() {
  var this_ = this;
  this.textureB.drawTo(function() {
    this_.textureA.bind();
    this_.normalShader.uniforms({
      delta: [1 / this_.textureA.width, 1 / this_.textureA.height]
    }).draw(this_.plane);
  });
  this.textureB.swapWith(this.textureA);
};
