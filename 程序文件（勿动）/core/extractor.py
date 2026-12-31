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
VERSION = "3.1.0"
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
_ALLOWED_COOKIE_BROWSERS = ("edge", "chrome", "firefox", "safari", "brave")
_CHINA_DIRECT_DOMAINS = (
    "bilibili.com",
    "b23.tv",
    "bilivideo.com",
    "bilivideo.cn",
    "hdslb.com",
    "douyin.com",
    "iesdouyin.com",
    "douyinvod.com",
    "douyinpic.com",
    "snssdk.com",
    "bytedance.com",
    "music.163.com",
    "163cn.tv",
    "y.qq.com",
    "kugou.com",
    "kuwo.cn",
)


def is_china_direct_url(url: str) -> bool:
    """国内主流音视频与 CDN 域名默认直连，避免被本机海外代理触发风控/区域限制。"""
    u = (url or "").lower()
    return any(dom in u for dom in _CHINA_DIRECT_DOMAINS)


def get_active_cookie_browsers() -> list[str]:
    """返回当前生效的浏览器 Cookie 来源：开源代码默认 []，仅合并用户在本地 config.json 主动勾选的浏览器。"""
    out: list[str] = []
    for b in BROWSERS_FOR_COOKIES:
        bl = str(b).strip().lower()
        if bl in _ALLOWED_COOKIE_BROWSERS and bl not in out:
            out.append(bl)
    try:
        from core import storage as _storage
        cfg = _storage.load_config()
        user_browsers = cfg.get("cookie_browsers") or []
        if isinstance(user_browsers, list):
            for b in user_browsers:
                bl = str(b).strip().lower()
                if bl in _ALLOWED_COOKIE_BROWSERS and bl not in out:
                    out.append(bl)
    except Exception:
        pass
    return out


def reset_broken_browsers() -> None:
    _BROKEN_BROWSERS.clear()


def cookie_status_summary() -> dict:
    """返回当前本机 Cookie 状态摘要（仅返回安全统计，绝不回传敏感 Cookie 明文）。"""
    active_browsers = get_active_cookie_browsers()
    has_file = _cookies_file_ready()
    domains: set[str] = set()
    if has_file:
        try:
            for line in COOKIES_FILE.read_text(encoding="utf-8", errors="ignore").splitlines():
                line = line.strip()
                if not line or line.startswith("#"):
                    continue
                parts = line.split("\t")
                if len(parts) >= 7:
                    d = parts[0].lstrip(".").lower()
                    if "bilibili" in d:
                        domains.add("bilibili")
                    elif "douyin" in d:
                        domains.add("douyin")
                    elif "youtube" in d:
                        domains.add("youtube")
        except Exception:
            pass
    return {
        "has_cookies_file": has_file,
        "cookies_file_domains": sorted(domains),
        "cookie_browsers": active_browsers,
        "broken_browsers": sorted(_BROKEN_BROWSERS),
        "has_any_cookie": bool(has_file or active_browsers),
    }


def save_cookies_text(raw_text: str) -> dict:
    """保存用户主动粘贴的 Netscape cookies.txt 至本机隐藏缓存目录。"""
    text = (raw_text or "").strip()
    if not text:
        return clear_cookies_file()
    valid_lines = [
        ln for ln in text.splitlines()
        if ln.strip() and not ln.strip().startswith("#") and len(ln.split("\t")) >= 7
    ]
    if not valid_lines:
        return {"ok": False, "error": "格式无效：请粘贴标准 Netscape 格式的 cookies.txt 内容（每行 7 列制表符分隔）"}
    COOKIES_FILE.parent.mkdir(parents=True, exist_ok=True)
    header = "# Netscape HTTP Cookie File\n"
    body = text if text.startswith("#") else (header + text)
    COOKIES_FILE.write_text(body.rstrip() + "\n", encoding="utf-8")
    reset_broken_browsers()
    return {"ok": True, **cookie_status_summary()}


def clear_cookies_file() -> dict:
    try:
        if COOKIES_FILE.exists():
            COOKIES_FILE.unlink()
    except Exception:
        pass
    reset_broken_browsers()
    return {"ok": True, **cookie_status_summary()}


def cookie_variants():
    """按可靠性排序的 Cookie 方案：[(标签, 参数列表), ...]"""
    variants = []
    if _cookies_file_ready():
        variants.append(("cookies.txt", ["--cookies", str(COOKIES_FILE)]))
    for b in get_active_cookie_browsers():
        if b not in _BROKEN_BROWSERS:
            variants.append((b, ["--cookies-from-browser", b]))
    variants.append(("none", []))
    return variants


def _note_cookie_failure(tag: str, stderr: str) -> None:
    s = (stderr or "").lower()
    if tag in get_active_cookie_browsers() and ("dpapi" in s or "could not find" in s or "failed to decrypt" in s or "permission" in s):
        if tag not in _BROKEN_BROWSERS:
            _BROKEN_BROWSERS.add(tag)
            log(f"[Cookie] {tag} 直读不可用（浏览器加密保护或未安装），本次运行起跳过；建议导入 cookies.txt")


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


