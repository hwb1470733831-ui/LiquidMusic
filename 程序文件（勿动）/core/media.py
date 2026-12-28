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


def clean_song_queries(title: str, artist: str = "") -> list[str]:
    t = (title or "").strip()
    a = (artist or "").strip()
    if a in ("B站", "抖音", "TikTok", "其它", "提取归档", "本地导入"):
        a = ""

    corner_quotes = re.findall(r"「([^「」]{1,30})」", t)
    book_quotes = re.findall(r"《([^《》]{1,30})》", t)

    stripped = re.sub(r"【[^】]*】|\[[^\]]*\]|\([^)]*\)|（[^）]*）", " ", t)
    stripped = re.sub(r"(?:角色PV|音乐MV|官方MV|完整版|高清版|无损版|纯享版|EP|PV|MV|p0\d)", " ", stripped, flags=re.I)
    stripped = re.sub(r"[《》「」：:——\-_，,。!！?？]+", " ", stripped)
    stripped = re.sub(r"\s+", " ", stripped).strip()

    candidates: list[str] = []
    for q in corner_quotes:
        q = q.strip()
        if not q:
            continue
        if book_quotes:
            candidates.append(f"{q} {book_quotes[0].strip()}")
        if a:
            candidates.append(f"{q} {a}")
        candidates.append(q)

    for q in book_quotes:
        q = q.strip()
        if not q:
            continue
        if a:
            candidates.append(f"{q} {a}")
        candidates.append(q)

    if stripped:
        if a and a not in stripped:
            candidates.append(f"{stripped} {a}")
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
    return out[:6]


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


def fetch_lrclib_lyrics(track: dict, force: bool = False, invalidate_fn=None) -> str:
    lrc_cache = CACHE_DIR / "lyrics" / f"{track['id']}.lrc"
    miss_flag = CACHE_DIR / "lyrics" / f"{track['id']}.miss"
    dur = float(track.get("duration") or 0)
    raw_title = (track.get("title") or "").strip()
    raw_artist = (track.get("artist") or "").strip()

    if not force:
        if lrc_cache.exists() and lrc_cache.stat().st_size > 10:
            cached = lrc_cache.read_text(encoding="utf-8", errors="ignore")
            cached_lines = parse_lrc_text(cached)
            if not (dur > 20 and cached_lines and cached_lines[-1]["start"] > dur + 18):
                return cached
            lrc_cache.unlink(missing_ok=True)
        if miss_flag.exists() and (time.time() - miss_flag.stat().st_mtime < 86400 * 3):
            return ""

    lrc_cache.parent.mkdir(parents=True, exist_ok=True)
    queries = clean_song_queries(raw_title, raw_artist)
    core_tokens = re.findall(r"「([^「」]{1,30})」|《([^《》]{1,30})》", raw_title)
    core_names = [a or b for a, b in core_tokens if (a or b)]
    artist_norm = re.sub(r"[\s\-_·:：,，&/]+", "", raw_artist.lower())

    best_lrc = ""
    best_score = -1.0
    for q in queries:
        url = f"https://lrclib.net/api/search?q={urllib.parse.quote(q)}"
        for use_proxy in (True, False):
            try:
                raw = core._http_get_bytes(url, timeout=8.0, use_proxy=use_proxy)
                items = json.loads(raw.decode("utf-8", "ignore"))
                if not isinstance(items, list):
                    continue
                for item in items:
                    synced = (item.get("syncedLyrics") or "").strip()
                    if not synced:
                        continue
                    lines = parse_lrc_text(synced)
                    if len(lines) < 3:
                        continue
                    item_dur = float(item.get("duration") or 0)
                    if dur > 15 and item_dur > 15 and abs(dur - item_dur) > 15:
                        continue
                    if dur > 15 and lines[-1]["start"] > dur + 14:
                        continue
                    item_title = (item.get("trackName") or "").lower()
                    item_artist = (item.get("artistName") or "").lower()
                    item_album = (item.get("albumName") or "").lower()
                    combined = f"{item_title} {item_artist} {item_album}"
                    item_artist_norm = re.sub(r"[\s\-_·:：,，&/]+", "", item_artist)
                    artist_matched = bool(
                        artist_norm
                        and len(artist_norm) >= 2
                        and (artist_norm in item_artist_norm or item_artist_norm in artist_norm)
                    )
                    if core_names and not any(cn.lower() in combined for cn in core_names):
                        continue
                    if not artist_matched and dur > 15 and item_dur > 15 and abs(dur - item_dur) > 7:
                        continue
                    score = 100.0
                    if dur > 10 and item_dur > 10:
                        diff = abs(dur - item_dur)
                        score += 50 if diff <= 3 else (30 if diff <= 8 else 10)
                    if artist_matched:
                        score += 35
                    if core_names and any(cn.lower() in item_title for cn in core_names):
                        score += 25
                    if core.has_chinese(synced):
                        score += 8
                    if score > best_score:
                        best_score = score
                        best_lrc = synced
                if best_lrc and best_score >= 155:
                    break
            except Exception:
                continue
        if best_lrc and best_score >= 155:
            break

    if best_lrc:
        lrc_cache.write_text(best_lrc, encoding="utf-8")
        miss_flag.unlink(missing_ok=True)
        if invalidate_fn:
            invalidate_fn()
        return best_lrc
    lrc_cache.unlink(missing_ok=True)
    miss_flag.write_text("miss", encoding="utf-8")
    return ""


