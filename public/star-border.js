// StarBorder (React Bits) — vanilla JS port, no dependencies.
// A star of light travels around the button's border on a canvas, with a
// fading trail, hover lap, and click pulse. Ported from the React component
// source (props table + full source supplied by the user); React-only parts
// (useRef/useEffect/JSX) replaced by direct DOM setup. The button keeps its
// own background/text/border — only the canvas + stacking context are added.
//
// Desktop only: auto-attached to #parseBtn when the viewport is >= 860px
// (the site's desktop breakpoint), detached below it.

(function () {
  'use strict';

  var BLEED = 48;
  var LAP = 0.9;
  var TAU = Math.PI * 2;
  var WHITE = [255, 255, 255];
  var HOVERS = ['lap', 'brighten', 'reveal', 'none'];

  var clamp = function (value, min, max) { return Math.min(max, Math.max(min, value)); };
  var wrap = function (value, total) { return ((value % total) + total) % total; };
  var ease = function (t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(2 - 2 * t, 3) / 2; };
  var mix = function (a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  };
  var rgba = function (rgb, alpha) {
    return 'rgba(' + Math.round(rgb[0]) + ', ' + Math.round(rgb[1]) + ', ' + Math.round(rgb[2]) +
      ', ' + clamp(alpha, 0, 1).toFixed(3) + ')';
  };

  var colorContext = null;
  var toRgb = function (color) {
    colorContext = colorContext || document.createElement('canvas').getContext('2d');
    if (!colorContext) return WHITE;
    colorContext.fillStyle = '#000000';
    colorContext.fillStyle = color;
    var value = String(colorContext.fillStyle);
    if (value.charAt(0) === '#') {
      var hex = parseInt(value.slice(1, 7), 16);
      return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255];
    }
    var parts = value.match(/[\d.]+/g);
    if (!parts) return WHITE;
    var nums = parts.map(Number);
    return [nums[0], nums[1], nums[2]];
  };

  var outline = function (width, height, radius) {
    var r = Math.max(0, Math.min(radius, width / 2, height / 2));
    var arc = (Math.PI * r) / 2;
    var across = Math.max(0, width - 2 * r);
    var down = Math.max(0, height - 2 * r);
    var segments = [
      { length: across, x: r, y: 0, dx: 1, dy: 0, angle: null },
      { length: arc, x: width - r, y: r, dx: 0, dy: 0, angle: -Math.PI / 2 },
      { length: down, x: width, y: r, dx: 0, dy: 1, angle: null },
      { length: arc, x: width - r, y: height - r, dx: 0, dy: 0, angle: 0 },
      { length: across, x: width - r, y: height, dx: -1, dy: 0, angle: null },
      { length: arc, x: r, y: height - r, dx: 0, dy: 0, angle: Math.PI / 2 },
      { length: down, x: 0, y: height - r, dx: 0, dy: -1, angle: null },
      { length: arc, x: r, y: r, dx: 0, dy: 0, angle: Math.PI }
    ];
    return {
      r: r,
      segments: segments,
      total: Math.max(1, segments.reduce(function (sum, segment) { return sum + segment.length; }, 0))
    };
  };

  var pointAt = function (shape, distance, point) {
    var s = wrap(distance, shape.total);
    for (var i = 0; i < shape.segments.length; i++) {
      var segment = shape.segments[i];
      if (segment.length > 0 && s <= segment.length) {
        if (segment.angle === null) {
          point.x = segment.x + segment.dx * s;
          point.y = segment.y + segment.dy * s;
          point.nx = segment.dy;
          point.ny = -segment.dx;
        } else {
          var angle = segment.angle + s / shape.r;
          point.nx = Math.cos(angle);
          point.ny = Math.sin(angle);
          point.x = segment.x + point.nx * shape.r;
          point.y = segment.y + point.ny * shape.r;
        }
        return point;
      }
      s -= segment.length;
    }
    return point;
  };

  var project = function (shape, px, py) {
    var best = Infinity;
    var found = 0;
    var offset = 0;
    shape.segments.forEach(function (segment) {
      if (segment.length > 0) {
        var s = 0;
        var x = 0;
        var y = 0;
        if (segment.angle === null) {
          s = clamp((px - segment.x) * segment.dx + (py - segment.y) * segment.dy, 0, segment.length);
          x = segment.x + segment.dx * s;
          y = segment.y + segment.dy * s;
        } else {
          var angle = wrap(Math.atan2(py - segment.y, px - segment.x) - segment.angle, TAU);
          if (angle > Math.PI / 2) angle = angle > Math.PI * 1.25 ? 0 : Math.PI / 2;
          s = angle * shape.r;
          x = segment.x + Math.cos(segment.angle + angle) * shape.r;
          y = segment.y + Math.sin(segment.angle + angle) * shape.r;
        }
        var distance = Math.pow(px - x, 2) + Math.pow(py - y, 2);
        if (distance < best) {
          best = distance;
          found = offset + s;
        }
      }
      offset += segment.length;
    });
    return found;
  };

  // Attach the effect to one button. Returns a destroy function.
  function attachStarBorder(root, opts) {
    opts = opts || {};
    var settings = {
      light: opts.theme === 'light',
      color: opts.color || '#ffffff',
      trailColor: opts.trailColor || opts.color || '#ffffff',
      duration: Math.max(0.3, opts.duration || 4),
      thickness: Math.max(0.5, opts.thickness || 1),
      radius: Math.max(0, opts.radius == null ? 12 : opts.radius),
      trailLength: clamp(opts.trailLength == null ? 0.3 : opts.trailLength, 0, 1),
      stars: clamp(Math.round(opts.stars || 1), 1, 6),
      glow: clamp(opts.glow == null ? 0.6 : opts.glow, 0, 1),
      sparkle: !!opts.sparkle,
      direction: opts.direction === 'counterclockwise' ? -1 : 1,
      hover: HOVERS.indexOf(opts.hover) >= 0 ? opts.hover : 'lap',
      clickPulse: opts.clickPulse !== false
    };

    var canvas = document.createElement('canvas');
    canvas.className = 'star-border__light';
    canvas.setAttribute('aria-hidden', 'true');
    root.appendChild(canvas);
    var ctx = canvas.getContext('2d');
    if (!ctx) return function () {};

    var reduce = (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) || false;
    var point = { x: 0, y: 0, nx: 0, ny: -1 };
    var state = {
      width: 0, height: 0, dpr: 1, phase: 0, velocity: 0, motion: 0, lap: -1,
      time: 0, reveal: 0, boost: 0, flash: 0, emit: 0,
      hovered: false, focused: false, pointerX: 0, pointerY: 0, visible: true
    };
    var pulses = [];
    var dust = [];
    var colors = { key: '', head: WHITE, tail: WHITE };
    var raf = 0;
    var last = performance.now();
    var alive = true;
    var resizePending = false;

    var applyMeasure = function () {
      state.width = root.offsetWidth;
      state.height = root.offsetHeight;
      state.dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.round((state.width + BLEED * 2) * state.dpr));
      canvas.height = Math.max(1, Math.round((state.height + BLEED * 2) * state.dpr));
    };

    var wake = function () {
      if (raf || !alive || !state.visible) return;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    };

    var measure = function () {
      resizePending = true;
      wake();
    };

    var local = function (event) {
      var rect = root.getBoundingClientRect();
      var scaleX = rect.width ? state.width / rect.width : 1;
      var scaleY = rect.height ? state.height / rect.height : 1;
      return [(event.clientX - rect.left) * scaleX, (event.clientY - rect.top) * scaleY];
    };

    var shapeFor = function (s) {
      return outline(
        Math.max(1, state.width - s.thickness),
        Math.max(1, state.height - s.thickness),
        s.radius - s.thickness / 2
      );
    };

    var stroke = function (x1, y1, x2, y2, width, style) {
      ctx.lineWidth = width;
      ctx.strokeStyle = style;
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    };

    var drawTrail = function (s, shape, head, length, sign, intensity, tip) {
      if (length < 0.5 || intensity <= 0) return;
      var steps = clamp(Math.ceil(length / 2), 2, 90);
      pointAt(shape, head, point);
      var px = point.x;
      var py = point.y;
      for (var i = 1; i <= steps; i++) {
        pointAt(shape, head - sign * length * (i / steps), point);
        var u = 1 - (i - 0.5) / steps;
        var fade = u * u * intensity;
        var tone = mix(colors.tail, colors.head, u);
        if (!s.light) tone = mix(tone, WHITE, Math.pow(u, 6) * 0.65);
        ctx.lineCap = tip && i === 1 ? 'round' : 'butt';
        stroke(px, py, point.x, point.y, 2 + 6 * s.glow, rgba(tone, fade * (s.light ? 0.1 : 0.2) * s.glow));
        stroke(px, py, point.x, point.y, s.thickness, rgba(tone, fade));
        px = point.x;
        py = point.y;
      }
    };

    var drawHead = function (s, x, y, intensity, twinkle) {
      if (intensity <= 0) return;
      var tone = colors.head;
      var reach = (12 + 40 * s.glow) * (s.light ? 0.6 : 1);
      var bloom = ctx.createRadialGradient(x, y, 0, x, y, reach);
      var strength = (s.light ? 0.08 : 0.4) * s.glow * intensity;
      bloom.addColorStop(0, rgba(tone, strength));
      bloom.addColorStop(0.2, rgba(tone, strength * 0.4));
      bloom.addColorStop(0.5, rgba(tone, strength * 0.1));
      bloom.addColorStop(1, rgba(tone, 0));
      ctx.fillStyle = bloom;
      ctx.fillRect(x - reach, y - reach, reach * 2, reach * 2);
      if (!s.sparkle) return;

      var size = (1 + s.thickness * 0.6) * (s.light ? 0.85 : 1);
      var core = ctx.createRadialGradient(x, y, 0, x, y, size * 2.2);
      core.addColorStop(0, rgba(s.light ? tone : WHITE, intensity));
      core.addColorStop(s.light ? 0.3 : 0.4, rgba(s.light ? tone : mix(tone, WHITE, 0.5), intensity * 0.9));
      core.addColorStop(s.light ? 0.55 : 1, rgba(tone, s.light ? intensity * 0.12 : 0));
      core.addColorStop(1, rgba(tone, 0));
      ctx.fillStyle = core;
      ctx.beginPath();
      ctx.arc(x, y, size * 2.2, 0, TAU);
      ctx.fill();

      var spike = (3 + 4 * s.glow + s.thickness * 1.5) * twinkle;
      var center = s.light ? tone : WHITE;
      var horizontal = ctx.createLinearGradient(x - spike, y, x + spike, y);
      horizontal.addColorStop(0, rgba(tone, 0));
      horizontal.addColorStop(0.5, rgba(center, intensity * 0.95));
      horizontal.addColorStop(1, rgba(tone, 0));
      stroke(x - spike, y, x + spike, y, s.light ? 0.75 : 1, horizontal);
      var vertical = ctx.createLinearGradient(x, y - spike, x, y + spike);
      vertical.addColorStop(0, rgba(tone, 0));
      vertical.addColorStop(0.5, rgba(center, intensity * 0.95));
      vertical.addColorStop(1, rgba(tone, 0));
      stroke(x, y - spike, x, y + spike, s.light ? 0.75 : 1, vertical);
    };

    var spawnDust = function (x, y, nx, ny, speed) {
      if (dust.length > 48) return;
      var push = 3 + Math.random() * 10;
      var drift = (Math.random() - 0.5) * 8;
      dust.push({
        x: x + nx * (Math.random() * 3 - 1),
        y: y + ny * (Math.random() * 3 - 1),
        vx: nx * push - ny * drift - speed * -ny * 0.04,
        vy: ny * push + nx * drift - speed * nx * 0.04,
        age: 0,
        life: 0.35 + Math.random() * 0.5,
        size: 0.45 + Math.random() * 0.7,
        seed: Math.random() * TAU
      });
    };

    var draw = function (base, shape) {
      var s = state.boost > 0.001 ? Object.assign({}, base, { glow: Math.min(1.5, base.glow + 0.4 * state.boost) }) : base;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      if (state.width < 2 || state.height < 2) return;
      var offset = (BLEED + s.thickness / 2) * state.dpr;
      ctx.setTransform(state.dpr, 0, 0, state.dpr, offset, offset);
      ctx.globalCompositeOperation = s.light ? 'source-over' : 'lighter';
      ctx.lineCap = 'butt';

      var total = shape.total;
      var spacing = total / s.stars;
      var speed = Math.abs(state.motion);
      var sign = state.motion >= 0 ? 1 : -1;
      var span = s.trailLength * s.duration;
      var length = Math.min(speed * span, spacing * 0.92, total * 0.6);
      var intensity = state.reveal * (1 + 0.4 * state.boost + 0.6 * state.flash);

      var ring = state.flash * (s.light ? 0.18 : 0.32) + state.boost * state.reveal * (s.light ? 0.07 : 0.12);
      if (ring > 0.005) {
        ctx.lineWidth = s.thickness + 2 * s.glow;
        ctx.strokeStyle = rgba(colors.head, ring);
        ctx.beginPath();
        ctx.roundRect(0, 0, Math.max(1, state.width - s.thickness), Math.max(1, state.height - s.thickness), Math.max(0, shape.r));
        ctx.stroke();
      }

      var still = clamp(1 - speed / Math.max(1, (total / s.duration) * 0.6), 0, 1) * Math.min(1, intensity);
      var rest = (10 + 14 * s.glow + s.thickness * 2) * still;
      for (var i = 0; i < s.stars; i++) {
        var head = state.phase + i * spacing;
        drawTrail(s, shape, head, length, sign, Math.min(1, intensity));
        if (still > 0.01) {
          drawTrail(s, shape, head, rest, 1, still, false);
          drawTrail(s, shape, head, rest, -1, still, false);
        }
      }

      pulses.forEach(function (pulse) {
        var progress = pulse.age / 0.65;
        var fade = Math.pow(1 - progress, 2);
        var travel = (total / 2) * (1 - Math.pow(1 - Math.min(1, pulse.age / 0.5), 2));
        var tail = Math.min(travel, total * 0.16);
        [1, -1].forEach(function (way) {
          var front = pulse.origin + way * travel;
          drawTrail(s, shape, front, tail, way, fade);
          pointAt(shape, front, point);
          drawHead(s, point.x, point.y, fade * 0.8, 0.8);
        });
      });

      for (var j = 0; j < s.stars; j++) {
        pointAt(shape, state.phase + j * spacing, point);
        var twinkle = 0.82 + 0.18 * Math.sin(state.time * 6.1 + j * 2.3) * Math.sin(state.time * 2.7 + j);
        drawHead(s, point.x, point.y, Math.min(1.3, intensity), twinkle);
      }

      dust.forEach(function (mote) {
        var left = 1 - mote.age / mote.life;
        var shimmer = 0.45 + 0.55 * Math.sin(state.time * 20 + mote.seed);
        var alpha = left * shimmer * state.reveal * (s.light ? 0.35 : 0.9);
        if (alpha <= 0.01) return;
        ctx.fillStyle = rgba(s.light ? colors.head : mix(colors.tail, WHITE, 0.6), alpha);
        ctx.beginPath();
        ctx.arc(mote.x, mote.y, mote.size * (0.6 + 0.4 * left), 0, TAU);
        ctx.fill();
      });
    };

    var frame = function (now) {
      raf = 0;
      if (resizePending) {
        resizePending = false;
        applyMeasure();
      }
      if (!alive) return;
      var s = settings;
      var dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
      last = now;
      state.time += dt;

      var key = s.color + '|' + s.trailColor;
      if (key !== colors.key) {
        colors.key = key;
        colors.head = toRgb(s.color);
        colors.tail = toRgb(s.trailColor);
      }

      var shape = shapeFor(s);
      var total = shape.total;
      var spacing = total / s.stars;
      var engaged = state.hovered || state.focused;
      var cruise = reduce ? 0 : (s.direction * total) / s.duration;

      var revealTarget = s.hover === 'reveal' && !engaged ? 0 : 1;
      state.reveal += (revealTarget - state.reveal) * (1 - Math.exp(-dt / (revealTarget > state.reveal ? 0.16 : 0.45)));
      var boostTarget = s.hover === 'brighten' && engaged ? 1 : 0;
      state.boost += (boostTarget - state.boost) * (1 - Math.exp(-dt / (boostTarget > state.boost ? 0.18 : 0.5)));
      state.flash *= Math.exp(-dt / 0.22);

      state.velocity += (cruise - state.velocity) * (1 - Math.exp(-dt / 0.45));
      var extra = 0;
      if (state.lap >= 0) {
        var before = ease(Math.min(1, state.lap / LAP));
        state.lap += dt;
        extra = (ease(Math.min(1, state.lap / LAP)) - before) * total * s.direction;
        if (state.lap >= LAP) state.lap = -1;
      }
      state.motion = state.velocity + extra / dt;
      state.phase = wrap(state.phase + state.velocity * dt + extra, total);

      var pace = Math.abs(state.motion) / Math.max(1, Math.abs(total / s.duration));
      if (s.sparkle && !reduce && state.reveal > 0.05) {
        state.emit += dt * (2 + 6 * Math.min(2, pace)) * s.stars;
        while (state.emit > 1) {
          state.emit -= 1;
          pointAt(shape, state.phase + Math.floor(Math.random() * s.stars) * spacing, point);
          spawnDust(point.x, point.y, point.nx, point.ny, state.motion);
        }
      }
      for (var i = dust.length - 1; i >= 0; i--) {
        var mote = dust[i];
        mote.age += dt;
        mote.x += mote.vx * dt;
        mote.y += mote.vy * dt;
        mote.vx *= Math.exp(-dt * 2.2);
        mote.vy *= Math.exp(-dt * 2.2);
        if (mote.age >= mote.life) dust.splice(i, 1);
      }
      for (var k = pulses.length - 1; k >= 0; k--) {
        pulses[k].age += dt;
        if (pulses[k].age >= 0.65) pulses.splice(k, 1);
      }

      draw(s, shape);

      var settling =
        Math.abs(revealTarget - state.reveal) > 0.002 ||
        Math.abs(boostTarget - state.boost) > 0.002 ||
        state.flash > 0.01 ||
        pulses.length > 0 ||
        dust.length > 0;
      var moving = Math.abs(state.motion) > 0.05 || cruise !== 0 || state.lap >= 0;
      var showing = state.reveal > 0.002 || revealTarget > 0;
      if (state.visible && (settling || (moving && showing) || state.hovered)) raf = requestAnimationFrame(frame);
    };

    var onEnter = function (event) {
      var xy = local(event);
      state.pointerX = xy[0];
      state.pointerY = xy[1];
      state.hovered = true;
      if (settings.hover === 'reveal' && state.reveal < 0.15) {
        state.phase = project(shapeFor(settings), state.pointerX - settings.thickness / 2, state.pointerY - settings.thickness / 2);
        state.velocity = 0;
      }
      if (settings.hover === 'lap' && state.lap < 0 && !reduce) state.lap = 0;
      wake();
    };
    var onLeave = function () {
      state.hovered = false;
      wake();
    };
    var pulse = function (origin) {
      if (!settings.clickPulse) return;
      pulses.push({ origin: origin, age: 0 });
      if (pulses.length > 4) pulses.shift();
      state.flash = 1;
      wake();
    };
    var onDown = function (event) {
      if (event.button !== 0 && event.pointerType === 'mouse') return;
      var xy = local(event);
      pulse(project(shapeFor(settings), xy[0] - settings.thickness / 2, xy[1] - settings.thickness / 2));
    };
    var onClick = function (event) {
      if (event.detail === 0) pulse(state.phase);
    };
    var onFocus = function () {
      state.focused = root.matches(':focus-visible');
      if (state.focused && settings.hover === 'lap' && state.lap < 0 && !reduce) state.lap = 0;
      wake();
    };
    var onBlur = function () {
      state.focused = false;
      wake();
    };

    var resizeObserver = new ResizeObserver(measure);
    resizeObserver.observe(root);
    var visibility = new IntersectionObserver(function (entries) {
      state.visible = entries.some(function (entry) { return entry.isIntersecting; });
      if (state.visible) wake();
    });
    visibility.observe(root);
    root.addEventListener('pointerenter', onEnter);
    root.addEventListener('pointerleave', onLeave);
    root.addEventListener('pointerdown', onDown);
    root.addEventListener('click', onClick);
    root.addEventListener('focus', onFocus);
    root.addEventListener('blur', onBlur);
    measure();

    return function destroy() {
      alive = false;
      cancelAnimationFrame(raf);
      resizeObserver.disconnect();
      visibility.disconnect();
      root.removeEventListener('pointerenter', onEnter);
      root.removeEventListener('pointerleave', onLeave);
      root.removeEventListener('pointerdown', onDown);
      root.removeEventListener('click', onClick);
      root.removeEventListener('focus', onFocus);
      root.removeEventListener('blur', onBlur);
      if (canvas.parentNode === root) root.removeChild(canvas);
    };
  }

  // Auto-attach to the parse button, desktop only (>= 860px).
  function init() {
    var btn = document.getElementById('parseBtn');
    if (!btn) return;
    var mq = window.matchMedia('(min-width: 860px)');
    var destroy = null;
    var apply = function () {
      if (mq.matches) {
        if (!destroy) {
          btn.classList.add('star-border-btn');
          destroy = attachStarBorder(btn, {
            color: '#ffffff',
            trailColor: '#ffffff',
            duration: 4,
            thickness: 1,
            radius: 999,
            trailLength: 0.3,
            stars: 1,
            glow: 0.6,
            sparkle: false,
            direction: 'clockwise',
            hover: 'lap',
            clickPulse: true,
            theme: 'dark'
          });
        }
      } else if (destroy) {
        destroy();
        destroy = null;
        btn.classList.remove('star-border-btn');
      }
    };
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', apply);
    else if (typeof mq.addListener === 'function') mq.addListener(apply);
    apply();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