def _detect_macos_system_proxy() -> str:
    """读取 macOS 系统网络代理配置 (scutil --proxy)，仅在端口实际可达时启用。"""
    if sys.platform != "darwin":
        return ""
    try:
        res = subprocess.run(["scutil", "--proxy"], capture_output=True, text=True, timeout=3)
        if res.returncode != 0 or not res.stdout:
            return ""
        kv: dict[str, str] = {}
        for line in res.stdout.splitlines():
            if ":" not in line:
                continue
            k, _, v = line.partition(":")
            kv[k.strip()] = v.strip()
        for enable_key, host_key, port_key, scheme in (
            ("HTTPEnable", "HTTPProxy", "HTTPPort", "http"),
            ("HTTPSEnable", "HTTPSProxy", "HTTPSPort", "http"),
            ("SOCKSEnable", "SOCKSProxy", "SOCKSPort", "socks5"),
        ):
            if kv.get(enable_key) == "1":
                host = kv.get(host_key) or "127.0.0.1"
                port_s = kv.get(port_key) or ""
                if port_s.isdigit() and _port_open(host, int(port_s)):
                    return f"{scheme}://{host}:{port_s}"
    except Exception:
        pass
    return ""


def effective_proxy() -> str:
    """确定代理：环境变量 > Windows/macOS 系统代理 > 常见本地端口探测。都没有则直连。"""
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
    elif sys.platform == "darwin":
        mac_proxy = _detect_macos_system_proxy()
        if mac_proxy:
            _PROXY_CACHE = mac_proxy
            return _PROXY_CACHE

    for port in (7897, 7890, 10809, 10808, 2080, 1080, 8889):
        if _port_open("127.0.0.1", port):
            _PROXY_CACHE = f"http://127.0.0.1:{port}"
            return _PROXY_CACHE

    _PROXY_CACHE = ""
    return _PROXY_CACHE


def _net_args() -> list:
    p = effective_proxy()
    return ["--proxy", p] if p else []


def _net_args_for(url: str) -> list:
    """按目标网站智能决定代理：B站/抖音等国内站默认直连，YouTube/SoundCloud/TikTok 自动走代理。"""
    if is_china_direct_url(url):
        return []
    return _net_args()


def expand_short_url(url: str, timeout: float = 8.0) -> str:
    """将 b23.tv / v.douyin.com / 163cn.tv 等短链 302 还原为真实长链接，失败时原样返回。"""
    u = (url or "").strip().rstrip("，。,.、）)】]\"'")
    if not u.startswith(("http://", "https://")):
        return u
    low = u.lower()
    short_hosts = ("b23.tv/", "v.douyin.com/", "163cn.tv/", "c6.y.qq.com/", "youtu.be/")
    if not any(h in low for h in short_hosts):
        return u
    try:
        req = urllib.request.Request(
            u,
            headers={
                "User-Agent": (
                    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
                    "(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
                ),
                "Accept-Language": "zh-CN,zh;q=0.9",
            },
        )
        use_proxy = not is_china_direct_url(u)
        handlers = []
        if use_proxy and effective_proxy():
            p = effective_proxy()
            handlers.append(urllib.request.ProxyHandler({"http": p, "https": p}))
        else:
            handlers.append(urllib.request.ProxyHandler({}))
        opener = urllib.request.build_opener(*handlers)
        with opener.open(req, timeout=timeout) as resp:
            final_url = (resp.geturl() or "").strip()
            if final_url.startswith(("http://", "https://")):
                # 清理 B站 / 抖音追踪参数，保留干净主体链接（含 ?p= 分P参数）
                if "bilibili.com/video/" in final_url.lower():
                    parsed = urllib.parse.urlsplit(final_url)
                    qs = urllib.parse.parse_qs(parsed.query)
                    p_arg = f"?p={qs['p'][0]}" if qs.get("p") else ""
                    return f"{parsed.scheme}://{parsed.netloc}{parsed.path}{p_arg}"
                return final_url
    except Exception:
        pass
    return u


