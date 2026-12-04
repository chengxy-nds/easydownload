/* ElectricBorder — vanilla JS port of the React Bits ElectricBorder.
   Raw WebGL2 (no dependencies): electric current strands crackle along
   the border of the wrapped element, surge near the cursor, and send a
   jolt around the edge on click. Desktop only in this site. */

(function () {
  'use strict';

  var ARCS = 4;
  var PULSES = 3;
  var MARGIN = 64;
  var PIXEL_BUDGET = 3e6;
  var SURGE_SPEED = 560;
  var HALF_PI = Math.PI / 2;

  var VERTEX = '#version 300 es\n' +
    'const vec2 corners[3] = vec2[3](vec2(-1.0, -1.0), vec2(3.0, -1.0), vec2(-1.0, 3.0));\n' +
    'void main() {\n' +
    '  gl_Position = vec4(corners[gl_VertexID], 0.0, 1.0);\n' +
    '}';

  /* Fragment shader copied from the React Bits source (PULSES=3, ARCS=4). */
  var FRAGMENT = '#version 300 es\n' +
    'precision highp float;\n' +
    'precision highp int;\n' +
    'uniform vec2 uSize;\n' +
    'uniform float uRatio;\n' +
    'uniform vec2 uCenter;\n' +
    'uniform vec2 uHalf;\n' +
    'uniform float uRadius;\n' +
    'uniform vec3 uParam;\n' +
    'uniform float uPerimeter;\n' +
    'uniform vec4 uCells;\n' +
    'uniform vec2 uSoft;\n' +
    'uniform float uTime;\n' +
    'uniform float uPower;\n' +
    'uniform float uReveal;\n' +
    'uniform vec3 uHover;\n' +
    'uniform float uHoverRadius;\n' +
    'uniform vec4 uPulses[3];\n' +
    'uniform vec3 uCore;\n' +
    'uniform vec3 uGlowColor;\n' +
    'uniform float uIntensity;\n' +
    'uniform float uGlow;\n' +
    'uniform float uThickness;\n' +
    'uniform float uStrands;\n' +
    'uniform float uChaos;\n' +
    'uniform float uSpread;\n' +
    'uniform float uFlicker;\n' +
    'uniform float uInk;\n' +
    'uniform vec4 uArcEnds[4];\n' +
    'uniform vec4 uArcShape[4];\n' +
    'out vec4 fragColor;\n' +
    'uint scramble(uint x) {\n' +
    '  x ^= x >> 16u;\n' +
    '  x *= 0x7feb352du;\n' +
    '  x ^= x >> 15u;\n' +
    '  x *= 0x846ca68bu;\n' +
    '  x ^= x >> 16u;\n' +
    '  return x;\n' +
    '}\n' +
    'vec2 slant(uint x, uint y, uint seed) {\n' +
    '  uint h = scramble(x * 0x8da6b343u + y * 0xd8163841u + seed * 0xcb1ab31fu);\n' +
    '  return vec2(uvec2(h, h >> 8u) & 255u) / 127.5 - 1.0;\n' +
    '}\n' +
    'vec2 ring(vec2 p, float period, uint seed) {\n' +
    '  vec2 i = floor(p);\n' +
    '  vec2 f = p - i;\n' +
    '  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);\n' +
    '  float du = 30.0 * f.x * f.x * (f.x * (f.x - 2.0) + 1.0);\n' +
    '  uint x0 = uint(mod(i.x, period));\n' +
    '  uint x1 = uint(mod(i.x + 1.0, period));\n' +
    '  uint y0 = uint(i.y + 65536.0);\n' +
    '  vec2 ga = slant(x0, y0, seed);\n' +
    '  vec2 gb = slant(x1, y0, seed);\n' +
    '  vec2 gc = slant(x0, y0 + 1u, seed);\n' +
    '  vec2 gd = slant(x1, y0 + 1u, seed);\n' +
    '  float va = dot(ga, f);\n' +
    '  float vb = dot(gb, f - vec2(1.0, 0.0));\n' +
    '  float vc = dot(gc, f - vec2(0.0, 1.0));\n' +
    '  float vd = dot(gd, f - vec2(1.0, 1.0));\n' +
    '  float k = va - vb - vc + vd;\n' +
    '  float value = va + u.x * (vb - va) + u.y * (vc - va) + u.x * u.y * k;\n' +
    '  float gx = ga.x + u.x * (gb.x - ga.x) + u.y * (gc.x - ga.x) + u.x * u.y * (ga.x - gb.x - gc.x + gd.x);\n' +
    '  return vec2(value, gx + du * (vb - va + u.y * k));\n' +
    '}\n' +
    'float wobble(float x, uint seed) {\n' +
    '  return ring(vec2(x, 0.5), 1048576.0, seed).x;\n' +
    '}\n' +
    'vec2 frameAt(vec2 p) {\n' +
    '  vec2 inner = max(uHalf - uRadius, 0.0);\n' +
    '  vec2 q = abs(p) - inner;\n' +
    '  float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - uRadius;\n' +
    '  float quarter = uPerimeter * 0.25;\n' +
    '  vec2 v = abs(p) - uParam.xy;\n' +
    '  float t;\n' +
    '  if (v.x > 0.0 && v.y > 0.0) t = uParam.x + uParam.z * atan(v.x, v.y);\n' +
    '  else if (v.x > v.y) t = uParam.x + 1.5707963 * uParam.z + uParam.y - abs(p.y);\n' +
    '  else t = abs(p.x);\n' +
    '  t = clamp(t, 0.0, quarter);\n' +
    '  float s = p.x >= 0.0 ? (p.y < 0.0 ? t : 2.0 * quarter - t) : (p.y < 0.0 ? 4.0 * quarter - t : 2.0 * quarter + t);\n' +
    '  return vec2(s, d);\n' +
    '}\n' +
    'vec2 glowShape(float line, float spread, float w) {\n' +
    '  float x = abs(line);\n' +
    '  float y = abs(spread);\n' +
    '  return vec2(exp(-x * x / (w * w * 0.5)) + exp(-y / (w * 2.2)) * 0.6, exp(-y / (w * 4.5)) * 0.5);\n' +
    '}\n' +
    'void addArc(vec2 p, vec4 ends, vec4 info, float t, inout vec3 light, inout float energy, inout float hot) {\n' +
    '  if (info.y < 0.002) return;\n' +
    '  vec2 ab = ends.zw - ends.xy;\n' +
    '  float len = max(length(ab), 1.0);\n' +
    '  vec2 dir = ab / len;\n' +
    '  vec2 rel = p - ends.xy;\n' +
    '  float along = dot(rel, dir);\n' +
    '  float side = dot(rel, vec2(-dir.y, dir.x));\n' +
    '  float margin = abs(info.x) + (0.6 + uChaos) * (2.0 + len * 0.08) + uThickness * 12.0 + 10.0;\n' +
    '  if (along < -margin || along > len + margin || abs(side) > margin) return;\n' +
    '  float u = clamp(along / len, 0.0, 1.0);\n' +
    '  float taper = sin(3.14159265 * u);\n' +
    '  float settle = smoothstep(0.0, 0.15, u) * smoothstep(1.0, 0.85, u);\n' +
    '  float bendSlope = 3.14159265 / len * cos(3.14159265 * u) * settle;\n' +
    '  float beyond = max(-along, 0.0) + max(along - len, 0.0);\n' +
    '  for (int c = 0; c < 2; c++) {\n' +
    '    uint seed = uint(info.z * 131.0) + uint(c) * 29u + 7u;\n' +
    '    float jag = 0.0;\n' +
    '    float jagSlope = 0.0;\n' +
    '    float wave = max(len * 0.3, 14.0);\n' +
    '    float weight = (0.6 + uChaos) * (1.5 + len * 0.05) * (c == 0 ? 1.0 : 1.5);\n' +
    '    for (int o = 0; o < 3; o++) {\n' +
    '      vec2 n = ring(vec2(along / wave + info.z * 3.0, t * (1.4 + float(o) * 1.1)), 1048576.0, seed + uint(o));\n' +
    '      jag += n.x * weight;\n' +
    '      jagSlope += n.y * weight / wave;\n' +
    '      wave *= 0.42;\n' +
    '      weight *= 0.4;\n' +
    '    }\n' +
    '    float offset = (info.x + jag) * taper;\n' +
    '    float offsetSlope = (info.x + jag) * bendSlope + jagSlope * taper * settle;\n' +
    '    float across = (side - offset) / sqrt(1.0 + offsetSlope * offsetSlope);\n' +
    '    float gap = length(vec2(beyond, across));\n' +
    '    float w = uThickness * (c == 0 ? 0.9 : 0.6);\n' +
    '    vec2 g = glowShape(gap, gap, w);\n' +
    '    float k = info.y * (c == 0 ? 1.0 : 0.45);\n' +
    '    light += (uCore * g.x + uGlowColor * g.y * uGlow) * k;\n' +
    '    energy += (g.x + g.y * uGlow) * k;\n' +
    '    hot += exp(-gap * gap / (w * w * 0.16)) * k * (c == 0 ? 1.0 : 0.0);\n' +
    '  }\n' +
    '}\n' +
    'void main() {\n' +
    '  vec2 p = vec2(gl_FragCoord.x / uRatio, uSize.y - gl_FragCoord.y / uRatio);\n' +
    '  vec2 frame = frameAt(p - uCenter);\n' +
    '  float s = frame.x;\n' +
    '  float d = frame.y;\n' +
    '  float t = uTime;\n' +
    '  vec3 light = vec3(0.0);\n' +
    '  float energy = 0.0;\n' +
    '  float hot = 0.0;\n' +
    '  float along = min(s, uPerimeter - s);\n' +
    '  float front = uReveal * (uPerimeter * 0.5 + 80.0);\n' +
    '  float shown = smoothstep(front, front - 70.0, along) * uPower;\n' +
    '  float flare = uReveal < 1.0 ? exp(-pow((along - front + 30.0) / 26.0, 2.0)) * uPower : 0.0;\n' +
    '  vec2 toHover = p - uHover.xy;\n' +
    '  float heat = uHover.z * exp(-dot(toHover, toHover) / (uHoverRadius * uHoverRadius));\n' +
    '  float surge = 0.0;\n' +
    '  for (int i = 0; i < 3; i++) {\n' +
    '    vec4 pulse = uPulses[i];\n' +
    '    if (pulse.z <= 0.0) continue;\n' +
    '    float gap = abs(s - pulse.x);\n' +
    '    gap = min(gap, uPerimeter - gap);\n' +
    '    float wave = (gap - pulse.y * 560.0) / 46.0;\n' +
    '    surge += exp(-wave * wave) * pulse.z * exp(-pulse.y * 1.2);\n' +
    '  }\n' +
    '  heat = min(heat * 0.7 + surge * 0.8 + flare * 0.6, 1.2);\n' +
    '  vec2 inset = min(p, uSize - p);\n' +
    '  float frameFade = smoothstep(0.0, 14.0, min(inset.x, inset.y));\n' +
    '  float edge = abs(d);\n' +
    '  float inward = d < 0.0 ? exp(d / 14.0) : 1.0;\n' +
    '  float bloom = (exp(-edge / 3.0) * 0.1 + exp(-edge / 16.0) * 0.05 * inward) * uGlow * (1.0 + heat * 0.6) * shown;\n' +
    '  light += uGlowColor * bloom;\n' +
    '  energy += bloom;\n' +
    '  float bendAmp = uSpread * 16.0 * (1.0 + heat * 0.35);\n' +
    '  float rippleAmp = uSpread * 6.0 * (1.0 + heat * 0.3);\n' +
    '  float crinkleAmp = uChaos * 4.5 * (1.0 + heat * 0.3);\n' +
    '  float squeeze = min(1.0, 34.0 / max((bendAmp + rippleAmp) * 1.6 + crinkleAmp, 1e-3));\n' +
    '  bendAmp *= squeeze;\n' +
    '  rippleAmp *= squeeze;\n' +
    '  crinkleAmp *= squeeze;\n' +
    '  float reach = (bendAmp * 1.9 + rippleAmp + crinkleAmp * 1.6) * 1.3 + uThickness * 14.0 + 8.0;\n' +
    '  if (edge < reach && shown > 0.0) {\n' +
    '    float fade = smoothstep(reach, reach * 0.55, edge);\n' +
    '    float count = min(uStrands + heat * 1.2, 6.0);\n' +
    '    float slopeScale = 1.0 / uPerimeter;\n' +
    '    for (int i = 0; i < 6; i++) {\n' +
    '      float fi = float(i);\n' +
    '      if (fi >= ceil(count)) break;\n' +
    '      float present = clamp(count - fi, 0.0, 1.0);\n' +
    '      uint seed = uint(i) * 7u + 3u;\n' +
    '      float lead = i == 0 ? 1.0 : 0.0;\n' +
    '      float range = mix(1.35 + fi * 0.18, 0.7, lead);\n' +
    '      float x = s * slopeScale;\n' +
    '      vec2 a = ring(vec2(x * uCells.x, t * 0.7 + fi * 3.1), uCells.x, seed);\n' +
    '      vec2 b = ring(vec2(x * uCells.y, t * 1.9 + fi * 1.7), uCells.y, seed + 1u);\n' +
    '      vec2 c = ring(vec2(x * uCells.z, t * 4.6 + fi * 0.9), uCells.z, seed + 2u);\n' +
    '      vec2 e = ring(vec2(x * uCells.w, t * 6.8), uCells.w, seed + 3u);\n' +
    '      float offset = (a.x * bendAmp + b.x * rippleAmp) * range + (c.x + e.x * 0.35) * crinkleAmp;\n' +
    '      float slope = ((a.y * uCells.x * bendAmp + b.y * uCells.y * rippleAmp) * range + (c.y * uCells.z + e.y * 0.35 * uCells.w) * crinkleAmp) * slopeScale;\n' +
    '      float drift = lead > 0.5 ? 0.0 : wobble(fi * 7.3, seed + 9u) * 2.5 * uSpread;\n' +
    '      offset += drift;\n' +
    '      float across = (d - offset) / sqrt(1.0 + slope * slope);\n' +
    '      float spread = d - a.x * bendAmp * range - drift;\n' +
    '      float swell = 0.5 + 0.5 * ring(vec2(x * uSoft.y, t * 2.0 + fi * 5.1), uSoft.y, seed + 8u).x;\n' +
    '      float w = uThickness * mix(0.55, 1.0, lead) * (0.5 + swell);\n' +
    '      float vis = mix(0.3 + 0.45 * smoothstep(-0.25, 0.2, ring(vec2(x * uSoft.x, t * 0.5 + fi * 3.7), uSoft.x, seed + 5u).x), 1.0, lead);\n' +
    '      float spark = 1.0 - uFlicker * 0.3 * (0.5 + 0.5 * wobble(t * 13.0 + fi * 2.3, seed + 6u));\n' +
    '      float weight = max(vis, heat * 0.6) * spark * fade * present * (0.7 + 0.6 * swell);\n' +
    '      vec2 g = glowShape(across, spread, w) * weight;\n' +
    '      g.y *= inward;\n' +
    '      float haze = uGlow * (1.0 + heat * 0.5) * (1.0 - uInk * 0.7);\n' +
    '      light += uCore * g.x + uGlowColor * g.y * haze;\n' +
    '      energy += g.x + g.y * haze;\n' +
    '      hot += exp(-across * across / (w * w * 0.16)) * lead * weight;\n' +
    '    }\n' +
    '    light *= shown;\n' +
    '    energy *= shown;\n' +
    '    hot *= shown;\n' +
    '  }\n' +
    '  for (int i = 0; i < 4; i++) addArc(p, uArcEnds[i], uArcShape[i], t, light, energy, hot);\n' +
    '  float breath = 1.0 + uFlicker * 0.5 * wobble(t * 4.6 + 7.0, 3u);\n' +
    '  float gain = uIntensity * breath * (1.0 + heat * 0.25) * 1.4;\n' +
    '  light *= frameFade;\n' +
    '  energy *= frameFade;\n' +
    '  hot *= frameFade;\n' +
    '  float alpha = 1.0 - exp(-energy * gain);\n' +
    '  vec3 color = mix(1.0 - exp(-light * gain), alpha * light / max(energy, 1e-4), uInk);\n' +
    '  color = mix(color, vec3(alpha), clamp(hot, 0.0, 1.0) * uInk * 0.85);\n' +
    '  float grain = (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;\n' +
    '  alpha = clamp(alpha + grain, 0.0, 1.0);\n' +
    '  fragColor = vec4(clamp(color + grain, 0.0, alpha), alpha);\n' +
    '}';

  function clamp(value, min, max) { return Math.min(max, Math.max(min, value)); }

  function parseColor(value) {
    var text = String(value || '').trim();
    var hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
    if (hex) {
      var full = hex[1].length === 3 ? hex[1].replace(/./g, function (d) { return d + d; }) : hex[1];
      return [0, 2, 4].map(function (i) { return parseInt(full.slice(i, i + 2), 16) / 255; });
    }
    var rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(text);
    if (rgb) return [rgb[1], rgb[2], rgb[3]].map(function (c) { return clamp(parseFloat(c) / 255, 0, 1); });
    if (typeof document !== 'undefined') {
      var context = document.createElement('canvas').getContext('2d');
      if (context) {
        context.fillStyle = '#000000';
        context.fillStyle = text;
        var normal = String(context.fillStyle);
        if (normal !== '#000000' || /^(#0{3}|#0{6}|black)$/i.test(text)) return parseColor(normal);
      }
    }
    return [0.49, 0.98, 1];
  }

  function compile(gl, type, source) {
    var shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      gl.deleteShader(shader);
      return null;
    }
    return shader;
  }

  function linkProgram(gl) {
    var vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
    var fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    var program = vertex && fragment ? gl.createProgram() : null;
    if (!vertex || !fragment || !program) {
      if (vertex) gl.deleteShader(vertex);
      if (fragment) gl.deleteShader(fragment);
      return null;
    }
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }
    var uniforms = {};
    var count = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
    for (var i = 0; i < count; i++) {
      var info = gl.getActiveUniform(program, i);
      if (info) uniforms[info.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(program, info.name);
    }
    return { program: program, uniforms: uniforms };
  }

  function roundBox(x, y, hx, hy, r) {
    var qx = Math.abs(x) - (hx - r);
    var qy = Math.abs(y) - (hy - r);
    return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r;
  }

  function pathOf(width, height, radius, offset) {
    var hx = Math.max(1, width / 2 + offset);
    var hy = Math.max(1, height / 2 + offset);
    var r = clamp(radius + offset, 0, Math.min(hx, hy));
    var vr = Math.min(r + 48, Math.min(hx, hy));
    var ax = hx - vr;
    var ay = hy - vr;
    var quarter = ax + ay + HALF_PI * vr;
    return { hx: hx, hy: hy, r: r, vr: vr, ax: ax, ay: ay, quarter: quarter, perimeter: quarter * 4 };
  }

  function pointOn(path, s) {
    var hx = path.hx, hy = path.hy, r = path.r, vr = path.vr, ax = path.ax, ay = path.ay;
    var quarter = path.quarter, perimeter = path.perimeter;
    var u = ((s % perimeter) + perimeter) % perimeter;
    var part = Math.min(3, Math.floor(u / quarter));
    var rest = u - part * quarter;
    var local = part % 2 ? quarter - rest : rest;
    var x, y;
    if (local <= ax) {
      x = local; y = -hy;
    } else if (local <= ax + HALF_PI * vr) {
      var angle = vr > 0 ? (local - ax) / vr : 0;
      var dx = Math.sin(angle);
      var dy = -Math.cos(angle);
      var low = 0, high = vr + r + 2;
      for (var step = 0; step < 18; step++) {
        var mid = (low + high) / 2;
        if (roundBox(ax + dx * mid, -ay + dy * mid, hx, hy, r) < 0) low = mid;
        else high = mid;
      }
      x = ax + dx * low;
      y = -ay + dy * low;
    } else {
      x = hx;
      y = -ay + (local - ax - HALF_PI * vr);
    }
    var flipX = part >= 2 ? -1 : 1;
    var flipY = part === 1 || part === 2 ? -1 : 1;
    var px = x * flipX;
    var py = y * flipY;
    var nx = roundBox(px + 0.5, py, hx, hy, r) - roundBox(px - 0.5, py, hx, hy, r);
    var ny = roundBox(px, py + 0.5, hx, hy, r) - roundBox(px, py - 0.5, hx, hy, r);
    var len = Math.hypot(nx, ny) || 1;
    return { x: px, y: py, nx: nx / len, ny: ny / len };
  }

  function nearestOn(path, x, y) {
    var ax = path.ax, ay = path.ay, vr = path.vr, quarter = path.quarter;
    var qx = Math.abs(x) - ax;
    var qy = Math.abs(y) - ay;
    var t;
    if (qx > 0 && qy > 0) t = ax + vr * Math.atan2(qx, qy);
    else if (qx > qy) t = ax + HALF_PI * vr + ay - Math.abs(y);
    else t = Math.abs(x);
    t = clamp(t, 0, quarter);
    if (x >= 0) return y < 0 ? t : 2 * quarter - t;
    return y < 0 ? 4 * quarter - t : 2 * quarter + t;
  }

  /* options: color, glowColor, speed, chaos, spread, thickness, strands,
     glow, intensity, arcs, flicker, borderRadius, offset, active, intro,
     interactive, cursorRadius, theme ('light'|'dark') */
  function createElectricBorder(container, options) {
    var opts = {
      color: '#7df9ff',
      speed: 1,
      chaos: 0.5,
      spread: 0.6,
      thickness: 1.5,
      strands: 3,
      glow: 0.6,
      intensity: 0.8,
      arcs: 1,
      flicker: 0.5,
      borderRadius: 24,
      offset: 0,
      active: true,
      intro: true,
      interactive: true,
      cursorRadius: 90,
      theme: 'dark'
    };
    if (options) Object.keys(options).forEach(function (k) { opts[k] = options[k]; });

    var base = parseColor(opts.color);
    var settings = {
      core: base.map(function (c) { return c + (1 - c) * 0.55; }),
      glowColor: opts.glowColor ? parseColor(opts.glowColor) : base,
      speed: Math.max(0, opts.speed),
      chaos: clamp(opts.chaos, 0, 2),
      spread: clamp(opts.spread, 0, 2),
      thickness: Math.max(0.25, opts.thickness),
      strands: clamp(Math.round(opts.strands), 1, 6),
      glow: clamp(opts.glow, 0, 3),
      intensity: Math.max(0, opts.intensity),
      arcs: Math.max(0, opts.arcs),
      flicker: clamp(opts.flicker, 0, 1),
      borderRadius: Math.max(0, opts.borderRadius),
      offset: opts.offset,
      active: opts.active,
      intro: opts.intro,
      interactive: opts.interactive,
      cursorRadius: Math.max(1, opts.cursorRadius),
      light: opts.theme === 'light'
    };

    var canvas = document.createElement('canvas');
    canvas.className = 'electric-border__canvas';
    canvas.style.top = (-MARGIN) + 'px';
    canvas.style.left = (-MARGIN) + 'px';
    canvas.setAttribute('aria-hidden', 'true');
    container.appendChild(canvas);
    container.classList.add('electric-border');

    var gl = null;
    try {
      gl = canvas.getContext('webgl2', {
        alpha: true, premultipliedAlpha: true, antialias: false,
        depth: false, stencil: false, powerPreference: 'default'
      });
    } catch (e) { gl = null; }
    var linked = gl ? linkProgram(gl) : null;
    if (!gl || !linked) {
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      container.classList.remove('electric-border');
      return { destroy: function () {} };
    }

    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var vao = gl.createVertexArray();
    var arcEnds = new Float32Array(ARCS * 4);
    var arcShape = new Float32Array(ARCS * 4);
    var pulseData = new Float32Array(PULSES * 4);
    var size = { width: 1, height: 1, ratio: 1 };
    var pointer = { x: 0, y: 0, over: false, near: false };
    var hover = { x: 0, y: 0, vx: 0, vy: 0, power: 0 };
    var sparks = [];
    var pulses = [];
    var power = settings.active && !(settings.intro && !reduced) ? 1 : 0;
    var reveal = power;
    var wasActive = settings.active;
    var ink = settings.light ? 1 : 0;
    var path = pathOf(1, 1, 0, 0);
    var time = Math.random() * 100;
    var raf = 0;
    var last = 0;
    var visible = true;
    var pageVisible = document.visibilityState !== 'hidden';
    var lost = false;
    var resizePending = false;
    var disposed = false;

    function applyResize() {
      var width = Math.max(1, container.offsetWidth);
      var height = Math.max(1, container.offsetHeight);
      var canvasWidth = width + MARGIN * 2;
      var canvasHeight = height + MARGIN * 2;
      var ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(PIXEL_BUDGET / (canvasWidth * canvasHeight)));
      var pixelWidth = Math.max(1, Math.round(canvasWidth * ratio));
      var pixelHeight = Math.max(1, Math.round(canvasHeight * ratio));
      if (canvas.width !== pixelWidth || canvas.height !== pixelHeight) {
        canvas.width = pixelWidth;
        canvas.height = pixelHeight;
      }
      canvas.style.width = canvasWidth + 'px';
      canvas.style.height = canvasHeight + 'px';
      size.width = width;
      size.height = height;
      size.ratio = pixelWidth / canvasWidth;
      path = pathOf(width, height, settings.borderRadius, settings.offset);
    }

    function requestResize() {
      resizePending = true;
      wake();
    }

    function spawnArc(now, near) {
      var span = Math.min(path.perimeter * 0.3, 60 + Math.random() * 90);
      var start = near != null ? near : Math.random() * path.perimeter;
      var from = start - span * (0.2 + Math.random() * 0.6);
      var to = from + span;
      var a = pointOn(path, from);
      var b = pointOn(path, to);
      var mid = pointOn(path, (from + to) / 2);
      var dx = b.x - a.x;
      var dy = b.y - a.y;
      var length = Math.hypot(dx, dy) || 1;
      var side = (-dy / length) * mid.nx + (dx / length) * mid.ny;
      var bow = Math.min(MARGIN - 30, length * (0.14 + Math.random() * 0.16) + 5);
      return {
        ax: a.x, ay: a.y, bx: b.x, by: b.y,
        bow: side >= 0 ? bow : -bow,
        seed: 1 + Math.random() * 60,
        born: now,
        life: 0.35 + Math.random() * 0.45
      };
    }

    function render(heatPower) {
      var u = linked.uniforms;
      var width = size.width + MARGIN * 2;
      var height = size.height + MARGIN * 2;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (power <= 0.001 && !sparks.length) return;
      gl.useProgram(linked.program);
      gl.uniform2f(u.uSize, width, height);
      gl.uniform1f(u.uRatio, size.ratio);
      gl.uniform2f(u.uCenter, width / 2, height / 2);
      gl.uniform2f(u.uHalf, path.hx, path.hy);
      gl.uniform1f(u.uRadius, path.r);
      gl.uniform3f(u.uParam, path.ax, path.ay, path.vr);
      gl.uniform1f(u.uPerimeter, path.perimeter);
      gl.uniform4f(u.uCells,
        Math.max(1, Math.round(path.perimeter / 75)),
        Math.max(2, Math.round(path.perimeter / 25)),
        Math.max(3, Math.round(path.perimeter / 9)),
        Math.max(4, Math.round(path.perimeter / 4)));
      gl.uniform2f(u.uSoft,
        Math.max(1, Math.round(path.perimeter / 150)),
        Math.max(1, Math.round(path.perimeter / 50)));
      gl.uniform1f(u.uTime, time);
      gl.uniform1f(u.uPower, power * power * (3 - 2 * power));
      gl.uniform1f(u.uReveal, reveal);
      gl.uniform3f(u.uHover, hover.x + MARGIN, hover.y + MARGIN, heatPower);
      gl.uniform1f(u.uHoverRadius, settings.cursorRadius);
      gl.uniform4fv(u.uPulses, pulseData);
      gl.uniform3fv(u.uCore, settings.core);
      gl.uniform3fv(u.uGlowColor, settings.glowColor);
      gl.uniform1f(u.uIntensity, settings.intensity);
      gl.uniform1f(u.uGlow, settings.glow);
      gl.uniform1f(u.uThickness, settings.thickness);
      gl.uniform1f(u.uStrands, settings.strands);
      gl.uniform1f(u.uChaos, settings.chaos);
      gl.uniform1f(u.uSpread, settings.spread);
      gl.uniform1f(u.uFlicker, reduced ? 0 : settings.flicker);
      gl.uniform1f(u.uInk, ink);
      gl.uniform4fv(u.uArcEnds, arcEnds);
      gl.uniform4fv(u.uArcShape, arcShape);
      gl.bindVertexArray(vao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    function frame(now) {
      raf = 0;
      if (resizePending) {
        resizePending = false;
        applyResize();
      }
      if (lost || disposed) return;
      var dt = clamp((now - last) / 1000 || 0, 0, 0.05);
      last = Math.max(last, now);
      var motion = reduced ? 0.2 : 1;
      time += dt * settings.speed * motion;

      if (settings.active && !wasActive) reveal = 0;
      wasActive = settings.active;
      power += ((settings.active ? 1 : 0) - power) * (1 - Math.exp(-dt / (settings.active ? 0.28 : 0.4)));
      if (settings.active) reveal = reduced ? 1 : Math.min(1, reveal + dt / 0.9);
      ink += ((settings.light ? 1 : 0) - ink) * (1 - Math.exp(-dt / 0.25));

      var engaged = settings.interactive && pointer.near && settings.active;
      if (engaged && hover.power < 0.01) {
        hover.x = pointer.x;
        hover.y = pointer.y;
        hover.vx = 0;
        hover.vy = 0;
      }
      hover.vx += ((pointer.x - hover.x) * 120 - hover.vx * 19) * dt;
      hover.vy += ((pointer.y - hover.y) * 120 - hover.vy * 19) * dt;
      hover.x += hover.vx * dt;
      hover.y += hover.vy * dt;
      hover.power += ((engaged ? 1 : 0) - hover.power) * (1 - Math.exp(-dt / (engaged ? 0.3 : 0.55)));

      for (var i = sparks.length - 1; i >= 0; i--) {
        if (time - sparks[i].born > sparks[i].life) sparks.splice(i, 1);
      }
      if (!reduced && settings.active && reveal >= 1 && settings.arcs > 0 && sparks.length < ARCS) {
        var chance = dt * settings.speed * settings.arcs;
        if (Math.random() < chance * 5 * hover.power) {
          sparks.push(spawnArc(time, nearestOn(path, hover.x - size.width / 2, hover.y - size.height / 2)));
        } else if (Math.random() < chance * (0.6 + path.perimeter / 2400)) {
          sparks.push(spawnArc(time, null));
        }
      }
      var fit = power * power * (3 - 2 * power);
      for (var j = 0; j < ARCS; j++) {
        var o = j * 4;
        var spark = sparks[j];
        if (!spark) {
          arcShape[o + 1] = 0;
          continue;
        }
        var k = clamp((time - spark.born) / spark.life, 0, 1);
        arcEnds[o] = spark.ax + size.width / 2 + MARGIN;
        arcEnds[o + 1] = spark.ay + size.height / 2 + MARGIN;
        arcEnds[o + 2] = spark.bx + size.width / 2 + MARGIN;
        arcEnds[o + 3] = spark.by + size.height / 2 + MARGIN;
        arcShape[o] = spark.bow;
        arcShape[o + 1] = Math.sin(Math.PI * k) * fit;
        arcShape[o + 2] = spark.seed;
      }

      for (var m = pulses.length - 1; m >= 0; m--) {
        if (now - pulses[m].born > 2200) pulses.splice(m, 1);
      }
      for (var n = 0; n < PULSES; n++) {
        var po = n * 4;
        var pulse = pulses[n];
        if (!pulse) {
          pulseData[po + 2] = 0;
          continue;
        }
        pulseData[po] = pulse.s;
        pulseData[po + 1] = (now - pulse.born) / 1000;
        pulseData[po + 2] = 1;
      }

      render(hover.power * (settings.interactive ? 1 : 0));

      var busy = power > 0.002 || settings.active || sparks.length > 0;
      if (busy && visible && pageVisible) raf = requestAnimationFrame(frame);
    }

    function wake() {
      if (raf || lost || disposed || !visible || !pageVisible) return;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }

    function locate(event) {
      var rect = container.getBoundingClientRect();
      pointer.x = event.clientX - rect.left;
      pointer.y = event.clientY - rect.top;
      pointer.over = pointer.x >= 0 && pointer.y >= 0 && pointer.x <= rect.width && pointer.y <= rect.height;
      pointer.near =
        pointer.x >= -MARGIN / 2 &&
        pointer.y >= -MARGIN / 2 &&
        pointer.x <= rect.width + MARGIN / 2 &&
        pointer.y <= rect.height + MARGIN / 2;
    }

    function onPointerMove(event) {
      locate(event);
      if (pointer.near) wake();
    }

    function onPointerDown(event) {
      locate(event);
      if (!pointer.over || !settings.interactive || !settings.active || reduced) return;
      var along = nearestOn(path, pointer.x - size.width / 2, pointer.y - size.height / 2);
      pulses.push({ s: along, born: performance.now() });
      if (pulses.length > PULSES) pulses.shift();
      if (sparks.length < ARCS) sparks.push(spawnArc(time, along));
      wake();
    }

    function onLeave() {
      pointer.over = false;
      pointer.near = false;
    }

    function onLost(event) {
      event.preventDefault();
      lost = true;
      cancelAnimationFrame(raf);
      raf = 0;
    }

    function onVisibility() {
      pageVisible = document.visibilityState !== 'hidden';
      wake();
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerdown', onPointerDown, { passive: true });
    document.documentElement.addEventListener('pointerleave', onLeave);
    canvas.addEventListener('webglcontextlost', onLost);
    document.addEventListener('visibilitychange', onVisibility);

    var resizeObserver = new ResizeObserver(function () {
      requestResize();
      wake();
    });
    resizeObserver.observe(container);
    var intersection = new IntersectionObserver(function (entries) {
      visible = entries.some(function (e) { return e.isIntersecting; });
      wake();
    });
    intersection.observe(container);

    applyResize();
    wake();

    return {
      destroy: function () {
        disposed = true;
        cancelAnimationFrame(raf);
        resizeObserver.disconnect();
        intersection.disconnect();
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerdown', onPointerDown);
        document.documentElement.removeEventListener('pointerleave', onLeave);
        document.removeEventListener('visibilitychange', onVisibility);
        canvas.removeEventListener('webglcontextlost', onLost);
        try {
          if (!gl.isContextLost()) {
            gl.deleteVertexArray(vao);
            gl.deleteProgram(linked.program);
          }
        } catch (e) { /* already gone */ }
        if (canvas.parentNode === container) container.removeChild(canvas);
        container.classList.remove('electric-border');
      }
    };
  }

  window.createElectricBorder = createElectricBorder;
})();
