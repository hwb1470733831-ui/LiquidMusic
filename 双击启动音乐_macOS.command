#!/usr/bin/env bash
# LiquidMusic macOS 一键启动脚本（直接双击打开，零命令行门槛）
set -e

export PYTHONDONTWRITEBYTECODE=1
export PYTHONUTF8=1
# 确保 Finder 双击启动时同样能找到 Homebrew (Apple Silicon & Intel) 下的 Python 与 FFmpeg
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
exec bash "$SCRIPT_DIR/程序文件（勿动）/start.sh" "$@"
