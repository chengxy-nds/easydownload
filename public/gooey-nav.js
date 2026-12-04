/* GooeyNav — vanilla JS port of the React Bits GooeyNav component.
   WebGL2 gooey pill: the active tab is a pill that breaks into droplets
   and flies to the newly selected tab. Falls back to a plain sliding
   pill when WebGL2 is unavailable. No dependencies, no build step. */

(function () {
  'use strict';

  var MAX_DROPS = 32;
  var MAX_PILLS = 4;
  var MARGIN = 72;

  var VERTEX = '#version 300 es\nin vec2 aPosition;\nvoid main() {\n  gl_Position = vec4(aPosition, 0.0, 1.0);\n}\n';

  var FRAGMENT = '#version 300 es\nprecision highp float;\n\nuniform vec2 uSize;\nuniform float uRatio;\nuniform vec4 uPills[' + MAX_PILLS + '];\nuniform vec4 uHover;\nuniform vec4 uDrops[' + MAX_DROPS + '];\nuniform vec2 uTails[' + MAX_DROPS + '];\nuniform vec3 uTints[' + MAX_DROPS + '];\nuniform int uCount;\nuniform float uSmooth;\nuniform vec3 uPill;\nuniform vec4 uHoverColor;\nuniform float uShadow;\n\nout vec4 outColor;\n\nfloat sdPill(vec2 p, vec4 box) {\n  vec2 extent = max(box.zw, vec2(0.0));\n  float r = min(extent.x, extent.y);\n  vec2 q = abs(p - box.xy) - extent + r;\n  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;\n}\n\nfloat sdCapsule(vec2 p, vec2 a, vec2 b, float r) {\n  vec2 pa = p - a;\n  vec2 ba = b - a;\n  float h = clamp(dot(pa, ba) / max(dot(ba, ba), 0.0001), 0.0, 1.0);\n  return length(pa - ba * h) - r;\n}\n\nvec4 blend(vec4 a, vec4 b, float k) {\n  float h = clamp(0.5 + 0.5 * (b.w - a.w) / k, 0.0, 1.0);\n  return vec4(mix(b.rgb, a.rgb, h), mix(b.w, a.w, h) - k * h * (1.0 - h));\n}\n\nvec4 field(vec2 p) {\n  vec4 shape = vec4(uPill, 1e5);\n  for (int i = 0; i < ' + MAX_PILLS + '; i++) {\n    vec4 pill = uPills[i];\n    if (pill.z <= 0.0) continue;\n    shape = blend(shape, vec4(uPill, sdPill(p, pill)), uSmooth);\n  }\n  for (int i = 0; i < ' + MAX_DROPS + '; i++) {\n    if (i >= uCount) break;\n    vec4 drop = uDrops[i];\n    if (drop.z <= 0.0) continue;\n    float d = sdCapsule(p, drop.xy, drop.xy - uTails[i], drop.z);\n    if (d > shape.w + uSmooth) continue;\n    shape = blend(shape, vec4(uTints[i], d), uSmooth);\n  }\n  return shape;\n}\n\nvoid main() {\n  vec2 p = vec2(gl_FragCoord.x, uSize.y * uRatio - gl_FragCoord.y) / uRatio;\n  vec4 shape = field(p);\n  float d = shape.w;\n  float aa = max(fwidth(d), 0.35);\n  float body = clamp(0.5 - d / aa, 0.0, 1.0);\n\n  vec2 grad = vec2(dFdx(d), -dFdy(d));\n  vec2 n = length(grad) > 0.0001 ? normalize(grad) : vec2(0.0, 1.0);\n  float rim = (1.0 - smoothstep(0.0, 1.6, -d)) * max(0.0, -n.y) * 0.3;\n  vec3 fill = mix(shape.rgb, vec3(1.0), rim) * (1.0 - 0.06 * max(0.0, n.y) * (1.0 - smoothstep(0.0, 6.0, -d)));\n\n  float lifted = field(p - vec2(0.0, 3.0)).w;\n  float shadow = (1.0 - smoothstep(-3.0, 9.0, lifted)) * uShadow * (1.0 - body);\n\n  float hover = clamp(0.5 - sdPill(p, uHover) / aa, 0.0, 1.0) * uHoverColor.a;\n\n  vec4 color = vec4(0.0, 0.0, 0.0, shadow);\n  color = vec4(uHoverColor.rgb * hover, hover) + color * (1.0 - hover);\n  color = vec4(fill * body, body) + color * (1.0 - body);\n  outColor = color;\n}\n';

  function parse(value) {
    var match = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(String(value).trim());
    if (match) {
      var hex = match[1].length === 3 ? match[1].replace(/./g, function (d) { return d + d; }) : match[1];
      return [0, 2, 4].map(function (i) { return parseInt(hex.slice(i, i + 2), 16) / 255; }).concat(1);
    }
    var rgba = /rgba?\(([^)]+)\)/i.exec(String(value));
    if (rgba) {
      var parts = rgba[1].split(',').map(function (p) { return parseFloat(p); });
      return [parts[0] / 255, parts[1] / 255, parts[2] / 255, parts[3] == null ? 1 : parts[3]];
    }
    return [1, 1, 1, 1];
  }

  function contrastInk(rgb) {
    return (0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2] > 0.55) ? '#18161d' : '#ffffff';
  }

  function clamp01(v) { return Math.min(1, Math.max(0, v)); }

  function travelEase(t) {
    var x = clamp01(t);
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }

  function bezier(a, b, c, d, t) {
    var u = 1 - t;
    return u * u * u * a + 3 * u * u * t * b + 3 * u * t * t * c + t * t * t * d;
  }

  function pillPath(x, y, w, h) {
    if (w <= 0.5 || h <= 0.5) return '';
    var r = Math.min(w, h) / 2;
    return 'M' + (x + r) + ',' + y + 'H' + (x + w - r) + 'A' + r + ',' + r + ' 0 0 1 ' + (x + w) + ',' + (y + r) +
      'V' + (y + h - r) + 'A' + r + ',' + r + ' 0 0 1 ' + (x + w - r) + ',' + (y + h) +
      'H' + (x + r) + 'A' + r + ',' + r + ' 0 0 1 ' + x + ',' + (y + h - r) +
      'V' + (y + r) + 'A' + r + ',' + r + ' 0 0 1 ' + (x + r) + ',' + y + 'Z';
  }

  function compile(gl, type, source) {
    var shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    return shader;
  }

  var UNIFORMS = ['uSize', 'uRatio', 'uPills', 'uHover', 'uDrops', 'uTails', 'uTints', 'uCount', 'uSmooth', 'uPill', 'uHoverColor', 'uShadow'];

  function build(gl) {
    var program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, compile(gl, gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      gl.deleteProgram(program);
      return null;
    }
    var uniforms = {};
    UNIFORMS.forEach(function (name) { uniforms[name] = gl.getUniformLocation(program, name); });
    var buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    return { program: program, uniforms: uniforms, buffer: buffer, position: gl.getAttribLocation(program, 'aPosition') };
  }

  /* options:
     items: [{label, value}]
     initialActiveIndex (default 0)
     color (pill color, default brand green #059669)
     onChange(index, item)
     size: 'sm' | 'md' | 'lg' (default 'sm' — compact, matches the seg control)
     frame: show frosted panel (default true)
     animationTime, particleCount, spread, timeVariance, gooeyness, wobble, hoverEffect
     Returns { setActive(index), destroy() } */
  function createGooeyNav(container, options) {
    var opts = options || {};
    var items = opts.items || [];
    var current = Math.min(Math.max(0, opts.initialActiveIndex || 0), Math.max(0, items.length - 1));
    var pillColor = opts.color || '#059669';
    var pillRgb = parse(pillColor);
    var textColor = opts.activeTextColor || contrastInk(pillRgb);
    var settings = {
      animationTime: opts.animationTime != null ? opts.animationTime : 600,
      particleCount: opts.particleCount != null ? opts.particleCount : 15,
      timeVariance: opts.timeVariance != null ? opts.timeVariance : 300,
      spread: opts.spread != null ? opts.spread : 56,
      gooeyness: opts.gooeyness != null ? opts.gooeyness : 0.5,
      wobble: opts.wobble != null ? opts.wobble : 0.5,
      hoverEffect: opts.hoverEffect !== false,
      pillRgb: pillRgb,
      tints: (opts.colors || []).map(parse),
      hoverRgb: parse('rgba(5, 150, 105, 0.08)'),
      shadow: 0.2
    };

    /* ---- DOM ---- */
    var sizeClass = opts.size === 'lg' ? 'gooey-nav--lg' : opts.size === 'md' ? 'gooey-nav--md' : 'gooey-nav--sm';
    var nav = document.createElement('nav');
    nav.className = 'gooey-nav ' + sizeClass + (opts.frame !== false ? ' gooey-nav--framed' : '');
    nav.style.setProperty('--gn-pill', pillColor);
    nav.style.setProperty('--gn-active-ink', textColor);

    if (opts.frame !== false) {
      var rim = document.createElement('span');
      rim.className = 'gooey-nav__rim';
      nav.appendChild(rim);
    }

    var stage = document.createElement('div');
    stage.className = 'gooey-nav__stage';
    var canvas = document.createElement('canvas');
    canvas.className = 'gooey-nav__canvas';
    canvas.setAttribute('aria-hidden', 'true');
    var fallback = document.createElement('span');
    fallback.className = 'gooey-nav__fallback';
    fallback.setAttribute('aria-hidden', 'true');
    var list = document.createElement('ul');
    list.className = 'gooey-nav__list';
    var overlay = document.createElement('ul');
    overlay.className = 'gooey-nav__list gooey-nav__list--active';
    overlay.setAttribute('aria-hidden', 'true');

    function buildLabels(interactive) {
      return items.map(function (item, index) {
        var li = document.createElement('li');
        li.className = 'gooey-nav__item';
        var link = document.createElement('button');
        link.type = 'button';
        link.className = 'gooey-nav__link';
        link.textContent = item.label;
        if (interactive) {
          li.setAttribute('data-gooey-index', String(index));
          if (index === current) li.setAttribute('data-active', '');
          link.setAttribute('aria-current', index === current ? 'page' : 'false');
          link.addEventListener('click', function () { select(index); });
        }
        li.appendChild(link);
        return li;
      });
    }
    buildLabels(true).forEach(function (li) { list.appendChild(li); });
    buildLabels(false).forEach(function (li) { overlay.appendChild(li); });

    stage.appendChild(canvas);
    stage.appendChild(fallback);
    stage.appendChild(list);
    stage.appendChild(overlay);
    nav.appendChild(stage);
    container.appendChild(nav);

    function select(index) {
      if (index === current) return;
      current = index;
      Array.prototype.forEach.call(list.children, function (li, i) {
        if (i === index) li.setAttribute('data-active', '');
        else li.removeAttribute('data-active');
      });
      if (opts.onChange) opts.onChange(index, items[index]);
      engine.go(index);
    }

    /* ---- engine (ported from the React component) ---- */
    var engine = null;
    var reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false });
    var pipeline = gl ? build(gl) : null;
    fallback.style.display = pipeline ? 'none' : 'block';
    canvas.style.display = pipeline ? 'block' : 'none';

    var view = { width: 0, height: 0 };
    var rects = [];
    var target = -1;
    var pills = new Map();
    var drops = [];
    var hover = { x: 0, y: 0, w: 0, h: 0, alpha: 0, index: -1 };
    var pillData = new Float32Array(MAX_PILLS * 4);
    var dropData = new Float32Array(MAX_DROPS * 4);
    var tailData = new Float32Array(MAX_DROPS * 2);
    var tintData = new Float32Array(MAX_DROPS * 3);
    var raf = 0;
    var last = 0;
    var disposed = false;

    function measure() {
      var box = stage.getBoundingClientRect();
      var ratio = Math.min(window.devicePixelRatio || 1, 2);
      view.width = box.width;
      view.height = box.height;
      var outerWidth = box.width + MARGIN * 2;
      var outerHeight = box.height + MARGIN * 2;
      canvas.style.left = -MARGIN + 'px';
      canvas.style.top = -MARGIN + 'px';
      canvas.style.width = outerWidth + 'px';
      canvas.style.height = outerHeight + 'px';
      var width = Math.max(1, Math.round(outerWidth * ratio));
      var height = Math.max(1, Math.round(outerHeight * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      rects = Array.prototype.map.call(list.children, function (item) {
        var rect = item.getBoundingClientRect();
        return { x: rect.left - box.left, y: rect.top - box.top, w: rect.width, h: rect.height };
      });
    }

    function trace(boxes, blobs, smooth) {
      function field(x, y) {
        var d = 1e5;
        function merge(value) {
          var h = clamp01(0.5 + (0.5 * (value - d)) / smooth);
          d = value + (d - value) * h - smooth * h * (1 - h);
        }
        boxes.forEach(function (box) {
          var r = Math.min(box.hw, box.hh);
          var qx = Math.abs(x - box.cx) - box.hw + r;
          var qy = Math.abs(y - box.cy) - box.hh + r;
          merge(Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r);
        });
        blobs.forEach(function (blob) {
          var px = x - blob.x;
          var py = y - blob.y;
          var bx = -blob.tx;
          var by = -blob.ty;
          var span = bx * bx + by * by;
          var h = span > 0.0001 ? clamp01((px * bx + py * by) / span) : 0;
          var value = Math.hypot(px - bx * h, py - by * h) - blob.r;
          if (value > d + smooth) return;
          merge(value);
        });
        return d;
      }
      var step = 2;
      var parts = [];
      for (var y = 0; y < view.height; y += 1) {
        var cy = y + 0.5;
        var previous = field(0, cy);
        var start = previous < 0 ? 0 : null;
        for (var x = step; x <= view.width + step; x += step) {
          var value = field(Math.min(x, view.width), cy);
          if (previous < 0 !== value < 0) {
            var cross = x - step + (step * previous) / (previous - value);
            if (value < 0) start = cross;
            else if (start !== null) {
              parts.push('M' + start.toFixed(1) + ',' + y + 'H' + cross.toFixed(1) + 'V' + (y + 1) + 'H' + start.toFixed(1) + 'Z');
              start = null;
            }
          }
          previous = value;
        }
        if (start !== null) parts.push('M' + start.toFixed(1) + ',' + y + 'H' + view.width + 'V' + (y + 1) + 'H' + start.toFixed(1) + 'Z');
      }
      return parts.join('');
    }

    function pill(index) {
      if (!pills.has(index)) pills.set(index, { mass: 0, scale: 0, velocity: 0, outgoing: 0 });
      return pills.get(index);
    }

    function shape(index, amount) {
      var rect = rects[index];
      if (!rect || amount <= 0.002) return null;
      var h = rect.h * Math.min(1.08, 0.42 + 0.58 * Math.sqrt(Math.max(0, amount)));
      var w = Math.max(h, rect.w * Math.pow(Math.max(0, amount), 0.75));
      return { x: rect.x + rect.w / 2 - w / 2, y: rect.y + rect.h / 2 - h / 2, w: w, h: h };
    }

    function plan(drop, index, now, fresh) {
      var s = settings;
      var rect = rects[index];
      if (!rect) return;
      var reach = Math.max(0, s.spread);
      var ex = rect.x + rect.w / 2 + (Math.random() - 0.5) * rect.w * 0.45;
      var ey = rect.y + rect.h / 2 + (Math.random() - 0.5) * rect.h * 0.2;
      var base = Math.max(0.15, s.animationTime / 1000);
      var variance = (Math.random() - 0.5) * (Math.max(0, s.timeVariance) / 1000);
      var duration = Math.max(0.15, base * (0.62 + Math.random() * 0.32) + variance * 0.6);
      var out = Math.random() * Math.PI * 2;
      var into = Math.random() * Math.PI * 2;
      var burst = reach * (0.7 + Math.random() * 0.6);
      var swing = reach * (0.55 + Math.random() * 0.55);
      var carry = Math.min(duration / 3, 0.12);
      drop.index = index;
      drop.start = now;
      drop.duration = duration;
      drop.path = [
        drop.x, drop.y,
        fresh ? drop.x + Math.cos(out) * burst * 1.6 : drop.x + drop.vx * carry,
        fresh ? drop.y + Math.sin(out) * burst * 1.6 : drop.y + drop.vy * carry,
        ex + Math.cos(into) * swing * 1.5,
        ey + Math.sin(into) * swing * 1.5,
        ex, ey
      ];
    }

    function emit(from, to, now) {
      var s = settings;
      var source = pills.get(from);
      var rect = rects[from];
      if (!source || !rect || !rects[to]) return;
      var available = source.mass - source.outgoing;
      if (available <= 0.002) return;
      var room = MAX_DROPS - drops.length;
      var count = Math.min(room, Math.max(1, Math.round(Math.max(1, s.particleCount) * available)));
      if (count <= 0) return;
      var win = Math.max(0.15, s.animationTime / 1000) * 0.16;
      for (var i = 0; i < count; i++) {
        var mass = available / count;
        source.outgoing += mass;
        drops.push({
          x: rect.x + rect.w / 2 + (Math.random() - 0.5) * rect.w * 0.6,
          y: rect.y + rect.h / 2 + (Math.random() - 0.5) * rect.h * 0.3,
          vx: 0, vy: 0, mass: mass, size: 0.8 + Math.random() * 0.4,
          given: 0, source: from, index: to,
          leave: now + Math.random() * win * 1000,
          emerged: 0, absorbed: 0, state: 'waiting',
          tint: s.tints.length ? s.tints[Math.floor(Math.random() * s.tints.length)] : null
        });
      }
    }

    function render() {
      var s = settings;
      var height = (rects[target] && rects[target].h) || (rects[0] && rects[0].h) || 36;
      var smooth = height * (0.18 + 0.5 * clamp01(s.gooeyness));
      var boxes = [];
      var blobs = [];
      pills.forEach(function (state, index) {
        var box = shape(index, state.scale);
        if (box) boxes.push({ cx: box.x + box.w / 2, cy: box.y + box.h / 2, hw: box.w / 2, hh: box.h / 2 });
      });
      drops.forEach(function (drop) {
        if (drop.state === 'waiting') return;
        var radius = 0.26 * height * drop.size * Math.min(drop.emerged, 1 - drop.absorbed);
        if (radius <= 0.05) return;
        var speed = Math.hypot(drop.vx, drop.vy);
        var length = Math.min(radius * 1.1, speed * 0.018);
        blobs.push({
          x: drop.x, y: drop.y, r: radius,
          tx: speed > 0.01 ? (drop.vx / speed) * length : 0,
          ty: speed > 0.01 ? (drop.vy / speed) * length : 0,
          tint: drop.tint
        });
      });

      var settledPill = boxes.length === 1 && !blobs.length;
      if (settledPill) {
        var box = boxes[0];
        overlay.style.clipPath = "path('" + pillPath(box.cx - box.hw, box.cy - box.hh, box.hw * 2, box.hh * 2) + "')";
      } else {
        overlay.style.clipPath = "path('" + (trace(boxes, blobs, smooth) || 'M0,0Z') + "')";
      }
      overlay.style.visibility = 'visible';

      if (!pipeline || !gl) {
        var fb = shape(target, 1);
        if (fb) {
          fallback.style.transform = 'translate(' + fb.x.toFixed(2) + 'px, ' + fb.y.toFixed(2) + 'px)';
          fallback.style.width = fb.w + 'px';
          fallback.style.height = fb.h + 'px';
        }
        fallback.style.opacity = fb ? '1' : '0';
        return;
      }

      var slot = 0;
      boxes.forEach(function (box) {
        if (slot >= MAX_PILLS) return;
        pillData[slot * 4] = box.cx + MARGIN;
        pillData[slot * 4 + 1] = box.cy + MARGIN;
        pillData[slot * 4 + 2] = box.hw;
        pillData[slot * 4 + 3] = box.hh;
        slot += 1;
      });
      pillData.fill(0, slot * 4);
      var count = 0;
      blobs.forEach(function (blob) {
        if (count >= MAX_DROPS) return;
        dropData[count * 4] = blob.x + MARGIN;
        dropData[count * 4 + 1] = blob.y + MARGIN;
        dropData[count * 4 + 2] = blob.r;
        dropData[count * 4 + 3] = 0;
        tailData[count * 2] = blob.tx;
        tailData[count * 2 + 1] = blob.ty;
        var tint = blob.tint || s.pillRgb;
        tintData[count * 3] = tint[0];
        tintData[count * 3 + 1] = tint[1];
        tintData[count * 3 + 2] = tint[2];
        count += 1;
      });

      var program = pipeline.program, uniforms = pipeline.uniforms, buffer = pipeline.buffer, position = pipeline.position;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(position);
      gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
      gl.uniform2f(uniforms.uSize, view.width + MARGIN * 2, view.height + MARGIN * 2);
      gl.uniform1f(uniforms.uRatio, canvas.width / Math.max(1, view.width + MARGIN * 2));
      gl.uniform4fv(uniforms.uPills, pillData);
      gl.uniform4f(uniforms.uHover, hover.x + MARGIN, hover.y + MARGIN, hover.w / 2, hover.h / 2);
      gl.uniform4fv(uniforms.uDrops, dropData);
      gl.uniform2fv(uniforms.uTails, tailData);
      gl.uniform3fv(uniforms.uTints, tintData);
      gl.uniform1i(uniforms.uCount, count);
      gl.uniform1f(uniforms.uSmooth, smooth);
      gl.uniform3f(uniforms.uPill, s.pillRgb[0], s.pillRgb[1], s.pillRgb[2]);
      gl.uniform4f(uniforms.uHoverColor, s.hoverRgb[0], s.hoverRgb[1], s.hoverRgb[2], s.hoverRgb[3] * hover.alpha);
      gl.uniform1f(uniforms.uShadow, s.shadow);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    function frame(now) {
      raf = 0;
      var s = settings;
      var dt = Math.min(0.05, (now - last) / 1000 || 0);
      last = now;
      var emergeTime = 0.09;
      var absorbTime = 0.12;

      for (var i = drops.length - 1; i >= 0; i--) {
        var drop = drops[i];
        if (drop.state === 'waiting') {
          if (now < drop.leave) continue;
          drop.state = 'flying';
          plan(drop, drop.index, now, true);
        }
        if (drop.state === 'flying') {
          drop.emerged = Math.min(1, drop.emerged + dt / emergeTime);
          var source = pills.get(drop.source);
          if (source && drop.given < drop.mass) {
            var step = Math.min(drop.mass * (dt / emergeTime), drop.mass - drop.given);
            source.mass = Math.max(0, source.mass - step);
            source.outgoing = Math.max(0, source.outgoing - step);
            drop.given += step;
          }
          var t = clamp01((now - drop.start) / 1000 / drop.duration);
          var eased = travelEase(t);
          var p = drop.path;
          var x = bezier(p[0], p[2], p[4], p[6], eased);
          var y = bezier(p[1], p[3], p[5], p[7], eased);
          if (dt > 0) {
            drop.vx = (x - drop.x) / dt;
            drop.vy = (y - drop.y) / dt;
          }
          drop.x = x;
          drop.y = y;
          if (t >= 1) drop.state = 'absorbing';
        }
        if (drop.state === 'absorbing') {
          var astep = Math.min(1 - drop.absorbed, dt / absorbTime);
          drop.absorbed += astep;
          drop.vx *= 0.8;
          drop.vy *= 0.8;
          var host = pill(drop.index);
          host.mass = Math.min(1, host.mass + drop.mass * astep);
          if (drop.absorbed >= 1) drops.splice(i, 1);
        }
      }

      var zeta = reduced ? 1 : 1 - 0.72 * clamp01(s.wobble);
      var omega = 26;
      var steps = Math.max(1, Math.ceil(dt / (1 / 240)));
      var h = dt / steps;
      pills.forEach(function (state, index) {
        for (var n = 0; n < steps; n++) {
          state.velocity += (omega * omega * (state.mass - state.scale) - 2 * zeta * omega * state.velocity) * h;
          state.scale += state.velocity * h;
        }
        if (index !== target && state.mass <= 0.002 && state.outgoing <= 0.002 && Math.abs(state.scale) < 0.004) {
          pills.delete(index);
        }
      });

      if (hover.index >= 0 && rects[hover.index]) {
        var rect = rects[hover.index];
        var k = 1 - Math.exp(-dt / 0.06);
        hover.x += (rect.x + rect.w / 2 - hover.x) * k;
        hover.y += (rect.y + rect.h / 2 - hover.y) * k;
        hover.w += (rect.w - hover.w) * k;
        hover.h += (rect.h - hover.h) * k;
      }
      var hoverGoal = s.hoverEffect && hover.index >= 0 && hover.index !== target ? 1 : 0;
      hover.alpha += (hoverGoal - hover.alpha) * (1 - Math.exp(-dt / 0.08));

      render();

      var hostPill = pills.get(target);
      var resting = drops.length === 0 && pills.size === 1 && hostPill &&
        Math.abs(hostPill.mass - hostPill.scale) < 0.0008 && Math.abs(hostPill.velocity) < 0.004;
      var hoverRect = rects[hover.index];
      var hovering = Math.abs(hoverGoal - hover.alpha) > 0.003 ||
        (hoverRect && Math.abs(hoverRect.x + hoverRect.w / 2 - hover.x) + Math.abs(hoverRect.w - hover.w) > 0.1);
      if (!resting || hovering) raf = requestAnimationFrame(frame);
      else {
        hostPill.mass = 1;
        hostPill.scale = 1;
        hostPill.velocity = 0;
        hover.alpha = hoverGoal;
        render();
      }
    }

    function wake() {
      if (raf || disposed) return;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    }

    function settle(index) {
      pills.clear();
      drops.length = 0;
      target = index;
      var state = pill(index);
      state.mass = 1;
      state.scale = 1;
      state.velocity = 0;
      render();
    }

    function go(index, animate) {
      if (index === target) return;
      if (!rects[index] || !animate || reduced || target < 0) {
        settle(index);
        return;
      }
      var now = performance.now();
      target = index;
      pill(index);
      drops.forEach(function (drop) {
        drop.index = index;
        if (drop.state === 'flying') plan(drop, index, now, false);
        if (drop.state === 'absorbing') {
          drop.state = 'flying';
          drop.mass *= 1 - drop.absorbed;
          drop.absorbed = 0;
          plan(drop, index, now, false);
        }
      });
      Array.from(pills.keys()).forEach(function (from) {
        if (from !== index) emit(from, index, now);
      });
      wake();
    }

    function onOver(event) {
      var item = event.target.closest('[data-gooey-index]');
      if (!item || !list.contains(item)) return;
      var index = Number(item.dataset.gooeyIndex);
      var rect = rects[index];
      if (!rect) return;
      if (hover.alpha < 0.01) {
        hover.x = rect.x + rect.w / 2;
        hover.y = rect.y + rect.h / 2;
        hover.w = rect.w;
        hover.h = rect.h;
      }
      hover.index = index;
      wake();
    }

    function onLeave() {
      hover.index = -1;
      wake();
    }

    var resizeObserver = new ResizeObserver(function () {
      measure();
      if (!drops.length) settle(target < 0 ? current : target);
      else render();
    });
    resizeObserver.observe(stage);
    resizeObserver.observe(list);

    list.addEventListener('pointerover', onOver);
    list.addEventListener('pointerleave', onLeave);

    measure();
    settle(current);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () {
        if (disposed) return;
        measure();
        if (!drops.length) settle(target);
      });
    }

    engine = {
      go: function (index) { go(index, true); },
      refresh: function () { render(); wake(); }
    };

    return {
      setActive: function (index) {
        if (index === current) return;
        current = index;
        Array.prototype.forEach.call(list.children, function (li, i) {
          if (i === index) li.setAttribute('data-active', '');
          else li.removeAttribute('data-active');
        });
        engine.go(index);
      },
      getActive: function () { return current; },
      destroy: function () {
        disposed = true;
        cancelAnimationFrame(raf);
        resizeObserver.disconnect();
        list.removeEventListener('pointerover', onOver);
        list.removeEventListener('pointerleave', onLeave);
        if (gl && pipeline) {
          gl.deleteBuffer(pipeline.buffer);
          gl.deleteProgram(pipeline.program);
        }
        if (nav.parentNode) nav.parentNode.removeChild(nav);
      }
    };
  }

  window.createGooeyNav = createGooeyNav;
})();
