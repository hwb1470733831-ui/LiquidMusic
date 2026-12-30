(() => {
  'use strict';

  const LM = (window.LM = window.LM || {});
  const $ = (id) => document.getElementById(id);

  const PRO_PREF_KEY = 'lm_playback_pro_v1';
  const QUEUE_SESSION_KEY = 'lm_queue_session_v1';

  const proPrefs = {
    gapless: true,          // 无缝预缓冲连播
    crossfadeSec: 0,        // 淡入淡出秒数：0(关) | 1.5 | 3 | 5（默认关闭，不改变原始声音）
    loudnessNorm: false,    // 可选真实 LUFS / ReplayGain 音量均衡（默认关闭）
    nightDim: false,        // 平板沉浸夜间低亮度
    remoteRole: 'off',      // off | host | controller | display
    remoteCode: '',
  };

  function loadProPrefs() {
    try {
      const raw = JSON.parse(localStorage.getItem(PRO_PREF_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        if (typeof raw.gapless === 'boolean') proPrefs.gapless = raw.gapless;
        if ([0, 1.5, 3, 5].includes(Number(raw.crossfadeSec))) proPrefs.crossfadeSec = Number(raw.crossfadeSec);
        if (typeof raw.loudnessNorm === 'boolean') proPrefs.loudnessNorm = raw.loudnessNorm;
        if (typeof raw.nightDim === 'boolean') proPrefs.nightDim = raw.nightDim;
        if (['off', 'host', 'controller', 'display'].includes(raw.remoteRole)) proPrefs.remoteRole = raw.remoteRole;
        if (typeof raw.remoteCode === 'string') proPrefs.remoteCode = raw.remoteCode;
      }
    } catch {}
  }

  function saveProPrefs() {
    try {
      localStorage.setItem(PRO_PREF_KEY, JSON.stringify(proPrefs));
    } catch {}
  }

  function toast(msg) {
    if (LM.ctx && LM.ctx.toast) LM.ctx.toast(msg);
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }

  const isTouchDevice =
    (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) ||
    /android|ipad|iphone|harmony/i.test(navigator.userAgent);

  // ---------- 单一共享 Web Audio 链路（LUFS 无损线性增益 + 语音压低 + 实时律动 AnalyserNode 共用） ----------
  const audioBus = {
    ctx: null,
    src: null,
    loudnessGain: null,
    duckGain: null,
    analyser: null,
    attached: false,
    loudnessLinear: 1.0,
    duckLevel: 1.0,

    ensure() {
      if (this.attached && this.ctx) {
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
        return true;
      }
      if (!LM.ctx || !LM.ctx.audio) return false;
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return false;
      try {
        this.ctx = new AC();
        this.src = this.ctx.createMediaElementSource(LM.ctx.audio);
        this.loudnessGain = this.ctx.createGain();
        this.loudnessGain.gain.value = this.loudnessLinear;
        this.duckGain = this.ctx.createGain();
        this.duckGain.gain.value = this.duckLevel;
        this.analyser = this.ctx.createAnalyser();
        this.analyser.fftSize = 256;
        this.analyser.smoothingTimeConstant = 0.82;

        this.src.connect(this.loudnessGain);
        this.loudnessGain.connect(this.duckGain);
        this.duckGain.connect(this.analyser);
        this.analyser.connect(this.ctx.destination);
        this.attached = true;
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
        return true;
      } catch {
        return false;
      }
    },

    setLoudnessGain(linear) {
      const clamped = Math.max(0.25, Math.min(2.2, Number(linear) || 1.0));
      this.loudnessLinear = clamped;
      if (this.attached && this.loudnessGain && this.ctx) {
        this.loudnessGain.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.06);
      }
    },

    setDuck(level) {
      const clamped = Math.max(0.05, Math.min(1.0, Number(level)));
      this.duckLevel = clamped;
      if (this.attached && this.duckGain && this.ctx) {
        this.duckGain.gain.setTargetAtTime(clamped, this.ctx.currentTime, 0.05);
        return true;
      }
      return false;
    },

    getAnalyser() {
      return this.attached ? this.analyser : null;
    },
  };
  LM.audioBus = audioBus;

  // ---------- 1. 真实 ReplayGain / LUFS 无损音量均衡（默认关闭，不压缩音频动态） ----------
  const loudnessCache = new Map();
  let loudnessSeq = 0;

  async function syncTrackLoudness(track) {
    const seq = ++loudnessSeq;
    if (!proPrefs.loudnessNorm) {
      audioBus.setLoudnessGain(1.0);
      return;
    }
    if (!track || track.is_demo || track.is_local_blob) {
      audioBus.setLoudnessGain(1.0);
      return;
    }
    if (!audioBus.ensure()) return;

    if (loudnessCache.has(track.id)) {
      const cached = loudnessCache.get(track.id);
      audioBus.setLoudnessGain(cached.gain_linear || 1.0);
      return;
    }

    // 测量期间先归 1.0 避免沿用上一首增益
    audioBus.setLoudnessGain(1.0);
    try {
      const res = await fetch(`/api/loudness/${encodeURIComponent(track.id)}`);
      if (!res.ok) return;
      const data = await res.json();
      if (data && typeof data.gain_linear === 'number') {
        loudnessCache.set(track.id, data);
        if (
          seq === loudnessSeq &&
          proPrefs.loudnessNorm &&
          LM.ctx &&
          LM.ctx.state.currentTrack &&
          LM.ctx.state.currentTrack.id === track.id
        ) {
          audioBus.setLoudnessGain(data.gain_linear);
        }
      }
    } catch {}
  }

  function applyLoudnessGraph() {
    if (!proPrefs.loudnessNorm) {
      audioBus.setLoudnessGain(1.0);
      return;
    }
    if (LM.ctx && LM.ctx.state && LM.ctx.state.currentTrack) {
      syncTrackLoudness(LM.ctx.state.currentTrack);
    } else {
      audioBus.ensure();
    }
  }

  // ---------- 2. 强化无缝连续播放（顺序 / 列表循环 / 随机 / 连续专辑）& 修复淡入淡出 ----------
  const preloader = new Audio();
  preloader.preload = 'auto';
  preloader.muted = true;
  let preloadedTrackId = '';
  let preloadedUrl = '';
  let gaplessTriggeredForId = '';

  function resolveNextQueueIndex() {
    if (!LM.ctx || !LM.ctx.state) return -1;
    const st = LM.ctx.state;
    if (!st.queue || st.queue.length <= 1) return -1;
    if (st.repeat === 'one') return st.queueIdx;
    if (st.shuffle) {
      if (
        st.nextShuffleIdx >= 0 &&
        st.nextShuffleIdx < st.queue.length &&
        st.nextShuffleIdx !== st.queueIdx
      ) {
        return st.nextShuffleIdx;
      }
      let n = Math.floor(Math.random() * st.queue.length);
      if (n === st.queueIdx) n = (n + 1) % st.queue.length;
      st.nextShuffleIdx = n;
      return n;
    }
    const nextIdx = st.queueIdx + 1;
    if (nextIdx < st.queue.length) return nextIdx;
    return st.repeat === 'all' ? 0 : -1;
  }

  function maybePreloadNext() {
    if (!proPrefs.gapless || !LM.ctx || !LM.ctx.state) return;
    const st = LM.ctx.state;
    const audio = LM.ctx.audio;
    if (!st.currentTrack || !st.queue || st.queue.length <= 1 || !isFinite(audio.duration) || audio.duration <= 0) return;
    if (st.repeat === 'one') return;

    const remain = audio.duration - audio.currentTime;
    // 提前 16 秒或短曲中段即开始预加载下一首
    if (remain > Math.min(16, audio.duration * 0.45) || remain < 0.05) return;

    const nextIdx = resolveNextQueueIndex();
    if (nextIdx < 0) return;
    const nextTrack = st.queue[nextIdx];
    if (!nextTrack || nextTrack.is_local_blob || nextTrack.is_demo) return;

    const nextUrl = `/api/stream/${nextTrack.id}?format=${encodeURIComponent(st.streamQuality || 'auto')}`;
    if (nextTrack.id !== preloadedTrackId || nextUrl !== preloadedUrl) {
      preloadedTrackId = nextTrack.id;
      preloadedUrl = nextUrl;
      preloader.src = nextUrl;
      preloader.load();
    }

    // 无缝衔接：在常规无缝模式下（关闭淡入淡出且未设定本曲结束停止），曲尾最后 0.14 秒内提前平滑切换，消除连续专辑曲间停顿
    if (
      proPrefs.crossfadeSec === 0 &&
      remain <= 0.14 &&
      remain > 0 &&
      sleepState.mode !== 'after_track' &&
      !audio.paused &&
      gaplessTriggeredForId !== st.currentTrack.id &&
      preloader.readyState >= 2
    ) {
      gaplessTriggeredForId = st.currentTrack.id;
      if (LM.ctx.playNext) LM.ctx.playNext(1);
    }
  }

  function restoreBaseVolume() {
    if (!LM.ctx || !LM.ctx.audio || isTouchDevice) return;
    const baseVol = Math.max(0, Math.min(1, Number(LM.ctx.state.volume ?? 0.9)));
    // 若语音助手在未使用 Web Audio 总线时临时压低音量，遵循压低比例
    const duckFactor = !audioBus.attached ? audioBus.duckLevel : 1.0;
    LM.ctx.audio.volume = Math.max(0, Math.min(1, baseVol * duckFactor));
  }

  function applyCrossfadeEnvelope() {
    if (!LM.ctx || !LM.ctx.audio || isTouchDevice) return;
    if (proPrefs.crossfadeSec <= 0) return;
    const audio = LM.ctx.audio;
    if (audio.paused || !isFinite(audio.duration) || audio.duration < proPrefs.crossfadeSec * 2 + 2) return;

    const baseVol = Math.max(0, Math.min(1, Number(LM.ctx.state.volume ?? 0.9)));
    // 修复：当用户将音量设为 0（静音）时严格保持 0，绝不强抬到 2%
    if (baseVol <= 0.001) {
      if (audio.volume !== 0) audio.volume = 0;
      return;
    }

    const duckFactor = !audioBus.attached ? audioBus.duckLevel : 1.0;
    const targetBase = baseVol * duckFactor;
    const fade = proPrefs.crossfadeSec;
    const t = audio.currentTime;
    const remain = audio.duration - t;

    if (t < fade) {
      const ratio = Math.max(0, Math.min(1, t / fade));
      audio.volume = Math.max(0, Math.min(targetBase, targetBase * ratio));
    } else if (remain < fade) {
      const ratio = Math.max(0, Math.min(1, remain / fade));
      audio.volume = Math.max(0, Math.min(targetBase, targetBase * ratio));
    } else if (Math.abs(audio.volume - targetBase) > 0.015) {
      audio.volume = targetBase;
    }
  }

  // ---------- 3. A-B 区间循环播放 ----------
  const ab = { a: null, b: null, trackId: '' };

  function renderABMarkers() {
    const dur = LM.ctx && LM.ctx.audio && isFinite(LM.ctx.audio.duration) ? LM.ctx.audio.duration : 0;
    ['dock-slider', 'imm-slider'].forEach((sid) => {
      const host = $(sid);
      if (!host) return;
      let marker = host.querySelector('.ab-range-marker');
      if (ab.a === null || dur <= 0) {
        if (marker) marker.remove();
        return;
      }
      if (!marker) {
        marker = document.createElement('div');
        marker.className = 'ab-range-marker';
        host.querySelector('.am-slider-track')?.appendChild(marker);
      }
      const leftPct = Math.max(0, Math.min(100, (ab.a / dur) * 100));
      const rightPct = ab.b !== null ? Math.max(leftPct, Math.min(100, (ab.b / dur) * 100)) : Math.min(100, leftPct + 1.2);
      marker.style.left = `${leftPct.toFixed(2)}%`;
      marker.style.width = `${Math.max(0.8, rightPct - leftPct).toFixed(2)}%`;
    });
  }

  function setABPoint() {
    if (!LM.ctx || !LM.ctx.audio || !LM.ctx.state.currentTrack) {
      toast('请先播放一首歌曲');
      return;
    }
    const cur = LM.ctx.audio.currentTime || 0;
    const tid = LM.ctx.state.currentTrack.id;
    if (ab.trackId !== tid || (ab.a !== null && ab.b !== null)) {
      ab.trackId = tid;
      ab.a = cur;
      ab.b = null;
      toast(`已设定 A 点：${fmtTime(cur)}（再次点击设定 B 点）`);
    } else if (ab.a === null) {
      ab.trackId = tid;
      ab.a = cur;
      toast(`已设定 A 点：${fmtTime(cur)}`);
    } else {
      if (cur <= ab.a + 0.5) {
        toast('B 点需晚于 A 点，请继续播放后设定');
        return;
      }
      ab.b = cur;
      LM.ctx.audio.currentTime = ab.a;
      toast(`A-B 区间循环已开启：${fmtTime(ab.a)} — ${fmtTime(ab.b)}`);
    }
    renderABMarkers();
  }

  function clearAB(silent = false) {
    const had = ab.a !== null || ab.b !== null;
    ab.a = null;
    ab.b = null;
    ab.trackId = '';
    renderABMarkers();
    if (had && !silent) toast('已取消 A-B 区间循环');
  }

  function hasAB() {
    return ab.a !== null || ab.b !== null;
  }

  function getABLabel() {
    if (ab.a !== null && ab.b !== null) return `A-B 循环 (${fmtTime(ab.a)}-${fmtTime(ab.b)})`;
    if (ab.a !== null) return `已设 A 点 (${fmtTime(ab.a)}) · 点设 B 点`;
    return 'A-B 区间循环';
  }

  // ---------- 4. 睡眠定时（倒计时含自定义分钟 + 当前歌曲结束后停止） ----------
  const sleepState = {
    mode: 'off', // off | minutes | after_track
    endAt: 0,
    timerId: null,
  };

  function setSleepTimer(mode, minutes = 0) {
    if (sleepState.timerId) {
      clearTimeout(sleepState.timerId);
      sleepState.timerId = null;
    }
    sleepState.mode = mode;
    sleepState.endAt = 0;

    if (mode === 'off') {
      toast('已关闭睡眠定时');
      return;
    }
    if (mode === 'after_track') {
      toast('已设置：当前歌曲播完后自动停止');
      return;
    }
    const mins = Math.max(1, Math.min(360, Math.round(Number(minutes) || 30)));
    sleepState.endAt = Date.now() + mins * 60 * 1000;
    sleepState.timerId = setTimeout(() => {
      sleepState.mode = 'off';
      sleepState.endAt = 0;
      sleepState.timerId = null;
      if (LM.ctx && LM.ctx.audio && !LM.ctx.audio.paused) {
        if (LM.ctx.smoothPause) LM.ctx.smoothPause();
        else LM.ctx.audio.pause();
        toast('睡眠定时已到，已暂停播放');
      }
    }, mins * 60 * 1000);
    toast(`睡眠定时已开启：${mins} 分钟后停止播放`);
  }

  function getSleepSummary() {
    if (sleepState.mode === 'after_track') return '本曲结束后停止';
    if (sleepState.mode === 'minutes' && sleepState.endAt > Date.now()) {
      const left = Math.max(1, Math.ceil((sleepState.endAt - Date.now()) / 60000));
      return `剩余 ${left} 分钟`;
    }
    return '已关闭';
  }

  function shouldStopAfterTrackEnded() {
    if (sleepState.mode === 'after_track') {
      sleepState.mode = 'off';
      toast('本曲已播完，睡眠定时已停止播放');
      return true;
    }
    return false;
  }

  // ---------- 5. 完整队列与播放模式断点续播（移除 300 首截断 + 持久化循环/随机状态） ----------
  function saveQueueSession() {
    if (!LM.ctx || !LM.ctx.state) return;
    const st = LM.ctx.state;
    const ids = (st.queue || [])
      .filter((x) => x && !x.is_demo && !x.is_local_blob)
      .map((x) => x.id);
    if (!ids.length) return;
    try {
      localStorage.setItem(
        QUEUE_SESSION_KEY,
        JSON.stringify({
          queueIds: ids,
          queueIdx: st.queueIdx,
          currentId: st.currentTrack && !st.currentTrack.is_demo ? st.currentTrack.id : '',
          position: isFinite(LM.ctx.audio.currentTime) ? Math.floor(LM.ctx.audio.currentTime) : 0,
          repeat: st.repeat || 'all',
          shuffle: !!st.shuffle,
          streamQuality: st.streamQuality || 'auto',
          savedAt: Date.now(),
        })
      );
    } catch {}
  }

  function restoreQueueIntoState() {
    if (!LM.ctx || !LM.ctx.state || !LM.ctx.state.allTracks.length) return;
    const st = LM.ctx.state;
    try {
      const raw = JSON.parse(localStorage.getItem(QUEUE_SESSION_KEY) || 'null');
      if (!raw || !Array.isArray(raw.queueIds) || !raw.queueIds.length) return;
      const byId = new Map(st.allTracks.map((t) => [t.id, t]));
      const restoredQueue = raw.queueIds.map((id) => byId.get(id)).filter(Boolean);
      if (!restoredQueue.length) return;
      st.queue = restoredQueue;
      if (['all', 'one', 'off'].includes(raw.repeat)) {
        st.repeat = raw.repeat;
        localStorage.setItem('am_repeat', raw.repeat);
      }
      if (typeof raw.shuffle === 'boolean') {
        st.shuffle = raw.shuffle;
        localStorage.setItem('am_shuffle', raw.shuffle ? '1' : '0');
      }
      if (st.currentTrack) {
        const idx = st.queue.findIndex((t) => t.id === st.currentTrack.id);
        if (idx >= 0) st.queueIdx = idx;
      } else if (raw.currentId) {
        const idx = st.queue.findIndex((t) => t.id === raw.currentId);
        if (idx >= 0) st.queueIdx = idx;
      }
      if (LM.ctx.syncTransportModes) LM.ctx.syncTransportModes();
      if (LM.ctx.renderQueuePanel) LM.ctx.renderQueuePanel();
    } catch {}
  }

  // ---------- 6. 桌面迷你播放器（Document PiP 优先，降级为页内可拖动微胶囊） ----------
  let pipWindow = null;
  let floatingMiniOpen = false;

  function updateMiniPlayerUI() {
    const tr = LM.ctx && LM.ctx.state && LM.ctx.state.currentTrack;
    const paused = !LM.ctx || !LM.ctx.audio || LM.ctx.audio.paused;
    const cover = tr && LM.ctx.resolveTrackCoverUrl ? LM.ctx.resolveTrackCoverUrl(tr) : '/covers/liquid.webp?v=320';
    const title = tr ? tr.title : 'LiquidMusic';
    const artist = tr ? (tr.artist || '') : '等待播放';

    if (pipWindow && !pipWindow.closed) {
      const doc = pipWindow.document;
      const img = doc.getElementById('pip-img');
      const tEl = doc.getElementById('pip-title');
      const aEl = doc.getElementById('pip-artist');
      const pEl = doc.getElementById('pip-play');
      if (img && img.getAttribute('src') !== cover) img.setAttribute('src', cover);
      if (tEl) tEl.textContent = title;
      if (aEl) aEl.textContent = artist;
      if (pEl) pEl.textContent = paused ? '▶' : '⏸';
    }

    const fl = $('floating-mini-player');
    if (fl && !fl.hidden) {
      const img = $('fmp-img');
      if (img && img.getAttribute('src') !== cover) img.setAttribute('src', cover);
      const tEl = $('fmp-title');
      const aEl = $('fmp-artist');
      const pEl = $('fmp-play');
      if (tEl) tEl.textContent = title;
      if (aEl) aEl.textContent = artist;
      if (pEl) pEl.textContent = paused ? '▶' : '⏸';
    }
  }

  async function toggleDesktopMiniPlayer() {
    if (window.documentPictureInPicture && window.documentPictureInPicture.requestWindow) {
      if (pipWindow && !pipWindow.closed) {
        pipWindow.close();
        pipWindow = null;
        return;
      }
      try {
        pipWindow = await window.documentPictureInPicture.requestWindow({ width: 340, height: 112 });
        const doc = pipWindow.document;
        const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
        doc.head.innerHTML = `<title>LiquidMusic Mini</title><style>
          *{box-sizing:border-box;margin:0;padding:0;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","Microsoft YaHei",sans-serif}
          body{height:100vh;display:flex;align-items:center;gap:12px;padding:12px 14px;background:${isDark ? '#101520' : '#f4f7fb'};color:${isDark ? '#edf2fa' : '#182230'};user-select:none}
          img{width:68px;height:68px;border-radius:10px;object-fit:cover;flex-shrink:0;box-shadow:0 6px 18px rgba(0,0,0,.18)}
          .meta{min-width:0;flex:1}
          .t{font-size:14px;font-weight:650;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
          .a{font-size:12px;opacity:.68;margin-top:3px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
          .ops{display:flex;gap:6px;margin-top:8px}
          button{border:0;width:30px;height:30px;border-radius:50%;cursor:pointer;background:${isDark ? 'rgba(255,255,255,.12)' : 'rgba(15,23,42,.08)'};color:inherit;font-size:13px}
          button.main{background:#2563eb;color:#fff}
        </style>`;
        doc.body.innerHTML = `
          <img id="pip-img" src="/covers/liquid.webp?v=320" alt="" />
          <div class="meta">
            <div class="t" id="pip-title">LiquidMusic</div>
            <div class="a" id="pip-artist"></div>
            <div class="ops">
              <button id="pip-prev" title="上一首">⏮</button>
              <button id="pip-play" class="main" title="播放/暂停">▶</button>
              <button id="pip-next" title="下一首">⏭</button>
            </div>
          </div>
        `;
        doc.getElementById('pip-prev').onclick = () => $('btn-prev')?.click();
        doc.getElementById('pip-play').onclick = () => $('btn-play')?.click();
        doc.getElementById('pip-next').onclick = () => $('btn-next')?.click();
        pipWindow.addEventListener('pagehide', () => { pipWindow = null; });
        updateMiniPlayerUI();
        return;
      } catch {}
    }

    const fl = $('floating-mini-player');
    if (!fl) return;
    floatingMiniOpen = !floatingMiniOpen;
    fl.hidden = !floatingMiniOpen;
    document.body.classList.toggle('mini-mode-active', floatingMiniOpen);
    updateMiniPlayerUI();
  }

  // ---------- 7. 跨设备播放遥控（仅主动开启配对后激活，默认关闭零开销） ----------
  let remotePollTimer = null;
  let lastCmdId = 0;

  function stopRemoteLoop() {
    if (remotePollTimer) {
      clearInterval(remotePollTimer);
      remotePollTimer = null;
    }
  }

  function startRemoteLoop() {
    stopRemoteLoop();
    if (proPrefs.remoteRole === 'off') return;
    remotePollTimer = setInterval(async () => {
      if (!LM.ctx) return;
      if (proPrefs.remoteRole === 'host' && !LM.ctx.state.guestMode) {
        const tr = LM.ctx.state.currentTrack;
        const audio = LM.ctx.audio;
        fetch('/api/remote/report', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            now_playing: tr
              ? {
                  id: tr.id,
                  title: tr.title,
                  artist: tr.artist,
                  album: tr.album,
                  cover: LM.ctx.resolveTrackCoverUrl ? LM.ctx.resolveTrackCoverUrl(tr) : '',
                  paused: audio.paused,
                  currentTime: isFinite(audio.currentTime) ? audio.currentTime : 0,
                  duration: isFinite(audio.duration) ? audio.duration : (tr.duration || 0),
                  volume: audio.volume,
                }
              : null,
          }),
        }).catch(() => {});
        try {
          const res = await fetch(`/api/remote/state?since=${lastCmdId}`);
          if (!res.ok) return;
          const data = await res.json();
          for (const cmd of data.commands || []) {
            if (cmd.id <= lastCmdId) continue;
            lastCmdId = cmd.id;
            executeHostRemoteCommand(cmd);
          }
        } catch {}
      } else if (proPrefs.remoteRole === 'display' || proPrefs.remoteRole === 'controller') {
        try {
          const res = await fetch(`/api/remote/state?code=${encodeURIComponent(proPrefs.remoteCode)}`);
          if (!res.ok) return;
          const data = await res.json();
          if (data.paired && data.now_playing) {
            renderRemoteBanner(data.now_playing);
          }
        } catch {}
      }
    }, 1400);
  }

  function executeHostRemoteCommand(cmd) {
    if (!LM.ctx) return;
    const act = cmd.action;
    if (act === 'play') LM.ctx.smoothPlay && LM.ctx.smoothPlay().catch(() => {});
    else if (act === 'pause') LM.ctx.smoothPause && LM.ctx.smoothPause();
    else if (act === 'toggle') $('btn-play')?.click();
    else if (act === 'next') $('btn-next')?.click();
    else if (act === 'prev') $('btn-prev')?.click();
    else if (act === 'seek' && isFinite(Number(cmd.value))) {
      LM.ctx.audio.currentTime = Math.max(0, Number(cmd.value));
    } else if (act === 'volume' && isFinite(Number(cmd.value))) {
      const v = Math.max(0, Math.min(1, Number(cmd.value)));
      if (LM.ctx.setVolume) LM.ctx.setVolume(v);
      else {
        LM.ctx.audio.volume = v;
        LM.ctx.state.volume = v;
      }
    } else if (act === 'play_track' && cmd.value) {
      const found = (LM.ctx.state.allTracks || []).find((x) => x.id === cmd.value);
      if (found && LM.ctx.playTrack) LM.ctx.playTrack(found);
    }
  }

  async function sendRemoteCommand(action, value = null) {
    if (proPrefs.remoteRole !== 'controller' && proPrefs.remoteRole !== 'display') return false;
    try {
      const res = await fetch('/api/remote/command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: proPrefs.remoteCode, action, value }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        toast(data.error || '遥控指令发送失败');
        return false;
      }
      return true;
    } catch {
      return false;
    }
  }

  function renderRemoteBanner(np) {
    const bar = $('remote-sync-pill');
    if (!bar) return;
    bar.hidden = false;
    const titleEl = $('remote-sync-title');
    const playEl = $('remote-sync-play');
    if (titleEl) titleEl.textContent = `联动主机 · ${np.title || '待机中'}`;
    if (playEl) playEl.textContent = np.paused ? '▶' : '⏸';
  }

  async function configureRemoteHost(enabled, rotate = false) {
    try {
      const res = await fetch('/api/remote/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled, rotate }),
      });
      const data = await res.json();
      if (res.ok && data.ok) {
        proPrefs.remoteRole = data.enabled ? 'host' : 'off';
        proPrefs.remoteCode = data.pair_code || '';
        saveProPrefs();
        startRemoteLoop();
        return data;
      }
    } catch {}
    return null;
  }

  async function pairAsRemoteClient(role, code) {
    const clean = String(code || '').trim();
    if (!clean) {
      proPrefs.remoteRole = 'off';
      proPrefs.remoteCode = '';
      saveProPrefs();
      stopRemoteLoop();
      const bar = $('remote-sync-pill');
      if (bar) bar.hidden = true;
      return { ok: true };
    }
    try {
      const res = await fetch(`/api/remote/state?code=${encodeURIComponent(clean)}`);
      const data = await res.json();
      if (!data.enabled || !data.paired) {
        toast('配对失败：请确认主机已开启跨设备控制且 6 位配对码正确');
        return { ok: false };
      }
      proPrefs.remoteRole = role;
      proPrefs.remoteCode = clean;
      saveProPrefs();
      startRemoteLoop();
      toast(role === 'display' ? '已连接主机联动展示' : '已连接主机播放遥控');
      return { ok: true };
    } catch {
      toast('连接主机失败');
      return { ok: false };
    }
  }

  // ---------- 8. 平板沉浸夜间低亮度与无操作自动隐藏控件 ----------
  let immIdleTimer = null;

  function applyNightDim() {
    const ov = $('immersive-overlay');
    if (ov) ov.classList.toggle('night-dim', !!proPrefs.nightDim);
    const btn = $('btn-toggle-night-dim');
    if (btn) btn.classList.toggle('active', !!proPrefs.nightDim);
  }

  function pokeImmersiveAutoHide() {
    const ov = $('immersive-overlay');
    if (!ov || ov.hidden) return;
    ov.classList.remove('imm-idle');
    clearTimeout(immIdleTimer);
    immIdleTimer = setTimeout(() => {
      if (!ov.hidden && LM.ctx && LM.ctx.audio && !LM.ctx.audio.paused) {
        ov.classList.add('imm-idle');
      }
    }, 6500);
  }

  function onTrackChanged(track) {
    gaplessTriggeredForId = '';
    if (proPrefs.loudnessNorm) {
      syncTrackLoudness(track);
    } else {
      audioBus.setLoudnessGain(1.0);
    }
    if (proPrefs.crossfadeSec <= 0) {
      restoreBaseVolume();
    }
  }

  function bindEvents() {
    loadProPrefs();
    applyNightDim();

    if (LM.ctx && LM.ctx.audio) {
      const audio = LM.ctx.audio;
      audio.addEventListener('timeupdate', () => {
        if (ab.a !== null && ab.b !== null && LM.ctx.state.currentTrack && LM.ctx.state.currentTrack.id === ab.trackId) {
          if (audio.currentTime >= ab.b) {
            audio.currentTime = ab.a;
          }
        }
        maybePreloadNext();
        applyCrossfadeEnvelope();
      });
      audio.addEventListener('play', () => {
        if (proPrefs.loudnessNorm) applyLoudnessGraph();
        if (proPrefs.crossfadeSec <= 0) restoreBaseVolume();
        updateMiniPlayerUI();
        pokeImmersiveAutoHide();
      });
      audio.addEventListener('pause', () => {
        updateMiniPlayerUI();
        const ov = $('immersive-overlay');
        if (ov) ov.classList.remove('imm-idle');
      });
      audio.addEventListener('loadedmetadata', () => {
        if (LM.ctx.state.currentTrack && LM.ctx.state.currentTrack.id !== ab.trackId) {
          clearAB(true);
        }
        renderABMarkers();
        updateMiniPlayerUI();
      });
    }

    const ov = $('immersive-overlay');
    if (ov) {
      ['pointerdown', 'pointermove', 'keydown'].forEach((evt) => {
        ov.addEventListener(evt, pokeImmersiveAutoHide, { passive: true });
      });
    }

    const dimBtn = $('btn-toggle-night-dim');
    if (dimBtn) {
      dimBtn.addEventListener('click', () => {
        proPrefs.nightDim = !proPrefs.nightDim;
        saveProPrefs();
        applyNightDim();
      });
    }

    const fmp = $('floating-mini-player');
    if (fmp) {
      $('fmp-prev')?.addEventListener('click', () => $('btn-prev')?.click());
      $('fmp-play')?.addEventListener('click', () => $('btn-play')?.click());
      $('fmp-next')?.addEventListener('click', () => $('btn-next')?.click());
      $('fmp-restore')?.addEventListener('click', () => toggleDesktopMiniPlayer());

      let dragStart = null;
      fmp.addEventListener('pointerdown', (e) => {
        if (e.target.closest('button')) return;
        const rect = fmp.getBoundingClientRect();
        dragStart = { dx: e.clientX - rect.left, dy: e.clientY - rect.top };
        fmp.setPointerCapture(e.pointerId);
      });
      fmp.addEventListener('pointermove', (e) => {
        if (!dragStart) return;
        const x = Math.max(8, Math.min(window.innerWidth - fmp.offsetWidth - 8, e.clientX - dragStart.dx));
        const y = Math.max(8, Math.min(window.innerHeight - fmp.offsetHeight - 8, e.clientY - dragStart.dy));
        fmp.style.left = `${x}px`;
        fmp.style.top = `${y}px`;
        fmp.style.right = 'auto';
        fmp.style.bottom = 'auto';
      });
      fmp.addEventListener('pointerup', () => { dragStart = null; });
    }

    $('remote-sync-prev')?.addEventListener('click', () => sendRemoteCommand('prev'));
    $('remote-sync-play')?.addEventListener('click', () => sendRemoteCommand('toggle'));
    $('remote-sync-next')?.addEventListener('click', () => sendRemoteCommand('next'));
    $('remote-sync-disconnect')?.addEventListener('click', () => pairAsRemoteClient('off', ''));

    setInterval(saveQueueSession, 5000);
    window.addEventListener('beforeunload', saveQueueSession);

    if (proPrefs.remoteRole !== 'off') startRemoteLoop();
  }

  LM.playbackPro = {
    getPrefs: () => ({ ...proPrefs }),
    setPref: (k, v) => {
      proPrefs[k] = v;
      saveProPrefs();
      if (k === 'loudnessNorm') applyLoudnessGraph();
      if (k === 'crossfadeSec' && Number(v) <= 0) restoreBaseVolume();
      if (k === 'nightDim') applyNightDim();
    },
    onTrackChanged,
    restoreBaseVolume,
    setABPoint,
    clearAB,
    hasAB,
    getABLabel,
    setSleepTimer,
    getSleepSummary,
    shouldStopAfterTrackEnded,
    toggleDesktopMiniPlayer,
    updateMiniPlayerUI,
    restoreQueueIntoState,
    saveQueueSession,
    configureRemoteHost,
    pairAsRemoteClient,
    sendRemoteCommand,
    bindEvents,
  };
})();
