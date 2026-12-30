#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic macOS 原生桌面容器（Cocoa + WKWebView）
- 零 Chromium 捆绑：直接复用 macOS 系统内置 WebKit (WKWebView) 硬件加速渲染
- 原生全透明融合标题栏（NSWindowStyleMaskFullSizeContentView + titlebarAppearsTransparent）
- 单进程内嵌本地无损音乐服务，关闭窗口或 Cmd+Q 时同步优雅释放端口与后台资源
- 未安装 pywebview 时自动返回 False，由 app.py 无缝降级到浏览器独立窗口模式
"""

from __future__ import annotations

import json
import os
import platform
import sys
import threading
import time
import urllib.request
import webbrowser
from pathlib import Path

sys.dont_write_bytecode = True

from core import __version__ as APP_VERSION
from core import devices as _devices
from core import paths as _paths


def is_native_webview_available() -> bool:
    """检查当前环境是否支持 macOS 原生 WKWebView 桌面容器。"""
    if sys.platform != "darwin":
        return False
    if os.environ.get("LIQUIDMUSIC_BROWSER_ONLY", "").strip().lower() in ("1", "true", "yes"):
        return False
    try:
        import webview  # noqa: F401
        return True
    except Exception:
        return False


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


def _find_or_upgrade_running_port(start_port: int) -> int | None:
    for port in range(start_port, start_port + 10):
        info = _probe_port_info(port)
        if not info:
            continue
        ver = str(info.get("version") or "").strip()
        if ver != APP_VERSION:
            _shutdown_port(port)
            continue
        return port
    return None


def _start_embedded_server(start_port: int) -> tuple[object, int, threading.Thread]:
    """在后台线程中启动内嵌无损音乐 HTTP 服务（供 macOS 原生桌面容器直连）。"""
    from core import server as srv
    from core import storage as _storage

    _paths.ARCHIVE_DIR.mkdir(parents=True, exist_ok=True)
    _paths.CACHE_DIR.mkdir(parents=True, exist_ok=True)
    _paths._mark_hidden_dir(_paths.CACHE_DIR)
    _storage.init_db()
    srv.scan_library(force=True)

    httpd = srv._bind_server(start_port)
    srv._SERVER_REF = httpd
    actual_port = int(httpd.server_port)

    t = threading.Thread(target=httpd.serve_forever, name="LiquidMusicServer", daemon=True)
    t.start()
    return httpd, actual_port, t


class MacDesktopBridge:
    """暴露给前端 window.pywebview.api 的原生 macOS 能力桥接。"""

    def __init__(self, get_window_fn):
        self._get_window = get_window_fn

    def get_platform_info(self) -> dict:
        return {
            "platform": "darwin",
            "arch": platform.machine().lower(),
            "native_window": True,
            "bundle": bool(_paths.IS_MACOS_APP_BUNDLE),
            "version": APP_VERSION,
            "archive_dir": str(_paths.ARCHIVE_DIR),
        }

    def open_library_folder(self) -> dict:
        ok = _devices.reveal_in_file_manager(_paths.ARCHIVE_DIR)
        return {"ok": ok, "path": str(_paths.ARCHIVE_DIR)}

    def open_external_url(self, url: str) -> dict:
        u = (url or "").strip()
        if u.startswith(("http://", "https://")):
            webbrowser.open(u)
            return {"ok": True}
        return {"ok": False}

    def toggle_fullscreen(self) -> dict:
        win = self._get_window()
        if win is not None:
            try:
                win.toggle_fullscreen()
                return {"ok": True}
            except Exception:
                pass
        return {"ok": False}


def _configure_cocoa_window() -> None:
    """
    在 Cocoa 主线程中应用 Apple 原生沉浸融合标题栏与 WKWebView 无阻塞媒体播放设置：
    - 全透明融合标题栏（NSWindowStyleMaskFullSizeContentView + titlebarAppearsTransparent）
    - 允许无缝连播与淡入淡出音频不被 WebKit 自动播放策略拦截
    """
    try:
        from AppKit import NSApplication  # type: ignore
        from PyObjCTools import AppHelper  # type: ignore
    except Exception:
        return

    def _apply() -> None:
        try:
            app = NSApplication.sharedApplication()
            if app is None:
                return
            for ns_win in list(app.windows() or []):
                try:
                    NSWindowStyleMaskFullSizeContentView = 1 << 15
                    ns_win.setStyleMask_(ns_win.styleMask() | NSWindowStyleMaskFullSizeContentView)
                    ns_win.setTitlebarAppearsTransparent_(True)
                    ns_win.setTitleVisibility_(1)  # NSWindowTitleHidden
                    ns_win.setMovableByWindowBackground_(False)
                except Exception:
                    pass
                # 递归查找 WKWebView 配置媒体免手势拦截与背景透明
                try:
                    content = ns_win.contentView()
                    stack = [content] if content is not None else []
                    while stack:
                        view = stack.pop()
                        cls_name = type(view).__name__
                        if "WKWebView" in cls_name:
                            try:
                                cfg = view.configuration()
                                if cfg is not None and hasattr(cfg, "setMediaTypesRequiringUserActionForPlayback_"):
                                    cfg.setMediaTypesRequiringUserActionForPlayback_(0)
                            except Exception:
                                pass
                            try:
                                # 允许平滑透明背景渲染，减少缩放时的白边闪烁
                                view.setValue_forKey_(False, "drawsBackground")
                            except Exception:
                                pass
                        try:
                            subs = view.subviews()
                            if subs:
                                stack.extend(list(subs))
                        except Exception:
                            pass
                except Exception:
                    pass
        except Exception:
            pass

    try:
        AppHelper.callAfter(_apply)
    except Exception:
        pass


def _build_native_menus(get_window_fn):
    """构建符合 macOS HIG 习惯的原生顶部菜单项。"""
    try:
        import webview.menu as wm  # type: ignore
    except Exception:
        return []

    def _eval(js: str):
        win = get_window_fn()
        if win is not None:
            try:
                win.evaluate_js(js)
            except Exception:
                pass

    def _open_library():
        _devices.reveal_in_file_manager(_paths.ARCHIVE_DIR)

    def _open_prelude():
        _eval("document.getElementById('btn-open-prelude-side')?.click()")

    def _open_settings():
        _eval("document.getElementById('btn-open-settings')?.click()")

    def _toggle_theme():
        _eval("document.getElementById('btn-theme')?.click()")

    def _rescan():
        _eval("document.getElementById('btn-side-scan-all')?.click()")

    def _reload():
        _eval("location.reload()")

    def _fullscreen():
        win = get_window_fn()
        if win is not None:
            try:
                win.toggle_fullscreen()
            except Exception:
                pass

    return [
        wm.Menu(
            "音乐库",
            [
                wm.MenuAction("进入水晶黑胶唱机", _open_prelude),
                wm.MenuAction("在访达中打开我的音乐库", _open_library),
                wm.MenuAction("全盘扫描本地音频", _rescan),
                wm.MenuSeparator(),
                wm.MenuAction("偏好设置…", _open_settings),
            ],
        ),
        wm.Menu(
            "显示",
            [
                wm.MenuAction("切换深色 / 浅色外观", _toggle_theme),
                wm.MenuAction("重新加载界面", _reload),
                wm.MenuSeparator(),
                wm.MenuAction("进入 / 退出全屏", _fullscreen),
            ],
        ),
    ]


def launch_macos_app(port: int) -> bool:
    """
    启动 LiquidMusic macOS 原生桌面窗口。
    返回 True 表示已通过原生窗口完整运行并退出；
    返回 False 表示当前环境未安装 pywebview，应由调用方回退到浏览器启动模式。
    """
    if not is_native_webview_available():
        return False

    import webview  # type: ignore

    embedded_server = None
    running_port = _find_or_upgrade_running_port(port)
    if running_port is None:
        embedded_server, running_port, _ = _start_embedded_server(port)

    url = f"http://127.0.0.1:{running_port}/?desktop=macos"
    window_holder: list[object] = []

    def _get_win():
        return window_holder[0] if window_holder else None

    bridge = MacDesktopBridge(_get_win)
    win = webview.create_window(
        title="LiquidMusic",
        url=url,
        width=1280,
        height=820,
        min_size=(960, 640),
        resizable=True,
        background_color="#090c15",
        text_select=True,
        js_api=bridge,
    )
    window_holder.append(win)

    def _on_started():
        _configure_cocoa_window()

    def _cleanup_server():
        nonlocal embedded_server
        srv_ref = embedded_server
        embedded_server = None
        if srv_ref is not None:
            try:
                from core import share_auth as _share_auth
                _share_auth.stop_tunnel()
            except Exception:
                pass
            try:
                srv_ref.shutdown()
                srv_ref.server_close()
            except Exception:
                pass

    try:
        win.events.closed += _cleanup_server
    except Exception:
        pass

    menus = _build_native_menus(_get_win)
    debug_flag = os.environ.get("LIQUIDMUSIC_DEBUG", "").strip().lower() in ("1", "true", "yes")
    try:
        webview.start(
            func=_on_started,
            menu=menus,
            debug=debug_flag,
            http_server=False,
        )
    finally:
        _cleanup_server()

    return True
