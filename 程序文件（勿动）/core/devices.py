#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic v3.0 设备与网络探测模块：外接 U 盘热检测、系统文件夹对话框与局域网 IP 探测。
"""

import ctypes
import os
import shutil
import socket
import subprocess
import sys
from pathlib import Path

sys.dont_write_bytecode = True

_MACOS_SYSTEM_VOLUMES = {
    "macintosh hd",
    "macintosh hd - data",
    "preboot",
    "recovery",
    "vm",
    "update",
    "com.apple.timemachine.localsnapshots",
}


def _is_macos_root_volume(mp: Path) -> bool:
    if mp.name.lower() in _MACOS_SYSTEM_VOLUMES:
        return True
    try:
        if os.path.samefile(mp, "/"):
            return True
    except Exception:
        pass
    try:
        if mp.resolve() == Path("/"):
            return True
    except Exception:
        pass
    return False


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
            for p in vol_dir.iterdir():
                if not p.is_dir() or p.is_symlink() or p.name.startswith("."):
                    continue
                if _is_macos_root_volume(p):
                    continue
                mount_roots.append(p)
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


def _browse_folder_macos(prompt: str = "选择要添加到音乐库的电脑文件夹") -> str:
    """macOS 原生文件夹选择对话框（通过线程安全的 osascript 调用访达选择器，无需 tkinter）。"""
    safe_prompt = prompt.replace("\\", "\\\\").replace('"', '\\"')
    script = f'POSIX path of (choose folder with prompt "{safe_prompt}")'
    try:
        res = subprocess.run(
            ["osascript", "-e", script],
            capture_output=True,
            text=True,
            timeout=180,
        )
        if res.returncode == 0:
            selected = (res.stdout or "").strip()
            return selected.rstrip("/") if selected != "/" else selected
    except Exception:
        pass
    return ""


def browse_local_folder_dialog() -> str:
    """在电脑本机弹出原生选择文件夹对话框（macOS 用原生 Finder osascript，Windows/Linux 用 tkinter）。"""
    if sys.platform == "darwin":
        return _browse_folder_macos()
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


def reveal_in_file_manager(target: Path) -> bool:
    """跨平台在系统文件管理器（macOS 访达 / Windows 资源管理器 / Linux）中定位文件或文件夹。"""
    try:
        p = Path(target).resolve()
        if not p.exists():
            return False
        if sys.platform == "darwin":
            cmd = ["open", "-R", str(p)] if p.is_file() else ["open", str(p)]
            subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return True
        if os.name == "nt":
            if p.is_file():
                subprocess.Popen(["explorer", f"/select,{p}"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            else:
                subprocess.Popen(["explorer", str(p)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return True
        opener = shutil.which("xdg-open")
        if opener:
            subprocess.Popen([opener, str(p if p.is_dir() else p.parent)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            return True
    except Exception:
        pass
    return False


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


def is_macos_webkit(user_agent: str) -> bool:
    """识别 macOS Safari 或原生 WKWebView 桌面端（不含 Chrome / Edge / Firefox）。"""
    ua = (user_agent or "").lower()
    if "macintosh" not in ua or "applewebkit" not in ua:
        return False
    if any(k in ua for k in ("chrome", "crios", "edg", "firefox", "opr/")):
        return False
    return True


def is_ios_safari(user_agent: str) -> bool:
    ua = (user_agent or "").lower()
    if any(k in ua for k in ("iphone", "ipad", "ipod")):
        return True
    if is_macos_webkit(ua):
        return True
    return False
