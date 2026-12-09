/*
 * WebGL Water
 * http://madebyevan.com/webgl-water/
 *
 * Copyright 2011 Evan Wallace
 * Released under the MIT license
 *
 * Palm pool remix: a sand island with palm trees around the pool, and the
 * sphere replaced by sticker figures inflated into 3D that bounce in the water.
 */

function text2html(text) {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
}

function handleError(text) {
  var html = text2html(String(text));
  if (/WebGL not supported/.test(html)) {
    html = 'Your browser does not support WebGL.<br>Please see\
    <a href="http://www.khronos.org/webgl/wiki/Getting_a_WebGL_Implementation">\
    Getting a WebGL Implementation</a>.';
  }
  var loading = document.getElementById('loading');
  loading.innerHTML = html;
  loading.style.zIndex = 1;
}

window.onerror = handleError;

var gl = GL.create();
var water;
var cubemap;
var renderer;
var sticker;
var island;
var palms;
var figures = [];
var angleX = -18;
var angleY = -210;
var cameraDistance = 3.8;
var cameraTargetY = 0.42;
var paused = false;
var useGravity = true;
var autoBounce = true;
var figureCount = 3;
var simTime = 0;

window.onload = function() {
  var ratio = window.devicePixelRatio || 1;
  var help = document.getElementById('help');

  function onresize() {
    var width = innerWidth - help.clientWidth - 20;
    var height = innerHeight;
    gl.canvas.width = width * ratio;
    gl.canvas.height = height * ratio;
    gl.canvas.style.width = width + 'px';
    gl.canvas.style.height = height + 'px';
    gl.viewport(0, 0, gl.canvas.width, gl.canvas.height);
    gl.matrixMode(gl.PROJECTION);
    gl.loadIdentity();
    gl.perspective(45, gl.canvas.width / gl.canvas.height, 0.1, 100);
    gl.matrixMode(gl.MODELVIEW);
    draw();
  }

  document.body.appendChild(gl.canvas);
  gl.clearColor(0, 0, 0, 1);

  water = new Water();
  sticker = new Sticker3D(document.getElementById('sticker'));
  island = new Island();
  palms = new PalmGrove(island);
  renderer = new Renderer(water, sticker, island, palms);
  cubemap = new Cubemap({
    xneg: document.getElementById('xneg'),
    xpos: document.getElementById('xpos'),
    yneg: document.getElementById('ypos'),
    ypos: document.getElementById('ypos'),
    zneg: document.getElementById('zneg'),
    zpos: document.getElementById('zpos')
  });

  if (!water.textureA.canDrawTo() || !water.textureB.canDrawTo()) {
    throw new Error('Rendering to floating-point textures is required but not supported');
  }

  for (var i = 0; i < NFIG; i++) figures.push(new Figure(sticker, i));
  setFigureCount(figureCount);

  for (var i = 0; i < 20; i++) {
    water.addDrop(Math.random() * 2 - 1, Math.random() * 2 - 1, 0.03, (i & 1) ? 0.01 : -0.01);
  }

  document.getElementById('loading').innerHTML = '';
  updateStatus();
  onresize();

  var requestAnimationFrame =
    window.requestAnimationFrame ||
    window.webkitRequestAnimationFrame ||
    function(callback) { setTimeout(callback, 0); };

  var prevTime = performance.now();
  function animate() {
    var nextTime = performance.now();
    if (!paused) {
      update((nextTime - prevTime) / 1000);
      draw();
    }
    prevTime = nextTime;
    requestAnimationFrame(animate);
  }
  requestAnimationFrame(animate);

  window.onresize = onresize;

  var prevHit;
  var planeNormal;
  var mode = -1;
  var MODE_ADD_DROPS = 0;
  var MODE_MOVE_FIGURE = 1;
  var MODE_ORBIT_CAMERA = 2;
  var dragFigure = null;
  var lastDragTime = 0;

  var oldX, oldY;

  function startDrag(x, y) {
    oldX = x;
    oldY = y;
    var tracer = new GL.Raytracer();
    var ray = tracer.getRayForPixel(x * ratio, y * ratio);
    var pointOnPlane = tracer.eye.add(ray.multiply(-tracer.eye.y / ray.y));
    var hit = pickFigure(figures, tracer.eye, ray);
    if (hit) {
      mode = MODE_MOVE_FIGURE;
      dragFigure = figures[hit.index];
      dragFigure.dragged = true;
      dragFigure.dragVel = new GL.Vector();
      prevHit = tracer.eye.add(ray.multiply(hit.t));
      planeNormal = tracer.getRayForPixel(gl.canvas.width / 2, gl.canvas.height / 2).negative();
      lastDragTime = performance.now();
    } else if (ray.y < 0 && Math.abs(pointOnPlane.x) < 1 && Math.abs(pointOnPlane.z) < 1) {
      mode = MODE_ADD_DROPS;
      duringDrag(x, y);
    } else {
      mode = MODE_ORBIT_CAMERA;
    }
  }

  function duringDrag(x, y) {
    switch (mode) {
      case MODE_ADD_DROPS: {
        var tracer = new GL.Raytracer();
        var ray = tracer.getRayForPixel(x * ratio, y * ratio);
        var pointOnPlane = tracer.eye.add(ray.multiply(-tracer.eye.y / ray.y));
        water.addDrop(pointOnPlane.x, pointOnPlane.z, 0.03, 0.01);
        if (paused) {
          water.updateNormals();
          renderer.updateCaustics(water);
        }
        break;
      }
      case MODE_MOVE_FIGURE: {
        var tracer = new GL.Raytracer();
        var ray = tracer.getRayForPixel(x * ratio, y * ratio);
        var t = -planeNormal.dot(tracer.eye.subtract(prevHit)) / planeNormal.dot(ray);
        var nextHit = tracer.eye.add(ray.multiply(t));
        var f = dragFigure;
        var before = f.pos.clone();
        f.pos = f.pos.add(nextHit.subtract(prevHit));
        var e = f.extents();
        f.pos.x = clamp(f.pos.x, e.x - 1, 1 - e.x);
        f.pos.y = clamp(f.pos.y, f.H - 1, 3);
        f.pos.z = clamp(f.pos.z, e.z - 1, 1 - e.z);
        var now = performance.now();
        var seconds = Math.max(4, now - lastDragTime) / 1000;
        var v = f.pos.subtract(before).multiply(1 / seconds);
        f.dragVel = f.dragVel.multiply(0.4).add(v.multiply(0.6));
        lastDragTime = now;
        f.updateFrame();
        prevHit = nextHit;
        if (paused) {
          renderer.setFigures(figures);
          renderer.updateCaustics(water);
        }
        break;
      }
      case MODE_ORBIT_CAMERA: {
        angleY -= x - oldX;
        angleX -= y - oldY;
        angleX = Math.max(-89.999, Math.min(89.999, angleX));
        break;
      }
    }
    oldX = x;
    oldY = y;
    if (paused) draw();
  }

  function stopDrag() {
    if (mode == MODE_MOVE_FIGURE && dragFigure) {
      // let go: keep the throwing speed if the mouse was still moving
      var held = (performance.now() - lastDragTime) / 1000;
      var v = held > 0.12 ? new GL.Vector() : dragFigure.dragVel;
      if (v.length() > 5) v = v.unit().multiply(5);
      dragFigure.vel = v;
      dragFigure.dragged = false;
      dragFigure.timer = 1.5 + Math.random() * 2;
      dragFigure = null;
    }
    mode = -1;
  }

  function isHelpElement(element) {
    return element === help || element.parentNode && isHelpElement(element.parentNode);
  }

  document.onmousedown = function(e) {
    if (!isHelpElement(e.target)) {
      e.preventDefault();
      startDrag(e.pageX, e.pageY);
    }
  };

  document.onmousemove = function(e) {
    duringDrag(e.pageX, e.pageY);
  };

  document.onmouseup = function() {
    stopDrag();
  };

  document.ontouchstart = function(e) {
    if (e.touches.length === 1 && !isHelpElement(e.target)) {
      e.preventDefault();
      startDrag(e.touches[0].pageX, e.touches[0].pageY);
    }
  };

  document.ontouchmove = function(e) {
    if (e.touches.length === 1) {
      duringDrag(e.touches[0].pageX, e.touches[0].pageY);
    }
  };

  document.ontouchend = function(e) {
    if (e.touches.length == 0) {
      stopDrag();
    }
  };

  document.addEventListener('wheel', function(e) {
    if (isHelpElement(e.target)) return;
    e.preventDefault();
    cameraDistance = clamp(cameraDistance * Math.exp(e.deltaY * 0.001), 2.5, 12);
    if (paused) draw();
  }, { passive: false });

  document.onkeydown = function(e) {
    if (e.which == ' '.charCodeAt(0)) paused = !paused;
    else if (e.which == 'G'.charCodeAt(0)) useGravity = !useGravity;
    else if (e.which == 'B'.charCodeAt(0)) autoBounce = !autoBounce;
    else if (e.which == 'R'.charCodeAt(0)) dropAll();
    else if (e.which >= 49 && e.which < 49 + NFIG) setFigureCount(e.which - 48);
    else if (e.which == 'L'.charCodeAt(0) && paused) draw();
    updateStatus();
  };

  var physicsTime = 0;

  function splash(figure, speed) {
    var s = Math.min(speed, 4);
    water.addDrop(figure.pos.x, figure.pos.z, 0.06, -0.006 * s);
    for (var k = 0; k < 6; k++) {
      var a = k / 6 * Math.PI * 2 + Math.random();
      var r = 0.18 + Math.random() * 0.08;
      var x = figure.pos.x + Math.cos(a) * r, z = figure.pos.z + Math.sin(a) * r;
      if (Math.abs(x) < 0.97 && Math.abs(z) < 0.97) water.addDrop(x, z, 0.025, 0.002 * s);
    }
  }

  function update(seconds) {
    if (seconds > 1) return;
    simTime += seconds;
    renderer.time = simTime;

    // Figure physics in fixed steps
    var env = { gravity: useGravity, autoBounce: autoBounce, splash: splash, eye: renderer.eye };
    var h = 1 / 120;
    physicsTime += seconds;
    for (var n = 0; physicsTime >= h && n < 24; n++) {
      for (var i = 0; i < figures.length; i++) figures[i].step(h, env);
      collideFigures(figures);
      physicsTime -= h;
    }
    physicsTime = Math.min(physicsTime, h);

    // Displace water around the figures
    water.moveFigures(figures);

    // Update the water simulation and graphics
    water.stepSimulation();
    water.stepSimulation();
    water.updateNormals();

    // Wave heights under each figure, for the next physics step
    var points = [];
    for (var i = 0; i < figures.length; i++) points = points.concat(figures[i].probePoints());
    var heights = water.readHeights(points);
    for (var i = 0; i < figures.length; i++) {
      figures[i].setProbes(heights.slice(i * PROBES_PER_FIGURE, (i + 1) * PROBES_PER_FIGURE));
    }

    renderer.setFigures(figures);
    renderer.updateShadowMap(water);
    renderer.updateCaustics(water);
  }

  function dropAll() {
    for (var i = 0; i < figures.length; i++) {
      if (figures[i].active) {
        figures[i].pos.y = Math.max(figures[i].pos.y, 1.1 + i * 0.45);
        figures[i].vel = new GL.Vector(0, 0, 0);
        figures[i].yawVel += (Math.random() * 2 - 1) * 4;
      }
    }
  }
};

