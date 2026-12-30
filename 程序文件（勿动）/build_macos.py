#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
LiquidMusic macOS 原生应用一键构建与打包脚本：
产出干净、无隐私数据、内置原生 Cocoa/WKWebView 窗口与纯静态 FFmpeg 的两套标准发行产物：
  1. release/LiquidMusic-macOS-<arch>.dmg  (+ .sha256)  # 拖拽至 Applications 的标准苹果镜像
  2. release/LiquidMusic-macOS-<arch>.zip  (+ .sha256)  # ditto 保留资源分叉与权限的免镜像包
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import platform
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
MACOS_INSTALLER_DIR = APP_DIR / "installer" / "macos"

if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from core import __version__ as APP_VERSION  # noqa: E402

# 严禁打包进发行包的开发/隐私/缓存目录与文件
FORBIDDEN_PATTERNS = (
    "cookies.txt",
    "_web_cache",
    "music_station.db",
    "user_data.json",
    "startup.log",
    "__pycache__",
)

# 官方纯静态单文件 macOS FFmpeg / FFprobe 镜像（无 Homebrew 动态库依赖）
STATIC_FFMPEG_GITHUB_BASE = "https://github.com/descriptinc/ffmpeg-ffprobe-static/releases/latest/download"
MARTIN_RIEDL_AMD64_BASE = "https://ffmpeg.martin-riedl.de/redirect/latest/macos/amd64/release"


def normalize_arch(raw: str | None = None) -> str:
    val = (raw or platform.machine() or "arm64").strip().lower()
    if val in ("arm64", "aarch64", "apple-silicon"):
        return "arm64"
    if val in ("x86_64", "amd64", "x64", "intel"):
        return "x86_64"
    return val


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


def verify_clean_tree(root: Path) -> None:
    leaks = []
    for p in root.rglob("*"):
        low = p.name.lower()
        if any(bad in low for bad in FORBIDDEN_PATTERNS):
            leaks.append(str(p))
    if leaks:
        raise RuntimeError(f"发行包内发现不应包含的缓存或隐私文件: {leaks[:5]}")


def is_portable_macho_binary(bin_path: Path) -> bool:
    """用 macOS otool -L 验证二进制不依赖 /opt/homebrew 或 /usr/local 等本机外部动态库。"""
    if not bin_path.exists() or not bin_path.is_file():
        return False
    otool = shutil.which("otool")
    if not otool:
        return True
    try:
        res = subprocess.run([otool, "-L", str(bin_path)], capture_output=True, text=True, check=True)
        for line in res.stdout.splitlines()[1:]:
            dep = line.strip().split(" ", 1)[0]
            if not dep:
                continue
            if dep.startswith(("/System/Library/", "/usr/lib/", "@executable_path", "@loader_path", "@rpath")):
                continue
            print(f"[Warn] Binary {bin_path.name} links non-system dylib: {dep}")
            return False
        return True
    except Exception as e:
        print(f"[Warn] otool check failed for {bin_path}: {e}")
        return False


def _download_file(url: str, dst: Path) -> None:
    print(f"[Download] {url}")
    req = urllib.request.Request(url, headers={"User-Agent": f"LiquidMusic-Builder/{APP_VERSION}"})
    with urllib.request.urlopen(req, timeout=180) as r:
        data = r.read()
    if len(data) < 2 * 1024 * 1024:
        raise RuntimeError(f"下载文件体积异常过小 ({len(data)} bytes): {url}")
    dst.parent.mkdir(parents=True, exist_ok=True)
    dst.write_bytes(data)


