/*
 * WebGL Water
 * http://madebyevan.com/webgl-water/
 *
 * Copyright 2011 Evan Wallace
 * Released under the MIT license
 *
 * Palm pool remix: the sphere is replaced by ray-marched "inflated sticker"
 * figures, and the pool now sits on a sand island in the sea, with palm trees
 * that cast shadow-mapped shadows and show up in the water's reflections.
 */

var NFIG = 4;          // maximum number of sticker figures in the pool
var OCEAN_Y = -0.25;   // sea level around the island

// Texture units are fixed for every shader so passes can't accidentally sample
// the texture they are rendering into
var UNIT = { water: 0, tiles: 1, sky: 2, causticTex: 3, figShape: 4, figColor: 5, shadowMap: 6, reflTex: 7 };

var helperFunctions = `
  const float IOR_AIR = 1.0;
  const float IOR_WATER = 1.333;
  const vec3 abovewaterColor = vec3(0.25, 1.0, 1.25);
  const vec3 underwaterColor = vec3(0.4, 0.9, 1.0);
  const float poolHeight = 1.0;
  const vec3 SUN = vec3(1.0, 0.95, 0.86);
  uniform vec3 light;
  uniform sampler2D tiles;
  uniform sampler2D causticTex;
  uniform sampler2D water;

  /* the sticker figures: centre, local axes and half size of each one's box */
  uniform vec3 figCenter[${NFIG}];
  uniform vec3 figAX[${NFIG}];
  uniform vec3 figAY[${NFIG}];
  uniform vec3 figAZ[${NFIG}];
  uniform vec3 figSize[${NFIG}];
  uniform sampler2D figShape; /* r: thickness, gb: normal, a: coverage */
  uniform sampler2D figColor;

  /* palm shadow map: orthographic along the light, r = depth towards the light */
  uniform sampler2D shadowMap;
  uniform vec3 shadowU;
  uniform vec3 shadowV;
  uniform float shadowTexel;

  vec2 intersectCube(vec3 origin, vec3 ray, vec3 cubeMin, vec3 cubeMax) {
    vec3 tMin = (cubeMin - origin) / ray;
    vec3 tMax = (cubeMax - origin) / ray;
    vec3 t1 = min(tMin, tMax);
    vec3 t2 = max(tMin, tMax);
    float tNear = max(max(t1.x, t1.y), t1.z);
    float tFar = min(min(t2.x, t2.y), t2.z);
    return vec2(tNear, tFar);
  }

  /* how much sun gets through the palm fronds to this point (5 tap PCF) */
  float palmShadow(vec3 p) {
    vec2 uv = vec2(dot(p, shadowU), dot(p, shadowV)) + 0.5;
    float depth = dot(p, light) + 10.03;
    vec2 o = vec2(shadowTexel * 1.25, 0.0);
    float lit = step(texture2D(shadowMap, uv).r, depth);
    lit += step(texture2D(shadowMap, uv + o.xy).r, depth);
    lit += step(texture2D(shadowMap, uv - o.xy).r, depth);
    lit += step(texture2D(shadowMap, uv + o.yx).r, depth);
    lit += step(texture2D(shadowMap, uv - o.yx).r, depth);
    return lit * 0.2;
  }

  /* shadow of the figures along a ray, using each figure's silhouette on its mid plane */
  float figureShadowRay(vec3 p, vec3 dir, float tMax, float skip) {
    float shadow = 1.0;
    for (int i = 0; i < ${NFIG}; i++) {
      if (figSize[i].x > 0.0 && abs(float(i) - skip) > 0.5) {
        float denom = dot(figAZ[i], dir);
        if (abs(denom) > 0.03) {
          float t = dot(figAZ[i], figCenter[i] - p) / denom;
          if (t > 0.0 && t < tMax) {
            vec3 q = p + dir * t - figCenter[i];
            vec2 uv = vec2(dot(q, figAX[i]) / figSize[i].x, dot(q, figAY[i]) / figSize[i].y);
            if (max(abs(uv.x), abs(uv.y)) < 1.0) {
              shadow *= 1.0 - 0.85 * texture2D(figShape, uv * 0.5 + 0.5).a;
            }
          }
        }
      }
    }
    return shadow;
  }

  /* underwater points get light that refracted at the surface, so follow that path */
  float figureShadow(vec3 p, float skip) {
    if (p.y < 0.0) {
      vec3 refractedLight = refract(-light, vec3(0.0, 1.0, 0.0), IOR_AIR / IOR_WATER);
      float tSurface = p.y / refractedLight.y;
      float shadow = figureShadowRay(p, -refractedLight, tSurface, skip);
      return shadow * figureShadowRay(p - refractedLight * tSurface, light, 1.0e6, skip);
    }
    return figureShadowRay(p, light, 1.0e6, skip);
  }

  /* soft contact darkening from each figure's bounding ellipsoid */
  float figureAO(vec3 p) {
    float ao = 1.0;
    for (int i = 0; i < ${NFIG}; i++) {
      if (figSize[i].x > 0.0) {
        vec3 q = p - figCenter[i];
        vec3 s = figSize[i] + 0.15;
        vec3 l = vec3(dot(q, figAX[i]) / s.x, dot(q, figAY[i]) / s.y, dot(q, figAZ[i]) / s.z);
        float d2 = dot(l, l);
        ao *= 1.0 - 0.55 / (1.0 + d2 * d2 * d2);
      }
    }
    return ao;
  }

  /* ray march one inflated sticker: inside means |w| < thickness(u, v) */
  float traceFigure(vec3 center, vec3 ax, vec3 ay, vec3 az, vec3 size, vec3 origin, vec3 ray, out vec3 hit) {
    vec3 o = origin - center;
    vec3 lo = vec3(dot(o, ax), dot(o, ay), dot(o, az)) / size;
    vec3 ld = vec3(dot(ray, ax), dot(ray, ay), dot(ray, az)) / size;
    vec3 tA = (-1.0 - lo) / ld;
    vec3 tB = (1.0 - lo) / ld;
    vec3 t1 = min(tA, tB);
    vec3 t2 = max(tA, tB);
    float tNear = max(max(t1.x, t1.y), max(t1.z, 0.0));
    float tFar = min(min(t2.x, t2.y), t2.z);
    hit = vec3(0.0);
    if (tNear >= tFar) return 1.0e6;
    float dt = (tFar - tNear) / 28.0;
    float t = tNear;
    for (int stepIndex = 0; stepIndex < 28; stepIndex++) {
      t += dt;
      vec3 p = lo + ld * t;
      vec4 shape = texture2D(figShape, p.xy * 0.5 + 0.5);
      if (shape.a > 0.5 && abs(p.z) < max(shape.r, 0.06)) {
        float a = t - dt;
        float b = t;
        for (int k = 0; k < 5; k++) {
          float m = 0.5 * (a + b);
          vec3 q = lo + ld * m;
          vec4 s = texture2D(figShape, q.xy * 0.5 + 0.5);
          if (s.a > 0.5 && abs(q.z) < max(s.r, 0.06)) b = m; else a = m;
        }
        hit = lo + ld * b;
        return b;
      }
    }
    return 1.0e6;
  }

  float traceFigures(vec3 origin, vec3 ray, out vec3 normal, out vec2 uv, out float index) {
    float best = 1.0e6;
    normal = vec3(0.0, 1.0, 0.0);
    uv = vec2(0.0);
    index = -1.0;
    for (int i = 0; i < ${NFIG}; i++) {
      if (figSize[i].x > 0.0) {
        vec3 hit;
        float t = traceFigure(figCenter[i], figAX[i], figAY[i], figAZ[i], figSize[i], origin, ray, hit);
        if (t < best) {
          best = t;
          uv = hit.xy * 0.5 + 0.5;
          vec4 shape = texture2D(figShape, uv);
          vec3 n = vec3(shape.gb * 2.0 - 1.0, 0.0);
          n.z = sqrt(max(0.0, 1.0 - dot(n.xy, n.xy)));
          if (hit.z < 0.0) n.z = -n.z;
          normal = normalize(figAX[i] * (n.x / figSize[i].x) + figAY[i] * (n.y / figSize[i].y) + figAZ[i] * (n.z / figSize[i].z));
          index = float(i);
        }
      }
    }
    return best;
  }

  vec3 getFigureColor(vec3 point, vec3 normal, vec2 uv, float index, vec3 toEye) {
    vec3 albedo = texture2D(figColor, uv).rgb;

    /* ambient occlusion with walls */
    float ao = 1.0;
    ao *= 1.0 - 0.7 / pow((1.12 - min(abs(point.x), 1.0)) / 0.12, 3.0);
    ao *= 1.0 - 0.7 / pow((1.12 - min(abs(point.z), 1.0)) / 0.12, 3.0);
    ao *= 1.0 - 0.7 / pow((max(point.y + 1.0, 0.0) + 0.12) / 0.12, 3.0);

    float shadow = figureShadow(point, index);
    vec4 info = texture2D(water, point.xz * 0.5 + 0.5);
    if (point.y < info.r) {
      /* caustics */
      vec3 refractedLight = refract(-light, vec3(0.0, 1.0, 0.0), IOR_AIR / IOR_WATER);
      float diffuse = max(0.0, dot(-refractedLight, normal));
      vec4 caustic = texture2D(causticTex, 0.75 * (point.xz - point.y * refractedLight.xz / refractedLight.y) * 0.5 + 0.5);
      diffuse *= caustic.r * 3.5 * shadow;
      return albedo * (0.42 * ao + diffuse);
    }
    float diffuse = max(0.0, dot(light, normal)) * palmShadow(point) * shadow;
    vec3 halfway = normalize(light + toEye);
    float specular = pow(max(0.0, dot(normal, halfway)), 30.0) * diffuse * 0.12;
    return albedo * (0.5 * ao + 0.72 * diffuse) + SUN * specular;
  }

  vec3 getWallColor(vec3 point) {
    float scale = 0.5;

    vec3 wallColor;
    vec3 normal;
    if (abs(point.x) > 0.999) {
      wallColor = texture2D(tiles, point.yz * 0.5 + vec2(1.0, 0.5)).rgb;
      normal = vec3(-point.x, 0.0, 0.0);
    } else if (abs(point.z) > 0.999) {
      wallColor = texture2D(tiles, point.yx * 0.5 + vec2(1.0, 0.5)).rgb;
      normal = vec3(0.0, 0.0, -point.z);
    } else {
      wallColor = texture2D(tiles, point.xz * 0.5 + 0.5).rgb;
      normal = vec3(0.0, 1.0, 0.0);
    }

    scale /= length(point); /* pool ambient occlusion */
    scale *= figureAO(point); /* figure ambient occlusion */

    /* caustics */
    vec3 refractedLight = -refract(-light, vec3(0.0, 1.0, 0.0), IOR_AIR / IOR_WATER);
    float diffuse = max(0.0, dot(refractedLight, normal));
    vec4 info = texture2D(water, point.xz * 0.5 + 0.5);
    if (point.y < info.r) {
      vec4 caustic = texture2D(causticTex, 0.75 * (point.xz - point.y * refractedLight.xz / refractedLight.y) * 0.5 + 0.5);
      scale += diffuse * caustic.r * 2.0 * caustic.g;
    } else {
      /* shadow for the rim of the pool */
      vec2 t = intersectCube(point, refractedLight, vec3(-1.0, -poolHeight, -1.0), vec3(1.0, 2.0, 1.0));
      diffuse *= 1.0 / (1.0 + exp(-200.0 / (1.0 + 10.0 * (t.y - t.x)) * (point.y + refractedLight.y * t.y - 2.0 / 12.0)));
      diffuse *= palmShadow(point) * figureShadow(point, -1.0);
      scale += diffuse * 0.5;
    }

    return wallColor * scale;
  }
`;