def extract_share_copy_hint(raw_text: str) -> str:
    """从抖音/B站等 App 复制的分享文案中提取干净歌名/视频标题，便于直抓受限时一键全网搜同名无损音源。"""
    s = (raw_text or "").strip()
    if not s:
        return ""
    # 去掉全部 URL
    s = re.sub(r"https?://[^\s\u4e00-\u9fff]+", " ", s)
    # 优先提取 B 站分享文案中的【标题】或书名号《歌名》
    m_book = re.search(r"《([^》]{1,60})》", s)
    if m_book:
        cand = m_book.group(1).strip()
        if cand and "抖音" not in cand and "哔哩" not in cand:
            return cand
    # 去掉抖音口令固定噪声
    s = re.sub(r"^\s*\d+(?:\.\d+)?\s*", "", s)
    s = re.sub(r"(?:复制打开抖音|长按复制此条消息|打开抖音搜索|直接观看视频|看看【[^】]*作品】|点击链接直接打开|复制此链接|打开B站|打开哔哩哔哩)[，,。.！!：:\s]*", " ", s)
    s = re.sub(r"\b\d{2}/\d{2}\b", " ", s)
    s = re.sub(r"[A-Za-z0-9@._/\-]{4,}:/\s*", " ", s)
    s = re.sub(r"#\S+", " ", s)
    s = re.sub(r"【([^】]{2,80})】", r" \1 ", s)
    s = re.sub(r"\s+", " ", s).strip(" -—|·，,。.!！?？~～@")
    # 过滤掉纯乱码口令残片
    if len(s) < 2 or re.fullmatch(r"[A-Za-z0-9@._/\-\s]+", s) and len(s) <= 12:
        return ""
    return s[:60]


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
    url = expand_short_url(url)
    ytc = yt_cmd()
    if not ytc:
        return f"未命名音频_{int(time.time())}"

    ssl_hit = False
    net = _net_args_for(url)
    for tag, cv in cookie_variants():
        cmd = ytc + ["--no-playlist", "--no-warnings", "--get-title"] + net + cv + [url]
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
                ytc + ["--no-playlist", "--no-warnings", "--get-title", "--no-check-certificate"] + net + [url],
                timeout=TITLE_TIMEOUT,
            )
            out = (res.stdout or "").strip()
            if res.returncode == 0 and out:
                return out.splitlines()[0].strip()
        except subprocess.TimeoutExpired:
            pass
    return f"未命名音频_{int(time.time())}"


def _fetch_bilibili_view_meta(url: str) -> dict | None:
    """B站公开 view 接口毫秒级获取标题、UP主与封面，避免等待慢速 yt-dlp 或受代理风控影响。"""
    m_bv = re.search(r"(BV[0-9A-Za-z]{10})", url)
    if not m_bv:
        return None
    bvid = m_bv.group(1)
    try:
        api = f"https://api.bilibili.com/x/web-interface/view?bvid={bvid}"
        headers = {"Referer": "https://www.bilibili.com/"}
        bc = bilibili_cookie_string()
        if bc:
            headers["Cookie"] = bc
        raw = _http_get_bytes(api, timeout=8.0, use_proxy=False, headers=headers)
        payload = json.loads(raw.decode("utf-8", "ignore"))
        data = payload.get("data") or {}
        if payload.get("code") == 0 and data.get("title"):
            return {
                "title": str(data.get("title") or "").strip(),
                "uploader": str((data.get("owner") or {}).get("name") or "").strip(),
                "thumbnail": str(data.get("pic") or "").strip(),
                "duration": int(data.get("duration") or 0),
                "pages": data.get("pages") or [],
                "bvid": bvid,
            }
    except Exception:
        pass
    return None


def get_video_meta(url: str) -> dict:
    """一次性抓取视频标题、作者/UP主与高清封面链接，并对纯外文标题自动翻译为中文"""
    url = expand_short_url(url)
    info = {}
    if detect_platform(url) == "01_Bilibili":
        bili_fast = _fetch_bilibili_view_meta(url)
        if bili_fast:
            info = bili_fast

    ytc = yt_cmd()
    net = _net_args_for(url)
    if not info and ytc:
        ssl_hit = False
        for tag, cv in cookie_variants():
            cmd = (
                ytc
                + ["--no-playlist", "--no-warnings", "--skip-download", "--dump-single-json"]
                + net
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
                    + net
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
) -> tuple[str, bool]:
    """
    输出带完整中文元数据与封面的最高无损 FLAC：
    - 源本来就是 FLAC 流时比特级直拷，绝不二次编码
    - 有损源无损封装为 FLAC
    返回: (orig_codec, is_direct_lossless_copy)
    """
    ff = resolve_tool("ffmpeg") or "ffmpeg"
    orig_codec = (_audio_codec(src) or src.suffix.lstrip(".")).lower()
    is_flac_stream = src.suffix.lower() == ".flac" or orig_codec == "flac"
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
            return orig_codec or "flac", True
        if _run_enc(["-c:a", "copy"], attach_cover=False):
            return orig_codec or "flac", True
        log("[封装] 直拷写入标签失败，改为重新无损封装")

    # 其次：无损封装为 FLAC + 写入标签（含封面）
    flac_enc = ["-c:a", "flac", "-compression_level", "0"]
    if has_cover and _run_enc(flac_enc, attach_cover=True):
        return orig_codec, is_flac_stream
    if _run_enc(flac_enc, attach_cover=False):
        return orig_codec, is_flac_stream

    # 终极兜底：如果本来就是 .flac 直接移动
    if src.suffix.lower() == ".flac":
        shutil.move(str(src), str(dst))
        return orig_codec or "flac", True
    return orig_codec, False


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
                orig_codec, direct_copy = _to_flac(src, final_flac, title=safe_name, artist=artist, album=album_name, cover=cover)
                if final_flac.exists() and final_flac.stat().st_size > 1024:
                    try:
                        (work_dir / ".orig_codec").write_text(f"{orig_codec}|{'copy' if direct_copy else 'repack'}\n", encoding="utf-8")
                    except Exception:
                        pass
                    return final_flac, cover
            log("[提取] BBDown 未取得音频，转用 yt-dlp 兜底...")

        # 2. 抖音 / TikTok / B站兜底：yt-dlp 8 线程直抽最高音频流（国内站默认直连）
        log("[提取] 使用 yt-dlp 多线程直抽最高音质流...")
        ytc = yt_cmd()
        if not ytc:
            raise RuntimeError("未找到 yt-dlp，请先安装。")

        out_tpl = str(temp_dir / "raw_audio.%(ext)s")
        net = _net_args_for(url)
        stem = (
            ytc
            + ["-f", "bestaudio/best", "-N", "8", "--no-playlist", "--no-warnings", "-o", out_tpl]
            + net
        )
        ok = False
        ssl_hit = False
        last_stderr = ""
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
            last_stderr = res.stderr or last_stderr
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
            low_err = last_stderr.lower()
            if platform == "02_Douyin" or "fresh cookies" in low_err or "cookies are needed" in low_err:
                raise RuntimeError("抖音需要 Cookie 才能直抓原链：请在下方开启「本机浏览器 Cookie / 导入 cookies.txt」后重试，或一键搜同名无损音源。")
            raise RuntimeError("音频提取失败：请检查链接是否有效、是否为私密/会员视频，或网络与 Cookie 状态。")

        orig_codec, direct_copy = _to_flac(src, final_flac, title=safe_name, artist=artist, album=album_name, cover=cover)
        if not final_flac.exists():
            raise RuntimeError("FLAC 封装失败（ffmpeg 未正确返回）。")
        try:
            (work_dir / ".orig_codec").write_text(f"{orig_codec}|{'copy' if direct_copy else 'repack'}\n", encoding="utf-8")
        except Exception:
            pass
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
    orig_codec = ""
    direct_mode = ""
    marker = work_dir / ".orig_codec"
    if marker.exists():
        try:
            raw_m = marker.read_text(encoding="utf-8").strip()
            parts = raw_m.split("|", 1)
            orig_codec = parts[0].strip()
            direct_mode = parts[1].strip() if len(parts) > 1 else ""
            marker.unlink(missing_ok=True)
        except Exception:
            pass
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
        if orig_codec:
            f.write(f"OrigCodec: {orig_codec}{(' (' + direct_mode + ')') if direct_mode else ''}\n")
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


