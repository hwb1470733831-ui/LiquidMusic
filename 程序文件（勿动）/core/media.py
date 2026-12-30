#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic v3.0 媒体处理模块：封面提取、按需无损/MP3 转码、LRCLIB 歌词匹配与元数据无损写回。
"""

import json
import os
import re
import sys
import threading
import time
import urllib.parse
from pathlib import Path

sys.dont_write_bytecode = True

from core import extractor as core
from core import paths as _paths
from core import storage

CACHE_DIR = _paths.CACHE_DIR
_TRANSCODE_LOCKS: dict[str, threading.Lock] = {}
_TRANSCODE_LOCKS_GUARD = threading.Lock()


def _get_transcode_lock(key: str) -> threading.Lock:
    with _TRANSCODE_LOCKS_GUARD:
        lock = _TRANSCODE_LOCKS.get(key)
        if lock is None:
            lock = threading.Lock()
            _TRANSCODE_LOCKS[key] = lock
        return lock


def ensure_cover_file(track: dict) -> Path | None:
    if track.get("_cover") and Path(track["_cover"]).exists():
        return Path(track["_cover"])
    if track.get("_has_attached_pic"):
        cached = CACHE_DIR / "covers" / f"{track['id']}.jpg"
        if cached.exists() and cached.stat().st_size > 256:
            return cached
        cached.parent.mkdir(parents=True, exist_ok=True)
        ff = core.resolve_tool("ffmpeg") or "ffmpeg"
        res = core._run(
            [ff, "-y", "-i", str(track["_path"]), "-an", "-vcodec", "mjpeg", "-frames:v", "1", str(cached)],
            timeout=30,
        )
        if res.returncode == 0 and cached.exists() and cached.stat().st_size > 256:
            return cached
    return None


def trim_transcode_cache(max_bytes: int = 300 * 1024 * 1024) -> None:
    """自动清理超限转码缓存（按最久未用淘汰），防止缓存无限膨胀。"""
    tdir = CACHE_DIR / "transcode"
    if not tdir.exists():
        return
    try:
        files = [f for f in tdir.iterdir() if f.is_file()]
        total = sum(f.stat().st_size for f in files)
        if total <= max_bytes:
            return
        files.sort(key=lambda f: f.stat().st_atime)
        for f in files:
            if total <= max_bytes * 0.75:
                break
            try:
                sz = f.stat().st_size
                f.unlink(missing_ok=True)
                total -= sz
            except Exception:
                pass
    except Exception:
        pass


def ensure_transcoded_file(track: dict, target_fmt: str) -> Path:
    src: Path = track["_path"]
    if target_fmt == "flac" and src.suffix.lower() == ".flac":
        return src
    if target_fmt == "mp3" and src.suffix.lower() == ".mp3":
        return src

    mtime_tag = int(track["_mtime"])
    if target_fmt == "smooth":
        cache_path = CACHE_DIR / "transcode" / f"{track['id']}_{mtime_tag}_192k.mp3"
        delivery_fmt = "mp3_192"
    else:
        ext = "m4a" if target_fmt == "alac" else target_fmt
        cache_path = CACHE_DIR / "transcode" / f"{track['id']}_{mtime_tag}.{ext}"
        delivery_fmt = target_fmt
    if cache_path.exists() and cache_path.stat().st_size > 1024:
        return cache_path

    lock = _get_transcode_lock(str(cache_path))
    with lock:
        if cache_path.exists() and cache_path.stat().st_size > 1024:
            return cache_path
        cover = ensure_cover_file(track)
        out = core.convert_audio_for_delivery(
            src=src,
            dst=cache_path,
            fmt=delivery_fmt,
            title=track["title"],
            artist=track["artist"],
            album=track["album"],
            cover=cover,
        )
        trim_transcode_cache()
        return out


_IMG_RATIO_CACHE: dict[tuple[str, float], bool] = {}


def is_landscape_image(img_path: Path | None) -> bool:
    """快速只读图片头判断是否为 16:9 等横屏视频截图（宽高比 > 1.32）。"""
    if not img_path or not img_path.exists() or not img_path.is_file():
        return False
    try:
        st = img_path.stat()
        key = (str(img_path), st.st_mtime)
        if key in _IMG_RATIO_CACHE:
            return _IMG_RATIO_CACHE[key]
        from PIL import Image
        with Image.open(img_path) as im:
            w, h = im.size
        is_land = bool(h > 0 and (w / float(h)) > 1.32)
        if len(_IMG_RATIO_CACHE) > 4000:
            _IMG_RATIO_CACHE.clear()
        _IMG_RATIO_CACHE[key] = is_land
        return is_land
    except Exception:
        return False


def extract_lyric_snippet(lrc_text: str) -> str:
    """从 LRC 歌词中挑出一句干净有韵味的代表性歌词（自动跳过作词/作曲/编曲等制作人员行）。"""
    if not lrc_text:
        return ""
    skip_pat = re.compile(
        r"(?:作词|作曲|编曲|演唱|歌手|混音|母带|制作|和声|吉他|贝斯|鼓手|钢琴|出品|监制|录音|企划|发行|词[:：]|曲[:：]|OP|SP|Lyric|Composer|Arrang|Mixed|Master|Producer|Studio)",
        re.I,
    )
    lines = parse_lrc_text(lrc_text)
    for item in lines:
        txt = (item.get("text") or "").strip()
        if len(txt) < 4 or len(txt) > 36:
            continue
        if skip_pat.search(txt):
            continue
        if re.match(r"^[\d\s:\-\.~·•/\\]+$", txt):
            continue
        return txt
    return ""


def clean_song_queries(title: str, artist: str = "") -> list[str]:
    t = (title or "").strip()
    a = (artist or "").strip()
    if a in ("B站", "抖音", "TikTok", "其它", "提取归档", "本地导入", "01_B站", "04_其它"):
        a = ""

    clean_t, clean_a = core.strip_version_tags(t, a)
    corner_quotes = re.findall(r"「([^「」]{1,30})」", t)
    book_quotes = re.findall(r"《([^《》]{1,30})》", t)

    stripped = re.sub(r"【[^】]*】|\[[^\]]*\]|\([^)]*\)|（[^）]*）", " ", t)
    stripped = re.sub(r"(?:角色PV|音乐MV|官方MV|完整版|高清版|无损版|纯享版|EP|PV|MV|p0\d)", " ", stripped, flags=re.I)
    stripped = re.sub(r"[《》「」：:——\-_，,。!！?？]+", " ", stripped)
    stripped = re.sub(r"\s+", " ", stripped).strip()

    candidates: list[str] = []
    if clean_t:
        if clean_a and clean_a not in clean_t:
            candidates.append(f"{clean_t} {clean_a}")
        candidates.append(clean_t)

    for q in corner_quotes:
        q = q.strip()
        if not q:
            continue
        if book_quotes:
            candidates.append(f"{q} {book_quotes[0].strip()}")
        if clean_a:
            candidates.append(f"{q} {clean_a}")
        candidates.append(q)

    for q in book_quotes:
        q = q.strip()
        if not q:
            continue
        if clean_a:
            candidates.append(f"{q} {clean_a}")
        candidates.append(q)

    if stripped:
        if clean_a and clean_a not in stripped:
            candidates.append(f"{stripped} {clean_a}")
        candidates.append(stripped)
    if t:
        candidates.append(t)

    seen = set()
    out = []
    for c in candidates:
        k = c.lower()
        if c and k not in seen:
            seen.add(k)
            out.append(c)
    return out[:7]


def parse_lrc_text(lrc_text: str) -> list[dict]:
    lrc_pat = re.compile(r"\[(\d+):(\d+(?:\.\d+)?)\]")
    parsed = []
    for raw_line in (lrc_text or "").splitlines():
        matches = list(lrc_pat.finditer(raw_line))
        if not matches:
            continue
        txt = lrc_pat.sub("", raw_line).strip()
        if not txt:
            continue
        for m in matches:
            sec = int(m.group(1)) * 60 + float(m.group(2))
            parsed.append({"start": round(sec, 3), "end": round(sec + 5.0, 3), "text": txt})
    parsed.sort(key=lambda x: x["start"])
    for i in range(len(parsed) - 1):
        parsed[i]["end"] = max(parsed[i]["start"] + 0.2, parsed[i + 1]["start"])
    return parsed


class AuthorizedLyricsProvider:
    """正规授权歌词服务抽象接口（扩展点：未取得合法授权前严禁抓取受保护商业歌词）。"""

    name: str = "abstract"

    def fetch_synced_lyrics(self, track: dict, clean_title: str, clean_artist: str, duration: float, version_tags: list[str]) -> str:
        raise NotImplementedError


def read_embedded_lyrics(audio_path: Path | None) -> str:
    """优先从音频文件内嵌标签（LYRICS / USLT / UNSYNCEDLYRICS）读取内嵌歌词。"""
    if not audio_path or not audio_path.exists():
        return ""
    ffprobe = core.resolve_tool("ffprobe")
    if not ffprobe:
        return ""
    try:
        res = core._run(
            [ffprobe, "-v", "quiet", "-print_format", "json", "-show_entries", "format_tags:stream_tags", str(audio_path)],
            timeout=10,
        )
        if res.returncode != 0 or not res.stdout:
            return ""
        data = json.loads(res.stdout)
        tags = {}
        tags.update((data.get("format") or {}).get("tags") or {})
        for st in (data.get("streams") or []):
            tags.update(st.get("tags") or {})
        for k, v in tags.items():
            kl = str(k or "").lower()
            if any(token in kl for token in ("lyrics", "uslt", "sylt", "lyr")) and isinstance(v, str) and len(v.strip()) > 12:
                return v.strip()
    except Exception:
        pass
    return ""


def _validate_lrc_timeline(lrc_text: str, duration: float) -> bool:
    """校验 LRC 时间轴合理性：至少 4 行有效歌词、时间单调且不显著超出音频总时长。"""
    lines = parse_lrc_text(lrc_text)
    if len(lines) < 4:
        return False
    if duration > 15:
        if lines[-1]["start"] > duration + 10.0:
            return False
        if lines[0]["start"] < 0 or lines[0]["start"] > duration * 0.7:
            return False
    return True


def _strip_lrc_timestamps(text: str) -> str:
    """将 LRC 歌词剥离时间戳转为干净可读的普通文本歌词。"""
    out = []
    for raw in (text or "").splitlines():
        cleaned = re.sub(r"\[(?:\d{1,3}:\d{2}(?:[\.:]\d{1,3})?|[a-z]{2}:[^\]]*)\]", "", raw).strip()
        if cleaned:
            out.append(cleaned)
    return "\n".join(out)


def _scale_lrc_timeline(lrc_text: str, scale: float) -> str:
    """按温和的速度比例系数（仅 0.85~1.18 范围内）修正 LRC 时间戳。"""
    if not (0.85 <= scale <= 1.18) or abs(scale - 1.0) < 0.015:
        return lrc_text

    def _repl(m):
        mm = int(m.group(1))
        ss = int(m.group(2))
        frac = m.group(3) or "0"
        sec = mm * 60.0 + ss + float(f"0.{frac}")
        new_sec = max(0.0, sec * scale)
        nmm = int(new_sec // 60)
        nss = new_sec - nmm * 60
        return f"[{nmm:02d}:{nss:05.2f}]"

    return re.sub(r"\[(\d{1,3}):(\d{2})(?:[\.:](\d{1,3}))?\]", _repl, lrc_text)


def search_lrclib_candidates(
    query_title: str,
    query_artist: str = "",
    duration: float = 0.0,
    version_tags: list[str] | None = None,
    limit: int = 8,
) -> tuple[list[dict], bool]:
    """
    综合评分检索 LRCLIB 候选歌词：
    - 不再硬性跳过 Live/Cover/Remix 等衍生版本，也不因 6 秒时长差直接拒绝；
    - 优先匹配相同版本，其次匹配同作品其他版本（衍生版本若无法可靠同步则自动降级为 plain 普通歌词）；
    - 同时保留普通文本歌词 (plainLyrics) 回退；
    - 返回 (candidates, had_network_success)，网络异常时 had_network_success=False，绝不写长期无歌词缓存。
    """
    from core import recognition as _rec

    raw_title = (query_title or "").strip()
    raw_artist = (query_artist or "").strip()
    vtags = list(version_tags or _rec.detect_version_tags(f"{raw_title} {raw_artist}"))
    is_var = _rec.is_variant_version(vtags)
    vset = set(vtags)

    clean_t, clean_a = core.strip_version_tags(raw_title, raw_artist)
    aliases = core._expand_artist_aliases(raw_title, clean_a)
    queries = clean_song_queries(raw_title, raw_artist)
    for al in aliases[:2]:
        q_al = f"{clean_t} {al}".strip()
        if q_al and q_al not in queries:
            queries.insert(0, q_al)
    if clean_t and clean_t not in queries:
        queries.append(clean_t)

    artist_norms = [core._norm_compare(x) for x in (aliases or ([clean_a] if clean_a else [])) if core._norm_compare(x)]
    had_network_success = False
    scored: list[dict] = []
    seen_ids: set[str] = set()

    for q in queries[:5]:
        url = f"https://lrclib.net/api/search?q={urllib.parse.quote(q)}"
        for use_proxy in (True, False):
            try:
                raw = core._http_get_bytes(url, timeout=8.0, use_proxy=use_proxy)
                items = json.loads(raw.decode("utf-8", "ignore"))
                if not isinstance(items, list):
                    continue
                had_network_success = True
                for item in items:
                    if item.get("instrumental"):
                        continue
                    cid = str(item.get("id") or f"{item.get('trackName')}|{item.get('artistName')}|{item.get('duration')}")
                    if cid in seen_ids:
                        continue
                    seen_ids.add(cid)

                    synced = (item.get("syncedLyrics") or "").strip()
                    plain = (item.get("plainLyrics") or "").strip()
                    if not synced and not plain:
                        continue

                    item_dur = float(item.get("duration") or 0)
                    item_title = (item.get("trackName") or "").strip()
                    item_artist = (item.get("artistName") or "").strip()
                    item_album = (item.get("albumName") or "").strip()

                    title_score = core._score_official_match(
                        clean_t,
                        clean_a,
                        item_title,
                        item_artist,
                        cand_album=item_album,
                        artist_aliases=aliases,
                        require_artist_when_known=False,
                    )
                    if title_score < 58.0:
                        continue

                    cand_vtags = _rec.detect_version_tags(f"{item_title} {item_album}")
                    cand_vset = set(cand_vtags)
                    same_version = cand_vset == vset
                    cand_is_var = _rec.is_variant_version(cand_vtags)

                    # 综合评分：歌名歌手基础分 + 版本一致加分 + 时长贴近度 + 同步可用性
                    score = title_score
                    if artist_norms:
                        item_anorm = core._norm_compare(item_artist)
                        if any(an in item_anorm or item_anorm in an for an in artist_norms if an):
                            score += 24.0
                    if same_version:
                        score += 26.0
                    elif is_var and not cand_is_var:
                        # 衍生版本匹配到原版作品：允许作为参考歌词，但降低同步信任度
                        score += 6.0
                    elif (not is_var) and cand_is_var:
                        score -= 18.0

                    dur_diff = abs(duration - item_dur) if (duration > 15 and item_dur > 15) else None
                    time_scale = 1.0
                    can_sync = bool(synced and _validate_lrc_timeline(synced, max(duration, item_dur)))

                    if dur_diff is not None:
                        if dur_diff <= 3.0:
                            score += 36.0
                        elif dur_diff <= 8.0:
                            score += 24.0
                        elif dur_diff <= 20.0:
                            score += 10.0
                        elif dur_diff <= 45.0:
                            score -= 4.0
                        else:
                            score -= 18.0

                        # 针对加速/降速或轻微时长偏差计算温和比例修正
                        ratio = duration / item_dur if item_dur > 15 else 1.0
                        if can_sync and same_version and 0.88 <= ratio <= 1.15 and dur_diff > 4.0:
                            time_scale = round(ratio, 4)

                    # 衍生版本（Live/Cover/DJ/Remix）若命中非同版本歌词，或无法确认时长贴近（<= 6s），则不伪造同步时间轴，优雅降级普通文本歌词
                    sync_mode = "synced"
                    final_synced = synced
                    final_plain = plain or _strip_lrc_timestamps(synced)
                    if not can_sync:
                        sync_mode = "plain"
                        final_synced = ""
                    elif is_var and ((not same_version) or dur_diff is None or dur_diff > 6.0):
                        sync_mode = "plain"
                        final_synced = ""
                    elif dur_diff is not None and dur_diff > 18.0 and time_scale == 1.0:
                        sync_mode = "plain"
                        final_synced = ""
                    elif time_scale != 1.0:
                        final_synced = _scale_lrc_timeline(synced, time_scale)

                    if sync_mode == "synced":
                        score += 14.0
                    if core.has_chinese(final_synced or final_plain):
                        score += 5.0

                    scored.append(
                        {
                            "id": cid,
                            "title": item_title,
                            "artist": item_artist,
                            "album": item_album,
                            "duration": round(item_dur, 1),
                            "dur_diff": round(dur_diff, 1) if dur_diff is not None else None,
                            "same_version": same_version,
                            "sync_mode": sync_mode,  # synced | plain
                            "time_scale": time_scale,
                            "synced_lyrics": final_synced,
                            "plain_lyrics": final_plain,
                            "score": round(score, 1),
                        }
                    )
                break
            except Exception:
                continue
        if scored and max(x["score"] for x in scored) >= 165.0:
            break

    scored.sort(key=lambda x: x["score"], reverse=True)
    return scored[:limit], had_network_success


def fetch_lrclib_lyrics(track: dict, force: bool = False, invalidate_fn=None) -> tuple[str, str, bool]:
    """
    综合评分自动匹配歌词，支持同步歌词与普通文本歌词回退：
    返回: (synced_lrc, plain_text, network_failed)
    - 网络异常绝不写入 .miss 缓存，允许随时重试；
    - force=True 重搜失败时绝不清除已有可用歌词缓存！
    """
    from core import recognition as _rec

    lrc_cache = CACHE_DIR / "lyrics" / f"{track['id']}.lrc"
    plain_cache = CACHE_DIR / "lyrics" / f"{track['id']}.plain.txt"
    miss_flag = CACHE_DIR / "lyrics" / f"{track['id']}.miss"
    dur = float(track.get("duration") or 0)
    raw_title = (track.get("title") or "").strip()
    raw_artist = (track.get("artist") or "").strip()

    # 纯音乐/伴奏仅在手动搜索时才查，自动阶段不误塞歌词
    vtags = _rec.detect_version_tags(f"{raw_title} {raw_artist} {track.get('orig_title') or ''} {track.get('version_tag') or ''}")
    if "伴奏" in vtags and not force:
        return "", "", False

    if not force:
        if lrc_cache.exists() and lrc_cache.stat().st_size > 10:
            cached = lrc_cache.read_text(encoding="utf-8", errors="ignore")
            if _validate_lrc_timeline(cached, dur):
                return cached, "", False
        if plain_cache.exists() and plain_cache.stat().st_size > 10:
            return "", plain_cache.read_text(encoding="utf-8", errors="ignore"), False
        # 仅短期缓存确认无结果的曲目（6 小时，而非 3 天）
        if miss_flag.exists() and (time.time() - miss_flag.stat().st_mtime < 6 * 3600):
            return "", "", False

    lrc_cache.parent.mkdir(parents=True, exist_ok=True)
    candidates, had_net = search_lrclib_candidates(raw_title, raw_artist, duration=dur, version_tags=vtags, limit=6)

    if candidates and candidates[0]["score"] >= 82.0:
        best = candidates[0]
        if best["sync_mode"] == "synced" and best["synced_lyrics"]:
            lrc_cache.write_text(best["synced_lyrics"], encoding="utf-8")
            plain_cache.unlink(missing_ok=True)
            miss_flag.unlink(missing_ok=True)
            if invalidate_fn:
                invalidate_fn()
            return best["synced_lyrics"], "", False
        if best["plain_lyrics"]:
            plain_cache.write_text(best["plain_lyrics"], encoding="utf-8")
            miss_flag.unlink(missing_ok=True)
            if invalidate_fn:
                invalidate_fn()
            return "", best["plain_lyrics"], False

    # 网络异常时绝不写 miss 缓存，且保留旧有可用歌词！
    if not had_net:
        old_lrc = lrc_cache.read_text(encoding="utf-8", errors="ignore") if lrc_cache.exists() else ""
        old_plain = plain_cache.read_text(encoding="utf-8", errors="ignore") if plain_cache.exists() else ""
        return old_lrc, old_plain, True

    # 重搜无新结果时仍保留已有可用歌词，绝不清空
    if force:
        if lrc_cache.exists() and lrc_cache.stat().st_size > 10:
            return lrc_cache.read_text(encoding="utf-8", errors="ignore"), "", False
        if plain_cache.exists() and plain_cache.stat().st_size > 10:
            return "", plain_cache.read_text(encoding="utf-8", errors="ignore"), False

    miss_flag.write_text("miss", encoding="utf-8")
    return "", "", False


def fetch_itunes_cover(track: dict, force: bool = False, invalidate_fn=None) -> Path | None:
    """
    多源获取官方 1:1 高清原版专辑封面（Apple Music + Deezer + MusicBrainz）。
    当现有封面为 16:9 横屏视频截图时，即使 force=False 也会主动升级为 1:1 官方图。
    """
    cur_cov = Path(track["_cover"]) if track.get("_cover") else None
    cur_is_landscape = bool(track.get("cover_is_landscape")) or is_landscape_image(cur_cov)
    if not force and cur_cov and cur_cov.exists() and not cur_is_landscape:
        return cur_cov

    dst = CACHE_DIR / "auto_covers" / f"{track['id']}.jpg"
    miss_flag = CACHE_DIR / "auto_covers" / f"{track['id']}.miss"
    if not force:
        if dst.exists() and dst.stat().st_size > 256 and not is_landscape_image(dst):
            return dst
        if miss_flag.exists() and (time.time() - miss_flag.stat().st_mtime < 86400 * 3):
            return None

    dst.parent.mkdir(parents=True, exist_ok=True)
    hits = core.search_official_covers(track.get("title", ""), track.get("artist", ""), limit=5, strict=True)
    for hit in hits:
        art_url = hit.get("cover_url") or ""
        if not art_url:
            continue
        for use_proxy in (True, False):
            try:
                img_bytes = core._http_get_bytes(art_url, timeout=12.0, use_proxy=use_proxy)
                if len(img_bytes) > 1024:
                    dst.write_bytes(img_bytes)
                    # 验证下载到的图片确实是清晰的正方形/近正方形图，避免个别源返回异常宽图
                    if is_landscape_image(dst):
                        dst.unlink(missing_ok=True)
                        continue
                    miss_flag.unlink(missing_ok=True)
                    if invalidate_fn:
                        invalidate_fn()
                    return dst
            except Exception:
                continue

    miss_flag.write_text("miss", encoding="utf-8")
    return None


def parse_lyrics(track: dict, auto_fetch: bool = True, force_refresh: bool = False, invalidate_fn=None) -> dict:
    """
    歌词严格优先级：
    1) 用户手动导入/编辑歌词 (.custom.lrc)
    2) 本地同名 LRC 文件 (.lrc)
    3) 音频文件内嵌歌词 (USLT / LYRICS)
    4) 经 6 维度严格校验的授权/开放同步歌词（无法确认时返回 none，绝不误套原版时间轴）
    """
    user_data = storage.load_user_data()
    offset = float((user_data.get("lyrics_offsets") or {}).get(track["id"], 0.0))

    lines = []
    source = "none"
    raw_lrc = ""

    lrc_candidates = [
        ("custom_lrc", CACHE_DIR / "lyrics" / f"{track['id']}.custom.lrc"),
        ("lrc", track["_path"].with_suffix(".lrc")),
    ]
    if not force_refresh:
        for src_name, lp in lrc_candidates:
            if lp.exists() and lp.stat().st_size > 10:
                raw_lrc = lp.read_text(encoding="utf-8", errors="ignore")
                lines = parse_lrc_text(raw_lrc)
                if lines:
                    source = src_name
                    break

    # 尝试读取音频内嵌歌词
    if not lines and not force_refresh:
        emb = read_embedded_lyrics(track.get("_path"))
        if emb:
            emb_lines = parse_lrc_text(emb)
            if emb_lines:
                raw_lrc = emb
                lines = emb_lines
                source = "embedded"

    # 本地缓存已验证歌词（支持同步与普通纯文本回退）
    plain_text = ""
    network_failed = False
    if not lines and not force_refresh:
        cached_lp = CACHE_DIR / "lyrics" / f"{track['id']}.lrc"
        if cached_lp.exists() and cached_lp.stat().st_size > 10:
            dur = float(track.get("duration") or 0)
            cand_txt = cached_lp.read_text(encoding="utf-8", errors="ignore")
            if _validate_lrc_timeline(cand_txt, dur):
                raw_lrc = cand_txt
                lines = parse_lrc_text(cand_txt)
                if lines:
                    source = "lrclib"
        if not lines:
            plain_p = CACHE_DIR / "lyrics" / f"{track['id']}.plain.txt"
            if plain_p.exists() and plain_p.stat().st_size > 10:
                plain_text = plain_p.read_text(encoding="utf-8", errors="ignore")
                source = "plain_lyrics"

    if (not lines and not plain_text and auto_fetch) or force_refresh:
        fetched_sync, fetched_plain, network_failed = fetch_lrclib_lyrics(track, force=force_refresh, invalidate_fn=invalidate_fn)
        if fetched_sync:
            raw_lrc = fetched_sync
            lines = parse_lrc_text(fetched_sync)
            if lines:
                source = "lrclib"
                plain_text = ""
        elif fetched_plain and not lines:
            plain_text = fetched_plain
            source = "plain_lyrics"

    # 若内嵌歌词没有时间轴，也作为普通文本歌词回退显示
    if not lines and not plain_text and isinstance(track.get("_path"), Path):
        emb_raw = read_embedded_lyrics(track["_path"])
        if emb_raw and not parse_lrc_text(emb_raw):
            plain_text = emb_raw
            source = "embedded_plain"

    if not lines:
        tl_path: Path | None = track.get("_timeline")
        if tl_path and tl_path.exists():
            pattern = re.compile(r"^\[(\d+):(\d+)\s*->\s*(\d+):(\d+)\]\s*(.+)$")
            for line in tl_path.read_text(encoding="utf-8", errors="ignore").splitlines():
                m = pattern.match(line.strip())
                if m:
                    start = int(m.group(1)) * 60 + int(m.group(2))
                    end = int(m.group(3)) * 60 + int(m.group(4))
                    lines.append({"start": start, "end": end, "text": m.group(5).strip()})
            if lines:
                source = "whisper"

    md_path: Path | None = track.get("_clean_md")
    raw_md = md_path.read_text(encoding="utf-8", errors="ignore") if (md_path and md_path.exists()) else ""
    if not plain_text and raw_md:
        plain_text = raw_md
    reason = ""
    if not lines and not plain_text:
        if network_failed:
            reason = "歌词服务暂时无法连接，请检查网络后重试"
        else:
            from . import recognition as _rec

            vtags = _rec.detect_version_tags(f"{track.get('orig_title') or ''} {track.get('title') or ''} {track.get('album') or ''}")
            if "伴奏" in vtags:
                reason = "纯音乐或伴奏版本"
    elif plain_text and not lines:
        reason = "已匹配到参考文本歌词（当前版本未强行套用时间轴）"

    rates = user_data.get("lyrics_rates") or {}
    lrc_rate = float(rates.get(track["id"], 1.0))

    return {
        "timeline": lines,
        "plain_lyrics": plain_text,
        "sync_mode": "synced" if lines else ("plain" if plain_text else "none"),
        "source": source,
        "lyrics_status": "verified" if lines else ("plain" if plain_text else "none"),
        "network_failed": network_failed,
        "reason": reason,
        "offset": offset,
        "rate": lrc_rate,
        "raw_lrc": raw_lrc or plain_text,
        "markdown": raw_md,
    }


def extract_waveform_peaks(audio_path: Path, track_id: str, bins: int = 120) -> list[float]:
    """按需提取真实音频波形峰值包络并缓存（供进度条波形预览），绝不阻塞播放。"""
    import math as _math
    import struct as _struct
    import subprocess as _sub

    wf_file = CACHE_DIR / "waveforms" / f"{track_id}_{bins}.json"
    if wf_file.exists():
        try:
            cached = json.loads(wf_file.read_text(encoding="utf-8"))
            if isinstance(cached, list) and len(cached) >= 16:
                return cached
        except Exception:
            pass

    ff = core.resolve_tool("ffmpeg")
    if not ff or not audio_path or not audio_path.exists():
        return []
    try:
        cmd = [ff, "-v", "error", "-i", str(audio_path), "-ac", "1", "-ar", "1200", "-f", "s16le", "pipe:1"]
        kwargs = dict(capture_output=True, timeout=12)
        if os.name == "nt":
            kwargs["creationflags"] = 0x08000000
        res = _sub.run(cmd, **kwargs)
        raw = res.stdout or b""
        n_samples = len(raw) // 2
        if n_samples < bins * 2:
            return []
        samples = _struct.unpack(f"<{n_samples}h", raw[: n_samples * 2])
        step = max(1, n_samples // bins)
        peaks = []
        for i in range(bins):
            seg = samples[i * step : (i + 1) * step]
            if not seg:
                peaks.append(0.1)
                continue
            rms = _math.sqrt(sum(s * s for s in seg) / len(seg)) / 32768.0
            peaks.append(rms)
        mx = max(peaks) or 1.0
        out = [round(max(0.08, min(1.0, p / mx)), 3) for p in peaks]
        wf_file.parent.mkdir(parents=True, exist_ok=True)
        wf_file.write_text(json.dumps(out), encoding="utf-8")
        return out
    except Exception:
        return []


def measure_track_loudness(audio_path: Path, track_id: str, target_lufs: float = -14.0) -> dict:
    """
    真实响度分析：优先读取音频内嵌 ReplayGain 标签，其次用 ffmpeg ebur128 测量集成响度 (LUFS)，
    计算无损线性增益系数（不压缩音频动态），并本地缓存。
    """
    import subprocess as _sub

    ld_file = CACHE_DIR / "loudness" / f"{track_id}.json"
    if ld_file.exists():
        try:
            data = json.loads(ld_file.read_text(encoding="utf-8"))
            if isinstance(data, dict) and "gain_linear" in data:
                return data
        except Exception:
            pass

    if not audio_path or not audio_path.exists():
        return {"ok": False, "gain_db": 0.0, "gain_linear": 1.0, "method": "none"}

    # 1) 优先读取内嵌 ReplayGain 标签
    ffprobe = core.resolve_tool("ffprobe")
    if ffprobe:
        try:
            r = core._run(
                [ffprobe, "-v", "quiet", "-print_format", "json", "-show_entries", "format_tags:stream_tags", str(audio_path)],
                timeout=8,
            )
            if r.returncode == 0 and r.stdout:
                d = json.loads(r.stdout)
                tags = dict((d.get("format") or {}).get("tags") or {})
                for st in d.get("streams") or []:
                    tags.update(st.get("tags") or {})
                for k, v in tags.items():
                    if str(k).lower() == "replaygain_track_gain":
                        m = re.search(r"([+-]?\d+(?:\.\d+)?)", str(v))
                        if m:
                            gdb = max(-12.0, min(9.0, float(m.group(1))))
                            out = {"ok": True, "gain_db": round(gdb, 2), "gain_linear": round(10 ** (gdb / 20.0), 4), "method": "replaygain"}
                            ld_file.parent.mkdir(parents=True, exist_ok=True)
                            ld_file.write_text(json.dumps(out), encoding="utf-8")
                            return out
        except Exception:
            pass

    # 2) 使用 ffmpeg ebur128 测量真实集成响度 (LUFS)
    ff = core.resolve_tool("ffmpeg")
    if ff:
        try:
            cmd = [ff, "-hide_banner", "-nostats", "-i", str(audio_path), "-af", "ebur128=framelog=quiet", "-f", "null", "-"]
            kwargs = dict(capture_output=True, text=True, encoding="utf-8", errors="ignore", timeout=20)
            if os.name == "nt":
                kwargs["creationflags"] = 0x08000000
            res = _sub.run(cmd, **kwargs)
            m_i = re.search(r"I:\s*([+-]?\d+(?:\.\d+)?)\s*LUFS", res.stderr or "")
            if m_i:
                lufs = float(m_i.group(1))
                gdb = max(-12.0, min(8.0, target_lufs - lufs))
                out = {
                    "ok": True,
                    "lufs": round(lufs, 2),
                    "target_lufs": target_lufs,
                    "gain_db": round(gdb, 2),
                    "gain_linear": round(10 ** (gdb / 20.0), 4),
                    "method": "ebur128",
                }
                ld_file.parent.mkdir(parents=True, exist_ok=True)
                ld_file.write_text(json.dumps(out), encoding="utf-8")
                return out
        except Exception:
            pass

    return {"ok": False, "gain_db": 0.0, "gain_linear": 1.0, "method": "fallback"}


def rewrite_audio_tags_lossless(
    src: Path, title: str, artist: str, album: str, cover: Path | None = None
) -> bool:
    """用 ffmpeg -c:a copy 零损写回真实音频文件的元数据与封面。"""
    ff = core.resolve_tool("ffmpeg") or "ffmpeg"
    ext = src.suffix.lower()
    if ext not in (".flac", ".mp3", ".m4a", ".ogg", ".opus"):
        return False

    tmp = src.with_name(f"{src.stem}.tagtmp_{os.getpid()}{ext}")
    meta = core._build_metadata_args(title=title, artist=artist, album=album)
    has_cover = bool(cover and cover.exists() and cover.stat().st_size > 256 and ext in (".flac", ".mp3", ".m4a"))

    def _run_rewrite(with_cover: bool) -> bool:
        cmd = [ff, "-y", "-i", str(src)]
        if with_cover:
            cmd += [
                "-i",
                str(cover),
                "-map",
                "0:a:0",
                "-map",
                "1:v:0",
                "-c:v",
                "mjpeg",
                "-disposition:v:0",
                "attached_pic",
            ]
        else:
            cmd += ["-map", "0:a:0"]
        cmd += ["-c:a", "copy"]
        if ext == ".mp3":
            cmd += ["-id3v2_version", "3", "-write_id3v1", "1"]
        elif ext == ".m4a":
            cmd += ["-movflags", "+faststart"]
        cmd += meta + [str(tmp)]
        res = core._run(cmd, timeout=180)
        return res.returncode == 0 and tmp.exists() and tmp.stat().st_size > 1024

    try:
        ok = _run_rewrite(True) if has_cover else False
        if not ok:
            ok = _run_rewrite(False)
        if ok:
            os.replace(str(tmp), str(src))
            storage.db_delete_meta(str(src.resolve()))
            return True
        return False
    except Exception:
        return False
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass
