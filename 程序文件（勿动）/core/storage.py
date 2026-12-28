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
        }


def save_user_data(data: dict) -> None:
    with _USER_DATA_LOCK:
        CACHE_DIR.mkdir(parents=True, exist_ok=True)
        tmp = USER_DATA_FILE.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(str(tmp), str(USER_DATA_FILE))
