#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic v3.0 存储层模块：SQLite 增量曲库索引、真实入库时间、主机配置与用户数据持久化。
"""

import json
import os
import sqlite3
import sys
import threading
from pathlib import Path

sys.dont_write_bytecode = True

from core import paths as _paths

CACHE_DIR = _paths.CACHE_DIR
DB_FILE = CACHE_DIR / "library.db"
CONFIG_FILE = CACHE_DIR / "config.json"
USER_DATA_FILE = CACHE_DIR / "user_data.json"

_DB_LOCK = threading.Lock()
_CONFIG_LOCK = threading.Lock()
_USER_DATA_LOCK = threading.Lock()

_ON_CONFIG_SAVED = None


def set_config_saved_hook(fn) -> None:
    global _ON_CONFIG_SAVED
    _ON_CONFIG_SAVED = fn


def init_db() -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    with _DB_LOCK:
        conn = sqlite3.connect(str(DB_FILE))
        try:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS audio_meta (
                    path TEXT PRIMARY KEY,
                    mtime REAL NOT NULL,
                    size INTEGER NOT NULL,
                    meta_json TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS track_added (
                    path TEXT PRIMARY KEY,
                    added_at REAL NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS track_metadata (
                    track_id TEXT PRIMARY KEY,
                    raw_title TEXT DEFAULT '',
                    raw_artist TEXT DEFAULT '',
                    raw_uploader TEXT DEFAULT '',
                    raw_source_url TEXT DEFAULT '',
                    canonical_title TEXT DEFAULT '',
                    canonical_artist TEXT DEFAULT '',
                    canonical_album TEXT DEFAULT '',
                    version_tag TEXT DEFAULT '',
                    is_variant INTEGER DEFAULT 0,
                    mb_recording_id TEXT DEFAULT '',
                    mb_release_id TEXT DEFAULT '',
                    acoustid_id TEXT DEFAULT '',
                    fingerprint_hash TEXT DEFAULT '',
                    match_confidence TEXT DEFAULT 'none',
                    match_status TEXT DEFAULT 'unmatched',
                    candidates_json TEXT DEFAULT '[]',
                    cover_source TEXT DEFAULT 'brand_default',
                    cover_locked INTEGER DEFAULT 0,
                    cover_match_info TEXT DEFAULT '',
                    lyrics_source TEXT DEFAULT 'none',
                    lyrics_status TEXT DEFAULT 'none',
                    user_locked INTEGER DEFAULT 0,
                    updated_at REAL DEFAULT 0
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS play_history (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    track_id TEXT NOT NULL,
                    played_at REAL NOT NULL,
                    hour_of_day INTEGER NOT NULL
                )
                """
            )
            conn.execute("CREATE INDEX IF NOT EXISTS idx_play_history_tid ON play_history(track_id)")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_play_history_ts ON play_history(played_at)")
            conn.commit()
        finally:
            conn.close()


def db_get_meta(path_str: str, mtime: float, size: int) -> dict | None:
    with _DB_LOCK:
        conn = sqlite3.connect(str(DB_FILE))
        try:
            row = conn.execute(
                "SELECT mtime, size, meta_json FROM audio_meta WHERE path = ?",
                (path_str,),
            ).fetchone()
            if row and abs(row[0] - mtime) < 0.01 and row[1] == size:
                return json.loads(row[2])
        except Exception:
            return None
        finally:
            conn.close()
    return None


def db_put_meta(path_str: str, mtime: float, size: int, meta: dict) -> None:
    with _DB_LOCK:
        conn = sqlite3.connect(str(DB_FILE))
        try:
            conn.execute(
                "INSERT OR REPLACE INTO audio_meta (path, mtime, size, meta_json) VALUES (?, ?, ?, ?)",
                (path_str, mtime, size, json.dumps(meta, ensure_ascii=False)),
            )
            conn.commit()
        except Exception:
            pass
        finally:
            conn.close()


def db_delete_meta(path_str: str) -> None:
    with _DB_LOCK:
        conn = sqlite3.connect(str(DB_FILE))
        try:
            conn.execute("DELETE FROM audio_meta WHERE path = ?", (path_str,))
            conn.execute("DELETE FROM track_added WHERE path = ?", (path_str,))
            conn.commit()
        except Exception:
            pass
        finally:
            conn.close()


