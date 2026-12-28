(() => {
  'use strict';

  const LM = (window.LM = window.LM || {});
  const $ = (id) => document.getElementById(id);
  const t = (key, fallback, params) => (LM.t ? LM.t(key, fallback, params) : (fallback || key));

  function esc(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  const shareState = {
    lanShareUrls: [],
    selectedLanUrl: '',
    status: null,
  };

  function setQrDisplay(url) {
    shareState.selectedLanUrl = url || '';
    const urlEl = $('connect-lan-url');
    const qrImg = $('connect-qr-img');
    if (urlEl) urlEl.textContent = url || t('share.lanRevokedHint', '局域网分享已撤销，请点击下方重新开启');
    if (qrImg) {
      if (url) {
        qrImg.src = `/api/qr?text=${encodeURIComponent(url)}`;
        qrImg.style.opacity = '1';
      } else {
        qrImg.removeAttribute('src');
        qrImg.style.opacity = '0.18';
      }
    }
  }

  function renderShareUI(status) {
    if (!status) return;
    shareState.status = status;
    const enabled = Boolean(status.lan_enabled && status.lan_token);
    const urls = enabled ? (status.lan_share_urls || []) : [];
    shareState.lanShareUrls = urls;

    const badge = $('lan-share-status-badge');
    if (badge) {
      const ro = Boolean(status.share_readonly);
      badge.textContent = enabled
        ? (ro ? '● 局域网分享已开启（仅听歌只读保护）' : '● 局域网分享已开启（完整使用权限 · 请谨慎分享）')
        : t('share.lanRevoked', '○ 局域网分享已撤销（旧二维码已失效）');
      badge.style.color = enabled ? 'var(--success)' : 'var(--text-3)';
    }

    const tokEl = $('lan-token-text');
    if (tokEl) tokEl.textContent = enabled ? status.lan_token : '—';

    const ttlSel = $('lan-ttl-select');
    if (ttlSel && status.lan_ttl_hours !== undefined) {
      ttlSel.value = String(status.lan_ttl_hours);
    }

    const roChk = $('share-readonly-chk');
    if (roChk && status.share_readonly !== undefined) {
      roChk.checked = Boolean(status.share_readonly);
    }

    const dlChk = $('share-allow-download-chk');
    if (dlChk && status.allow_download !== undefined) {
      dlChk.checked = Boolean(status.allow_download);
    }

    const revBtn = $('btn-lan-revoke');
    const enableBtn = $('btn-lan-enable');
    if (revBtn) revBtn.hidden = !enabled;
    if (enableBtn) enableBtn.hidden = enabled;

    const sw = $('qr-ip-switcher');
    if (urls.length) {
      const chosen = urls.includes(shareState.selectedLanUrl) ? shareState.selectedLanUrl : urls[0];
      setQrDisplay(chosen);
      if (sw) {
        sw.innerHTML =
          urls.length > 1
            ? urls
                .map((u, idx) => {
                  const hostOnly = u.replace(/^https?:\/\//, '').split('/')[0];
                  return `<button class="qr-ip-chip ${u === chosen ? 'active' : ''}" data-qr-url="${esc(u)}">${esc(t('share.nic', '网卡'))} ${idx + 1}: ${esc(hostOnly)}</button>`;
                })
                .join('')
            : '';
      }
    } else {
      setQrDisplay('');
      if (sw) sw.innerHTML = '';
    }

    if (status.tunnel) {
      renderTunnelUI(status.tunnel);
    }
  }

  function renderTunnelUI(st) {
    if (!st) return;
    const qSel = $('wan-quality-select');
    if (qSel && st.wan_quality) qSel.value = st.wan_quality;

    const qLabels = {
      lossless: t('settings.qualityAuto', '最高无损直出'),
      mp3: t('settings.qualityMp3', '320k MP3'),
      smooth: t('settings.qualitySmooth', '流畅 192k'),
    };
    const descEl = $('wan-status-desc');
    if (descEl) {
      descEl.textContent = t('share.wanActiveDesc', '扫码即可安全进入访客只读空间（当前：{q} · 严禁删除或修改主机曲库）。', {
        q: qLabels[st.wan_quality] || qLabels.lossless,
      });
    }

    const on = Boolean(st.running && st.share_url);
    if ($('wan-off-box')) $('wan-off-box').hidden = on;
    if ($('wan-on-box')) $('wan-on-box').hidden = !on;
    if (on) {
      if ($('wan-share-url')) $('wan-share-url').textContent = st.share_url;
      if ($('wan-token-text')) $('wan-token-text').textContent = st.token || '—';
      if ($('wan-qr-img')) $('wan-qr-img').src = `/api/qr?text=${encodeURIComponent(st.share_url)}`;
    }
  }

  async function refreshShareStatus() {
    try {
      const res = await fetch('/api/share/status');
      if (!res.ok) return;
      const data = await res.json();
      renderShareUI(data);
    } catch {}
  }

  async function updateLanConfig(payload, successMsg) {
    try {
      const res = await fetch('/api/share/lan/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || t('common.opFailed', '操作失败'));
      renderShareUI(data);
      if (successMsg && LM.ctx) LM.ctx.toast(successMsg);
    } catch (e) {
      if (LM.ctx) LM.ctx.toast(e.message || t('common.opFailed', '操作失败'));
    }
  }

  function bindShareEvents() {
    const on = (id, ev, fn) => {
      const el = $(id);
      if (el) el.addEventListener(ev, fn);
    };

    on('btn-open-connect', 'click', async () => {
      if (LM.ctx && LM.ctx.showModal) LM.ctx.showModal('modal-connect');
      else if ($('modal-connect')) $('modal-connect').hidden = false;
      if (LM.ctx && LM.ctx.pushUiHistory) LM.ctx.pushUiHistory('modal');
      await refreshShareStatus();
    });

    on('connect-tabs', 'click', (e) => {
      const b = e.target.closest('[data-ctab]');
      if (!b) return;
      const tab = b.dataset.ctab;
      $('connect-tabs').querySelectorAll('.modal-tab').forEach((x) => x.classList.toggle('active', x.dataset.ctab === tab));
      if ($('ctab-lan')) $('ctab-lan').hidden = tab !== 'lan';
      if ($('ctab-wan')) $('ctab-wan').hidden = tab !== 'wan';
    });

    on('qr-ip-switcher', 'click', (e) => {
      const chip = e.target.closest('[data-qr-url]');
      if (!chip) return;
      $('qr-ip-switcher').querySelectorAll('.qr-ip-chip').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active');
      setQrDisplay(chip.dataset.qrUrl);
    });

    on('btn-copy-lan', 'click', async () => {
      const url = shareState.selectedLanUrl;
      if (!url) return LM.ctx && LM.ctx.toast(t('share.lanRevokedHint', '局域网分享已撤销'));
      try {
        await navigator.clipboard.writeText(url);
        LM.ctx && LM.ctx.toast(t('share.copiedLan', '已复制局域网访客分享链接'));
      } catch {
        LM.ctx && LM.ctx.toast(url);
      }
    });

    on('btn-lan-rotate', 'click', () =>
      updateLanConfig({ action: 'rotate_lan' }, t('share.lanRotated', '已刷新局域网分享口令，旧二维码已作废'))
    );
    on('btn-lan-revoke', 'click', () =>
      updateLanConfig({ action: 'revoke_lan' }, t('share.lanRevokedDone', '已撤销所有局域网分享链接'))
    );
    on('btn-lan-enable', 'click', () =>
      updateLanConfig({ lan_enabled: true }, t('share.lanEnabledDone', '已重新开启局域网扫码分享'))
    );
    on('lan-ttl-select', 'change', (e) =>
      updateLanConfig({ lan_ttl_hours: Number(e.target.value || 0) }, t('share.ttlSaved', '分享有效期已更新'))
    );
    on('share-readonly-chk', 'change', (e) =>
      updateLanConfig(
        { share_readonly: e.target.checked },
        e.target.checked
          ? '已开启仅听歌只读保护（访客不可删歌或改曲库）'
          : '已开放完整分享权限（请仅分享给可信任设备与亲友）'
      )
    );
    on('share-allow-download-chk', 'change', (e) =>
      updateLanConfig(
        { allow_download: e.target.checked },
        e.target.checked ? t('share.dlAllowed', '已允许访客下载授权音频') : t('share.dlBlocked', '已关闭访客下载权限')
      )
    );

    on('btn-tunnel-start', 'click', async () => {
      const btn = $('btn-tunnel-start');
      btn.disabled = true;
      const oldText = btn.textContent;
      btn.textContent = t('share.wanStarting', '正在建立加密公网隧道...');
      try {
        const res = await fetch('/api/tunnel/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        const data = await res.json();
        if (!res.ok || !data.ok) throw new Error(data.error || t('common.opFailed', '建立隧道失败'));
        renderTunnelUI(data);
        LM.ctx && LM.ctx.toast(t('share.wanStarted', '外网 HTTPS 扫码共享已开启'));
      } catch (e) {
        LM.ctx && LM.ctx.toast(e.message);
      } finally {
        btn.disabled = false;
        btn.textContent = oldText;
      }
    });

    on('btn-tunnel-stop', 'click', async () => {
      const data = await (await fetch('/api/tunnel/stop', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
      renderTunnelUI(data);
      LM.ctx && LM.ctx.toast(t('share.wanStopped', '已关闭外网共享并撤销链接'));
    });

    on('btn-tunnel-rotate', 'click', async () => {
      const data = await (await fetch('/api/tunnel/rotate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json();
      renderTunnelUI(data);
      LM.ctx && LM.ctx.toast(t('share.wanRotated', '外网邀请口令已更新，旧二维码已作废'));
    });

    on('btn-copy-wan', 'click', async () => {
      const txt = ($('wan-share-url') && $('wan-share-url').textContent) || '';
      try {
        await navigator.clipboard.writeText(txt);
        LM.ctx && LM.ctx.toast(t('share.copiedWan', '已复制外网分享链接'));
      } catch {
        LM.ctx && LM.ctx.toast(txt);
      }
    });

    on('wan-quality-select', 'change', async (e) => {
      await updateLanConfig({ wan_quality: e.target.value }, t('share.wanQualitySaved', '外网默认推送音质已保存'));
    });
  }

  LM.share = {
    renderShareUI,
    renderTunnelUI,
    refreshShareStatus,
    bindEvents: bindShareEvents,
  };
})();
