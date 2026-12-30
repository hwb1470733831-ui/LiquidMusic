(() => {
  'use strict';

  const LM = (window.LM = window.LM || {});

  const motionState = {
    level: localStorage.getItem('am_motion') || 'full', // full | lite | off
    themeTransitionToken: 0,
    activeViewTransition: null,
    discAngle: 0,
    discVelocity: 0, // deg per second
    discTargetVelocity: 0,
    discRaf: null,
    discLastTs: 0,
    modalTimers: new WeakMap(),
    actionLocks: new Set(),
  };

  function prefersReducedMotion() {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  function effectiveMotionLevel() {
    if (motionState.level === 'off') return 'off';
    if (motionState.level === 'lite') return 'lite';
    if (prefersReducedMotion() && !localStorage.getItem('am_motion')) return 'off';
    return 'full';
  }

  function applyMotionLevel(level) {
    const valid = ['full', 'lite', 'off'].includes(level) ? level : 'full';
    motionState.level = valid;
    localStorage.setItem('am_motion', valid);
    document.documentElement.setAttribute('data-motion', valid);
    if (valid === 'off') {
      stopDiscSpinImmediate();
    }
  }

  function syncThemeColorMeta(resolvedTheme) {
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', resolvedTheme === 'dark' ? '#0b0d14' : '#f7f9fc');
    }
  }

  // ---------- View Transitions API 圆形扩散主题切换（含降级与快速连点防黑屏保护） ----------
  function switchThemeAnimated(resolvedTheme, applyFn, originEl = null) {
    const token = ++motionState.themeTransitionToken;
    const level = effectiveMotionLevel();

    // 取消可能残留的旧 ViewTransition，防止连续快速点击出现黑屏/白屏遮罩
    if (motionState.activeViewTransition) {
      try {
        if (typeof motionState.activeViewTransition.skipTransition === 'function') {
          motionState.activeViewTransition.skipTransition();
        }
      } catch {}
      motionState.activeViewTransition = null;
    }

    const doApply = () => {
      applyFn(resolvedTheme);
      syncThemeColorMeta(resolvedTheme);
    };

    // 减弱/关闭动态效果：直接切换
    if (level === 'off') {
      doApply();
      return;
    }

    // 轻量动态效果或浏览器不支持 View Transitions API：轻量颜色渐变降级
    const canVT =
      level === 'full' &&
      typeof document.startViewTransition === 'function' &&
      !prefersReducedMotion();

    if (!canVT) {
      document.documentElement.classList.add('theme-fade-fallback');
      doApply();
      setTimeout(() => {
        if (token === motionState.themeTransitionToken) {
          document.documentElement.classList.remove('theme-fade-fallback');
        }
      }, 240);
      return;
    }

    // 计算扩散圆心与覆盖全屏的最远角半径
    let x = window.innerWidth * 0.5;
    let y = 36;
    if (originEl && typeof originEl.getBoundingClientRect === 'function') {
      const rect = originEl.getBoundingClientRect();
      if (rect.width > 0 || rect.height > 0) {
        x = rect.left + rect.width / 2;
        y = rect.top + rect.height / 2;
      }
    }
    const maxR = Math.hypot(
      Math.max(x, window.innerWidth - x),
      Math.max(y, window.innerHeight - y)
    );

    try {
      const vt = document.startViewTransition(() => {
        doApply();
      });
      motionState.activeViewTransition = vt;
      vt.ready
        .then(() => {
          if (token !== motionState.themeTransitionToken) return;
          document.documentElement.animate(
            {
              clipPath: [
                `circle(0px at ${x.toFixed(1)}px ${y.toFixed(1)}px)`,
                `circle(${maxR.toFixed(1)}px at ${x.toFixed(1)}px ${y.toFixed(1)}px)`,
              ],
            },
            {
              duration: 450,
              easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
              pseudoElement: '::view-transition-new(root)',
            }
          );
        })
        .catch(() => {});
      vt.finished
        .catch(() => {})
        .finally(() => {
          if (motionState.activeViewTransition === vt) {
            motionState.activeViewTransition = null;
          }
        });
    } catch {
      doApply();
    }
  }

  // ---------- 旋转光盘物理加速/减速并精确保留暂停角度 ----------
  function setDiscSpinning(isPlaying) {
    const platter = document.querySelector('#imm-disc-art .disc-platter');
    if (!platter) return;
    platter.style.animation = 'none';

    if (effectiveMotionLevel() === 'off') {
      motionState.discTargetVelocity = 0;
      motionState.discVelocity = 0;
      return;
    }

    motionState.discTargetVelocity = isPlaying ? 20.0 : 0.0; // 20 deg/s = 18s/rev
    if (motionState.discRaf) return;
    motionState.discLastTs = performance.now();

    const step = (now) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - motionState.discLastTs) / 1000));
      motionState.discLastTs = now;

      const target = motionState.discTargetVelocity;
      // 物理惯性阻尼：播放启动顺滑扭力提速，暂停呈自然唱盘惯性滑停并精确保留角度
      const rate = target > motionState.discVelocity ? 3.2 : 2.1;
      const factor = 1 - Math.exp(-rate * dt);
      motionState.discVelocity += (target - motionState.discVelocity) * factor;
      if (Math.abs(target - motionState.discVelocity) < 0.08) {
        motionState.discVelocity = target;
      }

      if (motionState.discVelocity > 0.01) {
        motionState.discAngle = (motionState.discAngle + motionState.discVelocity * dt) % 360;
        platter.style.transform = `rotate(${motionState.discAngle.toFixed(2)}deg)`;
      }

      if (motionState.discVelocity > 0.01 || motionState.discTargetVelocity > 0.01) {
        motionState.discRaf = requestAnimationFrame(step);
      } else {
        motionState.discRaf = null;
      }
    };
    motionState.discRaf = requestAnimationFrame(step);
  }

  function stopDiscSpinImmediate() {
    if (motionState.discRaf) {
      cancelAnimationFrame(motionState.discRaf);
      motionState.discRaf = null;
    }
    motionState.discVelocity = 0;
    motionState.discTargetVelocity = 0;
  }

  // ---------- 弹窗 / 面板入场与退场动画管理（快速连续切换自动取消旧定时器） ----------
  function openPanelAnimated(el, openClass = 'is-entered') {
    if (!el) return;
    const prevTimer = motionState.modalTimers.get(el);
    if (prevTimer) {
      clearTimeout(prevTimer);
      motionState.modalTimers.delete(el);
    }
    el.classList.remove('is-leaving');
    el.hidden = false;
    if (effectiveMotionLevel() === 'off') {
      el.classList.add(openClass);
      return;
    }
    el.classList.remove(openClass);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        el.classList.add(openClass);
      });
    });
  }

  function closePanelAnimated(el, openClass = 'is-entered', durationMs = 200, onClosed = null) {
    if (!el || el.hidden) return;
    const prevTimer = motionState.modalTimers.get(el);
    if (prevTimer) {
      clearTimeout(prevTimer);
      motionState.modalTimers.delete(el);
    }
    if (effectiveMotionLevel() === 'off') {
      el.classList.remove(openClass, 'is-leaving');
      el.hidden = true;
      if (onClosed) onClosed();
      return;
    }
    el.classList.remove(openClass);
    el.classList.add('is-leaving');
    const wait = effectiveMotionLevel() === 'lite' ? Math.round(durationMs * 0.65) : durationMs;
    const timer = setTimeout(() => {
      el.hidden = true;
      el.classList.remove('is-leaving');
      motionState.modalTimers.delete(el);
      if (onClosed) onClosed();
    }, wait);
    motionState.modalTimers.set(el, timer);
  }

  // ---------- 侧栏主导航连续移动高亮指示条 ----------
  function syncSidebarNavIndicator() {
    const section = document.querySelector('.glass-sidebar .side-section');
    if (!section) return;
    let ind = section.querySelector('.side-nav-indicator');
    if (!ind) {
      ind = document.createElement('div');
      ind.className = 'side-nav-indicator';
      ind.setAttribute('aria-hidden', 'true');
      section.prepend(ind);
    }
    const active = section.querySelector('.side-item.active');
    if (!active) {
      ind.style.opacity = '0';
      return;
    }
    ind.style.opacity = '1';
    ind.style.height = `${active.offsetHeight}px`;
    ind.style.transform = `translate3d(0, ${active.offsetTop}px, 0)`;
  }

  // ---------- 电脑鼠标悬停 / 拖动进度条：时间 + 真实音频波形预览 ----------
  let activeWaveformPeaks = null;
  const sliderPreviewRegistry = new Set();

  function setSliderWaveform(peaks) {
    activeWaveformPeaks = Array.isArray(peaks) && peaks.length >= 16 ? peaks : null;
    sliderPreviewRegistry.forEach((redraw) => redraw());
  }

  function drawMiniWaveform(canvas, peaks, ratio) {
    if (!canvas || !peaks || !peaks.length) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = 132;
    const h = 28;
    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const bars = 44;
    const step = peaks.length / bars;
    const gap = 1.2;
    const barW = Math.max(1.4, (w - gap * (bars - 1)) / bars);
    const cursorX = ratio * w;

    for (let i = 0; i < bars; i++) {
      const start = Math.floor(i * step);
      const end = Math.max(start + 1, Math.floor((i + 1) * step));
      let sum = 0;
      for (let j = start; j < end; j++) sum += peaks[j] || 0.1;
      const amp = Math.max(0.1, Math.min(1, sum / (end - start)));
      const bh = Math.max(3, amp * (h - 4));
      const x = i * (barW + gap);
      const y = (h - bh) * 0.5;
      const isBefore = x + barW * 0.5 <= cursorX;
      ctx.fillStyle = isBefore ? 'rgba(96, 165, 250, 0.96)' : 'rgba(255, 255, 255, 0.36)';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x, y, barW, bh, 1.2);
      else ctx.rect(x, y, barW, bh);
      ctx.fill();
    }

    // 游标细光针
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(Math.max(0, Math.min(w - 1.5, cursorX - 0.75)), 1, 1.5, h - 2);
  }

  function attachSliderHoverPreview(sliderEl, getDurationFn, fmtTimeFn) {
    if (!sliderEl || sliderEl.dataset.hoverPreviewBound === '1') return;
    sliderEl.dataset.hoverPreviewBound = '1';
    const tip = document.createElement('div');
    tip.className = 'slider-hover-tip';
    tip.setAttribute('aria-hidden', 'true');
    const wfCanvas = document.createElement('canvas');
    wfCanvas.className = 'slider-wf-canvas';
    wfCanvas.width = 132;
    wfCanvas.height = 28;
    wfCanvas.hidden = true;
    const timeSpan = document.createElement('span');
    timeSpan.className = 'slider-tip-time';
    tip.appendChild(wfCanvas);
    tip.appendChild(timeSpan);
    sliderEl.appendChild(tip);

    let lastRatio = 0;
    const redraw = () => {
      if (activeWaveformPeaks && activeWaveformPeaks.length >= 16) {
        wfCanvas.hidden = false;
        tip.classList.add('has-waveform');
        drawMiniWaveform(wfCanvas, activeWaveformPeaks, lastRatio);
      } else {
        wfCanvas.hidden = true;
        tip.classList.remove('has-waveform');
      }
    };
    sliderPreviewRegistry.add(redraw);

    const updateTip = (clientX) => {
      const dur = getDurationFn();
      if (!isFinite(dur) || dur <= 0) {
        tip.classList.remove('show');
        return;
      }
      const rect = sliderEl.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      lastRatio = ratio;
      timeSpan.textContent = fmtTimeFn(ratio * dur);
      const halfTip = activeWaveformPeaks ? 74 : 26;
      const clampedPx = Math.max(halfTip, Math.min(rect.width - halfTip, ratio * rect.width));
      tip.style.left = `${clampedPx.toFixed(1)}px`;
      redraw();
      tip.classList.add('show');
    };

    sliderEl.addEventListener('pointerdown', (e) => updateTip(e.clientX));
    sliderEl.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' && !sliderEl.classList.contains('dragging')) return;
      updateTip(e.clientX);
    });
    sliderEl.addEventListener('pointerleave', () => {
      if (!sliderEl.classList.contains('dragging')) tip.classList.remove('show');
    });
    sliderEl.addEventListener('pointerup', () => tip.classList.remove('show'));
    sliderEl.addEventListener('pointercancel', () => tip.classList.remove('show'));
  }

  // ---------- 下载入库自动归架飞入动画（自动批量合并） ----------
  let arrivalQueue = [];
  let arrivalFlushTimer = null;

  function animateShelfArrival(tracks, sourceEl = null) {
    if (effectiveMotionLevel() === 'off') return;
    const list = Array.isArray(tracks) ? tracks.filter(Boolean) : (tracks ? [tracks] : []);
    if (!list.length) return;
    arrivalQueue.push({ tracks: list, sourceEl });
    clearTimeout(arrivalFlushTimer);
    arrivalFlushTimer = setTimeout(() => {
      const batches = arrivalQueue.splice(0);
      const merged = [];
      let anchor = null;
      batches.forEach((b) => {
        b.tracks.forEach((tr) => merged.push(tr));
        if (!anchor && b.sourceEl && b.sourceEl.isConnected) anchor = b.sourceEl;
      });
      if (!merged.length) return;
      runShelfArrivalFlight(merged, anchor);
    }, 360);
  }

  function runShelfArrivalFlight(tracks, sourceEl) {
    const first = tracks[0];
    const count = tracks.length;
    const coverSrc =
      LM.ctx && LM.ctx.resolveTrackCoverUrl ? LM.ctx.resolveTrackCoverUrl(first) : '/covers/liquid.webp?v=320';

    // 起点：优先取点击按钮/搜索弹窗中心，否则取页面上方
    let startX = window.innerWidth * 0.5;
    let startY = Math.min(180, window.innerHeight * 0.24);
    const smartModal = document.getElementById('smart-modal-card');
    if (sourceEl && sourceEl.isConnected) {
      const r = sourceEl.getBoundingClientRect();
      if (r.width > 4 && r.height > 4) {
        startX = r.left + r.width * 0.5;
        startY = r.top + r.height * 0.5;
      }
    } else if (smartModal && !smartModal.closest('.am-modal-bg')?.hidden) {
      const r = smartModal.getBoundingClientRect();
      startX = r.left + r.width * 0.5;
      startY = r.top + r.height * 0.42;
    }

    // 终点：若唱片架可见则直飞聚焦琉璃盒，否则飞往左侧栏「唱片架」导航图标
    const focusedCase = document.querySelector('.crystal-card.is-focused .crystal-case');
    const shelfNav = document.querySelector('.side-item[data-view="recent"]');
    const targetEl = (focusedCase && focusedCase.offsetParent ? focusedCase : shelfNav);
    if (!targetEl) return;
    const tr = targetEl.getBoundingClientRect();
    const endX = tr.left + tr.width * 0.5;
    const endY = tr.top + tr.height * 0.5;

    const flyer = document.createElement('div');
    flyer.className = 'shelf-arrival-flyer';
    flyer.innerHTML = `
      <div class="saf-case">
        <img src="${coverSrc}" alt="" />
        ${count > 1 ? `<span class="saf-badge">+${count}</span>` : ''}
      </div>
    `;
    flyer.style.left = `${startX - 42}px`;
    flyer.style.top = `${startY - 38}px`;
    document.body.appendChild(flyer);

    const dx = endX - startX;
    const dy = endY - startY;
    const midX = dx * 0.46;
    const midY = Math.min(dy * 0.32, -56);

    const anim = flyer.animate(
      [
        { transform: 'translate3d(0px, 0px, 0) scale(0.75) rotate(-6deg)', opacity: 0 },
        { transform: 'translate3d(0px, -12px, 0) scale(1.06) rotate(2deg)', opacity: 1, offset: 0.16 },
        { transform: `translate3d(${midX.toFixed(1)}px, ${midY.toFixed(1)}px, 0) scale(0.92) rotate(-8deg)`, opacity: 1, offset: 0.55 },
        { transform: `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0) scale(${focusedCase ? 1.05 : 0.32}) rotate(0deg)`, opacity: 0.15 },
      ],
      {
        duration: effectiveMotionLevel() === 'lite' ? 520 : 760,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        fill: 'forwards',
      }
    );
    anim.onfinish = () => {
      flyer.remove();
      targetEl.classList.remove('shelf-arrival-pulse');
      void targetEl.offsetWidth;
      targetEl.classList.add('shelf-arrival-pulse');
      setTimeout(() => targetEl.classList.remove('shelf-arrival-pulse'), 620);
    };
  }

  // ---------- 异步操作按钮防重锁 + 固定宽度防抖动 + 成败状态反馈 ----------
  async function guardAction(key, btn, asyncFn) {
    if (motionState.actionLocks.has(key)) return;
    motionState.actionLocks.add(key);
    let prevMinW = '';
    if (btn) {
      prevMinW = btn.style.minWidth;
      const w = btn.getBoundingClientRect().width;
      if (w > 20) btn.style.minWidth = `${Math.ceil(w)}px`;
      btn.classList.add('is-loading');
      btn.setAttribute('aria-busy', 'true');
      btn.disabled = true;
    }
    try {
      const res = await asyncFn();
      if (btn) {
        btn.classList.add('is-success');
        setTimeout(() => btn.classList.remove('is-success'), 700);
      }
      return res;
    } catch (e) {
      if (btn) {
        btn.classList.add('is-error');
        setTimeout(() => btn.classList.remove('is-error'), 700);
      }
      throw e;
    } finally {
      motionState.actionLocks.delete(key);
      if (btn) {
        btn.classList.remove('is-loading');
        btn.removeAttribute('aria-busy');
        btn.disabled = false;
        btn.style.minWidth = prevMinW;
      }
    }
  }

  // ---------- 切歌封面与曲名微动画 ----------
  function pulseTrackTransition() {
    if (effectiveMotionLevel() === 'off') return;
    const els = [
      document.getElementById('dock-cover'),
      document.getElementById('dock-title'),
      document.getElementById('imm-square-art'),
      document.getElementById('imm-title'),
    ];
    els.forEach((el) => {
      if (!el) return;
      el.classList.remove('track-swap-in');
      void el.offsetWidth;
      el.classList.add('track-swap-in');
    });
  }

  function pulseFavoriteButton(btn) {
    if (!btn || effectiveMotionLevel() === 'off') return;
    btn.classList.remove('fav-pop');
    void btn.offsetWidth;
    btn.classList.add('fav-pop');
  }

  // 初始化动效等级
  applyMotionLevel(motionState.level);

  LM.motion = {
    state: motionState,
    applyMotionLevel,
    effectiveMotionLevel,
    syncThemeColorMeta,
    switchThemeAnimated,
    setDiscSpinning,
    stopDiscSpinImmediate,
    openPanelAnimated,
    closePanelAnimated,
    syncSidebarNavIndicator,
    attachSliderHoverPreview,
    setSliderWaveform,
    animateShelfArrival,
    guardAction,
    pulseTrackTransition,
    pulseFavoriteButton,
  };
})();