_NOISE_BRACKET_RE = re.compile(
    r"[【\[][^】\]]*(?:无损|Hi-?Res|FLAC|SQ|HQ|4K|HD|MV|PV|完整版|纯享|现场|Live|音频|歌单|推荐|循环|歌词|动态|音质|伴奏|翻唱|原唱|高音质|录音棚|黑胶|杜比|全景声|官方|Official|Audio|Lyrics|Music)[^】\]]*[】\]]",
    re.I,
)
_NOISE_SUFFIX_RE = re.compile(
    r"(?:\s*[|｜/]\s*.*$|\s*[“\"「『].*?[”\"」』].*$|\s*(?:4K画质|高清画质|高音质|无损音质|真·?Hi-?Res.*|百万豪装.*|8D环绕.*|完整版|纯享版|官方MV|Official\s+MV).*$)",
    re.I,
)
_DJ_SPEED_RE = re.compile(r"\s*(?:dj\s*)?[\(（]?\s*0\.\d+x?\s*降速\s*[\)）]?|\s*dj版?", re.I)
_GENERIC_UPLOADER_RE = re.compile(
    r"(?:音乐馆|音乐台|音乐社|音乐站|音乐俱乐部|music|fm|radio|搬运|推荐|歌单|合集|无损|音质|剪辑|影视|官方频道|小站|电台|听歌|频道)",
    re.I,
)


_TRAD_TO_SIMP = str.maketrans(
    "曉壞鐵夢憶醬樂詞愛歲風雲飛龍鳳華國語書畫詩聽說讀寫開關門間時間長無為與從來進過還這點對會發經紀總給結絲線絕續紅綠藍黃銀銅鐵錦繡雙隻麗潔淨靜動變傳體優傷殘餘歸離別棄獨孤淚嘆歡喜憂傷懷戀願夢醒醉煙霧霜雪雨露電雷聲響韻調曲詞譜彈唱錄製輯選專單實錄現場版權免費歲月滄桑塵埃落盡曉暉晨曦暮靄蒼穹星辰銀河輪迴緣盡塵緣舊夢殘陽餘暉楓葉櫻花蘭草竹韻梅雪鶴鳴鳳簫劍俠江湖風華絕代傾城傾國紅顏薄命",
    "晓坏铁梦忆酱乐词爱岁风云飞龙凤华国语书画诗听说读写开关门间时间长无为与从来进过还这点对会发经纪总给结丝线绝续红绿蓝黄银铜铁锦绣双只丽洁净静动变传体优伤残余归离别弃独孤泪叹欢喜忧伤怀恋愿梦醒醉烟雾霜雪雨露电雷声响韵调曲词谱弹唱录制辑选专单实录现场版权免费岁月沧桑尘埃落尽晓晖晨曦暮霭苍穹星辰银河轮回缘尽尘缘旧梦残阳余晖枫叶樱花兰草竹韵梅雪鹤鸣凤箫剑侠江湖风华绝代倾城倾国红颜薄命",
)