var noiseFunctions = `
  float hash12(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = hash12(i);
    float b = hash12(i + vec2(1.0, 0.0));
    float c = hash12(i + vec2(0.0, 1.0));
    float d = hash12(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }
`;

var oceanFunctions = `
  uniform samplerCube sky;
  uniform vec3 eye;
  uniform float time;
  const float OCEAN_Y = ${OCEAN_Y.toFixed(4)};
  const vec3 DEEP_SEA = vec3(0.012, 0.11, 0.16);

  vec3 skyColor(vec3 d) {
    vec3 c = textureCube(sky, normalize(vec3(d.x, max(d.y, 0.001), d.z))).rgb;
    float s = max(dot(normalize(d), light), 0.0);
    return c + vec3(1.0, 0.92, 0.75) * (pow(s, 900.0) * 5.0 + pow(s, 40.0) * 0.08);
  }

  vec3 oceanNormal(vec2 p, float fade) {
    vec2 g = vec2(0.0);
    g += vec2(0.80, 0.60) * cos(dot(p, vec2(0.80, 0.60)) * 2.3 + time * 1.10) * 0.050;
    g += vec2(-0.45, 0.89) * cos(dot(p, vec2(-0.45, 0.89)) * 3.7 + time * 1.45) * 0.035;
    g += vec2(0.30, -0.95) * cos(dot(p, vec2(0.30, -0.95)) * 6.1 + time * 1.90) * 0.025;
    g += vec2(-0.90, -0.43) * cos(dot(p, vec2(-0.90, -0.43)) * 9.7 + time * 2.40) * 0.016;
    g += vec2(0.62, -0.78) * cos(dot(p, vec2(0.62, -0.78)) * 15.3 + time * 3.10) * 0.010;
    return normalize(vec3(-g.x * fade, 1.0, -g.y * fade));
  }

  /* light leaving the sea surface at P towards the eye: sky reflection over 'below' */
  vec3 oceanSurface(vec3 P, vec3 d, float dist, vec3 below) {
    vec3 n = oceanNormal(P.xz, 1.0 / (1.0 + dist * 0.08));
    vec3 r = reflect(d, n);
    r.y = abs(r.y);
    float fresnel = 0.02 + 0.98 * pow(1.0 - max(dot(n, -d), 0.0), 5.0);
    return mix(below, skyColor(r), fresnel);
  }
`;

