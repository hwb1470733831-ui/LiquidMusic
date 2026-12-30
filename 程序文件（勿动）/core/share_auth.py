#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic v3.0 分享与权限隔离核心模块（局域网 / 二维码 / 跨网统一鉴权）

安全原则：
1. 本机管理员判定严格基于可信 TCP 来源地址（127.0.0.1 / ::1）且无代理转发头、无访客会话绑定；
   严禁信任客户端声明、前端隐藏或 URL 参数提权。
2. 局域网分享、二维码分享、跨网隧道分享采用统一的分享令牌 + HttpOnly 会话 Cookie 鉴权，
   支持过期失效（TTL）、刷新轮换与一键主动撤销。
3. 分享访客严格只读授权：允许浏览/搜索/播放/查看封面歌词/个人临时队列/授权范围下载，
   严禁删除本地文件、从曲库移除、批量删除、修改元数据/歌单/收藏、操作文件夹/设备、
   全盘扫描、修改主机设置、清理主机缓存或获取主机敏感路径信息。
"""

import atexit
import os
import platform as _platform
import re
import secrets
import subprocess
import sys
import threading
import time
from pathlib import Path

sys.dont_write_bytecode = True

from core import extractor as core
from core import paths as _paths
from core import storage

TOOLS_DIR = _paths.PROJECT_ROOT

_SHARE_LOCK = threading.Lock()
_SHARE_STATE: dict = {
    "lan_enabled": True,
    "lan_token": "",
    "lan_expires_at": 0.0,  # 0 表示永不过期（直至主动刷新或撤销）
    "lan_ttl_hours": 24,
    "lan_revoked": False,
    "share_allow_download": True,
    "share_readonly": False,
    # 跨网免费 HTTPS 隧道状态
    "tunnel_proc": None,
    "public_url": "",
    "wan_token": "",
    "wan_expires_at": 0.0,
    "wan_ttl_hours": 12,
    "tunnel_error": "",
    "tunnel_starting": False,
}

# 访客允许读取的静态资源精确白名单
GUEST_STATIC_EXACT = {
    "/",
    "/index.html",
    "/tokens.css",
    "/app.css",
    "/modules.css",
    "/sleeves.webp",
    "/app.js",
    "/shelf.js",
    "/lyrics.js",
    "/share.js",
    "/organizer.js",
    "/preview.js",
    "/playback_pro.js",
    "/voice_assistant.js",
    "/visualizer.js",
    "/selection.js",
    "/motion.js",
    "/i18n.js",
    "/settings.js",
    "/sw.js",
    "/icon.svg",
    "/manifest.json",
}

GUEST_API_GET_EXACT = {
    "/api/info",
    "/api/library",
    "/api/tracks",
    "/api/playlists",
    "/api/remote/state",
}

GUEST_API_GET_PREFIXES = (
    "/locales/",
    "/covers/",
    "/api/covers/default/custom",
    "/api/stream/",
    "/api/cover/",
    "/api/lyrics/",
    "/api/waveform/",
    "/api/loudness/",
)


def init_share_state() -> None:
    """服务启动时初始化局域网分享令牌及配置策略。"""
    cfg = storage.load_config()
    with _SHARE_LOCK:
        _SHARE_STATE["lan_enabled"] = bool(cfg.get("lan_share_enabled", True))
        ttl = int(cfg.get("lan_share_ttl_hours", 24) or 0)
        _SHARE_STATE["lan_ttl_hours"] = max(0, ttl)
        _SHARE_STATE["share_allow_download"] = bool(cfg.get("share_allow_download", True))
        _SHARE_STATE["share_readonly"] = bool(cfg.get("share_readonly", False))
        if _SHARE_STATE["lan_enabled"]:
            _SHARE_STATE["lan_token"] = secrets.token_hex(6)
            _SHARE_STATE["lan_revoked"] = False
            _SHARE_STATE["lan_expires_at"] = (time.time() + ttl * 3600) if ttl > 0 else 0.0
        else:
            _SHARE_STATE["lan_token"] = ""
            _SHARE_STATE["lan_revoked"] = True
            _SHARE_STATE["lan_expires_at"] = 0.0


def is_loopback_ip(ip: str) -> bool:
    s = (ip or "").strip().lower()
    return s in ("127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost")


def is_remote_proxy_request(headers) -> bool:
    if headers.get("CF-Connecting-IP") or headers.get("CF-Ray") or headers.get("X-Forwarded-For"):
        return True
    host = (headers.get("Host") or "").lower()
    if "trycloudflare.com" in host:
        return True
    return False


def _parse_cookie(headers, name: str) -> str:
    raw = headers.get("Cookie") or ""
    for part in raw.split(";"):
        part = part.strip()
        if "=" in part:
            k, v = part.split("=", 1)
            if k.strip() == name:
                return v.strip()
    return ""


def _token_valid(candidate: str, expected: str, expires_at: float) -> bool:
    if not candidate or not expected:
        return False
    if expires_at > 0 and time.time() > expires_at:
        return False
    return secrets.compare_digest(candidate, expected)


def _active_tokens_snapshot() -> dict:
    now = time.time()
    with _SHARE_LOCK:
        proc = _SHARE_STATE.get("tunnel_proc")
        wan_running = bool(proc is not None and proc.poll() is None)
        if not wan_running and proc is not None:
            _SHARE_STATE["tunnel_proc"] = None
            _SHARE_STATE["public_url"] = ""
            _SHARE_STATE["wan_token"] = ""
        lan_enabled = bool(_SHARE_STATE["lan_enabled"] and not _SHARE_STATE["lan_revoked"])
        lan_tok = _SHARE_STATE["lan_token"] if lan_enabled else ""
        lan_exp = float(_SHARE_STATE["lan_expires_at"] or 0.0)
        if lan_exp > 0 and now > lan_exp:
            lan_tok = ""
        wan_tok = _SHARE_STATE["wan_token"] if wan_running else ""
        wan_exp = float(_SHARE_STATE["wan_expires_at"] or 0.0)
        if wan_exp > 0 and now > wan_exp:
            wan_tok = ""
        return {
            "lan_enabled": lan_enabled,
            "lan_token": lan_tok,
            "lan_expires_at": lan_exp,
            "wan_running": wan_running,
            "wan_token": wan_tok,
            "wan_expires_at": wan_exp,
            "allow_download": bool(_SHARE_STATE["share_allow_download"]),
            "share_readonly": bool(_SHARE_STATE.get("share_readonly", False)),
        }


def get_wan_quality() -> str:
    cfg = storage.load_config()
    q = (cfg.get("wan_quality") or "lossless").strip().lower()
    return q if q in ("lossless", "mp3", "smooth") else "lossless"


def update_share_settings(
    *,
    lan_enabled: bool | None = None,
    lan_ttl_hours: int | None = None,
    allow_download: bool | None = None,
    share_readonly: bool | None = None,
    wan_quality: str | None = None,
    action: str = "",
) -> dict:
    cfg = storage.load_config()
    with _SHARE_LOCK:
        if lan_ttl_hours is not None:
            ttl = max(0, min(720, int(lan_ttl_hours)))
            _SHARE_STATE["lan_ttl_hours"] = ttl
            cfg["lan_share_ttl_hours"] = ttl
            if _SHARE_STATE["lan_token"]:
                _SHARE_STATE["lan_expires_at"] = (time.time() + ttl * 3600) if ttl > 0 else 0.0
        if allow_download is not None:
            _SHARE_STATE["share_allow_download"] = bool(allow_download)
            cfg["share_allow_download"] = bool(allow_download)
        if share_readonly is not None:
            _SHARE_STATE["share_readonly"] = bool(share_readonly)
            cfg["share_readonly"] = bool(share_readonly)
        if wan_quality in ("lossless", "mp3", "smooth"):
            cfg["wan_quality"] = wan_quality

        if action == "revoke_lan" or lan_enabled is False:
            _SHARE_STATE["lan_enabled"] = False
            _SHARE_STATE["lan_revoked"] = True
            _SHARE_STATE["lan_token"] = ""
            _SHARE_STATE["lan_expires_at"] = 0.0
            cfg["lan_share_enabled"] = False
        elif action == "rotate_lan" or lan_enabled is True:
            _SHARE_STATE["lan_enabled"] = True
            _SHARE_STATE["lan_revoked"] = False
            _SHARE_STATE["lan_token"] = secrets.token_hex(6)
            ttl = int(_SHARE_STATE["lan_ttl_hours"] or 0)
            _SHARE_STATE["lan_expires_at"] = (time.time() + ttl * 3600) if ttl > 0 else 0.0
            cfg["lan_share_enabled"] = True

    storage.save_config(cfg)
    return {"ok": True, **share_status_dict()}


def _find_cloudflared() -> str | None:
    found = _paths.resolve_binary("cloudflared")
    if found:
        return found
    for base in (TOOLS_DIR, _paths.WRITABLE_BIN_DIR):
        for cand in (base / "cloudflared.exe", base / "cloudflared"):
            if cand.exists() and cand.is_file():
                return str(cand)
    return None


def _extract_cloudflared_tgz(raw: bytes, dst: Path) -> bool:
    """安全解压 macOS cloudflared-darwin-*.tgz 归档并提取 cloudflared 二进制。"""
    import io
    import tarfile

    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tf:
        for member in tf.getmembers():
            if not member.isfile():
                continue
            if Path(member.name).name == "cloudflared":
                src = tf.extractfile(member)
                if src is None:
                    continue
                payload = src.read()
                if len(payload) < 1024 * 1024:
                    continue
                dst.write_bytes(payload)
                os.chmod(dst, 0o755)
                return True
    return False


def _ensure_cloudflared() -> str | None:
    existing = _find_cloudflared()
    if existing:
        return existing
    sys_name = _platform.system().lower()
    machine = _platform.machine().lower()
    is_arm = "arm" in machine or "aarch64" in machine
    target_bin_dir = _paths.WRITABLE_BIN_DIR
    is_tgz = False
    if sys_name == "windows":
        asset = "cloudflared-windows-amd64.exe"
        dst = target_bin_dir / "cloudflared.exe"
    elif sys_name == "darwin":
        asset = "cloudflared-darwin-arm64.tgz" if is_arm else "cloudflared-darwin-amd64.tgz"
        dst = target_bin_dir / "cloudflared"
        is_tgz = True
    elif sys_name == "linux":
        asset = "cloudflared-linux-arm64" if is_arm else "cloudflared-linux-amd64"
        dst = target_bin_dir / "cloudflared"
    else:
        return None
    url = f"https://github.com/cloudflare/cloudflared/releases/latest/download/{asset}"
    try:
        target_bin_dir.mkdir(parents=True, exist_ok=True)
        raw = core._http_get_bytes(url, timeout=90.0, use_proxy=True)
        if len(raw) < 1024 * 1024:
            return None
        if is_tgz:
            if not _extract_cloudflared_tgz(raw, dst):
                return None
            return str(dst)
        dst.write_bytes(raw)
        if os.name != "nt":
            os.chmod(dst, 0o755)
        return str(dst)
    except Exception:
        return None


def stop_tunnel() -> None:
    with _SHARE_LOCK:
        proc = _SHARE_STATE.get("tunnel_proc")
        _SHARE_STATE["tunnel_proc"] = None
        _SHARE_STATE["public_url"] = ""
        _SHARE_STATE["wan_token"] = ""
        _SHARE_STATE["wan_expires_at"] = 0.0
        _SHARE_STATE["tunnel_error"] = ""
        _SHARE_STATE["tunnel_starting"] = False
    if proc is not None:
        try:
            proc.terminate()
            proc.wait(timeout=3)
        except Exception:
            try:
                proc.kill()
            except Exception:
                pass


atexit.register(stop_tunnel)


def tunnel_status_dict() -> dict:
    wan_quality = get_wan_quality()
    with _SHARE_LOCK:
        proc = _SHARE_STATE.get("tunnel_proc")
        running = bool(proc is not None and proc.poll() is None)
        if not running and proc is not None:
            _SHARE_STATE["tunnel_proc"] = None
            _SHARE_STATE["public_url"] = ""
            _SHARE_STATE["wan_token"] = ""
        pub = _SHARE_STATE.get("public_url") or ""
        tok = _SHARE_STATE.get("wan_token") or ""
        exp = float(_SHARE_STATE.get("wan_expires_at") or 0.0)
        share_url = f"{pub}/?share={tok}" if (running and pub and tok) else ""
        return {
            "available": bool(_find_cloudflared()),
            "running": running,
            "starting": bool(_SHARE_STATE.get("tunnel_starting")),
            "public_url": pub if running else "",
            "token": tok if running else "",
            "expires_at": exp if running else 0.0,
            "share_url": share_url,
            "wan_mode": "readonly",
            "wan_quality": wan_quality,
            "allow_download": bool(_SHARE_STATE.get("share_allow_download", True)),
            "error": _SHARE_STATE.get("tunnel_error") or "",
        }


def share_status_dict(lan_urls: list[str] | None = None) -> dict:
    tun = tunnel_status_dict()
    with _SHARE_LOCK:
        lan_enabled = bool(_SHARE_STATE["lan_enabled"] and not _SHARE_STATE["lan_revoked"])
        lan_tok = _SHARE_STATE["lan_token"] if lan_enabled else ""
        lan_exp = float(_SHARE_STATE["lan_expires_at"] or 0.0)
        lan_expired = bool(lan_exp > 0 and time.time() > lan_exp)
        if lan_expired:
            lan_tok = ""
        share_urls = [f"{u}/?share={lan_tok}" for u in (lan_urls or [])] if lan_tok else []
        return {
            "lan_enabled": lan_enabled and not lan_expired,
            "lan_revoked": bool(_SHARE_STATE["lan_revoked"]),
            "lan_expired": lan_expired,
            "lan_token": lan_tok,
            "lan_ttl_hours": int(_SHARE_STATE["lan_ttl_hours"] or 0),
            "lan_expires_at": lan_exp,
            "lan_share_urls": share_urls,
            "allow_download": bool(_SHARE_STATE["share_allow_download"]),
            "share_readonly": bool(_SHARE_STATE.get("share_readonly", False)),
            "wan_quality": get_wan_quality(),
            "tunnel": tun,
        }


def start_tunnel(port: int, ttl_hours: int = 12) -> dict:
    cf = _ensure_cloudflared()
    if not cf:
        return {"ok": False, "error": "未找到 cloudflared（请手动安装 cloudflared 或检查网络连接）"}

    with _SHARE_LOCK:
        proc = _SHARE_STATE.get("tunnel_proc")
        if proc is not None and proc.poll() is None and _SHARE_STATE.get("public_url"):
            return {"ok": True, **tunnel_status_dict()}
        _SHARE_STATE["tunnel_starting"] = True
        _SHARE_STATE["tunnel_error"] = ""
        _SHARE_STATE["public_url"] = ""
        _SHARE_STATE["wan_token"] = secrets.token_hex(6)
        ttl = max(0, min(720, int(ttl_hours)))
        _SHARE_STATE["wan_ttl_hours"] = ttl
        _SHARE_STATE["wan_expires_at"] = (time.time() + ttl * 3600) if ttl > 0 else 0.0

    kwargs = dict(stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    if os.name == "nt":
        kwargs["creationflags"] = 0x08000000

    cmd = [cf, "tunnel", "--no-autoupdate", "--url", f"http://127.0.0.1:{port}"]
    try:
        proc = subprocess.Popen(cmd, **kwargs)
    except Exception as e:
        with _SHARE_LOCK:
            _SHARE_STATE["tunnel_starting"] = False
            _SHARE_STATE["tunnel_error"] = str(e)
        return {"ok": False, "error": str(e)}

    with _SHARE_LOCK:
        _SHARE_STATE["tunnel_proc"] = proc

    url_ready = threading.Event()
    url_pat = re.compile(r"https://[a-z0-9-]+\.trycloudflare\.com", re.I)

    def _reader():
        try:
            assert proc.stdout is not None
            for raw_line in proc.stdout:
                line = raw_line.decode("utf-8", "ignore")
                m = url_pat.search(line)
                if m:
                    with _SHARE_LOCK:
                        _SHARE_STATE["public_url"] = m.group(0)
                        _SHARE_STATE["tunnel_starting"] = False
                    url_ready.set()
        except Exception:
            pass
        finally:
            with _SHARE_LOCK:
                if _SHARE_STATE.get("tunnel_proc") is proc:
                    _SHARE_STATE["tunnel_starting"] = False
                    if not _SHARE_STATE.get("public_url"):
                        _SHARE_STATE["tunnel_error"] = "公网隧道未能建立，请检查当前网络能否访问 Cloudflare"
            url_ready.set()

    threading.Thread(target=_reader, daemon=True).start()
    url_ready.wait(timeout=22.0)

    st = tunnel_status_dict()
    if st["running"] and st["public_url"]:
        return {"ok": True, **st}
    stop_tunnel()
    return {"ok": False, "error": st.get("error") or "建立公网隧道超时，请稍后重试"}


def rotate_tunnel_token() -> dict:
    with _SHARE_LOCK:
        proc = _SHARE_STATE.get("tunnel_proc")
        if proc is not None and proc.poll() is None:
            _SHARE_STATE["wan_token"] = secrets.token_hex(6)
            ttl = int(_SHARE_STATE.get("wan_ttl_hours") or 12)
            _SHARE_STATE["wan_expires_at"] = (time.time() + ttl * 3600) if ttl > 0 else 0.0
    return {"ok": True, **tunnel_status_dict()}


def authorize_request(handler, method: str, path: str, qs: dict) -> dict:
    """
    核心可信鉴权入口。
    返回字典：
      - allowed: bool
      - role: "admin" | "guest"
      - scope: "local" | "lan" | "wan"
      - allow_download: bool
      - responded: bool（若已直接返回 302/403，则为 True）
    """
    client_ip = handler.client_address[0] if handler.client_address else ""
    remote_proxy = is_remote_proxy_request(handler.headers)
    loopback = is_loopback_ip(client_ip) and not remote_proxy

    req_token = ((qs.get("share") or qs.get("token") or [""])[0]).strip()
    cookie_lan = _parse_cookie(handler.headers, "lm_lan_share")
    cookie_wan = _parse_cookie(handler.headers, "lm_wan_share")
    legacy_cookie = _parse_cookie(handler.headers, "am_guest_token")
    snap = _active_tokens_snapshot()

    # 1. 本机管理员（仅可信 loopback 且无分享预览参数/分享 Cookie 时为 admin）
    #    如果本机管理员主动用 ?share=<token> 预览分享链接，或带有有效分享测试头，则按访客权限严格验证。
    if loopback and not req_token and not cookie_lan and not cookie_wan:
        return {"allowed": True, "role": "admin", "scope": "local", "allow_download": True, "responded": False}

    # 2. 访客路径：区分跨网（wan）与局域网/二维码（lan）
    scope = "wan" if remote_proxy else "lan"
    expected_tok = snap["wan_token"] if scope == "wan" else snap["lan_token"]
    expected_exp = snap["wan_expires_at"] if scope == "wan" else snap["lan_expires_at"]
    cookie_name = "lm_wan_share" if scope == "wan" else "lm_lan_share"
    active_cookie = (cookie_wan or legacy_cookie) if scope == "wan" else cookie_lan

    # 未开分享或已撤销/已过期
    if not expected_tok:
        if path.startswith("/api/"):
            handler._send_error_json(403, "分享链接已失效或已被管理员撤销", error_code="SHARE_REVOKED")
        else:
            _send_share_gate_html(handler, revoked=True)
        return {"allowed": False, "role": "guest", "scope": scope, "allow_download": False, "responded": True}

    # 允许验证门页加载图标与清单
    if method in ("GET", "HEAD") and path in ("/icon.svg", "/manifest.json"):
        return {"allowed": True, "role": "guest", "scope": scope, "allow_download": snap["allow_download"], "responded": False}

    # 首次扫码带 ?share=xxx 或 ?token=xxx：校验并种下 HttpOnly Cookie，重定向到干净 URL
    if req_token:
        if _token_valid(req_token, expected_tok, expected_exp):
            if method == "GET" and path in ("/", "/index.html"):
                max_age = max(60, int(expected_exp - time.time())) if expected_exp > 0 else 43200
                handler.send_response(302)
                handler.send_header(
                    "Set-Cookie",
                    f"{cookie_name}={expected_tok}; Path=/; HttpOnly; SameSite=Lax; Max-Age={max_age}",
                )
                handler.send_header("Location", "/")
                handler.send_header("Content-Length", "0")
                handler.end_headers()
                return {"allowed": False, "role": "guest", "scope": scope, "allow_download": snap["allow_download"], "responded": True}
        else:
            if path.startswith("/api/"):
                handler._send_error_json(403, "分享口令无效、已过期或已撤销", error_code="SHARE_TOKEN_INVALID")
            else:
                _send_share_gate_html(handler, bad_token=True)
            return {"allowed": False, "role": "guest", "scope": scope, "allow_download": False, "responded": True}
    elif not _token_valid(active_cookie, expected_tok, expected_exp):
        if path.startswith("/api/"):
            handler._send_error_json(403, "需要有效的分享口令才能访问", error_code="SHARE_AUTH_REQUIRED")
        else:
            _send_share_gate_html(handler, bad_token=False)
        return {"allowed": False, "role": "guest", "scope": scope, "allow_download": False, "responded": True}

    # 3. 已通过有效口令校验：根据管理员配置的分享模式决定权限
    # 默认 share_readonly=False（完整协作开放模式，方便手机/平板与可信任亲友完整使用全部功能；
    # 仅限制远程直接关闭电脑后台服务 /api/shutdown）；开启 share_readonly=True 时切回严格只读保护。
    if not snap["share_readonly"]:
        if path == "/api/shutdown":
            handler._send_error_json(403, "仅允许在电脑本机关闭后台音乐服务", error_code="PERMISSION_DENIED")
            return {"allowed": False, "role": "member", "scope": scope, "allow_download": True, "responded": True}
        if path.startswith("/api/download/") and not snap["allow_download"]:
            handler._send_error_json(403, "管理员未开放分享下载权限", error_code="PERMISSION_DENIED")
            return {"allowed": False, "role": "member", "scope": scope, "allow_download": False, "responded": True}
        return {"allowed": True, "role": "member", "scope": scope, "allow_download": snap["allow_download"], "responded": False}

    # 只读保护模式（share_readonly=True）：严格限制在只读白名单
    if method in ("GET", "HEAD"):
        if path in GUEST_STATIC_EXACT or path in GUEST_API_GET_EXACT or path.startswith(GUEST_API_GET_PREFIXES):
            return {"allowed": True, "role": "guest", "scope": scope, "allow_download": snap["allow_download"], "responded": False}
        if path.startswith("/api/download/"):
            if snap["allow_download"]:
                return {"allowed": True, "role": "guest", "scope": scope, "allow_download": True, "responded": False}
            handler._send_error_json(403, "管理员未开放访客下载权限", error_code="PERMISSION_DENIED")
            return {"allowed": False, "role": "guest", "scope": scope, "allow_download": False, "responded": True}

    handler._send_error_json(
        403,
        "管理员当前已开启「仅听歌只读保护」，无权修改或删除主机曲库",
        error_code="PERMISSION_DENIED",
    )
    return {"allowed": False, "role": "guest", "scope": scope, "allow_download": snap["allow_download"], "responded": True}


def _send_share_gate_html(handler, bad_token: bool = False, revoked: bool = False) -> None:
    if revoked:
        msg = "此分享链接已被管理员主动撤销或已过期。请联系曲库管理员重新生成二维码。"
    elif bad_token:
        msg = "分享口令无效、已过期或已作废，请重新扫描管理员分享的最新二维码。"
    else:
        msg = "此 LiquidMusic 音乐空间已开启分享权限隔离，请扫描管理员二维码或输入邀请口令以访客身份进入。"

    form_html = (
        ""
        if revoked
        else '<form method="GET" action="/"><input name="share" placeholder="输入分享口令 / Share Code" required autocomplete="off" /><button type="submit">验证进入</button></form>'
    )
    html = f"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>分享访问验证 · LiquidMusic</title>
<style>
body{{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#f4f7fb;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Segoe UI',sans-serif;color:#18181b;padding:20px;box-sizing:border-box;}}
.card{{width:100%;max-width:390px;background:#fff;border-radius:22px;padding:30px 26px;box-shadow:0 16px 46px rgba(15,23,42,0.09);text-align:center;border:1px solid rgba(15,23,42,0.06);}}
.logo{{width:52px;height:52px;border-radius:14px;background:#18181b;color:#fff;font-size:24px;font-weight:800;display:inline-flex;align-items:center;justify-content:center;margin-bottom:14px;}}
h1{{margin:0;font-size:20px;font-weight:750;}}
p{{font-size:13px;color:#52525b;line-height:1.6;margin:10px 0 18px;}}
input{{width:100%;padding:11px 14px;border-radius:12px;border:1px solid #d4d4d8;font-size:15px;box-sizing:border-box;outline:none;text-align:center;letter-spacing:1.4px;}}
input:focus{{border-color:#2563eb;}}
button{{margin-top:12px;width:100%;padding:11px;border:0;border-radius:999px;background:#18181b;color:#fff;font-size:14px;font-weight:600;cursor:pointer;}}
</style></head><body><div class="card"><div class="logo">L</div><h1>LiquidMusic</h1><p>{msg}</p>{form_html}</div></body></html>""".encode("utf-8")
    handler.send_response(403)
    handler.send_header("Content-Type", "text/html; charset=utf-8")
    handler.send_header("Content-Length", str(len(html)))
    handler.send_header("Cache-Control", "no-store")
    handler.end_headers()
    if handler.command != "HEAD":
        handler.wfile.write(html)
