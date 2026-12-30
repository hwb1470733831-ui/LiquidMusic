#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic macOS 跨平台适配专项自动化测试套件（完全隔离临时目录，不触碰真实曲库）：
覆盖：
1. macOS .app Bundle 冻结沙箱路径解析（绝不向只读 .app 内写曲库/工具）与便携模式切换
2. Homebrew / MacPorts 二进制自动兜底探测（解决 Finder 启动 PATH 缺失问题）
3. macOS 原生废纸篓安全校验（本地盘支持、/Volumes 外接卷拦截、macOS 真机实测移入废纸篓）
4. macOS 原生 Finder 文件夹选择对话框 (osascript)、/Volumes 外接磁盘过滤与 WKWebView UA 识别
5. macOS cloudflared-darwin-*.tgz 安全解压与 scutil --proxy 系统代理探测
6. macOS WKWebView 无 ffmpeg 时 FLAC 播放优雅直出不报 500
7. build_macos.py .spec 生成与原始 web_ui/icon.svg 图标引用合规校验
"""

from __future__ import annotations

import http.client
import io
import json
import math
import os
import shutil
import struct
import sys
import tarfile
import tempfile
import threading
import unittest
import wave
from pathlib import Path
from unittest import mock

_TEST_TMP_ROOT = Path(tempfile.mkdtemp(prefix="lm_macos_unit_"))
os.environ["LIQUIDMUSIC_DATA"] = str(_TEST_TMP_ROOT / "library_data")

APP_DIR = Path(__file__).resolve().parent.parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from core import devices, extractor, library_ops, macos_desktop, paths, server as srv, share_auth, storage  # noqa: E402
import build_macos  # noqa: E402


def _make_wav(path: Path, freq: float = 440.0, seconds: float = 0.4, rate: int = 22050) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    n_frames = int(rate * seconds)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        frames = bytearray()
        for i in range(n_frames):
            val = int(10000 * math.sin(2 * math.pi * freq * i / rate))
            frames += struct.pack("<h", val)
        wf.writeframes(bytes(frames))


class LiquidMusicMacOSPlatformTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.lib_dir = Path(os.environ["LIQUIDMUSIC_DATA"])
        cls.lib_dir.mkdir(parents=True, exist_ok=True)
        _make_wav(cls.lib_dir / "MacArtist - Native Track.wav", 440.0)
        # 放一个虚拟 .flac 文件用于测试 WKWebView 无 ffmpeg 时的直出回退
        (cls.lib_dir / "MacArtist - HiRes Sample.flac").write_bytes(b"fLaC" + b"\x00" * 2048)

        storage.init_db()
        share_auth.init_share_state()
        srv.scan_library(force=True)

        cls.httpd = srv.ThreadingHTTPServer(("127.0.0.1", 0), srv.MusicStationHandler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls) -> None:
        try:
            cls.httpd.shutdown()
            cls.httpd.server_close()
        except Exception:
            pass
        shutil.rmtree(_TEST_TMP_ROOT, ignore_errors=True)

    def _req(self, method: str, path: str, headers: dict | None = None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        conn.request(method, path, headers=dict(headers or {}))
        resp = conn.getresponse()
        raw = resp.read()
        hdrs = dict(resp.getheaders())
        conn.close()
        return resp.status, raw, hdrs

    def test_01_macos_app_bundle_frozen_layout(self):
        """验证 macOS .app 冻结包将曲库隔离到 ~/Music/LiquidMusic 且工具写入 ~/Library/Application Support。"""
        fake_home = _TEST_TMP_ROOT / "fake_mac_home"
        fake_app = _TEST_TMP_ROOT / "Applications" / "LiquidMusic.app"
        exe_path = fake_app / "Contents" / "MacOS" / "LiquidMusic"
        res_ui = fake_app / "Contents" / "Resources" / "web_ui"
        res_bin = fake_app / "Contents" / "Resources" / "bin"
        exe_path.parent.mkdir(parents=True, exist_ok=True)
        res_ui.mkdir(parents=True, exist_ok=True)
        res_bin.mkdir(parents=True, exist_ok=True)

        layout = paths._resolve_frozen_layout(
            exe_path=exe_path,
            meipass=fake_app / "Contents" / "Frameworks",
            platform_name="darwin",
            home_dir=fake_home,
            env={},
        )
        self.assertTrue(layout["in_macos_bundle"])
        self.assertEqual(layout["user_root"], fake_home / "Music" / "LiquidMusic")
        self.assertEqual(layout["web_ui_dir"], res_ui.resolve())
        self.assertEqual(layout["bin_dir"], res_bin.resolve())
        self.assertEqual(
            layout["writable_bin_dir"],
            fake_home / "Library" / "Application Support" / "LiquidMusic" / "bin",
        )

        # 若 .app 同级存在 .portable 标记，则切为便携目录
        portable_marker = fake_app.parent / ".portable"
        portable_marker.write_text("portable\n", encoding="utf-8")
        try:
            p_layout = paths._resolve_frozen_layout(
                exe_path=exe_path,
                meipass=fake_app / "Contents" / "Frameworks",
                platform_name="darwin",
                home_dir=fake_home,
                env={},
            )
            self.assertEqual(p_layout["user_root"], fake_app.parent.resolve())
        finally:
            portable_marker.unlink(missing_ok=True)

    def test_02_macos_homebrew_binary_fallback(self):
        """验证 macOS 从 Finder 启动缺少 PATH 时，resolve_binary 仍能自动命中 Homebrew 目录。"""
        fake_brew = _TEST_TMP_ROOT / "opt_homebrew_bin"
        fake_brew.mkdir(parents=True, exist_ok=True)
        fake_tool = fake_brew / "mock_lm_tool"
        fake_tool.write_text("#!/bin/sh\necho ok\n", encoding="utf-8")
        os.chmod(fake_tool, 0o755)

        with mock.patch.object(paths, "BIN_DIR", _TEST_TMP_ROOT / "empty_bin"), \
             mock.patch.object(paths, "WRITABLE_BIN_DIR", _TEST_TMP_ROOT / "empty_wbin"), \
             mock.patch.object(paths, "MACOS_EXTRA_BIN_DIRS", (fake_brew,)), \
             mock.patch.object(paths.shutil, "which", return_value=None), \
             mock.patch.object(paths.sys, "platform", "darwin"), \
             mock.patch.object(paths.os, "name", "posix"), \
             mock.patch.object(paths.os, "access", return_value=True):
            found = paths.resolve_binary("mock_lm_tool")
            self.assertEqual(found, str(fake_tool))

    def test_03_macos_webkit_ua_and_folder_dialog(self):
        """验证 macOS WKWebView/Safari UA 识别与原生 osascript 文件夹选择器解析。"""
        wk_ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)"
        safari_ua = wk_ua + " Version/18.0 Safari/605.1.15"
        chrome_ua = wk_ua + " Chrome/131.0.0.0 Safari/537.36"

        self.assertTrue(devices.is_macos_webkit(wk_ua))
        self.assertTrue(devices.is_ios_safari(wk_ua))
        self.assertTrue(devices.is_macos_webkit(safari_ua))
        self.assertFalse(devices.is_macos_webkit(chrome_ua))
        self.assertFalse(devices.is_ios_safari(chrome_ua))

        fake_proc = mock.Mock(returncode=0, stdout="/Users/demo/Music/Lossless/\n")
        with mock.patch.object(devices.subprocess, "run", return_value=fake_proc):
            picked = devices._browse_folder_macos()
            self.assertEqual(picked, "/Users/demo/Music/Lossless")

    def test_04_macos_recycle_rules_and_native_trash(self):
        """验证 macOS 本地磁盘支持原生废纸篓、/Volumes 外接卷拦截，且在 macOS 真机实测移入废纸篓。"""
        with mock.patch.object(library_ops.os, "name", "posix"), \
             mock.patch.object(library_ops.sys, "platform", "darwin"), \
             mock.patch.object(library_ops, "_is_macos_external_volume", return_value=False):
            ok, reason = library_ops.can_recycle_path(Path("/Users/demo/Music/test.flac"))
            self.assertTrue(ok)
            self.assertEqual(reason, "")

        with mock.patch.object(library_ops.os, "name", "posix"), \
             mock.patch.object(library_ops.sys, "platform", "darwin"), \
             mock.patch.object(library_ops, "_is_macos_external_volume", return_value=True):
            ok, reason = library_ops.can_recycle_path(Path("/Volumes/MyUSB/test.flac"))
            self.assertFalse(ok)
            self.assertEqual(reason, "USB_NO_RECYCLE")

        if sys.platform == "darwin":
            probe_file = _TEST_TMP_ROOT / "macos_real_trash_probe.txt"
            probe_file.write_text("LiquidMusic macOS trash probe", encoding="utf-8")
            ok_t, code_t, msg_t = library_ops.move_to_recycle_bin(probe_file)
            self.assertTrue(ok_t, f"macOS 原生废纸篓移入失败: {code_t} {msg_t}")
            self.assertFalse(probe_file.exists())

    def test_05_macos_cloudflared_tgz_extraction(self):
        """验证 macOS cloudflared-darwin-*.tgz 归档解压提取与可执行权限设置。"""
        buf = io.BytesIO()
        payload = b"\xcf\xfa\xed\xfe" + b"0" * (1024 * 1024 + 128)
        with tarfile.open(fileobj=buf, mode="w:gz") as tf:
            ti = tarfile.TarInfo(name="cloudflared")
            ti.size = len(payload)
            tf.addfile(ti, io.BytesIO(payload))
        out_bin = _TEST_TMP_ROOT / "extracted_cloudflared"
        ok = share_auth._extract_cloudflared_tgz(buf.getvalue(), out_bin)
        self.assertTrue(ok)
        self.assertTrue(out_bin.exists())
        self.assertEqual(out_bin.stat().st_size, len(payload))

    def test_06_macos_scutil_proxy_detection(self):
        """验证 macOS scutil --proxy 解析并在端口可达时返回正确代理 URL。"""
        sample_scutil = """<dictionary> {
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
}"""
        fake_res = mock.Mock(returncode=0, stdout=sample_scutil)
        with mock.patch.object(extractor.sys, "platform", "darwin"), \
             mock.patch.object(extractor.subprocess, "run", return_value=fake_res), \
             mock.patch.object(extractor, "_port_open", return_value=True):
            self.assertEqual(extractor._detect_macos_system_proxy(), "http://127.0.0.1:7890")

    def test_07_wkwebview_flac_fallback_without_ffmpeg_and_info_platform(self):
        """验证 macOS WKWebView 无 ffmpeg 时请求 FLAC 不报 500 而是安全直出，且 /api/info 返回 platform。"""
        st, raw, _ = self._req("GET", "/api/info")
        self.assertEqual(st, 200)
        info = json.loads(raw.decode("utf-8"))
        self.assertEqual(info["platform"], sys.platform)

        _, lib_raw, _ = self._req("GET", "/api/library?force=1")
        lib = json.loads(lib_raw.decode("utf-8"))
        flac_t = next(t for t in lib["tracks"] if t["title"].startswith("HiRes Sample"))

        wk_ua = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)"
        with mock.patch.object(extractor, "resolve_tool", return_value=None):
            st_s, audio_raw, hdrs = self._req("GET", f"/api/stream/{flac_t['id']}", headers={"User-Agent": wk_ua})
        self.assertEqual(st_s, 200)
        self.assertTrue(audio_raw.startswith(b"fLaC"))
        self.assertIn("audio/flac", hdrs.get("Content-Type", ""))

    def test_08_macos_build_spec_and_brand_icon_compliance(self):
        """验证 macOS 打包脚本架构规范化、Info.plist 关键项及严格引用原始 web_ui/icon.svg。"""
        self.assertEqual(build_macos.normalize_arch("arm64"), "arm64")
        self.assertEqual(build_macos.normalize_arch("aarch64"), "arm64")
        self.assertEqual(build_macos.normalize_arch("amd64"), "x86_64")
        self.assertEqual(build_macos.normalize_arch("x86_64"), "x86_64")

        spec_out = _TEST_TMP_ROOT / "test_macos.spec"
        build_macos.write_pyinstaller_spec(spec_out, _TEST_TMP_ROOT / "LiquidMusic.icns", "arm64")
        spec_text = spec_out.read_text(encoding="utf-8")
        for needle in (
            "NSPrincipalClass",
            "NSApplication",
            "NSAllowsLocalNetworking",
            "io.github.liquidmusic.app",
            "webview.platforms.cocoa",
            "WebKit",
            "web_ui",
        ):
            self.assertIn(needle, spec_text)

        # 验证原生桌面桥接器安全导入且图标工具指向原始 web_ui/icon.svg
        self.assertTrue(callable(macos_desktop.launch_macos_app))
        sys.path.insert(0, str(APP_DIR / "installer" / "macos"))
        import make_icns
        self.assertEqual(make_icns.DEFAULT_SVG.resolve(), (APP_DIR / "web_ui" / "icon.svg").resolve())


if __name__ == "__main__":
    unittest.main()
