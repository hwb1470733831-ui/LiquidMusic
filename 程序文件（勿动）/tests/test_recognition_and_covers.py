"""LiquidMusic 歌曲识别、5级封面优先级、歌词校验与一键整理专项单元测试（完全隔离临时目录）。"""

from __future__ import annotations

import base64
import hashlib
import http.client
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

_TEST_TMP_ROOT = Path(tempfile.mkdtemp(prefix="lm_rec_test_"))
os.environ["LIQUIDMUSIC_DATA"] = str(_TEST_TMP_ROOT / "music")
os.environ["LIQUIDMUSIC_CACHE"] = str(_TEST_TMP_ROOT / "cache")
os.environ["LIQUIDMUSIC_CONFIG"] = str(_TEST_TMP_ROOT / "config")
os.environ["LIQUIDMUSIC_LOGS"] = str(_TEST_TMP_ROOT / "logs")

_CORE_PARENT = Path(__file__).resolve().parents[1]
if str(_CORE_PARENT) not in sys.path:
    sys.path.insert(0, str(_CORE_PARENT))

from core import media, organizer, recognition, server as srv, share_auth, storage


def _make_wav(path: Path, freq: float = 440.0, seconds: float = 1.2) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    rate = 22050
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


def _make_jpg(path: Path, size: tuple[int, int], color: tuple[int, int, int]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    im = Image.new("RGB", size, color)
    im.save(path, format="JPEG", quality=88)


class RecognitionAndCoverTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.lib_dir = Path(os.environ["LIQUIDMUSIC_DATA"])
        cls.lib_dir.mkdir(parents=True, exist_ok=True)

        # 1) 带 16:9 视频缩略图与脏标题/频道上传者的目录
        dir_dirty = cls.lib_dir / "01_B站" / "青衣 () - 草帽酱 (DJ阿泽版)"
        _make_wav(dir_dirty / "青衣 () - 草帽酱 (DJ阿泽版).wav", 440.0)
        _make_jpg(dir_dirty / "cover.jpg", (1280, 720), (20, 40, 80))
        (dir_dirty / "source.txt").write_text(
            "title: 青衣 () - 草帽酱 (DJ阿泽版) 【Hi-Res无损】\n"
            "artist: 沫雲音樂\n"
            "url: https://www.bilibili.com/video/BV1test0001\n",
            encoding="utf-8",
        )

        # 2) 游戏 EP 曲目
        dir_ep = cls.lib_dir / "01_B站" / "崩坏星穹铁道_拂晓"
        _make_wav(dir_ep / "《崩坏：星穹铁道》EP：「拂晓」.wav", 523.25)
        (dir_ep / "source.txt").write_text(
            "title: 《崩坏：星穹铁道》EP：「拂晓」\n"
            "artist: 崩坏星穹铁道\n"
            "url: https://www.bilibili.com/video/BV1test0002\n",
            encoding="utf-8",
        )

        # 3) 干净标准 1:1 本地专辑封面曲目 + 本地同名 LRC
        dir_clean = cls.lib_dir / "CleanAlbum"
        _make_wav(dir_clean / "David Kushner - Daylight.wav", 659.25)
        _make_jpg(dir_clean / "cover.jpg", (600, 600), (45, 90, 60))
        (dir_clean / "David Kushner - Daylight.lrc").write_text(
            "[00:00.20] Telling myself I won't go there\n[00:01.00] Oh but I know that I won't care\n",
            encoding="utf-8",
        )

        # 4) 现场翻唱曲目（不得套用未经验证原版时间轴）
        dir_live = cls.lib_dir / "LiveTrack"
        _make_wav(dir_live / "陈奕迅 - 富士山下 (Live 现场版).wav", 392.0)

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
        conn.close()
        data = None
        if raw:
            try:
                data = json.loads(raw.decode("utf-8"))
            except Exception:
                data = raw
        return resp.status, data

    def test_01_title_artist_cleaning_and_version_preservation(self):
        # 空括号、频道上传者、画质标签清理 + 保留有效版本信息
        p1 = recognition.parse_and_clean_track_info(
            raw_title="青衣 () - 草帽酱 (DJ阿泽版) 【Hi-Res无损】",
            raw_artist="沫雲音樂",
            source_url="https://www.bilibili.com/video/BV1xxx",
        )
        self.assertEqual(p1["canonical_title"], "青衣")
        self.assertEqual(p1["canonical_artist"], "草帽酱")
        self.assertNotEqual(p1["canonical_artist"], "沫雲音樂")
        self.assertTrue(p1["is_variant"])
        self.assertIn("DJ", p1["version_tags"])
        self.assertNotIn("()", p1["display_title"])

        # 游戏 EP 解析 + 官方音乐组识别
        p2 = recognition.parse_and_clean_track_info(
            raw_title="《崩坏：星穹铁道》EP：「拂晓」",
            raw_artist="崩坏星穹铁道",
            source_url="https://www.bilibili.com/video/BV2xxx",
        )
        self.assertEqual(p2["canonical_title"], "拂晓")
        self.assertEqual(p2["canonical_artist"], "HOYO-MiX")

        # 频道名不被当作歌手
        p3 = recognition.parse_and_clean_track_info(
            raw_title="【翻唱】起风了 (Cover) 4K纯享版",
            raw_artist="宝藏音乐俱乐部",
            source_url="https://www.bilibili.com/video/BV3xxx",
        )
        self.assertEqual(p3["canonical_artist"], "")
        self.assertTrue(p3["is_variant"])
        self.assertIn("Cover", p3["version_tags"])

    def test_02_video_thumbnail_rejected_and_brand_covers_exist(self):
        # 三张原创默认封面 WebP 存在且为 1024x1024
        covers_dir = _CORE_PARENT / "web_ui" / "covers"
        for name in ("eclipse.webp", "daybreak.webp", "liquid.webp"):
            p = covers_dir / name
            self.assertTrue(p.exists(), f"缺少默认封面 {name}")
            with Image.open(p) as im:
                self.assertEqual(im.size, (1024, 1024))

        # 验证 16:9 视频缩略图被屏蔽，不作为正式封面
        st, lib = self._req("GET", "/api/library?force=1")
        self.assertEqual(st, 200)
        qingyi = next(t for t in lib["tracks"] if "青衣" in t["title"])
        self.assertFalse(qingyi["has_cover"], "16:9 视频缩略图禁止自动充当正式专辑封面")
        self.assertEqual(qingyi["cover_source"], "video_thumbnail")

        # 验证干净的 1:1 本地封面正常被识别为 local_verified
        daylight = next(t for t in lib["tracks"] if "Daylight" in t["title"])
        self.assertTrue(daylight["has_cover"])
        self.assertEqual(daylight["cover_source"], "local_verified")

    def test_03_custom_default_cover_upload_and_serve(self):
        buf = io.BytesIO()
        Image.new("RGB", (800, 600), (30, 120, 210)).save(buf, format="PNG")
        b64 = "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
        st, res = self._req("POST", "/api/covers/default/custom", {"image_base64": b64})
        self.assertEqual(st, 200)
        self.assertTrue(res["ok"])

        st2, raw = self._req("GET", "/api/covers/default/custom")
        self.assertEqual(st2, 200)
        with Image.open(io.BytesIO(raw)) as im:
            self.assertEqual(im.size, (1024, 1024))

    def test_04_lyrics_priority_and_variant_protection(self):
        _, lib = self._req("GET", "/api/library")
        daylight = next(t for t in lib["tracks"] if "Daylight" in t["title"])
        st, lyr = self._req("GET", f"/api/lyrics/{daylight['id']}")
        self.assertEqual(st, 200)
        self.assertEqual(lyr["source"], "lrc")
        self.assertEqual(lyr["lyrics_status"], "verified")
        self.assertGreaterEqual(len(lyr["timeline"]), 2)

        # 现场版不得盲套未经时长校验的同步时间轴（可无歌词或优雅降级为普通文本歌词）
        live_t = next(t for t in lib["tracks"] if "富士山下" in t["title"])
        st2, lyr2 = self._req("GET", f"/api/lyrics/{live_t['id']}")
        self.assertEqual(st2, 200)
        self.assertIn(lyr2["sync_mode"], ("none", "plain"))
        self.assertEqual(lyr2["timeline"], [])

    def test_05_organizer_scan_apply_preserves_original_file_and_undo(self):
        _, lib = self._req("GET", "/api/library?force=1")
        qingyi = next(t for t in lib["tracks"] if "青衣" in t["title"])
        wav_path = self.lib_dir / "01_B站" / "青衣 () - 草帽酱 (DJ阿泽版)" / "青衣 () - 草帽酱 (DJ阿泽版).wav"
        sha_before = hashlib.sha256(wav_path.read_bytes()).hexdigest()

        # 离线快速扫描验证完整流程
        st, scan_res = self._req("POST", "/api/organizer/scan", {"enable_network": False})
        self.assertEqual(st, 202)
        job_id = scan_res["job"]["id"]

        job = None
        for _ in range(40):
            _, st_res = self._req("GET", f"/api/organizer/status/{job_id}")
            job = st_res["job"]
            if job["status"] == "done":
                break
            time.sleep(0.05)
        self.assertIsNotNone(job)
        self.assertEqual(job["status"], "done")
        self.assertGreaterEqual(job["stats"]["video_thumbnail_cover"], 1)

        # 应用修改（默认 write_to_files=False，只改数据库与缓存，绝不动原始音频文件）
        st_app, app_res = self._req(
            "POST",
            "/api/organizer/apply",
            {
                "entries": [
                    {
                        "track_id": qingyi["id"],
                        "title": "青衣 (DJ)",
                        "artist": "草帽酱",
                        "album": "",
                        "cover_source": "brand_default",
                        "version_tag": "DJ",
                        "is_variant": True,
                    }
                ],
                "write_to_files": False,
            },
        )
        self.assertEqual(st_app, 200)
        self.assertEqual(app_res["applied"], 1)
        self.assertEqual(app_res["written_files"], 0)
        self.assertEqual(hashlib.sha256(wav_path.read_bytes()).hexdigest(), sha_before, "未授权时禁止改动原始音频文件")

        # 验证数据库已生效
        _, lib_after = self._req("GET", "/api/library?force=1")
        q_after = next(t for t in lib_after["tracks"] if t["id"] == qingyi["id"])
        self.assertEqual(q_after["artist"], "草帽酱")

        # 验证一键撤销恢复
        st_undo, undo_res = self._req("POST", "/api/organizer/undo", {})
        self.assertEqual(st_undo, 200)
        self.assertTrue(undo_res["ok"])
        self.assertGreaterEqual(undo_res["restored"], 1)

    def test_06_user_locked_metadata_never_overwritten(self):
        _, lib = self._req("GET", "/api/library")
        ep = next(t for t in lib["tracks"] if "拂晓" in t["title"])
        # 用户手动编辑并锁定
        st_ed, ed_res = self._req(
            "POST",
            f"/api/track/{ep['id']}/edit",
            {"title": "拂晓 (我的珍藏版)", "artist": "HOYO-MiX"},
        )
        self.assertEqual(st_ed, 200)
        self.assertTrue(ed_res["ok"])

        # 整理扫描必须标记 user_locked=True 且默认不勾选覆盖
        _, scan_res = self._req("POST", "/api/organizer/scan", {"track_ids": [ep["id"]], "enable_network": False})
        job_id = scan_res["job"]["id"]
        job = None
        for _ in range(30):
            _, st_res = self._req("GET", f"/api/organizer/status/{job_id}")
            job = st_res["job"]
            if job["status"] == "done":
                break
            time.sleep(0.05)
        item = job["items"][0]
        self.assertTrue(item["user_locked"])
        self.assertFalse(item["selected"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
