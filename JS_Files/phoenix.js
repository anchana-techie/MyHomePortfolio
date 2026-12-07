/* The visual for the Talk to Me orb: a drawn flame that the phoenix rises out
   of, hovers in while it listens, glows in while it speaks, and falls to dust
   back into at the end.

   voice.js drives it with TalkPhoenix.setState(name):
     idle | connecting | listening | thinking | speaking | ended

   The clips are only fetched once someone opens the page, so the rest of the
   site isn't slowed down by them. */
(function () {
  'use strict';

  var ASSETS = 'Animation/phoenix/';
  var root, glow, flameC, fctx, vRise, vHover, dustC, dctx, flare, glC, gl, glProg, glTex;
  var state = 'idle', risen = false, rising = false, pending = '', loaded = false, dusting = false;
  var heat = 0, heatTo = 0, ft = 0, last = 0, riseTimer = 0;
  var level = 0, levelTo = 0;          // how loudly Gwen is speaking, 0..1
  var sized = false;
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;

  function el(tag, cls, attrs) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    for (var k in attrs || {}) n.setAttribute(k, attrs[k]);
    return n;
  }
  function video(id, loop) {
    var v = el('video', 'talk-bird', { id: id, muted: '', playsinline: '', preload: 'none', 'aria-hidden': 'true' });
    v.muted = true; v.playsInline = true; if (loop) v.loop = true;
    return v;
  }

  function mount(host) {
    root = host;
    glow = el('span', 'talk-glow'); root.appendChild(glow);
    flameC = el('canvas', 'talk-flame', { 'aria-hidden': 'true' }); root.appendChild(flameC);
    vRise = video('talkRise', false); root.appendChild(vRise);
    vHover = video('talkHover', true); vHover.poster = ASSETS + 'hover_poster.jpg'; root.appendChild(vHover);
    glC = el('canvas', 'talk-bird talk-gl', { 'aria-hidden': 'true' }); root.appendChild(glC);
    initGL();
    dustC = el('canvas', 'talk-dust', { 'aria-hidden': 'true' }); root.appendChild(dustC);
    flare = el('span', 'talk-flare'); root.appendChild(flare);
    fctx = flameC.getContext('2d'); dctx = dustC.getContext('2d');
    size(); window.addEventListener('resize', size);
    root.setAttribute('data-ph', 'idle');
    last = performance.now();
    requestAnimationFrame(loop);
  }

  // the page may still be hidden when this first runs, so the loop keeps trying
  function size() {
    var dpr = Math.min(2.5, window.devicePixelRatio || 1), r = root.getBoundingClientRect();
    if (!r.width) { sized = false; return; }
    sized = true;
    var w = Math.round(r.width * 0.54 * dpr), h = Math.round(r.height * 0.90 * dpr);
    if (flameC.width !== w) { flameC.width = w; flameC.height = h; }
    var d = Math.round(r.width * dpr);
    if (dustC.width !== d) { dustC.width = d; dustC.height = d; }
    // the clips are 900x720, laid out like object-fit: contain in a square
    var gw = d, gh = Math.round(d * 720 / 900);
    if (glC.width !== gw) { glC.width = gw; glC.height = gh; }
  }

  // the clips are fetched the first time the page is opened, not before
  function load() {
    if (loaded) return;
    loaded = true;
    [[vRise, 'rise_fire'], [vHover, 'fire_loop']].forEach(function (p) {
      ['webm', 'mp4'].forEach(function (ext) {
        var s = document.createElement('source');
        s.src = ASSETS + p[1] + '.' + ext; s.type = 'video/' + ext;
        p[0].appendChild(s);
      });
      p[0].preload = 'auto'; p[0].load();
    });
  }

  /* The clips are bright fire on black. Blending them with 'screen' only works
     on a dark page, and the page's own slide-in animation isolates the blend
     anyway. So the frame goes through a one-line shader instead: each pixel
     keeps its colour and takes its brightness as alpha, which drops the black
     out properly on any background, in either theme. */
  function initGL() {
    try { gl = glC.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false }); } catch (e) { gl = null; }
    if (!gl) return;
    function sh(type, src) { var o = gl.createShader(type); gl.shaderSource(o, src); gl.compileShader(o); return o; }
    var vs = sh(gl.VERTEX_SHADER, 'attribute vec2 p;varying vec2 uv;void main(){uv=vec2((p.x+1.0)/2.0,(1.0-p.y)/2.0);gl_Position=vec4(p,0.0,1.0);}');
    var fs = sh(gl.FRAGMENT_SHADER, 'precision mediump float;varying vec2 uv;uniform sampler2D t;uniform float g;' +
      'void main(){vec3 c=texture2D(t,uv).rgb*g;float a=clamp(max(c.r,max(c.g,c.b))*1.18,0.0,1.0);gl_FragColor=vec4(c*a,a);}');
    glProg = gl.createProgram(); gl.attachShader(glProg, vs); gl.attachShader(glProg, fs); gl.linkProgram(glProg);
    if (!gl.getProgramParameter(glProg, gl.LINK_STATUS)) { gl = null; return; }
    gl.useProgram(glProg);
    var buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1,-1, 1,-1, -1,1, 1,1]), gl.STATIC_DRAW);
    var loc = gl.getAttribLocation(glProg, 'p');
    gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
    glTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, glTex);
    [[gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
     [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR]]
      .forEach(function (p2) { gl.texParameteri(gl.TEXTURE_2D, p2[0], p2[1]); });
    gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    root.classList.add('gl-on');
  }
  function drawBird() {
    if (!gl) return;
    var v = vRise.classList.contains('on') ? vRise : (vHover.classList.contains('on') ? vHover : null);
    if (!v || v.readyState < 2 || !v.videoWidth) { gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT); return; }
    gl.viewport(0, 0, glC.width, glC.height);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.bindTexture(gl.TEXTURE_2D, glTex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, v);
    var gain = (state === 'speaking' ? 1.18 : 1.0) + level * 0.45;
    gl.uniform1f(gl.getUniformLocation(glProg, 'g'), gain);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function setLevel(v) { levelTo = v > 1 ? 1 : (v < 0 ? 0 : v); }

  function loop(now) {
    requestAnimationFrame(loop);
    var dt = Math.min(0.05, (now - last) / 1000); last = now;
    level += (levelTo - level) * Math.min(1, dt * 14);
    if (reduce) level = 0;
    // the whole bird breathes with the voice: brighter and a touch larger on a
    // loud syllable, settling back between words
    root.style.setProperty('--lvl', level.toFixed(3));
    if (!sized || flameC.width < 8) size();
    heat += (heatTo - heat) * Math.min(1, dt * 2.2);
    if (state === 'idle' || state === 'connecting') levelTo *= 0.9;
    if (!reduce) ft += dt * (0.85 + heat * 0.5);
    if (window.drawFlame && flameC.width) window.drawFlame(fctx, flameC.width, flameC.height, ft, Math.min(1, heat + level * 0.5));
    drawBird();
  }

  function show(v) { [vRise, vHover].forEach(function (x) { x.classList.toggle('on', x === v); }); }
  function play(v) { var p = v.play(); if (p && p.catch) p.catch(function () {}); }
  function cls(s) { root.setAttribute('data-ph', s); }

  function risenNow() {
    if (!rising) return;
    rising = false; risen = true;
    root.classList.remove('match', 'fading');
    var next = pending || 'listening'; pending = ''; state = '';
    setState(next);                                  // land in whatever it is doing now
  }
  function watchRise() {
    if (!rising) return;
    if (vRise.duration && vRise.currentTime >= vRise.duration - 0.04) return risenNow();
    requestAnimationFrame(watchRise);
  }

  function setState(s) {
    if (s === 'thinking') s = 'listening';
    if (s === 'error') s = 'ended';
    if (s === 'ended') return toDust();
    if (s !== 'idle') load();

    // the assistant greets first, so the conversation may open on 'speaking':
    // whichever comes first after connecting is what raises the phoenix
    if ((s === 'listening' || s === 'speaking')) {
      if (rising) { pending = s; return; }          // already on its way up
      if (!risen) {
        pending = s; rising = true; state = 'rise'; cls('rise'); heatTo = 1;
        clearTimeout(riseTimer);
        try { vRise.currentTime = 0; } catch (e) {} vRise.pause();
        vHover.pause(); try { vHover.currentTime = 0; } catch (e) {}
        if (reduce) return risenNow();
        root.classList.add('match');                // shrink onto the clip's own first flame
        riseTimer = setTimeout(function () {
          if (!rising) return;
          show(vRise); play(vRise); root.classList.add('fading');
          requestAnimationFrame(watchRise);
        }, 620);
        return;
      }
    }
    if (s === state) return;
    clearTimeout(riseTimer);
    root.classList.remove('match', 'fading');
    state = s; cls(s);

    if (s === 'idle') {
      risen = false; rising = false; pending = ''; heatTo = 0; levelTo = 0; show(null);
      vRise.pause(); vHover.pause(); try { vHover.currentTime = 0; } catch (e) {}
      return;
    }
    if (s === 'connecting') { heatTo = 1; show(null); return; }
    if (s === 'listening') { vHover.playbackRate = 1; play(vHover); show(vHover); return; }
    if (s === 'speaking') {
      flare.classList.remove('go'); void flare.offsetWidth; flare.classList.add('go');
      vHover.playbackRate = 1.3; play(vHover); show(vHover);
    }
  }

  /* the bird falls to dust, and the dust settles into the flame it came from */
  var sample = document.createElement('canvas'), sctx;
  sample.width = 190; sample.height = 152;
  var fsample = document.createElement('canvas'), fsctx;
  fsample.width = 120; fsample.height = 215;
  function flameTargets() {
    if (!window.drawFlame) return null;
    fsctx = fsctx || fsample.getContext('2d', { willReadFrequently: true });
    window.drawFlame(fsctx, fsample.width, fsample.height, ft, 0);
    var d = fsctx.getImageData(0, 0, fsample.width, fsample.height).data, pts = [], S = dustC.width;
    var bw = 0.54 * S, bh = 0.90 * S, bx = S / 2 - bw / 2, by = S - bh;
    for (var y = 0; y < fsample.height; y++) for (var x = 0; x < fsample.width; x++) {
      var i = (y * fsample.width + x) * 4, l = (d[i] + d[i + 1] + d[i + 2]) / 3 * (d[i + 3] / 255);
      if (l < 22 || Math.random() > Math.min(1, l / 90)) continue;
      pts.push([bx + (x + Math.random()) / fsample.width * bw, by + (y + Math.random()) / fsample.height * bh]);
    }
    return pts.length ? pts : null;
  }
  function ease(t) { t = t < 0 ? 0 : (t > 1 ? 1 : t); return t < .5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }

  function toDust() {
    if (state === 'idle' || dusting) { if (state !== 'idle') setState('idle'); return; }
    if (reduce || (!risen && !rising)) { state = 'x'; return setState('idle'); }
    dusting = true; state = 'dust'; cls('dust'); heatTo = 0;
    rising = false; pending = '';
    clearTimeout(riseTimer); root.classList.remove('match', 'fading');
    var targets = flameTargets();
    var src = vHover.classList.contains('on') ? vHover : vRise;
    var S = dustC.width, dw = S, dh = S * 720 / 900, dy = (S - dh) / 2, parts = [];
    sctx = sctx || sample.getContext('2d', { willReadFrequently: true });
    try {
      sctx.drawImage(src, 0, 0, sample.width, sample.height);
      var px = sctx.getImageData(0, 0, sample.width, sample.height).data;
      for (var y = 0; y < sample.height; y++) for (var x = 0; x < sample.width; x++) {
        var i = (y * sample.width + x) * 4, l = (px[i] + px[i + 1] + px[i + 2]) / 3;
        if (l < 34 || Math.random() > Math.min(1, l / 150) * 0.7) continue;
        var sx = x / sample.width * dw, sy = dy + y / sample.height * dh;
        parts.push({ x: sx, y: sy, bx: sx, by: sy,
          vx: ((sx - S / 2) * 0.05 + (Math.random() - .5) * 7) * (S / 600),
          vy: (-5 - Math.random() * 9) * (S / 600),
          r: (0.9 + Math.random() * 1.6) * (S / 600),
          a: Math.min(1, l / 190) * (.7 + Math.random() * .3),
          c: px[i] + ',' + px[i + 1] + ',' + px[i + 2], w: Math.random() * 6.28 });
      }
    } catch (e) {}
    if (targets && targets.length && parts.length) {
      var T = targets.slice();
      parts.sort(function (a, b) { return (a.x - b.x) || (a.y - b.y); });
      T.sort(function (a, b) { return (a[0] - b[0]) || (a[1] - b[1]); });
      for (var k = 0; k < parts.length; k++) {
        var t = T[Math.floor(k / parts.length * T.length)];
        parts[k].tx = t[0] + (Math.random() - .5) * 6; parts[k].ty = t[1] + (Math.random() - .5) * 6;
      }
    } else parts.forEach(function (p) { p.tx = S / 2; p.ty = S * 0.78; });

    show(null); dustC.classList.add('on');
    flameC.style.transition = 'opacity .9s ease'; flameC.style.opacity = '0';
    var BURST = 0.34, FLY = 1.25, t0 = performance.now(), captured = false, lit = false, done = false;
    (function step(now) {
      var t = (now - t0) / 1000;
      dctx.clearRect(0, 0, S, S);
      if (!captured && t >= BURST) { captured = true; parts.forEach(function (p) { p.bx = p.x; p.by = p.y; }); }
      if (captured && !lit && t >= BURST + FLY * 0.3) { lit = true; flameC.style.opacity = '1'; }
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i], al = p.a, rr = p.r;
        if (t < BURST) { var k2 = t / BURST; p.x = p.bx + p.vx * k2 * 1.6; p.y = p.by + p.vy * k2 * 1.6; }
        else {
          var e = ease((t - BURST) / FLY), sw = (1 - e) * 16 * (S / 600);
          p.x = p.bx + (p.tx - p.bx) * e + Math.sin(p.w + t * 3.1) * sw;
          p.y = p.by + (p.ty - p.by) * e + Math.cos(p.w * 1.7 + t * 2.4) * sw * 0.7;
          rr = p.r * (1 - 0.35 * e);
          al = p.a * (e > 0.72 ? Math.max(0, 1 - (e - 0.72) / 0.28) : 1);
        }
        if (al <= 0.01) continue;
        dctx.globalAlpha = al; dctx.fillStyle = 'rgba(' + p.c + ',1)';
        dctx.beginPath(); dctx.arc(p.x, p.y, rr, 0, 6.3); dctx.fill();
      }
      dctx.globalAlpha = 1;
      if (!done && t >= BURST + FLY * 0.72) {
        done = true; risen = false; rising = false; pending = ''; state = 'idle'; cls('idle');
        vRise.pause(); vHover.pause(); try { vHover.currentTime = 0; } catch (e) {}
      }
      if (t < BURST + FLY + 0.35) requestAnimationFrame(step);
      else {
        dustC.classList.remove('on'); dctx.clearRect(0, 0, S, S);
        flameC.style.transition = ''; flameC.style.opacity = ''; dusting = false;
      }
    })(performance.now());
  }

  window.TalkPhoenix = { mount: mount, setState: setState, load: load, setLevel: setLevel };
})();
