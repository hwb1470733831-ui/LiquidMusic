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
import stat
import sys
from pathlib import Path

# 彻底禁止在程序目录生成杂乱的 __pycache__ 文件夹
sys.dont_write_bytecode = True


def _is_macos_app_bundle(exe_dir: Path, platform_name: str | None = None) -> bool:
    """判断当前是否运行在 macOS .app Bundle (LiquidMusic.app/Contents/MacOS) 内部"""
    plat = platform_name or sys.platform
    if plat != "darwin":
        return False
    return (
        exe_dir.name == "MacOS"
        and exe_dir.parent.name == "Contents"
        and exe_dir.parent.parent.suffix.lower() == ".app"
    )


def _resolve_frozen_layout(
    exe_path: Path,
    meipass: Path | None = None,
    platform_name: str | None = None,
    home_dir: Path | None = None,
    env: dict[str, str] | None = None,
) -> dict[str, Path | bool]:
    """跨平台解析冻结运行布局（Windows 安装版/便携版、macOS .app Bundle、Linux）。"""
    plat = platform_name or sys.platform
    home = home_dir or Path.home()
    env_map = env if env is not None else os.environ
    exe_dir = exe_path.resolve().parent
    app_root = (meipass or exe_dir).resolve()
    in_macos_bundle = _is_macos_app_bundle(exe_dir, plat)

    if in_macos_bundle:
        bundle_root = exe_dir.parent.parent  # LiquidMusic.app
        resources_dir = exe_dir.parent / "Resources"
        # 若 .app 同级目录存在 .portable 标记则使用便携模式，否则遵循 macOS 规范存入 ~/Music/LiquidMusic
        if (bundle_root.parent / ".portable").exists():
            user_root = bundle_root.parent
        else:
            user_root = home / "Music" / "LiquidMusic"
        web_ui_dir = next(
            (p for p in (resources_dir / "web_ui", app_root / "web_ui", exe_dir / "web_ui") if p.exists()),
            app_root / "web_ui",
        )
        bin_dir = next(
            (p for p in (resources_dir / "bin", app_root / "bin", exe_dir / "bin") if p.exists()),
            resources_dir / "bin",
        )
        writable_bin_dir = home / "Library" / "Application Support" / "LiquidMusic" / "bin"
        return {
            "exe_dir": exe_dir,
            "app_root": app_root,
            "user_root": user_root,
            "project_root": bundle_root,
            "web_ui_dir": web_ui_dir,
            "bin_dir": bin_dir,
            "writable_bin_dir": writable_bin_dir,
            "in_macos_bundle": True,
        }

    # Windows / Linux 独立冻结包布局
    _exe_low = str(exe_dir).lower()
    _pf_roots = [
        str(Path(p).resolve()).lower()
        for p in (env_map.get("ProgramFiles"), env_map.get("ProgramFiles(x86)"))
        if p
    ]
    _local_programs = (
        str((Path(env_map["LOCALAPPDATA"]).resolve() / "Programs")).lower()
        if env_map.get("LOCALAPPDATA")
        else ""
    )
    if _local_programs:
        _pf_roots.append(_local_programs)
    _in_program_files = any(_exe_low.startswith(r) for r in _pf_roots)
    if (exe_dir / ".portable").exists():
        user_root = exe_dir
    elif _in_program_files or plat == "darwin":
        user_root = home / "Music" / "LiquidMusic"
    else:
        user_root = exe_dir

    web_ui_dir = (exe_dir / "web_ui") if (exe_dir / "web_ui").exists() else (app_root / "web_ui")
    bin_dir = (exe_dir / "bin") if (exe_dir / "bin").exists() else (app_root / "bin")
    if _in_program_files and env_map.get("LOCALAPPDATA"):
        writable_bin_dir = Path(env_map["LOCALAPPDATA"]) / "LiquidMusic" / "bin"
    elif plat == "darwin":
        writable_bin_dir = home / "Library" / "Application Support" / "LiquidMusic" / "bin"
    else:
        writable_bin_dir = bin_dir
    return {
        "exe_dir": exe_dir,
        "app_root": app_root,
        "user_root": user_root,
        "project_root": exe_dir,
        "web_ui_dir": web_ui_dir,
        "bin_dir": bin_dir,
        "writable_bin_dir": writable_bin_dir,
        "in_macos_bundle": False,
    }


