"""LiquidMusic v3.0.2 使用体验优化专项测试（完全隔离临时目录，绝不触碰用户真实音乐库）。"""

from __future__ import annotations

import hashlib
import http.client
import http.server
import io
import json
import math
import os
import shutil
import struct
import sys
import tempfile
import threading
import time
import unittest
import wave
from pathlib import Path

from PIL import Image

_TEST_TMP_ROOT = Path(tempfile.mkdtemp(prefix="lm_v302_test_"))
os.environ["LIQUIDMUSIC_DATA"] = str(_TEST_TMP_ROOT / "music")
os.environ["LIQUIDMUSIC_CACHE"] = str(_TEST_TMP_ROOT / "cache")
os.environ["LIQUIDMUSIC_CONFIG"] = str(_TEST_TMP_ROOT / "config")
os.environ["LIQUIDMUSIC_LOGS"] = str(_TEST_TMP_ROOT / "logs")

_CORE_PARENT = Path(__file__).resolve().parents[1]
if str(_CORE_PARENT) not in sys.path:
    sys.path.insert(0, str(_CORE_PARENT))

from core import __version__ as APP_VERSION
from core import art_cover, preview_stream, server as srv, share_auth, storage


def _make_wav(path: Path, freq: float = 440.0, seconds: float = 1.5) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    rate = 22050
    n_frames = int(rate * seconds)
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(rate)
        buf = bytearray()
        for i in range(n_frames):
            buf += struct.pack("<h", int(11000 * math.sin(2 * math.pi * freq * i / rate)))
        wf.writeframes(bytes(buf))


class _MockRangeAudioHandler(http.server.BaseHTTPRequestHandler):
    payload: bytes = b""

    def log_message(self, format, *args):
        return

    def do_GET(self):
        rng = self.headers.get("Range")
        data = self.payload
        if rng and rng.startswith("bytes="):
            start_s, end_s = rng[6:].split("-", 1)
            start = int(start_s) if start_s else 0
            end = int(end_s) if end_s else len(data) - 1
            end = min(end, len(data) - 1)
            chunk = data[start : end + 1]
            self.send_response(206)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Range", f"bytes {start}-{end}/{len(data)}")
            self.send_header("Content-Length", str(len(chunk)))
            self.end_headers()
            self.wfile.write(chunk)
        else:
            self.send_response(200)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)


