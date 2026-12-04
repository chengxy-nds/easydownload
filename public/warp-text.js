/* WarpText — vanilla JS port of the React Bits WarpText component.
   Raw WebGL2 (no ogl dependency): the logo text is rasterised into a
   texture, then a glass-refraction shader bends it — ambient undulation,
   a cursor lens (bulge), and click shockwave ripples.
   If WebGL2 is unavailable the plain text stays visible (fallback). */

(function () {
  'use strict';

  var LENS_MODES = { bulge: 0, pinch: 1, swirl: 2 };
  var INTRO_MS = 1600;
  var RIPPLE_LIFE = 1.6;
  var MAX_CLICKS = 4;

  var VERTEX = '#version 300 es\n' +
    'in vec2 position;\n' +
    'in vec2 uv;\n' +
    'out vec2 vUv;\n' +
    'void main() {\n' +
    '  vUv = uv;\n' +
    '  gl_Position = vec4(position, 0.0, 1.0);\n' +
    '}\n';

  var FRAGMENT = '#version 300 es\n' +
    'precision highp float;\n' +
    'uniform sampler2D uTextTexture;\n' +
    'uniform vec2 uResolution;\n' +
    'uniform vec2 uPointer;\n' +
    'uniform float uPointerActive;\n' +
    'uniform float uTime;\n' +
    'uniform float uWarpStrength;\n' +
    'uniform float uWarpScale;\n' +
    'uniform float uSpeed;\n' +
    'uniform float uPointerInfluence;\n' +
    'uniform float uPointerStrength;\n' +
    'uniform float uRefraction;\n' +
    'uniform float uChromatic;\n' +
    'uniform float uRipple;\n' +
    'uniform float uMotion;\n' +
    'uniform float uLens;\n' +
    'uniform float uIntro;\n' +
    'uniform float uReveal;\n' +
    'uniform float uBackdrop;\n' +
    'uniform vec4 uClicks[4];\n' +
    'in vec2 vUv;\n' +
    'out vec4 fragColor;\n' +
    'float hash(vec2 p) {\n' +
    '  p = fract(p * vec2(123.34, 456.21));\n' +
    '  p += dot(p, p + 45.32);\n' +
    '  return fract(p.x * p.y);\n' +
    '}\n' +
    'float noise(vec2 p) {\n' +
    '  vec2 i = floor(p);\n' +
    '  vec2 f = fract(p);\n' +
    '  vec2 u = f * f * (3.0 - 2.0 * f);\n' +
    '  float a = hash(i);\n' +
    '  float b = hash(i + vec2(1.0, 0.0));\n' +
    '  float c = hash(i + vec2(0.0, 1.0));\n' +
    '  float d = hash(i + vec2(1.0, 1.0));\n' +
    '  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);\n' +
    '}\n' +
    'float fbm(vec2 p) {\n' +
    '  float value = 0.0;\n' +
    '  float amplitude = 0.5;\n' +
    '  for (int i = 0; i < 4; i++) {\n' +
    '    value += amplitude * noise(p);\n' +
    '    p *= 2.02;\n' +
    '    amplitude *= 0.5;\n' +
    '  }\n' +
    '  return value;\n' +
    '}\n' +
    'vec4 sampleText(vec2 uv) {\n' +
    '  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {\n' +
    '    return vec4(0.0);\n' +
    '  }\n' +
    '  return texture(uTextTexture, uv);\n' +
    '}\n' +
    'void main() {\n' +
    '  vec2 uv = vUv;\n' +
    '  float aspect = uResolution.x / max(uResolution.y, 1.0);\n' +
    '  float time = uTime * uSpeed;\n' +
    '  float scale = max(uWarpScale, 0.001);\n' +
    '  vec2 drift = vec2(time * 0.055, -time * 0.045);\n' +
    '  float n1 = fbm(uv * scale * 3.1 + drift);\n' +
    '  float n2 = fbm((uv + 19.17) * scale * 3.4 - drift.yx);\n' +
    '  vec2 ambient = (vec2(n1, n2) - 0.5) * (uWarpStrength * 0.045 * uMotion + uIntro * 0.18);\n' +
    '  vec2 pointerDelta = uv - uPointer;\n' +
    '  vec2 aspectDelta = vec2(pointerDelta.x * aspect, pointerDelta.y);\n' +
    '  float dist = length(aspectDelta);\n' +
    '  float radius = max(uPointerInfluence, 0.001);\n' +
    '  float t = clamp(dist / radius, 0.0, 1.0);\n' +
    '  float lens = smoothstep(radius, 0.0, dist) * uPointerActive;\n' +
    '  float bulge = t * (1.0 - t) * (1.0 - t) * 6.75 * uPointerActive;\n' +
    '  vec2 dir = dist > 0.0001 ? vec2(aspectDelta.x / aspect, aspectDelta.y) / dist : vec2(0.0);\n' +
    '  float rippleWave = sin(dist * 28.0 - time * 4.2) * 0.5 + 0.5;\n' +
    '  float rippleRing = (rippleWave - 0.5) * uRipple;\n' +
    '  vec2 pointerWarp = dir * rippleRing * bulge * uPointerStrength * 0.016;\n' +
    '  if (uLens > 1.5) {\n' +
    '    float twist = (1.0 - t) * (1.0 - t) * uPointerActive * uPointerStrength * 2.4;\n' +
    '    float s = sin(twist);\n' +
    '    float c = cos(twist);\n' +
    '    vec2 turned = vec2(aspectDelta.x * c - aspectDelta.y * s, aspectDelta.x * s + aspectDelta.y * c);\n' +
    '    pointerWarp += vec2(turned.x / aspect, turned.y) - pointerDelta;\n' +
    '  } else {\n' +
    '    float side = uLens > 0.5 ? -1.0 : 1.0;\n' +
    '    pointerWarp -= dir * side * bulge * uPointerStrength * 0.045;\n' +
    '  }\n' +
    '  vec2 shock = vec2(0.0);\n' +
    '  float shockLight = 0.0;\n' +
    '  for (int i = 0; i < 4; i++) {\n' +
    '    vec4 click = uClicks[i];\n' +
    '    if (click.w <= 0.0) continue;\n' +
    '    vec2 clickDelta = uv - click.xy;\n' +
    '    vec2 clickAspect = vec2(clickDelta.x * aspect, clickDelta.y);\n' +
    '    float clickDist = length(clickAspect);\n' +
    '    float age = click.z;\n' +
    '    float offset = (clickDist - age * 0.9) / (0.06 + age * 0.06);\n' +
    '    float fade = 1.0 - smoothstep(0.0, 1.6, age);\n' +
    '    float energy = exp(-offset * offset) * fade * smoothstep(0.0, 0.08, age) * click.w;\n' +
    '    vec2 clickDir = clickDist > 0.0001 ? vec2(clickAspect.x / aspect, clickAspect.y) / clickDist : vec2(0.0);\n' +
    '    shock -= clickDir * offset * energy * 0.09;\n' +
    '    shockLight += energy;\n' +
    '  }\n' +
    '  vec2 bend = pointerWarp + shock;\n' +
    '  vec2 rest = uv + ambient;\n' +
    '  vec2 splitDir = ambient + bend;\n' +
    '  float splitLen = length(splitDir);\n' +
    '  splitDir = splitLen > 0.00001 ? splitDir / splitLen : vec2(0.7071, 0.7071);\n' +
    '  vec2 split = splitDir * uRefraction * 0.16 * (0.35 + lens * 1.65 + uIntro * 3.0);\n' +
    '  float dispersion = uChromatic * 0.5;\n' +
    '  vec3 ink = vec3(0.0);\n' +
    '  vec3 cover = vec3(0.0);\n' +
    '  vec3 weight = vec3(0.0);\n' +
    '  for (int i = 0; i < 7; i++) {\n' +
    '    float k = 1.0 - float(i) / 3.0;\n' +
    '    vec4 tap = sampleText(rest + bend * (1.0 + dispersion * k) + split * k);\n' +
    '    vec3 band = vec3(max(k, 0.0), 1.0 - abs(k), max(-k, 0.0));\n' +
    '    ink += tap.rgb * band;\n' +
    '    cover += tap.a * band;\n' +
    '    weight += band;\n' +
    '  }\n' +
    '  ink /= weight;\n' +
    '  cover /= weight;\n' +
    '  float a = max(max(cover.r, cover.g), cover.b);\n' +
    '  vec3 color = ink + (a - cover) * uBackdrop;\n' +
    '  color = min(color + (lens + shockLight * 0.5) * cover.g * 0.055, vec3(a));\n' +
    '  fragColor = vec4(color, a) * uReveal;\n' +
    '}\n';

  function getFontValue(value) { return typeof value === 'number' ? value + 'px' : value; }
  function smooth(value) { return value * value * (3 - 2 * value); }

  function getLuminance(color) {
    var probe = document.createElement('canvas');
    probe.width = 1;
    probe.height = 1;
    var ctx = probe.getContext('2d', { willReadFrequently: true });
    if (!ctx) return 1;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 1, 1);
    var d = ctx.getImageData(0, 0, 1, 1).data;
    return (0.2126 * d[0] + 0.7152 * d[1] + 0.0722 * d[2]) / 255;
  }

  function measureLine(ctx, line, letterSpacing) {
    var chars = Array.from(line);
    var textWidth = chars.reduce(function (w, ch) { return w + ctx.measureText(ch).width; }, 0);
    return textWidth + Math.max(0, chars.length - 1) * letterSpacing;
  }

  function drawLine(ctx, line, x, y, letterSpacing) {
    var chars = Array.from(line);
    var cursor = x - measureLine(ctx, line, letterSpacing) / 2;
    chars.forEach(function (ch, index) {
      ctx.fillText(ch, cursor, y);
      cursor += ctx.measureText(ch).width + (index === chars.length - 1 ? 0 : letterSpacing);
    });
  }

  function buildTextCanvas(opts) {
    var container = opts.container, width = opts.width, height = opts.height, dpr = opts.dpr, props = opts.props;
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(width * dpr));
    canvas.height = Math.max(1, Math.floor(height * dpr));
    var ctx = canvas.getContext('2d');
    if (!ctx) return { canvas: canvas, ink: props.color };

    var probe = document.createElement('span');
    probe.textContent = props.text;
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    probe.style.pointerEvents = 'none';
    probe.style.whiteSpace = 'pre';
    probe.style.inset = '0 auto auto 0';
    probe.style.color = props.color;
    probe.style.fontFamily = props.fontFamily;
    probe.style.fontSize = getFontValue(props.fontSize);
    probe.style.fontWeight = String(props.fontWeight);
    probe.style.letterSpacing = getFontValue(props.letterSpacing);
    probe.style.lineHeight = typeof props.lineHeight === 'number' ? String(props.lineHeight) : props.lineHeight;
    container.appendChild(probe);
    var computed = window.getComputedStyle(probe);
    var fontSizePx = parseFloat(computed.fontSize) || 96;
    var ink = computed.color || props.color;
    var fontFamily = computed.fontFamily || 'sans-serif';
    var fontWeight = computed.fontWeight || String(props.fontWeight);
    var letterSpacing = computed.letterSpacing === 'normal' ? 0 : parseFloat(computed.letterSpacing) || 0;
    var lineHeight = parseFloat(computed.lineHeight);
    if (!Number.isFinite(lineHeight)) {
      lineHeight = fontSizePx * (typeof props.lineHeight === 'number' ? props.lineHeight : 0.92);
    }
    probe.remove();

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = ink;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    var lines = String(props.text || '').split('\n');
    function applyFont() { ctx.font = fontWeight + ' ' + fontSizePx + 'px ' + fontFamily; }
    applyFont();
    var maxWidth = width * 0.86;
    var maxHeight = height * 0.78;
    var widest = Math.max.apply(null, lines.map(function (line) { return measureLine(ctx, line, letterSpacing); }).concat([1]));
    var blockHeight = Math.max(lineHeight * lines.length, 1);
    var fit = Math.min(1, maxWidth / widest, maxHeight / blockHeight);
    if (fit < 1) {
      fontSizePx *= fit;
      letterSpacing *= fit;
      lineHeight *= fit;
      applyFont();
    }
    var startY = height / 2 - (lineHeight * (lines.length - 1)) / 2;
    lines.forEach(function (line, index) {
      drawLine(ctx, line, width / 2, startY + index * lineHeight, letterSpacing);
    });
    return { canvas: canvas, ink: ink };
  }

  /* options: text, color, fontSize, fontWeight, fontFamily, letterSpacing,
     lineHeight, warpStrength, warpScale, speed, pointerInfluence,
     pointerStrength, refraction, chromatic, ripple, clickRipple,
     idleDrift, lens, intro */
  function createWarpText(container, options) {
    var props = {
      text: 'EasyDownload',
      color: 'currentColor',
      fontSize: 'clamp(3rem, 10vw, 9rem)',
      fontWeight: 800,
      fontFamily: 'inherit',
      letterSpacing: '-0.06em',
      lineHeight: 0.9,
      warpStrength: 0.08,
      warpScale: 1.7,
      speed: 0.55,
      pointerInfluence: 0.42,
      pointerStrength: 0.38,
      refraction: 0.018,
      chromatic: 0,
      ripple: true,
      clickRipple: true,
      idleDrift: 0.2,
      lens: 'bulge',
      intro: true
    };
    if (options) {
      Object.keys(options).forEach(function (k) { props[k] = options[k]; });
    }

    var fallback = container.querySelector('.warp-text__fallback');
    function showFallback() {
      if (fallback) fallback.hidden = false;
      container.classList.add('warp-text--failed');
    }

    var canvas = document.createElement('canvas');
    canvas.style.position = 'absolute';
    canvas.style.inset = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.display = 'block';
    canvas.setAttribute('aria-hidden', 'true');

    var gl;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: true, premultipliedAlpha: true, antialias: true,
        powerPreference: 'default'
      });
    } catch (e) { gl = null; }
    if (!gl) {
      showFallback();
      return { destroy: function () {} };
    }
    container.appendChild(canvas);
    if (fallback) fallback.hidden = true;

    function compileShader(type, source) {
      var shader = gl.createShader(type);
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    }
    var vs = compileShader(gl.VERTEX_SHADER, VERTEX);
    var fs = compileShader(gl.FRAGMENT_SHADER, FRAGMENT);
    if (!vs || !fs) {
      showFallback();
      return { destroy: function () {} };
    }
    var program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      showFallback();
      return { destroy: function () {} };
    }
    gl.useProgram(program);

    // Fullscreen triangle (ogl Triangle equivalent)
    var vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    var positions = new Float32Array([-1, -1, 3, -1, -1, 3]);
    var uvs = new Float32Array([0, 0, 2, 0, 0, 2]);
    var posBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
    var posLoc = gl.getAttribLocation(program, 'position');
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
    var uvBuffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, uvBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, uvs, gl.STATIC_DRAW);
    var uvLoc = gl.getAttribLocation(program, 'uv');
    gl.enableVertexAttribArray(uvLoc);
    gl.vertexAttribPointer(uvLoc, 2, gl.FLOAT, false, 0, 0);

    // Text texture
    var texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

    function uniformLoc(name) { return gl.getUniformLocation(program, name); }
    var U = {
      textTexture: uniformLoc('uTextTexture'),
      resolution: uniformLoc('uResolution'),
      pointer: uniformLoc('uPointer'),
      pointerActive: uniformLoc('uPointerActive'),
      time: uniformLoc('uTime'),
      warpStrength: uniformLoc('uWarpStrength'),
      warpScale: uniformLoc('uWarpScale'),
      speed: uniformLoc('uSpeed'),
      pointerInfluence: uniformLoc('uPointerInfluence'),
      pointerStrength: uniformLoc('uPointerStrength'),
      refraction: uniformLoc('uRefraction'),
      chromatic: uniformLoc('uChromatic'),
      ripple: uniformLoc('uRipple'),
      motion: uniformLoc('uMotion'),
      lens: uniformLoc('uLens'),
      intro: uniformLoc('uIntro'),
      reveal: uniformLoc('uReveal'),
      backdrop: uniformLoc('uBackdrop'),
      clicks: uniformLoc('uClicks[0]')
    };
    gl.uniform1i(U.textTexture, 0);
    gl.uniform1f(U.warpStrength, props.warpStrength);
    gl.uniform1f(U.warpScale, props.warpScale);
    gl.uniform1f(U.speed, props.speed);
    gl.uniform1f(U.pointerInfluence, props.pointerInfluence);
    gl.uniform1f(U.pointerStrength, props.pointerStrength);
    gl.uniform1f(U.refraction, props.refraction);
    gl.uniform1f(U.chromatic, props.chromatic);
    gl.uniform1f(U.ripple, props.ripple ? 1 : 0);
    gl.uniform1f(U.lens, LENS_MODES[props.lens] != null ? LENS_MODES[props.lens] : 0);
    gl.clearColor(0, 0, 0, 0);
    gl.disable(gl.DEPTH_TEST);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    var reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var raf = 0;
    var disposed = false;
    var contextLost = false;
    var visible = true;
    var pageVisible = !document.hidden;
    var rasterVersion = 0;
    var textReady = false;
    var introProgress = props.intro && !reduceMotion ? 0 : 1;
    var lastFrame = 0;
    var frame = 0;
    var lastInk = '';
    var startTime = performance.now();
    var pointer = { x: 0.5, y: 0.5, tx: 0.5, ty: 0.5, active: 0, activeTarget: 0 };
    var clicks = [];
    for (var ci = 0; ci < MAX_CLICKS; ci++) clicks.push([0.5, 0.5, 0, 0]);
    var clickSlot = 0;

    function renderOnce() {
      if (disposed || contextLost) return;
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.bindVertexArray(vao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    function rasterize() {
      var version = ++rasterVersion;
      var doRaster = function () {
        if (disposed || contextLost || version !== rasterVersion) return;
        var rect = container.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        var dpr = Math.min(window.devicePixelRatio || 1, 2);
        lastInk = window.getComputedStyle(container).color;
        var raster = buildTextCanvas({
          container: container, width: rect.width, height: rect.height, dpr: dpr, props: props
        });
        gl.bindTexture(gl.TEXTURE_2D, texture);
        // Canvas 是左上原点，WebGL 纹理是左下原点：不翻 Y 字会上下颠倒
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, raster.canvas);
        gl.uniform1f(U.backdrop, getLuminance(raster.ink) < 0.5 ? 1 : 0);
        textReady = true;
        renderOnce();
      };
      if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(doRaster).catch(function () { doRaster(); });
      } else {
        doRaster();
      }
    }

    function resize() {
      if (disposed || contextLost) return;
      var rect = container.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var w = Math.max(1, Math.floor(rect.width * dpr));
      var h = Math.max(1, Math.floor(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.uniform2f(U.resolution, gl.drawingBufferWidth, gl.drawingBufferHeight);
      renderOnce();
      rasterize();
    }

    function onPointerMove(event) {
      if (event.pointerType === 'touch') return;
      var rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      pointer.tx = (event.clientX - rect.left) / rect.width;
      pointer.ty = 1 - (event.clientY - rect.top) / rect.height;
      pointer.activeTarget = 1;
    }
    function onPointerLeave() { pointer.activeTarget = 0; }
    function onPointerDown(event) {
      if (!props.clickRipple) return;
      var rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      var click = clicks[clickSlot];
      clickSlot = (clickSlot + 1) % clicks.length;
      click[0] = (event.clientX - rect.left) / rect.width;
      click[1] = 1 - (event.clientY - rect.top) / rect.height;
      click[2] = 0;
      click[3] = reduceMotion ? 0.35 : 1;
    }
    function onContextLost(event) {
      event.preventDefault();
      contextLost = true;
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      showFallback();
    }
    function onVisibility() {
      pageVisible = !document.hidden;
      if (pageVisible && visible && !raf) raf = requestAnimationFrame(loop);
      if (!pageVisible && raf) { cancelAnimationFrame(raf); raf = 0; }
    }
    var mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
    function onReducedMotion(event) {
      reduceMotion = event.matches;
      if (reduceMotion) introProgress = 1;
      gl.uniform1f(U.motion, reduceMotion ? 0 : 1);
      renderOnce();
    }

    function loop(now) {
      if (disposed || contextLost) return;
      var elapsed = (now - startTime) * 0.001;
      var delta = lastFrame ? Math.min(now - lastFrame, 50) : 16;
      lastFrame = now;
      frame += 1;
      if (textReady && introProgress < 1) introProgress = Math.min(1, introProgress + delta / INTRO_MS);
      var settle = 1 - introProgress;
      if (textReady && frame % 15 === 0 && window.getComputedStyle(container).color !== lastInk) rasterize();

      var drift = Math.min(Math.max(props.idleDrift, 0), 1);
      var engaged = pointer.activeTarget > 0;
      var idleX = 0.5 + Math.sin(elapsed * 0.33) * (0.08 + drift * 0.2);
      var idleY = 0.5 + Math.cos(elapsed * 0.27) * (0.06 + drift * 0.2);
      var follow = 1 - Math.exp(-delta / (engaged ? 130 : 470));
      pointer.x += ((engaged ? pointer.tx : idleX) - pointer.x) * follow;
      pointer.y += ((engaged ? pointer.ty : idleY) - pointer.y) * follow;
      pointer.active += ((engaged ? 1 : drift) - pointer.active) * (1 - Math.exp(-delta / 270));

      var flatClicks = new Float32Array(MAX_CLICKS * 4);
      clicks.forEach(function (click, i) {
        if (click[3] <= 0) return;
        click[2] += delta / 1000;
        if (click[2] > RIPPLE_LIFE) click[3] = 0;
        flatClicks[i * 4] = click[0];
        flatClicks[i * 4 + 1] = click[1];
        flatClicks[i * 4 + 2] = click[2];
        flatClicks[i * 4 + 3] = click[3];
      });

      gl.uniform2f(U.pointer, pointer.x, pointer.y);
      gl.uniform1f(U.pointerActive, reduceMotion ? pointer.active * 0.35 : pointer.active);
      gl.uniform1f(U.time, reduceMotion ? 0 : elapsed);
      gl.uniform1f(U.intro, settle * settle * settle);
      gl.uniform1f(U.reveal, textReady ? smooth(Math.min(1, introProgress / 0.45)) : 0);
      gl.uniform1f(U.motion, reduceMotion ? 0 : 1);
      gl.uniform4fv(U.clicks, flatClicks);
      renderOnce();
      raf = requestAnimationFrame(loop);
    }

    var resizeObserver = new ResizeObserver(resize);
    resizeObserver.observe(container);
    var intersectionObserver = new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      if (visible && pageVisible && !raf) raf = requestAnimationFrame(loop);
      if (!visible && raf) { cancelAnimationFrame(raf); raf = 0; }
    }, { threshold: 0 });
    intersectionObserver.observe(container);

    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('webglcontextlost', onContextLost, false);
    document.addEventListener('visibilitychange', onVisibility);
    if (mediaQuery && mediaQuery.addEventListener) mediaQuery.addEventListener('change', onReducedMotion);

    resize();
    raf = requestAnimationFrame(loop);

    return {
      rasterize: rasterize,
      destroy: function () {
        disposed = true;
        if (raf) cancelAnimationFrame(raf);
        resizeObserver.disconnect();
        intersectionObserver.disconnect();
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('webglcontextlost', onContextLost);
        document.removeEventListener('visibilitychange', onVisibility);
        if (mediaQuery && mediaQuery.removeEventListener) mediaQuery.removeEventListener('change', onReducedMotion);
        try {
          gl.deleteTexture(texture);
          gl.deleteBuffer(posBuffer);
          gl.deleteBuffer(uvBuffer);
          gl.deleteVertexArray(vao);
          gl.deleteProgram(program);
          gl.getExtension('WEBGL_lose_context').loseContext();
        } catch (e) { /* already gone */ }
        if (canvas.parentNode === container) container.removeChild(canvas);
        if (fallback) fallback.hidden = false;
      }
    };
  }

  window.createWarpText = createWarpText;
})();