function setFigureCount(n) {
  figureCount = n;
  var spots = [[-0.45, 0.3], [0.45, 0.4], [0.05, -0.45], [0.5, -0.4]];
  for (var i = 0; i < figures.length; i++) {
    var f = figures[i];
    if (i < n && !f.active) {
      var s = spots[i % spots.length];
      f.spawn(s[0] + (Math.random() - 0.5) * 0.1, 1.0 + i * 0.55 + Math.random() * 0.2, s[1] + (Math.random() - 0.5) * 0.1);
    } else if (i >= n && f.active) {
      f.active = false;
      f.dragged = false;
    }
  }
}

function updateStatus() {
  var status = document.getElementById('status');
  if (!status) return;
  status.innerHTML = 'Stickers: ' + figureCount +
    ' &middot; gravity ' + (useGravity ? 'on' : 'off') +
    ' &middot; auto-bounce ' + (autoBounce ? 'on' : 'off') +
    (paused ? ' &middot; paused' : '');
}

function cameraEye() {
  var m = gl.modelviewMatrix.m;
  var axisX = new GL.Vector(m[0], m[4], m[8]);
  var axisY = new GL.Vector(m[1], m[5], m[9]);
  var axisZ = new GL.Vector(m[2], m[6], m[10]);
  var offset = new GL.Vector(m[3], m[7], m[11]);
  return new GL.Vector(-offset.dot(axisX), -offset.dot(axisY), -offset.dot(axisZ));
}

function draw() {
  // Change the light direction to the camera look vector when the L key is pressed
  if (GL.keys.L) {
    renderer.lightDir = GL.Vector.fromAngles((90 - angleY) * Math.PI / 180, -angleX * Math.PI / 180);
    renderer.updateShadowMap(water);
    if (paused) renderer.updateCaustics(water);
  }

  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
  gl.loadIdentity();
  gl.translate(0, 0, -cameraDistance);
  gl.rotate(-angleX, 1, 0, 0);
  gl.rotate(-angleY, 0, 1, 0);
  gl.translate(0, -cameraTargetY, 0);

  renderer.eye = cameraEye();
  renderer.setFigures(figures);
  var aboveSea = renderer.eye.y > OCEAN_Y;

  if (aboveSea) renderer.renderReflection(water);
  gl.disable(gl.DEPTH_TEST);
  renderer.renderBackground(water, cubemap);
  gl.enable(gl.DEPTH_TEST);
  renderer.renderCube(water);
  if (aboveSea) renderer.renderSand(water, cubemap);
  renderer.renderWater(water, cubemap);
  renderer.renderFigures(water);
  if (aboveSea) renderer.renderPalms(water);
  gl.disable(gl.DEPTH_TEST);
}
