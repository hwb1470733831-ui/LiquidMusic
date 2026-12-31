(() => {
  'use strict';

  const LM = (window.LM = window.LM || {});
  const SCHEMA_VERSION = 2;
  const STORAGE_KEY = 'lm_prefs_v2';
  const SESSION_KEY = 'lm_last_session';

  const DEFAULTS = {
    schema_version: SCHEMA_VERSION,
    themeMode: 'dark', // dark (默认) | light | system
    defaultCover: 'auto', // 固化默认：自动个性化液态艺术封面
    motion: 'full', // 固化默认：完整动效（自动尊重系统减少动态设置）
    visualizerMode: 'adaptive', // quiet | soft | adaptive | immersive
    language: 'system', // system | zh-CN | en | ja | zh-TW
    uiFont: 'system',
    uiFontSize: 'md',
    lyricsFont: 'system',
    lyricsSize: 'md',
    lyricsAlign: 'left',
    lyricsAutoScroll: true,
    lyricsEmphasis: 'glow',
    lyricsDefaultDisplay: 'disc',
    streamQuality: 'auto',
    repeat: 'all',
    shuffle: false,
    rememberVolume: true,
    rememberTrack: true,
    rememberPosition: true,
    resumeOnStart: 'ready',
  };

  const ENUMS = {
    themeMode: ['system', 'light', 'dark'],
    defaultCover: ['auto', 'eclipse', 'daybreak', 'liquid', 'custom'],
    motion: ['full', 'lite', 'off'],
    visualizerMode: ['quiet', 'soft', 'adaptive', 'immersive'],
    language: ['system', 'zh-CN', 'en', 'ja', 'zh-TW'],
    uiFont: ['system', 'sans', 'rounded', 'serif'],
    uiFontSize: ['sm', 'md', 'lg', 'xl'],
    lyricsFont: ['system', 'sans', 'rounded', 'serif'],
    lyricsSize: ['sm', 'md', 'lg', 'xl'],
    lyricsAlign: ['left', 'center', 'right'],
    lyricsEmphasis: ['glow', 'scale', 'clean'],
    lyricsDefaultDisplay: ['disc', 'square', 'lyrics'],
    streamQuality: ['auto', 'mp3', 'smooth'],
    repeat: ['all', 'one', 'off'],
    resumeOnStart: ['off', 'ready', 'auto'],
  };

  const LYRICS_SIZE_PX = { sm: '22px', md: '27px', lg: '32px', xl: '38px' };

  const $ = (id) => document.getElementById(id);
  const t = (key, fallback, params) => (LM.t ? LM.t(key, fallback, params) : (fallback || key));

  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtBytes(bytes) {
    const b = Number(bytes || 0);
    if (b >= 1024 ** 3) return `${(b / 1024 ** 3).toFixed(2)} GB`;
    if (b >= 1024 ** 2) return `${(b / 1024 ** 2).toFixed(1)} MB`;
    if (b >= 1024) return `${(b / 1024).toFixed(0)} KB`;
    return `${b} B`;
  }

  function sanitizePrefs(raw) {
    const out = { ...DEFAULTS };
    if (!raw || typeof raw !== 'object') return out;

    // 兼容旧版本 v1 字段迁移
    const src = { ...raw };
    if (src.theme && !src.themeMode) src.themeMode = src.theme;
    if (src.lang && !src.language) src.language = src.lang;
    if (src.quality && !src.streamQuality) src.streamQuality = src.quality;

    for (const [k, allowed] of Object.entries(ENUMS)) {
      if (typeof src[k] === 'string' && allowed.includes(src[k])) {
        out[k] = src[k];
      }
    }
    ['lyricsAutoScroll', 'shuffle', 'rememberVolume', 'rememberTrack', 'rememberPosition'].forEach((bk) => {
      if (typeof src[bk] === 'boolean') out[bk] = src[bk];
    });
    out.schema_version = SCHEMA_VERSION;
    return out;
  }

  function loadPrefs() {
    try {
      const saved = localStorage.getItem(STORAGE_KEY);
      if (saved) {
        return sanitizePrefs(JSON.parse(saved));
      }
    } catch {}
    // 首次从 v2.4~v2.6 旧 localStorage 键迁移
    const legacy = {
      themeMode: localStorage.getItem('am_theme_mode') || localStorage.getItem('am_theme') || DEFAULTS.themeMode,
      motion: localStorage.getItem('am_motion') || DEFAULTS.motion,
      language: localStorage.getItem('am_lang') || DEFAULTS.language,
      streamQuality: localStorage.getItem('am_quality') || DEFAULTS.streamQuality,
      repeat: localStorage.getItem('am_repeat') || DEFAULTS.repeat,
      shuffle: localStorage.getItem('am_shuffle') === '1',
      lyricsDefaultDisplay: localStorage.getItem('am_disc_mode') === 'square' ? 'square' : 'disc',
    };
    return sanitizePrefs(legacy);
  }

  function savePrefs(prefs) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
      localStorage.setItem('am_theme_mode', prefs.themeMode);
      localStorage.setItem('am_motion', prefs.motion);
      localStorage.setItem('am_lang', prefs.language);
      localStorage.setItem('am_quality', prefs.streamQuality);
      localStorage.setItem('am_repeat', prefs.repeat);
      localStorage.setItem('am_shuffle', prefs.shuffle ? '1' : '0');
    } catch {}
  }

  let prefs = loadPrefs();
  let activeCategory = 'appearance';
  let mobileShowDetail = false;
  let hostLibraryInfo = null;
  let sessionRestoredOnce = false;

  function resolveTheme(mode) {
    if (mode === 'system') {
      return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    return mode === 'dark' ? 'dark' : 'light';
  }

  function applyTypographyAndLyricsPrefs() {
    const root = document.documentElement;
    root.setAttribute('data-font-ui', prefs.uiFont);
    root.setAttribute('data-font-size', prefs.uiFontSize);
    root.setAttribute('data-font-lyrics', prefs.lyricsFont);
    root.setAttribute('data-lyrics-emphasis', prefs.lyricsEmphasis);
    root.style.setProperty('--lyrics-font-size', LYRICS_SIZE_PX[prefs.lyricsSize] || '27px');
    root.style.setProperty('--lyrics-align', prefs.lyricsAlign);
  }

  function applyAllPrefs(originEl = null) {
    savePrefs(prefs);
    applyTypographyAndLyricsPrefs();
    if (LM.motion) LM.motion.applyMotionLevel(prefs.motion);
    if (LM.visualizer && LM.visualizer.setMode) LM.visualizer.setMode(prefs.visualizerMode);

    const resolvedTheme = resolveTheme(prefs.themeMode);
    if (LM.ctx && LM.ctx.applyTheme) {
      if (originEl && LM.motion && LM.ctx.state.theme !== resolvedTheme) {
        LM.motion.switchThemeAnimated(resolvedTheme, LM.ctx.applyTheme, originEl);
      } else {
        LM.ctx.applyTheme(resolvedTheme);
      }
    } else {
      document.documentElement.setAttribute('data-theme', resolvedTheme);
    }

    if (LM.ctx) {
      const st = LM.ctx.state;
      st.streamQuality = prefs.streamQuality;
      st.repeat = prefs.repeat;
      st.shuffle = !!prefs.shuffle;
      st.discMode = prefs.lyricsDefaultDisplay !== 'square';
      localStorage.setItem('am_disc_mode', st.discMode ? 'disc' : 'square');
      const qSel = $('stream-quality');
      if (qSel) qSel.value = prefs.streamQuality;
      LM.ctx.syncDockQualityPill();
      LM.ctx.applyDiscModeUI();
      if (LM.ctx.syncTransportModes) LM.ctx.syncTransportModes();
    }
  }

  function setThemePreference(mode, originEl = null) {
    if (!ENUMS.themeMode.includes(mode)) return;
    prefs.themeMode = mode;
    savePrefs(prefs);
    const resolved = resolveTheme(mode);
    if (LM.ctx && LM.ctx.applyTheme) {
      if (LM.motion && LM.ctx.state.theme !== resolved) {
        LM.motion.switchThemeAnimated(resolved, LM.ctx.applyTheme, originEl);
      } else {
        LM.ctx.applyTheme(resolved);
      }
    }
    if (isOpen() && activeCategory === 'appearance') render();
  }

  // ---------- 记忆播放进度与启动恢复（遵守浏览器自动播放策略） ----------
  function savePlaybackSession() {
    if (!LM.ctx) return;
    const tr = LM.ctx.state.currentTrack;
    if (!prefs.rememberTrack || !tr || tr.is_demo || tr.is_local_blob) return;
    const payload = {
      trackId: tr.id,
      position: prefs.rememberPosition ? Math.floor(LM.ctx.audio.currentTime || 0) : 0,
      savedAt: Date.now(),
    };
    try {
      localStorage.setItem(SESSION_KEY, JSON.stringify(payload));
    } catch {}
  }

  function tryRestoreLastSession() {
    if (sessionRestoredOnce || !LM.ctx) return;
    sessionRestoredOnce = true;
    if (!prefs.rememberTrack || prefs.resumeOnStart === 'off') return;
    const st = LM.ctx.state;
    if (st.currentTrack || !st.allTracks.length) return;
    let raw = null;
    try {
      raw = JSON.parse(localStorage.getItem(SESSION_KEY) || 'null');
    } catch {
      return;
    }
    if (!raw || !raw.trackId) return;
    const track = st.allTracks.find((x) => x.id === raw.trackId);
    if (!track) return;

    const audio = LM.ctx.audio;
    if (!st.queue || !st.queue.length) {
      st.queue = st.allTracks.slice();
    }
    const existingIdx = st.queue.findIndex((x) => x.id === track.id);
    if (existingIdx >= 0) {
      st.queueIdx = existingIdx;
    } else {
      st.queue = st.allTracks.slice();
      st.queueIdx = Math.max(0, st.queue.findIndex((x) => x.id === track.id));
    }
    st.currentTrack = track;
    audio.src = `/api/stream/${track.id}?format=${encodeURIComponent(st.streamQuality)}`;
    LM.ctx.syncNowPlayingUI(track);
    LM.ctx.renderQueuePanel();
    LM.ctx.loadLyrics(track, false);

    const pos = prefs.rememberPosition ? Number(raw.position || 0) : 0;
    audio.addEventListener(
      'loadedmetadata',
      () => {
        if (pos > 0 && isFinite(audio.duration) && pos < audio.duration - 2) {
          audio.currentTime = pos;
        }
        if (prefs.resumeOnStart === 'auto') {
          LM.ctx.smoothPlay().catch(() => {
            LM.ctx.toast(t('player.restoredReady', '已恢复上次播放进度，点击播放键继续'));
          });
        }
      },
      { once: true }
    );
  }

  // ---------- 精简 4 分类设置中心 UI（剔除繁琐低价值旋钮，直接固化最优默认参数） ----------
  const CATEGORIES = [
    {
      id: 'appearance',
      key: 'settings.cat.appearance',
      fallback: '外观与语言',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>',
    },
    {
      id: 'playback',
      key: 'settings.cat.playback',
      fallback: '播放体验',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M10 8l6 4-6 4V8z" fill="currentColor" stroke="none"/></svg>',
    },
    {
      id: 'library',
      key: 'settings.cat.library',
      fallback: '曲库与缓存',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>',
    },
    {
      id: 'about',
      key: 'settings.cat.about',
      fallback: '关于',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></svg>',
    },
  ];

  function isOpen() {
    const m = $('modal-settings');
    return !!(m && !m.hidden);
  }

  async function refreshHostLibraryInfo() {
    if (!LM.ctx || LM.ctx.state.guestMode) {
      hostLibraryInfo = null;
      return;
    }
    try {
      const res = await fetch('/api/settings/library');
      if (res.ok) hostLibraryInfo = await res.json();
    } catch {
      hostLibraryInfo = null;
    }
  }

  async function openSettings(category = 'appearance') {
    activeCategory = CATEGORIES.some((c) => c.id === category) ? category : 'appearance';
    mobileShowDetail = false;
    render();
    const m = $('modal-settings');
    if (LM.ctx && LM.ctx.showModal) LM.ctx.showModal(m);
    else if (m) m.hidden = false;
    if (LM.ctx && LM.ctx.pushUiHistory) LM.ctx.pushUiHistory('modal');
    if (activeCategory === 'library') {
      await refreshHostLibraryInfo();
      render();
    }
  }

  function closeSettings() {
    const m = $('modal-settings');
    if (!m || m.hidden) return;
    if (LM.ctx && LM.ctx.hideModal) LM.ctx.hideModal(m);
    else m.hidden = true;
    if (LM.ctx && LM.ctx.popUiHistoryTag) LM.ctx.popUiHistoryTag('modal');
  }

  function choicePills(group, options, current) {
    return `<div class="set-pills">${options
      .map(
        (o) =>
          `<button type="button" class="set-pill ${o.val === current ? 'active' : ''}" data-set-key="${group}" data-set-val="${esc(o.val)}">${esc(o.label)}</button>`
      )
      .join('')}</div>`;
  }

  function toggleSwitch(key, checked, label, disabled = false) {
    return `
      <label class="set-switch-row ${disabled ? 'is-disabled' : ''}">
        <span>${esc(label)}</span>
        <input type="checkbox" class="set-switch-input" data-set-toggle="${key}" ${checked ? 'checked' : ''} ${disabled ? 'disabled' : ''} />
      </label>
    `;
  }

  function renderCategoryContent() {
    const isGuest = !!(LM.ctx && LM.ctx.state.guestMode);

    if (activeCategory === 'appearance') {
      return `
        <div class="set-card">
          <h4>外观主题</h4>
          <p class="set-desc">默认采用黑曜深色；白天模式采用低饱和冰川冷雾银蓝琉璃，柔和护眼。</p>
          ${choicePills(
            'themeMode',
            [
              { val: 'dark', label: '黑曜深色（默认）' },
              { val: 'light', label: '冰川浅色' },
              { val: 'system', label: t('settings.themeSystem', '跟随系统') },
            ],
            prefs.themeMode
          )}
        </div>
        <div class="set-card">
          <h4>实时律动视觉</h4>
          <p class="set-desc">随真实播放音频驱动液态极光、黑胶声纹与流光进度，暂停与后台自动停机节能。</p>
          ${choicePills(
            'visualizerMode',
            [
              { val: 'quiet', label: '静谧' },
              { val: 'soft', label: '柔和' },
              { val: 'adaptive', label: '自适应（默认）' },
              { val: 'immersive', label: '沉浸' },
            ],
            prefs.visualizerMode
          )}
        </div>
        <div class="set-card">
          <h4>${esc(t('settings.langTitle', '界面语言'))}</h4>
          ${choicePills(
            'language',
            [
              { val: 'system', label: t('settings.langSystem', '跟随系统') },
              { val: 'zh-CN', label: '简体中文' },
              { val: 'en', label: 'English' },
              { val: 'ja', label: '日本語' },
              { val: 'zh-TW', label: '繁體中文' },
            ],
            prefs.language
          )}
        </div>
      `;
    }

    if (activeCategory === 'playback') {
      const pp = LM.playbackPro ? LM.playbackPro.getPrefs() : { gapless: true, crossfadeSec: 0, loudnessNorm: false, remoteRole: 'off', remoteCode: '' };
      const sleepTxt = LM.playbackPro ? LM.playbackPro.getSleepSummary() : '已关闭';
      return `
        <div class="set-card">
          <h4>声音与过渡</h4>
          <p class="set-desc">无缝连播、断点续播与最高无损直出已默认优化开启；下列选项按听感偏好自由调节。</p>
          ${toggleSwitch('proLoudness', !!pp.loudnessNorm, '无损音量均衡（按 LUFS 平衡不同歌曲响度，默认关闭）')}
          <div style="margin-top:12px;">
            <div class="set-sub-label">歌曲淡入淡出</div>
            <div class="set-pills">
              ${[
                { v: 0, l: '关闭' },
                { v: 1.5, l: '1.5 秒' },
                { v: 3, l: '3 秒' },
                { v: 5, l: '5 秒' },
              ].map((x) => `<button type="button" class="set-pill ${Number(pp.crossfadeSec) === x.v ? 'active' : ''}" data-pro-fade="${x.v}">${x.l}</button>`).join('')}
            </div>
          </div>
        </div>
        <div class="set-card">
          <h4>睡眠定时（当前：${esc(sleepTxt)}）</h4>
          <div class="set-pills">
            <button type="button" class="set-pill" data-pro-sleep="off">关闭</button>
            <button type="button" class="set-pill" data-pro-sleep="after_track">本曲结束后停止</button>
            <button type="button" class="set-pill" data-pro-sleep="15">15 分钟</button>
            <button type="button" class="set-pill" data-pro-sleep="30">30 分钟</button>
            <button type="button" class="set-pill" data-pro-sleep="60">60 分钟</button>
          </div>
          <div style="margin-top:10px;display:flex;gap:6px;align-items:center;">
            <input type="number" id="settings-sleep-custom" class="dialog-input" min="1" max="360" placeholder="自定义分钟 (1~360)" style="max-width:165px;margin:0;padding:6px 10px;font-size:12.5px;" />
            <button type="button" class="am-btn-glass btn-xs" data-set-act="pro-sleep-custom">设定定时</button>
          </div>
        </div>
        <div class="set-card">
          <h4>跨设备播放联动（可选）</h4>
          <p class="set-desc">开启后凭 6 位配对码支持手机遥控电脑播放，默认关闭。</p>
          ${!isGuest
            ? `
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px;">
                <button type="button" class="${pp.remoteRole === 'host' ? 'am-btn-red' : 'am-btn-tint'} btn-xs" data-set-act="remote-host-toggle">
                  ${pp.remoteRole === 'host' ? '关闭本机被控' : '开启本机播放联动'}
                </button>
                ${pp.remoteRole === 'host' && pp.remoteCode
                  ? `<span class="set-sub-label" style="margin:0;">配对码：<strong style="font-size:15px;letter-spacing:0.12em;">${esc(pp.remoteCode)}</strong></span>
                     <button type="button" class="am-btn-glass btn-xs" data-set-act="remote-host-rotate">刷新</button>`
                  : ''}
              </div>
            `
            : `
              <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:8px;">
                <input type="text" id="settings-remote-code" class="dialog-input" style="max-width:140px;margin:0;padding:6px 10px;font-size:13px;" placeholder="输入 6 位配对码" value="${esc(pp.remoteCode || '')}" maxlength="6" />
                <button type="button" class="am-btn-tint btn-xs" data-set-act="remote-pair-ctrl">连接遥控</button>
                ${pp.remoteRole !== 'off' ? `<button type="button" class="am-btn-glass btn-xs" data-set-act="remote-pair-off">断开</button>` : ''}
              </div>
            `}
        </div>
      `;
    }

    if (activeCategory === 'library') {
      if (isGuest) {
        return `<div class="set-card"><div class="delete-alert warn">${esc(t('settings.libGuestLock'))}</div></div>`;
      }
      if (!hostLibraryInfo) {
        return `<div class="set-card"><p class="set-desc">${esc(t('common.loading'))}</p></div>`;
      }
      const info = hostLibraryInfo;
      const cache = info.cache || { transcode: { bytes: 0, count: 0 }, covers: { bytes: 0, count: 0 }, lyrics: { bytes: 0, count: 0 }, total_bytes: 0 };
      const folders = info.folders || [];
      const exTracks = info.excluded_tracks || [];
      const ck = info.cookie_settings || { has_cookies_file: false, cookies_file_domains: [], cookie_browsers: [] };
      const ckBrowsers = new Set(ck.cookie_browsers || []);

      return `
        <div class="set-card">
          <h4>抓歌来源 Cookie 授权（本机可选 · 抖音 / B站 Hi-Res）</h4>
          <p class="set-desc">开源版默认关闭浏览器 Cookie 读取。仅当抓取抖音原链或 B 站高音质受限时，可在本机主动开启（仅保存于本机配置，绝不上传）。</p>
          <div class="set-pills" style="margin-top:8px;">
            <button type="button" class="set-pill ${ckBrowsers.has('edge') ? 'active' : ''}" data-cookie-browser="edge">${ckBrowsers.has('edge') ? '✓ ' : ''}允许本机 Edge</button>
            <button type="button" class="set-pill ${ckBrowsers.has('chrome') ? 'active' : ''}" data-cookie-browser="chrome">${ckBrowsers.has('chrome') ? '✓ ' : ''}允许本机 Chrome</button>
            <button type="button" class="set-pill ${ckBrowsers.has('firefox') ? 'active' : ''}" data-cookie-browser="firefox">${ckBrowsers.has('firefox') ? '✓ ' : ''}允许本机 Firefox</button>
          </div>
          <div style="margin-top:10px;font-size:12px;color:var(--text-2);">
            本地 cookies.txt 状态：${ck.has_cookies_file
              ? `<strong style="color:var(--accent);">已配置</strong>${(ck.cookies_file_domains || []).length ? `（含 ${esc(ck.cookies_file_domains.join(' / '))}）` : ''}`
              : '未配置'}
          </div>
          <textarea id="settings-cookies-text" rows="3" class="dialog-input" style="margin-top:8px;font-family:ui-monospace,Consolas,monospace;font-size:11.5px;" placeholder="可选：粘贴 Netscape 格式 cookies.txt 内容（保存至隐藏缓存目录）"></textarea>
          <div style="margin-top:8px;display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="am-btn-tint btn-xs" data-set-act="save-cookies-text">保存 cookies.txt</button>
            ${ck.has_cookies_file ? `<button type="button" class="am-btn-glass btn-xs" data-set-act="clear-cookies-file">清除 cookies.txt</button>` : ''}
          </div>
        </div>
        <div class="set-card">
          <h4>音乐目录与一键整理</h4>
          <div class="delete-path-box">${esc(info.archive_dir || '')}</div>
          <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="am-btn-glass btn-xs" data-set-act="open-folders">${esc(t('nav.manageFolders', '管理目录'))}</button>
            <button type="button" class="am-btn-tint btn-xs" data-set-act="full-scan">${esc(t('nav.fullScan', '全盘扫描'))}</button>
            <button type="button" class="am-btn-red btn-xs" data-set-act="open-organizer">一键整理音乐信息</button>
            ${info.has_organize_undo ? `<button type="button" class="am-btn-glass btn-xs" data-set-act="undo-organize">撤销上次整理</button>` : ''}
          </div>
          ${folders.length
            ? `<div style="margin-top:10px;">${folders
                .map(
                  (f) => `
                    <div class="folder-row" style="margin-top:6px;">
                      <div style="min-width:0;flex:1;"><strong>${esc(f.name)}</strong><div class="folder-row-path">${esc(f.path)}</div></div>
                      <button type="button" class="am-btn-glass btn-xs" data-set-rm-folder="${esc(f.path)}">${esc(t('common.remove'))}</button>
                    </div>
                  `
                )
                .join('')}</div>`
            : ''}
          <div style="margin-top:10px;">
            ${toggleSwitch('hostScanUsb', !!info.scan_usb, t('settings.libScanUsb', '插入 U 盘时自动识别其中的音乐'))}
          </div>
        </div>
        ${exTracks.length
          ? `<div class="set-card">
              <h4>已移出曲库的歌曲 (${exTracks.length})</h4>
              <button type="button" class="am-btn-tint btn-xs" data-set-act="restore-all-tracks">${esc(t('excl.restoreAll'))}</button>
            </div>`
          : ''}
        <div class="set-card">
          <h4>${esc(t('settings.cacheTitle'))} · ${fmtBytes(cache.total_bytes)}</h4>
          <div class="delete-alert safe">${esc(t('settings.cacheSafeNote'))}</div>
          <label class="set-cache-row"><input type="checkbox" class="set-cache-chk" value="transcode" checked /><span>${esc(t('settings.cacheTranscode'))}</span><em>${fmtBytes(cache.transcode.bytes)} (${cache.transcode.count})</em></label>
          <label class="set-cache-row"><input type="checkbox" class="set-cache-chk" value="covers" checked /><span>${esc(t('settings.cacheCovers'))}</span><em>${fmtBytes(cache.covers.bytes)} (${cache.covers.count})</em></label>
          <label class="set-cache-row"><input type="checkbox" class="set-cache-chk" value="lyrics" /><span>${esc(t('settings.cacheLyrics'))}</span><em>${fmtBytes(cache.lyrics.bytes)} (${cache.lyrics.count})</em></label>
          <div style="margin-top:10px;">
            <button type="button" class="am-btn-red btn-xs" data-set-act="clear-cache">${esc(t('settings.cacheClearBtn'))}</button>
          </div>
        </div>
      `;
    }

    // About
    return `
      <div class="set-card set-about-hero">
        <img src="/icon.svg?v=300" alt="LiquidMusic" class="set-about-logo" />
        <div>
          <h3 style="margin:0 0 4px;">LiquidMusic</h3>
          <div class="set-about-ver">${esc(t('settings.aboutVersion'))}: <strong>v3.1.1</strong> · ${esc(t('settings.aboutLicense'))}: <strong>MIT</strong></div>
          <p class="set-desc" style="margin-top:8px;">${esc(t('settings.aboutDesc'))}</p>
        </div>
      </div>
      <div class="set-card">
        <div class="set-action-row">
          <div>
            <strong>${esc(t('settings.resetConfig', '恢复默认设置'))}</strong>
            <p class="set-desc">将外观与播放偏好还原为出厂推荐值（绝不影响你的歌曲和歌单）。</p>
          </div>
          <button type="button" class="am-btn-glass btn-xs" data-set-act="reset-config">${esc(t('settings.resetConfig', '恢复默认'))}</button>
        </div>
      </div>
    `;
  }

  function render() {
    const navEl = $('settings-nav');
    const bodyEl = $('settings-content');
    const shellEl = $('settings-shell');
    const titleEl = $('settings-modal-title');
    const backBtn = $('btn-settings-mobile-back');
    if (!navEl || !bodyEl || !shellEl) return;

    if (titleEl) {
      const cat = CATEGORIES.find((c) => c.id === activeCategory);
      titleEl.textContent = mobileShowDetail && cat ? t(cat.key) : t('settings.title');
    }
    if (backBtn) backBtn.hidden = !mobileShowDetail;
    shellEl.classList.toggle('mobile-detail', mobileShowDetail);

    navEl.innerHTML = CATEGORIES.map(
      (c) => `
        <button type="button" class="set-nav-item ${c.id === activeCategory ? 'active' : ''}" data-set-cat="${c.id}">
          ${c.icon}
          <span>${esc(t(c.key))}</span>
          <em class="set-nav-arrow">›</em>
        </button>
      `
    ).join('');

    bodyEl.innerHTML = renderCategoryContent();
  }

  function exportSanitizedConfig() {
    // 严禁导出任何外网口令、token、凭证或本机私人绝对路径！
    const clean = {
      app: 'LiquidMusic',
      schema_version: SCHEMA_VERSION,
      exported_at: new Date().toISOString(),
      preferences: sanitizePrefs(prefs),
    };
    const blob = new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `liquidmusic-preferences-v${SCHEMA_VERSION}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    LM.ctx && LM.ctx.toast(t('settings.exported'));
  }

  function importConfigFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ''));
        const candidate = parsed && typeof parsed === 'object' ? (parsed.preferences || parsed) : null;
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
          throw new Error('invalid');
        }
        prefs = sanitizePrefs(candidate);
        applyAllPrefs();
        if (LM.i18n) LM.i18n.setLanguage(prefs.language);
        render();
        LM.ctx && LM.ctx.toast(t('settings.imported'));
      } catch {
        LM.ctx && LM.ctx.toast(t('settings.importInvalid'));
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  function bindSettingsEvents() {
    const openBtn = $('btn-open-settings');
    if (openBtn) {
      openBtn.addEventListener('click', () => {
        $('am-sidebar').classList.remove('open');
        $('sidebar-scrim').hidden = true;
        openSettings('appearance');
      });
    }
    const mobileBack = $('btn-settings-mobile-back');
    if (mobileBack) {
      mobileBack.addEventListener('click', () => {
        mobileShowDetail = false;
        render();
      });
    }

    const navEl = $('settings-nav');
    if (navEl) {
      navEl.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-set-cat]');
        if (!btn) return;
        activeCategory = btn.dataset.setCat;
        if (window.innerWidth <= 760) mobileShowDetail = true;
        render();
        if (activeCategory === 'library') {
          await refreshHostLibraryInfo();
          render();
        }
      });
    }

    const contentEl = $('settings-content');
    if (contentEl) {
      contentEl.addEventListener('click', async (e) => {
        const pill = e.target.closest('[data-set-key]');
        if (pill) {
          const key = pill.dataset.setKey;
          const val = pill.dataset.setVal;
          if (key === 'themeMode') {
            setThemePreference(val, pill);
            return;
          }
          if (key === 'language') {
            prefs.language = val;
            savePrefs(prefs);
            if (LM.i18n) LM.i18n.setLanguage(val);
            render();
            return;
          }
          prefs[key] = val;
          applyAllPrefs(pill);
          if (key === 'defaultCover' && LM.ctx && LM.ctx.onCoverStyleChanged) {
            LM.ctx.onCoverStyleChanged();
          }
          render();
          return;
        }

        const rmFolder = e.target.closest('[data-set-rm-folder]');
        if (rmFolder) {
          await fetch('/api/folders/remove', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ path: rmFolder.dataset.setRmFolder }),
          });
          if (LM.ctx) await LM.ctx.loadLibrary(true, true);
          await refreshHostLibraryInfo();
          render();
          return;
        }

        const restoreTrack = e.target.closest('[data-set-restore-track]');
        if (restoreTrack && LM.selection) {
          await LM.selection.restoreExcludedTracks([restoreTrack.dataset.setRestoreTrack], false);
          await refreshHostLibraryInfo();
          render();
          return;
        }

        const restoreFolder = e.target.closest('[data-set-restore-folder]');
        if (restoreFolder) {
          await fetch('/api/settings/library', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ restore_excluded_folder: restoreFolder.dataset.setRestoreFolder }),
          });
          await refreshHostLibraryInfo();
          render();
          return;
        }

        const fadeBtn = e.target.closest('[data-pro-fade]');
        if (fadeBtn && LM.playbackPro) {
          LM.playbackPro.setPref('crossfadeSec', Number(fadeBtn.dataset.proFade));
          render();
          return;
        }
        const sleepBtn = e.target.closest('[data-pro-sleep]');
        if (sleepBtn && LM.playbackPro) {
          const v = sleepBtn.dataset.proSleep;
          if (v === 'off') LM.playbackPro.setSleepTimer('off');
          else if (v === 'after_track') LM.playbackPro.setSleepTimer('after_track');
          else LM.playbackPro.setSleepTimer('minutes', Number(v));
          render();
          return;
        }

        const ckBtn = e.target.closest('[data-cookie-browser]');
        if (ckBtn) {
          const browser = ckBtn.dataset.cookieBrowser;
          const cur = new Set(((hostLibraryInfo && hostLibraryInfo.cookie_settings && hostLibraryInfo.cookie_settings.cookie_browsers) || []));
          if (cur.has(browser)) cur.delete(browser);
          else cur.add(browser);
          const res = await fetch('/api/settings/library', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cookie_browsers: Array.from(cur) }),
          });
          if (res.ok) {
            if (LM.ctx) LM.ctx.toast(cur.has(browser) ? `已在本机开启 ${browser} Cookie 授权` : `已关闭 ${browser} Cookie 授权`);
            await refreshHostLibraryInfo();
            render();
          }
          return;
        }

        const actBtn = e.target.closest('[data-set-act]');
        if (!actBtn) return;
        const act = actBtn.dataset.setAct;
        if (act === 'save-cookies-text') {
          const txt = ($('settings-cookies-text')?.value || '').trim();
          if (!txt) {
            if (LM.ctx) LM.ctx.toast('请先粘贴 cookies.txt 内容');
            return;
          }
          const res = await fetch('/api/settings/library', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ cookies_text: txt }),
          });
          const data = await res.json();
          if (res.ok && data.ok) {
            if (LM.ctx) LM.ctx.toast('本地 cookies.txt 已保存，抓歌立即生效');
            await refreshHostLibraryInfo();
            render();
          } else if (LM.ctx) {
            LM.ctx.toast(data.error || 'cookies.txt 保存失败');
          }
          return;
        }
        if (act === 'clear-cookies-file') {
          const res = await fetch('/api/settings/library', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ clear_cookies_file: true }),
          });
          if (res.ok) {
            if (LM.ctx) LM.ctx.toast('已清除本地 cookies.txt');
            await refreshHostLibraryInfo();
            render();
          }
          return;
        }
        if (act === 'pro-sleep-custom' && LM.playbackPro) {
          const mins = Math.max(1, Math.min(360, Number($('settings-sleep-custom')?.value || 0)));
          if (mins > 0) {
            LM.playbackPro.setSleepTimer('minutes', mins);
            render();
          } else if (LM.ctx) {
            LM.ctx.toast('请输入 1~360 之间的分钟数');
          }
        } else if (act === 'pro-ab-toggle' && LM.playbackPro) {
          LM.playbackPro.setABPoint();
          render();
        } else if (act === 'pro-ab-clear' && LM.playbackPro) {
          LM.playbackPro.clearAB();
          render();
        } else if (act === 'pro-mini-player' && LM.playbackPro) {
          closeSettings();
          LM.playbackPro.toggleDesktopMiniPlayer();
        } else if (act === 'remote-host-toggle' && LM.playbackPro) {
          const cur = LM.playbackPro.getPrefs().remoteRole === 'host';
          await LM.playbackPro.configureRemoteHost(!cur, false);
          render();
        } else if (act === 'remote-host-rotate' && LM.playbackPro) {
          await LM.playbackPro.configureRemoteHost(true, true);
          render();
        } else if ((act === 'remote-pair-ctrl' || act === 'remote-pair-disp') && LM.playbackPro) {
          const code = ($('settings-remote-code')?.value || '').trim();
          await LM.playbackPro.pairAsRemoteClient(act === 'remote-pair-disp' ? 'display' : 'controller', code);
          render();
        } else if (act === 'remote-pair-off' && LM.playbackPro) {
          await LM.playbackPro.pairAsRemoteClient('off', '');
          render();
        } else if (act === 'open-organizer') {
          closeSettings();
          if (LM.organizer) LM.organizer.open(false);
        } else if (act === 'undo-organize') {
          if (LM.organizer) {
            await LM.organizer.undoLastOrganize();
            await refreshHostLibraryInfo();
            render();
          }
        } else if (act === 'save-acoustid') {
          const inp = $('settings-acoustid-input');
          const keyVal = inp ? inp.value.trim() : '';
          const res = await fetch('/api/settings/recognition', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ acoustid_api_key: keyVal }),
          });
          if (res.ok) {
            if (LM.ctx) LM.ctx.toast(keyVal ? 'AcoustID Key 已保存' : '已清除 AcoustID Key');
            await refreshHostLibraryInfo();
            render();
          }
        } else if (act === 'open-folders') {
          closeSettings();
          const b = $('btn-open-folders');
          if (b) b.click();
        } else if (act === 'full-scan') {
          closeSettings();
          const b = $('btn-side-scan-all');
          if (b) b.click();
        } else if (act === 'restore-all-tracks' && LM.selection) {
          await LM.selection.restoreExcludedTracks([], true);
          await refreshHostLibraryInfo();
          render();
        } else if (act === 'restore-all-folders') {
          await fetch('/api/settings/library', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ restore_all_excluded_folders: true }),
          });
          await refreshHostLibraryInfo();
          render();
        } else if (act === 'clear-cache') {
          const scopes = Array.from(contentEl.querySelectorAll('.set-cache-chk:checked')).map((el) => el.value);
          if (!scopes.length) return;
          const res = await fetch('/api/cache/clear', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ scopes }),
          });
          const data = await res.json();
          if (res.ok && data.ok) {
            if (LM.ctx) LM.ctx.toast(t('settings.cacheCleared', '', { size: fmtBytes(data.freed_bytes), n: data.removed_files }));
            await refreshHostLibraryInfo();
            render();
          }
        } else if (act === 'export-config') {
          exportSanitizedConfig();
        } else if (act === 'reset-config' && LM.ctx) {
          const ok = await LM.ctx.openGlassDialog({
            title: t('settings.resetConfirmTitle'),
            desc: t('settings.resetConfirmDesc'),
            confirmText: t('common.confirm'),
            danger: true,
          });
          if (!ok) return;
          prefs = { ...DEFAULTS };
          applyAllPrefs();
          if (LM.i18n) LM.i18n.setLanguage(prefs.language);
          render();
          LM.ctx.toast(t('settings.resetDone'));
        }
      });

      contentEl.addEventListener('change', async (e) => {
        if (e.target.id === 'settings-custom-cover-file') {
          const f = e.target.files && e.target.files[0];
          if (f) {
            const reader = new FileReader();
            reader.onload = async () => {
              try {
                const res = await fetch('/api/covers/default/custom', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ image_base64: String(reader.result || '') }),
                });
                const data = await res.json();
                if (res.ok && data.ok) {
                  prefs.defaultCover = 'custom';
                  savePrefs(prefs);
                  if (LM.ctx && LM.ctx.onCustomCoverUploaded) LM.ctx.onCustomCoverUploaded();
                  if (LM.ctx) LM.ctx.toast('已设置自定义默认专辑封面');
                  render();
                } else {
                  if (LM.ctx) LM.ctx.toast(data.error || '自定义封面上传失败');
                }
              } catch {
                if (LM.ctx) LM.ctx.toast('自定义封面上传失败');
              }
            };
            reader.readAsDataURL(f);
          }
          e.target.value = '';
          return;
        }
        if (e.target.id === 'settings-import-file') {
          const f = e.target.files && e.target.files[0];
          if (f) importConfigFile(f);
          e.target.value = '';
          return;
        }
        const sel = e.target.closest('[data-set-select]');
        if (sel) {
          prefs[sel.dataset.setSelect] = sel.value;
          applyAllPrefs();
          return;
        }
        const sw = e.target.closest('[data-set-toggle]');
        if (sw) {
          const key = sw.dataset.setToggle;
          if (key === 'proGapless' && LM.playbackPro) {
            LM.playbackPro.setPref('gapless', sw.checked);
            return;
          }
          if (key === 'proLoudness' && LM.playbackPro) {
            LM.playbackPro.setPref('loudnessNorm', sw.checked);
            return;
          }
          if (key === 'hostScanUsb') {
            await fetch('/api/settings/library', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ scan_usb: sw.checked }),
            });
            if (LM.ctx) await LM.ctx.loadLibrary(true, true);
            await refreshHostLibraryInfo();
            render();
            return;
          }
          prefs[key] = sw.checked;
          applyAllPrefs();
        }
      });
    }

    // 系统主题变化监听（跟随系统模式实时切换）
    if (window.matchMedia) {
      const mq = window.matchMedia('(prefers-color-scheme: dark)');
      const onSysChange = () => {
        if (prefs.themeMode === 'system') {
          const resolved = resolveTheme('system');
          if (LM.ctx && LM.ctx.applyTheme) LM.ctx.applyTheme(resolved);
        }
      };
      if (mq.addEventListener) mq.addEventListener('change', onSysChange);
      else if (mq.addListener) mq.addListener(onSysChange);
    }

    // 定期记忆当前播放曲目与位置
    setInterval(savePlaybackSession, 4000);
    window.addEventListener('beforeunload', savePlaybackSession);

    applyAllPrefs();
  }

  LM.settings = {
    getPrefs: () => ({ ...prefs }),
    open: openSettings,
    close: closeSettings,
    isOpen,
    render,
    setThemePreference,
    applyAllPrefs,
    tryRestoreLastSession,
    savePlaybackSession,
    bindEvents: bindSettingsEvents,
  };
})();
