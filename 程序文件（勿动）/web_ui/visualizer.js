(() => {
  'use strict';

  const LM = (window.LM = window.LM || {});
  const $ = (id) => document.getElementById(id);

  const VALID_MODES = ['quiet', 'soft', 'adaptive', 'immersive'];

  const vis = {
    mode: 'adaptive', // quiet | soft | adaptive | immersive
    rafId: null,
    lastTs: 0,
    freqData: null,
    bass: 0,
    mid: 0,
    treble: 0,
    rms: 0,
    beat: 0,
    bassAvg: 0.15,
    perfTier: 'high', // high | medium | low
    slowFrameAccum: 0,
    particles: [],
    waveRings: [],
    waveSpawnAccum: 0,
    particleCanvas: null,
    spectrumCanvas: null,
    rootStyleApplied: false,
  };

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function effectiveMode() {
    if (prefersReducedMotion()) return 'quiet';
    if (LM.motion && LM.motion.effectiveMotionLevel() === 'off') return 'quiet';
    if (LM.motion && LM.motion.effectiveMotionLevel() === 'lite' && vis.mode === 'immersive') return 'soft';
    return VALID_MODES.includes(vis.mode) ? vis.mode : 'adaptive';
  }

  function initParticles(count) {
    vis.particles = Array.from({ length: count }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 0.9 + Math.random() * 1.9,
      vx: (Math.random() - 0.5) * 0.012,
      vy: -(0.008 + Math.random() * 0.016),
      alpha: 0.14 + Math.random() * 0.32,
      phase: Math.random() * Math.PI * 2,
    }));
  }

  function clearCanvases() {
    [vis.spectrumCanvas, vis.particleCanvas].forEach((cv) => {
      if (!cv) return;
      const ctx = cv.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, cv.width, cv.height);
    });
  }

  function resetVisualProps() {
    const root = document.documentElement;
    root.style.setProperty('--vis-bass', '0');
    root.style.setProperty('--vis-mid', '0');
    root.style.setProperty('--vis-treble', '0');
    root.style.setProperty('--vis-energy', '0');
    root.style.setProperty('--vis-beat', '0');
    root.classList.remove('vis-playing');
    const glow = $('disc-glow');
    if (glow) {
      glow.style.opacity = '0';
      glow.style.transform = 'scale(0.95)';
    }
    const blob = $('immersive-bg-blob');
    if (blob) {
      blob.style.transform = '';
      blob.style.opacity = '';
    }
    clearCanvases();
  }

  function sampleAudioBands(isPlaying) {
    const analyser = LM.audioBus && LM.audioBus.getAnalyser ? LM.audioBus.getAnalyser() : null;
    if (!isPlaying || !analyser) {
      // 暂停时优雅衰减，避免画面瞬间硬切
      vis.bass *= 0.84;
      vis.mid *= 0.84;
      vis.treble *= 0.84;
      vis.rms *= 0.84;
      vis.beat *= 0.78;
      if (vis.rms < 0.003 && vis.bass < 0.003) {
        vis.bass = 0;
        vis.mid = 0;
        vis.treble = 0;
        vis.rms = 0;
        vis.beat = 0;
      }
      return false;
    }

    const len = analyser.frequencyBinCount; // 128 bins
    if (!vis.freqData || vis.freqData.length !== len) {
      vis.freqData = new Uint8Array(len);
    }
    analyser.getByteFrequencyData(vis.freqData);

    // 划分真实低 / 中 / 高频段能量（按 44.1kHz~48kHz / 256 FFT 约 ~180Hz per bin）
    let bSum = 0;
    let mSum = 0;
    let tSum = 0;
    const bEnd = Math.min(len, 5);   // ~0 - 900 Hz 低频与鼓点基频
    const mEnd = Math.min(len, 28);  // ~900 - 5000 Hz 人声与主乐器
    const tEnd = Math.min(len, 72);  // ~5000 - 13000 Hz 空气感与高频细节

    for (let i = 0; i < bEnd; i++) bSum += vis.freqData[i];
    for (let i = bEnd; i < mEnd; i++) mSum += vis.freqData[i];
    for (let i = mEnd; i < tEnd; i++) tSum += vis.freqData[i];

    const rawBass = bSum / Math.max(1, bEnd * 255);
    const rawMid = mSum / Math.max(1, (mEnd - bEnd) * 255);
    const rawTreble = tSum / Math.max(1, (tEnd - mEnd) * 255);
    const rawRms = rawBass * 0.45 + rawMid * 0.4 + rawTreble * 0.15;

    // 顺滑包络滤波：上升敏捷、下落克制
    const smooth = (cur, target) => cur + (target - cur) * (target > cur ? 0.34 : 0.14);
    vis.bass = smooth(vis.bass, rawBass);
    vis.mid = smooth(vis.mid, rawMid);
    vis.treble = smooth(vis.treble, rawTreble);
    vis.rms = smooth(vis.rms, rawRms);

    // 自适应节拍起伏检测
    vis.bassAvg = vis.bassAvg * 0.94 + rawBass * 0.06;
    const onset = Math.max(0, (rawBass - vis.bassAvg * 1.18) * 3.2);
    vis.beat = Math.max(vis.beat * 0.82, Math.min(1, onset));
    return true;
  }

  function drawVinylSpectrum(dt, mode, isPlaying) {
    const cv = vis.spectrumCanvas;
    if (!cv) return;
    const discArt = $('imm-disc-art');
    const immOv = $('immersive-overlay');
    if (!immOv || immOv.hidden || !discArt || discArt.hidden || mode === 'quiet') {
      vis.waveRings = [];
      const ctx = cv.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, cv.width, cv.height);
      return;
    }

    const rect = discArt.getBoundingClientRect();
    // Canvas 覆写为 discArt 的 140%（inset: -20%），留出充足外扩光波空间绝不裁切
    const discSize = Math.max(180, Math.min(440, rect.width || 336));
    const size = Math.round(discSize * 1.4);
    const dpr = Math.min(vis.perfTier === 'low' ? 1 : 2, window.devicePixelRatio || 1);
    const targetPx = Math.round(size * dpr);
    if (cv.width !== targetPx || cv.height !== targetPx) {
      cv.width = targetPx;
      cv.height = targetPx;
    }

    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    const energy = Math.max(vis.rms, vis.bass);
    const cx = size * 0.5;
    const cy = size * 0.5;
    // disc-platter 占 discArt 94% 直径 => 半径 = discSize * 0.47
    const baseR = discSize * 0.474;
    const maxRingR = size * 0.492;
    const isLight =
      document.documentElement.getAttribute('data-theme') !== 'dark' &&
      !immOv.classList.contains('night-dim');

    // 1. 向外扩散的柔和音频光波涟漪环（随播放与低频鼓点一圈圈平滑荡开）
    if (isPlaying && energy > 0.01) {
      vis.waveSpawnAccum += dt;
      const interval = mode === 'immersive' ? 0.72 : mode === 'soft' ? 1.35 : 0.96;
      const beatTrigger = vis.beat > 0.32 && vis.waveSpawnAccum > 0.38;
      if (vis.waveSpawnAccum >= interval || beatTrigger) {
        vis.waveSpawnAccum = 0;
        if (vis.waveRings.length < 5) {
          vis.waveRings.push({
            progress: 0,
            speed: (mode === 'immersive' ? 0.56 : 0.46) + Math.min(0.24, vis.bass * 0.35),
            strength: Math.min(1, 0.45 + energy * 1.15 + vis.beat * 0.45),
            hueAlt: vis.waveRings.length % 2 === 1,
          });
        }
      }
    }

    if (vis.waveRings.length) {
      ctx.save();
      const alive = [];
      for (const ring of vis.waveRings) {
        ring.progress += dt * ring.speed;
        if (ring.progress >= 1) continue;
        alive.push(ring);
        const eased = 1 - Math.pow(1 - ring.progress, 2.2);
        const r = baseR + (maxRingR - baseR) * eased;
        const fade = Math.pow(1 - ring.progress, 1.55);
        const alpha = Math.min(0.68, ring.strength * fade * (isLight ? 0.58 : 0.66));
        const lw = Math.max(0.7, (2.4 - ring.progress * 1.5) * (0.85 + ring.strength * 0.35));

        const strokeRgb = isLight
          ? (ring.hueAlt ? '99, 102, 241' : '37, 99, 235')
          : (ring.hueAlt ? '196, 181, 253' : '147, 197, 253');
        ctx.strokeStyle = `rgba(${strokeRgb}, ${alpha.toFixed(3)})`;
        ctx.lineWidth = lw;
        ctx.shadowColor = `rgba(${strokeRgb}, ${(alpha * 0.75).toFixed(3)})`;
        ctx.shadowBlur = 10;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();
      }
      vis.waveRings = alive;
      ctx.restore();
    }

    if (energy < 0.008 || mode === 'soft') return;

    // 2. 围绕黑胶圆盘外缘 360° 随真实音频频段跳动的放射声纹光柱
    const barCount = vis.perfTier === 'low' ? 36 : (mode === 'immersive' ? 72 : 56);
    const gain = mode === 'immersive' ? 26 : 18;
    const freq = vis.freqData;

    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineWidth = mode === 'immersive' ? 2.4 : 2.0;

    for (let i = 0; i < barCount; i++) {
      const angle = (i / barCount) * Math.PI * 2 - Math.PI * 0.5;
      const binIdx = freq ? Math.min(freq.length - 1, Math.floor((i / barCount) * 44)) : 0;
      const val = freq ? freq[binIdx] / 255 : energy;
      const barLen = Math.min(size * 0.072, Math.max(2.5, (val * gain + vis.beat * 6) * Math.min(1, energy * 4.5)));
      const x1 = cx + Math.cos(angle) * (baseR + 2);
      const y1 = cy + Math.sin(angle) * (baseR + 2);
      const x2 = cx + Math.cos(angle) * (baseR + 2 + barLen);
      const y2 = cy + Math.sin(angle) * (baseR + 2 + barLen);

      const alpha = Math.min(0.86, 0.22 + val * 0.64);
      if (isLight) {
        ctx.strokeStyle = i % 3 === 0 ? `rgba(79, 70, 229, ${(alpha * 0.78).toFixed(2)})` : `rgba(37, 99, 235, ${(alpha * 0.72).toFixed(2)})`;
      } else {
        ctx.strokeStyle = i % 3 === 0 ? `rgba(147, 197, 253, ${alpha.toFixed(2)})` : `rgba(255, 255, 255, ${(alpha * 0.85).toFixed(2)})`;
      }
      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.restore();
  }

  function drawParticles(dt, mode) {
    const cv = vis.particleCanvas;
    if (!cv) return;
    const immOv = $('immersive-overlay');
    const allowParticles =
      immOv &&
      !immOv.hidden &&
      !immOv.classList.contains('night-dim') &&
      vis.perfTier !== 'low' &&
      (mode === 'adaptive' || mode === 'immersive');

    if (!allowParticles) {
      const ctx = cv.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, cv.width, cv.height);
      return;
    }

    const wantCount = mode === 'immersive' ? (vis.perfTier === 'medium' ? 22 : 34) : (vis.perfTier === 'medium' ? 12 : 18);
    if (vis.particles.length !== wantCount) initParticles(wantCount);

    const w = Math.max(320, Math.round(immOv.clientWidth * 0.5));
    const h = Math.max(240, Math.round(immOv.clientHeight * 0.5));
    if (cv.width !== w || cv.height !== h) {
      cv.width = w;
      cv.height = h;
    }
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.clearRect(0, 0, w, h);

    const boost = 1 + vis.treble * 2.4 + vis.beat * 1.4;
    const globalOpacity = Math.min(1, 0.22 + vis.rms * 1.6);

    for (const p of vis.particles) {
      p.phase += dt * (1.2 + vis.mid * 2);
      p.x += (p.vx + Math.sin(p.phase) * 0.004) * dt * boost;
      p.y += p.vy * dt * boost;
      if (p.y < -0.04) {
        p.y = 1.04;
        p.x = Math.random();
      }
      if (p.x < -0.04) p.x = 1.04;
      if (p.x > 1.04) p.x = -0.04;

      const a = Math.min(0.65, p.alpha * globalOpacity * (0.75 + 0.25 * Math.sin(p.phase)));
      ctx.fillStyle = `rgba(219, 234, 254, ${a.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(p.x * w, p.y * h, p.r * (1 + vis.beat * 0.22), 0, Math.PI * 2);
      ctx.fill();
    }
  }

  function applyDomReactivity(mode) {
    const intensity = mode === 'immersive' ? 1.25 : mode === 'soft' ? 0.55 : 0.92;
    const b = Math.min(1, vis.bass * intensity);
    const m = Math.min(1, vis.mid * intensity);
    const tr = Math.min(1, vis.treble * intensity);
    const en = Math.min(1, vis.rms * intensity);
    const bt = Math.min(1, vis.beat * intensity);

    const root = document.documentElement;
    root.style.setProperty('--vis-bass', b.toFixed(3));
    root.style.setProperty('--vis-mid', m.toFixed(3));
    root.style.setProperty('--vis-treble', tr.toFixed(3));
    root.style.setProperty('--vis-energy', en.toFixed(3));
    root.style.setProperty('--vis-beat', bt.toFixed(3));
    root.classList.toggle('vis-playing', en > 0.015);

    // 1. 液态极光微幅呼吸
    const immOv = $('immersive-overlay');
    if (immOv && !immOv.hidden) {
      const blob = $('immersive-bg-blob');
      if (blob) {
        const sc = 1 + m * 0.14 + bt * 0.08;
        const op = Math.min(0.75, 0.22 + en * 0.65);
        blob.style.transform = `translate3d(${((m - 0.3) * 18).toFixed(1)}px, ${((b - 0.3) * -14).toFixed(1)}px, 0) scale(${sc.toFixed(3)})`;
        blob.style.opacity = op.toFixed(3);
      }
      // 2. 黑胶 / 封面低频脉冲光环
      const glow = $('disc-glow');
      if (glow) {
        const gScale = 0.96 + b * 0.12 + bt * 0.07;
        const gOp = Math.min(0.85, b * 0.85 + bt * 0.3);
        glow.style.transform = `scale(${gScale.toFixed(3)})`;
        glow.style.opacity = gOp.toFixed(3);
      }
    }
  }

  function stepFrame(now) {
    if (document.hidden) {
      vis.rafId = null;
      return;
    }
    const mode = effectiveMode();
    if (mode === 'quiet') {
      vis.rafId = null;
      resetVisualProps();
      return;
    }

    const dt = vis.lastTs ? Math.min(0.08, Math.max(0.004, (now - vis.lastTs) / 1000)) : 0.016;
    vis.lastTs = now;

    // 低性能设备自动降级监控（持续低于 ~22fps 自动关闭粒子并降低声纹精度）
    if (dt > 0.045) {
      vis.slowFrameAccum += dt;
      if (vis.slowFrameAccum > 1.8) {
        vis.slowFrameAccum = 0;
        if (vis.perfTier === 'high') vis.perfTier = 'medium';
        else if (vis.perfTier === 'medium') vis.perfTier = 'low';
      }
    } else {
      vis.slowFrameAccum = Math.max(0, vis.slowFrameAccum - dt * 0.5);
    }

    const audio = LM.ctx && LM.ctx.audio;
    const isPlaying = !!(audio && !audio.paused && !audio.ended);
    sampleAudioBands(isPlaying);
    applyDomReactivity(mode);
    drawVinylSpectrum(dt, mode, isPlaying);
    drawParticles(dt, mode);

    if (isPlaying || vis.rms > 0.004 || vis.bass > 0.004 || vis.waveRings.length > 0) {
      vis.rafId = requestAnimationFrame(stepFrame);
    } else {
      vis.rafId = null;
      resetVisualProps();
    }
  }

  function ensureRunning() {
    if (document.hidden) return;
    const mode = effectiveMode();
    document.documentElement.setAttribute('data-visualizer', mode);
    if (mode === 'quiet') {
      stopLoop();
      resetVisualProps();
      return;
    }
    if (LM.ctx && LM.ctx.audio && !LM.ctx.audio.paused) {
      if (LM.audioBus) LM.audioBus.ensure();
    }
    if (!vis.rafId) {
      vis.lastTs = performance.now();
      vis.rafId = requestAnimationFrame(stepFrame);
    }
  }

  function stopLoop() {
    if (vis.rafId) {
      cancelAnimationFrame(vis.rafId);
      vis.rafId = null;
    }
  }

  function setMode(mode) {
    vis.mode = VALID_MODES.includes(mode) ? mode : 'adaptive';
    const eff = effectiveMode();
    document.documentElement.setAttribute('data-visualizer', eff);
    if (eff === 'quiet') {
      stopLoop();
      resetVisualProps();
    } else if (LM.ctx && LM.ctx.audio && !LM.ctx.audio.paused) {
      ensureRunning();
    }
  }

  function bindEvents() {
    vis.spectrumCanvas = $('vinyl-spectrum-canvas');
    vis.particleCanvas = $('imm-particles-canvas');

    if (LM.settings && LM.settings.getPrefs) {
      vis.mode = LM.settings.getPrefs().visualizerMode || 'adaptive';
    }
    document.documentElement.setAttribute('data-visualizer', effectiveMode());

    if (LM.ctx && LM.ctx.audio) {
      LM.ctx.audio.addEventListener('play', () => {
        if (effectiveMode() !== 'quiet') {
          if (LM.audioBus) LM.audioBus.ensure();
          ensureRunning();
        }
      });
      LM.ctx.audio.addEventListener('pause', () => {
        // 保持短暂衰减循环，直至归零自动停机
        if (effectiveMode() !== 'quiet' && !vis.rafId && (vis.rms > 0.004 || vis.bass > 0.004)) {
          ensureRunning();
        }
      });
    }

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        stopLoop();
      } else if (LM.ctx && LM.ctx.audio && !LM.ctx.audio.paused && effectiveMode() !== 'quiet') {
        ensureRunning();
      }
    });

    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
      const onChange = () => setMode(vis.mode);
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    }
  }

  LM.visualizer = {
    bindEvents,
    setMode,
    getMode: () => vis.mode,
    effectiveMode,
    getTelemetry: () => ({
      mode: vis.mode,
      effectiveMode: effectiveMode(),
      running: !!vis.rafId,
      perfTier: vis.perfTier,
      bass: Number(vis.bass.toFixed(3)),
      mid: Number(vis.mid.toFixed(3)),
      treble: Number(vis.treble.toFixed(3)),
      rms: Number(vis.rms.toFixed(3)),
      beat: Number(vis.beat.toFixed(3)),
      busAttached: !!(LM.audioBus && LM.audioBus.attached),
    }),
  };
})();
