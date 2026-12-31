#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic v3.0.2 搜索识曲在线试听与链接预览模块

原则：
1. 仅解析公开可访问或用户拥有处理权限的音频流，绝不绕过付费限制、地区限制或 DRM。
2. 优先使用纯音频流式代理（透传 Range 实现即时拖动跳转），无需等待完整文件下载。
3. 试听绝不写入正式音乐库、不污染播放队列和播放统计。
4. 自动清理过期会话与无用资源，防止内存泄漏。
"""

from __future__ import annotations

import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
from typing import Any

sys.dont_write_bytecode = True

from core import extractor as core
from core import recognition as _rec

_SESSION_LOCK = threading.Lock()
_SESSIONS: dict[str, dict[str, Any]] = {}
_SESSION_TTL_SEC = 900  # 15 分钟自动回收
_MAX_SESSIONS = 48

_DRM_HINTS = (
    "drm",
    "widevine",
    "fairplay",
    "playready",
    "premium",
    "members-only",
    "sign in to confirm",
    "paywall",
    "vip only",
    "付费",
    "大会员",
    "版权受限",
)


def _cleanup_expired_locked(now: float) -> None:
    expired = [k for k, v in _SESSIONS.items() if now - float(v.get("created_at") or 0) > _SESSION_TTL_SEC]
    for k in expired:
        _SESSIONS.pop(k, None)
    if len(_SESSIONS) > _MAX_SESSIONS:
        ordered = sorted(_SESSIONS.items(), key=lambda kv: float(kv[1].get("created_at") or 0))
        for k, _ in ordered[: len(_SESSIONS) - _MAX_SESSIONS]:
            _SESSIONS.pop(k, None)


def _classify_error(stderr: str) -> tuple[str, str]:
    low = (stderr or "").lower()
    if any(tok in low for tok in _DRM_HINTS):
        return "RESTRICTED", "该来源受平台访问/付费或版权限制，无法在线试听"
    if "404" in low or "unavailable" in low or "not found" in low or "removed" in low:
        return "UNAVAILABLE", "该音源已失效或不可访问"
    if "timed out" in low or "timeout" in low or "connection" in low:
        return "NETWORK_ERROR", "网络连接超时，请检查网络或切换其他搜索渠道"
    return "PREVIEW_FAILED", "暂无法获取该来源的在线试听流"


def _pick_best_audio_stream(info: dict) -> tuple[str, dict[str, str], str, bool, float, str]:
    """
    从 yt-dlp 解析的媒体信息中挑选最适合浏览器流式播放且支持 Range 跳转的纯音频流。
    返回: (stream_url, http_headers, content_type, seekable, duration, format_note)
    """
    duration = float(info.get("duration") or 0.0)
    top_headers = dict(info.get("http_headers") or {})
    formats = info.get("formats") or []

    candidates = []
    for fmt in formats:
        if not isinstance(fmt, dict):
            continue
        url = (fmt.get("url") or "").strip()
        if not url or not url.startswith(("http://", "https://")):
            continue
        if fmt.get("has_drm"):
            continue
        proto = (fmt.get("protocol") or "").lower()
        vcodec = (fmt.get("vcodec") or "none").lower()
        acodec = (fmt.get("acodec") or "none").lower()
        ext = (fmt.get("ext") or "").lower()
        if acodec == "none":
            continue
        # 仅跳过需要分段清单拼接的 HLS/MPD 流；B站单文件 m4s 音轨直链完全支持原生 Range 播放
        is_manifest = (
            "m3u8" in proto
            or proto in ("dash", "http_dash_segments", "ism")
            or url.lower().endswith((".m3u8", ".mpd"))
        )
        if is_manifest and ".m4s" not in url.lower():
            continue
        is_audio_only = vcodec in ("none", "")
        # 浏览器兼容度排序：m4a/mp4/m4s/aac > mp3 > webm/opus > ogg
        compat = 0
        if ext in ("m4a", "mp4", "m4s") or "mp4a" in acodec or "aac" in acodec:
            compat = 40
            ctype = "audio/mp4"
        elif ext == "mp3" or "mp3" in acodec:
            compat = 38
            ctype = "audio/mpeg"
        elif ext in ("webm", "opus") or "opus" in acodec:
            compat = 30
            ctype = "audio/webm"
        elif ext == "ogg" or "vorbis" in acodec:
            compat = 25
            ctype = "audio/ogg"
        elif ext == "flac" or "flac" in acodec:
            compat = 34
            ctype = "audio/flac"
        else:
            compat = 10
            ctype = "audio/mp4"

        abr = float(fmt.get("abr") or fmt.get("tbr") or 0.0)
        score = (100 if is_audio_only else 20) + compat + min(30.0, abr / 12.0)
        hdrs = dict(top_headers)
        if isinstance(fmt.get("http_headers"), dict):
            hdrs.update(fmt["http_headers"])
        note = f"{ext.upper() or acodec.upper()}" + (f" · {int(round(abr))} kbps" if abr > 0 else "")
        candidates.append((score, url, hdrs, ctype, True, note))

    if candidates:
        candidates.sort(key=lambda x: -x[0])
        _, u, hdrs, ctype, seekable, note = candidates[0]
        return u, hdrs, ctype, seekable, duration, note

    # 兜底：若 info 顶层有直接 url 且不是 m3u8
    top_url = (info.get("url") or "").strip()
    if top_url.startswith(("http://", "https://")) and ".m3u8" not in top_url.lower():
        ext = (info.get("ext") or "m4a").lower()
        ctype = {"mp3": "audio/mpeg", "webm": "audio/webm", "ogg": "audio/ogg"}.get(ext, "audio/mp4")
        return top_url, top_headers, ctype, True, duration, ext.upper()

    return "", {}, "", False, duration, ""


def _extract_yt_dlp_json(url: str, timeout: float = 18.0) -> tuple[dict | None, str]:
    clean_url = core.expand_short_url(url)
    ytc = core.yt_cmd()
    if not ytc:
        return None, "yt-dlp not available"
    base_cmd = (
        ytc
        + [
            "--dump-single-json",
            "--no-playlist",
            "--no-warnings",
            "--skip-download",
            "-f",
            "bestaudio[ext=m4a]/bestaudio[ext=mp3]/bestaudio/best",
        ]
        + core._net_args_for(clean_url)
    )
    kwargs: dict[str, Any] = dict(capture_output=True, text=True, encoding="utf-8", errors="ignore", timeout=timeout)
    if os.name == "nt":
        kwargs["creationflags"] = 0x08000000

    last_err = ""
    for tag, cv in core.cookie_variants():
        cmd = base_cmd + cv + [clean_url]
        try:
            res = subprocess.run(cmd, **kwargs)
        except subprocess.TimeoutExpired:
            last_err = "timeout"
            continue
        except Exception as e:
            last_err = str(e)
            continue

        if res.returncode == 0 and (res.stdout or "").strip():
            try:
                line = res.stdout.strip().splitlines()[-1]
                data = json.loads(line)
                if isinstance(data, dict):
                    return data, ""
            except Exception as e:
                last_err = str(e)
                continue
        last_err = (res.stderr or res.stdout or "extract failed").strip()
        core._note_cookie_failure(tag, last_err)

    return None, last_err or "extract failed"


def preview_direct_url(url: str) -> dict:
    """
    解析单条支持预览的媒体链接（不自动下载入库），返回清洗后的标题、歌手、封面、时长与候选信息。
    """
    clean_url = (url or "").strip()
    if not clean_url.startswith(("http://", "https://")):
        return {"ok": False, "error_code": "INVALID_URL", "error": "链接格式无效"}

    info, err = _extract_yt_dlp_json(clean_url, timeout=16.0)
    if not info:
        code, msg = _classify_error(err)
        return {"ok": False, "error_code": code, "error": msg}

    raw_title = (info.get("title") or "").strip()
    uploader = (info.get("uploader") or info.get("channel") or "").strip()
    parsed = _rec.parse_and_clean_track_info(
        raw_title=raw_title,
        raw_artist=uploader,
        source_url=clean_url,
    )
    stream_url, hdrs, ctype, seekable, dur, fmt_note = _pick_best_audio_stream(info)
    preview_id = ""
    if stream_url:
        preview_id = _store_session(
            source_url=clean_url,
            stream_url=stream_url,
            headers=hdrs,
            content_type=ctype,
            seekable=seekable,
            duration=dur,
            title=parsed["display_title"] or raw_title,
            artist=parsed["canonical_artist"] or uploader,
            thumbnail=(info.get("thumbnail") or "").strip(),
            format_note=fmt_note,
        )

    platform = core.detect_platform(clean_url)
    platform_label = {
        "01_Bilibili": "B站",
        "02_YouTube": "YouTube",
        "03_SoundCloud": "SoundCloud",
    }.get(platform, "公开媒体")

    cand = {
        "url": clean_url,
        "title": raw_title or clean_url,
        "parsed_title": parsed["canonical_title"] or raw_title,
        "parsed_artist": parsed["canonical_artist"],
        "display_title": parsed["display_title"] or raw_title,
        "version_tags": parsed["version_tags"],
        "is_variant": parsed["is_variant"],
        "uploader": uploader,
        "duration": int(round(dur)),
        "thumbnail": (info.get("thumbnail") or "").strip(),
        "platform": platform_label,
        "preview_id": preview_id,
        "seekable": seekable,
        "format_note": fmt_note,
    }
    return {"ok": True, "candidate": cand}


def _store_session(
    *,
    source_url: str,
    stream_url: str,
    headers: dict[str, str],
    content_type: str,
    seekable: bool,
    duration: float,
    title: str,
    artist: str,
    thumbnail: str,
    format_note: str,
) -> str:
    now = time.time()
    with _SESSION_LOCK:
        _cleanup_expired_locked(now)
        # 若同 source_url 已有近期有效会话直接复用
        for sid, sess in _SESSIONS.items():
            if sess.get("source_url") == source_url and now - float(sess.get("created_at") or 0) < 300:
                return sid
        sid = secrets.token_hex(8)
        _SESSIONS[sid] = {
            "id": sid,
            "source_url": source_url,
            "stream_url": stream_url,
            "headers": dict(headers or {}),
            "content_type": content_type or "audio/mp4",
            "seekable": bool(seekable),
            "duration": float(duration or 0.0),
            "title": title,
            "artist": artist,
            "thumbnail": thumbnail,
            "format_note": format_note,
            "created_at": now,
        }
        return sid


def create_preview_session(url: str, title: str = "", artist: str = "", thumbnail: str = "") -> dict:
    """为指定候选 URL 解析并创建在线试听流会话。"""
    clean_url = (url or "").strip()
    if not clean_url.startswith(("http://", "https://")):
        return {"ok": False, "error_code": "INVALID_URL", "error": "试听链接无效"}

    now = time.time()
    with _SESSION_LOCK:
        _cleanup_expired_locked(now)
        for sid, sess in _SESSIONS.items():
            if sess.get("source_url") == clean_url and now - float(sess.get("created_at") or 0) < 300:
                return {
                    "ok": True,
                    "preview_id": sid,
                    "stream_url": f"/api/preview/stream/{sid}",
                    "duration": sess["duration"],
                    "seekable": sess["seekable"],
                    "format_note": sess["format_note"],
                    "title": title or sess["title"],
                    "artist": artist or sess["artist"],
                    "thumbnail": thumbnail or sess["thumbnail"],
                }

    info, err = _extract_yt_dlp_json(clean_url, timeout=18.0)
    if not info:
        code, msg = _classify_error(err)
        return {"ok": False, "error_code": code, "error": msg}

    stream_url, hdrs, ctype, seekable, dur, fmt_note = _pick_best_audio_stream(info)
    if not stream_url:
        return {
            "ok": False,
            "error_code": "NO_PREVIEW_STREAM",
            "error": "该来源仅提供受限或非直连音轨，暂不支持在线试听",
        }

    # B站 / 抖音等来源必须带 Referer，否则上游 CDN 返回 403
    low_u = clean_url.lower()
    if ("bilibili.com" in low_u or "b23.tv" in low_u) and "Referer" not in hdrs:
        hdrs["Referer"] = "https://www.bilibili.com/"
    elif ("douyin.com" in low_u or "iesdouyin.com" in low_u) and "Referer" not in hdrs:
        hdrs["Referer"] = "https://www.douyin.com/"
    hdrs.setdefault(
        "User-Agent",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    )

    sid = _store_session(
        source_url=clean_url,
        stream_url=stream_url,
        headers=hdrs,
        content_type=ctype,
        seekable=seekable,
        duration=dur,
        title=title or (info.get("title") or "").strip(),
        artist=artist or (info.get("uploader") or "").strip(),
        thumbnail=thumbnail or (info.get("thumbnail") or "").strip(),
        format_note=fmt_note,
    )
    return {
        "ok": True,
        "preview_id": sid,
        "stream_url": f"/api/preview/stream/{sid}",
        "duration": dur,
        "seekable": seekable,
        "format_note": fmt_note,
        "title": title or (info.get("title") or "").strip(),
        "artist": artist or (info.get("uploader") or "").strip(),
        "thumbnail": thumbnail or (info.get("thumbnail") or "").strip(),
    }


def get_preview_session(preview_id: str) -> dict | None:
    now = time.time()
    with _SESSION_LOCK:
        _cleanup_expired_locked(now)
        return dict(_SESSIONS[preview_id]) if preview_id in _SESSIONS else None


def release_preview_session(preview_id: str) -> None:
    with _SESSION_LOCK:
        _SESSIONS.pop(preview_id, None)


def proxy_preview_stream(handler, preview_id: str) -> None:
    """
    流式代理试听音频并透传 Range 请求头，浏览器可边缓冲边拖动进度条。
    """
    sess = get_preview_session(preview_id)
    if not sess:
        handler._send_error_json(404, "试听会话已过期，请重新点击封面试听", error_code="PREVIEW_EXPIRED")
        return

    req_headers = dict(sess.get("headers") or {})
    rng = handler.headers.get("Range")
    if rng:
        req_headers["Range"] = rng

    stream_url = sess["stream_url"]
    req = urllib.request.Request(stream_url, headers=req_headers, method="GET")
    handlers = []
    # 国内音频 CDN（B站 bilivideo / 抖音 douyinvod）直连，海外 CDN 自动走代理
    if core.is_china_direct_url(stream_url) or core.is_china_direct_url(sess.get("source_url") or ""):
        handlers.append(urllib.request.ProxyHandler({}))
    else:
        proxy = core.effective_proxy()
        if proxy:
            handlers.append(urllib.request.ProxyHandler({"http": proxy, "https": proxy}))
    opener = urllib.request.build_opener(*handlers)

    try:
        upstream = opener.open(req, timeout=20.0)
    except urllib.error.HTTPError as e:
        code = e.code if 400 <= e.code < 600 else 502
        handler._send_error_json(code, f"音源暂不可播放 (HTTP {e.code})", error_code="UPSTREAM_ERROR")
        return
    except Exception as e:
        handler._send_error_json(502, f"连接试听音源失败：{e}", error_code="NETWORK_ERROR")
        return

    try:
        status = getattr(upstream, "status", 200) or 200
        up_ctype = (upstream.headers.get("Content-Type") or "").strip().lower()
        # 上游 B站 m4s 音轨常返回 video/mp4 或 application/octet-stream，统一规范为 audio/* 确保 <audio> 全浏览器兼容
        if up_ctype.startswith("audio/"):
            ctype = upstream.headers.get("Content-Type")
        else:
            ctype = sess.get("content_type") or "audio/mp4"
        clen = upstream.headers.get("Content-Length")
        crange = upstream.headers.get("Content-Range")
        accept_ranges = upstream.headers.get("Accept-Ranges") or ("bytes" if (status == 206 or crange) else "none")

        handler.send_response(status)
        handler.send_header("Content-Type", ctype)
        handler.send_header("Accept-Ranges", accept_ranges)
        handler.send_header("Cache-Control", "no-store")
        if clen:
            handler.send_header("Content-Length", clen)
        if crange:
            handler.send_header("Content-Range", crange)
        handler.end_headers()

        while True:
            chunk = upstream.read(65536)
            if not chunk:
                break
            try:
                handler.wfile.write(chunk)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, OSError):
                break
    finally:
        try:
            upstream.close()
        except Exception:
            pass
