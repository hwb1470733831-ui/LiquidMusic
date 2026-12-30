# LiquidMusic for macOS 使用与构建指南

> 专为 Apple Silicon（M1 / M2 / M3 / M4）与 Intel Mac 打造的轻量、原生液态玻璃无损音乐播放器。

---

## 一、macOS 原生版特性

- **真正轻量的苹果原生桌面窗口**：采用 Cocoa + 系统内置 **WKWebView** 硬件加速渲染，零 Chromium 捆绑，体积仅为传统 Electron 应用的 1/3。
- **原生透明融合标题栏 & 顶部菜单栏**：全透明融合标题栏（`titlebarAppearsTransparent` + `FullSizeContentView`），让水晶黑胶唱机序章与琉璃曲库自然延展至红黄绿交通灯后方；配备原生「音乐库 / 显示 / 编辑」菜单与标准 Mac 快捷键（`⌘K` 搜索、`⌘V` 贴图识曲、`⌘,` 设置、`⌘Q` 优雅退出并自动关闭本地音乐服务）。
- **内置纯静态 FFmpeg & FFprobe**：经 `otool -L` 校验零外部 Homebrew 动态库依赖，支持原生 Hi-Res FLAC 溯源、Safari / WKWebView 实时无损 ALAC 适配、响度均衡、波形预览与元数据封面写回。
- **纯正 macOS 系统级集成**：
  - 个人曲库默认安全存放在 `~/Music/LiquidMusic/我的音乐库`（更新或卸载 `.app` 绝不删歌），内部缓存自动以 `UF_HIDDEN` 隐藏；
  - 删除歌曲原生调用 Foundation `NSFileManager` 移入 **macOS 废纸篓**（支持访达「放回原处」），外接 `/Volumes/` 硬盘则严格防误删二次确认；
  - 关联电脑文件夹采用原生线程安全访达选择对话框，自动识别 `/Volumes/` 外接移动硬盘与 `scutil --proxy` 系统代理，并支持 macOS 跨网扫码分享（自动按需拉取 `cloudflared-darwin-arm64/amd64` 存入 `~/Library/Application Support/LiquidMusic/bin`）。

---

## 二、安装与运行方式

### 方式 1：下载预编译原生安装包（推荐普通用户）

前往 [GitHub Releases](../../releases)（或对应构建的 GitHub Actions Artifacts）按 Mac 芯片架构下载：

| 芯片架构 | 推荐安装包 | 免镜像压缩包 |
| :--- | :--- | :--- |
| **Apple Silicon（M1 / M2 / M3 / M4）** | `LiquidMusic-macOS-arm64.dmg` | `LiquidMusic-macOS-arm64.zip` |
| **Intel Mac（x86_64）** | `LiquidMusic-macOS-x86_64.dmg` | `LiquidMusic-macOS-x86_64.zip` |

1. 双击 `.dmg`，将 **`LiquidMusic.app`** 拖入右侧 **`Applications`（应用程序）** 文件夹。
2. **首次打开提示说明**（开源免费版本未使用付费 Apple Developer 公证签名）：
   - **界面方式**：在「应用程序」中按住 `Control` 键点击（或右键点击）`LiquidMusic.app` → 选择「打开」；在 macOS Sequoia 15+ 若系统拦截，请前往「系统设置 → 隐私与安全性」底部点击「仍要打开」。
   - **终端一键放行**：
     ```bash
     xattr -cr /Applications/LiquidMusic.app
     ```

### 方式 2：从源码一键双击启动（适合开发者 / 极简环境）

1. 克隆仓库后，直接双击根目录的 **`双击启动音乐_macOS.command`**（或在终端运行 `bash "程序文件（勿动）/start.sh"`）。
2. 首次启动会自动创建隔离虚拟环境 `.venv` 并安装极简核心依赖（仅约 15 MB），随后启动本地服务并打开应用。
3. 如希望在源码模式下也启用原生 Cocoa 窗口，可额外安装：
   ```bash
   "程序文件（勿动）/.venv/bin/python" -m pip install -r "程序文件（勿动）/requirements-macos.txt"
   ```

---

## 三、在 Mac 本地自行打包 `.app` / `.dmg`

需要 **macOS 12+**、**Python 3.11/3.12** 与 **Homebrew**（推荐安装 `librsvg` 以无损矢量生成 `.icns` 图标）：

```bash
# 1. 安装 SVG 矢量光栅化工具（可选，未安装时自动回退系统自带 qlmanage）
brew install librsvg

# 2. 创建打包虚拟环境并安装 macOS 打包依赖
python3 -m venv .venv_macbuild
source .venv_macbuild/bin/activate
pip install -r "程序文件（勿动）/requirements-macos.txt"

# 3. 一键生成高清 .icns、拉取纯静态 FFmpeg、打包 .app、签名、冒烟实测并生成 .dmg/.zip
python "程序文件（勿动）/build_macos.py"
```

可选构建参数：
- `--arch=arm64` 或 `--arch=x86_64`：显式指定架构（默认自动匹配当前 Mac）
- `--no-bundle-ffmpeg`：构建不含内置 FFmpeg 的超轻量 `.app`（运行时自动探测 Homebrew `/opt/homebrew/bin/ffmpeg`）
- `--ffmpeg-dir=/path/to/bin`：使用本地已准备好的纯静态 `ffmpeg` / `ffprobe`

打包产物默认输出至根目录 `release/`：
- `release/LiquidMusic-macOS-<arch>.dmg`（含 `.sha256`）
- `release/LiquidMusic-macOS-<arch>.zip`（含 `.sha256`）

---

## 四、卸载与数据位置

- **曲库与歌曲**：`~/Music/LiquidMusic/我的音乐库`
- **按需扩展工具（如 cloudflared）**：`~/Library/Application Support/LiquidMusic/bin`
- 直接将 `LiquidMusic.app` 从「应用程序」拖入废纸篓即可卸载程序本体，**绝不会删除你的音乐文件**。