_IP_ARTIST_ALIASES: list[tuple[tuple[str, ...], list[str]]] = [
    (("崩坏星穹铁道", "星穹铁道", "honkaistarrail"), ["HOYO-MiX", "崩坏星穹铁道", "星穹铁道", "Honkai"]),
    (("原神", "genshin"), ["HOYO-MiX", "原神", "Genshin"]),
    (("崩坏3", "崩坏三", "honkaiimpact"), ["HOYO-MiX", "崩坏3", "Honkai"]),
    (("绝区零", "zenless"), ["HOYO-MiX", "Sān-Z", "三Z", "绝区零", "Zenless"]),
    (("鸣潮", "wutheringwaves"), ["鸣潮", "库洛", "Wuthering", "Kuro"]),
    (("明日方舟", "arknights"), ["塞壬唱片", "MSR", "Monster Siren", "明日方舟", "Arknights"]),
]

_COVER_OR_INST_RE = re.compile(r"(?:伴奏|纯音乐|instrumental|karaoke|和声伴奏|cover|翻唱|dj版|节奏版)", re.I)


def _to_simplified_norm(s: str) -> str:
    return (s or "").translate(_TRAD_TO_SIMP)


def _norm_compare(s: str) -> str:
    s2 = _to_simplified_norm(s)
    return re.sub(r"[\s\-—–_·•.,，。!！?？'\"《》「」『』()（）\[\]【】:：]+", "", s2.lower())


def _expand_artist_aliases(title: str, artist: str) -> list[str]:
    """针对游戏原声/知名IP扩展官方发行厂牌别名（如 崩坏星穹铁道 -> HOYO-MiX）。"""
    combined = _norm_compare(f"{title} {artist}")
    out: list[str] = []
    if artist:
        out.append(artist.strip())
    for triggers, aliases in _IP_ARTIST_ALIASES:
        if any(_norm_compare(tr) in combined for tr in triggers):
            for al in aliases:
                if al not in out:
                    out.append(al)
    return out


def _is_generic_uploader(name: str) -> bool:
    s = (name or "").strip()
    if not s or len(s) > 28:
        return True
    return bool(_GENERIC_UPLOADER_RE.search(s))


def parse_candidate_title(raw_title: str, uploader: str = "") -> tuple[str, str]:
    """
    从 B 站 / YouTube / SoundCloud 候选视频标题中精准解析 (歌名, 歌手)。
    示例：
      - "【Hi-Res无损】《辞九门回忆-邓寓君(等什么君)》| “百听不厌的古风..." -> ("辞九门回忆", "邓寓君(等什么君)")
      - "【无损音质】等什么君(邓寓君)《辞九门回忆》4K画质..." -> ("辞九门回忆", "等什么君(邓寓君)")
      - "辞九门回忆 - 邓寓君【真·Hi-Res无损音质】" -> ("辞九门回忆", "邓寓君")
      - "王唯旖《舍得（《双世宠妃》片尾曲）》百万豪装录音棚大声听" -> ("舍得", "王唯旖")
    """
    raw = (raw_title or "").strip()
    if not raw:
        return "", ""

    # 1) 先清理常见营销方括号标签与竖线后的长简介
    cleaned = _NOISE_BRACKET_RE.sub(" ", raw)
    cleaned = re.sub(r"[【\[]\s*[】\]]", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned).strip()

    title = ""
    artist = ""

    # 2) 优先提取最外层成对书名号 《...》（支持嵌套如 《舍得（《双世宠妃》片尾曲）》）
    book_start = cleaned.find("《")
    book_end = -1
    if book_start != -1:
        depth = 0
        for idx in range(book_start, len(cleaned)):
            ch = cleaned[idx]
            if ch == "《":
                depth += 1
            elif ch == "》":
                depth -= 1
                if depth == 0:
                    book_end = idx
                    break
    if book_start != -1 and book_end > book_start + 1:
        inside = cleaned[book_start + 1 : book_end].strip()
        before = cleaned[:book_start].strip(" -—–|｜·•:：")
        after = cleaned[book_end + 1 :].strip(" -—–|｜·•:：")
        # 去掉前缀里残留的方括号标签
        before = re.sub(r"^[【\[][^】\]]+[】\]]\s*", "", before).strip(" -—–|｜·•:：")
        after = _NOISE_SUFFIX_RE.sub("", after).strip(" -—–|｜·•:：")
        after = re.sub(r"^[【\[][^】\]]+[】\]]\s*", "", after).strip(" -—–|｜·•:：")

        # 书名号内自带 "歌名-歌手"（例如 《辞九门回忆-邓寓君(等什么君)》）
        m_in = re.match(r"^([^—–\-]{1,36}?)\s*[-—–]\s*([^—–\-]{1,36})$", inside)
        if m_in:
            title = m_in.group(1).strip()
            artist = m_in.group(2).strip()
        else:
            # 去掉书名号内部括号里的影视片尾曲说明，例如 舍得（《双世宠妃》片尾曲）
            title = re.sub(r"[（(][^）)]*(?:片尾曲|主题曲|插曲|OST|原声|翻唱|Cover)[^）)]*[）)]", "", inside, flags=re.I).strip() or inside
            if before and len(before) <= 26 and not _is_generic_uploader(before) and not re.search(r"[“\"「『]", before):
                artist = before
            elif after and len(after) <= 26 and not _is_generic_uploader(after) and not re.search(r"[“\"「『]", after):
                artist = re.split(r"[\s|｜/，,]", after)[0].strip()
    else:
        # 3) 无书名号：去掉尾部引文/画质描述，按 " - " 或 "-" 切分歌名与歌手
        base = _NOISE_SUFFIX_RE.sub("", cleaned).strip(" -—–|｜·•")
        base = re.sub(r"^[【\[][^】\]]+[】\]]\s*", "", base).strip(" -—–|｜·•")
        base_no_dj = _DJ_SPEED_RE.sub("", base).strip(" -—–|｜·•")
        parts = re.split(r"\s+[-—–]\s+|\s*[|｜]\s*", base_no_dj, maxsplit=1)
        if len(parts) < 2:
            parts = re.split(r"\s*[-—–]\s*", base_no_dj, maxsplit=1)
        if len(parts) == 2 and parts[0].strip() and parts[1].strip():
            p1, p2 = parts[0].strip(), parts[1].strip()
            # 清理歌手字段后面可能粘着的附加说明
            p2 = re.split(r"\s+(?:4K|HD|MV|Live|完整版|纯享|无损|Hi-?Res)", p2, maxsplit=1, flags=re.I)[0].strip()
            title, artist = p1, p2
        else:
            title = base_no_dj or base

    title = _DJ_SPEED_RE.sub("", title).strip(" -—–|｜·•《》「」\"'")
    artist = artist.strip(" -—–|｜·•《》「」\"'")
    if len(artist) > 30:
        artist = ""
    if not artist and uploader and not _is_generic_uploader(uploader):
        artist = uploader.strip()
    return title, artist


