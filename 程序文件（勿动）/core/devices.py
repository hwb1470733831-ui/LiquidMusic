#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic v3.0 设备与网络探测模块：外接 U 盘热检测、系统文件夹对话框与局域网 IP 探测。
"""

import ctypes
import os
import shutil
import socket
import sys
from pathlib import Path

sys.dont_write_bytecode = True


def detect_removable_drives() -> list[dict]:
    """跨平台检测外接 U 盘 / 移动硬盘（Windows 盘符 / macOS /Volumes / Linux /media）"""
    drives = []
    if os.name == "nt":
        try:
            kernel32 = ctypes.windll.kernel32
            bitmask = kernel32.GetLogicalDrives()
            for i in range(26):
                if not (bitmask & (1 << i)):
                    continue
                letter = chr(65 + i)
                root = f"{letter}:\\"
                if kernel32.GetDriveTypeW(root) != 2 or not os.path.exists(root):
                    continue
                vol_buf = ctypes.create_unicode_buffer(261)
                fs_buf = ctypes.create_unicode_buffer(261)
                ok = kernel32.GetVolumeInformationW(root, vol_buf, 261, None, None, None, fs_buf, 261)
                label = (vol_buf.value.strip() if ok else "") or "可移动磁盘"
                total_gb = free_gb = 0.0
                try:
                    usage = shutil.disk_usage(root)
                    total_gb = round(usage.total / (1024 ** 3), 1)
                    free_gb = round(usage.free / (1024 ** 3), 1)
                except Exception:
                    pass
                drives.append(
                    {
                        "drive": f"{letter}:",
                        "root": root,
                        "label": label,
                        "display_name": f"{label} ({letter}:)",
                        "total_gb": total_gb,
                        "free_gb": free_gb,
                    }
                )
        except Exception:
            pass
        return drives

    mount_roots = []
    if sys.platform == "darwin":
        vol_dir = Path("/Volumes")
        if vol_dir.exists():
            mount_roots = [
                p for p in vol_dir.iterdir()
                if p.is_dir() and not p.is_symlink() and p.name != "Macintosh HD"
            ]
    else:
        for base in (Path("/media"), Path("/run/media")):
            if not base.exists():
                continue
            for sub in base.iterdir():
                if sub.is_dir():
                    for dev in sub.iterdir():
                        if dev.is_dir():
                            mount_roots.append(dev)

    for mp in mount_roots:
        total_gb = free_gb = 0.0
        try:
            usage = shutil.disk_usage(mp)
            total_gb = round(usage.total / (1024 ** 3), 1)
            free_gb = round(usage.free / (1024 ** 3), 1)
        except Exception:
            pass
        drives.append(
            {
                "drive": mp.name,
                "root": str(mp),
                "label": mp.name,
                "display_name": mp.name,
                "total_gb": total_gb,
                "free_gb": free_gb,
            }
        )
    return drives


def browse_local_folder_dialog() -> str:
    """在电脑本机弹出原生选择文件夹对话框"""
    try:
        import tkinter as tk
        from tkinter import filedialog

        root = tk.Tk()
        root.withdraw()
        try:
            root.attributes("-topmost", True)
        except Exception:
            pass
        selected = filedialog.askdirectory(title="选择要添加到音乐库的电脑文件夹")
        root.destroy()
        return selected or ""
    except Exception:
        return ""


def suggested_system_folders() -> list[dict]:
    """提供一键添加的常见电脑音乐目录"""
    home = Path.home()
    candidates = [
        ("系统音乐文件夹", home / "Music"),
        ("桌面", home / "Desktop"),
        ("下载文件夹", home / "Downloads"),
    ]
    out = []
    for label, p in candidates:
        if p.exists() and p.is_dir():
            out.append({"name": label, "path": str(p)})
    return out


def detect_lan_ips() -> list[str]:
    ips = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        ip = s.getsockname()[0]
        s.close()
        if ip and not ip.startswith("127."):
            ips.append(ip)
    except Exception:
        pass
    try:
        for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
            if ip and not ip.startswith("127.") and not ip.startswith("169.254.") and ip not in ips:
                ips.append(ip)
    except Exception:
        pass
    return ips


def is_ios_safari(user_agent: str) -> bool:
    ua = (user_agent or "").lower()
    if any(k in ua for k in ("iphone", "ipad", "ipod")):
        return True
    if "macintosh" in ua and "safari" in ua and "chrome" not in ua and "crios" not in ua and "firefox" not in ua:
        return True
    return False
