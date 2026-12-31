(() => {
  'use strict';

  const IS_MAC_OS = /Mac|Macintosh/i.test((navigator.platform || '') + ' ' + (navigator.userAgent || ''));
  const PASTE_KEY_LABEL = IS_MAC_OS ? '⌘V' : 'Ctrl+V';

  const state = {
    allTracks: [],
    drives: [],
    folders: [],
    suggestedFolders: [],
    archiveDir: '',
    playlists: [],
    smartPlaylists: [],
    view: 'recent',
    viewParam: '',
    search: '',
    currentList: [],
    queue: [],
    queueIdx: -1,
    currentTrack: null,
    shuffle: localStorage.getItem('am_shuffle') === '1',
    repeat: localStorage.getItem('am_repeat') || 'all',
    streamQuality: localStorage.getItem('am_quality') || 'auto',
    theme: localStorage.getItem('am_theme') || 'dark',
    discMode: localStorage.getItem('am_disc_mode') !== 'square', // 默认旋转光盘，支持一键切方封
    standbyMode: false,
    standbyIdleTimer: null,
    wakeLock: null,
    volume: Number(localStorage.getItem('am_volume') || '0.9'),
    lyricsTimeline: [],
    lyricsSource: 'none',
    lyricsSyncMode: 'none',
    lyricsPlainText: '',
    lyricsOffset: 0.0,
    lyricsRate: 1.0,
    lyricsRawLrc: '',
    activeLyricIdx: -1,
    userScrollingLyricsUntil: 0,
    waveformCache: new Map(),
    waveformSeq: 0,
    nextShuffleIdx: -1,
    shelfVelocity: 0,
    rafId: null,
    isSeeking: false,
    coverBust: Date.now(),
    lanUrl: '',
    role: 'admin',
    shareScope: 'local',
    allowDownload: true,
    permissions: {},
    guestMode: false,
    guestCanExtract: false,
    wanQuality: 'lossless',
    guestLocalTracks: [],
    smartSource: 'bilibili',
    parsedShareMeta: null,
    pendingDirectText: '',
    editingTrack: null,
    deletingTrack: null,
    editingCoverB64: '',
    editingCoverUrl: '',
    usbExportTrackIds: [],
    extractPollTimer: null,
    extractPollTimers: new Map(),
    lastDrivesSig: '',
    ocrInstalled: true,
    shazamInstalled: true,
    pendingOcrB64: '',
    ocrInstallTimer: null,
    shazamInstallTimer: null,
    smartTab: 'search',
    recRecording: false,
    recMediaRecorder: null,
    recStream: null,
    recAudioCtx: null,
    recAnalyserRaf: null,
    recStopTimer: null,
    recCountdownTimer: null,
    recPendingBlob: null,
    recPendingName: '',
    fullScanTimer: null,
    fullScanRunning: false,
    shelfMode: localStorage.getItem('am_shelf_mode') || 'shelf',
    wallGroupMode: localStorage.getItem('am_wall_group') || 'artist', // artist | album
    wallCols: Number(localStorage.getItem('am_wall_cols') || '0'),
    sidebarCollapsed: localStorage.getItem('am_sidebar_collapsed') === '1',
    shelfHintDismissed: localStorage.getItem('am_shelf_hint_done') === '1',
    shelfHoverOffset: null,
    lastSmartCandidates: [],
    mobileLyricsFocus: false,
    lastDockCoverKey: '',
    lastCurText: '',
    lastDurText: '',
    demoTrackCache: null,
    isDemoShelf: false,
    shelfRecords: [],
    shelfFocus: 0,
    shelfTarget: 0,
    shelfRaf: null,
    shelfCardEls: [],
    shelfLastCaptionIdx: -1,
    shelfHoverLockedUntil: 0,
    shelfPressingIdx: -1,
    shelfHoldingIdx: -1,
    holdTiltX: 0,
    holdTiltY: 0,
    showcaseRecord: null,
    showcaseSourceIdx: -1,
    showcaseAnimating: false,
    uiHistoryDepth: 0,
    uiHistoryStack: [],
    sortBy: localStorage.getItem('am_sort_by') || 'default',
    sortDir: localStorage.getItem('am_sort_dir') || 'desc',
    playlistTempSortBy: 'default',
    playlistTempSortDir: 'desc',
    playSeq: 0,
    lyricsSeq: 0,
    colorSeq: 0,
    lastPlayingTrackId: '',
    virtualTableCleanup: null,
  };

  const LM = (window.LM = window.LM || {});
  const t = (key, fallback, params) => (LM.t ? LM.t(key, fallback, params) : (fallback || key));
  const tp = (k1, k2, n, params) => (LM.tp ? LM.tp(k1, k2, n, params) : `${n}`);

  const $ = (id) => document.getElementById(id);
  const setHidden = (id, hide) => {
    const el = $(id);
    if (!el) return;
    if (hide) el.setAttribute('hidden', '');
    else el.removeAttribute('hidden');
  };
  const on = (id, ev, fn) => {
    const el = $(id);
    if (el) el.addEventListener(ev, fn);
  };
  const audio = $('audio-el');

  // ---------- 基础工具 ----------
  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) return '0:00';
    const m = Math.floor(sec / 60);
    const s = Math.floor(sec % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  function toast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function artPalette(seed) {
    const sets = [
      ['#fa243c', '#ff7b54'],
      ['#6366f1', '#ec4899'],
      ['#0ea5e9', '#3b82f6'],
      ['#10b981', '#0d9488'],
      ['#f59e0b', '#e11d48'],
      ['#8b5cf6', '#06b6d4'],
    ];
    let h = 0;
    const str = String(seed || 'music');
    for (let i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0;
    return sets[h % sets.length];
  }

  function coverUrl(track) {
    return `/api/cover/${track.id}?v=${state.coverBust}`;
  }

  // 离屏 16x16 极速封面主色提取（带代际序号防快速切歌错乱）
  const _colorCache = new Map();
  function applySoftCoverGradient(targetEls, imgUrl, fallbackPalette, mode = 'dark', reqSeq = 0) {
    const isStale = () => reqSeq > 0 && reqSeq !== state.colorSeq;
    const paint = ([c1, c2]) => {
      if (isStale()) return;
      targetEls.forEach(({ el, kind }) => {
        if (!el) return;
        if (kind === 'immersive') {
          el.style.backgroundImage = `radial-gradient(ellipse 63% 75% at 29% 44%, ${c1}8c, transparent 70%), radial-gradient(ellipse 55% 70% at 57% 58%, ${c2}38, transparent 84%), linear-gradient(125deg,#182b43,#070b12)`;
        } else if (kind === 'ambient') {
          el.style.backgroundImage = `radial-gradient(ellipse 68% 72% at 35% 25%, ${c1}55 0%, ${c2}22 45%, transparent 74%)`;
        } else if (kind === 'showcase') {
          el.style.backgroundImage = mode === 'dark'
            ? `radial-gradient(ellipse 64% 58% at 26% 28%, ${c1}66 0%, ${c2}28 48%, transparent 78%)`
            : `radial-gradient(ellipse 64% 58% at 26% 28%, ${c1}38 0%, ${c2}1c 48%, transparent 78%)`;
        }
      });
    };

    if (!imgUrl) {
      paint(fallbackPalette);
      return;
    }
    if (_colorCache.has(imgUrl)) {
      paint(_colorCache.get(imgUrl));
      return;
    }
    paint(fallbackPalette);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (isStale()) return;
      try {
        const cv = document.createElement('canvas');
        cv.width = 16;
        cv.height = 16;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, 16, 16);
        const data = ctx.getImageData(0, 0, 16, 16).data;
        let r1 = 0, g1 = 0, b1 = 0, n1 = 0;
        let r2 = 0, g2 = 0, b2 = 0, n2 = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i], g = data[i + 1], b = data[i + 2];
          const max = Math.max(r, g, b), min = Math.min(r, g, b);
          const sat = max > 0 ? (max - min) / max : 0;
          if (i < data.length / 2) {
            const w = 1 + sat * 2;
            r1 += r * w; g1 += g * w; b1 += b * w; n1 += w;
          } else {
            const w = 1 + sat * 2;
            r2 += r * w; g2 += g * w; b2 += b * w; n2 += w;
          }
        }
        const toHex = (r, g, b, n) => {
          const clamp = (v) => Math.max(22, Math.min(220, Math.round(v / Math.max(1, n))));
          return '#' + [clamp(r), clamp(g), clamp(b)].map((x) => x.toString(16).padStart(2, '0')).join('');
        };
        const pair = [toHex(r1, g1, b1, n1), toHex(r2, g2, b2, n2)];
        _colorCache.set(imgUrl, pair);
        paint(pair);
      } catch {}
    };
    img.src = imgUrl;
  }

  function setProgressRatio(ratio) {
    const clamped = Math.max(0, Math.min(1, isFinite(ratio) ? ratio : 0));
    const tf = `scaleX(${clamped.toFixed(4)})`;
    const d1 = $('dock-slider-fill');
    if (d1) d1.style.transform = tf;
    const d2 = $('imm-slider-fill');
    if (d2) d2.style.transform = tf;
    const d3 = $('dock-mini-fill');
    if (d3) d3.style.transform = tf;
  }

  // LiquidMusic 原创默认封面系统（C：Liquid 水晶蓝色 L 为品牌主封面）
  const BRAND_DEFAULT_COVERS = {
    liquid: '/covers/liquid.webp?v=320',
    eclipse: '/covers/eclipse.webp?v=320',
    daybreak: '/covers/daybreak.webp?v=320',
  };
  const AUTO_COVER_POOL = [
    BRAND_DEFAULT_COVERS.liquid,
    BRAND_DEFAULT_COVERS.eclipse,
    BRAND_DEFAULT_COVERS.daybreak,
  ];
  const GENERIC_ALBUM_RE = /^(01_b站|我的音乐库|未知专辑|unknown|local|music|archive|single|b站|youtube|soundcloud)$/i;

  function stableHash32(str) {
    let h = 2166136261 >>> 0;
    const s = String(str || 'liquidmusic');
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619) >>> 0;
    }
    return h >>> 0;
  }

  function getDefaultCoverPref() {
    return (LM.settings && LM.settings.getPrefs && LM.settings.getPrefs().defaultCover) || 'auto';
  }

  function resolveDefaultCoverUrl(track) {
    const pref = getDefaultCoverPref();
    if (pref === 'eclipse') return BRAND_DEFAULT_COVERS.eclipse;
    if (pref === 'daybreak') return BRAND_DEFAULT_COVERS.daybreak;
    if (pref === 'liquid') return BRAND_DEFAULT_COVERS.liquid;
    if (pref === 'custom' && state.hasCustomDefaultCover) {
      return `/api/covers/default/custom?v=${state.customCoverBust || state.coverBust}`;
    }
    const rawAlbum = String((track && track.album) || '').trim();
    const useAlbumKey = rawAlbum && !GENERIC_ALBUM_RE.test(rawAlbum) && !rawAlbum.startsWith('01_');
    const seed = useAlbumKey ? `album:${rawAlbum.toLowerCase()}` : `track:${(track && (track.id || track.title)) || 'liquid'}`;
    return AUTO_COVER_POOL[stableHash32(seed) % AUTO_COVER_POOL.length];
  }

  function hasVerifiedRealCover(track) {
    if (!track || !track.has_cover) return false;
    if (track.cover_is_landscape) return false;
    if (track.cover_source === 'brand_default') return false;
    return true;
  }

  // 全视图统一 5 级封面解析：
  // 1) 手动指定 -> 2) 可靠原版封面 -> 3) 内嵌封面 -> 4) 个性化液态艺术封面 -> 5) 品牌默认封面回退
  function resolveTrackCoverUrl(track) {
    if (hasVerifiedRealCover(track)) {
      return coverUrl(track);
    }
    const pref = getDefaultCoverPref();
    if (
      pref === 'auto' &&
      track &&
      track.id &&
      !track.art_disabled &&
      !track.is_demo &&
      !track.is_local_blob
    ) {
      const seed = Number(track.art_seed || 0);
      return `/api/cover/art/${encodeURIComponent(track.id)}?seed=${seed}&v=${state.coverBust}`;
    }
    return resolveDefaultCoverUrl(track);
  }

  function coverHtml(track) {
    const src = resolveTrackCoverUrl(track);
    const alt = esc((track && track.title) || 'LiquidMusic');
    return `<img class="lm-cover-clean" src="${src}" alt="${alt}" loading="lazy" draggable="false" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${BRAND_DEFAULT_COVERS.liquid}';}" />`;
  }

  function applyTheme(theme) {
    state.theme = theme;
    localStorage.setItem('am_theme', theme);
    document.documentElement.setAttribute('data-theme', theme);
    if (LM.motion) LM.motion.syncThemeColorMeta(theme);
    setHidden('icon-moon', theme === 'dark');
    setHidden('icon-sun', theme !== 'dark');
    if (state.shelfRecords.length) {
      state.shelfLastCaptionIdx = -1;
      updateShelfCaption(wrapIdx(Math.round(state.shelfFocus), state.shelfRecords.length));
    }
    if (state.currentTrack) {
      state.lastDockCoverKey = '';
      syncNowPlayingUI(state.currentTrack);
    }
  }

  function showModal(idOrEl) {
    const el = typeof idOrEl === 'string' ? $(idOrEl) : idOrEl;
    if (!el) return;
    if (LM.motion) LM.motion.openPanelAnimated(el);
    else el.hidden = false;
  }

  function hideModal(idOrEl) {
    const el = typeof idOrEl === 'string' ? $(idOrEl) : idOrEl;
    if (!el || el.hidden) return;
    if (LM.motion) LM.motion.closePanelAnimated(el, 'is-entered', 190);
    else el.hidden = true;
  }

  function applySidebarCollapsed(collapsed) {
    state.sidebarCollapsed = !!collapsed;
    localStorage.setItem('am_sidebar_collapsed', state.sidebarCollapsed ? '1' : '0');
    localStorage.removeItem('am_sidebar_mode');
    document.body.classList.remove('sidebar-rail');
    document.body.classList.toggle('sidebar-collapsed', state.sidebarCollapsed);
  }

  // ---------- 通用液态毛玻璃输入 / 确认弹窗（替代浏览器原生 prompt / confirm） ----------
  function openGlassDialog({ title = '提示', desc = '', inputMode = false, placeholder = '', defaultValue = '', confirmText = '确定', danger = false }) {
    return new Promise((resolve) => {
      const modal = $('modal-dialog');
      const titleEl = $('dialog-title');
      const descEl = $('dialog-desc');
      const inpEl = $('dialog-input');
      const okBtn = $('btn-dialog-ok');
      const cancelBtn = $('btn-dialog-cancel');
      const closeBtn = $('btn-dialog-close');
      if (!modal) return resolve(null);

      titleEl.textContent = title;
      if (desc) {
        descEl.textContent = desc;
        descEl.hidden = false;
      } else {
        descEl.hidden = true;
      }
      if (inputMode) {
        inpEl.hidden = false;
        inpEl.value = defaultValue || '';
        inpEl.placeholder = placeholder || '';
      } else {
        inpEl.hidden = true;
      }
      okBtn.textContent = confirmText;
      okBtn.style.background = danger ? '#dc2626' : '';
      okBtn.style.color = danger ? '#ffffff' : '';
      showModal(modal);
      pushUiHistory('modal');
      if (inputMode) setTimeout(() => { inpEl.focus(); inpEl.select(); }, 40);

      let settled = false;
      const cleanup = (val) => {
        if (settled) return;
        settled = true;
        hideModal(modal);
        okBtn.style.background = '';
        okBtn.style.color = '';
        okBtn.removeEventListener('click', onOk);
        cancelBtn.removeEventListener('click', onCancel);
        closeBtn.removeEventListener('click', onCancel);
        modal.removeEventListener('click', onBgClick);
        inpEl.removeEventListener('keydown', onKey);
        resolve(val);
      };
      const onOk = () => cleanup(inputMode ? inpEl.value.trim() : true);
      const onCancel = () => cleanup(inputMode ? null : false);
      const onBgClick = (e) => { if (e.target === modal) onCancel(); };
      const onKey = (e) => {
        if (e.key === 'Enter') onOk();
        else if (e.key === 'Escape') onCancel();
      };
      okBtn.addEventListener('click', onOk);
      cancelBtn.addEventListener('click', onCancel);
      closeBtn.addEventListener('click', onCancel);
      modal.addEventListener('click', onBgClick);
      inpEl.addEventListener('keydown', onKey);
    });
  }

  // ---------- 手机 / 平板原生侧滑返回栈（单层哨兵防堆积 + 优先级顺序关闭） ----------
  function pushUiHistory(tag) {
    if (!tag) return;
    const stack = state.uiHistoryStack;
    if (stack[stack.length - 1] !== tag) {
      stack.push(tag);
    }
    if (stack.length > 8) stack.shift();
    // 仅在首次入栈时 push 一次单层哨兵，避免连续打开/关闭弹层导致浏览器历史记录不断堆积
    if (state.uiHistoryDepth === 0) {
      try {
        state.uiHistoryDepth = 1;
        history.pushState({ lmGuard: true }, '');
      } catch {}
    }
  }

  function popUiHistoryTag(tag) {
    const idx = state.uiHistoryStack.lastIndexOf(tag);
    if (idx >= 0) state.uiHistoryStack.splice(idx, 1);
  }

  function hasAnyOpenOverlay() {
    if (!$('ctx-menu').hidden) return true;
    if (Array.from(document.querySelectorAll('.am-modal-bg')).some((m) => !m.hidden)) return true;
    if (!$('queue-panel').hidden) return true;
    if (!$('immersive-overlay').hidden) return true;
    if (LM.selection && LM.selection.state.active) return true;
    if (state.showcaseRecord) return true;
    if ($('am-sidebar').classList.contains('open')) return true;
    return false;
  }

  function closeContextMenu() {
    const menu = $('ctx-menu');
    const scrim = $('ctx-scrim');
    if (menu && !menu.hidden) {
      if (LM.motion) LM.motion.closePanelAnimated(menu, 'is-entered', 150);
      else menu.hidden = true;
    }
    if (scrim) scrim.hidden = true;
    popUiHistoryTag('ctx');
  }

  function openQueuePanel() {
    const panel = $('queue-panel');
    const scrim = $('queue-scrim');
    if (!panel) return;
    panel.classList.remove('is-closing');
    panel.style.transform = '';
    panel.hidden = false;
    if (scrim && window.innerWidth <= 1120) {
      scrim.hidden = false;
      requestAnimationFrame(() => scrim.classList.add('open'));
    }
    const btn = $('btn-toggle-queue');
    if (btn) btn.classList.add('active');
    pushUiHistory('queue');
    renderQueuePanel();
  }

  function closeQueuePanel() {
    const panel = $('queue-panel');
    const scrim = $('queue-scrim');
    if (!panel || panel.hidden) return;
    const btn = $('btn-toggle-queue');
    if (btn) btn.classList.remove('active');
    popUiHistoryTag('queue');
    if (scrim) scrim.classList.remove('open');
    if (window.innerWidth <= 1120) {
      panel.classList.add('is-closing');
      setTimeout(() => {
        panel.hidden = true;
        panel.classList.remove('is-closing');
        panel.style.transform = '';
        if (scrim) scrim.hidden = true;
      }, 220);
    } else {
      panel.hidden = true;
      if (scrim) scrim.hidden = true;
    }
  }

  function handleUiBackNavigation() {
    // 返回键严格按层级关闭：最上层菜单 -> 弹窗 -> 待播清单 -> 沉浸页 -> 多选模式 -> 唱片全景页 -> 手机侧栏
    if (!$('ctx-menu').hidden) {
      closeContextMenu();
      return true;
    }
    const openModal = Array.from(document.querySelectorAll('.am-modal-bg')).reverse().find((m) => !m.hidden);
    if (openModal) {
      if (openModal.id === 'modal-extract') stopMicRecognize(true);
      hideModal(openModal);
      popUiHistoryTag('modal');
      return true;
    }
    if (!$('queue-panel').hidden) {
      closeQueuePanel();
      return true;
    }
    if (!$('immersive-overlay').hidden) {
      closeImmersive();
      return true;
    }
    if (LM.selection && LM.selection.state.active) {
      LM.selection.exit(true);
      popUiHistoryTag('selection');
      return true;
    }
    if (state.showcaseRecord) {
      closeVinylShowcase();
      return true;
    }
    if ($('am-sidebar').classList.contains('open')) {
      $('am-sidebar').classList.remove('open');
      $('sidebar-scrim').hidden = true;
      popUiHistoryTag('sidebar');
      return true;
    }
    return false;
  }

  // ---------- 零版权纯前端合成「琉璃音景」开箱试音音频（24 秒冰晶钢琴和弦 WAV Blob） ----------
  function getOrCreateDemoTrack() {
    if (state.demoTrackCache) return state.demoTrackCache;
    const sampleRate = 22050;
    const durationSec = 24;
    const totalSamples = sampleRate * durationSec;
    const left = new Float32Array(totalSamples);
    const right = new Float32Array(totalSamples);

    // 4 组通透治愈的冰晶和弦进行：Cmaj9 -> Am9 -> Fmaj9 -> G6（循环 2 遍）
    const chords = [
      [261.63, 329.63, 392.0, 493.88, 587.33],
      [220.0, 261.63, 329.63, 392.0, 493.88],
      [174.61, 220.0, 261.63, 329.63, 392.0],
      [196.0, 246.94, 293.66, 329.63, 440.0],
    ];
    const barDur = 3.0;
    for (let bar = 0; bar < 8; bar++) {
      const notes = chords[bar % chords.length];
      const barStart = bar * barDur;
      notes.forEach((freq, nIdx) => {
        const noteStart = barStart + nIdx * 0.22;
        const noteLen = barDur - nIdx * 0.14 + 0.9;
        const startIdx = Math.floor(noteStart * sampleRate);
        const endIdx = Math.min(totalSamples, Math.floor((noteStart + noteLen) * sampleRate));
        const pan = 0.28 + (nIdx / Math.max(1, notes.length - 1)) * 0.44;
        const amp = 0.088 / Math.sqrt(notes.length);
        for (let i = startIdx; i < endIdx; i++) {
          const t = (i - startIdx) / sampleRate;
          const attack = Math.min(1, t / 0.035);
          const decay = Math.exp(-t * 1.15);
          const env = attack * decay;
          const s =
            Math.sin(2 * Math.PI * freq * t) * 0.72 +
            Math.sin(2 * Math.PI * freq * 2 * t) * 0.2 * Math.exp(-t * 2.1) +
            Math.sin(2 * Math.PI * freq * 3 * t) * 0.08 * Math.exp(-t * 3.4);
          left[i] += s * env * amp * (1 - pan * 0.45);
          right[i] += s * env * amp * (0.55 + pan * 0.45);
        }
      });
    }

    // 轻柔立体声空气混响延迟
    const delaySamples = Math.floor(0.26 * sampleRate);
    for (let i = delaySamples; i < totalSamples; i++) {
      left[i] += right[i - delaySamples] * 0.24;
      right[i] += left[i - delaySamples] * 0.22;
    }

    // 结尾 1.8 秒丝滑淡出
    const fadeSamples = Math.floor(1.8 * sampleRate);
    for (let i = 0; i < fadeSamples; i++) {
      const idx = totalSamples - 1 - i;
      const g = i / fadeSamples;
      left[idx] *= g;
      right[idx] *= g;
    }

    // 封装为标准 16-bit PCM WAV Blob
    const byteLength = 44 + totalSamples * 4;
    const buf = new ArrayBuffer(byteLength);
    const view = new DataView(buf);
    const writeStr = (off, str) => { for (let i = 0; i < str.length; i++) view.setUint8(off + i, str.charCodeAt(i)); };
    writeStr(0, 'RIFF');
    view.setUint32(4, byteLength - 8, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 2, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 4, true);
    view.setUint16(32, 4, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, totalSamples * 4, true);
    let offset = 44;
    for (let i = 0; i < totalSamples; i++) {
      const l = Math.max(-1, Math.min(1, left[i]));
      const r = Math.max(-1, Math.min(1, right[i]));
      view.setInt16(offset, l < 0 ? l * 0x8000 : l * 0x7fff, true);
      view.setInt16(offset + 2, r < 0 ? r * 0x8000 : r * 0x7fff, true);
      offset += 4;
    }
    const blobUrl = URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
    state.demoTrackCache = {
      id: '__liquid_demo__',
      title: '冰晶琉璃 · 开箱试音',
      orig_title: 'LiquidMusic Crystal Soundscape',
      artist: 'LiquidMusic',
      album: '开箱沉浸体验',
      source_type: 'demo',
      source_id: 'demo',
      quality: 'Crystal Demo · 24s',
      is_lossless: true,
      is_hires: false,
      codec: 'WAV',
      duration: durationSec,
      has_cover: false,
      favorite: false,
      is_local_blob: true,
      is_demo: true,
      blob_url: blobUrl,
      demo_timeline: [
        { start: 0.2, text: '欢迎来到 LiquidMusic 私人无损音乐空间' },
        { start: 3.1, text: '你此刻听到的，是纯本地实时合成的冰晶音景' },
        { start: 6.2, text: '把电脑里的音乐直接拖进窗口，就能装入透明亚克力盒' },
        { start: 9.4, text: '或者点击左上角「全盘扫描」，几秒自动唤醒本地曲库' },
        { start: 12.6, text: '也可以用「搜歌识图」，贴一张截图立刻无损入库' },
        { start: 15.8, text: '同一位艺人的所有歌曲，会自动归并到同一张磁带卡里' },
        { start: 19.0, text: '点右上角「平板待机模式」，还能化身桌面旋转黑胶摆件' },
        { start: 21.8, text: '导入你的第一首歌后，这张试音卡会自动优雅退场' },
      ],
    };
    return state.demoTrackCache;
  }

  function buildWelcomeRecords() {
    const demoTrack = getOrCreateDemoTrack();
    return [
      {
        key: 'welcome:scan',
        welcomeAction: 'scan-all',
        title: '唤醒本地曲库',
        artist: '轻点全盘找歌 · 拖入音频直接装盒',
        tracks: [],
        coverTrack: null,
        isHires: false,
        quality: 'FIRST RUN',
        palette: ['#2563eb', '#60a5fa'],
        isSingle: true,
        indexLabel: '01',
      },
      {
        key: 'welcome:extract',
        welcomeAction: 'extract',
        title: '搜歌 · 贴截图抓歌',
        artist: `输入歌名、歌词或 ${PASTE_KEY_LABEL} 贴图无损入库`,
        tracks: [],
        coverTrack: null,
        isHires: false,
        quality: 'SMART FETCH',
        palette: ['#0ea5e9', '#6366f1'],
        isSingle: true,
        indexLabel: '02',
      },
      {
        key: 'welcome:demo',
        welcomeAction: 'demo',
        title: '开箱试音 · 琉璃音景',
        artist: '长按试听 · 轻点体验光盘与同步歌词',
        tracks: [demoTrack],
        coverTrack: demoTrack,
        isHires: false,
        quality: 'CRYSTAL DEMO',
        palette: ['#2563eb', '#1e40af'],
        isSingle: true,
        indexLabel: '03',
      },
    ];
  }

  // ---------- 原生稳态播放（不动态改写 audio.volume，彻底避免平板音量忽大忽小） ----------
  const isTouchDevice = window.matchMedia('(pointer: coarse)').matches || /android|ipad|iphone|harmony/i.test(navigator.userAgent);
  function smoothPlay() {
    if (!isTouchDevice) {
      audio.volume = Math.max(0, Math.min(1, state.volume));
    }
    return audio.play();
  }

  function smoothPause() {
    audio.pause();
  }

  // ---------- 自定义 Apple 液态进度条 / 音量条 ----------
  function bindCustomSlider(el, onInput, onCommit) {
    if (!el) return;
    const calcRatio = (clientX) => {
      const rect = el.getBoundingClientRect();
      return Math.max(0, Math.min(1, (clientX - rect.left) / Math.max(1, rect.width)));
    };
    let activeId = null;
    el.addEventListener('pointerdown', (e) => {
      e.stopPropagation();
      activeId = e.pointerId;
      el.setPointerCapture(activeId);
      el.classList.add('dragging');
      onInput(calcRatio(e.clientX));
    });
    el.addEventListener('pointermove', (e) => {
      if (activeId !== e.pointerId) return;
      onInput(calcRatio(e.clientX));
    });
    const finish = (e) => {
      if (activeId !== e.pointerId) return;
      const ratio = calcRatio(e.clientX);
      el.classList.remove('dragging');
      try { el.releasePointerCapture(activeId); } catch {}
      activeId = null;
      if (onCommit) onCommit(ratio);
    };
    el.addEventListener('pointerup', finish);
    el.addEventListener('pointercancel', finish);
  }

  // ---------- 数据拉取与侧栏渲染 ----------
  function syncDockQualityPill() {
    const btn = $('dock-quality-btn');
    if (!btn) return;
    const lbl = $('dock-quality-label');
    const tr = state.currentTrack;
    const q = state.streamQuality || 'auto';

    let shortText = 'Lossless';
    if (q === 'mp3') {
      shortText = 'HQ 320k';
    } else if (q === 'smooth') {
      shortText = '192k';
    } else {
      if (tr && tr.is_hires) shortText = 'Hi-Res';
      else if (tr && tr.is_lossless) shortText = 'Lossless';
      else if (tr && tr.codec && tr.codec !== 'FLAC') shortText = tr.codec;
      else shortText = 'Lossless';
    }

    if (lbl) lbl.textContent = shortText;
    else btn.textContent = shortText;

    // 同步弹出音质选择面板的选中态与当前曲目真实源流检测信息
    const activeKey = q === 'mp3' ? 'mp3' : (q === 'smooth' ? 'smooth' : 'auto');
    document.querySelectorAll('#qp-options .qp-opt').forEach((opt) => {
      const sel = opt.dataset.q === activeKey;
      opt.classList.toggle('is-selected', sel);
      opt.setAttribute('aria-selected', sel ? 'true' : 'false');
    });

    const specEl = $('qp-source-spec');
    const noteEl = $('qp-source-note');
    if (specEl && noteEl) {
      if (tr) {
        const parts = [];
        if (tr.codec) parts.push(tr.codec);
        if (tr.bit_depth && tr.sample_rate) {
          const khz = (tr.sample_rate / 1000).toFixed(1).replace(/\.0$/, '');
          parts.push(`${tr.bit_depth} bit / ${khz} kHz`);
        } else if (tr.sample_rate) {
          const khz = (tr.sample_rate / 1000).toFixed(1).replace(/\.0$/, '');
          parts.push(`${khz} kHz`);
        }
        if (tr.bitrate_kbps) parts.push(`${tr.bitrate_kbps} kbps`);
        specEl.textContent = parts.length ? parts.join(' · ') : (tr.quality || 'Audio Stream');
        noteEl.textContent = tr.is_hires
          ? (tr.quality_note || '原生高解析无损音频，已收录至 Hi-Res 专区')
          : (tr.quality_note || (tr.is_lossless ? '原生无损音频直出' : '流媒体转封或有损音频源'));
      } else {
        specEl.textContent = 'Lossless Direct · 等待选择曲目';
        noteEl.textContent = '选择歌曲后将显示真实编码、位深、采样率与码率检测结果';
      }
    }
  }

  function positionQualityPopover() {
    const pop = $('quality-popover');
    const btn = $('dock-quality-btn');
    if (!pop || !btn || pop.hidden) return;
    const rect = btn.getBoundingClientRect();
    const popW = 310;
    const rightPx = Math.max(14, Math.min(window.innerWidth - popW - 14, window.innerWidth - rect.right));
    const bottomPx = Math.max(78, window.innerHeight - rect.top + 14);
    pop.style.right = `${Math.round(rightPx)}px`;
    pop.style.bottom = `${Math.round(bottomPx)}px`;
  }

  function toggleQualityPopover(forceOpen = null) {
    const pop = $('quality-popover');
    const btn = $('dock-quality-btn');
    if (!pop || !btn) return;
    const nextOpen = forceOpen !== null ? !!forceOpen : pop.hidden;
    if (nextOpen) syncDockQualityPill();
    pop.hidden = !nextOpen;
    btn.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
    if (nextOpen) positionQualityPopover();
  }

  function applySelectedStreamQuality(next) {
    const valid = ['auto', 'mp3', 'smooth'].includes(next) ? next : 'auto';
    state.streamQuality = valid;
    localStorage.setItem('am_quality', valid);
    const qSel = $('stream-quality');
    if (qSel) qSel.value = valid;
    syncDockQualityPill();
    toggleQualityPopover(false);

    const names = {
      auto: 'Hi-Res / Lossless（无损直出）',
      mp3: 'HQ 320k MP3',
      smooth: 'Standard 192k 省流',
    };
    toast(t('player.qualitySwitched', '已切换播放音质：{name}', { name: names[valid] }));
    if (state.currentTrack && !state.currentTrack.is_local_blob) {
      const curPos = audio.currentTime || 0;
      const wasPlaying = !audio.paused;
      audio.src = `/api/stream/${state.currentTrack.id}?format=${encodeURIComponent(state.streamQuality)}`;
      audio.addEventListener('loadedmetadata', () => {
        if (curPos > 0 && isFinite(audio.duration)) audio.currentTime = Math.min(curPos, audio.duration - 0.5);
        if (wasPlaying) smoothPlay().catch(() => {});
      }, { once: true });
    }
  }

  async function loadServerInfo() {
    try {
      const info = await (await fetch('/api/info')).json();
      state.role = info.role || (info.guest_mode ? 'guest' : 'admin');
      state.shareScope = info.share_scope || (info.guest_mode ? 'lan' : 'local');
      state.guestMode = !!info.guest_mode || state.role === 'guest';
      state.guestCanExtract = !state.guestMode;
      state.allowDownload = info.allow_download !== false;
      state.permissions = info.permissions || {};
      state.ocrInstalled = info.ocr_installed !== false;
      state.shazamInstalled = info.shazam_installed !== false;
      state.fpcalcAvailable = !!info.fpcalc_available;
      state.hasCustomDefaultCover = !!info.has_custom_default_cover;
      document.body.classList.toggle('guest-mode', state.guestMode);
      document.body.classList.remove('guest-collab');
      if (state.guestMode) {
        const tag = document.querySelector('.brand-tag');
        if (tag) {
          tag.textContent = t('share.guestBadge', '访客');
          tag.hidden = false;
        }
        if (info.wan_quality && !localStorage.getItem('am_quality')) {
          state.streamQuality = info.wan_quality === 'lossless' ? 'auto' : info.wan_quality;
        }
        syncDockQualityPill();
        return;
      }
      if (info.share && LM.share) {
        LM.share.renderShareUI(info.share);
      } else if (info.tunnel && LM.share) {
        LM.share.renderTunnelUI(info.tunnel);
      }
      syncDockQualityPill();
    } catch {
      syncDockQualityPill();
    }
  }

  async function loadLibrary(force = false, silent = true) {
    try {
      const data = await (await fetch(`/api/library${force ? '?force=1' : ''}`)).json();
      const serverTracks = data.tracks || [];
      state.allTracks = state.guestLocalTracks.length ? [...state.guestLocalTracks, ...serverTracks] : serverTracks;
      state.drives = data.drives || [];
      state.folders = data.folders || [];
      state.suggestedFolders = data.suggested_folders || [];
      state.archiveDir = data.archive_dir || '';
      state.playlists = data.playlists || [];
      state.smartPlaylists = data.smart_playlists || [];
      state.lastDrivesSig = state.drives.map((d) => `${d.drive}:${d.track_count}`).join('|');

      if (state.currentTrack) {
        const updated = state.allTracks.find((t) => t.id === state.currentTrack.id);
        if (updated) {
          state.currentTrack = updated;
          syncNowPlayingUI(updated);
        }
      }
      renderSidebarDynamic();
      renderView();
      syncOpenShowcaseAfterLibraryReload();
      if (!state.queue.length && LM.playbackPro && LM.playbackPro.restoreQueueIntoState) {
        LM.playbackPro.restoreQueueIntoState();
      }
      if (LM.settings && LM.settings.tryRestoreLastSession) {
        LM.settings.tryRestoreLastSession();
      }
      if (LM.prelude) LM.prelude.syncTrack();
      if (!silent) toast(`资料库已更新，共 ${state.allTracks.length} 首歌曲`);
    } catch {
      $('page-subtitle').textContent = '无法连接到本地音乐服务，请确认程序已启动';
      const area = $('content-area');
      if (area) {
        area.innerHTML = `
          <section class="onboard-wrap">
            <div class="onboard-hero">
              <div class="onboard-pill">服务未连接</div>
              <h2>本地音乐服务暂未运行</h2>
              <p>请双击文件夹里的 <strong>「双击启动音乐.bat」</strong> 启动后台服务，然后点击下方按钮重新连接。</p>
              <div class="onboard-actions" style="margin-top:14px;">
                <button class="am-btn-red" data-onboard="reconnect">🔄 重新连接服务</button>
              </div>
            </div>
          </section>
        `;
      }
    }
  }

  function renderSidebarDynamic() {
    $('cnt-all').textContent = state.allTracks.length;
    $('cnt-fav').textContent = state.allTracks.filter((t) => t.favorite).length;
    $('cnt-hires').textContent = state.allTracks.filter((t) => t.is_hires).length;
    $('cnt-archive').textContent = state.allTracks.filter((t) => t.source_type === 'archive').length;

    $('sidebar-folders').innerHTML = state.folders
      .map((f) => {
        const cnt = state.allTracks.filter((t) => t.source_type === 'folder' && t.source_id.toLowerCase() === f.path.toLowerCase()).length;
        const active = state.view === 'folder' && state.viewParam.toLowerCase() === f.path.toLowerCase();
        return `
          <button class="side-item ${active ? 'active' : ''}" data-view="folder" data-param="${esc(f.path)}">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>
            <span title="${esc(f.path)}">${esc(f.name)}</span><em>${cnt}</em>
          </button>
        `;
      })
      .join('');

    const usbDot = $('usb-live-dot');
    if (usbDot) usbDot.hidden = !state.drives.length;
    $('sidebar-usb').innerHTML = state.drives.length
      ? state.drives
          .map((d) => {
            const active = state.view === 'usb' && state.viewParam === d.drive;
            return `
              <button class="side-item ${active ? 'active' : ''}" data-view="usb" data-param="${esc(d.drive)}">
                <span class="usb-badge-dot"></span>
                <span title="${esc(d.display_name)} · 可用 ${d.free_gb}GB">${esc(d.display_name)}</span>
                <em>${d.track_count}</em>
              </button>
            `;
          })
          .join('')
      : '';

    const smartEl = $('sidebar-smart-playlists');
    if (smartEl) {
      const smarts = (state.smartPlaylists || []).filter((sp) => (sp.track_ids || []).length > 0);
      smartEl.innerHTML = smarts.length
        ? `<div class="side-sub-heading">智能歌单</div>` +
          smarts
            .map((sp) => {
              const active = state.view === 'smart' && state.viewParam === sp.id;
              return `
                <button class="side-item ${active ? 'active' : ''}" data-view="smart" data-param="${esc(sp.id)}" title="${esc(sp.name)}">
                  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3l1.6 4.4L18 9l-4.4 1.6L12 15l-1.6-4.4L6 9l4.4-1.6L12 3z"/></svg>
                  <span>${esc(sp.name)}</span><em>${(sp.track_ids || []).length}</em>
                </button>
              `;
            })
            .join('')
        : '';
    }

    $('sidebar-playlists').innerHTML = state.playlists.length
      ? state.playlists
          .map((pl) => {
            const active = state.view === 'playlist' && state.viewParam === pl.id;
            return `
              <button class="side-item ${active ? 'active' : ''}" data-view="playlist" data-param="${esc(pl.id)}">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 18V5l12-2v13"/><path d="M3 7h4M3 11h4M3 15h4"/></svg>
                <span>${esc(pl.name)}</span><em>${(pl.track_ids || []).length}</em>
              </button>
            `;
          })
          .join('')
      : `<div style="padding:4px 10px;font-size:11px;color:var(--text-3);">${esc(t('nav.noPlaylists', '暂无歌单'))}</div>`;

    document.querySelectorAll('.glass-sidebar .side-item').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.view === state.view && (btn.dataset.param || '') === state.viewParam);
    });
    if (LM.motion) requestAnimationFrame(() => LM.motion.syncSidebarNavIndicator());
  }

  // ---------- 视图渲染 ----------
  function filterBySearch(list) {
    const q = state.search.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (t) =>
        (t.title || '').toLowerCase().includes(q) ||
        (t.orig_title || '').toLowerCase().includes(q) ||
        (t.artist || '').toLowerCase().includes(q) ||
        (t.album || '').toLowerCase().includes(q)
    );
  }

  function isShelfActive() {
    return !state.search.trim() && state.shelfMode === 'shelf' && state.view === 'recent';
  }

  function applyTrackSort(list, isPlaylist = false) {
    const sortBy = isPlaylist ? state.playlistTempSortBy : state.sortBy;
    const sortDir = isPlaylist ? state.playlistTempSortDir : state.sortDir;
    if (!sortBy || sortBy === 'default') return list;
    const dir = sortDir === 'asc' ? 1 : -1;
    const collator = new Intl.Collator(document.documentElement.lang || 'zh-CN', { numeric: true, sensitivity: 'base' });
    return list.slice().sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'added') {
        cmp = (Number(a.added_at || 0) - Number(b.added_at || 0));
      } else if (sortBy === 'title') {
        cmp = collator.compare(a.title || '', b.title || '');
      } else if (sortBy === 'artist') {
        cmp = collator.compare(a.artist || '', b.artist || '') || collator.compare(a.title || '', b.title || '');
      } else if (sortBy === 'album') {
        cmp = collator.compare(a.album || '', b.album || '') || collator.compare(a.title || '', b.title || '');
      } else if (sortBy === 'duration') {
        cmp = (Number(a.duration || 0) - Number(b.duration || 0));
      } else if (sortBy === 'quality') {
        const qa = Number(a.quality_rank || (a.is_hires ? 3000000 : a.is_lossless ? 2000000 : 1000000));
        const qb = Number(b.quality_rank || (b.is_hires ? 3000000 : b.is_lossless ? 2000000 : 1000000));
        cmp = qa - qb;
      }
      if (cmp === 0) cmp = collator.compare(a.title || '', b.title || '');
      return cmp * dir;
    });
  }

  function syncSortToolbarUI(showToolbar, isPlaylist) {
    const bar = $('list-toolbar');
    if (!bar) return;
    bar.hidden = !showToolbar;
    if (!showToolbar) return;
    const sortBy = isPlaylist ? state.playlistTempSortBy : state.sortBy;
    const sortDir = isPlaylist ? state.playlistTempSortDir : state.sortDir;
    const sel = $('sort-by-select');
    if (sel) sel.value = sortBy;
    const dirBtn = $('btn-sort-dir');
    const dirTxt = $('sort-dir-text');
    if (dirBtn) {
      dirBtn.disabled = sortBy === 'default';
      dirBtn.style.opacity = sortBy === 'default' ? '0.45' : '';
      const svg = dirBtn.querySelector('svg');
      if (svg) svg.style.transform = sortDir === 'asc' ? 'rotate(180deg)' : '';
    }
    if (dirTxt) {
      dirTxt.textContent = sortDir === 'asc'
        ? (LM.t ? LM.t('sort.asc', '升序') : '升序')
        : (LM.t ? LM.t('sort.desc', '降序') : '降序');
    }
    const plBadge = $('sort-pl-temp-badge');
    if (plBadge) plBadge.hidden = !(isPlaylist && sortBy !== 'default');
  }

  function renderView() {
    collection.reset();
    if (state.virtualTableCleanup) {
      state.virtualTableCleanup();
      state.virtualTableCleanup = null;
    }
    const area = $('content-area');
    const kicker = $('page-kicker');
    const titleEl = $('page-title');
    const subEl = $('page-subtitle');
    kicker.hidden = true;
    $('btn-usb-sync-top').hidden = !state.drives.length;
    setHidden('btn-pl-rename', state.view !== 'playlist');
    setHidden('btn-pl-delete', state.view !== 'playlist');

    if (['artists', 'albums', 'artistDetail', 'albumDetail'].includes(state.view)) {
      state.view = 'recent';
      state.viewParam = '';
    }

    let list = state.allTracks.slice();
    let heading = '唱片架';
    let renderMode = 'artistGrid';
    const forceEmptyDemo = new URLSearchParams(location.search).get('demo') === '1';
    const isEmptyWelcome = !state.search.trim() && state.view === 'recent' && (list.length === 0 || forceEmptyDemo);
    const supportsShelf = !state.search.trim() && state.view === 'recent';
    const inGallery = supportsShelf && (state.shelfMode === 'shelf' || isEmptyWelcome);

    const mainEl = $('am-main');
    if (mainEl) mainEl.classList.toggle('is-gallery-mode', inGallery);
    const gTop = $('gallery-topbar');
    if (gTop) gTop.hidden = !inGallery;
    const pHead = $('page-header');
    if (pHead) pHead.hidden = inGallery;

    const seg = $('shelf-mode-seg');
    if (seg) {
      seg.hidden = !(supportsShelf && list.length > 0);
      seg.querySelectorAll('[data-shelf-mode]').forEach((b) => {
        b.classList.toggle('active', b.dataset.shelfMode === state.shelfMode);
      });
    }
    const gSeg = $('gallery-mode-seg');
    if (gSeg) {
      gSeg.hidden = isEmptyWelcome;
      gSeg.querySelectorAll('[data-shelf-mode]').forEach((b) => {
        b.classList.toggle('active', b.dataset.shelfMode === state.shelfMode);
      });
    }

    if (state.search.trim()) {
      list = filterBySearch(list);
      heading = t('page.searchResults', `“${state.search.trim()}”的搜索结果`, { q: state.search.trim() });
      renderMode = 'table';
    } else if (state.view === 'recent') {
      heading = t('nav.shelf', '唱片架');
      renderMode = isEmptyWelcome ? 'welcomeShelf' : (state.shelfMode === 'shelf' ? 'shelf' : 'artistGrid');
    } else if (state.view === 'songs') {
      heading = t('nav.songs', '所有歌曲');
      renderMode = 'table';
    } else if (state.view === 'favorites') {
      heading = t('nav.favorites', '已收藏');
      list = list.filter((t) => t.favorite);
      renderMode = 'table';
    } else if (state.view === 'hires') {
      heading = t('nav.hiresFull', 'Hi-Res 无损');
      kicker.textContent = t('nav.hiresKicker', '24 bit 高解析无损专区');
      kicker.hidden = false;
      list = list.filter((t) => t.is_hires);
      renderMode = 'table';
    } else if (state.view === 'archive') {
      heading = t('nav.archive', '我的音乐库');
      list = list.filter((t) => t.source_type === 'archive');
      renderMode = 'grid';
    } else if (state.view === 'folder') {
      const f = state.folders.find((x) => x.path.toLowerCase() === state.viewParam.toLowerCase());
      heading = f ? f.name : t('src.folder', '电脑文件夹');
      kicker.textContent = f ? f.path : '';
      kicker.hidden = !f;
      list = list.filter((t) => t.source_type === 'folder' && t.source_id.toLowerCase() === state.viewParam.toLowerCase());
      renderMode = 'table';
    } else if (state.view === 'usb') {
      const d = state.drives.find((x) => x.drive === state.viewParam);
      heading = d ? d.display_name : `${t('src.usb', '外接设备')} ${state.viewParam}`;
      kicker.textContent = d ? `${t('src.usb', '外接 U 盘')} · ${d.free_gb} GB / ${d.total_gb} GB` : t('src.usb', '外接 U 盘');
      kicker.hidden = false;
      list = list.filter((t) => t.source_type === 'usb' && t.source_id === state.viewParam);
      renderMode = 'table';
    } else if (state.view === 'smart') {
      const sp = (state.smartPlaylists || []).find((x) => x.id === state.viewParam);
      heading = sp ? sp.name : '智能歌单';
      kicker.textContent = '自动整理 · 基于本地曲库与收听记录';
      kicker.hidden = false;
      const idMap = new Map(state.allTracks.map((t) => [t.id, t]));
      list = sp ? (sp.track_ids || []).map((id) => idMap.get(id)).filter(Boolean) : [];
      renderMode = 'table';
    } else if (state.view === 'playlist') {
      const pl = state.playlists.find((x) => x.id === state.viewParam);
      heading = pl ? pl.name : t('nav.playlists', '播放列表');
      kicker.textContent = t('page.customPlaylist', '自定义播放列表');
      kicker.hidden = false;
      const idMap = new Map(state.allTracks.map((t) => [t.id, t]));
      list = pl ? (pl.track_ids || []).map((id) => idMap.get(id)).filter(Boolean) : [];
      renderMode = 'table';
    }

    const isPlaylistView = !state.search.trim() && state.view === 'playlist';
    const supportsSort = (renderMode === 'table' || renderMode === 'grid') && list.length > 0;
    if (supportsSort) {
      list = applyTrackSort(list, isPlaylistView);
    }
    syncSortToolbarUI(supportsSort, isPlaylistView);

    state.currentList = list;
    titleEl.textContent = heading;
    const totalMins = Math.round(list.reduce((a, x) => a + (x.duration || 0), 0) / 60);
    const songsText = tp('common.songOne', 'common.songOther', list.length);
    const subSummary = t('common.tracksSub', `${list.length} 首歌曲 · 约 ${totalMins} 分钟`, { n: list.length, m: totalMins, songs: songsText });

    const displayList = isEmptyWelcome && document.body.dataset.lmDevice === 'desktop' ? [] : list;
    if (collection.render(area, displayList, heading, supportsShelf)) {
      subEl.textContent = subSummary;
      if (LM.selection) LM.selection.onScopeChanged(false);
      return;
    }
    if (renderMode === 'welcomeShelf') {
      subEl.textContent = t('page.welcomeSub', '欢迎使用 LiquidMusic');
      renderVinylShelf(area, [], true);
      if (LM.selection) LM.selection.onScopeChanged(true);
      return;
    }

    if (!list.length) {
      subEl.textContent = subSummary;
      area.innerHTML = `<div class="empty-box">${esc(t('page.emptyView', '当前视图暂无歌曲。可直接将本地音频拖进此窗口、点左上角「全盘扫描」或「搜索识曲」。'))}</div>`;
      if (LM.selection) LM.selection.onScopeChanged(false);
      return;
    }
    if (renderMode === 'shelf') {
      subEl.textContent = subSummary;
      renderVinylShelf(area, list, false);
    } else if (renderMode === 'artistGrid') {
      const records = buildVinylRecords(list);
      state.shelfRecords = records;
      subEl.textContent = t('common.artistGridSub', `${records.length} 位艺人磁带卡 · 共 ${list.length} 首歌曲 · 约 ${totalMins} 分钟`, { r: records.length, n: list.length, m: totalMins, songs: songsText });
      renderArtistGrid(area, records);
    } else if (renderMode === 'grid') {
      subEl.textContent = subSummary;
      renderGrid(area, list);
    } else {
      subEl.textContent = subSummary;
      renderTable(area, list);
    }
    if (LM.selection) LM.selection.onScopeChanged(false);
  }

  // ---------- 无限循环斜向 3D 透明琉璃方盒长廊 + 同作者/高相似度智能自动归并 ----------
  function cleanRecordTitle(raw) {
    let s = String(raw || '未命名').trim();
    s = s.replace(/^\d{4}-\d{2}-\d{2}[_\-\s]+/, '');
    s = s.replace(/^【[^】]{1,12}】\s*/, '');
    return s.trim() || '未命名';
  }

  function wrapIdx(index, len) {
    if (!len) return 0;
    return ((index % len) + len) % len;
  }

  // 高频繁体 → 简体映射（确保繁简差异的同名艺人自动合并到同一张磁带卡）
  const TRAD_TO_SIMP = {
    傑: '杰', 倫: '伦', 鄧: '邓', 陳: '陈', 張: '张', 學: '学', 孫: '孙', 蘇: '苏',
    壞: '坏', 鐵: '铁', 樂: '乐', 隊: '队', 華: '华', 靚: '靓', 穎: '颖', 謙: '谦',
    許: '许', 楊: '杨', 蕭: '萧', 榮: '荣', 單: '单', 純: '纯', 黃: '黄', 雲: '云',
    劉: '刘', 寧: '宁', 瀧: '泷', 東: '东', 沒: '没', 派: '派', 對: '对', 鳳: '凤',
    凰: '凰', 傳: '传', 鳥: '鸟', 飛: '飞', 魚: '鱼', 戰: '战', 國: '国', 語: '语',
    廣: '广', 夢: '梦', 聲: '声', 聽: '听', 歌: '歌', 團: '团', 館: '馆', 頻: '频',
    藝: '艺', 師: '师', 員: '员', 風: '风', 龍: '龙', 兒: '儿', 島: '岛', 嶼: '屿',
    萬: '万', 歲: '岁', 藍: '蓝', 紅: '红', 銀: '银', 鐘: '钟', 鈴: '铃', 澤: '泽',
    濱: '滨', 崎: '崎', 倉: '仓', 櫻: '樱', 葉: '叶', 鈴: '铃', 陽: '阳', 陰: '阴',
    齊: '齐', 趙: '赵', 鄭: '郑', 韓: '韩', 謝: '谢', 羅: '罗', 盧: '卢', 陸: '陆',
    賴: '赖', 鍾: '钟', 蔡: '蔡', 韋: '韦', 莊: '庄', 嚴: '严', 溫: '温', 湯: '汤',
    範: '范', 葉: '叶', 蔣: '蒋', 譚: '谭', 歐: '欧', 關: '关', 馬: '马', 馮: '冯',
    吳: '吴', 許: '许', 鄧: '邓', 顏: '颜', 龔: '龚', 喬: '乔', 凱: '凯', 銘: '铭',
    軒: '轩', 宇: '宇', 澤: '泽', 駿: '骏', 鴻: '鸿', 達: '达', 遠: '远', 歡: '欢',
    靜: '静', 潔: '洁', 瑩: '莹', 藝: '艺', 麗: '丽', 韻: '韵', 曉: '晓', 詩: '诗',
    畫: '画', 書: '书', 詞: '词', 輯: '辑', 錄: '录', 響: '响', 獨: '独', 雙: '双',
  };

  function toSimpleCn(str) {
    let out = '';
    for (let i = 0; i < str.length; i++) {
      const ch = str[i];
      out += TRAD_TO_SIMP[ch] || ch;
    }
    return out;
  }

  // 知名艺人中英文 / 艺名 / 缩写等价组（归一化后双向互通）
  const ARTIST_ALIAS_GROUPS = [
    ['周深', 'zhoushen', 'charliezhou', '卡布叻周深'],
    ['苏星婕', 'xingjiesu', 'suxingjie'],
    ['南征北战', 'nzbz', '南征北战nzbz'],
    ['崩坏星穹铁道', 'honkaistarrail', 'starrail'],
    ['崩坏3', '崩坏三', 'honkaiimpact3rd', 'honkaiimpact3'],
    ['原神', 'genshinimpact', 'genshin'],
    ['hoyomix', '米哈游音乐'],
    ['周杰伦', 'jaychou'],
    ['林俊杰', 'jjlin'],
    ['邓紫棋', 'gem', 'gem邓紫棋'],
    ['陈奕迅', 'easonchan', 'eason'],
    ['薛之谦', 'jokerxue'],
    ['王菲', 'fayewong'],
    ['张学友', 'jackycheung'],
    ['张杰', 'jasonzhang'],
    ['张靓颖', 'janezhang'],
    ['华晨宇', 'huachenyu'],
    ['李荣浩', 'ronghaoli'],
    ['毛不易', 'maobuyi'],
    ['汪苏泷', 'silencewang'],
    ['许嵩', 'vae'],
    ['单依纯', 'shanyichun'],
    ['黄霄云', 'huangxiaoyun'],
    ['张碧晨', 'diamondzhang'],
    ['陶喆', 'davidtao'],
    ['王力宏', 'leehomwang'],
    ['孙燕姿', 'stefaniesun'],
    ['蔡依林', 'jolintsai'],
    ['五月天', 'mayday'],
    ['凤凰传奇', 'phoenixlegend'],
    ['告五人', 'accusefive'],
    ['青鸟飞鱼', 'bluebirdflyingfish'],
    ['米津玄师', 'kenshiyonezu'],
    ['宇多田光', 'hikaruutada'],
    ['久石让', 'joehisaishi'],
    ['taylorswift', '泰勒斯威夫特', '霉霉'],
    ['adele', '阿黛尔'],
    ['edsheeran', '黄老板'],
    ['justinbieber', '比伯'],
    ['billieeilish', '碧梨'],
    ['lanadelrey', '打雷姐'],
    ['coldplay', '酷玩', '酷玩乐队'],
    ['imaginedragons', '梦龙', '梦龙乐队'],
    ['alanwalker', '艾伦沃克'],
    ['maroon5', '魔力红'],
    ['linkinpark', '林肯公园'],
    ['michaeljackson', '迈克尔杰克逊'],
    ['brunomars', '火星哥'],
    ['theweeknd', '盆栽哥'],
    ['charlieputh', '断眉'],
    ['onerepublic', '共和时代'],
    ['avicii', '艾维奇'],
    ['davidkushner', '大卫库什纳'],
  ];

  const UNKNOWN_ARTIST_SET = new Set([
    '', '未知', '未知艺人', '未知作者', '未知歌手', 'unknown', 'unknownartist',
    'various', 'variousartists', '群星', 'va', 'none', 'null', '无',
  ]);

  const GENERIC_ARTIST_WORDS = new Set([
    '音乐', '官方', '乐队', '组合', '工作室', '频道', '唱片', '原声', '翻唱', '纯音乐',
    'music', 'official', 'studio', 'band', 'channel', 'records', 'sound', 'audio', 'ost', 'vevo', 'topic',
  ]);

  function normalizeArtistCore(raw) {
    let s = toSimpleCn(String(raw || '').normalize('NFKC').toLowerCase()).trim();
    // 去掉括号及其内部修饰（括号内别名会在外部单独提取）
    s = s.replace(/[\(\[（【][^)\]）】]{1,40}[\)\]）】]/g, ' ');
    // 去掉常见官方/频道后缀（仅在保留主体足够长时）
    const stripped = s
      .replace(/(?:official|vevo|topic|music|studio|channel|records|sound|audio|ost|官方频道|官方音乐|官方|音乐工作室|工作室|频道|唱片|原声带|原声|乐团|乐队|组合)$/gi, '')
      .trim();
    const compact = (x) => x.replace(/[\s\-_·•・:：,，.。'"`~!@#$%^&*+=|\\/?<>《》「」『』\[\]()（）【】]+/g, '');
    const cFull = compact(s);
    const cStrip = compact(stripped);
    if (cStrip.length >= 2 && !GENERIC_ARTIST_WORDS.has(cStrip)) return cStrip;
    return cFull;
  }

  const ARTIST_ALIAS_MAP = (() => {
    const map = new Map();
    ARTIST_ALIAS_GROUPS.forEach((grp, idx) => {
      const canonicalId = `alias#${idx}`;
      grp.forEach((name) => {
        const k = normalizeArtistCore(name);
        if (k) map.set(k, canonicalId);
      });
    });
    return map;
  })();

  function hasChinese(str) {
    return /[\u4e00-\u9fff]/.test(str);
  }

  function extractArtistProfile(rawArtist) {
    const raw = String(rawArtist || '').trim();
    const cleanedDisplay = raw.replace(/\s+/g, ' ').trim();
    const coreFull = normalizeArtistCore(raw);
    const isUnknown = !coreFull || UNKNOWN_ARTIST_SET.has(coreFull);

    // 提取括号里的潜在中英文别名（如 "周深 (Zhou Shen)" -> ["周深", "Zhou Shen"]）
    const bracketAliases = [];
    const bracketRe = /[\(\[（【]([^)\]）】]{2,36})[\)\]）】]/g;
    let m;
    while ((m = bracketRe.exec(raw)) !== null) {
      const inner = m[1].trim();
      const ic = normalizeArtistCore(inner);
      if (ic.length >= 2 && !GENERIC_ARTIST_WORDS.has(ic) && !UNKNOWN_ARTIST_SET.has(ic)) {
        bracketAliases.push(ic);
      }
    }

    // 拆分合作/合唱多位作者（保留原始顺序，第 1 位为主艺人）
    const noBracket = raw.replace(/[\(\[（【][^)\]）】]{1,40}[\)\]）】]/g, ' ');
    const rawParts = noBracket
      .split(/\s*(?:&|\/|、|,|，|\+|×|feat\.?|ft\.?|featuring|with|vs\.?|\s+x\s+)\s*/i)
      .map((p) => p.trim())
      .filter(Boolean);

    const partCores = [];
    const partDisplays = [];
    for (const p of rawParts) {
      const pc = normalizeArtistCore(p);
      if (pc && !UNKNOWN_ARTIST_SET.has(pc) && !partCores.includes(pc)) {
        partCores.push(pc);
        partDisplays.push(p);
      }
    }
    if (!partCores.length && coreFull && !isUnknown) {
      partCores.push(coreFull);
      partDisplays.push(cleanedDisplay);
    }

    const primaryCore = partCores[0] || coreFull;
    // 单人曲的括号内容属于主艺人自身别名；合唱曲的其余人作为合作参与者
    const selfCores = partCores.length <= 1
      ? Array.from(new Set([primaryCore, ...bracketAliases].filter(Boolean)))
      : [primaryCore].filter(Boolean);
    const collabCores = partCores.slice(1);
    const tokenCores = Array.from(new Set([...partCores, ...bracketAliases]));

    const primaryAliasIds = new Set();
    for (const sc of selfCores) {
      const aid = ARTIST_ALIAS_MAP.get(sc);
      if (aid) primaryAliasIds.add(aid);
    }
    const fullAid = ARTIST_ALIAS_MAP.get(coreFull);
    if (fullAid) primaryAliasIds.add(fullAid);

    const collabAliasIds = new Set();
    for (const cc of collabCores) {
      const aid = ARTIST_ALIAS_MAP.get(cc);
      if (aid) collabAliasIds.add(aid);
    }

    return {
      raw: cleanedDisplay,
      coreFull,
      primaryCore,
      primaryDisplay: partDisplays[0] || cleanedDisplay,
      isCollab: partCores.length > 1,
      partCores,
      selfCores,
      collabCores,
      tokenCores,
      primaryAliasIds,
      collabAliasIds,
      isUnknown,
    };
  }

  function diceSimilarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    if (a.length < 2 || b.length < 2) return 0;
    const bigramsA = new Map();
    for (let i = 0; i < a.length - 1; i++) {
      const bg = a.slice(i, i + 2);
      bigramsA.set(bg, (bigramsA.get(bg) || 0) + 1);
    }
    let inter = 0;
    for (let i = 0; i < b.length - 1; i++) {
      const bg = b.slice(i, i + 2);
      const cnt = bigramsA.get(bg) || 0;
      if (cnt > 0) {
        inter++;
        bigramsA.set(bg, cnt - 1);
      }
    }
    return (2 * inter) / (a.length + b.length - 2);
  }

  function levenshteinSimilarity(a, b) {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const m = a.length;
    const n = b.length;
    if (Math.abs(m - n) > Math.max(m, n) * 0.45) return 0;
    const dp = new Array(n + 1);
    for (let j = 0; j <= n; j++) dp[j] = j;
    for (let i = 1; i <= m; i++) {
      let prev = dp[0];
      dp[0] = i;
      for (let j = 1; j <= n; j++) {
        const tmp = dp[j];
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        dp[j] = Math.min(dp[j] + 1, dp[j - 1] + 1, prev + cost);
        prev = tmp;
      }
    }
    return 1 - dp[n] / Math.max(m, n);
  }

  function longestCommonSubstringLen(a, b) {
    if (!a || !b) return 0;
    let best = 0;
    const prev = new Array(b.length + 1).fill(0);
    for (let i = 1; i <= a.length; i++) {
      let diag = 0;
      for (let j = 1; j <= b.length; j++) {
        const saved = prev[j];
        if (a[i - 1] === b[j - 1]) {
          prev[j] = diag + 1;
          if (prev[j] > best) best = prev[j];
        } else {
          prev[j] = 0;
        }
        diag = saved;
      }
    }
    return best;
  }

  // 判断两个规范化核心艺人名是否高度相似或名字重合（避免短词误并）
  function isSimilarArtistToken(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    if (GENERIC_ARTIST_WORDS.has(a) || GENERIC_ARTIST_WORDS.has(b)) return false;

    const aidA = ARTIST_ALIAS_MAP.get(a);
    const aidB = ARTIST_ALIAS_MAP.get(b);
    if (aidA && aidA === aidB) return true;

    const shorter = a.length <= b.length ? a : b;
    const longer = a.length <= b.length ? b : a;
    const bothCn = hasChinese(shorter) && hasChinese(longer);

    // 1. 包含重合（如 "崩坏星穹铁道" ⊂ "崩坏星穹铁道音乐" / "周深" ⊂ "卡布叻周深" / "hoyomix" ⊂ "hoyomixmusic"）
    if (longer.includes(shorter)) {
      if (bothCn && shorter.length >= 2 && shorter.length / longer.length >= 0.4) return true;
      if (!bothCn && shorter.length >= 4 && shorter.length / longer.length >= 0.55) return true;
    }

    // 2. 连续重合子串（如 "崩坏星穹铁道" 与 "星穹铁道官方" 重合 "星穹铁道" 4 字）
    const lcs = longestCommonSubstringLen(a, b);
    if (bothCn && lcs >= 3 && lcs / shorter.length >= 0.65) return true;
    if (!bothCn && lcs >= 6 && lcs / shorter.length >= 0.72) return true;

    // 3. 拼写高度相似（Dice 系数 + 编辑距离相似度，处理错别字/轻微变体）
    if (shorter.length >= 3) {
      const dice = diceSimilarity(a, b);
      if (dice >= 0.74) return true;
      if (shorter.length >= 4 && levenshteinSimilarity(a, b) >= 0.8) return true;
    }
    return false;
  }

  // 计算一首歌（profile）与一个现有艺人簇（cluster）的归并亲和分
  function artistClusterMatchScore(prof, cluster) {
    if (prof.isUnknown || cluster.isUnknown) return 0;

    // 1. 主艺人别名等价组直接命中（例如 "周深" ↔ "Zhou Shen"，"苏星婕" ↔ "Xingjie Su"）
    for (const aid of prof.primaryAliasIds) {
      if (cluster.primaryAliasIds.has(aid)) return 100;
    }

    // 2. 主艺人或自身括号别名完全一致
    for (const sc of prof.selfCores) {
      if (cluster.primaryCores.has(sc)) return 96;
    }

    // 3. 主艺人之间高相似度 / 名字重合
    for (const sc of prof.selfCores) {
      for (const cPrimary of cluster.primaryCores) {
        if (isSimilarArtistToken(sc, cPrimary)) return 88;
      }
    }

    // 4. 合唱曲的搭档命中已有独唱主艺人锚点（防止合唱反向把两个独立艺人粘在一起）
    if (prof.isCollab) {
      for (const aid of prof.collabAliasIds) {
        if (cluster.primaryAliasIds.has(aid)) return 82;
      }
      for (const cc of prof.collabCores) {
        if (cluster.primaryCores.has(cc)) return 80;
        for (const cPrimary of cluster.primaryCores) {
          if (isSimilarArtistToken(cc, cPrimary)) return 74;
        }
      }
    }
    return 0;
  }

  function pickClusterDisplayName(cluster) {
    if (cluster.isUnknown) {
      return cleanRecordTitle(cluster.tracks[0] ? cluster.tracks[0].title : '未命名单曲');
    }
    // 如果簇内所有歌曲原始署名完全一致，直接保留原署名（如仅有一首 "Xingjie Su & 王忻辰"）
    const uniqueRaw = Array.from(new Set(cluster.profiles.map((p) => p.raw).filter(Boolean)));
    if (uniqueRaw.length === 1) return uniqueRaw[0];

    // 收集候选主艺人显示名及其频次（独唱名权重更高）
    const freq = new Map();
    for (const item of cluster.profiles) {
      const cand = !item.isCollab ? item.raw : item.primaryDisplay;
      if (cand) freq.set(cand, (freq.get(cand) || 0) + (item.isCollab ? 1 : 3));
    }
    const candidates = Array.from(freq.entries());
    candidates.sort((a, b) => {
      const [nameA, cntA] = a;
      const [nameB, cntB] = b;
      const cnA = hasChinese(nameA) ? 1 : 0;
      const cnB = hasChinese(nameB) ? 1 : 0;
      if (cnA !== cnB) return cnB - cnA;
      if (cntA !== cntB) return cntB - cntA;
      return nameA.length - nameB.length;
    });
    return (candidates[0] && candidates[0][0]) || uniqueRaw[0] || '未知艺人';
  }

  function buildVinylRecords(tracks) {
    // 准备带原始索引的条目：独唱优先建锚点，合唱随后归并，杜绝合唱传递污染
    const entries = tracks.map((t, origIdx) => ({
      track: t,
      origIdx,
      prof: extractArtistProfile(t.artist),
    }));
    const ordered = [
      ...entries.filter((e) => !e.prof.isUnknown && !e.prof.isCollab),
      ...entries.filter((e) => !e.prof.isUnknown && e.prof.isCollab),
      ...entries.filter((e) => e.prof.isUnknown),
    ];

    const clusters = [];

    for (const entry of ordered) {
      const { track: t, origIdx, prof } = entry;

      // 无有效艺人标签的散歌：独立保留为单曲卡，不误混为一锅
      if (prof.isUnknown) {
        clusters.push({
          key: `single:${t.id}`,
          isUnknown: true,
          firstIdx: origIdx,
          entries: [entry],
          tracks: [t],
          profiles: [prof],
          primaryCores: new Set(),
          primaryAliasIds: new Set(),
          coverTrack: t.has_cover ? t : null,
          isHires: !!t.is_hires,
          quality: t.quality || 'Lossless',
        });
        continue;
      }

      let bestCluster = null;
      let bestScore = 0;
      for (const cl of clusters) {
        const sc = artistClusterMatchScore(prof, cl);
        if (sc > bestScore) {
          bestScore = sc;
          bestCluster = cl;
        }
      }

      if (bestCluster) {
        bestCluster.entries.push(entry);
        bestCluster.firstIdx = Math.min(bestCluster.firstIdx, origIdx);
        // 仅当是同主艺人加入时补充主艺人核心（避免合唱搭档污染簇主核心）
        if (!prof.isCollab || bestScore >= 88) {
          prof.selfCores.forEach((c) => bestCluster.primaryCores.add(c));
          prof.primaryAliasIds.forEach((a) => bestCluster.primaryAliasIds.add(a));
        }
        if (t.is_hires) {
          bestCluster.isHires = true;
          bestCluster.quality = t.quality || bestCluster.quality;
        }
      } else {
        clusters.push({
          key: `artist:${prof.primaryCore || prof.coreFull || t.id}`,
          isUnknown: false,
          firstIdx: origIdx,
          entries: [entry],
          tracks: [],
          profiles: [],
          primaryCores: new Set(prof.selfCores),
          primaryAliasIds: new Set(prof.primaryAliasIds),
          coverTrack: null,
          isHires: !!t.is_hires,
          quality: t.quality || 'Lossless',
        });
      }
    }

    // 恢复用户曲库的原始最新排序（簇按最新一首歌排前，簇内歌曲也按曲库原序排列）
    clusters.sort((a, b) => a.firstIdx - b.firstIdx);

    return clusters.map((cl, i) => {
      cl.entries.sort((a, b) => a.origIdx - b.origIdx);
      cl.tracks = cl.entries.map((e) => e.track);
      cl.profiles = cl.entries.map((e) => e.prof);
      cl.coverTrack = cl.tracks.find((x) => x.has_cover) || cl.tracks[0];
      const displayName = pickClusterDisplayName(cl);
      const rawAliases = Array.from(new Set(cl.profiles.map((p) => p.raw).filter(Boolean)));
      const subText = cl.isUnknown
        ? '未知艺人'
        : cl.tracks.length > 1
          ? (rawAliases.length > 1
              ? `已自动归并 ${rawAliases.slice(0, 3).join(' · ')}${rawAliases.length > 3 ? ' 等' : ''}`
              : `艺人合集 · ${cl.tracks.length} 首作品`)
          : cleanRecordTitle(cl.tracks[0].title);

      return {
        key: cl.key,
        title: displayName,
        artist: subText,
        rawAliases,
        tracks: cl.tracks,
        coverTrack: cl.coverTrack,
        isHires: cl.isHires,
        quality: cl.quality || 'Lossless',
        palette: artPalette(displayName),
        isSingle: cl.tracks.length === 1,
        isUnknownArtist: cl.isUnknown,
        indexLabel: String(i + 1).padStart(2, '0'),
      };
    });
  }

  function recordArtMarkup(rec) {
    if (rec.welcomeAction === 'scan-all') {
      return `
        <div class="welcome-art">
          <div class="welcome-art-glow"></div>
          <div class="welcome-art-top"><span>WELCOME · 01</span><span>LOCAL</span></div>
          <div class="welcome-art-center">
            <div class="welcome-disc-outline">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 5v14M5 12h14"/></svg>
            </div>
          </div>
          <div class="welcome-art-foot">
            <div class="welcome-art-title">${esc(t('welcome.card1Title', '唤醒本地曲库'))}</div>
            <div class="welcome-art-sub">${esc(t('welcome.card1Sub', '轻点一键全盘找歌 · 或拖入音频装盒'))}</div>
          </div>
        </div>
      `;
    }
    if (rec.welcomeAction === 'extract') {
      return `
        <div class="welcome-art">
          <div class="welcome-art-glow"></div>
          <div class="welcome-art-top"><span>WELCOME · 02</span><span>FETCH</span></div>
          <div class="welcome-art-center">
            <div class="welcome-disc-outline">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 8V6a2 2 0 012-2h2M20 8V6a2 2 0 00-2-2h-2M4 16v2a2 2 0 002 2h2M20 16v2a2 2 0 01-2 2h-2"/><circle cx="12" cy="12" r="3.4"/></svg>
            </div>
          </div>
          <div class="welcome-art-foot">
            <div class="welcome-art-title">${esc(t('welcome.card2Title', '搜歌 · 贴截图抓歌'))}</div>
            <div class="welcome-art-sub">${esc(t('welcome.card2Sub', '打歌名、歌词或 Ctrl+V 贴图无损入库'))}</div>
          </div>
        </div>
      `;
    }
    if (rec.welcomeAction === 'demo') {
      return `
        <div class="welcome-art welcome-demo">
          <div class="welcome-art-glow"></div>
          <div class="welcome-art-top"><span>WELCOME · 03</span><span>DEMO</span></div>
          <div class="welcome-art-center">
            <div class="welcome-disc-outline">
              <svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 001.52.85l11.02-6.86a1 1 0 000-1.7L9.52 4.29A1 1 0 008 5.14z"/></svg>
            </div>
          </div>
          <div class="welcome-art-foot">
            <div class="welcome-art-title">${esc(t('welcome.card3Title', '冰晶琉璃 · 开箱试音'))}</div>
            <div class="welcome-art-sub">${esc(t('welcome.card3Sub', '长按试听 · 轻点体验旋转光盘与同步歌词'))}</div>
          </div>
        </div>
      `;
    }
    const trackForCover = rec.coverTrack || (rec.tracks && rec.tracks[0]) || { id: rec.key, title: rec.title, artist: rec.artist };
    const src = resolveTrackCoverUrl(trackForCover);
    return `<img class="lm-cover-clean" src="${src}" alt="${esc(rec.title)}" draggable="false" onerror="if(!this.dataset.fb){this.dataset.fb='1';this.src='${BRAND_DEFAULT_COVERS.liquid}';}" />`;
  }

  // Match the preview's parallel projection. Keep the artwork separate from the lid
  // so the insert, spindle and reflected edges stay visible at oblique angles.
  function crystalCaseMarkup(rec) {
    const art = rec ? recordArtMarkup(rec) : '';
    return `
      <div class="crystal-case">
        <i class="j-back"></i>
        <i class="j-edge j-left"></i><i class="j-edge j-right"></i>
        <i class="j-edge j-top"></i><i class="j-edge j-bottom"></i>
        <div class="crystal-art">${art}</div>
        <div class="j-cover">
          <i class="j-spine"></i>
          <i class="j-clip"></i><i class="j-clip"></i><i class="j-clip"></i><i class="j-clip"></i>
        </div>
        <div class="j-reflection" aria-hidden="true">
          <div class="j-refl-frame">
            <div class="j-refl-art">${art}</div>
            <i class="j-refl-spine"></i>
            <i class="j-refl-rim"></i>
          </div>
        </div>
      </div>`;
  }

  function smoothstep(t) {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
  }

  function updateShelfCaption(realIdx) {
    const rec = state.shelfRecords[realIdx];
    if (!rec) return;
    if (state.shelfLastCaptionIdx === realIdx) return;
    state.shelfLastCaptionIdx = realIdx;

    const total = String(state.shelfRecords.length).padStart(2, '0');
    const titleEl = $('crystal-cap-title');
    const artistEl = $('crystal-cap-artist');
    const indexEl = $('crystal-cap-index');

    let rowTitle = rec.title;
    let rowArtist = rec.artist;
    if (!rec.welcomeAction && rec.tracks && rec.tracks.length === 1) {
      const only = rec.tracks[0];
      rowTitle = only.title || rec.title;
      rowArtist = only.artist || t('common.unknownArtist', '未知歌手');
    } else if (!rec.welcomeAction && rec.tracks && rec.tracks.length > 1) {
      rowTitle = rec.coverTrack ? (rec.coverTrack.title || rec.title) : rec.title;
      rowArtist = `${rec.title} · ${rec.tracks.length} ${t('common.songsUnit', '首')}`;
    }

    if (titleEl) {
      titleEl.textContent = rowTitle;
      titleEl.title = rowTitle;
    }
    if (artistEl) {
      artistEl.textContent = rowArtist;
      artistEl.title = rowArtist;
    }
    if (indexEl) {
      indexEl.textContent = `${rec.indexLabel} / ${total}`;
    }
    const amb = $('vinyl-ambient');
    if (amb) {
      const [c1, c2] = rec.palette;
      const isDark = state.theme === 'dark';
      amb.style.background = isDark
        ? `radial-gradient(ellipse 56% 52% at 50% 40%, ${c1}38 0%, ${c2}1c 42%, transparent 74%)`
        : `radial-gradient(ellipse 58% 48% at 50% 42%, ${c1}14 0%, ${c2}0a 46%, transparent 74%)`;
    }
    const vfsGlow = $('vfs-glow');
    if (vfsGlow) {
      const [c1] = rec.palette;
      const isDark = state.theme === 'dark';
      vfsGlow.style.setProperty('--stage-tint', isDark ? `${c1}44` : `${c1}22`);
    }
  }

  // 11 个环形槽位 [-5 .. +5] 驱动对称翼展镜面光影琉璃唱片架（CoverFlow 光学舞台）
  const LOOP_RADIUS = 5;

  function layoutVinylShelfFrame() {
    const slots = state.shelfCardEls;
    const records = state.shelfRecords;
    if (!slots.length || !slots[0].isConnected || !records.length) return;
    const holding = state.shelfHoldingIdx >= 0;
    const base = Math.round(state.shelfFocus);
    const radius = (slots.length - 1) / 2;

    // Project the rounded center onto a circular buffer. A turn of one record
    // only reassigns the offstage slot, preserving all other decoded images.
    for (let k = -radius; k <= radius; k++) {
      const position = base + k;
      const el = slots[wrapIdx(position, slots.length)];
      const realIdx = wrapIdx(position, records.length);
      const rec = records[realIdx];
      if (+el.dataset.slotOffset !== k) el.dataset.slotOffset = String(k);
      const sig = [
        rec.key,
        rec.tracks.length,
        rec.coverTrack?.id,
        rec.coverTrack?.has_cover,
        rec.coverTrack?.cover_source,
        rec.coverTrack?.cover_is_landscape,
        rec.coverTrack?.art_seed || 0,
        rec.coverTrack?.art_disabled ? 1 : 0,
        getDefaultCoverPref(),
        state.hasCustomDefaultCover ? 1 : 0,
        state.customCoverBust || 0,
        state.coverBust,
      ].join('|');
      if (el.dataset.recKey !== sig) {
        el.dataset.recKey = sig;
        el.dataset.realIdx = String(realIdx);
        el.setAttribute('aria-label', rec.title);
        const markup = recordArtMarkup(rec);
        const artEl = el.querySelector('.crystal-art');
        if (artEl) artEl.innerHTML = markup;
        const reflEl = el.querySelector('.j-refl-art');
        if (reflEl) reflEl.innerHTML = markup;
      }

      const d = position - state.shelfFocus;
      const dist = Math.abs(d);
      const sign = Math.sign(d);
      const u = Math.min(dist, 1);
      const m = smoothstep(u);
      const extra = Math.max(0, dist - 1);

      // 对称翼展水平地平线排布：正中聚焦大盒，左右各 4 张内倾后退于镜面舞台上，留出干净箭头呼吸通道
      const x = sign * (86 * m + 29.5 * extra - 1.5 * extra * extra);
      let y = 1.8 * m + 0.45 * extra;
      let scale = Math.max(0.28, 1 - 0.365 * m - 0.082 * extra);
      let pitch = 0;
      let yaw = -sign * (48 * m + 2.8 * extra);

      const lifted = holding && k === 0;
      const hoveredNonFocus = !holding && state.shelfHoverOffset !== null && state.shelfHoverOffset === k && k !== 0;
      if (lifted) {
        pitch = state.holdTiltX;
        yaw = state.holdTiltY;
        y -= 6.5;
        scale = 1.075;
      } else if (hoveredNonFocus) {
        // 鼠标悬停侧翼唱片：顺滑微抬并略微转向观众
        y -= 5.8;
        scale *= 1.055;
        yaw *= 0.82;
      } else if (holding) {
        scale *= 0.94;
      } else if (state.shelfPressingIdx === k && k === 0) {
        scale *= 0.985;
      }

      const hiddenFar = dist > 4.65;
      if (hiddenFar) {
        if (!el._hiddenFar) {
          el._hiddenFar = true;
          el.classList.add('is-hidden-far');
        }
        continue;
      }
      if (el._hiddenFar) {
        el._hiddenFar = false;
        el.classList.remove('is-hidden-far');
      }

      el.style.transform = `translate3d(${x.toFixed(3)}%,${y.toFixed(3)}%,0) scale(${scale.toFixed(4)})`;
      el.lastElementChild.style.transform = `perspective(1200px) rotateX(${pitch.toFixed(2)}deg) rotateY(${yaw.toFixed(2)}deg)`;

      const floorOp = (lifted ? 0.92 : (hoveredNonFocus ? 0.72 : Math.max(0.18, 1 - m * 0.78))).toFixed(3);
      if (el._floorOp !== floorOp) {
        el._floorOp = floorOp;
        el.firstElementChild.style.opacity = floorOp;
      }
      const floorScale = lifted ? 'scale(1.12, 0.86) translateY(8%)' : (hoveredNonFocus ? 'scale(1.06, 0.92) translateY(5%)' : 'translateY(0%)');
      if (el._floorTf !== floorScale) {
        el._floorTf = floorScale;
        el.firstElementChild.style.transform = floorScale;
      }
      const isHoveredClass = !!hoveredNonFocus;
      if (el._hovered !== isHoveredClass) {
        el._hovered = isHoveredClass;
        el.classList.toggle('is-pulled', isHoveredClass);
      }
      const isLiftedClass = !!lifted;
      if (el._lifted !== isLiftedClass) {
        el._lifted = isLiftedClass;
        el.classList.toggle('is-lifted', isLiftedClass);
      }
      const cardOp = ((holding && !lifted ? 0.28 : 1) * Math.min(1, Math.max(0, (4.65 - dist) * 1.45))).toFixed(3);
      if (el._cardOp !== cardOp) {
        el._cardOp = cardOp;
        el.style.opacity = cardOp;
      }
      const zIdx = lifted ? 220 : (hoveredNonFocus ? 140 : 100 - Math.round(dist * 16));
      if (el._zIdx !== zIdx) {
        el._zIdx = zIdx;
        el.style.zIndex = zIdx;
      }
      const focused = dist < 0.35;
      if (el._focused !== focused) {
        el._focused = focused;
        el.classList.toggle('is-focused', focused);
      }
    }
    const previewPos = state.shelfHoverOffset !== null ? base + state.shelfHoverOffset : base;
    updateShelfCaption(wrapIdx(previewPos, records.length));
  }

  function scheduleShelfTick() {
    if (state.shelfRaf) return;
    let lastTs = performance.now();
    const step = (now) => {
      const dt = Math.min(0.05, Math.max(0.004, (now - lastTs) / 1000));
      lastTs = now;
      const diff = state.shelfTarget - state.shelfFocus;
      const motion = LM.motion?.effectiveMotionLevel();
      if (motion === 'off') {
        state.shelfFocus = state.shelfTarget;
        state.shelfVelocity = 0;
      } else {
        // 物理重量感临界阻尼弹簧：具备轻微惯性重量与干脆磁吸落位，不回弹抖动
        const stiffness = motion === 'lite' ? 240 : 155;
        const damping = motion === 'lite' ? 31 : 25.2;
        const accel = diff * stiffness - state.shelfVelocity * damping;
        state.shelfVelocity += accel * dt;
        state.shelfFocus += state.shelfVelocity * dt;
        if (Math.abs(state.shelfTarget - state.shelfFocus) < 0.0018 && Math.abs(state.shelfVelocity) < 0.008) {
          state.shelfFocus = state.shelfTarget;
          state.shelfVelocity = 0;
        }
      }
      layoutVinylShelfFrame();
      if (Math.abs(state.shelfTarget - state.shelfFocus) >= 0.0018 || Math.abs(state.shelfVelocity) >= 0.008) {
        state.shelfRaf = requestAnimationFrame(step);
      } else {
        state.shelfRaf = null;
      }
    };
    state.shelfRaf = requestAnimationFrame(step);
  }

  function dismissShelfHint() {
    if (state.shelfHintDismissed) return;
    state.shelfHintDismissed = true;
    localStorage.setItem('am_shelf_hint_done', '1');
    const h = $('shelf-gesture-hint');
    if (h) h.classList.add('is-gone');
  }

  function moveShelfTarget(nextVal) {
    const len = state.shelfRecords.length;
    if (!len) return;
    if (len === 1) {
      state.shelfTarget = 0;
    } else {
      state.shelfTarget = nextVal;
    }
    dismissShelfHint();
    scheduleShelfTick();
  }

  function getFocusedCrystalSlot() {
    if (collection.source()) return collection.source();
    return state.shelfCardEls.find((el) => Number(el.dataset.slotOffset) === 0) || state.shelfCardEls[0] || null;
  }

  function renderVinylShelf(area, list, isWelcome = false) {
    if (state.shelfRaf) {
      cancelAnimationFrame(state.shelfRaf);
      state.shelfRaf = null;
    }
    state.isDemoShelf = !!isWelcome;
    const records = isWelcome ? buildWelcomeRecords() : buildVinylRecords(list);
    state.shelfRecords = records;
    state.shelfLastCaptionIdx = -1;
    state.shelfHoldingIdx = -1;
    state.shelfPressingIdx = -999;

    const eyebrow = $('gallery-eyebrow');
    if (eyebrow) {
      eyebrow.textContent = isWelcome
        ? `WELCOME · ${String(records.length).padStart(2, '0')}`
        : `COLLECTION · ${String(records.length).padStart(2, '0')}`;
    }

    const slotOffsets = records.length <= 1
      ? [0]
      : isWelcome
        ? [-1, 0, 1]
        : Array.from({ length: LOOP_RADIUS * 2 + 1 }, (_, i) => i - LOOP_RADIUS);
    const startIdx = isWelcome ? 0 : Math.round(state.shelfTarget || 0);
    state.shelfTarget = records.length <= 1 ? 0 : startIdx;
    state.shelfFocus = state.shelfTarget;

    const hintText = isWelcome
      ? t('welcome.hintDemo', '左右滑动把玩启程卡 · 拖入音频文件直接装盒 · 第 3 张支持开箱试听')
      : t('welcome.hintShelf', '轻点打开磁带卡 · 长按试听 · 左右滑动翻阅');

    area.innerHTML = `
      <section class="vinyl-shelf-wrap" id="vinyl-shelf-wrap">
        <div class="vinyl-ambient" id="vinyl-ambient"></div>
        <div class="vinyl-floor-stage" aria-hidden="true">
          <div class="vfs-horizon"></div>
          <div class="vfs-glow" id="vfs-glow"></div>
          <div class="vfs-sheen"></div>
        </div>
        <div class="vinyl-stage" id="vinyl-stage">
          ${slotOffsets
            .map(
              (k) => `
                <article class="crystal-card" data-slot-offset="${k}" data-rec-key="">
                  <div class="j-floor"></div>
                  ${crystalCaseMarkup(null)}
                </article>
              `
            )
            .join('')}
          ${records.length > 1 ? `
            <button type="button" class="shelf-wing-arrow shelf-wing-prev" id="btn-shelf-prev" title="上一张（←）" aria-label="上一张">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>
            </button>
            <button type="button" class="shelf-wing-arrow shelf-wing-next" id="btn-shelf-next" title="下一张（→）" aria-label="下一张">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l6-6-6-6"/></svg>
            </button>
          ` : ''}
          <div class="vinyl-audition-pill" id="vinyl-audition-pill">
            <span class="eq-bars"><i></i><i></i><i></i></span>
            <span id="vinyl-audition-text">正在试听...</span>
          </div>
        </div>

        <div class="crystal-caption-line">
          <div class="cap-row-title" id="crystal-cap-title"></div>
          <div class="cap-row-artist" id="crystal-cap-artist"></div>
        </div>
      </section>
    `;

    const stage = $('vinyl-stage');
    state.shelfCardEls = Array.from(stage.querySelectorAll('.crystal-card'));
    layoutVinylShelfFrame();
    bindVinylShelfGestures(stage);
  }

  function handleWelcomeRecordActivate(rec) {
    if (!rec || !rec.welcomeAction) return;
    if (rec.welcomeAction === 'scan-all') {
      startFullLocalScan();
    } else if (rec.welcomeAction === 'extract') {
      const btn = $('btn-open-extract');
      if (btn) {
        btn.click();
      } else {
        showModal('modal-extract');
        pushUiHistory('modal');
        setSmartTab('search', false);
      }
      setTimeout(() => $('smart-input')?.focus(), 60);
    } else if (rec.welcomeAction === 'demo') {
      const demo = getOrCreateDemoTrack();
      startPlaybackFromList([demo], 0);
      openImmersive();
    }
  }

  function bindVinylShelfGestures(stage) {
    let pointerActive = false;
    let pointerId = null;
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastMoveTime = 0;
    let velocityX = 0;
    let startTarget = 0;
    let isDragging = false;
    let downSlotOffset = null;
    let holdTimer = null;
    let holdTriggered = false;

    const clearHold = () => {
      if (holdTimer) {
        clearTimeout(holdTimer);
        holdTimer = null;
      }
      state.shelfPressingIdx = -999;
      scheduleShelfTick();
      if (state.shelfHoldingIdx >= 0) {
        state.shelfHoldingIdx = -1;
        state.holdTiltX = 0;
        state.holdTiltY = 0;
        const pill = $('vinyl-audition-pill');
        if (pill) pill.classList.remove('show');
        scheduleShelfTick();
      }
    };

    // Reflect light across the lid on desktop with dual-axis specular & edge refraction
    let glint;
    const clearGlint = () => {
      if (glint) {
        glint.style.removeProperty('--reflection');
        glint.style.removeProperty('--reflection-y');
        glint.style.removeProperty('--shine');
      }
      glint = null;
    };
    stage.addEventListener('pointerleave', clearGlint);
    stage.addEventListener('pointermove', e => {
      if (pointerActive || e.pointerType !== 'mouse' || LM.motion?.effectiveMotionLevel() !== 'full') return;
      const box = e.target.closest('.crystal-card');
      if (glint !== box) clearGlint();
      if (!box) return;
      glint = box;
      const r = box.getBoundingClientRect();
      const rx = Math.max(0, Math.min(100, Math.round(100 * (e.clientX - r.left) / Math.max(1, r.width))));
      const ry = Math.max(0, Math.min(100, Math.round(100 * (e.clientY - r.top) / Math.max(1, r.height))));
      box.style.setProperty('--reflection', rx + '%');
      box.style.setProperty('--reflection-y', ry + '%');
      box.style.setProperty('--shine', '0.78');
    });
    // 禁用长按系统菜单
    stage.addEventListener('contextmenu', (e) => e.preventDefault());

    // 滚轮无限循环斜向翻阅
    let wheelAccum = 0;
    stage.addEventListener(
      'wheel',
      (e) => {
        if (e.ctrlKey || state.shelfRecords.length <= 1 || state.showcaseRecord) return;
        const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
        if (Math.abs(delta) < 4) return;
        e.preventDefault();
        wheelAccum += delta;
        if (Math.abs(wheelAccum) >= 44) {
          const step = wheelAccum > 0 ? 1 : -1;
          wheelAccum = 0;
          moveShelfTarget(Math.round(state.shelfTarget) + step);
        }
      },
      { passive: false }
    );

    stage.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || state.showcaseAnimating) return;
      if (e.target.closest('.shelf-wing-arrow')) return;
      const cardEl = e.target.closest('.crystal-card');
      pointerActive = true;
      pointerId = e.pointerId;
      startX = e.clientX;
      startY = e.clientY;
      lastX = e.clientX;
      lastMoveTime = performance.now();
      velocityX = 0;
      startTarget = state.shelfFocus;
      isDragging = false;
      holdTriggered = false;
      downSlotOffset = cardEl ? Number(cardEl.dataset.slotOffset) : null;

      try { stage.setPointerCapture(pointerId); } catch {}

      // 在正中聚焦琉璃盒上按住左键 ≥ 240ms：举起琉璃盒 3D 微倾即时试听
      if (downSlotOffset === 0) {
        state.shelfPressingIdx = 0;
        scheduleShelfTick();
        holdTimer = setTimeout(() => {
          holdTimer = null;
          if (!pointerActive || isDragging) return;
          const realIdx = wrapIdx(Math.round(state.shelfFocus), state.shelfRecords.length);
          const rec = state.shelfRecords[realIdx];
          if (!rec || !rec.tracks || !rec.tracks.length) return;

          holdTriggered = true;
          dismissShelfHint();
          state.shelfPressingIdx = -999;
          state.shelfHoldingIdx = 0;
          state.holdTiltX = 0;
          state.holdTiltY = 0;
          scheduleShelfTick();

          const pill = $('vinyl-audition-pill');
          const ptxt = $('vinyl-audition-text');
          if (ptxt) ptxt.textContent = `正在试听 · 《${rec.tracks[0].title}》`;
          if (pill) pill.classList.add('show');
          const alreadyPlaying = state.currentTrack && rec.tracks.some((t) => t.id === state.currentTrack.id) && !audio.paused;
          if (!alreadyPlaying) {
            startPlaybackFromList(rec.tracks, 0);
          }
        }, 240);
      }
    });

    stage.addEventListener('pointermove', (e) => {
      if (!pointerActive || e.pointerId !== pointerId) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      const now = performance.now();
      const dt = Math.max(8, now - lastMoveTime);
      velocityX = (e.clientX - lastX) / dt;
      lastX = e.clientX;
      lastMoveTime = now;

      if (holdTriggered) {
        const rect = stage.getBoundingClientRect();
        const nx = Math.max(-1, Math.min(1, ((e.clientX - rect.left) / Math.max(1, rect.width) - 0.5) * 2));
        const ny = Math.max(-1, Math.min(1, ((e.clientY - rect.top) / Math.max(1, rect.height) - 0.5) * 2));
        state.holdTiltY = nx * 12;
        state.holdTiltX = -ny * 9;
        scheduleShelfTick();
        return;
      }

      if (!isDragging && Math.hypot(dx, dy) > 10) {
        isDragging = true;
        clearHold();
        stage.classList.add('is-dragging');
      }
      if (isDragging && state.shelfRecords.length > 1) {
        state.shelfTarget = startTarget - dx / 155;
        scheduleShelfTick();
      }
    });

    const endPointer = (e) => {
      if (!pointerActive || e.pointerId !== pointerId) return;
      pointerActive = false;
      try { stage.releasePointerCapture(pointerId); } catch {}
      stage.classList.remove('is-dragging');
      const wasHold = holdTriggered;
      const wasDrag = isDragging;
      clearHold();

      if (wasHold) return;
      if (wasDrag) {
        // 移动端/触控板轻扫惯性翻页（最多顺滑滑出 2 张）
        const flickBoost = Math.abs(velocityX) > 0.55 ? Math.max(-2, Math.min(2, Math.round(-velocityX * 1.4))) : 0;
        moveShelfTarget(Math.round(state.shelfTarget + flickBoost * 0.65));
        return;
      }
      if (downSlotOffset !== null) {
        if (downSlotOffset !== 0) {
          moveShelfTarget(Math.round(startTarget) + downSlotOffset);
        } else {
          dismissShelfHint();
          const realIdx = wrapIdx(Math.round(state.shelfFocus), state.shelfRecords.length);
          const rec = state.shelfRecords[realIdx];
          if (!rec) return;
          if (rec.welcomeAction) {
            handleWelcomeRecordActivate(rec);
          } else {
            openVinylShowcase(rec, getFocusedCrystalSlot(), realIdx);
          }
        }
      }
    };

    stage.addEventListener('pointerup', endPointer);
    stage.addEventListener('pointercancel', endPointer);

    // 桌面端鼠标悬停非聚焦唱片：轻微抽出并短暂显示对应歌名与歌手，离开后平滑恢复
    stage.addEventListener('pointerover', (e) => {
      if (e.pointerType !== 'mouse' || pointerActive) return;
      const card = e.target.closest('.crystal-card');
      const nextOff = card ? Number(card.dataset.slotOffset) : null;
      const resolvedOff = nextOff !== null && nextOff !== 0 ? nextOff : null;
      if (state.shelfHoverOffset !== resolvedOff) {
        state.shelfHoverOffset = resolvedOff;
        state.shelfLastCaptionIdx = -1;
        layoutVinylShelfFrame();
      }
    });
    stage.addEventListener('pointerleave', () => {
      if (state.shelfHoverOffset !== null) {
        state.shelfHoverOffset = null;
        state.shelfLastCaptionIdx = -1;
        layoutVinylShelfFrame();
      }
    });

    on('btn-shelf-prev', 'click', () => moveShelfTarget(Math.round(state.shelfTarget) - 1));
    on('btn-shelf-next', 'click', () => moveShelfTarget(Math.round(state.shelfTarget) + 1));
  }

  function locateTrackInShelf(trackId) {
    if (!trackId) return;
    if (state.showcaseRecord) closeVinylShowcase();
    state.view = 'recent';
    state.viewParam = '';
    state.search = '';
    if ($('search-input')) $('search-input').value = '';
    state.shelfMode = 'shelf';
    localStorage.setItem('am_shelf_mode', 'shelf');
    collection.locate(trackId);
    const records = buildVinylRecords(state.allTracks);
    const hitIdx = records.findIndex((rec) => rec.tracks && rec.tracks.some((t) => t.id === trackId));
    if (hitIdx >= 0) {
      state.shelfTarget = hitIdx;
      state.shelfFocus = hitIdx;
    }
    renderSidebarDynamic();
    renderView();
    if (hitIdx >= 0) {
      toast('已在唱片架定位到对应唱片');
    }
  }

  const CHECK_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3"><path d="M5 13l4 4L19 7"/></svg>';

  function renderShowcaseTrackList(rec) {
    const listEl = $('showcase-track-list');
    if (!listEl || !rec) return;
    const headEl = $('showcase-track-head');
    if (headEl) headEl.textContent = `收录曲目 · ${rec.tracks.length} 首`;
    listEl.innerHTML = rec.tracks
      .map((t, i) => {
        const playing = state.currentTrack && state.currentTrack.id === t.id;
        const selected = LM.selection && LM.selection.state.active && LM.selection.state.ids.has(t.id);
        const cleanAlb = (t.album || '').trim();
        const isGenericAlb = !cleanAlb || /^(01_b站|02_抖音|03_tiktok|04_其它|b站|提取归档|未知专辑|unknown|\d{4}-\d{2}-\d{2}_)/i.test(cleanAlb);
        const subParts = [];
        if (t.artist) subParts.push(t.artist);
        if (!isGenericAlb && cleanAlb !== t.title) subParts.push(cleanAlb);
        return `
          <div class="showcase-row ${playing ? 'is-playing' : ''} ${selected ? 'is-selected' : ''}" data-sc-idx="${i}" data-track-id="${esc(t.id)}">
            <div class="showcase-row-idx">${playing && !audio.paused ? '♫' : String(i + 1).padStart(2, '0')}</div>
            <div class="showcase-row-cover">
              ${coverHtml(t, true)}
              <span class="track-select-box" aria-hidden="true"><span class="select-circle">${CHECK_SVG}</span></span>
            </div>
            <div class="showcase-row-main">
              <div class="showcase-row-title">${esc(t.title)}</div>
              <div class="showcase-row-artist">${esc(subParts.join(' · ') || rec.title)}</div>
            </div>
            <span class="showcase-row-q">${t.is_hires ? 'Hi-Res' : (t.is_lossless ? esc(LM.t ? LM.t('table.lossless', '无损') : '无损') : esc(t.codec))}</span>
            <div class="showcase-row-dur">${fmtTime(t.duration)}</div>
            <div class="showcase-row-ops">
              <button class="row-icon-btn ${t.favorite ? 'fav-on faved' : ''}" data-sc-fav="${t.id}" title="喜欢">${t.favorite ? '♥' : '♡'}</button>
              <button class="row-icon-btn" data-sc-more="${t.id}" title="更多">···</button>
            </div>
          </div>
        `;
      })
      .join('');
    if (LM.selection) LM.selection.syncUI();
  }

  function syncShowcasePlayingState() {
    if (!state.showcaseRecord) return;
    const curId = state.currentTrack ? state.currentTrack.id : '';
    const paused = audio.paused;
    document.querySelectorAll('#showcase-track-list .showcase-row').forEach((row) => {
      const tid = row.dataset.trackId;
      const idx = Number(row.dataset.scIdx);
      const isCur = !!curId && tid === curId;
      row.classList.toggle('is-playing', isCur);
      const idxEl = row.querySelector('.showcase-row-idx');
      if (idxEl) idxEl.textContent = isCur && !paused ? '♫' : String(idx + 1).padStart(2, '0');
    });
  }

  // 增量同步列表/网格/全景页播放态（播放/暂停/切歌绝不重建整表，保持滚动位置、多选态与零图片闪烁）
  function syncPlayingRowDOM() {
    const curId = state.currentTrack ? state.currentTrack.id : '';
    const prevId = state.lastPlayingTrackId;
    const paused = audio.paused;

    const updateNode = (el, isCur) => {
      el.classList.toggle('is-playing', isCur);
      const pbtn = el.querySelector('.cover-play-btn');
      if (pbtn) pbtn.textContent = isCur && !paused ? '⏸' : '▶';
    };

    if (prevId && prevId !== curId) {
      document.querySelectorAll(`[data-track-id="${CSS.escape(prevId)}"]`).forEach((el) => updateNode(el, false));
    }
    if (curId) {
      document.querySelectorAll(`[data-track-id="${CSS.escape(curId)}"]`).forEach((el) => updateNode(el, true));
    }
    // 同步艺人网格卡播放态
    document.querySelectorAll('.artist-cassette-card[data-rec-idx]').forEach((card) => {
      const rec = state.shelfRecords[Number(card.dataset.recIdx)];
      const isCurRec = !!(rec && curId && rec.tracks.some((t) => t.id === curId));
      updateNode(card, isCurRec);
    });
    state.lastPlayingTrackId = curId;
    syncShowcasePlayingState();
  }

  function syncOpenShowcaseAfterLibraryReload() {
    if (!state.showcaseRecord) return;
    const records = buildVinylRecords(state.allTracks);
    const curKey = state.showcaseRecord.key;
    const prevIds = new Set(state.showcaseRecord.tracks.map((t) => t.id));
    const matched =
      records.find((r) => r.key === curKey) ||
      records.find((r) => r.tracks.some((t) => prevIds.has(t.id)));
    if (!matched || !matched.tracks.length) {
      closeVinylShowcase();
      return;
    }
    state.showcaseRecord = matched;
    const artSlot = $('showcase-art-slot');
    if (artSlot) artSlot.innerHTML = crystalCaseMarkup(matched);
    const bg = $('showcase-bg');
    if (bg) {
      applySoftCoverGradient(
        [{ el: bg, kind: 'showcase' }],
        matched.coverTrack ? resolveTrackCoverUrl(matched.coverTrack) : '',
        matched.palette,
        state.theme
      );
    }
    $('showcase-meta-pill').textContent = `${matched.indexLabel} · ${matched.tracks.length} 首作品 · ${matched.quality || 'LOSSLESS'}`;
    $('showcase-title').textContent = matched.title;
    $('showcase-artist').textContent = matched.artist;
    const mins = Math.max(1, Math.round(matched.tracks.reduce((a, x) => a + (x.duration || 0), 0) / 60));
    $('showcase-sub').textContent = `${matched.tracks.length} 首曲目 · 约 ${mins} 分钟`;
    renderShowcaseTrackList(matched);
  }

  function openVinylShowcase(rec, sourceCardEl, idx) {
    if (!rec || state.showcaseAnimating) return;
    state.showcaseAnimating = true;
    state.showcaseRecord = rec;
    state.showcaseSourceIdx = idx;

    const overlay = $('vinyl-showcase');
    const bg = $('showcase-bg');
    const artSlot = $('showcase-art-slot');

    applySoftCoverGradient(
      [{ el: bg, kind: 'showcase' }],
      rec.coverTrack ? resolveTrackCoverUrl(rec.coverTrack) : '',
      rec.palette,
      state.theme
    );
    artSlot.innerHTML = crystalCaseMarkup(rec);
    $('showcase-meta-pill').textContent = `${rec.indexLabel} · ${rec.tracks.length} 首作品 · ${rec.quality || 'LOSSLESS'}`;
    $('showcase-title').textContent = rec.title;
    $('showcase-artist').textContent = rec.artist;
    const mins = Math.max(1, Math.round(rec.tracks.reduce((a, x) => a + (x.duration || 0), 0) / 60));
    $('showcase-sub').textContent = `${rec.tracks.length} 首曲目 · 约 ${mins} 分钟`;
    renderShowcaseTrackList(rec);

    const caseEl = sourceCardEl ? (sourceCardEl.querySelector('.crystal-case') || sourceCardEl) : null;
    const srcRect = caseEl ? caseEl.getBoundingClientRect() : null;

    overlay.hidden = false;
    overlay.scrollTop = 0;
    artSlot.classList.add('is-flying');
    document.body.classList.add('showcase-open');
    pushUiHistory('showcase');

    const dstRect = artSlot.getBoundingClientRect();

    if (srcRect && srcRect.width > 10 && dstRect.width > 10 && LM.motion?.effectiveMotionLevel() !== 'off') {
      const flyer = document.createElement('div');
      flyer.className = 'vinyl-hero-flyer';
      flyer.innerHTML = crystalCaseMarkup(rec);
      flyer.style.left = `${srcRect.left}px`;
      flyer.style.top = `${srcRect.top}px`;
      flyer.style.width = `${srcRect.width}px`;
      flyer.style.height = `${srcRect.height}px`;
      flyer.style.transform = 'perspective(1200px) rotateY(-10deg) translateZ(0)';
      document.body.appendChild(flyer);

      const dx = dstRect.left - srcRect.left;
      const dy = dstRect.top - srcRect.top;
      const sx = dstRect.width / srcRect.width;
      const sy = dstRect.height / srcRect.height;

      requestAnimationFrame(() => {
        overlay.classList.add('is-open');
        flyer.style.transition = 'transform 520ms cubic-bezier(0.22, 1, 0.36, 1), filter 520ms ease';
        flyer.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy}) perspective(1200px) rotateY(0deg)`;
      });

      setTimeout(() => {
        artSlot.classList.remove('is-flying');
        flyer.remove();
        state.showcaseAnimating = false;
      }, 535);
    } else {
      artSlot.classList.remove('is-flying');
      requestAnimationFrame(() => overlay.classList.add('is-open'));
      setTimeout(() => { state.showcaseAnimating = false; }, 380);
    }
  }

  function closeVinylShowcase() {
    const overlay = $('vinyl-showcase');
    if (!overlay || overlay.hidden || state.showcaseAnimating) return;
    state.showcaseAnimating = true;

    const rec = state.showcaseRecord;
    const artSlot = $('showcase-art-slot');
    const srcRect = artSlot.getBoundingClientRect();
    const centerSlot = getFocusedCrystalSlot();
    const targetCase = centerSlot ? (centerSlot.querySelector('.crystal-case') || centerSlot) : null;
    const dstRect = targetCase ? targetCase.getBoundingClientRect() : null;

    document.body.classList.remove('showcase-open');
    overlay.classList.remove('is-open');

    if (rec && srcRect.width > 10 && dstRect && dstRect.width > 10) {
      artSlot.classList.add('is-flying');
      const flyer = document.createElement('div');
      flyer.className = 'vinyl-hero-flyer';
      flyer.innerHTML = crystalCaseMarkup(rec);
      flyer.style.left = `${srcRect.left}px`;
      flyer.style.top = `${srcRect.top}px`;
      flyer.style.width = `${srcRect.width}px`;
      flyer.style.height = `${srcRect.height}px`;
      document.body.appendChild(flyer);

      const dx = dstRect.left - srcRect.left;
      const dy = dstRect.top - srcRect.top;
      const sx = dstRect.width / srcRect.width;
      const sy = dstRect.height / srcRect.height;

      requestAnimationFrame(() => {
        flyer.style.transition = 'transform 420ms cubic-bezier(0.22, 1, 0.36, 1), opacity 120ms ease 300ms';
        flyer.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${sx}, ${sy})`;
      });

      setTimeout(() => {
        flyer.remove();
        artSlot.classList.remove('is-flying');
        overlay.hidden = true;
        state.showcaseRecord = null;
        state.showcaseAnimating = false;
        if (LM.selection) LM.selection.onScopeChanged(true);
      }, 435);
    } else {
      setTimeout(() => {
        overlay.hidden = true;
        state.showcaseRecord = null;
        state.showcaseAnimating = false;
        if (LM.selection) LM.selection.onScopeChanged(true);
      }, 320);
    }
  }
  function renderWelcomeOnboarding(area) {
    area.innerHTML = `
      <section class="onboard-wrap">
        <div class="onboard-hero">
          <div class="onboard-pill">10 秒上手指南</div>
          <h2>欢迎使用 LiquidMusic 私人无损音乐</h2>
          <p>曲库现在还是空的，点下面任意一张卡片即可开始听歌，全程无需任何命令行。</p>
        </div>
        <div class="onboard-grid">
          <div class="onboard-card" data-onboard="extract">
            <div class="onboard-step">1</div>
            <div class="onboard-icon">🔎</div>
            <h3>搜歌 / 贴截图抓歌</h3>
            <p>打歌名、打一句歌词、贴视频链接，或直接 <strong>${PASTE_KEY_LABEL}</strong> 贴入听歌截图，自动无损入库并配齐封面与逐行歌词。</p>
            <div class="onboard-actions">
              <button class="am-btn-red" data-onboard="extract">立即搜歌 / 识图</button>
            </div>
          </div>
          <div class="onboard-card">
            <div class="onboard-step">2</div>
            <div class="onboard-icon">📂</div>
            <h3>扫描本地所有音频</h3>
            <p id="onboard-scan-desc">不用一个个手动加文件夹，点一下自动扫描电脑里的全部音乐（智能过滤系统提示音与缓存），插上 U 盘也会自动识别。</p>
            <div class="onboard-actions">
              <button class="am-btn-red" id="btn-onboard-scan-all" data-onboard="scan-all">${state.fullScanRunning ? '正在全盘扫描...' : '🔍 一键扫描本机所有音频'}</button>
            </div>
            <div class="onboard-sub-links">
              <button class="smart-link-btn" data-onboard="import">导入单个文件</button>
              <span>·</span>
              <button class="smart-link-btn" data-onboard="folders">手动管理目录</button>
            </div>
          </div>
          <div class="onboard-card" data-onboard="connect">
            <div class="onboard-step">3</div>
            <div class="onboard-icon">📱</div>
            <h3>手机 / 平板扫码听歌</h3>
            <p>同一 Wi-Fi 下手机和平板相机一扫即听无损；外出也能一键开启免费加密外网共享。</p>
            <div class="onboard-actions">
              <button class="am-btn-glass" data-onboard="connect">打开扫码直连</button>
            </div>
          </div>
        </div>
        <div class="onboard-footnote">
          小提示：你下载和导入的歌曲会自动保存在软件文件夹里的 <strong>「我的音乐库」</strong> 中，随时可以直接拷走备份。
        </div>
      </section>
    `;
  }

  function renderGrid(area, list) {
    area.innerHTML = `<div class="am-grid">${list
      .map((t, idx) => {
        const playing = state.currentTrack && state.currentTrack.id === t.id;
        const selected = LM.selection && LM.selection.state.active && LM.selection.state.ids.has(t.id);
        return `
          <article class="am-card ${playing ? 'is-playing' : ''} ${selected ? 'is-selected' : ''}" data-idx="${idx}" data-track-id="${esc(t.id)}">
            <div class="am-cover-wrap">
              ${coverHtml(t)}
              <span class="track-select-box" aria-hidden="true">${CHECK_SVG}</span>
              <div class="cover-hover-bar">
                <button class="cover-play-btn" data-act="play" title="播放">${playing && !audio.paused ? '⏸' : '▶'}</button>
                <button class="cover-more-btn" data-act="more" data-id="${t.id}" title="更多">···</button>
              </div>
            </div>
            <div class="am-card-title" title="${esc(t.title)}">${esc(t.title)}</div>
            <div class="am-card-sub">${esc(t.artist)}</div>
          </article>
        `;
      })
      .join('')}</div>`;
  }

  function buildTableRowHtml(t, idx) {
    const playing = state.currentTrack && state.currentTrack.id === t.id;
    const selected = LM.selection && LM.selection.state.active && LM.selection.state.ids.has(t.id);
    return `
      <div class="am-row ${playing ? 'is-playing' : ''} ${selected ? 'is-selected' : ''}" data-idx="${idx}" data-track-id="${esc(t.id)}">
        <div class="row-cover">
          ${coverHtml(t, true)}
          <span class="track-select-box" aria-hidden="true"><span class="select-circle">${CHECK_SVG}</span></span>
        </div>
        <div class="row-title-cell">
          <span class="row-name" title="${esc(t.title)}">${esc(t.title)}</span>
          ${t.is_lossless ? `<span class="row-lossless-tag">${t.is_hires ? 'Hi-Res' : esc(LM.t ? LM.t('table.lossless', '无损') : '无损')}</span>` : ''}
        </div>
        <div class="row-col">${esc(t.artist)}</div>
        <div class="row-col">${esc(t.album)}</div>
        <div class="row-dur">${fmtTime(t.duration)}</div>
        <div class="row-ops">
          <button class="row-icon-btn ${t.favorite ? 'fav-on' : ''}" data-act="fav" data-id="${t.id}" title="喜欢">${t.favorite ? '♥' : '♡'}</button>
          <button class="row-icon-btn" data-act="more" data-id="${t.id}" title="更多">···</button>
        </div>
      </div>
    `;
  }

  function renderTable(area, list) {
    const VIRTUAL_THRESHOLD = 180;
    const headHtml = `
      <div class="am-thead">
        <div></div><div>${esc(t('table.colSong', '歌曲'))}</div><div>${esc(t('table.colArtist', '艺人'))}</div><div>${esc(t('table.colAlbum', '专辑 / 来源'))}</div><div style="text-align:right;">${esc(t('table.colDuration', '时长'))}</div><div></div>
      </div>
    `;

    if (list.length <= VIRTUAL_THRESHOLD) {
      area.innerHTML = `<div class="am-table">${headHtml}${list.map((t, idx) => buildTableRowHtml(t, idx)).join('')}</div>`;
      return;
    }

    // 大曲库（> 180 首，支持 1000~5000 首零卡顿）原生虚拟滚动引擎
    area.innerHTML = `
      <div class="am-table is-virtualized">
        ${headHtml}
        <div class="virtual-spacer-top" id="virtual-spacer-top"></div>
        <div class="virtual-rows-host" id="virtual-rows-host"></div>
        <div class="virtual-spacer-bottom" id="virtual-spacer-bottom"></div>
      </div>
    `;

    const scrollHost = $('am-main');
    const topSpacer = $('virtual-spacer-top');
    const botSpacer = $('virtual-spacer-bottom');
    const rowsHost = $('virtual-rows-host');
    if (!scrollHost || !topSpacer || !botSpacer || !rowsHost) return;

    const getRowH = () => (window.innerWidth <= 760 ? 64 : 60);
    const BUFFER = 12;
    let lastStart = -1;
    let lastEnd = -1;
    let rafPending = false;

    const paintSlice = (force = false) => {
      rafPending = false;
      const rowH = getRowH();
      const tableTop = area.offsetTop + 36;
      const relTop = Math.max(0, scrollHost.scrollTop - tableTop);
      const vpH = scrollHost.clientHeight || window.innerHeight;
      const start = Math.max(0, Math.floor(relTop / rowH) - BUFFER);
      const visibleCount = Math.ceil(vpH / rowH) + BUFFER * 2;
      const end = Math.min(list.length, start + visibleCount);

      if (!force && start === lastStart && end === lastEnd) return;
      lastStart = start;
      lastEnd = end;

      topSpacer.style.height = `${start * rowH}px`;
      botSpacer.style.height = `${Math.max(0, (list.length - end) * rowH)}px`;
      const parts = [];
      for (let i = start; i < end; i++) {
        parts.push(buildTableRowHtml(list[i], i));
      }
      rowsHost.innerHTML = parts.join('');
    };

    const onScroll = () => {
      if (rafPending) return;
      rafPending = true;
      requestAnimationFrame(() => paintSlice(false));
    };

    scrollHost.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    paintSlice(true);

    state.virtualTableCleanup = () => {
      scrollHost.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }

  function buildAlbumWallGroups(tracks) {
    const map = new Map();
    for (const tr of tracks) {
      const alb = (tr.album || '').trim();
      const validAlb = alb && !GENERIC_ALBUM_RE.test(alb) && !alb.startsWith('01_');
      const key = validAlb ? `alb:${alb.toLowerCase()}` : `single:${tr.id}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          title: validAlb ? alb : tr.title,
          artist: tr.artist || '未知歌手',
          tracks: [],
          coverTrack: null,
        });
      }
      const g = map.get(key);
      g.tracks.push(tr);
      if (!g.coverTrack || (!g.coverTrack.has_cover && tr.has_cover)) g.coverTrack = tr;
    }
    return Array.from(map.values()).map((g, i) => ({
      ...g,
      palette: artPalette(g.title),
      indexLabel: String(i + 1).padStart(2, '0'),
      quality: g.tracks[0]?.quality || '',
    }));
  }

  function renderArtistGrid(area, records) {
    state.shelfCardEls = [];
    const items = records;
    state.wallRecords = items;
    const colStyle = state.wallCols >= 2 && state.wallCols <= 8 ? `style="--wall-cols:${state.wallCols}"` : '';

    area.innerHTML = `
      <div class="am-grid wall-grid" id="album-wall-grid" ${colStyle}>${items
        .map((rec, idx) => {
          const playing = state.currentTrack && rec.tracks.some((t) => t.id === state.currentTrack.id);
          const subLabel = rec.tracks.length > 1
            ? `${rec.tracks.length} 首歌曲`
            : cleanRecordTitle(rec.tracks[0] ? rec.tracks[0].title : rec.artist);
          return `
            <article class="am-card artist-cassette-card ${playing ? 'is-playing' : ''}" data-wall-idx="${idx}" data-rec-idx="${idx}">
              <div class="am-cover-wrap">
                ${coverHtml(rec.coverTrack)}
                ${rec.tracks.length > 1 ? `<span class="grid-count-badge">${rec.tracks.length} 首</span>` : ''}
                <div class="cover-hover-bar">
                  <button class="cover-play-btn" data-act="play-wall" data-wall-idx="${idx}" title="播放">${playing && !audio.paused ? '⏸' : '▶'}</button>
                </div>
              </div>
              <div class="am-card-title" title="${esc(rec.title)}">${esc(rec.title)}</div>
              <div class="am-card-sub" title="${esc(rec.artist)}">${esc(subLabel)}</div>
            </article>
          `;
        })
        .join('')}</div>`;

    // 平板与手机端支持双指捏合缩放调整唱片墙显示密度（2 ~ 7 列）
    const gridEl = $('album-wall-grid');
    if (gridEl) {
      let pinchStartDist = 0;
      let pinchStartCols = state.wallCols || (window.innerWidth <= 600 ? 2 : window.innerWidth <= 960 ? 4 : 5);
      gridEl.addEventListener('touchstart', (e) => {
        if (e.touches.length === 2) {
          pinchStartDist = Math.hypot(
            e.touches[0].clientX - e.touches[1].clientX,
            e.touches[0].clientY - e.touches[1].clientY
          );
          pinchStartCols = state.wallCols || (window.innerWidth <= 600 ? 2 : window.innerWidth <= 960 ? 4 : 5);
        }
      }, { passive: true });
      gridEl.addEventListener('touchmove', (e) => {
        if (e.touches.length === 2 && pinchStartDist > 20) {
          const curDist = Math.hypot(
            e.touches[0].clientX - e.touches[1].clientX,
            e.touches[0].clientY - e.touches[1].clientY
          );
          const ratio = curDist / pinchStartDist;
          const nextCols = Math.max(2, Math.min(7, Math.round(pinchStartCols / Math.max(0.45, Math.min(2.2, ratio)))));
          if (nextCols !== state.wallCols) {
            state.wallCols = nextCols;
            localStorage.setItem('am_wall_cols', String(nextCols));
            gridEl.style.setProperty('--wall-cols', String(nextCols));
          }
        }
      }, { passive: true });
    }
  }

  // ---------- 播放与待播队列 ----------
  function startPlaybackFromList(list, idx) {
    if (!list.length) return;
    state.queue = list.slice();
    state.queueIdx = Math.max(0, Math.min(idx, list.length - 1));
    playTrack(state.queue[state.queueIdx]);
  }

  function addGuestLocalFiles(fileList) {
    const audioExts = new Set(['flac', 'mp3', 'm4a', 'wav', 'ogg', 'opus', 'aac', 'alac', 'ape']);
    const files = Array.from(fileList || []).filter((f) => {
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      return (f.type && f.type.startsWith('audio/')) || audioExts.has(ext);
    });
    if (!files.length) {
      toast('请选择音频文件（FLAC / MP3 / M4A / WAV 等）');
      return;
    }
    let added = 0;
    for (const f of files) {
      const ext = (f.name.split('.').pop() || 'mp3').toLowerCase();
      const baseTitle = f.name.replace(/\.[^.]+$/, '').trim() || f.name;
      const tid = `local_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      const isLossless = ['flac', 'wav', 'alac', 'ape'].includes(ext);
      const blobUrl = URL.createObjectURL(f);
      const tr = {
        id: tid,
        title: baseTitle,
        orig_title: baseTitle,
        artist: '本机音频',
        album: '我的本机音乐',
        source_type: 'guest_local',
        source_id: 'guest_local',
        source_label: '本机音乐',
        platform: '本机音乐',
        filename: f.name,
        ext,
        size_bytes: f.size,
        duration: 0,
        quality: isLossless ? `Lossless · ${ext.toUpperCase()}` : ext.toUpperCase(),
        is_lossless: isLossless,
        is_hires: isLossless && f.size > 25 * 1024 * 1024,
        codec: ext.toUpperCase(),
        has_cover: false,
        has_lyrics: false,
        has_timeline: false,
        favorite: false,
        play_count: 0,
        is_local_blob: true,
        blob_url: blobUrl,
      };
      // 异步探测本机文件时长
      const probeAudio = new Audio();
      probeAudio.preload = 'metadata';
      probeAudio.src = blobUrl;
      probeAudio.addEventListener('loadedmetadata', () => {
        if (isFinite(probeAudio.duration)) {
          tr.duration = Math.round(probeAudio.duration * 100) / 100;
        }
      }, { once: true });

      state.guestLocalTracks.unshift(tr);
      state.allTracks.unshift(tr);
      added++;
    }
    renderSidebarDynamic();
    renderView();
    toast(`已载入 ${added} 首本机音频（纯本地直放，零上传）`);
  }

  async function loadTrackWaveform(track) {
    const seq = ++state.waveformSeq;
    if (!track || track.is_demo || track.is_local_blob) {
      if (LM.motion && LM.motion.setSliderWaveform) LM.motion.setSliderWaveform(null);
      return;
    }
    if (state.waveformCache.has(track.id)) {
      if (LM.motion && LM.motion.setSliderWaveform) LM.motion.setSliderWaveform(state.waveformCache.get(track.id));
      return;
    }
    if (LM.motion && LM.motion.setSliderWaveform) LM.motion.setSliderWaveform(null);
    try {
      const res = await fetch(`/api/waveform/${encodeURIComponent(track.id)}`);
      if (!res.ok) return;
      const data = await res.json();
      if (data && Array.isArray(data.peaks) && data.peaks.length >= 16) {
        state.waveformCache.set(track.id, data.peaks);
        if (seq === state.waveformSeq && state.currentTrack && state.currentTrack.id === track.id) {
          if (LM.motion && LM.motion.setSliderWaveform) LM.motion.setSliderWaveform(data.peaks);
        }
      }
    } catch {}
  }

  async function playTrack(track) {
    if (!track) return;
    const reqSeq = ++state.playSeq;
    const changed = !state.currentTrack || state.currentTrack.id !== track.id;
    state.currentTrack = track;
    state.nextShuffleIdx = -1;
    audio.dataset.fallbackTried = '';
    audio.src = track.is_local_blob
      ? track.blob_url
      : `/api/stream/${track.id}?format=${encodeURIComponent(state.streamQuality)}`;

    syncNowPlayingUI(track);
    if (changed && LM.motion) LM.motion.pulseTrackTransition();
    renderQueuePanel();
    syncPlayingRowDOM();
    loadLyrics(track, false);
    loadTrackWaveform(track);
    if (LM.playbackPro && LM.playbackPro.onTrackChanged) LM.playbackPro.onTrackChanged(track);
    updateMediaSession(track);

    try {
      await smoothPlay();
    } catch {
      if (reqSeq === state.playSeq) toast('点击播放按钮开始播放');
    }
    if (reqSeq !== state.playSeq) return;
    if (!track.is_local_blob && !state.guestMode) {
      fetch(`/api/play/${track.id}`, { method: 'POST' }).catch(() => {});
    }
  }

  function playNext(step = 1) {
    if (!state.queue.length) {
      if (state.currentList.length) startPlaybackFromList(state.currentList, 0);
      return;
    }
    if (state.shuffle && state.queue.length > 1) {
      let n = -1;
      if (step > 0 && state.nextShuffleIdx >= 0 && state.nextShuffleIdx < state.queue.length && state.nextShuffleIdx !== state.queueIdx) {
        n = state.nextShuffleIdx;
      } else {
        n = Math.floor(Math.random() * state.queue.length);
        if (n === state.queueIdx) n = (n + 1) % state.queue.length;
      }
      state.nextShuffleIdx = -1;
      state.queueIdx = n;
      playTrack(state.queue[n]);
      return;
    }
    let nextIdx = state.queueIdx + step;
    if (nextIdx >= state.queue.length) {
      if (state.repeat === 'off') return;
      nextIdx = 0;
    } else if (nextIdx < 0) {
      nextIdx = state.queue.length - 1;
    }
    state.queueIdx = nextIdx;
    playTrack(state.queue[nextIdx]);
  }

  function insertPlayNext(track) {
    if (!state.queue.length) {
      state.queue = [track];
      state.queueIdx = 0;
      playTrack(track);
      return;
    }
    state.queue.splice(state.queueIdx + 1, 0, track);
    renderQueuePanel();
    toast(`已添加到下一首播放：${track.title}`);
  }

  function applyDiscModeUI() {
    $('imm-disc-art').hidden = !state.discMode;
    $('imm-square-art').hidden = state.discMode;
    $('imm-artwork-stage').classList.remove('with-sleeve');
    $('btn-toggle-disc-mode').textContent = state.discMode
      ? t('player.discToSquare', '切方封面')
      : t('player.squareToDisc', '切旋转光盘');
    $('btn-toggle-disc-mode').classList.toggle('active', state.discMode);
  }

  function immCrystalCaseMarkup(imgMarkup) {
    return `
      <div class="crystal-case imm-crystal-case">
        <i class="j-back"></i>
        <i class="j-edge j-left"></i><i class="j-edge j-right"></i>
        <i class="j-edge j-top"></i><i class="j-edge j-bottom"></i>
        <div class="crystal-art">${imgMarkup}</div>
        <div class="j-cover">
          <i class="j-spine"></i>
          <i class="j-clip"></i><i class="j-clip"></i><i class="j-clip"></i><i class="j-clip"></i>
        </div>
      </div>`;
  }

  function syncNowPlayingUI(track) {
    document.dispatchEvent(new CustomEvent('lm-track', {detail: track}));
    const dock = $('liquid-dock');
    if (dock) dock.classList.remove('is-idle');
    // 仅当封面真正发生变化时才更新封面 DOM，全视图统一使用同一套干净封面数据
    const resolvedCover = resolveTrackCoverUrl(track);
    const coverKey = `${track.id}:${resolvedCover}:${state.theme}`;
    if (state.lastDockCoverKey !== coverKey) {
      state.lastDockCoverKey = coverKey;
      state.lastCurText = '';
      state.lastDurText = '';
      const colorSeq = ++state.colorSeq;
      const imgMarkup = coverHtml(track);
      $('dock-cover').innerHTML = imgMarkup;
      $('imm-square-art').innerHTML = immCrystalCaseMarkup(imgMarkup);
      $('disc-label-art').innerHTML = imgMarkup;
      const [c1, c2] = artPalette(track.title || track.id);
      applySoftCoverGradient(
        [
          { el: $('immersive-bg'), kind: 'immersive' },
          { el: $('ambient-wash'), kind: 'ambient' },
        ],
        resolvedCover,
        [c1, c2],
        state.theme === 'dark' ? 'dark' : 'light',
        colorSeq
      );
    }
    $('dock-title').textContent = track.title;
    $('dock-sub').textContent = track.artist || '';
    const ll = $('dock-lossless');
    ll.hidden = !track.is_lossless;
    ll.textContent = track.is_hires ? 'Hi-Res' : 'Lossless';
    $('dock-fav-btn').classList.toggle('active', !!track.favorite);
    syncDockQualityPill();

    $('imm-title').textContent = track.title;
    $('imm-artist').textContent = [...new Set([track.artist, track.album].filter(Boolean))].join(' · ');
    $('imm-title').title = track.title;
    $('imm-quality').textContent = track.quality || track.codec || '';
    $('imm-quality').hidden = !$('imm-quality').textContent;
    $('imm-fav').textContent = track.favorite ? '♥' : '♡';
    $('imm-fav').classList.toggle('active', !!track.favorite);

    applyDiscModeUI();
    syncPlayButtons();
  }

  function syncPlayButtons() {
    const paused = audio.paused;
    setHidden('icon-play', !paused);
    setHidden('icon-pause', paused);
    setHidden('m-icon-play', !paused);
    setHidden('m-icon-pause', paused);
    setHidden('imm-icon-play', !paused);
    setHidden('imm-icon-pause', paused);
    $('dock-cover').classList.toggle('paused', paused);
    $('imm-square-art').classList.toggle('paused', paused);
    $('imm-disc-art').classList.toggle('paused', paused);
    if (LM.motion) LM.motion.setDiscSpinning(!paused);
    updatePositionState();
  }

  function renderQueuePanel() {
    const nowEl = $('queue-now');
    const listEl = $('queue-list');
    if (!state.currentTrack) {
      nowEl.innerHTML = `<div style="font-size:12.5px;color:var(--text-3);">${esc(t('queue.emptyNow', '暂无正在播放'))}</div>`;
      listEl.innerHTML = '';
      return;
    }
    const curTrack = state.currentTrack;
    nowEl.innerHTML = `
      <div class="q-item">
        <div class="q-thumb">${coverHtml(curTrack, true)}</div>
        <div class="q-meta"><div class="q-title" style="color:var(--accent);">${esc(curTrack.title)}</div><div class="q-artist">${esc(curTrack.artist)}</div></div>
      </div>
    `;
    const upcoming = state.queue.slice(state.queueIdx + 1);
    listEl.innerHTML = upcoming.length
      ? upcoming
          .map(
            (item, offset) => `
              <div class="q-item" data-qidx="${state.queueIdx + 1 + offset}">
                <div class="q-thumb">${coverHtml(item, true)}</div>
                <div class="q-meta"><div class="q-title">${esc(item.title)}</div><div class="q-artist">${esc(item.artist)}</div></div>
              </div>
            `
          )
          .join('')
      : `<div style="font-size:12.5px;color:var(--text-3);padding:6px 4px;">${esc(t('queue.emptyNext', '队列末尾'))}</div>`;
  }

  // ---------- 60fps 丝滑同步歌词引擎 ----------
  const SOURCE_LABELS = {
    custom_lrc: '用户导入 LRC 歌词',
    lrc: '本地同名 .lrc 歌词',
    embedded: '音频内嵌歌词',
    embedded_plain: '音频内嵌文本歌词',
    authorized_provider: '授权歌词服务',
    lrclib: '已校验同步歌词',
    plain_lyrics: '参考文本歌词',
    whisper: '语音识别时间轴（可手动导入 LRC）',
    none: '暂无歌词',
  };

  function syncLyricsLayoutState(syncMode, noteText = '') {
    state.lyricsSyncMode = syncMode;
    const isNone = syncMode === 'none';
    const isSynced = syncMode === 'synced';
    const stage = $('imm-stage');
    const ov = $('immersive-overlay');
    const calibGroup = $('lrc-calib-group');
    const noBar = $('imm-no-lyrics-bar');
    const noNote = $('imm-no-lyrics-note');
    const drawer = $('lyrics-tools-drawer');
    const toggleBtn = $('btn-lrc-tools-toggle');

    if (stage) stage.classList.toggle('no-lyrics', isNone);
    if (ov) ov.classList.toggle('no-lyrics', isNone);
    if (calibGroup) calibGroup.hidden = !isSynced;
    if (noBar) noBar.hidden = !isNone;
    if (noNote) noNote.textContent = noteText || '纯音乐或暂无匹配歌词';
    if (isNone && drawer) {
      drawer.hidden = true;
      if (toggleBtn) toggleBtn.setAttribute('aria-expanded', 'false');
    }
    const mobileLrcBtn = $('btn-imm-mobile-lyrics');
    const mobilePreview = $('imm-mobile-lyric-preview');
    if (mobileLrcBtn) mobileLrcBtn.hidden = isNone;
    if (mobilePreview) mobilePreview.hidden = isNone;
    if (isNone && state.mobileLyricsFocus) setMobileLyricsFocus(false);
  }

  function syncLyricsCalibUI() {
    const offEl = $('lrc-offset-val');
    if (offEl) offEl.textContent = `${state.lyricsOffset >= 0 ? '+' : ''}${state.lyricsOffset.toFixed(1)}s`;
    const rateEl = $('lrc-rate-val');
    if (rateEl) rateEl.textContent = `${(state.lyricsRate || 1.0).toFixed(2)}x`;
  }

  function renderLyricsPayload(data) {
    const box = $('imm-lyrics');
    const mlpCur = $('mlp-cur');
    const mlpNext = $('mlp-next');

    state.lyricsSource = data.source || 'none';
    state.lyricsOffset = Number(data.offset || 0);
    state.lyricsRate = Math.max(0.85, Math.min(1.18, Number(data.rate || 1.0)));
    state.lyricsRawLrc = data.raw_lrc || '';
    state.lyricsPlainText = data.plain_lyrics || data.markdown || '';
    state.lyricsTimeline = [];
    state.activeLyricIdx = -1;

    syncLyricsCalibUI();
    $('lyrics-source-badge').textContent = SOURCE_LABELS[state.lyricsSource] || '歌词';

    if (data.timeline && data.timeline.length) {
      state.lyricsTimeline = data.timeline;
      syncLyricsLayoutState('synced');
      box.classList.remove('is-plain-mode');
      box.innerHTML = data.timeline
        .map((l, i) => `<div class="imm-lyric-line" data-lidx="${i}" data-start="${l.start}">${esc(l.text)}</div>`)
        .join('');
      syncLyricsFrame(true);
    } else if (state.lyricsPlainText && state.lyricsPlainText.trim()) {
      syncLyricsLayoutState('plain');
      box.classList.add('is-plain-mode');
      const tipHtml = data.reason
        ? `<div class="imm-lyric-plain-tip">${esc(data.reason)}</div>`
        : '';
      const plainLines = state.lyricsPlainText
        .split(/\r?\n/)
        .map((ln) => ln.trim())
        .filter((ln) => ln.length > 0);
      box.innerHTML = `${tipHtml}<div class="imm-lyric-plain-body">${plainLines
        .map((ln) => `<div class="imm-lyric-plain-line">${esc(ln)}</div>`)
        .join('')}</div>`;
      if (mlpCur) mlpCur.textContent = plainLines[0] || '参考文本歌词';
      if (mlpNext) mlpNext.textContent = plainLines[1] || '轻点查看完整文本歌词';
    } else {
      const note = data.reason || (data.network_failed ? '歌词服务暂时无法连接，请稍后重试' : '纯音乐或暂无匹配歌词');
      syncLyricsLayoutState('none', note);
      box.classList.remove('is-plain-mode');
      box.innerHTML = '';
      if (mlpCur) mlpCur.textContent = '';
      if (mlpNext) mlpNext.textContent = '';
    }
  }

  async function loadLyrics(track, forceRefresh = false) {
    const reqSeq = ++state.lyricsSeq;
    const box = $('imm-lyrics');
    state.lyricsTimeline = [];
    state.lyricsPlainText = '';
    state.activeLyricIdx = -1;
    const mlpCur = $('mlp-cur');
    const mlpNext = $('mlp-next');
    if (mlpCur) mlpCur.textContent = '加载歌词中...';
    if (mlpNext) mlpNext.textContent = '';

    if (track.is_demo && track.demo_timeline) {
      state.lyricsSource = 'demo';
      state.lyricsOffset = 0;
      state.lyricsRate = 1.0;
      syncLyricsCalibUI();
      syncLyricsLayoutState('synced');
      $('lyrics-source-badge').textContent = '开箱试音 · 冰晶琉璃同步引导歌词';
      state.lyricsTimeline = track.demo_timeline;
      box.classList.remove('is-plain-mode');
      box.innerHTML = track.demo_timeline
        .map((l, i) => `<div class="imm-lyric-line" data-lidx="${i}" data-start="${l.start}">${esc(l.text)}</div>`)
        .join('');
      syncLyricsFrame(true);
      return;
    }
    if (track.is_local_blob) {
      $('lyrics-source-badge').textContent = '本机直放';
      syncLyricsLayoutState('none', '本机零上传直放音频');
      box.innerHTML = '';
      return;
    }
    $('lyrics-source-badge').textContent = forceRefresh ? '正在重新联网匹配精准歌词...' : '正在匹配精准歌词...';
    if (state.lyricsSyncMode !== 'none') {
      box.innerHTML = `<div class="imm-lyrics-empty">加载歌词中...</div>`;
    }
    try {
      const url = `/api/lyrics/${track.id}${forceRefresh ? '?refresh=1' : ''}`;
      const data = await (await fetch(url)).json();
      if (reqSeq !== state.lyricsSeq || !state.currentTrack || state.currentTrack.id !== track.id) return;
      renderLyricsPayload(data);
    } catch {
      if (reqSeq !== state.lyricsSeq) return;
      syncLyricsLayoutState('none', '歌词服务暂时无法连接');
      box.innerHTML = '';
    }
  }

  let lrcPickerCandidates = [];

  async function runLyricsCandidateSearch() {
    const title = ($('lrc-picker-title')?.value || '').trim();
    const artist = ($('lrc-picker-artist')?.value || '').trim();
    const statusEl = $('lrc-picker-status');
    const listEl = $('lrc-picker-list');
    if (!title) {
      if (statusEl) statusEl.textContent = '请输入歌曲名称';
      return;
    }
    if (statusEl) statusEl.textContent = '正在搜索歌词候选...';
    if (listEl) listEl.innerHTML = '';
    try {
      const dur = (state.currentTrack && Number(state.currentTrack.duration || 0)) || (isFinite(audio.duration) ? audio.duration : 0);
      const res = await fetch('/api/lyrics/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, artist, duration: dur }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        if (statusEl) statusEl.textContent = data.error || '搜索失败';
        return;
      }
      lrcPickerCandidates = Array.isArray(data.candidates) ? data.candidates : [];
      if (!lrcPickerCandidates.length) {
        if (statusEl) {
          statusEl.textContent = data.network_failed
            ? '歌词服务连接失败，请检查网络或稍后重试'
            : '未找到匹配候选，可尝试精简歌名或切换歌手名再搜';
        }
        return;
      }
      if (statusEl) statusEl.textContent = `找到 ${lrcPickerCandidates.length} 条候选歌词，点击即可应用`;
      if (listEl) {
        listEl.innerHTML = lrcPickerCandidates
          .map((c, idx) => {
            const previewSrc = (c.plain_lyrics || c.synced_lyrics || '')
              .replace(/\[\d{1,3}:\d{2}(?:[.:]\d{1,3})?\]/g, '')
              .split(/\r?\n/)
              .map((s) => s.trim())
              .filter(Boolean)
              .slice(0, 2)
              .join(' / ');
            const isSync = c.sync_mode === 'synced' && !!c.synced_lyrics;
            const durTxt = c.duration ? fmtTime(c.duration) : '';
            const scaleBadge = c.time_scale && Math.abs(c.time_scale - 1.0) > 0.015 ? ` · 已适配语速 ${c.time_scale}x` : '';
            return `
              <div class="lrc-cand-item">
                <div class="lrc-cand-main">
                  <div class="lrc-cand-head">
                    <strong>${esc(c.title || title)}</strong>
                    <span class="lrc-cand-badge ${isSync ? 'is-sync' : 'is-plain'}">${isSync ? '同步歌词' : '文本歌词'}</span>
                  </div>
                  <div class="lrc-cand-sub">${esc([c.artist, c.album, durTxt].filter(Boolean).join(' · '))}${esc(scaleBadge)}</div>
                  ${previewSrc ? `<div class="lrc-cand-preview">${esc(previewSrc)}</div>` : ''}
                </div>
                <button type="button" class="am-btn-tint btn-xs" data-apply-lrc-cand="${idx}">应用</button>
              </div>
            `;
          })
          .join('');
      }
    } catch {
      if (statusEl) statusEl.textContent = '搜索歌词失败，请稍后重试';
    }
  }

  function openLyricsPickerModal() {
    if (!state.currentTrack) return;
    if ($('lrc-picker-title')) $('lrc-picker-title').value = state.currentTrack.title || '';
    if ($('lrc-picker-artist')) $('lrc-picker-artist').value = state.currentTrack.artist || '';
    showModal('modal-lrc-picker');
    pushUiHistory('modal');
    runLyricsCandidateSearch();
  }

  function openSleepTimerModal() {
    const statusEl = $('sleep-modal-status');
    if (statusEl && LM.playbackPro) {
      statusEl.textContent = `当前状态：${LM.playbackPro.getSleepSummary()}`;
    }
    showModal('modal-sleep-timer');
    pushUiHistory('modal');
  }

  function centerLyricElement(viewport, el, instant = false) {
    if (!viewport || !el) return;
    const target = el.offsetTop - viewport.clientHeight * 0.42 + el.clientHeight * 0.5;
    viewport.scrollTo({ top: Math.max(0, target), behavior: instant ? 'auto' : 'smooth' });
  }

  function syncLyricsFrame(forceScroll = false) {
    // 纯 GPU transform: scaleX 刷新进度条（零 Layout 重排，彻底消除平板底栏与沉浸页闪烁）
    if (!state.isSeeking && isFinite(audio.duration) && audio.duration > 0) {
      setProgressRatio(audio.currentTime / audio.duration);
      const curStr = fmtTime(audio.currentTime);
      const durStr = fmtTime(audio.duration);
      if (curStr !== state.lastCurText) {
        state.lastCurText = curStr;
        $('dock-cur').textContent = curStr;
        $('imm-cur').textContent = curStr;
      }
      if (durStr !== state.lastDurText) {
        state.lastDurText = durStr;
        $('dock-dur').textContent = durStr;
        $('imm-dur').textContent = durStr;
      }
    }

    if (!state.lyricsTimeline.length) return;
    // 正确偏移方向：+0.5s 表示歌词延后 0.5 秒出现（即在更晚的音频时刻匹配同一句歌词），支持温和语速比例修正
    const rate = state.lyricsRate || 1.0;
    const cur = ((audio.currentTime || 0) - state.lyricsOffset) / rate;
    let found = -1;
    for (let i = 0; i < state.lyricsTimeline.length; i++) {
      if (cur >= state.lyricsTimeline[i].start) found = i;
      else break;
    }

    if (found === state.activeLyricIdx && !forceScroll) return;
    state.activeLyricIdx = found;

    // 同步移动端竖屏双行歌词预览
    const mlpCur = $('mlp-cur');
    const mlpNext = $('mlp-next');
    if (mlpCur) {
      const curLine = found >= 0 ? state.lyricsTimeline[found] : state.lyricsTimeline[0];
      const nextLine = state.lyricsTimeline[found >= 0 ? found + 1 : 1];
      mlpCur.textContent = curLine ? curLine.text : '轻点查看同步歌词';
      if (mlpNext) mlpNext.textContent = nextLine ? nextLine.text : '';
    }

    const viewport = $('imm-lyrics');
    const nodes = viewport.querySelectorAll('.imm-lyric-line');
    let activeEl = null;
    nodes.forEach((el, i) => {
      const isAct = i === found;
      el.classList.toggle('active', isAct);
      el.classList.toggle('past', found >= 0 && i < found);
      if (isAct) activeEl = el;
    });

    const autoScrollEnabled = !LM.settings || LM.settings.getPrefs().lyricsAutoScroll !== false;
    if (activeEl && !$('immersive-overlay').hidden && autoScrollEnabled && Date.now() > state.userScrollingLyricsUntil) {
      centerLyricElement(viewport, activeEl, forceScroll);
    }
  }

  let lastFramePaint = 0;
  function startPlaybackRaf() {
    cancelAnimationFrame(state.rafId);
    const loop = (now) => {
      // 限制约 8fps 轻量刷新进度与歌词（每 125ms），兼顾丝滑同步与平板极低 GPU/CPU 占用
      if (now - lastFramePaint >= 125) {
        lastFramePaint = now;
        syncLyricsFrame(false);
      }
      if (!audio.paused) state.rafId = requestAnimationFrame(loop);
    };
    state.rafId = requestAnimationFrame(loop);
  }

  // ---------- Media Session + 系统锁屏实时进度同步 ----------
  function updatePositionState() {
    if (!('mediaSession' in navigator) || !('setPositionState' in navigator.mediaSession)) return;
    if (!isFinite(audio.duration) || audio.duration <= 0) return;
    try {
      navigator.mediaSession.setPositionState({
        duration: audio.duration,
        playbackRate: audio.playbackRate || 1,
        position: Math.min(audio.duration, Math.max(0, audio.currentTime || 0)),
      });
    } catch {}
  }

  function updateMediaSession(track) {
    if (!('mediaSession' in navigator)) return;
    const covSrc = resolveTrackCoverUrl(track);
    const artwork = covSrc
      ? [{ src: `${location.origin}${covSrc}`, sizes: '600x600', type: covSrc.includes('.webp') ? 'image/webp' : 'image/jpeg' }]
      : [{ src: `${location.origin}/icon.svg`, sizes: '512x512', type: 'image/svg+xml' }];
    try {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: track.title,
        artist: track.artist,
        album: track.album || '音乐',
        artwork,
      });
      navigator.mediaSession.setActionHandler('play', () => smoothPlay());
      navigator.mediaSession.setActionHandler('pause', () => smoothPause());
      navigator.mediaSession.setActionHandler('previoustrack', () => playNext(-1));
      navigator.mediaSession.setActionHandler('nexttrack', () => playNext(1));
      navigator.mediaSession.setActionHandler('seekto', (d) => {
        if (d.seekTime != null && isFinite(audio.duration)) {
          audio.currentTime = d.seekTime;
          updatePositionState();
          syncLyricsFrame(true);
        }
      });
    } catch {}
  }

  // ---------- 大平板待机光盘模式（StandBy + Wake Lock 防息屏 + 时钟） ----------
  function updateStandbyClock() {
    const now = new Date();
    const hm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    $('clock-hm').textContent = hm;
    if (LM.formatStandbyDate) {
      $('clock-date').textContent = LM.formatStandbyDate(now);
    } else {
      const days = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
      $('clock-date').textContent = `${now.getMonth() + 1}月${now.getDate()}日 ${days[now.getDay()]}`;
    }
  }
  updateStandbyClock();
  setInterval(updateStandbyClock, 5000);

  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      state.wakeLock = await navigator.wakeLock.request('screen');
    } catch {}
  }

  function releaseWakeLock() {
    if (state.wakeLock) {
      try { state.wakeLock.release(); } catch {}
      state.wakeLock = null;
    }
  }

  function pokeStandbyUI() {
    const ov = $('immersive-overlay');
    if (!state.standbyMode) return;
    ov.classList.remove('standby-idle');
    clearTimeout(state.standbyIdleTimer);
    state.standbyIdleTimer = setTimeout(() => {
      if (state.standbyMode && !ov.hidden) {
        ov.classList.add('standby-idle');
        $('standby-hint').hidden = true;
      }
    }, 3400);
  }

  async function setStandbyMode(enabled) {
    state.standbyMode = enabled;
    const ov = $('immersive-overlay');
    ov.classList.toggle('standby', enabled);
    $('btn-toggle-standby').classList.toggle('active', enabled);
    $('btn-toggle-standby').textContent = enabled
      ? t('player.exitStandby', '退出待机模式')
      : t('player.standby', '平板待机模式');

    if (enabled) {
      // 自动切到旋转光盘形态，给平板最惊艳的摆件效果
      state.beforeStandby = { disc: state.discMode, lyrics: state.mobileLyricsFocus };
      setMobileLyricsFocus(false);
      state.discMode = true;
      applyDiscModeUI();
      await requestWakeLock();
      if (!state.standbyMode) { releaseWakeLock(); return; }
      if (!document.fullscreenElement && ov.requestFullscreen) {
        ov.requestFullscreen().catch(() => {});
      }
      $('standby-hint').hidden = false;
      pokeStandbyUI();
      toast('已进入大平板待机光盘模式（保持常亮，3秒后隐藏按钮）');
    } else {
      if (state.beforeStandby) {
        state.discMode = state.beforeStandby.disc;
        setMobileLyricsFocus(state.beforeStandby.lyrics);
        state.beforeStandby = null;
        applyDiscModeUI();
      }
      clearTimeout(state.standbyIdleTimer);
      ov.classList.remove('standby-idle');
      $('standby-hint').hidden = true;
      releaseWakeLock();
      if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    }
  }

  // ---------- 收藏（增量更新 DOM，绝不重建列表、保持滚动位置与多选状态） ----------
  async function toggleFavorite(trackId, triggerBtn = null) {
    const res = await fetch(`/api/favorite/${trackId}`, { method: 'POST' });
    if (!res.ok) return;
    const data = await res.json();
    const isFav = !!data.favorite;
    const tr = state.allTracks.find((x) => x.id === trackId);
    if (tr) tr.favorite = isFav;
    if (state.currentTrack && state.currentTrack.id === trackId) {
      state.currentTrack.favorite = isFav;
      syncNowPlayingUI(state.currentTrack);
    }
    if (triggerBtn && LM.motion) LM.motion.pulseFavoriteButton(triggerBtn);
    $('cnt-fav').textContent = state.allTracks.filter((t) => t.favorite).length;
    syncTrackFavoriteDOM(new Set([trackId]), isFav);
    // 仅当当前正好处于「已收藏」视图且取消收藏时，才增量移除该条目（同时保留滚动位置）
    if (state.view === 'favorites' && !isFav) {
      const scrollHost = $('am-main');
      const prevTop = scrollHost ? scrollHost.scrollTop : 0;
      renderView();
      if (scrollHost) scrollHost.scrollTop = prevTop;
    } else if (LM.selection && LM.selection.state.active) {
      LM.selection.syncUI();
    }
    toast(isFav ? '已添加到「已收藏」' : '已取消收藏');
  }

  async function enrichSingleTrack(tid) {
    toast('正在匹配高清封面与精准歌词...');
    try {
      const res = await fetch(`/api/track/${tid}/enrich`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ force: true }),
      });
      const data = await res.json();
      state.coverBust = Date.now();
      await loadLibrary(true, true);
      if (state.currentTrack && state.currentTrack.id === tid) {
        loadLyrics(state.currentTrack, false);
      }
      toast(`匹配完成：${data.has_cover ? '高清封面 ✓' : '无新封面'} · ${data.has_lrc ? '精准歌词 ✓' : '未匹配到歌词'}`);
    } catch {
      toast('自动匹配失败，请检查网络连接');
    }
  }

  function syncTrackFavoriteDOM(idSet, favVal) {
    document.querySelectorAll('[data-act="fav"], [data-sc-fav]').forEach((btn) => {
      const id = btn.dataset.id || btn.dataset.scFav;
      if (!idSet.has(id)) return;
      btn.classList.toggle('fav-on', favVal);
      btn.classList.toggle('faved', favVal);
      btn.textContent = favVal ? '♥' : '♡';
    });
  }

  function resetPlayerToIdle() {
    $('immersive-overlay').hidden = true;
    const dock = $('liquid-dock');
    if (dock) dock.classList.add('is-idle');
    state.lastDockCoverKey = '';
    state.lastCurText = '';
    state.lastDurText = '';
    setProgressRatio(0);
    $('dock-cover').innerHTML = '<img class="dock-idle-brand" src="/icon.svg?v=300" alt="LiquidMusic" />';
    $('dock-title').textContent = '';
    $('dock-sub').textContent = '';
    $('dock-lossless').hidden = true;
  }

  function openContextMenu(trackId, anchor, point = null) {
    const tr = state.allTracks.find((x) => x.id === trackId);
    if (!tr) return;
    const menu = $('ctx-menu');
    const scrim = $('ctx-scrim');
    const isMobile = window.innerWidth <= 760;
    const isFromPlayer = !!(anchor && anchor.id === 'imm-more-btn');

    const usbAction =
      tr.source_type === 'usb'
        ? `<button class="ctx-item" data-ctx="usb-import">${esc(t('ctx.usbImport', '导入到电脑音乐库'))}</button>`
        : state.drives.length
          ? `<button class="ctx-item" data-ctx="usb-export">${esc(t('ctx.usbExport', '导出到 U 盘...'))}</button>`
          : '';
    const removeFromPl =
      state.view === 'playlist' && !state.showcaseRecord
        ? `<button class="ctx-item" data-ctx="rm-pl" data-pid="${esc(state.viewParam)}">${esc(t('ctx.rmFromPl', '从当前歌单移除'))}</button>`
        : '';
    const downloadSingle =
      !state.guestMode || state.allowDownload
        ? `<a class="ctx-item" href="/api/download/${tr.id}?format=flac" data-ctx="dl">下载到本地</a>`
        : '';

    let itemsHtml = '';
    if (isFromPlayer) {
      // 播放页「···」菜单：聚焦当前播控（精简 6~7 项，零滚动条）
      const sleepSummary = LM.playbackPro ? LM.playbackPro.getSleepSummary() : '已关闭';
      const hasAB = !!(LM.playbackPro && LM.playbackPro.hasAB && LM.playbackPro.hasAB());
      itemsHtml = `
        ${LM.playbackPro ? `
          <button class="ctx-item" data-ctx="sleep-timer"><span>睡眠定时</span><span class="ctx-item-meta">${esc(sleepSummary)}</span></button>
          <button class="ctx-item" data-ctx="ab-toggle">${esc(LM.playbackPro.getABLabel())}</button>
          ${hasAB ? `<button class="ctx-item" data-ctx="ab-clear">取消 A-B 循环</button>` : ''}
          <button class="ctx-item" data-ctx="mini-player">迷你播放器</button>
          <div class="ctx-sep"></div>
        ` : ''}
        ${!state.guestMode ? `
          <button class="ctx-item" data-ctx="open-pl-picker"><span>${esc(t('ctx.addToPlaylist', '添加到歌单'))}</span><span class="ctx-item-chevron">›</span></button>
          <button class="ctx-item" data-ctx="edit">编辑信息与封面...</button>
        ` : ''}
        ${downloadSingle}
      `;
    } else {
      // 歌曲列表右键 / 「···」菜单：精简至核心 6 项，一屏展示零滚动条
      itemsHtml = `
        <button class="ctx-item" data-ctx="play-next">${esc(t('ctx.playNext', '下一首播放'))}</button>
        ${!state.guestMode ? `
          <button class="ctx-item" data-ctx="open-pl-picker"><span>${esc(t('ctx.addToPlaylist', '添加到歌单'))}</span><span class="ctx-item-chevron">›</span></button>
          <button class="ctx-item" data-ctx="fav">${esc(tr.favorite ? t('ctx.removeFav', '取消收藏') : t('ctx.addFav', '喜欢'))}</button>
          <button class="ctx-item" data-ctx="edit">编辑信息与封面...</button>
          ${usbAction}
        ` : ''}
        ${downloadSingle}
        ${!state.guestMode ? `
          <div class="ctx-sep"></div>
          ${removeFromPl}
          <button class="ctx-item danger" data-ctx="delete">${esc(t('ctx.deleteSong', '删除歌曲...'))}</button>
        ` : ''}
      `;
    }

    menu.innerHTML = `
      <div class="ctx-track-head">
        <div class="ctx-track-thumb">${coverHtml(tr, true)}</div>
        <div class="ctx-track-info">
          <div class="ctx-track-title">${esc(tr.title)}</div>
          <div class="ctx-track-sub">${esc(tr.artist || '')}</div>
        </div>
      </div>
      ${itemsHtml}
    `;
    menu.dataset.trackId = trackId;
    if (LM.motion) LM.motion.openPanelAnimated(menu);
    else menu.hidden = false;
    if (scrim) scrim.hidden = !isMobile;
    pushUiHistory('ctx');

    if (isMobile) {
      menu.style.left = '';
      menu.style.top = '';
    } else {
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const mw = menu.offsetWidth || 248;
      const mh = menu.offsetHeight || 340;
      let ax = point ? point.x : 0;
      let ay = point ? point.y : 0;
      let anchorBottom = ay;
      let anchorTop = ay;
      if (!point && anchor) {
        const r = anchor.getBoundingClientRect();
        ax = r.left;
        anchorBottom = r.bottom + 6;
        anchorTop = r.top - 6;
      }
      const x = Math.max(12, Math.min(ax, vw - mw - 12));
      // 自动判断向下还是向上展开，绝不把危险删除按钮挤出屏幕
      let y = anchorBottom;
      let originY = 'top';
      if (y + mh > vh - 14) {
        if (anchorTop - mh >= 12) {
          y = anchorTop - mh;
          originY = 'bottom';
        } else {
          y = Math.max(12, vh - mh - 14);
        }
      }
      menu.style.transformOrigin = `${originY} left`;
      menu.style.left = `${x}px`;
      menu.style.top = `${y}px`;
    }
  }

  // ---------- 文件夹 / U 盘 / 编辑 / 上传 / 提取 ----------
  function openFoldersModal() {
    $('modal-folder-list').innerHTML = `
      <div class="folder-row">
        <div><strong>内置提取归档（默认）</strong><div class="folder-row-path">${esc(state.archiveDir)}</div></div>
        <span style="font-size:11.5px;color:var(--text-3);">内置</span>
      </div>
      ${state.folders
        .map(
          (f) => `
            <div class="folder-row">
              <div><strong>${esc(f.name)}</strong><div class="folder-row-path">${esc(f.path)}</div></div>
              <button class="am-btn-glass btn-xs" data-rm-folder="${esc(f.path)}">移除</button>
            </div>
          `
        )
        .join('')}
    `;
    $('suggested-folders-row').innerHTML = state.suggestedFolders
      .map((s) => `<button class="suggest-chip" data-add-suggest="${esc(s.path)}" data-add-name="${esc(s.name)}">+ 一键添加「${esc(s.name)}」</button>`)
      .join('');
    $('modal-usb-list').innerHTML = state.drives.length
      ? state.drives
          .map(
            (d) => `
              <div class="folder-row">
                <div><strong>${esc(d.display_name)}</strong><div class="folder-row-path">已扫描 ${d.track_count} 首 · 可用 ${d.free_gb} GB / 共 ${d.total_gb} GB</div></div>
                <button class="am-btn-tint btn-xs" data-goto-usb="${esc(d.drive)}">查看歌曲</button>
              </div>
            `
          )
          .join('')
      : `<div class="modal-desc">当前未检测到 U 盘。插入 U 盘后几秒内会自动出现在左侧边栏。</div>`;
    showModal('modal-folders');
    pushUiHistory('modal');
    if (LM.selection && $('modal-excluded-tracks-list')) {
      LM.selection.renderExcludedTracksInto($('modal-excluded-tracks-list'));
    }
  }

  async function addFolder(payload) {
    const res = await fetch('/api/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (data.cancelled) return;
    if (!res.ok) return toast(data.error || '添加目录失败');
    toast('已添加电脑音乐目录，正在扫描...');
    await loadLibrary(true, true);
    openFoldersModal();
  }

  function openUsbExportModal(trackIds, descText) {
    if (!state.drives.length) return toast('请先将 U 盘插入电脑');
    state.usbExportTrackIds = trackIds;
    $('usb-export-desc').textContent = descText || `将导出 ${trackIds.length} 首歌曲到 U 盘的 Music 文件夹中。`;
    $('usb-export-drive').innerHTML = state.drives
      .map((d) => `<option value="${esc(d.drive)}">${esc(d.display_name)}（可用 ${d.free_gb} GB）</option>`)
      .join('');
    showModal('modal-usb-export');
    pushUiHistory('modal');
  }

  function openDeleteModal(track) {
    if (LM.selection) {
      LM.selection.openSafeDeleteModal([track.id]);
    }
  }

  function openEditModal(track) {
    state.editingTrack = track;
    state.editingCoverB64 = '';
    state.editingCoverUrl = '';
    $('edit-cover-preview').innerHTML = coverHtml(track, false);
    $('edit-title').value = track.title || '';
    $('edit-artist').value = track.artist || '';
    $('edit-album').value = track.album || '';
    $('edit-cover-file').value = '';
    const ocWrap = $('edit-official-covers-wrap');
    if (ocWrap) ocWrap.hidden = true;
    const ocGrid = $('edit-official-covers');
    if (ocGrid) ocGrid.innerHTML = '';
    showModal('modal-edit');
    pushUiHistory('modal');
  }

  async function uploadFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    let okCount = 0;
    for (const file of files) {
      toast(`正在导入：${file.name}...`);
      try {
        const res = await fetch('/api/upload', {
          method: 'POST',
          headers: { 'X-Filename': encodeURIComponent(file.name), 'X-Auto-Translate': '1' },
          body: file,
        });
        if (res.ok) okCount++;
      } catch {}
    }
    if (okCount) {
      const prevIds = new Set(state.allTracks.map((x) => x.id));
      await loadLibrary(true, true);
      const newlyAdded = state.allTracks.filter((x) => !prevIds.has(x.id));
      if (newlyAdded.length && LM.motion && LM.motion.animateShelfArrival) {
        LM.motion.animateShelfArrival(newlyAdded, null);
      }
      toast(`成功导入 ${okCount} 首音频到资料库`);
    } else {
      toast('导入失败，请确认文件为常见音频格式');
    }
  }

  function clearSmartOcrBar() {
    const bar = $('smart-ocr-bar');
    if (bar) bar.hidden = true;
    const thumb = $('smart-ocr-thumb');
    if (thumb) thumb.removeAttribute('src');
    const chips = $('smart-ocr-chips');
    if (chips) chips.innerHTML = '';
    const fileInp = $('smart-ocr-file');
    if (fileInp) fileInp.value = '';
    state.pendingOcrB64 = '';
    hideOcrInstallCard();
    const inp = $('smart-input');
    if (inp) inp.focus();
  }

  function setCandidateBtnState(btn, kind, errMsg = '', doneTrackId = '') {
    if (!btn || !btn.isConnected) return;
    btn.classList.remove('cand-btn-done', 'cand-btn-err');
    const item = btn.closest('.share-cand-item');
    const oldHint = item && item.querySelector('.share-cand-err-hint');
    if (oldHint) oldHint.remove();

    if (kind === 'loading') {
      btn.disabled = true;
      btn.textContent = '获取中...';
    } else if (kind === 'done') {
      btn.disabled = false;
      btn.classList.add('cand-btn-done');
      btn.textContent = '✓ 获取完毕';
      btn.title = doneTrackId ? '已自动加入歌单，点击立即播放' : '获取完毕';
      if (doneTrackId) btn.dataset.doneTrackId = doneTrackId;
    } else if (kind === 'error') {
      btn.disabled = false;
      btn.classList.add('cand-btn-err');
      btn.textContent = '获取失败 · 重试';
      if (item && errMsg) {
        const info = item.querySelector('.share-cand-info');
        if (info) {
          const hint = document.createElement('div');
          hint.className = 'share-cand-err-hint';
          hint.textContent = `未获取成功：${errMsg}`;
          info.appendChild(hint);
        }
      }
    } else {
      btn.disabled = false;
      btn.textContent = '+ 获取';
    }
  }

  async function submitExtractTask(text, allPages = false, overrideMeta = null, labelHint = '', sourceBtn = null, candInfo = null) {
    $('smart-progress-bar').hidden = false;
    $('btn-play-new').hidden = true;
    const dot = $('smart-progress-dot');
    dot.className = 'progress-dot';
    $('smart-progress-text').textContent = labelHint ? `正在获取「${labelHint}」...` : '正在极速获取最高无损音频...';
    $('extract-log-pre').textContent = '';
    if (sourceBtn) setCandidateBtnState(sourceBtn, 'loading');

    const targetPlaylistId = state.view === 'playlist' && state.viewParam ? state.viewParam : '';

    try {
      const res = await fetch('/api/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          transcribe: false,
          all_pages: allPages,
          override_meta: overrideMeta,
          target_playlist_id: targetPlaylistId,
          candidate_title: (candInfo && candInfo.title) || '',
          candidate_uploader: (candInfo && candInfo.uploader) || '',
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.task || !data.task.id) throw new Error(data.error || '提交获取任务失败');
      const taskId = data.task.id;
      const startedAt = Date.now();
      let consecutiveErrors = 0;

      const stopPoll = () => {
        const tm = state.extractPollTimers.get(taskId);
        if (tm) {
          clearInterval(tm);
          state.extractPollTimers.delete(taskId);
        }
      };

      const timer = setInterval(async () => {
        try {
          // 超过 6 分钟兜底判定超时，防止极端断网时永远卡在「获取中...」
          if (Date.now() - startedAt > 360000) {
            stopPoll();
            const timeoutMsg = '获取超时，请检查网络或更换音源重试';
            dot.className = 'progress-dot err';
            $('smart-progress-text').textContent = timeoutMsg;
            setCandidateBtnState(sourceBtn, 'error', timeoutMsg);
            toast(timeoutMsg);
            return;
          }
          const resp = await fetch(`/api/tasks/${taskId}`);
          if (!resp.ok) throw new Error(`任务查询失败 (${resp.status})`);
          const task = await resp.json();
          consecutiveErrors = 0;
          const pre = $('extract-log-pre');
          const logs = task.logs || [];
          pre.textContent = logs.join('\n');
          pre.scrollTop = pre.scrollHeight;
          if (task.status === 'running') {
            const lastLine = logs.slice().reverse().find((l) => l.trim());
            if (lastLine) $('smart-progress-text').textContent = lastLine.replace(/^\[[^\]]+\]\s*/, '');
            return;
          }
          stopPoll();
          if (task.status === 'done' || task.status === 'partial') {
            const plName = task.playlist_name || '最近获取';
            const addedIds = Array.isArray(task.added_track_ids) ? task.added_track_ids : [];
            const firstNewId = addedIds[0] || '';
            dot.className = 'progress-dot done';
            $('smart-progress-text').textContent = `获取完毕，已入库并加入歌单「${plName}」！`;
            await loadLibrary(true, true);
            $('btn-play-new').hidden = false;
            setCandidateBtnState(sourceBtn, 'done', '', firstNewId);
            if (LM.motion && LM.motion.animateShelfArrival) {
              const newTracks = addedIds
                .map((id) => state.allTracks.find((t) => t.id === id))
                .filter(Boolean);
              if (newTracks.length) LM.motion.animateShelfArrival(newTracks, sourceBtn);
            }
            toast(`获取完毕，已加入歌单「${plName}」`);
          } else {
            const reason = task.error || '音源不可用或网络异常，请换一条候选重试';
            dot.className = 'progress-dot err';
            $('smart-progress-text').textContent = `未获取成功：${reason}`;
            setCandidateBtnState(sourceBtn, 'error', reason);
            toast(`未获取成功：${reason}`);
            // 直链抓取失败（尤其是抖音缺 Cookie）时，自动提供一键文案搜无损源 + 一键开启本机浏览器 Cookie 重试
            if (!sourceBtn) {
              const hint = state.pendingDirectHint || '';
              const isCookieIssue = /cookie|抖音|douyin|风控|登录/i.test(reason) || state.pendingDirectPlatform === '02_Douyin';
              const canManageCookie = !state.guestMode;
              $('smart-results').innerHTML = `
                <div class="smart-empty" style="text-align:left;padding:18px 20px;line-height:1.6;">
                  <div style="font-weight:700;font-size:14px;color:var(--text);margin-bottom:6px;">直链提取受限：${esc(reason)}</div>
                  <div style="font-size:12.5px;color:var(--text-2);margin-bottom:12px;">
                    ${isCookieIssue
                      ? '抖音/部分高音质视频要求携带本机 Cookie 才允许直接提取；你也可以直接用标题搜全网公开无损音源。'
                      : '你可以尝试用歌名关键词搜公开无损音源，或点击下方“详情”查看具体原因。'}
                  </div>
                  <div style="display:flex;gap:8px;flex-wrap:wrap;">
                    ${hint
                      ? `<button type="button" class="am-btn-red btn-xs" data-fallback-search="${esc(hint)}">🔎 搜「${esc(hint.slice(0, 22))}」无损音源</button>`
                      : ''}
                    ${isCookieIssue && canManageCookie
                      ? `<button type="button" class="am-btn-tint btn-xs" data-enable-cookie-retry="1">🔑 开启本机 Edge/Chrome Cookie 并重试</button>
                         <button type="button" class="am-btn-glass btn-xs" data-open-cookie-settings="1">粘贴 cookies.txt</button>`
                      : ''}
                  </div>
                </div>
              `;
            }
          }
        } catch (pollErr) {
          consecutiveErrors += 1;
          if (consecutiveErrors >= 5) {
            stopPoll();
            const reason = '与本地服务连接中断，未能确认获取结果';
            dot.className = 'progress-dot err';
            $('smart-progress-text').textContent = `未获取成功：${reason}`;
            setCandidateBtnState(sourceBtn, 'error', reason);
            toast(`未获取成功：${reason}`);
          }
        }
      }, 850);
      state.extractPollTimers.set(taskId, timer);
    } catch (e) {
      const reason = e.message || '提交任务失败';
      dot.className = 'progress-dot err';
      $('smart-progress-text').textContent = `未获取成功：${reason}`;
      setCandidateBtnState(sourceBtn, 'error', reason);
      toast(`未获取成功：${reason}`);
    }
  }

  function renderSmartSearchResult(data) {
    $('smart-multip-bar').hidden = true;
    const m = data.meta || {};
    state.parsedShareMeta = m;
    const metaCard = $('smart-meta-bar');
    // 若当前正在试听，保持紧凑型试听条，不被新元信息强行覆盖
    if (!(LM.preview && LM.preview.isActive())) {
      if (m.title && (m.cover_url || m.source_app || m.inferred_title)) {
        metaCard.hidden = false;
        metaCard.classList.remove('is-preview-bar');
        metaCard.innerHTML = `
          ${m.cover_url ? `<img class="share-meta-thumb" src="${esc(m.cover_url)}" />` : ''}
          <div style="min-width:0;flex:1;">
            <div style="font-size:13.5px;font-weight:700;">${esc(m.title)}</div>
            <div style="font-size:12px;color:var(--text-2);">${esc(m.artist || '已自动识别歌曲信息')}${m.source_app ? ` · 来自 ${esc(m.source_app)}` : ''}</div>
          </div>
        `;
      } else {
        metaCard.hidden = true;
      }
    }

    const list = data.candidates || [];
    state.lastSmartCandidates = list;
    if (!list.length) {
      $('smart-results').innerHTML = `<div class="smart-empty">未在当前渠道搜到匹配音源，可点上方切换 <strong>YouTube / SoundCloud</strong> 或微调关键词重试。</div>`;
      return;
    }

    const previewWarn = data.preview_error
      ? `<div style="font-size:12px;color:var(--text-2);padding:4px 2px 8px;">${esc(data.preview_error)}</div>`
      : '';

    $('smart-results').innerHTML =
      previewWarn +
      list
        .map((c, idx) => {
          const verBadges = (c.version_tags || []).length
            ? `<span class="cand-ver-tag">${esc((c.version_tags || []).join(' / '))}</span>`
            : '';
          const libTag = c.in_library
            ? `<span class="cand-inlib-tag">已入库</span>`
            : '';
          const savedWl = LM.preview && LM.preview.isInWatchlist(c.url);
          return `
            <div class="share-cand-item" data-cand-idx="${idx}">
              <button type="button" class="share-cand-thumb-wrap" data-preview-url="${esc(c.url)}" data-cand-idx="${idx}" title="点击在线试听" aria-label="试听 ${esc(c.parsed_title || c.title)}">
                ${c.thumbnail ? `<img class="share-cand-thumb" src="${esc(c.thumbnail)}" referrerpolicy="no-referrer" alt="" />` : `<div class="share-cand-thumb"></div>`}
                <span class="cand-pv-mask" aria-hidden="true"><span class="cand-pv-ico">▶</span></span>
              </button>
              <div class="share-cand-info">
                <div class="share-cand-title" title="${esc(c.title)}">${esc(c.display_title || c.parsed_title || c.title)} ${verBadges} ${libTag}</div>
                <div class="share-cand-sub">${esc(c.parsed_artist || c.uploader || '公开频道')} · ${esc(c.platform || '')}${c.duration ? ` · ${fmtTime(c.duration)}` : ''}${c.format_note ? ` · ${esc(c.format_note)}` : ''}</div>
              </div>
              <div class="share-cand-ops">
                <button type="button" class="cand-wl-btn ${savedWl ? 'active' : ''}" data-wl-idx="${idx}" title="${savedWl ? '已加入待收录' : '暂存至待收录清单'}" aria-label="待收录">
                  <svg viewBox="0 0 24 24" fill="${savedWl ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.9"><path d="M19 21l-7-5-7 5V5a2 2 0 012-2h10a2 2 0 012 2z"/></svg>
                </button>
                <button class="am-btn-red btn-xs" data-pick-cand="${esc(c.url)}" data-cand-idx="${idx}" data-cand-title="${esc(c.title)}" data-cand-uploader="${esc(c.uploader || '')}" data-parsed-title="${esc(c.parsed_title || '')}" ${c.in_library && c.matched_track_id ? `data-inlib-track-id="${esc(c.matched_track_id)}"` : ''}>${c.in_library ? '已入库' : '+ 获取'}</button>
              </div>
            </div>
          `;
        })
        .join('');
    if (LM.preview) LM.preview.syncCardPlayIndicators();
  }

  async function runSmartQuery(customText = null) {
    const text = (customText !== null ? customText : $('smart-input').value).trim();
    if (!text) return toast('请输入歌名、一句歌词、链接，或粘贴截图');
    if (customText !== null) $('smart-input').value = text;
    if (LM.preview) {
      LM.preview.closeHistoryDrawer();
      LM.preview.recordSearchQuery(text);
    }
    const btn = $('btn-smart-go');
    btn.disabled = true;
    btn.textContent = '搜索中...';
    $('smart-multip-bar').hidden = true;
    $('smart-results').innerHTML = `<div class="smart-empty">正在识别并检索可试听音源...</div>`;

    try {
      const res = await fetch('/api/smart/resolve', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, source: state.smartSource }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || '解析失败');

      if (data.mode === 'direct_url') {
        state.pendingDirectText = data.text;
        state.pendingDirectHint = data.share_hint || '';
        state.pendingDirectPlatform = data.platform || '';
        if (!(LM.preview && LM.preview.isActive())) $('smart-meta-bar').hidden = true;
        const pLabel = data.platform_label || '视频链接';
        if (data.page_count > 1) {
          $('smart-multip-text').textContent = `检测到该 ${pLabel} 链接包含 ${data.page_count} 个分 P / 合集音轨`;
          $('smart-multip-bar').hidden = false;
          $('smart-results').innerHTML = `<div class="smart-empty">请选择上方「仅获取第 1 首」或「全部批量获取」</div>`;
        } else {
          const countDesc = data.url_count > 1 ? `已识别 ${data.url_count} 条链接` : `已识别 ${pLabel} 链接`;
          const hintBtn = data.share_hint
            ? `<div style="margin-top:10px;"><button type="button" class="am-btn-glass btn-xs" data-fallback-search="${esc(data.share_hint)}">改为用标题「${esc(data.share_hint.slice(0, 20))}」搜其他音源</button></div>`
            : '';
          $('smart-results').innerHTML = `<div class="smart-empty"><div>${esc(countDesc)}，正在后台极速抓取最高无损音频...</div>${hintBtn}</div>`;
          submitExtractTask(data.text, false, null, data.share_hint || '');
        }
        return;
      }

      // 单条链接预览模式与常规搜索统一展示候选卡片与在线试听入口，由用户决定是否获取
      renderSmartSearchResult(data);
    } catch (e) {
      $('smart-results').innerHTML = `<div class="smart-empty" style="color:var(--accent);">${esc(e.message)}</div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = '搜索';
    }
  }

  function showOcrInstallCard(titleText, descText, isError = false) {
    const card = $('smart-ocr-install-card');
    if (!card) return;
    card.hidden = false;
    $('ocr-install-title').textContent = titleText || '开启本地离线识图找歌';
    $('ocr-install-desc').textContent =
      descText ||
      '首次使用截图识字需自动安装一次免费离线引擎（约 45 MB），图片全程仅在你的电脑本地识别、保护隐私，无需任何命令行操作。';
    const btn = $('btn-install-ocr');
    btn.disabled = false;
    btn.textContent = isError ? '重新尝试一键安装' : '一键安装识图功能';
    if (isError) $('btn-toggle-ocr-log').hidden = false;
  }

  function hideOcrInstallCard() {
    const card = $('smart-ocr-install-card');
    if (card) card.hidden = true;
    if (state.ocrInstallTimer) {
      clearInterval(state.ocrInstallTimer);
      state.ocrInstallTimer = null;
    }
  }

  async function runOcrBase64(b64) {
    if (!b64) return;
    $('modal-extract').hidden = false;
    hideOcrInstallCard();
    $('smart-ocr-bar').hidden = false;
    $('smart-ocr-thumb').src = b64;
    $('smart-ocr-label').textContent = '正在本地高精度识别截图中的歌名与歌词...';
    $('smart-ocr-chips').innerHTML = '';
    $('smart-results').innerHTML = `<div class="smart-empty">正在识图并自动匹配歌曲，请稍候...</div>`;
    try {
      const res = await fetch('/api/smart/ocr', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image_base64: b64, source: state.smartSource }),
      });
      const data = await res.json();
      if (data.need_install === 'ocr') {
        state.ocrInstalled = false;
        state.pendingOcrB64 = b64;
        $('smart-ocr-label').textContent = '已收到你的截图，点下方红色按钮装好识图功能后会自动为你识别搜歌：';
        $('smart-results').innerHTML = '';
        showOcrInstallCard(
          '一键开启截图识字找歌',
          '首次使用需要自动下载一次离线文字识别引擎（约 45 MB），装好后会自动识别你刚刚放进来的这张截图，无需任何命令行。'
        );
        return;
      }
      if (!res.ok) throw new Error(data.error || '识图失败');

      state.ocrInstalled = true;
      state.pendingOcrB64 = '';
      const lines = data.detected_lines || [];
      $('smart-ocr-label').textContent = lines.length
        ? '已从截图识别以下文字（点击任意词可立刻切换搜歌）：'
        : '未能从图片中识别出有效歌名或歌词，请换一张更清晰的截图';
      $('smart-ocr-chips').innerHTML = lines
        .map((l) => `<button class="ocr-chip ${l === data.ocr_query ? 'active' : ''}" data-ocr-word="${esc(l)}">${esc(l)}</button>`)
        .join('');

      if (data.query) {
        $('smart-input').value = data.query;
        renderSmartSearchResult(data);
      } else {
        $('smart-results').innerHTML = `<div class="smart-empty">未识别到明确歌名，可以直接在上方输入歌名或一句歌词搜索。</div>`;
      }
    } catch (e) {
      $('smart-ocr-label').textContent = `识图出错：${e.message}`;
      $('smart-results').innerHTML = `<div class="smart-empty" style="color:var(--accent);">${esc(e.message)}</div>`;
    }
  }

  async function runOcrImageFile(file) {
    if (!file || !file.type.startsWith('image/')) return;
    $('modal-extract').hidden = false;
    const reader = new FileReader();
    reader.onload = () => runOcrBase64(String(reader.result || ''));
    reader.readAsDataURL(file);
  }

  async function startInstallOcrAddon() {
    const btn = $('btn-install-ocr');
    btn.disabled = true;
    btn.textContent = '正在自动安装（约 30~60 秒）...';
    $('btn-toggle-ocr-log').hidden = false;
    $('ocr-install-title').textContent = '正在为你自动安装本地识图引擎...';
    $('ocr-install-desc').textContent = '正在下载免费离线组件，全程自动完成，期间你也可以继续听歌。';

    try {
      const res = await fetch('/api/addon/ocr/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const st = await res.json();
      if (st.installed) {
        state.ocrInstalled = true;
        hideOcrInstallCard();
        toast('离线识图功能已就绪！');
        if (state.pendingOcrB64) runOcrBase64(state.pendingOcrB64);
        return;
      }
    } catch (e) {
      showOcrInstallCard('安装启动失败', e.message || '请检查本地音乐服务连接后重试', true);
      return;
    }

    if (state.ocrInstallTimer) clearInterval(state.ocrInstallTimer);
    state.ocrInstallTimer = setInterval(async () => {
      try {
        const st = await (await fetch('/api/addon/ocr/status')).json();
        if (st.message) $('ocr-install-desc').textContent = st.message;
        if (st.log) {
          const pre = $('ocr-install-log');
          pre.textContent = st.log;
          pre.scrollTop = pre.scrollHeight;
        }
        if (st.installed || st.status === 'done') {
          clearInterval(state.ocrInstallTimer);
          state.ocrInstallTimer = null;
          state.ocrInstalled = true;
          hideOcrInstallCard();
          toast('离线识图功能安装完成！');
          if (state.pendingOcrB64) {
            const b64 = state.pendingOcrB64;
            runOcrBase64(b64);
          } else {
            $('smart-results').innerHTML = `<div class="smart-empty">识图功能已就绪！现在点右上角 <strong>📷 识图</strong> 或直接 <strong>${PASTE_KEY_LABEL}</strong> 贴截图即可找歌。</div>`;
          }
        } else if (st.status === 'error') {
          clearInterval(state.ocrInstallTimer);
          state.ocrInstallTimer = null;
          showOcrInstallCard('识图功能安装未完成', st.message || '请检查网络连接后点击下方按钮重试。', true);
        }
      } catch {}
    }, 1200);
  }

  // ---------- 顶部双态胶囊切换 & 免费听歌识曲 / 短视频 BGM 识别引擎 ----------
  function showShazamInstallCard(titleText, descText, isError = false) {
    const card = $('smart-shazam-install-card');
    if (!card) return;
    card.hidden = false;
    $('shazam-install-title').textContent = titleText || '一键开启免费听歌识曲';
    $('shazam-install-desc').textContent =
      descText || '首次使用听歌识曲需自动安装一次免费开源指纹引擎（免注册、免 API Key、约 6 MB），无需任何命令行操作。';
    const btn = $('btn-install-shazam');
    if (btn) {
      btn.disabled = false;
      btn.textContent = isError ? '重新尝试一键安装' : '一键安装识曲引擎';
    }
    if (isError) $('btn-toggle-shazam-log').hidden = false;
  }

  function hideShazamInstallCard() {
    const card = $('smart-shazam-install-card');
    if (card) card.hidden = true;
    if (state.shazamInstallTimer) {
      clearInterval(state.shazamInstallTimer);
      state.shazamInstallTimer = null;
    }
  }

  function setRecUIState(mode, titleText, subText) {
    const orb = $('btn-rec-toggle');
    const actBtn = $('btn-rec-action');
    const titleEl = $('rec-status-title');
    const subEl = $('rec-status-sub');
    const coreEl = $('rec-orb-core');
    if (orb) orb.classList.toggle('is-listening', mode === 'listening');
    if (coreEl && mode !== 'listening') coreEl.style.setProperty('--rec-scale', '1');
    if (titleEl && titleText) titleEl.textContent = titleText;
    if (subEl && subText !== undefined) subEl.textContent = subText;
    if (actBtn) {
      if (mode === 'listening') {
        actBtn.disabled = false;
        actBtn.textContent = '⏹ 立即停止并识曲';
      } else if (mode === 'analyzing') {
        actBtn.disabled = true;
        actBtn.textContent = '正在比对音频指纹...';
      } else {
        actBtn.disabled = false;
        actBtn.textContent = '🎙️ 开始识曲';
      }
    }
  }

  function stopMicRecognize(silentCancel = false) {
    if (state.recStopTimer) { clearTimeout(state.recStopTimer); state.recStopTimer = null; }
    if (state.recCountdownTimer) { clearInterval(state.recCountdownTimer); state.recCountdownTimer = null; }
    if (state.recAnalyserRaf) { cancelAnimationFrame(state.recAnalyserRaf); state.recAnalyserRaf = null; }
    if (state.recAudioCtx) {
      try { state.recAudioCtx.close(); } catch {}
      state.recAudioCtx = null;
    }
    const mr = state.recMediaRecorder;
    state.recMediaRecorder = null;
    if (mr) {
      if (silentCancel) mr.onstop = null;
      if (mr.state && mr.state !== 'inactive') {
        try { mr.stop(); } catch {}
      }
    }
    if (state.recStream) {
      try { state.recStream.getTracks().forEach((t) => t.stop()); } catch {}
      state.recStream = null;
    }
    state.recRecording = false;
    if (silentCancel) {
      setRecUIState('idle', '轻点开始听歌识曲', '把手机/电脑靠近音乐播放源，约 6~8 秒自动识别歌名与高清封面');
    }
  }

  async function recognizeAudioBlob(blob, filename = 'clip.webm') {
    if (!blob || !blob.size) {
      setRecUIState('idle', '未采集到有效声音', '请检查麦克风权限后重新点击开始识曲，或直接上传录音/短视频片段');
      return;
    }
    hideShazamInstallCard();
    setRecUIState('analyzing', '正在识别音频指纹...', '正在匹配精准歌名、艺人并搜索高音质无损音源...');
    $('smart-results').innerHTML = `<div class="smart-empty">正在提取音频指纹并全网匹配曲目，请稍候...</div>`;
    try {
      const res = await fetch(`/api/smart/recognize?source=${encodeURIComponent(state.smartSource)}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Filename': encodeURIComponent(filename),
          'X-Source': state.smartSource,
        },
        body: blob,
      });
      const data = await res.json();
      if (data.need_install === 'shazam') {
        state.shazamInstalled = false;
        state.recPendingBlob = blob;
        state.recPendingName = filename;
        setRecUIState('idle', '需要安装免费听歌识曲引擎', '点击下方按钮自动装好后，将立刻为你识别这段音频');
        $('smart-results').innerHTML = '';
        showShazamInstallCard();
        return;
      }
      if (!res.ok) throw new Error(data.error || '识曲服务异常');

      state.shazamInstalled = true;
      state.recPendingBlob = null;
      if (!data.matched) {
        setRecUIState('idle', '暂未识别出清晰曲目', '请尽量靠近音乐音源（避开强烈人声嘈杂）再试一次，或上传短视频片段');
        $('smart-results').innerHTML = `<div class="smart-empty">未匹配到清晰音乐指纹，请靠近音源重试，或点左上角切换「搜索 · 识图」手动查找。</div>`;
        return;
      }

      const rec = data.recognized || {};
      setRecUIState(
        'idle',
        `✨ 已识别：《${rec.title || '未知曲目'}》`,
        `${rec.artist || ''}${rec.album ? ` · ${rec.album}` : ''}（已在下方为你匹配高音质音源，点「+ 获取」无损入库）`
      );
      if (rec.query) $('smart-input').value = rec.query;
      renderSmartSearchResult(data);
    } catch (e) {
      setRecUIState('idle', '识曲遇到一点问题', e.message || '请检查网络连接后重试');
      $('smart-results').innerHTML = `<div class="smart-empty" style="color:var(--accent);">${esc(e.message || '识曲失败')}</div>`;
    }
  }

  async function startMicRecognize() {
    if (state.recRecording) {
      stopMicRecognize(false);
      return;
    }
    if (!state.shazamInstalled) {
      showShazamInstallCard();
      setRecUIState('idle', '首次使用需安装免费识曲引擎', '点下方红色按钮 15 秒即可自动装好，无需任何命令行');
      return;
    }
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || typeof MediaRecorder === 'undefined') {
      const isHttpLan = location.protocol === 'http:' && !['localhost', '127.0.0.1'].includes(location.hostname);
      setRecUIState(
        'idle',
        isHttpLan ? '局域网 HTTP 模式限制直接开麦' : '当前浏览器暂不支持实时录音',
        isHttpLan
          ? '请直接点击下方「🎬 上传录音 / 短视频识 BGM」，或使用「一键分享」的外网 HTTPS 链接即可实时开麦识曲！'
          : '请点击下方「🎬 上传录音 / 短视频识 BGM」直接识别音频或视频片段。'
      );
      return;
    }

    // 识曲时自动暂停本地正在放的歌，防止录进自己放的歌互相干扰
    if (!audio.paused) smoothPause();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true },
      });
      state.recStream = stream;
      state.recRecording = true;

      // 优先选择兼容度最好的音频封装格式
      const mimeCands = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
      const chosenMime = mimeCands.find((m) => MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(m)) || '';
      const chunks = [];
      const mr = chosenMime ? new MediaRecorder(stream, { mimeType: chosenMime }) : new MediaRecorder(stream);
      state.recMediaRecorder = mr;

      mr.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      mr.onstop = () => {
        const type = mr.mimeType || chosenMime || 'audio/webm';
        const ext = type.includes('mp4') ? 'm4a' : (type.includes('ogg') ? 'ogg' : 'webm');
        const blob = new Blob(chunks, { type });
        stopMicRecognize(true);
        recognizeAudioBlob(blob, `mic_capture.${ext}`);
      };

      // 实时环境音量声波律动（驱动中间蓝光球随音乐节奏起伏）
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const srcNode = ctx.createMediaStreamSource(stream);
          const analyser = ctx.createAnalyser();
          analyser.fftSize = 256;
          srcNode.connect(analyser);
          state.recAudioCtx = ctx;
          const buf = new Uint8Array(analyser.frequencyBinCount);
          const coreEl = $('rec-orb-core');
          const tickWave = () => {
            if (!state.recRecording) return;
            analyser.getByteTimeDomainData(buf);
            let sum = 0;
            for (let i = 0; i < buf.length; i++) {
              const v = (buf[i] - 128) / 128;
              sum += v * v;
            }
            const rms = Math.sqrt(sum / buf.length);
            const scale = 1 + Math.min(0.24, rms * 1.65);
            if (coreEl) coreEl.style.setProperty('--rec-scale', scale.toFixed(3));
            state.recAnalyserRaf = requestAnimationFrame(tickWave);
          };
          state.recAnalyserRaf = requestAnimationFrame(tickWave);
        }
      } catch {}

      mr.start(250);
      let leftSec = 7;
      setRecUIState('listening', `正在聆听周围音乐... ${leftSec}s`, '请靠近音响或手机播放源，也可随时点中间按钮立即识别');
      state.recCountdownTimer = setInterval(() => {
        leftSec--;
        if (leftSec > 0 && state.recRecording) {
          setRecUIState('listening', `正在聆听周围音乐... ${leftSec}s`, '请靠近音响或手机播放源，也可随时点中间按钮立即识别');
        }
      }, 1000);
      state.recStopTimer = setTimeout(() => {
        if (state.recRecording) stopMicRecognize(false);
      }, 7200);
    } catch (err) {
      stopMicRecognize(true);
      const denied = err && (err.name === 'NotAllowedError' || err.name === 'PermissionDeniedError');
      setRecUIState(
        'idle',
        denied ? '未获得麦克风权限' : '无法启动麦克风',
        denied
          ? '请在浏览器地址栏允许麦克风权限后再试，或直接点下方「上传录音 / 短视频识 BGM」'
          : (err && err.message) || '请尝试上传录音或短视频片段识曲'
      );
    }
  }

  async function startInstallShazamAddon() {
    const btn = $('btn-install-shazam');
    btn.disabled = true;
    btn.textContent = '正在自动安装（约 15~30 秒）...';
    $('btn-toggle-shazam-log').hidden = false;
    $('shazam-install-title').textContent = '正在自动安装免费听歌识曲引擎...';
    $('shazam-install-desc').textContent = '正在下载开源音频指纹组件（shazamio），全程自动完成。';

    try {
      const res = await fetch('/api/addon/shazam/install', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const st = await res.json();
      if (st.installed) {
        state.shazamInstalled = true;
        hideShazamInstallCard();
        toast('听歌识曲引擎已就绪！');
        if (state.recPendingBlob) {
          const b = state.recPendingBlob;
          const n = state.recPendingName;
          state.recPendingBlob = null;
          recognizeAudioBlob(b, n);
        } else {
          startMicRecognize();
        }
        return;
      }
    } catch (e) {
      showShazamInstallCard('安装启动失败', e.message || '请检查本地服务连接后重试', true);
      return;
    }

    if (state.shazamInstallTimer) clearInterval(state.shazamInstallTimer);
    state.shazamInstallTimer = setInterval(async () => {
      try {
        const st = await (await fetch('/api/addon/shazam/status')).json();
        if (st.message) $('shazam-install-desc').textContent = st.message;
        if (st.log) {
          const pre = $('shazam-install-log');
          pre.textContent = st.log;
          pre.scrollTop = pre.scrollHeight;
        }
        if (st.installed || st.status === 'done') {
          clearInterval(state.shazamInstallTimer);
          state.shazamInstallTimer = null;
          state.shazamInstalled = true;
          hideShazamInstallCard();
          toast('听歌识曲引擎安装完成！');
          if (state.recPendingBlob) {
            const b = state.recPendingBlob;
            const n = state.recPendingName;
            state.recPendingBlob = null;
            recognizeAudioBlob(b, n);
          } else {
            startMicRecognize();
          }
        } else if (st.status === 'error') {
          clearInterval(state.shazamInstallTimer);
          state.shazamInstallTimer = null;
          showShazamInstallCard('识曲引擎安装未完成', st.message || '请检查网络后重试', true);
        }
      } catch {}
    }, 1200);
  }

  function setSmartTab(tab, autoStartRec = false) {
    state.smartTab = tab === 'recognize' ? 'recognize' : 'search';
    const isRec = state.smartTab === 'recognize';
    const pill = $('smart-mode-pill');
    if (pill) {
      pill.querySelectorAll('[data-smart-tab]').forEach((b) => {
        const act = b.dataset.smartTab === state.smartTab;
        b.classList.toggle('active', act);
        b.setAttribute('aria-selected', act ? 'true' : 'false');
      });
    }
    setHidden('smart-panel-search', isRec);
    setHidden('smart-panel-recognize', !isRec);
    const tip = $('smart-tip');
    if (tip) {
      tip.textContent = isRec
        ? '识别出歌曲后，将自动在左侧选中的平台为你查找无损音源'
        : '支持搜歌名、贴截图、丢链接，或点右侧胶囊「一键识曲」';
    }
    const emptyEl = $('smart-results') && $('smart-results').querySelector('.smart-empty');
    if (emptyEl) {
      emptyEl.innerHTML = isRec
        ? `<div class="smart-empty-icons">🎙️ · 🎵 · ✨</div><div>识别出歌曲后，这里会自动呈现官方高清封面与高音质无损音源</div>`
        : `<div class="smart-empty-icons">♫ · 📷 · 🔗</div><div>想听什么直接打歌名或一句歌词，也可以把听歌/视频截图直接 <strong>${PASTE_KEY_LABEL}</strong> 贴进来</div>`;
    }
    if (!isRec) {
      stopMicRecognize(true);
      setTimeout(() => { const inp = $('smart-input'); if (inp) inp.focus(); }, 30);
    } else if (autoStartRec) {
      startMicRecognize();
    }
  }

  function syncFullScanUI(st) {
    const running = !!(st && st.running);
    state.fullScanRunning = running;
    const msg = (st && st.message) || '';
    const onbBtn = $('btn-onboard-scan-all');
    const onbDesc = $('onboard-scan-desc');
    const modalBtn = $('btn-modal-scan-all');
    const modalDesc = $('modal-full-scan-desc');
    const sideBtn = $('btn-side-scan-all');
    const sideTitle = $('side-scan-title');
    const sideSub = $('side-scan-sub');

    if (onbBtn) {
      onbBtn.disabled = running;
      onbBtn.textContent = running ? '正在扫描本机音频...' : '🔍 一键扫描本机所有音频';
    }
    if (onbDesc && msg) onbDesc.textContent = msg;
    if (modalBtn) {
      modalBtn.disabled = running;
      modalBtn.textContent = running ? '扫描中...' : '🔍 一键扫描本机音频';
    }
    if (modalDesc && msg) modalDesc.textContent = msg;
    if (sideBtn) {
      sideBtn.disabled = running;
      sideBtn.classList.toggle('is-scanning', running);
    }
    if (sideTitle) sideTitle.textContent = running ? '正在扫描...' : '全盘扫描';
    if (sideSub) {
      if (running && st) {
        sideSub.textContent = `已查 ${st.scanned_dirs || 0} 目录 · ${st.found_files || 0} 首`;
      } else {
        sideSub.textContent = '自动找本地歌';
      }
    }
  }

  async function startFullLocalScan() {
    if (state.fullScanRunning) {
      toast('正在全盘扫描本机音频，请稍候...');
      return;
    }
    syncFullScanUI({ running: true, message: '正在全盘扫描电脑里的音乐文件，请稍候几秒...' });
    toast('开始自动扫描电脑本地所有音频...');
    try {
      const res = await fetch('/api/scan/all/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      });
      const st = await res.json();
      if (!res.ok) throw new Error(st.error || '启动全盘扫描失败');
      syncFullScanUI(st);
    } catch (e) {
      syncFullScanUI({ running: false, message: e.message || '启动扫描失败' });
      toast(e.message || '启动扫描失败');
      return;
    }

    if (state.fullScanTimer) clearInterval(state.fullScanTimer);
    state.fullScanTimer = setInterval(async () => {
      try {
        const st = await (await fetch('/api/scan/all/status')).json();
        syncFullScanUI(st);
        if (!st.running) {
          clearInterval(state.fullScanTimer);
          state.fullScanTimer = null;
          await loadLibrary(true, true);
          if (!$('modal-folders').hidden) openFoldersModal();
          toast(st.message || '全盘扫描完成！');
        }
      } catch {}
    }, 600);
  }

  function setMobileLyricsFocus(onFocus) {
    state.mobileLyricsFocus = !!onFocus;
    $('immersive-overlay').classList.toggle('mobile-lyrics-focus', state.mobileLyricsFocus);
    const b = $('btn-imm-mobile-lyrics');
    if (b) {
      b.classList.toggle('active', state.mobileLyricsFocus);
      b.setAttribute('aria-pressed', String(state.mobileLyricsFocus));
    }
    if (state.mobileLyricsFocus) setTimeout(() => syncLyricsFrame(true), 60);
  }

  function openImmersive(showLyrics = false) {
    if (!state.currentTrack) return toast(t('player.noTrack', '请先选择一首歌曲播放'));
    const ov = $('immersive-overlay');
    const wasHidden = ov.hidden;
    ov.style.transform = '';
    if (LM.motion) LM.motion.openPanelAnimated(ov);
    else ov.hidden = false;
    const defDisp = LM.settings ? LM.settings.getPrefs().lyricsDefaultDisplay : 'disc';
    setMobileLyricsFocus(showLyrics === true || defDisp === 'lyrics');
    applyDiscModeUI();
    if (wasHidden) pushUiHistory('immersive');
    setTimeout(() => syncLyricsFrame(true), 60);
  }

  function closeImmersive() {
    if (state.standbyMode) setStandbyMode(false);
    const ov = $('immersive-overlay');
    const reset = () => {
      ov.style.transform = '';
      setMobileLyricsFocus(false);
    };
    if (LM.motion) {
      LM.motion.closePanelAnimated(ov, 'is-entered', 320, reset);
    } else {
      ov.hidden = true;
      reset();
    }
    popUiHistoryTag('immersive');
  }

  // ---------- 全部事件绑定 ----------
  function bindEvents() {
    applyTheme(state.theme);
    applySidebarCollapsed(state.sidebarCollapsed);
    const flipTheme = (e) => {
      const next = state.theme === 'dark' ? 'light' : 'dark';
      const originBtn = e && e.currentTarget ? e.currentTarget : $('btn-theme');
      if (LM.settings && LM.settings.setThemePreference) {
        LM.settings.setThemePreference(next, originBtn);
      } else if (LM.motion) {
        LM.motion.switchThemeAnimated(next, applyTheme, originBtn);
      } else {
        applyTheme(next);
      }
    };
    $('btn-theme').addEventListener('click', flipTheme);
    $('btn-mobile-theme').addEventListener('click', flipTheme);

    // 点击左上角 Logo 丝滑完全收起 / 展开左侧栏（桌面与平板横屏生效，手机端则收起抽屉）
    on('btn-sidebar-collapse', 'click', () => {
      if (window.innerWidth <= 760) {
        $('am-sidebar').classList.remove('open');
        $('sidebar-scrim').hidden = true;
      } else {
        applySidebarCollapsed(!state.sidebarCollapsed);
      }
    });
    on('btn-sidebar-expand', 'click', () => applySidebarCollapsed(false));

    // 手机 / 平板物理返回键与边缘侧滑返回支持（单层哨兵防历史堆积）
    window.addEventListener('popstate', () => {
      state.uiHistoryDepth = 0;
      const handled = handleUiBackNavigation();
      if (handled && hasAnyOpenOverlay()) {
        try {
          state.uiHistoryDepth = 1;
          history.pushState({ lmGuard: true }, '');
        } catch {}
      }
    });

    // 侧栏切换
    $('am-sidebar').addEventListener('click', (e) => {
      const item = e.target.closest('.side-item');
      if (!item) return;
      state.view = item.dataset.view;
      state.viewParam = item.dataset.param || '';
      state.search = '';
      $('search-input').value = '';
      if (state.view === 'playlist') {
        state.playlistTempSortBy = 'default';
      }
      renderSidebarDynamic();
      renderView();
      $('am-sidebar').classList.remove('open');
      $('sidebar-scrim').hidden = true;
    });

    $('btn-mobile-sidebar').addEventListener('click', () => {
      const open = !$('am-sidebar').classList.contains('open');
      $('am-sidebar').classList.toggle('open', open);
      $('sidebar-scrim').hidden = !open;
      if (open) pushUiHistory('sidebar');
    });
    $('sidebar-scrim').addEventListener('click', () => {
      $('am-sidebar').classList.remove('open');
      $('sidebar-scrim').hidden = true;
    });

    let mobileSearchCollapseTimer = null;
    $('search-input').addEventListener('input', (e) => {
      state.search = e.target.value;
      renderView();
      // 手机端输入搜索出现结果后合理自动收起侧栏，避免遮挡结果列表
      if (window.innerWidth <= 760 && state.search.trim()) {
        clearTimeout(mobileSearchCollapseTimer);
        mobileSearchCollapseTimer = setTimeout(() => {
          if ($('am-sidebar').classList.contains('open') && state.search.trim()) {
            $('am-sidebar').classList.remove('open');
            $('sidebar-scrim').hidden = true;
          }
        }, 700);
      }
    });
    $('search-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && window.innerWidth <= 760 && state.search.trim()) {
        $('am-sidebar').classList.remove('open');
        $('sidebar-scrim').hidden = true;
        $('search-input').blur();
      } else if (e.key === 'Escape') {
        // 搜索框按 Escape 优先关闭当前菜单或弹窗，再退出多选，最后清空搜索
        if (!$('ctx-menu').hidden || Array.from(document.querySelectorAll('.am-modal-bg')).some((m) => !m.hidden)) {
          e.preventDefault();
          handleUiBackNavigation();
          return;
        }
        if (LM.selection && LM.selection.state.active) {
          e.preventDefault();
          LM.selection.exit();
          return;
        }
        if (state.search) {
          state.search = '';
          $('search-input').value = '';
          renderView();
        }
      }
    });

    // 排序控件事件（区分普通视图持久化偏好与歌单视图临时排序）
    on('sort-by-select', 'change', (e) => {
      const val = e.target.value;
      const isPlaylist = !state.search.trim() && state.view === 'playlist';
      if (isPlaylist) {
        state.playlistTempSortBy = val;
      } else {
        state.sortBy = val;
        localStorage.setItem('am_sort_by', val);
        if (val === 'title' || val === 'artist' || val === 'album') {
          state.sortDir = 'asc';
          localStorage.setItem('am_sort_dir', 'asc');
        } else if (val === 'added' || val === 'quality') {
          state.sortDir = 'desc';
          localStorage.setItem('am_sort_dir', 'desc');
        }
      }
      renderView();
    });
    on('btn-sort-dir', 'click', () => {
      const isPlaylist = !state.search.trim() && state.view === 'playlist';
      if (isPlaylist) {
        state.playlistTempSortDir = state.playlistTempSortDir === 'asc' ? 'desc' : 'asc';
      } else {
        state.sortDir = state.sortDir === 'asc' ? 'desc' : 'asc';
        localStorage.setItem('am_sort_dir', state.sortDir);
      }
      renderView();
    });
    on('btn-sort-pl-reset', 'click', () => {
      state.playlistTempSortBy = 'default';
      renderView();
    });

    $('btn-play-view').addEventListener('click', () => {
      if (state.currentList.length) startPlaybackFromList(state.currentList, 0);
    });
    $('btn-shuffle-view').addEventListener('click', () => {
      if (!state.currentList.length) return;
      state.shuffle = true;
      localStorage.setItem('am_shuffle', '1');
      syncTransportModes();
      startPlaybackFromList(state.currentList, Math.floor(Math.random() * state.currentList.length));
    });
    $('btn-rescan').addEventListener('click', () => loadLibrary(true, false));

    // 一键补全整库高清封面与精准歌词（防重锁 + 锁定按钮宽度不抖动）
    $('btn-enrich-all').addEventListener('click', () => {
      const btn = $('btn-enrich-all');
      const run = async () => {
        toast('正在为缺失封面与歌词的歌曲联网匹配，请稍候...');
        const res = await fetch('/api/enrich-all', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        if (!res.ok) throw new Error('补全失败');
        const data = await res.json();
        state.coverBust = Date.now();
        await loadLibrary(true, true);
        if (state.currentTrack) loadLyrics(state.currentTrack, false);
        toast(`补全完成：新增封面 ${data.covers_found} 张 · 精准歌词 ${data.lyrics_found} 首`);
      };
      if (LM.motion) {
        LM.motion.guardAction('enrich-all', btn, run).catch(() => toast('补全失败，请检查网络连接'));
      } else {
        run().catch(() => toast('补全失败，请检查网络连接'));
      }
    });

    $('btn-usb-sync-top').addEventListener('click', () => {
      const list = state.currentList.filter((t) => t.source_type !== 'usb');
      if (!list.length) return toast('当前列表没有可导出到 U 盘的电脑歌曲');
      openUsbExportModal(list.map((t) => t.id), `将当前列表中的 ${list.length} 首歌曲导出到 U 盘 Music 文件夹`);
    });

    // 主区点击委托
    $('content-area').addEventListener('click', (e) => {
      const onboardBtn = e.target.closest('[data-onboard]');
      if (onboardBtn) {
        e.stopPropagation();
        const act = onboardBtn.dataset.onboard;
        if (act === 'reconnect') {
          loadServerInfo();
          loadLibrary(true, false);
        } else if (act === 'extract') $('btn-open-extract').click();
        else if (act === 'scan-all') startFullLocalScan();
        else if (act === 'import') $('btn-import-local').click();
        else if (act === 'folders') $('btn-open-folders').click();
        else if (act === 'connect') $('btn-open-connect').click();
        return;
      }
      const favBtn = e.target.closest('[data-act="fav"]');
      if (favBtn) { e.stopPropagation(); toggleFavorite(favBtn.dataset.id, favBtn); return; }
      const moreBtn = e.target.closest('[data-act="more"]');
      if (moreBtn) { e.stopPropagation(); openContextMenu(moreBtn.dataset.id, moreBtn); return; }
      const locBtn = e.target.closest('[data-act="locate-shelf"]');
      if (locBtn) {
        e.stopPropagation();
        locateTrackInShelf(locBtn.dataset.tid);
        return;
      }
      const playWallBtn = e.target.closest('[data-act="play-wall"]');
      if (playWallBtn) {
        e.stopPropagation();
        const widx = Number(playWallBtn.dataset.wallIdx);
        const rec = (state.wallRecords || state.shelfRecords)[widx];
        if (rec && rec.tracks.length) {
          const isCurRec = state.currentTrack && rec.tracks.some((t) => t.id === state.currentTrack.id);
          if (isCurRec) audio.paused ? smoothPlay() : smoothPause();
          else startPlaybackFromList(rec.tracks, 0);
        }
        return;
      }
      const playRecBtn = e.target.closest('[data-act="play-rec"]');
      if (playRecBtn) {
        e.stopPropagation();
        const ridx = Number(playRecBtn.dataset.recIdx);
        const rec = state.shelfRecords[ridx];
        if (rec && rec.tracks.length) {
          const isCurRec = state.currentTrack && rec.tracks.some((t) => t.id === state.currentTrack.id);
          if (isCurRec) audio.paused ? smoothPlay() : smoothPause();
          else startPlaybackFromList(rec.tracks, 0);
        }
        return;
      }
      const recCard = e.target.closest('[data-rec-idx]');
      if (recCard) {
        const ridx = Number(recCard.dataset.recIdx);
        const sourceList = recCard.dataset.wallIdx !== undefined ? (state.wallRecords || state.shelfRecords) : state.shelfRecords;
        const rec = sourceList[ridx];
        if (rec) openVinylShowcase(rec, null, ridx);
        return;
      }
      const row = e.target.closest('[data-idx]');
      if (!row) return;
      const idx = Number(row.dataset.idx);
      const clicked = state.currentList[idx];
      if (!clicked) return;
      if (LM.selection && LM.selection.handleItemClick(clicked.id, e)) return;
      if (state.currentTrack && state.currentTrack.id === clicked.id) {
        audio.paused ? smoothPlay() : smoothPause();
      } else {
        startPlaybackFromList(state.currentList, idx);
      }
    });

    // 上下文菜单点击
    $('ctx-menu').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-ctx]');
      if (!btn) return;
      const act = btn.dataset.ctx;
      const tid = $('ctx-menu').dataset.trackId;
      const tr = state.allTracks.find((x) => x.id === tid);
      closeContextMenu();
      if (!tr) return;

      if (act === 'play-next') insertPlayNext(tr);
      else if (act === 'locate-shelf') locateTrackInShelf(tid);
      else if (act === 'regen-art' || act === 'reset-brand') {
        const action = act === 'regen-art' ? 'regenerate' : 'reset_brand';
        const r = await fetch(`/api/track/${encodeURIComponent(tid)}/art-cover`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action }),
        });
        if (r.ok) {
          state.coverBust = Date.now();
          state.lastDockCoverKey = '';
          await loadLibrary(true, true);
          toast(act === 'regen-art' ? '已重新生成个性化封面配色' : '已恢复品牌默认封面');
        }
      } else if (act === 'sleep-timer') openSleepTimerModal();
      else if (act === 'ab-toggle' && LM.playbackPro) LM.playbackPro.setABPoint();
      else if (act === 'ab-clear' && LM.playbackPro) LM.playbackPro.clearAB();
      else if (act === 'mini-player' && LM.playbackPro) LM.playbackPro.toggleDesktopMiniPlayer();
      else if (act === 'open-playback-settings' && LM.settings) LM.settings.open('playback');
      else if (act === 'enqueue') {
        if (!state.queue.length) startPlaybackFromList([tr], 0);
        else { state.queue.push(tr); renderQueuePanel(); toast(`已加入待播清单：${tr.title}`); }
      } else if (act === 'select-track') {
        if (LM.selection) LM.selection.enter(tid);
      } else if (act === 'open-pl-picker') {
        if (LM.selection) LM.selection.openPlaylistPicker([tid]);
      } else if (act === 'exclude-track') {
        if (LM.selection) LM.selection.excludeTracksFromLibrary([tid]);
      } else if (act === 'fav') toggleFavorite(tid);
      else if (act === 'enrich') enrichSingleTrack(tid);
      else if (act === 'edit') openEditModal(tr);
      else if (act === 'delete') openDeleteModal(tr);
      else if (act === 'dl') toast('正在准备文件下载...');
      else if (act === 'usb-export') openUsbExportModal([tid], `将《${tr.title}》导出到 U 盘`);
      else if (act === 'usb-import') {
        toast('正在从 U 盘复制到电脑资料库...');
        const r = await fetch('/api/usb/import', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ track_id: tid }) });
        if (r.ok) { await loadLibrary(true, true); toast(`已永久导入电脑：${tr.title}`); }
      } else if (act === 'add-pl') {
        await fetch(`/api/playlists/${btn.dataset.pid}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'add', track_id: tid }) });
        await loadLibrary(false, true);
        toast('已添加到播放列表');
      } else if (act === 'rm-pl') {
        await fetch(`/api/playlists/${btn.dataset.pid}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'remove', track_id: tid }) });
        await loadLibrary(false, true);
        toast('已从歌单移除');
      }
    });

    on('ctx-scrim', 'click', closeContextMenu);
    document.addEventListener('click', (e) => {
      if (!$('ctx-menu').hidden && !e.target.closest('#ctx-menu') && !e.target.closest('[data-act="more"]') && !e.target.closest('[data-sc-more]') && !e.target.closest('#imm-more-btn')) {
        closeContextMenu();
      }
    });

    // 播控（未播歌时在 3D 唱片架自动播正中聚焦的那张磁带卡，而非总跳第 1 张）
    const togglePlay = () => {
      if (!state.currentTrack) {
        if (isShelfActive() && state.shelfRecords.length) {
          const realIdx = wrapIdx(Math.round(state.shelfFocus), state.shelfRecords.length);
          const rec = state.shelfRecords[realIdx];
          if (rec && rec.tracks && rec.tracks.length) {
            startPlaybackFromList(rec.tracks, 0);
            return;
          }
          if (state.isDemoShelf) {
            startPlaybackFromList([getOrCreateDemoTrack()], 0);
            return;
          }
        }
        if (state.currentList.length) startPlaybackFromList(state.currentList, 0);
        return;
      }
      audio.paused ? smoothPlay() : smoothPause();
    };
    $('btn-play').addEventListener('click', togglePlay);
    on('btn-mobile-play', 'click', (e) => { e.stopPropagation(); togglePlay(); });
    on('btn-mobile-next', 'click', (e) => { e.stopPropagation(); playNext(1); });
    $('imm-play').addEventListener('click', togglePlay);
    $('btn-prev').addEventListener('click', () => playNext(-1));
    $('imm-prev').addEventListener('click', () => playNext(-1));
    $('btn-next').addEventListener('click', () => playNext(1));
    $('imm-next').addEventListener('click', () => playNext(1));

    const syncTransportModes = () => {
      $('btn-shuffle').classList.toggle('active', state.shuffle);
      $('imm-shuffle').classList.toggle('active', state.shuffle);
      $('btn-repeat').classList.toggle('active', state.repeat !== 'off');
      $('imm-repeat').classList.toggle('active', state.repeat !== 'off');
      $('repeat-one-dot').hidden = state.repeat !== 'one';
    };
    syncTransportModes();
    const flipShuffle = () => {
      state.shuffle = !state.shuffle;
      localStorage.setItem('am_shuffle', state.shuffle ? '1' : '0');
      syncTransportModes();
      toast(state.shuffle ? '已开启随机播放' : '已关闭随机播放');
    };
    const flipRepeat = () => {
      const order = ['all', 'one', 'off'];
      state.repeat = order[(order.indexOf(state.repeat) + 1) % order.length];
      localStorage.setItem('am_repeat', state.repeat);
      syncTransportModes();
      toast({ all: '列表循环', one: '单曲循环', off: '关闭循环' }[state.repeat]);
    };
    $('btn-shuffle').addEventListener('click', flipShuffle);
    $('imm-shuffle').addEventListener('click', flipShuffle);
    $('btn-repeat').addEventListener('click', flipRepeat);
    $('imm-repeat').addEventListener('click', flipRepeat);

    $('dock-fav-btn').addEventListener('click', () => { if (state.currentTrack) toggleFavorite(state.currentTrack.id, $('dock-fav-btn')); });
    $('imm-fav').addEventListener('click', () => { if (state.currentTrack) toggleFavorite(state.currentTrack.id, $('imm-fav')); });
    $('imm-more-btn').addEventListener('click', (e) => {
      e.stopPropagation();
      if (state.currentTrack) openContextMenu(state.currentTrack.id, $('imm-more-btn'));
    });

    // 自定义液态进度条（底栏 & 全屏，纯 scaleX 零重排）
    const onSeekMove = (ratio) => {
      state.isSeeking = true;
      setProgressRatio(ratio);
      if (isFinite(audio.duration)) {
        const t = fmtTime(ratio * audio.duration);
        state.lastCurText = t;
        $('dock-cur').textContent = t;
        $('imm-cur').textContent = t;
      }
    };
    const onSeekCommit = (ratio) => {
      if (isFinite(audio.duration)) {
        audio.currentTime = ratio * audio.duration;
        updatePositionState();
        syncLyricsFrame(true);
      }
      state.isSeeking = false;
    };
    bindCustomSlider($('dock-slider'), onSeekMove, onSeekCommit);
    bindCustomSlider($('imm-slider'), onSeekMove, onSeekCommit);
    if (LM.motion) {
      LM.motion.attachSliderHoverPreview($('dock-slider'), () => audio.duration, fmtTime);
      LM.motion.attachSliderHoverPreview($('imm-slider'), () => audio.duration, fmtTime);
    }

    // 音量液态滑块（纯 scaleX，平板/手机交由系统物理音量键）
    if (!isTouchDevice) {
      audio.volume = state.volume;
    }
    $('vol-slider-fill').style.transform = `scaleX(${Math.max(0, Math.min(1, state.volume)).toFixed(4)})`;
    bindCustomSlider(
      $('vol-slider'),
      (ratio) => {
        state.volume = ratio;
        if (!isTouchDevice) audio.volume = ratio;
        $('vol-slider-fill').style.transform = `scaleX(${Math.max(0, Math.min(1, ratio)).toFixed(4)})`;
      },
      (ratio) => localStorage.setItem('am_volume', String(ratio.toFixed(2)))
    );

    // 沉浸全屏 + 光盘切换 + 竖屏双态歌词切换 + 下拉手势关闭 + 左右滑切歌 + 待机模式
    $('btn-open-lyrics').addEventListener('click', () => openImmersive(true));
    on('btn-imm-mobile-lyrics', 'click', () => setMobileLyricsFocus(!state.mobileLyricsFocus));
    on('imm-mobile-lyric-preview', 'click', () => setMobileLyricsFocus(true));
    $('btn-close-immersive').addEventListener('click', closeImmersive);

    // 手机底栏支持左右轻扫直接切歌，轻点展开沉浸歌词页
    let dockSwipeX = 0;
    let dockSwipeY = 0;
    let dockSwiped = false;
    const dockLeftEl = $('dock-open-immersive');
    if (dockLeftEl) {
      dockLeftEl.addEventListener('touchstart', (e) => {
        if (!e.touches || !e.touches[0]) return;
        dockSwipeX = e.touches[0].clientX;
        dockSwipeY = e.touches[0].clientY;
        dockSwiped = false;
      }, { passive: true });
      dockLeftEl.addEventListener('touchend', (e) => {
        if (!e.changedTouches || !e.changedTouches[0]) return;
        const dx = e.changedTouches[0].clientX - dockSwipeX;
        const dy = e.changedTouches[0].clientY - dockSwipeY;
        if (Math.abs(dx) > 42 && Math.abs(dx) > Math.abs(dy) * 1.4 && state.currentTrack) {
          dockSwiped = true;
          playNext(dx < 0 ? 1 : -1);
          toast(dx < 0 ? '下一首' : '上一首');
        }
      }, { passive: true });
      dockLeftEl.addEventListener('click', () => {
        if (dockSwiped) { dockSwiped = false; return; }
        openImmersive();
      });
    }

    // 沉浸页手势：顶部/封面下拉收起 + 封面左右轻扫切歌 + 竖屏轻点封面切全屏歌词
    const immOv = $('immersive-overlay');
    let immTouchStartX = 0;
    let immTouchStartY = 0;
    let immPulling = false;
    immOv.addEventListener('touchstart', (e) => {
      if (!e.touches || !e.touches[0] || e.target.closest('.am-slider')) return;
      immTouchStartX = e.touches[0].clientX;
      immTouchStartY = e.touches[0].clientY;
      immPulling = false;
    }, { passive: true });
    immOv.addEventListener('touchmove', (e) => {
      if (!e.touches || !e.touches[0] || e.target.closest('.imm-lyrics-viewport') || e.target.closest('.am-slider')) return;
      const dx = e.touches[0].clientX - immTouchStartX;
      const dy = e.touches[0].clientY - immTouchStartY;
      if (dy > 16 && dy > Math.abs(dx) * 1.3) {
        immPulling = true;
        immOv.style.transition = 'none';
        immOv.style.transform = `translateY(${Math.min(260, dy * 0.8)}px)`;
      }
    }, { passive: true });
    immOv.addEventListener('touchend', (e) => {
      if (!immPulling) return;
      const dy = (e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientY : immTouchStartY) - immTouchStartY;
      immOv.style.transition = 'transform 0.24s cubic-bezier(0.22, 1, 0.36, 1)';
      if (dy > 84) {
        closeImmersive();
      } else {
        immOv.style.transform = '';
      }
      immPulling = false;
    }, { passive: true });

    const artStage = $('imm-artwork-stage');
    if (artStage) {
      let artX = 0;
      let artY = 0;
      let artSwiped = false;
      artStage.addEventListener('touchstart', (e) => {
        if (!e.touches || !e.touches[0]) return;
        artX = e.touches[0].clientX;
        artY = e.touches[0].clientY;
        artSwiped = false;
      }, { passive: true });
      artStage.addEventListener('touchend', (e) => {
        if (!e.changedTouches || !e.changedTouches[0]) return;
        const dx = e.changedTouches[0].clientX - artX;
        const dy = e.changedTouches[0].clientY - artY;
        if (Math.abs(dx) > 48 && Math.abs(dx) > Math.abs(dy) * 1.4) {
          artSwiped = true;
          playNext(dx < 0 ? 1 : -1);
        }
      }, { passive: true });
      artStage.addEventListener('click', () => {
        if (state.standbyMode) return;
        if (artSwiped) { artSwiped = false; return; }
        setMobileLyricsFocus(!state.mobileLyricsFocus);
      });
    }

    $('btn-toggle-disc-mode').addEventListener('click', () => {
      state.discMode = !state.discMode;
      localStorage.setItem('am_disc_mode', state.discMode ? 'disc' : 'square');
      applyDiscModeUI();
    });
    $('btn-toggle-standby').addEventListener('click', () => setStandbyMode(!state.standbyMode));
    $('immersive-overlay').addEventListener('pointerdown', pokeStandbyUI);
    $('immersive-overlay').addEventListener('pointermove', pokeStandbyUI);

    // 歌词点击跳转、手动滚动暂停自动居中、偏移与速度微调、收纳工具 & 候选选择弹窗
    const lyricsVp = $('imm-lyrics');
    lyricsVp.addEventListener('wheel', () => { state.userScrollingLyricsUntil = Date.now() + 3500; }, { passive: true });
    lyricsVp.addEventListener('touchstart', () => { state.userScrollingLyricsUntil = Date.now() + 3500; }, { passive: true });
    lyricsVp.addEventListener('click', (e) => {
      const line = e.target.closest('.imm-lyric-line');
      if (!line) return;
      const rate = state.lyricsRate || 1.0;
      const start = Number(line.dataset.start) * rate + state.lyricsOffset;
      if (isFinite(start)) {
        state.userScrollingLyricsUntil = 0;
        audio.currentTime = Math.max(0, start);
        if (audio.paused) smoothPlay();
        syncLyricsFrame(true);
      }
    });

    const saveLyricsCalib = async () => {
      if (!state.currentTrack) return;
      syncLyricsCalibUI();
      syncLyricsFrame(true);
      await fetch(`/api/lyrics/${state.currentTrack.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ offset: state.lyricsOffset, rate: state.lyricsRate }),
      }).catch(() => {});
    };
    const shiftLyricsOffset = async (delta) => {
      if (!state.currentTrack || state.lyricsSyncMode !== 'synced') return;
      state.lyricsOffset = Math.round((state.lyricsOffset + delta) * 10) / 10;
      await saveLyricsCalib();
    };
    const shiftLyricsRate = async (delta) => {
      if (!state.currentTrack || state.lyricsSyncMode !== 'synced') return;
      state.lyricsRate = Math.max(0.85, Math.min(1.18, Math.round((state.lyricsRate + delta) * 100) / 100));
      await saveLyricsCalib();
    };
    on('btn-lrc-minus', 'click', () => shiftLyricsOffset(-0.5));
    on('btn-lrc-plus', 'click', () => shiftLyricsOffset(0.5));
    on('btn-lrc-offset-reset', 'click', () => {
      if (!state.currentTrack || state.lyricsSyncMode !== 'synced') return;
      state.lyricsOffset = 0;
      saveLyricsCalib();
    });
    on('btn-lrc-rate-minus', 'click', () => shiftLyricsRate(-0.01));
    on('btn-lrc-rate-plus', 'click', () => shiftLyricsRate(0.01));
    on('btn-lrc-rate-reset', 'click', () => {
      if (!state.currentTrack || state.lyricsSyncMode !== 'synced') return;
      state.lyricsRate = 1.0;
      saveLyricsCalib();
    });

    // 低频歌词工具收纳开关
    on('btn-lrc-tools-toggle', 'click', (e) => {
      e.stopPropagation();
      const drawer = $('lyrics-tools-drawer');
      if (!drawer) return;
      const nextHidden = !drawer.hidden;
      drawer.hidden = nextHidden;
      $('btn-lrc-tools-toggle').setAttribute('aria-expanded', String(!nextHidden));
    });
    document.addEventListener('click', (e) => {
      const drawer = $('lyrics-tools-drawer');
      if (drawer && !drawer.hidden && !e.target.closest('.lyrics-tools-wrap')) {
        drawer.hidden = true;
        const btn = $('btn-lrc-tools-toggle');
        if (btn) btn.setAttribute('aria-expanded', 'false');
      }
    });

    on('btn-lrc-pick', 'click', openLyricsPickerModal);
    on('btn-lrc-picker-open', 'click', () => {
      const drawer = $('lyrics-tools-drawer');
      if (drawer) drawer.hidden = true;
      openLyricsPickerModal();
    });
    on('btn-nolyrics-pick', 'click', openLyricsPickerModal);
    on('btn-lrc-picker-search', 'click', runLyricsCandidateSearch);
    on('lrc-picker-title', 'keydown', (e) => { if (e.key === 'Enter') runLyricsCandidateSearch(); });
    on('lrc-picker-artist', 'keydown', (e) => { if (e.key === 'Enter') runLyricsCandidateSearch(); });
    on('lrc-picker-list', 'click', async (e) => {
      const btn = e.target.closest('[data-apply-lrc-cand]');
      if (!btn || !state.currentTrack) return;
      const cand = lrcPickerCandidates[Number(btn.dataset.applyLrcCand)];
      if (!cand) return;
      btn.disabled = true;
      btn.textContent = '应用中...';
      try {
        const res = await fetch(`/api/lyrics/${encodeURIComponent(state.currentTrack.id)}/apply`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            synced_lyrics: cand.sync_mode === 'synced' ? (cand.synced_lyrics || '') : '',
            plain_lyrics: cand.plain_lyrics || '',
          }),
        });
        const data = await res.json();
        if (res.ok) {
          hideModal('modal-lrc-picker');
          renderLyricsPayload(data);
          toast('已应用所选歌词');
        } else {
          toast(data.error || '应用歌词失败');
        }
      } catch {
        toast('应用歌词失败');
      } finally {
        btn.disabled = false;
        btn.textContent = '应用';
      }
    });

    // 快捷睡眠定时弹窗事件
    on('sleep-modal-presets', 'click', (e) => {
      const b = e.target.closest('[data-sleep-quick]');
      if (!b || !LM.playbackPro) return;
      const v = b.dataset.sleepQuick;
      if (v === 'off') LM.playbackPro.setSleepTimer('off');
      else if (v === 'after_track') LM.playbackPro.setSleepTimer('after_track');
      else LM.playbackPro.setSleepTimer('minutes', Number(v));
      hideModal('modal-sleep-timer');
    });
    on('btn-sleep-custom-apply', 'click', () => {
      if (!LM.playbackPro) return;
      const mins = Math.max(1, Math.min(360, Number($('sleep-custom-mins')?.value || 0)));
      if (!mins) return toast('请输入 1~360 之间的分钟数');
      LM.playbackPro.setSleepTimer('minutes', mins);
      hideModal('modal-sleep-timer');
    });
    on('sleep-custom-mins', 'keydown', (e) => { if (e.key === 'Enter') $('btn-sleep-custom-apply')?.click(); });

    on('btn-lrc-refresh', 'click', () => {
      const drawer = $('lyrics-tools-drawer');
      if (drawer) drawer.hidden = true;
      if (state.currentTrack) loadLyrics(state.currentTrack, true);
    });
    const openLrcEditModal = () => {
      if (!state.currentTrack) return;
      const drawer = $('lyrics-tools-drawer');
      if (drawer) drawer.hidden = true;
      $('lrc-editor-text').value = state.lyricsRawLrc || '';
      showModal('modal-lrc-edit');
      pushUiHistory('modal');
    };
    on('btn-lrc-edit', 'click', openLrcEditModal);
    on('btn-nolyrics-edit', 'click', openLrcEditModal);
    $('btn-save-lrc').addEventListener('click', async () => {
      if (!state.currentTrack) return;
      const raw_lrc = $('lrc-editor-text').value;
      const res = await fetch(`/api/lyrics/${state.currentTrack.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ raw_lrc }),
      });
      if (res.ok) {
        hideModal('modal-lrc-edit');
        await loadLyrics(state.currentTrack, false);
        toast('同步歌词已保存');
      }
    });

    // 待播清单（支持桌面侧栏 / 平板浮层抽屉 / 手机底部可下滑抽屉 + 遮罩）
    $('btn-toggle-queue').addEventListener('click', () => {
      if ($('queue-panel').hidden) openQueuePanel();
      else closeQueuePanel();
    });
    $('btn-close-queue').addEventListener('click', closeQueuePanel);
    on('queue-scrim', 'click', closeQueuePanel);

    // 手机端待播清单底部面板下滑收起手势
    const qPanel = $('queue-panel');
    if (qPanel) {
      let qStartY = 0;
      let qDragging = false;
      qPanel.addEventListener('touchstart', (e) => {
        if (window.innerWidth > 760 || !e.touches || !e.touches[0]) return;
        const onHandle = !!e.target.closest('#queue-drag-handle, .queue-head');
        if (!onHandle && qPanel.scrollTop > 4) return;
        qStartY = e.touches[0].clientY;
        qDragging = true;
      }, { passive: true });
      qPanel.addEventListener('touchmove', (e) => {
        if (!qDragging || window.innerWidth > 760 || !e.touches || !e.touches[0]) return;
        const dy = e.touches[0].clientY - qStartY;
        if (dy > 8) {
          qPanel.style.transition = 'none';
          qPanel.style.transform = `translateY(${Math.min(340, dy)}px)`;
        }
      }, { passive: true });
      qPanel.addEventListener('touchend', (e) => {
        if (!qDragging) return;
        qDragging = false;
        const dy = (e.changedTouches && e.changedTouches[0] ? e.changedTouches[0].clientY : qStartY) - qStartY;
        qPanel.style.transition = '';
        if (dy > 76) closeQueuePanel();
        else qPanel.style.transform = '';
      }, { passive: true });
    }

    $('queue-list').addEventListener('click', (e) => {
      const q = e.target.closest('[data-qidx]');
      if (!q) return;
      state.queueIdx = Number(q.dataset.qidx);
      playTrack(state.queue[state.queueIdx]);
    });

    // Audio 事件：增量更新播放态节点，彻底消除播放/暂停全列表重建与图片闪烁
    const onPlayStateChanged = () => {
      syncPlayButtons();
      syncPlayingRowDOM();
    };
    audio.addEventListener('play', () => { onPlayStateChanged(); startPlaybackRaf(); });
    audio.addEventListener('pause', () => { onPlayStateChanged(); cancelAnimationFrame(state.rafId); });
    audio.addEventListener('loadedmetadata', () => { updatePositionState(); syncLyricsFrame(true); });
    audio.addEventListener('timeupdate', () => { if (audio.paused) syncLyricsFrame(false); });
    audio.addEventListener('ended', () => {
      if (LM.playbackPro && LM.playbackPro.shouldStopAfterTrackEnded()) {
        return;
      }
      if (state.repeat === 'one') {
        audio.currentTime = 0;
        smoothPlay();
      } else {
        playNext(1);
      }
    });
    audio.addEventListener('error', () => {
      if (state.currentTrack && !audio.dataset.fallbackTried) {
        audio.dataset.fallbackTried = '1';
        audio.src = `/api/stream/${state.currentTrack.id}?format=mp3`;
        smoothPlay().catch(() => {});
      }
    });

    // 弹窗关闭（带平滑退场过渡，关闭识曲弹窗时安全释放麦克风）
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (btn.dataset.close === 'modal-extract') stopMicRecognize(true);
        hideModal(btn.dataset.close);
      });
    });
    document.querySelectorAll('.am-modal-bg').forEach((bg) => {
      bg.addEventListener('click', (e) => {
        if (e.target === bg) {
          if (bg.id === 'modal-extract') stopMicRecognize(true);
          hideModal(bg);
        }
      });
    });

    // 文件夹 & U 盘 & 歌单 & Tag & 提取 & 连接弹窗
    on('btn-open-folders', 'click', openFoldersModal);
    on('btn-side-scan-all', 'click', startFullLocalScan);
    on('btn-modal-scan-all', 'click', startFullLocalScan);
    on('btn-browse-folder', 'click', () => addFolder({ browse: true }));
    on('btn-add-folder-manual', 'click', () => {
      const p = $('manual-folder-input').value.trim();
      if (!p) return toast('请输入文件夹路径');
      $('manual-folder-input').value = '';
      addFolder({ path: p });
    });
    $('modal-folders').addEventListener('click', async (e) => {
      const rm = e.target.closest('[data-rm-folder]');
      if (rm) {
        await fetch('/api/folders/remove', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: rm.dataset.rmFolder }) });
        await loadLibrary(true, true);
        openFoldersModal();
        toast('已移除目录');
        return;
      }
      const sug = e.target.closest('[data-add-suggest]');
      if (sug) { addFolder({ path: sug.dataset.addSuggest, name: sug.dataset.addName }); return; }
      const gotoUsb = e.target.closest('[data-goto-usb]');
      if (gotoUsb) {
        $('modal-folders').hidden = true;
        state.view = 'usb';
        state.viewParam = gotoUsb.dataset.gotoUsb;
        renderSidebarDynamic();
        renderView();
        return;
      }
      const restoreOne = e.target.closest('[data-restore-excluded]');
      if (restoreOne && LM.selection) {
        await LM.selection.restoreExcludedTracks([restoreOne.dataset.restoreExcluded], false);
        LM.selection.renderExcludedTracksInto($('modal-excluded-tracks-list'));
        return;
      }
      const restoreAll = e.target.closest('[data-restore-all-excluded]');
      if (restoreAll && LM.selection) {
        await LM.selection.restoreExcludedTracks([], true);
        LM.selection.renderExcludedTracksInto($('modal-excluded-tracks-list'));
      }
    });

    $('btn-new-playlist').addEventListener('click', async () => {
      const name = await openGlassDialog({
        title: '新建播放列表',
        inputMode: true,
        placeholder: '输入歌单名称，例如：深夜无损循环',
        confirmText: '创建歌单',
      });
      if (!name) return;
      const res = await fetch('/api/playlists', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }) });
      if (res.ok) { await loadLibrary(false, true); toast(`已创建歌单「${name}」`); }
    });
    on('btn-pl-rename', 'click', async () => {
      if (state.view !== 'playlist') return;
      const pl = state.playlists.find((x) => x.id === state.viewParam);
      if (!pl) return;
      const newName = await openGlassDialog({
        title: '重命名播放列表',
        inputMode: true,
        defaultValue: pl.name,
        placeholder: '输入新歌单名称',
        confirmText: '保存名称',
      });
      if (!newName || newName === pl.name) return;
      const res = await fetch(`/api/playlists/${pl.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'rename', name: newName }),
      });
      if (res.ok) { await loadLibrary(false, true); toast(`已重命名为「${newName}」`); }
    });
    on('btn-pl-delete', 'click', async () => {
      if (state.view !== 'playlist') return;
      const pl = state.playlists.find((x) => x.id === state.viewParam);
      if (!pl) return;
      const ok = await openGlassDialog({
        title: '删除播放列表',
        desc: `确定删除播放列表「${pl.name}」吗？（不会删除你硬盘里的歌曲文件）`,
        confirmText: '确认删除',
        danger: true,
      });
      if (!ok) return;
      const res = await fetch(`/api/playlists/${pl.id}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'delete' }),
      });
      if (res.ok) {
        state.view = 'recent';
        state.viewParam = '';
        await loadLibrary(false, true);
        toast(`已删除歌单「${pl.name}」`);
      }
    });

    $('btn-confirm-usb-export').addEventListener('click', async () => {
      const drive = $('usb-export-drive').value;
      const fmt = $('usb-export-fmt').value;
      const btn = $('btn-confirm-usb-export');
      btn.disabled = true;
      btn.textContent = '正在启动导出任务...';
      try {
        const res = await fetch('/api/usb/export/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ drive, track_ids: state.usbExportTrackIds, format: fmt }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '导出失败');
        $('modal-usb-export').hidden = true;
        if (LM.selection && data.task) {
          LM.selection.showBatchProgress({
            title: '正在导出至 U 盘',
            sub: `0 / ${data.task.total}`,
            processed: 0,
            total: data.task.total,
            taskId: data.task.id,
          });
          LM.selection.pollBatchTask(data.task.id, '正在导出至 U 盘', async (task) => {
            await loadLibrary(true, true);
            const extra = task.extra || {};
            if (extra.disconnected) {
              toast(`U 盘已断开：已导出 ${task.succeeded} 首，失败 ${task.failed} 首`);
            } else if (task.status === 'cancelled') {
              toast(`已取消导出：已完成 ${task.succeeded} 首`);
            } else if (task.failed > 0) {
              toast(`导出部分完成：成功 ${task.succeeded} 首，失败 ${task.failed} 首`);
            } else {
              toast(`成功导出 ${task.succeeded} 首歌曲至 ${extra.target_dir || 'U 盘'}`);
            }
          });
        }
      } catch (e) { toast(e.message); }
      finally { btn.disabled = false; btn.textContent = '开始写入 U 盘'; }
    });

    $('edit-cover-file').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (!f) return;
      const reader = new FileReader();
      reader.onload = () => {
        state.editingCoverB64 = String(reader.result || '');
        state.editingCoverUrl = '';
        $('edit-cover-preview').innerHTML = `<img src="${state.editingCoverB64}" />`;
      };
      reader.readAsDataURL(f);
    });

    on('btn-regen-art-cover', 'click', async () => {
      const tr = state.editingTrack;
      if (!tr) return;
      const res = await fetch(`/api/track/${encodeURIComponent(tr.id)}/art-cover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'regenerate' }),
      });
      if (res.ok) {
        const d = await res.json();
        tr.art_seed = d.art_seed;
        tr.art_disabled = false;
        state.coverBust = Date.now();
        state.lastDockCoverKey = '';
        $('edit-cover-preview').innerHTML = `<img class="lm-cover-clean" src="/api/cover/art/${encodeURIComponent(tr.id)}?seed=${d.art_seed}&v=${state.coverBust}" alt="" />`;
        await loadLibrary(true, true);
        toast('已重新生成个性化艺术封面');
      }
    });
    on('btn-reset-brand-cover', 'click', async () => {
      const tr = state.editingTrack;
      if (!tr) return;
      const res = await fetch(`/api/track/${encodeURIComponent(tr.id)}/art-cover`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'reset_brand' }),
      });
      if (res.ok) {
        tr.art_disabled = true;
        state.editingCoverB64 = '';
        state.editingCoverUrl = '';
        state.coverBust = Date.now();
        state.lastDockCoverKey = '';
        $('edit-cover-preview').innerHTML = `<img class="lm-cover-clean" src="${resolveDefaultCoverUrl(tr)}" alt="" />`;
        await loadLibrary(true, true);
        toast('已恢复默认封面');
      }
    });
    on('btn-close-official-covers', 'click', () => {
      const w = $('edit-official-covers-wrap');
      if (w) w.hidden = true;
    });

    on('btn-search-official-cover', 'click', async () => {
      const titleVal = ($('edit-title').value || '').trim();
      const artistVal = ($('edit-artist').value || '').trim();
      if (!titleVal) return toast('请先填写歌曲名称');
      const btn = $('btn-search-official-cover');
      const wrap = $('edit-official-covers-wrap');
      const grid = $('edit-official-covers');
      const statusEl = $('edit-official-covers-status');
      btn.disabled = true;
      btn.textContent = '搜索中...';
      if (wrap) wrap.hidden = false;
      if (statusEl) statusEl.textContent = '正在从 Apple Music / Deezer / MusicBrainz 检索 1:1 官方专辑封面...';
      if (grid) grid.innerHTML = '';
      try {
        const res = await fetch('/api/covers/search', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: titleVal, artist: artistVal }),
        });
        const data = await res.json();
        const covers = (data && data.covers) || [];
        if (!covers.length) {
          if (statusEl) statusEl.textContent = '未搜到匹配的原版官方专辑封面，可尝试精简歌名或上传本地图片';
          return;
        }
        if (statusEl) statusEl.textContent = `找到 ${covers.length} 张官方 1:1 专辑封面（点击选择预览，再点保存）`;
        if (grid) {
          grid.innerHTML = covers
            .map(
              (c, i) => `
                <button type="button" class="official-cover-item" data-oc-url="${esc(c.cover_url)}" data-oc-idx="${i}">
                  <img src="${esc(c.cover_url)}" alt="${esc(c.title)}" loading="lazy" referrerpolicy="no-referrer" />
                  <div class="official-cover-meta" title="${esc(c.title)}">${esc(c.title)}</div>
                  <div class="official-cover-src">${esc(c.artist || '')}${c.source ? ` · ${esc(c.source)}` : ''}</div>
                </button>
              `
            )
            .join('');
        }
      } catch (err) {
        if (statusEl) statusEl.textContent = `搜索封面失败：${err.message || '网络异常'}`;
      } finally {
        btn.disabled = false;
        btn.textContent = '搜官方封面';
      }
    });

    on('edit-official-covers', 'click', (e) => {
      const card = e.target.closest('[data-oc-url]');
      if (!card) return;
      const u = card.dataset.ocUrl;
      state.editingCoverUrl = u;
      state.editingCoverB64 = '';
      $('edit-cover-preview').innerHTML = `<img src="${esc(u)}" referrerpolicy="no-referrer" />`;
      $('edit-official-covers').querySelectorAll('.official-cover-item').forEach((x) => x.classList.toggle('selected', x === card));
    });

    $('btn-save-edit').addEventListener('click', async () => {
      if (!state.editingTrack) return;
      const btn = $('btn-save-edit');
      btn.disabled = true;
      btn.textContent = '保存中...';
      try {
        const res = await fetch(`/api/track/${state.editingTrack.id}/edit`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: $('edit-title').value.trim(),
            artist: $('edit-artist').value.trim(),
            album: $('edit-album').value.trim(),
            write_file: $('edit-write-file').checked,
            cover_base64: state.editingCoverB64,
            cover_url: state.editingCoverUrl,
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || '保存失败');
        state.coverBust = Date.now();
        $('modal-edit').hidden = true;
        await loadLibrary(true, true);
        toast(data.written_to_file ? '歌曲信息已无损写回音频文件' : '歌曲信息已更新');
      } catch (e) { toast(e.message); }
      finally { btn.disabled = false; btn.textContent = '保存修改'; }
    });

    const openSmartModal = (tab = 'search') => {
      showModal('modal-extract');
      pushUiHistory('modal');
      setSmartTab(tab, tab === 'recognize');
    };
    $('btn-open-extract').addEventListener('click', () => openSmartModal('search'));
    on('smart-mode-pill', 'click', (e) => {
      const btn = e.target.closest('[data-smart-tab]');
      if (!btn) return;
      const tab = btn.dataset.smartTab;
      // 点击右侧「一键识曲」胶囊时，立刻切过去并自动开始听歌识曲！
      setSmartTab(tab, tab === 'recognize');
    });
    on('btn-rec-toggle', 'click', () => startMicRecognize());
    on('btn-rec-action', 'click', () => startMicRecognize());
    on('smart-rec-file', 'change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) {
        stopMicRecognize(true);
        recognizeAudioBlob(f, f.name);
      }
      e.target.value = '';
    });
    on('btn-install-shazam', 'click', startInstallShazamAddon);
    on('btn-toggle-shazam-log', 'click', () => {
      $('shazam-install-log').hidden = !$('shazam-install-log').hidden;
    });
    $('btn-smart-go').addEventListener('click', () => runSmartQuery());
    $('smart-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') runSmartQuery(); });
    $('smart-sources').addEventListener('click', (e) => {
      const chip = e.target.closest('[data-src]');
      if (!chip) return;
      state.smartSource = chip.dataset.src;
      $('smart-sources').querySelectorAll('.src-chip').forEach((x) => x.classList.toggle('active', x.dataset.src === state.smartSource));
      if ($('smart-input').value.trim()) runSmartQuery();
    });
    on('btn-smart-ocr-label', 'click', (e) => {
      if (!state.ocrInstalled) {
        e.preventDefault();
        $('smart-results').innerHTML = '';
        showOcrInstallCard(
          '开启本地离线识图找歌',
          '首次使用截图识字需自动安装一次免费离线引擎（仅需装一次），图片全程仅在你的电脑本地识别、保护隐私，无需任何命令行操作。'
        );
      }
    });
    on('smart-ocr-file', 'change', (e) => {
      const f = e.target.files && e.target.files[0];
      if (f) runOcrImageFile(f);
      e.target.value = '';
    });
    $('smart-ocr-chips').addEventListener('click', (e) => {
      const c = e.target.closest('[data-ocr-word]');
      if (!c) return;
      $('smart-ocr-chips').querySelectorAll('.ocr-chip').forEach((x) => x.classList.remove('active'));
      c.classList.add('active');
      runSmartQuery(c.dataset.ocrWord);
    });
    $('btn-multip-one').addEventListener('click', () => {
      $('smart-multip-bar').hidden = true;
      submitExtractTask(state.pendingDirectText, false, null);
    });
    $('btn-multip-all').addEventListener('click', () => {
      $('smart-multip-bar').hidden = true;
      submitExtractTask(state.pendingDirectText, true, null, '合集全部音轨');
    });
    on('btn-clear-ocr', 'click', clearSmartOcrBar);
    $('smart-results').addEventListener('click', async (e) => {
      // 1) 点击封面触发在线试听（PC 悬停浮现播放图标 / 手机平板轻触直接试听，再次点击暂停/继续）
      const pvBtn = e.target.closest('[data-preview-url]');
      if (pvBtn && LM.preview) {
        const cidx = Number(pvBtn.dataset.candIdx);
        const cand = (state.lastSmartCandidates || [])[cidx] || { url: pvBtn.dataset.previewUrl };
        LM.preview.startOrToggle(cand);
        return;
      }

      // 2) 点击书签图标加入/移出待收录清单
      const wlBtn = e.target.closest('[data-wl-idx]');
      if (wlBtn && LM.preview) {
        const cidx = Number(wlBtn.dataset.wlIdx);
        const cand = (state.lastSmartCandidates || [])[cidx];
        if (cand) {
          const added = LM.preview.toggleWatchlistItem(cand);
          wlBtn.classList.toggle('active', added);
          const svg = wlBtn.querySelector('svg');
          if (svg) svg.setAttribute('fill', added ? 'currentColor' : 'none');
        }
        return;
      }

      // 0) 直链抓取兜底按钮：用文案标题搜无损源 / 一键开启本机 Cookie 重试 / 打开 Cookie 设置
      const fbSearch = e.target.closest('[data-fallback-search]');
      if (fbSearch) {
        const kw = fbSearch.dataset.fallbackSearch || '';
        if (kw) runSmartQuery(kw);
        return;
      }
      const cookieRetry = e.target.closest('[data-enable-cookie-retry]');
      if (cookieRetry) {
        cookieRetry.disabled = true;
        cookieRetry.textContent = '正在开启本机 Cookie...';
        try {
          const r = await fetch('/api/settings/library', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cookie_browsers: ['edge', 'chrome'] }),
          });
          if (r.ok && state.pendingDirectText) {
            toast('已在本机开启 Edge/Chrome Cookie 授权，正在重试抓取...');
            submitExtractTask(state.pendingDirectText, false, null, state.pendingDirectHint || '');
          } else {
            toast('开启 Cookie 授权失败，请在设置中心手动粘贴 cookies.txt');
          }
        } catch {
          toast('开启 Cookie 授权失败');
        }
        return;
      }
      const openCookieSet = e.target.closest('[data-open-cookie-settings]');
      if (openCookieSet) {
        $('modal-extract').hidden = true;
        if (LM.settings && LM.settings.open) LM.settings.open('library');
        return;
      }

      const btn = e.target.closest('[data-pick-cand]');
      if (!btn) return;
      // 已经获取完毕的歌曲，再点直接播放
      if (btn.dataset.doneTrackId) {
        const doneTrack = state.allTracks.find((x) => x.id === btn.dataset.doneTrackId);
        if (doneTrack) {
          if (LM.preview && LM.preview.isActive()) LM.preview.stop(false);
          startPlaybackFromList([doneTrack, ...state.allTracks.filter((x) => x.id !== doneTrack.id)], 0);
          toast(`正在播放：${doneTrack.title}`);
          return;
        }
      }

      const cidx = Number(btn.dataset.candIdx);
      const cand = Number.isInteger(cidx) ? (state.lastSmartCandidates || [])[cidx] : null;
      // 获取前重复检测：同一来源或同版本同曲目存在时，提示用户选择，绝不自动删除或静默覆盖
      if (cand && cand.duplicate_matches && cand.duplicate_matches.length) {
        const hit = cand.duplicate_matches[0];
        const stillFetch = await openGlassDialog({
          title: '检测到曲库已有相似歌曲',
          desc: `本地曲库已存在《${hit.title}》（${hit.artist || '未知歌手'} · ${hit.reason}）。是否仍然获取该版本入库？（取消将不重复下载）`,
          confirmText: '仍然获取',
        });
        if (!stillFetch) {
          const existTr = state.allTracks.find((x) => x.id === hit.id);
          if (existTr) {
            if (LM.preview && LM.preview.isActive()) LM.preview.stop(false);
            startPlaybackFromList([existTr, ...state.allTracks.filter((x) => x.id !== existTr.id)], 0);
            toast(`已播放本地曲目：${existTr.title}`);
          }
          return;
        }
      }

      const url = btn.dataset.pickCand;
      const cTitle = btn.dataset.candTitle || '';
      const cUploader = btn.dataset.candUploader || '';
      const parsedTitle = btn.dataset.parsedTitle || '';
      const m = state.parsedShareMeta;
      const metaMatchesCand =
        m &&
        m.title &&
        (m.exact_match ||
          (cTitle && cTitle.toLowerCase().includes(m.title.toLowerCase())) ||
          (parsedTitle && parsedTitle.toLowerCase() === m.title.toLowerCase()));
      const ov = metaMatchesCand
        ? {
            title: m.title,
            artist: m.artist || '',
            cover_url: m.cover_url || '',
            exact_match: !!m.exact_match,
          }
        : null;
      submitExtractTask(url, false, ov, parsedTitle || (ov && ov.title) || cTitle, btn, {
        title: cTitle,
        uploader: cUploader,
      });
    });
    on('btn-toggle-log', 'click', () => {
      $('extract-log-pre').hidden = !$('extract-log-pre').hidden;
    });
    on('btn-install-ocr', 'click', startInstallOcrAddon);
    on('btn-toggle-ocr-log', 'click', () => {
      $('ocr-install-log').hidden = !$('ocr-install-log').hidden;
    });

    // 全局 Ctrl+V 粘贴截图直接识图搜歌（主人端与好友共创模式下均可用）
    window.addEventListener('paste', (e) => {
      if (state.guestMode && !state.guestCanExtract) return;
      const items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (const it of items) {
        if (it.type && it.type.startsWith('image/')) {
          const f = it.getAsFile();
          if (f) {
            e.preventDefault();
            runOcrImageFile(f);
            return;
          }
        }
      }
    });

    $('btn-play-new').addEventListener('click', () => {
      $('modal-extract').hidden = true;
      state.view = 'recent';
      state.viewParam = '';
      renderSidebarDynamic();
      renderView();
      if (state.currentList.length) startPlaybackFromList(state.currentList, 0);
    });

    $('btn-import-local').addEventListener('click', () => $('hidden-file-input').click());
    $('hidden-file-input').addEventListener('change', (e) => { uploadFiles(e.target.files); e.target.value = ''; });
    on('btn-guest-extract', 'click', () => {
      toast(t('err.PERMISSION_DENIED', '访客模式下无权执行此操作'));
    });
    on('btn-guest-local', 'click', () => {
      const inp = $('guest-local-input');
      if (inp) inp.click();
    });
    on('guest-local-input', 'change', (e) => {
      addGuestLocalFiles(e.target.files);
      e.target.value = '';
    });
    on('dock-quality-btn', 'click', (e) => {
      e.stopPropagation();
      toggleQualityPopover();
    });
    on('qp-options', 'click', (e) => {
      const opt = e.target.closest('.qp-opt');
      if (!opt) return;
      applySelectedStreamQuality(opt.dataset.q || 'auto');
    });
    document.addEventListener('click', (e) => {
      const pop = $('quality-popover');
      if (pop && !pop.hidden && !e.target.closest('#quality-picker-wrap') && !e.target.closest('#quality-popover')) {
        toggleQualityPopover(false);
      }
    });
    on('btn-back-prelude', 'click', () => {
      if (LM.prelude) LM.prelude.open();
    });
    on('btn-open-prelude-side', 'click', () => {
      if (window.innerWidth <= 760) {
        $('am-sidebar').classList.remove('open');
        $('sidebar-scrim').hidden = true;
      }
      if (LM.prelude) LM.prelude.open();
    });
    $('stream-quality').value = state.streamQuality;
    syncDockQualityPill();
    $('stream-quality').addEventListener('change', (e) => {
      state.streamQuality = e.target.value;
      localStorage.setItem('am_quality', state.streamQuality);
      syncDockQualityPill();
      toast('播放音质策略已保存');
    });
    $('btn-shutdown-server').addEventListener('click', async () => {
      const ok = await openGlassDialog({
        title: '彻底退出后台服务',
        desc: '关闭后局域网和平板将断开连接，下次双击「双击启动音乐.bat」即可重新秒开。',
        confirmText: '确认退出',
        danger: true,
      });
      if (!ok) return;
      await fetch('/api/shutdown', { method: 'POST' }).catch(() => {});
      toast('后台服务已关闭，可关闭此窗口');
    });

    // 全窗口拖拽上传
    let dragCounter = 0;
    window.addEventListener('dragenter', (e) => {
      if (e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files')) {
        dragCounter++;
        $('drop-overlay').hidden = false;
      }
    });
    window.addEventListener('dragover', (e) => e.preventDefault());
    window.addEventListener('dragleave', () => { dragCounter = Math.max(0, dragCounter - 1); if (dragCounter === 0) $('drop-overlay').hidden = true; });
    window.addEventListener('drop', (e) => {
      e.preventDefault();
      dragCounter = 0;
      $('drop-overlay').hidden = true;
      const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
      if (!files.length) return;
      // 拖入图片直接识图找歌；拖入音频直接导入曲库（访客端纯本地零上传直播！）
      const imgFile = files.find((f) => f.type && f.type.startsWith('image/'));
      if (imgFile) {
        if (!state.guestMode || state.guestCanExtract) runOcrImageFile(imgFile);
        return;
      }
      if (state.guestMode) {
        addGuestLocalFiles(files);
      } else {
        uploadFiles(files);
      }
    });

    // 左侧折叠手风琴（默认收起，点击展开）
    document.querySelectorAll('.side-acc-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const box = $(btn.dataset.acc);
        if (!box) return;
        const collapsed = box.classList.toggle('collapsed');
        btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
      });
    });

    const handleModeSegClick = (e) => {
      const btn = e.target.closest('[data-shelf-mode]');
      if (!btn) return;
      state.shelfMode = btn.dataset.shelfMode;
      localStorage.setItem('am_shelf_mode', state.shelfMode);
      renderView();
    };
    // 顶栏精简「···」更多菜单开关（琉璃架与页面顶栏统一收纳低频工具）
    const closeTopbarMenus = () => {
      ['gallery-more-menu', 'page-more-menu'].forEach((mid) => {
        const m = $(mid);
        if (m) m.hidden = true;
      });
      ['btn-gallery-more', 'btn-page-more'].forEach((bid) => {
        const b = $(bid);
        if (b) b.setAttribute('aria-expanded', 'false');
      });
    };
    const bindTopbarMore = (btnId, menuId) => {
      on(btnId, 'click', (e) => {
        e.stopPropagation();
        const m = $(menuId);
        if (!m) return;
        const willOpen = m.hidden;
        closeTopbarMenus();
        m.hidden = !willOpen;
        $(btnId)?.setAttribute('aria-expanded', String(willOpen));
      });
      on(menuId, 'click', () => {
        setTimeout(closeTopbarMenus, 0);
      });
    };
    bindTopbarMore('btn-gallery-more', 'gallery-more-menu');
    bindTopbarMore('btn-page-more', 'page-more-menu');
    document.addEventListener('click', (e) => {
      if (!e.target.closest('.topbar-more-wrap')) closeTopbarMenus();
    });

    on('shelf-mode-seg', 'click', handleModeSegClick);
    on('gallery-mode-seg', 'click', handleModeSegClick);
    on('btn-gallery-enrich', 'click', () => { const b = $('btn-enrich-all'); if (b) b.click(); });
    on('btn-gallery-rescan', 'click', () => loadLibrary(true, false));
    on('btn-showcase-back', 'click', closeVinylShowcase);
    on('btn-showcase-play', 'click', () => {
      if (state.showcaseRecord && state.showcaseRecord.tracks.length) {
        startPlaybackFromList(state.showcaseRecord.tracks, 0);
      }
    });
    on('btn-showcase-shuffle', 'click', () => {
      if (!state.showcaseRecord || !state.showcaseRecord.tracks.length) return;
      state.shuffle = true;
      localStorage.setItem('am_shuffle', '1');
      syncTransportModes();
      const list = state.showcaseRecord.tracks;
      startPlaybackFromList(list, Math.floor(Math.random() * list.length));
    });
    on('showcase-vinyl-unit', 'click', () => {
      if (state.showcaseRecord && state.showcaseRecord.tracks.length) {
        if (!state.currentTrack || !state.showcaseRecord.tracks.some((t) => t.id === state.currentTrack.id)) {
          startPlaybackFromList(state.showcaseRecord.tracks, 0);
        }
        openImmersive();
      }
    });
    on('showcase-track-list', 'click', (e) => {
      if (!state.showcaseRecord) return;
      const favBtn = e.target.closest('[data-sc-fav]');
      if (favBtn) {
        e.stopPropagation();
        toggleFavorite(favBtn.dataset.scFav).then(() => {
          if (state.showcaseRecord) {
            const freshMap = new Map(state.allTracks.map((t) => [t.id, t]));
            state.showcaseRecord.tracks = state.showcaseRecord.tracks.map((t) => freshMap.get(t.id) || t);
            renderShowcaseTrackList(state.showcaseRecord);
          }
        });
        return;
      }
      const moreBtn = e.target.closest('[data-sc-more]');
      if (moreBtn) {
        e.stopPropagation();
        openContextMenu(moreBtn.dataset.scMore, moreBtn);
        return;
      }
      const row = e.target.closest('[data-sc-idx]');
      if (!row) return;
      const idx = Number(row.dataset.scIdx);
      const tr = state.showcaseRecord.tracks[idx];
      if (!tr) return;
      if (LM.selection && LM.selection.handleItemClick(tr.id, e)) return;
      // 点击艺人磁带卡里的具体曲目：立即播放并直接丝滑展开沉浸歌词页（点正在播的歌也直达歌词页，不误暂停）
      if (state.currentTrack && state.currentTrack.id === tr.id) {
        if (audio.paused) smoothPlay();
        openImmersive(true);
      } else {
        startPlaybackFromList(state.showcaseRecord.tracks, idx);
        openImmersive(true);
      }
    });

    // 窗口缩放时刷新 3D 唱片架排布，并在跨断点时确保待播清单遮罩一致
    window.addEventListener('resize', () => {
      if (state.shelfCardEls.length) layoutVinylShelfFrame();
      if (!$('queue-panel').hidden) {
        const scrim = $('queue-scrim');
        if (scrim) {
          const needScrim = window.innerWidth <= 1120;
          scrim.hidden = !needScrim;
          scrim.classList.toggle('open', needScrim);
        }
      }
    });

    // 键盘快捷键（空格短按/长按语音交互由 LM.voice 统一接管，无语音模块时回退直接播控）
    document.addEventListener('keydown', (e) => {
      // macOS / Desktop 原生习惯快捷键：Cmd/Ctrl+K 快速聚焦搜索，Cmd+, 打开设置中心
      if ((e.metaKey || e.ctrlKey) && !e.altKey) {
        const lk = (e.key || '').toLowerCase();
        if (lk === 'k') {
          const si = $('search-input');
          if (si) {
            e.preventDefault();
            if (LM.prelude && LM.prelude.isActive()) LM.prelude.close();
            si.focus();
            si.select();
          }
          return;
        }
        if (e.metaKey && e.key === ',') {
          const sb = $('btn-open-settings');
          if (sb) {
            e.preventDefault();
            sb.click();
          }
          return;
        }
      }
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName) || document.activeElement.isContentEditable) return;
      if (e.code === 'Space') {
        if (LM.voice && LM.voice.isSpaceHandled && LM.voice.isSpaceHandled()) return;
        e.preventDefault();
        togglePlay();
      } else if (e.code === 'Escape') {
        const qp = $('quality-popover');
        if (qp && !qp.hidden) {
          toggleQualityPopover(false);
          return;
        }
        if (LM.voice && LM.voice.isActive && LM.voice.isActive()) {
          LM.voice.cancel();
          return;
        }
        handleUiBackNavigation();
      } else if (!(LM.prelude && LM.prelude.isActive()) && state.shelfRecords.length && !state.showcaseRecord && $('immersive-overlay').hidden && state.shelfMode === 'shelf' && state.view === 'recent' && !state.search.trim()) {
        if (e.code === 'ArrowRight') {
          e.preventDefault();
          state.shelfHoverLockedUntil = Date.now() + 300;
          moveShelfTarget(Math.round(state.shelfTarget) + 1);
          return;
        } else if (e.code === 'ArrowLeft') {
          e.preventDefault();
          state.shelfHoverLockedUntil = Date.now() + 300;
          moveShelfTarget(Math.round(state.shelfTarget) - 1);
          return;
        } else if (e.code === 'Enter') {
          e.preventDefault();
          const realIdx = wrapIdx(Math.round(state.shelfTarget), state.shelfRecords.length);
          const rec = state.shelfRecords[realIdx];
          if (rec) {
            if (rec.welcomeAction) handleWelcomeRecordActivate(rec);
            else openVinylShowcase(rec, getFocusedCrystalSlot(), realIdx);
          }
          return;
        }
      }
      if (e.code === 'ArrowRight' && isFinite(audio.duration)) {
        audio.currentTime = Math.min(audio.duration, audio.currentTime + 5);
        updatePositionState();
        syncLyricsFrame(true);
      } else if (e.code === 'ArrowLeft' && isFinite(audio.duration)) {
        audio.currentTime = Math.max(0, audio.currentTime - 5);
        updatePositionState();
        syncLyricsFrame(true);
      }
    });

    // 切回页面自动续期 Wake Lock
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && state.standbyMode) requestWakeLock();
    });

    // 定时监测 U 盘热插拔（仅主人端运行）
    setInterval(async () => {
      if (state.guestMode) return;
      try {
        const data = await (await fetch('/api/drives')).json();
        const sig = (data.drives || []).map((d) => `${d.drive}:${d.track_count}`).join('|');
        if (sig !== state.lastDrivesSig) {
          await loadLibrary(true, true);
          if ((data.drives || []).length > state.drives.length) toast('检测到新插入的 U 盘，已自动扫描音乐');
        }
      } catch {}
    }, 8000);
  }

  LM.ctx = {
    state,
    audio,
    toast,
    esc,
    fmtTime,
    showModal,
    hideModal,
    loadLibrary,
    renderSidebarDynamic,
    renderView,
    renderQueuePanel,
    startPlaybackFromList,
    playTrack,
    playNext,
    toggleFavorite,
    togglePlay: () => $('btn-play')?.click(),
    setVolume: (ratio) => {
      const clamped = Math.max(0, Math.min(1, Number(ratio)));
      state.volume = clamped;
      if (!isTouchDevice) audio.volume = clamped;
      const fill = $('vol-slider-fill');
      if (fill) fill.style.transform = `scaleX(${clamped.toFixed(4)})`;
      localStorage.setItem('am_volume', String(clamped.toFixed(2)));
    },
    syncTransportModes: () => {
      $('btn-shuffle')?.classList.toggle('active', state.shuffle);
      $('imm-shuffle')?.classList.toggle('active', state.shuffle);
      $('btn-repeat')?.classList.toggle('active', state.repeat !== 'off');
      $('imm-repeat')?.classList.toggle('active', state.repeat !== 'off');
      const d = $('repeat-one-dot');
      if (d) d.hidden = state.repeat !== 'one';
    },
    openImmersive,
    closeImmersive,
    openSleepTimerModal,
    openLyricsPickerModal,
    syncNowPlayingUI,
    syncPlayButtons,
    syncPlayingRowDOM,
    syncTrackFavoriteDOM,
    openContextMenu,
    closeContextMenu,
    openQueuePanel,
    closeQueuePanel,
    openUsbExportModal,
    openGlassDialog,
    smoothPlay,
    smoothPause,
    resetPlayerToIdle,
    pushUiHistory,
    popUiHistoryTag,
    applyTheme,
    applyDiscModeUI,
    syncDockQualityPill,
    loadLyrics,
    updateStandbyClock,
    syncShowcaseI18n: () => {
      if (state.showcaseRecord) renderShowcaseTrackList(state.showcaseRecord);
    },
    resolveDefaultCoverUrl,
    resolveTrackCoverUrl,
    runSmartQuery,
    submitExtractTask,
    locateTrackInShelf,
    onCoverStyleChanged: () => {
      state.lastDockCoverKey = '';
      if (state.currentTrack) syncNowPlayingUI(state.currentTrack);
      renderView();
      if (state.showcaseRecord) refreshShowcaseIfOpen();
    },
    onCustomCoverUploaded: () => {
      state.hasCustomDefaultCover = true;
      state.customCoverBust = Date.now();
      state.lastDockCoverKey = '';
      if (state.currentTrack) syncNowPlayingUI(state.currentTrack);
      renderView();
      if (state.showcaseRecord) refreshShowcaseIfOpen();
    },
  };

  const collection = window.createCollection({
    ...LM.ctx, crystalCaseMarkup, openVinylShowcase, buildVinylRecords,
    renderTable, stableHash32, setMobileLyricsFocus
  });

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  }

  applySidebarCollapsed(state.sidebarCollapsed);
  bindEvents();
  if (LM.share) LM.share.bindEvents();
  if (LM.selection) LM.selection.bindEvents();
  if (LM.settings) LM.settings.bindEvents();
  if (LM.organizer) LM.organizer.bindEvents();
  if (LM.preview) LM.preview.bindEvents();
  if (LM.playbackPro) LM.playbackPro.bindEvents();
  if (LM.visualizer) LM.visualizer.bindEvents();
  if (LM.voice) LM.voice.bindEvents();
  if (LM.i18n) LM.i18n.applyDOM();
  if (LM.prelude) LM.prelude.init();
  loadServerInfo();
  loadLibrary(false, true);
})();
