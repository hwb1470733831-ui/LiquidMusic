#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
跨平台路径与工具自定位模块（零硬编码，换任何 Windows / macOS / Linux 电脑开箱即用）
支持通过环境变量覆盖：
  - LIQUIDMUSIC_DATA   : 自定义曲库与缓存数据根目录（默认：外层「我的音乐库」）
  - LIQUIDMUSIC_PORT   : 自定义监听端口（默认 8765）
  - LIQUIDMUSIC_PROXY  : 可选 HTTP/SOCKS 代理地址
"""

import ctypes
import os
import shutil
import sys
from pathlib import Path

# 彻底禁止在程序目录生成杂乱的 __pycache__ 文件夹
sys.dont_write_bytecode = True

# 程序文件所在目录（兼容源码运行与 PyInstaller 独立打包运行）
IS_FROZEN = bool(getattr(sys, "frozen", False))
if IS_FROZEN:
    EXE_DIR = Path(sys.executable).resolve().parent
    APP_ROOT = Path(getattr(sys, "_MEIPASS", EXE_DIR)).resolve()
    # 便携版目录存在 .portable 标记，或位于非 Program Files 的可写目录且自带「我的音乐库」
    _exe_low = str(EXE_DIR).lower()
    _pf_roots = [
        str(Path(p).resolve()).lower()
        for p in (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)"))
        if p
    ]
    _local_programs = (
        str((Path(os.environ["LOCALAPPDATA"]).resolve() / "Programs")).lower()
        if os.environ.get("LOCALAPPDATA")
        else ""
    )
    if _local_programs:
        _pf_roots.append(_local_programs)
    _in_program_files = any(_exe_low.startswith(r) for r in _pf_roots)
    if (EXE_DIR / ".portable").exists():
        USER_ROOT = EXE_DIR
    elif _in_program_files:
        USER_ROOT = Path.home() / "Music" / "LiquidMusic"
    else:
        USER_ROOT = EXE_DIR
    PROJECT_ROOT = EXE_DIR
    WEB_UI_DIR = (EXE_DIR / "web_ui") if (EXE_DIR / "web_ui").exists() else (APP_ROOT / "web_ui")
    BIN_DIR = (EXE_DIR / "bin") if (EXE_DIR / "bin").exists() else (APP_ROOT / "bin")
else:
    APP_ROOT = Path(__file__).resolve().parent.parent
    # 兼容两种布局：外层小白极简根目录 或 独立源码根目录
    if APP_ROOT.name == "程序文件（勿动）" or (APP_ROOT.parent / "双击启动音乐.bat").exists():
        USER_ROOT = APP_ROOT.parent
    else:
        USER_ROOT = APP_ROOT
    PROJECT_ROOT = APP_ROOT
    WEB_UI_DIR = APP_ROOT / "web_ui"
    BIN_DIR = APP_ROOT / "bin"


def _mark_hidden_windows(path: Path) -> None:
    """在 Windows 下将内部缓存目录标记为隐藏，让用户打开「我的音乐库」时只看到歌曲"""
    if os.name != "nt":
        return
    try:
        if path.exists():
            FILE_ATTRIBUTE_HIDDEN = 0x02
            ctypes.windll.kernel32.SetFileAttributesW(str(path), FILE_ATTRIBUTE_HIDDEN)
    except Exception:
        pass


def detect_data_dir() -> Path:
    env = (os.environ.get("LIQUIDMUSIC_DATA") or os.environ.get("AUDIO_TOOLS_ARCHIVE") or "").strip()
    if env:
        p = Path(env).expanduser()
        p.mkdir(parents=True, exist_ok=True)
        return p
    d = USER_ROOT / "我的音乐库"
    d.mkdir(parents=True, exist_ok=True)
    return d


DATA_DIR = detect_data_dir()
ARCHIVE_DIR = DATA_DIR
CACHE_DIR = ARCHIVE_DIR / "_web_cache"
CACHE_DIR.mkdir(parents=True, exist_ok=True)
_mark_hidden_windows(CACHE_DIR)

# Cookie 优先兼容用户直接放在曲库根目录的 cookies.txt，默认存放在隐藏缓存目录内
_ROOT_COOKIES = DATA_DIR / "cookies.txt"
COOKIES_FILE = _ROOT_COOKIES if _ROOT_COOKIES.exists() else (CACHE_DIR / "cookies.txt")
DEFAULT_PORT = int(os.environ.get("LIQUIDMUSIC_PORT") or os.environ.get("AUDIO_WEB_PORT") or "8765")


def resolve_binary(name: str) -> str | None:
    """优先查找项目自带 bin/，其次查找系统 PATH，最后探测 Windows WinGet 自动安装目录"""
    exe_names = [f"{name}.exe", name] if os.name == "nt" else [name]
    for cand_name in exe_names:
        cand = BIN_DIR / cand_name
        if cand.exists() and cand.is_file():
            return str(cand)

    found = shutil.which(name)
    if found:
        return found

    # Windows 下若刚刚通过 winget 自动安装了 ffmpeg/ffprobe，当前进程 PATH 可能尚未刷新，主动兜底探测
    if os.name == "nt":
        local_app = os.environ.get("LOCALAPPDATA") or ""
        if local_app:
            winget_base = Path(local_app) / "Microsoft" / "WinGet"
            links_cand = winget_base / "Links" / f"{name}.exe"
            if links_cand.exists() and links_cand.is_file():
                return str(links_cand)
            pkg_dir = winget_base / "Packages"
            if pkg_dir.exists() and name.lower() in ("ffmpeg", "ffprobe", "cloudflared"):
                try:
                    for hit in pkg_dir.glob(f"**/{name}.exe"):
                        if hit.is_file():
                            return str(hit)
                except Exception:
                    pass
    return None


def find_local_whisper_model() -> Path | None:
    """可选本地离线语音模型目录（不强制打包，有则自动使用）"""
    for base in (APP_ROOT, USER_ROOT):
        for rel in (("models", "large-v3-turbo"), ("model", "large-v3-turbo")):
            cand = base.joinpath(*rel)
            if (cand / "model.bin").exists():
                return cand
    return None