_VERSION_PAREN_RE = re.compile(
    r"[（(][^）)]*(?:DJ|阿泽|降速|加速|版|翻唱|Cover|Remix|Live|现场|伴奏|纯享|完整|高音质|无损|片尾曲|主题曲|插曲|OST|原声|0\.\d+x|1\.\d+x|8D|环绕)[^）)]*[）)]",
    re.I,
)


def strip_version_tags(title: str, artist: str = "") -> tuple[str, str]:
    """剥离 (DJ阿泽版)、0.9x降速、片尾曲 等修饰后缀，还原最适合查官方专辑封面与原歌词的干净 (原曲名, 原唱)。"""
    t = (title or "").strip()
    a = (artist or "").strip()
    if a in ("B站", "抖音", "TikTok", "其它", "提取归档", "本地导入", "01_B站", "04_其它"):
        a = ""
    # 若标题本身含 "歌名 - 歌手" 且清理后括号为空（如 "青衣 () - 草帽酱"）
    m_corner = re.search(r"「([^「」]{1,36})」", t)
    if m_corner and ("EP" in t.upper() or "PV" in t.upper() or "OST" in t.upper() or "《" in t):
        t = m_corner.group(1).strip()
    t = _NOISE_BRACKET_RE.sub(" ", t)
    t = _VERSION_PAREN_RE.sub(" ", t)
    t = _DJ_SPEED_RE.sub(" ", t)
    t = re.sub(r"[（(]\s*[）)]", " ", t)
    # 若标题形如 "青衣 - 草帽酱"，把后面自带的歌手拆出来
    m_dash = re.match(r"^([^—–\-]{1,32}?)\s*[-—–]\s*([^—–\-]{1,24})$", t.strip())
    if m_dash:
        left_t, right_a = m_dash.group(1).strip(), m_dash.group(2).strip()
        if left_t and right_a and not _is_generic_uploader(right_a):
            t = left_t
            if not a or _is_generic_uploader(a) or "音樂" in a or "音乐" in a:
                a = right_a
    t = re.sub(r"[《》「」『』]", " ", t)
    t = re.sub(r"\s+", " ", t).strip(" -—–|｜·•:：")

    # 清理歌手里的 DJ / 混音搭档，保留主原唱（例如 "草帽酱、DJ 阿泽" -> "草帽酱"；"邓寓君(等什么君)" -> "邓寓君"）
    a_clean = re.sub(r"[、,，/&+]\s*DJ[\s\S]*$", "", a, flags=re.I).strip()
    a_clean = re.sub(r"^DJ\s*[^、,，/&+]+[、,，/&+]\s*", "", a_clean, flags=re.I).strip()
    a_clean = re.sub(r"[（(][^）)]*[）)]", "", a_clean).strip()
    if _is_generic_uploader(a_clean):
        a_clean = ""
    return t or (title or "").strip(), a_clean


