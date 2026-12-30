LiquidMusic for macOS — 安装与使用说明
============================================================

一、安装方式（2 步完成）
1. 将 LiquidMusic.app 拖入右侧的 Applications（应用程序）文件夹。
2. 打开「应用程序」或启动台，双击 LiquidMusic 即可使用。

二、首次打开提示（开源免费软件未购买 Apple 付费公证证书）
若 macOS 提示“无法打开 LiquidMusic，因为无法验证开发者”或“已损坏”：
• 方法 A（推荐，界面操作）：
  在「应用程序」中按住 Control 键点击（或右键点击）LiquidMusic.app → 选择「打开」→ 在弹窗中再点一次「打开」。
  （macOS Sequoia 15+ 若直接拦下，可进入「系统设置 → 隐私与安全性」，滑到最下方点击「仍要打开」。）
• 方法 B（终端一行解除隔离属性）：
  打开「终端」粘贴并回车：
    xattr -cr /Applications/LiquidMusic.app

三、你的音乐保存在哪里？
• 默认曲库目录：~/Music/LiquidMusic/我的音乐库
• 内部索引与缓存自动存放于隐藏目录，不影响曲库整洁；更新或卸载 LiquidMusic.app 绝不会删除你的音乐文件。
• 也可在软件设置中关联电脑任意目录或外接硬盘 / U 盘（/Volumes/...）。

四、架构选择说明
• Apple Silicon 版（arm64）：适用于 M1 / M2 / M3 / M4 及更新芯片的 Mac（原生高性能）
• Intel 版（x86_64）：适用于 Intel 芯片的 Mac

------------------------------------------------------------
LiquidMusic for macOS — Quick Install Guide (English)
------------------------------------------------------------
1. Drag LiquidMusic.app into the Applications folder.
2. First launch (unsigned open-source build):
   - Right-click (Control-click) LiquidMusic.app -> Open -> Open, OR
   - Open "System Settings -> Privacy & Security" and click "Open Anyway", OR
   - Run in Terminal: xattr -cr /Applications/LiquidMusic.app
3. Your local music library is stored cleanly in:
   ~/Music/LiquidMusic/我的音乐库
   Updating or removing LiquidMusic.app never deletes your audio files.
