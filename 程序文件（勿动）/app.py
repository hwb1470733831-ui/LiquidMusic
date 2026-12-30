#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic 统一入口：
  python app.py            -> 无黑框静默启动本地服务并弹出独立桌面 App 窗口
  python app.py --web      -> 前台运行 Web 服务（适合 NAS / Linux / 服务器 / 调试）
  python app.py --cli      -> 命令行交互提取模式
  python app.py --port=8765
"""

import json
import os
import platform
import subprocess
import sys
import time
import urllib.request
import webbrowser
from pathlib import Path

# 彻底禁止生成 __pycache__，保持目录永远清爽
sys.dont_write_bytecode = True
os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
os.environ.setdefault("PYTHONUTF8", "1")

IS_FROZEN = bool(getattr(sys, "frozen", False))
ROOT = Path(sys.executable).resolve().parent if IS_FROZEN else Path(__file__).resolve().parent
if not IS_FROZEN and str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from core import __version__ as APP_VERSION  # noqa: E402
from core.paths import APP_ROOT, CACHE_DIR, DEFAULT_PORT, USER_ROOT  # noqa: E402

CREATE_NO_WINDOW = (0x08000000 | 0x00000200) if os.name == "nt" else 0  # NO_WINDOW | NEW_PROCESS_GROUP


def _probe_port_info(port: int) -> dict | None:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/info", timeout=0.5) as r:
            if r.status == 200:
                data = json.loads(r.read().decode("utf-8", "ignore"))
                if isinstance(data, dict):
                    return data
    except Exception:
        return None
    return None


def _shutdown_port(port: int) -> None:
    try:
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/shutdown",
            data=b"{}",
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        urllib.request.urlopen(req, timeout=1.5).read()
    except Exception:
        pass
    for _ in range(25):
        if _probe_port_info(port) is None:
            return
        time.sleep(0.12)


def _find_running_port(start_port: int, allow_upgrade: bool = False) -> int | None:
    for port in range(start_port, start_port + 10):
        info = _probe_port_info(port)
        if not info:
            continue
        ver = str(info.get("version") or "").strip()
        if allow_upgrade and ver != APP_VERSION:
            # 检测到旧版本后台进程，自动优雅退出以便无缝升级到最新版本
            _shutdown_port(port)
            continue
        return port
    return None


def _find_app_browser() -> str | None:
    sys_name = platform.system()
    if sys_name == "Windows":
        cands = [
            r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
            r"C:\Program Files\Google\Chrome\Application\chrome.exe",
            r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
        ]
    elif sys_name == "Darwin":
        cands = [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
            "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
            "/Applications/Chromium.app/Contents/MacOS/Chromium",
            "/Applications/Arc.app/Contents/MacOS/Arc",
        ]
    else:
        import shutil
        return shutil.which("google-chrome") or shutil.which("chromium") or shutil.which("microsoft-edge")
    for p in cands:
        if os.path.exists(p):
            return p
    return None


def _launch_desktop_app(port: int, force_browser: bool = False) -> None:
    # macOS 优先启动基于系统原生 Cocoa + WKWebView 的独立桌面 App 窗口；
    # 若源码环境未安装 pywebview 或用户指定 --browser，则无缝回退到浏览器独立窗口。
    if sys.platform == "darwin" and not force_browser:
        try:
            from core import macos_desktop
            if macos_desktop.launch_macos_app(port):
                return
        except Exception:
            pass

    running_port = _find_running_port(port, allow_upgrade=True)
    if running_port is None:
        env = os.environ.copy()
        env["PYTHONDONTWRITEBYTECODE"] = "1"
        env["PYTHONUTF8"] = "1"
        log_file = None
        try:
            CACHE_DIR.mkdir(parents=True, exist_ok=True)
            log_file = open(CACHE_DIR / "startup.log", "ab")
        except Exception:
            log_file = None
        if IS_FROZEN:
            cmd = [sys.executable, "--web", "--no-browser", "--quiet", f"--port={port}"]
            launch_cwd = str(USER_ROOT if USER_ROOT.exists() else ROOT)
        else:
            py_dir = Path(sys.executable).parent
            pyw = py_dir / "pythonw.exe"
            exe = str(pyw if (os.name == "nt" and pyw.exists()) else sys.executable)
            cmd = [exe, "-B", str(APP_ROOT / "app.py"), "--web", "--no-browser", "--quiet", f"--port={port}"]
            launch_cwd = str(APP_ROOT)
        popen_kwargs: dict = dict(
            cwd=launch_cwd,
            env=env,
            stdout=log_file or subprocess.DEVNULL,
            stderr=log_file or subprocess.DEVNULL,
            close_fds=True,
        )
        if os.name == "nt":
            popen_kwargs["creationflags"] = CREATE_NO_WINDOW
        else:
            popen_kwargs["start_new_session"] = True
        subprocess.Popen(cmd, **popen_kwargs)
        if log_file is not None:
            try:
                log_file.close()
            except Exception:
                pass
        for _ in range(50):
            running_port = _find_running_port(port)
            if running_port is not None:
                break
            time.sleep(0.2)
        if running_port is None:
            running_port = port

    url = f"http://127.0.0.1:{running_port}"
    browser = _find_app_browser()
    if browser:
        subprocess.Popen([browser, f"--app={url}", "--window-size=1280,820"], close_fds=True)
    else:
        webbrowser.open(url)


def main():
    args = sys.argv[1:]

    # 兼容独立打包（Windows .exe / macOS .app）内部通过 [sys.executable, "-m", "yt_dlp", ...] 调用 yt-dlp
    if len(args) >= 2 and args[0] == "-m" and args[1] == "yt_dlp":
        import yt_dlp
        sys.argv = ["yt-dlp"] + args[2:]
        raise SystemExit(yt_dlp.main())

    port = DEFAULT_PORT
    for a in args:
        if a.startswith("--port=") and a.split("=", 1)[1].isdigit():
            port = int(a.split("=", 1)[1])

    if "--cli" in args:
        from core import extractor
        extractor.main()
        return

    if "--web" in args:
        from core import server
        server.main()
        return

    _launch_desktop_app(port, force_browser=("--browser" in args))


if __name__ == "__main__":
    main()
