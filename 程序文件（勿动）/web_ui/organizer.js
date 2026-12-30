(() => {
  'use strict';

  const LM = (window.LM = window.LM || {});
  const $ = (id) => document.getElementById(id);

  const ISSUE_LABELS = {
    bad_title: '歌名含平台杂质/空括号',
    dirty_title: '歌名含杂质/空括号',
    bad_artist: '上传者被误标为歌手',
    uploader_as_artist: '上传者被误标为歌手',
    video_thumbnail_cover: '视频缩略图充当封面',
    missing_cover: '缺少正式专辑封面',
    missing_or_bad_lyrics: '缺失或未验证歌词',
  };

  const COVER_SRC_LABELS = {
    user_manual: '用户手动指定',
    embedded_verified: '原始内嵌封面',
    authorized_release: '授权专辑封面',
    local_verified: '本地对应封面',
    brand_default: 'LiquidMusic 默认封面',
  };

  const CONF_LABELS = {
    high: '高可信度',
    medium: '中等可信度（请核对候选）',
    low: '低可信度（待确认）',
    none: '未匹配（保持待确认）',
  };

  const orgState = {
    jobId: null,
    pollTimer: null,
    lastJob: null,
    fpcalcAvailable: false,
    selectedMap: new Map(), // track_id -> boolean
    candidateChoice: new Map(), // track_id -> candidate index (-1 = 保留清洗结果)
    applying: false,
  };

  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function toast(msg) {
    if (LM.ctx && LM.ctx.toast) LM.ctx.toast(msg);
  }

  function stopPolling() {
    if (orgState.pollTimer) {
      clearTimeout(orgState.pollTimer);
      orgState.pollTimer = null;
    }
  }

  function fallbackDefaultCover(trackId) {
    if (LM.ctx && LM.ctx.resolveDefaultCoverUrl) {
      return LM.ctx.resolveDefaultCoverUrl({ id: trackId });
    }
    return '/covers/liquid.webp?v=310';
  }

  function isOpen() {
    const m = $('modal-organizer');
    return !!(m && !m.hidden);
  }

  function openOrganizer(autoStart = false) {
    if (LM.ctx && LM.ctx.state && LM.ctx.state.guestMode) {
      toast('访客模式仅可浏览，不能整理主机音乐库');
      return;
    }
    if (LM.ctx && LM.ctx.state) {
      orgState.fpcalcAvailable = !!LM.ctx.state.fpcalcAvailable;
    }
    const m = $('modal-organizer');
    if (!m) return;
    if (LM.ctx && LM.ctx.showModal) LM.ctx.showModal(m);
    else m.hidden = false;
    if (LM.ctx && LM.ctx.pushUiHistory) LM.ctx.pushUiHistory('modal');
    renderOrganizer();
    if (autoStart && (!orgState.lastJob || ['done', 'cancelled', 'error'].includes(orgState.lastJob.status))) {
      startScan([]);
    }
  }

  function closeOrganizer() {
    const m = $('modal-organizer');
    if (!m || m.hidden) return;
    if (LM.ctx && LM.ctx.hideModal) LM.ctx.hideModal(m);
    else m.hidden = true;
    if (LM.ctx && LM.ctx.popUiHistoryTag) LM.ctx.popUiHistoryTag('modal');
  }

  async function startScan(trackIds = []) {
    stopPolling();
    orgState.selectedMap.clear();
    orgState.candidateChoice.clear();
    try {
      const res = await fetch('/api/organizer/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ track_ids: trackIds || [], enable_network: true }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok || !data.job) {
        toast(data.error || '启动音乐整理扫描失败');
        return;
      }
      orgState.fpcalcAvailable = !!data.fpcalc_available;
      orgState.jobId = data.job.id;
      orgState.lastJob = data.job;
      renderOrganizer();
      pollStatus();
    } catch {
      toast('无法连接本地服务，请稍后重试');
    }
  }

  async function pollStatus() {
    if (!orgState.jobId) return;
    try {
      const res = await fetch(`/api/organizer/status/${encodeURIComponent(orgState.jobId)}`);
      if (!res.ok) return;
      const data = await res.json();
      const job = data.job || data;
      orgState.lastJob = job;
      (job.items || []).forEach((it) => {
        if (!orgState.selectedMap.has(it.track_id)) {
          orgState.selectedMap.set(it.track_id, !!it.selected && !it.user_locked);
        }
        if (!orgState.candidateChoice.has(it.track_id)) {
          orgState.candidateChoice.set(it.track_id, it.confidence === 'high' && (it.candidates || []).length ? 0 : -1);
        }
      });
      renderOrganizer();
      if (job.status === 'running' || job.status === 'paused') {
        orgState.pollTimer = setTimeout(pollStatus, 650);
      }
    } catch {
      orgState.pollTimer = setTimeout(pollStatus, 1500);
    }
  }

  async function sendControl(action) {
    if (!orgState.jobId) return;
    try {
      const res = await fetch(`/api/organizer/control/${encodeURIComponent(orgState.jobId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action }),
      });
      const data = await res.json();
      if (data && data.job) {
        orgState.lastJob = data.job;
        renderOrganizer();
      }
      if (action === 'resume') pollStatus();
    } catch {}
  }

  function itemHasChanges(it) {
    if (!it || !it.before || !it.after) return false;
    return !!(
      (it.issues && it.issues.length) ||
      it.after.title !== it.before.title ||
      it.after.artist !== it.before.artist ||
      it.after.cover_source !== it.before.cover_source ||
      it.after.cover_url
    );
  }

  async function applySelectedChanges() {
    if (!orgState.lastJob || orgState.applying) return;
    const writeChk = $('org-write-files-chk');
    const writeToFiles = !!(writeChk && writeChk.checked);
    const items = orgState.lastJob.items || [];
    const entries = [];

    items.forEach((it) => {
      if (!orgState.selectedMap.get(it.track_id)) return;
      if (it.user_locked) return;
      const entry = {
        track_id: it.track_id,
        title: it.after.title,
        artist: it.after.artist,
        album: it.after.album,
        cover_source: it.after.cover_source || 'brand_default',
        cover_url: it.after.cover_url || '',
        clear_bad_lyrics: !!it.after.clear_bad_lyrics,
        version_tag: it.version_tag || '',
        is_variant: !!it.is_variant,
        mb_recording_id: it.mb_recording_id || '',
        mb_release_id: it.mb_release_id || '',
        acoustid_id: it.acoustid_id || '',
        fingerprint_hash: it.fingerprint_hash || '',
        confidence: it.confidence || 'low',
        raw_title: (it.raw_source && it.raw_source.raw_title) || '',
        raw_artist: (it.raw_source && it.raw_source.raw_artist) || '',
        raw_uploader: (it.raw_source && it.raw_source.raw_uploader) || '',
      };

      const cidx = Number(orgState.candidateChoice.get(it.track_id));
      if (cidx >= 0 && it.candidates && it.candidates[cidx]) {
        const cand = it.candidates[cidx];
        entry.title = cand.title || entry.title;
        entry.artist = cand.artist || entry.artist;
        entry.album = cand.album || entry.album;
        entry.mb_recording_id = cand.mb_recording_id || entry.mb_recording_id;
        entry.mb_release_id = cand.mb_release_id || entry.mb_release_id;
        if (cand.cover_url) {
          entry.cover_url = cand.cover_url;
          entry.cover_source = 'authorized_release';
        }
      }
      entries.push(entry);
    });

    if (!entries.length) {
      toast('请先勾选至少一首需要应用的歌曲');
      return;
    }

    if (writeToFiles && LM.ctx && LM.ctx.openGlassDialog) {
      const ok = await LM.ctx.openGlassDialog({
        title: '确认写入原始音频文件',
        desc: `您已勾选将信息写入硬盘上的 ${entries.length} 个原始音频文件标签（未勾选时仅修改软件数据库与缓存）。是否确认授权写入？`,
        confirmText: '确认授权写入',
        danger: true,
      });
      if (!ok) return;
    }

    orgState.applying = true;
    renderOrganizer();
    try {
      const res = await fetch('/api/organizer/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          entries,
          write_to_files: writeToFiles,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        toast(data.error || '应用修复失败');
      } else {
        const failedLen = (data.failed || []).length;
        const msg = failedLen
          ? `已整理 ${data.applied} 首歌曲（${failedLen} 首失败），支持随时撤销`
          : `已整理 ${data.applied} 首歌曲${data.written_files ? `，写回 ${data.written_files} 个原音频` : ''}（已保存撤销快照）`;
        toast(msg);
        if (orgState.lastJob) orgState.lastJob.has_undo = true;
        if (LM.ctx) {
          LM.ctx.state.coverBust = Date.now();
          LM.ctx.state.lastDockCoverKey = '';
          await LM.ctx.loadLibrary(true, true);
          if (LM.ctx.state.currentTrack) {
            const updated = LM.ctx.state.allTracks.find((x) => x.id === LM.ctx.state.currentTrack.id);
            if (updated) {
              LM.ctx.state.currentTrack = updated;
              LM.ctx.syncNowPlayingUI(updated);
            }
          }
        }
      }
    } catch {
      toast('应用整理结果时发生网络错误');
    } finally {
      orgState.applying = false;
      renderOrganizer();
    }
  }

  async function undoLastOrganize() {
    try {
      const res = await fetch('/api/organizer/undo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) {
        toast(data.error || '暂无可撤销的整理记录');
        return;
      }
      toast(`已撤销上次整理，恢复 ${data.restored} 首歌曲记录`);
      if (orgState.lastJob) orgState.lastJob.has_undo = false;
      if (LM.ctx) {
        LM.ctx.state.coverBust = Date.now();
        LM.ctx.state.lastDockCoverKey = '';
        await LM.ctx.loadLibrary(true, true);
      }
      renderOrganizer();
    } catch {
      toast('撤销整理失败');
    }
  }

  function renderOrganizer() {
    const body = $('organizer-body');
    if (!body) return;
    const job = orgState.lastJob;

    if (!job) {
      body.innerHTML = `
        <div class="org-diag-bar">
          <div>
            <strong>一键整理音乐信息</strong>
            <div style="margin-top:4px;font-size:12px;color:var(--text-3);line-height:1.5;">
              自动扫描曲库中的视频标题杂质、上传者误标歌手、视频缩略图封面、缺失专辑封面、未验证歌词与重复歌曲候选项。先展示修复前后对比，由您核对确认后再应用；默认仅更新软件数据库与缓存，不会擅自改写原始音频文件。
            </div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="am-btn-glass btn-xs" id="org-btn-undo-init">撤销上次整理</button>
            <button type="button" class="am-btn-red btn-xs" id="org-btn-start">开始扫描曲库</button>
          </div>
        </div>
      `;
      return;
    }

    const total = Math.max(0, Number(job.total || 0));
    const processed = Math.max(0, Number(job.processed || 0));
    const pct = total > 0 ? Math.min(100, Math.round((processed / total) * 100)) : 0;
    const isRunning = job.status === 'running';
    const isPaused = job.status === 'paused';
    const isDone = job.status === 'done' || job.status === 'cancelled' || job.status === 'error';
    const stats = job.stats || {};
    const items = job.items || [];
    const failedIds = job.failed_ids || [];

    const actionableItems = items.filter((it) => itemHasChanges(it) || (it.duplicate_of && it.duplicate_of.length) || it.error);
    const dupItems = items.filter((it) => it.duplicate_of && it.duplicate_of.length);
    const selectedCount = actionableItems.filter((it) => !it.user_locked && orgState.selectedMap.get(it.track_id)).length;

    const statusText = isRunning
      ? `正在识别 (${processed} / ${total})：${job.current_item || ''}`
      : isPaused
        ? `已暂停 (${processed} / ${total})`
        : job.status === 'cancelled'
          ? `已取消扫描 (${processed} / ${total})`
          : job.status === 'error'
            ? `扫描出错：${job.error || '未知错误'}`
            : `扫描完成 (${processed} / ${total})`;

    const fpStatus = orgState.fpcalcAvailable
      ? 'Chromaprint (fpcalc) 音频指纹已就绪'
      : '未检测到 fpcalc（当前采用规则清洗 + MusicBrainz 多维度交叉验证；将 fpcalc.exe 放入程序 bin 目录即可启用音频指纹）';

    body.innerHTML = `
      <div class="org-diag-bar">
        <span>${esc(fpStatus)}</span>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          ${failedIds.length && isDone ? `<button type="button" class="am-btn-glass btn-xs" id="org-btn-retry-failed">重试失败项 (${failedIds.length})</button>` : ''}
          ${isDone ? `<button type="button" class="am-btn-glass btn-xs" id="org-btn-rescan">重新扫描</button>` : ''}
          <button type="button" class="am-btn-glass btn-xs" id="org-btn-undo">撤销上次整理</button>
        </div>
      </div>

      <div class="org-progress-box">
        <div class="org-progress-head">
          <span>${esc(statusText)}</span>
          <span>${pct}%</span>
        </div>
        <div class="org-progress-track"><div class="org-progress-fill" style="width:${pct}%"></div></div>
        ${isRunning || isPaused ? `
          <div class="org-progress-actions">
            <span style="font-size:12px;color:var(--text-3);">遵循 MusicBrainz 官方限流，扫描期间可随时暂停、取消或正常听歌</span>
            <div style="display:flex;gap:8px;">
              ${isRunning
                ? `<button type="button" class="am-btn-glass btn-xs" id="org-btn-pause">暂停</button>`
                : `<button type="button" class="am-btn-tint btn-xs" id="org-btn-resume">继续</button>`}
              <button type="button" class="am-btn-danger btn-xs" id="org-btn-cancel">取消</button>
            </div>
          </div>
        ` : ''}
      </div>

      <div class="org-summary-chips">
        <span class="org-chip">错误歌名 <strong>${stats.bad_title || 0}</strong></span>
        <span class="org-chip">错误歌手 <strong>${stats.bad_artist || 0}</strong></span>
        <span class="org-chip ${(stats.video_thumbnail_cover || 0) > 0 ? 'warn' : ''}">视频缩略图封面 <strong>${stats.video_thumbnail_cover || 0}</strong></span>
        <span class="org-chip">缺失专辑封面 <strong>${stats.missing_cover || 0}</strong></span>
        <span class="org-chip">未验证/缺失歌词 <strong>${stats.missing_or_bad_lyrics || 0}</strong></span>
        <span class="org-chip ${(stats.duplicates || 0) > 0 ? 'warn' : ''}">疑似重复曲目 <strong>${stats.duplicates || 0}</strong></span>
      </div>

      ${dupItems.length ? `
        <div class="org-dups-box">
          <strong>检出 ${dupItems.length} 首疑似重复曲目（仅提醒核对，不会自动删除）：</strong>
          <div style="margin-top:5px;display:flex;flex-direction:column;gap:3px;">
            ${dupItems.slice(0, 8).map((d) => `<div>• ${esc(d.before.title)}（${esc(d.before.artist || '未知歌手')}）</div>`).join('')}
          </div>
        </div>
      ` : ''}

      <div class="org-list">
        ${!actionableItems.length && isDone
          ? `<div class="org-diag-bar" style="justify-content:center;padding:22px;">当前曲库元数据与封面均符合规范，无需批量修复。</div>`
          : actionableItems.map((it) => {
              const checked = !it.user_locked && !!orgState.selectedMap.get(it.track_id);
              const confCls = it.confidence === 'high' ? 'high' : it.confidence === 'medium' ? 'medium' : 'low';
              const issueTags = (it.issues || []).map((k) => `<span class="org-badge">${esc(ISSUE_LABELS[k] || k)}</span>`).join('');
              const beforeCover = it.before && it.before.has_cover
                ? `/api/cover/${encodeURIComponent(it.track_id)}?v=${LM.ctx ? LM.ctx.state.coverBust : 1}`
                : fallbackDefaultCover(it.track_id);
              const chosenIdx = Number(orgState.candidateChoice.get(it.track_id));
              const cands = (it.candidates || []).slice(0, 3);
              const pickedCand = chosenIdx >= 0 && cands[chosenIdx] ? cands[chosenIdx] : null;
              const previewTitle = (pickedCand && pickedCand.title) || (it.after && it.after.title) || it.before.title;
              const previewArtist = (pickedCand && pickedCand.artist) || (it.after && it.after.artist) || '';
              const previewAlbum = (pickedCand && pickedCand.album) || (it.after && it.after.album) || '';
              const previewCoverUrl = (pickedCand && pickedCand.cover_url) || (it.after && it.after.cover_url) || '';
              const previewCoverSrc = previewCoverUrl
                ? 'authorized_release'
                : ((it.after && it.after.cover_source) || 'brand_default');
              const afterCover = previewCoverUrl
                ? previewCoverUrl
                : (previewCoverSrc === 'brand_default' ? fallbackDefaultCover(it.track_id) : beforeCover);
              const diagLine = (it.diagnostics || []).slice(0, 3).join(' · ');

              return `
                <div class="org-item" data-org-tid="${esc(it.track_id)}">
                  <div class="org-item-head">
                    <label class="org-item-check">
                      <input type="checkbox" class="org-row-chk" data-org-chk="${esc(it.track_id)}" ${checked ? 'checked' : ''} ${it.user_locked ? 'disabled' : ''} />
                      <span>${esc(it.before.title)}</span>
                    </label>
                    <div class="org-badges">
                      <span class="org-badge ${confCls}">${esc(CONF_LABELS[it.confidence] || it.confidence)}</span>
                      ${it.version_tag ? `<span class="org-badge">${esc(it.version_tag)}</span>` : ''}
                      ${it.user_locked ? '<span class="org-badge">已手动锁定</span>' : ''}
                      ${issueTags}
                    </div>
                  </div>
                  <div class="org-diff-grid">
                    <div class="org-side">
                      <div class="org-thumb"><img src="${esc(beforeCover)}" alt="" /></div>
                      <div class="org-side-meta">
                        <div class="org-side-label">修复前</div>
                        <div class="org-side-title">${esc(it.before.title)}</div>
                        <div class="org-side-sub">${esc(it.before.artist || '未知歌手')} · ${esc(COVER_SRC_LABELS[it.before.cover_source] || it.before.cover_source || '默认封面')}</div>
                      </div>
                    </div>
                    <div class="org-diff-arrow">→</div>
                    <div class="org-side">
                      <div class="org-thumb"><img src="${esc(afterCover)}" alt="" /></div>
                      <div class="org-side-meta">
                        <div class="org-side-label">修复后建议</div>
                        <div class="org-side-title">${esc(previewTitle)}</div>
                        <div class="org-side-sub">${esc(previewArtist || '待确认歌手')}${previewAlbum ? ` · ${esc(previewAlbum)}` : ''} · ${esc(COVER_SRC_LABELS[previewCoverSrc] || previewCoverSrc)}</div>
                      </div>
                    </div>
                  </div>
                  ${cands.length && !it.user_locked ? `
                    <div class="org-candidates">
                      <div style="font-size:11.5px;color:var(--text-3);">候选项（最多 3 个，可点选切换）：</div>
                      <label class="org-cand-opt">
                        <input type="radio" name="org-cand-${esc(it.track_id)}" value="-1" data-org-cand="${esc(it.track_id)}" ${chosenIdx < 0 ? 'checked' : ''} />
                        <span>仅应用规则清洗结果：<strong>${esc(it.after.title)}</strong> — ${esc(it.after.artist || '待确认歌手')}</span>
                      </label>
                      ${cands.map((c, idx) => `
                        <label class="org-cand-opt">
                          <input type="radio" name="org-cand-${esc(it.track_id)}" value="${idx}" data-org-cand="${esc(it.track_id)}" ${chosenIdx === idx ? 'checked' : ''} />
                          <span><strong>${esc(c.title)}</strong> — ${esc(c.artist || '未知歌手')}${c.album ? `（${esc(c.album)}）` : ''} · 匹配分 ${c.score || 0}</span>
                        </label>
                      `).join('')}
                    </div>
                  ` : ''}
                  ${diagLine ? `<div style="font-size:11.5px;color:var(--text-3);">诊断：${esc(diagLine)}</div>` : ''}
                </div>
              `;
            }).join('')}
      </div>

      ${actionableItems.length ? `
        <div class="org-foot">
          <div style="display:flex;flex-direction:column;gap:6px;">
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="am-btn-glass btn-xs" id="org-btn-sel-high">仅选高可信度</button>
              <button type="button" class="am-btn-glass btn-xs" id="org-btn-sel-all">全选可修复项</button>
              <button type="button" class="am-btn-glass btn-xs" id="org-btn-sel-none">取消全选</button>
            </div>
            <label class="org-write-auth">
              <input type="checkbox" id="org-write-files-chk" />
              <span>同时写入原始音频文件标签（需您单独授权，默认仅更新软件数据库与缓存）</span>
            </label>
          </div>
          <button type="button" class="am-btn-red" id="org-btn-apply" ${selectedCount === 0 || orgState.applying ? 'disabled' : ''}>
            ${orgState.applying ? '正在应用...' : `应用已选修复 (${selectedCount})`}
          </button>
        </div>
      ` : ''}
    `;
  }

  function bindEvents() {
    const body = $('organizer-body');
    if (body) {
      body.addEventListener('click', (e) => {
        const id = e.target && e.target.id;
        if (id === 'org-btn-start' || id === 'org-btn-rescan') {
          startScan([]);
        } else if (id === 'org-btn-retry-failed' && orgState.lastJob) {
          startScan(orgState.lastJob.failed_ids || []);
        } else if (id === 'org-btn-pause') {
          sendControl('pause');
        } else if (id === 'org-btn-resume') {
          sendControl('resume');
        } else if (id === 'org-btn-cancel') {
          sendControl('cancel');
        } else if (id === 'org-btn-apply') {
          applySelectedChanges();
        } else if (id === 'org-btn-undo' || id === 'org-btn-undo-init') {
          undoLastOrganize();
        } else if (id === 'org-btn-sel-high' && orgState.lastJob) {
          (orgState.lastJob.items || []).forEach((it) => {
            orgState.selectedMap.set(it.track_id, !it.user_locked && itemHasChanges(it) && it.confidence === 'high');
          });
          renderOrganizer();
        } else if (id === 'org-btn-sel-all' && orgState.lastJob) {
          (orgState.lastJob.items || []).forEach((it) => {
            if (!it.user_locked && itemHasChanges(it)) orgState.selectedMap.set(it.track_id, true);
          });
          renderOrganizer();
        } else if (id === 'org-btn-sel-none' && orgState.lastJob) {
          (orgState.lastJob.items || []).forEach((it) => orgState.selectedMap.set(it.track_id, false));
          renderOrganizer();
        }
      });

      body.addEventListener('change', (e) => {
        const chk = e.target.closest('[data-org-chk]');
        if (chk) {
          orgState.selectedMap.set(chk.dataset.orgChk, !!chk.checked);
          renderOrganizer();
          return;
        }
        const rad = e.target.closest('[data-org-cand]');
        if (rad) {
          orgState.candidateChoice.set(rad.dataset.orgCand, Number(rad.value));
          orgState.selectedMap.set(rad.dataset.orgCand, true);
          renderOrganizer();
        }
      });
    }

    const topBtn = $('btn-open-organizer');
    if (topBtn) topBtn.addEventListener('click', () => openOrganizer(false));
    const galBtn = $('btn-gallery-organizer');
    if (galBtn) galBtn.addEventListener('click', () => openOrganizer(false));
  }

  LM.organizer = {
    open: openOrganizer,
    close: closeOrganizer,
    isOpen,
    startScan,
    undoLastOrganize,
    bindEvents,
  };
})();