# 程序文件所在目录（兼容源码运行与 PyInstaller 独立打包运行）
IS_FROZEN = bool(getattr(sys, "frozen", False))
IS_MACOS_APP_BUNDLE = False
if IS_FROZEN:
    _layout = _resolve_frozen_layout(
        Path(sys.executable),
        Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent)),
    )
    EXE_DIR = _layout["exe_dir"]
    APP_ROOT = _layout["app_root"]
    USER_ROOT = _layout["user_root"]
    PROJECT_ROOT = _layout["project_root"]
    WEB_UI_DIR = _layout["web_ui_dir"]
    BIN_DIR = _layout["bin_dir"]
    WRITABLE_BIN_DIR = _layout["writable_bin_dir"]
    IS_MACOS_APP_BUNDLE = bool(_layout["in_macos_bundle"])
else:
    APP_ROOT = Path(__file__).resolve().parent.parent
    # 兼容两种布局：外层小白极简根目录 或 独立源码根目录
    if (
        APP_ROOT.name == "程序文件（勿动）"
        or (APP_ROOT.parent / "双击启动音乐.bat").exists()
        or (APP_ROOT.parent / "双击启动音乐_macOS.command").exists()
    ):
        USER_ROOT = APP_ROOT.parent
    else:
        USER_ROOT = APP_ROOT
    PROJECT_ROOT = APP_ROOT
    WEB_UI_DIR = APP_ROOT / "web_ui"
    BIN_DIR = APP_ROOT / "bin"
    WRITABLE_BIN_DIR = BIN_DIR


def _mark_hidden_dir(path: Path) -> None:
    """在 Windows (FILE_ATTRIBUTE_HIDDEN) 与 macOS (UF_HIDDEN) 下将内部缓存目录标记为系统隐藏，让用户打开「我的音乐库」时只看到歌曲"""
    if not path.exists():
        return
    if os.name == "nt":
        try:
            FILE_ATTRIBUTE_HIDDEN = 0x02
            ctypes.windll.kernel32.SetFileAttributesW(str(path), FILE_ATTRIBUTE_HIDDEN)
        except Exception:
            pass
    elif sys.platform == "darwin" and hasattr(os, "chflags") and hasattr(stat, "UF_HIDDEN"):
        try:
            st = os.stat(path)
            if not (getattr(st, "st_flags", 0) & stat.UF_HIDDEN):
                os.chflags(str(path), getattr(st, "st_flags", 0) | stat.UF_HIDDEN)
        except Exception:
            pass


# 兼容旧函数名调用
_mark_hidden_windows = _mark_hidden_dir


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
_mark_hidden_dir(CACHE_DIR)

# Cookie 优先兼容用户直接放在曲库根目录的 cookies.txt，默认存放在隐藏缓存目录内
_ROOT_COOKIES = DATA_DIR / "cookies.txt"
COOKIES_FILE = _ROOT_COOKIES if _ROOT_COOKIES.exists() else (CACHE_DIR / "cookies.txt")
DEFAULT_PORT = int(os.environ.get("LIQUIDMUSIC_PORT") or os.environ.get("AUDIO_WEB_PORT") or "8765")

# macOS 从 Finder / Launchpad 启动 .app 时，系统默认 PATH 往往不含 Homebrew 目录，需主动兜底搜索
MACOS_EXTRA_BIN_DIRS = (
    Path("/opt/homebrew/bin"),
    Path("/usr/local/bin"),
    Path("/opt/local/bin"),
)


def resolve_binary(name: str) -> str | None:
    """优先查找项目自带 bin/ 与可写工具目录，其次查找系统 PATH，最后探测 macOS Homebrew 或 Windows WinGet 目录"""
    exe_names = [f"{name}.exe", name] if os.name == "nt" else [name]
    search_dirs: list[Path] = [BIN_DIR]
    if WRITABLE_BIN_DIR != BIN_DIR:
        search_dirs.append(WRITABLE_BIN_DIR)
    for base_dir in search_dirs:
        for cand_name in exe_names:
            cand = base_dir / cand_name
            if cand.exists() and cand.is_file():
                return str(cand)

    found = shutil.which(name)
    if found:
        return found

    if sys.platform == "darwin":
        for extra_dir in MACOS_EXTRA_BIN_DIRS:
            cand = extra_dir / name
            if cand.exists() and cand.is_file() and os.access(cand, os.X_OK):
                return str(cand)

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
