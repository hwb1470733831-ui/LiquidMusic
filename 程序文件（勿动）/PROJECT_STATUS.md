# LiquidMusic 项目工程状态（v3.0.1）

> 当前版本号：`v3.0.1`（正式开源版）

## 架构概览

LiquidMusic 保持轻量化、零重量级前端框架、零复杂部署的设计原则：

- **后端（Python 标准库 + SQLite）**：
  - `app.py`：桌面入口，支持启动时自动检测并热升级旧版本后台进程，无黑框秒开独立窗口。
  - `core/paths.py`：跨平台路径与外部工具定位，支持 `LIQUIDMUSIC_DATA` / `LIQUIDMUSIC_PORT` 环境变量覆盖。
  - `core/storage.py`：SQLite 增量曲库元数据索引、真实入库时间、`config.json` 与 `user_data.json` 持久化。
  - `core/devices.py`：外接 U 盘探测、系统目录选择器、局域网地址识别。
  - `core/share_auth.py`：局域网 / 二维码 / 跨网分享鉴权（口令准入、有效期、换新与撤销；默认开放协作，支持一键只读保护模式）。
  - `core/library_ops.py`：安全删除预检、系统回收站优先删除、不可回收设备防降级保护、专属归档目录与共享目录保护及安全缓存清理。
  - `core/media.py`：封面读取、按需无损 / MP3 转码、LRCLIB 同步歌词匹配与元数据写回。
  - `core/extractor.py`：音频探测、格式转换与合法公开源检索辅助（默认禁用浏览器 Cookie 读取，启用 TLS 校验）。
  - `core/server.py`：曲库扫描、获取任务自动入歌单与 HTTP API 路由分发。
- **前端（原生 HTML / CSS / JavaScript + PWA）**：
  - `web_ui/tokens.css` / `app.css` / `modules.css`：冰晶浅色 & 黑曜深色双主题设计变量、纯 GPU 零重排桌面动画与触控稳态玻璃样式。
  - `web_ui/app.js`：全局状态、3D 透明实体 CD 唱片架（A 方案）、大封面旋转黑胶沉浸页（B 方案）、贴图清除与独立获取状态闭环、虚拟列表与播放器核心。
  - `web_ui/selection.js`：跨视图多选、悬浮批量栏与统一安全删除弹窗。
  - `web_ui/share.js`：局域网可撤销二维码、只读保护开关与跨网分享管理。
  - `web_ui/motion.js`：统一交互动效、View Transitions 圆形扩散主题切换与光盘物理加减速。
  - `web_ui/i18n.js` + `web_ui/locales/{zh-CN,en,ja,zh-TW}.js`：4 语言运行时切换。
  - `web_ui/settings.js`：8 分类设置中心与脱敏配置导入导出。
- **自动化测试**：
  - `tests/test_v3_core.py`：基于隔离临时曲库的 10 项安全删除、回收站、分享权限、自动入歌单与缓存保护自动化单测。
