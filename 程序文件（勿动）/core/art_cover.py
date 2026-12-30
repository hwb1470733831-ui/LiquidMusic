#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic v3.0.2 个性化液态玻璃艺术封面生成引擎

设计目标（严格按需求规范）：
1. 仅用于缺失可靠原版/内嵌/手动封面的曲目，绝不干扰已有真实专辑封面。
2. 完全本地程序化生成（PIL + FFmpeg 波形采样），不接入收费 AI API，不修改原音频文件。
3. 同一首歌曲重启后保持一致；同一张正式专辑共享同一配色家族，保持视觉一致性。
4. 真实音频波形/频谱采样生成柔和液态抽象纹理；无法提取音频特征时使用稳定程序化波纹回退。
5. 歌名自然融入封面构图，克制留白，不增加英文装饰、随机编号和重复品牌 Logo。
6. 支持本地缓存、后台分批预生成与用户手动重摇配色（art_seed）。
"""

from __future__ import annotations

import hashlib
import math
import os
import re
import struct
import subprocess
import sys
import threading
from pathlib import Path
from typing import Iterable

from PIL import Image, ImageDraw, ImageFilter, ImageFont

sys.dont_write_bytecode = True

from core import extractor as core
from core import paths as _paths

CACHE_DIR = _paths.CACHE_DIR
ART_CACHE_DIR = CACHE_DIR / "generated_covers"

_GEN_LOCK = threading.Lock()
_INFLIGHT: dict[str, threading.Event] = {}
_BG_QUEUE_LOCK = threading.Lock()
_BG_QUEUE: list[tuple[str, dict, int]] = []
_BG_WORKER_RUNNING = False

# 16 套克制、协调、有液态玻璃质感的调色盘：(背景顶, 背景底, 主光晕, 副光晕, 曲线高光, 字体色)
_PALETTES = [
    ((224, 238, 250), (190, 218, 242), (78, 148, 226), (146, 202, 248), (255, 255, 255), (22, 42, 68)),    # 冰川青蓝
    ((22, 34, 54), (11, 18, 32), (56, 124, 206), (112, 168, 232), (218, 236, 255), (240, 246, 255)),       # 深海月蚀
    ((232, 242, 238), (200, 224, 216), (62, 152, 134), (146, 208, 192), (255, 255, 255), (20, 48, 44)),    # 青瓷晨雾
    ((244, 236, 228), (222, 204, 188), (196, 124, 88), (234, 184, 142), (255, 250, 244), (58, 36, 26)),    # 暖砂落霞
    ((34, 30, 50), (17, 15, 28), (124, 102, 208), (176, 156, 236), (235, 228, 255), (244, 240, 255)),      # 静夜星澜
    ((234, 238, 246), (206, 214, 232), (108, 128, 196), (168, 184, 230), (255, 255, 255), (28, 36, 62)),   # 雾银冷蓝
    ((28, 44, 42), (14, 24, 24), (52, 146, 128), (108, 194, 174), (216, 246, 238), (236, 250, 246)),       # 松影深翠
    ((246, 234, 238), (226, 204, 214), (192, 112, 142), (232, 178, 198), (255, 248, 252), (58, 28, 42)),   # 樱雾流光
    ((38, 34, 32), (20, 18, 18), (178, 134, 88), (218, 182, 134), (248, 236, 218), (250, 244, 234)),       # 琥珀黑胶
    ((228, 242, 246), (194, 222, 234), (48, 148, 188), (128, 202, 224), (255, 255, 255), (18, 46, 62)),    # 琉璃浅海
    ((236, 234, 246), (212, 206, 232), (132, 116, 198), (186, 174, 232), (255, 255, 255), (38, 30, 68)),   # 薰衣薄雾
    ((24, 32, 40), (13, 18, 24), (88, 134, 168), (142, 182, 206), (224, 238, 248), (240, 246, 252)),       # 霜灰石板
    ((242, 240, 228), (218, 212, 188), (154, 144, 86), (206, 196, 138), (255, 254, 246), (52, 46, 24)),    # 苔玉暖纸
    ((38, 24, 36), (20, 12, 20), (174, 86, 128), (214, 142, 172), (252, 232, 242), (252, 240, 246)),       # 暮梅酒红
    ((226, 236, 244), (188, 206, 228), (74, 112, 178), (138, 168, 220), (255, 255, 255), (22, 34, 60)),    # 晴岚钴蓝
    ((22, 38, 48), (10, 22, 30), (42, 142, 166), (96, 192, 208), (216, 246, 252), (236, 250, 254)),        # 极光冰海
]

_GENERIC_ALBUMS = {
    "", "01_b站", "04_其它", "我的音乐库", "未知专辑", "unknown", "local", "music", "archive", "single", "b站", "youtube", "soundcloud"
}


def _stable_bytes(seed_text: str) -> bytes:
    return hashlib.sha256(seed_text.encode("utf-8", errors="ignore")).digest()


def _extract_audio_envelope(audio_path: Path | None, bins: int = 48) -> list[float] | None:
    """
    从真实音频中提取轻量 48 段幅度包络（使用 ffmpeg 抽取中段 8 秒 4kHz 单声道 PCM，耗时 ~0.15s）。
    不解码整首文件，超时或文件不可用时返回 None 交由程序化回退。
    """
    if not audio_path or not audio_path.exists() or not audio_path.is_file():
        return None
    ff = core.resolve_tool("ffmpeg")
    if not ff:
        return None
    try:
        cmd = [
            ff, "-v", "error",
            "-ss", "12", "-t", "8",
            "-i", str(audio_path),
            "-ac", "1", "-ar", "4000",
            "-f", "s16le", "pipe:1",
        ]
        kwargs = dict(capture_output=True, timeout=2.5)
        if os.name == "nt":
            kwargs["creationflags"] = 0x08000000
        res = subprocess.run(cmd, **kwargs)
        raw = res.stdout or b""
        if len(raw) < 400:
            # 短音频重头抽样 5 秒
            cmd[3] = "0"
            cmd[5] = "5"
            res = subprocess.run(cmd, **kwargs)
            raw = res.stdout or b""
        n_samples = len(raw) // 2
        if n_samples < bins * 4:
            return None
        samples = struct.unpack(f"<{n_samples}h", raw[: n_samples * 2])
        step = max(1, n_samples // bins)
        env = []
        for i in range(bins):
            seg = samples[i * step : (i + 1) * step]
            if not seg:
                env.append(0.25)
                continue
            rms = math.sqrt(sum(s * s for s in seg) / len(seg)) / 32768.0
            env.append(rms)
        mx = max(env) or 1.0
        mn = min(env)
        span = max(0.05, mx - mn)
        return [max(0.12, min(1.0, (v - mn) / span * 0.82 + 0.16)) for v in env]
    except Exception:
        return None


def _procedural_envelope(seed_bytes: bytes, bins: int = 48) -> list[float]:
    f1 = 1.6 + (seed_bytes[4] / 255.0) * 2.4
    f2 = 3.2 + (seed_bytes[5] / 255.0) * 3.8
    p1 = (seed_bytes[6] / 255.0) * math.tau
    p2 = (seed_bytes[7] / 255.0) * math.tau
    out = []
    for i in range(bins):
        x = i / max(1, bins - 1)
        win = math.sin(x * math.pi) ** 0.65
        val = 0.45 + 0.34 * math.sin(x * math.tau * f1 + p1) + 0.18 * math.cos(x * math.tau * f2 + p2)
        out.append(max(0.14, min(0.98, val * (0.45 + 0.55 * win))))
    return out


def _load_cjk_font(size: int, bold: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = []
    if os.name == "nt":
        win_fonts = Path(os.environ.get("WINDIR", r"C:\Windows")) / "Fonts"
        if bold:
            candidates += [
                win_fonts / "msyhbd.ttc",
                win_fonts / "YuGothB.ttc",
                win_fonts / "simhei.ttf",
                win_fonts / "segoeuib.ttf",
            ]
        else:
            candidates += [
                win_fonts / "msyh.ttc",
                win_fonts / "YuGothM.ttc",
                win_fonts / "simhei.ttf",
                win_fonts / "segoeui.ttf",
            ]
    else:
        candidates += [
            Path("/System/Library/Fonts/PingFang.ttc"),
            Path("/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"),
            Path("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
        ]
    for fp in candidates:
        if fp.exists():
            try:
                return ImageFont.truetype(str(fp), size=size)
            except Exception:
                continue
    return ImageFont.load_default()


def _wrap_title(draw: ImageDraw.ImageDraw, text: str, font, max_w: int, max_lines: int = 2) -> list[str]:
    """智能中英文混排折行：中文按字换行，英文单词绝不强制从中间拆开。"""
    clean = re.sub(r"\s+", " ", (text or "").strip())
    if not clean:
        return []
    # 将英文单词+标点视为不可拆 token，中日韩字符按单字拆
    tokens = re.findall(r"[A-Za-z0-9']+|[ \t]+|.", clean)
    lines: list[str] = []
    cur = ""
    for tok in tokens:
        if not cur and tok.isspace():
            continue
        trial = cur + tok
        box = draw.textbbox((0, 0), trial.strip(), font=font)
        if box[2] - box[0] <= max_w or not cur:
            cur = trial
        else:
            lines.append(cur.strip())
            cur = "" if tok.isspace() else tok
            if len(lines) >= max_lines:
                break
    if cur.strip() and len(lines) < max_lines:
        lines.append(cur.strip())
    elif cur.strip() and len(lines) == max_lines:
        last = lines[-1]
        while len(last) > 2:
            b = draw.textbbox((0, 0), last + "…", font=font)
            if b[2] - b[0] <= max_w:
                lines[-1] = last + "…"
                break
            last = last[:-1].rstrip()
    return lines


def get_art_cache_path(track_id: str, seed: int = 0) -> Path:
    safe_id = re.sub(r"[^a-zA-Z0-9_-]", "", str(track_id or "default"))[:32] or "default"
    return ART_CACHE_DIR / f"{safe_id}_s{int(seed)}.webp"


def clear_art_cache_for_track(track_id: str) -> None:
    safe_id = re.sub(r"[^a-zA-Z0-9_-]", "", str(track_id or ""))[:32]
    if not safe_id or not ART_CACHE_DIR.exists():
        return
    for p in ART_CACHE_DIR.glob(f"{safe_id}_s*.webp"):
        try:
            p.unlink(missing_ok=True)
        except Exception:
            pass


def generate_personalized_cover(track: dict, seed: int = 0, force: bool = False) -> Path | None:
    """
    为指定曲目生成（或读取缓存的）768×768 液态玻璃个性化艺术封面。
    """
    tid = str(track.get("id") or "").strip()
    if not tid:
        return None
    out_path = get_art_cache_path(tid, seed=seed)
    if out_path.exists() and out_path.stat().st_size > 1024 and not force:
        return out_path

    ART_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    lock_key = f"{tid}:{seed}"
    wait_ev: threading.Event | None = None
    my_ev: threading.Event | None = None
    with _GEN_LOCK:
        if out_path.exists() and out_path.stat().st_size > 1024 and not force:
            return out_path
        if lock_key in _INFLIGHT:
            wait_ev = _INFLIGHT[lock_key]
        else:
            my_ev = threading.Event()
            _INFLIGHT[lock_key] = my_ev

    if wait_ev is not None:
        wait_ev.wait(timeout=6.0)
        return out_path if (out_path.exists() and out_path.stat().st_size > 1024) else None

    try:
        raw_album = str(track.get("album") or "").strip()
        use_album = bool(raw_album and raw_album.lower() not in _GENERIC_ALBUMS and not raw_album.startswith("01_"))
        palette_key = f"album:{raw_album.lower()}:s{seed}" if use_album else f"track:{tid}:s{seed}"
        shape_key = f"shape:{tid}:s{seed}"

        pal_bytes = _stable_bytes(palette_key)
        shp_bytes = _stable_bytes(shape_key)
        pal_idx = ((pal_bytes[0] << 4) ^ pal_bytes[1] + int(seed) * 5) % len(_PALETTES)
        bg_top, bg_bot, orb1, orb2, wave_col, text_col = _PALETTES[pal_idx]

        # 真实音频特征提取（失败自动程序化回退）
        audio_path = track.get("_path")
        env = _extract_audio_envelope(audio_path if isinstance(audio_path, Path) else None, bins=48)
        if not env:
            env = _procedural_envelope(shp_bytes, bins=48)

        size = 768
        img = Image.new("RGBA", (size, size), bg_top + (255,))
        draw = ImageDraw.Draw(img)

        # 1) 顺滑双色背景渐变（逐行绘制，无噪点无色带）
        for y in range(size):
            t = y / (size - 1)
            r = int(bg_top[0] * (1 - t) + bg_bot[0] * t)
            g = int(bg_top[1] * (1 - t) + bg_bot[1] * t)
            b = int(bg_top[2] * (1 - t) + bg_bot[2] * t)
            draw.line([(0, y), (size, y)], fill=(r, g, b, 255))

        # 2) 液态玻璃柔光光晕层（独立离屏高斯模糊）
        glow = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        gd = ImageDraw.Draw(glow)
        cx1 = int(size * (0.22 + (shp_bytes[1] / 255.0) * 0.56))
        cy1 = int(size * (0.22 + (shp_bytes[2] / 255.0) * 0.30))
        r1 = int(size * (0.34 + env[len(env) // 3] * 0.14))
        gd.ellipse([cx1 - r1, cy1 - r1, cx1 + r1, cy1 + r1], fill=orb1 + (175,))

        cx2 = int(size * (0.80 - (shp_bytes[1] / 255.0) * 0.52))
        cy2 = int(size * (0.48 + (shp_bytes[3] / 255.0) * 0.24))
        r2 = int(size * (0.28 + env[(len(env) * 2) // 3] * 0.14))
        gd.ellipse([cx2 - r2, cy2 - r2, cx2 + r2, cy2 + r2], fill=orb2 + (155,))

        # 第三枚极柔和反光折射核心
        cx3 = int(size * (0.30 + (shp_bytes[8] / 255.0) * 0.40))
        cy3 = int(size * 0.36)
        r3 = int(size * 0.18)
        gd.ellipse([cx3 - r3, cy3 - r3, cx3 + r3, cy3 + r3], fill=wave_col + (78,))

        glow = glow.filter(ImageFilter.GaussianBlur(radius=88))
        img = Image.alpha_composite(img, glow)

        # 3) 基于音频波形/频谱包络的液态玻璃抽象纹理（4 种克制构图随歌曲稳定选择，减少视觉重复）
        motif = (shp_bytes[9] ^ shp_bytes[11]) % 4
        art_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        ad = ImageDraw.Draw(art_layer)

        if motif == 0:
            # 构图 A：液态声波丝带（多层半透明柔弧）
            base_y = int(size * 0.44)
            for layer_i in range(4):
                amp = (95 + layer_i * 22) * (0.85 if layer_i % 2 == 0 else -0.7)
                shift_y = base_y + (layer_i - 1.5) * 26
                pts = []
                for idx, val in enumerate(env):
                    x = int(-20 + (size + 40) * (idx / (len(env) - 1)))
                    phase = layer_i * 0.65 + (shp_bytes[10] / 255.0) * 3.14
                    y = int(shift_y + math.sin(idx * 0.24 + phase) * amp * val)
                    pts.append((x, y))
                poly = pts + [(size + 20, size), (-20, size)]
                fill_col = (orb1 if layer_i % 2 == 0 else orb2) + (38 + layer_i * 8,)
                ad.polygon(poly, fill=fill_col)
                ad.line(pts, fill=wave_col + (92 - layer_i * 14,), width=3 if layer_i == 0 else 2)
        elif motif == 1:
            # 构图 B：声纹同心水波环（由真实能量调制环半径与厚度）
            ring_cx = int(size * 0.50)
            ring_cy = int(size * 0.42)
            for ring_i in range(6):
                e_val = env[(ring_i * 7) % len(env)]
                rad = int(68 + ring_i * 44 + e_val * 22)
                alpha_stroke = max(24, 118 - ring_i * 15)
                ad.ellipse(
                    [ring_cx - rad, ring_cy - rad, ring_cx + rad, ring_cy + rad],
                    outline=wave_col + (alpha_stroke,),
                    width=3 if ring_i < 2 else 2,
                )
            # 柔和中心玻璃珠折射
            core_r = int(52 + env[len(env) // 2] * 18)
            ad.ellipse(
                [ring_cx - core_r, ring_cy - core_r, ring_cx + core_r, ring_cy + core_r],
                fill=wave_col + (42,),
                outline=wave_col + (125,),
                width=2,
            )
        elif motif == 2:
            # 构图 C：极简水晶频谱柱（居中悬浮玻璃条纹）
            bar_count = 28
            margin_x = int(size * 0.14)
            usable_w = size - margin_x * 2
            step_x = usable_w / bar_count
            bar_w = max(6, int(step_x * 0.44))
            mid_y = int(size * 0.42)
            for bi in range(bar_count):
                e_idx = int(bi * (len(env) - 1) / max(1, bar_count - 1))
                h = int(28 + env[e_idx] * 175)
                bx = int(margin_x + bi * step_x + (step_x - bar_w) / 2)
                alpha_b = int(55 + env[e_idx] * 78)
                ad.rounded_rectangle(
                    [bx, mid_y - h // 2, bx + bar_w, mid_y + h // 2],
                    radius=bar_w // 2,
                    fill=wave_col + (alpha_b,),
                )
        else:
            # 构图 D：极光液态弧线（斜向流动声影）
            for arc_i in range(5):
                pts = []
                for idx, val in enumerate(env):
                    x = int(-16 + (size + 32) * (idx / (len(env) - 1)))
                    diag_y = size * (0.20 + arc_i * 0.10) + (idx / len(env)) * size * 0.18
                    y = int(diag_y - val * (52 + arc_i * 12))
                    pts.append((x, y))
                ad.line(pts, fill=wave_col + (max(30, 104 - arc_i * 16),), width=4 if arc_i == 0 else 2)

        # 对纹理层做极轻微柔化叠加，增强液态玻璃融通感
        soft_art = art_layer.filter(ImageFilter.GaussianBlur(radius=3.5))
        img = Image.alpha_composite(img, soft_art)
        img = Image.alpha_composite(img, art_layer)

        # 4) 顶部斜向玻璃微高光（极克制，保留通透质感）
        sheen = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        sd = ImageDraw.Draw(sheen)
        sd.polygon([(0, 0), (int(size * 0.72), 0), (int(size * 0.24), size), (0, size)], fill=(255, 255, 255, 16))
        sheen = sheen.filter(ImageFilter.GaussianBlur(radius=28))
        img = Image.alpha_composite(img, sheen)

        # 5) 歌名自然融入构图（仅歌名，不堆砌英文装饰、随机编号或重复 Logo）
        title_txt = str(track.get("title") or "").strip()
        if title_txt:
            td = ImageDraw.Draw(img)
            font_size = 54 if len(title_txt) <= 8 else (44 if len(title_txt) <= 16 else 36)
            font_title = _load_cjk_font(font_size, bold=True)
            lines = _wrap_title(td, title_txt, font_title, max_w=int(size * 0.76), max_lines=2)
            if lines:
                line_h = int(font_size * 1.28)
                total_h = line_h * len(lines)
                start_y = size - 78 - total_h
                for li, line in enumerate(lines):
                    bb = td.textbbox((0, 0), line, font=font_title)
                    lw = bb[2] - bb[0]
                    lx = (size - lw) // 2
                    ly = start_y + li * line_h
                    # 极淡投影增强浅/深底可读性
                    shadow_col = (0, 0, 0, 42) if sum(text_col) > 380 else (255, 255, 255, 68)
                    td.text((lx, ly + 2), line, font=font_title, fill=shadow_col)
                    td.text((lx, ly), line, font=font_title, fill=text_col + (235,))

        tmp_p = out_path.with_suffix(".tmp.webp")
        img.convert("RGB").save(tmp_p, format="WEBP", quality=88, method=5)
        os.replace(str(tmp_p), str(out_path))
        return out_path
    except Exception:
        return None
    finally:
        with _GEN_LOCK:
            ev = _INFLIGHT.pop(lock_key, None)
            if ev is not None:
                ev.set()


def enqueue_background_art_generation(tracks: Iterable[dict], seeds: dict[str, int] | None = None, max_batch: int = 12) -> None:
    """后台低优先级分批预生成缺失封面的个性化艺术图，绝不阻塞主界面、大曲库绝不一次性分析全量。"""
    global _BG_WORKER_RUNNING
    seed_map = seeds or {}
    added = 0
    with _BG_QUEUE_LOCK:
        existing_ids = {item[0] for item in _BG_QUEUE}
        for tr in tracks:
            if added >= max_batch:
                break
            tid = str(tr.get("id") or "")
            if not tid or tr.get("has_cover") or tid in existing_ids:
                continue
            sd = int(seed_map.get(tid) or 0)
            if get_art_cache_path(tid, seed=sd).exists():
                continue
            _BG_QUEUE.append((tid, dict(tr), sd))
            existing_ids.add(tid)
            added += 1

        if not _BG_QUEUE or _BG_WORKER_RUNNING:
            return
        _BG_WORKER_RUNNING = True

    def _worker():
        global _BG_WORKER_RUNNING
        try:
            while True:
                with _BG_QUEUE_LOCK:
                    if not _BG_QUEUE:
                        _BG_WORKER_RUNNING = False
                        return
                    _, tr_item, sd = _BG_QUEUE.pop(0)
                try:
                    generate_personalized_cover(tr_item, seed=sd, force=False)
                except Exception:
                    pass
        finally:
            with _BG_QUEUE_LOCK:
                _BG_WORKER_RUNNING = False

    threading.Thread(target=_worker, daemon=True, name="lm-art-cover-worker").start()