function Renderer(water, sticker, island, palms) {
  this.sticker = sticker;
  this.island = island;
  this.palms = palms;
  this.tileTexture = GL.Texture.fromImage(document.getElementById('tiles'), {
    minFilter: gl.LINEAR_MIPMAP_LINEAR,
    wrap: gl.REPEAT,
    format: gl.RGB
  });
  this.lightDir = new GL.Vector(2.0, 2.0, -1.0).unit();
  this.wind = [-0.6, 0.8];
  this.time = 0;
  this.eye = new GL.Vector(0, 2, -4);
  this.causticTex = new GL.Texture(1024, 1024);
  this.waterMesh = GL.Mesh.plane({ detail: 200 });
  this.screenMesh = GL.Mesh.plane();
  this.figUniforms = {};
  this.setFigures([]);

  // Palm shadow map, in the same floating point format as the water simulation
  var type = water.textureA.type;
  this.shadowSize = 2048;
  this.shadowTex = new GL.Texture(this.shadowSize, this.shadowSize, { type: type, filter: gl.NEAREST });
  if (!this.shadowTex.canDrawTo()) {
    this.shadowSize = 1024;
    this.shadowTex = new GL.Texture(this.shadowSize, this.shadowSize, { type: type, filter: gl.NEAREST });
  }
  this.shadowRadius = 4.6;
  this.shadowU = [0, 0, 0];
  this.shadowV = [0, 0, 0];
  this.reflTex = new GL.Texture(4, 4);

  // The water surface, seen from above (0) and from below (1)
  this.waterShaders = [];
  for (var i = 0; i < 2; i++) {
    this.waterShaders[i] = new GL.Shader(`
      uniform sampler2D water;
      varying vec3 position;
      void main() {
        vec4 info = texture2D(water, gl_Vertex.xy * 0.5 + 0.5);
        position = gl_Vertex.xzy;
        position.y += info.r;
        gl_Position = gl_ModelViewProjectionMatrix * vec4(position, 1.0);
      }
    `, helperFunctions + `
      uniform vec3 eye;
      varying vec3 position;
      uniform samplerCube sky;
      uniform sampler2D reflTex;

      /* palms come from a planar reflection rendered with the mirrored camera */
      vec4 palmReflection(vec3 origin, vec3 ray) {
        vec3 q = origin + ray * 1.2;
        q.y = -q.y;
        vec4 clip = gl_ModelViewProjectionMatrix * vec4(q, 1.0);
        return texture2D(reflTex, clip.xy / clip.w * 0.5 + 0.5);
      }

      vec3 getSurfaceRayColor(vec3 origin, vec3 ray, vec3 waterColor) {
        vec3 color;
        vec3 figNormal;
        vec2 figUV;
        float figIndex;
        float q = traceFigures(origin, ray, figNormal, figUV, figIndex);
        if (q < 1.0e6) {
          color = getFigureColor(origin + ray * q, figNormal, figUV, figIndex, -ray);
        } else if (ray.y < 0.0) {
          vec2 t = intersectCube(origin, ray, vec3(-1.0, -poolHeight, -1.0), vec3(1.0, 2.0, 1.0));
          color = getWallColor(origin + ray * t.y);
        } else {
          vec2 t = intersectCube(origin, ray, vec3(-1.0, -poolHeight, -1.0), vec3(1.0, 2.0, 1.0));
          vec3 hit = origin + ray * t.y;
          if (hit.y < 2.0 / 12.0) {
            color = getWallColor(hit);
          } else {
            color = textureCube(sky, ray).rgb;
            color += vec3(pow(max(0.0, dot(light, ray)), 5000.0)) * vec3(10.0, 8.0, 6.0) * palmShadow(origin);
            ${i ? '' : 'vec4 palms = palmReflection(origin, ray); color = mix(color, palms.rgb, palms.a);'}
          }
        }
        if (ray.y < 0.0) color *= waterColor;
        return color;
      }

      void main() {
        vec2 coord = position.xz * 0.5 + 0.5;
        vec4 info = texture2D(water, coord);

        /* make water look more "peaked" */
        for (int i = 0; i < 5; i++) {
          coord += info.ba * 0.005;
          info = texture2D(water, coord);
        }

        vec3 normal = vec3(info.b, sqrt(1.0 - dot(info.ba, info.ba)), info.a);
        vec3 incomingRay = normalize(position - eye);

        ${i ? /* underwater */ `
          normal = -normal;
          vec3 reflectedRay = reflect(incomingRay, normal);
          vec3 refractedRay = refract(incomingRay, normal, IOR_WATER / IOR_AIR);
          float fresnel = mix(0.5, 1.0, pow(1.0 - dot(normal, -incomingRay), 3.0));

          vec3 reflectedColor = getSurfaceRayColor(position, reflectedRay, underwaterColor);
          vec3 refractedColor = getSurfaceRayColor(position, refractedRay, vec3(1.0)) * vec3(0.8, 1.0, 1.1);

          gl_FragColor = vec4(mix(reflectedColor, refractedColor, (1.0 - fresnel) * length(refractedRay)), 1.0);
        ` : /* above water */ `
          vec3 reflectedRay = reflect(incomingRay, normal);
          vec3 refractedRay = refract(incomingRay, normal, IOR_AIR / IOR_WATER);
          float fresnel = mix(0.25, 1.0, pow(1.0 - dot(normal, -incomingRay), 3.0));

          vec3 reflectedColor = getSurfaceRayColor(position, reflectedRay, abovewaterColor);
          vec3 refractedColor = getSurfaceRayColor(position, refractedRay, abovewaterColor);

          gl_FragColor = vec4(mix(refractedColor, reflectedColor, fresnel), 1.0);
        `}
      }
    `);
  }

  // The inflated sticker figures, rasterized directly
  this.figureShader = new GL.Shader(`
    uniform vec3 fCenter;
    uniform vec3 fX;
    uniform vec3 fY;
    uniform vec3 fZ;
    uniform vec3 fSize;
    varying vec3 position;
    varying vec3 normal;
    varying vec2 uv;
    void main() {
      vec3 l = gl_Vertex.xyz * fSize;
      position = fCenter + fX * l.x + fY * l.y + fZ * l.z;
      normal = fX * (gl_Normal.x / fSize.x) + fY * (gl_Normal.y / fSize.y) + fZ * (gl_Normal.z / fSize.z);
      uv = gl_TexCoord.xy;
      gl_Position = gl_ModelViewProjectionMatrix * vec4(position, 1.0);
    }
  `, helperFunctions + `
    uniform vec3 eye;
    uniform float selfIndex;
    varying vec3 position;
    varying vec3 normal;
    varying vec2 uv;
    void main() {
      if (texture2D(figColor, uv).a < 0.5) discard;
      vec3 color = getFigureColor(position, normalize(normal), uv, selfIndex, normalize(eye - position));
      vec4 info = texture2D(water, position.xz * 0.5 + 0.5);
      if (position.y < info.r) {
        color *= underwaterColor * 1.2;
      }
      gl_FragColor = vec4(color, 1.0);
    }
  `);

  // The pool walls and floor
  this.cubeMesh = GL.Mesh.cube();
  this.cubeMesh.triangles.splice(4, 2);
  this.cubeMesh.compile();
  this.cubeShader = new GL.Shader(`
    varying vec3 position;
    void main() {
      position = gl_Vertex.xyz;
      position.y = ((1.0 - position.y) * (7.0 / 12.0) - 1.0);
      gl_Position = gl_ModelViewProjectionMatrix * vec4(position, 1.0);
    }
  `, helperFunctions + `
    varying vec3 position;
    void main() {
      gl_FragColor = vec4(getWallColor(position), 1.0);
      vec4 info = texture2D(water, position.xz * 0.5 + 0.5);
      if (position.y < info.r) {
        gl_FragColor.rgb *= underwaterColor * 1.2;
      }
    }
  `);

  // Sky and open sea, drawn behind everything
  this.backgroundShader = new GL.Shader(`
    uniform vec3 eye;
    varying vec3 rayDir;
    void main() {
      vec4 farPoint = gl_ModelViewProjectionMatrixInverse * vec4(gl_Vertex.xy, 1.0, 1.0);
      rayDir = farPoint.xyz / farPoint.w - eye;
      gl_Position = vec4(gl_Vertex.xy, 0.9999, 1.0);
    }
  `, helperFunctions + noiseFunctions + oceanFunctions + `
    varying vec3 rayDir;
    void main() {
      vec3 d = normalize(rayDir);
      vec3 color;
      if (eye.y < OCEAN_Y) {
        color = mix(vec3(0.0, 0.05, 0.08), vec3(0.04, 0.26, 0.34), clamp(d.y * 0.5 + 0.5, 0.0, 1.0));
      } else if (d.y >= 0.0) {
        color = skyColor(d);
      } else {
        float t = (OCEAN_Y - eye.y) / d.y;
        vec3 p = eye + d * t;
        color = oceanSurface(p, d, t, DEEP_SEA);
        vec3 horizon = skyColor(normalize(vec3(d.x, 0.0, d.z)));
        color = mix(color, horizon, 1.0 - exp(-t * 0.03));
      }
      gl_FragColor = vec4(color, 1.0);
    }
  `);

  // The island: stone coping, sand, wet sand, and shallow water over the sand
  this.sandShader = new GL.Shader(`
    varying vec3 position;
    varying vec3 normal;
    void main() {
      position = gl_Vertex.xyz;
      normal = gl_Normal;
      gl_Position = gl_ModelViewProjectionMatrix * gl_Vertex;
    }
  `, helperFunctions + noiseFunctions + oceanFunctions + `
    varying vec3 position;
    varying vec3 normal;
    void main() {
      vec3 p = position;
      vec3 n = normalize(normal);
      float n1 = vnoise(p.xz * 2.5);
      float n2 = vnoise(p.xz * 9.0);
      float n3 = vnoise(p.xz * 43.0);
      float dPool = max(abs(p.x), abs(p.z)) - 1.0;
      vec3 albedo;
      if (dPool < 0.2) {
        /* stone coping tiles */
        vec2 g = abs(fract(p.xz / 0.2) - 0.5);
        float seam = 0.5 - max(g.x, g.y);
        float grout = smoothstep(0.012, 0.04, seam);
        vec3 stone = vec3(0.88, 0.86, 0.81) * (0.9 + 0.1 * n3) * (0.95 + 0.05 * n2);
        albedo = mix(vec3(0.56, 0.54, 0.5), stone, grout);
      } else {
        albedo = mix(vec3(0.80, 0.67, 0.47), vec3(0.97, 0.88, 0.70), clamp(n1 * 0.55 + n2 * 0.3 + n3 * 0.15, 0.0, 1.0));
        /* faint wind ripples, broken up by noise */
        albedo *= 0.975 + 0.025 * sin(dot(p.xz, vec2(0.83, 0.55)) * 38.0 + n1 * 9.0 + n2 * 4.0) * n2;
        albedo *= mix(1.0, 0.62, 1.0 - smoothstep(OCEAN_Y + 0.005, OCEAN_Y + 0.07, p.y));
        /* a soft edge between coping and sand */
        albedo *= 0.82 + 0.18 * smoothstep(0.2, 0.26, dPool);
      }
      float sun = max(dot(n, light), 0.0) * palmShadow(p) * figureShadow(p, -1.0);
      vec3 color = albedo * (vec3(0.42, 0.47, 0.56) * 0.6 + SUN * sun * 0.82);

      /* shallow sea over the sand near the shore */
      float level = OCEAN_Y + 0.006 * sin(time * 0.9);
      if (p.y < level && eye.y > level) {
        vec3 d = normalize(p - eye);
        float tSurface = (level - eye.y) / d.y;
        vec3 surface = eye + d * tSurface;
        float path = length(p - surface);
        vec3 transmit = exp(-path * vec3(4.5, 1.6, 1.25));
        float shimmer = 0.85 + 0.3 * vnoise(p.xz * 7.0 + vec2(time * 0.4, -time * 0.3));
        vec3 under = color * shimmer * transmit + DEEP_SEA * (1.0 - transmit);
        color = oceanSurface(surface, d, tSurface, under);
        float depth = level - p.y;
        float foam = (1.0 - smoothstep(0.0, 0.03, depth)) * smoothstep(0.35, 0.75, vnoise(p.xz * 14.0 + vec2(time * 0.5, 0.0)));
        color = mix(color, vec3(0.95, 0.97, 0.95), foam * 0.7);
      }
      gl_FragColor = vec4(color, 1.0);
    }
  `);

  // Palm trees
  this.palmShader = new GL.Shader(palmVertexFunctions + `
    varying vec3 position;
    varying vec3 normal;
    varying vec3 color;
    varying vec2 uv;
    varying float kind;
    void main() {
      position = palmDisplace(gl_Vertex.xyz);
      normal = gl_Normal;
      color = gl_Color.rgb;
      uv = gl_TexCoord.xy;
      kind = palmB.z;
      gl_Position = gl_ModelViewProjectionMatrix * vec4(position, 1.0);
    }
  `, helperFunctions + noiseFunctions + `
    uniform vec3 eye;
    varying vec3 position;
    varying vec3 normal;
    varying vec3 color;
    varying vec2 uv;
    varying float kind;
    void main() {
      vec3 n = normalize(normal);
      vec3 toEye = normalize(eye - position);
      bool isLeaf = kind > 0.5 && kind < 1.5;
      if (isLeaf && dot(n, toEye) < 0.0) n = -n;
      vec3 albedo = color;
      if (kind < 0.5) {
        /* ringed trunk: leaf scars and some grain */
        float ring = fract(uv.y);
        albedo *= 0.62 + 0.38 * smoothstep(0.0, 0.22, ring) * (1.0 - 0.3 * smoothstep(0.6, 1.0, ring));
        albedo *= 0.82 + 0.3 * vnoise(vec2(uv.x * 20.0, uv.y * 3.0));
      }
      float shadow = palmShadow(position + n * 0.01);
      float ndl = dot(n, light);
      vec3 ambient = mix(vec3(0.34, 0.31, 0.24), vec3(0.47, 0.58, 0.72), n.y * 0.5 + 0.5);
      vec3 result = albedo * (ambient * 0.62 + SUN * max(ndl, 0.0) * shadow * 0.9);
      if (isLeaf) {
        /* sunlight shining through the leaves */
        result += albedo * vec3(0.85, 1.0, 0.35) * max(-ndl, 0.0) * shadow * 0.45;
        result += SUN * pow(max(dot(n, normalize(light + toEye)), 0.0), 24.0) * 0.1 * shadow;
      } else if (kind > 1.5) {
        result += SUN * pow(max(dot(n, normalize(light + toEye)), 0.0), 30.0) * 0.18 * shadow;
      }
      gl_FragColor = vec4(result, 1.0);
    }
  `);

  // Palm depth from the sun, for the shadow map
  this.palmShadowShader = new GL.Shader(palmVertexFunctions + `
    uniform vec3 light;
    uniform vec3 shadowU;
    uniform vec3 shadowV;
    varying float depth;
    void main() {
      vec3 p = palmDisplace(gl_Vertex.xyz);
      depth = dot(p, light) + 10.0;
      gl_Position = vec4(dot(p, shadowU) * 2.0, dot(p, shadowV) * 2.0, -dot(p, light) * 0.1, 1.0);
    }
  `, `
    varying float depth;
    void main() {
      gl_FragColor = vec4(depth, 0.0, 0.0, 1.0);
    }
  `);

  var hasDerivatives = !!gl.getExtension('OES_standard_derivatives');
  this.causticsShader = new GL.Shader(helperFunctions + `
    varying vec3 oldPos;
    varying vec3 newPos;
    varying vec3 ray;
    varying vec3 surfacePos;

    /* project the ray onto the plane */
    vec3 project(vec3 origin, vec3 ray, vec3 refractedLight) {
      vec2 tcube = intersectCube(origin, ray, vec3(-1.0, -poolHeight, -1.0), vec3(1.0, 2.0, 1.0));
      origin += ray * tcube.y;
      float tplane = (-origin.y - 1.0) / refractedLight.y;
      return origin + refractedLight * tplane;
    }

    void main() {
      vec4 info = texture2D(water, gl_Vertex.xy * 0.5 + 0.5);
      info.ba *= 0.5;
      vec3 normal = vec3(info.b, sqrt(1.0 - dot(info.ba, info.ba)), info.a);

      /* project the vertices along the refracted vertex ray */
      vec3 refractedLight = refract(-light, vec3(0.0, 1.0, 0.0), IOR_AIR / IOR_WATER);
      ray = refract(-light, normal, IOR_AIR / IOR_WATER);
      oldPos = project(gl_Vertex.xzy, refractedLight, refractedLight);
      newPos = project(gl_Vertex.xzy + vec3(0.0, info.r, 0.0), ray, refractedLight);
      surfacePos = gl_Vertex.xzy + vec3(0.0, info.r, 0.0);

      gl_Position = vec4(0.75 * (newPos.xz + refractedLight.xz / refractedLight.y), 0.0, 1.0);
    }
  `, (hasDerivatives ? '#extension GL_OES_standard_derivatives : enable\n' : '') + helperFunctions + `
    varying vec3 oldPos;
    varying vec3 newPos;
    varying vec3 ray;
    varying vec3 surfacePos;

    void main() {
      ${hasDerivatives ? `
        /* if the triangle gets smaller, it gets brighter, and vice versa */
        float oldArea = length(dFdx(oldPos)) * length(dFdy(oldPos));
        float newArea = length(dFdx(newPos)) * length(dFdy(newPos));
        gl_FragColor = vec4(oldArea / newArea * 0.2, 1.0, 0.0, 0.0);
      ` : `
        gl_FragColor = vec4(0.2, 0.2, 0.0, 0.0);
      `}

      vec3 refractedLight = refract(-light, vec3(0.0, 1.0, 0.0), IOR_AIR / IOR_WATER);

      /* shadows of the sticker figures, which may stick out of the water */
      gl_FragColor.g = figureShadow(newPos, -1.0);

      /* shadow for the rim of the pool */
      vec2 t = intersectCube(newPos, -refractedLight, vec3(-1.0, -poolHeight, -1.0), vec3(1.0, 2.0, 1.0));
      gl_FragColor.r *= 1.0 / (1.0 + exp(-200.0 / (1.0 + 10.0 * (t.y - t.x)) * (newPos.y - refractedLight.y * t.y - 2.0 / 12.0)));

      /* palm fronds block the sun before it even reaches the water */
      gl_FragColor.r *= mix(0.12, 1.0, palmShadow(surfacePos));
    }
  `);
}