def db_get_all_track_metadata() -> dict[str, dict]:
    out: dict[str, dict] = {}
    with _DB_LOCK:
        conn = sqlite3.connect(str(DB_FILE))
        conn.row_factory = sqlite3.Row
        try:
            rows = conn.execute("SELECT * FROM track_metadata").fetchall()
            for r in rows:
                item = dict(r)
                try:
                    item["candidates"] = json.loads(item.get("candidates_json") or "[]")
                except Exception:
                    item["candidates"] = []
                item["is_variant"] = bool(item.get("is_variant"))
                item["cover_locked"] = bool(item.get("cover_locked"))
                item["user_locked"] = bool(item.get("user_locked"))
                out[item["track_id"]] = item
        except Exception:
            pass
        finally:
            conn.close()
    return out


def db_get_track_metadata(track_id: str) -> dict | None:
    return db_get_all_track_metadata().get(track_id)


def db_upsert_track_metadata(track_id: str, fields: dict) -> dict:
    existing = db_get_track_metadata(track_id) or {"track_id": track_id}
    merged = {**existing, **fields, "track_id": track_id}
    cands = merged.get("candidates")
    if isinstance(cands, list):
        merged["candidates_json"] = json.dumps(cands[:3], ensure_ascii=False)
    elif "candidates_json" not in merged:
        merged["candidates_json"] = "[]"
    merged["updated_at"] = float(fields.get("updated_at") or __import__("time").time())

    cols = [
        "track_id", "raw_title", "raw_artist", "raw_uploader", "raw_source_url",
        "canonical_title", "canonical_artist", "canonical_album", "version_tag", "is_variant",
        "mb_recording_id", "mb_release_id", "acoustid_id", "fingerprint_hash",
        "match_confidence", "match_status", "candidates_json",
        "cover_source", "cover_locked", "cover_match_info",
        "lyrics_source", "lyrics_status", "user_locked", "updated_at",
    ]
    vals = []
    for c in cols:
        v = merged.get(c, "")
        if c in ("is_variant", "cover_locked", "user_locked"):
            v = 1 if v else 0
        elif c == "updated_at":
            v = float(v or 0.0)
        else:
            v = str(v if v is not None else "")
        vals.append(v)

    placeholders = ",".join("?" for _ in cols)
    update_sql = ",".join(f"{c}=excluded.{c}" for c in cols if c != "track_id")
    with _DB_LOCK:
        conn = sqlite3.connect(str(DB_FILE))
        try:
            conn.execute(
                f"INSERT INTO track_metadata ({','.join(cols)}) VALUES ({placeholders}) "
                f"ON CONFLICT(track_id) DO UPDATE SET {update_sql}",
                vals,
            )
            conn.commit()
        finally:
            conn.close()
    return db_get_track_metadata(track_id) or merged


def db_delete_track_metadata(track_id: str) -> None:
    with _DB_LOCK:
        conn = sqlite3.connect(str(DB_FILE))
        try:
            conn.execute("DELETE FROM track_metadata WHERE track_id = ?", (track_id,))
            conn.commit()
        except Exception:
            pass
        finally:
            conn.close()


def db_record_play(track_id: str, played_at: float | None = None) -> None:
    """记录一次真实播放事件（含本地时间戳与小时数，绝不伪造数据，仅存本地 SQLite）。"""
    import time as _time
    from datetime import datetime as _dt

    ts = float(played_at or _time.time())
    hour = _dt.fromtimestamp(ts).hour
    with _DB_LOCK:
        conn = sqlite3.connect(str(DB_FILE))
        try:
            conn.execute(
                "INSERT INTO play_history (track_id, played_at, hour_of_day) VALUES (?, ?, ?)",
                (str(track_id), ts, int(hour)),
            )
            conn.commit()
        except Exception:
            pass
        finally:
            conn.close()


