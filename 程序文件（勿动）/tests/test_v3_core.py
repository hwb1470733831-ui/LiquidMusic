#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic v3.0 自动化后端测试套件（隔离临时目录，不触碰真实用户曲库）
覆盖：
1. 安全删除与系统回收站、共用目录保护、重扫一致性、异常与不可回收设备二次确认拦截
2. 局域网 / 二维码 / 跨网权限隔离、防越权、令牌过期/轮换/撤销与下载开关
3. 缓存清理资产保护与开源安全合规基线
"""

import http.client
import json
import math
import os
import shutil
import struct
import sys
import tempfile
import threading
import unittest
import urllib.parse
import wave
from pathlib import Path
from unittest import mock

# 在导入 core 前将全部数据目录重定向到隔离临时目录
_TEST_TMP_ROOT = Path(tempfile.mkdtemp(prefix="lm_v3_unit_"))
os.environ["LIQUIDMUSIC_DATA"] = str(_TEST_TMP_ROOT / "library_data")

APP_DIR = Path(__file__).resolve().parent.parent
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from core import extractor, library_ops, server as srv, share_auth, storage  # noqa: E402


def _make_wav(path: Path, freq: float = 440.0, seconds: float = 0.6, rate: int = 22050) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    n_frames = int(rate * seconds)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        frames = bytearray()
        for i in range(n_frames):
            val = int(12000 * math.sin(2 * math.pi * freq * i / rate))
            frames += struct.pack("<h", val)
        wf.writeframes(bytes(frames))


class LiquidMusicV3CoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.lib_dir = Path(os.environ["LIQUIDMUSIC_DATA"])
        cls.lib_dir.mkdir(parents=True, exist_ok=True)

        # 生成隔离测试音频与同目录共享资源
        _make_wav(cls.lib_dir / "ArtistA - Song Alpha.wav", 440.0)
        _make_wav(cls.lib_dir / "ArtistA - Song Beta.wav", 523.25)
        _make_wav(cls.lib_dir / "ArtistB - Song Gamma.wav", 659.25)
        _make_wav(cls.lib_dir / "ArtistC - Song Delta.wav", 783.99)
        (cls.lib_dir / "ArtistA - Song Alpha.lrc").write_text("[00:00.10] Alpha line\n", encoding="utf-8")
        (cls.lib_dir / "cover.jpg").write_bytes(b"\xff\xd8\xff\xe0SHARED_COVER_MARKER")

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

    def _req(self, method: str, path: str, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=15)
        hdrs = dict(headers or {})
        payload = None
        if body is not None:
            payload = json.dumps(body).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
        conn.request(method, path, body=payload, headers=hdrs)
        resp = conn.getresponse()
        raw = resp.read()
        resp_headers = dict(resp.getheaders())
        conn.close()
        data = None
        if raw:
            try:
                data = json.loads(raw.decode("utf-8"))
            except Exception:
                data = raw
        return resp.status, data, resp_headers

    def test_01_compliance_defaults(self):
        """开源安全基线：不自动读取浏览器 Cookie，默认启用 TLS 校验。"""
        self.assertEqual(extractor.BROWSERS_FOR_COOKIES, [])
        self.assertFalse(extractor.ALLOW_INSECURE_TLS)

    def test_02_admin_info_and_library_scan(self):
        status, info, _ = self._req("GET", "/api/info")
        self.assertEqual(status, 200)
        self.assertEqual(info["role"], "admin")
        self.assertFalse(info["guest_mode"])
        self.assertTrue(info["permissions"]["delete"])
        self.assertTrue(info["share"]["lan_enabled"])
        self.assertTrue(bool(info["share"]["lan_token"]))

        status, lib, _ = self._req("GET", "/api/library?force=1")
        self.assertEqual(status, 200)
        self.assertGreaterEqual(len(lib["tracks"]), 4)

    def test_03_exclude_and_restore_preserves_file(self):
        _, lib, _ = self._req("GET", "/api/library")
        gamma = next(t for t in lib["tracks"] if "Gamma" in t["title"])
        gamma_path = self.lib_dir / "ArtistB - Song Gamma.wav"
        self.assertTrue(gamma_path.exists())

        st, res, _ = self._req("POST", "/api/tracks/exclude", {"track_ids": [gamma["id"]]})
        self.assertEqual(st, 200)
        self.assertTrue(res["ok"])
        self.assertTrue(gamma_path.exists(), "仅从曲库移除不得删除本地文件")

        # 强制重扫后不应自动回流
        _, lib2, _ = self._req("GET", "/api/library?force=1")
        self.assertFalse(any(t["id"] == gamma["id"] for t in lib2["tracks"]))

        # 恢复入库后应重新出现
        st, res2, _ = self._req("POST", "/api/tracks/restore", {"track_ids": [gamma["id"]]})
        self.assertEqual(st, 200)
        self.assertTrue(res2["ok"])
        _, lib3, _ = self._req("GET", "/api/library?force=1")
        self.assertTrue(any(t["id"] == gamma["id"] for t in lib3["tracks"]))

    def test_04_safe_delete_shared_dir_protection_and_rescan(self):
        _, lib, _ = self._req("GET", "/api/library?force=1")
        alpha = next(t for t in lib["tracks"] if "Alpha" in t["title"])
        beta = next(t for t in lib["tracks"] if "Beta" in t["title"])
        alpha_path = self.lib_dir / "ArtistA - Song Alpha.wav"
        beta_path = self.lib_dir / "ArtistA - Song Beta.wav"
        shared_cover = self.lib_dir / "cover.jpg"
        self.assertTrue(alpha_path.exists() and beta_path.exists() and shared_cover.exists())

        # 预检必须返回数量、容量、可回收性
        st, preview, _ = self._req("POST", "/api/tracks/delete/preview", {"track_ids": [alpha["id"]]})
        self.assertEqual(st, 200)
        self.assertEqual(preview["count"], 1)
        self.assertGreater(preview["total_bytes"], 1000)

        # 用模拟回收站（移动到隔离垃圾箱）验证安全删除主流程，不在测试机器回收站留垃圾
        fake_trash = _TEST_TMP_ROOT / "mock_recycle_bin"
        fake_trash.mkdir(exist_ok=True)

        def _mock_recycle(p: Path):
            dest = fake_trash / p.name
            shutil.move(str(p), str(dest))
            return True, "", "已移入回收站"

        with mock.patch.object(library_ops, "can_recycle_path", return_value=(True, "")), \
             mock.patch.object(library_ops, "move_to_recycle_bin", side_effect=_mock_recycle):
            st, res, _ = self._req(
                "POST",
                "/api/tracks/delete/batch",
                {"track_ids": [alpha["id"]], "mode": "recycle", "confirm_permanent": False},
            )
        self.assertEqual(st, 200)
        self.assertIn(alpha["id"], res["deleted_ids"])
        self.assertFalse(alpha_path.exists(), "目标歌曲应已移入回收站")
        self.assertTrue((fake_trash / alpha_path.name).exists(), "回收站中应保留可恢复副本")
        self.assertTrue(beta_path.exists(), "同目录其他歌曲不得被误删")
        self.assertTrue(shared_cover.exists(), "同目录共用 cover.jpg 不得被误删")

        # 重扫后被删歌曲绝不再出现
        _, lib_after, _ = self._req("GET", "/api/library?force=1")
        self.assertFalse(any(t["id"] == alpha["id"] for t in lib_after["tracks"]))
        self.assertTrue(any(t["id"] == beta["id"] for t in lib_after["tracks"]))

    def test_05_non_recyclable_device_never_silent_permanent_delete(self):
        _, lib, _ = self._req("GET", "/api/library")
        delta = next(t for t in lib["tracks"] if "Delta" in t["title"])
        delta_path = self.lib_dir / "ArtistC - Song Delta.wav"
        self.assertTrue(delta_path.exists())

        # 模拟不可回收外接设备（未授权 confirm_permanent=True 时必须拒绝且保留原文件）
        with mock.patch.object(library_ops, "can_recycle_path", return_value=(False, "RECYCLE_UNSUPPORTED")):
            st, res, _ = self._req(
                "POST",
                "/api/tracks/delete/batch",
                {"track_ids": [delta["id"]], "mode": "recycle", "confirm_permanent": False},
            )
        self.assertIn(st, (200, 409))
        self.assertEqual(len(res["deleted_ids"]), 0)
        self.assertEqual(len(res["failed"]), 1)
        self.assertEqual(res["failed"][0]["error_code"], "RECYCLE_UNSUPPORTED")
        self.assertTrue(delta_path.exists(), "拒绝永久降级后原文件必须完好无损")

    def test_06_batch_delete_partial_failure_and_invalid_id(self):
        """批量删除含无效 ID 与有效 ID，验证分别反馈且拒绝客户端路径注入。"""
        _make_wav(self.lib_dir / "ArtistZ - Temp Batch.wav", 330.0)
        _, lib, _ = self._req("GET", "/api/library?force=1")
        temp_t = next(t for t in lib["tracks"] if "Temp Batch" in t["title"])
        fake_trash = _TEST_TMP_ROOT / "mock_recycle_bin"
        fake_trash.mkdir(exist_ok=True)

        def _mock_recycle(p: Path):
            shutil.move(str(p), str(fake_trash / p.name))
            return True, "", "已移入回收站"

        with mock.patch.object(library_ops, "can_recycle_path", return_value=(True, "")), \
             mock.patch.object(library_ops, "move_to_recycle_bin", side_effect=_mock_recycle):
            st, res, _ = self._req(
                "POST",
                "/api/tracks/delete/batch",
                {"track_ids": [temp_t["id"], "../../../Windows/win.ini", "nonexistent_id"], "mode": "recycle"},
            )
        self.assertEqual(st, 200)
        self.assertEqual(res["deleted_ids"], [temp_t["id"]])
        self.assertEqual(len(res["failed"]), 2)

    def test_07_lan_qr_wan_share_permission_isolation_and_revocation(self):
        """局域网 / 二维码 / 跨网权限隔离、防越权、轮换与主动撤销完整验证。"""
        _, status_data, _ = self._req("GET", "/api/share/status")
        lan_token = status_data["lan_token"]
        self.assertTrue(bool(lan_token))

        # 1) 模拟局域网非 loopback 客户端未带令牌直接访问 -> 必须拦截 403
        with mock.patch.object(share_auth, "is_loopback_ip", return_value=False):
            st_no_tok, _, _ = self._req("GET", "/api/library")
            self.assertEqual(st_no_tok, 403)

            # 尝试伪造 X-Forwarded-For: 127.0.0.1 提权 -> 仍然 403
            st_spoof, _, _ = self._req("GET", "/api/library", headers={"X-Forwarded-For": "127.0.0.1"})
            self.assertEqual(st_spoof, 403)

            # 2) 使用有效局域网二维码口令 ?share=<lan_token> 访问 -> 302 跳转并下发 HttpOnly Cookie
            st_join, _, hdrs_join = self._req("GET", f"/?share={lan_token}")
            self.assertEqual(st_join, 302)
            set_cookie = hdrs_join.get("Set-Cookie") or hdrs_join.get("set-cookie") or ""
            self.assertIn("lm_lan_share=", set_cookie)
            self.assertIn("HttpOnly", set_cookie)
            cookie_val = set_cookie.split(";", 1)[0]
            guest_headers = {"Cookie": cookie_val}

            # 3) 默认完整协作模式（share_readonly=False）：口令验证通过后开放日常曲库与歌单管理，仅禁远程关机
            st_info_full, g_info_full, _ = self._req("GET", "/api/info", headers=guest_headers)
            self.assertEqual(st_info_full, 200)
            self.assertEqual(g_info_full["role"], "member")
            self.assertFalse(g_info_full["guest_mode"])
            self.assertTrue(g_info_full["permissions"]["delete"])
            st_pl_ok, _, _ = self._req("POST", "/api/playlists", {"name": "SharedCollabPl"}, headers=guest_headers)
            self.assertEqual(st_pl_ok, 200)
            st_shut_no, _, _ = self._req("POST", "/api/shutdown", {}, headers=guest_headers)
            self.assertEqual(st_shut_no, 403)

        # 3b) 管理员开启「仅听歌只读保护模式」后，立即严格切回只读隔离
        st_ro_on, _, _ = self._req("POST", "/api/share/lan/config", {"share_readonly": True})
        self.assertEqual(st_ro_on, 200)

        with mock.patch.object(share_auth, "is_loopback_ip", return_value=False):
            st_info, g_info, _ = self._req("GET", "/api/info", headers=guest_headers)
            self.assertEqual(st_info, 200)
            self.assertEqual(g_info["role"], "guest")
            self.assertTrue(g_info["guest_mode"])
            self.assertFalse(g_info["permissions"]["delete"])
            self.assertFalse(g_info["permissions"]["modify_playlists"])
            self.assertFalse(g_info["permissions"]["manage_folders"])
            self.assertFalse(g_info["permissions"]["manage_settings"])

            # 4) 访客允许读接口
            st_lib, g_lib, _ = self._req("GET", "/api/library", headers=guest_headers)
            self.assertEqual(st_lib, 200)
            tid = g_lib["tracks"][0]["id"]
            st_stream, _, _ = self._req("GET", f"/api/stream/{tid}?format=auto", headers=guest_headers)
            self.assertEqual(st_stream, 200)
            st_lrc, _, _ = self._req("GET", f"/api/lyrics/{tid}", headers=guest_headers)
            self.assertEqual(st_lrc, 200)
            st_dl, _, _ = self._req("GET", f"/api/download/{tid}?format=flac", headers=guest_headers)
            self.assertEqual(st_dl, 200)

            # 5) 访客严禁全部写 / 删 / 改配置 / 扫盘 / 清理缓存接口
            forbidden_calls = [
                ("POST", "/api/tracks/delete/preview", {"track_ids": [tid]}),
                ("POST", "/api/tracks/delete/batch", {"track_ids": [tid]}),
                ("DELETE", f"/api/tracks/{tid}", None),
                ("POST", "/api/tracks/exclude", {"track_ids": [tid]}),
                ("POST", "/api/tracks/restore", {"track_ids": [tid]}),
                ("POST", f"/api/tracks/{tid}/edit", {"title": "Hacked"}),
                ("POST", f"/api/tracks/{tid}/favorite", {}),
                ("POST", "/api/tracks/batch/favorite", {"track_ids": [tid], "favorite": True}),
                ("POST", "/api/playlists", {"name": "GuestPl"}),
                ("POST", "/api/folders/add", {"path": str(self.lib_dir)}),
                ("POST", "/api/fullscan/start", {}),
                ("POST", "/api/cache/clear", {"scopes": ["transcode"]}),
                ("POST", "/api/share/lan/config", {"action": "rotate_lan"}),
                ("POST", "/api/tunnel/start", {}),
                ("POST", "/api/shutdown", {}),
                ("GET", "/api/share/status", None),
                ("GET", "/api/cache/stats", None),
            ]
            for method, endpoint, body in forbidden_calls:
                st_forb, resp_forb, _ = self._req(method, endpoint, body=body, headers=guest_headers)
                self.assertEqual(st_forb, 403, f"访客调用 {method} {endpoint} 必须返回 403，实际 {st_forb}")
                if isinstance(resp_forb, dict):
                    self.assertEqual(resp_forb.get("error_code"), "PERMISSION_DENIED")

        # 6) 管理员关闭访客下载权限 -> 访客下载被 403 拦截
        st_cfg, _, _ = self._req("POST", "/api/share/lan/config", {"allow_download": False})
        self.assertEqual(st_cfg, 200)
        with mock.patch.object(share_auth, "is_loopback_ip", return_value=False):
            st_dl_off, _, _ = self._req("GET", f"/api/download/{tid}?format=flac", headers=guest_headers)
            self.assertEqual(st_dl_off, 403)
        self._req("POST", "/api/share/lan/config", {"allow_download": True})

        # 7) 管理员刷新口令 -> 旧 Cookie 和旧二维码立刻失效
        st_rot, rot_data, _ = self._req("POST", "/api/share/lan/config", {"action": "rotate_lan"})
        self.assertEqual(st_rot, 200)
        self.assertNotEqual(rot_data["lan_token"], lan_token)
        with mock.patch.object(share_auth, "is_loopback_ip", return_value=False):
            st_old_cookie, _, _ = self._req("GET", "/api/library", headers=guest_headers)
            self.assertEqual(st_old_cookie, 403)
            st_old_tok, _, _ = self._req("GET", f"/?share={lan_token}")
            self.assertEqual(st_old_tok, 403)

        # 8) 管理员主动撤销局域网分享 -> 新旧口令全部失效
        st_rev, rev_data, _ = self._req("POST", "/api/share/lan/config", {"action": "revoke_lan"})
        self.assertEqual(st_rev, 200)
        self.assertFalse(rev_data["lan_enabled"])
        with mock.patch.object(share_auth, "is_loopback_ip", return_value=False):
            st_after_rev, _, _ = self._req("GET", f"/?share={rot_data['lan_token']}")
            self.assertEqual(st_after_rev, 403)

        # 重新开启以供后续检查
        self._req("POST", "/api/share/lan/config", {"lan_enabled": True})

        # 9) 跨网代理请求（带 CF-Connecting-IP）不可用 lan_token，且仅允许运行中的 wan_token 只读
        class _FakeProc:
            def poll(self):
                return None

            def terminate(self):
                pass

            def wait(self, timeout=None):
                pass

        with share_auth._SHARE_LOCK:
            share_auth._SHARE_STATE["tunnel_proc"] = _FakeProc()
            share_auth._SHARE_STATE["public_url"] = "https://demo.trycloudflare.com"
            share_auth._SHARE_STATE["wan_token"] = "wantok123456"
            share_auth._SHARE_STATE["wan_expires_at"] = 0.0
        try:
            st_wan_bad, _, _ = self._req("GET", "/api/library", headers={"CF-Connecting-IP": "1.2.3.4"})
            self.assertEqual(st_wan_bad, 403)
            st_wan_join, _, wan_hdrs = self._req("GET", "/?share=wantok123456", headers={"CF-Connecting-IP": "1.2.3.4"})
            self.assertEqual(st_wan_join, 302)
            wan_cookie = (wan_hdrs.get("Set-Cookie") or wan_hdrs.get("set-cookie") or "").split(";", 1)[0]
            st_wan_lib, _, _ = self._req("GET", "/api/library", headers={"CF-Connecting-IP": "1.2.3.4", "Cookie": wan_cookie})
            self.assertEqual(st_wan_lib, 200)
            st_wan_del, _, _ = self._req(
                "POST",
                "/api/tracks/delete/batch",
                {"track_ids": [tid]},
                headers={"CF-Connecting-IP": "1.2.3.4", "Cookie": wan_cookie},
            )
            self.assertEqual(st_wan_del, 403)
        finally:
            with share_auth._SHARE_LOCK:
                share_auth._SHARE_STATE["tunnel_proc"] = None
                share_auth._SHARE_STATE["public_url"] = ""
                share_auth._SHARE_STATE["wan_token"] = ""

    def test_08_cache_clear_preserves_custom_assets(self):
        """清理转码/封面/歌词缓存不得破坏原始音频与用户自定义封面/歌词。"""
        ud = storage.load_user_data()
        ud.setdefault("custom_lyrics", {})["sample_id"] = "[00:01.00] User custom lyrics"
        storage.save_user_data(ud)

        trans_file = storage.CACHE_DIR / "transcode" / "dummy.mp3"
        trans_file.parent.mkdir(parents=True, exist_ok=True)
        trans_file.write_bytes(b"FAKE_TRANSCODE_CACHE")

        st, res, _ = self._req("POST", "/api/cache/clear", {"scopes": ["transcode", "cover", "lyrics"]})
        self.assertEqual(st, 200)
        self.assertTrue(res["ok"])
        self.assertFalse(trans_file.exists())

        ud_after = storage.load_user_data()
        self.assertEqual(ud_after["custom_lyrics"].get("sample_id"), "[00:01.00] User custom lyrics")
        self.assertTrue((self.lib_dir / "cover.jpg").exists())

    def test_09_locked_file_delete_error_and_real_recycle_probe(self):
        """验证文件占用异常返回失败且保留记录，以及真实回收站接口可用。"""
        locked_path = self.lib_dir / "ArtistLock - Locked Track.wav"
        _make_wav(locked_path, 400.0)
        _, lib, _ = self._req("GET", "/api/library?force=1")
        locked_t = next(t for t in lib["tracks"] if "Locked Track" in t["title"])
        if os.name == "nt":
            # 在 Windows 下模拟真实文件占用异常（打开文件独占或模拟 WinError 32）
            with mock.patch.object(
                library_ops,
                "move_to_recycle_bin",
                return_value=(False, "FILE_IN_USE", "文件正在被占用"),
            ):
                st, res, _ = self._req("POST", "/api/tracks/delete/batch", {"track_ids": [locked_t["id"]], "mode": "recycle"})
            self.assertEqual(st, 409)
            self.assertEqual(res["failed_count"], 1)
            self.assertEqual(res["failed"][0]["error_code"], "FILE_IN_USE")
            self.assertTrue(locked_path.exists())

            # 真实调用 Windows 系统回收站移动该临时测试文件
            ok_real, code_real, _ = library_ops.move_to_recycle_bin(locked_path)
            self.assertTrue(ok_real, f"Windows 回收站移入失败: {code_real}")
            self.assertFalse(locked_path.exists())

    def test_10_extract_auto_playlist_and_error_reporting(self):
        """验证获取成功后自动加入「最近获取」歌单，失败时准确返回错误原因不卡死。"""
        import time as _t

        new_wav = self.lib_dir / "ArtistNew - Fresh Extract.wav"

        def _mock_ok(model, raw_text, log_fn=None, skip_transcribe=True, return_details=True, all_pages=False, override_meta=None):
            _make_wav(new_wav, 520.0)
            return [{"ok": True, "audio_path": str(new_wav)}]

        with mock.patch.object(extractor, "process_url", side_effect=_mock_ok):
            st, res, _ = self._req("POST", "/api/extract", {"text": "https://example.com/ok"})
            self.assertEqual(st, 202)
            tid = res["task"]["id"]
            task = None
            for _ in range(30):
                _, task, _ = self._req("GET", f"/api/tasks/{tid}")
                if task["status"] != "running":
                    break
                _t.sleep(0.05)
            self.assertEqual(task["status"], "done")
            self.assertEqual(task["playlist_name"], "最近获取")
            self.assertTrue(len(task["added_track_ids"]) >= 1)

            _, lib, _ = self._req("GET", "/api/library?force=1")
            pl = next((p for p in lib["playlists"] if p["name"] == "最近获取"), None)
            self.assertIsNotNone(pl)
            self.assertIn(task["added_track_ids"][0], pl["track_ids"])

        def _mock_fail(model, raw_text, **kwargs):
            return [{"ok": False, "error": "模拟音源不可用"}]

        with mock.patch.object(extractor, "process_url", side_effect=_mock_fail):
            st2, res2, _ = self._req("POST", "/api/extract", {"text": "https://example.com/fail"})
            self.assertEqual(st2, 202)
            tid2 = res2["task"]["id"]
            task2 = None
            for _ in range(30):
                _, task2, _ = self._req("GET", f"/api/tasks/{tid2}")
                if task2["status"] != "running":
                    break
                _t.sleep(0.05)
            self.assertEqual(task2["status"], "error")
            self.assertIn("模拟音源不可用", task2["error"])

    def test_11_candidate_title_parsing_and_lyric_search_accuracy(self):
        """验证歌词搜歌不再张冠李戴，按所选候选精准解析歌名与歌手。"""
        cases = [
            ("【Hi-Res无损】《辞九门回忆-邓寓君(等什么君)》| “百听不厌的古风...", "浮笙音乐馆", "辞九门回忆", "邓寓君(等什么君)"),
            ("【无损音质】等什么君(邓寓君)《辞九门回忆》4K画质 「戏子多秋 可怜一处...", "索性自挂东南枝", "辞九门回忆", "等什么君(邓寓君)"),
            ("辞九门回忆 - 邓寓君【真·Hi-Res无损音质】", "道不出当时年少", "辞九门回忆", "邓寓君"),
            ("王唯旖《舍得（《双世宠妃》片尾曲）》百万豪装录音棚大声听", "JLRS-LeoFM", "舍得", "王唯旖"),
        ]
        for raw_t, up, exp_t, exp_a in cases:
            got_t, got_a = extractor.parse_candidate_title(raw_t, up)
            self.assertEqual(got_t, exp_t, f"解析歌名不符: {raw_t} -> {got_t}")
            self.assertEqual(got_a, exp_a, f"解析歌手不符: {raw_t} -> {got_a}")

        # 模拟搜歌词“戏子多秋”：候选共识为《辞九门回忆》，提取时必须按所选候选传入《辞九门回忆》而非搜索词
        fake_cands = [
            {"title": "【Hi-Res无损】《辞九门回忆-邓寓君(等什么君)》| 古风", "uploader": "浮笙音乐馆", "url": "https://b23.tv/1"},
            {"title": "辞九门回忆 - 邓寓君【真·Hi-Res无损音质】", "uploader": "道不出当时年少", "url": "https://b23.tv/2"},
        ]
        with mock.patch.object(extractor, "search_public_sources", return_value=fake_cands), \
             mock.patch.object(extractor, "lookup_itunes_track_meta", side_effect=lambda t, a="", strict=True: {"title": "辞九门回忆", "artist": "邓寓君(等什么君)", "cover_url": "https://example.com/cijm.jpg"} if "辞九门回忆" in t else None):
            resolved = srv._smart_resolve_query("戏子多秋", source="bilibili")
            self.assertEqual(resolved["meta"]["title"], "辞九门回忆")
            self.assertEqual(resolved["meta"]["artist"], "邓寓君(等什么君)")
            self.assertEqual(resolved["candidates"][0]["parsed_title"], "辞九门回忆")

            captured_ov = {}

            def _capture_extract(model, raw_text, override_meta=None, **kwargs):
                captured_ov.update(override_meta or {})
                return [{"ok": False, "error": "dry_run"}]

            import time as _t
            with mock.patch.object(extractor, "process_url", side_effect=_capture_extract):
                st, res, _ = self._req(
                    "POST",
                    "/api/extract",
                    {
                        "text": "https://b23.tv/1",
                        "candidate_title": fake_cands[0]["title"],
                        "candidate_uploader": fake_cands[0]["uploader"],
                    },
                )
                self.assertEqual(st, 202)
                tid = res["task"]["id"]
                for _ in range(30):
                    _, tk, _ = self._req("GET", f"/api/tasks/{tid}")
                    if tk["status"] != "running":
                        break
                    _t.sleep(0.05)
            self.assertEqual(captured_ov.get("title"), "辞九门回忆")
            self.assertEqual(captured_ov.get("artist"), "邓寓君(等什么君)")
            self.assertEqual(captured_ov.get("cover_url"), "https://example.com/cijm.jpg")

    def test_12_cover_landscape_detection_and_official_cover_api(self):
        """验证版本后缀剥离、16:9 横屏截图识别、歌词金句提取与多源官方封面搜索接口。"""
        from PIL import Image
        from core import media

        ct, ca = extractor.strip_version_tags("青衣(DJ阿泽版)", "草帽酱、DJ 阿泽")
        self.assertEqual(ct, "青衣")
        self.assertEqual(ca, "草帽酱")

        ct2, _ = extractor.strip_version_tags("《崩坏：星穹铁道》EP：「拂晓」", "崩坏星穹铁道")
        self.assertEqual(ct2, "拂晓")

        # 繁简归一化 + 歌手/IP 强一致性：米哈游《拂晓》必须匹配 HOYO-MiX《拂曉》并拒收无关歌手 王忆灵《枯萎颂》
        aliases = extractor._expand_artist_aliases("《崩坏：星穹铁道》EP：「拂晓」", "崩坏星穹铁道")
        self.assertIn("HOYO-MiX", aliases)
        sc_right = extractor._score_official_match(
            "拂晓", "崩坏星穹铁道", "拂曉", "HOYO-MiX & NIDA", cand_album="崩壞:星穹鐵道 - 洞穴寓言(中篇)", artist_aliases=aliases
        )
        sc_wrong = extractor._score_official_match(
            "拂晓", "崩坏星穹铁道", "拂晓", "王忆灵", cand_album="枯萎颂", artist_aliases=aliases
        )
        self.assertGreaterEqual(sc_right, 130.0)
        self.assertEqual(sc_wrong, 0.0)

        land_img = _TEST_TMP_ROOT / "test_16x9.jpg"
        sq_img = _TEST_TMP_ROOT / "test_1x1.jpg"
        Image.new("RGB", (640, 360), (40, 80, 120)).save(land_img, format="JPEG")
        Image.new("RGB", (600, 600), (40, 80, 120)).save(sq_img, format="JPEG")
        self.assertTrue(media.is_landscape_image(land_img))
        self.assertFalse(media.is_landscape_image(sq_img))

        lrc_sample = "[00:01.00] 作词：张三\n[00:03.00] 作曲：李四\n[00:10.50] 戏子多秋 可怜一处情深旧\n"
        self.assertEqual(media.extract_lyric_snippet(lrc_sample), "戏子多秋 可怜一处情深旧")

        fake_hits = [{"title": "辞九门回忆", "artist": "邓寓君", "album": "辞九门回忆", "cover_url": "https://example.com/1.jpg", "source": "Apple Music", "score": 130.0}]
        with mock.patch.object(extractor, "search_official_covers", return_value=fake_hits):
            st, res, _ = self._req("POST", "/api/covers/search", {"title": "辞九门回忆", "artist": "邓寓君"})
            self.assertEqual(st, 200)
            self.assertTrue(res["ok"])
            self.assertEqual(len(res["covers"]), 1)
            self.assertEqual(res["covers"][0]["source"], "Apple Music")


if __name__ == "__main__":
    unittest.main(verbosity=2)
