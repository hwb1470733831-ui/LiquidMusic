(() => {
  'use strict';

  const LM = (window.LM = window.LM || {});
  const SUPPORTED = ['zh-CN', 'en', 'ja', 'zh-TW'];

  function detectSystemLang() {
    const langs = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || 'zh-CN']);
    for (const raw of langs) {
      const l = String(raw || '').toLowerCase();
      if (l.startsWith('ja')) return 'ja';
      if (l.startsWith('en')) return 'en';
      if (l.includes('tw') || l.includes('hk') || l.includes('mo') || l.includes('hant')) return 'zh-TW';
      if (l.startsWith('zh')) return 'zh-CN';
    }
    return 'zh-CN';
  }

  function resolveLang(pref) {
    if (!pref || pref === 'system') return detectSystemLang();
    return SUPPORTED.includes(pref) ? pref : 'zh-CN';
  }

  const i18nState = {
    pref: localStorage.getItem('am_lang') || 'system',
    lang: resolveLang(localStorage.getItem('am_lang') || 'system'),
  };

  function interpolate(str, params) {
    if (!params) return str;
    return String(str).replace(/\{(\w+)\}/g, (_, k) => (params[k] !== undefined ? String(params[k]) : ''));
  }

  function t(key, fallback = '', params = null) {
    const locales = window.LM_LOCALES || {};
    const pack = locales[i18nState.lang] || locales['zh-CN'] || {};
    const base = locales['zh-CN'] || {};
    const raw = pack[key] !== undefined ? pack[key] : (base[key] !== undefined ? base[key] : (fallback || key));
    return interpolate(raw, params);
  }

  function tp(keyOne, keyOther, count, params = {}) {
    const k = Number(count) === 1 ? keyOne : keyOther;
    return t(k, '', { ...params, n: count });
  }

  function formatStandbyDate(date) {
    try {
      const loc = i18nState.lang === 'en' ? 'en-US' : i18nState.lang;
      return new Intl.DateTimeFormat(loc, { month: 'long', day: 'numeric', weekday: 'long' }).format(date);
    } catch {
      return `${date.getMonth() + 1}/${date.getDate()}`;
    }
  }

  function formatDateTime(isoOrTs) {
    try {
      const d = typeof isoOrTs === 'number' ? new Date(isoOrTs * 1000) : new Date(isoOrTs);
      if (isNaN(d.getTime())) return String(isoOrTs || '');
      const loc = i18nState.lang === 'en' ? 'en-US' : i18nState.lang;
      return new Intl.DateTimeFormat(loc, { dateStyle: 'medium', timeStyle: 'short' }).format(d);
    } catch {
      return String(isoOrTs || '');
    }
  }

  function translateApiError(data, fallbackKey = 'common.opFailed') {
    if (data && data.error_code) {
      const key = `err.${data.error_code}`;
      const translated = t(key, '', data.error_params || null);
      if (translated && translated !== key) return translated;
    }
    if (data && data.error && i18nState.lang.startsWith('zh')) {
      return String(data.error);
    }
    return t(fallbackKey, 'Operation failed');
  }

  // 全站 DOM 国际化刷新（运行时秒切，不刷新页面、不中断音频、绝不修改真实曲目元数据）
  function applyDOM() {
    document.documentElement.lang = i18nState.lang;
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key) el.textContent = t(key, el.textContent);
    });
    document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
      const key = el.getAttribute('data-i18n-placeholder');
      if (key) el.setAttribute('placeholder', t(key, el.getAttribute('placeholder') || ''));
    });
    document.querySelectorAll('[data-i18n-title]').forEach((el) => {
      const key = el.getAttribute('data-i18n-title');
      if (key) el.setAttribute('title', t(key, el.getAttribute('title') || ''));
    });
    document.querySelectorAll('[data-i18n-aria]').forEach((el) => {
      const key = el.getAttribute('data-i18n-aria');
      if (key) el.setAttribute('aria-label', t(key, el.getAttribute('aria-label') || ''));
    });

    // 同步排序下拉选项、多选条、待播清单与动态视图（保留当前滚动位置与播放进度）
    const scrollHost = document.getElementById('am-main');
    const prevScrollTop = scrollHost ? scrollHost.scrollTop : 0;

    const sortMap = {
      default: 'sort.default',
      added: 'sort.added',
      title: 'sort.title',
      artist: 'sort.artist',
      album: 'sort.album',
      duration: 'sort.duration',
      quality: 'sort.quality',
    };
    const sortSel = document.getElementById('sort-by-select');
    if (sortSel) {
      Array.from(sortSel.options).forEach((opt) => {
        if (sortMap[opt.value]) opt.textContent = t(sortMap[opt.value], opt.textContent);
      });
    }

    if (LM.ctx) {
      LM.ctx.syncDockQualityPill();
      LM.ctx.applyDiscModeUI();
      LM.ctx.renderSidebarDynamic();
      if (LM.ctx.updateStandbyClock) LM.ctx.updateStandbyClock();
      if (LM.ctx.state.allTracks.length || LM.ctx.state.view === 'recent') {
        LM.ctx.renderView();
      }
      LM.ctx.renderQueuePanel();
      if (LM.ctx.state.showcaseRecord && !document.getElementById('vinyl-showcase').hidden && LM.ctx.syncShowcaseI18n) {
        LM.ctx.syncShowcaseI18n();
      }
      if (scrollHost) scrollHost.scrollTop = prevScrollTop;
    }
    if (LM.selection) LM.selection.syncUI();
    if (LM.settings && LM.settings.isOpen && LM.settings.isOpen()) {
      LM.settings.render();
    }
  }

  function setLanguage(pref) {
    const valid = pref === 'system' || SUPPORTED.includes(pref) ? pref : 'system';
    i18nState.pref = valid;
    i18nState.lang = resolveLang(valid);
    localStorage.setItem('am_lang', valid);
    applyDOM();
  }

  LM.t = t;
  LM.tp = tp;
  LM.formatStandbyDate = formatStandbyDate;
  LM.formatDateTime = formatDateTime;
  LM.translateApiError = translateApiError;
  LM.i18n = {
    state: i18nState,
    supported: SUPPORTED,
    setLanguage,
    applyDOM,
    resolveLang,
  };
})();
