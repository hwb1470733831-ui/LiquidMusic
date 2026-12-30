/* ============================================================================
   LiquidMusic v3.1.0 — 空间 A：现代极简水晶黑胶唱机序章控制模块
   与正式版 app.js 无缝联动：
     - 自动同步当前/上次播放曲目（无曲库时使用 /covers/liquid.webp 品牌唱片）
     - 随 <audio> 播放/暂停自动驱动机械唱臂落针/抬起与防尘盖轻合
     - 接入 LM.audioBus.getAnalyser() 真实低频能量驱动液态玻璃丝绸光带与声波涟漪
     - 点击唱机：抬臂归位 → 唱机退隐 → 水晶曲库立正舒展展开（全程不断音）
   ============================================================================ */

(() => {
  'use strict';

  const LM = (window.LM = window.LM || {});
  const $ = (id) => document.getElementById(id);

  const BRAND_COVER = '/covers/liquid.webp';

  const pl = {
    el: null,
    canvas: null,
    ctx: null,
    active: false,
    transitioning: false,
    rafId: null,
    lastTs: 0,
    cw: 1280,
    ch: 720,
    dpr: 1,
    smoothEnergy: 0.26,
    iridAngle: 128,
    mouseNX: 0,
    mouseNY: 0,
    ripples: [],
    lastRippleTs: 0,
    currentTrack: null,
    hintDismissed: localStorage.getItem('lm_prelude_hint_v31') === '1',
    freqData: null,
  };

  function getAudioEl() {
    return $('audio-el');
  }

  function isAudioPlaying() {
    const a = getAudioEl();
    return !!(a && !a.paused && !a.ended);
  }

  function shouldAutoOpenOnBoot() {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('prelude') === '0' || params.get('view') === 'shelf') return false;
      if (params.get('prelude') === '1') return true;
      // 移动端窄屏仍优先保持快速选歌，桌面与平板完整呈现水晶唱机序章
      return window.innerWidth >= 768;
    } catch (_) {
      return true;
    }
  }

  function buildMarkup() {
    const el = document.createElement('section');
    el.id = 'lm-prelude-overlay';
    el.className = 'lm-prelude-overlay is-paused';
    el.setAttribute('aria-label', 'LiquidMusic 音乐序章 · 水晶黑胶唱机');
    el.hidden = true;
    el.innerHTML = `
      <div class="pl-ambient-wash" id="pl-ambient-wash" aria-hidden="true"></div>
      <canvas class="pl-fx-canvas" id="pl-fx-canvas" aria-hidden="true"></canvas>
      <div class="pl-mirror-stage" aria-hidden="true">
        <div class="pl-horizon"></div>
        <div class="pl-sheen"></div>
      </div>

      <header class="pl-topbar">
        <button type="button" class="pl-brand-btn" id="pl-brand-open-menu" title="进入音乐空间">
          <img src="/icon.svg?v=310" alt="LiquidMusic" />
          <span>LiquidMusic</span>
        </button>

        <div class="pl-top-actions">
          <button type="button" class="pl-pill-btn" id="pl-btn-theme" title="切换 Obsidian 深夜 / Pearl 晨曦">
            <svg class="pl-ico-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4.5"/><path d="M12 2.5v2M12 19.5v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2.5 12h2M19.5 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>
            <svg class="pl-ico-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.5A8.5 8.5 0 119.5 3.5a6.8 6.8 0 0011 11z"/></svg>
            <span id="pl-theme-label">Obsidian</span>
          </button>
          <button type="button" class="pl-pill-btn" id="pl-btn-enter-gallery" title="进入水晶曲库 (Enter)">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85"><rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M8 4v16"/></svg>
            <span>水晶曲库</span>
          </button>
        </div>
      </header>

      <div class="pl-center-stage">
        <button type="button" class="pl-turntable-btn" id="pl-turntable-btn" aria-label="轻触水晶唱机，展开你的音乐空间">
          <div class="pl-tt-aura" aria-hidden="true"></div>
          <div class="lm-turntable" id="lm-turntable">
            <div class="lm-tt-lid-wrap" aria-hidden="true">
              <div class="lm-tt-lid-top"></div>
              <div class="lm-tt-lid-body">
                <div class="lm-tt-wall-l"></div>
                <div class="lm-tt-wall-r"></div>
                <div class="lm-tt-sheen"></div>
                <div class="lm-tt-irid"></div>
                <div class="lm-tt-emblem">
                  <img src="/icon.svg?v=310" alt="" />
                </div>
              </div>
              <div class="lm-tt-hinge lm-tt-hinge-l"></div>
              <div class="lm-tt-hinge lm-tt-hinge-r"></div>
            </div>

            <div class="lm-tt-plinth">
              <div class="lm-tt-deck">
                <div class="lm-tt-platter">
                  <div class="lm-tt-platter-rim"></div>
                  <div class="lm-tt-vinyl">
                    <div class="lm-tt-grooves"></div>
                    <div class="lm-tt-vinyl-irid"></div>
                    <div class="lm-tt-label">
                      <img id="pl-disc-cover" src="${BRAND_COVER}" alt="LiquidMusic" draggable="false" />
                    </div>
                  </div>
                  <div class="lm-tt-spindle" aria-hidden="true"></div>
                </div>

                <div class="lm-tt-arm-zone" aria-hidden="true">
                  <div class="lm-tt-arm-base"><div class="lm-tt-arm-core"></div></div>
                  <div class="lm-tt-arm-rest"></div>
                  <div class="lm-tt-arm-pivot">
                    <div class="lm-tt-cw"></div>
                    <div class="lm-tt-gimbal"></div>
                    <div class="lm-tt-tube"></div>
                    <div class="lm-tt-headshell"><span class="lm-tt-lift"></span></div>
                  </div>
                </div>

                <div class="lm-tt-led" aria-hidden="true"></div>
                <div class="lm-tt-deck-front" aria-hidden="true"></div>
              </div>

              <div class="lm-tt-feet" aria-hidden="true">
                <span class="lm-tt-foot"></span>
                <span class="lm-tt-foot"></span>
              </div>
            </div>

            <div class="lm-tt-shadow" aria-hidden="true"></div>
          </div>
        </button>

        <div class="pl-caption">
          <div class="pl-eyebrow" id="pl-eyebrow">THE PRELUDE · 音乐序章</div>
          <div class="pl-title-row">
            <h1 class="pl-title" id="pl-title">LiquidMusic</h1>
            <button type="button" class="pl-fav-btn" id="pl-fav-btn" hidden title="收藏此曲" aria-label="收藏">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="M20.84 4.61a5.5 5.5 0 00-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 00-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 000-7.78z"/></svg>
            </button>
          </div>
          <div class="pl-artist" id="pl-artist">让音乐拥有形状，让声音拥有光</div>
          <div class="pl-hint-pill ${pl.hintDismissed ? 'is-gone' : ''}" id="pl-hint-pill">
            <span class="pl-hint-dot"></span>
            <span>轻触唱机，展开你的水晶音乐空间。</span>
          </div>
        </div>
      </div>
    `;
    const shell = $('am-app');
    const dockWrap = document.querySelector('.liquid-dock-wrap');
    if (shell && dockWrap && dockWrap.parentElement === shell) {
      shell.insertBefore(el, dockWrap);
    } else if (shell) {
      shell.appendChild(el);
    } else {
      document.body.appendChild(el);
    }
    pl.el = el;
    pl.canvas = $('pl-fx-canvas');
    pl.ctx = pl.canvas.getContext('2d', { alpha: true });
    bindEvents();
  }

  function resolveCoverUrl(track) {
    if (!track) return BRAND_COVER;
    if (track.is_local_blob && track.blob_cover) return track.blob_cover;
    if (track.has_cover) return `/api/cover/${encodeURIComponent(track.id)}`;
    if (!track.art_disabled) return `/api/cover/art/${encodeURIComponent(track.id)}?s=${track.art_seed || 0}`;
    return BRAND_COVER;
  }

  function syncTrack(track = null) {
    const ctx = LM.ctx || {};
    const state = ctx.state || {};
    let t = track || state.currentTrack || null;

    if (!t && Array.isArray(state.allTracks) && state.allTracks.length) {
      const lastId = localStorage.getItem('am_last_track_id');
      t = (lastId && state.allTracks.find((x) => x.id === lastId)) || state.allTracks[0];
    }
    pl.currentTrack = t;

    const coverEl = $('pl-disc-cover');
    const eyebrowEl = $('pl-eyebrow');
    const titleEl = $('pl-title');
    const artistEl = $('pl-artist');
    const favBtn = $('pl-fav-btn');

    if (t) {
      if (coverEl) {
        coverEl.src = resolveCoverUrl(t);
        coverEl.onerror = () => { coverEl.src = BRAND_COVER; };
      }
      if (eyebrowEl) {
        eyebrowEl.textContent = isAudioPlaying() ? 'NOW SPINNING · 正在旋转' : 'THE PRELUDE · 上次聆听';
      }
      if (titleEl) titleEl.textContent = t.title || '未知曲目';
      if (artistEl) {
        const parts = [t.artist || '未知歌手'];
        if (t.album && !/^(01_b站|02_抖音|03_tiktok|04_其它)/i.test(t.album)) parts.push(t.album);
        artistEl.textContent = parts.join(' · ');
      }
      if (favBtn) {
        favBtn.hidden = !!state.guestMode;
        favBtn.classList.toggle('is-liked', !!t.favorite);
      }
    } else {
      if (coverEl) coverEl.src = BRAND_COVER;
      if (eyebrowEl) eyebrowEl.textContent = 'WELCOME · 品牌默认入口';
      if (titleEl) titleEl.textContent = 'LiquidMusic · 音乐序章';
      if (artistEl) artistEl.textContent = '让音乐拥有形状，让声音拥有光';
      if (favBtn) favBtn.hidden = true;
    }
    syncPlayState();
    syncThemeLabel();
  }

  function syncPlayState() {
    if (!pl.el) return;
    const playing = isAudioPlaying();
    pl.el.classList.toggle('is-paused', !playing);
    const eyebrowEl = $('pl-eyebrow');
    if (eyebrowEl && pl.currentTrack) {
      eyebrowEl.textContent = playing ? 'NOW SPINNING · 正在旋转' : 'THE PRELUDE · 上次聆听';
    }
  }

  function syncThemeLabel() {
    const lbl = $('pl-theme-label');
    if (!lbl) return;
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    lbl.textContent = isDark ? 'Obsidian' : 'Pearl';
  }

  function resizeCanvas() {
    if (!pl.canvas || !pl.ctx) return;
    pl.dpr = Math.min(window.devicePixelRatio || 1, 1.75);
    pl.cw = window.innerWidth;
    pl.ch = window.innerHeight;
    pl.canvas.width = Math.round(pl.cw * pl.dpr);
    pl.canvas.height = Math.round(pl.ch * pl.dpr);
    pl.ctx.setTransform(pl.dpr, 0, 0, pl.dpr, 0, 0);
  }

  function sampleEnergy(nowSec) {
    const playing = isAudioPlaying();
    if (!playing) return 0.14 + Math.sin(nowSec * 0.65) * 0.03;

    const analyser = LM.audioBus && LM.audioBus.getAnalyser ? LM.audioBus.getAnalyser() : null;
    if (analyser) {
      const len = analyser.frequencyBinCount;
      if (!pl.freqData || pl.freqData.length !== len) pl.freqData = new Uint8Array(len);
      analyser.getByteFrequencyData(pl.freqData);
      let sum = 0;
      const n = Math.min(len, 16);
      for (let i = 1; i < n; i++) sum += pl.freqData[i];
      const live = Math.min(1, sum / (Math.max(1, n - 1) * 165));
      if (live > 0.01) return Math.min(0.92, 0.28 + live * 0.64);
    }
    return 0.44 + Math.sin(nowSec * 1.35) * 0.10 + Math.sin(nowSec * 2.5) * 0.05;
  }

  function drawFrame(ts) {
    if (!pl.active || !pl.ctx) {
      pl.rafId = null;
      return;
    }
    const dt = Math.min(0.05, Math.max(0.004, (ts - pl.lastTs) / 1000));
    pl.lastTs = ts;
    const nowSec = ts * 0.001;

    const targetE = sampleEnergy(nowSec);
    pl.smoothEnergy += (targetE - pl.smoothEnergy) * Math.min(1, dt * 3.6);
    pl.iridAngle = (pl.iridAngle + dt * (10 + pl.smoothEnergy * 24)) % 360;
    pl.el.style.setProperty('--pl-energy', pl.smoothEnergy.toFixed(3));
    pl.el.style.setProperty('--pl-irid-angle', `${pl.iridAngle.toFixed(1)}deg`);

    const tt = $('lm-turntable');
    if (tt && LM.motion?.effectiveMotionLevel() !== 'off') {
      const rx = (-pl.mouseNY * 2.0).toFixed(2);
      const ry = (pl.mouseNX * 2.6).toFixed(2);
      const fy = (Math.sin(nowSec * 1.05) * (isAudioPlaying() ? 2.2 : 0.7)).toFixed(2);
      tt.style.transform = `perspective(1200px) translate3d(0,${fy}px,0) rotateX(${rx}deg) rotateY(${ry}deg)`;
    }

    const ctx = pl.ctx;
    const cw = pl.cw;
    const ch = pl.ch;
    ctx.clearRect(0, 0, cw, ch);

    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    const energy = pl.smoothEnergy;
    const baseY = ch * 0.43;
    const speed = 0.24 + energy * 0.62;
    const amp = 26 + energy * 72;

    const ribbons = isDark
      ? [
          { yOff: -34, phase: 0.0, thick: 88,  c1: 'rgba(165,200,232,0)', c2: 'rgba(165,200,232,0.20)', c3: 'rgba(121,108,169,0.18)', rim: 'rgba(232,245,255,0.32)', glow: 'rgba(165,200,232,0.14)' },
          { yOff: 12,  phase: 2.1, thick: 112, c1: 'rgba(121,108,169,0)', c2: 'rgba(136,122,194,0.18)', c3: 'rgba(54,96,166,0.22)',   rim: 'rgba(216,206,248,0.26)', glow: 'rgba(121,108,169,0.14)' },
          { yOff: 46,  phase: 4.1, thick: 66,  c1: 'rgba(165,200,232,0)', c2: 'rgba(204,228,252,0.15)', c3: 'rgba(165,200,232,0.10)', rim: 'rgba(244,248,255,0.28)', glow: 'rgba(195,224,252,0.12)' },
        ]
      : [
          { yOff: -30, phase: 0.0, thick: 92,  c1: 'rgba(197,216,238,0)', c2: 'rgba(165,200,232,0.28)', c3: 'rgba(217,206,240,0.24)', rim: 'rgba(255,255,255,0.84)', glow: 'rgba(165,200,232,0.22)' },
          { yOff: 12,  phase: 2.2, thick: 116, c1: 'rgba(217,206,240,0)', c2: 'rgba(217,206,240,0.24)', c3: 'rgba(197,216,238,0.24)', rim: 'rgba(255,255,255,0.70)', glow: 'rgba(217,206,240,0.20)' },
          { yOff: 44,  phase: 4.0, thick: 64,  c1: 'rgba(255,255,255,0)', c2: 'rgba(255,255,255,0.40)', c3: 'rgba(197,216,238,0.16)', rim: 'rgba(255,255,255,0.88)', glow: 'rgba(255,255,255,0.26)' },
        ];

    ctx.save();
    ctx.globalAlpha = Math.min(1, 0.48 + energy * 0.56);
    if (isDark) ctx.globalCompositeOperation = 'screen';

    const steps = 36;
    const dx = (cw + 140) / steps;
    for (const r of ribbons) {
      const topPts = [];
      const botPts = [];
      for (let i = 0; i <= steps; i++) {
        const x = -70 + i * dx;
        const nx = i / steps;
        const env = Math.sin(nx * Math.PI);
        const wave =
          Math.sin(nx * 4.2 + nowSec * speed + r.phase) * amp * 0.66 +
          Math.cos(nx * 6.8 - nowSec * speed * 0.65 + r.phase * 1.35) * amp * 0.34;
        const cy = baseY + r.yOff + wave * (0.32 + 0.68 * env);
        const ht = r.thick * (0.28 + 0.72 * env) * (0.82 + energy * 0.38);
        topPts.push({ x, y: cy - ht * 0.52 });
        botPts.push({ x, y: cy + ht * 0.52 });
      }
      const grad = ctx.createLinearGradient(0, baseY - 130, cw, baseY + 130);
      grad.addColorStop(0, r.c1);
      grad.addColorStop(0.24, r.c2);
      grad.addColorStop(0.68, r.c3);
      grad.addColorStop(1, r.c1);

      ctx.beginPath();
      ctx.moveTo(topPts[0].x, topPts[0].y);
      for (let i = 1; i < topPts.length; i++) {
        ctx.quadraticCurveTo(topPts[i - 1].x, topPts[i - 1].y, (topPts[i - 1].x + topPts[i].x) * 0.5, (topPts[i - 1].y + topPts[i].y) * 0.5);
      }
      for (let i = botPts.length - 1; i >= 0; i--) {
        const n = Math.max(0, i - 1);
        ctx.quadraticCurveTo(botPts[i].x, botPts[i].y, (botPts[i].x + botPts[n].x) * 0.5, (botPts[i].y + botPts[n].y) * 0.5);
      }
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      ctx.beginPath();
      ctx.moveTo(topPts[0].x, topPts[0].y);
      for (let i = 1; i < topPts.length; i++) {
        ctx.quadraticCurveTo(topPts[i - 1].x, topPts[i - 1].y, (topPts[i - 1].x + topPts[i].x) * 0.5, (topPts[i - 1].y + topPts[i].y) * 0.5);
      }
      ctx.strokeStyle = r.glow;
      ctx.lineWidth = 6;
      ctx.stroke();
      ctx.strokeStyle = r.rim;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    ctx.restore();

    // 播放态柔和声波涟漪
    if (isAudioPlaying() && nowSec - pl.lastRippleTs > 1.85) {
      pl.lastRippleTs = nowSec;
      pl.ripples.push({
        x: cw * 0.5,
        y: ch * 0.44,
        r: Math.min(cw, ch) * 0.14,
        maxR: Math.min(cw, ch) * 0.45,
        speed: 48 + energy * 56,
        alpha: 0.20 + energy * 0.26,
      });
      if (pl.ripples.length > 5) pl.ripples.shift();
    }
    ctx.save();
    for (let i = pl.ripples.length - 1; i >= 0; i--) {
      const rp = pl.ripples[i];
      rp.r += rp.speed * dt;
      const p = rp.r / rp.maxR;
      if (p >= 1) {
        pl.ripples.splice(i, 1);
        continue;
      }
      const a = rp.alpha * Math.sin(p * Math.PI) * (1 - p * 0.45);
      ctx.beginPath();
      ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
      ctx.strokeStyle = isDark ? `rgba(165,200,232,${a.toFixed(3)})` : `rgba(110,154,212,${a.toFixed(3)})`;
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }
    ctx.restore();

    pl.rafId = requestAnimationFrame(drawFrame);
  }

  function startLoop() {
    if (pl.rafId) return;
    pl.lastTs = performance.now();
    pl.rafId = requestAnimationFrame(drawFrame);
  }

  function stopLoop() {
    if (pl.rafId) {
      cancelAnimationFrame(pl.rafId);
      pl.rafId = null;
    }
  }

  function open() {
    if (!pl.el) buildMarkup();
    if (pl.active) return;
    pl.active = true;
    pl.transitioning = false;
    pl.el.hidden = false;
    pl.el.classList.remove('is-closing', 'is-receding', 'is-lifting-arm');
    document.body.classList.add('prelude-active');
    resizeCanvas();
    syncTrack();
    startLoop();
  }

  function enterGallery(immediate = false) {
    if (!pl.el || !pl.active || pl.transitioning) return;
    pl.hintDismissed = true;
    localStorage.setItem('lm_prelude_hint_v31', '1');
    const hint = $('pl-hint-pill');
    if (hint) hint.classList.add('is-gone');

    const motionOff = immediate || LM.motion?.effectiveMotionLevel() === 'off';
    if (motionOff) {
      pl.active = false;
      stopLoop();
      pl.el.hidden = true;
      document.body.classList.remove('prelude-active');
      return;
    }

    // 三段式物理衔接：① 唱臂抬起归位 → ② 唱机退隐入景深 → ③ 水晶曲库立正舒展展开
    pl.transitioning = true;
    pl.el.classList.add('is-lifting-arm');

    setTimeout(() => {
      pl.el.classList.add('is-receding', 'is-closing');
      document.body.classList.remove('prelude-active');
      const wrap = document.querySelector('.vinyl-shelf-wrap');
      if (wrap) {
        wrap.classList.remove('is-entering-from-prelude');
        void wrap.offsetWidth;
        wrap.classList.add('is-entering-from-prelude');
        setTimeout(() => wrap.classList.remove('is-entering-from-prelude'), 720);
      }
    }, 150);

    setTimeout(() => {
      pl.active = false;
      pl.transitioning = false;
      stopLoop();
      pl.el.hidden = true;
      pl.el.classList.remove('is-lifting-arm', 'is-receding', 'is-closing');
    }, 680);
  }

  function bindEvents() {
    window.addEventListener('resize', () => {
      if (pl.active) resizeCanvas();
    });
    window.addEventListener('pointermove', (e) => {
      if (!pl.active) return;
      pl.mouseNX = (e.clientX / Math.max(1, window.innerWidth) - 0.5) * 2;
      pl.mouseNY = (e.clientY / Math.max(1, window.innerHeight) - 0.5) * 2;
    }, { passive: true });

    $('pl-turntable-btn').addEventListener('click', () => enterGallery(false));
    $('pl-btn-enter-gallery').addEventListener('click', () => enterGallery(false));
    $('pl-brand-open-menu').addEventListener('click', () => enterGallery(false));

    $('pl-btn-theme').addEventListener('click', () => {
      const btn = $('btn-theme');
      if (btn) btn.click();
      setTimeout(syncThemeLabel, 40);
    });

    $('pl-fav-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (!pl.currentTrack) return;
      if (LM.ctx && typeof LM.ctx.toggleFavorite === 'function') {
        LM.ctx.toggleFavorite(pl.currentTrack.id).then(() => {
          pl.currentTrack.favorite = !pl.currentTrack.favorite;
          $('pl-fav-btn').classList.toggle('is-liked', !!pl.currentTrack.favorite);
        });
      }
    });

    document.addEventListener('lm-track', (e) => {
      syncTrack(e.detail || null);
    });

    const a = getAudioEl();
    if (a) {
      a.addEventListener('play', syncPlayState);
      a.addEventListener('pause', syncPlayState);
      a.addEventListener('ended', syncPlayState);
    }

    // 监听主题属性变更
    const mo = new MutationObserver(syncThemeLabel);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

    // Enter 在序章态直接展开水晶曲库
    document.addEventListener('keydown', (e) => {
      if (!pl.active || pl.transitioning) return;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        enterGallery(false);
      }
    });
  }

  LM.prelude = {
    open,
    enterGallery,
    syncTrack,
    isActive: () => pl.active,
    init() {
      buildMarkup();
      if (shouldAutoOpenOnBoot()) {
        open();
      }
    },
  };
})();
