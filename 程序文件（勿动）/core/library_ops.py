#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic v2.5+ 安全删除、批量任务、排除曲目与缓存管理核心模块。
"""

import ctypes
import os
import shutil
import sys
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from ctypes import wintypes
from datetime import datetime
from pathlib import Path

sys.dont_write_bytecode = True

# 仅允许随单曲专属归档目录一并清理的程序自身生成文件名（白名单）
_APP_GENERATED_NAMES = {
    "source_info.txt",
    "transcript_timeline.txt",
    "transcript_clean.md",
    "cover.jpg",
    "cover.jpeg",
    "cover.png",
    "cover.webp",
    "folder.jpg",
    "front.jpg",
    "thumbs.db",
    ".ds_store",
    "desktop.ini",
}

_BATCH_TASKS: dict[str, dict] = {}
_BATCH_LOCK = threading.Lock()


class _SHFILEOPSTRUCTW(ctypes.Structure):
    _fields_ = [
        ("hwnd", wintypes.HWND),
        ("wFunc", wintypes.UINT),
        ("pFrom", wintypes.LPCWSTR),
        ("pTo", wintypes.LPCWSTR),
        ("fFlags", wintypes.WORD),
        ("fAnyOperationsAborted", wintypes.BOOL),
        ("hNameMappings", wintypes.LPVOID),
        ("lpszProgressTitle", wintypes.LPCWSTR),
    ]


def _is_macos_external_volume(path: Path) -> bool:
    """判断路径是否位于 macOS 外接 /Volumes 卷（非系统根卷）。"""
    try:
        resolved = path.resolve()
        parts = resolved.parts
        if len(parts) >= 3 and parts[0] == "/" and parts[1] == "Volumes":
            vol_root = Path("/") / "Volumes" / parts[2]
            try:
                if os.path.samefile(vol_root, "/"):
                    return False
            except Exception:
                pass
            return True
    except Exception:
        pass
    return False


def _move_to_trash_macos(path: Path) -> tuple[bool, str, str]:
    """
    macOS 原生移入废纸篓（支持「放回原处」且零外部依赖）：
    1. 优先通过 PyObjC Foundation.NSFileManager.trashItemAtURL_resultingItemURL_error_
    2. 其次通过强类型 ctypes Objective-C runtime 调用 Foundation NSFileManager（兼容 Apple Silicon arm64 & Intel x86_64）
    3. 再次尝试 send2trash
    4. 最后回退 osascript Finder delete POSIX file
    """
    resolved = str(path.resolve())

    # 1) PyObjC Foundation (macOS 打包版内置)
    try:
        import Foundation  # type: ignore

        url = Foundation.NSURL.fileURLWithPath_(resolved)
        fm = Foundation.NSFileManager.defaultManager()
        ok, _resulting, err = fm.trashItemAtURL_resultingItemURL_error_(url, None, None)
        if ok and not path.exists():
            return True, "", ""
        if err is not None:
            return False, "RECYCLE_FAILED", f"移入废纸篓失败：{err}"
    except ImportError:
        pass
    except Exception:
        pass

    # 2) 纯标准库 ctypes + Foundation Objective-C runtime（零 Finder 授权弹窗，遵循 arm64 强类型 ABI）
    try:
        objc = ctypes.cdll.LoadLibrary("/usr/lib/libobjc.A.dylib")
        ctypes.cdll.LoadLibrary("/System/Library/Frameworks/Foundation.framework/Foundation")
        objc.objc_getClass.argtypes = [ctypes.c_char_p]
        objc.objc_getClass.restype = ctypes.c_void_p
        objc.sel_registerName.argtypes = [ctypes.c_char_p]
        objc.sel_registerName.restype = ctypes.c_void_p

        msg_ptr = ctypes.cast(objc.objc_msgSend, ctypes.c_void_p).value
        msg_0 = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)(msg_ptr)
        msg_cstr = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_char_p)(msg_ptr)
        msg_1 = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p)(msg_ptr)
        msg_trash = ctypes.CFUNCTYPE(
            ctypes.c_bool,
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.POINTER(ctypes.c_void_p),
            ctypes.POINTER(ctypes.c_void_p),
        )(msg_ptr)

        ns_string = objc.objc_getClass(b"NSString")
        ns_url = objc.objc_getClass(b"NSURL")
        ns_fm = objc.objc_getClass(b"NSFileManager")
        path_ns = msg_cstr(ns_string, objc.sel_registerName(b"stringWithUTF8String:"), resolved.encode("utf-8"))
        url_ns = msg_1(ns_url, objc.sel_registerName(b"fileURLWithPath:"), path_ns)
        fm_obj = msg_0(ns_fm, objc.sel_registerName(b"defaultManager"))
        out_url = ctypes.c_void_p()
        out_err = ctypes.c_void_p()
        ok = bool(
            msg_trash(
                fm_obj,
                objc.sel_registerName(b"trashItemAtURL:resultingItemURL:error:"),
                url_ns,
                ctypes.byref(out_url),
                ctypes.byref(out_err),
            )
        )
        if ok and not path.exists():
            return True, "", ""
    except Exception:
        pass

    # 3) 可选 send2trash
    try:
        from send2trash import send2trash
        send2trash(resolved)
        if not path.exists():
            return True, "", ""
    except Exception:
        pass

    # 4) 回退系统 osascript Finder
    try:
        import subprocess
        res = subprocess.run(
            [
                "osascript",
                "-e",
                "on run argv",
                "-e",
                'tell application "Finder" to delete POSIX file (item 1 of argv)',
                "-e",
                "end run",
                resolved,
            ],
            capture_output=True,
            text=True,
            timeout=20,
        )
        if res.returncode == 0 and not path.exists():
            return True, "", ""
    except Exception:
        pass

    return False, "RECYCLE_FAILED", "移入 macOS 废纸篓失败，已保留原文件"


def can_recycle_path(path: Path, source_type: str = "") -> tuple[bool, str]:
    """
    判断目标路径是否支持移入系统回收站 / macOS 废纸篓。
    返回 (supported, reason_code)。
    Windows 固定磁盘支持 SHFileOperationW 回收站；
    macOS 本地磁盘原生支持 NSFileManager 废纸篓；
    外接 U 盘 (DRIVE_REMOVABLE / /Volumes 外接卷) / 网络路径 / Linux 未装回收站工具则不支持。
    """
    if source_type == "usb":
        return False, "USB_NO_RECYCLE"
    p_str = str(path)
    if p_str.startswith("\\\\") or p_str.startswith("//"):
        return False, "NETWORK_NO_RECYCLE"
    if os.name == "nt":
        try:
            drive = os.path.splitdrive(str(path.resolve()))[0]
            if drive:
                root = drive + "\\"
                dtype = ctypes.windll.kernel32.GetDriveTypeW(root)
                # 3 = DRIVE_FIXED; 2 = DRIVE_REMOVABLE
                if dtype == 2:
                    return False, "USB_NO_RECYCLE"
                if dtype != 3:
                    return False, "DRIVE_NO_RECYCLE"
            return True, ""
        except Exception:
            return False, "RECYCLE_CHECK_FAILED"
    if sys.platform == "darwin":
        if _is_macos_external_volume(path):
            return False, "USB_NO_RECYCLE"
        return True, ""
    # Linux 若无 send2trash，明确标记不支持回收站，严禁静默降级为永久删除
    try:
        import importlib.util
        if importlib.util.find_spec("send2trash") is not None:
            return True, ""
    except Exception:
        pass
    return False, "PLATFORM_NO_RECYCLE"


def move_to_recycle_bin(path: Path) -> tuple[bool, str, str]:
    """
    将单个文件或目录移入系统回收站 / macOS 废纸篓。
    返回 (ok, error_code, detail_message)。
    严禁在回收失败时自动降级为永久删除！
    """
    if not path.exists():
        return False, "FILE_NOT_FOUND", "文件不存在或已被移除"

    if os.name == "nt":
        try:
            FO_DELETE = 3
            FOF_SILENT = 0x0004
            FOF_NOCONFIRMATION = 0x0010
            FOF_ALLOWUNDO = 0x0040
            FOF_NOERRORUI = 0x0400

            p_from = str(path.resolve()) + "\0\0"
            op = _SHFILEOPSTRUCTW()
            op.hwnd = None
            op.wFunc = FO_DELETE
            op.pFrom = p_from
            op.pTo = None
            op.fFlags = FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI
            op.fAnyOperationsAborted = False
            op.hNameMappings = None
            op.lpszProgressTitle = None

            res = ctypes.windll.shell32.SHFileOperationW(ctypes.byref(op))
            if res == 0 and not op.fAnyOperationsAborted and not path.exists():
                return True, "", ""
            if res in (32, 33, 5, 0x78):
                return False, "FILE_LOCKED", "文件正在被其他程序占用，无法移入回收站"
            if path.exists():
                return False, "RECYCLE_FAILED", f"移入系统回收站失败（错误码 {res}），已保留原文件"
            return True, "", ""
        except PermissionError:
            return False, "FILE_LOCKED", "文件正在被占用或无权操作"
        except Exception as e:
            return False, "RECYCLE_FAILED", f"移入系统回收站失败：{e}"

    if sys.platform == "darwin":
        return _move_to_trash_macos(path)

    try:
        from send2trash import send2trash
        send2trash(str(path))
        if path.exists():
            return False, "RECYCLE_FAILED", "移入系统回收站失败，已保留原文件"
        return True, "", ""
    except ImportError:
        return False, "RECYCLE_UNSUPPORTED", "当前系统环境不支持回收站，已中止操作以防误删"
    except PermissionError:
        return False, "FILE_LOCKED", "文件正在被占用或无权操作"
    except Exception as e:
        return False, "RECYCLE_FAILED", f"移入系统回收站失败：{e}"


def permanent_delete_file(path: Path) -> tuple[bool, str, str]:
    """永久删除单个文件（仅当用户明确确认永久删除时调用）。"""
    if not path.exists():
        return False, "FILE_NOT_FOUND", "文件不存在或已被移除"
    try:
        path.unlink()
        return True, "", ""
    except PermissionError:
        return False, "FILE_LOCKED", "文件正在被其他程序占用，请稍后重试"
    except OSError as e:
        if getattr(e, "winerror", None) in (21, 55, 1167, 1617):
            return False, "DEVICE_DISCONNECTED", "存储设备已断开连接"
        if getattr(e, "winerror", None) in (5, 32, 33):
            return False, "FILE_LOCKED", "文件正在被其他程序占用，请稍后重试"
        return False, "DELETE_FAILED", f"删除文件失败：{e}"


def _has_sibling_audio_with_same_stem(af: Path, audio_exts: set[str]) -> bool:
    """检查同目录下是否存在其他扩展名的同名音频文件（避免误删共享的同名 .lrc）。"""
    parent = af.parent
    stem_low = af.stem.lower()
    af_res = str(af.resolve()).lower()
    try:
        for entry in parent.iterdir():
            if not entry.is_file():
                continue
            if str(entry.resolve()).lower() == af_res:
                continue
            if entry.suffix.lower() in audio_exts and entry.stem.lower() == stem_low:
                return True
    except Exception:
        return True
    return False


def _is_safe_exclusive_archive_dir(parent_dir: Path, archive_dir: Path, audio_exts: set[str], deleted_stem: str) -> bool:
    """
    严格判断 parent_dir 是否是本程序创建的单曲专属归档目录：
    1. 必须在 ARCHIVE_DIR 内部且深度 >= 2；
    2. 必须包含 source_info.txt（证明由 LiquidMusic 归档创建）；
    3. 目录内不再有任何音频文件或子目录；
    4. 目录内剩余文件全部属于程序白名单或已删除歌曲的同名 .lrc，绝不含用户其它资料。
    """
    try:
        rel_parts = parent_dir.resolve().relative_to(archive_dir.resolve()).parts
    except Exception:
        return False
    if len(rel_parts) < 2:
        return False
    if not (parent_dir / "source_info.txt").exists():
        return False
    try:
        for entry in parent_dir.iterdir():
            if entry.is_dir():
                return False
            name_low = entry.name.lower()
            if entry.suffix.lower() in audio_exts:
                return False
            if name_low in _APP_GENERATED_NAMES:
                continue
            if entry.suffix.lower() in (".lrc", ".jpg", ".jpeg", ".png", ".webp") and entry.stem.lower() == deleted_stem.lower():
                continue
            # 发现任何未知文件（用户文档/照片/其他资料），立刻中止整夹清理
            return False
        return True
    except Exception:
        return False


def preview_tracks_deletion(tracks: list[dict]) -> dict:
    """生成批量/单曲删除的安全预检摘要。"""
    total_bytes = 0
    source_counts = {"archive": 0, "folder": 0, "usb": 0}
    has_usb = False
    recyclable_count = 0
    non_recyclable_ids = []
    items = []

    for tr in tracks:
        af: Path = tr["_path"]
        st_type = tr.get("source_type") or "folder"
        source_counts[st_type] = source_counts.get(st_type, 0) + 1
        if st_type == "usb":
            has_usb = True
        sz = int(tr.get("size_bytes") or 0)
        total_bytes += sz
        recyclable, reason = can_recycle_path(af, st_type)
        if recyclable:
            recyclable_count += 1
        else:
            non_recyclable_ids.append(tr["id"])
        items.append(
            {
                "id": tr["id"],
                "title": tr["title"],
                "artist": tr["artist"],
                "filename": tr["filename"],
                "source_type": st_type,
                "source_label": tr.get("source_label") or "",
                "size_bytes": sz,
                "file_path": str(af),
                "recyclable": recyclable,
                "recycle_reason": reason,
            }
        )

    return {
        "ok": True,
        "count": len(items),
        "total_bytes": total_bytes,
        "source_counts": source_counts,
        "has_usb": has_usb,
        "can_recycle_all": recyclable_count == len(items) and len(items) > 0,
        "recyclable_count": recyclable_count,
        "non_recyclable_count": len(non_recyclable_ids),
        "non_recyclable_ids": non_recyclable_ids,
        "items": items,
    }


def delete_single_track_safe(
    track: dict,
    archive_dir: Path,
    cache_dir: Path,
    audio_exts: set[str],
    db_delete_fn,
    mode: str = "recycle",
    confirm_permanent: bool = False,
) -> dict:
    """
    安全删除单首歌曲的物理文件与缓存（不修改 user_data，由调用方批处理统一落盘避免重复IO）。
    mode:
      - "recycle": 优先移入系统回收站；若不支持或失败，绝不自动降级为永久删除。
      - "permanent": 永久删除（必须 confirm_permanent=True）。
    """
    tid = track["id"]
    af: Path = track["_path"]
    parent_dir: Path = track["_dir"]
    st_type = track.get("source_type") or ""

    if not af.exists():
        # 检查是否是 U 盘断开
        if st_type == "usb":
            root_drive = os.path.splitdrive(str(af))[0]
            if root_drive and not os.path.exists(root_drive + "\\"):
                return {
                    "ok": False,
                    "id": tid,
                    "title": track["title"],
                    "error_code": "DEVICE_DISCONNECTED",
                    "error": "外接 U 盘已断开连接，无法删除文件",
                }
        return {
            "ok": False,
            "id": tid,
            "title": track["title"],
            "error_code": "FILE_NOT_FOUND",
            "error": "原始文件不存在或已被外部移除",
        }

    if mode == "recycle":
        recyclable, reason = can_recycle_path(af, st_type)
        if not recyclable:
            return {
                "ok": False,
                "id": tid,
                "title": track["title"],
                "error_code": reason or "RECYCLE_UNSUPPORTED",
                "error": "该设备不支持系统回收站，未执行删除（如需删除请显式确认不可恢复永久删除）",
            }
        ok, err_code, err_msg = move_to_recycle_bin(af)
        if not ok:
            return {
                "ok": False,
                "id": tid,
                "title": track["title"],
                "error_code": err_code,
                "error": err_msg,
            }
        actual_mode = "recycle"
    elif mode == "permanent":
        if not confirm_permanent:
            return {
                "ok": False,
                "id": tid,
                "title": track["title"],
                "error_code": "CONFIRM_REQUIRED",
                "error": "永久删除需要显式二次确认",
            }
        ok, err_code, err_msg = permanent_delete_file(af)
        if not ok:
            return {
                "ok": False,
                "id": tid,
                "title": track["title"],
                "error_code": err_code,
                "error": err_msg,
            }
        actual_mode = "permanent"
    else:
        return {
            "ok": False,
            "id": tid,
            "title": track["title"],
            "error_code": "INVALID_MODE",
            "error": "无效的删除模式",
        }

    # 精准清理无冲突的同名 .lrc（仅当同目录没有其他音频共享同名 stem）
    sidecar_lrc = af.with_suffix(".lrc")
    if sidecar_lrc.exists() and not _has_sibling_audio_with_same_stem(af, audio_exts):
        try:
            if actual_mode == "recycle":
                move_to_recycle_bin(sidecar_lrc)
            else:
                sidecar_lrc.unlink(missing_ok=True)
        except Exception:
            pass

    # 仅在严格确认属于程序专属单曲归档目录且不含任何用户其他文件时，才清理空/专属目录
    removed_dir = False
    if st_type == "archive" and _is_safe_exclusive_archive_dir(parent_dir, archive_dir, audio_exts, af.stem):
        try:
            if actual_mode == "recycle":
                ok_dir, _, _ = move_to_recycle_bin(parent_dir)
                removed_dir = ok_dir
            else:
                shutil.rmtree(parent_dir, ignore_errors=True)
                removed_dir = not parent_dir.exists()
        except Exception:
            pass

    # 清理 SQLite 索引及关联缓存（封面缓存、转码缓存、歌词缓存）
    try:
        db_delete_fn(str(af.resolve()))
    except Exception:
        pass
    for sub_pattern in (
        ("covers", f"{tid}.*"),
        ("auto_covers", f"{tid}.*"),
        ("custom_covers", f"{tid}.*"),
        ("lyrics", f"{tid}.*"),
        ("transcode", f"{tid}_*"),
    ):
        cdir = cache_dir / sub_pattern[0]
        if cdir.exists():
            for cf in cdir.glob(sub_pattern[1]):
                try:
                    cf.unlink(missing_ok=True)
                except Exception:
                    pass

    return {
        "ok": True,
        "id": tid,
        "title": track["title"],
        "deleted_file": str(af),
        "removed_dir": removed_dir,
        "mode": actual_mode,
    }


def purge_tracks_from_user_data(user_data: dict, track_ids: set[str]) -> None:
    """从 user_data 中一次性移除已删除歌曲的收藏、统计、覆盖、歌词偏移与歌单引用。"""
    if not track_ids:
        return
    user_data["favorites"] = [x for x in (user_data.get("favorites") or []) if x not in track_ids]
    play_counts = user_data.get("play_counts") or {}
    overrides = user_data.get("overrides") or {}
    lyrics_offsets = user_data.get("lyrics_offsets") or {}
    for tid in track_ids:
        play_counts.pop(tid, None)
        overrides.pop(tid, None)
        lyrics_offsets.pop(tid, None)
    for pl in user_data.get("playlists") or []:
        if pl.get("track_ids"):
            pl["track_ids"] = [x for x in pl["track_ids"] if x not in track_ids]
    if user_data.get("excluded_tracks"):
        user_data["excluded_tracks"] = [
            x for x in user_data["excluded_tracks"] if x.get("id") not in track_ids
        ]


# ===================== 通用后台批处理任务管理器 =====================
def create_batch_task(kind: str, total: int) -> dict:
    task_id = uuid.uuid4().hex[:10]
    task = {
        "id": task_id,
        "kind": kind,
        "status": "running",
        "total": total,
        "processed": 0,
        "succeeded": 0,
        "failed": 0,
        "skipped": 0,
        "cancelled": False,
        "current_item": "",
        "results": [],
        "errors": [],
        "extra": {},
        "created_at": time.time(),
        "updated_at": time.time(),
    }
    with _BATCH_LOCK:
        _BATCH_TASKS[task_id] = task
        if len(_BATCH_TASKS) > 30:
            oldest = sorted(_BATCH_TASKS.items(), key=lambda kv: kv[1]["created_at"])[:5]
            for k, _ in oldest:
                if _BATCH_TASKS[k]["status"] != "running":
                    _BATCH_TASKS.pop(k, None)
    return task


def get_batch_task(task_id: str) -> dict | None:
    with _BATCH_LOCK:
        t = _BATCH_TASKS.get(task_id)
        if not t:
            return None
        return {
            **t,
            "results": list(t["results"][-50:]),
            "errors": list(t["errors"][-50:]),
        }


def cancel_batch_task(task_id: str) -> dict | None:
    with _BATCH_LOCK:
        t = _BATCH_TASKS.get(task_id)
        if not t:
            return None
        t["cancelled"] = True
        t["updated_at"] = time.time()
        return dict(t)


def start_batch_enrich_task(
    tracks: list[dict],
    fetch_cover_fn,
    fetch_lyrics_fn,
    invalidate_fn,
    max_workers: int = 3,
) -> dict:
    """有限并发批量补全封面与歌词，支持取消、进度追踪与最终一次刷新缓存。"""
    task = create_batch_task("enrich", len(tracks))
    tid_task = task["id"]

    def _worker():
        covers_found = 0
        lyrics_found = 0
        lock_local = threading.Lock()

        def _process_one(tr: dict):
            with _BATCH_LOCK:
                if _BATCH_TASKS[tid_task]["cancelled"]:
                    return "cancelled", tr, False, False, ""
                _BATCH_TASKS[tid_task]["current_item"] = tr["title"]
                _BATCH_TASKS[tid_task]["updated_at"] = time.time()
            try:
                cov = None
                if not tr.get("has_cover") or tr.get("cover_is_landscape"):
                    cov = fetch_cover_fn(tr, force=bool(tr.get("cover_is_landscape")))
                lrc = fetch_lyrics_fn(tr, force=False)
                return "ok", tr, bool(cov), bool(lrc), ""
            except Exception as e:
                return "err", tr, False, False, str(e)

        try:
            with ThreadPoolExecutor(max_workers=max(1, min(max_workers, 4))) as pool:
                futures = [pool.submit(_process_one, tr) for tr in tracks]
                for fut in futures:
                    status, tr, got_cov, got_lrc, err = fut.result()
                    with _BATCH_LOCK:
                        t = _BATCH_TASKS[tid_task]
                        if status == "cancelled":
                            t["skipped"] += 1
                            continue
                        t["processed"] += 1
                        if status == "ok":
                            t["succeeded"] += 1
                            with lock_local:
                                if got_cov:
                                    covers_found += 1
                                if got_lrc:
                                    lyrics_found += 1
                            t["results"].append({"id": tr["id"], "title": tr["title"], "cover": got_cov, "lyrics": got_lrc})
                        else:
                            t["failed"] += 1
                            t["errors"].append({"id": tr["id"], "title": tr["title"], "error": err})
                        t["extra"] = {"covers_found": covers_found, "lyrics_found": lyrics_found}
                        t["updated_at"] = time.time()
            invalidate_fn()
            with _BATCH_LOCK:
                t = _BATCH_TASKS[tid_task]
                t["extra"] = {"covers_found": covers_found, "lyrics_found": lyrics_found}
                t["status"] = "cancelled" if t["cancelled"] else ("partial" if t["failed"] > 0 and t["succeeded"] > 0 else ("error" if t["failed"] > 0 and t["succeeded"] == 0 else "done"))
                t["current_item"] = ""
                t["updated_at"] = time.time()
        except Exception as e:
            with _BATCH_LOCK:
                t = _BATCH_TASKS[tid_task]
                t["status"] = "error"
                t["errors"].append({"id": "", "title": "", "error": str(e)})
                t["updated_at"] = time.time()

    threading.Thread(target=_worker, daemon=True).start()
    return get_batch_task(tid_task) or task


def start_batch_usb_export_task(
    drive_info: dict,
    tracks: list[dict],
    fmt: str,
    sanitize_fn,
    transcode_fn,
    invalidate_fn,
) -> dict:
    """分块顺序导出歌曲至 U 盘，实时监测 U 盘是否断开并支持用户中途取消。"""
    task = create_batch_task("usb_export", len(tracks))
    tid_task = task["id"]
    out_dir = Path(drive_info["root"]) / "Music"

    def _worker():
        try:
            out_dir.mkdir(parents=True, exist_ok=True)
        except Exception as e:
            with _BATCH_LOCK:
                t = _BATCH_TASKS[tid_task]
                t["status"] = "error"
                t["errors"].append({"id": "", "title": "", "error_code": "DEVICE_DISCONNECTED", "error": f"无法写入 U 盘：{e}"})
                t["updated_at"] = time.time()
            return

        exported = []
        for tr in tracks:
            with _BATCH_LOCK:
                t = _BATCH_TASKS[tid_task]
                if t["cancelled"]:
                    t["skipped"] += 1
                    continue
                t["current_item"] = tr["title"]
                t["updated_at"] = time.time()

            if not os.path.exists(drive_info["root"]):
                with _BATCH_LOCK:
                    t = _BATCH_TASKS[tid_task]
                    t["failed"] += 1
                    t["errors"].append({"id": tr["id"], "title": tr["title"], "error_code": "DEVICE_DISCONNECTED", "error": "U 盘已断开连接"})
                    t["status"] = "partial" if t["succeeded"] > 0 else "error"
                    t["extra"] = {"target_dir": str(out_dir), "exported": exported, "disconnected": True}
                    t["updated_at"] = time.time()
                return

            try:
                clean_base = sanitize_fn(tr["title"], max_len=65)
                src: Path = tr["_path"]
                if not src.exists():
                    raise FileNotFoundError("源文件不存在")
                if fmt == "original":
                    dst = out_dir / f"{clean_base}{src.suffix.lower()}"
                    shutil.copy2(src, dst)
                elif fmt in ("mp3", "alac"):
                    ready = transcode_fn(tr, fmt)
                    ext = ".m4a" if fmt == "alac" else ".mp3"
                    dst = out_dir / f"{clean_base}{ext}"
                    shutil.copy2(ready, dst)
                else:
                    raise ValueError(f"不支持的导出格式：{fmt}")
                exported.append(dst.name)
                with _BATCH_LOCK:
                    t = _BATCH_TASKS[tid_task]
                    t["processed"] += 1
                    t["succeeded"] += 1
                    t["results"].append({"id": tr["id"], "title": tr["title"], "filename": dst.name})
                    t["extra"] = {"target_dir": str(out_dir), "exported": exported}
                    t["updated_at"] = time.time()
            except Exception as e:
                with _BATCH_LOCK:
                    t = _BATCH_TASKS[tid_task]
                    t["processed"] += 1
                    t["failed"] += 1
                    t["errors"].append({"id": tr["id"], "title": tr["title"], "error": str(e)})
                    t["updated_at"] = time.time()

        invalidate_fn()
        with _BATCH_LOCK:
            t = _BATCH_TASKS[tid_task]
            t["extra"] = {"target_dir": str(out_dir), "exported": exported}
            t["status"] = "cancelled" if t["cancelled"] else ("partial" if t["failed"] > 0 and t["succeeded"] > 0 else ("error" if t["failed"] > 0 and t["succeeded"] == 0 else "done"))
            t["current_item"] = ""
            t["updated_at"] = time.time()

    threading.Thread(target=_worker, daemon=True).start()
    return get_batch_task(tid_task) or task


def calculate_cache_stats(cache_dir: Path) -> dict:
    """
    安全统计可清理的缓存目录占用（仅限自动生成的缓存，绝不包含原始音频、custom_covers、*.custom.lrc 或 user_data.json）。
    """
    def _dir_size_and_count(d: Path, filter_fn=None) -> tuple[int, int]:
        if not d.exists():
            return 0, 0
        total, cnt = 0, 0
        for f in d.rglob("*"):
            if not f.is_file():
                continue
            if filter_fn and not filter_fn(f):
                continue
            try:
                total += f.stat().st_size
                cnt += 1
            except OSError:
                pass
        return total, cnt

    trans_bytes, trans_cnt = _dir_size_and_count(cache_dir / "transcode")
    # 封面缓存仅包含自动抽取/联网获取的 covers 与 auto_covers，绝不包含用户自定义 custom_covers！
    cov1_b, cov1_c = _dir_size_and_count(cache_dir / "covers")
    cov2_b, cov2_c = _dir_size_and_count(cache_dir / "auto_covers")
    cov3_b, cov3_c = _dir_size_and_count(cache_dir / "generated_covers")
    # 歌词缓存仅包含自动缓存的 *.lrc / *.miss，绝不包含用户手动编辑的 *.custom.lrc！
    lrc_b, lrc_c = _dir_size_and_count(
        cache_dir / "lyrics",
        filter_fn=lambda f: not f.name.lower().endswith(".custom.lrc"),
    )

    return {
        "transcode": {"bytes": trans_bytes, "count": trans_cnt},
        "covers": {"bytes": cov1_b + cov2_b + cov3_b, "count": cov1_c + cov2_c + cov3_c},
        "lyrics": {"bytes": lrc_b, "count": lrc_c},
        "total_bytes": trans_bytes + cov1_b + cov2_b + cov3_b + lrc_b,
        "total_count": trans_cnt + cov1_c + cov2_c + cov3_c + lrc_c,
    }


def clear_cache_safe(cache_dir: Path, scopes: list[str]) -> dict:
    """
    仅清理用户选择的缓存分类，严格保护原始音频、custom_covers、*.custom.lrc 和 user_data.json。
    """
    allowed = {"transcode", "covers", "lyrics"}
    selected = [s for s in scopes if s in allowed]
    freed_bytes = 0
    removed_files = 0

    def _purge(d: Path, filter_fn=None):
        nonlocal freed_bytes, removed_files
        if not d.exists():
            return
        for f in list(d.rglob("*")):
            if not f.is_file():
                continue
            if filter_fn and not filter_fn(f):
                continue
            try:
                sz = f.stat().st_size
                f.unlink(missing_ok=True)
                freed_bytes += sz
                removed_files += 1
            except Exception:
                pass

    if "transcode" in selected:
        _purge(cache_dir / "transcode")
    if "covers" in selected:
        _purge(cache_dir / "covers")
        _purge(cache_dir / "auto_covers")
        _purge(cache_dir / "generated_covers")
    if "lyrics" in selected:
        _purge(cache_dir / "lyrics", filter_fn=lambda f: not f.name.lower().endswith(".custom.lrc"))

    return {
        "ok": True,
        "scopes": selected,
        "freed_bytes": freed_bytes,
        "removed_files": removed_files,
        "stats": calculate_cache_stats(cache_dir),
    }
