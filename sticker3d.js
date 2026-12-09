/*
 * sticker3d.js - turns a sticker image (any picture with an alpha channel)
 * into a puffy 3D object when the page loads.
 *
 * The silhouette (alpha > 0.5) is "inflated" by solving the Poisson equation
 * laplacian(u) = -1 inside the outline with u = 0 on it, then using a power of
 * u as the thickness. That gives round, balloon-like cross sections: thin
 * parts (arms, fingers, a wine glass) stay slim and the torso gets fat. It's
 * the same idea that sketch-based modellers like Teddy and Monster Mash use.
 *
 * The result is used in three places:
 *   - a closed two-sided mesh (front + mirrored back) for direct rendering
 *   - a "shape" texture (thickness, normal, coverage) that the water shader
 *     ray-marches, so the figure shows up in reflections and refractions
 *   - CPU tables for mouse picking and for buoyancy (volume below a waterline)
 *
 * Local "unit box" coordinates: u (left to right), v (bottom to top) and
 * w (back to front) all lie in [-1, 1], and the surface is |w| = h(u, v).
 */

function Sticker3D(image, options) {
  options = options || {};
  var halfHeight = options.halfHeight || 0.36;  // world units, half the figure's height
  var fatness = options.fatness || 0.42;        // max half-thickness relative to half-width
  var gh = options.rows || 256;                  // resolution of the inflation grid

  var iw = image.naturalWidth || image.width;
  var ih = image.naturalHeight || image.height;
  if (!iw || !ih) throw new Error('The sticker image did not load');

  // 1. Read the pixels and find the bounding box of the opaque part
  var canvas = document.createElement('canvas');
  canvas.width = iw;
  canvas.height = ih;
  var ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  var src;
  try {
    src = ctx.getImageData(0, 0, iw, ih).data;
  } catch (e) {
    throw new Error('Could not read the sticker pixels for security reasons. ' +
      'Serve this folder over http:// (for example "python3 -m http.server") instead of opening the file directly.');
  }
  var x0 = iw, y0 = ih, x1 = -1, y1 = -1;
  for (var y = 0; y < ih; y++) {
    for (var x = 0; x < iw; x++) {
      if (src[(y * iw + x) * 4 + 3] > 127) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) throw new Error('The sticker image is completely transparent');
  var margin = Math.ceil(Math.max(x1 - x0, y1 - y0) * 0.02) + 2;
  x0 -= margin; y0 -= margin; x1 += margin + 1; y1 += margin + 1;
  var cw = x1 - x0, ch = y1 - y0;
  var gw = Math.max(16, Math.round(gh * cw / ch));
  this.gw = gw;
  this.gh = gh;

  // 2. Resample the crop onto the working grid (row 0 = top)
  var work = document.createElement('canvas');
  work.width = gw;
  work.height = gh;
  var wctx = work.getContext('2d');
  wctx.imageSmoothingQuality = 'high';
  wctx.drawImage(image, x0, y0, cw, ch, 0, 0, gw, gh);
  var wdata = wctx.getImageData(0, 0, gw, gh).data;
  var N = gw * gh;
  var alpha = new Float32Array(N);
  var inside = new Uint8Array(N);
  for (var i = 0; i < N; i++) {
    alpha[i] = wdata[i * 4 + 3] / 255;
    inside[i] = alpha[i] > 0.5 ? 1 : 0;
  }
  for (var x = 0; x < gw; x++) inside[x] = inside[(gh - 1) * gw + x] = 0;
  for (var y = 0; y < gh; y++) inside[y * gw] = inside[y * gw + gw - 1] = 0;

  // 3. Poisson inflation, solved with successive over-relaxation
  var u = new Float32Array(N);
  var omega = 1.92;
  for (var it = 0; it < 1200; it++) {
    var maxChange = 0, maxU = 0;
    for (var y = 1; y < gh - 1; y++) {
      for (var x = 1, i = y * gw + 1; x < gw - 1; x++, i++) {
        if (!inside[i]) continue;
        var delta = omega * ((u[i - 1] + u[i + 1] + u[i - gw] + u[i + gw] + 1) * 0.25 - u[i]);
        u[i] += delta;
        if (delta > maxChange) maxChange = delta;
        else if (-delta > maxChange) maxChange = -delta;
        if (u[i] > maxU) maxU = u[i];
      }
    }
    if (it > 50 && maxChange < maxU * 2e-5) break;
  }

  // 4. Thickness profile: pow(2u, 0.42) gives round edges, and slightly
  //    favours thin parts compared to a perfectly circular sqrt(2u)
  var h = new Float32Array(N);
  for (var i = 0; i < N; i++) if (inside[i]) h[i] = Math.pow(2 * u[i], 0.42);
  h = blur3(h, gw, gh);
  var hmax = 0;
  for (var i = 0; i < N; i++) {
    if (!inside[i]) h[i] = 0;
    if (h[i] > hmax) hmax = h[i];
  }
  for (var i = 0; i < N; i++) h[i] /= hmax;

  // 5. Normals of the front surface w = h(u, v), in unit-box coordinates
  var nx = new Float32Array(N), ny = new Float32Array(N), nz = new Float32Array(N);
  var du = 2 / gw, dv = 2 / gh;
  for (var y = 0; y < gh; y++) {
    for (var x = 0; x < gw; x++) {
      var i = y * gw + x;
      var hl = h[x > 0 ? i - 1 : i], hr = h[x < gw - 1 ? i + 1 : i];
      var hu = h[y > 0 ? i - gw : i], hd = h[y < gh - 1 ? i + gw : i];
      var gu = (hr - hl) / (2 * du);
      var gv = (hu - hd) / (2 * dv); // v points up, rows go down
      var len = Math.sqrt(gu * gu + gv * gv + 1);
      nx[i] = -gu / len;
      ny[i] = -gv / len;
      nz[i] = 1 / len;
    }
  }

  // 6. Shape texture: r = thickness, gb = normal.xy, a = coverage (rows bottom-up)
  var shape = new Uint8Array(N * 4);
  for (var y = 0; y < gh; y++) {
    for (var x = 0; x < gw; x++) {
      var i = y * gw + x, o = ((gh - 1 - y) * gw + x) * 4;
      shape[o] = Math.round(h[i] * 255);
      shape[o + 1] = Math.round((nx[i] * 0.5 + 0.5) * 255);
      shape[o + 2] = Math.round((ny[i] * 0.5 + 0.5) * 255);
      shape[o + 3] = Math.round(alpha[i] * 255);
    }
  }
  this.shapeTexture = textureFromPixels(gw, gh, shape, false);

  // 7. Colour texture: the crop at a power-of-two size so it can be mipmapped,
  //    with colours bled into the transparent area to avoid dark fringes
  var tw = 256, th = 512;
  var color = document.createElement('canvas');
  color.width = tw;
  color.height = th;
  var cctx = color.getContext('2d');
  cctx.imageSmoothingQuality = 'high';
  cctx.drawImage(image, x0, y0, cw, ch, 0, 0, tw, th);
  var cdata = cctx.getImageData(0, 0, tw, th).data;
  bleedColors(cdata, tw, th, 24);
  var flipped = new Uint8Array(tw * th * 4);
  for (var y = 0; y < th; y++) {
    flipped.set(cdata.subarray((th - 1 - y) * tw * 4, (th - y) * tw * 4), y * tw * 4);
  }
  this.colorTexture = textureFromPixels(tw, th, flipped, true);

  // 8. World size (before per-figure scaling)
  this.H = halfHeight;
  this.W = halfHeight * cw / ch;
  this.T = this.W * fatness;

  // 9. CPU tables: thickness + coverage for picking, cumulative volume for buoyancy
  this.h = h;
  this.alpha = alpha;
  var cum = new Float32Array(gh + 1);
  for (var j = 0; j < gh; j++) {
    var row = (gh - 1 - j) * gw, sum = 0;
    for (var x = 0; x < gw; x++) sum += h[row + x];
    cum[j + 1] = cum[j] + sum;
  }
  for (var j = 0; j <= gh; j++) cum[j] /= cum[gh];
  this.cumVolume = cum;

  // Float with the waterline a bit below the middle, so the jeans get wet but the
  // face stays dry. Density ratio = 1 / (fraction of the volume below that line).
  this.buoyancy = 1 / Math.max(0.05, this.submergedFraction(-0.38));

  // 10. The mesh
  this.mesh = this.buildMesh(2, nx, ny, nz);
}

Sticker3D.prototype.submergedFraction = function(vWater) {
  if (vWater <= -1) return 0;
  if (vWater >= 1) return 1;
  var f = (vWater + 1) * 0.5 * this.gh;
  var j = Math.min(this.gh - 1, Math.floor(f));
  var t = f - j;
  return this.cumVolume[j] + (this.cumVolume[j + 1] - this.cumVolume[j]) * t;
};

// Bilinear lookup of thickness and coverage at unit-box coordinates (u, v)
Sticker3D.prototype.sample = function(u, v) {
  var gw = this.gw, gh = this.gh;
  var x = (u + 1) * 0.5 * gw - 0.5;
  var y = (1 - v) * 0.5 * gh - 0.5;
  if (x < 0 || y < 0 || x > gw - 1 || y > gh - 1) return { h: 0, a: 0 };
  var xi = Math.min(gw - 2, Math.floor(x)), yi = Math.min(gh - 2, Math.floor(y));
  var fx = x - xi, fy = y - yi, i = yi * gw + xi;
  var h = this.h, a = this.alpha;
  function lerp2(arr) {
    var top = arr[i] + (arr[i + 1] - arr[i]) * fx;
    var bottom = arr[i + gw] + (arr[i + gw + 1] - arr[i + gw]) * fx;
    return top + (bottom - top) * fy;
  }
  return { h: lerp2(h), a: lerp2(a) };
};

// Ray march in unit-box coordinates (same test the water shader uses). Returns t or null.
Sticker3D.prototype.raycast = function(o, d) {
  var tNear = 0, tFar = Infinity;
  var oa = [o.x, o.y, o.z], da = [d.x, d.y, d.z];
  for (var k = 0; k < 3; k++) {
    if (Math.abs(da[k]) < 1e-9) {
      if (Math.abs(oa[k]) > 1) return null;
    } else {
      var t1 = (-1 - oa[k]) / da[k], t2 = (1 - oa[k]) / da[k];
      tNear = Math.max(tNear, Math.min(t1, t2));
      tFar = Math.min(tFar, Math.max(t1, t2));
    }
  }
  if (tNear >= tFar) return null;
  var steps = 160, dt = (tFar - tNear) / steps;
  for (var s = 0; s < steps; s++) {
    var t = tNear + (s + 0.5) * dt;
    var s2 = this.sample(oa[0] + da[0] * t, oa[1] + da[1] * t);
    if (s2.a > 0.5 && Math.abs(oa[2] + da[2] * t) < Math.max(s2.h, 0.06)) return t;
  }
  return null;
};

Sticker3D.prototype.buildMesh = function(step, nx, ny, nz) {
  var gw = this.gw, gh = this.gh, h = this.h, alpha = this.alpha;
  var cols = [], rows = [];
  for (var x = 0; x < gw; x += step) cols.push(x);
  if (cols[cols.length - 1] != gw - 1) cols.push(gw - 1);
  for (var y = 0; y < gh; y += step) rows.push(y);
  if (rows[rows.length - 1] != gh - 1) rows.push(gh - 1);
  var nc = cols.length, nr = rows.length;

  var mesh = new GL.Mesh({ normals: true, coords: true });
  var front = new Int32Array(nc * nr).fill(-1);
  var back = new Int32Array(nc * nr).fill(-1);

  function vertex(ci, rj, isBack) {
    var map = isBack ? back : front, key = rj * nc + ci;
    if (map[key] >= 0) return map[key];
    var x = cols[ci], y = rows[rj], i = y * gw + x;
    var s = (x + 0.5) / gw, t = 1 - (y + 0.5) / gh;
    mesh.vertices.push([s * 2 - 1, t * 2 - 1, isBack ? -h[i] : h[i]]);
    mesh.normals.push([nx[i], ny[i], isBack ? -nz[i] : nz[i]]);
    mesh.coords.push([s, t]);
    return map[key] = mesh.vertices.length - 1;
  }

  function covered(ci, rj) {
    var xa = cols[ci], xb = cols[ci + 1], ya = rows[rj], yb = rows[rj + 1];
    for (var y = ya; y <= yb; y++) {
      for (var x = xa; x <= xb; x++) {
        if (alpha[y * gw + x] > 0.05) return true;
      }
    }
    return false;
  }

  for (var rj = 0; rj < nr - 1; rj++) {
    for (var ci = 0; ci < nc - 1; ci++) {
      if (!covered(ci, rj)) continue;
      // rows go down, so (ci, rj + 1) is the bottom-left corner of the cell
      var a = vertex(ci, rj + 1, false), b = vertex(ci + 1, rj + 1, false);
      var c = vertex(ci + 1, rj, false), d = vertex(ci, rj, false);
      mesh.triangles.push([a, b, c], [a, c, d]);
      a = vertex(ci, rj + 1, true); b = vertex(ci + 1, rj + 1, true);
      c = vertex(ci + 1, rj, true); d = vertex(ci, rj, true);
      mesh.triangles.push([a, c, b], [a, d, c]);
    }
  }
  if (mesh.vertices.length > 65535) throw new Error('Sticker mesh is too detailed');
  mesh.compile();
  return mesh;
};

function blur3(src, w, h) {
  var tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var i = y * w + x;
      var l = src[x > 0 ? i - 1 : i], r = src[x < w - 1 ? i + 1 : i];
      tmp[i] = (l + 2 * src[i] + r) * 0.25;
    }
  }
  for (var y = 0; y < h; y++) {
    for (var x = 0; x < w; x++) {
      var i = y * w + x;
      var t = tmp[y > 0 ? i - w : i], b = tmp[y < h - 1 ? i + w : i];
      out[i] = (t + 2 * tmp[i] + b) * 0.25;
    }
  }
  return out;
}