def db_get_play_history_summary() -> dict[str, dict]:
    """
    汇总每首歌曲的真实本地收听统计（供智能歌单使用）：
    - last_played: 最近播放时间戳
    - recent_30d: 近 30 天播放次数
    - night_plays: 夜间 (22:00-05:59) 播放次数
    - on_this_day: 往年同月同日是否有播放记录
    """
    import time as _time
    from datetime import datetime as _dt

    now = _time.time()
    cutoff_30d = now - 30 * 86400
    today = _dt.fromtimestamp(now)
    today_md = (today.month, today.day)
    today_year = today.year
    out: dict[str, dict] = {}
    with _DB_LOCK:
        conn = sqlite3.connect(str(DB_FILE))
        try:
            rows = conn.execute("SELECT track_id, played_at, hour_of_day FROM play_history").fetchall()
            for tid, ts, hr in rows:
                st = out.setdefault(
                    tid,
                    {"total": 0, "last_played": 0.0, "recent_30d": 0, "night_plays": 0, "on_this_day": False},
                )
                st["total"] += 1
                if ts > st["last_played"]:
                    st["last_played"] = float(ts)
                if ts >= cutoff_30d:
                    st["recent_30d"] += 1
                if int(hr) >= 22 or int(hr) <= 5:
                    st["night_plays"] += 1
                try:
                    dt = _dt.fromtimestamp(ts)
                    if dt.year < today_year and (dt.month, dt.day) == today_md:
                        st["on_this_day"] = True
                except Exception:
                    pass
        except Exception:
            pass
        finally:
            conn.close()
    return out


def db_get_or_record_added_map(path_defaults: list[tuple[str, float]]) -> dict[str, float]:
    """批量读取或首次写入歌曲真实入库时间戳（不伪造历史时间，一次事务完成）。"""
    if not path_defaults:
        return {}
    out: dict[str, float] = {}
    with _DB_LOCK:
        conn = sqlite3.connect(str(DB_FILE))
        try:
            existing = dict(conn.execute("SELECT path, added_at FROM track_added").fetchall())
            to_insert = []
            for p_key, fallback_ts in path_defaults:
                if p_key in existing:
                    out[p_key] = float(existing[p_key])
                else:
                    ts = float(fallback_ts)
                    out[p_key] = ts
                    to_insert.append((p_key, ts))
            if to_insert:
                conn.executemany(
                    "INSERT OR IGNORE INTO track_added (path, added_at) VALUES (?, ?)",
                    to_insert,
                )
                conn.commit()
        except Exception:
            for p_key, fallback_ts in path_defaults:
                out.setdefault(p_key, float(fallback_ts))
        finally:
            conn.close()
    return out


def load_config() -> dict:
    with _CONFIG_LOCK:
        try:
            if CONFIG_FILE.exists():
                data = json.loads(CONFIG_FILE.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    data.setdefault("folders", [])
                    data.setdefault("scan_usb", True)
                    data.setdefault("excluded_folders", [])
                    data.setdefault("lan_share_enabled", True)
                    data.setdefault("lan_share_ttl_hours", 24)
                    data.setdefault("share_allow_download", True)
                    data.setdefault("share_readonly", False)
                    data.setdefault("acoustid_api_key", "")
                    return data
        except Exception:
            pass
        return {
            "folders": [],
            "scan_usb": True,
            "excluded_folders": [],
            "lan_share_enabled": True,
            "lan_share_ttl_hours": 24,
            "share_allow_download": True,
            "share_readonly": False,
            "acoustid_api_key": "",
        }


def save_config(cfg: dict) -> None:
    with _CONFIG_LOCK:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        tmp = CONFIG_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(cfg, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(str(tmp), str(CONFIG_FILE))
    if _ON_CONFIG_SAVED is not None:
        try:
            _ON_CONFIG_SAVED()
        except Exception:
            pass


def load_user_data() -> dict:
    with _USER_DATA_LOCK:
        try:
            if USER_DATA_FILE.exists():
                data = json.loads(USER_DATA_FILE.read_text(encoding="utf-8"))
                if isinstance(data, dict):
                    data.setdefault("favorites", [])
                    data.setdefault("play_counts", {})
                    data.setdefault("playlists", [])
                    data.setdefault("overrides", {})
                    data.setdefault("lyrics_offsets", {})
                    data.setdefault("excluded_tracks", [])
                    data.setdefault("art_seeds", {})
                    data.setdefault("art_disabled", [])
                    data.setdefault("search_history", [])
                    data.setdefault("preview_history", [])
                    data.setdefault("watchlist", [])
                    return data
        except Exception:
            pass
        return {
            "favorites": [],
            "play_counts": {},
            "playlists": [],
            "overrides": {},
            "lyrics_offsets": {},
            "excluded_tracks": [],
            "art_seeds": {},
            "art_disabled": [],
            "search_history": [],
            "preview_history": [],
            "watchlist": [],
        }


def save_user_data(data: dict) -> None:
    with _USER_DATA_LOCK:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        tmp = USER_DATA_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(str(tmp), str(USER_DATA_FILE))