def acquire_static_ffmpeg_pair(arch: str, work_dir: Path, custom_dir: Path | None = None) -> tuple[Path, Path]:
    """获取经过 otool -L 校验的纯静态 macOS ffmpeg & ffprobe。"""
    check_dirs: list[Path] = []
    if custom_dir:
        check_dirs.append(custom_dir)
    check_dirs.append(APP_DIR / "bin")

    for d in check_dirs:
        ff = d / "ffmpeg"
        fp = d / "ffprobe"
        if ff.exists() and fp.exists() and is_portable_macho_binary(ff) and is_portable_macho_binary(fp):
            print(f"[FFmpeg] Using pre-verified portable binaries from {d}")
            return ff, fp

    dl_dir = work_dir / f"static_ffmpeg_{arch}"
    dl_dir.mkdir(parents=True, exist_ok=True)
    ff_out = dl_dir / "ffmpeg"
    fp_out = dl_dir / "ffprobe"

    asset_arch = "arm64" if arch == "arm64" else "x64"
    try:
        _download_file(f"{STATIC_FFMPEG_GITHUB_BASE}/ffmpeg-darwin-{asset_arch}", ff_out)
        _download_file(f"{STATIC_FFMPEG_GITHUB_BASE}/ffprobe-darwin-{asset_arch}", fp_out)
    except Exception as first_err:
        if arch != "x86_64":
            raise RuntimeError(f"下载静态 macOS {arch} FFmpeg 失败：{first_err}") from first_err
        print(f"[FFmpeg] Primary source failed ({first_err}), falling back to martin-riedl.de...")
        for name, target in (("ffmpeg", ff_out), ("ffprobe", fp_out)):
            zpath = dl_dir / f"{name}.zip"
            _download_file(f"{MARTIN_RIEDL_AMD64_BASE}/{name}.zip", zpath)
            with zipfile.ZipFile(zpath, "r") as zf:
                member = next((m for m in zf.namelist() if Path(m).name == name), None)
                if not member:
                    raise RuntimeError(f"{zpath} 中未找到 {name}")
                target.write_bytes(zf.read(member))

    for bin_p in (ff_out, fp_out):
        os.chmod(bin_p, 0o755)
        if not is_portable_macho_binary(bin_p):
            raise RuntimeError(f"{bin_p.name} 含有非系统动态库依赖，拒绝打入发行包")
        subprocess.run([str(bin_p), "-version"], check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

    print(f"[FFmpeg] Verified static macOS ({arch}) ffmpeg & ffprobe OK")
    return ff_out, fp_out


def write_pyinstaller_spec(spec_path: Path, icns_path: Path, arch: str) -> Path:
    """生成规范的 macOS .app BUNDLE PyInstaller .spec（含完整 Info.plist 与 PyObjC/WebKit 隐式依赖）。"""
    web_ui_dir = APP_DIR / "web_ui"
    app_py = APP_DIR / "app.py"
    target_arch_expr = repr(arch) if arch in ("arm64", "x86_64") else "None"

    spec_text = f"""# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_submodules

hidden = [
    'objc',
    'Cocoa',
    'AppKit',
    'Foundation',
    'WebKit',
    'PyObjCTools',
    'PyObjCTools.AppHelper',
    'webview',
    'webview.platforms.cocoa',
    'segno',
    'PIL',
    'PIL.Image',
    'PIL.ImageDraw',
    'PIL.ImageFilter',
    'PIL.ImageFont',
    'yt_dlp',
] + collect_submodules('core')

a = Analysis(
    [{str(app_py)!r}],
    pathex=[{str(APP_DIR)!r}],
    binaries=[],
    datas=[({str(web_ui_dir)!r}, 'web_ui')],
    hiddenimports=hidden,
    hookspath=[],
    hooksconfig={{}},
    runtime_hooks=[],
    excludes=[
        'cv2',
        'numpy',
        'onnxruntime',
        'rapidocr_onnxruntime',
        'rapidocr',
        'shazamio',
        'aiohttp',
        'scipy',
        'matplotlib',
        'tkinter',
        'unittest',
        'pydoc',
    ],
    noarchive=False,
)

pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name='LiquidMusic',
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch={target_arch_expr},
    codesign_identity=None,
    entitlements_file=None,
)

coll = COLLECT(
    exe,
    a.binaries,
    a.zipfiles,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name='LiquidMusic',
)

app = BUNDLE(
    coll,
    name='LiquidMusic.app',
    icon={str(icns_path)!r},
    bundle_identifier='io.github.liquidmusic.app',
    info_plist={{
        'CFBundleName': 'LiquidMusic',
        'CFBundleDisplayName': 'LiquidMusic',
        'CFBundleExecutable': 'LiquidMusic',
        'CFBundleIdentifier': 'io.github.liquidmusic.app',
        'CFBundleVersion': {APP_VERSION!r},
        'CFBundleShortVersionString': {APP_VERSION!r},
        'CFBundlePackageType': 'APPL',
        'LSMinimumSystemVersion': '12.0',
        'LSApplicationCategoryType': 'public.app-category.music',
        'NSPrincipalClass': 'NSApplication',
        'NSHighResolutionCapable': True,
        'NSSupportsAutomaticGraphicsSwitching': True,
        'NSMicrophoneUsageDescription': 'LiquidMusic 语音点歌助手需要访问麦克风以识别您的语音播控指令。',
        'NSLocalNetworkUsageDescription': 'LiquidMusic 需要访问局域网以便手机和平板扫码无线畅听您的本地无损音乐库。',
        'NSAppTransportSecurity': {{
            'NSAllowsLocalNetworking': True,
        }},
        'CFBundleDocumentTypes': [
            {{
                'CFBundleTypeName': 'Audio File',
                'CFBundleTypeRole': 'Viewer',
                'LSHandlerRank': 'Alternate',
                'LSItemContentTypes': [
                    'public.audio',
                    'org.xiph.flac',
                    'public.mp3',
                    'com.apple.m4a-audio',
                    'com.microsoft.waveform-audio',
                ],
            }}
        ],
    }},
)
"""
    spec_path.parent.mkdir(parents=True, exist_ok=True)
    spec_path.write_text(spec_text, encoding="utf-8")
    return spec_path


def build_macos_bundle(py_exe: Path, build_root: Path, icns_path: Path, arch: str) -> Path:
    dist_dir = build_root / "dist"
    work_dir = build_root / "work"
    spec_file = build_root / "spec" / "LiquidMusic_macOS.spec"
    for d in (dist_dir, work_dir):
        if d.exists():
            shutil.rmtree(d, ignore_errors=True)
        d.mkdir(parents=True, exist_ok=True)

    write_pyinstaller_spec(spec_file, icns_path, arch)
    cmd = [
        str(py_exe),
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--distpath",
        str(dist_dir),
        "--workpath",
        str(work_dir),
        str(spec_file),
    ]
    print("[PyInstaller] Building LiquidMusic.app ...")
    res = subprocess.run(cmd, cwd=str(APP_DIR))
    if res.returncode != 0:
        raise RuntimeError(f"PyInstaller macOS 打包失败，退出码 {res.returncode}")

    app_bundle = dist_dir / "LiquidMusic.app"
    exe_path = app_bundle / "Contents" / "MacOS" / "LiquidMusic"
    if not exe_path.exists():
        raise RuntimeError(f"未生成可执行文件：{exe_path}")
    return app_bundle


def finalize_app_bundle(
    app_bundle: Path,
    ffmpeg_pair: tuple[Path, Path] | None,
) -> None:
    if ffmpeg_pair:
        ff_src, fp_src = ffmpeg_pair
        res_bin = app_bundle / "Contents" / "Resources" / "bin"
        res_bin.mkdir(parents=True, exist_ok=True)
        for src, name in ((ff_src, "ffmpeg"), (fp_src, "ffprobe")):
            dst = res_bin / name
            shutil.copy2(src, dst)
            os.chmod(dst, 0o755)

    for pc in list(app_bundle.rglob("__pycache__")):
        shutil.rmtree(pc, ignore_errors=True)

    verify_clean_tree(app_bundle)

    # Apple Silicon 必须具备有效 Mach-O 签名（开源版默认执行 ad-hoc 签名；如配置了 APPLE_SIGN_IDENTITY 则使用开发者签名）
    codesign = shutil.which("codesign")
    if codesign:
        identity = os.environ.get("APPLE_SIGN_IDENTITY", "-").strip() or "-"
        if ffmpeg_pair:
            res_bin = app_bundle / "Contents" / "Resources" / "bin"
            for tool in ("ffmpeg", "ffprobe"):
                tp = res_bin / tool
                if tp.exists():
                    subprocess.run([codesign, "--force", "--sign", identity, str(tp)], check=True)
        subprocess.run([codesign, "--force", "--deep", "--sign", identity, str(app_bundle)], check=True)
        subprocess.run([codesign, "--verify", "--deep", "--strict", str(app_bundle)], check=True)
        print(f"[Codesign] Signed & verified {app_bundle.name} (identity={identity})")


def smoke_test_macos_app(app_bundle: Path, expect_ffmpeg: bool) -> dict:
    exe = app_bundle / "Contents" / "MacOS" / "LiquidMusic"

    # 1) 验证内置 yt-dlp 冻结子进程拦截
    yt_res = subprocess.run([str(exe), "-m", "yt_dlp", "--version"], capture_output=True, text=True, timeout=20)
    if yt_res.returncode != 0 or not yt_res.stdout.strip():
        raise RuntimeError(f"冻结 .app 调用 -m yt_dlp 失败: rc={yt_res.returncode} stderr={yt_res.stderr}")
    print(f"[SmokeTest] Bundled yt-dlp OK: {yt_res.stdout.strip()}")

    # 2) 验证冻结 .app 启动本地服务、路径隔离、内置 FFmpeg 与全部前端静态资产
    test_port = 18794
    with tempfile.TemporaryDirectory(prefix="lm_macos_smoke_") as tmp_data:
        env = os.environ.copy()
        env["LIQUIDMUSIC_DATA"] = tmp_data
        proc = subprocess.Popen(
            [str(exe), "--web", "--no-browser", "--quiet", f"--port={test_port}"],
            cwd=tmp_data,
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )
        info = None
        try:
            for _ in range(60):
                try:
                    with urllib.request.urlopen(f"http://127.0.0.1:{test_port}/api/info", timeout=1.0) as r:
                        if r.status == 200:
                            info = json.loads(r.read().decode("utf-8"))
                            break
                except Exception:
                    time.sleep(0.2)
            if not info:
                err_out = proc.stderr.read().decode("utf-8", "ignore") if proc.stderr else ""
                raise RuntimeError(f"打包后的 LiquidMusic.app 未能在 12 秒内响应 /api/info: {err_out}")
            if str(info.get("version")) != APP_VERSION:
                raise RuntimeError(f"版本不匹配: expected={APP_VERSION}, got={info.get('version')}")
            if expect_ffmpeg and not info.get("ffmpeg_ready"):
                raise RuntimeError("已内置 FFmpeg，但 /api/info 报告 ffmpeg_ready=False")

            for asset in (
                "/",
                "/icon.svg",
                "/prelude.css",
                "/prelude.js",
                "/app.css",
                "/app.js",
                "/playback_pro.js",
                "/visualizer.js",
                "/voice_assistant.js",
            ):
                with urllib.request.urlopen(f"http://127.0.0.1:{test_port}{asset}", timeout=3.0) as r:
                    if r.status != 200:
                        raise RuntimeError(f"静态资源 {asset} 返回异常状态码 {r.status}")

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
            proc.wait(timeout=8)
        finally:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=3)
                except Exception:
                    proc.kill()
        print(
            f"[SmokeTest] Frozen LiquidMusic.app OK: version={info.get('version')} "
            f"platform={info.get('platform')} ffmpeg_ready={info.get('ffmpeg_ready')}"
        )
        return info


