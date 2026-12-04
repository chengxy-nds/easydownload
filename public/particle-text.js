/* ParticleText — vanilla JS port of the React Bits ParticleText component,
   focused for the EasyDownload logo: gather intro, pointer repel,
   click burst, idle drift, brand-green motion highlight + glow.
   Canvas 2D, no dependencies. */

(function () {
  'use strict';

  var TAU = Math.PI * 2;
  var TONES = 12;
  var FADES = 8;
  var HEAT_RANGE = 36;
  var HEAT_DEADZONE = 3;
  var BURST_SPRING = 18;
  var BURST_DAMPING = 7.5;

  function clamp(v, min, max) { return Math.min(max, Math.max(min, v)); }
  function easeOutCubic(t) { return 1 - Math.pow(1 - t, 3); }
  function fadeAlpha(level) { return 0.35 + (0.65 * level) / (FADES - 1); }

  /* options:
     text, fontSize (px), fontWeight, fontFamily,
     color (rest), highlightColor, particleSize, density,
     gatherDuration, stagger, scatter, pointerRepel, repelRadius,
     idleDrift, burstStrength, clickBurst, glow, trigger ('mount'|'hover'|'click') */
  function createParticleText(container, options) {
    var opts = options || {};
    var text = opts.text || 'EasyDownload';
    var fontSize = opts.fontSize || 15;
    var fontWeight = opts.fontWeight || 700;
    var fontFamily = opts.fontFamily || 'inherit';
    var particleSize = opts.particleSize || 1.5;
    var density = opts.density || 3;
    var gatherDuration = opts.gatherDuration || 1200;
    var stagger = opts.stagger || 300;
    var scatter = opts.scatter || 60;
    var pointerRepel = opts.pointerRepel || 30;
    var repelRadius = opts.repelRadius || 60;
    var idleDrift = opts.idleDrift || 0.5;
    var burstStrength = opts.burstStrength != null ? opts.burstStrength : 0.8;
    var clickBurst = opts.clickBurst !== false;
    var glow = opts.glow !== false;
    var trigger = opts.trigger || 'mount';

    var canvas = document.createElement('canvas');
    canvas.className = 'particle-text__canvas';
    canvas.setAttribute('aria-hidden', 'true');
    var sr = document.createElement('span');
    sr.className = 'particle-text__sr';
    sr.textContent = text;
    container.appendChild(canvas);
    container.appendChild(sr);
    var ctx = canvas.getContext('2d');
    var layer = document.createElement('canvas');
    var layerCtx = layer.getContext('2d');
    var probe = document.createElement('canvas');
    probe.width = 1;
    probe.height = 1;
    var probeCtx = probe.getContext('2d', { willReadFrequently: true });

    var reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var particles = [];
    var raf = 0;
    var last = 0;
    var alive = true;
    var visible = true;
    var gathering = false;
    var gatherStart = 0;
    var bursting = false;
    var width = 0;
    var height = 0;
    var dpr = 1;
    var palette = [];
    var glowColor = '#000000';
    var accent = { r: 0, g: 0, b: 0 };
    var colorKey = '';
    var bounds = { left: 0, right: 0, top: 0, bottom: 0 };
    var buckets = [];
    for (var b = 0; b < TONES * FADES; b++) buckets.push([]);
    var pointer = { active: false, x: 0, y: 0, smoothX: 0, smoothY: 0 };

    function toRgb(value) {
      probeCtx.clearRect(0, 0, 1, 1);
      probeCtx.fillStyle = '#000000';
      probeCtx.fillStyle = value;
      probeCtx.fillRect(0, 0, 1, 1);
      var d = probeCtx.getImageData(0, 0, 1, 1).data;
      return { r: d[0], g: d[1], b: d[2] };
    }

    function ensureColors() {
      var current = window.getComputedStyle(container).color || '#000000';
      var base = opts.color || current;
      var highlight = opts.highlightColor || '#059669';
      var key = base + '|' + highlight;
      if (key === colorKey) return;
      colorKey = key;
      var from = toRgb(base);
      accent = toRgb(highlight);
      glowColor = 'rgb(' + accent.r + ', ' + accent.g + ', ' + accent.b + ')';
      palette = [];
      for (var i = 0; i < TONES; i++) {
        var t = i / (TONES - 1);
        var r = Math.round(from.r + (accent.r - from.r) * t);
        var g = Math.round(from.g + (accent.g - from.g) * t);
        var b2 = Math.round(from.b + (accent.b - from.b) * t);
        palette.push('rgb(' + r + ', ' + g + ', ' + b2 + ')');
      }
    }

    function resolveFamily() {
      if (!fontFamily || fontFamily === 'inherit') {
        return window.getComputedStyle(container).fontFamily || 'sans-serif';
      }
      return fontFamily;
    }

    function sampleText() {
      var rect = container.getBoundingClientRect();
      var nextWidth = Math.floor(rect.width);
      var nextHeight = Math.floor(rect.height);
      if (nextWidth <= 0 || nextHeight <= 0) return;
      var nextDpr = Math.min(window.devicePixelRatio || 1, 2);
      var family = resolveFamily();
      var font = fontWeight + ' ' + fontSize + 'px ' + family;

      var offscreen = document.createElement('canvas');
      var offCtx = offscreen.getContext('2d', { willReadFrequently: true });
      if (!offCtx) return;
      offCtx.font = font;
      var metrics = offCtx.measureText(text);
      var left = Math.ceil(metrics.actualBoundingBoxLeft || 0);
      var right = Math.ceil(metrics.actualBoundingBoxRight || metrics.width);
      var ascent = Math.ceil(metrics.actualBoundingBoxAscent || fontSize * 0.78);
      var descent = Math.ceil(metrics.actualBoundingBoxDescent || fontSize * 0.22);
      var padding = Math.max(6, Math.ceil(fontSize * 0.1));
      var textWidth = Math.max(1, left + right);
      var textHeight = Math.max(1, ascent + descent);
      offscreen.width = textWidth + padding * 2;
      offscreen.height = textHeight + padding * 2;
      offCtx.clearRect(0, 0, offscreen.width, offscreen.height);
      offCtx.font = font;
      offCtx.textAlign = 'left';
      offCtx.textBaseline = 'alphabetic';
      offCtx.fillStyle = '#ffffff';
      offCtx.fillText(text, padding - left, padding + ascent);

      var imageData = offCtx.getImageData(0, 0, offscreen.width, offscreen.height);
      var targets = [];
      var sampleStep = Math.max(2, Math.floor(density));
      for (var y = 0; y < offscreen.height; y += sampleStep) {
        for (var x = 0; x < offscreen.width; x += sampleStep) {
          var alpha = imageData.data[(y * offscreen.width + x) * 4 + 3];
          if (alpha > 40) {
            targets.push({
              x: nextWidth / 2 - offscreen.width / 2 + x,
              y: nextHeight / 2 - offscreen.height / 2 + y,
              alpha: alpha / 255
            });
          }
        }
      }
      var maxParticles = Math.max(900, Math.min(5200, Math.floor((nextWidth * nextHeight) / 90)));
      var stride = Math.max(1, Math.ceil(targets.length / maxParticles));
      var selected = targets.filter(function (_, index) { return index % stride === 0; });

      width = nextWidth;
      height = nextHeight;
      dpr = nextDpr;
      canvas.width = Math.max(1, Math.floor(width * dpr));
      canvas.height = Math.max(1, Math.floor(height * dpr));
      layer.width = canvas.width;
      layer.height = canvas.height;

      bounds.left = Infinity; bounds.right = -Infinity;
      bounds.top = Infinity; bounds.bottom = -Infinity;
      selected.forEach(function (t) {
        bounds.left = Math.min(bounds.left, t.x);
        bounds.right = Math.max(bounds.right, t.x);
        bounds.top = Math.min(bounds.top, t.y);
        bounds.bottom = Math.max(bounds.bottom, t.y);
      });
      if (!selected.length) {
        bounds.left = bounds.right = width / 2;
        bounds.top = bounds.bottom = height / 2;
      }

      particles = selected.map(function (target, index) {
        var seed = ((index * 9301 + 49297) % 233280) / 233280;
        var depth = 0.45 + (((index * 233 + 97) % 1000) / 1000) * 0.9;
        return {
          x: target.x, y: target.y,
          startX: target.x, startY: target.y,
          targetX: target.x, targetY: target.y,
          weight: target.alpha,
          tone: clamp(target.x / Math.max(1, width) + (seed - 0.5) * 0.35, 0, 1),
          seed: seed, depth: depth, delay: 0,
          ox: 0, oy: 0, vx: 0, vy: 0
        };
      });
      bursting = false;
      if (!pointer.active) {
        pointer.x = width / 2;
        pointer.y = height / 2;
        pointer.smoothX = pointer.x;
        pointer.smoothY = pointer.y;
      }
      startIntro(true);
      step(performance.now());
      wake();
    }

    function startIntro(initial) {
      if (!particles.length) return;
      var spread = reducedMotion ? 0 : scatter;
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        var angle = p.seed * TAU;
        var distance = spread * (0.35 + p.depth * 0.75);
        p.startX = p.targetX + Math.cos(angle) * distance + (p.seed - 0.5) * spread * 0.45;
        p.startY = p.targetY + Math.sin(angle) * distance + (p.depth - 0.9) * spread * 0.45;
        p.delay = reducedMotion ? 0 : p.seed * stagger;
        if (initial) {
          p.x = p.startX;
          p.y = p.startY;
        }
      }
      gatherStart = performance.now();
      gathering = true;
      wake();
    }

    function burst(x, y) {
      if (!particles.length) return;
      var strength = Math.max(0, Number(burstStrength) || 0);
      if (!strength) return;
      var radius = 90 + 70 * Math.sqrt(strength) + repelRadius * 0.25;
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        var dx = p.x - x;
        var dy = p.y - y;
        var distance = Math.hypot(dx, dy);
        if (distance > radius) continue;
        var falloff = 1 - distance / radius;
        var power = 950 * strength * (0.2 + 0.8 * falloff * falloff) * (0.65 + p.depth * 0.45);
        var angle = Math.atan2(dy, dx) + (p.seed - 0.5) * 0.9;
        p.vx += Math.cos(angle) * power;
        p.vy += Math.sin(angle) * power;
      }
      bursting = true;
      wake();
    }

    function drawGroup(target, group, base) {
      target.beginPath();
      for (var i = 0; i < group.length; i++) {
        var p = group[i];
        var size = Math.max(0.6, base * (0.75 + p.weight * 0.45));
        if (size <= 2.1) {
          target.rect(p.x - size / 2, p.y - size / 2, size, size);
        } else {
          target.moveTo(p.x + size / 2, p.y);
          target.arc(p.x, p.y, size / 2, 0, TAU);
        }
      }
      target.fill();
    }

    function step(now) {
      var dt = last ? Math.min(0.05, Math.max(0, (now - last) / 1000)) : 1 / 60;
      last = now;
      ensureColors();
      var frames = Math.max(dt * 60, 0.001);
      var follow = reducedMotion ? 1 : 1 - Math.pow(0.78, frames);
      var chase = 1 - Math.pow(0.82, frames);
      pointer.smoothX += (pointer.x - pointer.smoothX) * chase;
      pointer.smoothY += (pointer.y - pointer.smoothY) * chase;

      var repel = pointer.active && !reducedMotion && pointerRepel > 0 && repelRadius > 0;
      var drift = !reducedMotion && idleDrift > 0;
      var time = now * 0.001;
      var sizeBase = Math.max(0.1, Number(particleSize) || 0);
      var complete = true;
      var moving = false;
      var settling = false;

      for (var k = 0; k < buckets.length; k++) buckets[k].length = 0;

      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        var baseX = p.targetX;
        var baseY = p.targetY;
        var progress = 1;
        if (gathering) {
          var local = (now - gatherStart - p.delay) / Math.max(1, gatherDuration);
          progress = clamp(local, 0, 1);
          var eased = easeOutCubic(progress);
          baseX = p.startX + (p.targetX - p.startX) * eased;
          baseY = p.startY + (p.targetY - p.startY) * eased;
          if (progress < 1) complete = false;
        } else if (drift) {
          baseX += Math.sin(time * 0.9 + p.seed * 10) * idleDrift * p.depth;
          baseY += Math.cos(time * 0.75 + p.depth * 10) * idleDrift * p.depth;
        }

        if (bursting) {
          p.vx += (-BURST_SPRING * p.ox - BURST_DAMPING * p.vx) * dt;
          p.vy += (-BURST_SPRING * p.oy - BURST_DAMPING * p.vy) * dt;
          p.ox += p.vx * dt;
          p.oy += p.vy * dt;
          if (Math.abs(p.ox) + Math.abs(p.oy) > 0.05 || Math.abs(p.vx) + Math.abs(p.vy) > 1) {
            settling = true;
          } else {
            p.ox = 0; p.oy = 0; p.vx = 0; p.vy = 0;
          }
          baseX += p.ox;
          baseY += p.oy;
        }

        if (repel) {
          var dx = baseX - pointer.smoothX;
          var dy = baseY - pointer.smoothY;
          var distance = Math.hypot(dx, dy);
          if (distance > 0 && distance < repelRadius) {
            var force = Math.pow(1 - distance / repelRadius, 2) * pointerRepel;
            baseX += (dx / distance) * force;
            baseY += (dy / distance) * force;
          }
        }

        var moveX = (baseX - p.x) * follow;
        var moveY = (baseY - p.y) * follow;
        p.x += moveX;
        p.y += moveY;
        if (Math.abs(moveX) + Math.abs(moveY) > 0.02) moving = true;

        var heat = clamp((Math.hypot(p.x - p.targetX, p.y - p.targetY) - HEAT_DEADZONE) / HEAT_RANGE, 0, 1);
        var tone = Math.round(heat * (TONES - 1));
        var fade = Math.round(progress * (FADES - 1));
        buckets[fade * TONES + tone].push(p);
      }

      if (gathering && complete) gathering = false;
      if (bursting && !settling) bursting = false;

      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      if (glow) {
        layerCtx.setTransform(1, 0, 0, 1, 0, 0);
        layerCtx.clearRect(0, 0, layer.width, layer.height);
        layerCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
        layerCtx.fillStyle = glowColor;
        var lit = false;
        for (var f = 0; f < FADES; f++) {
          for (var t = 1; t < TONES; t++) {
            var group = buckets[f * TONES + t];
            if (!group.length) continue;
            layerCtx.globalAlpha = (t / (TONES - 1)) * fadeAlpha(f);
            drawGroup(layerCtx, group, sizeBase);
            lit = true;
          }
        }
        layerCtx.globalAlpha = 1;
        if (lit) {
          ctx.shadowColor = glowColor;
          ctx.shadowBlur = (3 + sizeBase * 1.5) * dpr;
          ctx.drawImage(layer, 0, 0, width, height);
          ctx.shadowBlur = 0;
          ctx.shadowColor = 'transparent';
        }
      }

      for (var f2 = 0; f2 < FADES; f2++) {
        ctx.globalAlpha = fadeAlpha(f2);
        for (var t2 = 0; t2 < TONES; t2++) {
          var group2 = buckets[f2 * TONES + t2];
          if (!group2.length) continue;
          ctx.fillStyle = palette[t2];
          drawGroup(ctx, group2, sizeBase);
        }
      }
      ctx.globalAlpha = 1;

      return gathering || moving || repel || drift || bursting;
    }

    function frame(now) {
      raf = 0;
      if (!alive) return;
      var busy = step(now);
      if (busy && visible && alive) raf = requestAnimationFrame(frame);
    }

    function wake() {
      if (raf || !visible || !alive) return;
      last = 0;
      raf = requestAnimationFrame(frame);
    }

    function locate(event) {
      var rect = canvas.getBoundingClientRect();
      pointer.x = event.clientX - rect.left;
      pointer.y = event.clientY - rect.top;
    }

    function onPointerMove(event) {
      locate(event);
      if (!pointer.active) {
        pointer.smoothX = pointer.x;
        pointer.smoothY = pointer.y;
      }
      pointer.active = true;
      wake();
    }
    function onPointerLeave() {
      pointer.active = false;
      wake();
    }
    function onPointerEnter(event) {
      onPointerMove(event);
      if (trigger === 'hover') startIntro(false);
    }
    function onPointerDown(event) {
      if (trigger === 'click' || !clickBurst || reducedMotion) return;
      var rect = canvas.getBoundingClientRect();
      burst(event.clientX - rect.left, event.clientY - rect.top);
    }
    function onClick() {
      if (trigger === 'click') startIntro(false);
    }

    canvas.addEventListener('pointerenter', onPointerEnter);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerleave', onPointerLeave);
    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('click', onClick);

    var resizeObserver = new ResizeObserver(function () { sampleText(); });
    resizeObserver.observe(container);
    var intersectionObserver = new IntersectionObserver(function (entries) {
      visible = entries[0].isIntersecting;
      wake();
    });
    intersectionObserver.observe(container);

    // Wait for fonts, then sample
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { if (alive) sampleText(); });
    } else {
      sampleText();
    }
    sampleText();

    return {
      replay: function () { startIntro(false); },
      destroy: function () {
        alive = false;
        cancelAnimationFrame(raf);
        resizeObserver.disconnect();
        intersectionObserver.disconnect();
        canvas.removeEventListener('pointerenter', onPointerEnter);
        canvas.removeEventListener('pointermove', onPointerMove);
        canvas.removeEventListener('pointerleave', onPointerLeave);
        canvas.removeEventListener('pointerdown', onPointerDown);
        canvas.removeEventListener('click', onClick);
        if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
        if (sr.parentNode) sr.parentNode.removeChild(sr);
      }
    };
  }

  window.createParticleText = createParticleText;
})();