def _score_official_match(
    q_title: str,
    q_artist: str,
    cand_title: str,
    cand_artist: str,
    cand_album: str = "",
    artist_aliases: list[str] | None = None,
    require_artist_when_known: bool = True,
) -> float:
    nt_q = _norm_compare(q_title)
    nt = _norm_compare(cand_title)
    # 兼容 "拂晓 Proi Proi" 或 "拂曉 (和聲伴奏)" 的主标题前缀匹配
    nt_head = _norm_compare(re.split(r"[\(（\[【]", cand_title or "", maxsplit=1)[0])
    if not nt_q or not nt:
        return 0.0
    if nt == nt_q or nt_head == nt_q:
        score = 100.0
    elif nt_q in nt and len(nt_q) >= 2 and (len(nt_q) / max(1, len(nt))) >= 0.45:
        score = 86.0
    elif nt in nt_q and len(nt) >= 2 and (len(nt) / max(1, len(nt_q))) >= 0.7:
        score = 74.0
    else:
        return 0.0

    # 校验歌手 / 专辑 IP 一致性，彻底防止同名不同歌手错配（如 崩坏星穹铁道《拂晓》错配成 王忆灵《拂晓》）
    aliases = [a for a in (artist_aliases or ([q_artist] if q_artist else [])) if _norm_compare(a)]
    cand_who = _norm_compare(f"{cand_artist} {cand_album}")
    artist_matched = False
    if aliases:
        for al in aliases:
            nal = _norm_compare(al)
            if nal and len(nal) >= 2 and (nal in cand_who or (cand_artist and _norm_compare(cand_artist) in nal)):
                artist_matched = True
                break
        if artist_matched:
            score += 36.0
        elif require_artist_when_known:
            # 带有明确歌手或游戏 IP 时，如果候选的歌手和专辑都完全不沾边，直接拒绝！
            return 0.0

    # 优先原唱版，轻度降权伴奏/翻唱/DJ版
    if _COVER_OR_INST_RE.search(cand_title or ""):
        score -= 22.0
    return score


def search_official_covers(title: str, artist: str = "", limit: int = 6, strict: bool = True) -> list[dict]:
    """
    多源检索官方 1:1 高清原版专辑封面（Apple Music CN/TW/HK/US + Deezer + MusicBrainz）。
    内置繁简归一化、知名游戏厂牌别名扩展（如 崩坏星穹铁道 -> HOYO-MiX）与歌手/IP 强一致性校验，
    彻底杜绝同名异人错配。
    """
    clean_t, clean_a = strip_version_tags(title, artist)
    if not clean_t:
        return []
    aliases = _expand_artist_aliases(title, clean_a)

    query_pairs: list[tuple[str, str]] = []
    # 如果识别出 HOYO-MiX 等官方厂牌别名，优先拿厂牌名查（命中率最高！）
    for al in aliases[:2]:
        if al and (clean_t, al) not in query_pairs:
            query_pairs.append((clean_t, al))
    if clean_a and (clean_t, clean_a) not in query_pairs:
        query_pairs.append((clean_t, clean_a))
    # 仅在没有明确歌手或非严格手选模式时才加裸歌名查询，但依然受强一致性校验保护
    if not aliases or not strict:
        query_pairs.append((clean_t, ""))

    results: list[dict] = []
    seen_urls: set[str] = set()

    def _add_candidate(c_title: str, c_artist: str, c_album: str, c_url: str, src: str, base_bonus: float = 0.0) -> None:
        if not c_url or c_url in seen_urls:
            return
        sc = _score_official_match(
            clean_t,
            clean_a,
            c_title,
            c_artist,
            cand_album=c_album,
            artist_aliases=aliases,
            require_artist_when_known=strict,
        )
        if strict and sc < 72.0:
            return
        if not strict and sc <= 0:
            return
        seen_urls.add(c_url)
        results.append(
            {
                "title": c_title or clean_t,
                "artist": c_artist or clean_a,
                "album": c_album or "",
                "cover_url": c_url,
                "source": src,
                "score": round(sc + base_bonus, 1),
            }
        )

    # 1) Apple Music / iTunes（TW / HK / CN / US：繁简归一化后 TW/HK 对华语与米哈游 OST 命中极稳）
    for qt, qa in query_pairs[:3]:
        term = f"{qt} {qa}".strip() if qa and qa not in qt else qt
        for country in ("TW", "HK", "CN", "US"):
            try:
                api = (
                    f"https://itunes.apple.com/search?term={urllib.parse.quote(term)}"
                    f"&media=music&entity=song&limit=6&country={country}"
                )
                raw = _http_get_bytes(api, timeout=5.5, use_proxy=True)
                items = (json.loads(raw.decode("utf-8", "ignore")).get("results") or [])
                for it in items:
                    u = it.get("artworkUrl100") or ""
                    if not u:
                        continue
                    hi_u = re.sub(r"\d+x\d+bb\.", "600x600bb.", u)
                    _add_candidate(
                        (it.get("trackName") or "").strip(),
                        (it.get("artistName") or "").strip(),
                        (it.get("collectionName") or "").strip(),
                        hi_u,
                        "Apple Music",
                        base_bonus=6.0 if country in ("CN", "TW", "HK") else 3.0,
                    )
                if len(results) >= limit and any(r["score"] >= 130 for r in results):
                    break
            except Exception:
                continue
        if len(results) >= limit and any(r["score"] >= 130 for r in results):
            break

    # 2) Deezer 公开接口（免 Key，官方 500x500 / 1000x1000 正方形专辑封面，对华语网络热歌极准）
    if len(results) < limit:
        for qt, qa in query_pairs[:3]:
            term = f"{qt} {qa}".strip() if qa and qa not in qt else qt
            try:
                api = f"https://api.deezer.com/search?q={urllib.parse.quote(term)}&limit=6"
                raw = _http_get_bytes(api, timeout=5.5, use_proxy=True)
                items = (json.loads(raw.decode("utf-8", "ignore")).get("data") or [])
                for it in items:
                    alb = it.get("album") or {}
                    u = alb.get("cover_xl") or alb.get("cover_big") or alb.get("cover_medium") or ""
                    if not u:
                        continue
                    _add_candidate(
                        (it.get("title") or "").strip(),
                        ((it.get("artist") or {}).get("name") or "").strip(),
                        (alb.get("title") or "").strip(),
                        u,
                        "Deezer",
                        base_bonus=5.0,
                    )
                if len(results) >= limit:
                    break
            except Exception:
                continue

    # 3) MusicBrainz + Cover Art Archive（开源公益音乐数据库）
    if len(results) < 2:
        try:
            q_art = aliases[0] if aliases else clean_a
            mb_q = f'recording:"{clean_t}"' + (f' AND artist:"{q_art}"' if q_art else "")
            mb_url = f"https://musicbrainz.org/ws/2/recording/?query={urllib.parse.quote(mb_q)}&fmt=json&limit=4"
            raw = _http_get_bytes(mb_url, timeout=6.0, use_proxy=True)
            recs = (json.loads(raw.decode("utf-8", "ignore")).get("recordings") or [])
            for rec in recs:
                r_title = (rec.get("title") or "").strip()
                ac = rec.get("artist-credit") or []
                r_artist = "".join((x.get("name") or "") + (x.get("joinphrase") or "") for x in ac if isinstance(x, dict)).strip()
                for rel in (rec.get("releases") or [])[:2]:
                    rel_id = rel.get("id")
                    if not rel_id:
                        continue
                    caa_url = f"https://coverartarchive.org/release/{rel_id}/front-500"
                    _add_candidate(r_title, r_artist, (rel.get("title") or "").strip(), caa_url, "MusicBrainz", base_bonus=1.0)
                    if len(results) >= limit:
                        break
        except Exception:
            pass

    results.sort(key=lambda x: -x["score"])
    return results[:limit]