def build_zip_archive(app_bundle: Path, out_zip: Path) -> Path:
    if out_zip.exists():
        out_zip.unlink()
    ditto = shutil.which("ditto")
    if ditto:
        subprocess.run(
            [ditto, "-c", "-k", "--sequesterRsrc", "--keepParent", str(app_bundle), str(out_zip)],
            check=True,
        )
    else:
        shutil.make_archive(str(out_zip.with_suffix("")), "zip", root_dir=str(app_bundle.parent), base_dir=app_bundle.name)
    print(f"[ZIP] Built {out_zip} ({out_zip.stat().st_size / (1024 * 1024):.2f} MB)")
    return out_zip


def build_dmg_image(app_bundle: Path, build_root: Path, out_dmg: Path) -> Path:
    hdiutil = shutil.which("hdiutil")
    if not hdiutil:
        raise RuntimeError("未找到 macOS hdiutil 工具，无法生成 .dmg")

    dmg_stage = build_root / "dmg_stage"
    if dmg_stage.exists():
        shutil.rmtree(dmg_stage, ignore_errors=True)
    dmg_stage.mkdir(parents=True, exist_ok=True)

    # 使用 ditto 复制 .app，确保软链接、资源分叉与签名零破坏
    ditto = shutil.which("ditto")
    dst_app = dmg_stage / "LiquidMusic.app"
    if ditto:
        subprocess.run([ditto, str(app_bundle), str(dst_app)], check=True)
    else:
        shutil.copytree(app_bundle, dst_app, symlinks=True)

    os.symlink("/Applications", dmg_stage / "Applications")

    for src, dst_name in (
        (MACOS_INSTALLER_DIR / "README_macOS.txt", "macOS安装说明.txt"),
        (REPO_ROOT / "使用说明.html", "使用说明.html"),
        (REPO_ROOT / "LICENSE", "LICENSE.txt"),
    ):
        if src.exists():
            shutil.copy2(src, dmg_stage / dst_name)

    if out_dmg.exists():
        out_dmg.unlink()

    subprocess.run(
        [
            hdiutil,
            "create",
            "-volname",
            f"LiquidMusic {APP_VERSION}",
            "-srcfolder",
            str(dmg_stage),
            "-ov",
            "-format",
            "UDZO",
            "-imagekey",
            "zlib-level=9",
            str(out_dmg),
        ],
        check=True,
    )
    print(f"[DMG] Built {out_dmg} ({out_dmg.stat().st_size / (1024 * 1024):.2f} MB)")
    return out_dmg


