/* SpotlightCard — vanilla JS port of the React Bits SpotlightCard.
   A soft spotlight follows the pointer across the card, with a border
   glow near the pointer. Light-theme tuned for this site: brand-green
   tint, subtle intensity. Only runs on hover-capable devices; on touch
   the cards stay plain. */

(function () {
  'use strict';

  var DEFAULTS = {
    spotlightColor: 'rgba(5, 150, 105, 0.14)',
    spotlightSize: 320,
    softness: 0.55,
    smoothing: 0.18,
    borderGlow: true,
    proximity: false,
    ambient: 0
  };

  function createSpotlightCard(el, options) {
    var opts = {};
    var k;
    for (k in DEFAULTS) opts[k] = DEFAULTS[k];
    if (options) for (k in options) opts[k] = options[k];

    el.classList.add('spotlight-card');
    if (opts.borderGlow) el.classList.add('spotlight-card--border-glow');

    var target = { x: -600, y: -600, opacity: 0 };
    var current = { x: -600, y: -600, opacity: 0 };
    var raf = 0;
    var alive = true;
    var running = false;

    function apply() {
      el.style.setProperty('--spot-x', current.x + 'px');
      el.style.setProperty('--spot-y', current.y + 'px');
      el.style.setProperty('--spot-opacity', current.opacity.toFixed(3));
      el.style.setProperty('--spotlight-size', opts.spotlightSize + 'px');
      el.style.setProperty('--spotlight-color', opts.spotlightColor);
    }

    function animate() {
      raf = 0;
      if (!alive) return;
      var dx = target.x - current.x;
      var dy = target.y - current.y;
      var dOp = target.opacity - current.opacity;
      current.x += dx * opts.smoothing;
      current.y += dy * opts.smoothing;
      current.opacity += dOp * opts.smoothing;
      apply();
      var moving = Math.abs(dx) > 0.1 || Math.abs(dy) > 0.1 || Math.abs(dOp) > 0.005;
      if (moving) {
        raf = requestAnimationFrame(animate);
      } else {
        running = false;
      }
    }

    function wake() {
      if (!running && alive) {
        running = true;
        raf = requestAnimationFrame(animate);
      }
    }

    function onPointerMove(e) {
      var rect = el.getBoundingClientRect();
      target.x = e.clientX - rect.left;
      target.y = e.clientY - rect.top;
      target.opacity = 1;
      wake();
    }

    function onPointerLeave() {
      target.opacity = 0;
      wake();
    }

    function onPointerEnter(e) {
      onPointerMove(e);
    }

    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerenter', onPointerEnter);
    el.addEventListener('pointerleave', onPointerLeave);
    apply();

    return {
      update: function (next) {
        if (next) for (var key in next) opts[key] = next[key];
        apply();
      },
      destroy: function () {
        alive = false;
        if (raf) cancelAnimationFrame(raf);
        el.removeEventListener('pointermove', onPointerMove);
        el.removeEventListener('pointerenter', onPointerEnter);
        el.removeEventListener('pointerleave', onPointerLeave);
        el.classList.remove('spotlight-card', 'spotlight-card--border-glow');
        el.style.removeProperty('--spot-x');
        el.style.removeProperty('--spot-y');
        el.style.removeProperty('--spot-opacity');
        el.style.removeProperty('--spotlight-size');
        el.style.removeProperty('--spotlight-color');
      }
    };
  }

  /* Attach to every element matching the selector (no-op on touch-only
     devices, where a pointer-following spotlight has nothing to follow). */
  function initSpotlightCards(selector, options) {
    if (window.matchMedia('(hover: none)').matches) return [];
    var nodes = document.querySelectorAll(selector);
    var instances = [];
    for (var i = 0; i < nodes.length; i++) {
      instances.push(createSpotlightCard(nodes[i], options));
    }
    return instances;
  }

  window.createSpotlightCard = createSpotlightCard;
  window.initSpotlightCards = initSpotlightCards;
})();
