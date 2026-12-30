#!/usr/bin/env bash
set -e
export PYTHONDONTWRITEBYTECODE=1
export PYTHONUTF8=1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"

cd "$(dirname "$0")"

if [ ! -f ".venv/.ready" ] || [ ! -x ".venv/bin/python" ]; then
  echo "============================================================"
  echo "  LiquidMusic 首次启动正在自动准备轻量运行环境（仅约 15 MB）..."
  echo "============================================================"
  if ! command -v python3 >/dev/null 2>&1; then
    echo "[提示] 请先安装 Python 3.10+ 后重新运行本脚本（macOS 可运行 brew install python）。"
    exit 1
  fi
  python3 -B -m venv .venv
  if ! .venv/bin/python -B -m pip install --disable-pip-version-check -q -r requirements.txt; then
    echo "默认下载源较慢，正在自动切换国内加速镜像重试..."
    .venv/bin/python -B -m pip install --disable-pip-version-check -i https://pypi.tuna.tsinghua.edu.cn/simple -r requirements.txt
  fi
  .venv/bin/python -B -c "import yt_dlp, segno"
  echo "ready" > .venv/.ready
fi

if ! command -v ffmpeg >/dev/null 2>&1 && [ ! -x "./bin/ffmpeg" ]; then
  if command -v brew >/dev/null 2>&1; then
    echo "[提示] 正在通过 Homebrew 自动安装无损音频组件 FFmpeg..."
    brew install ffmpeg || true
  else
    echo "[提示] 暂未检测到 ffmpeg（不影响正常听歌；macOS 可用 brew install ffmpeg，Linux 可用 apt install ffmpeg 安装）"
  fi
fi

exec .venv/bin/python -B app.py "$@"
