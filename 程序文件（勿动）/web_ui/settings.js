(() => {
  'use strict';

  const LM = (window.LM = window.LM || {});
  const SCHEMA_VERSION = 2;
  const STORAGE_KEY = 'lm_prefs_v2';
  const SESSION_KEY = 'lm_last_session';

  const DEFAULTS = {
    schema_version: SCHEMA_VERSION,
    themeMode: 'light', // system | light | dark
    motion: 'full', // full | lite | off
    language: 'system', // system | zh-CN | en | ja | zh-TW
    uiFont: 'system', // system | sans | rounded | serif
    uiFontSize: 'md', // sm | md | lg | xl
    lyricsFont: 'system', // system | sans | rounded | serif
    lyricsSize: 'md', // sm | md | lg | xl
    lyricsAlign: 'left', // left | center | right
    lyricsAutoScroll: true,
    lyricsEmphasis: 'glow', // glow | scale | clean
    lyricsDefaultDisplay: 'disc', // disc | square | lyrics
    streamQuality: 'auto', // auto | mp3 | smooth
    repeat: 'all', // all | one | off
    shuffle: false,
    rememberVolume: true,
    rememberTrack: true,
    rememberPosition: true,
    resumeOnStart: 'ready', // off | ready | auto
  };

  const ENUMS = {
    themeMode: ['system', 'light', 'dark'],
    motion: ['full', 'lite', 'off'],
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
    st.queue = st.allTracks.slice();
    st.queueIdx = Math.max(0, st.queue.findIndex((x) => x.id === track.id));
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

  // ---------- 设置中心 UI ----------
  const CATEGORIES = [
    {
      id: 'appearance',
      key: 'settings.cat.appearance',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M4.93 19.07l1.41-1.41M17.66 6.34l1.41-1.41"/></svg>',
    },
    {
      id: 'language',
      key: 'settings.cat.language',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M3.6 9h16.8M3.6 15h16.8M12 3a14.5 14.5 0 000 18M12 3a14.5 14.5 0 010 18"/></svg>',
    },
    {
      id: 'typography',
      key: 'settings.cat.typography',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7V5h16v2M12 5v14M9 19h6"/></svg>',
    },
    {
      id: 'playback',
      key: 'settings.cat.playback',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="9"/><path d="M10 8l6 4-6 4V8z" fill="currentColor" stroke="none"/></svg>',
    },
    {
      id: 'lyrics',
      key: 'settings.cat.lyrics',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7h16M4 12h12M4 17h9"/></svg>',
    },
    {
      id: 'library',
      key: 'settings.cat.library',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M22 19a2 2 0 01-2 2H4a2 2 0 01-2-2V5a2 2 0 012-2h5l2 3h9a2 2 0 012 2z"/></svg>',
    },
    {
      id: 'data',
      key: 'settings.cat.data',
      icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3v12M8 11l4 4 4-4M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2"/></svg>',
    },
    {
      id: 'about',
      key: 'settings.cat.about',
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
          <h4>${esc(t('settings.themeTitle'))}</h4>
          <p class="set-desc">${esc(t('settings.themeDesc'))}</p>
          ${choicePills(
            'themeMode',
            [
              { val: 'system', label: t('settings.themeSystem') },
              { val: 'light', label: t('settings.themeLight') },
              { val: 'dark', label: t('settings.themeDark') },
            ],
            prefs.themeMode
          )}
        </div>
        <div class="set-card">
          <h4>${esc(t('settings.motionTitle'))}</h4>
          <p class="set-desc">${esc(t('settings.motionDesc'))}</p>
          ${choicePills(
            'motion',
            [
              { val: 'full', label: t('settings.motionFull') },
              { val: 'lite', label: t('settings.motionLite') },
              { val: 'off', label: t('settings.motionOff') },
            ],
            prefs.motion
          )}
        </div>
      `;
    }

    if (activeCategory === 'language') {
      return `
        <div class="set-card">
          <h4>${esc(t('settings.langTitle'))}</h4>
          <p class="set-desc">${esc(t('settings.langDesc'))}</p>
          <div class="set-lang-grid">
            ${[
              { val: 'system', label: t('settings.langSystem'), sub: 'Auto' },
              { val: 'zh-CN', label: '简体中文', sub: 'zh-CN' },
              { val: 'en', label: 'English', sub: 'en' },
              { val: 'ja', label: '日本語', sub: 'ja' },
              { val: 'zh-TW', label: '繁體中文', sub: 'zh-TW' },
            ]
              .map(
                (item) => `
                  <button type="button" class="set-lang-card ${prefs.language === item.val ? 'active' : ''}" data-set-key="language" data-set-val="${item.val}">
                    <strong>${esc(item.label)}</strong>
                    <span>${esc(item.sub)}</span>
                  </button>
                `
              )
              .join('')}
          </div>
        </div>
      `;
    }

    if (activeCategory === 'typography') {
      const fonts = [
        { val: 'system', label: t('settings.font.system') },
        { val: 'sans', label: t('settings.font.sans') },
        { val: 'rounded', label: t('settings.font.rounded') },
        { val: 'serif', label: t('settings.font.serif') },
      ];
      const sizes = [
        { val: 'sm', label: t('settings.size.sm') },
        { val: 'md', label: t('settings.size.md') },
        { val: 'lg', label: t('settings.size.lg') },
        { val: 'xl', label: t('settings.size.xl') },
      ];
      return `
        <div class="set-card">
          <h4>${esc(t('settings.fontUiTitle'))}</h4>
          <p class="set-desc">${esc(t('settings.fontUiDesc'))}</p>
          ${choicePills('uiFont', fonts, prefs.uiFont)}
        </div>
        <div class="set-card">
          <h4>${esc(t('settings.fontSizeTitle'))}</h4>
          <p class="set-desc">${esc(t('settings.fontSizeDesc'))}</p>
          ${choicePills('uiFontSize', sizes, prefs.uiFontSize)}
        </div>
        <div class="set-card">
          <h4>${esc(t('settings.fontLyricsTitle'))}</h4>
          <p class="set-desc">${esc(t('settings.fontLyricsDesc'))}</p>
          ${choicePills('lyricsFont', fonts, prefs.lyricsFont)}
        </div>
        <div class="set-card set-preview-card">
          <div class="set-preview-label">${esc(t('settings.fontPreviewTitle'))}</div>
          <div class="set-preview-ui">${esc(t('settings.fontPreviewUi'))}</div>
          <div class="set-preview-lyrics">${esc(t('settings.fontPreviewLyrics'))}</div>
        </div>
      `;
    }

    if (activeCategory === 'playback') {
      return `
        <div class="set-card">
          <h4>${esc(t('settings.playbackQuality'))}</h4>
          <p class="set-desc">${esc(t('settings.playbackQualityDesc'))}</p>
          <select class="am-select" data-set-select="streamQuality">
            <option value="auto" ${prefs.streamQuality === 'auto' ? 'selected' : ''}>${esc(t('settings.qualityAuto'))}</option>
            <option value="mp3" ${prefs.streamQuality === 'mp3' ? 'selected' : ''}>${esc(t('settings.qualityMp3'))}</option>
            <option value="smooth" ${prefs.streamQuality === 'smooth' ? 'selected' : ''}>${esc(t('settings.qualitySmooth'))}</option>
          </select>
        </div>
        <div class="set-card">
          <h4>${esc(t('settings.playbackMode'))}</h4>
          ${choicePills(
            'repeat',
            [
              { val: 'all', label: t('settings.repeatAll') },
              { val: 'one', label: t('settings.repeatOne') },
              { val: 'off', label: t('settings.repeatOff') },
            ],
            prefs.repeat
          )}
          <div style="margin-top:12px;">
            ${toggleSwitch('shuffle', prefs.shuffle, t('settings.shuffleDefault'))}
          </div>
        </div>
        <div class="set-card">
          ${toggleSwitch('rememberVolume', prefs.rememberVolume, t('settings.rememberVolume'))}
          ${toggleSwitch('rememberTrack', prefs.rememberTrack, t('settings.rememberTrack'))}
          ${toggleSwitch('rememberPosition', prefs.rememberPosition, t('settings.rememberPos'))}
          <div style="margin-top:12px;">
            <div class="set-sub-label">${esc(t('settings.resumeOnStart'))}</div>
            <select class="am-select" data-set-select="resumeOnStart">
              <option value="off" ${prefs.resumeOnStart === 'off' ? 'selected' : ''}>${esc(t('settings.resumeOff'))}</option>
              <option value="ready" ${prefs.resumeOnStart === 'ready' ? 'selected' : ''}>${esc(t('settings.resumeReady'))}</option>
              <option value="auto" ${prefs.resumeOnStart === 'auto' ? 'selected' : ''}>${esc(t('settings.resumeAuto'))}</option>
            </select>
          </div>
        </div>
      `;
    }

    if (activeCategory === 'lyrics') {
      return `
        <div class="set-card">
          <h4>${esc(t('settings.fontLyricsTitle'))}</h4>
          ${choicePills(
            'lyricsFont',
            [
              { val: 'system', label: t('settings.font.system') },
              { val: 'sans', label: t('settings.font.sans') },
              { val: 'rounded', label: t('settings.font.rounded') },
              { val: 'serif', label: t('settings.font.serif') },
            ],
            prefs.lyricsFont
          )}
        </div>
        <div class="set-card">
          <h4>${esc(t('settings.lyricsSize'))}</h4>
          ${choicePills(
            'lyricsSize',
            [
              { val: 'sm', label: t('settings.size.sm') },
              { val: 'md', label: t('settings.size.md') },
              { val: 'lg', label: t('settings.size.lg') },
              { val: 'xl', label: t('settings.size.xl') },
            ],
            prefs.lyricsSize
          )}
        </div>
        <div class="set-card">
          <h4>${esc(t('settings.lyricsAlign'))}</h4>
          ${choicePills(
            'lyricsAlign',
            [
              { val: 'left', label: t('settings.alignLeft') },
              { val: 'center', label: t('settings.alignCenter') },
              { val: 'right', label: t('settings.alignRight') },
            ],
            prefs.lyricsAlign
          )}
        </div>
        <div class="set-card">
          <h4>${esc(t('settings.lyricsEmphasis'))}</h4>
          ${choicePills(
            'lyricsEmphasis',
            [
              { val: 'glow', label: t('settings.emphGlow') },
              { val: 'scale', label: t('settings.emphScale') },
              { val: 'clean', label: t('settings.emphClean') },
            ],
            prefs.lyricsEmphasis
          )}
          <div style="margin-top:12px;">
            ${toggleSwitch('lyricsAutoScroll', prefs.lyricsAutoScroll, t('settings.lyricsAutoScroll'))}
          </div>
        </div>
        <div class="set-card">
          <h4>${esc(t('settings.lyricsDefaultDisplay'))}</h4>
          ${choicePills(
            'lyricsDefaultDisplay',
            [
              { val: 'disc', label: t('settings.dispDisc') },
              { val: 'square', label: t('settings.dispSquare') },
              { val: 'lyrics', label: t('settings.dispLyrics') },
            ],
            prefs.lyricsDefaultDisplay
          )}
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
      const drives = info.drives || [];
      const exTracks = info.excluded_tracks || [];
      const exFolders = info.excluded_folders || [];

      return `
        <div class="set-card">
          <h4>${esc(t('settings.libBuiltin'))}</h4>
          <div class="delete-path-box">${esc(info.archive_dir || '')}</div>
          <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="am-btn-glass btn-xs" data-set-act="open-folders">${esc(t('nav.manageFolders'))}</button>
            <button type="button" class="am-btn-tint btn-xs" data-set-act="full-scan">${esc(t('nav.fullScan'))}</button>
          </div>
        </div>
        <div class="set-card">
          <h4>${esc(t('settings.libFolders'))} (${folders.length})</h4>
          ${folders.length
            ? folders
                .map(
                  (f) => `
                    <div class="folder-row" style="margin-top:6px;">
                      <div style="min-width:0;flex:1;"><strong>${esc(f.name)}</strong><div class="folder-row-path">${esc(f.path)}</div></div>
                      <button type="button" class="am-btn-glass btn-xs" data-set-rm-folder="${esc(f.path)}">${esc(t('common.remove'))}</button>
                    </div>
                  `
                )
                .join('')
            : `<p class="set-desc">—</p>`}
        </div>
        <div class="set-card">
          <h4>${esc(t('settings.libUsb'))} (${drives.length})</h4>
          ${toggleSwitch('hostScanUsb', !!info.scan_usb, t('settings.libScanUsb'))}
          ${drives.length
            ? drives
                .map((d) => `<div class="folder-row" style="margin-top:6px;"><div><strong>${esc(d.display_name)}</strong><div class="folder-row-path">${d.track_count} ${esc(t('common.songsUnit'))} · ${d.free_gb} GB / ${d.total_gb} GB</div></div></div>`)
                .join('')
            : ''}
        </div>
        <div class="set-card">
          <h4>${esc(t('settings.libExcludedTracks'))} (${exTracks.length})</h4>
          ${exTracks.length
            ? `
              <div style="margin-bottom:8px;">
                <button type="button" class="am-btn-tint btn-xs" data-set-act="restore-all-tracks">${esc(t('excl.restoreAll'))}</button>
              </div>
              ${exTracks
                .map(
                  (it) => `
                    <div class="folder-row" style="margin-top:5px;">
                      <div style="min-width:0;flex:1;"><strong>${esc(it.title || it.id)}</strong><div class="folder-row-path">${esc(it.artist || '')}</div></div>
                      <button type="button" class="am-btn-glass btn-xs" data-set-restore-track="${esc(it.id)}">${esc(t('excl.restoreOne'))}</button>
                    </div>
                  `
                )
                .join('')}
            `
            : `<p class="set-desc">${esc(t('excl.empty'))}</p>`}
        </div>
        <div class="set-card">
          <h4>${esc(t('settings.libExcludedFolders'))} (${exFolders.length})</h4>
          ${exFolders.length
            ? `
              <div style="margin-bottom:8px;">
                <button type="button" class="am-btn-tint btn-xs" data-set-act="restore-all-folders">${esc(t('settings.libRestoreAllFolders'))}</button>
              </div>
              ${exFolders
                .map(
                  (p) => `
                    <div class="folder-row" style="margin-top:5px;">
                      <div class="folder-row-path" style="flex:1;">${esc(p)}</div>
                      <button type="button" class="am-btn-glass btn-xs" data-set-restore-folder="${esc(p)}">${esc(t('settings.libRestoreFolder'))}</button>
                    </div>
                  `
                )
                .join('')}
            `
            : `<p class="set-desc">${esc(t('settings.libNoExcludedFolders'))}</p>`}
        </div>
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

    if (activeCategory === 'data') {
      return `
        <div class="set-card">
          <p class="set-desc">${esc(t('settings.dataScopeNote'))}</p>
          <div class="set-action-row">
            <div>
              <strong>${esc(t('settings.exportConfig'))}</strong>
              <p class="set-desc">${esc(t('settings.exportDesc'))}</p>
            </div>
            <button type="button" class="am-btn-tint btn-xs" data-set-act="export-config">${esc(t('settings.exportConfig'))}</button>
          </div>
          <div class="set-action-row">
            <div>
              <strong>${esc(t('settings.importConfig'))}</strong>
              <p class="set-desc">${esc(t('settings.importDesc'))}</p>
            </div>
            <label class="am-btn-glass btn-xs" style="cursor:pointer;">
              ${esc(t('settings.importConfig'))}
              <input type="file" id="settings-import-file" accept=".json,application/json" hidden />
            </label>
          </div>
          <div class="set-action-row">
            <div>
              <strong>${esc(t('settings.resetConfig'))}</strong>
              <p class="set-desc">${esc(t('settings.resetDesc'))}</p>
            </div>
            <button type="button" class="am-btn-danger btn-xs" data-set-act="reset-config">${esc(t('settings.resetConfig'))}</button>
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
          <div class="set-about-ver">${esc(t('settings.aboutVersion'))}: <strong>v3.0.1</strong> · ${esc(t('settings.aboutLicense'))}: <strong>MIT</strong></div>
          <p class="set-desc" style="margin-top:8px;">${esc(t('settings.aboutDesc'))}</p>
        </div>
      </div>
      <div class="set-card">
        <h4>${esc(t('settings.aboutChangelog'))}</h4>
        <ul class="set-changelog">
          <li><strong>v3.0.1</strong> — 桌面端零重排 GPU 丝滑优化、扫码分享默认开放协作+一键只读保护、截图识别右上角清除、独立获取状态闭环与自动入歌单、启动自动热升级旧后台</li>
          <li><strong>v3.0.0</strong> — 正式开源版：统一回收站安全删除与平滑切歌、局域网/二维码/跨网统一可撤销访客权限隔离、前后端模块化重构与开源合规清理</li>
          <li><strong>v2.8.0</strong> — ${esc(t('settings.crystalRelease'))}</li>
          <li><strong>v2.7.0</strong> — 设置中心、多语言运行时国际化（简/英/日/繁）、字体排版、播放与歌词设置、安全缓存清理与脱敏配置备份</li>
          <li><strong>v2.6.0</strong> — 统一动效参数与按钮反馈、View Transitions 圆形扩散主题切换、光盘加减速保角、进度预览与大曲库虚拟滚动</li>
          <li><strong>v2.5.0</strong> — 全视图长按/快捷键多选与 13 项批量操作、回收站安全删除与曲库排除恢复、歌曲排序、响应式待播清单与优化菜单</li>
        </ul>
      </div>
      <div class="set-card">
        <h4>${esc(t('settings.aboutThirdParty'))}</h4>
        <p class="set-desc">FFmpeg (LGPL/GPL) · yt-dlp (Unlicense) · RapidOCR &amp; ONNX Runtime (Apache-2.0 / MIT) · ShazamIO (MIT) · segno (BSD-3-Clause) · LRCLIB Public API</p>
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

        const actBtn = e.target.closest('[data-set-act]');
        if (!actBtn) return;
        const act = actBtn.dataset.setAct;
        if (act === 'open-folders') {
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
