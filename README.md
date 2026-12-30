<div align="center">

<img src="程序文件（勿动）/web_ui/icon.svg" width="84" height="84" alt="LiquidMusic Logo" />

# LiquidMusic

**轻量、优雅、以本地音乐为中心的跨设备无损音乐播放器**

[![Version](https://img.shields.io/badge/release-v3.1.1-111827?style=flat-square)](CHANGELOG.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-2563eb?style=flat-square)](LICENSE)
[![Windows Installer](https://img.shields.io/badge/Windows-Setup.exe%20%7C%20Portable.zip-0f766e?style=flat-square)](#立即下载与安装推荐普通用户)
[![macOS Native App](https://img.shields.io/badge/macOS-Apple%20Silicon%20%7C%20Intel%20.dmg-1d4ed8?style=flat-square)](docs/MACOS_GUIDE.md)
[![Zero Framework](https://img.shields.io/badge/frontend-Vanilla%20HTML%2FCSS%2FJS-4f46e5?style=flat-square)](#开发者工程与源码运行)

[简体中文](README.md) · [English](README_EN.md) · [macOS 指南](docs/MACOS_GUIDE.md) · [使用说明](使用说明.html) · [更新日志](CHANGELOG.md) · [安全策略](SECURITY.md) · [贡献指南](CONTRIBUTING.md)

</div>

---

**LiquidMusic** 是一款专注于本地无损音乐资产管理的跨设备音乐播放器。无需订阅、无需配置环境、无需敲任何命令行——在 **Windows** 或 **macOS（Apple Silicon / Intel）** 上直接安装即可打开独立原生音乐窗口，翻阅透明实体 CD 唱片架、欣赏真实音频驱动的实时律动黑胶与同步歌词，并支持长按空格轻量语音点歌与手机扫码无线共享。

## 立即下载与安装（推荐普通用户）

| 发行版本 | 适用人群 | 使用方式 |
| :--- | :--- | :--- |
| **`LiquidMusic-macOS-arm64.dmg`**（Apple Silicon） | **M1 / M2 / M3 / M4 苹果电脑用户（推荐）** | 打开 `.dmg` 将 `LiquidMusic.app` 拖入「应用程序」；原生 Cocoa + WKWebView 融合标题栏、内置纯静态 FFmpeg、支持原生废纸篓与访达选目录；个人曲库安全存于 `~/Music/LiquidMusic/我的音乐库`（详见 [macOS 指南](docs/MACOS_GUIDE.md)） |
| **`LiquidMusic-macOS-x86_64.dmg`**（Intel Mac） | **Intel 芯片苹果电脑用户** | 同上，针对 Intel x86_64 架构原生构建，开箱即用 |
| **`LiquidMusic-Setup.exe`**（Windows 安装版） | **Windows 用户（推荐）** | 双击安装向导，自动创建桌面/开始菜单快捷方式；内置完整运行环境与 FFmpeg，零黑窗启动；**卸载默认保留用户音乐库** |
| **`LiquidMusic-Portable.zip`**（Windows 便携版） | 喜欢免安装或放入 U 盘随身携带的 Windows 用户 | 解压到任意文件夹，双击 **`LiquidMusic.exe`** 即开即用，歌曲保存在同目录 `我的音乐库/` 中 |

> 也可直接双击打开项目内的图文版 [**使用说明.html**](使用说明.html) 或查看 [**macOS 安装与构建指南**](docs/MACOS_GUIDE.md)。

<div align="center">
  <img src="docs/screenshots/01_crystal_shelf_light.png" alt="LiquidMusic 透明实体 CD 唱片架（冰晶浅色）" width="100%" />
  <p><sub>透明实体 CD 唱片架（冰晶琉璃浅色主题 · 实际运行截图）</sub></p>
</div>

---

## 核心特色（v3.1.1）

- **macOS 原生桌面应用（Apple Silicon & Intel）**：全新 Cocoa + WKWebView 原生苹果桌面壳与全透明融合标题栏、原生顶部菜单与 `⌘K / ⌘V / ⌘, / ⌘Q` 快捷键、原生 Foundation 废纸篓与访达文件夹选择、内置纯静态 FFmpeg 与自动 `.dmg` / `.zip` 构建发布管线。

- **水晶黑胶唱机序章 → 镜面琉璃曲库 → 专辑目录 → 纯净沉浸播放**：全新现代极简透明水晶防尘盖黑胶唱机开场空间，配液态玻璃流光丝带与随播放自动落针/抬臂的机械唱臂；轻触唱机无缝展开 **4+1+4 对称翼展光学镜面 CoverFlow 水晶曲库**，点选同艺人专辑目录再丝滑滑出旋转虹彩光盘进入零波浪干扰的纯净沉浸播放，全程不断音。
- **Obsidian 深夜 & Pearl 晨曦双光学主题**：默认深邃黑曜午夜蓝，浅色升级为冰川冷雾珍珠银蓝，并首次将沉浸播放与专辑目录全面贯通日夜通透美学。
- **真实 Hi-Res 无损源流溯源与弹出式音质选择器**：提取阶段精准记录源流编码，原生 24-bit/48kHz Hi-Res FLAC 自动收录至 Hi-Res 无损专区，有损流媒体转封绝不造假；底部播放栏升级为 `Hi-Res` / `Lossless` / `HQ 320k` / `192k` 英文胶囊，点击弹出液态玻璃选择面板查看真实码率与位深后按需切换。
- **智能歌词综合评分与波形进度预览**：支持原版与衍生版本综合评分匹配、普通文本歌词优雅回退、手动搜索并点选歌词候选、时间偏移与语速微调、无歌词/纯音乐时唱片平滑居中；进度条悬停或拖动即可预览真实音频波形。
- **轻量语音助手（零密钥、零强制大模型）**：短按空格播放/暂停；长按空格约 0.5 秒（移动端长按播放键）唤起蓝紫色液态声波并自动压低音乐音量，支持中英文自然语言播控/点歌/定时/上下文追问及文字降级输入，并内置安全护栏严禁语音删文件。
- **专业八项播放能力与可撤销扫码共享**：无缝连续播放、零失真淡入淡出、ReplayGain / FFmpeg `ebur128` 无损线性音量均衡、A-B 区间循环、自定义分钟睡眠定时、完整队列断点续播、安全回收站删除与局域网/跨网二维码可撤销权限隔离。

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

## 开发者工程与源码运行

普通用户请直接下载安装版 `LiquidMusic-Setup.exe` 或绿色便携版 `LiquidMusic-Portable.zip`。如需从源码二次开发或跨平台运行（Windows / macOS / Linux），需要 **Python 3.10+** 与 **FFmpeg**。

### 源码运行（Windows / macOS / Linux）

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

macOS 用户源码启动也可直接双击根目录 **`双击启动音乐_macOS.command`**，或运行：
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

## 目录结构说明

- **普通用户发行包结构**：安装版仅包含独立 `LiquidMusic.exe`、运行资源、`使用说明.html` 与卸载程序，用户歌曲保存在 `音乐\LiquidMusic\我的音乐库`（卸载默认保留）；便携版根目录仅展示 `LiquidMusic.exe`、`我的音乐库/` 与 `使用说明.html`。
- **开发者源码仓库结构**：

```text
LiquidMusic/
├── 使用说明.html                # 面向普通用户的图文快速上手指南
├── 双击启动音乐.bat              # 开发者源码版 Windows 一键启动入口
├── 双击启动音乐_macOS.command    # 开发者源码版 macOS 一键双击启动入口
├── 新手必看说明.txt              # 纯文本 3 步快速说明
├── 我的音乐库/                   # 默认内置曲库目录（自动忽略内部 _web_cache）
├── release/                     # 打包产物目录（Windows Setup/Portable & macOS .dmg/.zip）
├── docs/                        # 截图、macOS 指南、发行说明与质量复查报告
└── 程序文件（勿动）/
    ├── app.py                   # 跨平台统一启动入口（支持源码、Windows 冻结包与 macOS 原生 .app）
    ├── build_release.py         # Windows 安装版 & 便携版一键构建脚本
    ├── build_macos.py           # macOS 原生 .app / .dmg / .zip 一键构建脚本
    ├── installer/               # Windows Inno Setup 与 macOS .icns / 安装说明工程
    ├── core/                    # 后端核心（paths / macos_desktop / devices / library_ops / media / server 等）
    ├── web_ui/                  # 原生前端（prelude / app / playback_pro / voice_assistant / visualizer 等）
    └── tests/                   # 隔离临时曲库跨平台自动化测试套件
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
