#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
极速无损音频提取 & 自动归档工具（常驻交互模式 + Web音乐站内核）
支持：B站 / 抖音 / TikTok / 其它常见视频站 —— 直接粘贴分享文案即可，无需手动删文字。

升级特性（v2.0）：
- 保留最高原生无损 FLAC 音质（比特级直拷，绝不二次压缩）
- 音频文件直接按中文标题命名（纯外文标题自动翻译为中文）
- 自动抓取高清封面图（cover.jpg），并将中文歌名、作者、封面写入音频元数据标签
- 提供按需转码函数（320kbps MP3 / 苹果无损 ALAC .m4a），供跨平台音乐站使用
"""

import json
import os
import re
import shutil
import ssl
import subprocess
import sys
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path

# 让所有子进程（尤其是 `python -m yt_dlp`）统一用 UTF-8 输出。
# 不加这两行，Windows 下子进程会按 cp936 输出，中文标题会变成乱码。
os.environ.setdefault("PYTHONUTF8", "1")
os.environ.setdefault("PYTHONIOENCODING", "utf-8")

# ===================== 配置区（跨平台自定位，零硬编码） =====================
from core import paths as _paths

TOOLS_DIR = _paths.PROJECT_ROOT
BIN_DIR = _paths.BIN_DIR
PORTABLE = (BIN_DIR / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")).exists()
BASE_DIR = _paths.ARCHIVE_DIR

_LOCAL_MODEL = _paths.find_local_whisper_model()
MODEL_SIZE = str(_LOCAL_MODEL) if _LOCAL_MODEL else "large-v3-turbo"
if os.environ.get("AUDIO_TOOLS_MODEL"):
    MODEL_SIZE = os.environ["AUDIO_TOOLS_MODEL"]

# Cookie（公开开源版默认禁用自动读取系统浏览器 Cookie，避免读取用户个人凭证）
COOKIES_FILE = _paths.COOKIES_FILE
BROWSERS_FOR_COOKIES: list[str] = []

# 代理（留空 = 自动探测系统/本地代理或直连）
PROXY_URL = (os.environ.get("LIQUIDMUSIC_PROXY") or os.environ.get("AUDIO_TOOLS_PROXY") or "").strip()

ALLOW_INSECURE_TLS = False
AUTO_TRANSLATE_NON_CHINESE = True

BBDOWN_EXE = BIN_DIR / ("BBDown.exe" if os.name == "nt" else "BBDown")
FFMPEG_EXE = BIN_DIR / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
FFPROBE_EXE = BIN_DIR / ("ffprobe.exe" if os.name == "nt" else "ffprobe")

YTDLP_MODULE_OK = False
try:
    import yt_dlp  # noqa: F401
    YTDLP_MODULE_OK = True
except Exception:
    pass

BBDOWN_SELECT_PAGE = "1"
TITLE_TIMEOUT = 120
DOWNLOAD_TIMEOUT = 1800
VERSION = "3.0.0"
# =================================================

_LOG_TLS = threading.local()


def log(msg: str) -> None:
    cb = getattr(_LOG_TLS, "callback", None)
    if cb is not None:
        try:
            cb(msg)
        except Exception:
            pass
    if sys.stdout is not None:
        try:
            print(msg, flush=True)
        except Exception:
            pass


def has_chinese(text: str) -> bool:
    """判断文本是否包含中文汉字"""
    return bool(re.search(r"[\u4e00-\u9fff]", text or ""))


def sanitize_filename(name: str, max_len: int = 60) -> str:
    """清理非法文件名字符，防止建夹或写文件失败"""
    cleaned = re.sub(r'[\\/*?:"<>|\r\n\t\x00-\x1f]+', "_", name or "")
    cleaned = cleaned.strip(" ._")
    cleaned = re.sub(r"_{2,}", "_", cleaned)
    return cleaned[:max_len].strip(" ._") if cleaned else "未命名音频"


# 平台 -> 归档子文件夹（中文命名，方便肉眼识别）
PLATFORM_DIRS = {
    "01_Bilibili": "01_B站",
    "02_Douyin": "02_抖音",
    "03_TikTok": "03_TikTok",
    "04_Others": "04_其它",
}


def detect_platform(url: str) -> str:
    """根据链接自动识别平台并匹配归档目录"""
    u = url.lower()
    if "bilibili.com" in u or "b23.tv" in u:
        return "01_Bilibili"
    if "douyin.com" in u or "iesdouyin.com" in u:
        return "02_Douyin"
    if "tiktok.com" in u:
        return "03_TikTok"
    return "04_Others"


def resolve_tool(name: str) -> str | None:
    """解析可执行文件：先看自带 bin 目录，再走 PATH 与 WinGet 自动安装目录"""
    if name == "yt-dlp":
        if YTDLP_MODULE_OK:
            return sys.executable
        return _paths.resolve_binary("yt-dlp") or _paths.resolve_binary("yt_dlp")
    return _paths.resolve_binary(name)


def yt_cmd() -> list:
    """yt-dlp 调用前缀"""
    if YTDLP_MODULE_OK:
        return [sys.executable, "-m", "yt_dlp"]
    exe = shutil.which("yt-dlp") or shutil.which("yt_dlp")
    return [exe] if exe else []


def init_whisper_model():
    """初始化常驻模型（优先 GPU，失败自动回退 CPU）"""
    from faster_whisper import WhisperModel

    log(f"[系统] 正在加载极速语音模型 ({Path(MODEL_SIZE).name if os.sep in MODEL_SIZE else MODEL_SIZE})，仅需加载一次...")
    t0 = time.time()

    gpu_err = None
    try:
        import ctranslate2
        if "float16" in ctranslate2.get_supported_compute_types("cuda"):
            model = WhisperModel(MODEL_SIZE, device="cuda", compute_type="float16")
            log(f"[系统] 已启用 NVIDIA GPU (CUDA float16) 极速模式，耗时 {time.time() - t0:.1f}s")
            return model
    except Exception as e:
        gpu_err = e

    if gpu_err:
        log(f"[系统] GPU 不可用（{type(gpu_err).__name__}: {gpu_err}），回退 CPU 模式")

    model = WhisperModel(
        MODEL_SIZE,
        device="cpu",
        compute_type="int8",
        cpu_threads=os.cpu_count() or 4,
    )
    log(f"[系统] 已启用 CPU (int8 多线程) 模式，耗时 {time.time() - t0:.1f}s")
    return model


def _decode(b: bytes) -> str:
    """子进程输出解码：优先 UTF-8，失败退回 GBK/GB18030"""
    if not b:
        return ""
    for enc in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return b.decode(enc)
        except Exception:
            continue
    return b.decode("utf-8", "ignore")


class _Result:
    __slots__ = ("returncode", "stdout", "stderr")

    def __init__(self, returncode, stdout, stderr):
        self.returncode = returncode
        self.stdout = stdout
        self.stderr = stderr


def _run(cmd, timeout=None, quiet_stderr=True):
    """统一子进程调用：二进制捕获后按 UTF-8/GBK 智能解码、不弹窗、超时保护"""
    kwargs = dict(capture_output=True, timeout=timeout)
    if os.name == "nt":
        kwargs["creationflags"] = 0x08000000  # CREATE_NO_WINDOW
    r = subprocess.run(cmd, **kwargs)
    return _Result(r.returncode, _decode(r.stdout or b""), _decode(r.stderr or b""))


_BROKEN_BROWSERS = set()


def cookie_variants():
    """按可靠性排序的 Cookie 方案：[(标签, 参数列表), ...]"""
    variants = []
    if _cookies_file_ready():
        variants.append(("cookies.txt", ["--cookies", str(COOKIES_FILE)]))
    for b in BROWSERS_FOR_COOKIES:
        if b not in _BROKEN_BROWSERS:
            variants.append((b, ["--cookies-from-browser", b]))
    variants.append(("none", []))
    return variants


def _note_cookie_failure(tag: str, stderr: str) -> None:
    s = (stderr or "").lower()
    if tag in BROWSERS_FOR_COOKIES and ("dpapi" in s or "could not find" in s or "failed to decrypt" in s):
        if tag not in _BROKEN_BROWSERS:
            _BROKEN_BROWSERS.add(tag)
            log(f"[Cookie] {tag} 直读不可用（浏览器 App-Bound 加密），本次运行起跳过；请改用 cookies.txt")


def bilibili_cookie_string() -> str:
    """从 cookies.txt 中抽取 B站 Cookie，拼成 BBDown -c 需要的字符串"""
    try:
        if not _cookies_file_ready():
            return ""
        keep = {}
        for line in COOKIES_FILE.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.split("\t")
            if len(parts) < 7:
                continue
            domain, _, _, _, _, name, value = parts[:7]
            if "bilibili" in domain.lower() and value:
                keep[name] = value
        for must in ("SESSDATA",):
            if must not in keep:
                return ""
        return "; ".join(f"{k}={v}" for k, v in keep.items())
    except Exception:
        return ""


def _cookies_file_ready() -> bool:
    try:
        if not COOKIES_FILE.exists() or COOKIES_FILE.stat().st_size < 50:
            return False
        for line in COOKIES_FILE.read_text(encoding="utf-8", errors="ignore").splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            if line.count("\t") >= 6:
                return True
        return False
    except Exception:
        return False


def _port_open(host: str, port: int, timeout: float = 0.25) -> bool:
    import socket
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


_PROXY_CACHE = None


def effective_proxy() -> str:
    """确定代理：环境变量 > 系统代理注册表 > 常见本地端口探测。都没有则直连。"""
    global _PROXY_CACHE
    if _PROXY_CACHE is not None:
        return _PROXY_CACHE

    if PROXY_URL:
        _PROXY_CACHE = PROXY_URL
        return _PROXY_CACHE

    if os.name == "nt":
        try:
            import winreg
            k = winreg.OpenKey(
                winreg.HKEY_CURRENT_USER,
                r"Software\Microsoft\Windows\CurrentVersion\Internet Settings",
            )
            server, _ = winreg.QueryValueEx(k, "ProxyServer")
            winreg.CloseKey(k)
            if server:
                server = server.split(";")[0].split("=")[-1].strip()
                host, _, port = server.partition(":")
                if port.isdigit() and _port_open(host or "127.0.0.1", int(port)):
                    _PROXY_CACHE = f"http://{host}:{port}"
                    return _PROXY_CACHE
        except Exception:
            pass

    for port in (7897, 7890, 10809, 10808, 2080, 1080, 8889):
        if _port_open("127.0.0.1", port):
            _PROXY_CACHE = f"http://127.0.0.1:{port}"
            return _PROXY_CACHE

    _PROXY_CACHE = ""
    return _PROXY_CACHE


def _net_args() -> list:
    p = effective_proxy()
    return ["--proxy", p] if p else []


def _ssl_failure(stderr: str) -> bool:
    s = (stderr or "").lower()
    return "certificate_verify_failed" in s or ("ssl" in s and "certificate" in s)


def _http_get_bytes(url: str, timeout: float = 10.0, use_proxy: bool = True, headers: dict | None = None) -> bytes:
    """轻量 HTTP GET（支持代理和 TLS 容错）"""
    req_headers = {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                      "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    }
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, headers=req_headers)

    handlers = []
    p = effective_proxy() if use_proxy else ""
    if p:
        handlers.append(urllib.request.ProxyHandler({"http": p, "https": p}))
    else:
        handlers.append(urllib.request.ProxyHandler({}))

    try:
        opener = urllib.request.build_opener(*handlers)
        with opener.open(req, timeout=timeout) as resp:
            return resp.read()
    except Exception:
        if not ALLOW_INSECURE_TLS:
            raise
        ctx = ssl.create_default_context()
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
        handlers.append(urllib.request.HTTPSHandler(context=ctx))
        opener = urllib.request.build_opener(*handlers)
        with opener.open(req, timeout=timeout) as resp:
            return resp.read()


def translate_to_chinese(text: str) -> str:
    """
    若标题不含中文（纯外文），自动翻译为简体中文；
    已含中文或翻译失败时原样返回，绝不阻塞主流程。
    """
    raw = (text or "").strip()
    if not raw or not AUTO_TRANSLATE_NON_CHINESE:
        return raw
    if has_chinese(raw):
        return raw
    # 纯数字/符号无需翻译
    if not re.search(r"[A-Za-z\u3040-\u30ff\uac00-\ud7af\u0400-\u04ff]", raw):
        return raw

    q = urllib.parse.quote(raw)

    # 1) Google 免费翻译公开端点（优先走代理，再尝试直连）
    g_url = f"https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=zh-CN&dt=t&q={q}"
    for use_proxy in (True, False):
        try:
            data = json.loads(_http_get_bytes(g_url, timeout=8.0, use_proxy=use_proxy).decode("utf-8", "ignore"))
            if isinstance(data, list) and data and isinstance(data[0], list):
                zh = "".join(seg[0] for seg in data[0] if isinstance(seg, list) and seg and seg[0]).strip()
                if zh and has_chinese(zh):
                    return zh
        except Exception:
            continue

    # 2) MyMemory 免费翻译兜底
    for pair in ("en|zh-CN", "ja|zh-CN", "ko|zh-CN"):
        m_url = f"https://api.mymemory.translated.net/get?q={q}&langpair={urllib.parse.quote(pair)}"
        try:
            data = json.loads(_http_get_bytes(m_url, timeout=8.0, use_proxy=True).decode("utf-8", "ignore"))
            zh = ((data.get("responseData") or {}).get("translatedText") or "").strip()
            if zh and has_chinese(zh) and "MYMEMORY WARNING" not in zh.upper():
                return zh
        except Exception:
            continue

    return raw


def get_video_title(url: str) -> str:
    """快速获取视频标题（兜底方案）"""
    ytc = yt_cmd()
    if not ytc:
        return f"未命名音频_{int(time.time())}"

    ssl_hit = False
    for tag, cv in cookie_variants():
        cmd = ytc + ["--no-playlist", "--no-warnings", "--get-title"] + _net_args() + cv + [url]
        try:
            res = _run(cmd, timeout=TITLE_TIMEOUT)
        except subprocess.TimeoutExpired:
            continue
        out = (res.stdout or "").strip()
        if res.returncode == 0 and out:
            return out.splitlines()[0].strip()
        _note_cookie_failure(tag, res.stderr)
        if _ssl_failure(res.stderr):
            ssl_hit = True

    if ssl_hit and ALLOW_INSECURE_TLS:
        try:
            res = _run(
                ytc + ["--no-playlist", "--no-warnings", "--get-title", "--no-check-certificate"] + _net_args() + [url],
                timeout=TITLE_TIMEOUT,
            )
            out = (res.stdout or "").strip()
            if res.returncode == 0 and out:
                return out.splitlines()[0].strip()
        except subprocess.TimeoutExpired:
            pass
    return f"未命名音频_{int(time.time())}"


def get_video_meta(url: str) -> dict:
    """一次性抓取视频标题、作者/UP主与高清封面链接，并对纯外文标题自动翻译为中文"""
    ytc = yt_cmd()
    info = {}
    if ytc:
        ssl_hit = False
        for tag, cv in cookie_variants():
            cmd = (
                ytc
                + ["--no-playlist", "--no-warnings", "--skip-download", "--dump-single-json"]
                + _net_args()
                + cv
                + [url]
            )
            try:
                res = _run(cmd, timeout=TITLE_TIMEOUT)
            except subprocess.TimeoutExpired:
                continue
            out = (res.stdout or "").strip()
            if res.returncode == 0 and out:
                try:
                    info = json.loads(out.splitlines()[-1])
                    break
                except Exception:
                    pass
            _note_cookie_failure(tag, res.stderr)
            if _ssl_failure(res.stderr):
                ssl_hit = True

        if not info and ssl_hit and ALLOW_INSECURE_TLS:
            try:
                res = _run(
                    ytc
                    + [
                        "--no-playlist",
                        "--no-warnings",
                        "--skip-download",
                        "--dump-single-json",
                        "--no-check-certificate",
                    ]
                    + _net_args()
                    + [url],
                    timeout=TITLE_TIMEOUT,
                )
                out = (res.stdout or "").strip()
                if res.returncode == 0 and out:
                    info = json.loads(out.splitlines()[-1])
            except Exception:
                pass

    raw_title = (info.get("title") or "").strip()
    if not raw_title:
        raw_title = get_video_title(url)

    artist = ""
    for key in ("artist", "creator", "uploader", "channel"):
        val = info.get(key)
        if isinstance(val, str) and val.strip():
            artist = val.strip()
            break

    thumbnail = (info.get("thumbnail") or "").strip()
    if not thumbnail and isinstance(info.get("thumbnails"), list) and info["thumbnails"]:
        last = info["thumbnails"][-1]
        if isinstance(last, dict) and last.get("url"):
            thumbnail = str(last["url"]).strip()

    zh_title = translate_to_chinese(raw_title)
    if zh_title != raw_title:
        log(f"[命名] 外文标题已自动译为中文：{raw_title} -> {zh_title}")

    clean_title = sanitize_filename(zh_title, max_len=60)
    return {
        "title": clean_title,
        "raw_title": raw_title,
        "artist": artist,
        "thumbnail": thumbnail,
    }


def _convert_image_to_jpg(src_img: Path, dst_jpg: Path) -> Path | None:
    """将任意图片（webp/png/jpg）统一转为标准 cover.jpg，确保音频内嵌与浏览器 100% 兼容"""
    ff = resolve_tool("ffmpeg") or "ffmpeg"
    try:
        res = _run([ff, "-y", "-i", str(src_img), "-frames:v", "1", "-q:v", "2", str(dst_jpg)], timeout=60)
        if res.returncode == 0 and dst_jpg.exists() and dst_jpg.stat().st_size > 256:
            return dst_jpg
    except Exception:
        pass
    try:
        if src_img.suffix.lower() in (".jpg", ".jpeg") and src_img.stat().st_size > 256:
            shutil.copy2(src_img, dst_jpg)
            return dst_jpg
    except Exception:
        pass
    return None


def download_cover(thumbnail_url: str, work_dir: Path, referer: str = "") -> Path | None:
    """下载高清封面并转为标准 cover.jpg"""
    if not thumbnail_url:
        return None
    dst = work_dir / "cover.jpg"
    tmp = work_dir / "_cover_raw.tmp"
    headers = {"Referer": referer} if referer else {}
    for use_proxy in (True, False):
        try:
            raw = _http_get_bytes(thumbnail_url, timeout=15.0, use_proxy=use_proxy, headers=headers)
            if len(raw) < 256:
                continue
            tmp.write_bytes(raw)
            out = _convert_image_to_jpg(tmp, dst)
            if out:
                return out
        except Exception:
            continue
        finally:
            try:
                tmp.unlink(missing_ok=True)
            except Exception:
                pass
    return None


def _pick_cover(folder: Path) -> Path | None:
    """在临时目录中查找 BBDown 等工具顺带下载的封面图"""
    exts = {".jpg", ".jpeg", ".png", ".webp"}
    imgs = [f for f in folder.rglob("*") if f.is_file() and f.suffix.lower() in exts and f.stat().st_size > 256]
    if not imgs:
        return None
    return sorted(imgs, key=lambda f: -f.stat().st_size)[0]


def _pick_audio(folder: Path):
    """在下载目录里挑出音频文件（忽略 .temp / 字幕 / 封面）"""
    exts = {".flac", ".m4a", ".mp3", ".opus", ".aac", ".wav", ".ogg", ".webm", ".mp4", ".mka"}
    files = [
        f
        for f in folder.rglob("*")
        if f.is_file() and f.suffix.lower() in exts and ".temp" not in f.parts and f.stat().st_size > 1024
    ]
    if not files:
        return None
    priority = {
        ".flac": 0,
        ".m4a": 1,
        ".opus": 1,
        ".mka": 1,
        ".mp3": 2,
        ".aac": 2,
        ".ogg": 2,
        ".wav": 3,
        ".webm": 4,
        ".mp4": 5,
    }
    return sorted(files, key=lambda f: (priority.get(f.suffix.lower(), 9), -f.stat().st_size))[0]


def _audio_codec(path: Path) -> str:
    """读取第一路音频流的真实编码格式"""
    ff = resolve_tool("ffprobe") or "ffprobe"
    try:
        res = _run(
            [
                ff,
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=codec_name",
                "-of",
                "default=nw=1:nk=1",
                str(path),
            ],
            timeout=60,
        )
        out = (res.stdout or "").strip().splitlines()
        return out[0].strip().lower() if out else ""
    except Exception:
        return ""


def _build_metadata_args(title: str = "", artist: str = "", album: str = "") -> list:
    args = []
    if title:
        args += ["-metadata", f"title={title}"]
    if artist:
        args += ["-metadata", f"artist={artist}"]
    if album:
        args += ["-metadata", f"album={album}"]
    return args


def _to_flac(
    src: Path,
    dst: Path,
    title: str = "",
    artist: str = "",
    album: str = "",
    cover: Path | None = None,
) -> None:
    """
    输出带完整中文元数据与封面的最高无损 FLAC：
    - 源本来就是 FLAC 流时比特级直拷，绝不二次编码
    - 有损源无损封装为 FLAC
    """
    ff = resolve_tool("ffmpeg") or "ffmpeg"
    is_flac_stream = src.suffix.lower() == ".flac" or _audio_codec(src) == "flac"
    meta_args = _build_metadata_args(title=title, artist=artist, album=album)
    has_cover = bool(cover and cover.exists() and cover.stat().st_size > 256)

    def _run_enc(codec_args: list, attach_cover: bool) -> bool:
        cmd = [ff, "-y", "-i", str(src)]
        if attach_cover:
            cmd += [
                "-i",
                str(cover),
                "-map",
                "0:a:0",
                "-map",
                "1:v:0",
                "-c:v",
                "mjpeg",
                "-disposition:v:0",
                "attached_pic",
            ]
        else:
            cmd += ["-vn"]
        cmd += codec_args + meta_args + [str(dst)]
        res = _run(cmd, timeout=DOWNLOAD_TIMEOUT)
        return res.returncode == 0 and dst.exists() and dst.stat().st_size > 1024

    # 优先：原生 FLAC 比特级直拷 + 写入标签（含封面）
    if is_flac_stream:
        if has_cover and _run_enc(["-c:a", "copy"], attach_cover=True):
            return
        if _run_enc(["-c:a", "copy"], attach_cover=False):
            return
        log("[封装] 直拷写入标签失败，改为重新无损封装")

    # 其次：无损封装为 FLAC + 写入标签（含封面）
    flac_enc = ["-c:a", "flac", "-compression_level", "0"]
    if has_cover and _run_enc(flac_enc, attach_cover=True):
        return
    if _run_enc(flac_enc, attach_cover=False):
        return

    # 终极兜底：如果本来就是 .flac 直接移动
    if src.suffix.lower() == ".flac":
        shutil.move(str(src), str(dst))


def convert_audio_for_delivery(
    src: Path,
    dst: Path,
    fmt: str,
    title: str = "",
    artist: str = "",
    album: str = "",
    cover: Path | None = None,
) -> Path:
    """
    按需转码交付（供无损音乐站与一键下载使用）：
    - fmt='mp3' : 320kbps 最高音质 MP3 + ID3v2.3 中文歌名/作者/专辑 + 封面
    - fmt='alac': 苹果原生真无损 ALAC (.m4a) + faststart（适配 iPad/iPhone Safari 与 Apple 音乐）
    """
    ff = resolve_tool("ffmpeg") or "ffmpeg"
    dst.parent.mkdir(parents=True, exist_ok=True)
    # 保持真实扩展名在末尾，确保 ffmpeg 正确识别输出容器格式
    tmp = dst.with_name(f"{dst.stem}.tmp_{os.getpid()}_{threading.get_ident()}{dst.suffix}")
    meta_args = _build_metadata_args(title=title, artist=artist, album=album)
    has_cover = bool(cover and cover.exists() and cover.stat().st_size > 256)
    last_err = ""

    def _try_convert(attach_cover: bool) -> bool:
        nonlocal last_err
        cmd = [ff, "-y", "-i", str(src)]
        if attach_cover:
            cmd += ["-i", str(cover), "-map", "0:a:0", "-map", "1:v:0", "-c:v", "mjpeg", "-disposition:v:0", "attached_pic"]
        else:
            cmd += ["-vn"]

        if fmt == "mp3":
            cmd += ["-c:a", "libmp3lame", "-b:a", "320k", "-id3v2_version", "3", "-write_id3v1", "1"]
        elif fmt == "mp3_192":
            cmd += ["-c:a", "libmp3lame", "-b:a", "192k", "-id3v2_version", "3", "-write_id3v1", "1"]
        elif fmt == "alac":
            cmd += ["-c:a", "alac", "-movflags", "+faststart"]
        else:
            raise ValueError(f"不支持的格式：{fmt}")

        cmd += meta_args + [str(tmp)]
        res = _run(cmd, timeout=DOWNLOAD_TIMEOUT)
        if res.returncode == 0 and tmp.exists() and tmp.stat().st_size > 1024:
            return True
        last_err = (res.stderr or "").strip().splitlines()[-1] if (res.stderr or "").strip() else ""
        return False

    try:
        ok = False
        if has_cover:
            ok = _try_convert(attach_cover=True)
        if not ok:
            ok = _try_convert(attach_cover=False)
        if not ok:
            raise RuntimeError(f"转码为 {fmt} 失败{('：' + last_err) if last_err else ''}")
        os.replace(str(tmp), str(dst))
        return dst
    finally:
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass


def extract_lossless_audio(
    url: str,
    platform: str,
    work_dir: Path,
    title: str = "未命名音频",
    artist: str = "",
    cover: Path | None = None,
    page_num: str = "",
) -> tuple[Path, Path | None]:
    """极速提取最高音质并无损封装为中文命名的 FLAC（同步附带封面与元数据）"""
    safe_name = sanitize_filename(title, max_len=60)
    final_flac = work_dir / f"{safe_name}.flac"
    album_name = PLATFORM_DIRS.get(platform, platform)
    temp_dir = work_dir / "_tmp"
    if temp_dir.exists():
        shutil.rmtree(temp_dir, ignore_errors=True)
    temp_dir.mkdir(parents=True, exist_ok=True)

    try:
        # 1. B站优先用 BBDown 直抽原生音轨（含 Hi-Res FLAC，并顺手拉封面）
        bb = resolve_tool("BBDown")
        if platform == "01_Bilibili" and bb:
            log("[提取] 检测到 B站链接，使用 BBDown 直抽最高音轨...")
            bb_cmd = [bb, "--audio-only", "--skip-subtitle", "--work-dir", str(temp_dir)]
            sel_page = page_num or BBDOWN_SELECT_PAGE
            if sel_page:
                bb_cmd += ["-p", str(sel_page)]
            bili_cookie = bilibili_cookie_string()
            if bili_cookie:
                log("[提取] 已从「B站登录凭证.txt」注入登录 Cookie")
                bb_cmd += ["-c", bili_cookie]
            try:
                _run(bb_cmd + [url], timeout=DOWNLOAD_TIMEOUT)
            except subprocess.TimeoutExpired:
                log("[提取] BBDown 超时，转用 yt-dlp 兜底")

            if cover is None:
                found_cover = _pick_cover(temp_dir)
                if found_cover:
                    cover = _convert_image_to_jpg(found_cover, work_dir / "cover.jpg")

            src = _pick_audio(temp_dir)
            if src:
                _to_flac(src, final_flac, title=safe_name, artist=artist, album=album_name, cover=cover)
                if final_flac.exists() and final_flac.stat().st_size > 1024:
                    return final_flac, cover
            log("[提取] BBDown 未取得音频，转用 yt-dlp 兜底...")

        # 2. 抖音 / TikTok / B站兜底：yt-dlp 8 线程直抽最高音频流
        log("[提取] 使用 yt-dlp 多线程直抽最高音质流...")
        ytc = yt_cmd()
        if not ytc:
            raise RuntimeError("未找到 yt-dlp，请先安装。")

        out_tpl = str(temp_dir / "raw_audio.%(ext)s")
        stem = (
            ytc
            + ["-f", "bestaudio/best", "-N", "8", "--no-playlist", "--no-warnings", "-o", out_tpl]
            + _net_args()
        )
        ok = False
        ssl_hit = False
        for tag, cv in cookie_variants():
            cmd = stem + cv + [url]
            try:
                res = _run(cmd, timeout=DOWNLOAD_TIMEOUT)
            except subprocess.TimeoutExpired:
                log("[提取] 下载超时，重试下一种 Cookie 方案...")
                continue
            if _pick_audio(temp_dir):
                ok = True
                break
            _note_cookie_failure(tag, res.stderr)
            if _ssl_failure(res.stderr):
                ssl_hit = True
            if tag == "none":
                tail = "\n".join((res.stderr or "").strip().splitlines()[-3:])
                log(f"[提取] 该方案未取到音频{('：' + tail) if tail else ''}")

        # 3. 证书链被中间人替换时的定向兜底
        if not ok and ssl_hit and ALLOW_INSECURE_TLS:
            log("[提取] 检测到证书校验失败（疑似网络 TLS 中间人），改用 --no-check-certificate 重试一次...")
            try:
                _run(stem + ["--no-check-certificate"] + [url], timeout=DOWNLOAD_TIMEOUT)
            except subprocess.TimeoutExpired:
                log("[提取] 不校验证书的下载同样超时。")
            ok = bool(_pick_audio(temp_dir))

        src = _pick_audio(temp_dir)
        if not ok or not src:
            raise RuntimeError("音频提取失败：请检查链接是否有效、是否为私密/会员视频，或浏览器 Cookie 状态。")

        _to_flac(src, final_flac, title=safe_name, artist=artist, album=album_name, cover=cover)
        if not final_flac.exists():
            raise RuntimeError("FLAC 封装失败（ffmpeg 未正确返回）。")
        return final_flac, cover
    finally:
        shutil.rmtree(temp_dir, ignore_errors=True)


def _probe_audio(path: Path) -> str:
    """用 ffprobe 读取真实参数，写入溯源文件"""
    ff = resolve_tool("ffprobe") or "ffprobe"
    try:
        res = _run(
            [
                ff,
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=codec_name,sample_rate,channels,bits_per_raw_sample:format=duration",
                "-of",
                "default=nw=1",
                str(path),
            ],
            timeout=60,
        )
        return " | ".join(l.strip() for l in (res.stdout or "").splitlines() if l.strip())
    except Exception:
        return ""


def _write_source_info(
    work_dir: Path,
    audio_path: Path,
    title: str,
    raw_title: str,
    artist: str,
    url: str,
    segments_count: int = 0,
):
    info_path = work_dir / "source_info.txt"
    with open(info_path, "w", encoding="utf-8") as f:
        f.write(f"Title    : {title}\n")
        if raw_title and raw_title != title:
            f.write(f"OrigTitle: {raw_title}\n")
        if artist:
            f.write(f"Artist   : {artist}\n")
        f.write(f"URL      : {url}\n")
        f.write(f"Platform : {work_dir.parent.name}\n")
        f.write(f"Archived : {datetime.now().isoformat(timespec='seconds')}\n")
        f.write(f"Audio    : {audio_path.name} ({audio_path.stat().st_size / 1024 / 1024:.2f} MB)\n")
        f.write(f"Probe    : {_probe_audio(audio_path)}\n")
        f.write(f"Segments : {segments_count}\n")
        f.write(f"Tool     : fast_audio_archiver v{VERSION} / model {Path(MODEL_SIZE).name}\n")


def transcribe_audio(
    model,
    audio_path: Path,
    work_dir: Path,
    title: str,
    url: str,
    raw_title: str = "",
    artist: str = "",
):
    """开启 VAD 极速转写并生成规范文档"""
    log("[转写] 正在执行极速语音转文字（已开启静音跳过）...")
    t0 = time.time()

    segments, info = model.transcribe(
        str(audio_path),
        beam_size=1,
        vad_filter=True,
        vad_parameters=dict(min_silence_duration_ms=500),
        condition_on_previous_text=False,
    )

    clean_lines, timeline_lines = [], []
    for seg in segments:
        text = seg.text.strip()
        if not text:
            continue
        clean_lines.append(text)
        m1, s1 = divmod(int(seg.start), 60)
        m2, s2 = divmod(int(seg.end), 60)
        timeline_lines.append(f"[{m1:02d}:{s1:02d} -> {m2:02d}:{s2:02d}] {text}")

    dur = timeline_lines[-1].split(" -> ")[1].split("]")[0] if timeline_lines else "00:00"

    md_path = work_dir / "transcript_clean.md"
    with open(md_path, "w", encoding="utf-8") as f:
        f.write(f"# {title}\n\n")
        f.write(f"- **识别语言**：{info.language}（置信度 {info.language_probability:.2f}）\n")
        f.write(f"- **音频时长**：约 {dur}\n")
        f.write(f"- **原始链接**：{url}\n")
        f.write(f"- **归档时间**：{datetime.now().strftime('%Y-%m-%d %H:%M:%S')}\n\n---\n\n")
        f.write("\n\n".join(clean_lines) if clean_lines else "（未识别到有效语音内容）")

    txt_path = work_dir / "transcript_timeline.txt"
    with open(txt_path, "w", encoding="utf-8") as f:
        f.write("\n".join(timeline_lines))

    _write_source_info(
        work_dir=work_dir,
        audio_path=audio_path,
        title=title,
        raw_title=raw_title,
        artist=artist,
        url=url,
        segments_count=len(timeline_lines),
    )

    log(f"[完成] 转写耗时 {time.time() - t0:.1f}s | 共 {len(timeline_lines)} 段 | 文件已自动归档至：")
    log(f"       {work_dir}")


def _unique_dir(base: Path, url: str) -> Path:
    """同一天同标题但链接不同时，避免互相覆盖"""
    candidate, i = base, 1
    while candidate.exists() and candidate.is_dir():
        info = candidate / "source_info.txt"
        same = False
        if info.exists():
            try:
                same = url in info.read_text(encoding="utf-8", errors="ignore")
            except Exception:
                same = False
        if same:
            return candidate
        i += 1
        candidate = base.with_name(f"{base.name}_{i}")
    return candidate


_MUSIC_SHARE_DOMAINS = (
    ("music.163.com", "网易云音乐"),
    ("163cn.tv", "网易云音乐"),
    ("y.qq.com", "QQ音乐"),
    ("c6.y.qq.com", "QQ音乐"),
    ("kugou.com", "酷狗音乐"),
    ("kuwo.cn", "酷我音乐"),
    ("music.apple.com", "Apple Music"),
    ("open.spotify.com", "Spotify"),
    ("spotify.link", "Spotify"),
)


def _strip_html_tags(text: str) -> str:
    import html as _html
    cleaned = re.sub(r"<[^>]+>", "", text or "")
    return _html.unescape(cleaned).strip()


def _parse_og_from_url(url: str) -> tuple[str, str, str]:
    """仅读取分享网页公开的 <title>/og:title/og:description/og:image 元数据"""
    try:
        raw = _http_get_bytes(url, timeout=8.0, use_proxy=True).decode("utf-8", "ignore")
    except Exception:
        try:
            raw = _http_get_bytes(url, timeout=8.0, use_proxy=False).decode("utf-8", "ignore")
        except Exception:
            return "", "", ""

    def _meta(prop: str) -> str:
        m = re.search(
            rf'<meta[^>]+(?:property|name)=["\']{re.escape(prop)}["\'][^>]+content=["\']([^"\']+)["\']',
            raw,
            re.I,
        )
        if not m:
            m = re.search(
                rf'<meta[^>]+content=["\']([^"\']+)["\'][^>]+(?:property|name)=["\']{re.escape(prop)}["\']',
                raw,
                re.I,
            )
        return _strip_html_tags(m.group(1)) if m else ""

    title = _meta("og:title")
    if not title:
        mt = re.search(r"<title[^>]*>(.*?)</title>", raw, re.I | re.S)
        title = _strip_html_tags(mt.group(1)) if mt else ""
    desc = _meta("og:description") or _meta("description")
    img = _meta("og:image")
    return title, desc, img


def parse_music_share_text(raw_text: str) -> dict:
    """
    解析音乐软件分享文案/链接（网易云/QQ音乐/酷狗/Spotify/Apple Music）或直接输入的歌名，
    提取出精准歌名、歌手与官方高清封面，供公开免费渠道搜索使用。
    """
    text = (raw_text or "").strip()
    urls = re.findall(r"https?://[^\s\u4e00-\u9fff]+", text)
    url = urls[0].rstrip("，。,.、）)】]\"'") if urls else ""

    source_app = ""
    for dom, label in _MUSIC_SHARE_DOMAINS:
        if dom in url.lower():
            source_app = label
            break

    title = ""
    artist = ""
    cover_url = ""

    # 1) 优先解析中文音乐软件常见分享文案（例如：分享青鸟飞鱼的单曲《此生不换》...）
    m_share = re.search(r"分享\s*([^的\n]{1,40})的单曲\s*[《「]([^》」]{1,60})[》」]", text)
    if m_share:
        artist = m_share.group(1).strip()
        title = m_share.group(2).strip()
    else:
        m_qq = re.search(r"[《「]([^》」]{1,60})[》」]\s*[-—–]\s*([^\s(@《\n]{1,40})", text)
        if m_qq:
            title = m_qq.group(1).strip()
            artist = m_qq.group(2).strip()
        else:
            m_book = re.search(r"[《「]([^》」]{1,60})[》」]", text)
            if m_book:
                title = m_book.group(1).strip()

    # 2) 若含分享链接且信息还不完整，读取公开网页 og:title / og:image 元信息
    if url and (not title or not cover_url):
        og_t, og_d, og_img = _parse_og_from_url(url)
        if og_img and not cover_url:
            cover_url = og_img
        if og_t and not title:
            # 清理“ - 单曲 - 网易云音乐”、“ - QQ音乐”、“ | Spotify”、“ - Song by ... - Apple Music”
            cleaned = re.sub(
                r"\s*[-–|]\s*(?:单曲|网易云音乐|QQ音乐.*|酷狗音乐|酷我音乐|Spotify|Apple Music).*$",
                "",
                og_t,
                flags=re.I,
            ).strip()
            if " - " in cleaned and not artist:
                p1, p2 = cleaned.split(" - ", 1)
                title, artist = p1.strip(), p2.strip()
            else:
                title = cleaned
        if not artist and og_d:
            m_art = re.search(r"(?:歌手|艺人|by)[：:\s]+([^，,。·\n|]{1,35})", og_d, re.I)
            if m_art:
                artist = m_art.group(1).strip()

    # 3) 若用户直接输入歌名或“歌名 歌手”
    if not title:
        plain = re.sub(r"https?://\S+", "", text)
        plain = re.sub(r"[@#]\S+", "", plain).strip(" -—，。:：")
        if " - " in plain:
            p1, p2 = plain.split(" - ", 1)
            title, artist = p1.strip(), p2.strip()
        else:
            title = plain

    query = f"{title} {artist}".strip() if artist and artist not in title else title

    # 4) 借公开 iTunes Search API 补齐 600x600 官方高清封面（若缺失）
    if query and not cover_url:
        for country in ("CN", "US"):
            try:
                api = (
                    f"https://itunes.apple.com/search?term={urllib.parse.quote(query)}"
                    f"&media=music&entity=song&limit=3&country={country}"
                )
                raw = _http_get_bytes(api, timeout=6.0, use_proxy=True)
                items = (json.loads(raw.decode("utf-8", "ignore")).get("results") or [])
                if items:
                    u = items[0].get("artworkUrl100") or ""
                    if u:
                        cover_url = re.sub(r"\d+x\d+bb\.", "600x600bb.", u)
                    if not artist and items[0].get("artistName"):
                        artist = items[0]["artistName"]
                    break
            except Exception:
                continue

    return {
        "title": title,
        "artist": artist,
        "cover_url": cover_url,
        "query": query,
        "source_app": source_app,
        "is_music_share": bool(source_app),
        "raw_url": url,
    }


def _parse_bili_duration(dur_str) -> int:
    if isinstance(dur_str, (int, float)):
        return int(dur_str)
    parts = str(dur_str or "").split(":")
    try:
        if len(parts) == 2:
            return int(parts[0]) * 60 + int(parts[1])
        if len(parts) == 3:
            return int(parts[0]) * 3600 + int(parts[1]) * 60 + int(parts[2])
    except Exception:
        pass
    return 0


def search_public_sources(query: str, source: str = "bilibili", limit: int = 8) -> list[dict]:
    """
    在合法公开视频/音频平台搜索候选结果，供用户确认后提取：
    - bilibili   : B站公开搜索（速度极快，含官方 MV / 无损 Hi-Res 频道）
    - youtube    : YouTube 公开频道搜索（自动走代理）
    - soundcloud : SoundCloud 公开创作者音频搜索
    """
    q = (query or "").strip()
    if not q:
        return []
    limit = max(1, min(15, int(limit)))
    results = []

    if source == "bilibili":
        api = f"https://api.bilibili.com/x/web-interface/search/type?search_type=video&keyword={urllib.parse.quote(q)}&page=1&page_size={limit}"
        headers = {"Referer": "https://search.bilibili.com/"}
        bili_cookie = bilibili_cookie_string()
        if bili_cookie:
            headers["Cookie"] = bili_cookie
        else:
            headers["Cookie"] = "buvid3=infoc"
        try:
            raw = _http_get_bytes(api, timeout=10.0, use_proxy=False, headers=headers)
            data = json.loads(raw.decode("utf-8", "ignore"))
            items = ((data.get("data") or {}).get("result") or [])
            for it in items[:limit]:
                bvid = it.get("bvid") or ""
                if not bvid:
                    continue
                pic = it.get("pic") or ""
                if pic.startswith("//"):
                    pic = "https:" + pic
                results.append(
                    {
                        "title": _strip_html_tags(it.get("title") or ""),
                        "uploader": (it.get("author") or "").strip(),
                        "duration": _parse_bili_duration(it.get("duration")),
                        "url": f"https://www.bilibili.com/video/{bvid}",
                        "thumbnail": pic,
                        "platform": "B站",
                        "views": int(it.get("play") or 0),
                    }
                )
            if results:
                return results
        except Exception:
            pass

    # 统一使用 yt-dlp 公开搜索（支持 youtube / soundcloud / bilibili 兜底）
    ytc = yt_cmd()
    if not ytc:
        return results
    prefix_map = {"bilibili": "bilisearch", "youtube": "ytsearch", "soundcloud": "scsearch"}
    label_map = {"bilibili": "B站", "youtube": "YouTube", "soundcloud": "SoundCloud"}
    prefix = prefix_map.get(source, "ytsearch")
    cmd = (
        ytc
        + ["--flat-playlist", "--no-warnings", "--dump-json", f"{prefix}{limit}:{q}"]
        + _net_args()
    )
    try:
        res = _run(cmd, timeout=25)
        for line in (res.stdout or "").splitlines():
            line = line.strip()
            if not line.startswith("{"):
                continue
            try:
                it = json.loads(line)
            except Exception:
                continue
            url = it.get("webpage_url") or it.get("url") or ""
            if not url:
                continue
            if source == "youtube" and not url.startswith("http"):
                url = f"https://www.youtube.com/watch?v={url}"
            thumb = it.get("thumbnail") or ""
            if not thumb and isinstance(it.get("thumbnails"), list) and it["thumbnails"]:
                thumb = it["thumbnails"][-1].get("url") or ""
            results.append(
                {
                    "title": (it.get("title") or "").strip(),
                    "uploader": (it.get("uploader") or it.get("channel") or "").strip(),
                    "duration": int(it.get("duration") or 0),
                    "url": url,
                    "thumbnail": thumb,
                    "platform": label_map.get(source, source),
                    "views": int(it.get("view_count") or 0),
                }
            )
    except Exception:
        pass
    return results


def expand_playlist_urls(url: str) -> list[dict]:
    """当勾选「提取全部分 P / 合集」时，将 B 站多 P 视频或专辑链接展开为单曲任务列表"""
    platform = detect_platform(url)
    # 1) B 站多 P 视频：用公开 view 接口极速展开全部 pages
    if platform == "01_Bilibili":
        m_bv = re.search(r"(BV[0-9A-Za-z]{10})", url)
        if m_bv:
            bvid = m_bv.group(1)
            try:
                api = f"https://api.bilibili.com/x/web-interface/view?bvid={bvid}"
                headers = {"Referer": "https://www.bilibili.com/"}
                bc = bilibili_cookie_string()
                if bc:
                    headers["Cookie"] = bc
                raw = _http_get_bytes(api, timeout=10.0, use_proxy=False, headers=headers)
                data = (json.loads(raw.decode("utf-8", "ignore")).get("data") or {})
                pages = data.get("pages") or []
                owner = ((data.get("owner") or {}).get("name") or "").strip()
                pic = (data.get("pic") or "").strip()
                if len(pages) > 1:
                    items = []
                    for pg in pages[:50]:
                        pnum = str(pg.get("page") or 1)
                        part = (pg.get("part") or f"{data.get('title', '视频')}_P{pnum}").strip()
                        items.append(
                            {
                                "url": f"https://www.bilibili.com/video/{bvid}?p={pnum}",
                                "page": pnum,
                                "override_meta": {"title": part, "artist": owner, "cover_url": pic},
                            }
                        )
                    return items
            except Exception:
                pass
        return [{"url": url, "page": "", "override_meta": None}]

    # 2) Bandcamp / SoundCloud / YouTube 歌单展开
    ytc = yt_cmd()
    if ytc:
        try:
            res = _run(ytc + ["--flat-playlist", "--no-warnings", "--dump-single-json"] + _net_args() + [url], timeout=35)
            out = (res.stdout or "").strip()
            if res.returncode == 0 and out:
                info = json.loads(out.splitlines()[-1])
                entries = info.get("entries") or []
                if len(entries) > 1:
                    items = []
                    for e in entries[:50]:
                        eurl = e.get("webpage_url") or e.get("url") or ""
                        if not eurl:
                            continue
                        if not eurl.startswith("http") and "youtube" in url.lower():
                            eurl = f"https://www.youtube.com/watch?v={eurl}"
                        items.append({"url": eurl, "page": "", "override_meta": None})
                    if items:
                        return items
        except Exception:
            pass
    return [{"url": url, "page": "", "override_meta": None}]


def process_url(
    model,
    raw_input: str,
    log_fn=None,
    skip_transcribe: bool = False,
    return_details: bool = False,
    all_pages: bool = False,
    override_meta: dict | None = None,
    subdir_override: str = "",
    max_items: int = 0,
):
    """
    提取并归档链接中的最高音质无损音频。
    - log_fn: 可选日志回调（供 Web 音乐站实时推送进度）
    - skip_transcribe: 为 True 时只极速提取无损音频 + 封面 + 标签，跳过语音转文字
    - return_details: 为 True 时返回结构化结果列表，否则返回布尔值（兼容旧调用）
    - all_pages: 为 True 时自动展开 B 站多 P 合集或专辑播放列表批量提取
    - override_meta: 可选覆盖标准歌名/艺人/高清封面（供音乐分享链接检索后套用）
    """
    prev_cb = getattr(_LOG_TLS, "callback", None)
    if log_fn is not None:
        _LOG_TLS.callback = log_fn

    try:
        urls = re.findall(r"https?://[^\s\u4e00-\u9fff]+", raw_input) or re.findall(r"https?://\S+", raw_input)
        if not urls:
            log("[警告] 未检测到有效链接，请重新粘贴。")
            return [] if return_details else False

        # 构建任务队列（支持多链接批量 + 多 P 合集展开）
        queue_items = []
        for u in urls:
            u = u.rstrip("，。,.、）)】]\"'")
            if all_pages:
                expanded = expand_playlist_urls(u)
                if len(expanded) > 1:
                    log(f"[合集] 检测到多集/多 P 内容，已自动展开为 {len(expanded)} 首歌曲批量提取")
                queue_items.extend(expanded)
            else:
                queue_items.append({"url": u, "page": "", "override_meta": override_meta})

        if max_items and len(queue_items) > max_items:
            log(f"[保护] 当前为好友共创模式，单次最多提取 {max_items} 首，已自动截取前 {max_items} 首。")
            queue_items = queue_items[:max_items]

        all_ok = True
        details = []
        for idx, item in enumerate(queue_items, 1):
            url = item["url"]
            page_num = item.get("page") or ""
            ov = item.get("override_meta") or (override_meta if len(queue_items) == 1 else None)
            t_start = time.time()
            platform = detect_platform(url)
            prefix = f"[{idx}/{len(queue_items)}] " if len(queue_items) > 1 else ""
            log(f"\n>>> {prefix}开始处理 [{platform}] : {url}")
            work_dir = None
            try:
                meta = get_video_meta(url) if not (ov and ov.get("title") and page_num) else {
                    "title": sanitize_filename(translate_to_chinese(ov["title"]), max_len=60),
                    "raw_title": ov["title"],
                    "artist": ov.get("artist") or "",
                    "thumbnail": ov.get("cover_url") or "",
                }
                if ov and ov.get("title"):
                    zh_ov = translate_to_chinese(ov["title"])
                    meta["title"] = sanitize_filename(zh_ov, max_len=60)
                    meta["raw_title"] = ov["title"]
                if ov and ov.get("artist"):
                    meta["artist"] = ov["artist"]
                if ov and ov.get("cover_url"):
                    meta["thumbnail"] = ov["cover_url"]

                title = meta["title"]
                raw_title = meta["raw_title"]
                artist = meta["artist"]
                date_str = datetime.now().strftime("%Y-%m-%d")
                sub_folder = sanitize_filename(subdir_override, max_len=30) if subdir_override else PLATFORM_DIRS.get(platform, platform)
                work_dir = _unique_dir(
                    BASE_DIR / sub_folder / f"{date_str}_{title}",
                    url,
                )
                work_dir.mkdir(parents=True, exist_ok=True)
                log(f"[归档] 目录：{work_dir}")

                cover = download_cover(meta.get("thumbnail", ""), work_dir, referer=url)
                if cover:
                    log("[封面] 已获取高清封面图 (cover.jpg)")

                audio_file, cover = extract_lossless_audio(
                    url, platform, work_dir, title=title, artist=artist, cover=cover, page_num=page_num
                )
                log(f"[归档] 无损音频：{audio_file.name} ({audio_file.stat().st_size / 1024 / 1024:.2f} MB)")

                if not skip_transcribe and model is not None:
                    transcribe_audio(
                        model,
                        audio_file,
                        work_dir,
                        title,
                        url,
                        raw_title=raw_title,
                        artist=artist,
                    )
                else:
                    _write_source_info(
                        work_dir=work_dir,
                        audio_path=audio_file,
                        title=title,
                        raw_title=raw_title,
                        artist=artist,
                        url=url,
                        segments_count=0,
                    )
                    log(f"[完成] 极速无损音频已归档至：{work_dir}")

                elapsed = round(time.time() - t_start, 1)
                log(f">>> 总耗时：{elapsed}s")
                details.append(
                    {
                        "ok": True,
                        "url": url,
                        "platform": PLATFORM_DIRS.get(platform, platform),
                        "title": title,
                        "artist": artist,
                        "work_dir": str(work_dir),
                        "audio_file": str(audio_file),
                        "elapsed": elapsed,
                    }
                )
            except Exception as e:
                all_ok = False
                log(f"[错误] 处理失败：{e}")
                details.append({"ok": False, "url": url, "error": str(e)})
                try:
                    if work_dir and work_dir.exists() and not any(p.is_file() for p in work_dir.rglob("*")):
                        shutil.rmtree(work_dir, ignore_errors=True)
                        log(f"[清理] 已移除空目录：{work_dir}")
                except Exception:
                    pass
        return details if return_details else all_ok
    finally:
        _LOG_TLS.callback = prev_cb


def preflight() -> bool:
    ok = True
    problems = []
    if not resolve_tool("yt-dlp"):
        problems.append("yt-dlp 未找到")
    if not resolve_tool("ffmpeg"):
        problems.append("ffmpeg 未找到")
    if problems:
        ok = False
        log("[环境] 缺少依赖：" + "、".join(problems))
    try:
        import faster_whisper  # noqa: F401
    except Exception as e:
        ok = False
        log(f"[环境] faster-whisper 未就绪：{e}")
    if not resolve_tool("BBDown"):
        log("[环境] 提示：BBDown 未找到，B站链接将退回 yt-dlp 提取（音质略低但仍可用）")
    return ok


def _setup_console():
    """Windows 控制台强制切到 UTF-8，避免中文乱码；并设置中文窗口标题"""
    if os.name != "nt":
        return
    try:
        import ctypes
        ctypes.windll.kernel32.SetConsoleOutputCP(65001)
        ctypes.windll.kernel32.SetConsoleCP(65001)
        ctypes.windll.kernel32.SetConsoleTitleW("极速无损音频提取与自动归档 v2.0")
    except Exception:
        pass


def main():
    _setup_console()
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

    for sub in PLATFORM_DIRS.values():
        (BASE_DIR / sub).mkdir(parents=True, exist_ok=True)

    if not preflight():
        log("\n[环境] 依赖不完整，请先按部署文档补齐后再运行。按回车退出。")
        input()
        return

    model = init_whisper_model()
    log("=" * 64)
    log(f"  极速无损音频提取 & 自动归档工具 v{VERSION}（常驻模式已就绪）")
    log("  特性：原生无损 FLAC | 自动中文命名(外文自动译) | 内嵌封面与歌名标签")
    log("  支持：B站 / 抖音 / TikTok（直接粘贴分享文案即可，无需手动删文字）")
    log(f"  归档根目录：{BASE_DIR}")
    log(f"  代理   ：{effective_proxy() or '系统默认网络（直连）'}")
    log(f"  Cookie ：{'B站登录凭证 已就绪' if _cookies_file_ready() else '未配置（B站不受影响，抖音/TikTok 可能受限）'}")
    log("  输入 q 退出程序")
    log("=" * 64)

    while True:
        try:
            user_in = input("\n请粘贴视频链接并回车 > ").strip()
        except (EOFError, KeyboardInterrupt):
            break
        if user_in.lower() in ("q", "quit", "exit"):
            break
        if user_in:
            try:
                process_url(model, user_in)
            except KeyboardInterrupt:
                log("\n[中断] 已跳过当前任务")
    log("\n已退出。")


if __name__ == "__main__":
    main()