def main() -> int:
    parser = argparse.ArgumentParser(description="Build LiquidMusic native macOS .app / .dmg / .zip release")
    parser.add_argument("--arch", default="auto", help="Target architecture: auto, arm64, x86_64")
    parser.add_argument("--ffmpeg-dir", default="", help="Optional directory containing portable static ffmpeg & ffprobe")
    parser.add_argument("--no-bundle-ffmpeg", action="store_true", help="Build lite app without bundled ffmpeg/ffprobe")
    parser.add_argument("--skip-dmg", action="store_true", help="Skip .dmg creation")
    parser.add_argument("--skip-smoke", action="store_true", help="Skip frozen app smoke test")
    args = parser.parse_args()

    if sys.platform != "darwin":
        raise SystemExit("[Error] build_macos.py 必须在 macOS（Apple Silicon 或 Intel Mac / GitHub Actions macOS Runner）上运行。")

    arch = normalize_arch(None if args.arch == "auto" else args.arch)
    RELEASE_DIR.mkdir(parents=True, exist_ok=True)
    build_root = Path(tempfile.gettempdir()) / f"liquidmusic_macos_build_{APP_VERSION}_{arch}"
    build_root.mkdir(parents=True, exist_ok=True)

    # 1) 直接从原始 web_ui/icon.svg 生成高清 .icns
    sys.path.insert(0, str(MACOS_INSTALLER_DIR))
    import make_icns  # noqa: E402

    icns_path = build_root / "LiquidMusic.icns"
    make_icns.build_icns(icns_path, APP_DIR / "web_ui" / "icon.svg")

    # 2) 获取纯静态无外部 dylib 依赖的 macOS FFmpeg / FFprobe
    ffmpeg_pair = None
    if not args.no_bundle_ffmpeg:
        custom_ff = Path(args.ffmpeg_dir).expanduser().resolve() if args.ffmpeg_dir else None
        ffmpeg_pair = acquire_static_ffmpeg_pair(arch, build_root, custom_dir=custom_ff)

    # 3) 编译 .app Bundle、合入内置静态 FFmpeg、清理缓存并签名
    app_bundle = build_macos_bundle(Path(sys.executable), build_root, icns_path, arch)
    finalize_app_bundle(app_bundle, ffmpeg_pair)

    # 4) 冻结 .app 真实冒烟验收
    if not args.skip_smoke:
        smoke_test_macos_app(app_bundle, expect_ffmpeg=bool(ffmpeg_pair))

    # 5) 产出 .dmg 与 .zip 发行包及 SHA256
    out_zip = RELEASE_DIR / f"LiquidMusic-macOS-{arch}.zip"
    build_zip_archive(app_bundle, out_zip)
    write_sha256(out_zip)

    if not args.skip_dmg:
        out_dmg = RELEASE_DIR / f"LiquidMusic-macOS-{arch}.dmg"
        build_dmg_image(app_bundle, build_root, out_dmg)
        write_sha256(out_dmg)

    print(f"[DONE] LiquidMusic v{APP_VERSION} for macOS ({arch}) built & verified successfully!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
