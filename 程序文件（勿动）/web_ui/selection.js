(() => {
  'use strict';

  const LM = (window.LM = window.LM || {});

  const selState = {
    active: false,
    ids: new Set(),
    anchorId: '',
    scopeKey: '',
    pickerTrackIds: [],
    deletePreview: null,
    deleteMode: 'recycle',
    deleteTrackIds: [],
    activeBatchTaskId: '',
    batchPollTimer: null,
    suppressClickUntil: 0,
  };

  const $ = (id) => document.getElementById(id);
  const t = (key, fallback, params) => (LM.t ? LM.t(key, fallback, params) : formatFallback(fallback || key, params));

  function formatFallback(str, params) {
    if (!params) return String(str || '');
    return String(str || '').replace(/\{(\w+)\}/g, (_, k) => (params[k] !== undefined ? params[k] : ''));
  }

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

  function isEditableTarget(el) {
    if (!el) return false;
    const tag = (el.tagName || '').toUpperCase();
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
  }

  // 返回当前可多选的歌曲数组（严格限定在当前可见视图与筛选范围内）
  function getActiveScopeTracks() {
    const ctx = LM.ctx;
    if (!ctx) return [];
    const st = ctx.state;
    if (st.showcaseRecord && !$('vinyl-showcase').hidden) {
      return st.showcaseRecord.tracks || [];
    }
    if (st.search.trim()) return st.currentList || [];
    if (['songs', 'favorites', 'hires', 'archive', 'folder', 'usb', 'playlist'].includes(st.view)) {
      return st.currentList || [];
    }
    return [];
  }

  function getScopeKey() {
    const ctx = LM.ctx;
    if (!ctx) return '';
    const st = ctx.state;
    if (st.showcaseRecord && !$('vinyl-showcase').hidden) {
      return `showcase:${st.showcaseRecord.key}`;
    }
    return `${st.view}:${st.viewParam}:q=${st.search.trim().toLowerCase()}`;
  }

  function isSelectionSupported() {
    const ctx = LM.ctx;
    if (!ctx || ctx.state.guestMode) return false;
    return getActiveScopeTracks().length > 0;
  }

  function pruneHiddenSelections(notify = false) {
    const scopeTracks = getActiveScopeTracks();
    const visibleIds = new Set(scopeTracks.map((x) => x.id));
    let removed = 0;
    for (const id of Array.from(selState.ids)) {
      if (!visibleIds.has(id)) {
        selState.ids.delete(id);
        removed++;
      }
    }
    if (selState.anchorId && !visibleIds.has(selState.anchorId)) {
      selState.anchorId = '';
    }
    if (removed > 0 && notify && LM.ctx) {
      LM.ctx.toast(t('sel.pruned', '已自动清除不在当前视图内的 {n} 首隐藏选中项', { n: removed }));
    }
  }

  function onScopeChanged(clearAll = false) {
    const nextKey = getScopeKey();
    if (!selState.active) {
      selState.scopeKey = nextKey;
      updateSelectTriggerVisibility();
      return;
    }
    if (clearAll || (selState.scopeKey && selState.scopeKey !== nextKey)) {
      const prevCount = selState.ids.size;
      pruneHiddenSelections(false);
      if (prevCount > 0 && selState.ids.size === 0) {
        exitSelectionMode(true);
        if (LM.ctx) LM.ctx.toast(t('sel.scopeCleared', '视图或筛选范围已切换，已重置多选状态'));
      } else if (prevCount !== selState.ids.size && LM.ctx) {
        LM.ctx.toast(t('sel.scopePruned', '筛选范围变化，已仅保留当前可见的 {n} 首已选歌曲', { n: selState.ids.size }));
      }
    }
    selState.scopeKey = nextKey;
    syncSelectionUI();
  }

  function enterSelectionMode(initialTrackId = '') {
    if (!LM.ctx || LM.ctx.state.guestMode) return;
    const scopeTracks = getActiveScopeTracks();
    if (!scopeTracks.length) return;
    const wasActive = selState.active;
    selState.active = true;
    selState.scopeKey = getScopeKey();
    if (initialTrackId && scopeTracks.some((x) => x.id === initialTrackId)) {
      selState.ids.add(initialTrackId);
      selState.anchorId = initialTrackId;
    }
    document.body.classList.add('selection-mode');
    if (!wasActive && LM.ctx.pushUiHistory) {
      LM.ctx.pushUiHistory('selection');
    }
    syncSelectionUI();
  }

  function exitSelectionMode(silent = false) {
    if (!selState.active && !selState.ids.size) return;
    selState.active = false;
    selState.ids.clear();
    selState.anchorId = '';
    document.body.classList.remove('selection-mode');
    syncSelectionUI();
    if (!silent && LM.ctx && LM.ctx.popUiHistoryTag) {
      LM.ctx.popUiHistoryTag('selection');
    }
  }

  function toggleTrackSelection(trackId, opts = {}) {
    if (!trackId) return;
    const scopeTracks = getActiveScopeTracks();
    const validIds = new Set(scopeTracks.map((x) => x.id));
    if (!validIds.has(trackId)) return;

    if (!selState.active) {
      enterSelectionMode(trackId);
      return;
    }

    if (opts.shiftKey && selState.anchorId && validIds.has(selState.anchorId)) {
      const idxA = scopeTracks.findIndex((x) => x.id === selState.anchorId);
      const idxB = scopeTracks.findIndex((x) => x.id === trackId);
      if (idxA >= 0 && idxB >= 0) {
        const [start, end] = idxA <= idxB ? [idxA, idxB] : [idxB, idxA];
        for (let i = start; i <= end; i++) {
          selState.ids.add(scopeTracks[i].id);
        }
        syncSelectionUI();
        return;
      }
    }

    if (selState.ids.has(trackId)) {
      selState.ids.delete(trackId);
    } else {
      selState.ids.add(trackId);
    }
    selState.anchorId = trackId;
    syncSelectionUI();
  }

  function selectAllCurrentScope() {
    if (!LM.ctx || LM.ctx.state.guestMode) return;
    const scopeTracks = getActiveScopeTracks();
    if (!scopeTracks.length) return;
    if (!selState.active) enterSelectionMode();
    selState.ids.clear();
    for (const tr of scopeTracks) selState.ids.add(tr.id);
    selState.anchorId = scopeTracks[scopeTracks.length - 1].id;
    syncSelectionUI();
  }

  function clearSelection() {
    selState.ids.clear();
    selState.anchorId = '';
    syncSelectionUI();
  }

  function getSelectedTracks() {
    const scopeTracks = getActiveScopeTracks();
    const idMap = new Map(scopeTracks.map((x) => [x.id, x]));
    const out = [];
    for (const id of selState.ids) {
      const tr = idMap.get(id);
      if (tr) out.push(tr);
    }
    return out;
  }

  function updateSelectTriggerVisibility() {
    const supported = isSelectionSupported();
    const btnMain = $('btn-select-mode');
    if (btnMain) {
      const inShowcase = LM.ctx && LM.ctx.state.showcaseRecord && !$('vinyl-showcase').hidden;
      btnMain.hidden = !supported || !!inShowcase;
      btnMain.classList.toggle('active', selState.active);
      btnMain.textContent = selState.active ? t('sel.done', '完成选择') : t('sel.select', '选择');
    }
    const btnSc = $('btn-showcase-select');
    if (btnSc) {
      const hasSc = LM.ctx && !LM.ctx.state.guestMode && LM.ctx.state.showcaseRecord && (LM.ctx.state.showcaseRecord.tracks || []).length > 0;
      btnSc.hidden = !hasSc;
      btnSc.classList.toggle('active', selState.active);
      btnSc.textContent = selState.active ? t('sel.done', '完成选择') : t('sel.select', '选择');
    }
  }

  // 轻量同步选中态 DOM，不重建列表！
  function syncSelectionDOM() {
    const rows = document.querySelectorAll('[data-track-id]');
    rows.forEach((el) => {
      const tid = el.dataset.trackId;
      const checked = selState.active && selState.ids.has(tid);
      el.classList.toggle('is-selected', checked);
      if (selState.active) {
        el.setAttribute('aria-selected', checked ? 'true' : 'false');
      } else {
        el.removeAttribute('aria-selected');
      }
    });
  }

  function syncSelectionUI() {
    pruneHiddenSelections(false);
    const scopeTracks = getActiveScopeTracks();
    const total = scopeTracks.length;
    const count = selState.ids.size;
    const active = selState.active && total > 0 && LM.ctx && !LM.ctx.state.guestMode;
    if (selState.active && !active) {
      selState.active = false;
      document.body.classList.remove('selection-mode');
    }

    updateSelectTriggerVisibility();
    syncSelectionDOM();

    const banner = $('selection-banner');
    const inShowcase = LM.ctx && LM.ctx.state.showcaseRecord && !$('vinyl-showcase').hidden;
    const scBanner = $('showcase-selection-banner');

    if (banner) banner.hidden = !active || !!inShowcase;
    if (scBanner) scBanner.hidden = !active || !inShowcase;

    const summaryText = t('sel.countSummary', '已选择 {count} / 共 {total} 首', { count, total });
    if ($('sel-count-text')) $('sel-count-text').textContent = summaryText;
    if ($('sc-sel-count-text')) $('sc-sel-count-text').textContent = summaryText;

    const allSelected = total > 0 && count === total;
    ['btn-sel-all', 'btn-sc-sel-all'].forEach((id) => {
      const b = $(id);
      if (b) b.hidden = allSelected;
    });
    ['btn-sel-none', 'btn-sc-sel-none'].forEach((id) => {
      const b = $(id);
      if (b) b.hidden = !allSelected && count === 0;
    });

    const barWrap = $('batch-bar-wrap');
    if (barWrap) barWrap.hidden = !active;
    if ($('batch-count-badge')) {
      $('batch-count-badge').textContent = t('sel.selectedShort', '已选 {count} 首', { count });
    }

    // 根据上下文和选中数动态启用/禁用批量操作按钮
    const selectedTracks = getSelectedTracks();
    const empty = count === 0;
    const isPlaylistView = LM.ctx && LM.ctx.state.view === 'playlist' && !inShowcase;
    const hasDrives = LM.ctx && (LM.ctx.state.drives || []).length > 0;
    const hasNonUsb = selectedTracks.some((x) => x.source_type !== 'usb');
    const allFaved = !empty && selectedTracks.every((x) => x.favorite);
    const anyFaved = selectedTracks.some((x) => x.favorite);

    const setBtn = (id, { disabled = false, hidden = false } = {}) => {
      const b = $(id);
      if (!b) return;
      b.disabled = disabled;
      b.hidden = hidden;
    };

    setBtn('batch-btn-play-next', { disabled: empty });
    setBtn('batch-btn-enqueue', { disabled: empty });
    setBtn('batch-btn-fav', { disabled: empty, hidden: allFaved });
    setBtn('batch-btn-unfav', { disabled: empty || !anyFaved, hidden: !anyFaved });
    setBtn('batch-btn-add-pl', { disabled: empty });
    setBtn('batch-btn-new-pl', { disabled: empty });
    setBtn('batch-btn-enrich', { disabled: empty });
    setBtn('batch-btn-usb-export', { disabled: empty || !hasNonUsb, hidden: !hasDrives });
    setBtn('batch-btn-rm-pl', { disabled: empty, hidden: !isPlaylistView });
    setBtn('batch-btn-exclude', { disabled: empty });
    setBtn('batch-btn-delete', { disabled: empty });
  }

  // ---------- 手机/平板/电脑 长按 400ms 多选检测（零误触、防滚动/多指/独立按钮冲突） ----------
  function attachLongPressContainer(container) {
    if (!container || container.dataset.lpBound === '1') return;
    container.dataset.lpBound = '1';

    const activePointers = new Set();
    let timer = null;
    let startX = 0;
    let startY = 0;
    let startScrollTop = 0;
    let pointerId = null;
    let targetEl = null;

    const cancel = () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      pointerId = null;
      targetEl = null;
    };

    container.addEventListener(
      'pointerdown',
      (e) => {
        activePointers.add(e.pointerId);
        // 多指触摸立即取消长按
        if (activePointers.size > 1) {
          cancel();
          return;
        }
        if (e.button !== 0) return;
        if (!LM.ctx || LM.ctx.state.guestMode) return;
        // 独立按钮（收藏/更多/封面播放）不触发整行长按多选
        if (e.target.closest('button, a, input, select, [data-act], [data-sc-fav], [data-sc-more]')) return;
        const item = e.target.closest('[data-track-id]');
        if (!item) return;

        startX = e.clientX;
        startY = e.clientY;
        const scrollHost = $('am-main');
        startScrollTop = scrollHost ? scrollHost.scrollTop : 0;
        pointerId = e.pointerId;
        targetEl = item;

        clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          if (!targetEl) return;
          const tid = targetEl.dataset.trackId;
          if (!tid) return;
          selState.suppressClickUntil = Date.now() + 450;
          if (navigator.vibrate) {
            try { navigator.vibrate(18); } catch {}
          }
          if (!selState.active) {
            enterSelectionMode(tid);
          } else {
            toggleTrackSelection(tid);
          }
          targetEl = null;
        }, 400);
      },
      { passive: true }
    );

    container.addEventListener(
      'pointermove',
      (e) => {
        if (!timer || e.pointerId !== pointerId) return;
        const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
        const scrollHost = $('am-main');
        const scrolled = scrollHost ? Math.abs(scrollHost.scrollTop - startScrollTop) : 0;
        if (dist > 10 || scrolled > 6) cancel();
      },
      { passive: true }
    );

    const onEnd = (e) => {
      activePointers.delete(e.pointerId);
      if (e.pointerId === pointerId) cancel();
    };
    container.addEventListener('pointerup', onEnd, { passive: true });
    container.addEventListener('pointercancel', onEnd, { passive: true });
    container.addEventListener('touchcancel', cancel, { passive: true });
    container.addEventListener(
      'scroll',
      () => cancel(),
      { passive: true, capture: true }
    );
    // 长按刚触发或处于多选模式时抑制手机浏览器原生菜单
    container.addEventListener('contextmenu', (e) => {
      const item = e.target.closest('[data-track-id]');
      if (!item) return;
      if (Date.now() < selState.suppressClickUntil) {
        e.preventDefault();
        return;
      }
      // 桌面右键：打开优化后的歌曲更多菜单（支持一键进入多选）
      if (e.pointerType !== 'touch' && window.innerWidth > 760) {
        e.preventDefault();
        const tid = item.dataset.trackId;
        if (tid && LM.ctx && LM.ctx.openContextMenu) {
          LM.ctx.openContextMenu(tid, item, { x: e.clientX, y: e.clientY });
        }
      } else if (selState.active) {
        e.preventDefault();
      }
    });
  }

  // 供 app.js 点击歌曲行/卡片前调用：返回 true 表示事件已被多选拦截
  function handleItemClick(trackId, event) {
    if (Date.now() < selState.suppressClickUntil) {
      return true;
    }
    if (!LM.ctx || LM.ctx.state.guestMode) return false;
    // 电脑端 Ctrl / Command + 点击 或 Shift + 点击直接进入/操作多选
    if (event && (event.ctrlKey || event.metaKey || event.shiftKey)) {
      event.preventDefault();
      if (!selState.active) {
        enterSelectionMode(trackId);
      } else {
        toggleTrackSelection(trackId, { shiftKey: event.shiftKey });
      }
      return true;
    }
    if (selState.active) {
      toggleTrackSelection(trackId, { shiftKey: !!(event && event.shiftKey) });
      return true;
    }
    return false;
  }

  // ---------- 批量任务进度监控 ----------
  function showBatchProgress({ title, sub, processed = 0, total = 1, taskId = '', canCancel = true }) {
    const box = $('batch-progress-toast');
    if (!box) return;
    box.hidden = false;
    $('bp-title').textContent = title;
    $('bp-sub').textContent = sub || '';
    const ratio = total > 0 ? Math.min(1, processed / total) : 0;
    $('bp-fill').style.transform = `scaleX(${ratio.toFixed(4)})`;
    const cancelBtn = $('btn-bp-cancel');
    if (cancelBtn) {
      cancelBtn.hidden = !canCancel || !taskId;
      cancelBtn.disabled = false;
    }
    selState.activeBatchTaskId = taskId;
  }

  function hideBatchProgress() {
    clearInterval(selState.batchPollTimer);
    selState.batchPollTimer = null;
    selState.activeBatchTaskId = '';
    const box = $('batch-progress-toast');
    if (box) box.hidden = true;
  }

  function pollBatchTask(taskId, label, onDone) {
    clearInterval(selState.batchPollTimer);
    selState.activeBatchTaskId = taskId;
    selState.batchPollTimer = setInterval(async () => {
      try {
        const data = await (await fetch(`/api/batch-tasks/${taskId}`)).json();
        const task = data.task;
        if (!task) {
          hideBatchProgress();
          return;
        }
        showBatchProgress({
          title: `${label} (${task.processed}/${task.total})`,
          sub: task.current_item || (task.status === 'running' ? t('batch.processing', '正在处理...') : ''),
          processed: task.processed,
          total: task.total,
          taskId,
          canCancel: task.status === 'running',
        });
        if (task.status !== 'running') {
          clearInterval(selState.batchPollTimer);
          selState.batchPollTimer = null;
          setTimeout(hideBatchProgress, 1800);
          if (onDone) onDone(task);
        }
      } catch {
        hideBatchProgress();
      }
    }, 650);
  }

  // ---------- 独立歌单二级选择弹窗（支持 18+ 歌单搜索与新建） ----------
  function openPlaylistPicker(trackIds) {
    const ids = Array.from(new Set((trackIds || []).filter(Boolean)));
    if (!ids.length || !LM.ctx) return;
    selState.pickerTrackIds = ids;
    const modal = $('modal-playlist-picker');
    const searchEl = $('pl-picker-search');
    if (searchEl) searchEl.value = '';
    $('pl-picker-subtitle').textContent = t('pl.pickerSub', '将已选的 {n} 首歌曲添加到播放列表', { n: ids.length });
    renderPlaylistPickerList('');
    if (LM.ctx.showModal) LM.ctx.showModal(modal);
    else modal.hidden = false;
    if (LM.ctx.pushUiHistory) LM.ctx.pushUiHistory('modal');
    if (searchEl) setTimeout(() => searchEl.focus(), 40);
  }

  function renderPlaylistPickerList(keyword = '') {
    const listEl = $('pl-picker-list');
    if (!listEl || !LM.ctx) return;
    const q = keyword.trim().toLowerCase();
    const pls = (LM.ctx.state.playlists || []).filter((p) => !q || (p.name || '').toLowerCase().includes(q));
    if (!pls.length) {
      listEl.innerHTML = `<div class="modal-desc" style="text-align:center;padding:16px 0;">${q ? t('pl.noMatch', '没有匹配的播放列表') : t('pl.empty', '暂无播放列表，可点上方按钮新建')}</div>`;
      return;
    }
    listEl.innerHTML = pls
      .map(
        (pl) => `
          <button class="pl-picker-item" data-pick-pl="${esc(pl.id)}">
            <span class="pl-picker-name">${esc(pl.name)}</span>
            <span class="pl-picker-meta">${(pl.track_ids || []).length} ${t('common.songsUnit', '首')}</span>
          </button>
        `
      )
      .join('');
  }

  async function addTracksToPlaylist(pid, trackIds) {
    const res = await fetch(`/api/playlists/${pid}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'add_batch', track_ids: trackIds }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || t('common.opFailed', '操作失败'));
    await LM.ctx.loadLibrary(false, true);
    const pl = (LM.ctx.state.playlists || []).find((x) => x.id === pid);
    const name = pl ? pl.name : '';
    const msg =
      data.skipped > 0
        ? t('batch.addPlPartial', '已添加 {added} 首至「{name}」，跳过 {skipped} 首重复歌曲', {
            added: data.added,
            name,
            skipped: data.skipped,
          })
        : t('batch.addPlDone', '已添加 {added} 首至「{name}」', { added: data.added, name });
    LM.ctx.toast(msg);
  }

  async function createPlaylistWithTracks(trackIds) {
    if (!LM.ctx || !trackIds.length) return;
    const name = await LM.ctx.openGlassDialog({
      title: t('pl.newAndAdd', '新建歌单并添加选中歌曲'),
      desc: t('pl.newAndAddDesc', '将把当前选中的 {n} 首歌曲直接加入新歌单', { n: trackIds.length }),
      inputMode: true,
      placeholder: t('pl.namePlaceholder', '输入歌单名称，例如：深夜无损循环'),
      confirmText: t('pl.createAndAdd', '创建并添加'),
    });
    if (!name) return;
    const res = await fetch('/api/playlists', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, track_ids: trackIds }),
    });
    const data = await res.json();
    if (!res.ok) return LM.ctx.toast(data.error || t('common.opFailed', '创建失败'));
    await LM.ctx.loadLibrary(false, true);
    LM.ctx.toast(t('batch.newPlDone', '已创建歌单「{name}」并加入 {n} 首歌曲', { name, n: trackIds.length }));
  }

  // ---------- 安全删除预检与确认弹窗（支持单曲与批量，严格区分回收站与永久删除） ----------
  async function openSafeDeleteModal(trackIds) {
    if (!LM.ctx || LM.ctx.state.guestMode) return;
    const ids = Array.from(new Set((trackIds || []).filter(Boolean)));
    if (!ids.length) return;

    try {
      const res = await fetch('/api/tracks/delete/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ track_ids: ids }),
      });
      const preview = await res.json();
      if (!res.ok || !preview.ok) {
        LM.ctx.toast(preview.error || t('del.previewFailed', '无法读取文件删除信息'));
        return;
      }

      selState.deletePreview = preview;
      selState.deleteTrackIds = preview.items.map((x) => x.id);
      selState.deleteMode = preview.can_recycle_all ? 'recycle' : 'permanent';

      const modal = $('modal-delete');
      const curTrack = LM.ctx.state.currentTrack;
      const includesPlaying = !!(curTrack && selState.deleteTrackIds.includes(curTrack.id));
      const scopeTracks = getActiveScopeTracks();
      const isSelectAll = scopeTracks.length > 1 && preview.count >= scopeTracks.length;
      const needsExtraConfirm = selState.deleteMode === 'permanent' && (isSelectAll || preview.count >= 5 || preview.has_usb);

      const srcParts = [];
      if (preview.source_counts.archive) srcParts.push(`${t('src.archive', '我的音乐库')} ${preview.source_counts.archive}`);
      if (preview.source_counts.folder) srcParts.push(`${t('src.folder', '电脑目录')} ${preview.source_counts.folder}`);
      if (preview.source_counts.usb) srcParts.push(`${t('src.usb', '外接 U 盘')} ${preview.source_counts.usb}`);

      $('del-stat-count').textContent = `${preview.count} ${t('common.songsUnit', '首')}`;
      $('del-stat-size').textContent = fmtBytes(preview.total_bytes);
      $('del-stat-source').textContent = srcParts.join(' · ') || '—';
      $('del-stat-recovery').textContent = preview.can_recycle_all
        ? t('del.recoverable', '可从系统回收站恢复')
        : t('del.irrecoverable', '不可恢复（含不支持回收站设备）');

      const alerts = [];
      if (preview.can_recycle_all) {
        alerts.push(`<div class="delete-alert safe">${t('del.recycleHint', '将优先移入系统回收站，误删后可在系统回收站中找回。仅移除对应音频与自身缓存，绝不误删同目录其他文件。')}</div>`);
      } else {
        alerts.push(`<div class="delete-alert danger"><strong>${t('del.noRecycleWarnTitle', '警告：无法移入回收站（永久删除不可恢复）')}</strong><br/>${t('del.noRecycleWarnDesc', '选中项中包含 {n} 首不支持系统回收站的文件（如外接 U 盘或当前系统环境）。系统不会静默降级删除，仅在你明确确认后执行永久删除。', { n: preview.non_recyclable_count })}</div>`);
      }
      if (preview.has_usb) {
        alerts.push(`<div class="delete-alert warn">${t('del.usbWarn', '涉及外接 U 盘 / 移动设备文件：请保持设备连接稳定，删除后无法撤销。')}</div>`);
      }
      if (includesPlaying) {
        alerts.push(`<div class="delete-alert warn">${t('del.playingWarn', '包含当前正在播放的歌曲《{title}》：删除前将先安全停止播放以释放文件占用；若删除失败会自动恢复队列。', { title: curTrack.title })}</div>`);
      }
      if (isSelectAll) {
        alerts.push(`<div class="delete-alert danger">${t('del.allWarn', '你正在删除当前视图的全部 {n} 首歌曲，请务必核对文件清单！', { n: preview.count })}</div>`);
      }
      $('delete-alerts-box').innerHTML = alerts.join('');

      $('delete-file-list').innerHTML = preview.items
        .map(
          (it) => `
            <div class="delete-file-row">
              <div class="delete-file-title">${esc(it.title)} <span style="font-weight:500;color:var(--text-3);">(${fmtBytes(it.size_bytes)} · ${esc(it.source_label)}${it.recyclable ? '' : ' · 不可回收'})</span></div>
              <div class="delete-file-path">${esc(it.file_path)}</div>
            </div>
          `
        )
        .join('');

      const confirmWrap = $('delete-extra-confirm-wrap');
      const confirmChk = $('delete-extra-confirm-chk');
      const confirmBtn = $('btn-confirm-delete');

      // 非回收站 / 永久删除 / 全选删除时强制二次勾选确认
      const requireCheck = !preview.can_recycle_all || isSelectAll || needsExtraConfirm;
      if (confirmWrap && confirmChk) {
        confirmWrap.hidden = !requireCheck;
        confirmChk.checked = false;
        $('delete-extra-confirm-text').textContent = !preview.can_recycle_all
          ? t('del.confirmPermText', '我已知晓上述文件无法移入回收站，确认永久删除本地文件（不可恢复）')
          : t('del.confirmAllText', '我已核对清单，确认将当前视图全部 {n} 首歌曲移入系统回收站', { n: preview.count });
      }
      if (confirmBtn) {
        confirmBtn.disabled = requireCheck;
        confirmBtn.textContent = preview.can_recycle_all
          ? t('del.btnRecycle', '移入回收站 ({n})', { n: preview.count })
          : t('del.btnPermanent', '确认永久删除 ({n})', { n: preview.count });
      }

      if (LM.ctx.showModal) LM.ctx.showModal(modal);
      else modal.hidden = false;
      if (LM.ctx.pushUiHistory) LM.ctx.pushUiHistory('modal');
    } catch {
      LM.ctx.toast(t('del.previewFailed', '无法读取文件删除信息'));
    }
  }

  async function executeSafeDelete() {
    if (!LM.ctx || !selState.deletePreview || !selState.deleteTrackIds.length) return;
    const btn = $('btn-confirm-delete');
    const preview = selState.deletePreview;
    const ids = selState.deleteTrackIds.slice();
    const mode = selState.deleteMode;
    const st = LM.ctx.state;
    const audio = LM.ctx.audio;

    // 快照当前播放状态与队列：若删除失败，完整恢复，绝不提前永久移除！
    const prevQueue = st.queue.slice();
    const prevQueueIdx = st.queueIdx;
    const prevTrack = st.currentTrack;
    const prevTime = audio.currentTime || 0;
    const prevPaused = audio.paused;
    const includesPlaying = !!(prevTrack && ids.includes(prevTrack.id));

    btn.disabled = true;
    btn.textContent = t('del.deleting', '正在删除...');

    if (includesPlaying) {
      // 释放 Windows 音频文件占用句柄
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }

    try {
      const res = await fetch('/api/tracks/delete/batch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          track_ids: ids,
          mode,
          confirm_permanent: mode === 'permanent',
        }),
      });
      const data = await res.json();
      const deletedSet = new Set(data.deleted_ids || []);

      if (deletedSet.size > 0) {
        // 仅从队列中移除实际已成功删除的歌曲，保留删除失败项
        st.queue = prevQueue.filter((x) => !deletedSet.has(x.id));
        if (includesPlaying && deletedSet.has(prevTrack.id)) {
          if (st.queue.length > 0) {
            const nextIdx = Math.min(Math.max(0, prevQueueIdx), st.queue.length - 1);
            st.queueIdx = nextIdx;
            const nextTrack = st.queue[nextIdx];
            st.currentTrack = nextTrack;
            if (!prevPaused) {
              // 平滑切换到队列下一首继续播放
              LM.ctx.playTrack(nextTrack);
            } else {
              audio.src = nextTrack.is_local_blob
                ? nextTrack.blob_url
                : `/api/stream/${nextTrack.id}?format=${encodeURIComponent(st.streamQuality)}`;
              LM.ctx.syncNowPlayingUI(nextTrack);
              LM.ctx.loadLyrics(nextTrack, false);
            }
          } else {
            st.currentTrack = null;
            st.queueIdx = -1;
            LM.ctx.resetPlayerToIdle();
          }
        } else if (prevTrack) {
          st.queueIdx = st.queue.findIndex((x) => x.id === prevTrack.id);
        }
        for (const did of deletedSet) selState.ids.delete(did);
        if (selState.ids.size === 0 && selState.active) exitSelectionMode(true);
      } else if (includesPlaying && prevTrack) {
        // 全部失败：恢复原播放源与队列，绝不丢失队列！
        st.queue = prevQueue;
        st.queueIdx = prevQueueIdx;
        st.currentTrack = prevTrack;
        audio.src = prevTrack.is_local_blob
          ? prevTrack.blob_url
          : `/api/stream/${prevTrack.id}?format=${encodeURIComponent(st.streamQuality)}`;
        audio.addEventListener(
          'loadedmetadata',
          () => {
            if (prevTime > 0 && isFinite(audio.duration)) audio.currentTime = Math.min(prevTime, audio.duration - 0.5);
            if (!prevPaused) LM.ctx.smoothPlay().catch(() => {});
          },
          { once: true }
        );
      }

      if (LM.ctx.hideModal) LM.ctx.hideModal('modal-delete');
      else $('modal-delete').hidden = true;
      selState.deletePreview = null;
      selState.deleteTrackIds = [];

      await LM.ctx.loadLibrary(true, true);
      LM.ctx.renderQueuePanel();
      syncSelectionUI();

      if (data.ok) {
        LM.ctx.toast(
          mode === 'recycle'
            ? t('del.doneRecycle', '已将 {n} 首歌曲移入系统回收站', { n: data.deleted_count })
            : t('del.donePerm', '已永久删除 {n} 首本地歌曲文件', { n: data.deleted_count })
        );
      } else if (data.partial) {
        const firstErr = (data.failed && data.failed[0] && data.failed[0].error) || '';
        LM.ctx.toast(
          t('del.donePartial', '已删除 {ok} 首，{fail} 首失败（{reason}）', {
            ok: data.deleted_count,
            fail: data.failed_count,
            reason: firstErr,
          })
        );
      } else {
        const firstErr = (data.failed && data.failed[0] && data.failed[0].error) || data.error || t('del.failed', '删除失败');
        LM.ctx.toast(firstErr);
      }
    } catch (e) {
      // 网络异常恢复原队列
      st.queue = prevQueue;
      st.queueIdx = prevQueueIdx;
      LM.ctx.toast(e.message || t('del.failed', '删除失败'));
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- 从曲库移除（保留本地文件 + 持久化排除）与恢复 ----------
  async function excludeTracksFromLibrary(trackIds) {
    if (!LM.ctx || !trackIds.length) return;
    const ok = await LM.ctx.openGlassDialog({
      title: t('excl.confirmTitle', '从曲库移除（保留本地文件）'),
      desc: t('excl.confirmDesc', '将把选中的 {n} 首歌曲从 LiquidMusic 曲库中隐藏，硬盘原始文件完好保留，后续自动扫描也不会再次加入。你随时可在「管理音乐文件夹 / 设置中心」中恢复入库。', { n: trackIds.length }),
      confirmText: t('excl.confirmBtn', '从曲库移除'),
    });
    if (!ok) return;
    try {
      const res = await fetch('/api/tracks/exclude', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ track_ids: trackIds }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('common.opFailed', '移除失败'));
      const removedSet = new Set(data.excluded_ids || []);
      LM.ctx.state.queue = LM.ctx.state.queue.filter((x) => !removedSet.has(x.id));
      for (const id of removedSet) selState.ids.delete(id);
      if (selState.ids.size === 0 && selState.active) exitSelectionMode(true);
      await LM.ctx.loadLibrary(true, true);
      LM.ctx.renderQueuePanel();
      LM.ctx.toast(t('excl.done', '已从曲库移除 {n} 首歌曲（原文件已保留）', { n: data.excluded }));
    } catch (e) {
      LM.ctx.toast(e.message || t('common.opFailed', '操作失败'));
    }
  }

  async function renderExcludedTracksInto(container) {
    if (!container) return;
    container.innerHTML = `<div class="modal-desc">${t('common.loading', '正在加载...')}</div>`;
    try {
      const data = await (await fetch('/api/tracks/excluded')).json();
      const items = data.excluded_tracks || [];
      if (!items.length) {
        container.innerHTML = `<div class="modal-desc">${t('excl.empty', '暂无已从曲库移除的歌曲。')}</div>`;
        return;
      }
      container.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
          <span class="modal-desc" style="margin:0;">${t('excl.count', '共 {n} 首已移除歌曲（原文件未被删除）', { n: items.length })}</span>
          <button class="am-btn-tint btn-xs" data-restore-all-excluded="1">${t('excl.restoreAll', '全部恢复入库')}</button>
        </div>
        ${items
          .map(
            (it) => `
              <div class="folder-row">
                <div style="min-width:0;flex:1;">
                  <strong>${esc(it.title || it.id)}</strong>
                  <div class="folder-row-path">${esc(it.artist || '')}${it.path ? ` · ${esc(it.path)}` : ''}${it.exists ? '' : ` · (${t('excl.fileMissing', '原文件已不存在')})`}</div>
                </div>
                <button class="am-btn-glass btn-xs" data-restore-excluded="${esc(it.id)}">${t('excl.restoreOne', '恢复入库')}</button>
              </div>
            `
          )
          .join('')}
      `;
    } catch {
      container.innerHTML = `<div class="modal-desc">${t('common.loadFailed', '加载失败')}</div>`;
    }
  }

  async function restoreExcludedTracks(trackIds, all = false) {
    const res = await fetch('/api/tracks/restore', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(all ? { all: true } : { track_ids: trackIds }),
    });
    const data = await res.json();
    if (!res.ok) return LM.ctx && LM.ctx.toast(data.error || t('common.opFailed', '恢复失败'));
    if (LM.ctx) {
      await LM.ctx.loadLibrary(true, true);
      LM.ctx.toast(t('excl.restored', '已恢复 {n} 首歌曲回到曲库', { n: data.restored }));
    }
  }

  // ---------- 绑定多选与批量操作事件 ----------
  function bindSelectionEvents() {
    const on = (id, ev, fn) => {
      const el = $(id);
      if (el) el.addEventListener(ev, fn);
    };

    attachLongPressContainer($('content-area'));
    attachLongPressContainer($('showcase-track-list'));

    on('btn-select-mode', 'click', () => (selState.active ? exitSelectionMode() : enterSelectionMode()));
    on('btn-showcase-select', 'click', () => (selState.active ? exitSelectionMode() : enterSelectionMode()));

    ['btn-sel-all', 'btn-sc-sel-all'].forEach((id) => on(id, 'click', selectAllCurrentScope));
    ['btn-sel-none', 'btn-sc-sel-none'].forEach((id) => on(id, 'click', clearSelection));
    ['btn-sel-cancel', 'btn-sc-sel-cancel'].forEach((id) => on(id, 'click', () => exitSelectionMode()));

    // 批量下一首播放（保持所选顺序）
    on('batch-btn-play-next', 'click', () => {
      const tracks = getSelectedTracks();
      if (!tracks.length || !LM.ctx) return;
      const st = LM.ctx.state;
      if (!st.queue.length) {
        LM.ctx.startPlaybackFromList(tracks, 0);
      } else {
        st.queue.splice(st.queueIdx + 1, 0, ...tracks);
        LM.ctx.renderQueuePanel();
      }
      LM.ctx.toast(t('batch.playNextDone', '已将 {n} 首歌曲插入下一首播放', { n: tracks.length }));
    });

    // 批量加入待播清单末尾（避免队列重复相邻）
    on('batch-btn-enqueue', 'click', () => {
      const tracks = getSelectedTracks();
      if (!tracks.length || !LM.ctx) return;
      const st = LM.ctx.state;
      if (!st.queue.length) {
        LM.ctx.startPlaybackFromList(tracks, 0);
      } else {
        st.queue.push(...tracks);
        LM.ctx.renderQueuePanel();
      }
      LM.ctx.toast(t('batch.enqueueDone', '已将 {n} 首歌曲加入待播清单', { n: tracks.length }));
    });

    // 批量收藏 / 批量取消收藏
    const runBatchFav = async (favVal) => {
      const ids = Array.from(selState.ids);
      if (!ids.length || !LM.ctx) return;
      try {
        const res = await fetch('/api/tracks/favorite/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ track_ids: ids, favorite: favVal }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || t('common.opFailed', '操作失败'));
        const idSet = new Set(ids);
        for (const tr of LM.ctx.state.allTracks) {
          if (idSet.has(tr.id)) tr.favorite = favVal;
        }
        if (LM.ctx.state.currentTrack && idSet.has(LM.ctx.state.currentTrack.id)) {
          LM.ctx.state.currentTrack.favorite = favVal;
          LM.ctx.syncNowPlayingUI(LM.ctx.state.currentTrack);
        }
        LM.ctx.renderSidebarDynamic();
        LM.ctx.syncTrackFavoriteDOM(idSet, favVal);
        syncSelectionUI();
        LM.ctx.toast(
          favVal
            ? t('batch.favDone', '已收藏 {changed} 首歌曲（{skipped} 首已在收藏中）', { changed: data.changed, skipped: data.skipped })
            : t('batch.unfavDone', '已取消收藏 {changed} 首歌曲', { changed: data.changed })
        );
      } catch (e) {
        LM.ctx.toast(e.message || t('common.opFailed', '操作失败'));
      }
    };
    on('batch-btn-fav', 'click', () => runBatchFav(true));
    on('batch-btn-unfav', 'click', () => runBatchFav(false));

    // 批量添加到现有歌单 / 新建歌单并添加
    on('batch-btn-add-pl', 'click', () => openPlaylistPicker(Array.from(selState.ids)));
    on('batch-btn-new-pl', 'click', () => createPlaylistWithTracks(Array.from(selState.ids)));

    // 批量从当前歌单移除
    on('batch-btn-rm-pl', 'click', async () => {
      const ids = Array.from(selState.ids);
      if (!ids.length || !LM.ctx || LM.ctx.state.view !== 'playlist') return;
      const pid = LM.ctx.state.viewParam;
      const res = await fetch(`/api/playlists/${pid}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'remove_batch', track_ids: ids }),
      });
      const data = await res.json();
      if (!res.ok) return LM.ctx.toast(data.error || t('common.opFailed', '移除失败'));
      exitSelectionMode(true);
      await LM.ctx.loadLibrary(false, true);
      LM.ctx.toast(t('batch.rmPlDone', '已从当前歌单移除 {n} 首歌曲（曲库与本地文件已保留）', { n: data.removed }));
    });

    // 批量导出至 U 盘
    on('batch-btn-usb-export', 'click', () => {
      const tracks = getSelectedTracks().filter((x) => x.source_type !== 'usb');
      if (!tracks.length || !LM.ctx) return;
      LM.ctx.openUsbExportModal(
        tracks.map((x) => x.id),
        t('batch.usbExportDesc', '将选中的 {n} 首歌曲批量写入 U 盘 Music 文件夹', { n: tracks.length })
      );
    });

    // 批量补全封面与歌词（有限并发后台任务 + 进度条 + 取消）
    on('batch-btn-enrich', 'click', async () => {
      const ids = Array.from(selState.ids);
      if (!ids.length || !LM.ctx) return;
      try {
        const res = await fetch('/api/tracks/enrich/batch', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ track_ids: ids }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || t('common.opFailed', '启动补全任务失败'));
        showBatchProgress({
          title: t('batch.enrichTitle', '正在批量补全封面与歌词'),
          sub: `0 / ${ids.length}`,
          processed: 0,
          total: ids.length,
          taskId: data.task.id,
        });
        pollBatchTask(data.task.id, t('batch.enrichTitle', '正在批量补全封面与歌词'), async (task) => {
          LM.ctx.state.coverBust = Date.now();
          await LM.ctx.loadLibrary(true, true);
          const extra = task.extra || {};
          if (task.status === 'cancelled') {
            LM.ctx.toast(t('batch.enrichCancelled', '已取消补全：已完成 {done} 首（封面 {cov} · 歌词 {lrc}）', { done: task.processed, cov: extra.covers_found || 0, lrc: extra.lyrics_found || 0 }));
          } else {
            LM.ctx.toast(t('batch.enrichDone', '补全完成：新增封面 {cov} 张 · 精准歌词 {lrc} 首（失败 {fail}）', { cov: extra.covers_found || 0, lrc: extra.lyrics_found || 0, fail: task.failed || 0 }));
          }
        });
      } catch (e) {
        LM.ctx.toast(e.message || t('common.opFailed', '补全失败'));
      }
    });

    // 批量从曲库移除（保留本地文件）
    on('batch-btn-exclude', 'click', () => excludeTracksFromLibrary(Array.from(selState.ids)));

    // 批量删除本地文件
    on('batch-btn-delete', 'click', () => openSafeDeleteModal(Array.from(selState.ids)));

    // 批处理取消按钮
    on('btn-bp-cancel', 'click', async () => {
      if (!selState.activeBatchTaskId) return;
      const btn = $('btn-bp-cancel');
      btn.disabled = true;
      await fetch(`/api/batch-tasks/${selState.activeBatchTaskId}/cancel`, { method: 'POST', body: '{}' }).catch(() => {});
      LM.ctx && LM.ctx.toast(t('batch.cancelling', '正在安全取消当前批处理任务...'));
    });

    // 歌单二级选择弹窗事件
    on('pl-picker-search', 'input', (e) => renderPlaylistPickerList(e.target.value));
    on('btn-pl-picker-new', 'click', async () => {
      $('modal-playlist-picker').hidden = true;
      await createPlaylistWithTracks(selState.pickerTrackIds);
    });
    on('pl-picker-list', 'click', async (e) => {
      const btn = e.target.closest('[data-pick-pl]');
      if (!btn) return;
      const pid = btn.dataset.pickPl;
      $('modal-playlist-picker').hidden = true;
      try {
        await addTracksToPlaylist(pid, selState.pickerTrackIds);
      } catch (err) {
        LM.ctx && LM.ctx.toast(err.message);
      }
    });

    // 安全删除弹窗二次确认勾选 & 提交
    on('delete-extra-confirm-chk', 'change', (e) => {
      const confirmBtn = $('btn-confirm-delete');
      if (confirmBtn) confirmBtn.disabled = !e.target.checked;
    });
    on('btn-confirm-delete', 'click', executeSafeDelete);

    // 电脑端键盘快捷键：Ctrl/Cmd+A 全选当前视图（保留输入框原生快捷键）
    document.addEventListener('keydown', (e) => {
      if (isEditableTarget(document.activeElement)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        if (!isSelectionSupported()) return;
        // 弹窗打开时不拦截全选
        if (Array.from(document.querySelectorAll('.am-modal-bg')).some((m) => !m.hidden)) return;
        if (!$('immersive-overlay').hidden) return;
        e.preventDefault();
        selectAllCurrentScope();
      }
    });
  }

  LM.selection = {
    state: selState,
    enter: enterSelectionMode,
    exit: exitSelectionMode,
    toggle: toggleTrackSelection,
    selectAll: selectAllCurrentScope,
    clear: clearSelection,
    onScopeChanged,
    syncUI: syncSelectionUI,
    syncDOM: syncSelectionDOM,
    handleItemClick,
    openPlaylistPicker,
    createPlaylistWithTracks,
    openSafeDeleteModal,
    excludeTracksFromLibrary,
    renderExcludedTracksInto,
    restoreExcludedTracks,
    showBatchProgress,
    pollBatchTask,
    hideBatchProgress,
    bindEvents: bindSelectionEvents,
  };
})();