// Grow the colours of opaque pixels outwards into transparent ones, so linear
// filtering and mipmapping never mix in the black of fully transparent texels
function bleedColors(data, w, h, passes) {
  var known = new Uint8Array(w * h);
  for (var i = 0; i < w * h; i++) known[i] = data[i * 4 + 3] > 8 ? 1 : 0;
  for (var p = 0; p < passes; p++) {
    var grown = [];
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        var i = y * w + x;
        if (known[i]) continue;
        var r = 0, g = 0, b = 0, n = 0;
        for (var dy = -1; dy <= 1; dy++) {
          for (var dx = -1; dx <= 1; dx++) {
            var xx = x + dx, yy = y + dy;
            if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
            var j = yy * w + xx;
            if (!known[j]) continue;
            r += data[j * 4]; g += data[j * 4 + 1]; b += data[j * 4 + 2]; n++;
          }
        }
        if (n) grown.push(i, r / n, g / n, b / n);
      }
    }
    if (!grown.length) break;
    for (var k = 0; k < grown.length; k += 4) {
      var i = grown[k];
      data[i * 4] = grown[k + 1];
      data[i * 4 + 1] = grown[k + 2];
      data[i * 4 + 2] = grown[k + 3];
      known[i] = 1;
    }
  }
  for (var i = 0; i < w * h; i++) {
    if (!known[i]) data[i * 4] = data[i * 4 + 1] = data[i * 4 + 2] = 255;
  }
}

// Upload raw RGBA bytes whose first row is the bottom of the image
function textureFromPixels(w, h, pixels, mipmap) {
  var texture = new GL.Texture(w, h, {
    magFilter: gl.LINEAR,
    minFilter: mipmap ? gl.LINEAR_MIPMAP_LINEAR : gl.LINEAR
  });
  gl.bindTexture(gl.TEXTURE_2D, texture.id);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  if (mipmap) gl.generateMipmap(gl.TEXTURE_2D);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
  return texture;
}
