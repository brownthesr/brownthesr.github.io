// ActivationSMC on a toy reward map: axes are (layer, steering strength).
// The sampler is the real algorithm (ESS-controlled tempering, systematic
// resampling, Metropolis-Hastings moves); only the reward is synthetic.
(function() {
  'use strict';

  var LAYERS = 32;
  // Toy reward: [layer, strength, layer width, strength width, height]
  var BUMPS = [
    [8, 0.42, 2.6, 0.17, 0.66],
    [14, 0.80, 2.0, 0.10, 0.60],
    [17, 0.20, 2.4, 0.09, 0.52],
    [23, 0.83, 2.1, 0.095, 0.97],
    [28, 0.36, 1.8, 0.12, 0.50]
  ];

  function reward(l, a) {
    var best = 0;
    for (var i = 0; i < BUMPS.length; i++) {
      var b = BUMPS[i];
      var dl = (l - b[0]) / b[2];
      var da = (a - b[1]) / b[3];
      best = Math.max(best, b[4] * Math.exp(-0.5 * (dl * dl + da * da)));
    }
    // Small layer-to-layer irregularity, so neighbouring layers are not smooth
    return Math.max(0, best + 0.03 * Math.sin(l * 2.7) * (0.4 + best));
  }

  // Decoupled tuning: pick the layer at a default strength, then the strength.
  function greedy(defaultStrength) {
    var l = 0, a = defaultStrength, best = -1, i, r;
    for (i = 0; i < LAYERS; i++) {
      r = reward(i, defaultStrength);
      if (r > best) { best = r; l = i; }
    }
    for (i = 0; i <= 20; i++) {
      r = reward(l, i / 20);
      if (r > best) { best = r; a = i / 20; }
    }
    return { l: l, a: a, r: best, evals: LAYERS + 21 };
  }

  function gaussian(rng) {
    return Math.sqrt(-2 * Math.log(1 - rng())) * Math.cos(2 * Math.PI * rng());
  }

  function weights(ps, dTau) {
    var max = -Infinity, sum = 0, i;
    for (i = 0; i < ps.length; i++) max = Math.max(max, ps[i].r);
    var w = ps.map(function(p) { return Math.exp(dTau * (p.r - max)); });
    for (i = 0; i < w.length; i++) sum += w[i];
    return w.map(function(x) { return x / sum; });
  }

  function ess(w) {
    var s = 0;
    for (var i = 0; i < w.length; i++) s += w[i] * w[i];
    return 1 / s;
  }

  // Runs the whole search and records frames for playback.
  function runSMC(opts) {
    var rng = opts.rng || Math.random;
    var N = opts.particles;
    var tauMax = 1 / opts.temperature;
    var rho = 0.6, MH_STEPS = 3;
    var ps = [], frames = [], evals = 0, best = null, i, k;

    function make(l, a) {
      var p = { l: l, a: a, r: reward(l, a) };
      evals++;
      if (!best || p.r > best.r) best = p;
      return p;
    }
    function fromPrior() { return make(Math.floor(rng() * LAYERS), rng()); }

    for (i = 0; i < N; i++) ps.push(fromPrior());
    frames.push({ phase: 'Sample from the prior', from: ps, to: ps, w: null, tau: 0, best: best, evals: evals });

    var tau = 0;
    while (tau < tauMax && frames.length < 200) {
      // Largest temperature step that keeps ESS >= rho * N
      var step = tauMax - tau;
      if (ess(weights(ps, step)) < rho * N) {
        var lo = 0, hi = step;
        for (k = 0; k < 40; k++) {
          var mid = (lo + hi) / 2;
          if (ess(weights(ps, mid)) >= rho * N) lo = mid; else hi = mid;
        }
        step = Math.max(lo, 1e-3);
      }
      var w = weights(ps, step);
      tau = Math.min(tauMax, tau + step);
      frames.push({ phase: 'Reweight by reward', from: ps, to: ps, w: w, tau: tau, best: best, evals: evals });

      // Systematic resampling
      var next = [], u = rng() / N, c = w[0], j = 0;
      for (i = 0; i < N; i++) {
        while (u > c && j < N - 1) c += w[++j];
        next.push(ps[j]);
        u += 1 / N;
      }
      // MH moves: mostly local, sometimes a fresh draw. Both proposals are
      // symmetric under the uniform prior, so the ratio is just the reward tilt.
      var moved = next.map(function(p) {
        for (var s = 0; s < MH_STEPS; s++) {
          var q;
          if (rng() < 0.2) {
            q = fromPrior();
          } else {
            var l = p.l + Math.round(gaussian(rng) * 1.5);
            var a = p.a + gaussian(rng) * 0.06;
            if (l < 0 || l >= LAYERS || a < 0 || a > 1) continue;
            q = make(l, a);
          }
          if (rng() < Math.exp(tau * (q.r - p.r))) p = q;
        }
        return p;
      });
      frames.push({ phase: 'Resample and mutate', from: next, to: moved, w: null, tau: tau, best: best, evals: evals });
      ps = moved;
    }
    frames.push({ phase: 'Keep the best configuration', from: ps, to: ps, w: null, tau: tau, best: best, evals: evals, done: true });
    return frames;
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { reward: reward, greedy: greedy, runSMC: runSMC, LAYERS: LAYERS };
    return;
  }

  // ---------- drawing ----------
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var GREEDY = greedy(0.5);

  function heatmap() {
    var c = document.createElement('canvas');
    var H = 90;
    c.width = LAYERS; c.height = H;
    var x = c.getContext('2d');
    var img = x.createImageData(LAYERS, H);
    for (var l = 0; l < LAYERS; l++) {
      for (var j = 0; j < H; j++) {
        var v = Math.min(1, reward(l, 1 - (j + 0.5) / H));
        var o = (j * LAYERS + l) * 4;
        // near-black -> gold
        img.data[o] = 16 + 196 * v;
        img.data[o + 1] = 16 + 138 * v;
        img.data[o + 2] = 14 + 22 * v;
        img.data[o + 3] = 255;
      }
    }
    x.putImageData(img, 0, 0);
    return c;
  }

  function Surface(canvas, opts) {
    var ctx = canvas.getContext('2d');
    var map = heatmap();
    var self = this;
    this.frames = runSMC(opts.params());
    this.index = 0;
    this.t = 0;
    this.raf = null;
    this.last = 0;
    this.playing = false;

    function box(w, h) {
      return opts.axes ? { x: 46, y: 14, w: w - 60, h: h - 56 } : { x: 0, y: 0, w: w, h: h };
    }
    function jitter(i) { return (((i * 0.618034) % 1) - 0.5) * 0.7; }

    this.draw = function() {
      var dpr = window.portfolioDPR ? window.portfolioDPR() : 1;
      var w = canvas.width / dpr, h = canvas.height / dpr;
      var b = box(w, h), f = self.frames[self.index];
      var e = self.t * self.t * (3 - 2 * self.t);
      var px = function(l) { return b.x + (l + 0.5) / LAYERS * b.w; };
      var py = function(a) { return b.y + (1 - a) * b.h; };
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.imageSmoothingEnabled = !opts.axes;
      ctx.drawImage(map, b.x, b.y, b.w, b.h);

      if (opts.axes) {
        ctx.fillStyle = '#b0a890';
        ctx.font = '12px Inter, sans-serif';
        ctx.textAlign = 'center';
        [0, 8, 16, 24, 31].forEach(function(l) { ctx.fillText(l, px(l), b.y + b.h + 17); });
        ctx.fillText('Intervention layer', b.x + b.w / 2, b.y + b.h + 36);
        ctx.textAlign = 'right';
        [0, 0.5, 1].forEach(function(a) { ctx.fillText(a.toFixed(1), b.x - 7, py(a) + 4); });
        ctx.save();
        ctx.translate(13, b.y + b.h / 2);
        ctx.rotate(-Math.PI / 2);
        ctx.textAlign = 'center';
        ctx.fillText('Steering strength', 0, 0);
        ctx.restore();
      }

      var n = f.to.length;
      var base = Math.max(2.4, Math.min(b.w, b.h) * 0.011);
      for (var i = 0; i < n; i++) {
        var p = f.from[i], q = f.to[i];
        var x = px(p.l + (q.l - p.l) * e + jitter(i));
        var y = py(p.a + (q.a - p.a) * e);
        var rad = base;
        if (f.w) rad = base * (1 + (Math.min(2.2, Math.sqrt(f.w[i] * n)) - 1) * e);
        ctx.beginPath();
        ctx.arc(x, y, Math.max(0.8, rad), 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(120,184,236,0.9)';
        ctx.fill();
        ctx.lineWidth = 1;
        ctx.strokeStyle = 'rgba(10,14,20,0.8)';
        ctx.stroke();
      }

      // Greedy answer (rose diamond), SMC best so far (white ring)
      var gx = px(GREEDY.l), gy = py(GREEDY.a), s = base * 2.6;
      ctx.beginPath();
      ctx.moveTo(gx, gy - s); ctx.lineTo(gx + s, gy); ctx.lineTo(gx, gy + s); ctx.lineTo(gx - s, gy);
      ctx.closePath();
      ctx.fillStyle = '#c86888';
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = '#0d0d0d';
      ctx.stroke();
      if (self.index > 0) {
        ctx.beginPath();
        ctx.arc(px(f.best.l), py(f.best.a), base * 3.2, 0, Math.PI * 2);
        ctx.lineWidth = 2;
        ctx.strokeStyle = '#ffffff';
        ctx.stroke();
      }
      if (opts.onFrame) opts.onFrame(f);
    };

    function tick(now) {
      var dt = Math.min(0.05, (now - self.last) / 1000);
      self.last = now;
      var f = self.frames[self.index];
      self.t += dt / (f.done ? 2.2 : opts.stepSeconds);
      if (self.t >= 1) {
        if (self.index < self.frames.length - 1) {
          self.index++; self.t = 0;
        } else if (opts.loop) {
          self.restart();
        } else {
          self.t = 1; self.playing = false;
        }
      }
      self.draw();
      self.raf = self.playing ? requestAnimationFrame(tick) : null;
    }
    this.restart = function() {
      self.frames = runSMC(opts.params());
      self.index = 0; self.t = 0;
    };
    this.play = function() {
      if (reduced) { self.index = self.frames.length - 1; self.t = 1; self.draw(); return; }
      self.playing = true;
      if (self.raf == null) { self.last = performance.now(); self.raf = requestAnimationFrame(tick); }
    };
    this.pause = function() { self.playing = false; };

    canvas.addEventListener('canvas-resize', this.draw);
    canvas.closest('.canvas-placeholder').classList.add('canvas-active');
    this.draw();
  }

  function init() {
    var reg = window.portfolioCanvases;
    if (!reg) return;

    if (reg['project-activation-smc']) {
      var canvas = reg['project-activation-smc'].canvas;
      var card = new Surface(canvas, {
        stepSeconds: 0.55, loop: true,
        params: function() { return { particles: 48, temperature: 0.05 }; }
      });
      var el = canvas.closest('.project-card');
      el.addEventListener('mouseenter', card.play);
      el.addEventListener('mouseleave', card.pause);
      el.addEventListener('focus', card.play);
      el.addEventListener('blur', card.pause);
    }

    if (reg['asmc-demo']) {
      var get = function(id) { return document.getElementById(id); };
      var n = get('asmc-particles'), temp = get('asmc-temp'), run = get('asmc-run');
      get('asmc-greedy').textContent = GREEDY.r.toFixed(2) + ' at layer ' + GREEDY.l + ', strength ' + GREEDY.a.toFixed(2);
      var demo = new Surface(reg['asmc-demo'].canvas, {
        stepSeconds: 0.7, loop: false, axes: true,
        params: function() { return { particles: +n.value, temperature: +temp.value }; },
        onFrame: function(f) {
          get('asmc-phase').textContent = f.phase;
          get('asmc-best').textContent = f.best.r.toFixed(2) + ' at layer ' + f.best.l + ', strength ' + f.best.a.toFixed(2);
          get('asmc-evals').textContent = f.evals;
        }
      });
      var labels = function() {
        get('asmc-particles-out').textContent = n.value;
        get('asmc-temp-out').textContent = (+temp.value).toFixed(2);
      };
      var again = function() { labels(); demo.restart(); demo.play(); };
      n.addEventListener('input', again);
      temp.addEventListener('input', again);
      run.addEventListener('click', again);
      labels();
      // Start the first time the demo scrolls into view
      var seen = new IntersectionObserver(function(entries) {
        if (entries[0].isIntersecting) { seen.disconnect(); demo.play(); }
      }, { threshold: 0.4 });
      seen.observe(reg['asmc-demo'].canvas);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', function() { setTimeout(init, 150); });
  } else {
    setTimeout(init, 150);
  }
})();