class LiquidMusicV302Tests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.lib_dir = Path(os.environ["LIQUIDMUSIC_DATA"])
        cls.lib_dir.mkdir(parents=True, exist_ok=True)

        # 1) 本地真无损 WAV（无封面 -> 走个性化液态艺术封面）
        _make_wav(cls.lib_dir / "LocalStudio" / "陈奕迅 - 富士山下.wav", 440.0)
        # 2) 视频平台来源转封文件（测试真实音质识别，不得虚假标注为原生无损/Hi-Res）
        bili_dir = cls.lib_dir / "01_B站" / "青花瓷_bili"
        _make_wav(bili_dir / "周杰伦 - 青花瓷.wav", 523.25)
        (bili_dir / "source.txt").write_text(
            "标题: 【Hi-Res无损】《青花瓷》- 周杰伦\n"
            "歌手: 音乐搬运工\n"
            "链接: https://www.bilibili.com/video/BV1qhc0001\n",
            encoding="utf-8",
        )
        # 3) 同一正式专辑两首无封面歌曲（验证视觉一致性）
        _make_wav(cls.lib_dir / "NightAlbum" / "ArtistN - Track One.wav", 330.0)
        _make_wav(cls.lib_dir / "NightAlbum" / "ArtistN - Track Two.wav", 392.0)

        storage.init_db()
        share_auth.init_share_state()
        srv.scan_library(force=True)

        cls.httpd = srv.ThreadingHTTPServer(("127.0.0.1", 0), srv.MusicStationHandler)
        cls.port = cls.httpd.server_address[1]
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

        # 启动本地 mock Range 上游音频服务器测试流式代理跳转
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(8000)
            wf.writeframes(b"\x01\x02" * 4000)
        _MockRangeAudioHandler.payload = buf.getvalue()
        cls.mock_audio_srv = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockRangeAudioHandler)
        cls.mock_port = cls.mock_audio_srv.server_address[1]
        threading.Thread(target=cls.mock_audio_srv.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls) -> None:
        for s in (cls.httpd, cls.mock_audio_srv):
            try:
                s.shutdown()
                s.server_close()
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
        resp_hdrs = dict(resp.getheaders())
        conn.close()
        data = None
        if raw:
            try:
                data = json.loads(raw.decode("utf-8"))
            except Exception:
                data = raw
        return resp.status, data, resp_hdrs

    def test_01_version_and_truthful_quality(self):
        self.assertEqual(APP_VERSION, "3.1.0")
        st, info, _ = self._req("GET", "/api/info")
        self.assertEqual(st, 200)
        self.assertEqual(info["version"], "3.1.0")

        _, lib, _ = self._req("GET", "/api/library?force=1")
        bili_t = next(t for t in lib["tracks"] if "青花瓷" in t["title"])
        local_t = next(t for t in lib["tracks"] if "富士山下" in t["title"])
        # 视频平台有损转封文件不得虚假标为原生无损/Hi-Res
        self.assertFalse(bili_t["is_lossless"])
        self.assertFalse(bili_t["is_hires"])
        self.assertIn("转封", bili_t["quality"])
        # 本地真无损文件正常标注 Lossless
        self.assertTrue(local_t["is_lossless"])

        # B站原生 24-bit / 48 kHz Hi-Res FLAC 音轨直出必须如实识别并收录至 Hi-Res 专区
        q_txt, is_ll, is_hr, note = srv._quality_info(
            {"codec_name": "flac", "sample_rate": "48000", "bits_per_raw_sample": "24", "bit_rate": "1819000"},
            ".flac",
            is_lossy_platform_origin=True,
            orig_codec="flac (copy)",
        )
        self.assertTrue(is_ll)
        self.assertTrue(is_hr)
        self.assertIn("Hi-Res", q_txt)
        self.assertIn("原生", note)

        # 显式标为 aac 转封的 24-bit FLAC 仍不得冒充真 Hi-Res
        q_fake, is_ll2, is_hr2, _ = srv._quality_info(
            {"codec_name": "flac", "sample_rate": "48000", "bits_per_raw_sample": "24", "bit_rate": "1819000"},
            ".flac",
            is_lossy_platform_origin=True,
            orig_codec="aac (repack)",
        )
        self.assertFalse(is_ll2)
        self.assertFalse(is_hr2)
        self.assertIn("转封", q_fake)

    def test_02_personalized_art_cover_cache_regen_and_no_file_mutation(self):
        _, lib, _ = self._req("GET", "/api/library")
        t = next(x for x in lib["tracks"] if "富士山下" in x["title"])
        wav_path = self.lib_dir / "LocalStudio" / "陈奕迅 - 富士山下.wav"
        sha_before = hashlib.sha256(wav_path.read_bytes()).hexdigest()

        st, raw1, hdrs = self._req("GET", f"/api/cover/art/{t['id']}")
        self.assertEqual(st, 200)
        self.assertIn("webp", (hdrs.get("Content-Type") or "").lower())
        with Image.open(io.BytesIO(raw1)) as im:
            self.assertEqual(im.size, (768, 768))

        # 重读同一曲目封面必须与第一次完全一致（缓存命中 + 重启一致）
        st2, raw2, _ = self._req("GET", f"/api/cover/art/{t['id']}")
        self.assertEqual(st2, 200)
        self.assertEqual(raw1, raw2)

        # 重新生成配色后应得到新图且不改原音频文件
        st_rg, rg, _ = self._req("POST", f"/api/track/{t['id']}/art-cover", {"action": "regenerate"})
        self.assertEqual(st_rg, 200)
        self.assertEqual(rg["art_seed"], 1)
        st3, raw3, _ = self._req("GET", f"/api/cover/art/{t['id']}?seed=1")
        self.assertEqual(st3, 200)
        self.assertNotEqual(raw1, raw3)
        self.assertEqual(hashlib.sha256(wav_path.read_bytes()).hexdigest(), sha_before)

        # 恢复品牌默认封面标记
        st_rs, rs, _ = self._req("POST", f"/api/track/{t['id']}/art-cover", {"action": "reset_brand"})
        self.assertEqual(st_rs, 200)
        self.assertTrue(rs["art_disabled"])

    def test_03_preview_stream_range_proxy_and_release(self):
        # 注入 mock 上游流验证 Range 206 流式拖动代理与释放，不入正式曲库
        sid = preview_stream._store_session(
            source_url="https://example.com/mock_preview_1",
            stream_url=f"http://127.0.0.1:{self.mock_port}/audio.wav",
            headers={},
            content_type="audio/wav",
            seekable=True,
            duration=12.0,
            title="Mock Preview",
            artist="Mock Artist",
            thumbnail="",
            format_note="WAV",
        )
        st, chunk, hdrs = self._req("GET", f"/api/preview/stream/{sid}", headers={"Range": "bytes=0-1023"})
        self.assertEqual(st, 206)
        self.assertEqual(len(chunk), 1024)
        self.assertIn("bytes 0-1023/", hdrs.get("Content-Range", ""))

        # 释放会话后应返回 404
        st_del, res_del, _ = self._req("DELETE", f"/api/preview/session/{sid}")
        self.assertEqual(st_del, 200)
        self.assertTrue(res_del["ok"])
        st_after, _, _ = self._req("GET", f"/api/preview/stream/{sid}")
        self.assertEqual(st_after, 404)

    def test_04_duplicate_detection_respects_versions(self):
        cands = [
            # 同 BVID -> 判定为已入库且重复
            {"url": "https://www.bilibili.com/video/BV1qhc0001", "title": "《青花瓷》- 周杰伦", "uploader": "音乐馆", "duration": 2},
            # 同歌名但为 Live 现场版 -> 不得误判为重复
            {"url": "https://www.bilibili.com/video/BV1qhcLIVE", "title": "《青花瓷》- 周杰伦 (Live 现场版)", "uploader": "音乐馆", "duration": 2},
        ]
        annotated = srv._annotate_candidates_with_library(cands)
        self.assertTrue(annotated[0]["in_library"])
        self.assertGreaterEqual(len(annotated[0]["duplicate_matches"]), 1)
        self.assertFalse(annotated[1]["in_library"])
        self.assertEqual(annotated[1]["duplicate_matches"], [])
        self.assertIn("Live", annotated[1]["version_tags"])

    def test_05_smart_collections_and_smart_playlists_truthful(self):
        # 搜索历史、试听历史、待收录清单增删清
        self._req("POST", "/api/smart/collections", {"action": "add_search", "query": "青花瓷"})
        self._req("POST", "/api/smart/collections", {"action": "add_watchlist", "item": {"url": "https://example.com/w1", "title": "待收录曲目"}})
        st, col, _ = self._req("GET", "/api/smart/collections")
        self.assertEqual(st, 200)
        self.assertIn("青花瓷", col["search_history"])
        self.assertEqual(len(col["watchlist"]), 1)
        self._req("POST", "/api/smart/collections", {"action": "clear_search"})
        _, col2, _ = self._req("GET", "/api/smart/collections")
        self.assertEqual(col2["search_history"], [])

        # 智能歌单：初始无播放记录时，绝不伪造「最近常听」或「那年今日」
        _, lib1, _ = self._req("GET", "/api/library")
        ids1 = {p["id"] for p in lib1.get("smart_playlists") or []}
        self.assertIn("smart:recent_added", ids1)
        self.assertIn("smart:never_played", ids1)
        self.assertNotIn("smart:recent_frequent", ids1)
        self.assertNotIn("smart:on_this_day", ids1)

        # 真实记录一次播放后，「最近常听」自然出现
        tid = lib1["tracks"][0]["id"]
        self._req("POST", f"/api/play/{tid}", {})
        _, lib2, _ = self._req("GET", "/api/library")
        ids2 = {p["id"] for p in lib2.get("smart_playlists") or []}
        self.assertIn("smart:recent_frequent", ids2)

    def test_06_remote_pairing_optional_and_protected(self):
        # 默认关闭，发送指令返回 403
        st0, _, _ = self._req("POST", "/api/remote/command", {"action": "toggle", "code": "000000"})
        self.assertEqual(st0, 403)

        # 主机开启联动生成 6 位配对码
        st1, cfg, _ = self._req("POST", "/api/remote/config", {"enabled": True})
        self.assertEqual(st1, 200)
        self.assertTrue(cfg["enabled"])
        self.assertEqual(len(cfg["pair_code"]), 6)

        # 主机上报状态 + 发送指令成功
        self._req("POST", "/api/remote/report", {"now_playing": {"title": "测试播放", "paused": False}})
        st2, cmd_res, _ = self._req("POST", "/api/remote/command", {"action": "next", "code": cfg["pair_code"]})
        self.assertEqual(st2, 200)
        self.assertTrue(cmd_res["ok"])

        st3, state, _ = self._req("GET", "/api/remote/state?since=0")
        self.assertEqual(st3, 200)
        self.assertEqual(state["now_playing"]["title"], "测试播放")
        self.assertEqual(state["commands"][-1]["action"], "next")

        # 关闭后彻底清空指令队列
        self._req("POST", "/api/remote/config", {"enabled": False})
        _, st_off, _ = self._req("GET", "/api/remote/state")
        self.assertFalse(st_off["enabled"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