def lookup_itunes_track_meta(title: str, artist: str = "", strict: bool = True) -> dict | None:
    """
    多源查找官方 1:1 高清封面与标准歌名/歌手（Apple Music + Deezer + MusicBrainz）。
    strict=True 时严格核验返回歌名相关性，避免把歌词或无关词错配成别的歌。
    """
    hits = search_official_covers(title, artist, limit=3, strict=strict)
    if not hits:
        return None
    best = hits[0]
    return {
        "title": best["title"],
        "artist": best["artist"],
        "cover_url": best["cover_url"],
        "source": best["source"],
    }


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

    # 4) 仅对确切分享链接或严格匹配歌名的查询补齐 iTunes 600x600 官方封面，防止歌词误匹配无关歌曲
    if query and not cover_url:
        it_meta = lookup_itunes_track_meta(title, artist, strict=not bool(source_app))
        if it_meta:
            cover_url = it_meta.get("cover_url") or ""
            if not artist and it_meta.get("artist"):
                artist = it_meta["artist"]

    return {
        "title": title,
        "artist": artist,
        "cover_url": cover_url,
        "query": query,
        "source_app": source_app,
        "is_music_share": bool(source_app),
        "exact_match": bool(source_app),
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
    """当勾选「提取全部分 P / 合集」时，将 B 站多 P 视频（含 b23.tv 短链）或专辑链接展开为单曲任务列表"""
    url = expand_short_url(url)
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

        # 构建任务队列（支持 b23.tv / v.douyin.com 短链展开 + 多链接批量 + 多 P 合集展开）
        queue_items = []
        for u in urls:
            u = expand_short_url(u.rstrip("，。,.、）)】]\"'"))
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
                authorized_cover_url = (ov.get("cover_url") or "").strip() if ov else ""
                if ov and ov.get("title"):
                    zh_ov = translate_to_chinese(ov["title"])
                    meta["title"] = sanitize_filename(zh_ov, max_len=60)
                    meta["raw_title"] = ov["title"]
                if ov and ov.get("artist"):
                    meta["artist"] = ov["artist"]

                # 禁止将视频上传者频道名直接充当正式艺人
                if meta.get("artist") and _is_generic_uploader(meta["artist"]):
                    meta["artist"] = ""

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

                # 彻底取消视频缩略图自动充当正式专辑封面：仅在存在授权官方专辑封面 URL 时落盘并标记
                cover = None
                if authorized_cover_url:
                    cover = download_cover(authorized_cover_url, work_dir, referer=url)
                    if cover:
                        try:
                            (work_dir / ".cover_authorized").write_text(authorized_cover_url, encoding="utf-8")
                        except Exception:
                            pass
                        log("[封面] 已获取授权官方专辑封面 (cover.jpg)")
                else:
                    log("[封面] 跳过视频缩略图，待后续按正式发行版本匹配授权专辑封面或使用 LiquidMusic 默认封面")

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