// Per-frame figure data for every shader that knows about the figures
Renderer.prototype.setFigures = function(figures) {
  var u = this.figUniforms = {};
  for (var i = 0; i < NFIG; i++) {
    var f = figures[i];
    var on = f && f.active;
    u['figCenter[' + i + ']'] = on ? f.center : [0, -10, 0];
    u['figAX[' + i + ']'] = on ? f.ax : [1, 0, 0];
    u['figAY[' + i + ']'] = on ? f.ay : [0, 1, 0];
    u['figAZ[' + i + ']'] = on ? f.az : [0, 0, 1];
    u['figSize[' + i + ']'] = on ? f.size : [0, 0, 0];
  }
  this.figures = figures;
};

Renderer.prototype.uniforms = function(extra) {
  var u = {
    light: this.lightDir,
    water: UNIT.water, tiles: UNIT.tiles, sky: UNIT.sky, causticTex: UNIT.causticTex,
    figShape: UNIT.figShape, figColor: UNIT.figColor, shadowMap: UNIT.shadowMap, reflTex: UNIT.reflTex,
    shadowU: this.shadowU, shadowV: this.shadowV, shadowTexel: 1 / this.shadowSize,
    time: this.time, wind: this.wind, eye: this.eye
  };
  for (var k in this.figUniforms) u[k] = this.figUniforms[k];
  if (extra) for (var k in extra) u[k] = extra[k];
  return u;
};

