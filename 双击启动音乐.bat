@echo off
chcp 65001 >nul 2>&1
setlocal EnableExtensions

set "PYTHONDONTWRITEBYTECODE=1"
set "PYTHONUTF8=1"
set "APP_DIR=%~dp0程序文件（勿动）"
set "VENV_DIR=%APP_DIR%\.venv"
set "READY_MARK=%VENV_DIR%\.ready"

if not exist "%APP_DIR%\app.py" (
    echo.
    echo [错误] 未找到「程序文件（勿动）」文件夹，请勿移动或删除它。
    echo.
    pause
    exit /b 1
)

rem ===== 日常极速无黑框秒开 =====
if exist "%READY_MARK%" if exist "%VENV_DIR%\Scripts\pythonw.exe" (
    start "" /D "%APP_DIR%" "%VENV_DIR%\Scripts\pythonw.exe" -B "%APP_DIR%\app.py" %*
    exit /b 0
)

title LiquidMusic 首次启动自动准备
echo.
echo ============================================================
echo        LiquidMusic  私人无损音乐 App
echo        首次打开正在全自动准备环境（无需任何命令）
echo ============================================================
echo.

rem ===== 步骤 1/3：自动检测或安装 Python 3.10+ =====
set "SYS_PY="
call :find_python
if defined SYS_PY goto :step2

echo [1/3] 检测到电脑尚未安装运行引擎（Python），正在为您一键自动安装...
echo       整个过程全自动，大约需要 1~2 分钟，请耐心等待不要关闭窗口。
echo.
where winget >nul 2>&1
if errorlevel 1 goto :python_manual

winget install -e --id Python.Python.3.12 --accept-package-agreements --accept-source-agreements --scope user
call :find_python
if defined SYS_PY goto :step2

:python_manual
echo.
echo [提示] 未能自动完成运行引擎安装（可能是系统未开启应用安装器或网络受限）。
echo        接下来将为您打开官方下载页：
echo        1. 下载并运行安装包
echo        2. 务必勾选最底部的 "Add python.exe to PATH" 后点 Install Now
echo        3. 装完后重新双击「双击启动音乐.bat」即可！
echo.
echo 按任意键打开官方下载页...
pause >nul
start "" "https://www.python.org/downloads/windows/"
exit /b 1

:step2
echo [1/3] 运行引擎已就绪。
echo [2/3] 正在安装轻量音乐核心组件（约 15 MB，仅首次需要）...

if not exist "%VENV_DIR%\Scripts\python.exe" (
    "%SYS_PY%" -B -m venv "%VENV_DIR%"
    if errorlevel 1 (
        echo [错误] 初始化独立运行环境失败，请确认磁盘有足够空间后重试。
        pause
        exit /b 1
    )
)

"%VENV_DIR%\Scripts\python.exe" -B -m pip install --disable-pip-version-check -q -r "%APP_DIR%\requirements.txt"
if not errorlevel 1 goto :verify_core

echo       默认下载源较慢，正在自动切换国内加速镜像重试...
"%VENV_DIR%\Scripts\python.exe" -B -m pip install --disable-pip-version-check -i https://pypi.tuna.tsinghua.edu.cn/simple --trusted-host pypi.tuna.tsinghua.edu.cn -r "%APP_DIR%\requirements.txt"
if errorlevel 1 (
    echo.
    echo [错误] 核心组件下载失败，请检查电脑网络连接后重新双击本文件。
    pause
    exit /b 1
)

:verify_core
"%VENV_DIR%\Scripts\python.exe" -B -c "import yt_dlp, segno" >nul 2>&1
if errorlevel 1 (
    echo [错误] 组件校验未通过，请重新双击重试。
    pause
    exit /b 1
)
echo ready>"%READY_MARK%"
echo [2/3] 核心组件准备完成！

rem ===== 步骤 3/3：自动检测或安装无损音频处理组件 FFmpeg =====
call :check_ffmpeg
if defined HAS_FFMPEG goto :launch_app

echo [3/3] 正在自动安装无损音频封装组件（FFmpeg），用于无损封面写回与转码...
where winget >nul 2>&1
if errorlevel 1 goto :ffmpeg_skip

winget install -e --id Gyan.FFmpeg --accept-package-agreements --accept-source-agreements
call :check_ffmpeg
if defined HAS_FFMPEG (
    echo [3/3] 无损音频组件安装成功！
    goto :launch_app
)

:ffmpeg_skip
echo [提示] 暂未检测到 FFmpeg，但不影响正常听歌与基础播放；稍后联网可自动补齐。

:launch_app
echo.
echo ============================================================
echo   全部准备完成！正在打开 LiquidMusic 独立音乐窗口...
echo   （以后每次双击都会在 1 秒内无黑框直接打开）
echo ============================================================
if exist "%VENV_DIR%\Scripts\pythonw.exe" (
    start "" /D "%APP_DIR%" "%VENV_DIR%\Scripts\pythonw.exe" -B "%APP_DIR%\app.py" %*
) else (
    start "" /D "%APP_DIR%" "%VENV_DIR%\Scripts\python.exe" -B "%APP_DIR%\app.py" %*
)
exit /b 0

rem ======================== 内部检测子程序 ========================
:find_python
set "SYS_PY="
python -c "import sys; raise SystemExit(0 if sys.version_info >= (3,10) else 1)" >nul 2>&1
if not errorlevel 1 (
    for /f "delims=" %%I in ('python -c "import sys; print(sys.executable)" 2^>nul') do set "SYS_PY=%%I"
    if defined SYS_PY goto :eof
)
py -3 -c "import sys; raise SystemExit(0 if sys.version_info >= (3,10) else 1)" >nul 2>&1
if not errorlevel 1 (
    for /f "delims=" %%I in ('py -3 -c "import sys; print(sys.executable)" 2^>nul') do set "SYS_PY=%%I"
    if defined SYS_PY goto :eof
)
for %%P in (
    "%LocalAppData%\Programs\Python\Python313\python.exe"
    "%LocalAppData%\Programs\Python\Python312\python.exe"
    "%LocalAppData%\Programs\Python\Python311\python.exe"
    "%LocalAppData%\Programs\Python\Python310\python.exe"
    "%ProgramFiles%\Python313\python.exe"
    "%ProgramFiles%\Python312\python.exe"
    "%ProgramFiles%\Python311\python.exe"
    "%ProgramFiles%\Python310\python.exe"
) do (
    if exist %%~P (
        "%%~P" -c "import sys; raise SystemExit(0 if sys.version_info >= (3,10) else 1)" >nul 2>&1
        if not errorlevel 1 (
            set "SYS_PY=%%~P"
            goto :eof
        )
    )
)
goto :eof

:check_ffmpeg
set "HAS_FFMPEG="
if exist "%APP_DIR%\bin\ffmpeg.exe" (
    set "HAS_FFMPEG=1"
    goto :eof
)
where ffmpeg >nul 2>&1
if not errorlevel 1 (
    set "HAS_FFMPEG=1"
    goto :eof
)
if exist "%LocalAppData%\Microsoft\WinGet\Links\ffmpeg.exe" (
    set "HAS_FFMPEG=1"
    goto :eof
)
if exist "%LocalAppData%\Microsoft\WinGet\Packages" (
    for /f "delims=" %%F in ('dir /b /s "%LocalAppData%\Microsoft\WinGet\Packages\ffmpeg.exe" 2^>nul') do (
        set "HAS_FFMPEG=1"
        goto :eof
    )
)
goto :eof
