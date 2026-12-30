#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic v3.1 历史歌曲批量修复引擎（「一键整理音乐信息」）

功能清单：
1. 扫描已有曲库（支持进度条、暂停、继续、取消、失败重试），识别 6 类问题：
   - 错误歌曲名称（完整视频标题 / 空括号 / 宣传语 / 编号）
   - 错误歌手名称（上传者/频道号被误作歌手）
   - 视频缩略图封面污染（16:9 截图 / 未授权视频封面）
   - 缺失专辑封面
   - 缺失或错误歌词（变体误套原版时间轴）
   - 重复歌曲候选项（同声学指纹或同清洗歌名+时长相近）
2. 展示「修复前 vs 修复后」对比清单 + 可信度 + 最多 3 个中可信度候选项，由用户勾选确认后再应用。
3. 默认仅更新软件数据库与缓存，并保存完整撤销快照（支持一键撤销回退）；
   仅当用户单独明确授权 write_to_files=True 时，才无损写回原始音频文件。
4. 严格尊重 user_locked：未经确认绝不覆盖用户手动编辑过的信息。
"""

import json
import shutil
import sys
import threading
import time
import uuid
from pathlib import Path

sys.dont_write_bytecode = True

from core import extractor as core
from core import media as _media
from core import paths as _paths
from core import recognition as _rec
from core import storage

CACHE_DIR = _paths.CACHE_DIR
UNDO_FILE = CACHE_DIR / "organizer_last_undo.json"

_ORG_LOCK = threading.Lock()
_ORG_JOBS: dict[str, dict] = {}


def _detect_duplicates(items: list[dict]) -> None:
    """按声学指纹或标准化歌名+时长相近标记重复歌曲候选项。"""
    fp_groups: dict[str, list[dict]] = {}
    name_groups: dict[str, list[dict]] = {}
    for it in items:
        fp = it.get("fingerprint_hash") or ""
        if fp:
            fp_groups.setdefault(fp, []).append(it)
        key = core._norm_compare(it.get("after", {}).get("title") or it.get("before", {}).get("title") or "")
        if key and len(key) >= 2:
            name_groups.setdefault(key, []).append(it)

    for grp in fp_groups.values():
        if len(grp) > 1:
            ids = [x["track_id"] for x in grp]
            for x in grp:
                x["duplicate_of"] = [i for i in ids if i != x["track_id"]]
                if "duplicate_candidate" not in x["issues"]:
                    x["issues"].append("duplicate_candidate")

    for grp in name_groups.values():
        if len(grp) > 1:
            for a in grp:
                for b in grp:
                    if a["track_id"] == b["track_id"]:
                        continue
                    da = float(a.get("duration") or 0)
                    db = float(b.get("duration") or 0)
                    if da > 10 and db > 10 and abs(da - db) <= 12.0:
                        if b["track_id"] not in a["duplicate_of"]:
                            a["duplicate_of"].append(b["track_id"])
                        if "duplicate_candidate" not in a["issues"]:
                            a["issues"].append("duplicate_candidate")


def start_organize_scan(tracks: list[dict], by_id: dict[str, dict], enable_network: bool = True) -> dict:
    job_id = uuid.uuid4().hex[:10]
    cfg = storage.load_config()
    acoustid_key = str(cfg.get("acoustid_api_key") or "").strip()
    existing_meta_map = storage.db_get_all_track_metadata()

    job = {
        "id": job_id,
        "status": "running",  # running | paused | done | cancelled | error
        "paused": False,
        "cancelled": False,
        "total": len(tracks),
        "processed": 0,
        "failed_count": 0,
        "current_item": "",
        "items": [],
        "failed_ids": [],
        "stats": {
            "dirty_title": 0,
            "uploader_as_artist": 0,
            "video_thumbnail_cover": 0,
            "missing_cover": 0,
            "missing_or_bad_lyrics": 0,
            "duplicates": 0,
            "high_confidence": 0,
            "medium_confidence": 0,
            "low_confidence": 0,
        },
        "fpcalc_available": bool(_rec.resolve_fpcalc()),
        "acoustid_configured": bool(acoustid_key),
        "created_at": time.time(),
        "updated_at": time.time(),
    }
    with _ORG_LOCK:
        _ORG_JOBS[job_id] = job
        if len(_ORG_JOBS) > 10:
            _ORG_JOBS.pop(list(_ORG_JOBS.keys())[0], None)

    def _scan_one(tr_pub: dict) -> dict:
        tid = tr_pub["id"]
        tr = by_id.get(tid) or tr_pub
        saved_meta = existing_meta_map.get(tid) or {}
        user_locked = bool(saved_meta.get("user_locked"))

        res = _rec.identify_track_comprehensive(tr, acoustid_api_key=acoustid_key, enable_network=enable_network)
        parsed = res["parsed"]

        issues: list[str] = []
        if parsed["title_was_dirty"]:
            issues.append("dirty_title")
        if parsed["artist_was_uploader"] or (tr.get("artist") and _rec.is_channel_uploader(tr.get("artist") or "")):
            issues.append("uploader_as_artist")
        if tr.get("cover_source") == "video_thumbnail" or tr.get("cover_is_landscape"):
            issues.append("video_thumbnail_cover")
        elif tr.get("cover_source") == "brand_default" or not tr.get("has_cover"):
            issues.append("missing_cover")

        # 检查歌词是否缺失或变体误套原版歌词
        has_lrc = bool(tr.get("has_lyrics"))
        if not has_lrc:
            issues.append("missing_or_bad_lyrics")
        elif parsed["is_variant"] and tr.get("lyrics_source") == "lrclib":
            issues.append("missing_or_bad_lyrics")

        # 确定建议的新封面来源（绝不用视频缩略图）
        proposed_cover_url = res.get("authorized_cover_url") or ""
        proposed_cover_source = "authorized_release" if proposed_cover_url else (
            tr.get("cover_source") if tr.get("cover_source") in ("user_manual", "embedded_verified", "authorized_release", "local_verified") else "brand_default"
        )
        # 如果 MusicBrainz 没给 Cover Art Archive，但为高置信度原唱曲目，允许从授权公开库补充 1:1 封面候选
        if not proposed_cover_url and not parsed["is_variant"] and parsed["canonical_title"]:
            hits = core.search_official_covers(parsed["canonical_title"], parsed["canonical_artist"], limit=2, strict=True) if enable_network else []
            if hits:
                proposed_cover_url = hits[0]["cover_url"]
                proposed_cover_source = "authorized_release"

        needs_change = bool(
            issues
            or res["proposed_title"] != tr.get("title")
            or res["proposed_artist"] != tr.get("artist")
            or proposed_cover_source != tr.get("cover_source")
        )

        return {
            "track_id": tid,
            "duration": float(tr.get("duration") or 0),
            "user_locked": user_locked,
            "selected": bool(needs_change and not user_locked and (res["confidence"] == "high" or parsed["title_was_dirty"] or parsed["artist_was_uploader"] or "video_thumbnail_cover" in issues)),
            "issues": issues,
            "duplicate_of": [],
            "confidence": res["confidence"],
            "match_status": res["match_status"],
            "diagnostics": res["diagnostics"],
            "fingerprint_hash": res["fingerprint_hash"],
            "mb_recording_id": res["mb_recording_id"],
            "mb_release_id": res["mb_release_id"],
            "acoustid_id": res["acoustid_id"],
            "version_tag": res["version_tag"],
            "is_variant": res["is_variant"],
            "candidates": res["candidates"],
            "before": {
                "title": tr.get("title") or "",
                "artist": tr.get("artist") or "",
                "album": tr.get("album") or "",
                "cover_source": tr.get("cover_source") or "brand_default",
                "has_cover": bool(tr.get("has_cover")),
                "lyrics_source": tr.get("lyrics_source") or "none",
            },
            "after": {
                "title": res["proposed_title"] or tr.get("title") or "",
                "artist": res["proposed_artist"],
                "album": res["proposed_album"] or tr.get("album") or "",
                "cover_source": proposed_cover_source,
                "cover_url": proposed_cover_url,
                "clear_bad_lyrics": bool(parsed["is_variant"] and tr.get("lyrics_source") == "lrclib"),
            },
            "raw_source": {
                "raw_title": parsed["raw_title"],
                "raw_artist": parsed["raw_artist"],
                "raw_uploader": parsed["raw_uploader"],
                "raw_source_url": parsed["raw_source_url"],
            },
            "error": "",
        }

    def _worker():
        try:
            for tr_pub in tracks:
                while True:
                    with _ORG_LOCK:
                        if job["cancelled"]:
                            job["status"] = "cancelled"
                            job["updated_at"] = time.time()
                            return
                        paused = job["paused"]
                    if not paused:
                        break
                    time.sleep(0.15)

                with _ORG_LOCK:
                    job["current_item"] = tr_pub.get("title") or ""
                    job["updated_at"] = time.time()

                try:
                    row = _scan_one(tr_pub)
                    with _ORG_LOCK:
                        job["items"].append(row)
                        job["processed"] += 1
                        for iss in row["issues"]:
                            if iss in job["stats"]:
                                job["stats"][iss] += 1
                        if row["confidence"] == "high":
                            job["stats"]["high_confidence"] += 1
                        elif row["confidence"] == "medium":
                            job["stats"]["medium_confidence"] += 1
                        else:
                            job["stats"]["low_confidence"] += 1
                        job["updated_at"] = time.time()
                except Exception as e:
                    with _ORG_LOCK:
                        job["failed_count"] += 1
                        job["failed_ids"].append(tr_pub["id"])
                        job["processed"] += 1
                        job["items"].append(
                            {
                                "track_id": tr_pub["id"],
                                "error": str(e),
                                "selected": False,
                                "issues": [],
                                "duplicate_of": [],
                                "confidence": "none",
                                "before": {"title": tr_pub.get("title") or "", "artist": tr_pub.get("artist") or ""},
                                "after": {"title": tr_pub.get("title") or "", "artist": tr_pub.get("artist") or ""},
                                "candidates": [],
                            }
                        )
                        job["updated_at"] = time.time()

            with _ORG_LOCK:
                _detect_duplicates(job["items"])
                job["stats"]["duplicates"] = sum(1 for x in job["items"] if x.get("duplicate_of"))
                job["status"] = "cancelled" if job["cancelled"] else "done"
                job["current_item"] = ""
                job["updated_at"] = time.time()
        except Exception as e:
            with _ORG_LOCK:
                job["status"] = "error"
                job["error"] = str(e)
                job["updated_at"] = time.time()

    threading.Thread(target=_worker, daemon=True).start()
    return get_organize_job(job_id) or job


def get_organize_job(job_id: str) -> dict | None:
    with _ORG_LOCK:
        j = _ORG_JOBS.get(job_id)
        if not j:
            return None
        return {**j, "has_undo": UNDO_FILE.exists()}


def control_organize_job(job_id: str, action: str, by_id: dict[str, dict] | None = None) -> dict | None:
    with _ORG_LOCK:
        j = _ORG_JOBS.get(job_id)
        if not j:
            return None
        if action == "pause" and j["status"] == "running":
            j["paused"] = True
            j["status"] = "paused"
        elif action == "resume" and j["status"] == "paused":
            j["paused"] = False
            j["status"] = "running"
        elif action == "cancel":
            j["cancelled"] = True
            j["paused"] = False
            j["status"] = "cancelled"
        j["updated_at"] = time.time()
        return {**j, "has_undo": UNDO_FILE.exists()}


def apply_organize_changes(
    entries: list[dict],
    by_id: dict[str, dict],
    write_to_files: bool = False,
    invalidate_fn=None,
) -> dict:
    """
    应用用户确认后的整理结果：
    - 默认仅更新软件数据库 (track_metadata + overrides) 与封面/歌词缓存；
    - 完整保存应用前快照，支持一键撤销；
    - 仅当 write_to_files=True（用户单独勾选授权）时，才无损写回原始音频文件。
    """
    user_data = storage.load_user_data()
    overrides = user_data.get("overrides") or {}
    existing_meta = storage.db_get_all_track_metadata()

    undo_records: list[dict] = []
    applied = 0
    failed = []
    written_files = 0

    for ent in entries:
        tid = str(ent.get("track_id") or "").strip()
        tr = by_id.get(tid)
        if not tid or not tr:
            failed.append({"track_id": tid, "error": "曲目不存在"})
            continue

        prev_meta = existing_meta.get(tid)
        prev_ov = overrides.get(tid)
        auto_cov_path = CACHE_DIR / "auto_covers" / f"{tid}.jpg"
        prev_auto_cov_bak = CACHE_DIR / "undo_covers" / f"{tid}.jpg"
        had_auto_cov = auto_cov_path.exists()
        if had_auto_cov:
            prev_auto_cov_bak.parent.mkdir(parents=True, exist_ok=True)
            try:
                shutil.copy2(auto_cov_path, prev_auto_cov_bak)
            except Exception:
                pass

        undo_records.append(
            {
                "track_id": tid,
                "prev_meta": prev_meta,
                "prev_override": prev_ov,
                "had_auto_cov": had_auto_cov,
            }
        )

        new_title = str(ent.get("title") or "").strip() or tr["title"]
        new_artist = str(ent.get("artist") if ent.get("artist") is not None else tr.get("artist") or "").strip()
        new_album = str(ent.get("album") if ent.get("album") is not None else tr.get("album") or "").strip()
        new_cover_source = str(ent.get("cover_source") or "brand_default")
        new_cover_url = str(ent.get("cover_url") or "").strip()

        # 如果指定了授权专辑封面 URL，安全下载到 auto_covers/{tid}.jpg（校验非 16:9 截图）
        downloaded_cover: Path | None = None
        if new_cover_url.startswith(("https://", "http://")):
            auto_cov_path.parent.mkdir(parents=True, exist_ok=True)
            for use_proxy in (True, False):
                try:
                    raw = core._http_get_bytes(new_cover_url, timeout=12.0, use_proxy=use_proxy)
                    if len(raw) > 1024:
                        tmp_p = auto_cov_path.with_suffix(".tmp")
                        tmp_p.write_bytes(raw)
                        conv = core._convert_image_to_jpg(tmp_p, auto_cov_path)
                        tmp_p.unlink(missing_ok=True)
                        if conv and not _media.is_landscape_image(conv):
                            downloaded_cover = conv
                            new_cover_source = "authorized_release"
                            break
                        else:
                            auto_cov_path.unlink(missing_ok=True)
                except Exception:
                    continue
        elif new_cover_source == "brand_default":
            # 清除旧自动缓存封面（禁止视频缩略图残留）
            auto_cov_path.unlink(missing_ok=True)

        # 清理变体误套用的错误歌词缓存
        if ent.get("clear_bad_lyrics"):
            (CACHE_DIR / "lyrics" / f"{tid}.lrc").unlink(missing_ok=True)

        # 写入独立正式元数据表 track_metadata
        storage.db_upsert_track_metadata(
            tid,
            {
                "raw_title": ent.get("raw_title") or tr.get("orig_title") or tr.get("title") or "",
                "raw_artist": ent.get("raw_artist") or tr.get("artist") or "",
                "raw_uploader": ent.get("raw_uploader") or "",
                "raw_source_url": tr.get("url") or "",
                "canonical_title": new_title,
                "canonical_artist": new_artist,
                "canonical_album": new_album,
                "version_tag": str(ent.get("version_tag") or ""),
                "is_variant": bool(ent.get("is_variant")),
                "mb_recording_id": str(ent.get("mb_recording_id") or ""),
                "mb_release_id": str(ent.get("mb_release_id") or ""),
                "acoustid_id": str(ent.get("acoustid_id") or ""),
                "fingerprint_hash": str(ent.get("fingerprint_hash") or ""),
                "match_confidence": str(ent.get("confidence") or "medium"),
                "match_status": "verified",
                "cover_source": new_cover_source,
                "cover_locked": bool(ent.get("cover_locked", False)),
                "cover_match_info": new_cover_url or new_cover_source,
                "user_locked": bool(ent.get("user_locked", False)),
            },
        )
        overrides[tid] = {"title": new_title, "artist": new_artist, "album": new_album}

        # 仅当用户单独明确授权 write_to_files=True 时，才无损写回原始音频文件
        if write_to_files:
            try:
                ok_w = _media.rewrite_audio_tags_lossless(
                    tr["_path"], new_title, new_artist, new_album, downloaded_cover
                )
                if ok_w:
                    written_files += 1
            except Exception as e:
                failed.append({"track_id": tid, "error": f"写回原文件失败：{e}"})

        applied += 1

    user_data["overrides"] = overrides
    storage.save_user_data(user_data)

    # 保存撤销快照
    if undo_records:
        UNDO_FILE.parent.mkdir(parents=True, exist_ok=True)
        UNDO_FILE.write_text(
            json.dumps({"created_at": time.time(), "records": undo_records}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

    if invalidate_fn:
        invalidate_fn()

    return {
        "ok": True,
        "applied": applied,
        "written_files": written_files,
        "failed": failed,
        "can_undo": bool(undo_records),
    }


def undo_last_organize(invalidate_fn=None) -> dict:
    """一键撤销上一次「一键整理音乐信息」对软件数据库和缓存的修改。"""
    if not UNDO_FILE.exists():
        return {"ok": False, "error": "没有可撤销的整理记录"}
    try:
        snap = json.loads(UNDO_FILE.read_text(encoding="utf-8"))
        records = snap.get("records") or []
    except Exception as e:
        return {"ok": False, "error": f"读取撤销快照失败：{e}"}

    user_data = storage.load_user_data()
    overrides = user_data.get("overrides") or {}
    restored = 0

    for rec in records:
        tid = rec.get("track_id")
        if not tid:
            continue
        prev_meta = rec.get("prev_meta")
        if prev_meta:
            storage.db_upsert_track_metadata(tid, prev_meta)
        else:
            storage.db_delete_track_metadata(tid)

        prev_ov = rec.get("prev_override")
        if prev_ov is not None:
            overrides[tid] = prev_ov
        else:
            overrides.pop(tid, None)

        auto_cov = CACHE_DIR / "auto_covers" / f"{tid}.jpg"
        bak_cov = CACHE_DIR / "undo_covers" / f"{tid}.jpg"
        if rec.get("had_auto_cov") and bak_cov.exists():
            try:
                shutil.copy2(bak_cov, auto_cov)
            except Exception:
                pass
        else:
            auto_cov.unlink(missing_ok=True)
        restored += 1

    user_data["overrides"] = overrides
    storage.save_user_data(user_data)
    UNDO_FILE.unlink(missing_ok=True)
    if invalidate_fn:
        invalidate_fn()
    return {"ok": True, "restored": restored}