// Bind every texture to its fixed unit, leaving out the one being rendered into
Renderer.prototype.bindTextures = function(water, sky, except) {
  water.textureA.bind(UNIT.water);
  this.tileTexture.bind(UNIT.tiles);
  if (sky) sky.bind(UNIT.sky);
  this.causticTex.bind(UNIT.causticTex);
  this.sticker.shapeTexture.bind(UNIT.figShape);
  this.sticker.colorTexture.bind(UNIT.figColor);
  this.shadowTex.bind(UNIT.shadowMap);
  this.reflTex.bind(UNIT.reflTex);
  if (except !== undefined) {
    gl.activeTexture(gl.TEXTURE0 + except);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  gl.activeTexture(gl.TEXTURE0);
};

Renderer.prototype.updateShadowMap = function(water) {
  var L = this.lightDir;
  var helper = Math.abs(L.y) < 0.99 ? new GL.Vector(0, 1, 0) : new GL.Vector(1, 0, 0);
  var U = helper.cross(L).unit(), V = L.cross(U).unit();
  var k = 0.5 / this.shadowRadius;
  this.shadowU = [U.x * k, U.y * k, U.z * k];
  this.shadowV = [V.x * k, V.y * k, V.z * k];
  var this_ = this;
  this.bindTextures(water, null, UNIT.shadowMap);
  this.shadowTex.drawTo(function() {
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    this_.palmShadowShader.uniforms(this_.uniforms()).draw(this_.palms.mesh);
    gl.disable(gl.DEPTH_TEST);
  });
  gl.clearColor(0, 0, 0, 1);
};

Renderer.prototype.updateCaustics = function(water) {
  if (!this.causticsShader) return;
  var this_ = this;
  this.bindTextures(water, null, UNIT.causticTex);
  this.causticTex.drawTo(function() {
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    this_.causticsShader.uniforms(this_.uniforms()).draw(this_.waterMesh);
  });
  gl.clearColor(0, 0, 0, 1);
};

// Planar reflection of the palms in the water plane, from the camera mirrored in y = 0
Renderer.prototype.renderReflection = function(water) {
  var w = Math.max(4, Math.round(gl.canvas.width / 2));
  var h = Math.max(4, Math.round(gl.canvas.height / 2));
  if (this.reflTex.width != w || this.reflTex.height != h) {
    gl.deleteTexture(this.reflTex.id);
    this.reflTex = new GL.Texture(w, h);
  }
  var this_ = this;
  this.bindTextures(water, null, UNIT.reflTex);
  this.reflTex.drawTo(function() {
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.pushMatrix();
    gl.scale(1, -1, 1);
    var mirroredEye = new GL.Vector(this_.eye.x, -this_.eye.y, this_.eye.z);
    this_.palmShader.uniforms(this_.uniforms({ eye: mirroredEye })).draw(this_.palms.mesh);
    gl.popMatrix();
    gl.disable(gl.DEPTH_TEST);
  });
  gl.clearColor(0, 0, 0, 1);
};

Renderer.prototype.renderBackground = function(water, sky) {
  this.bindTextures(water, sky);
  gl.depthMask(false);
  this.backgroundShader.uniforms(this.uniforms()).draw(this.screenMesh);
  gl.depthMask(true);
};

Renderer.prototype.renderSand = function(water, sky) {
  this.bindTextures(water, sky);
  gl.enable(gl.CULL_FACE);
  gl.cullFace(gl.BACK);
  this.sandShader.uniforms(this.uniforms()).draw(this.island.mesh);
  gl.disable(gl.CULL_FACE);
};

Renderer.prototype.renderPalms = function(water) {
  this.bindTextures(water, null);
  this.palmShader.uniforms(this.uniforms()).draw(this.palms.mesh);
};

Renderer.prototype.renderWater = function(water, sky) {
  this.bindTextures(water, sky);
  gl.enable(gl.CULL_FACE);
  for (var i = 0; i < 2; i++) {
    gl.cullFace(i ? gl.BACK : gl.FRONT);
    this.waterShaders[i].uniforms(this.uniforms()).draw(this.waterMesh);
  }
  gl.cullFace(gl.BACK);
  gl.disable(gl.CULL_FACE);
};

Renderer.prototype.renderFigures = function(water) {
  this.bindTextures(water, null);
  gl.enable(gl.CULL_FACE);
  gl.cullFace(gl.BACK);
  for (var i = 0; i < this.figures.length; i++) {
    var f = this.figures[i];
    if (!f.active) continue;
    this.figureShader.uniforms(this.uniforms({
      fCenter: f.center, fX: f.ax, fY: f.ay, fZ: f.az, fSize: f.size, selfIndex: i
    })).draw(this.sticker.mesh);
  }
  gl.disable(gl.CULL_FACE);
};

Renderer.prototype.renderCube = function(water) {
  this.bindTextures(water, null);
  gl.enable(gl.CULL_FACE);
  this.cubeShader.uniforms(this.uniforms()).draw(this.cubeMesh);
  gl.disable(gl.CULL_FACE);
};
