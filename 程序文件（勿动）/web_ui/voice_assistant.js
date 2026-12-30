(() => {
  'use strict';

  const LM = (window.LM = window.LM || {});
  const $ = (id) => document.getElementById(id);

  const HOLD_THRESHOLD_MS = 480;
  const DUCK_RATIO = 0.18;

  const voiceState = {
    active: false,
    mode: 'idle', // idle | listening | processing | fallback | feedback
    spaceDown: false,
    spaceHoldTimer: null,
    spaceLongTriggered: false,
    mobileHoldTimer: null,
    mobileLongTriggered: false,
    suppressClickUntil: 0,
    recognition: null,
    transcript: '',
    interimTranscript: '',
    ducked: false,
    preDuckVolume: null,
    waveRaf: null,
    wavePhase: 0,
    waveEnergy: 0.25,
    feedbackTimer: null,
    customRecognizer: null,
    customNluProvider: null,
    context: {
      lastIntent: '',
      lastArtist: '',
      lastQuery: '',
      lastCandidates: [],
      lastCandidateIdx: 0,
      lastVolumeDir: 0,
      updatedAt: 0,
    },
  };

  function toast(msg) {
    if (LM.ctx && LM.ctx.toast) LM.ctx.toast(msg);
  }

  function isEditableTarget(el) {
    if (!el) return false;
    const tag = el.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
    return !!el.isContentEditable;
  }

  // ---------- 音量平滑压低与恢复（优先通过共享 Web Audio 总线，降级直接控 audio.volume） ----------
  function duckMusicVolume() {
    if (voiceState.ducked) return;
    voiceState.ducked = true;
    if (LM.audioBus && LM.audioBus.attached) {
      LM.audioBus.setDuck(DUCK_RATIO);
      return;
    }
    if (LM.ctx && LM.ctx.audio) {
      voiceState.preDuckVolume = LM.ctx.audio.volume;
      if (LM.audioBus) LM.audioBus.duckLevel = DUCK_RATIO;
      try {
        LM.ctx.audio.volume = Math.max(0, Math.min(1, voiceState.preDuckVolume * DUCK_RATIO));
      } catch {}
    }
  }

  function restoreMusicVolume() {
    if (!voiceState.ducked) return;
    voiceState.ducked = false;
    if (LM.audioBus) LM.audioBus.setDuck(1.0);
    if (LM.playbackPro && LM.playbackPro.restoreBaseVolume) {
      LM.playbackPro.restoreBaseVolume();
    } else if (LM.ctx && LM.ctx.audio && voiceState.preDuckVolume !== null) {
      try {
        LM.ctx.audio.volume = Math.max(0, Math.min(1, Number(LM.ctx.state?.volume ?? voiceState.preDuckVolume)));
      } catch {}
    }
    voiceState.preDuckVolume = null;
  }

  // ---------- 蓝紫色液态声波浮层 UI ----------
  let overlayEl = null;
  let waveCanvas = null;

  function ensureOverlayDOM() {
    if (overlayEl && overlayEl.isConnected) return overlayEl;
    overlayEl = document.createElement('div');
    overlayEl.id = 'voice-assistant-overlay';
    overlayEl.className = 'voice-overlay';
    overlayEl.hidden = true;
    overlayEl.setAttribute('role', 'dialog');
    overlayEl.setAttribute('aria-label', '语音助手');
    overlayEl.innerHTML = `
      <div class="voice-card">
        <div class="voice-wave-wrap">
          <canvas id="voice-wave-canvas" class="voice-wave-canvas" width="320" height="72"></canvas>
        </div>
        <div class="voice-status-row">
          <span class="voice-dot"></span>
          <span class="voice-status-text" id="voice-status-text">正在聆听...</span>
        </div>
        <div class="voice-transcript" id="voice-transcript">请说出指令，如「下一首」「播放周杰伦」「30分钟后停止」</div>
        <form class="voice-fallback-form" id="voice-fallback-form" hidden>
          <input type="text" id="voice-fallback-input" class="voice-fallback-input" placeholder="输入语音指令，如：播放收藏 / 音量调到 50% / 打开歌词" autocomplete="off" />
          <button type="submit" class="am-btn-red btn-xs">执行</button>
        </form>
        <div class="voice-hint-row">
          <span id="voice-hint-text">松开空格识别执行 · ESC 取消</span>
          <div class="voice-hint-ops">
            <button type="button" class="voice-mini-btn" id="btn-voice-type" title="切换文字输入指令">键盘输入</button>
            <button type="button" class="voice-mini-btn" id="btn-voice-cancel" title="取消">取消</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(overlayEl);
    waveCanvas = $('voice-wave-canvas');

    $('btn-voice-cancel')?.addEventListener('click', () => cancelVoice(true));
    $('btn-voice-type')?.addEventListener('click', () => switchToFallbackInput('可直接输入自然语言指令，回车执行'));
    $('voice-fallback-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = $('voice-fallback-input');
      const txt = (inp?.value || '').trim();
      if (!txt) return;
      inp.value = '';
      handleRecognizedText(txt);
    });
    $('voice-fallback-input')?.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        cancelVoice(true);
      }
    });
    return overlayEl;
  }

  function startWaveAnimation() {
    if (voiceState.waveRaf) return;
    const render = () => {
      if (!voiceState.active || !waveCanvas) {
        voiceState.waveRaf = null;
        return;
      }
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = 320;
      const h = 72;
      if (waveCanvas.width !== w * dpr || waveCanvas.height !== h * dpr) {
        waveCanvas.width = w * dpr;
        waveCanvas.height = h * dpr;
      }
      const ctx = waveCanvas.getContext('2d');
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);

        const targetEnergy =
          voiceState.mode === 'listening'
            ? 0.52 + Math.sin(voiceState.wavePhase * 1.9) * 0.16 + (voiceState.interimTranscript ? 0.25 : 0)
            : voiceState.mode === 'processing'
              ? 0.72
              : 0.2;
        voiceState.waveEnergy += (targetEnergy - voiceState.waveEnergy) * 0.12;
        voiceState.wavePhase += 0.085;

        const layers = [
          { color: 'rgba(59, 130, 246, 0.78)', amp: 16, freq: 0.022, speed: 1.0, phaseOff: 0 },
          { color: 'rgba(99, 102, 241, 0.72)', amp: 13, freq: 0.031, speed: 1.35, phaseOff: 1.6 },
          { color: 'rgba(168, 85, 247, 0.66)', amp: 10, freq: 0.042, speed: 1.75, phaseOff: 3.1 },
        ];

        layers.forEach((layer) => {
          ctx.beginPath();
          for (let x = 0; x <= w; x += 3) {
            const norm = x / w;
            const envelope = Math.sin(norm * Math.PI); // 两端收敛成液态水滴包络
            const y =
              h * 0.5 +
              Math.sin(x * layer.freq + voiceState.wavePhase * layer.speed + layer.phaseOff) *
                layer.amp *
                voiceState.waveEnergy *
                envelope *
                envelope;
            if (x === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
          ctx.strokeStyle = layer.color;
          ctx.lineWidth = 2.6;
          ctx.lineCap = 'round';
          ctx.stroke();
        });
      }
      voiceState.waveRaf = requestAnimationFrame(render);
    };
    voiceState.waveRaf = requestAnimationFrame(render);
  }

  function stopWaveAnimation() {
    if (voiceState.waveRaf) {
      cancelAnimationFrame(voiceState.waveRaf);
      voiceState.waveRaf = null;
    }
  }

  function showOverlay(statusText, transcriptText, hintText) {
    ensureOverlayDOM();
    clearTimeout(voiceState.feedbackTimer);
    overlayEl.hidden = false;
    overlayEl.classList.add('is-open');
    if ($('voice-status-text')) $('voice-status-text').textContent = statusText;
    if ($('voice-transcript')) $('voice-transcript').textContent = transcriptText;
    if ($('voice-hint-text') && hintText) $('voice-hint-text').textContent = hintText;
    startWaveAnimation();
  }

  function hideOverlay() {
    clearTimeout(voiceState.feedbackTimer);
    voiceState.active = false;
    voiceState.mode = 'idle';
    stopWaveAnimation();
    restoreMusicVolume();
    if (overlayEl) {
      overlayEl.classList.remove('is-open');
      overlayEl.hidden = true;
      const form = $('voice-fallback-form');
      if (form) form.hidden = true;
    }
  }

  function switchToFallbackInput(reasonText) {
    stopRecognitionEngine(true);
    voiceState.active = true;
    voiceState.mode = 'fallback';
    showOverlay(
      '文字指令模式',
      reasonText || '当前环境暂不支持语音识别，可直接输入指令',
      '回车立即执行 · ESC 取消'
    );
    const form = $('voice-fallback-form');
    const inp = $('voice-fallback-input');
    if (form) form.hidden = false;
    if (inp) setTimeout(() => inp.focus(), 30);
  }

  // ---------- 中文数字与文本解析工具 ----------
  function parseChineseOrArabicNumber(str) {
    const raw = String(str || '').trim();
    const arabic = raw.match(/\d+(?:\.\d+)?/);
    if (arabic) return Number(arabic[0]);
    const map = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
    if (raw === '半') return 0.5;
    if (raw === '十') return 10;
    let val = 0;
    let cur = 0;
    let seen = false;
    for (const ch of raw) {
      if (ch in map) {
        cur = map[ch];
        seen = true;
      } else if (ch === '十') {
        val += (cur || 1) * 10;
        cur = 0;
        seen = true;
      } else if (ch === '百') {
        val += (cur || 1) * 100;
        cur = 0;
        seen = true;
      }
    }
    val += cur;
    return seen ? val : null;
  }

  // ---------- 本地零密钥中英文自然语言意图解析 ----------
  function parseIntent(rawText, ctx = voiceState.context) {
    const text = String(rawText || '').trim();
    if (!text) return { type: 'empty', raw: '' };
    const low = text.toLowerCase();

    // 1) 安全护栏：严禁语音删除本地文件或清空曲库
    if (
      /(删除|删掉|移入回收站|彻底删|清空曲库|移除文件|销毁|delete\s+(this\s+|the\s+|current\s+)?(song|track|file|music|all)|remove\s+(this\s+)?file|wipe\s+library)/i.test(
        text
      )
    ) {
      return { type: 'refused_destructive', raw: text };
    }

    // 2) 睡眠定时
    if (/(关闭|取消|停止).*(睡眠|定时)|cancel\s+sleep|turn\s+off\s+sleep/i.test(text)) {
      return { type: 'sleep_off', raw: text };
    }
    if (/(这首歌|本曲|当前这首|播完这首).*(停|关闭)|after\s+this\s+(song|track)/i.test(text)) {
      return { type: 'sleep_after_track', raw: text };
    }
    const sleepHourMatch = text.match(/([0-9一二两三四五六七八九十半]+)\s*(?:个)?(?:小时|钟头|hour)/i);
    if (sleepHourMatch && /(停|关|睡|定时|sleep|stop)/i.test(text)) {
      const h = parseChineseOrArabicNumber(sleepHourMatch[1]);
      if (h && h > 0) return { type: 'sleep_minutes', minutes: Math.round(h * 60), raw: text };
    }
    const sleepMinMatch = text.match(/([0-9一二两三四五六七八九十百]+)\s*(?:分钟|分|min|minute)/i);
    if (sleepMinMatch && /(停|关|睡|定时|sleep|stop)/i.test(text)) {
      const m = parseChineseOrArabicNumber(sleepMinMatch[1]);
      if (m && m > 0) return { type: 'sleep_minutes', minutes: Math.min(360, Math.round(m)), raw: text };
    }

    // 3) 上下文追问（再来一首 / 换一首他的歌 / 再大点）
    if (/(再来一首|换一首他的|换一首她的|再听一首|下一首他的|another\s+one|play\s+another)/i.test(text)) {
      return { type: 'play_another', raw: text };
    }
    if (/^(再大一点|再大点|再响一点|louder)$/i.test(text)) {
      return { type: 'volume_up', delta: 0.15, raw: text };
    }
    if (/^(再小一点|再小点|再轻一点|quieter)$/i.test(text)) {
      return { type: 'volume_down', delta: 0.15, raw: text };
    }

    // 4) 基础播放控制
    if (/^(暂停|停一下|停止播放|先停一下|pause|stop(\s+music)?)$/i.test(text) || /(暂停播放|暂停音乐)/i.test(text)) {
      return { type: 'pause', raw: text };
    }
    if (/^(播放|继续|继续播放|开始播放|恢复播放|play|resume)$/i.test(text)) {
      return { type: 'play', raw: text };
    }
    if (/(下一首|下首|切歌|换一首|跳到下一首|next(\s+song|\s+track)?|skip)/i.test(text)) {
      return { type: 'next', raw: text };
    }
    if (/(上一首|上首|前一首|回到上一首|prev(ious)?(\s+song|\s+track)?)/i.test(text)) {
      return { type: 'prev', raw: text };
    }

    // 5) 音量调节
    if (/(静音|关掉声音|没声音|mute)/i.test(text)) {
      return { type: 'volume_mute', raw: text };
    }
    const volSetMatch = text.match(/(?:音量|声音|volume).*?(?:到|设为|调到|调成|to)?\s*(?:百分之)?([0-9一二两三四五六七八九十百]+)\s*%?/i);
    if (volSetMatch) {
      const num = parseChineseOrArabicNumber(volSetMatch[1]);
      if (num !== null && num >= 0 && num <= 100) {
        return { type: 'volume_set', level: num / 100, raw: text };
      }
    }
    if (/(声音大|音量大|调大|加大音量|大声|volume\s*up|louder|turn\s+up)/i.test(text)) {
      return { type: 'volume_up', delta: 0.15, raw: text };
    }
    if (/(声音小|音量小|调小|减小音量|小声|轻一点|volume\s*down|quieter|turn\s+down)/i.test(text)) {
      return { type: 'volume_down', delta: 0.15, raw: text };
    }

    // 6) 播放模式
    if (/(单曲循环|循环这首|repeat\s*one)/i.test(text)) return { type: 'mode_repeat_one', raw: text };
    if (/(列表循环|全部循环|repeat\s*all)/i.test(text)) return { type: 'mode_repeat_all', raw: text };
    if (/(顺序播放|关闭循环|repeat\s*off)/i.test(text)) return { type: 'mode_repeat_off', raw: text };
    if (/(关闭随机|取消随机|shuffle\s*off)/i.test(text)) return { type: 'mode_shuffle_off', raw: text };
    if (/(随机播放|随便放|shuffle)/i.test(text)) return { type: 'mode_shuffle_on', raw: text };

    // 7) 收藏
    if (/(取消收藏|不喜欢|unlike|unfavorite)/i.test(text)) return { type: 'favorite_remove', raw: text };
    if (/(收藏这首|喜欢这首|收藏当前|加入收藏|点个赞|favorite|like\s+this)/i.test(text)) {
      return { type: 'favorite_add', raw: text };
    }

    // 8) 界面、歌词、外观与迷你窗
    if (/(关闭歌词|退出全屏|收起歌词|close\s+lyrics)/i.test(text)) return { type: 'lyrics_close', raw: text };
    if (/(打开歌词|显示歌词|看歌词|全屏播放|show\s+lyrics|open\s+lyrics)/i.test(text)) return { type: 'lyrics_open', raw: text };
    if (/(深色模式|暗黑模式|夜间外观|黑夜模式|dark\s+mode|dark\s+theme)/i.test(text)) return { type: 'theme_dark', raw: text };
    if (/(浅色模式|亮色模式|白天模式|light\s+mode|light\s+theme)/i.test(text)) return { type: 'theme_light', raw: text };
    if (/(迷你播放器|小窗模式|mini\s+player)/i.test(text)) return { type: 'mini_player', raw: text };

    // 9) 播放收藏 / 播放歌单
    if (/(播放|听|放).*(收藏|喜欢|红心)|play\s+(my\s+)?favorites/i.test(text)) {
      return { type: 'play_favorites', raw: text };
    }
    const plMatch = text.match(/(?:播放|打开|听)\s*歌单\s*[《「"']?(.+?)[》」"']?$/i);
    if (plMatch && plMatch[1].trim()) {
      return { type: 'play_playlist', query: plMatch[1].trim(), raw: text };
    }

    // 10) 搜索指令
    const searchMatch = text.match(/^(?:搜索|搜一下|找一下|查找|search(?:\s+for)?)\s+(.+)$/i);
    if (searchMatch && searchMatch[1].trim()) {
      return { type: 'search_query', query: searchMatch[1].trim(), raw: text };
    }

    // 11) 点播歌曲 / 歌手（支持「播放周杰伦」「我想听晴天」「播一首林俊杰的歌」「play Coldplay」）
    const playMatch = text.match(
      /^(?:帮我|给我|请)?(?:播放|放一首|播一首|听一首|我想听|我要听|来一首|放|听|play)\s*(.+)$/i
    );
    if (playMatch && playMatch[1].trim()) {
      let q = playMatch[1]
        .trim()
        .replace(/^(?:一首|一下|歌单|歌曲)\s*/, '')
        .replace(/(?:的歌|的歌曲|这首歌)$/, '')
        .trim();
      if (q) return { type: 'play_query', query: q, raw: text };
    }

    // 兜底：若整句话直接命中曲库中某首歌名或歌手名，直接点播
    if (low.length >= 2) {
      return { type: 'fallback_query', query: text, raw: text };
    }
    return { type: 'unknown', raw: text };
  }

  function normStr(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/[\s\-_·.,，。！？!?'’"“”()（）\[\]【】《》]/g, '');
  }

  function findTracksByQuery(query) {
    const tracks = (LM.ctx && LM.ctx.state && LM.ctx.state.allTracks) || [];
    const qn = normStr(query);
    if (!qn || !tracks.length) return [];
    const scored = [];
    for (const tr of tracks) {
      const tn = normStr(tr.title);
      const an = normStr(tr.artist);
      const bn = normStr(tr.album);
      let score = 0;
      if (tn === qn) score += 120;
      else if (tn.includes(qn) || qn.includes(tn)) score += 85;
      if (an === qn) score += 105;
      else if (an && (an.includes(qn) || qn.includes(an))) score += 75;
      if (bn && bn.includes(qn)) score += 35;
      if (score > 0) scored.push({ tr, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.map((x) => x.tr);
  }

  async function executeIntent(intent) {
    const ctx = LM.ctx;
    if (!ctx) return { ok: false, message: '播放器尚未就绪' };
    const st = ctx.state;

    const recordCtx = (patch) => {
      Object.assign(voiceState.context, patch, { updatedAt: Date.now() });
    };

    switch (intent.type) {
      case 'refused_destructive':
        return { ok: false, message: '为保护你的本地音乐文件，语音助手不支持删除操作，请手动操作' };

      case 'empty':
        return { ok: false, message: '没有听清指令，请再试一次' };

      case 'play':
        if (ctx.audio.paused) {
          if (st.currentTrack) ctx.smoothPlay().catch(() => {});
          else ctx.togglePlay();
        }
        recordCtx({ lastIntent: 'play' });
        return { ok: true, message: '已继续播放' };

      case 'pause':
        if (!ctx.audio.paused) ctx.smoothPause();
        recordCtx({ lastIntent: 'pause' });
        return { ok: true, message: '已暂停播放' };

      case 'next':
        ctx.playNext(1);
        recordCtx({ lastIntent: 'next' });
        return { ok: true, message: '已切换到下一首' };

      case 'prev':
        ctx.playNext(-1);
        recordCtx({ lastIntent: 'prev' });
        return { ok: true, message: '已切换到上一首' };

      case 'volume_mute':
        ctx.setVolume(0);
        recordCtx({ lastIntent: 'volume_mute' });
        return { ok: true, message: '已静音' };

      case 'volume_set': {
        const lv = Math.max(0, Math.min(1, Number(intent.level)));
        ctx.setVolume(lv);
        recordCtx({ lastIntent: 'volume_set' });
        return { ok: true, message: `音量已设为 ${Math.round(lv * 100)}%` };
      }

      case 'volume_up': {
        const nextV = Math.min(1, Number(st.volume ?? 0.9) + (intent.delta || 0.15));
        ctx.setVolume(nextV);
        recordCtx({ lastIntent: 'volume_up', lastVolumeDir: 1 });
        return { ok: true, message: `音量已调高至 ${Math.round(nextV * 100)}%` };
      }

      case 'volume_down': {
        const nextV = Math.max(0, Number(st.volume ?? 0.9) - (intent.delta || 0.15));
        ctx.setVolume(nextV);
        recordCtx({ lastIntent: 'volume_down', lastVolumeDir: -1 });
        return { ok: true, message: `音量已调低至 ${Math.round(nextV * 100)}%` };
      }

      case 'mode_repeat_one':
      case 'mode_repeat_all':
      case 'mode_repeat_off': {
        const map = { mode_repeat_one: 'one', mode_repeat_all: 'all', mode_repeat_off: 'off' };
        const label = { one: '单曲循环', all: '列表循环', off: '顺序播放' };
        st.repeat = map[intent.type];
        localStorage.setItem('am_repeat', st.repeat);
        if (ctx.syncTransportModes) ctx.syncTransportModes();
        return { ok: true, message: `已切换为${label[st.repeat]}` };
      }

      case 'mode_shuffle_on':
      case 'mode_shuffle_off': {
        st.shuffle = intent.type === 'mode_shuffle_on';
        localStorage.setItem('am_shuffle', st.shuffle ? '1' : '0');
        if (ctx.syncTransportModes) ctx.syncTransportModes();
        return { ok: true, message: st.shuffle ? '已开启随机播放' : '已关闭随机播放' };
      }

      case 'favorite_add':
      case 'favorite_remove': {
        if (!st.currentTrack) return { ok: false, message: '当前没有正在播放的歌曲' };
        const wantFav = intent.type === 'favorite_add';
        if (!!st.currentTrack.favorite !== wantFav && ctx.toggleFavorite) {
          await ctx.toggleFavorite(st.currentTrack.id);
        }
        return { ok: true, message: wantFav ? `已收藏《${st.currentTrack.title}》` : `已取消收藏《${st.currentTrack.title}》` };
      }

      case 'lyrics_open':
        if (ctx.openImmersive) ctx.openImmersive(true);
        return { ok: true, message: '已打开歌词视图' };

      case 'lyrics_close':
        if (ctx.closeImmersive) ctx.closeImmersive();
        return { ok: true, message: '已收起歌词视图' };

      case 'theme_dark':
      case 'theme_light': {
        const mode = intent.type === 'theme_dark' ? 'dark' : 'light';
        if (LM.settings && LM.settings.setThemePreference) LM.settings.setThemePreference(mode);
        else ctx.applyTheme(mode);
        return { ok: true, message: mode === 'dark' ? '已切换至深色外观' : '已切换至浅色外观' };
      }

      case 'mini_player':
        if (LM.playbackPro) LM.playbackPro.toggleDesktopMiniPlayer();
        return { ok: true, message: '已切换迷你播放器' };

      case 'sleep_off':
        if (LM.playbackPro) LM.playbackPro.setSleepTimer('off');
        return { ok: true, message: '已关闭睡眠定时' };

      case 'sleep_after_track':
        if (LM.playbackPro) LM.playbackPro.setSleepTimer('after_track');
        return { ok: true, message: '已设定本曲结束后停止播放' };

      case 'sleep_minutes':
        if (LM.playbackPro) LM.playbackPro.setSleepTimer('minutes', intent.minutes);
        return { ok: true, message: `已设定 ${intent.minutes} 分钟后停止播放` };

      case 'play_favorites': {
        const favs = (st.allTracks || []).filter((t) => t.favorite);
        if (!favs.length) return { ok: false, message: '你的「已收藏」里还没有歌曲' };
        ctx.startPlaybackFromList(favs, 0);
        recordCtx({ lastIntent: 'play_favorites', lastCandidates: favs, lastCandidateIdx: 0 });
        return { ok: true, message: `开始播放「已收藏」（共 ${favs.length} 首）` };
      }

      case 'play_playlist': {
        const qn = normStr(intent.query);
        const pl = (st.playlists || []).find((p) => normStr(p.name).includes(qn) || qn.includes(normStr(p.name)));
        if (!pl) return { ok: false, message: `未找到名为「${intent.query}」的歌单` };
        const byId = new Map((st.allTracks || []).map((t) => [t.id, t]));
        const list = (pl.track_ids || []).map((id) => byId.get(id)).filter(Boolean);
        if (!list.length) return { ok: false, message: `歌单「${pl.name}」暂时为空` };
        ctx.startPlaybackFromList(list, 0);
        recordCtx({ lastIntent: 'play_playlist', lastCandidates: list, lastCandidateIdx: 0 });
        return { ok: true, message: `开始播放歌单「${pl.name}」` };
      }

      case 'play_another': {
        const cands = voiceState.context.lastCandidates || [];
        if (cands.length > 1) {
          const nextIdx = (voiceState.context.lastCandidateIdx + 1) % cands.length;
          ctx.startPlaybackFromList(cands, nextIdx);
          recordCtx({ lastCandidateIdx: nextIdx });
          return { ok: true, message: `为你换一首：《${cands[nextIdx].title}》` };
        }
        if (st.currentTrack && st.currentTrack.artist) {
          const sameArtist = findTracksByQuery(st.currentTrack.artist).filter((t) => t.id !== st.currentTrack.id);
          if (sameArtist.length) {
            ctx.startPlaybackFromList(sameArtist, 0);
            recordCtx({ lastArtist: st.currentTrack.artist, lastCandidates: sameArtist, lastCandidateIdx: 0 });
            return { ok: true, message: `为你播放 ${st.currentTrack.artist} 的《${sameArtist[0].title}》` };
          }
        }
        ctx.playNext(1);
        return { ok: true, message: '已为你切换到下一首' };
      }

      case 'search_query': {
        const modal = $('modal-extract');
        if (modal) {
          ctx.showModal(modal);
          ctx.pushUiHistory('modal');
        }
        if ($('smart-input')) $('smart-input').value = intent.query;
        if (ctx.runSmartQuery) ctx.runSmartQuery(intent.query);
        recordCtx({ lastIntent: 'search_query', lastQuery: intent.query });
        return { ok: true, message: `正在为你搜索「${intent.query}」` };
      }

      case 'play_query':
      case 'fallback_query': {
        const hits = findTracksByQuery(intent.query);
        if (hits.length) {
          ctx.startPlaybackFromList(hits, 0);
          recordCtx({
            lastIntent: 'play_query',
            lastQuery: intent.query,
            lastArtist: hits[0].artist || '',
            lastCandidates: hits,
            lastCandidateIdx: 0,
          });
          return { ok: true, message: `正在播放《${hits[0].title}》${hits[0].artist ? ` - ${hits[0].artist}` : ''}` };
        }
        if (intent.type === 'play_query') {
          const modal = $('modal-extract');
          if (modal) {
            ctx.showModal(modal);
            ctx.pushUiHistory('modal');
          }
          if ($('smart-input')) $('smart-input').value = intent.query;
          if (ctx.runSmartQuery) ctx.runSmartQuery(intent.query);
          return { ok: true, message: `本地暂无「${intent.query}」，已为你打开在线搜索` };
        }
        return { ok: false, message: `暂未理解「${intent.raw}」，试试说「下一首」「播放某首歌」「30分钟后停止」` };
      }

      default:
        return { ok: false, message: `暂未理解「${intent.raw}」` };
    }
  }

  async function handleRecognizedText(text) {
    const clean = String(text || '').trim();
    if (!clean) {
      showFeedbackAndClose('没有识别到语音指令', false);
      return { ok: false, message: '没有识别到语音指令' };
    }
    voiceState.mode = 'processing';
    if ($('voice-status-text')) $('voice-status-text').textContent = '正在执行...';
    if ($('voice-transcript')) $('voice-transcript').textContent = `“${clean}”`;

    let intent = null;
    if (typeof voiceState.customNluProvider === 'function') {
      try {
        intent = await voiceState.customNluProvider(clean, { ...voiceState.context });
      } catch {}
    }
    if (!intent) {
      intent = parseIntent(clean, voiceState.context);
    }

    const res = await executeIntent(intent);
    showFeedbackAndClose(res.message, res.ok);
    return { ...res, intent };
  }

  function showFeedbackAndClose(msg, ok) {
    voiceState.mode = 'feedback';
    if (overlayEl && !overlayEl.hidden) {
      if ($('voice-status-text')) $('voice-status-text').textContent = ok ? '已执行' : '提示';
      if ($('voice-transcript')) $('voice-transcript').textContent = msg;
      const form = $('voice-fallback-form');
      if (form) form.hidden = true;
      clearTimeout(voiceState.feedbackTimer);
      voiceState.feedbackTimer = setTimeout(() => {
        hideOverlay();
      }, ok ? 1050 : 1800);
    } else {
      restoreMusicVolume();
      toast(msg);
    }
  }

  // ---------- 浏览器 Web Speech API 识别管理 ----------
  function getSpeechRecognitionCtor() {
    return window.SpeechRecognition || window.webkitSpeechRecognition || null;
  }

  function stopRecognitionEngine(abort = false) {
    const rec = voiceState.recognition;
    voiceState.recognition = null;
    if (!rec) return;
    try {
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      if (abort) rec.abort();
      else rec.stop();
    } catch {}
  }

  function startListening(sourceLabel = 'space') {
    if (voiceState.active) return;
    voiceState.active = true;
    voiceState.mode = 'listening';
    voiceState.transcript = '';
    voiceState.interimTranscript = '';
    duckMusicVolume();

    const hint = sourceLabel === 'mobile' ? '松开手指识别执行 · 点取消退出' : '松开空格识别执行 · ESC 取消';

    // 若外部注册了自定义识别器（如本地 Whisper / 端侧 ASR），优先使用
    if (typeof voiceState.customRecognizer === 'function') {
      showOverlay('正在聆听...', '请说出语音指令...', hint);
      return;
    }

    const SR = getSpeechRecognitionCtor();
    if (!SR) {
      switchToFallbackInput('当前浏览器未开放内置语音识别接口，可直接输入自然语言指令');
      return;
    }

    showOverlay('正在聆听...', '请说出指令，如「下一首」「播放周杰伦」「30分钟后停止」', hint);
    try {
      const rec = new SR();
      rec.lang = document.documentElement.lang || navigator.language || 'zh-CN';
      rec.continuous = false;
      rec.interimResults = true;
      rec.maxAlternatives = 1;

      rec.onresult = (evt) => {
        let finalTxt = '';
        let interimTxt = '';
        for (let i = 0; i < evt.results.length; i++) {
          const r = evt.results[i];
          if (r.isFinal) finalTxt += r[0].transcript;
          else interimTxt += r[0].transcript;
        }
        voiceState.transcript = (finalTxt || voiceState.transcript).trim();
        voiceState.interimTranscript = interimTxt.trim();
        const display = voiceState.transcript || voiceState.interimTranscript;
        if (display && $('voice-transcript')) {
          $('voice-transcript').textContent = `“${display}”`;
        }
      };

      rec.onerror = (evt) => {
        const err = evt && evt.error;
        if (err === 'not-allowed' || err === 'service-not-allowed' || err === 'audio-capture') {
          switchToFallbackInput('未获得麦克风权限或无可用麦克风，可直接输入指令执行');
        } else if (err === 'aborted') {
          // 忽略主动取消
        } else if (voiceState.mode === 'listening') {
          switchToFallbackInput('语音识别暂时不可用，已切换为文字指令输入');
        }
      };

      rec.onend = () => {
        if (voiceState.mode === 'processing') {
          const finalText = (voiceState.transcript || voiceState.interimTranscript || '').trim();
          handleRecognizedText(finalText);
        }
      };

      voiceState.recognition = rec;
      rec.start();
    } catch {
      switchToFallbackInput('启动麦克风语音识别失败，已切换为文字指令输入');
    }
  }

  function finishListeningAndExecute() {
    if (!voiceState.active || voiceState.mode !== 'listening') return;
    voiceState.mode = 'processing';
    if ($('voice-status-text')) $('voice-status-text').textContent = '正在识别...';

    if (typeof voiceState.customRecognizer === 'function') {
      Promise.resolve(voiceState.customRecognizer())
        .then((txt) => handleRecognizedText(txt))
        .catch(() => switchToFallbackInput('自定义语音识别失败，请改用文字输入'));
      return;
    }

    const immediateText = (voiceState.transcript || voiceState.interimTranscript || '').trim();
    const rec = voiceState.recognition;
    if (rec) {
      try {
        rec.stop();
      } catch {}
      // 兜底：若浏览器 onend 延迟或未触发，750ms 后直接执行已捕获文本
      setTimeout(() => {
        if (voiceState.mode === 'processing') {
          stopRecognitionEngine(true);
          const best = (voiceState.transcript || voiceState.interimTranscript || immediateText).trim();
          if (best) handleRecognizedText(best);
          else switchToFallbackInput('未检测到清晰人声，可直接输入文字指令执行');
        }
      }, 750);
    } else if (immediateText) {
      handleRecognizedText(immediateText);
    } else {
      switchToFallbackInput('未检测到清晰人声，可直接输入文字指令执行');
    }
  }

  function cancelVoice(silent = false) {
    clearTimeout(voiceState.spaceHoldTimer);
    voiceState.spaceHoldTimer = null;
    voiceState.spaceDown = false;
    voiceState.spaceLongTriggered = false;
    clearTimeout(voiceState.mobileHoldTimer);
    voiceState.mobileHoldTimer = null;
    voiceState.mobileLongTriggered = false;
    stopRecognitionEngine(true);
    hideOverlay();
    if (!silent) toast('已取消语音指令');
  }

  // ---------- 键盘（短按空格播控 / 长按空格 ~500ms 唤起语音）与移动端长按播放键绑定 ----------
  function bindEvents() {
    document.addEventListener('keydown', (e) => {
      if (e.code !== 'Space') return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      if (isEditableTarget(document.activeElement)) return;
      if (voiceState.active && voiceState.mode === 'fallback') return;

      e.preventDefault();
      // 忽略系统自动连发 repeat 事件
      if (e.repeat || voiceState.spaceDown) return;

      voiceState.spaceDown = true;
      voiceState.spaceLongTriggered = false;
      clearTimeout(voiceState.spaceHoldTimer);
      voiceState.spaceHoldTimer = setTimeout(() => {
        voiceState.spaceHoldTimer = null;
        if (!voiceState.spaceDown) return;
        voiceState.spaceLongTriggered = true;
        startListening('space');
      }, HOLD_THRESHOLD_MS);
    });

    document.addEventListener('keyup', (e) => {
      if (e.code !== 'Space') return;
      if (!voiceState.spaceDown) return;
      e.preventDefault();
      voiceState.spaceDown = false;
      clearTimeout(voiceState.spaceHoldTimer);
      voiceState.spaceHoldTimer = null;

      if (voiceState.spaceLongTriggered) {
        voiceState.spaceLongTriggered = false;
        finishListeningAndExecute();
      } else if (!voiceState.active) {
        if (LM.ctx && LM.ctx.togglePlay) LM.ctx.togglePlay();
      }
    });

    // 失焦或切后台：立刻安全中止并恢复音乐音量
    window.addEventListener('blur', () => {
      if (voiceState.spaceDown || voiceState.active) cancelVoice(true);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden && (voiceState.spaceDown || voiceState.active)) cancelVoice(true);
    });

    // 移动端长按播放键（500ms）唤起语音助手
    const bindPlayBtnLongPress = (btnId) => {
      const btn = $(btnId);
      if (!btn) return;
      let startX = 0;
      let startY = 0;

      btn.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        startX = e.clientX;
        startY = e.clientY;
        voiceState.mobileLongTriggered = false;
        clearTimeout(voiceState.mobileHoldTimer);
        voiceState.mobileHoldTimer = setTimeout(() => {
          voiceState.mobileHoldTimer = null;
          voiceState.mobileLongTriggered = true;
          voiceState.suppressClickUntil = Date.now() + 450;
          startListening('mobile');
        }, HOLD_THRESHOLD_MS + 40);
      });

      btn.addEventListener('pointermove', (e) => {
        if (!voiceState.mobileHoldTimer) return;
        if (Math.hypot(e.clientX - startX, e.clientY - startY) > 16) {
          clearTimeout(voiceState.mobileHoldTimer);
          voiceState.mobileHoldTimer = null;
        }
      });

      const onRelease = () => {
        clearTimeout(voiceState.mobileHoldTimer);
        voiceState.mobileHoldTimer = null;
        if (voiceState.mobileLongTriggered) {
          voiceState.mobileLongTriggered = false;
          voiceState.suppressClickUntil = Date.now() + 350;
          finishListeningAndExecute();
        }
      };
      btn.addEventListener('pointerup', onRelease);
      btn.addEventListener('pointercancel', () => {
        clearTimeout(voiceState.mobileHoldTimer);
        voiceState.mobileHoldTimer = null;
        if (voiceState.mobileLongTriggered) cancelVoice(true);
      });
      // 拦截长按释放后的 click，防止误切换播放/暂停
      btn.addEventListener(
        'click',
        (e) => {
          if (Date.now() < voiceState.suppressClickUntil) {
            e.preventDefault();
            e.stopImmediatePropagation();
          }
        },
        true
      );
    };

    bindPlayBtnLongPress('btn-play');
    bindPlayBtnLongPress('btn-mobile-play');
    bindPlayBtnLongPress('imm-play');
  }

  LM.voice = {
    bindEvents,
    isSpaceHandled: () => true,
    isActive: () => voiceState.active,
    cancel: () => cancelVoice(true),
    openTextInput: () => switchToFallbackInput('输入语音指令，回车即可执行'),
    parseIntent,
    executeTextCommand: handleRecognizedText,
    registerRecognizer: (fn) => { voiceState.customRecognizer = typeof fn === 'function' ? fn : null; },
    registerNluProvider: (fn) => { voiceState.customNluProvider = typeof fn === 'function' ? fn : null; },
    getContext: () => ({ ...voiceState.context }),
  };
})();
