(() => {
  'use strict';

  const LM = (window.LM = window.LM || {});
  const $ = (id) => document.getElementById(id);

  // 独立试听音频对象（绝不污染正式播放队列与播放统计）
  const previewAudio = new Audio();
  previewAudio.preload = 'auto';

  const pv = {
    activeUrl: '',
    previewId: '',
    title: '',
    artist: '',
    thumbnail: '',
    platform: '',
    duration: 0,
    seekable: true,
    loading: false,
    playing: false,
    dragging: false,
    dragRatio: 0,
    abortCtrl: null,
    reqSeq: 0,
    // 保存主播放器在试听前的真实状态，用于结束/关闭时精准恢复
    savedMain: null, // { wasPlaying, trackId, time }
    // 本地/服务端搜索历史、试听历史、待收录清单
    collections: {
      search_history: [],
      preview_history: [],
      watchlist: [],
    },
    activeDrawerTab: 'search', // search | preview | watchlist
    drawerOpen: false,
    savedMetaHtml: '',
    savedMetaHidden: true,
  };

  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtTime(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${m}:${String(r).padStart(2, '0')}`;
  }

  function toast(msg) {
    if (LM.ctx && LM.ctx.toast) LM.ctx.toast(msg);
  }

  // ---------- 历史记录与待收录清单（服务端持久化 + localStorage 同步） ----------
  const LOCAL_COL_KEY = 'lm_smart_collections_v1';

  function loadLocalCollections() {
    try {
      const raw = JSON.parse(localStorage.getItem(LOCAL_COL_KEY) || 'null');
      if (raw && typeof raw === 'object') {
        pv.collections.search_history = Array.isArray(raw.search_history) ? raw.search_history : [];
        pv.collections.preview_history = Array.isArray(raw.preview_history) ? raw.preview_history : [];
        pv.collections.watchlist = Array.isArray(raw.watchlist) ? raw.watchlist : [];
      }
    } catch {}
  }

  function saveLocalCollections() {
    try {
      localStorage.setItem(LOCAL_COL_KEY, JSON.stringify(pv.collections));
    } catch {}
  }

  async function syncCollectionsFromServer() {
    loadLocalCollections();
    try {
      const res = await fetch('/api/smart/collections');
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.ok) {
        pv.collections.search_history = data.search_history || [];
        pv.collections.preview_history = data.preview_history || [];
        pv.collections.watchlist = data.watchlist || [];
        saveLocalCollections();
        if (pv.drawerOpen) renderHistoryDrawer();
      }
    } catch {}
  }

  async function mutateCollection(action, extra = {}) {
    // 立即更新本地副本保证零延迟响应
    if (action === 'add_search' && extra.query) {
      pv.collections.search_history = [extra.query, ...pv.collections.search_history.filter((x) => x !== extra.query)].slice(0, 24);
    } else if (action === 'del_search') {
      pv.collections.search_history = pv.collections.search_history.filter((x) => x !== extra.query);
    } else if (action === 'clear_search') {
      pv.collections.search_history = [];
    } else if (action === 'add_preview' && extra.item) {
      pv.collections.preview_history = [
        extra.item,
        ...pv.collections.preview_history.filter((x) => x && x.url !== extra.item.url),
      ].slice(0, 24);
    } else if (action === 'del_preview') {
      pv.collections.preview_history = pv.collections.preview_history.filter((x) => x && x.url !== extra.url);
    } else if (action === 'clear_preview') {
      pv.collections.preview_history = [];
    } else if (action === 'add_watchlist' && extra.item) {
      pv.collections.watchlist = [
        extra.item,
        ...pv.collections.watchlist.filter((x) => x && x.url !== extra.item.url),
      ].slice(0, 60);
    } else if (action === 'del_watchlist') {
      pv.collections.watchlist = pv.collections.watchlist.filter((x) => x && x.url !== extra.url);
    } else if (action === 'clear_watchlist') {
      pv.collections.watchlist = [];
    }
    saveLocalCollections();
    if (pv.drawerOpen) renderHistoryDrawer();

    try {
      await fetch('/api/smart/collections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...extra }),
      });
    } catch {}
  }

  function isInWatchlist(url) {
    return pv.collections.watchlist.some((x) => x && x.url === url);
  }

  // ---------- 主播放器协调：暂停并记忆 / 结束精准恢复 ----------
  function suspendMainPlayerIfNeeded() {
    if (pv.savedMain || !LM.ctx || !LM.ctx.audio) return;
    const mainAudio = LM.ctx.audio;
    const curTrack = LM.ctx.state && LM.ctx.state.currentTrack;
    const wasPlaying = !mainAudio.paused && !mainAudio.ended;
    pv.savedMain = {
      wasPlaying,
      trackId: curTrack ? curTrack.id : '',
      time: isFinite(mainAudio.currentTime) ? mainAudio.currentTime : 0,
    };
    if (wasPlaying) {
      if (LM.ctx.smoothPause) LM.ctx.smoothPause();
      else mainAudio.pause();
    }
  }

  function restoreMainPlayerIfNeeded() {
    const snap = pv.savedMain;
    pv.savedMain = null;
    if (!snap || !LM.ctx || !LM.ctx.audio) return;
    // 原本处于暂停状态的歌曲绝不自动播放
    if (!snap.wasPlaying) return;
    const curTrack = LM.ctx.state && LM.ctx.state.currentTrack;
    if (!curTrack || (snap.trackId && curTrack.id !== snap.trackId)) return;
    if (LM.ctx.smoothPlay) LM.ctx.smoothPlay().catch(() => {});
    else LM.ctx.audio.play().catch(() => {});
  }

  // ---------- 试听条渲染（复用现有 #smart-meta-bar 区域，未试听不占空间） ----------
  function syncCardPlayIndicators() {
    document.querySelectorAll('[data-preview-url]').forEach((el) => {
      const u = el.dataset.previewUrl;
      const isCur = !!u && u === pv.activeUrl;
      el.classList.toggle('is-previewing', isCur && pv.playing);
      el.classList.toggle('is-preview-loading', isCur && pv.loading);
      el.classList.toggle('is-preview-paused', isCur && !pv.playing && !pv.loading);
      const ico = el.querySelector('.cand-pv-ico');
      if (ico) {
        if (isCur && pv.loading) ico.textContent = '…';
        else if (isCur && pv.playing) ico.textContent = '⏸';
        else ico.textContent = '▶';
      }
    });
  }

  function renderPreviewBar() {
    const bar = $('smart-meta-bar');
    if (!bar) return;

    if (!pv.activeUrl) {
      bar.classList.remove('is-preview-bar');
      if (pv.savedMetaHtml && !pv.savedMetaHidden) {
        bar.innerHTML = pv.savedMetaHtml;
        bar.hidden = false;
      } else {
        bar.hidden = true;
        bar.innerHTML = '';
      }
      syncCardPlayIndicators();
      return;
    }

    if (!bar.classList.contains('is-preview-bar')) {
      pv.savedMetaHidden = bar.hidden;
      pv.savedMetaHtml = bar.hidden ? '' : bar.innerHTML;
    }

    bar.hidden = false;
    bar.classList.add('is-preview-bar');

    const dur = isFinite(previewAudio.duration) && previewAudio.duration > 0 ? previewAudio.duration : pv.duration;
    const cur = pv.dragging ? pv.dragRatio * dur : (isFinite(previewAudio.currentTime) ? previewAudio.currentTime : 0);
    const ratio = dur > 0 ? Math.max(0, Math.min(1, cur / dur)) : 0;

    bar.innerHTML = `
      <div class="pv-mini-row">
        <div class="pv-mini-cover">
          ${pv.thumbnail ? `<img src="${esc(pv.thumbnail)}" alt="" referrerpolicy="no-referrer" />` : `<img src="/covers/liquid.webp?v=320" alt="" />`}
        </div>
        <div class="pv-mini-main">
          <div class="pv-mini-top">
            <div class="pv-mini-info">
              <span class="pv-mini-title" title="${esc(pv.title)}">${esc(pv.title || '在线试听')}</span>
              <span class="pv-mini-sub">${esc(pv.artist || pv.platform || '')}${!pv.seekable ? ' · 不支持跳转' : ''}</span>
            </div>
            <div class="pv-mini-actions">
              <button type="button" class="pv-btn-play" id="pv-btn-toggle" aria-label="播放或暂停" title="${pv.playing ? '暂停试听' : '继续试听'}">
                ${pv.loading
                  ? '<span class="pv-spinner"></span>'
                  : pv.playing
                    ? '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6.5 5h4v14h-4zm7 0h4v14h-4z"/></svg>'
                    : '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5.14v13.72a1 1 0 001.52.85l11.02-6.86a1 1 0 000-1.7L9.52 4.29A1 1 0 008 5.14z"/></svg>'}
              </button>
              <button type="button" class="pv-btn-close" id="pv-btn-close" aria-label="关闭试听" title="关闭试听">✕</button>
            </div>
          </div>
          <div class="pv-seek-row">
            <span class="pv-time" id="pv-cur-time">${fmtTime(cur)}</span>
            <div class="pv-slider ${pv.seekable ? '' : 'is-disabled'}" id="pv-slider" role="slider" aria-label="试听进度" tabindex="0">
              <div class="pv-slider-track">
                <div class="pv-slider-fill" id="pv-slider-fill" style="transform:scaleX(${ratio.toFixed(4)})"></div>
              </div>
              <span class="pv-slider-thumb" id="pv-slider-thumb" style="left:${(ratio * 100).toFixed(2)}%"></span>
              <span class="pv-seek-tip" id="pv-seek-tip" hidden>0:00</span>
            </div>
            <span class="pv-time" id="pv-dur-time">${dur > 0 ? fmtTime(dur) : '--:--'}</span>
          </div>
        </div>
      </div>
    `;
    bindPreviewBarControls();
    syncCardPlayIndicators();
  }

  function updatePreviewProgressDOM() {
    if (!pv.activeUrl) return;
    const dur = isFinite(previewAudio.duration) && previewAudio.duration > 0 ? previewAudio.duration : pv.duration;
    const cur = pv.dragging ? pv.dragRatio * dur : (isFinite(previewAudio.currentTime) ? previewAudio.currentTime : 0);
    const ratio = dur > 0 ? Math.max(0, Math.min(1, cur / dur)) : 0;
    const fill = $('pv-slider-fill');
    const thumb = $('pv-slider-thumb');
    const curEl = $('pv-cur-time');
    const durEl = $('pv-dur-time');
    if (fill) fill.style.transform = `scaleX(${ratio.toFixed(4)})`;
    if (thumb) thumb.style.left = `${(ratio * 100).toFixed(2)}%`;
    if (curEl) curEl.textContent = fmtTime(cur);
    if (durEl && dur > 0) durEl.textContent = fmtTime(dur);
  }

  function bindPreviewBarControls() {
    const toggleBtn = $('pv-btn-toggle');
    if (toggleBtn) {
      toggleBtn.onclick = () => {
        if (pv.loading) return;
        if (previewAudio.paused) {
          suspendMainPlayerIfNeeded();
          previewAudio.play().catch(() => toast('无法恢复试听'));
        } else {
          previewAudio.pause();
        }
      };
    }
    const closeBtn = $('pv-btn-close');
    if (closeBtn) {
      closeBtn.onclick = () => stopPreview(true);
    }

    const slider = $('pv-slider');
    if (!slider) return;

    const calcRatio = (clientX) => {
      const rect = slider.getBoundingClientRect();
      if (!rect.width) return 0;
      return Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    };

    const showTip = (ratio) => {
      const tip = $('pv-seek-tip');
      const dur = isFinite(previewAudio.duration) && previewAudio.duration > 0 ? previewAudio.duration : pv.duration;
      if (!tip || dur <= 0) return;
      tip.textContent = fmtTime(ratio * dur);
      tip.style.left = `${(ratio * 100).toFixed(2)}%`;
      tip.hidden = false;
    };

    const commitSeek = (ratio) => {
      if (!pv.seekable) {
        toast('当前来源不支持进度跳转');
        return;
      }
      const dur = isFinite(previewAudio.duration) && previewAudio.duration > 0 ? previewAudio.duration : pv.duration;
      if (dur > 0) {
        try {
          previewAudio.currentTime = Math.max(0, Math.min(dur - 0.1, ratio * dur));
        } catch {
          toast('该音源暂不支持自由跳转');
        }
      }
    };

    slider.onpointerdown = (e) => {
      if (!pv.seekable) {
        toast('该来源不支持自由跳转进度');
        return;
      }
      e.preventDefault();
      slider.setPointerCapture(e.pointerId);
      pv.dragging = true;
      slider.classList.add('is-dragging');
      pv.dragRatio = calcRatio(e.clientX);
      showTip(pv.dragRatio);
      updatePreviewProgressDOM();
    };

    slider.onpointermove = (e) => {
      if (pv.dragging) {
        pv.dragRatio = calcRatio(e.clientX);
        showTip(pv.dragRatio);
        updatePreviewProgressDOM();
      } else if (e.pointerType === 'mouse' && pv.seekable) {
        showTip(calcRatio(e.clientX));
      }
    };

    slider.onpointerleave = () => {
      const tip = $('pv-seek-tip');
      if (tip && !pv.dragging) tip.hidden = true;
    };

    const finishDrag = (e) => {
      if (!pv.dragging) return;
      pv.dragging = false;
      slider.classList.remove('is-dragging');
      const tip = $('pv-seek-tip');
      if (tip) tip.hidden = true;
      const ratio = calcRatio(e.clientX);
      pv.dragRatio = ratio;
      commitSeek(ratio);
      updatePreviewProgressDOM();
    };
    slider.onpointerup = finishDrag;
    slider.onpointercancel = () => {
      pv.dragging = false;
      slider.classList.remove('is-dragging');
      const tip = $('pv-seek-tip');
      if (tip) tip.hidden = true;
    };
  }

  // ---------- 启动 / 切换 / 停止在线试听 ----------
  async function startOrTogglePreview(item) {
    if (!item || !item.url) return;
    // 点击正在试听的同一首：切换播放 / 暂停
    if (pv.activeUrl === item.url && pv.previewId && !pv.loading) {
      if (previewAudio.paused) {
        suspendMainPlayerIfNeeded();
        previewAudio.play().catch(() => toast('无法继续试听'));
      } else {
        previewAudio.pause();
      }
      return;
    }

    // 快速切歌：立即取消前一个异步解析与停止前一个音源
    const seq = ++pv.reqSeq;
    if (pv.abortCtrl) {
      try { pv.abortCtrl.abort(); } catch {}
    }
    const oldPid = pv.previewId;
    previewAudio.pause();
    previewAudio.removeAttribute('src');
    previewAudio.load();
    if (oldPid && oldPid !== item.preview_id) {
      fetch(`/api/preview/session/${encodeURIComponent(oldPid)}`, { method: 'DELETE' }).catch(() => {});
    }

    suspendMainPlayerIfNeeded();
    pv.activeUrl = item.url;
    pv.previewId = item.preview_id || '';
    pv.title = item.parsed_title || item.title || '在线试听';
    pv.artist = item.parsed_artist || item.artist || item.uploader || '';
    pv.thumbnail = item.thumbnail || '';
    pv.platform = item.platform || '';
    pv.duration = Number(item.duration || 0);
    pv.seekable = item.seekable !== false;
    pv.loading = true;
    pv.playing = false;
    renderPreviewBar();

    const ctrl = new AbortController();
    pv.abortCtrl = ctrl;

    try {
      let streamUrl = '';
      if (item.preview_id) {
        streamUrl = `/api/preview/stream/${encodeURIComponent(item.preview_id)}`;
      } else {
        const res = await fetch('/api/preview/session', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: item.url,
            title: pv.title,
            artist: pv.artist,
            thumbnail: pv.thumbnail,
          }),
          signal: ctrl.signal,
        });
        const data = await res.json();
        if (seq !== pv.reqSeq) return;
        if (!res.ok || !data.ok) {
          throw new Error(data.error || '暂无法试听该音源');
        }
        pv.previewId = data.preview_id;
        pv.duration = Number(data.duration || pv.duration || 0);
        pv.seekable = data.seekable !== false;
        streamUrl = data.stream_url;
      }

      if (seq !== pv.reqSeq) return;
      previewAudio.src = streamUrl;
      await previewAudio.play();
      if (seq !== pv.reqSeq) return;

      pv.loading = false;
      pv.playing = true;
      renderPreviewBar();

      // 记录试听历史（绝不入正式曲库）
      mutateCollection('add_preview', {
        item: {
          url: item.url,
          title: pv.title,
          artist: pv.artist,
          thumbnail: pv.thumbnail,
          duration: Math.round(pv.duration || 0),
          platform: pv.platform,
        },
      });
    } catch (e) {
      if (e && e.name === 'AbortError') return;
      if (seq !== pv.reqSeq) return;
      pv.loading = false;
      pv.playing = false;
      toast(e.message || '在线试听不可用，请切换其他版本');
      stopPreview(true);
    }
  }

  function stopPreview(restoreMain = true) {
    pv.reqSeq++;
    if (pv.abortCtrl) {
      try { pv.abortCtrl.abort(); } catch {}
      pv.abortCtrl = null;
    }
    const oldPid = pv.previewId;
    pv.activeUrl = '';
    pv.previewId = '';
    pv.loading = false;
    pv.playing = false;
    pv.dragging = false;
    previewAudio.pause();
    previewAudio.removeAttribute('src');
    previewAudio.load();
    if (oldPid) {
      fetch(`/api/preview/session/${encodeURIComponent(oldPid)}`, { method: 'DELETE' }).catch(() => {});
    }
    renderPreviewBar();
    if (restoreMain) restoreMainPlayerIfNeeded();
  }

  // ---------- 试听音频事件 ----------
  previewAudio.addEventListener('play', () => {
    pv.loading = false;
    pv.playing = true;
    renderPreviewBar();
  });
  previewAudio.addEventListener('pause', () => {
    if (!pv.activeUrl) return;
    pv.playing = false;
    renderPreviewBar();
  });
  previewAudio.addEventListener('timeupdate', updatePreviewProgressDOM);
  previewAudio.addEventListener('loadedmetadata', () => {
    if (isFinite(previewAudio.duration) && previewAudio.duration > 0) {
      pv.duration = previewAudio.duration;
    }
    if (previewAudio.seekable && previewAudio.seekable.length === 0) {
      pv.seekable = false;
    }
    updatePreviewProgressDOM();
  });
  previewAudio.addEventListener('ended', () => {
    stopPreview(true);
  });
  previewAudio.addEventListener('error', () => {
    if (!pv.activeUrl) return;
    toast('试听流中断或已失效');
    stopPreview(true);
  });

  // ---------- 按需展开的历史与待收录轻面板（默认隐藏，聚焦搜索框或主动切换时出现） ----------
  function renderHistoryDrawer() {
    const box = $('smart-history-drawer');
    if (!box) return;
    const hasAny =
      pv.collections.search_history.length ||
      pv.collections.preview_history.length ||
      pv.collections.watchlist.length;
    if (!pv.drawerOpen || !hasAny) {
      box.hidden = true;
      return;
    }
    box.hidden = false;

    const tabs = [
      { id: 'search', label: `搜索历史`, count: pv.collections.search_history.length },
      { id: 'preview', label: `试听历史`, count: pv.collections.preview_history.length },
      { id: 'watchlist', label: `待收录`, count: pv.collections.watchlist.length },
    ];
    if (!tabs.some((x) => x.id === pv.activeDrawerTab && x.count > 0)) {
      const firstAvail = tabs.find((x) => x.count > 0);
      if (firstAvail) pv.activeDrawerTab = firstAvail.id;
    }

    let bodyHtml = '';
    if (pv.activeDrawerTab === 'search') {
      bodyHtml = pv.collections.search_history.length
        ? `<div class="sh-chip-list">${pv.collections.search_history
            .map(
              (q) =>
                `<span class="sh-chip"><button type="button" class="sh-chip-go" data-sh-query="${esc(q)}">${esc(q)}</button><button type="button" class="sh-chip-del" data-sh-del-q="${esc(q)}" aria-label="删除">×</button></span>`
            )
            .join('')}</div>`
        : `<div class="sh-empty">暂无搜索历史</div>`;
    } else if (pv.activeDrawerTab === 'preview') {
      bodyHtml = pv.collections.preview_history.length
        ? `<div class="sh-item-list">${pv.collections.preview_history
            .map(
              (it) => `
                <div class="sh-item">
                  <button type="button" class="sh-item-play" data-sh-pv-url="${esc(it.url)}" title="继续试听">▶</button>
                  <div class="sh-item-meta">
                    <span class="sh-item-title">${esc(it.title)}</span>
                    <span class="sh-item-sub">${esc(it.artist || it.platform || '')}${it.duration ? ` · ${fmtTime(it.duration)}` : ''}</span>
                  </div>
                  <button type="button" class="sh-item-act" data-sh-del-pv="${esc(it.url)}" title="删除">×</button>
                </div>
              `
            )
            .join('')}</div>`
        : `<div class="sh-empty">暂无试听历史</div>`;
    } else {
      bodyHtml = pv.collections.watchlist.length
        ? `<div class="sh-item-list">${pv.collections.watchlist
            .map(
              (it) => `
                <div class="sh-item">
                  <button type="button" class="sh-item-play" data-sh-wl-pv="${esc(it.url)}" title="试听">▶</button>
                  <div class="sh-item-meta">
                    <span class="sh-item-title">${esc(it.parsed_title || it.title)}</span>
                    <span class="sh-item-sub">${esc(it.artist || it.uploader || it.platform || '')}${it.duration ? ` · ${fmtTime(it.duration)}` : ''}</span>
                  </div>
                  <button type="button" class="am-btn-red btn-xs" data-sh-wl-get="${esc(it.url)}">获取</button>
                  <button type="button" class="sh-item-act" data-sh-del-wl="${esc(it.url)}" title="移出待收录">×</button>
                </div>
              `
            )
            .join('')}</div>`
        : `<div class="sh-empty">待收录清单为空，搜索结果中点书签图标即可暂存</div>`;
    }

    const clearAct =
      pv.activeDrawerTab === 'search'
        ? 'clear_search'
        : pv.activeDrawerTab === 'preview'
          ? 'clear_preview'
          : 'clear_watchlist';

    box.innerHTML = `
      <div class="sh-head">
        <div class="sh-tabs">
          ${tabs
            .map(
              (tb) =>
                `<button type="button" class="sh-tab ${tb.id === pv.activeDrawerTab ? 'active' : ''}" data-sh-tab="${tb.id}">${tb.label}${tb.count ? ` <em>${tb.count}</em>` : ''}</button>`
            )
            .join('')}
        </div>
        <div class="sh-head-ops">
          <button type="button" class="smart-link-btn" data-sh-clear="${clearAct}">清空</button>
          <button type="button" class="smart-link-btn" id="btn-sh-collapse">收起</button>
        </div>
      </div>
      ${bodyHtml}
    `;
  }

  function openHistoryDrawer(tab = null) {
    if (tab) pv.activeDrawerTab = tab;
    pv.drawerOpen = true;
    renderHistoryDrawer();
  }

  function closeHistoryDrawer() {
    pv.drawerOpen = false;
    const box = $('smart-history-drawer');
    if (box) box.hidden = true;
  }

  function recordSearchQuery(q) {
    const clean = (q || '').trim();
    if (!clean || /^https?:\/\//i.test(clean)) return;
    mutateCollection('add_search', { query: clean });
  }

  function toggleWatchlistItem(item) {
    if (!item || !item.url) return false;
    if (isInWatchlist(item.url)) {
      mutateCollection('del_watchlist', { url: item.url });
      toast('已移出待收录清单');
      return false;
    }
    mutateCollection('add_watchlist', { item });
    toast('已加入待收录清单');
    return true;
  }

  function bindEvents() {
    syncCollectionsFromServer();

    const inp = $('smart-input');
    if (inp) {
      inp.addEventListener('focus', () => {
        if (
          pv.collections.search_history.length ||
          pv.collections.preview_history.length ||
          pv.collections.watchlist.length
        ) {
          openHistoryDrawer();
        }
      });
    }

    const toggleHistBtn = $('btn-smart-history-toggle');
    if (toggleHistBtn) {
      toggleHistBtn.addEventListener('click', () => {
        if (pv.drawerOpen) closeHistoryDrawer();
        else openHistoryDrawer(pv.collections.watchlist.length ? 'watchlist' : 'search');
      });
    }

    const drawer = $('smart-history-drawer');
    if (drawer) {
      drawer.addEventListener('click', (e) => {
        const tabBtn = e.target.closest('[data-sh-tab]');
        if (tabBtn) {
          pv.activeDrawerTab = tabBtn.dataset.shTab;
          renderHistoryDrawer();
          return;
        }
        if (e.target.id === 'btn-sh-collapse') {
          closeHistoryDrawer();
          return;
        }
        const clearBtn = e.target.closest('[data-sh-clear]');
        if (clearBtn) {
          mutateCollection(clearBtn.dataset.shClear);
          return;
        }
        const goQ = e.target.closest('[data-sh-query]');
        if (goQ && LM.ctx && LM.ctx.runSmartQuery) {
          closeHistoryDrawer();
          LM.ctx.runSmartQuery(goQ.dataset.shQuery);
          return;
        }
        const delQ = e.target.closest('[data-sh-del-q]');
        if (delQ) {
          mutateCollection('del_search', { query: delQ.dataset.shDelQ });
          return;
        }
        const delPv = e.target.closest('[data-sh-del-pv]');
        if (delPv) {
          mutateCollection('del_preview', { url: delPv.dataset.shDelPv });
          return;
        }
        const delWl = e.target.closest('[data-sh-del-wl]');
        if (delWl) {
          mutateCollection('del_watchlist', { url: delWl.dataset.shDelWl });
          return;
        }
        const playPv = e.target.closest('[data-sh-pv-url]');
        if (playPv) {
          const item = pv.collections.preview_history.find((x) => x.url === playPv.dataset.shPvUrl);
          if (item) startOrTogglePreview(item);
          return;
        }
        const playWl = e.target.closest('[data-sh-wl-pv]');
        if (playWl) {
          const item = pv.collections.watchlist.find((x) => x.url === playWl.dataset.shWlPv);
          if (item) startOrTogglePreview(item);
          return;
        }
        const getWl = e.target.closest('[data-sh-wl-get]');
        if (getWl && LM.ctx && LM.ctx.submitExtractTask) {
          const item = pv.collections.watchlist.find((x) => x.url === getWl.dataset.shWlGet);
          if (item) {
            LM.ctx.submitExtractTask(item.url, false, null, item.parsed_title || item.title, getWl, {
              title: item.title,
              uploader: item.uploader || item.artist || '',
            });
          }
        }
      });
    }

    // 监听搜索弹窗关闭，自动释放试听连接并恢复主播放器
    const modal = $('modal-extract');
    if (modal) {
      const obs = new MutationObserver(() => {
        if (modal.hidden && pv.activeUrl) {
          stopPreview(true);
        }
      });
      obs.observe(modal, { attributes: true, attributeFilter: ['hidden'] });
    }
  }

  LM.preview = {
    startOrToggle: startOrTogglePreview,
    stop: stopPreview,
    isActive: () => !!pv.activeUrl,
    getActiveUrl: () => pv.activeUrl,
    syncCardPlayIndicators,
    recordSearchQuery,
    toggleWatchlistItem,
    isInWatchlist,
    openHistoryDrawer,
    closeHistoryDrawer,
    bindEvents,
  };
})();
