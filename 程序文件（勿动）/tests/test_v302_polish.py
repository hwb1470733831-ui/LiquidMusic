"""LiquidMusic v3.0.2 精修版全链路自动化测试（隔离临时目录，绝不触碰用户真实音乐库）。"""

from __future__ import annotations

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
import wave
from pathlib import Path
from unittest import mock

_TEST_TMP_ROOT = Path(tempfile.mkdtemp(prefix="lm_v302_polish_"))
os.environ["LIQUIDMUSIC_DATA"] = str(_TEST_TMP_ROOT / "music")

_CORE_PARENT = Path(__file__).resolve().parents[1]
if str(_CORE_PARENT) not in sys.path:
    sys.path.insert(0, str(_CORE_PARENT))

from core import art_cover, media, recognition, server as srv, share_auth, storage


def _make_wav(path: Path, freq: float = 440.0, seconds: float = 2.0, amp: int = 12000) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    rate = 22050
    n_frames = int(rate * seconds)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        buf = bytearray()
        for i in range(n_frames):
            buf += struct.pack("<h", int(amp * math.sin(2 * math.pi * freq * i / rate)))
        wf.writeframes(bytes(buf))


class LiquidMusicV302PolishTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.lib_dir = Path(os.environ["LIQUIDMUSIC_DATA"])
        cls.lib_dir.mkdir(parents=True, exist_ok=True)

        # 1) 响度较高的常规录音室曲目
        _make_wav(cls.lib_dir / "AlbumA" / "周杰伦 - 晴天.wav", freq=440.0, seconds=2.2, amp=22000)
        # 2) 响度较低的 Live 衍生版曲目
        _make_wav(cls.lib_dir / "AlbumA" / "周杰伦 - 晴天 (Live 现场版).wav", freq=330.0, seconds=2.2, amp=4000)
        # 3) 纯音乐伴奏曲目
        _make_wav(cls.lib_dir / "AlbumB" / "坂本龙一 - Merry Christmas Mr Lawrence (伴奏).wav", freq=261.63, seconds=2.0, amp=10000)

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
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=20)
        hdrs = dict(headers or {})
        payload = None
        if body is not None:
            payload = json.dumps(body).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
        conn.request(method, path, body=payload, headers=hdrs)
        resp = conn.getresponse()
        raw = resp.read()
        resp_hdrs = dict(resp.getheaders())
        conn.close()
        data = None
        if raw:
            try:
                data = json.loads(raw.decode("utf-8"))
            except Exception:
                data = raw
        return resp.status, data, resp_hdrs

    def test_01_lyrics_multi_version_scoring_and_plain_fallback(self):
        mock_items = [
            {
                "trackName": "晴天",
                "artistName": "周杰伦",
                "albumName": "叶惠美",
                "duration": 269.0,
                "syncedLyrics": "[00:05.00] 故事的小黄花\n[00:10.00] 从出生那年就飘着\n[00:15.00] 童年的荡秋千\n[00:20.00] 随记忆一直晃到现在",
                "plainLyrics": "故事的小黄花\n从出生那年就飘着\n童年的荡秋千\n随记忆一直晃到现在",
            }
        ]
        with mock.patch("core.extractor._http_get_bytes", return_value=json.dumps(mock_items).encode("utf-8")):
            # 1) 录音室版应匹配到同步歌词
            cands_orig, net_ok = media.search_lrclib_candidates("晴天", "周杰伦", duration=269.0)
            self.assertTrue(net_ok)
            self.assertGreaterEqual(len(cands_orig), 1)
            self.assertEqual(cands_orig[0]["sync_mode"], "synced")

            # 2) Live 现场版时长不同且版本不同：不硬排除，降级为 plain 普通歌词而不伪造同步时间轴
            cands_live, net_ok2 = media.search_lrclib_candidates(
                "晴天 (Live 现场版)", "周杰伦", duration=310.0, version_tags=["Live"]
            )
            self.assertTrue(net_ok2)
            self.assertGreaterEqual(len(cands_live), 1)
            self.assertEqual(cands_live[0]["sync_mode"], "plain")
            self.assertEqual(cands_live[0]["synced_lyrics"], "")
            self.assertIn("故事的小黄花", cands_live[0]["plain_lyrics"])

    def test_02_lyrics_network_failure_does_not_cache_miss_and_keeps_existing(self):
        _, lib, _ = self._req("GET", "/api/library")
        tr = next(t for t in lib["tracks"] if "晴天" in t["title"] and "Live" not in t["title"])
        tid = tr["id"]

        # 先应用一段同步歌词
        sample_lrc = "[00:01.00] 第一句\n[00:02.00] 第二句\n[00:03.00] 第三句\n[00:04.00] 第四句"
        st, applied, _ = self._req("POST", f"/api/lyrics/{tid}/apply", {"synced_lyrics": sample_lrc})
        self.assertEqual(st, 200)
        self.assertEqual(applied["sync_mode"], "synced")
        self.assertEqual(len(applied["timeline"]), 4)

        # 保存偏移与语速比例
        st_cal, _, _ = self._req("POST", f"/api/lyrics/{tid}", {"offset": 0.5, "rate": 1.04})
        self.assertEqual(st_cal, 200)
        st_get, lrc_after, _ = self._req("GET", f"/api/lyrics/{tid}")
        self.assertEqual(st_get, 200)
        self.assertAlmostEqual(lrc_after["offset"], 0.5, places=2)
        self.assertAlmostEqual(lrc_after["rate"], 1.04, places=2)

        # 模拟断网强刷：既不得写入 .miss，也不得清空已有歌词
        with mock.patch("core.extractor._http_get_bytes", side_effect=OSError("network down")):
            st_ref, ref_data, _ = self._req("GET", f"/api/lyrics/{tid}?refresh=1")
            self.assertEqual(st_ref, 200)
            self.assertEqual(len(ref_data["timeline"]), 4)
            miss_file = media.CACHE_DIR / "lyrics" / f"{tid}.miss"
            self.assertFalse(miss_file.exists())

    def test_03_lyrics_timeline_speed_scaling(self):
        lrc = "[00:10.00] Line A\n[00:20.00] Line B"
        scaled = media._scale_lrc_timeline(lrc, 1.10)
        self.assertIn("[00:11.00]", scaled)
        self.assertIn("[00:22.00]", scaled)
        # 超出安全区间不胡乱缩放
        self.assertEqual(media._scale_lrc_timeline(lrc, 1.80), lrc)

    def test_04_real_waveform_and_lufs_loudness_apis(self):
        _, lib, _ = self._req("GET", "/api/library")
        loud_t = next(t for t in lib["tracks"] if "晴天" in t["title"] and "Live" not in t["title"])
        quiet_t = next(t for t in lib["tracks"] if "Live" in t["title"])

        st_wf, wf, _ = self._req("GET", f"/api/waveform/{loud_t['id']}")
        self.assertEqual(st_wf, 200)
        self.assertTrue(wf["ok"])
        self.assertEqual(len(wf["peaks"]), 120)
        self.assertTrue(all(0.08 <= p <= 1.0 for p in wf["peaks"]))

        st_ld1, ld1, _ = self._req("GET", f"/api/loudness/{loud_t['id']}")
        st_ld2, ld2, _ = self._req("GET", f"/api/loudness/{quiet_t['id']}")
        self.assertEqual(st_ld1, 200)
        self.assertEqual(st_ld2, 200)
        self.assertTrue(ld1["ok"])
        self.assertTrue(ld2["ok"])
        # 轻声曲目应获得比高响度曲目更高的无损线性补偿增益
        self.assertGreater(ld2["gain_linear"], ld1["gain_linear"])

    def test_05_artist_dedupe_and_art_cover_word_wrap(self):
        from PIL import Image, ImageDraw, ImageFont

        self.assertEqual(recognition._dedupe_artist_name("周杰伦 Jay Chou 周杰伦"), "周杰伦 Jay Chou")
        self.assertEqual(recognition._dedupe_artist_name("周杰伦 周杰伦"), "周杰伦")
        self.assertEqual(recognition._dedupe_artist_name("陈奕迅 / 陈奕迅"), "陈奕迅")
        self.assertEqual(recognition._dedupe_artist_name("陈奕迅 (陈奕迅)"), "陈奕迅")
        self.assertGreaterEqual(len(art_cover._PALETTES), 16)
        im = Image.new("RGB", (400, 200))
        draw = ImageDraw.Draw(im)
        font = ImageFont.load_default()
        lines = art_cover._wrap_title(draw, "Bohemian Rhapsody Remastered", font, max_w=110, max_lines=3)
        joined = " ".join(lines)
        self.assertIn("Bohemian", joined)
        self.assertIn("Rhapsody", joined)

    def test_06_new_static_assets_and_guest_allowlist(self):
        for asset in ("/voice_assistant.js", "/visualizer.js", "/playback_pro.js", "/motion.js"):
            st, body, _ = self._req("GET", asset)
            self.assertEqual(st, 200, f"Asset {asset} failed")
            self.assertGreater(len(body), 500)
        self.assertIn("/voice_assistant.js", share_auth.GUEST_STATIC_EXACT)
        self.assertIn("/visualizer.js", share_auth.GUEST_STATIC_EXACT)
        self.assertIn("/api/waveform/", share_auth.GUEST_API_GET_PREFIXES)
        self.assertIn("/api/loudness/", share_auth.GUEST_API_GET_PREFIXES)

    def test_07_frontend_contracts_verified(self):
        web_ui = _CORE_PARENT / "web_ui"
        app_js = (web_ui / "app.js").read_text(encoding="utf-8")
        pro_js = (web_ui / "playback_pro.js").read_text(encoding="utf-8")
        voice_js = (web_ui / "voice_assistant.js").read_text(encoding="utf-8")
        vis_js = (web_ui / "visualizer.js").read_text(encoding="utf-8")

        # 歌词偏移方向修复验证
        self.assertIn("(audio.currentTime || 0) - state.lyricsOffset", app_js)
        self.assertIn("Number(line.dataset.start) * rate + state.lyricsOffset", app_js)
        # 淡入淡出静音保护 & 移除 300 首截断验证
        self.assertIn("if (baseVol <= 0.001)", pro_js)
        self.assertNotIn(".slice(0, 300)", pro_js)
        self.assertNotIn("createDynamicsCompressor", pro_js)
        # 语音助手安全护栏验证
        self.assertIn("refused_destructive", voice_js)
        # 实时律动四档模式验证
        self.assertIn("'quiet', 'soft', 'adaptive', 'immersive'", vis_js)


if __name__ == "__main__":
    unittest.main(verbosity=2)
