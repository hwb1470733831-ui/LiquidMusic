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
      const accel = target > motionState.discVelocity ? 34.0 : 28.0; // 加速 ~0.58s，减速 ~0.71s
      if (motionState.discVelocity < target) {
        motionState.discVelocity = Math.min(target, motionState.discVelocity + accel * dt);
      } else if (motionState.discVelocity > target) {
        motionState.discVelocity = Math.max(target, motionState.discVelocity - accel * dt);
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

  // ---------- 电脑鼠标悬停进度条时间预览 ----------
  function attachSliderHoverPreview(sliderEl, getDurationFn, fmtTimeFn) {
    if (!sliderEl || sliderEl.dataset.hoverPreviewBound === '1') return;
    sliderEl.dataset.hoverPreviewBound = '1';
    const tip = document.createElement('div');
    tip.className = 'slider-hover-tip';
    tip.setAttribute('aria-hidden', 'true');
    sliderEl.appendChild(tip);

    const updateTip = (clientX) => {
      const dur = getDurationFn();
      if (!isFinite(dur) || dur <= 0) {
        tip.classList.remove('show');
        return;
      }
      const rect = sliderEl.getBoundingClientRect();
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
      tip.textContent = fmtTimeFn(ratio * dur);
      tip.style.left = `${(ratio * 100).toFixed(2)}%`;
      tip.classList.add('show');
    };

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
    guardAction,
    pulseTrackTransition,
    pulseFavoriteButton,
  };
})();
