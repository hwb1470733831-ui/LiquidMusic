<div align="center">

<img src="程序文件（勿动）/web_ui/icon.svg" width="84" height="84" alt="LiquidMusic Logo" />

# LiquidMusic

**轻量、优雅、以本地音乐为中心的跨设备无损音乐播放器**

[![Version](https://img.shields.io/badge/release-v3.0.1-111827?style=flat-square)](docs/RELEASE_NOTES_v3.0.1.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)](LICENSE)
[![Python](https://img.shields.io/badge/python-3.10%2B-0f766e?style=flat-square)](#源码运行跨平台)
[![Zero Framework](https://img.shields.io/badge/frontend-Vanilla%20HTML%2FCSS%2FJS-4f46e5?style=flat-square)](#技术架构)

[简体中文](README.md) · [English](README_EN.md) · [更新日志](CHANGELOG.md) · [安全策略](SECURITY.md) · [贡献指南](CONTRIBUTING.md)

</div>

---

**LiquidMusic** 是一款专注于本地无损音乐资产管理的跨平台音乐播放器。它无需臃肿客户端、无需订阅或云端托管——在电脑上双击即可启动，通过手机、平板或任何浏览器即可优雅地翻阅透明实体 CD 唱片架、沉浸式旋转黑胶听歌，并安全地扫码分享给身边设备。

<div align="center">
  <img src="docs/screenshots/01_crystal_shelf_light.png" alt="LiquidMusic 透明实体 CD 唱片架（冰晶浅色）" width="100%" />
  <p><sub>透明实体 CD 唱片架（冰晶琉璃浅色主题 · 实际运行截图）</sub></p>
</div>

---

## 核心特色

- **透明实体 CD 唱片架**：斜向立体排列与正面聚焦翻阅，支持鼠标滚轮、拖拽、触控滑动与长按试听；浅色冰晶琉璃与深色黑曜水晶双主题无缝切换，采用 View Transitions 圆形扩散动效。
- **大封面 × 旋转黑胶沉浸播放**：从底栏平滑展开，左侧大封面与物理加减速旋转黑胶唱片结合，右侧 60fps 逐行同步歌词（支持偏移微调、手动编辑 LRC 与方封面/平板待机模式）。
- **本地无损音乐管理**：支持 `FLAC` / `WAV` / `ALAC` / `M4A` / `MP3` / `OGG` / `OPUS` / `APE`，自动扫描多目录与外接 U 盘，支持按需直推原生无损（iOS Safari 自动无损 ALAC 转流）与多格式导出。
- **批量曲库管理与回收站安全删除**：全视图支持多选（长按 / `Ctrl` / `Shift` / `Ctrl+A`）与 13 项批量操作；「删除歌曲」默认优先将本地音频移入操作系统回收站并平滑切换正在播放的曲目，严格保护同目录共用封面与其他歌曲；不可回收设备必须二次确认绝不静默永久删除；同时保留「仅从曲库移除（保留本地文件）」次级选项与恢复入口。
- **多设备扫码分享与严格权限隔离**：内置局域网二维码分享与可选跨网 HTTPS 分享，统一采用后端可信来源鉴权 + 可过期/可换新/可主动撤销的 `HttpOnly` 会话隔离——**访客严格只读**（浏览、搜索、播放、看歌词、个人临时队列、可选下载开关），严禁删除本地文件、修改歌单/收藏/元数据或操作主机目录。
- **多语言、字体自定义与大曲库高性能**：运行时无缝切换 **简体中文 / English / 日本語 / 繁體中文**（不中断播放），支持 4 套字体族、4 档字号及独立歌词排版；零依赖虚拟滚动列表实测 10,000 首歌曲渲染低于 30ms。
- **Windows 开箱即用**：双击 `双击启动音乐.bat` 即可无黑框以独立 App 窗口启动，零复杂部署。

---

## 实际界面展示

> 以下全部为 v3.0.0 使用无隐私虚拟演示曲库实拍的真实软件界面，非概念渲染图。

<table>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/02_crystal_shelf_dark.png" alt="深色黑曜唱片架" />
      <p align="center"><sub>深色黑曜水晶唱片架</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/03_immersive_vinyl_lyrics.png" alt="黑胶沉浸播放页" />
      <p align="center"><sub>大封面 + 旋转黑胶沉浸播放与歌词</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/05_safe_delete_confirm.png" alt="批量多选与曲库管理" />
      <p align="center"><sub>全视图多选、排序与悬浮批量操作栏</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/06_qr_share_isolation.png" alt="二维码分享与权限隔离" />
      <p align="center"><sub>可撤销二维码分享与访客只读权限隔离</sub></p>
    </td>
  </tr>
  <tr>
    <td width="50%">
      <img src="docs/screenshots/07_settings_center.png" alt="设置中心" />
      <p align="center"><sub>8 分类独立设置中心（外观/动效/语言/字体/曲库缓存）</sub></p>
    </td>
    <td width="50%">
      <img src="docs/screenshots/08_english_interface.png" alt="英文多语言界面" />
      <p align="center"><sub>运行时多语言切换（English / 日本語 / 繁體中文 / 简体中文）</sub></p>
    </td>
  </tr>
  <tr>
    <td width="64%">
      <img src="docs/screenshots/09_tablet_landscape.png" alt="平板横屏界面" />
      <p align="center"><sub>平板横屏适配（零闪烁触控玻璃渲染）</sub></p>
    </td>
    <td width="36%">
      <img src="docs/screenshots/10_mobile_portrait.png" alt="手机竖屏界面" />
      <p align="center"><sub>手机竖屏实体 CD 唱片架与迷你播控条</sub></p>
    </td>
  </tr>
</table>

---

## 快速开始

### 方式一：Windows 开箱即用（推荐普通用户）

1. 前往 [GitHub Releases](../../releases) 下载最新的 `LiquidMusic-v3.0.1-win.zip` 并解压到任意英文或中文目录（建议路径简洁，如 `D:\LiquidMusic`）。
2. 将你的音乐文件拖入 `我的音乐库/` 文件夹（或在软件中直接点击「全盘扫描」关联已有音乐文件夹）。
3. 双击根目录下的 **`双击启动音乐.bat`** 即可自动准备环境并打开独立音乐窗口。

> 首次启动如本机未安装 Python 3.10+ 或 FFmpeg，脚本会自动引导通过 Windows `winget` 安装并初始化独立 `.venv`，日常启动无需再次等待。

### 方式二：源码运行（Windows / macOS / Linux）

需要 **Python 3.10+**，推荐安装 **FFmpeg**（用于无损转码与元数据写回）。

```bash
git clone https://github.com/hwb1470733831-ui/LiquidMusic.git
cd LiquidMusic

# 安装极简核心依赖（仅 yt-dlp 与 segno）
python -m venv "程序文件（勿动）/.venv"
# Windows:
"程序文件（勿动）/.venv/Scripts/python" -m pip install -r "程序文件（勿动）/requirements.txt"
# macOS / Linux:
# "程序文件（勿动）/.venv/bin/python" -m pip install -r "程序文件（勿动）/requirements.txt"

# 启动本地音乐服务（默认监听 http://127.0.0.1:8765）
"程序文件（勿动）/.venv/Scripts/python" "程序文件（勿动）/app.py"
```

macOS / Linux 也可直接运行：
```bash
bash "程序文件（勿动）/start.sh"
```

常用环境变量（可选）：
- `LIQUIDMUSIC_DATA`：自定义曲库与隐藏缓存目录（默认使用根目录 `我的音乐库`）。
- `LIQUIDMUSIC_PORT`：自定义服务端口（默认 `8765`）。

---

## 隐私与分享权限说明

> **谨慎分享提示**：LiquidMusic 默认对已通过二维码/口令验证的设备开放完整协作使用权限（方便自己在手机/平板上管理曲库或与亲近家人共用）。**请务必谨慎分享你的二维码与链接，切勿公开发布到陌生人群聊或互联网**；如需分享给不熟悉的访客，请在「一键分享」弹窗中勾选 **「仅听歌（只读保护模式）」**，或随时点击 **「换新口令 / 撤销分享」** 使旧链接立即失效。

| 能力 | 本机管理员 | 扫码分享设备（默认完整模式） | 扫码分享设备（开启只读保护模式） |
| :--- | :---: | :---: | :---: |
| 浏览曲库、搜索歌曲、无损/转码播放、查看封面与同步歌词 | 允许 | 允许 | 允许 |
| 个人临时待播队列 & 本机零上传直放 | 允许 | 允许 | 允许 |
| 下载授权范围内的歌曲 | 允许 | 由管理员开关控制 | 由管理员开关控制 |
| 搜索识曲、收藏、歌单管理、编辑歌曲信息与 LRC 歌词 | 允许 | 允许 | **严格禁止 (403)** |
| 删除歌曲（优先移入系统回收站）、目录扫描与缓存清理 | 允许 | 允许 | **严格禁止 (403)** |
| 关闭主机后台服务 (`/api/shutdown`) | 允许 | **仅限本机 (403)** | **仅限本机 (403)** |

- **可失效与主动撤销**：局域网与跨网分享二维码均携带独立分享口令，支持设置有效期（1 小时 / 24 小时 / 7 天 / 长期）、随时换新口令作废旧码，或一键撤销全部访客会话。
- **默认零凭证抓取**：开源版本默认禁用自动读取浏览器 Cookie（`BROWSERS_FOR_COOKIES = []`），默认启用严格 TLS 证书校验。
- **脱敏配置导出**：在设置中心导出的偏好 JSON 不包含分享口令、令牌或本机敏感路径。

---

## 技术架构与目录说明

```text
LiquidMusic/
├── 双击启动音乐.bat              # Windows 唯一双击启动入口
├── 新手必看说明.txt              # 面向普通用户的 3 步快速说明
├── 我的音乐库/                   # 默认内置曲库目录（自动忽略内部 _web_cache）
├── config.example.json          # 示例主机配置
├── docs/screenshots/            # 无隐私公开界面截图
└── 程序文件（勿动）/
    ├── app.py                   # 应用启动入口
    ├── start.sh                 # macOS / Linux 启动脚本
    ├── requirements.txt         # 核心 Python 依赖
    ├── core/
    │   ├── paths.py             # 跨平台路径与外部工具定位
    │   ├── storage.py           # SQLite 曲库元数据索引与配置持久化
    │   ├── devices.py           # U 盘热插拔检测与目录选择器
    │   ├── share_auth.py        # 局域网 / 二维码 / 跨网权限隔离与撤销
    │   ├── library_ops.py       # 安全删除预检、回收站与缓存清理
    │   ├── media.py             # 封面读取、按需转码、LRCLIB 歌词匹配
    │   ├── extractor.py         # 音频探测与格式转换辅助
    │   └── server.py            # 曲库扫描与 HTTP API 服务
    ├── web_ui/                  # 原生 HTML/CSS/JS + PWA（无重量级框架）
    │   ├── index.html           # 应用骨架与弹窗结构
    │   ├── tokens.css           # 设计变量与统一动效曲线
    │   ├── app.css / modules.css# 冰晶浅色/黑曜深色双主题与组件样式
    │   ├── app.js               # 唱片架、沉浸黑胶页、虚拟列表与播放器核心
    │   ├── selection.js         # 全视图多选、批量栏与统一安全删除
    │   ├── share.js             # 二维码分享、有效期与一键撤销
    │   ├── motion.js            # 动效系统、View Transitions 与光盘物理加减速
    │   ├── settings.js          # 8 分类设置中心与偏好导入导出
    │   ├── i18n.js & locales/   # 简中 / 英文 / 日文 / 繁中运行时国际化
    │   └── sleeves.webp         # 缺封面时的本地抽象封套兜底精灵图
    └── tests/
        └── test_v3_core.py      # 隔离临时曲库自动化安全与删除单测
```

---

## 卸载与数据清理

LiquidMusic 不写入 Windows 注册表、不安装系统后台常驻服务：
1. 若后台仍在运行，可在软件右上角「一键分享」弹窗底部点击「彻底退出后台」。
2. **先备份或移走** `我的音乐库/` 中你自己的音乐文件。
3. 直接删除整个 `LiquidMusic` 文件夹即可彻底卸载，无残留垃圾文件。

---

## 常见问题（FAQ）

**Q：在软件中点击「删除歌曲」会直接永久丢失音乐吗？**  
A：在本地硬盘上，「删除歌曲」默认优先将音频文件移入操作系统回收站，可随时从回收站还原；如果文件位于不支持回收站的外接 U 盘或网络共享盘，软件会明确提示不可恢复并要求二次确认，绝不会在回收失败时静默永久删除。如果你只想让歌曲在播放器中隐藏而保留磁盘原文件，请选择次级按钮「仅从曲库移除」。

**Q：手机扫码访问会不会误删我电脑里的歌？**  
A：不会。扫码访客（无论局域网还是跨网）均受后端严格权限隔离，界面自动隐藏所有管理与删除按钮，后端也会直接拒绝一切写入、删除和主机配置请求（返回 `403`）。

**Q：没有安装 FFmpeg 也能运行吗？**  
A：可以播放浏览器原生支持的音频（MP3 / WAV / FLAC / M4A / OGG 等）；安装 FFmpeg 后将解锁无损转码（如 iOS 自动 ALAC）、高质量封面写入与音频格式导出功能。

**Q：如何运行自动化测试？**  
A：测试完全在系统临时目录中生成虚拟 WAV 文件执行，绝不触碰真实曲库：
```bash
python -m unittest discover -s "程序文件（勿动）/tests" -p "test_*.py" -v
```

---

## 第三方组件与资源许可说明

- **Python 标准库**（PSF License）：HTTP 服务、SQLite3 索引、音频 WAV 与系统调用。
- **segno**（BSD-3-Clause）：纯 Python 矢量 SVG 二维码生成。
- **yt-dlp**（Unlicense）：可选公开音频探测与元数据工具。
- **FFmpeg**（LGPL / GPL，外部按需调用，不随本仓库二进制分发）：音视频探测、无损转换与封面写回。
- **LRCLIB**（公开社区同步歌词 API）：在线歌词按需查询。
- **字体与图标**：界面全部优先调用操作系统原生字体链，零外部字体 CDN、无商业字体打包；矢量图标与缺封面兜底精灵图 `web_ui/sleeves.webp` 为本项目自绘资源，随本项目 MIT 协议开源。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源，仅供个人合法本地音乐资料库管理、无损播放及自有/公开授权音频整理使用。请尊重创作者版权，勿将本项目用于绕过访问限制或侵犯他人权益。
