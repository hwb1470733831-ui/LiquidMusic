#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic v3.1.0 Windows 一键打包脚本：
产出干净、无隐私数据、零黑窗、内置 FFmpeg 的两套标准发行产物：
  1. release/LiquidMusic-Portable.zip  (+ .sha256)
  2. release/LiquidMusic-Setup.exe     (+ .sha256)
"""

import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent
REPO_ROOT = APP_DIR.parent
RELEASE_DIR = REPO_ROOT / "release"
BUILD_ROOT = Path(tempfile.gettempdir()) / "liquidmusic_release_build_v310"

# 严禁打包进发行包的开发/隐私/缓存目录与文件
FORBIDDEN_PATTERNS = (
    "cookies.txt",
    "_web_cache",
    "music_station.db",
    "user_data.json",
    "startup.log",
    "__pycache__",
)


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def write_sha256(path: Path) -> Path:
    digest = sha256_file(path)
    out = path.with_name(path.name + ".sha256")
    out.write_text(f"{digest}  {path.name}\n", encoding="utf-8")
    print(f"[SHA256] {path.name}: {digest}")
    return out


def find_ffmpeg_pair() -> tuple[Path, Path]:
    candidates = [
        Path(r"D:\DevTools\ffmpeg\bin"),
        APP_DIR / "bin",
    ]
    which_ff = shutil.which("ffmpeg")
    if which_ff:
        candidates.insert(0, Path(which_ff).resolve().parent)
    for d in candidates:
        ff = d / "ffmpeg.exe"
        fp = d / "ffprobe.exe"
        if ff.exists() and fp.exists():
            return ff, fp
    raise FileNotFoundError("未找到 ffmpeg.exe 与 ffprobe.exe，无法构建自带 FFmpeg 的完整发行包")


def find_iscc() -> Path | None:
    cands = [
        Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Inno Setup 6" / "ISCC.exe",
        Path(r"C:\Program Files (x86)\Inno Setup 6\ISCC.exe"),
        Path(r"C:\Program Files\Inno Setup 6\ISCC.exe"),
    ]
    which_iscc = shutil.which("ISCC") or shutil.which("iscc")
    if which_iscc:
        cands.insert(0, Path(which_iscc))
    for p in cands:
        if p and p.exists():
            return p
    return None


def verify_clean_tree(root: Path) -> None:
    leaks = []
    for p in root.rglob("*"):
        low = p.name.lower()
        if any(bad in low for bad in FORBIDDEN_PATTERNS):
            leaks.append(str(p))
    if leaks:
        raise RuntimeError(f"发行目录发现不应包含的缓存或隐私文件: {leaks[:5]}")


def build_pyinstaller(py_exe: Path) -> Path:
    dist_dir = BUILD_ROOT / "dist"
    work_dir = BUILD_ROOT / "work"
    spec_dir = BUILD_ROOT / "spec"
    for d in (dist_dir, work_dir, spec_dir):
        if d.exists():
            shutil.rmtree(d, ignore_errors=True)
        d.mkdir(parents=True, exist_ok=True)

    icon_path = APP_DIR / "web_ui" / "app.ico"
    web_ui_dir = APP_DIR / "web_ui"

    cmd = [
        str(py_exe),
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--noconsole",
        "--name",
        "LiquidMusic",
        "--icon",
        str(icon_path),
        "--distpath",
        str(dist_dir),
        "--workpath",
        str(work_dir),
        "--specpath",
        str(spec_dir),
        "--paths",
        str(APP_DIR),
        "--add-data",
        f"{web_ui_dir};web_ui",
        "--collect-submodules",
        "core",
        "--hidden-import",
        "segno",
        "--hidden-import",
        "PIL",
        "--hidden-import",
        "PIL.Image",
        "--hidden-import",
        "PIL.ImageDraw",
        "--hidden-import",
        "PIL.ImageFilter",
        "--hidden-import",
        "PIL.ImageFont",
        "--hidden-import",
        "yt_dlp",
        # 剔除体积庞大的可选离线 OCR/ML 与测试包，确保安装包轻巧精炼
        "--exclude-module",
        "cv2",
        "--exclude-module",
        "numpy",
        "--exclude-module",
        "onnxruntime",
        "--exclude-module",
        "rapidocr_onnxruntime",
        "--exclude-module",
        "rapidocr",
        "--exclude-module",
        "shazamio",
        "--exclude-module",
        "aiohttp",
        "--exclude-module",
        "scipy",
        "--exclude-module",
        "matplotlib",
        "--exclude-module",
        "tkinter",
        "--exclude-module",
        "unittest",
        "--exclude-module",
        "pydoc",
        str(APP_DIR / "app.py"),
    ]
    print("[PyInstaller] Running:", " ".join(cmd[:12]), "...")
    res = subprocess.run(cmd, cwd=str(APP_DIR))
    if res.returncode != 0:
        raise RuntimeError(f"PyInstaller 打包失败，退出码 {res.returncode}")

    out_dir = dist_dir / "LiquidMusic"
    exe_path = out_dir / "LiquidMusic.exe"
    if not exe_path.exists():
        raise RuntimeError("未生成 LiquidMusic.exe")
    return out_dir


def stage_common_files(built_dir: Path, stage_dir: Path, ffmpeg_exe: Path, ffprobe_exe: Path, portable: bool) -> None:
    if stage_dir.exists():
        shutil.rmtree(stage_dir, ignore_errors=True)
    shutil.copytree(built_dir, stage_dir)

    bin_dir = stage_dir / "bin"
    bin_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(ffmpeg_exe, bin_dir / "ffmpeg.exe")
    shutil.copy2(ffprobe_exe, bin_dir / "ffprobe.exe")

    for doc_name in ("使用说明.html", "新手必看说明.txt", "LICENSE"):
        src = REPO_ROOT / doc_name
        if src.exists():
            shutil.copy2(src, stage_dir / doc_name)

    if portable:
        (stage_dir / ".portable").write_text("portable\n", encoding="utf-8")
        music_dir = stage_dir / "我的音乐库"
        music_dir.mkdir(parents=True, exist_ok=True)
        (music_dir / ".gitkeep").write_text("", encoding="utf-8")

    # 清除可能混入的 __pycache__
    for pc in list(stage_dir.rglob("__pycache__")):
        shutil.rmtree(pc, ignore_errors=True)

    verify_clean_tree(stage_dir)


def zip_portable(stage_dir: Path, out_zip: Path) -> None:
    if out_zip.exists():
        out_zip.unlink()
    with zipfile.ZipFile(out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for file_path in sorted(stage_dir.rglob("*")):
            if file_path.is_dir():
                continue
            arcname = Path("LiquidMusic") / file_path.relative_to(stage_dir)
            zf.write(file_path, arcname.as_posix())
    print(f"[Portable] Built {out_zip} ({out_zip.stat().st_size / (1024 * 1024):.2f} MB)")


def build_inno_setup(iscc: Path, setup_stage: Path, out_dir: Path) -> Path:
    iss_src = APP_DIR / "installer" / "LiquidMusic.iss"
    # 确保以 UTF-8 BOM 传给 ISCC，中文向导文字绝不乱码
    iss_bom = BUILD_ROOT / "LiquidMusic_bom.iss"
    iss_bom.write_text(iss_src.read_text(encoding="utf-8"), encoding="utf-8-sig")

    icon_file = APP_DIR / "web_ui" / "app.ico"
    cmd = [
        str(iscc),
        f"/DStageDir={setup_stage}",
        f"/DOutDir={out_dir}",
        f"/DIconFile={icon_file}",
        str(iss_bom),
    ]
    print("[InnoSetup] Running:", " ".join(cmd))
    res = subprocess.run(cmd)
    if res.returncode != 0:
        raise RuntimeError(f"Inno Setup 编译失败，退出码 {res.returncode}")
    out_exe = out_dir / "LiquidMusic-Setup.exe"
    if not out_exe.exists():
        raise RuntimeError("未生成 LiquidMusic-Setup.exe")
    print(f"[Setup] Built {out_exe} ({out_exe.stat().st_size / (1024 * 1024):.2f} MB)")
    return out_exe


def smoke_test_frozen_exe(portable_stage: Path) -> dict:
    exe = portable_stage / "LiquidMusic.exe"
    test_port = 18793
    with tempfile.TemporaryDirectory(prefix="lm_frozen_smoke_") as tmp_data:
        env = os.environ.copy()
        env["LIQUIDMUSIC_DATA"] = tmp_data
        proc = subprocess.Popen(
            [str(exe), "--web", "--no-browser", "--quiet", f"--port={test_port}"],
            cwd=str(portable_stage),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            creationflags=0x08000000 if os.name == "nt" else 0,
        )
        info = None
        try:
            for _ in range(50):
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{test_port}/api/info", timeout=1.0) as r:
                        if r.status == 200:
                            info = json.loads(r.read().decode("utf-8"))
                            break
                except Exception:
                    time.sleep(0.2)
            if not info:
                raise RuntimeError("打包后的 LiquidMusic.exe 未能在 10 秒内响应 /api/info")
            # 校验新前端资源是否完整内置
            for asset in ("/", "/prelude.css", "/prelude.js", "/voice_assistant.js", "/visualizer.js", "/playback_pro.js"):
                with urllib.request.urlopen(f"http://127.0.0.1:{test_port}{asset}", timeout=2.0) as r:
                    if r.status != 200:
                        raise RuntimeError(f"静态资源 {asset} 返回异常状态码 {r.status}")
            # 优雅关闭测试服务
            req = urllib.request.Request(
                f"http://127.0.0.1:{test_port}/api/shutdown",
                data=b"{}",
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            try:
                urllib.request.urlopen(req, timeout=2.0).read()
            except Exception:
                pass
            proc.wait(timeout=6)
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except Exception:
                    proc.kill()
        print(f"[SmokeTest] Frozen LiquidMusic.exe OK: version={info.get('version')} role={info.get('role')}")
        return info


def main() -> int:
    RELEASE_DIR.mkdir(parents=True, exist_ok=True)
    py_exe = Path(sys.executable)
    ffmpeg_exe, ffprobe_exe = find_ffmpeg_pair()
    print(f"[Tools] ffmpeg={ffmpeg_exe} ffprobe={ffprobe_exe}")

    iscc = find_iscc()
    if not iscc:
        raise FileNotFoundError("未找到 Inno Setup (ISCC.exe)")
    print(f"[Tools] ISCC={iscc}")

    built_dir = build_pyinstaller(py_exe)

    portable_stage = BUILD_ROOT / "stage_portable"
    setup_stage = BUILD_ROOT / "stage_setup"

    stage_common_files(built_dir, portable_stage, ffmpeg_exe, ffprobe_exe, portable=True)
    stage_common_files(built_dir, setup_stage, ffmpeg_exe, ffprobe_exe, portable=False)

    smoke_test_frozen_exe(portable_stage)

    portable_zip = RELEASE_DIR / "LiquidMusic-Portable.zip"
    zip_portable(portable_stage, portable_zip)
    write_sha256(portable_zip)

    setup_exe = build_inno_setup(iscc, setup_stage, RELEASE_DIR)
    write_sha256(setup_exe)

    print("[DONE] All Windows v3.1.0 release artifacts built & verified successfully!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