def fetch_itunes_cover(track: dict, force: bool = False, invalidate_fn=None) -> Path | None:
    if not force and track.get("_cover") and Path(track["_cover"]).exists():
        return Path(track["_cover"])

    dst = CACHE_DIR / "auto_covers" / f"{track['id']}.jpg"
    miss_flag = CACHE_DIR / "auto_covers" / f"{track['id']}.miss"
    if not force:
        if dst.exists() and dst.stat().st_size > 256:
            return dst
        if miss_flag.exists() and (time.time() - miss_flag.stat().st_mtime < 86400 * 3):
            return None

    dst.parent.mkdir(parents=True, exist_ok=True)
    queries = clean_song_queries(track.get("title", ""), track.get("artist", ""))
    art_url = ""
    for q in queries:
        for country in ("CN", "US"):
            api = (
                f"https://itunes.apple.com/search?term={urllib.parse.quote(q)}"
                f"&media=music&entity=song&limit=5&country={country}"
            )
            for use_proxy in (True, False):
                try:
                    raw = core._http_get_bytes(api, timeout=8.0, use_proxy=use_proxy)
                    data = json.loads(raw.decode("utf-8", "ignore"))
                    results = data.get("results") or []
                    if results:
                        u = results[0].get("artworkUrl100") or ""
                        if u:
                            art_url = re.sub(r"\d+x\d+bb\.", "600x600bb.", u)
                            break
                except Exception:
                    continue
            if art_url:
                break
        if art_url:
            break

    if art_url:
        for use_proxy in (True, False):
            try:
                img_bytes = core._http_get_bytes(art_url, timeout=12.0, use_proxy=use_proxy)
                if len(img_bytes) > 1024:
                    dst.write_bytes(img_bytes)
                    miss_flag.unlink(missing_ok=True)
                    if invalidate_fn:
                        invalidate_fn()
                    return dst
            except Exception:
                continue

    miss_flag.write_text("miss", encoding="utf-8")
    return None


def parse_lyrics(track: dict, auto_fetch: bool = True, force_refresh: bool = False, invalidate_fn=None) -> dict:
    user_data = storage.load_user_data()
    offset = float((user_data.get("lyrics_offsets") or {}).get(track["id"], 0.0))

    lines = []
    source = "none"
    raw_lrc = ""

    lrc_candidates = [
        ("custom_lrc", CACHE_DIR / "lyrics" / f"{track['id']}.custom.lrc"),
        ("lrc", track["_path"].with_suffix(".lrc")),
        ("lrclib", CACHE_DIR / "lyrics" / f"{track['id']}.lrc"),
    ]
    if not force_refresh:
        for src_name, lp in lrc_candidates:
            if lp.exists() and lp.stat().st_size > 10:
                raw_lrc = lp.read_text(encoding="utf-8", errors="ignore")
                lines = parse_lrc_text(raw_lrc)
                if lines:
                    source = src_name
                    break

    if (not lines and auto_fetch) or force_refresh:
        fetched = fetch_lrclib_lyrics(track, force=force_refresh, invalidate_fn=invalidate_fn)
        if fetched:
            raw_lrc = fetched
            lines = parse_lrc_text(fetched)
            if lines:
                source = "lrclib"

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
    return {
        "timeline": lines,
        "source": source,
        "offset": offset,
        "raw_lrc": raw_lrc,
        "markdown": raw_md,
    }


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
