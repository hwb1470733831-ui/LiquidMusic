#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
LiquidMusic v3.1 歌曲信息识别、音频指纹交叉验证与授权元数据核心模块

核心原则：
1. 禁止直接将视频上传者作为歌曲艺人；禁止直接将完整视频标题作为正式歌曲名称。
2. 自动清理空括号、平台宣传语、无意义编号、画质标识、频道名及无关标签，保留 Live/Cover/Remix/伴奏/翻唱等有效版本信息。
3. 原始来源信息与正式音乐元数据独立存储；未经确认绝不覆盖用户手动锁定/编辑的数据。
4. 音频指纹优先：Chromaprint (fpcalc) + AcoustID + MusicBrainz（严格遵守官方限流与 User-Agent 规范），
   结合指纹、时长、歌名、歌手、版本交叉验证；严禁将翻唱/现场/混音/加速降调强行匹配为原唱。
5. 分级置信度：high（>=88 自动填充）、medium（60~87 提供最多 3 个候选项）、low/none（待确认）。
"""

import hashlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import urllib.parse
from pathlib import Path

sys.dont_write_bytecode = True

from core import __version__ as APP_VERSION
from core import extractor as core
from core import paths as _paths

MB_USER_AGENT = f"LiquidMusic/{APP_VERSION} (https://github.com/hwb1470733831-ui/LiquidMusic)"
_MB_RATE_LOCK = threading.Lock()
_MB_LAST_REQ = 0.0
_ACOUSTID_RATE_LOCK = threading.Lock()
_ACOUSTID_LAST_REQ = 0.0

# 有效版本信息提取规则（必须保留，不得丢失）
_VERSION_PATTERNS: list[tuple[str, re.Pattern]] = [
    ("Live", re.compile(r"(?:live|现场版?|演唱会|音乐节|巡演|unplugged|演唱会现场)", re.I)),
    ("Cover", re.compile(r"(?:cover|翻唱|翻奏|翻弹|人声翻唱|同人翻唱)", re.I)),
    ("Remix", re.compile(r"(?:remix|混音版?|rework|bootleg|mashup|串烧|电音版)", re.I)),
    ("DJ", re.compile(r"(?:\bdj\b|dj版|节奏版|蹦迪版|慢摇|阿泽版|名龙版)", re.I)),
    ("伴奏", re.compile(r"(?:伴奏|纯音乐|instrumental|karaoke|off\s*vocal|inst\.?|和声伴奏|消音)", re.I)),
    ("降速", re.compile(r"(?:降速|0\.\d+x|slowed|放慢|降调)", re.I)),
    ("加速", re.compile(r"(?:加速|1\.\d+x|sped\s*up|nightcore|升调)", re.I)),
    ("Acoustic", re.compile(r"(?:acoustic|不插电|木吉他版|钢琴版|piano\s*ver)", re.I)),
]

# 明显属于视频搬运号/频道号而非歌手的模式（禁止直接充当歌手）
_CHANNEL_UPLOADER_RE = re.compile(
    r"(?:音乐馆|音乐台|音乐社|音乐站|音乐俱乐部|音樂|音乐|music|fm|radio|搬运|推荐|歌单|合集|无损|音质|剪辑|影视|官方频道|小站|电台|听歌|频道|studio|records|tv|official|vevo|topic|分享|录音棚|黑胶|hi-?res|flac|audio|lyrics|歌词|字幕|mv|pv|up主|视频|b站|bilibili|youtube|soundcloud|抖音|tiktok|提取归档|本地导入|01_b站|04_其它|沫云|浮笙|遥远与晴|道不出|星夜|索性|甘雨|蜗牛|饺子|没礼貌|穿prada)",
    re.I,
)

# 平台宣传语 / 画质 / 编号等噪声清洗
_LEADING_NUM_RE = re.compile(r"^\s*(?:(?:\[|\(|【)?(?:p|ep|vol|no|track|#)?\s*0*\d{1,3}(?:\]|\)|】)?\s*[\.\-_、:：\s]+)+", re.I)
_QUALITY_TAG_RE = re.compile(
    r"(?:[【\[][^】\]]*(?:无损|hi-?res|flac|wav|alac|sq|hq|4k|8k|2k|1080p|60fps|hd|mv|pv|完整版|纯享|高音质|真·?无损|杜比|全景声|母带|录音棚|歌曲推荐|循环歌单|动态歌词|歌词版|official|audio|lyrics|music|video|超清|高清|百万豪装|8d环绕)[^】\]]*[】\]]"
    r"|[（(][^）)]*(?:official\s*(?:music\s*)?video|official\s*audio|lyric\s*video|official\s*mv)[^）)]*[）)]"
    r"|\b(?:official\s+music\s+video|official\s+video|official\s+mv|official\s+audio|lyric\s+video|4k\s*uhd|1080p|720p|2160p|60fps|4k)\b)",
    re.I,
)
_PROMO_TAIL_RE = re.compile(
    r"(?:\s*[|｜/]\s*.*$|\s*[“\"「『][^”\"」』]{6,}[”\"」』].*$|\s*(?:4k画质|高清画质|高音质|无损音质|真·?hi-?res.*|百万豪装.*|8d环绕.*|完整版|纯享版|官方mv|official\s*(?:music\s*)?video|歌词版|动态歌词|大声听|百听不厌.*).*$)",
    re.I,
)
_OST_PAREN_RE = re.compile(
    r"[（(][^）)]*(?:片尾曲|主题曲|片头曲|插曲|推广曲|宣传曲|印象曲|角色曲|逐光曲|电视原声|电影原声|电视剧|网剧|动画|游戏)[^）)]*[）)]",
    re.I,
)
_EMPTY_BRACKETS_RE = re.compile(r"(?:\(\s*\)|（\s*）|\[\s*\]|【\s*】|《\s*》|「\s*」)")


def _dedupe_artist_name(name: str) -> str:
    """清理中英文歌手名重复堆叠（如 '周杰伦 Jay Chou 周杰伦' / 'HOYO-MiX / HOYO-MiX' / 'A (A)'）。"""
    s = re.sub(r"\s+", " ", (name or "").strip(" -—–|｜·•:：/、"))
    if not s:
        return ""
    # 去掉括号内与外部重复的别名，如 "陈奕迅 (陈奕迅)"
    s = re.sub(r"^(.+?)\s*[（(]\s*\1\s*[）)]$", r"\1", s, flags=re.I)
    # 按常见多艺人分隔符拆分并去重（保留合唱多艺人，仅去除重复项与纯重复英文翻译）
    parts = [p.strip() for p in re.split(r"\s*(?:/|、|&|,|，|feat\.?|ft\.?|×)\s*", s, flags=re.I) if p.strip()]
    if len(parts) > 1:
        seen_norms: set[str] = set()
        kept: list[str] = []
        for p in parts:
            np = core._norm_compare(p)
            if not np or np in seen_norms:
                continue
            seen_norms.add(np)
            kept.append(p)
        s = " / ".join(kept)
    # 处理空格拼接的重复词（如 "Jay Chou Jay Chou" / "周杰伦 周杰伦" / "周杰伦 Jay Chou 周杰伦"）
    toks = s.split()
    if len(toks) >= 2 and len(toks) % 2 == 0:
        half = len(toks) // 2
        if " ".join(toks[:half]).lower() == " ".join(toks[half:]).lower():
            s = " ".join(toks[:half])
            toks = s.split()
    if len(toks) >= 2:
        seen_toks: set[str] = set()
        dedup_toks: list[str] = []
        for tk in toks:
            ntk = core._norm_compare(tk)
            if ntk and ntk in seen_toks:
                continue
            if ntk:
                seen_toks.add(ntk)
            dedup_toks.append(tk)
        s = " ".join(dedup_toks)
        # 若为「中文主名 + 其常见英文别名」叠写（如 "周杰伦 Jay Chou"），保留主中文名避免冗余堆叠
        m_bi = re.match(r"^([\u4e00-\u9fff]{2,8})\s+([A-Za-z][A-Za-z0-9 .'\-]{1,30})$", s)
        if m_bi:
            cn_part, en_part = m_bi.group(1), m_bi.group(2).strip()
            aliases = [core._norm_compare(x) for x in core._expand_artist_aliases("", cn_part)]
            if core._norm_compare(en_part) in aliases:
                s = cn_part
    return s.strip()


def is_channel_uploader(name: str) -> bool:
    """判断名称是否为视频频道/搬运号，若是则禁止直接充当正式艺人。"""
    s = (name or "").strip()
    if not s or len(s) > 32:
        return True
    if _CHANNEL_UPLOADER_RE.search(s):
        return True
    # 纯数字或含明显表情符号/网址的网名
    if re.fullmatch(r"[\d_\-\.]+", s) or "http" in s.lower():
        return True
    return False


def detect_version_tags(text: str) -> list[str]:
    """提取并保留有效版本信息（Live / Cover / Remix / 伴奏 / DJ / 降速 / 加速 / Acoustic）。"""
    s = (text or "").strip()
    if not s:
        return []
    found: list[str] = []
    for label, pat in _VERSION_PATTERNS:
        if pat.search(s) and label not in found:
            found.append(label)
    return found


def is_variant_version(version_tags: list[str]) -> bool:
    """是否为非原唱录音室的变体版本（翻唱/现场/混音/DJ/伴奏/加减速）。"""
    return bool(version_tags)


def parse_and_clean_track_info(
    raw_title: str,
    raw_artist: str = "",
    raw_album: str = "",
    raw_uploader: str = "",
    filename: str = "",
    source_url: str = "",
) -> dict:
    """
    从杂乱的视频标题 / 文件名 / 来源信息中安全拆解出干净结构化的音乐信息。
    - 绝不直接将上传者当作歌手；
    - 绝不直接将完整视频标题当作正式歌名；
    - 清理空括号、宣传语、无意义编号、画质标签；
    - 显式保留 Live / Cover / Remix / 伴奏 / 翻唱 等有效版本信息。
    """
    raw_t = (raw_title or "").strip()
    raw_a = (raw_artist or "").strip()
    raw_u = (raw_uploader or "").strip()
    if not raw_t and filename:
        raw_t = Path(filename).stem

    # 1) 提取有效版本标签（合并标题、艺人、文件名检测）
    version_tags = detect_version_tags(f"{raw_t} {raw_a} {filename}")
    version_str = " / ".join(version_tags)
    variant = is_variant_version(version_tags)

    # 2) 先识别是否把上传者误塞进了 raw_artist
    source_is_video = bool(
        re.search(r"(?:bilibili\.com|b23\.tv|youtube\.com|youtu\.be|douyin\.com|tiktok\.com)", source_url or "", re.I)
    ) or raw_a in ("01_B站", "04_其它", "B站", "抖音", "TikTok", "提取归档", "本地导入")
    if source_is_video and not raw_u and raw_a and is_channel_uploader(raw_a):
        raw_u = raw_a

    # 3) 清洗视频标题
    s = _LEADING_NUM_RE.sub("", raw_t).strip()
    s = _QUALITY_TAG_RE.sub(" ", s)
    s = _OST_PAREN_RE.sub(" ", s)
    s = _EMPTY_BRACKETS_RE.sub(" ", s)
    s = re.sub(r"\s+", " ", s).strip()

    clean_title = ""
    extracted_artist = ""

    # 3a) 处理游戏/动画 EP 以及日文官方 MV 形式：《崩坏：星穹铁道》EP：「拂晓」、YOASOBI「アイドル」 Official Music Video
    m_corner = re.search(r"「([^「」]{1,40})」", s)
    if m_corner:
        clean_title = m_corner.group(1).strip()
        aliases = core._expand_artist_aliases(raw_t, raw_a)
        if aliases and "HOYO-MiX" in aliases:
            extracted_artist = "HOYO-MiX"
        else:
            before_corner = s[: m_corner.start()].strip(" -—–|｜·•:：《》")
            before_corner = re.sub(r"^[【\[][^】\]]+[】\]]\s*", "", before_corner).strip()
            if before_corner and len(before_corner) <= 28 and "《" not in before_corner and not is_channel_uploader(before_corner):
                extracted_artist = before_corner
    elif raw_a and not is_channel_uploader(raw_a) and re.match(r"^" + re.escape(raw_a) + r"\s*[-—–]\s*(.+)$", s, flags=re.I):
        # 无论是否视频来源，只要标题以已确认非频道歌手开头（如 YouTube: David Kushner - Daylight）直接剥离歌手前缀
        prefix_m = re.match(r"^" + re.escape(raw_a) + r"\s*[-—–]\s*(.+)$", s, flags=re.I)
        clean_title = prefix_m.group(1).strip() if prefix_m else s
        extracted_artist = raw_a
    elif (not source_is_video) and ("《" not in s) and ("【" not in raw_t) and raw_a and not is_channel_uploader(raw_a):
        clean_title = s
        extracted_artist = raw_a
    elif ("《" not in s) and re.match(r"^(?:[【\[][^】\]]+[】\]]\s*)?[^-—–|｜]{1,36}\s+[-—–]\s+[^-—–|｜]{1,90}$", s):
        # 统一处理无书名号的 "Left - Right"：区分 "歌手 - 歌名" 与 "歌名 () - 歌手"
        s_nobrk = re.sub(r"^[【\[][^】\]]+[】\]]\s*", "", s).strip()
        left_p, right_p = [x.strip() for x in re.split(r"\s+[-—–]\s+", s_nobrk, maxsplit=1)]
        right_core = re.sub(
            r"[（(][^）)]*(?:0\.\d+x|1\.\d+x|降速|加速|阿泽版|名龙版|dj版|live|cover|remix|翻唱|现场|伴奏|纯音乐|instrumental|纯享|完整版|无损)[^）)]*[）)]",
            "",
            right_p,
            flags=re.I,
        ).strip()
        raw_left = re.split(r"\s+[-—–]\s+", raw_t, maxsplit=1)[0]
        left_has_cjk = bool(re.search(r"[\u4e00-\u9fff]", left_p))
        right_has_cjk = bool(re.search(r"[\u4e00-\u9fff]", right_core))
        right_has_ver_paren = bool(re.search(r"[（(][^）)]*(?:cover|live|remix|翻唱|现场|伴奏|纯音乐|instrumental|acoustic)[^）)]*[）)]", right_p, flags=re.I))
        if right_has_ver_paren and ("(" not in left_p and "（" not in left_p):
            # 如 "【翻唱】周深 - 起风了 (Cover 买辣椒也用券)" / "陈奕迅 - 富士山下 (Live 现场版)"
            extracted_artist, clean_title = left_p, right_core or right_p
        elif left_has_cjk and right_has_cjk and len(right_core) <= 6 and not re.search(r"(?:歌|曲|版|篇|乐)", right_core) and ("(" in raw_left or "（" in raw_left):
            # 如 "青衣 () - 草帽酱 (DJ阿泽版)"
            clean_title, extracted_artist = left_p, right_core or right_p
        elif source_is_video and left_has_cjk and right_has_cjk and len(right_core) <= 5 and len(left_p) >= 2 and not re.search(r"(?:4k|1080p)", right_p, re.I):
            clean_title, extracted_artist = left_p, right_core or right_p
        else:
            extracted_artist, clean_title = left_p, right_core or right_p
    else:
        # 3b) 复用支持嵌套书名号的候选解析器（视频标题 / 含书名号）
        pt, pa = core.parse_candidate_title(s, uploader="")
        clean_title = pt
        extracted_artist = pa

    # 二次深度清理残留的空括号、宣传语、多余连接符与频道名
    clean_title = _PROMO_TAIL_RE.sub("", clean_title)
    clean_title = _OST_PAREN_RE.sub(" ", clean_title)
    clean_title = _QUALITY_TAG_RE.sub(" ", clean_title)
    clean_title = _EMPTY_BRACKETS_RE.sub(" ", clean_title)
    clean_title = re.sub(r"[《》「」『』]", "", clean_title)
    # 剥离标题里杂乱的 DJ 降速括号但把规范版本信息保存在 version_tag 中
    clean_title = re.sub(r"[（(][^）)]*(?:0\.\d+x|1\.\d+x|降速|加速|阿泽版|名龙版|dj版)[^）)]*[）)]", " ", clean_title, flags=re.I)
    clean_title = _EMPTY_BRACKETS_RE.sub(" ", clean_title)
    clean_title = re.sub(r"\s+", " ", clean_title).strip(" -—–|｜·•:：")

    # 4) 严格决定歌手：优先从标题解析出的非频道艺人，其次才是经检验非上传者频道的 raw_artist
    final_artist = ""
    for cand_a in (extracted_artist, raw_a):
        cand_a = (cand_a or "").strip(" -—–|｜·•:：")
        cand_a = _QUALITY_TAG_RE.sub(" ", cand_a)
        cand_a = re.sub(
            r"[（(][^）)]*(?:0\.\d+x|1\.\d+x|降速|加速|阿泽版|名龙版|dj版|live|cover|remix|翻唱|现场|伴奏|纯音乐|instrumental|纯享|完整版|无损)[^）)]*[）)]?",
            "",
            cand_a,
            flags=re.I,
        )
        cand_a = re.sub(r"[（(][^）)]*$", "", cand_a)
        cand_a = _EMPTY_BRACKETS_RE.sub("", cand_a).strip(" -—–|｜·•:：")
        if not cand_a:
            continue
        if raw_u and cand_a.lower() == raw_u.lower() and is_channel_uploader(cand_a):
            continue
        if is_channel_uploader(cand_a):
            continue
        final_artist = _dedupe_artist_name(cand_a)
        break

    # 防止歌手名被误识成歌名（例如 clean_title 与 final_artist 完全一致时尝试从原标题重新切分）
    if clean_title and final_artist and core._norm_compare(clean_title) == core._norm_compare(final_artist):
        m_other = re.split(r"\s*[-—–|｜]\s*", s)
        other = next((x.strip() for x in m_other if x.strip() and core._norm_compare(x) != core._norm_compare(final_artist)), "")
        if other:
            clean_title = other

    # 保留原始非视频目录专辑名，剔除 "01_B站" 等平台文件夹名
    clean_album = (raw_album or "").strip()
    if clean_album in ("01_B站", "04_其它", "B站", "我的音乐库", "提取归档", "本地导入", "其它"):
        clean_album = ""

    # 若原标题确实是带杂质的长视频标题但没能拆出更短核心名，仍做长度与标点净化
    if not clean_title:
        clean_title = _EMPTY_BRACKETS_RE.sub("", raw_t).strip(" -—–|｜")[:64]

    return {
        "raw_title": raw_t,
        "raw_artist": raw_a,
        "raw_uploader": raw_u,
        "raw_source_url": source_url or "",
        "canonical_title": clean_title,
        "canonical_artist": final_artist,
        "canonical_album": clean_album,
        "version_tags": version_tags,
        "version_tag": version_str,
        "is_variant": variant,
        "display_title": f"{clean_title} ({version_str})" if (version_str and version_str.lower() not in clean_title.lower()) else clean_title,
        "artist_was_uploader": bool(raw_a and is_channel_uploader(raw_a) and not final_artist),
        "title_was_dirty": bool(raw_t and clean_title and clean_title != raw_t),
    }


# ===================== Chromaprint / fpcalc + AcoustID =====================
def resolve_fpcalc() -> str | None:
    return _paths.resolve_binary("fpcalc")


def compute_chromaprint(audio_path: Path) -> dict:
    """
    调用官方 Chromaprint (fpcalc) 计算音频声学指纹。
    未安装 fpcalc 时诚实返回 FPCALC_NOT_INSTALLED，绝不伪造指纹。
    """
    fpcalc_bin = resolve_fpcalc()
    if not fpcalc_bin:
        return {"ok": False, "error_code": "FPCALC_NOT_INSTALLED", "error": "本机未安装 Chromaprint (fpcalc)"}
    if not audio_path or not audio_path.exists():
        return {"ok": False, "error_code": "FILE_NOT_FOUND", "error": "音频文件不存在"}
    try:
        kwargs = dict(capture_output=True, text=True, encoding="utf-8", errors="ignore", timeout=35)
        if os.name == "nt":
            kwargs["creationflags"] = 0x08000000
        res = subprocess.run([fpcalc_bin, "-json", str(audio_path)], **kwargs)
        if res.returncode != 0:
            return {"ok": False, "error_code": "FPCALC_FAILED", "error": (res.stderr or res.stdout or "fpcalc 执行失败").strip()[:160]}
        data = json.loads(res.stdout)
        fp = str(data.get("fingerprint") or "").strip()
        dur = float(data.get("duration") or 0)
        if not fp or dur <= 0:
            return {"ok": False, "error_code": "FPCALC_EMPTY", "error": "未生成有效声学指纹"}
        fp_hash = hashlib.sha256(fp.encode("utf-8")).hexdigest()[:16]
        return {"ok": True, "duration": int(round(dur)), "fingerprint": fp, "fingerprint_hash": fp_hash}
    except Exception as e:
        return {"ok": False, "error_code": "FPCALC_ERROR", "error": str(e)}


def lookup_acoustid(duration: int, fingerprint: str, api_key: str = "") -> dict:
    """
    按 AcoustID 官方 API v2 协议查询音频指纹（限流 <= 3 req/s）。
    需要合法 AcoustID API Key（环境变量 LIQUIDMUSIC_ACOUSTID_KEY 或配置 acoustid_api_key）。
    """
    key = (api_key or os.environ.get("LIQUIDMUSIC_ACOUSTID_KEY") or "").strip()
    if not key:
        return {"ok": False, "error_code": "ACOUSTID_KEY_MISSING", "error": "未配置 AcoustID API Key，已跳过指纹在线查询"}
    global _ACOUSTID_LAST_REQ
    with _ACOUSTID_RATE_LOCK:
        wait = 0.35 - (time.time() - _ACOUSTID_LAST_REQ)
        if wait > 0:
            time.sleep(wait)
        _ACOUSTID_LAST_REQ = time.time()

    params = urllib.parse.urlencode(
        {
            "client": key,
            "duration": str(int(duration)),
            "fingerprint": fingerprint,
            "meta": "recordings releasegroups compress",
        }
    )
    url = f"https://api.acoustid.org/v2/lookup?{params}"
    try:
        raw = core._http_get_bytes(url, timeout=10.0, use_proxy=True)
        data = json.loads(raw.decode("utf-8", "ignore"))
        if data.get("status") != "ok":
            return {"ok": False, "error_code": "ACOUSTID_API_ERROR", "error": str((data.get("error") or {}).get("message") or "AcoustID 返回错误")}
        matches = []
        for r in (data.get("results") or []):
            score = float(r.get("score") or 0.0)
            aid = str(r.get("id") or "")
            for rec in (r.get("recordings") or []):
                mb_id = str(rec.get("id") or "")
                title = str(rec.get("title") or "").strip()
                artists = ", ".join(a.get("name", "") for a in (rec.get("artists") or []) if a.get("name"))
                dur_rec = float(rec.get("duration") or 0.0)
                if mb_id and title:
                    matches.append(
                        {
                            "acoustid_id": aid,
                            "acoustid_score": round(score, 4),
                            "mb_recording_id": mb_id,
                            "title": title,
                            "artist": artists,
                            "duration": dur_rec,
                        }
                    )
        matches.sort(key=lambda x: -x["acoustid_score"])
        return {"ok": True, "matches": matches[:6]}
    except Exception as e:
        return {"ok": False, "error_code": "ACOUSTID_NETWORK_ERROR", "error": str(e)}


# ===================== MusicBrainz + Cover Art Archive =====================
def _mb_get_json(url: str, timeout: float = 10.0) -> dict:
    """严格遵守 MusicBrainz 官方限流（<= 1 req/s）与规范 User-Agent。"""
    global _MB_LAST_REQ
    with _MB_RATE_LOCK:
        wait = 1.08 - (time.time() - _MB_LAST_REQ)
        if wait > 0:
            time.sleep(wait)
        _MB_LAST_REQ = time.time()

    import urllib.request
    req = urllib.request.Request(url, headers={"User-Agent": MB_USER_AGENT, "Accept": "application/json"})
    opener = core._build_opener(use_proxy=True) if hasattr(core, "_build_opener") else None
    if opener is not None:
        with opener.open(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8", "ignore"))
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", "ignore"))


def query_musicbrainz_recordings(
    title: str,
    artist: str = "",
    duration_sec: float = 0.0,
    version_tags: list[str] | None = None,
    acoustid_matches: list[dict] | None = None,
    limit: int = 15,
) -> list[dict]:
    """
    结合音频指纹结果（若有）、时长、歌名、歌手、发行版本在 MusicBrainz 进行严格交叉验证。
    """
    clean_t = (title or "").strip()
    clean_a = (artist or "").strip()
    vtags = list(version_tags or [])
    is_var = is_variant_version(vtags)
    aliases = core._expand_artist_aliases(clean_t, clean_a)

    raw_recs: list[dict] = []
    # 1) 音频指纹优先：直接查 AcoustID 给出的 MusicBrainz recording ID
    if acoustid_matches:
        for am in acoustid_matches[:3]:
            mbid = am.get("mb_recording_id")
            if not mbid:
                continue
            try:
                u = f"https://musicbrainz.org/ws/2/recording/{urllib.parse.quote(mbid)}?inc=artists+releases&fmt=json"
                rec = _mb_get_json(u, timeout=8.0)
                if rec and rec.get("id"):
                    rec["_acoustid_score"] = am.get("acoustid_score", 0.0)
                    rec["_acoustid_id"] = am.get("acoustid_id", "")
                    raw_recs.append(rec)
            except Exception:
                continue

    # 2) 文本检索补充（严格限流，支持简体艺人名在 MB 仅存繁体/英文别名时自动补充按歌名检索后交叉验证）
    if not raw_recs and clean_t:
        q_art = aliases[0] if aliases else clean_a
        queries = []
        if q_art:
            queries.append(f'recording:"{clean_t}" AND artist:"{q_art}"')
        queries.append(f'recording:"{clean_t}"')
        for q_str in queries[:2]:
            try:
                u = f"https://musicbrainz.org/ws/2/recording/?query={urllib.parse.quote(q_str)}&fmt=json&limit={limit}"
                data = _mb_get_json(u, timeout=9.0)
                recs = data.get("recordings") or []
                if recs:
                    raw_recs.extend(recs)
                    if len(recs) >= 4 and any(r.get("length") for r in recs):
                        break
            except Exception:
                continue

    scored: list[dict] = []
    seen_ids: set[str] = set()
    for rec in raw_recs:
        mb_rec_id = str(rec.get("id") or "")
        if not mb_rec_id or mb_rec_id in seen_ids:
            continue
        seen_ids.add(mb_rec_id)
        r_title = str(rec.get("title") or "").strip()
        disamb = str(rec.get("disambiguation") or "").strip()
        ac = rec.get("artist-credit") or []
        r_artist = "".join((x.get("name") or "") + (x.get("joinphrase") or "") for x in ac if isinstance(x, dict)).strip()
        r_len_ms = rec.get("length")
        r_dur = float(r_len_ms) / 1000.0 if r_len_ms else 0.0
        releases = rec.get("releases") or []
        best_rel = next(
            (
                rel
                for rel in releases
                if str(rel.get("status") or "").lower() == "official"
                and not is_variant_version(detect_version_tags(str(rel.get("title") or "")))
            ),
            releases[0] if releases else {},
        )
        mb_rel_id = str(best_rel.get("id") or "")
        r_album = str(best_rel.get("title") or "").strip()

        aid_score = float(rec.get("_acoustid_score") or 0.0)
        cand_vtags = detect_version_tags(f"{r_title} {disamb} {r_album}")

        # 交叉评分：指纹权重 + 歌名 + 歌手/IP + 时长 + 版本一致性
        text_score = core._score_official_match(
            clean_t,
            clean_a,
            r_title,
            r_artist,
            cand_album=r_album,
            artist_aliases=aliases,
            require_artist_when_known=bool(aliases and aid_score < 0.85),
        )
        if aid_score <= 0 and text_score <= 0:
            continue

        total = 0.0
        if aid_score >= 0.88:
            total += 72.0 + (aid_score - 0.88) * 150.0
        elif aid_score >= 0.70:
            total += 52.0
        total += min(45.0, text_score * 0.34) if aid_score > 0 else min(82.0, text_score * 0.62)

        # 时长交叉验证
        dur_diff = abs(duration_sec - r_dur) if (duration_sec > 10 and r_dur > 10) else None
        if dur_diff is not None:
            if dur_diff <= 3.0:
                total += 16.0
            elif dur_diff <= 8.0:
                total += 8.0
            elif dur_diff <= 18.0:
                total -= 6.0
            else:
                total -= 26.0

        # 严禁将翻唱/现场/混音/加减速/伴奏强行匹配为原唱录音室版！
        version_mismatch = False
        if is_var:
            if not cand_vtags or not (set(vtags) & set(cand_vtags)):
                version_mismatch = True
                total = min(total - 25.0, 74.0)
        elif cand_vtags and ("伴奏" in cand_vtags or "Cover" in cand_vtags or "Live" in cand_vtags):
            version_mismatch = True
            total -= 22.0

        total = max(0.0, min(100.0, round(total, 1)))
        scored.append(
            {
                "mb_recording_id": mb_rec_id,
                "mb_release_id": mb_rel_id,
                "acoustid_id": str(rec.get("_acoustid_id") or ""),
                "acoustid_score": aid_score,
                "title": r_title,
                "artist": r_artist,
                "album": r_album,
                "duration": round(r_dur, 1),
                "dur_diff": round(dur_diff, 1) if dur_diff is not None else None,
                "version_tags": cand_vtags,
                "version_mismatch": version_mismatch,
                "score": total,
                "cover_url": f"https://coverartarchive.org/release/{mb_rel_id}/front-500" if mb_rel_id else "",
                "source": "AcoustID+MusicBrainz" if aid_score > 0 else "MusicBrainz",
            }
        )

    scored.sort(key=lambda x: -x["score"])
    return scored[:3]


def fetch_cover_art_archive_bytes(mb_release_id: str) -> bytes | None:
    """遵守 Cover Art Archive 条款，按 release MBID 下载授权 1:1 专辑封面。"""
    rel_id = (mb_release_id or "").strip()
    if not rel_id:
        return None
    url = f"https://coverartarchive.org/release/{urllib.parse.quote(rel_id)}/front-500"
    import urllib.request
    req = urllib.request.Request(url, headers={"User-Agent": MB_USER_AGENT})
    try:
        opener = core._build_opener(use_proxy=True) if hasattr(core, "_build_opener") else None
        if opener is not None:
            with opener.open(req, timeout=12.0) as resp:
                raw = resp.read()
        else:
            with urllib.request.urlopen(req, timeout=12.0) as resp:
                raw = resp.read()
        return raw if len(raw) > 1024 else None
    except Exception:
        return None


def identify_track_comprehensive(
    track: dict,
    acoustid_api_key: str = "",
    enable_network: bool = True,
) -> dict:
    """
    综合歌曲识别流水线：
    1) 结构化标题/艺人/版本清洗（禁止上传者充当歌手、禁止完整视频标题充当正式歌名）；
    2) Chromaprint (fpcalc) 声学指纹 + AcoustID 查询（如已安装 fpcalc 且配置 Key）；
    3) MusicBrainz + 授权封面交叉验证；
    4) 严格三分级置信度：high (>=88 自动) / medium (60~87 最多3候选) / low (<60 待确认)。
    """
    parsed = parse_and_clean_track_info(
        raw_title=track.get("orig_title") or track.get("title") or "",
        raw_artist=track.get("artist") or "",
        raw_album=track.get("album") or "",
        raw_uploader=track.get("raw_uploader") or "",
        filename=track.get("filename") or "",
        source_url=track.get("url") or "",
    )

    diagnostics: list[str] = []
    fp_res = compute_chromaprint(track.get("_path")) if track.get("_path") else {"ok": False, "error_code": "NO_PATH"}
    acoustid_matches: list[dict] = []
    fp_hash = ""
    if fp_res.get("ok"):
        fp_hash = fp_res.get("fingerprint_hash") or ""
        if enable_network:
            aid_res = lookup_acoustid(fp_res["duration"], fp_res["fingerprint"], api_key=acoustid_api_key)
            if aid_res.get("ok"):
                acoustid_matches = aid_res.get("matches") or []
            else:
                diagnostics.append(aid_res.get("error_code") or "ACOUSTID_SKIPPED")
    else:
        diagnostics.append(fp_res.get("error_code") or "FPCALC_UNAVAILABLE")

    candidates: list[dict] = []
    if enable_network and (acoustid_matches or parsed["canonical_title"]):
        candidates = query_musicbrainz_recordings(
            title=parsed["canonical_title"],
            artist=parsed["canonical_artist"],
            duration_sec=float(track.get("duration") or 0.0),
            version_tags=parsed["version_tags"],
            acoustid_matches=acoustid_matches,
            limit=6,
        )

    best = candidates[0] if candidates else None
    confidence = "none"
    match_status = "unmatched"
    proposed_title = parsed["display_title"]
    proposed_artist = parsed["canonical_artist"]
    proposed_album = parsed["canonical_album"]
    mb_recording_id = ""
    mb_release_id = ""
    acoustid_id = ""
    authorized_cover_url = ""

    if best:
        sc = float(best["score"])
        if sc >= 88.0 and not best.get("version_mismatch") and not parsed["is_variant"]:
            confidence = "high"
            match_status = "verified"
            proposed_title = best["title"]
            proposed_artist = best["artist"] or proposed_artist
            proposed_album = best["album"] or proposed_album
            mb_recording_id = best["mb_recording_id"]
            mb_release_id = best["mb_release_id"]
            acoustid_id = best.get("acoustid_id") or ""
            authorized_cover_url = best.get("cover_url") or ""
        elif sc >= 60.0:
            confidence = "medium"
            match_status = "pending_confirm"
        else:
            confidence = "low"
            match_status = "pending_confirm"
    else:
        if parsed["title_was_dirty"] or parsed["artist_was_uploader"]:
            confidence = "low"
            match_status = "pending_confirm"
            diagnostics.append("CLEANED_ONLY_NO_MB_MATCH")
        else:
            diagnostics.append("NO_ONLINE_MATCH")

    return {
        "parsed": parsed,
        "fingerprint_hash": fp_hash,
        "diagnostics": diagnostics,
        "confidence": confidence,
        "match_status": match_status,
        "proposed_title": proposed_title,
        "proposed_artist": proposed_artist,
        "proposed_album": proposed_album,
        "version_tag": parsed["version_tag"],
        "is_variant": parsed["is_variant"],
        "mb_recording_id": mb_recording_id,
        "mb_release_id": mb_release_id,
        "acoustid_id": acoustid_id,
        "authorized_cover_url": authorized_cover_url,
        "candidates": candidates[:3],
    }


def is_video_thumbnail_cover(source_url: str, source_type: str, cover_path: Path | None, is_landscape: bool, cover_source_meta: str = "") -> bool:
    """
    严格判断本地封面是否为视频平台缩略图/视频截图（禁止充当正式专辑封面）：
    - 已标记为 user_manual / embedded_verified / authorized_release / local_verified 则放行；
    - 若图片为横屏（16:9 等视频截图）直接判定为视频缩略图；
    - 若目录来自视频提取归档（含 B站/YouTube/抖音 URL）且封面未经授权来源确认，判定为视频缩略图。
    """
    if cover_source_meta in ("user_manual", "embedded_verified", "authorized_release", "local_verified"):
        return False
    if not cover_path or not cover_path.exists():
        return False
    if is_landscape:
        return True
    is_video_url = bool(
        re.search(r"(?:bilibili\.com|b23\.tv|youtube\.com|youtu\.be|douyin\.com|tiktok\.com)", source_url or "", re.I)
    )
    if source_type == "archive" and is_video_url and cover_path.name.lower() == "cover.jpg":
        # 检查是否存在授权封面标记文件 .cover_authorized
        if not (cover_path.parent / ".cover_authorized").exists():
            return True
    return False
