#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic v3.0.0 跨平台轻量化私人无损音乐服务入口。

模块化架构：
- core/paths.py       : 跨平台路径与外部工具自定位
- core/storage.py     : SQLite 增量索引、真实入库时间、配置与用户数据持久化
- core/devices.py     : 跨平台外接 U 盘热检测、系统文件夹对话框与局域网探测
- core/share_auth.py  : 局域网/二维码/跨网统一可信身份鉴权与可撤销分享令牌
- core/media.py       : 封面提取、按需无损/MP3 转码、歌词匹配与标签写回
- core/library_ops.py : 系统回收站安全删除、共享目录保护、缓存统计清理与批量任务
- core/extractor.py   : 音频格式转换、公开搜索与本地文件命名处理
"""

import base64
import ctypes
import hashlib
import importlib
import importlib.util
import io
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
import uuid
import webbrowser
from datetime import datetime
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

sys.dont_write_bytecode = True
os.environ.setdefault("PYTHONUTF8", "1")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")

from core import __version__ as APP_VERSION
from core import art_cover as _art_cover
from core import devices as _devices
from core import extractor as core
from core import library_ops as _lib_ops
from core import media as _media
from core import organizer as _organizer
from core import paths as _paths
from core import preview_stream as _preview
from core import recognition as _rec
from core import share_auth as _share_auth
from core import storage as _storage

TOOLS_DIR = _paths.PROJECT_ROOT
WEB_UI_DIR = _paths.WEB_UI_DIR
ARCHIVE_DIR = _paths.ARCHIVE_DIR
CACHE_DIR = _paths.CACHE_DIR
DEFAULT_PORT = _paths.DEFAULT_PORT

AUDIO_EXTS = {".flac", ".m4a", ".mp3", ".wav", ".ogg", ".opus", ".aac", ".alac", ".ape"}
COVER_NAMES = ("cover.jpg", "cover.jpeg", "cover.png", "cover.webp", "folder.jpg", "front.jpg")
SKIP_DIR_NAMES = {
    "system volume information",
    "$recycle.bin",
    "windows",
    "program files",
    "program files (x86)",
    "programdata",
    "appdata",
    "node_modules",
    ".git",
    "__pycache__",
    ".venv",
    "venv",
    "_web_cache",
    "_tmp",
}
_LOSSLESS_EXTS = {".flac", ".alac", ".ape", ".wav"}
_FULL_SCAN_SKIP_DIRS = SKIP_DIR_NAMES | {
    "recovery", "perflogs", "msocache", "intel", "amd", "nvidia", "drivers", "temp", "tmp",
    "cache", "caches", "logs", "crashdumps", "windowsapps", "site-packages", "conda",
    "anaconda", "miniconda", "devtools", "python", "jdk", "android", "sdk", "gradle",
    "maven", "cargo", "rustup", "docker", "wsl", "vmware", "virtualbox", "jetbrains",
    "vscode", "cursor", "antigravity", "ollama", "huggingface", "models", "model", "dist",
    "build", "target", "obj", "steam", "steamapps", "epic games", "riot games", "tencent",
    "wechat files", "xwechat_files", "wxwork", "dingtalk", "qq", "tim", "feishu", "codex",
    "unrealengine", "unity", "blizzard", "ubisoft", "xboxgames", "soundeffects", "sfx",
    "voice", "voices", "voicemail", "ringtones", "notifications", "alerts", "ui_sounds",
    "plugins", "extensions", "my games", "saved games", "packages", "bin", "lib", "include",
    "scripts", "onedrivetemp", "library", "applications", "system",
}
_MUSIC_CONTAINER_NAMES = {
    "音频归档", "我的音乐", "我的音乐库", "音乐", "歌曲", "无损音乐", "背景音乐",
    "01_b站", "02_抖音", "03_tiktok", "04_其它",
    "music", "cloudmusic", "qqmusic", "kugou", "kuwo", "lossless", "bgm", "songs", "audio",
}

_SCAN_CACHE_LOCK = threading.Lock()
_SCAN_CACHE: dict = {"ts": 0.0, "drives_sig": "", "tracks": [], "by_id": {}, "drives": []}

_TASKS: dict[str, dict] = {}
_TASKS_LOCK = threading.Lock()
_WHISPER_MODEL = None
_WHISPER_LOCK = threading.Lock()
_OCR_ENGINE = None
_OCR_LOCK = threading.Lock()
_ADDON_LOCK = threading.Lock()
_OCR_INSTALL: dict = {"status": "idle", "message": "", "log": "", "updated_at": 0.0}
_SHAZAM_INSTALL: dict = {"status": "idle", "message": "", "log": "", "updated_at": 0.0}
_FULL_SCAN_LOCK = threading.Lock()
_FULL_SCAN_STATE: dict = {
    "status": "idle",
    "running": False,
    "scanned_dirs": 0,
    "found_files": 0,
    "added_folders": 0,
    "total_tracks": 0,
    "current_dir": "",
    "message": "",
    "folders": [],
}
# 可选跨设备播放遥控状态机（默认关闭，需用户主动开启并凭 6 位配对码联动，零侵入独立播放）
_REMOTE_LOCK = threading.Lock()
_REMOTE_STATE: dict = {
    "enabled": False,
    "pair_code": "",
    "host_device": "本机电脑",
    "now_playing": None,
    "updated_at": 0.0,
    "commands": [],  # [{id, action, value, ts}]
}
_REMOTE_CMD_SEQ = 0
_SERVER_REF: ThreadingHTTPServer | None = None


def invalidate_scan_cache() -> None:
    with _SCAN_CACHE_LOCK:
        _SCAN_CACHE["ts"] = 0.0


# 保持底层工具函数兼容导出（供测试和既有调用方平滑使用）
_storage.set_config_saved_hook(invalidate_scan_cache)
_init_db = _storage.init_db
_load_config = _storage.load_config
_save_config = _storage.save_config
_load_user_data = _storage.load_user_data
_save_user_data = _storage.save_user_data
detect_removable_drives = _devices.detect_removable_drives


class _AddonNotInstalledError(RuntimeError):
    """可选增强组件尚未安装"""


# ===================== 可选组件（OCR / 音频指纹识曲） =====================
def _is_ocr_installed() -> bool:
    if _OCR_ENGINE is not None:
        return True
    try:
        if importlib.util.find_spec("rapidocr") is not None and importlib.util.find_spec("onnxruntime") is not None:
            return True
        return importlib.util.find_spec("rapidocr_onnxruntime") is not None
    except Exception:
        return False


def _ocr_addon_status() -> dict:
    installed = _is_ocr_installed()
    with _ADDON_LOCK:
        st = dict(_OCR_INSTALL)
    if installed and st["status"] != "running":
        st["status"] = "done"
        if not st["message"]:
            st["message"] = "本地离线识图功能已就绪"
    return {
        "ok": True,
        "installed": installed,
        "installing": st["status"] == "running",
        "status": st["status"],
        "message": st["message"],
        "log": st["log"][-4000:],
    }


def _start_addon_pip_install(state_dict: dict, req_filename: str, fallback_pkgs: list[str], label: str, check_fn) -> dict:
    if check_fn():
        return {"ok": True, "installed": True, "installing": False, "status": "done", "message": f"{label}已就绪", "log": ""}
    with _ADDON_LOCK:
        if state_dict["status"] == "running":
            return {"ok": True, "installed": False, "installing": True, "status": "running", "message": state_dict["message"], "log": state_dict["log"][-4000:]}
        state_dict.update(
            {
                "status": "running",
                "message": f"正在自动安装{label}，请稍候...",
                "log": f"Preparing to install {label}...\n",
                "updated_at": time.time(),
            }
        )

    def _run_pip(args: list[str]) -> bool:
        env = os.environ.copy()
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env["PYTHONUTF8"] = "1"
        env["PIP_DISABLE_PIP_VERSION_CHECK"] = "1"
        kwargs: dict = {
            "stdout": subprocess.PIPE,
            "stderr": subprocess.STDOUT,
            "env": env,
            "cwd": str(_paths.APP_ROOT),
        }
        if os.name == "nt":
            kwargs["creationflags"] = 0x08000000
        proc = subprocess.Popen(args, **kwargs)
        assert proc.stdout is not None
        for raw_line in proc.stdout:
            line = core._decode(raw_line).rstrip()
            if not line:
                continue
            with _ADDON_LOCK:
                state_dict["log"] = (state_dict["log"] + line + "\n")[-8000:]
                state_dict["updated_at"] = time.time()
        return proc.wait() == 0

    def _worker():
        req_file = _paths.APP_ROOT / req_filename
        pkg_args = ["-r", str(req_file)] if req_file.exists() else fallback_pkgs
        base_cmd = [sys.executable, "-B", "-m", "pip", "install", "--disable-pip-version-check", "--no-input"]
        try:
            ok = _run_pip(base_cmd + pkg_args)
            if not ok:
                ok = _run_pip(
                    base_cmd
                    + ["-i", "https://pypi.tuna.tsinghua.edu.cn/simple", "--trusted-host", "pypi.tuna.tsinghua.edu.cn"]
                    + pkg_args
                )
            importlib.invalidate_caches()
            ready = check_fn()
            with _ADDON_LOCK:
                state_dict["status"] = "done" if (ok and ready) else "error"
                state_dict["message"] = f"{label}安装完成！" if (ok and ready) else "安装未完成，请检查网络连接后重试。"
                state_dict["updated_at"] = time.time()
        except Exception as e:
            with _ADDON_LOCK:
                state_dict["status"] = "error"
                state_dict["message"] = f"安装出现异常：{e}"
                state_dict["updated_at"] = time.time()

    threading.Thread(target=_worker, daemon=True).start()
    return {"ok": True, "installed": False, "installing": True, "status": "running", "message": state_dict["message"], "log": ""}


def _is_shazam_installed() -> bool:
    try:
        return importlib.util.find_spec("shazamio") is not None
    except Exception:
        return False


def _shazam_addon_status() -> dict:
    installed = _is_shazam_installed()
    with _ADDON_LOCK:
        st = dict(_SHAZAM_INSTALL)
    if installed and st["status"] != "running":
        st["status"] = "done"
        if not st["message"]:
            st["message"] = "听歌识曲引擎已就绪"
    return {
        "ok": True,
        "installed": installed,
        "installing": st["status"] == "running",
        "status": st["status"],
        "message": st["message"],
        "log": st["log"][-4000:],
    }


def _recognize_audio_bytes(raw_bytes: bytes, filename_hint: str = "clip.webm") -> dict:
    if not _is_shazam_installed():
        raise _AddonNotInstalledError("shazam")
    import asyncio
    from shazamio import Shazam

    ext = Path(filename_hint or "clip.webm").suffix.lower()
    if not ext or len(ext) > 8:
        ext = ".webm"
    ffmpeg = core.resolve_tool("ffmpeg")

    async def _run_shazam(audio_file: Path) -> dict:
        shazam = Shazam()
        try:
            return await shazam.recognize(str(audio_file))
        finally:
            try:
                client = getattr(shazam, "http_client", None)
                if client is not None and hasattr(client, "close"):
                    await client.close()
            except Exception:
                pass

    with tempfile.TemporaryDirectory(prefix="lm_rec_") as td:
        td_path = Path(td)
        src_path = td_path / f"input{ext}"
        src_path.write_bytes(raw_bytes)
        clips: list[Path] = []
        if ffmpeg:
            for idx, ss in enumerate(("0", "8")):
                clip = td_path / f"clip{idx}.mp3"
                cmd = [ffmpeg, "-y"]
                if ss != "0":
                    cmd += ["-ss", ss]
                cmd += ["-i", str(src_path), "-vn", "-t", "12", "-ac", "1", "-ar", "44100", "-b:a", "128k", str(clip)]
                kwargs = {"stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL}
                if os.name == "nt":
                    kwargs["creationflags"] = 0x08000000
                subprocess.run(cmd, timeout=20, **kwargs)
                if clip.exists() and clip.stat().st_size > 1024:
                    clips.append(clip)
        if not clips:
            clips.append(src_path)

        matched_track = None
        for cp in clips:
            try:
                res = asyncio.run(_run_shazam(cp))
                tr = (res or {}).get("track") if isinstance(res, dict) else None
                if tr and tr.get("title"):
                    matched_track = tr
                    break
            except Exception:
                continue

        if not matched_track:
            return {"matched": False, "title": "", "artist": "", "cover_url": "", "album": "", "query": ""}

        title = (matched_track.get("title") or "").strip()
        artist = (matched_track.get("subtitle") or "").strip()
        images = matched_track.get("images") or {}
        cover_url = (images.get("coverarthq") or images.get("coverart") or "").strip()
        if cover_url and "/400x400cc." in cover_url:
            cover_url = cover_url.replace("/400x400cc.", "/600x600bb.")
        album = ""
        for sec in matched_track.get("sections") or []:
            for md in sec.get("metadata") or []:
                if (md.get("title") or "").lower() == "album":
                    album = (md.get("text") or "").strip()
                    break
            if album:
                break
        query = f"{title} {artist}".strip() if artist else title
        return {"matched": True, "title": title, "artist": artist, "album": album, "cover_url": cover_url, "query": query}


_OCR_NOISE_WORDS = {
    "下载", "评论", "收藏", "分享", "倍速", "播放", "暂停", "歌词", "推荐", "关注", "点赞",
    "标准", "极高", "无损", "vip", "单曲循环", "列表循环", "随机播放", "下一首", "上一首",
    "搜索", "全部", "取消", "完成", "hi-res", "lossless", "flac", "mp3", "alac", "5g", "4g", "wifi",
}


def _get_ocr_engine():
    global _OCR_ENGINE
    with _OCR_LOCK:
        if _OCR_ENGINE is None:
            try:
                from rapidocr import RapidOCR
                _OCR_ENGINE = ("v2", RapidOCR())
            except ImportError:
                try:
                    from rapidocr_onnxruntime import RapidOCR as LegacyRapidOCR
                    _OCR_ENGINE = ("v1", LegacyRapidOCR())
                except ImportError as e:
                    raise _AddonNotInstalledError("本地离线识图组件尚未安装") from e
        return _OCR_ENGINE


def _ocr_extract_music_from_image(img_bytes: bytes) -> dict:
    ver, ocr = _get_ocr_engine()
    items = []
    if ver == "v2":
        res = ocr(img_bytes)
        boxes = getattr(res, "boxes", None) if res else None
        txts = getattr(res, "txts", None) if res else None
        scores = getattr(res, "scores", None) if res else None
        if boxes is not None and txts is not None:
            for idx, (box, text) in enumerate(zip(boxes, txts)):
                sc = float(scores[idx]) if scores is not None and idx < len(scores) else 0.9
                items.append((box, str(text or "").strip(), sc))
    else:
        result, _ = ocr(img_bytes)
        if result:
            items = [(it[0], str(it[1] or "").strip(), float(it[2] or 0.0)) for it in result if it and len(it) >= 3]

    parsed_rows = []
    for box, text, score in items:
        s = (text or "").strip()
        if score < 0.45 or len(s) < 2 or s.lower() in _OCR_NOISE_WORDS or re.fullmatch(r"[\d:\.\-\+%/\s·•|]+", s):
            continue
        try:
            ys = [pt[1] for pt in box]
            h = max(ys) - min(ys)
            cy = (max(ys) + min(ys)) / 2.0
        except Exception:
            h, cy = 20.0, 0.0
        parsed_rows.append({"text": s, "score": score, "h": h, "cy": cy})

    if not parsed_rows:
        return {"query": "", "detected_lines": [], "quoted_title": ""}

    max_h = max(r["h"] for r in parsed_rows) or 1.0
    for r in parsed_rows:
        t = r["text"]
        r["rank"] = (r["h"] / max_h) * 50.0 + (25.0 if 3 <= len(t) <= 22 else 8.0) + (12.0 if core.has_chinese(t) else 4.0) + r["score"] * 10.0

    ranked = sorted(parsed_rows, key=lambda x: -x["rank"])
    detected_lines = list(dict.fromkeys(r["text"] for r in ranked))[:10]
    return {"query": detected_lines[0], "detected_lines": detected_lines, "quoted_title": ""}


def _extract_source_key(url: str) -> str:
    u = (url or "").strip()
    if not u:
        return ""
    m_bv = re.search(r"(BV[0-9A-Za-z]{8,14})", u)
    if m_bv:
        return f"bili:{m_bv.group(1)}"
    m_yt = re.search(r"(?:v=|youtu\.be/)([0-9A-Za-z_-]{11})", u)
    if m_yt:
        return f"yt:{m_yt.group(1)}"
    return re.sub(r"[?#].*$", "", u).lower()


def _annotate_candidates_with_library(candidates: list[dict]) -> list[dict]:
    """为搜索候选或单链预览标注版本信息、已入库状态与疑似重复提示（不同版本绝不误判为重复）。"""
    if not candidates:
        return candidates
    tracks, _, _ = scan_library(force=False)
    by_src_key: dict[str, dict] = {}
    by_norm_title: dict[str, list[dict]] = {}
    for tr in tracks:
        sk = _extract_source_key(tr.get("url") or "")
        if sk:
            by_src_key[sk] = tr
        nt = core._norm_compare(tr.get("title") or "")
        if nt:
            by_norm_title.setdefault(nt, []).append(tr)

    for c in candidates:
        raw_t = c.get("title") or ""
        raw_u = c.get("uploader") or ""
        raw_url = c.get("url") or ""
        parsed = _rec.parse_and_clean_track_info(raw_title=raw_t, raw_artist=raw_u, source_url=raw_url)
        c["parsed_title"] = c.get("parsed_title") or parsed["canonical_title"] or raw_t
        c["parsed_artist"] = c.get("parsed_artist") or parsed["canonical_artist"]
        c["display_title"] = parsed["display_title"] or c["parsed_title"]
        c["version_tags"] = parsed["version_tags"]
        c["version_tag"] = parsed["version_tag"]
        c["is_variant"] = parsed["is_variant"]

        c_src = _extract_source_key(raw_url)
        c_nt = core._norm_compare(parsed["canonical_title"] or c["parsed_title"])
        c_na = core._norm_compare(parsed["canonical_artist"] or c["parsed_artist"])
        c_dur = float(c.get("duration") or 0.0)
        c_vset = set(parsed["version_tags"])

        exact_hit = by_src_key.get(c_src) if c_src else None
        dup_matches = []
        if exact_hit:
            dup_matches.append({"id": exact_hit["id"], "title": exact_hit["title"], "artist": exact_hit.get("artist") or "", "reason": "相同来源链接"})
        elif c_nt and c_nt in by_norm_title:
            for tr in by_norm_title[c_nt]:
                tr_vtags = set(_rec.detect_version_tags(f"{tr.get('orig_title') or ''} {tr.get('title') or ''} {tr.get('version_tag') or ''}"))
                # 不同版本（如原唱 vs Live / Cover / DJ / 伴奏）不判定为重复
                if tr_vtags != c_vset:
                    continue
                tr_na = core._norm_compare(tr.get("artist") or "")
                tr_dur = float(tr.get("duration") or 0.0)
                artist_match = (not c_na) or (not tr_na) or (c_na == tr_na) or (c_na in tr_na) or (tr_na in c_na)
                dur_ok = (c_dur <= 10 or tr_dur <= 10) or abs(c_dur - tr_dur) <= 8.0
                if artist_match and dur_ok:
                    dup_matches.append(
                        {
                            "id": tr["id"],
                            "title": tr["title"],
                            "artist": tr.get("artist") or "",
                            "reason": "歌名、歌手与时长一致",
                        }
                    )

        c["in_library"] = bool(exact_hit or (dup_matches and c_na))
        c["matched_track_id"] = (exact_hit["id"] if exact_hit else (dup_matches[0]["id"] if dup_matches else ""))
        c["duplicate_matches"] = dup_matches[:3]
    return candidates


def _smart_resolve_query(raw_text: str, source: str = "bilibili", preview_first: bool = False) -> dict:
    text = (raw_text or "").strip()
    if not text:
        return {"ok": False, "error": "请输入歌名、歌词、链接或上传截图"}
    urls = re.findall(r"https?://[^\s\u4e00-\u9fff]+", text)
    first_url = urls[0].rstrip("，。,.、）)】]\"'") if urls else ""
    is_music_share = any(dom in first_url.lower() for dom, _ in core._MUSIC_SHARE_DOMAINS) if first_url else False
    if first_url and not is_music_share:
        resolved_url = core.expand_short_url(first_url) if len(urls) == 1 else first_url
        platform = core.detect_platform(resolved_url)
        share_hint = core.extract_share_copy_hint(text)
        page_count = len(core.expand_playlist_urls(resolved_url)) if (len(urls) == 1 and platform == "01_Bilibili") else 1
        cookie_st = core.cookie_status_summary()

        # 仅当调用方显式要求先预览且为单条单 P 链接时才走同步预览；
        # 默认恢复「甩链接直接后台开抓入库」的高效直爽体验，多 P 仍提供选择。
        if preview_first and len(urls) == 1 and page_count == 1:
            prev = _preview.preview_direct_url(resolved_url)
            if prev.get("ok") and prev.get("candidate"):
                cands = _annotate_candidates_with_library([prev["candidate"]])
                return {
                    "ok": True,
                    "mode": "url_preview",
                    "url_count": 1,
                    "page_count": 1,
                    "text": text,
                    "resolved_url": resolved_url,
                    "platform": platform,
                    "share_hint": share_hint,
                    "meta": {},
                    "candidates": cands,
                }

        return {
            "ok": True,
            "mode": "direct_url",
            "url_count": len(urls),
            "page_count": page_count,
            "text": text,
            "resolved_url": resolved_url,
            "platform": platform,
            "platform_label": core.PLATFORM_DIRS.get(platform, "视频链接").split("_", 1)[-1],
            "share_hint": share_hint,
            "has_cookie": bool(cookie_st.get("has_any_cookie")),
        }
    meta = core.parse_music_share_text(text)
    query = (meta.get("query") or text).strip()
    candidates = core.search_public_sources(query, source=source, limit=8)

    # 给每条候选附带解析出的真实歌名、歌手、版本与本地查重信息，并按相关性重排减少无关结果
    title_votes: dict[str, list[tuple[str, str]]] = {}
    _annotate_candidates_with_library(candidates)
    q_norm = core._norm_compare(query)
    q_tokens = [tok for tok in re.split(r"[\s\-_/·]+", query.lower()) if len(tok) >= 2]
    for idx_c, c in enumerate(candidates):
        pt = c.get("parsed_title") or ""
        pa = c.get("parsed_artist") or ""
        raw_t = (c.get("title") or "").lower()
        dur_c = float(c.get("duration") or 0)
        rel = 0.0
        if q_norm and q_norm in core._norm_compare(pt):
            rel += 45.0
        elif q_norm and q_norm in core._norm_compare(raw_t):
            rel += 28.0
        for tok in q_tokens[:4]:
            if tok in raw_t or tok in (pa or "").lower():
                rel += 12.0
        # 合理歌曲时长加分（1~10 分钟），压低超长歌单/循环合集和极短片段
        if 60 <= dur_c <= 540:
            rel += 14.0
        elif dur_c > 1200:
            rel -= 26.0
        elif 0 < dur_c < 30:
            rel -= 18.0
        if any(bad in raw_t for bad in ("循环", "合集", "歌单", "1小时", "一小时", "串烧")):
            rel -= 22.0
        c["_rel_score"] = rel - idx_c * 0.4
        key = core._norm_compare(pt)
        if key and len(key) >= 2:
            title_votes.setdefault(key, []).append((pt, pa))
    candidates.sort(key=lambda x: x.get("_rel_score", 0.0), reverse=True)
    for c in candidates:
        c.pop("_rel_score", None)

    if not meta.get("exact_match") and candidates:
        top_key = ""
        top_entries: list[tuple[str, str]] = []
        for k, entries in title_votes.items():
            if len(entries) > len(top_entries):
                top_key = k
                top_entries = entries
        if top_entries and (len(top_entries) >= 2 or not meta.get("cover_url")):
            best_title = top_entries[0][0]
            best_artist = next((a for _, a in top_entries if a), "")
            if best_title and core._norm_compare(best_title) != core._norm_compare(meta.get("title") or ""):
                it_meta = core.lookup_itunes_track_meta(best_title, best_artist, strict=True)
                meta = {
                    "title": (it_meta or {}).get("title") or best_title,
                    "artist": (it_meta or {}).get("artist") or best_artist,
                    "cover_url": (it_meta or {}).get("cover_url") or "",
                    "query": query,
                    "source_app": "",
                    "is_music_share": False,
                    "exact_match": False,
                    "inferred_title": True,
                    "raw_url": "",
                }

    return {"ok": True, "mode": "search", "query": query, "source": source, "meta": meta, "candidates": candidates}


# ===================== 智能全盘音频扫描 =====================
def _get_full_scan_roots() -> list[tuple[Path, int]]:
    roots: list[tuple[Path, int]] = []
    home = Path.home()
    for sub in ("Music", "Desktop", "Downloads", "Documents", "Videos"):
        p = home / sub
        if p.exists() and p.is_dir():
            roots.append((p, 5))
    if os.name == "nt":
        try:
            kernel32 = ctypes.windll.kernel32
            bitmask = kernel32.GetLogicalDrives()
            sys_drive = (os.environ.get("SystemDrive") or "C:").upper().rstrip("\\")
            for i in range(26):
                if not (bitmask & (1 << i)):
                    continue
                letter = chr(65 + i)
                drv = f"{letter}:"
                root_str = f"{letter}:\\"
                if kernel32.GetDriveTypeW(root_str) == 3 and drv != sys_drive and os.path.exists(root_str):
                    roots.append((Path(root_str), 6))
        except Exception:
            pass
    return roots


def _collapse_music_dirs(dir_hits: dict[Path, int]) -> list[tuple[Path, int]]:
    if not dir_hits:
        return []
    home = Path.home().resolve()
    forbidden_lower = {str(p).lower() for p in (home, home / "Music", home / "Desktop", home / "Downloads", home / "Documents", home / "Videos")}
    collapsed = dict(dir_hits)
    for _ in range(2):
        by_parent: dict[Path, list[Path]] = {}
        for d in collapsed:
            by_parent.setdefault(d.parent, []).append(d)
        next_map: dict[Path, int] = {}
        merged: set[Path] = set()
        for parent, children in by_parent.items():
            try:
                rp = parent.resolve()
            except Exception:
                continue
            if len(rp.parts) <= 1 or str(rp).lower() in forbidden_lower or rp.name.lower() in _FULL_SCAN_SKIP_DIRS:
                continue
            if rp.name.lower() in _MUSIC_CONTAINER_NAMES or any(re.match(r"^\d{4}-\d{2}-\d{2}_", c.name) for c in children) or len(children) >= 2:
                next_map[parent] = next_map.get(parent, 0) + sum(collapsed[c] for c in children)
                merged.update(children)
        for d, cnt in collapsed.items():
            if d not in merged:
                next_map[d] = next_map.get(d, 0) + cnt
        if len(next_map) == len(collapsed):
            break
        collapsed = next_map

    sorted_dirs = sorted(collapsed.items(), key=lambda kv: len(kv[0].parts))
    final_list: list[tuple[Path, int]] = []
    for cand, cnt in sorted_dirs:
        cand_res = str(cand.resolve()).lower()
        covered = False
        for idx, (kept, kept_cnt) in enumerate(final_list):
            kept_res = str(kept.resolve()).lower().rstrip("\\/") + os.sep
            if cand_res.startswith(kept_res):
                final_list[idx] = (kept, kept_cnt + cnt)
                covered = True
                break
        if not covered:
            final_list.append((cand, cnt))
    final_list.sort(key=lambda kv: -kv[1])
    return final_list


def _full_scan_status_dict() -> dict:
    with _FULL_SCAN_LOCK:
        return {"ok": True, **_FULL_SCAN_STATE}


def _start_full_local_scan() -> dict:
    with _FULL_SCAN_LOCK:
        if _FULL_SCAN_STATE["running"]:
            return {"ok": True, **_FULL_SCAN_STATE}
        _FULL_SCAN_STATE.update(
            {
                "status": "running",
                "running": True,
                "scanned_dirs": 0,
                "found_files": 0,
                "added_folders": 0,
                "total_tracks": 0,
                "current_dir": "",
                "message": "正在智能扫描本机所有音频文件...",
                "folders": [],
            }
        )

    def _worker():
        try:
            roots = _get_full_scan_roots()
            cfg = _storage.load_config()
            excluded = {str(Path(x).resolve()).lower() for x in (cfg.get("excluded_folders") or []) if x}
            archive_res = str(ARCHIVE_DIR.resolve()).lower()
            dir_hits: dict[Path, int] = {}
            scanned_dirs = 0
            found_files = 0
            last_report = 0.0

            for root_path, max_depth in roots:
                base_depth = len(root_path.parts)
                for cur_root, dirs, files in os.walk(root_path):
                    scanned_dirs += 1
                    cur_p = Path(cur_root)
                    try:
                        cur_res = str(cur_p.resolve()).lower()
                    except Exception:
                        dirs[:] = []
                        continue
                    if cur_res == archive_res or cur_res in excluded:
                        dirs[:] = []
                        continue
                    if len(cur_p.parts) - base_depth >= max_depth:
                        dirs[:] = []
                    else:
                        dirs[:] = [
                            d for d in dirs
                            if not d.startswith((".", "$", "_")) and d.lower() not in _FULL_SCAN_SKIP_DIRS
                        ]
                    now = time.time()
                    if now - last_report >= 0.2:
                        last_report = now
                        with _FULL_SCAN_LOCK:
                            _FULL_SCAN_STATE.update(
                                {
                                    "scanned_dirs": scanned_dirs,
                                    "found_files": found_files,
                                    "current_dir": str(cur_p),
                                    "message": f"正在扫描本机音频（已查 {scanned_dirs} 个目录，发现 {found_files} 首）...",
                                }
                            )
                    for f in files:
                        ext = Path(f).suffix.lower()
                        if ext not in AUDIO_EXTS or f.startswith(".") or f.endswith(".downloading") or ".tmp_" in f:
                            continue
                        try:
                            sz = (cur_p / f).stat().st_size
                        except OSError:
                            continue
                        if sz < (1_500_000 if ext in _LOSSLESS_EXTS else 500_000):
                            continue
                        found_files += 1
                        dir_hits[cur_p] = dir_hits.get(cur_p, 0) + 1

            collapsed = _collapse_music_dirs(dir_hits)
            cfg = _storage.load_config()
            existing_folders = cfg.get("folders") or []
            existing_lower = {str(Path(f["path"]).resolve()).lower() for f in existing_folders if f.get("path")}
            added_count = 0
            for folder_p, _ in collapsed:
                res_str = str(folder_p.resolve())
                res_low = res_str.lower()
                if res_low == archive_res or res_low in excluded or any(res_low.startswith(ex.rstrip("\\/") + os.sep) for ex in excluded):
                    continue
                if res_low in existing_lower or any(res_low.startswith(ex.rstrip("\\/") + os.sep) for ex in existing_lower):
                    continue
                existing_folders.append({"path": res_str, "name": folder_p.name or res_str, "auto_scanned": True})
                existing_lower.add(res_low)
                added_count += 1
            if added_count > 0:
                cfg["folders"] = existing_folders
                _storage.save_config(cfg)

            invalidate_scan_cache()
            tracks, _, _ = scan_library(force=True)
            with _FULL_SCAN_LOCK:
                _FULL_SCAN_STATE.update(
                    {
                        "status": "done",
                        "running": False,
                        "scanned_dirs": scanned_dirs,
                        "found_files": found_files,
                        "added_folders": added_count,
                        "total_tracks": len(tracks),
                        "current_dir": "",
                        "message": f"扫描完成：发现 {found_files} 首本地音频，新关联 {added_count} 个目录，曲库共 {len(tracks)} 首。",
                    }
                )
        except Exception as e:
            with _FULL_SCAN_LOCK:
                _FULL_SCAN_STATE.update({"status": "error", "running": False, "current_dir": "", "message": f"扫描出错：{e}"})

    threading.Thread(target=_worker, daemon=True).start()
    return _full_scan_status_dict()


# ===================== 音频解析与多源增量扫描 =====================
def _parse_source_info(info_path: Path) -> dict:
    res = {}
    if not info_path.exists():
        return res
    try:
        for line in info_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                res[k.strip().lower()] = v.strip()
    except Exception:
        pass
    return res


def _parse_probe_str(probe_str: str) -> dict:
    out = {}
    for part in (probe_str or "").split("|"):
        if "=" in part:
            k, v = part.split("=", 1)
            out[k.strip()] = v.strip()
    return out


def _probe_audio_cached(path: Path, st_mtime: float, st_size: int, fallback_probe: dict | None = None) -> dict:
    key = str(path.resolve())
    cached = _storage.db_get_meta(key, st_mtime, st_size)
    if cached is not None:
        return cached
    info = dict(fallback_probe or {})
    ffprobe = core.resolve_tool("ffprobe") or "ffprobe"
    try:
        res = core._run(
            [
                ffprobe, "-v", "error",
                "-show_entries", "stream=codec_type,codec_name,sample_rate,channels,bits_per_raw_sample,bit_rate:format=duration,bit_rate:format_tags=title,artist,album",
                "-of", "json", str(path),
            ],
            timeout=15,
        )
        if res.returncode == 0 and res.stdout.strip():
            data = json.loads(res.stdout)
            has_pic = False
            for s in data.get("streams") or []:
                if s.get("codec_type") == "audio":
                    for k in ("codec_name", "sample_rate", "channels", "bits_per_raw_sample"):
                        if s.get(k):
                            info[k] = s[k]
                    if s.get("bit_rate"):
                        info["bit_rate"] = s["bit_rate"]
                elif s.get("codec_type") == "video":
                    has_pic = True
            fmt = data.get("format") or {}
            if fmt.get("duration"):
                info["duration"] = fmt["duration"]
            if fmt.get("bit_rate") and not info.get("bit_rate"):
                info["bit_rate"] = fmt["bit_rate"]
            tags_lower = {k.lower(): v for k, v in (fmt.get("tags") or {}).items() if isinstance(v, str)}
            for tk in ("title", "artist", "album"):
                if tags_lower.get(tk):
                    info[f"tag_{tk}"] = tags_lower[tk]
            info["has_attached_pic"] = has_pic
    except Exception:
        pass
    _storage.db_put_meta(key, st_mtime, st_size, info)
    return info


def _quality_info(
    probe: dict,
    ext: str,
    is_lossy_platform_origin: bool = False,
    orig_codec: str = "",
) -> tuple[str, bool, bool, str]:
    """
    真实音质识别：分别识别来源音质、文件格式、采样率与位深。
    - 严禁将视频/流媒体有损音频流（AAC/Opus/MP3）转封得到的假 FLAC 标注为无损或 Hi-Res；
    - 对 B 站等平台通过原生 Hi-Res FLAC 音轨直抽（OrigCodec 为无损编码，或实测为 24-bit/≥48kHz 且码率 ≥1100kbps 的原生 FLAC）如实识别并收录至 Hi-Res 无损专区。
    返回: (display_quality, is_true_lossless, is_true_hires, source_quality_note)
    """
    codec = (probe.get("codec_name") or ext.lstrip(".")).lower()
    sr = int(probe["sample_rate"]) if str(probe.get("sample_rate") or "").isdigit() else 0
    bits = int(probe["bits_per_raw_sample"]) if str(probe.get("bits_per_raw_sample") or "").isdigit() else 0
    sr_text = f"{sr / 1000:.1f} kHz".replace(".0 kHz", " kHz") if sr else ""
    br = int(probe["bit_rate"]) // 1000 if str(probe.get("bit_rate") or "").isdigit() else 0
    orig_c = (orig_codec or "").split("(")[0].strip().lower()

    if codec in ("flac", "alac", "wav", "ape", "pcm_s16le", "pcm_s24le", "pcm_s32le"):
        fmt_name = "PCM" if codec.startswith("pcm_") else codec.upper()
        detail = f"{bits} bit / {sr_text}" if bits and sr_text else (sr_text or (f"{bits} bit" if bits else ""))
        is_hires = bits >= 24 or sr > 48000
        if is_lossy_platform_origin:
            explicit_lossless_src = orig_c in ("flac", "alac", "wav", "ape")
            explicit_lossy_src = bool(orig_c) and not explicit_lossless_src
            # 兼容存量由 BBDown 原生直抽的 24-bit/48kHz B 站 Hi-Res FLAC（有损 AAC 转封不会得到 24-bit 高码率 FLAC）
            verified_native_hires_flac = (
                not explicit_lossy_src
                and codec == "flac"
                and bits >= 24
                and sr >= 48000
                and (br == 0 or br >= 1100)
            )
            if explicit_lossless_src or verified_native_hires_flac:
                if is_hires:
                    return f"Hi-Res Lossless · {detail or '24 bit'}", True, True, "平台原生 Hi-Res 无损音轨直出"
                return f"Lossless · {detail or '16 bit'}", True, False, "平台原生无损音轨直出"
            label = f"{fmt_name} · {detail}（流媒体转封）" if detail else f"{fmt_name}（流媒体转封）"
            return label, False, False, "来源为视频/流媒体有损音频流转封，非原生无损母带"
        if is_hires:
            return f"Hi-Res Lossless · {detail or '24 bit'}", True, True, "本地高解析无损音频"
        return f"Lossless · {detail or '16 bit'}", True, False, "本地无损音频"

    parts = [codec.upper()]
    if br:
        parts.append(f"{br} kbps")
    if sr_text:
        parts.append(sr_text)
    note = "流媒体有损音频" if is_lossy_platform_origin else "本地有损音频"
    return " · ".join(parts), False, False, note


def _find_cover_in_dir(folder: Path) -> Path | None:
    for name in COVER_NAMES:
        cand = folder / name
        if cand.exists() and cand.is_file() and cand.stat().st_size > 256:
            return cand
    return None


def _track_id_for_path(audio_path: Path) -> str:
    return hashlib.sha1(str(audio_path.resolve()).lower().encode("utf-8")).hexdigest()[:12]


def _pick_display_title(audio_path: Path, src_info: dict, probe: dict, folder_name: str) -> str:
    stem = audio_path.stem.strip()
    if stem and stem.lower() not in ("audio_lossless", "raw_audio", "audio"):
        if probe.get("tag_title") and re.fullmatch(r"(track[\s_-]*\d+|\d+)", stem.lower()):
            return probe["tag_title"].strip()
        return stem
    if probe.get("tag_title"):
        return probe["tag_title"].strip()
    if src_info.get("title"):
        return src_info["title"].strip()
    m = re.match(r"^\d{4}-\d{2}-\d{2}_(.+)$", folder_name)
    return m.group(1).strip() if m else (stem or folder_name)


def _scan_root(
    root_dir: Path,
    source_type: str,
    source_id: str,
    source_label: str,
    seen_paths: set[str],
    favorites: set[str],
    play_counts: dict,
    overrides: dict,
    excluded_paths: set[str] | None = None,
    excluded_ids: set[str] | None = None,
    max_depth: int = 6,
    filter_short_sfx: bool = False,
) -> tuple[list[dict], dict[str, dict]]:
    tracks: list[dict] = []
    by_id: dict[str, dict] = {}
    if not root_dir.exists() or not root_dir.is_dir():
        return tracks, by_id

    track_meta_map = _storage.db_get_all_track_metadata()
    base_depth = len(root_dir.parts)
    for cur_root, dirs, files in os.walk(root_dir):
        cur_path = Path(cur_root)
        if len(cur_path.parts) - base_depth >= max_depth:
            dirs[:] = []
        else:
            dirs[:] = [d for d in dirs if not d.startswith((".", "_")) and d.lower() not in SKIP_DIR_NAMES]

        audio_files = [
            cur_path / f
            for f in files
            if Path(f).suffix.lower() in AUDIO_EXTS and not f.endswith(".downloading") and not f.startswith(".") and ".tmp_" not in f
        ]
        if not audio_files:
            continue

        src_info = _parse_source_info(cur_path / "source_info.txt")
        fallback_probe = _parse_probe_str(src_info.get("probe", ""))
        dir_cover = _find_cover_in_dir(cur_path)
        timeline_file = cur_path / "transcript_timeline.txt"
        clean_md_file = cur_path / "transcript_clean.md"
        has_timeline = timeline_file.exists() and timeline_file.stat().st_size > 10
        has_clean_md = clean_md_file.exists() and clean_md_file.stat().st_size > 10

        platform = source_label
        if source_type == "archive":
            try:
                rel_parts = cur_path.relative_to(ARCHIVE_DIR).parts
                platform = rel_parts[0] if rel_parts else "04_其它"
            except ValueError:
                platform = "04_其它"

        for af in audio_files:
            try:
                resolved_key = str(af.resolve()).lower()
                if resolved_key in seen_paths:
                    continue
                st = af.stat()
            except OSError:
                continue
            if st.st_size < 1024:
                continue
            if filter_short_sfx and st.st_size < (1_500_000 if af.suffix.lower() in _LOSSLESS_EXTS else 500_000):
                continue
            seen_paths.add(resolved_key)
            if excluded_paths and resolved_key in excluded_paths:
                continue
            tid = _track_id_for_path(af)
            if excluded_ids and tid in excluded_ids:
                continue

            probe = _probe_audio_cached(af, st.st_mtime, st.st_size, fallback_probe=fallback_probe)
            ov = overrides.get(tid) or {}
            tmeta = track_meta_map.get(tid) or {}
            raw_title_val = src_info.get("origtitle") or _pick_display_title(af, src_info, probe, cur_path.name)
            raw_artist_val = src_info.get("artist") or probe.get("tag_artist") or ""
            raw_album_val = probe.get("tag_album") or ("" if source_type == "archive" else cur_path.name)
            parsed_info = _rec.parse_and_clean_track_info(
                raw_title=raw_title_val,
                raw_artist=raw_artist_val,
                raw_album=raw_album_val,
                filename=af.name,
                source_url=src_info.get("url") or "",
            )

            if tmeta.get("user_locked") or ov:
                title = (ov.get("title") or tmeta.get("canonical_title") or parsed_info["display_title"]).strip()
                artist = (ov.get("artist") if "artist" in ov else (tmeta.get("canonical_artist") or parsed_info["canonical_artist"])).strip()
                album = (ov.get("album") if "album" in ov else (tmeta.get("canonical_album") or parsed_info["canonical_album"])).strip()
            else:
                title = (tmeta.get("canonical_title") or parsed_info["display_title"]).strip()
                artist = (tmeta.get("canonical_artist") if tmeta else parsed_info["canonical_artist"]).strip()
                album = (tmeta.get("canonical_album") or parsed_info["canonical_album"]).strip()

            try:
                duration = float(probe.get("duration") or 0.0)
            except Exception:
                duration = 0.0

            archived = src_info.get("archived") or datetime.fromtimestamp(st.st_mtime).isoformat(timespec="seconds")
            archived_ts = st.st_mtime
            if src_info.get("archived"):
                try:
                    archived_ts = datetime.fromisoformat(src_info["archived"]).timestamp()
                except Exception:
                    archived_ts = st.st_mtime

            src_url = src_info.get("url") or ""
            is_video_origin = bool(
                re.search(r"(?:bilibili\.com|b23\.tv|youtube\.com|youtu\.be|douyin\.com|tiktok\.com|soundcloud\.com)", src_url, re.I)
            ) or (
                source_type == "archive"
                and (
                    any(tok in (platform or "") for tok in ("B站", "抖音", "TikTok", "YouTube", "SoundCloud"))
                    or any(tok in str(cur_path) for tok in ("01_B站", "02_抖音", "03_TikTok"))
                )
            )

            quality_text, is_lossless, is_hires, quality_note = _quality_info(
                probe,
                af.suffix.lower(),
                is_lossy_platform_origin=is_video_origin,
                orig_codec=src_info.get("origcodec") or "",
            )
            sr_val = int(probe["sample_rate"]) if str(probe.get("sample_rate") or "").isdigit() else 0
            bits_val = int(probe["bits_per_raw_sample"]) if str(probe.get("bits_per_raw_sample") or "").isdigit() else 0
            br_val = int(probe["bit_rate"]) // 1000 if str(probe.get("bit_rate") or "").isdigit() else 0
            quality_rank = (3000000 if is_hires else (2000000 if is_lossless else 1000000)) + bits_val * 10000 + sr_val + br_val

            # 严格 5 级专辑封面优先级（彻底禁止视频缩略图自动充当正式专辑封面）：
            # 1) 用户手动指定 (user_manual) -> 2) 可靠原版专辑封面 (authorized_release / local_verified)
            # 3) 本地音频内嵌封面 (embedded_verified) -> 4) 个性化艺术封面 (generated_art) -> 5) 品牌默认封面 (brand_default)
            override_cover = CACHE_DIR / "custom_covers" / f"{tid}.jpg"
            auto_cover = CACHE_DIR / "auto_covers" / f"{tid}.jpg"
            dir_cover_landscape = _media.is_landscape_image(dir_cover) if dir_cover else False
            dir_is_video_thumb = _rec.is_video_thumbnail_cover(
                src_url, source_type, dir_cover, dir_cover_landscape, tmeta.get("cover_source") or ""
            )

            resolved_cover = None
            cover_source = "brand_default"
            use_attached_pic = False
            if override_cover.exists() and override_cover.stat().st_size > 256:
                resolved_cover = override_cover
                cover_source = "user_manual"
            elif probe.get("has_attached_pic") and not is_video_origin:
                use_attached_pic = True
                cover_source = "embedded_verified"
            elif auto_cover.exists() and auto_cover.stat().st_size > 256 and not _media.is_landscape_image(auto_cover):
                resolved_cover = auto_cover
                cover_source = "authorized_release"
            elif dir_cover and dir_cover.exists() and (dir_cover.parent / ".cover_authorized").exists() and not dir_cover_landscape:
                resolved_cover = dir_cover
                cover_source = "authorized_release"
            elif dir_cover and dir_cover.exists() and not dir_is_video_thumb and not dir_cover_landscape:
                resolved_cover = dir_cover
                cover_source = "local_verified"
            elif probe.get("has_attached_pic") and (cur_path / ".cover_authorized").exists():
                use_attached_pic = True
                cover_source = "embedded_verified"

            has_cover = bool(resolved_cover or use_attached_pic)
            cover_is_landscape = bool(dir_cover_landscape and not has_cover)

            custom_lrc = CACHE_DIR / "lyrics" / f"{tid}.custom.lrc"
            cached_lrc = CACHE_DIR / "lyrics" / f"{tid}.lrc"
            sidecar_lrc = af.with_suffix(".lrc")
            lyrics_source = "none"
            if custom_lrc.exists() and custom_lrc.stat().st_size > 10:
                lyrics_source = "custom_lrc"
            elif sidecar_lrc.exists() and sidecar_lrc.stat().st_size > 10:
                lyrics_source = "lrc"
            elif cached_lrc.exists() and cached_lrc.stat().st_size > 10:
                lyrics_source = "lrclib"
            has_lrc = lyrics_source != "none"

            public_item = {
                "id": tid,
                "title": title,
                "orig_title": raw_title_val,
                "raw_uploader": parsed_info["raw_uploader"],
                "artist": artist,
                "album": album,
                "version_tag": tmeta.get("version_tag") or parsed_info["version_tag"],
                "is_variant": bool(tmeta.get("is_variant") if tmeta else parsed_info["is_variant"]),
                "match_confidence": tmeta.get("match_confidence") or "none",
                "match_status": tmeta.get("match_status") or ("user_locked" if tmeta.get("user_locked") else "unmatched"),
                "user_locked": bool(tmeta.get("user_locked") or ov),
                "cover_locked": bool(tmeta.get("cover_locked") or cover_source == "user_manual"),
                "cover_source": "video_thumbnail" if (not has_cover and dir_is_video_thumb) else cover_source,
                "source_type": source_type,
                "source_id": source_id,
                "source_label": source_label,
                "platform": platform,
                "filename": af.name,
                "file_path": str(af),
                "ext": af.suffix.lower().lstrip("."),
                "size_bytes": st.st_size,
                "duration": round(duration, 2),
                "quality": quality_text,
                "quality_note": quality_note,
                "quality_rank": quality_rank,
                "sample_rate": sr_val,
                "bit_depth": bits_val,
                "bitrate_kbps": br_val,
                "is_lossless": is_lossless,
                "is_hires": is_hires,
                "codec": (probe.get("codec_name") or af.suffix.lower().lstrip(".")).upper(),
                "archived": archived,
                "added_at": archived_ts,
                "url": src_url,
                "has_cover": has_cover,
                "cover_is_landscape": cover_is_landscape,
                "art_seed": int((overrides.get("_art_seeds") or {}).get(tid, 0)),
                "art_disabled": tid in (overrides.get("_art_disabled") or []),
                "lyrics_source": lyrics_source,
                "has_lyrics": has_lrc or has_timeline or has_clean_md,
                "has_timeline": has_lrc or has_timeline,
                "favorite": tid in favorites,
                "play_count": int(play_counts.get(tid, 0)),
            }
            internal_item = {
                **public_item,
                "_path": af,
                "_dir": cur_path,
                "_cover": resolved_cover,
                "_has_attached_pic": bool(use_attached_pic),
                "_timeline": timeline_file if has_timeline else None,
                "_clean_md": clean_md_file if has_clean_md else None,
                "_mtime": st.st_mtime,
                "_archived_ts": archived_ts,
            }
            tracks.append(public_item)
            by_id[tid] = internal_item

    return tracks, by_id


def scan_library(force: bool = False) -> tuple[list[dict], dict[str, dict], list[dict]]:
    drives = _devices.detect_removable_drives()
    drives_sig = "|".join(f"{d['drive']}:{d['label']}" for d in drives)
    now = time.time()

    with _SCAN_CACHE_LOCK:
        if not force and (now - _SCAN_CACHE["ts"] < 4.0) and _SCAN_CACHE["drives_sig"] == drives_sig:
            return _SCAN_CACHE["tracks"], _SCAN_CACHE["by_id"], _SCAN_CACHE["drives"]

    ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    cfg = _storage.load_config()
    user_data = _storage.load_user_data()
    favorites = set(user_data.get("favorites") or [])
    play_counts = user_data.get("play_counts") or {}
    overrides = dict(user_data.get("overrides") or {})
    overrides["_art_seeds"] = user_data.get("art_seeds") or {}
    overrides["_art_disabled"] = user_data.get("art_disabled") or []
    excluded_entries = user_data.get("excluded_tracks") or []
    excluded_paths = {str(Path(x["path"]).resolve()).lower() for x in excluded_entries if isinstance(x, dict) and x.get("path")}
    excluded_ids = {str(x.get("id") or "") for x in excluded_entries if isinstance(x, dict) and x.get("id")}

    seen_paths: set[str] = set()
    all_tracks: list[dict] = []
    all_by_id: dict[str, dict] = {}

    t1, b1 = _scan_root(ARCHIVE_DIR, "archive", "archive", "我的音乐库", seen_paths, favorites, play_counts, overrides, excluded_paths=excluded_paths, excluded_ids=excluded_ids)
    all_tracks.extend(t1)
    all_by_id.update(b1)

    for folder in cfg.get("folders") or []:
        fpath = Path(folder.get("path") or "")
        fname = (folder.get("name") or fpath.name or str(fpath)).strip()
        if not fpath.exists() or not fpath.is_dir():
            continue
        t2, b2 = _scan_root(
            fpath, "folder", str(fpath.resolve()), fname, seen_paths, favorites, play_counts, overrides,
            excluded_paths=excluded_paths, excluded_ids=excluded_ids, filter_short_sfx=bool(folder.get("auto_scanned")),
        )
        all_tracks.extend(t2)
        all_by_id.update(b2)

    drives_with_count = []
    if cfg.get("scan_usb", True):
        for d in drives:
            t3, b3 = _scan_root(
                Path(d["root"]), "usb", d["drive"], d["display_name"], seen_paths, favorites, play_counts, overrides,
                excluded_paths=excluded_paths, excluded_ids=excluded_ids, max_depth=5,
            )
            all_tracks.extend(t3)
            all_by_id.update(b3)
            drives_with_count.append({**d, "track_count": len(t3)})
    else:
        drives_with_count = [{**d, "track_count": 0} for d in drives]

    added_pairs = [
        (str(all_by_id[t["id"]]["_path"].resolve()).lower(), float(all_by_id[t["id"]].get("_archived_ts") or time.time()))
        for t in all_tracks
        if t["id"] in all_by_id
    ]
    added_map = _storage.db_get_or_record_added_map(added_pairs)
    for t in all_tracks:
        internal = all_by_id.get(t["id"])
        if internal:
            p_key = str(internal["_path"].resolve()).lower()
            real_ts = added_map.get(p_key, t["added_at"])
            t["added_at"] = round(real_ts, 3)
            t["added_iso"] = datetime.fromtimestamp(real_ts).isoformat(timespec="seconds")
            internal["added_at"] = t["added_at"]
            internal["added_iso"] = t["added_iso"]

    all_tracks.sort(key=lambda t: (t.get("added_at") or 0, t.get("archived") or ""), reverse=True)

    with _SCAN_CACHE_LOCK:
        _SCAN_CACHE.update({"ts": time.time(), "drives_sig": drives_sig, "tracks": all_tracks, "by_id": all_by_id, "drives": drives_with_count})

    # 后台分批预生成缺失封面的个性化液态艺术封面（单批最多 12 首，绝不阻塞主界面）
    _art_cover.enqueue_background_art_generation(
        all_by_id.values(),
        seeds=user_data.get("art_seeds") or {},
        max_batch=12,
    )

    return all_tracks, all_by_id, drives_with_count


def _build_smart_playlists(tracks: list[dict], user_data: dict) -> list[dict]:
    """
    完全基于真实本地曲库与播放历史生成智能歌单。
    无实际数据的分类不返回，绝不制造虚假播放数据。
    """
    if not tracks:
        return []
    now = time.time()
    cutoff_30d = now - 30 * 86400
    today = datetime.fromtimestamp(now)
    today_md = (today.month, today.day)
    hist = _storage.db_get_play_history_summary()

    # 1) 最近入库（按真实入库时间降序 Top 40）
    recent_added = [t["id"] for t in sorted(tracks, key=lambda x: float(x.get("added_at") or 0), reverse=True)[:40]]

    # 2) 最近常听（近 30 天有真实播放记录，按次数降序）
    recent_played_pairs = [
        (t["id"], hist[t["id"]]["recent_30d"], hist[t["id"]]["last_played"])
        for t in tracks
        if t["id"] in hist and hist[t["id"]]["recent_30d"] > 0
    ]
    recent_played_pairs.sort(key=lambda x: (x[1], x[2]), reverse=True)
    recent_frequent = [x[0] for x in recent_played_pairs[:40]]

    # 3) 遗忘的收藏（已收藏但超过 30 天未播或从未播放）
    forgotten_favs = [
        t["id"]
        for t in tracks
        if t.get("favorite")
        and (t["id"] not in hist or hist[t["id"]]["last_played"] < cutoff_30d)
    ]

    # 4) 从未播放（总播放次数为 0）
    never_played = [
        t["id"]
        for t in tracks
        if int(t.get("play_count") or 0) == 0 and (t["id"] not in hist)
    ]

    # 5) 夜间常听（22:00-05:59 有播放记录，按夜间次数降序）
    night_pairs = [
        (t["id"], hist[t["id"]]["night_plays"])
        for t in tracks
        if t["id"] in hist and hist[t["id"]]["night_plays"] > 0
    ]
    night_pairs.sort(key=lambda x: x[1], reverse=True)
    night_frequent = [x[0] for x in night_pairs[:40]]

    # 6) 那年今日（往年同月同日入库或播放过）
    on_this_day = []
    for t in tracks:
        tid = t["id"]
        hit = bool(tid in hist and hist[tid].get("on_this_day"))
        if not hit and t.get("added_at"):
            try:
                dt = datetime.fromtimestamp(float(t["added_at"]))
                if dt.year < today.year and (dt.month, dt.day) == today_md:
                    hit = True
            except Exception:
                pass
        if hit:
            on_this_day.append(tid)

    # 7) 待整理音乐（缺失正式封面 / 视频缩略图 / 无歌手 / 歌名含平台杂质）
    needs_organize = []
    for t in tracks:
        if (
            t.get("cover_source") in ("video_thumbnail", "brand_default")
            or not t.get("has_cover")
            or not (t.get("artist") or "").strip()
            or _rec.is_channel_uploader(t.get("artist") or "")
        ):
            needs_organize.append(t["id"])

    defs = [
        ("smart:recent_added", "最近入库", recent_added),
        ("smart:recent_frequent", "最近常听", recent_frequent),
        ("smart:forgotten_favs", "遗忘的收藏", forgotten_favs),
        ("smart:never_played", "从未播放", never_played),
        ("smart:night_frequent", "夜间常听", night_frequent),
        ("smart:on_this_day", "那年今日", on_this_day),
        ("smart:needs_organize", "待整理音乐", needs_organize),
    ]
    return [
        {"id": sid, "name": name, "track_ids": tids, "count": len(tids), "is_smart": True}
        for sid, name, tids in defs
        if tids
    ]


def _delete_track_and_local_files(track: dict, mode: str = "recycle", confirm_permanent: bool = False) -> dict:
    res = _lib_ops.delete_single_track_safe(
        track=track,
        archive_dir=ARCHIVE_DIR,
        cache_dir=CACHE_DIR,
        audio_exts=AUDIO_EXTS,
        db_delete_fn=_storage.db_delete_meta,
        mode=mode,
        confirm_permanent=confirm_permanent,
    )
    if not res.get("ok"):
        return res
    data = _storage.load_user_data()
    _lib_ops.purge_tracks_from_user_data(data, {track["id"]})
    _storage.save_user_data(data)
    invalidate_scan_cache()
    return res


def _append_tracks_to_playlist(track_ids: list[str], target_playlist_id: str = "") -> tuple[str, str]:
    """将新获取的歌曲加入目标歌单；若未指定则自动加入/创建「最近获取」歌单。"""
    clean_ids = [tid for tid in dict.fromkeys(track_ids) if tid]
    if not clean_ids:
        return "", ""
    data = _storage.load_user_data()
    playlists = data.get("playlists") or []
    target_pl = None
    if target_playlist_id:
        target_pl = next((p for p in playlists if p.get("id") == target_playlist_id), None)
    if target_pl is None:
        target_pl = next((p for p in playlists if p.get("name") == "最近获取"), None)
    if target_pl is None:
        target_pl = {
            "id": f"pl_{uuid.uuid4().hex[:8]}",
            "name": "最近获取",
            "track_ids": [],
        }
        playlists.insert(0, target_pl)
    existing = [x for x in (target_pl.get("track_ids") or []) if x not in clean_ids]
    target_pl["track_ids"] = clean_ids + existing
    data["playlists"] = playlists
    _storage.save_user_data(data)
    return str(target_pl.get("id") or ""), str(target_pl.get("name") or "最近获取")


def _start_extract_task(
    raw_text: str,
    transcribe: bool,
    all_pages: bool = False,
    override_meta: dict | None = None,
    target_playlist_id: str = "",
    candidate_title: str = "",
    candidate_uploader: str = "",
) -> dict:
    task_id = uuid.uuid4().hex[:10]
    task = {
        "id": task_id,
        "status": "running",
        "transcribe": transcribe,
        "all_pages": all_pages,
        "created_at": datetime.now().strftime("%H:%M:%S"),
        "logs": [],
        "results": [],
        "added_track_ids": [],
        "playlist_id": "",
        "playlist_name": "",
        "error": "",
    }
    with _TASKS_LOCK:
        _TASKS[task_id] = task
        if len(_TASKS) > 20:
            _TASKS.pop(list(_TASKS.keys())[0], None)

    def _append_log(msg: str):
        with _TASKS_LOCK:
            task["logs"].append(msg)

    def _worker():
        try:
            before_tracks, _, _ = scan_library(force=False)
            before_ids = {t["id"] for t in before_tracks}
            resolved_override = dict(override_meta) if isinstance(override_meta, dict) else None
            # 若没有确切来源覆盖（如音乐分享链接/听歌识曲），则以用户实际点击的候选视频标题为准精准解析歌名、作者与高清封面
            if candidate_title and not (resolved_override and resolved_override.get("exact_match")):
                c_title, c_artist = core.parse_candidate_title(candidate_title, candidate_uploader)
                if c_title:
                    it_hit = core.lookup_itunes_track_meta(c_title, c_artist, strict=True)
                    resolved_override = {
                        "title": (it_hit or {}).get("title") or c_title,
                        "artist": (it_hit or {}).get("artist") or c_artist,
                        "cover_url": (it_hit or {}).get("cover_url") or "",
                    }
            model = None
            if transcribe:
                with _WHISPER_LOCK:
                    global _WHISPER_MODEL
                    if _WHISPER_MODEL is None:
                        _WHISPER_MODEL = core.init_whisper_model()
                    model = _WHISPER_MODEL
            details = core.process_url(
                model, raw_text, log_fn=_append_log, skip_transcribe=not transcribe,
                return_details=True, all_pages=all_pages, override_meta=resolved_override,
            )
            invalidate_scan_cache()
            after_tracks, after_by_id, _ = scan_library(force=True)
            added_ids: list[str] = []
            for d in (details or []):
                if not d.get("ok"):
                    continue
                for key in ("audio_path", "output_path", "file_path", "path"):
                    cand = d.get(key)
                    if cand:
                        try:
                            tid = _track_id_for_path(Path(cand))
                            if tid in after_by_id and tid not in added_ids:
                                added_ids.append(tid)
                        except Exception:
                            pass
            for t in after_tracks:
                if t["id"] not in before_ids and t["id"] not in added_ids:
                    added_ids.append(t["id"])

            pl_id, pl_name = "", ""
            if added_ids:
                pl_id, pl_name = _append_tracks_to_playlist(added_ids, target_playlist_id=target_playlist_id)
                invalidate_scan_cache()

                def _bg_enrich_added(targets: list[dict]):
                    changed = False
                    for tr_new in targets:
                        try:
                            if not tr_new.get("has_cover") or tr_new.get("cover_is_landscape"):
                                if _media.fetch_itunes_cover(tr_new, force=True, invalidate_fn=None):
                                    changed = True
                            if _media.fetch_lrclib_lyrics(tr_new, force=False, invalidate_fn=None):
                                changed = True
                        except Exception:
                            pass
                    if changed:
                        invalidate_scan_cache()

                enrich_targets = [after_by_id[t] for t in added_ids if t in after_by_id]
                if enrich_targets:
                    threading.Thread(target=_bg_enrich_added, args=(enrich_targets,), daemon=True).start()

            with _TASKS_LOCK:
                task["results"] = details
                task["added_track_ids"] = added_ids
                task["playlist_id"] = pl_id
                task["playlist_name"] = pl_name
                if details and all(d.get("ok") for d in details):
                    task["status"] = "done"
                elif details and any(d.get("ok") for d in details):
                    task["status"] = "partial"
                else:
                    task["status"] = "error"
                    task["error"] = details[0].get("error", "获取失败，请更换音源或稍后重试") if details else "未检测到有效音频来源"
        except Exception as e:
            with _TASKS_LOCK:
                task["status"] = "error"
                task["error"] = str(e) or "获取过程发生异常"
                task["logs"].append(f"[错误] {e}")

    threading.Thread(target=_worker, daemon=True).start()
    return task


# ===================== HTTP 路由处理器 =====================
class MusicStationHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format, *args):
        if sys.stderr is not None and args and len(args) >= 2 and str(args[1]).startswith(("4", "5")):
            try:
                sys.stderr.write(f"[HTTP] {self.address_string()} - {format % args}\n")
            except Exception:
                pass

    def _read_json_body(self, limit: int = 12 * 1024 * 1024) -> dict:
        cl = int(self.headers.get("Content-Length") or "0")
        self._body_consumed = True
        if cl <= 0:
            return {}
        raw = self.rfile.read(min(cl, limit))
        try:
            return json.loads(raw.decode("utf-8"))
        except Exception:
            return {}

    def _send_json(self, obj, status: int = 200, close_conn: bool = False):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        if close_conn:
            self.send_header("Connection", "close")
            self.close_connection = True
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
                pass

    def _send_error_json(self, status: int, message: str, error_code: str = "", error_params: dict | None = None):
        if (
            status in (400, 401, 403, 405)
            and self.command in ("POST", "PUT", "PATCH")
            and not getattr(self, "_body_consumed", False)
        ):
            try:
                cl = int(self.headers.get("Content-Length") or "0")
                if 0 < cl <= 65536:
                    self.rfile.read(cl)
                    self._body_consumed = True
            except Exception:
                pass
        payload = {"ok": False, "error": message}
        if error_code:
            payload["error_code"] = error_code
        if error_params:
            payload["error_params"] = error_params
        self._send_json(payload, status=status, close_conn=(status in (400, 401, 403, 405)))

    def _serve_file_with_range(self, file_path: Path, content_type: str, download_name: str | None = None, cache_control: str = "public, max-age=3600"):
        if not file_path.exists() or not file_path.is_file():
            self._send_error_json(404, "文件不存在", error_code="FILE_NOT_FOUND")
            return
        file_size = file_path.stat().st_size
        range_header = self.headers.get("Range")
        start, end = 0, file_size - 1
        status = HTTPStatus.OK

        if range_header and range_header.startswith("bytes="):
            try:
                spec = range_header.split("=", 1)[1].split(",", 1)[0].strip()
                s_part, e_part = spec.split("-", 1)
                if s_part == "":
                    start = max(0, file_size - int(e_part))
                    end = file_size - 1
                else:
                    start = int(s_part)
                    end = int(e_part) if e_part else file_size - 1
                if start >= file_size or start < 0 or end < start:
                    self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                    self.send_header("Content-Range", f"bytes */{file_size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                end = min(end, file_size - 1)
                status = HTTPStatus.PARTIAL_CONTENT
            except Exception:
                start, end, status = 0, file_size - 1, HTTPStatus.OK

        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        self.send_header("Cache-Control", cache_control)
        if status == HTTPStatus.PARTIAL_CONTENT:
            self.send_header("Content-Range", f"bytes {start}-{end}/{file_size}")
        if download_name:
            ascii_fallback = re.sub(r"[^\x20-\x7e]", "_", download_name)
            encoded = urllib.parse.quote(download_name)
            self.send_header("Content-Disposition", f'attachment; filename="{ascii_fallback}"; filename*=UTF-8\'\'{encoded}')
        self.end_headers()
        if self.command == "HEAD":
            return

        try:
            with open(file_path, "rb") as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(256 * 1024, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass

    def _serve_static(self, rel_path: str):
        safe_rel = rel_path.lstrip("/") or "index.html"
        target = (WEB_UI_DIR / safe_rel).resolve()
        if not str(target).startswith(str(WEB_UI_DIR.resolve())) or not target.exists() or not target.is_file():
            self._send_error_json(404, "页面资源不存在")
            return
        ctype, _ = mimetypes.guess_type(str(target))
        overrides = {
            ".js": "application/javascript; charset=utf-8",
            ".css": "text/css; charset=utf-8",
            ".html": "text/html; charset=utf-8",
            ".json": "application/manifest+json; charset=utf-8",
            ".svg": "image/svg+xml",
            ".webp": "image/webp",
        }
        self._serve_file_with_range(target, overrides.get(target.suffix, ctype or "application/octet-stream"), cache_control="no-cache")

    def do_HEAD(self):
        self.do_GET()

    def do_DELETE(self):
        parsed = urllib.parse.urlparse(self.path)
        auth = _share_auth.authorize_request(self, "DELETE", parsed.path, urllib.parse.parse_qs(parsed.query))
        if not auth["allowed"]:
            return
        if parsed.path.startswith("/api/preview/session/"):
            pid = parsed.path.split("/api/preview/session/", 1)[1].strip("/")
            _preview.release_preview_session(pid)
            self._send_json({"ok": True})
            return
        self._send_error_json(405, "请使用 POST 安全删除接口", error_code="METHOD_NOT_ALLOWED")

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        auth = _share_auth.authorize_request(self, "GET", path, qs)
        if not auth["allowed"]:
            return
        is_guest = auth["role"] == "guest"

        if path == "/api/share/status":
            lan_ips = _devices.detect_lan_ips()
            port = self.server.server_port
            lan_urls = [f"http://{ip}:{port}" for ip in lan_ips] or [f"http://127.0.0.1:{port}"]
            self._send_json({"ok": True, **_share_auth.share_status_dict(lan_urls)})
            return

        if path == "/api/tunnel/status":
            self._send_json(_share_auth.tunnel_status_dict())
            return

        if path == "/api/addon/ocr/status":
            self._send_json(_ocr_addon_status())
            return

        if path == "/api/addon/shazam/status":
            self._send_json(_shazam_addon_status())
            return

        if path == "/api/scan/all/status":
            self._send_json(_full_scan_status_dict())
            return

        if path == "/api/qr":
            target_text = (qs.get("text") or [""])[0].strip()
            if not target_text:
                lan_ips = _devices.detect_lan_ips()
                port = self.server.server_port
                lan_urls = [f"http://{ip}:{port}" for ip in lan_ips] or [f"http://127.0.0.1:{port}"]
                st = _share_auth.share_status_dict(lan_urls)
                target_text = (st["lan_share_urls"][0] if st["lan_share_urls"] else lan_urls[0])
            try:
                import segno
                qr = segno.make(target_text, error="m")
                buf = io.BytesIO()
                qr.save(buf, kind="svg", scale=7, border=2, dark="#18181b", light="#ffffff", xmldecl=False)
                svg_bytes = buf.getvalue()
                self.send_response(200)
                self.send_header("Content-Type", "image/svg+xml; charset=utf-8")
                self.send_header("Content-Length", str(len(svg_bytes)))
                self.send_header("Cache-Control", "no-store")
                self.end_headers()
                if self.command != "HEAD":
                    self.wfile.write(svg_bytes)
            except Exception as e:
                self._send_error_json(500, f"二维码生成失败：{e}")
            return

        if path == "/api/info":
            if is_guest:
                wan_q = _share_auth.get_wan_quality()
                self._send_json(
                    {
                        "name": "LiquidMusic",
                        "version": APP_VERSION,
                        "role": "guest",
                        "guest_mode": True,
                        "share_scope": auth["scope"],
                        "guest_can_extract": False,
                        "allow_download": bool(auth["allow_download"]),
                        "wan_mode": "readonly",
                        "wan_quality": wan_q,
                        "has_custom_default_cover": (CACHE_DIR / "custom_default_cover.webp").exists(),
                        "permissions": {
                            "browse": True,
                            "search": True,
                            "play": True,
                            "lyrics": True,
                            "local_queue": True,
                            "download": bool(auth["allow_download"]),
                            "delete": False,
                            "edit_metadata": False,
                            "modify_playlists": False,
                            "modify_favorites": False,
                            "manage_folders": False,
                            "manage_settings": False,
                            "clear_cache": False,
                        },
                        "lan_urls": [],
                        "local_url": "",
                    }
                )
                return

            lan_ips = _devices.detect_lan_ips()
            port = self.server.server_port
            lan_urls = [f"http://{ip}:{port}" for ip in lan_ips]
            share_info = _share_auth.share_status_dict(lan_urls or [f"http://127.0.0.1:{port}"])
            self._send_json(
                {
                    "name": "LiquidMusic",
                    "version": APP_VERSION,
                    "role": auth["role"],
                    "guest_mode": False,
                    "share_scope": auth["scope"],
                    "allow_download": bool(auth["allow_download"]),
                    "permissions": {
                        "browse": True,
                        "search": True,
                        "play": True,
                        "lyrics": True,
                        "local_queue": True,
                        "download": bool(auth["allow_download"]),
                        "delete": True,
                        "edit_metadata": True,
                        "modify_playlists": True,
                        "modify_favorites": True,
                        "manage_folders": True,
                        "manage_settings": True,
                        "clear_cache": True,
                    },
                    "archive_dir": str(ARCHIVE_DIR),
                    "port": port,
                    "platform": sys.platform,
                    "lan_urls": lan_urls,
                    "local_url": f"http://127.0.0.1:{port}",
                    "ocr_installed": _is_ocr_installed(),
                    "shazam_installed": _is_shazam_installed(),
                    "ffmpeg_ready": bool(core.resolve_tool("ffmpeg")),
                    "fpcalc_available": bool(_rec.resolve_fpcalc()),
                    "has_custom_default_cover": (CACHE_DIR / "custom_default_cover.webp").exists(),
                    "share": share_info,
                    "tunnel": share_info["tunnel"],
                }
            )
            return

        if path == "/api/library":
            force = (not is_guest) and ((qs.get("force") or [""])[0] in ("1", "true"))
            tracks, _, drives = scan_library(force=force)
            cfg = _storage.load_config()
            user_data = _storage.load_user_data()
            smart_pls = _build_smart_playlists(tracks, user_data)
            if is_guest:
                safe_tracks = [{k: v for k, v in t.items() if k not in ("file_path", "source_id")} for t in tracks]
                self._send_json(
                    {
                        "tracks": safe_tracks,
                        "total": len(safe_tracks),
                        "role": "guest",
                        "guest_mode": True,
                        "drives": [],
                        "folders": [],
                        "archive_dir": "",
                        "suggested_folders": [],
                        "playlists": user_data.get("playlists") or [],
                        "smart_playlists": smart_pls,
                    }
                )
                return
            self._send_json(
                {
                    "tracks": tracks,
                    "total": len(tracks),
                    "role": "admin",
                    "guest_mode": False,
                    "drives": drives,
                    "folders": cfg.get("folders") or [],
                    "archive_dir": str(ARCHIVE_DIR),
                    "suggested_folders": _devices.suggested_system_folders(),
                    "playlists": user_data.get("playlists") or [],
                    "smart_playlists": smart_pls,
                }
            )
            return

        if path == "/api/tracks":
            force = (not is_guest) and ((qs.get("force") or [""])[0] in ("1", "true"))
            tracks, _, _ = scan_library(force=force)
            if is_guest:
                tracks = [{k: v for k, v in t.items() if k not in ("file_path", "source_id")} for t in tracks]
            self._send_json({"tracks": tracks, "total": len(tracks)})
            return

        if path == "/api/drives":
            _, _, drives = scan_library(force=False)
            self._send_json({"drives": drives})
            return

        if path == "/api/folders":
            cfg = _storage.load_config()
            self._send_json({"archive_dir": str(ARCHIVE_DIR), "folders": cfg.get("folders") or [], "suggested": _devices.suggested_system_folders()})
            return

        if path == "/api/playlists":
            user_data = _storage.load_user_data()
            self._send_json({"playlists": user_data.get("playlists") or []})
            return

        if path == "/api/tracks/excluded":
            user_data = _storage.load_user_data()
            items = [
                {**item, "exists": bool(item.get("path") and Path(item["path"]).exists())}
                for item in (user_data.get("excluded_tracks") or [])
                if isinstance(item, dict)
            ]
            self._send_json({"ok": True, "excluded_tracks": items, "total": len(items)})
            return

        if path == "/api/covers/default/custom":
            custom_def = CACHE_DIR / "custom_default_cover.webp"
            if not custom_def.exists():
                self._send_error_json(404, "尚未设置自定义默认封面")
                return
            self._serve_file_with_range(custom_def, "image/webp", cache_control="no-cache")
            return

        if path.startswith("/api/organizer/status/"):
            job_id = path.split("/api/organizer/status/", 1)[1].strip("/")
            job = _organizer.get_organize_job(job_id)
            if not job:
                self._send_error_json(404, "整理任务不存在")
                return
            self._send_json({"ok": True, "job": job})
            return

        if path == "/api/settings/library":
            cfg = _storage.load_config()
            user_data = _storage.load_user_data()
            _, _, drives = scan_library(force=False)
            excluded_tracks = [
                {**item, "exists": bool(item.get("path") and Path(item["path"]).exists())}
                for item in (user_data.get("excluded_tracks") or [])
                if isinstance(item, dict)
            ]
            self._send_json(
                {
                    "ok": True,
                    "archive_dir": str(ARCHIVE_DIR),
                    "folders": cfg.get("folders") or [],
                    "drives": drives,
                    "scan_usb": bool(cfg.get("scan_usb", True)),
                    "excluded_folders": cfg.get("excluded_folders") or [],
                    "excluded_tracks": excluded_tracks,
                    "cache": _lib_ops.calculate_cache_stats(CACHE_DIR),
                    "fpcalc_available": bool(_rec.resolve_fpcalc()),
                    "acoustid_configured": bool(cfg.get("acoustid_api_key") or os.environ.get("LIQUIDMUSIC_ACOUSTID_KEY")),
                    "has_custom_default_cover": (CACHE_DIR / "custom_default_cover.webp").exists(),
                    "has_organize_undo": _organizer.UNDO_FILE.exists(),
                    "cookie_settings": core.cookie_status_summary(),
                }
            )
            return

        if path.startswith("/api/batch-tasks/"):
            task_id = path.split("/api/batch-tasks/", 1)[1].strip("/")
            task = _lib_ops.get_batch_task(task_id)
            if not task:
                self._send_error_json(404, "批处理任务不存在", error_code="TASK_NOT_FOUND")
                return
            self._send_json({"ok": True, "task": task})
            return

        if path.startswith("/api/stream/"):
            tid = path.split("/api/stream/", 1)[1].strip("/")
            _, by_id, _ = scan_library()
            track = by_id.get(tid)
            if not track:
                self._send_error_json(404, "未找到该音频", error_code="FILE_NOT_FOUND")
                return
            req_fmt = (qs.get("format") or ["auto"])[0].lower()
            src: Path = track["_path"]
            ua = self.headers.get("User-Agent", "")
            can_alac = bool(src.suffix.lower() == ".flac" and _devices.is_ios_safari(ua) and core.resolve_tool("ffmpeg"))
            if req_fmt == "auto":
                if auth["scope"] == "wan":
                    wan_q = _share_auth.get_wan_quality()
                    req_fmt = wan_q if wan_q in ("mp3", "smooth") else ("alac" if can_alac else "original")
                else:
                    req_fmt = "alac" if can_alac else "original"
            try:
                if req_fmt in ("original", "raw", "lossless") or (req_fmt == "flac" and src.suffix.lower() == ".flac"):
                    target = src
                elif req_fmt in ("alac", "mp3", "smooth"):
                    target = _media.ensure_transcoded_file(track, req_fmt)
                else:
                    target = src
            except Exception as e:
                self._send_error_json(500, f"音频转码失败：{e}")
                return
            ctype_map = {".flac": "audio/flac", ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav", ".ogg": "audio/ogg", ".opus": "audio/opus", ".aac": "audio/aac"}
            self._serve_file_with_range(target, ctype_map.get(target.suffix.lower(), "application/octet-stream"))
            return

        if path.startswith("/api/download/"):
            tid = path.split("/api/download/", 1)[1].strip("/")
            _, by_id, _ = scan_library()
            track = by_id.get(tid)
            if not track:
                self._send_error_json(404, "未找到该音频", error_code="FILE_NOT_FOUND")
                return
            req_fmt = (qs.get("format") or ["mp3"])[0].lower()
            src: Path = track["_path"]
            clean_base = core.sanitize_filename(track["title"], max_len=65)
            try:
                if req_fmt == "original" or (req_fmt == "flac" and src.suffix.lower() == ".flac"):
                    target, dl_name = src, f"{clean_base}{src.suffix.lower()}"
                elif req_fmt == "alac":
                    target, dl_name = _media.ensure_transcoded_file(track, "alac"), f"{clean_base}.m4a"
                elif req_fmt == "mp3":
                    target, dl_name = _media.ensure_transcoded_file(track, "mp3"), f"{clean_base}.mp3"
                else:
                    target, dl_name = src, f"{clean_base}{src.suffix.lower()}"
            except Exception as e:
                self._send_error_json(500, f"导出转码失败：{e}")
                return
            ctype_map = {".flac": "audio/flac", ".m4a": "audio/mp4", ".mp3": "audio/mpeg", ".wav": "audio/wav"}
            self._serve_file_with_range(target, ctype_map.get(target.suffix.lower(), "application/octet-stream"), download_name=dl_name, cache_control="no-cache")
            return

        if path.startswith("/api/preview/stream/"):
            pid = path.split("/api/preview/stream/", 1)[1].strip("/")
            _preview.proxy_preview_stream(self, pid)
            return

        if path == "/api/smart/collections":
            ud = _storage.load_user_data()
            self._send_json(
                {
                    "ok": True,
                    "search_history": (ud.get("search_history") or [])[:24],
                    "preview_history": (ud.get("preview_history") or [])[:24],
                    "watchlist": (ud.get("watchlist") or [])[:60],
                }
            )
            return

        if path == "/api/remote/state":
            req_code = (qs.get("code") or [""])[0].strip()
            since_id = int((qs.get("since") or ["0"])[0] or "0") if str((qs.get("since") or ["0"])[0]).isdigit() else 0
            with _REMOTE_LOCK:
                enabled = bool(_REMOTE_STATE["enabled"])
                paired = bool(enabled and (not is_guest or (req_code and req_code == _REMOTE_STATE["pair_code"])))
                cmds = [c for c in _REMOTE_STATE["commands"] if c["id"] > since_id] if (not is_guest and enabled) else []
                payload_out = {
                    "ok": True,
                    "enabled": enabled,
                    "paired": paired,
                    "pair_code": _REMOTE_STATE["pair_code"] if not is_guest else "",
                    "host_device": _REMOTE_STATE["host_device"],
                    "now_playing": _REMOTE_STATE["now_playing"] if paired else None,
                    "updated_at": _REMOTE_STATE["updated_at"],
                    "commands": cmds,
                }
            self._send_json(payload_out)
            return

        if path.startswith("/api/cover/art/"):
            tid = path.split("/api/cover/art/", 1)[1].strip("/")
            _, by_id, _ = scan_library()
            track = by_id.get(tid)
            if not track:
                self._send_error_json(404, "未找到该音频")
                return
            seed_param = (qs.get("seed") or [""])[0]
            seed = int(seed_param) if seed_param.lstrip("-").isdigit() else int(track.get("art_seed") or 0)
            art_file = _art_cover.generate_personalized_cover(track, seed=seed, force=False)
            if not art_file or not art_file.exists():
                self._send_error_json(404, "暂无个性化艺术封面")
                return
            self._serve_file_with_range(art_file, "image/webp", cache_control="public, max-age=86400")
            return

        if path.startswith("/api/cover/"):
            tid = path.split("/api/cover/", 1)[1].strip("/")
            _, by_id, _ = scan_library()
            track = by_id.get(tid)
            if not track:
                self._send_error_json(404, "未找到该音频")
                return
            cover = _media.ensure_cover_file(track)
            if not cover:
                self._send_error_json(404, "暂无封面")
                return
            ctype, _ = mimetypes.guess_type(str(cover))
            self._serve_file_with_range(cover, ctype or "image/jpeg", cache_control="public, max-age=3600")
            return

        if path.startswith("/api/waveform/"):
            tid = path.split("/api/waveform/", 1)[1].strip("/")
            _, by_id, _ = scan_library()
            track = by_id.get(tid)
            if not track:
                self._send_error_json(404, "未找到该音频")
                return
            peaks = _media.extract_waveform_peaks(track["_path"], tid, bins=120)
            self._send_json({"ok": True, "id": tid, "peaks": peaks})
            return

        if path.startswith("/api/loudness/"):
            tid = path.split("/api/loudness/", 1)[1].strip("/")
            _, by_id, _ = scan_library()
            track = by_id.get(tid)
            if not track:
                self._send_error_json(404, "未找到该音频")
                return
            res = _media.measure_track_loudness(track["_path"], tid)
            self._send_json({"id": tid, **res})
            return

        if path.startswith("/api/lyrics/"):
            tid = path.split("/api/lyrics/", 1)[1].strip("/")
            _, by_id, _ = scan_library()
            track = by_id.get(tid)
            if not track:
                self._send_error_json(404, "未找到该音频")
                return
            force_refresh = (not is_guest) and ((qs.get("refresh") or [""])[0] in ("1", "true"))
            self._send_json(_media.parse_lyrics(track, auto_fetch=not is_guest, force_refresh=force_refresh, invalidate_fn=invalidate_scan_cache))
            return

        if path == "/api/tasks":
            with _TASKS_LOCK:
                items = list(reversed(_TASKS.values()))
            self._send_json({"tasks": items})
            return

        if path.startswith("/api/tasks/"):
            task_id = path.split("/api/tasks/", 1)[1].strip("/")
            with _TASKS_LOCK:
                task = _TASKS.get(task_id)
            if not task:
                self._send_error_json(404, "任务不存在")
                return
            self._send_json(task)
            return

        if path in ("/", "/index.html"):
            self._serve_static("index.html")
            return
        self._serve_static(path)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        qs = urllib.parse.parse_qs(parsed.query)

        auth = _share_auth.authorize_request(self, "POST", path, qs)
        if not auth["allowed"]:
            return

        if path == "/api/upload":
            cl = int(self.headers.get("Content-Length") or "0")
            if cl <= 0 or cl > 500 * 1024 * 1024:
                self._send_error_json(400, "音频文件为空或超过 500MB 限制")
                return
            raw_name = urllib.parse.unquote(self.headers.get("X-Filename") or "uploaded_audio.mp3")
            ext = Path(raw_name).suffix.lower()
            if ext not in AUDIO_EXTS:
                self._send_error_json(400, f"不支持的音频格式：{ext}")
                return
            raw_stem = Path(raw_name).stem
            auto_zh = self.headers.get("X-Auto-Translate", "1") == "1"
            title = core.translate_to_chinese(raw_stem) if auto_zh else raw_stem
            clean_title = core.sanitize_filename(title, max_len=60)
            date_str = datetime.now().strftime("%Y-%m-%d")
            dest_dir = ARCHIVE_DIR / "04_其它" / f"{date_str}_{clean_title}"
            dest_dir.mkdir(parents=True, exist_ok=True)
            dest_file = dest_dir / f"{clean_title}{ext}"
            remaining = cl
            with open(dest_file, "wb") as f:
                while remaining > 0:
                    chunk = self.rfile.read(min(256 * 1024, remaining))
                    if not chunk:
                        break
                    f.write(chunk)
                    remaining -= len(chunk)
            core._write_source_info(work_dir=dest_dir, audio_path=dest_file, title=clean_title, raw_title=raw_stem, artist="本地导入", url="", segments_count=0)
            invalidate_scan_cache()
            self._send_json({"ok": True, "title": clean_title, "path": str(dest_file), "id": _track_id_for_path(dest_file)})
            return

        if path == "/api/smart/recognize" and "application/json" not in (self.headers.get("Content-Type") or "").lower():
            cl = int(self.headers.get("Content-Length") or "0")
            if cl <= 0 or cl > 25 * 1024 * 1024:
                self._send_error_json(400, "录音或音视频片段为空，或超过 25MB 限制")
                return
            source = (self.headers.get("X-Source") or (qs.get("source") or ["bilibili"])[0] or "bilibili").strip().lower()
            raw_name = urllib.parse.unquote(self.headers.get("X-Filename") or "clip.webm")
            raw_bytes = self.rfile.read(cl)
            try:
                rec = _recognize_audio_bytes(raw_bytes, filename_hint=raw_name)
            except _AddonNotInstalledError:
                self._send_json({"ok": False, "need_install": "shazam", "error": "听歌识曲引擎尚未安装"}, status=200)
                return
            except Exception as e:
                self._send_error_json(500, f"音频识曲失败：{e}")
                return
            if not rec.get("matched"):
                self._send_json({"ok": True, "matched": False, "candidates": [], "meta": {}})
                return
            resolved = _smart_resolve_query(rec["query"], source=source)
            meta = dict(resolved.get("meta") or {})
            meta.update({"title": rec["title"], "artist": rec["artist"], "album": rec.get("album") or "", "cover_url": rec.get("cover_url") or meta.get("cover_url") or "", "source_app": "听歌识曲", "exact_match": True})
            resolved.update({"meta": meta, "matched": True, "recognized": rec})
            self._send_json(resolved)
            return

        payload = self._read_json_body()

        if path == "/api/scan":
            tracks, _, drives = scan_library(force=True)
            self._send_json({"ok": True, "total": len(tracks), "drives": drives})
            return

        if path == "/api/folders":
            folder_path = (payload.get("path") or "").strip()
            if payload.get("browse"):
                folder_path = _devices.browse_local_folder_dialog()
                if not folder_path:
                    self._send_json({"cancelled": True})
                    return
            p = Path(folder_path)
            if not folder_path or not p.exists() or not p.is_dir():
                self._send_error_json(400, "文件夹不存在，请检查路径是否正确")
                return
            resolved = str(p.resolve())
            if resolved.lower() == str(ARCHIVE_DIR.resolve()).lower():
                self._send_error_json(400, "该目录已是内置默认目录，无需重复添加")
                return
            cfg = _storage.load_config()
            folders = cfg.get("folders") or []
            if not any(str(Path(f["path"]).resolve()).lower() == resolved.lower() for f in folders):
                folders.append({"path": resolved, "name": (payload.get("name") or p.name or resolved).strip()})
                cfg["folders"] = folders
            cfg["excluded_folders"] = [x for x in (cfg.get("excluded_folders") or []) if str(Path(x).resolve()).lower() != resolved.lower()]
            _storage.save_config(cfg)
            self._send_json({"ok": True, "folders": cfg["folders"]})
            return

        if path == "/api/folders/remove":
            target = (payload.get("path") or "").strip().lower()
            cfg = _storage.load_config()
            cfg["folders"] = [f for f in (cfg.get("folders") or []) if str(Path(f["path"]).resolve()).lower() != target]
            if target:
                excluded = cfg.get("excluded_folders") or []
                if not any(str(Path(x).resolve()).lower() == target for x in excluded):
                    excluded.append((payload.get("path") or "").strip())
                cfg["excluded_folders"] = excluded
            _storage.save_config(cfg)
            self._send_json({"ok": True, "folders": cfg["folders"]})
            return

        if path == "/api/scan/all/start":
            self._send_json(_start_full_local_scan())
            return

        if path == "/api/covers/default/custom":
            b64 = (payload.get("image_base64") or "").strip()
            if not b64:
                self._send_error_json(400, "请先选择图片")
                return
            if "," in b64:
                b64 = b64.split(",", 1)[1]
            try:
                from PIL import Image
                raw_img = base64.b64decode(b64)
                im = Image.open(io.BytesIO(raw_img)).convert("RGB")
                w, h = im.size
                side = min(w, h)
                im = im.crop(((w - side) // 2, (h - side) // 2, (w + side) // 2, (h + side) // 2)).resize((1024, 1024), Image.Resampling.LANCZOS)
                dst = CACHE_DIR / "custom_default_cover.webp"
                dst.parent.mkdir(parents=True, exist_ok=True)
                im.save(dst, format="WEBP", quality=90, method=6)
                self._send_json({"ok": True, "url": f"/api/covers/default/custom?v={int(time.time())}"})
            except Exception as e:
                self._send_error_json(400, f"图片处理失败：{e}")
            return

        if path == "/api/settings/recognition":
            cfg = _storage.load_config()
            if "acoustid_api_key" in payload:
                cfg["acoustid_api_key"] = str(payload.get("acoustid_api_key") or "").strip()
            _storage.save_config(cfg)
            self._send_json({"ok": True, "acoustid_configured": bool(cfg.get("acoustid_api_key")), "fpcalc_available": bool(_rec.resolve_fpcalc())})
            return

        if path == "/api/organizer/scan":
            tracks, by_id, _ = scan_library(force=True)
            req_ids = payload.get("track_ids")
            if isinstance(req_ids, list) and req_ids:
                want = set(str(x) for x in req_ids)
                tracks = [t for t in tracks if t.get("id") in want]
            enable_net = bool(payload.get("enable_network", True))
            job = _organizer.start_organize_scan(tracks, by_id, enable_network=enable_net)
            self._send_json({"ok": True, "job": job, "fpcalc_available": bool(_rec.resolve_fpcalc())}, status=202)
            return

        if path.startswith("/api/organizer/control/"):
            job_id = path.split("/api/organizer/control/", 1)[1].strip("/")
            action = str(payload.get("action") or "").strip().lower()
            job = _organizer.control_organize_job(job_id, action)
            if not job:
                self._send_error_json(404, "整理任务不存在")
                return
            self._send_json({"ok": True, "job": job})
            return

        if path == "/api/organizer/apply":
            entries = payload.get("entries") or []
            if not isinstance(entries, list) or not entries:
                self._send_error_json(400, "未选择任何需要应用的条目")
                return
            write_to_files = bool(payload.get("write_to_files", False))
            _, by_id, _ = scan_library(force=False)
            res = _organizer.apply_organize_changes(entries, by_id, write_to_files=write_to_files, invalidate_fn=invalidate_scan_cache)
            self._send_json(res)
            return

        if path == "/api/organizer/undo":
            res = _organizer.undo_last_organize(invalidate_fn=invalidate_scan_cache)
            self._send_json(res, status=200 if res.get("ok") else 400)
            return

        if path == "/api/settings/library":
            cfg = _storage.load_config()
            if "scan_usb" in payload:
                cfg["scan_usb"] = bool(payload.get("scan_usb"))
            if payload.get("restore_all_excluded_folders"):
                cfg["excluded_folders"] = []
            elif payload.get("restore_excluded_folder"):
                target_ex = str(payload.get("restore_excluded_folder") or "").strip().lower()
                cfg["excluded_folders"] = [
                    x for x in (cfg.get("excluded_folders") or [])
                    if str(Path(x).resolve()).lower() != target_ex and str(x).strip().lower() != target_ex
                ]
            if "cookie_browsers" in payload:
                raw_browsers = payload.get("cookie_browsers") or []
                if isinstance(raw_browsers, list):
                    allowed = set(core._ALLOWED_COOKIE_BROWSERS)
                    cfg["cookie_browsers"] = [
                        str(b).strip().lower() for b in raw_browsers if str(b).strip().lower() in allowed
                    ]
                    core.reset_broken_browsers()
            _storage.save_config(cfg)
            cookie_res = None
            if payload.get("clear_cookies_file"):
                cookie_res = core.clear_cookies_file()
            elif "cookies_text" in payload:
                cookie_res = core.save_cookies_text(str(payload.get("cookies_text") or ""))
                if not cookie_res.get("ok"):
                    self._send_error_json(400, cookie_res.get("error") or "cookies.txt 格式无效", error_code="INVALID_COOKIES")
                    return
            self._send_json(
                {
                    "ok": True,
                    "scan_usb": bool(cfg.get("scan_usb", True)),
                    "excluded_folders": cfg.get("excluded_folders") or [],
                    "cookie_settings": core.cookie_status_summary(),
                }
            )
            return

        if path == "/api/cache/clear":
            scopes = payload.get("scopes") or []
            if not isinstance(scopes, list) or not scopes:
                self._send_error_json(400, "请选择要清理的缓存类型", error_code="INVALID_PARAMS")
                return
            res = _lib_ops.clear_cache_safe(CACHE_DIR, [str(s) for s in scopes])
            invalidate_scan_cache()
            self._send_json(res)
            return

        if path == "/api/share/lan/config":
            lan_ips = _devices.detect_lan_ips()
            port = self.server.server_port
            lan_urls = [f"http://{ip}:{port}" for ip in lan_ips] or [f"http://127.0.0.1:{port}"]
            res = _share_auth.update_share_settings(
                lan_enabled=payload.get("lan_enabled") if "lan_enabled" in payload else None,
                lan_ttl_hours=payload.get("lan_ttl_hours") if "lan_ttl_hours" in payload else None,
                allow_download=payload.get("allow_download") if "allow_download" in payload else None,
                share_readonly=payload.get("share_readonly") if "share_readonly" in payload else None,
                wan_quality=payload.get("wan_quality") if "wan_quality" in payload else None,
                action=(payload.get("action") or "").strip(),
            )
            self._send_json({**res, **_share_auth.share_status_dict(lan_urls)})
            return

        if path == "/api/tunnel/start":
            res = _share_auth.start_tunnel(self.server.server_port, ttl_hours=int(payload.get("ttl_hours", 12) or 12))
            self._send_json(res, status=200 if res.get("ok") else 500)
            return

        if path == "/api/tunnel/stop":
            _share_auth.stop_tunnel()
            self._send_json({"ok": True, **_share_auth.tunnel_status_dict()})
            return

        if path == "/api/tunnel/rotate":
            self._send_json(_share_auth.rotate_tunnel_token())
            return

        if path == "/api/tunnel/config":
            res = _share_auth.update_share_settings(
                wan_quality=(payload.get("wan_quality") or "").strip().lower() or None,
                allow_download=payload.get("allow_download") if "allow_download" in payload else None,
            )
            self._send_json({"ok": True, **res["tunnel"]})
            return

        if path == "/api/usb/export":
            drive = (payload.get("drive") or "").strip()
            track_ids = payload.get("track_ids") or []
            fmt = (payload.get("format") or "mp3").lower()
            if not drive or not track_ids:
                self._send_error_json(400, "请选择目标 U 盘和要导出的歌曲")
                return
            matched = next((d for d in _devices.detect_removable_drives() if d["drive"].lower() == drive.lower()), None)
            if not matched:
                self._send_error_json(404, f"未检测到 U 盘 {drive}", error_code="DEVICE_DISCONNECTED")
                return
            out_dir = Path(matched["root"]) / "Music"
            out_dir.mkdir(parents=True, exist_ok=True)
            _, by_id, _ = scan_library()
            exported, failed = [], []
            for tid in track_ids:
                tr = by_id.get(tid)
                if not tr:
                    continue
                try:
                    clean_base = core.sanitize_filename(tr["title"], max_len=65)
                    if fmt == "original":
                        dst = out_dir / f"{clean_base}{tr['_path'].suffix.lower()}"
                        shutil.copy2(tr["_path"], dst)
                    elif fmt in ("mp3", "alac"):
                        ready = _media.ensure_transcoded_file(tr, fmt)
                        dst = out_dir / f"{clean_base}{'.m4a' if fmt == 'alac' else '.mp3'}"
                        shutil.copy2(ready, dst)
                    else:
                        continue
                    exported.append(dst.name)
                except Exception as e:
                    failed.append({"title": tr["title"], "error": str(e)})
            invalidate_scan_cache()
            self._send_json({"ok": True, "target_dir": str(out_dir), "exported": exported, "failed": failed})
            return

        if path == "/api/usb/export/batch":
            drive = (payload.get("drive") or "").strip()
            tids = [str(x or "").strip() for x in (payload.get("track_ids") or []) if str(x or "").strip()]
            fmt = (payload.get("format") or "mp3").lower()
            if not drive or not tids:
                self._send_error_json(400, "请选择目标 U 盘和要导出的歌曲", error_code="INVALID_PARAMS")
                return
            matched = next((d for d in _devices.detect_removable_drives() if d["drive"].lower() == drive.lower()), None)
            if not matched:
                self._send_error_json(404, f"未检测到 U 盘 {drive}", error_code="DEVICE_DISCONNECTED")
                return
            _, by_id, _ = scan_library()
            resolved = [by_id[t] for t in dict.fromkeys(tids) if t in by_id]
            if not resolved:
                self._send_error_json(404, "未找到所选歌曲", error_code="TRACKS_NOT_FOUND")
                return
            task = _lib_ops.start_batch_usb_export_task(matched, resolved, fmt, core.sanitize_filename, _media.ensure_transcoded_file, invalidate_scan_cache)
            self._send_json({"ok": True, "task": task}, status=202)
            return

        if path == "/api/usb/import":
            tid = (payload.get("track_id") or "").strip()
            _, by_id, _ = scan_library()
            tr = by_id.get(tid)
            if not tr:
                self._send_error_json(404, "未找到该歌曲", error_code="FILE_NOT_FOUND")
                return
            src: Path = tr["_path"]
            clean_title = core.sanitize_filename(tr["title"], max_len=60)
            dest_dir = ARCHIVE_DIR / "04_其它" / f"{datetime.now().strftime('%Y-%m-%d')}_{clean_title}"
            dest_dir.mkdir(parents=True, exist_ok=True)
            dest_file = dest_dir / f"{clean_title}{src.suffix.lower()}"
            shutil.copy2(src, dest_file)
            cov = _media.ensure_cover_file(tr)
            if cov and cov.exists():
                try:
                    shutil.copy2(cov, dest_dir / "cover.jpg")
                except Exception:
                    pass
            core._write_source_info(work_dir=dest_dir, audio_path=dest_file, title=clean_title, raw_title=tr.get("orig_title") or src.stem, artist=tr.get("artist") or "U盘导入", url="", segments_count=0)
            invalidate_scan_cache()
            self._send_json({"ok": True, "dest": str(dest_file)})
            return

        if path == "/api/playlists":
            name = (payload.get("name") or "").strip()
            if not name:
                self._send_error_json(400, "请输入歌单名称")
                return
            data = _storage.load_user_data()
            pl = {"id": uuid.uuid4().hex[:8], "name": name, "track_ids": list(dict.fromkeys(payload.get("track_ids") or [])), "created_at": datetime.now().isoformat(timespec="seconds")}
            data["playlists"].append(pl)
            _storage.save_user_data(data)
            self._send_json({"ok": True, "playlist": pl, "playlists": data["playlists"]})
            return

        if path.startswith("/api/playlists/"):
            pid = path.split("/api/playlists/", 1)[1].strip("/")
            action = (payload.get("action") or "").strip()
            data = _storage.load_user_data()
            pls = data.get("playlists") or []
            target = next((p for p in pls if p["id"] == pid), None)
            if not target:
                self._send_error_json(404, "歌单不存在")
                return
            if action == "delete":
                data["playlists"] = [p for p in pls if p["id"] != pid]
            elif action == "rename":
                new_name = (payload.get("name") or "").strip()
                if new_name:
                    target["name"] = new_name
            elif action == "add":
                tid = (payload.get("track_id") or "").strip()
                if tid and tid not in target["track_ids"]:
                    target["track_ids"].append(tid)
            elif action == "add_batch":
                existing_set = set(target["track_ids"])
                added, skipped = 0, 0
                for tid in payload.get("track_ids") or []:
                    tid_s = str(tid or "").strip()
                    if not tid_s:
                        continue
                    if tid_s in existing_set:
                        skipped += 1
                    else:
                        target["track_ids"].append(tid_s)
                        existing_set.add(tid_s)
                        added += 1
                _storage.save_user_data(data)
                self._send_json({"ok": True, "added": added, "skipped": skipped, "playlists": data["playlists"]})
                return
            elif action == "remove":
                tid = (payload.get("track_id") or "").strip()
                target["track_ids"] = [x for x in target["track_ids"] if x != tid]
            elif action == "remove_batch":
                rm_set = {str(x or "").strip() for x in (payload.get("track_ids") or [])}
                before = len(target["track_ids"])
                target["track_ids"] = [x for x in target["track_ids"] if x not in rm_set]
                _storage.save_user_data(data)
                self._send_json({"ok": True, "removed": before - len(target["track_ids"]), "playlists": data["playlists"]})
                return
            _storage.save_user_data(data)
            self._send_json({"ok": True, "playlists": data["playlists"]})
            return

        if path == "/api/tracks/favorite/batch":
            tids = [str(x or "").strip() for x in (payload.get("track_ids") or []) if str(x or "").strip()]
            fav_val = bool(payload.get("favorite", True))
            if not tids:
                self._send_error_json(400, "未选择任何歌曲", error_code="EMPTY_SELECTION")
                return
            _, by_id, _ = scan_library()
            valid_ids = [t for t in dict.fromkeys(tids) if t in by_id]
            data = _storage.load_user_data()
            favs = set(data.get("favorites") or [])
            changed = skipped = 0
            for tid in valid_ids:
                if fav_val:
                    if tid in favs:
                        skipped += 1
                    else:
                        favs.add(tid)
                        changed += 1
                else:
                    if tid in favs:
                        favs.remove(tid)
                        changed += 1
                    else:
                        skipped += 1
            data["favorites"] = sorted(favs)
            _storage.save_user_data(data)
            invalidate_scan_cache()
            self._send_json({"ok": True, "favorite": fav_val, "changed": changed, "skipped": skipped, "total": len(valid_ids), "favorites": data["favorites"]})
            return

        if path == "/api/tracks/exclude":
            tids = [str(x or "").strip() for x in (payload.get("track_ids") or []) if str(x or "").strip()]
            if not tids:
                self._send_error_json(400, "未选择任何歌曲", error_code="EMPTY_SELECTION")
                return
            _, by_id, _ = scan_library()
            data = _storage.load_user_data()
            excluded = data.get("excluded_tracks") or []
            existing_ids = {str(x.get("id") or "") for x in excluded if isinstance(x, dict)}
            added = skipped = 0
            now_iso = datetime.now().isoformat(timespec="seconds")
            removed_ids: set[str] = set()
            for tid in dict.fromkeys(tids):
                tr = by_id.get(tid)
                if not tr or tid in existing_ids:
                    skipped += 1
                    continue
                excluded.append({"id": tid, "path": str(tr["_path"].resolve()), "title": tr["title"], "artist": tr["artist"], "album": tr["album"], "source_type": tr["source_type"], "source_label": tr["source_label"], "removed_at": now_iso})
                existing_ids.add(tid)
                removed_ids.add(tid)
                added += 1
            data["excluded_tracks"] = excluded
            if removed_ids:
                data["favorites"] = [x for x in (data.get("favorites") or []) if x not in removed_ids]
                for pl in data.get("playlists") or []:
                    if pl.get("track_ids"):
                        pl["track_ids"] = [x for x in pl["track_ids"] if x not in removed_ids]
            _storage.save_user_data(data)
            invalidate_scan_cache()
            self._send_json({"ok": True, "excluded": added, "skipped": skipped, "excluded_ids": list(removed_ids)})
            return

        if path == "/api/tracks/restore":
            restore_all = bool(payload.get("all", False))
            tids = {str(x or "").strip() for x in (payload.get("track_ids") or []) if str(x or "").strip()}
            data = _storage.load_user_data()
            excluded = data.get("excluded_tracks") or []
            if restore_all:
                restored = len(excluded)
                data["excluded_tracks"] = []
            else:
                before = len(excluded)
                data["excluded_tracks"] = [x for x in excluded if isinstance(x, dict) and str(x.get("id") or "") not in tids]
                restored = before - len(data["excluded_tracks"])
            _storage.save_user_data(data)
            invalidate_scan_cache()
            self._send_json({"ok": True, "restored": restored, "remaining": len(data["excluded_tracks"])})
            return

        if path == "/api/tracks/delete/preview":
            tids = [str(x or "").strip() for x in (payload.get("track_ids") or []) if str(x or "").strip()]
            if not tids:
                self._send_error_json(400, "未选择任何歌曲", error_code="EMPTY_SELECTION")
                return
            _, by_id, _ = scan_library()
            resolved_tracks = [by_id[t] for t in dict.fromkeys(tids) if t in by_id]
            if not resolved_tracks:
                self._send_error_json(404, "所选歌曲均不存在或已被移除", error_code="TRACKS_NOT_FOUND")
                return
            self._send_json(_lib_ops.preview_tracks_deletion(resolved_tracks))
            return

        if path == "/api/tracks/delete/batch":
            tids = [str(x or "").strip() for x in (payload.get("track_ids") or []) if str(x or "").strip()]
            mode = (payload.get("mode") or "recycle").strip().lower()
            confirm_permanent = bool(payload.get("confirm_permanent", False))
            if not tids:
                self._send_error_json(400, "未选择任何歌曲", error_code="EMPTY_SELECTION")
                return
            if mode not in ("recycle", "permanent"):
                self._send_error_json(400, "无效的删除模式", error_code="INVALID_MODE")
                return
            if mode == "permanent" and not confirm_permanent:
                self._send_error_json(400, "永久删除需要显式二次确认", error_code="CONFIRM_REQUIRED")
                return
            _, by_id, _ = scan_library()
            succeeded, failed = [], []
            deleted_ids: set[str] = set()
            for tid in dict.fromkeys(tids):
                tr = by_id.get(tid)
                if not tr:
                    failed.append({"id": tid, "title": "", "error_code": "FILE_NOT_FOUND", "error": "歌曲不存在或已被删除"})
                    continue
                res = _lib_ops.delete_single_track_safe(
                    track=tr, archive_dir=ARCHIVE_DIR, cache_dir=CACHE_DIR, audio_exts=AUDIO_EXTS,
                    db_delete_fn=_storage.db_delete_meta, mode=mode, confirm_permanent=confirm_permanent,
                )
                if res.get("ok"):
                    succeeded.append(res)
                    deleted_ids.add(tid)
                else:
                    failed.append(res)
            if deleted_ids:
                data = _storage.load_user_data()
                _lib_ops.purge_tracks_from_user_data(data, deleted_ids)
                _storage.save_user_data(data)
                invalidate_scan_cache()
            status_code = 200 if succeeded or not failed else 409
            self._send_json(
                {
                    "ok": len(failed) == 0,
                    "partial": len(succeeded) > 0 and len(failed) > 0,
                    "mode": mode,
                    "deleted_count": len(succeeded),
                    "failed_count": len(failed),
                    "deleted_ids": list(deleted_ids),
                    "succeeded": succeeded,
                    "failed": failed,
                },
                status=status_code,
            )
            return

        if path == "/api/tracks/enrich/batch":
            tids = [str(x or "").strip() for x in (payload.get("track_ids") or []) if str(x or "").strip()]
            if not tids:
                self._send_error_json(400, "未选择任何歌曲", error_code="EMPTY_SELECTION")
                return
            _, by_id, _ = scan_library()
            resolved = [by_id[t] for t in dict.fromkeys(tids) if t in by_id]
            if not resolved:
                self._send_error_json(404, "未找到所选歌曲", error_code="TRACKS_NOT_FOUND")
                return
            task = _lib_ops.start_batch_enrich_task(
                resolved,
                lambda tr, force=False: _media.fetch_itunes_cover(tr, force=force, invalidate_fn=invalidate_scan_cache),
                lambda tr, force=False: _media.fetch_lrclib_lyrics(tr, force=force, invalidate_fn=invalidate_scan_cache),
                invalidate_scan_cache,
                max_workers=3,
            )
            self._send_json({"ok": True, "task": task}, status=202)
            return

        if path.startswith("/api/batch-tasks/") and path.endswith("/cancel"):
            task_id = path[len("/api/batch-tasks/") : -len("/cancel")].strip("/")
            task = _lib_ops.cancel_batch_task(task_id)
            if not task:
                self._send_error_json(404, "批处理任务不存在", error_code="TASK_NOT_FOUND")
                return
            self._send_json({"ok": True, "task": task})
            return

        if path.startswith("/api/track/") and path.endswith("/delete"):
            tid = path[len("/api/track/") : -len("/delete")].strip("/")
            mode = (payload.get("mode") or "recycle").strip().lower()
            confirm_permanent = bool(payload.get("confirm_permanent", False))
            _, by_id, _ = scan_library()
            tr = by_id.get(tid)
            if not tr:
                self._send_error_json(404, "未找到该歌曲或文件已被删除", error_code="FILE_NOT_FOUND")
                return
            res = _delete_track_and_local_files(tr, mode=mode, confirm_permanent=confirm_permanent)
            if not res.get("ok"):
                code = res.get("error_code") or "DELETE_FAILED"
                status = 423 if code == "FILE_LOCKED" else (404 if code == "FILE_NOT_FOUND" else 409)
                self._send_error_json(status, res.get("error") or "删除失败", error_code=code)
                return
            self._send_json(res)
            return

        if path == "/api/covers/search":
            q_title = (payload.get("title") or "").strip()
            q_artist = (payload.get("artist") or "").strip()
            if not q_title:
                self._send_error_json(400, "请输入歌名后再搜索官方专辑封面")
                return
            hits = core.search_official_covers(q_title, q_artist, limit=8, strict=False)
            self._send_json({"ok": True, "covers": hits})
            return

        if path.startswith("/api/track/") and path.endswith("/edit"):
            tid = path[len("/api/track/") : -len("/edit")].strip("/")
            _, by_id, _ = scan_library()
            tr = by_id.get(tid)
            if not tr:
                self._send_error_json(404, "未找到该歌曲")
                return
            new_title = (payload.get("title") or "").strip() or tr["title"]
            new_artist = (payload.get("artist") or "").strip() or tr["artist"]
            new_album = (payload.get("album") or "").strip() or tr["album"]
            write_file = bool(payload.get("write_file", True))
            cover_b64 = (payload.get("cover_base64") or "").strip()
            cover_url_in = (payload.get("cover_url") or "").strip()
            if cover_b64:
                if "," in cover_b64:
                    cover_b64 = cover_b64.split(",", 1)[1]
                raw_img = base64.b64decode(cover_b64)
                tmp_img = CACHE_DIR / "custom_covers" / f"{tid}_raw.tmp"
                dst_img = CACHE_DIR / "custom_covers" / f"{tid}.jpg"
                dst_img.parent.mkdir(parents=True, exist_ok=True)
                tmp_img.write_bytes(raw_img)
                cover_path = core._convert_image_to_jpg(tmp_img, dst_img)
                tmp_img.unlink(missing_ok=True)
                if cover_path and tr["source_type"] == "archive":
                    try:
                        shutil.copy2(cover_path, tr["_dir"] / "cover.jpg")
                    except Exception:
                        pass
            elif cover_url_in.startswith(("https://", "http://")):
                dst_img = CACHE_DIR / "custom_covers" / f"{tid}.jpg"
                dst_img.parent.mkdir(parents=True, exist_ok=True)
                cover_path = None
                for use_proxy in (True, False):
                    try:
                        raw_img = core._http_get_bytes(cover_url_in, timeout=12.0, use_proxy=use_proxy)
                        if len(raw_img) > 1024:
                            tmp_img = CACHE_DIR / "custom_covers" / f"{tid}_url.tmp"
                            tmp_img.write_bytes(raw_img)
                            cover_path = core._convert_image_to_jpg(tmp_img, dst_img)
                            tmp_img.unlink(missing_ok=True)
                            if cover_path and tr["source_type"] == "archive":
                                try:
                                    shutil.copy2(cover_path, tr["_dir"] / "cover.jpg")
                                except Exception:
                                    pass
                            break
                    except Exception:
                        continue
            else:
                cover_path = _media.ensure_cover_file(tr)
            written_to_file = _media.rewrite_audio_tags_lossless(tr["_path"], new_title, new_artist, new_album, cover_path) if write_file else False
            data = _storage.load_user_data()
            data["overrides"][tid] = {"title": new_title, "artist": new_artist, "album": new_album}
            _storage.save_user_data(data)
            _storage.db_upsert_track_metadata(
                tid,
                {
                    "canonical_title": new_title,
                    "canonical_artist": new_artist,
                    "canonical_album": new_album,
                    "match_status": "user_locked",
                    "user_locked": True,
                    "cover_source": "user_manual" if (cover_b64 or cover_url_in) else (tr.get("cover_source") or "brand_default"),
                    "cover_locked": bool(cover_b64 or cover_url_in),
                },
            )
            invalidate_scan_cache()
            self._send_json({"ok": True, "written_to_file": written_to_file, "title": new_title, "artist": new_artist, "album": new_album})
            return

        if path == "/api/preview/session":
            url = (payload.get("url") or "").strip()
            title = (payload.get("title") or "").strip()
            artist = (payload.get("artist") or "").strip()
            thumb = (payload.get("thumbnail") or "").strip()
            res = _preview.create_preview_session(url, title=title, artist=artist, thumbnail=thumb)
            self._send_json(res, status=200 if res.get("ok") else 400)
            return

        if path == "/api/smart/collections":
            action = (payload.get("action") or "").strip().lower()
            ud = _storage.load_user_data()
            if action == "add_search":
                q = (payload.get("query") or "").strip()
                if q:
                    lst = [x for x in (ud.get("search_history") or []) if x != q]
                    lst.insert(0, q)
                    ud["search_history"] = lst[:24]
            elif action == "del_search":
                q = (payload.get("query") or "").strip()
                ud["search_history"] = [x for x in (ud.get("search_history") or []) if x != q]
            elif action == "clear_search":
                ud["search_history"] = []
            elif action == "add_preview":
                item = payload.get("item")
                if isinstance(item, dict) and item.get("url"):
                    clean_it = {
                        "url": str(item.get("url"))[:500],
                        "title": str(item.get("title") or "")[:120],
                        "artist": str(item.get("artist") or "")[:80],
                        "thumbnail": str(item.get("thumbnail") or "")[:500],
                        "duration": int(item.get("duration") or 0),
                        "platform": str(item.get("platform") or "")[:24],
                        "ts": time.time(),
                    }
                    lst = [x for x in (ud.get("preview_history") or []) if isinstance(x, dict) and x.get("url") != clean_it["url"]]
                    lst.insert(0, clean_it)
                    ud["preview_history"] = lst[:24]
            elif action == "del_preview":
                u = str(payload.get("url") or "")
                ud["preview_history"] = [x for x in (ud.get("preview_history") or []) if isinstance(x, dict) and x.get("url") != u]
            elif action == "clear_preview":
                ud["preview_history"] = []
            elif action == "add_watchlist":
                item = payload.get("item")
                if isinstance(item, dict) and item.get("url"):
                    clean_it = {
                        "url": str(item.get("url"))[:500],
                        "title": str(item.get("title") or "")[:120],
                        "parsed_title": str(item.get("parsed_title") or "")[:120],
                        "artist": str(item.get("artist") or "")[:80],
                        "uploader": str(item.get("uploader") or "")[:80],
                        "thumbnail": str(item.get("thumbnail") or "")[:500],
                        "duration": int(item.get("duration") or 0),
                        "platform": str(item.get("platform") or "")[:24],
                        "ts": time.time(),
                    }
                    lst = [x for x in (ud.get("watchlist") or []) if isinstance(x, dict) and x.get("url") != clean_it["url"]]
                    lst.insert(0, clean_it)
                    ud["watchlist"] = lst[:60]
            elif action == "del_watchlist":
                u = str(payload.get("url") or "")
                ud["watchlist"] = [x for x in (ud.get("watchlist") or []) if isinstance(x, dict) and x.get("url") != u]
            elif action == "clear_watchlist":
                ud["watchlist"] = []
            _storage.save_user_data(ud)
            self._send_json(
                {
                    "ok": True,
                    "search_history": ud.get("search_history") or [],
                    "preview_history": ud.get("preview_history") or [],
                    "watchlist": ud.get("watchlist") or [],
                }
            )
            return

        if path == "/api/remote/config":
            import secrets as _sec

            with _REMOTE_LOCK:
                if "enabled" in payload:
                    _REMOTE_STATE["enabled"] = bool(payload.get("enabled"))
                if _REMOTE_STATE["enabled"] and (not _REMOTE_STATE["pair_code"] or payload.get("rotate")):
                    _REMOTE_STATE["pair_code"] = f"{_sec.randbelow(900000) + 100000}"
                if not _REMOTE_STATE["enabled"]:
                    _REMOTE_STATE["commands"].clear()
                res_out = {
                    "ok": True,
                    "enabled": _REMOTE_STATE["enabled"],
                    "pair_code": _REMOTE_STATE["pair_code"],
                }
            self._send_json(res_out)
            return

        if path == "/api/remote/report":
            with _REMOTE_LOCK:
                if _REMOTE_STATE["enabled"]:
                    _REMOTE_STATE["now_playing"] = payload.get("now_playing") if isinstance(payload.get("now_playing"), dict) else None
                    _REMOTE_STATE["updated_at"] = time.time()
            self._send_json({"ok": True})
            return

        if path == "/api/remote/command":
            global _REMOTE_CMD_SEQ
            code = str(payload.get("code") or "").strip()
            act = str(payload.get("action") or "").strip().lower()
            if act not in ("play", "pause", "toggle", "next", "prev", "seek", "volume", "play_track"):
                self._send_error_json(400, "不支持的遥控指令")
                return
            with _REMOTE_LOCK:
                if not _REMOTE_STATE["enabled"]:
                    self._send_error_json(403, "主机尚未开启跨设备播放控制")
                    return
                if auth["role"] == "guest" and code != _REMOTE_STATE["pair_code"]:
                    self._send_error_json(403, "配对码不正确，请检查主机设置中的 6 位配对码")
                    return
                _REMOTE_CMD_SEQ += 1
                _REMOTE_STATE["commands"].append(
                    {"id": _REMOTE_CMD_SEQ, "action": act, "value": payload.get("value"), "ts": time.time()}
                )
                if len(_REMOTE_STATE["commands"]) > 30:
                    _REMOTE_STATE["commands"] = _REMOTE_STATE["commands"][-30:]
            self._send_json({"ok": True, "cmd_id": _REMOTE_CMD_SEQ})
            return

        if path.startswith("/api/track/") and path.endswith("/art-cover"):
            tid = path[len("/api/track/") : -len("/art-cover")].strip("/")
            _, by_id, _ = scan_library()
            tr = by_id.get(tid)
            if not tr:
                self._send_error_json(404, "未找到该歌曲")
                return
            act = str(payload.get("action") or "regenerate").strip().lower()
            ud = _storage.load_user_data()
            seeds = dict(ud.get("art_seeds") or {})
            disabled = set(ud.get("art_disabled") or [])
            if act == "reset_brand":
                disabled.add(tid)
                (CACHE_DIR / "custom_covers" / f"{tid}.jpg").unlink(missing_ok=True)
                _art_cover.clear_art_cache_for_track(tid)
            elif act == "enable_art":
                disabled.discard(tid)
            else:
                disabled.discard(tid)
                seeds[tid] = int(seeds.get(tid) or 0) + 1
                _art_cover.clear_art_cache_for_track(tid)
                _art_cover.generate_personalized_cover(tr, seed=seeds[tid], force=True)
            ud["art_seeds"] = seeds
            ud["art_disabled"] = sorted(disabled)
            _storage.save_user_data(ud)
            invalidate_scan_cache()
            self._send_json({"ok": True, "art_seed": int(seeds.get(tid) or 0), "art_disabled": tid in disabled})
            return

        if path == "/api/smart/resolve":
            res = _smart_resolve_query(
                (payload.get("text") or "").strip(),
                (payload.get("source") or "bilibili").strip().lower(),
                preview_first=bool(payload.get("preview_first", False)),
            )
            self._send_json(res, status=200 if res.get("ok") else 400)
            return

        if path == "/api/addon/ocr/install":
            self._send_json(_start_addon_pip_install(_OCR_INSTALL, "requirements-ocr.txt", ["rapidocr>=2.0.0", "onnxruntime>=1.19.0"], "本地离线识图组件", _is_ocr_installed))
            return

        if path == "/api/addon/shazam/install":
            self._send_json(_start_addon_pip_install(_SHAZAM_INSTALL, "requirements-shazam.txt", ["shazamio>=0.8.0"], "听歌识曲组件", _is_shazam_installed))
            return

        if path == "/api/smart/recognize":
            source = (payload.get("source") or "bilibili").strip().lower()
            audio_b64 = (payload.get("audio_base64") or "").strip()
            raw_name = (payload.get("filename") or "clip.webm").strip()
            if not audio_b64:
                self._send_error_json(400, "未收到录音数据")
                return
            try:
                if "," in audio_b64:
                    audio_b64 = audio_b64.split(",", 1)[1]
                rec = _recognize_audio_bytes(base64.b64decode(audio_b64), filename_hint=raw_name)
            except _AddonNotInstalledError:
                self._send_json({"ok": False, "need_install": "shazam", "error": "听歌识曲引擎尚未安装"}, status=200)
                return
            except Exception as e:
                self._send_error_json(500, f"音频识曲失败：{e}")
                return
            if not rec.get("matched"):
                self._send_json({"ok": True, "matched": False, "candidates": [], "meta": {}})
                return
            resolved = _smart_resolve_query(rec["query"], source=source)
            meta = dict(resolved.get("meta") or {})
            meta.update({"title": rec["title"], "artist": rec["artist"], "album": rec.get("album") or "", "cover_url": rec.get("cover_url") or meta.get("cover_url") or "", "source_app": "听歌识曲", "exact_match": True})
            resolved.update({"meta": meta, "matched": True, "recognized": rec})
            self._send_json(resolved)
            return

        if path == "/api/smart/ocr":
            source = (payload.get("source") or "bilibili").strip().lower()
            img_b64 = (payload.get("image_base64") or "").strip()
            if not img_b64:
                self._send_error_json(400, "请先选择或粘贴包含歌名/歌词的截图")
                return
            try:
                if "," in img_b64:
                    img_b64 = img_b64.split(",", 1)[1]
                ocr_res = _ocr_extract_music_from_image(base64.b64decode(img_b64))
            except _AddonNotInstalledError:
                self._send_json({"ok": False, "need_install": "ocr", "error": "本地离线识图功能尚未安装"}, status=200)
                return
            except Exception as e:
                self._send_error_json(500, f"图片识别失败：{e}")
                return
            best_q = (ocr_res.get("query") or "").strip()
            if not best_q:
                self._send_json({"ok": True, "mode": "ocr_empty", "query": "", "detected_lines": ocr_res.get("detected_lines") or [], "candidates": [], "meta": {}})
                return
            resolved = _smart_resolve_query(best_q, source=source)
            resolved.update({"detected_lines": ocr_res.get("detected_lines") or [], "ocr_query": best_q})
            self._send_json(resolved)
            return

        if path == "/api/extract":
            text = (payload.get("text") or "").strip()
            if not text:
                self._send_error_json(400, "请先粘贴链接或搜索词")
                return
            task = _start_extract_task(
                text,
                transcribe=bool(payload.get("transcribe", False)),
                all_pages=bool(payload.get("all_pages", False)),
                override_meta=payload.get("override_meta") if isinstance(payload.get("override_meta"), dict) else None,
                target_playlist_id=str(payload.get("target_playlist_id") or "").strip(),
                candidate_title=str(payload.get("candidate_title") or "").strip(),
                candidate_uploader=str(payload.get("candidate_uploader") or "").strip(),
            )
            self._send_json({"task": task}, status=202)
            return

        if path.startswith("/api/favorite/"):
            tid = path.split("/api/favorite/", 1)[1].strip("/")
            data = _storage.load_user_data()
            favs = set(data.get("favorites") or [])
            is_fav = tid not in favs
            if is_fav:
                favs.add(tid)
            else:
                favs.remove(tid)
            data["favorites"] = sorted(favs)
            _storage.save_user_data(data)
            invalidate_scan_cache()
            self._send_json({"id": tid, "favorite": is_fav})
            return

        if path.startswith("/api/play/"):
            tid = path.split("/api/play/", 1)[1].strip("/")
            data = _storage.load_user_data()
            counts = data.get("play_counts") or {}
            counts[tid] = int(counts.get(tid, 0)) + 1
            data["play_counts"] = counts
            _storage.save_user_data(data)
            _storage.db_record_play(tid)
            self._send_json({"id": tid, "play_count": counts[tid]})
            return

        if path == "/api/lyrics/search":
            q_title = (payload.get("title") or payload.get("query") or "").strip()
            q_artist = (payload.get("artist") or "").strip()
            dur = float(payload.get("duration") or 0.0)
            if not q_title:
                self._send_error_json(400, "请输入要搜索的歌名或关键词")
                return
            cands, had_net = _media.search_lrclib_candidates(q_title, q_artist, duration=dur, limit=8)
            self._send_json({"ok": True, "candidates": cands, "network_failed": not had_net})
            return

        if path.startswith("/api/lyrics/") and path.endswith("/apply"):
            tid = path[len("/api/lyrics/") : -len("/apply")].strip("/")
            _, by_id, _ = scan_library()
            track = by_id.get(tid)
            if not track:
                self._send_error_json(404, "未找到该音频")
                return
            synced = (payload.get("synced_lyrics") or "").strip()
            plain = (payload.get("plain_lyrics") or "").strip()
            lrc_dir = CACHE_DIR / "lyrics"
            lrc_dir.mkdir(parents=True, exist_ok=True)
            if synced:
                (lrc_dir / f"{tid}.lrc").write_text(synced, encoding="utf-8")
                (lrc_dir / f"{tid}.plain.txt").unlink(missing_ok=True)
                (lrc_dir / f"{tid}.miss").unlink(missing_ok=True)
            elif plain:
                (lrc_dir / f"{tid}.plain.txt").write_text(plain, encoding="utf-8")
                (lrc_dir / f"{tid}.lrc").unlink(missing_ok=True)
                (lrc_dir / f"{tid}.miss").unlink(missing_ok=True)
            else:
                self._send_error_json(400, "所选候选歌词为空")
                return
            invalidate_scan_cache()
            self._send_json(_media.parse_lyrics(track, auto_fetch=False, force_refresh=False))
            return

        if path.startswith("/api/lyrics/"):
            tid = path.split("/api/lyrics/", 1)[1].strip("/")
            _, by_id, _ = scan_library()
            track = by_id.get(tid)
            if not track:
                self._send_error_json(404, "未找到该音频")
                return
            if "offset" in payload:
                data = _storage.load_user_data()
                data["lyrics_offsets"][tid] = round(float(payload.get("offset") or 0.0), 2)
                _storage.save_user_data(data)
            if "rate" in payload:
                data = _storage.load_user_data()
                rates = data.get("lyrics_rates") or {}
                rates[tid] = round(max(0.85, min(1.18, float(payload.get("rate") or 1.0))), 4)
                data["lyrics_rates"] = rates
                _storage.save_user_data(data)
            if "raw_lrc" in payload:
                lrc_txt = (payload.get("raw_lrc") or "").strip()
                custom_file = CACHE_DIR / "lyrics" / f"{tid}.custom.lrc"
                custom_file.parent.mkdir(parents=True, exist_ok=True)
                if lrc_txt:
                    custom_file.write_text(lrc_txt, encoding="utf-8")
                else:
                    custom_file.unlink(missing_ok=True)
                invalidate_scan_cache()
            self._send_json({"ok": True, **_media.parse_lyrics(track, auto_fetch=False)})
            return

        if path.startswith("/api/track/") and path.endswith("/enrich"):
            tid = path[len("/api/track/") : -len("/enrich")].strip("/")
            _, by_id, _ = scan_library()
            tr = by_id.get(tid)
            if not tr:
                self._send_error_json(404, "未找到该音频")
                return
            force = bool(payload.get("force", True))
            cov = _media.fetch_itunes_cover(tr, force=force, invalidate_fn=invalidate_scan_cache)
            lrc = _media.fetch_lrclib_lyrics(tr, force=force, invalidate_fn=invalidate_scan_cache)
            self._send_json({"ok": True, "has_cover": bool(cov), "has_lrc": bool(lrc)})
            return

        if path == "/api/enrich-all":
            tracks, by_id, _ = scan_library()
            cov_ok = lrc_ok = 0
            for t in tracks:
                tr = by_id.get(t["id"])
                if not tr:
                    continue
                need_cov = (not tr["has_cover"]) or bool(tr.get("cover_is_landscape"))
                if need_cov and _media.fetch_itunes_cover(tr, force=bool(tr.get("cover_is_landscape")), invalidate_fn=invalidate_scan_cache):
                    cov_ok += 1
                if _media.fetch_lrclib_lyrics(tr, force=False, invalidate_fn=invalidate_scan_cache):
                    lrc_ok += 1
            invalidate_scan_cache()
            self._send_json({"ok": True, "covers_found": cov_ok, "lyrics_found": lrc_ok, "total": len(tracks)})
            return

        if path == "/api/shutdown":
            _share_auth.stop_tunnel()
            self._send_json({"ok": True, "message": "服务即将关闭"})
            if _SERVER_REF is not None:
                threading.Thread(target=_SERVER_REF.shutdown, daemon=True).start()
            return

        self._send_error_json(404, "未知接口")


def _bind_server(start_port: int) -> ThreadingHTTPServer:
    _share_auth.init_share_state()
    for port in range(start_port, start_port + 20):
        try:
            server = ThreadingHTTPServer(("0.0.0.0", port), MusicStationHandler)
            server.daemon_threads = True
            return server
        except OSError:
            continue
    raise RuntimeError(f"端口 {start_port}~{start_port + 19} 均被占用")


def _setup_console():
    if os.name != "nt":
        return
    try:
        ctypes.windll.kernel32.SetConsoleOutputCP(65001)
        ctypes.windll.kernel32.SetConsoleCP(65001)
        ctypes.windll.kernel32.SetConsoleTitleW("LiquidMusic 无损音乐服务")
    except Exception:
        pass


def main():
    global _SERVER_REF
    _setup_console()
    try:
        if sys.stdout:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        if sys.stderr:
            sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

    no_browser = "--no-browser" in sys.argv
    quiet = "--quiet" in sys.argv
    port = DEFAULT_PORT
    for arg in sys.argv[1:]:
        if arg.startswith("--port=") and arg.split("=", 1)[1].isdigit():
            port = int(arg.split("=", 1)[1])

    ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    _paths._mark_hidden_windows(CACHE_DIR)
    _storage.init_db()

    tracks, _, drives = scan_library(force=True)
    server = _bind_server(port)
    _SERVER_REF = server
    actual_port = server.server_port
    lan_ips = _devices.detect_lan_ips()
    local_url = f"http://127.0.0.1:{actual_port}"

    if not quiet and sys.stdout:
        print("=" * 66, flush=True)
        print(f"  LiquidMusic v{APP_VERSION} 已启动！", flush=True)
        print(f"  已索引曲库：{len(tracks)} 首  |  外接 U 盘：{len(drives)} 个", flush=True)
        print(f"  [电脑访问] {local_url}", flush=True)
        for ip in lan_ips:
            print(f"  [局域网扫码] http://{ip}:{actual_port}（需在软件内扫码获取访客口令）", flush=True)
        print("=" * 66, flush=True)

    if not no_browser:
        threading.Timer(0.5, lambda: webbrowser.open(local_url)).start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
