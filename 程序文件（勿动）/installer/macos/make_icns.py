#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
从原始 web_ui/icon.svg 生成 macOS 高清多分辨率 .icns 应用图标。
严格遵循品牌规范：直接光栅化原始 web_ui/icon.svg，绝不重画、改色或拉伸。
"""

from __future__ import annotations

import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

APP_DIR = Path(__file__).resolve().parents[2]
DEFAULT_SVG = APP_DIR / "web_ui" / "icon.svg"

ICONSET_SPECS = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
]


def _render_svg_to_png(svg_path: Path, out_png: Path, size: int = 1024) -> None:
    """按优先级调用矢量引擎直接将原始 icon.svg 渲染为高清 PNG。"""
    rsvg = shutil.which("rsvg-convert")
    if rsvg:
        subprocess.run(
            [rsvg, "-w", str(size), "-h", str(size), "-o", str(out_png), str(svg_path)],
            check=True,
        )
        if out_png.exists() and out_png.stat().st_size > 1000:
            return

    # macOS 原生 QuickLook 渲染兜底（无需第三方安装）
    ql = shutil.which("qlmanage")
    if ql:
        with tempfile.TemporaryDirectory(prefix="lm_ql_") as qtmp:
            subprocess.run(
                [ql, "-t", "-s", str(size), "-o", qtmp, str(svg_path)],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            hits = list(Path(qtmp).glob("*.png"))
            if hits:
                shutil.copy2(hits[0], out_png)
                return

    # Python cairosvg 兜底
    try:
        import cairosvg  # type: ignore

        cairosvg.svg2png(url=str(svg_path), write_to=str(out_png), output_width=size, output_height=size)
        if out_png.exists() and out_png.stat().st_size > 1000:
            return
    except Exception:
        pass

    raise RuntimeError(
        "无法将 web_ui/icon.svg 渲染为 PNG：请在 macOS 上安装 librsvg (brew install librsvg) 或使用系统自带 qlmanage。"
    )


def _pad_for_macos_dock(raw_png: Path, padded_png: Path, canvas_size: int = 1024, inner_ratio: float = 0.86) -> None:
    """
    遵循 macOS Big Sur+ HIG 图标留白比例：保持原始 icon.svg 完整不裁剪、不变形、不改色，
    等比居中放置在 1024x1024 透明画布中，使 Dock 视觉大小与苹果官方应用一致。
    """
    try:
        from PIL import Image

        with Image.open(raw_png).convert("RGBA") as src:
            inner = int(round(canvas_size * inner_ratio))
            resized = src.resize((inner, inner), Image.Resampling.LANCZOS)
            canvas = Image.new("RGBA", (canvas_size, canvas_size), (0, 0, 0, 0))
            offset = (canvas_size - inner) // 2
            canvas.paste(resized, (offset, offset), resized)
            canvas.save(padded_png, format="PNG")
    except ImportError:
        shutil.copy2(raw_png, padded_png)


def _resize_png(src_png: Path, dst_png: Path, size: int) -> None:
    sips = shutil.which("sips")
    if sips:
        subprocess.run(
            [sips, "-z", str(size), str(size), str(src_png), "--out", str(dst_png)],
            check=True,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        return
    from PIL import Image

    with Image.open(src_png).convert("RGBA") as img:
        img.resize((size, size), Image.Resampling.LANCZOS).save(dst_png, format="PNG")


def build_icns(output_icns: Path, svg_path: Path = DEFAULT_SVG) -> Path:
    if not svg_path.exists():
        raise FileNotFoundError(f"未找到原始品牌图标：{svg_path}")
    iconutil = shutil.which("iconutil")
    if not iconutil:
        raise RuntimeError("未找到 macOS iconutil 工具（需在 macOS 环境下生成 .icns）")

    output_icns.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="lm_icns_") as tmp:
        tmp_dir = Path(tmp)
        raw_png = tmp_dir / "icon_raw_1024.png"
        master_png = tmp_dir / "icon_master_1024.png"
        iconset_dir = tmp_dir / "LiquidMusic.iconset"
        iconset_dir.mkdir(parents=True, exist_ok=True)

        _render_svg_to_png(svg_path, raw_png, size=1024)
        _pad_for_macos_dock(raw_png, master_png, canvas_size=1024, inner_ratio=0.86)

        for fname, px in ICONSET_SPECS:
            _resize_png(master_png, iconset_dir / fname, px)

        subprocess.run(
            [iconutil, "-c", "icns", str(iconset_dir), "-o", str(output_icns)],
            check=True,
        )

    if not output_icns.exists() or output_icns.stat().st_size < 1024:
        raise RuntimeError(f"生成 .icns 失败：{output_icns}")
    return output_icns


def main() -> int:
    out = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else (APP_DIR / "installer" / "macos" / "LiquidMusic.icns")
    svg = Path(sys.argv[2]).resolve() if len(sys.argv) > 2 else DEFAULT_SVG
    result = build_icns(out, svg)
    print(f"[Icon] Built macOS icon: {result} ({result.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
